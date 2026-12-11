import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  CallSource,
  ConsentPurpose,
  ConsentStatus,
  TaskPriority,
  TaskType,
  VoiceCallDirection,
  VoiceCallOutcome,
  VoiceCallStatus,
} from '@prisma/client';
import { Queue } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';
import { NumberingEngineService } from '../tasks/numbering-engine.service';
import { DIALING_RULES } from './dialing-rules';
import { VoiceEventDto, VoiceEventType } from './dto/voice-event.dto';
import { VOICE_DIAL_JOB, VOICE_DIAL_QUEUE, VoiceDialJobData } from './voice.constants';

const LIVE: VoiceCallStatus[] = [VoiceCallStatus.QUEUED, VoiceCallStatus.DIALING, VoiceCallStatus.IN_PROGRESS];

/** Maps bot outcomes to the existing call_logs.callOutcome vocabulary used by agents. */
export const CALL_LOG_OUTCOME: Record<VoiceCallOutcome, string> = {
  PAYMENT_LINK_REQUESTED: 'INTERESTED',
  CALLBACK_SCHEDULED: 'SCHEDULED_CALLBACK',
  TRANSFERRED: 'CONNECTED',
  OPTED_OUT: 'NOT_INTERESTED',
  NOT_INTERESTED: 'NOT_INTERESTED',
  ALREADY_RENEWED: 'CONNECTED',
  WRONG_NUMBER: 'CONNECTED',
  VERIFICATION_FAILED: 'CONNECTED',
  NO_OUTCOME: 'CONNECTED',
  APPOINTMENT_BOOKED: 'CONNECTED',
  COMPLAINT_REGISTERED: 'CONNECTED',
  RESOLVED: 'CONNECTED',
};

/** Outcomes that need a human follow-up task for the assigned agent. */
const AGENT_TASKS: Partial<Record<VoiceCallOutcome, { title: string; priority: TaskPriority }>> = {
  // Open question for the founder: should the bot send payment links itself?
  // Until decided, the agent sends the link.
  PAYMENT_LINK_REQUESTED: { title: 'Send renewal payment link (customer agreed on AI call)', priority: TaskPriority.HIGH },
  CALLBACK_SCHEDULED: { title: 'Call back customer (requested on AI call)', priority: TaskPriority.HIGH },
  ALREADY_RENEWED: { title: 'Customer says policy already renewed: verify and update CRM', priority: TaskPriority.MEDIUM },
  WRONG_NUMBER: { title: 'Wrong number on AI call: update customer phone', priority: TaskPriority.MEDIUM },
};

@Injectable()
export class VoiceEventsService {
  private readonly logger = new Logger(VoiceEventsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingEngineService,
    @InjectQueue(VOICE_DIAL_QUEUE) private readonly queue: Queue,
  ) {}

  async handle(callId: string, event: VoiceEventDto) {
    const found = await this.prisma.voiceCall.findUnique({
      where: { id: callId },
      include: { agent: { select: { userId: true } } },
    });
    // Outbound calls only: helpline calls report to InboundCallService.
    if (!found || found.direction !== VoiceCallDirection.OUTBOUND || !found.policyId || !found.contactId) {
      throw new NotFoundException('Voice call not found');
    }
    const call = { ...found, policyId: found.policyId, contactId: found.contactId };

    // Events can be retried by the worker: anything after the call is finished is ignored.
    if (!LIVE.includes(call.status)) return { ignored: true, status: call.status };
    const now = new Date();

    switch (event.type) {
      case VoiceEventType.CALL_ANSWERED:
        await this.prisma.voiceCall.update({
          where: { id: call.id },
          data: { status: VoiceCallStatus.IN_PROGRESS, answeredAt: call.answeredAt ?? now },
        });
        return { ok: true };

      case VoiceEventType.CALL_NOT_ANSWERED:
      case VoiceEventType.CALL_FAILED: {
        const status = event.type === VoiceEventType.CALL_FAILED ? VoiceCallStatus.FAILED : VoiceCallStatus.NO_ANSWER;
        const claimed = await this.finish(call.id, { status, endedAt: now, failureReason: event.reason?.slice(0, 200) });
        if (!claimed) return { ignored: true };
        if (status === VoiceCallStatus.NO_ANSWER) {
          await this.prisma.callLog.create({
            data: {
              contactId: call.contactId,
              callType: 'OUTBOUND',
              callOutcome: 'NO_ANSWER',
              source: CallSource.AI,
              voiceCallId: call.id,
              notes: 'AI renewal call: not answered',
            },
          });
        }
        // Retry later; the dialer re-checks max attempts, gap and consent.
        await this.queue.add(VOICE_DIAL_JOB, this.retryJob(call), {
          delay: DIALING_RULES.minGapHours * 60 * 60 * 1000,
        });
        return { ok: true, retryScheduled: true };
      }

      case VoiceEventType.CALL_ENDED:
        return this.handleEnded(call, event, now);
    }
  }

  private retryJob(call: { companyId: string; policyId: string; campaignType: any; daysBeforeExpiry: number | null }): VoiceDialJobData {
    return {
      companyId: call.companyId,
      policyId: call.policyId,
      campaignType: call.campaignType,
      daysBeforeExpiry: call.daysBeforeExpiry ?? undefined,
    };
  }

  /** Atomically moves a live call to a final state. Returns false if another event got there first. */
  private async finish(callId: string, data: Record<string, unknown>, tx: any = this.prisma): Promise<boolean> {
    const res = await tx.voiceCall.updateMany({ where: { id: callId, status: { in: LIVE } }, data });
    return res.count === 1;
  }

  private async handleEnded(
    call: { id: string; companyId: string; contactId: string; policyId: string; outcome: VoiceCallOutcome | null; answeredAt: Date | null; agent: { userId: string } | null },
    event: VoiceEventDto,
    now: Date,
  ) {
    // A verification failure recorded by the CRM wins over whatever the bot reports.
    const outcome = call.outcome === VoiceCallOutcome.VERIFICATION_FAILED
      ? VoiceCallOutcome.VERIFICATION_FAILED
      : event.outcome ?? VoiceCallOutcome.NO_OUTCOME;

    // The agent task is written in the same transaction as the call outcome, so a
    // failure leaves the call live and the worker's retry can complete it.
    const task = AGENT_TASKS[outcome];
    const taskCode = task ? await this.numbering.generateNext('TSK') : null;

    const claimed = await this.prisma.$transaction(async (tx) => {
      const ok = await this.finish(
        call.id,
        {
          status: VoiceCallStatus.COMPLETED,
          outcome,
          endedAt: now,
          answeredAt: call.answeredAt ?? now,
          durationSeconds: event.durationSeconds,
          modelVersion: event.modelVersion,
          recordingKey: event.recordingKey,
        },
        tx,
      );
      if (!ok) return false;

      if (event.turns?.length) {
        await tx.voiceCallTurn.createMany({
          data: event.turns.map((t) => ({
            voiceCallId: call.id,
            seq: t.seq,
            speaker: t.speaker,
            text: t.text,
            toolName: t.toolName,
            safetyFlags: t.safetyFlags ?? [],
            latencyMs: t.latencyMs,
          })),
          skipDuplicates: true,
        });
      }

      await tx.callLog.create({
        data: {
          contactId: call.contactId,
          callType: 'OUTBOUND',
          callOutcome: CALL_LOG_OUTCOME[outcome],
          durationSeconds: event.durationSeconds ?? 0,
          source: CallSource.AI,
          voiceCallId: call.id,
          notes: `AI call outcome: ${outcome}${event.callbackWhen ? ` (callback: "${event.callbackWhen}")` : ''}`,
        },
      });

      if (outcome === VoiceCallOutcome.OPTED_OUT) {
        // Opt-out is immediate and covers every kind of call (design section 7).
        for (const purpose of [ConsentPurpose.SERVICE_CALLS, ConsentPurpose.PROMOTIONAL_CALLS]) {
          await tx.contactConsent.upsert({
            where: { contactId_purpose: { contactId: call.contactId, purpose } },
            create: { companyId: call.companyId, contactId: call.contactId, purpose, status: ConsentStatus.REVOKED, source: 'VOICE_BOT' },
            update: { status: ConsentStatus.REVOKED, source: 'VOICE_BOT', recordedAt: now },
          });
        }
      }

      if (task && taskCode) {
        const detail = event.callbackWhen ? `Customer asked: "${event.callbackWhen}". ` : '';
        await tx.task.create({
          data: {
            taskCode,
            title: task.title,
            description: `${detail}See AI call ${call.id} for the transcript.`,
            type: TaskType.CALL,
            priority: task.priority,
            policyId: call.policyId,
            assignedToId: call.agent?.userId ?? null,
          },
        });
      }
      return true;
    });
    if (!claimed) return { ignored: true };

    this.logger.log(`Voice call ${call.id} completed with outcome ${outcome}`);
    return { ok: true, outcome };
  }
}
