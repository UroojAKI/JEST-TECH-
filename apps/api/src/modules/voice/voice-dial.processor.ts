import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConsentPurpose, VoiceCallStatus, VoiceCampaignType } from '@prisma/client';
import { Job, Queue } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { evaluateDialingRules } from './dialing-rules';
import { VoiceTelephony } from './telephony/voice-telephony';
import { VOICE_DIAL_JOB, VOICE_DIAL_QUEUE, VOICE_TELEPHONY, VoiceDialJobData } from './voice.constants';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Places AI calls. Every job re-checks the dialing rules just before dialing,
 * because consent, policy status and capacity can change while a job waits.
 */
@Processor(VOICE_DIAL_QUEUE)
@Injectable()
export class VoiceDialProcessor extends WorkerHost {
  private readonly logger = new Logger(VoiceDialProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(VOICE_DIAL_QUEUE) private readonly queue: Queue,
    @Inject(VOICE_TELEPHONY) private readonly telephony: VoiceTelephony,
  ) {
    super();
  }

  async process(job: Job<VoiceDialJobData>) {
    if (job.name !== VOICE_DIAL_JOB) return { skipped: true, reason: 'UNKNOWN_JOB' };
    const { companyId, policyId, daysBeforeExpiry } = job.data;
    const campaignType = job.data.campaignType as VoiceCampaignType;
    const now = new Date();

    const policy = await this.prisma.policy.findFirst({
      where: { id: policyId, companyId },
      select: {
        id: true,
        status: true,
        expiryDate: true,
        deletedAt: true,
        agentId: true,
        contact: { select: { id: true, phone: true, companyId: true } },
      },
    });
    if (!policy || policy.contact.companyId !== companyId) {
      this.logger.warn(`Voice dial: policy ${policyId} not found in company ${companyId}`);
      return { skipped: true, reason: 'POLICY_NOT_FOUND' };
    }
    const contactId = policy.contact.id;

    const [consents, previous, connected, capacityAvailable] = await Promise.all([
      this.prisma.contactConsent.findMany({ where: { contactId, companyId }, select: { purpose: true, status: true } }),
      this.prisma.voiceCall.findMany({
        where: {
          policyId,
          companyId,
          campaignType,
          daysBeforeExpiry: daysBeforeExpiry ?? null,
          status: { not: VoiceCallStatus.SKIPPED },
        },
        select: { createdAt: true },
      }),
      this.prisma.voiceCall.count({
        where: { contactId, companyId, answeredAt: { gte: new Date(now.getTime() - WEEK_MS) } },
      }),
      this.telephony.hasCapacity(),
    ]);
    const consentFor = (p: ConsentPurpose) => consents.find((c) => c.purpose === p)?.status ?? null;

    const decision = evaluateDialingRules({
      now,
      campaignType,
      policy,
      hasPhone: Boolean(policy.contact.phone?.trim()),
      serviceConsent: consentFor(ConsentPurpose.SERVICE_CALLS),
      promotionalConsent: consentFor(ConsentPurpose.PROMOTIONAL_CALLS),
      isOnDnd: null, // No DND registry integration yet: promotional calls stay blocked.
      previousAttemptTimes: previous.map((p) => p.createdAt),
      connectedCallsLast7Days: connected,
      capacityAvailable,
    });

    if (!decision.allowed) {
      if (decision.retryAt) {
        const delay = Math.max(0, decision.retryAt.getTime() - now.getTime());
        await this.queue.add(VOICE_DIAL_JOB, job.data, { delay });
        return { deferred: true, reasons: decision.reasons, retryAt: decision.retryAt };
      }
      // Permanent skip: keep a record so agents and auditors can see why no call was made.
      await this.prisma.voiceCall.create({
        data: {
          companyId,
          campaignType,
          policyId,
          contactId,
          agentId: policy.agentId,
          daysBeforeExpiry,
          status: VoiceCallStatus.SKIPPED,
          skipReasons: decision.reasons,
          attemptNumber: previous.length + 1,
        },
      });
      return { skipped: true, reasons: decision.reasons };
    }

    const call = await this.prisma.voiceCall.create({
      data: {
        companyId,
        campaignType,
        policyId,
        contactId,
        agentId: policy.agentId,
        daysBeforeExpiry,
        status: VoiceCallStatus.QUEUED,
        attemptNumber: previous.length + 1,
      },
    });

    try {
      const { providerCallId } = await this.telephony.placeCall({
        voiceCallId: call.id,
        companyId,
        toPhone: policy.contact.phone!,
      });
      await this.prisma.voiceCall.update({
        where: { id: call.id },
        data: { status: VoiceCallStatus.DIALING, providerCallId },
      });
      return { dialing: true, voiceCallId: call.id };
    } catch (err: any) {
      await this.prisma.voiceCall.update({
        where: { id: call.id },
        data: { status: VoiceCallStatus.FAILED, failureReason: String(err?.message ?? err).slice(0, 200) },
      });
      return { failed: true, voiceCallId: call.id, reason: err?.message };
    }
  }
}
