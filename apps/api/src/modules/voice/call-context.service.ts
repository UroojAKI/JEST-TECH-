import { Injectable, NotFoundException } from '@nestjs/common';
import { VoiceCallDirection, VoiceCallOutcome, VoiceCallStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

export const MAX_VERIFY_ATTEMPTS = 2;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export type VerificationMethod = 'YEAR_OF_BIRTH' | 'VEHICLE_LAST4';

export interface VerifyAnswer {
  yearOfBirth?: string;
  vehicleLast4?: string;
}

const alnum = (s: string) => s.replace(/[^0-9a-z]/gi, '').toUpperCase();
const last4 = (s: string | null | undefined) => (s ? alnum(s).slice(-4) : undefined);
const istDate = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/**
 * Builds the minimal per-call payload for the voice bot (design section 8).
 *
 * Never included: PAN, Aadhaar, address, email, medical data, full policy number,
 * date of birth, full phone number. Policy facts are only released after the CRM
 * has verified the customer's identity answer itself.
 */
@Injectable()
export class CallContextService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The live renewal call an Exotel stream belongs to: by Exotel's CallSid (stored when the
   * call was placed). If none, the one call to the stream's number placed in the last
   * 15 minutes; two or more such calls count as none, rather than guessing.
   */
  async findLiveOutbound(providerCallId: string, phones: string[]): Promise<{ id: string; language: string }> {
    const live = [VoiceCallStatus.DIALING, VoiceCallStatus.IN_PROGRESS];
    const bySid = await this.prisma.voiceCall.findFirst({
      where: { providerCallId, direction: VoiceCallDirection.OUTBOUND, status: { in: live } },
      select: { id: true, language: true },
    });
    if (bySid) return bySid;

    const wanted = new Set(phones.map((p) => p.replace(/\D/g, '').slice(-10)).filter((p) => p.length === 10));
    if (wanted.size) {
      const recent = await this.prisma.voiceCall.findMany({
        where: {
          direction: VoiceCallDirection.OUTBOUND,
          status: { in: live },
          createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) },
        },
        select: { id: true, language: true, contact: { select: { phone: true } } },
        take: 200,
      });
      const matches = recent.filter((c) => wanted.has((c.contact?.phone ?? '').replace(/\D/g, '').slice(-10)));
      if (matches.length === 1) return { id: matches[0].id, language: matches[0].language };
    }
    throw new NotFoundException('Voice call not found');
  }

  private async loadCall(callId: string) {
    const call = await this.prisma.voiceCall.findUnique({
      where: { id: callId },
      include: {
        company: { select: { name: true } },
        contact: { select: { firstName: true, dateOfBirth: true } },
        policy: {
          select: {
            policyNumber: true,
            expiryDate: true,
            vehicleId: true,
            companyId: true,
            vehicle: { select: { registrationNumber: true } },
            quotation: { select: { insurerName: true, productType: true, healthPlanCategory: true } },
          },
        },
        scriptVersion: { select: { version: true, content: true } },
      },
    });
    // Defence in depth: the call, its policy and its tenant must agree. Helpline calls
    // (no single policy) use InboundCallService instead.
    if (
      !call ||
      call.direction !== VoiceCallDirection.OUTBOUND ||
      !call.policy ||
      !call.contact ||
      call.policy.companyId !== call.companyId
    ) {
      throw new NotFoundException('Voice call not found');
    }
    return { ...call, policy: call.policy, contact: call.contact };
  }

  private verificationMethod(call: Awaited<ReturnType<CallContextService['loadCall']>>): VerificationMethod | null {
    if (call.policy.vehicleId && last4(call.policy.vehicle?.registrationNumber)) return 'VEHICLE_LAST4';
    if (call.contact.dateOfBirth) return 'YEAR_OF_BIRTH';
    return null;
  }

  async buildContext(callId: string) {
    const call = await this.loadCall(callId);
    const isMotor = Boolean(call.policy.vehicleId);
    const method = this.verificationMethod(call);

    const base = {
      call_id: call.id,
      campaign_type: call.campaignType,
      language: call.language,
      broker: call.company.name,
      customer_first_name: call.contact.firstName,
      verification: {
        method,
        verified: call.verified,
        attempts_left: Math.max(0, MAX_VERIFY_ATTEMPTS - call.verifyAttempts),
      },
      script_version: call.scriptVersion?.version ?? null,
    };
    if (!call.verified) return base;

    const script = (call.scriptVersion?.content ?? {}) as { approvedBenefits?: unknown };
    return {
      ...base,
      policy: {
        insurer: call.policy.quotation?.insurerName ?? null,
        line_of_business: isMotor ? 'MOTOR' : call.policy.quotation?.healthPlanCategory ? 'HEALTH' : null,
        product: call.policy.quotation?.productType ?? null,
        policy_number_last4: last4(call.policy.policyNumber) ?? null,
        vehicle_reg_last4: isMotor ? last4(call.policy.vehicle?.registrationNumber) ?? null : null,
        expiry_date: istDate(call.policy.expiryDate),
        // No renewal quote is stored in the CRM yet. Last year's premium must never be
        // presented as the renewal price, so the bot says the advisor will confirm.
        renewal_premium_inr: null,
      },
      approved_benefits: Array.isArray(script.approvedBenefits) ? script.approvedBenefits.slice(0, 3) : [],
    };
  }

  /** Checks the customer's identity answer in the CRM; the bot never sees the real value. */
  async verify(callId: string, answer: VerifyAnswer) {
    const call = await this.loadCall(callId);
    if (call.verified) return { verified: true, attemptsLeft: MAX_VERIFY_ATTEMPTS - call.verifyAttempts };
    if (call.verifyAttempts >= MAX_VERIFY_ATTEMPTS) return { verified: false, attemptsLeft: 0 };

    const method = this.verificationMethod(call);
    let ok = false;
    if (method === 'VEHICLE_LAST4' && answer.vehicleLast4) {
      ok = alnum(answer.vehicleLast4) === last4(call.policy.vehicle?.registrationNumber);
    } else if (method === 'YEAR_OF_BIRTH' && answer.yearOfBirth && call.contact.dateOfBirth) {
      ok = answer.yearOfBirth.trim() === istDate(call.contact.dateOfBirth).slice(0, 4);
    }

    const attempts = call.verifyAttempts + 1;
    const exhausted = !ok && attempts >= MAX_VERIFY_ATTEMPTS;
    await this.prisma.voiceCall.update({
      where: { id: call.id },
      data: {
        verifyAttempts: attempts,
        verified: ok,
        ...(exhausted ? { outcome: VoiceCallOutcome.VERIFICATION_FAILED } : {}),
        ...(ok && call.status === VoiceCallStatus.DIALING ? { status: VoiceCallStatus.IN_PROGRESS } : {}),
      },
    });
    return { verified: ok, attemptsLeft: Math.max(0, MAX_VERIFY_ATTEMPTS - attempts) };
  }
}
