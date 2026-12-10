import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  CallSource,
  ClaimStatus,
  ConsentPurpose,
  ConsentStatus,
  PolicyStatus,
  Prisma,
  TaskPriority,
  TaskStatus,
  TaskType,
  VoiceCallDirection,
  VoiceCallOutcome,
  VoiceCallStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { NumberingEngineService } from '../tasks/numbering-engine.service';
import { MAX_VERIFY_ATTEMPTS, VerifyAnswer } from './call-context.service';
import {
  BookAppointmentDto,
  InboundVoiceEventDto,
  RegisterComplaintDto,
  ScheduleCallbackDto,
  StartInboundCallDto,
} from './dto/inbound.dto';
import { helplineCalendar, IST_OFFSET_MS, parseIstSlot, slotProblem, suggestSlots, toIstSlot } from './helpline-calendar';
import { helplineCompanyId, helplineFallbackUserId } from './voice.constants';
import { CALL_LOG_OUTCOME } from './voice-events.service';

/** How soon the team answers a complaint; the bot tells the customer. */
export const COMPLAINT_REPLY_HOURS = 24;

/** Statuses said in plain words, so the bot reads them out as they are. */
export const CLAIM_STATUS_TEXT: Record<ClaimStatus, string> = {
  REPORTED: 'Reported, waiting for the insurer to register it',
  REGISTERED: 'Registered with the insurer',
  SURVEYOR_ASSIGNED: 'A surveyor has been assigned',
  UNDER_ASSESSMENT: 'Under assessment by the insurer',
  APPROVED: 'Approved, payment is being processed',
  REJECTED: 'Rejected by the insurer',
  PAYMENT_PENDING: 'Approved, payment is pending',
  SETTLED: 'Settled, the amount has been paid',
  CLOSED: 'Closed',
};
export const POLICY_STATUS_TEXT: Record<PolicyStatus, string> = {
  ACTIVE: 'Active',
  ISSUED: 'Issued',
  LAPSED: 'Lapsed (expired and not renewed)',
  RENEWED: 'Renewed',
  CANCELLED: 'Cancelled',
  PENDING_RENEWAL: 'Due for renewal',
  DRAFT: 'Not issued yet',
};
const PAYMENT_TEXT: Record<string, string> = { PENDING: 'Not paid yet', SUCCESS: 'Paid', FAILED: 'Payment failed' };

/** Policies a caller may ask about: not drafts, cancelled ones or old renewed terms. */
const CURRENT_POLICY: PolicyStatus[] = [
  PolicyStatus.ACTIVE,
  PolicyStatus.ISSUED,
  PolicyStatus.PENDING_RENEWAL,
  PolicyStatus.LAPSED,
];

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');
const alnum = (s: string) => s.replace(/[^0-9a-z]/gi, '').toUpperCase();
const last4 = (s: string | null | undefined) => (s ? alnum(s).slice(-4) || null : null);
const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
const inr = (v: Prisma.Decimal | number | null | undefined) =>
  v === null || v === undefined ? null : new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Number(v));

type LoadedCall = Awaited<ReturnType<InboundCallService['loadCall']>>;

/**
 * The AI helpline: customers call in and the voice bot (services/voice-agent, agent/inbound.py)
 * answers. This service is the bot's only way into the CRM for those calls.
 *
 * Privacy, as for renewal calls: until the CRM has checked the caller's identity answer,
 * the bot gets nothing personal (not even a name). Never sent: PAN, Aadhaar, address, email,
 * date of birth, full policy/claim numbers, medical details. Account actions (appointment,
 * complaint, opt-out) need a verified caller; a call back to the calling number does not.
 *
 * Appointments, complaints and call backs become Tasks for the customer's advisor, so they
 * show up where the team already works, and are kept even if the call drops.
 */
@Injectable()
export class InboundCallService {
  private readonly logger = new Logger(InboundCallService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly numbering: NumberingEngineService,
  ) {}

  // ------------------------------------------------------------------ start and identity

  async startCall(dto: StartInboundCallDto, now = new Date()) {
    const companyId = helplineCompanyId();
    if (!companyId) throw new ServiceUnavailableException('The AI helpline is not configured');
    const company = await this.prisma.company.findUnique({ where: { id: companyId }, select: { name: true } });
    if (!company) throw new ServiceUnavailableException('The AI helpline is not configured');

    const contact = await this.matchCaller(companyId, dto.callerPhone);
    const method = contact ? await this.verificationMethod(companyId, contact.id, contact.dateOfBirth) : null;

    const call = await this.prisma.voiceCall.create({
      data: {
        companyId,
        direction: VoiceCallDirection.INBOUND,
        contactId: method ? contact!.id : null, // a contact we cannot verify is treated as unknown
        agentId: method ? contact!.assignedAgentId : null,
        callerPhone: dto.callerPhone.slice(0, 20),
        language: dto.language,
        status: VoiceCallStatus.IN_PROGRESS,
        scheduledFor: now,
        answeredAt: now,
      },
      select: { id: true },
    });
    this.logger.log(`Helpline call ${call.id}: caller ${method ? 'matched' : 'not matched'}`);

    return {
      call_id: call.id,
      broker: company.name,
      language: dto.language,
      found: Boolean(method),
      ...(method ? { verification: { method, attempts_left: MAX_VERIFY_ATTEMPTS } } : {}),
      ...helplineCalendar(now),
    };
  }

  /**
   * The contact whose phone, alternate phone or WhatsApp number ends with the caller's last
   * 10 digits. Two or more matches (a shared family number) count as no match: the bot then
   * gives general help only, rather than guessing whose account it is.
   */
  private async matchCaller(companyId: string, callerPhone: string) {
    const last10 = digits(callerPhone).slice(-10);
    if (last10.length < 10) return null;
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM contacts
      WHERE "companyId" = ${companyId} AND "deletedAt" IS NULL
        AND ${last10} IN (
          right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10),
          right(regexp_replace(coalesce("alternatePhone", ''), '[^0-9]', '', 'g'), 10),
          right(regexp_replace(coalesce("whatsappNumber", ''), '[^0-9]', '', 'g'), 10))
      LIMIT 2`;
    if (rows.length !== 1) return null;
    return this.prisma.contact.findUnique({
      where: { id: rows[0].id },
      select: { id: true, dateOfBirth: true, assignedAgentId: true },
    });
  }

  /** Year of birth if we have it (one answer, whatever the policies); else a vehicle's last 4. */
  private async verificationMethod(companyId: string, contactId: string, dateOfBirth: Date | null) {
    if (dateOfBirth) return 'YEAR_OF_BIRTH' as const;
    return (await this.vehicleLast4s(companyId, contactId)).length ? ('VEHICLE_LAST4' as const) : null;
  }

  private async vehicleLast4s(companyId: string, contactId: string): Promise<string[]> {
    const policies = await this.prisma.policy.findMany({
      where: { contactId, companyId, deletedAt: null, status: { in: CURRENT_POLICY }, vehicleId: { not: null } },
      select: { vehicle: { select: { registrationNumber: true } } },
      take: 20,
    });
    return policies.map((p) => last4(p.vehicle?.registrationNumber)).filter((v): v is string => Boolean(v));
  }

  /** Checks the caller's answer in the CRM; the bot never sees the right value. */
  async verify(callId: string, answer: VerifyAnswer) {
    const call = await this.loadCall(callId);
    if (!call.contact) return { verified: false, attemptsLeft: 0 };
    if (call.verified) return { verified: true, attemptsLeft: MAX_VERIFY_ATTEMPTS - call.verifyAttempts };
    if (call.verifyAttempts >= MAX_VERIFY_ATTEMPTS) return { verified: false, attemptsLeft: 0 };

    let ok = false;
    if (call.contact.dateOfBirth) {
      ok = Boolean(answer.yearOfBirth) && answer.yearOfBirth!.trim() === istDate(call.contact.dateOfBirth).slice(0, 4);
    } else if (answer.vehicleLast4) {
      ok = (await this.vehicleLast4s(call.companyId, call.contact.id)).includes(alnum(answer.vehicleLast4));
    }
    const attempts = call.verifyAttempts + 1;
    await this.prisma.voiceCall.update({
      where: { id: call.id },
      data: {
        verifyAttempts: attempts,
        verified: ok,
        ...(!ok && attempts >= MAX_VERIFY_ATTEMPTS ? { outcome: VoiceCallOutcome.VERIFICATION_FAILED } : {}),
      },
    });
    return { verified: ok, attemptsLeft: Math.max(0, MAX_VERIFY_ATTEMPTS - attempts) };
  }

  // ------------------------------------------------------------------ what the bot may say

  async getContext(callId: string, now = new Date()) {
    const call = this.requireVerified(await this.loadCall(callId));
    const contactId = call.contact.id;

    const [policies, claims] = await Promise.all([
      this.prisma.policy.findMany({
        where: { contactId, companyId: call.companyId, deletedAt: null, status: { in: CURRENT_POLICY } },
        orderBy: { expiryDate: 'desc' },
        take: 5,
        select: {
          policyNumber: true, actualPolicyNumber: true, status: true, expiryDate: true, premiumAmount: true,
          actualPremium: true, paymentStatus: true, insurerNameSnapshot: true, vehicleId: true,
          vehicle: { select: { makeModel: true, registrationNumber: true } },
          quotation: { select: { insurerName: true, productType: true, healthPlanCategory: true } },
        },
      }),
      this.prisma.claim.findMany({
        where: { contactId, companyId: call.companyId, deletedAt: null },
        orderBy: { reportedDate: 'desc' },
        take: 5,
        select: {
          claimNumber: true, status: true, reportedDate: true, claimAmount: true, approvedAmount: true,
          description: true,
          policy: { select: { policyNumber: true, actualPolicyNumber: true, vehicleId: true } },
        },
      }),
    ]);

    return {
      call_id: call.id,
      broker: call.company.name,
      ...helplineCalendar(now),
      customer: { name: call.contact.firstName, advisor: call.agent?.user.firstName ?? null },
      policies: policies.map((p) => ({
        // The customer knows the insurer's policy number, so its last 4 digits are used when we have it.
        policy_ending: last4(p.actualPolicyNumber ?? p.policyNumber),
        product: p.quotation?.productType ?? null,
        insurer: p.insurerNameSnapshot ?? p.quotation?.insurerName ?? null,
        line_of_business: p.vehicleId ? 'MOTOR' : p.quotation?.healthPlanCategory ? 'HEALTH' : null,
        ...(p.vehicleId
          ? { vehicle: [p.vehicle?.makeModel, p.vehicle?.registrationNumber ? `registration ending ${last4(p.vehicle.registrationNumber)}` : null].filter(Boolean).join(', ') || null }
          : {}),
        status: POLICY_STATUS_TEXT[p.status],
        expiry_date: istDate(p.expiryDate),
        premium_inr: inr(p.actualPremium ?? p.premiumAmount),
        payment_status: p.paymentStatus ? PAYMENT_TEXT[p.paymentStatus] : null,
      })),
      claims: claims.map((c) => ({
        claim_ending: last4(c.claimNumber),
        policy_ending: last4(c.policy.actualPolicyNumber ?? c.policy.policyNumber),
        status: CLAIM_STATUS_TEXT[c.status],
        // Motor claims only: a health claim's description can hold medical details.
        about: c.policy.vehicleId ? c.description.slice(0, 80) : null,
        reported_on: istDate(c.reportedDate),
        claimed_inr: inr(c.claimAmount),
        approved_inr: inr(c.approvedAmount),
      })),
    };
  }

  // ------------------------------------------------------------------ actions

  async bookAppointment(callId: string, dto: BookAppointmentDto, now = new Date()) {
    const call = this.requireVerified(await this.loadCall(callId));
    const slot = parseIstSlot(dto.when);
    const agentUserId = call.agent?.userId ?? null;
    const taken = await this.takenSlots(call.companyId, agentUserId, now);
    if (!slot) {
      return { ok: false, reason: 'That is not a valid date and time.', suggestions: suggestSlots(now, now, taken) };
    }
    const problem = slotProblem(slot, now, taken);
    if (problem) return { ok: false, reason: problem, suggestions: suggestSlots(slot, now, taken) };

    const visit = dto.mode === 'OFFICE_VISIT';
    const purpose = dto.purpose?.trim() || 'not given';
    const task = await this.createTask(call, {
      title: visit ? 'Office visit booked on AI helpline' : 'Phone appointment booked on AI helpline',
      description: `Purpose: ${purpose}. ${visit ? 'The customer will come to the office.' : 'Call the customer at this time.'}`,
      type: visit ? TaskType.MEETING : TaskType.CALL,
      priority: TaskPriority.MEDIUM,
      dueDate: slot,
    });
    return { ok: true, when: toIstSlot(slot), mode: dto.mode, reference: task.taskCode.replace(/\D/g, '') };
  }

  async registerComplaint(callId: string, dto: RegisterComplaintDto, now = new Date()) {
    const call = this.requireVerified(await this.loadCall(callId));
    const task = await this.createTask(call, {
      title: `Complaint (${dto.category.toLowerCase()}) registered on AI helpline`,
      description: `What the customer said went wrong: ${dto.summary.trim()}\nReply within ${COMPLAINT_REPLY_HOURS} hours.`,
      type: TaskType.FOLLOW_UP,
      priority: TaskPriority.HIGH,
      dueDate: new Date(now.getTime() + COMPLAINT_REPLY_HOURS * 3_600_000),
    });
    // The reference the customer hears is the task number, so staff can find it.
    return { ok: true, reference: task.taskCode.replace(/\D/g, ''), response_hours: COMPLAINT_REPLY_HOURS };
  }

  /** Allowed before verification: the advisor calls back the number that called. */
  async scheduleCallback(callId: string, dto: ScheduleCallbackDto) {
    const call = this.requireLive(await this.loadCall(callId));
    const when = dto.when?.trim();
    await this.createTask(call, {
      title: 'Call back customer (asked on AI helpline)',
      description: `${when ? `Customer asked: "${when}". ` : ''}Call ${call.callerPhone ?? 'the number that called'}.`,
      type: TaskType.CALL,
      priority: TaskPriority.HIGH,
      dueDate: null,
    });
    return { ok: true };
  }

  async recordOptOut(callId: string, now = new Date()) {
    const call = this.requireVerified(await this.loadCall(callId));
    // Opt-out is immediate and covers every kind of call, as on renewal calls.
    for (const purpose of [ConsentPurpose.SERVICE_CALLS, ConsentPurpose.PROMOTIONAL_CALLS]) {
      await this.prisma.contactConsent.upsert({
        where: { contactId_purpose: { contactId: call.contact.id, purpose } },
        create: { companyId: call.companyId, contactId: call.contact.id, purpose, status: ConsentStatus.REVOKED, source: 'VOICE_BOT' },
        update: { status: ConsentStatus.REVOKED, source: 'VOICE_BOT', recordedAt: now },
      });
    }
    return { ok: true };
  }

  // ------------------------------------------------------------------ events

  async handleEvent(callId: string, event: InboundVoiceEventDto, now = new Date()) {
    const call = await this.loadCall(callId);
    if (call.status !== VoiceCallStatus.IN_PROGRESS) return { ignored: true, status: call.status };
    if (event.type !== 'CALL_ENDED') return { ok: true }; // answered / verified: already recorded by the CRM

    // A verification failure recorded by the CRM wins over whatever the bot reports.
    const outcome = call.outcome === VoiceCallOutcome.VERIFICATION_FAILED
      ? VoiceCallOutcome.VERIFICATION_FAILED
      : event.outcome ?? VoiceCallOutcome.NO_OUTCOME;
    // Until live transfer to a person exists (no telephony yet), a caller who was promised
    // a person gets an urgent call back instead.
    const needsPerson = outcome === VoiceCallOutcome.TRANSFERRED || outcome === VoiceCallOutcome.VERIFICATION_FAILED;
    const taskCode = needsPerson ? await this.numbering.generateNext('TSK') : null;
    const assignee = needsPerson ? await this.assigneeFor(call) : null;
    const actions = (event.actions ?? []).map((a) => a.type).join(', ');

    const claimed = await this.prisma.$transaction(async (tx) => {
      const res = await tx.voiceCall.updateMany({
        where: { id: call.id, status: VoiceCallStatus.IN_PROGRESS },
        data: {
          status: VoiceCallStatus.COMPLETED,
          outcome,
          endedAt: now,
          durationSeconds: event.durationSeconds,
          modelVersion: event.modelVersion,
          failureReason: event.reason?.slice(0, 200),
        },
      });
      if (res.count !== 1) return false;

      if (event.turns?.length) {
        await tx.voiceCallTurn.createMany({
          data: event.turns.map((t) => ({
            voiceCallId: call.id, seq: t.seq, speaker: t.speaker, text: t.text, toolName: t.toolName,
            safetyFlags: t.safetyFlags ?? [], latencyMs: t.latencyMs,
          })),
          skipDuplicates: true,
        });
      }
      await tx.callLog.create({
        data: {
          contactId: call.verified ? call.contactId : null, // only on the timeline of a verified caller
          callType: 'INBOUND',
          callOutcome: CALL_LOG_OUTCOME[outcome],
          durationSeconds: event.durationSeconds ?? 0,
          source: CallSource.AI,
          voiceCallId: call.id,
          notes: `AI helpline call: ${outcome}${actions ? ` (done: ${actions})` : ''}`,
        },
      });
      if (needsPerson && taskCode) {
        await tx.task.create({
          data: {
            taskCode,
            title: 'URGENT: call back customer who asked for a person on the AI helpline',
            description: `Reason: ${event.reason ?? 'not given'}. Call ${call.callerPhone ?? 'the number that called'}. `
              + `See AI call ${call.id} for the transcript.`,
            type: TaskType.CALL,
            priority: TaskPriority.URGENT,
            status: TaskStatus.PENDING,
            dueDate: now,
            assignedToId: assignee,
            customerId: call.verified ? call.contact?.customer?.id ?? null : null,
          },
        });
      }
      return true;
    });
    if (!claimed) return { ignored: true };
    this.logger.log(`Helpline call ${call.id} completed with outcome ${outcome}`);
    return { ok: true, outcome };
  }

  // ------------------------------------------------------------------ helpers

  private async loadCall(callId: string) {
    const call = await this.prisma.voiceCall.findUnique({
      where: { id: callId },
      include: {
        company: { select: { name: true } },
        contact: { select: { id: true, companyId: true, firstName: true, dateOfBirth: true, customer: { select: { id: true } } } },
        agent: { select: { userId: true, user: { select: { firstName: true } } } },
      },
    });
    // Helpline calls only, and the contact must belong to the call's company.
    if (!call || call.direction !== VoiceCallDirection.INBOUND || (call.contact && call.contact.companyId !== call.companyId)) {
      throw new NotFoundException('Voice call not found');
    }
    return call;
  }

  private requireLive<T extends LoadedCall>(call: T): T {
    if (call.status !== VoiceCallStatus.IN_PROGRESS) throw new ForbiddenException('This call has ended');
    return call;
  }

  private requireVerified(call: LoadedCall) {
    this.requireLive(call);
    if (!call.verified || !call.contact) throw new ForbiddenException('The caller has not been verified');
    return { ...call, contact: call.contact };
  }

  /**
   * Who gets a task from this call: the customer's advisor once the caller is verified,
   * otherwise the helpline's fallback staff member (only if they belong to the same company
   * and are not deleted), otherwise nobody.
   */
  private async assigneeFor(call: LoadedCall): Promise<string | null> {
    const advisor = call.verified ? call.agent?.userId ?? null : null;
    if (advisor) return advisor;
    const fallback = helplineFallbackUserId();
    if (!fallback) return null;
    const user = await this.prisma.user.findFirst({
      where: { id: fallback, companyId: call.companyId, deletedAt: null },
      select: { id: true },
    });
    if (!user) this.logger.warn('VOICE_HELPLINE_FALLBACK_USER_ID is not a user of the helpline company; task left unassigned');
    return user?.id ?? null;
  }

  /** Appointment times already in the advisor's diary (open MEETING and CALL tasks). */
  private async takenSlots(companyId: string, agentUserId: string | null, now: Date): Promise<Set<number>> {
    if (!agentUserId) return new Set();
    const tasks = await this.prisma.task.findMany({
      where: {
        assignedToId: agentUserId,
        assignedTo: { companyId },
        deletedAt: null,
        type: { in: [TaskType.MEETING, TaskType.CALL] },
        status: { in: [TaskStatus.PENDING, TaskStatus.IN_PROGRESS] },
        dueDate: { gte: now, lte: new Date(now.getTime() + 31 * 86_400_000) },
      },
      select: { dueDate: true },
    });
    return new Set(tasks.map((t) => t.dueDate!.getTime()));
  }

  /** A task for the advisor; linked to the customer only once they are verified. */
  private async createTask(
    call: LoadedCall,
    data: { title: string; description: string; type: TaskType; priority: TaskPriority; dueDate: Date | null },
  ) {
    const assignee = await this.assigneeFor(call);
    const taskCode = await this.numbering.generateNext('TSK');
    return this.prisma.task.create({
      data: {
        taskCode,
        ...data,
        description: `${data.description}\nSee AI helpline call ${call.id} for the transcript.`,
        status: TaskStatus.PENDING,
        assignedToId: assignee,
        customerId: call.verified ? call.contact?.customer?.id ?? null : null,
      },
      select: { taskCode: true },
    });
  }
}
