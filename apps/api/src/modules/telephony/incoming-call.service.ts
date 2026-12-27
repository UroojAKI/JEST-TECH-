import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  NotificationPriority,
  NotificationType,
  Prisma,
  RoleType,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { RecordingArchiveService } from './recording-archive.service';

export type IncomingCallEvent = 'popup' | 'completed' | 'missed';
export const INCOMING_CALL_EVENTS: IncomingCallEvent[] = [
  'popup',
  'completed',
  'missed',
];

/** How long a ringing call keeps showing as a pop-up on the agent's screen */
const POPUP_WINDOW_MS = 90 * 1000;

/**
 * Handles calls that customers make TO our ExoPhone (through the IVR).
 *
 * Exotel calls these events (configured in the Exotel flow builder):
 *  - popup     → Connect applet "Create popup" URL: an agent's phone is ringing
 *  - completed → Passthru in "After the call conversation ends"
 *  - missed    → Passthru in "If nobody answers"
 */
@Injectable()
export class IncomingCallService {
  private readonly logger = new Logger(IncomingCallService.name);
  private readonly notifiedMissedCallIds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly recordings: RecordingArchiveService,
  ) {}

  async handle(
    event: IncomingCallEvent,
    params: Record<string, unknown>,
  ): Promise<void> {
    // Log only the parameter names (never phone numbers) to help setup
    this.logger.log(
      `Exotel ${event} event, params: ${Object.keys(params).join(', ')}`,
    );

    const callSid = this.param(params, 'CallSid', 'callSid');
    if (!callSid) {
      this.logger.warn(`Exotel ${event} event without CallSid`);
      return;
    }

    const callerNumber = this.param(params, 'CallFrom', 'From');
    const agentNumber = this.param(
      params,
      'DialWhomNumber',
      'AgentPhoneNumber',
      'DialWhom',
    );
    const ivrOption = this.digits(this.param(params, 'digits', 'Digits'));

    const existing = await this.prisma.callLog.findUnique({
      where: { providerCallSid: callSid },
      select: { id: true, leadId: true, contactId: true, callOutcome: true },
    });
    const agent = agentNumber ? await this.findUserByPhone(agentNumber) : null;

    const update: Prisma.CallLogUncheckedUpdateInput = {};
    if (agent) update.userId = agent.id;
    if (agentNumber) update.toNumber = agentNumber;
    if (callerNumber) update.fromNumber = callerNumber;
    if (ivrOption) update.ivrOption = ivrOption;

    if (event === 'popup') {
      update.callStatus = 'ringing';
    } else if (event === 'completed') {
      const recordingUrl = this.param(params, 'RecordingUrl');
      const startedAt = this.parseExotelTime(this.param(params, 'StartTime'));
      update.callOutcome = 'CONNECTED';
      update.callStatus = 'completed';
      update.durationSeconds =
        Number(
          this.param(params, 'DialCallDuration', 'ConversationDuration'),
        ) || 0;
      update.endedAt =
        this.parseExotelTime(this.param(params, 'EndTime')) ?? new Date();
      if (startedAt) update.startedAt = startedAt;
      if (recordingUrl) {
        update.recordingUrl = recordingUrl;
        update.recordingExpiresAt = this.recordings.expiryFor(
          startedAt ?? new Date(),
        );
      }
    } else {
      update.callOutcome = 'NO_ANSWER';
      update.callStatus = 'missed';
      update.endedAt = new Date();
    }

    let callLogId: string;
    let leadId: string | null = null;
    if (existing) {
      if ((!existing.leadId || !existing.contactId) && callerNumber) {
        const caller = await this.findCaller(callerNumber);
        if (caller) {
          if (!existing.leadId && caller.leadId) update.leadId = caller.leadId;
          if (!existing.contactId && caller.contactId) update.contactId = caller.contactId;
          leadId = caller.leadId ?? existing.leadId;
        }
      }
      await this.prisma.callLog.update({
        where: { id: existing.id },
        data: update,
      });
      callLogId = existing.id;
      leadId = leadId ?? existing.leadId;
    } else {
      const caller = callerNumber ? await this.findCaller(callerNumber) : null;
      try {
        const created = await this.prisma.callLog.create({
          data: {
            ...(update as Prisma.CallLogUncheckedCreateInput),
            providerCallSid: callSid,
            provider: 'EXOTEL',
            callType: 'INBOUND',
            callOutcome:
              (update.callOutcome as string | undefined) ?? 'INITIATED',
            fromNumber: callerNumber,
            leadId: caller?.leadId ?? null,
            contactId: caller?.contactId ?? null,
            startedAt: (update.startedAt as Date | undefined) ?? new Date(),
          },
          select: { id: true, leadId: true },
        });
        callLogId = created.id;
        leadId = created.leadId;
      } catch (err) {
        // Two events for the same call arrived at the same moment
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          return this.handle(event, params);
        }
        throw err;
      }
    }

    if (event === 'completed' && update.recordingUrl) {
      this.recordings.archiveInBackground(callLogId);
    }

    // A missed call on a known lead → "call back" task for the lead's owner
    if (
      event === 'missed' &&
      existing?.callOutcome !== 'NO_ANSWER'
    ) {
      if (leadId) {
        await this.createCallbackTask(leadId, callerNumber);
      }
      await this.notifyMissedCall({
        callLogId,
        providerCallSid: callSid,
        callerNumber,
        leadId,
        contactId: update.contactId as string | undefined,
        userId: (update.userId as string | undefined) ?? agent?.id ?? null,
      });
    }
  }

  /** Ringing incoming calls for this agent (shown as a pop-up) */
  async activeForAgent(userId: string) {
    const calls = await this.prisma.callLog.findMany({
      where: {
        userId,
        callType: 'INBOUND',
        callStatus: 'ringing',
        createdAt: { gte: new Date(Date.now() - POPUP_WINDOW_MS) },
      },
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: {
        id: true,
        createdAt: true,
        fromNumber: true,
        ivrOption: true,
        contactId: true,
        lead: {
          select: {
            id: true,
            leadCode: true,
            title: true,
            contact: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    return Promise.all(
      calls.map(async (c) => {
        let leadData: {
          id: string;
          leadCode: string;
          title: string;
          customerName: string;
        } | null = null;
        if (c.lead) {
          leadData = {
            id: c.lead.id,
            leadCode: c.lead.leadCode,
            title: c.lead.title,
            customerName:
              `${c.lead.contact.firstName} ${c.lead.contact.lastName}`.trim(),
          };
        } else if (c.contactId && this.prisma.contact?.findUnique) {
          const contact = await this.prisma.contact.findUnique({
            where: { id: c.contactId },
            select: { firstName: true, lastName: true },
          });
          if (contact) {
            leadData = {
              id: '',
              leadCode: '',
              title: '',
              customerName: `${contact.firstName} ${contact.lastName}`.trim(),
            };
          }
        }

        return {
          id: c.id,
          createdAt: c.createdAt,
          fromNumber: c.fromNumber,
          ivrOption: c.ivrOption,
          lead: leadData,
        };
      }),
    );
  }

  /**
   * Active incoming (ringing) and outgoing (initiating/connecting) calls within 90s
   * for the global live call popup. Back Office and Admin also see unassigned incoming calls.
   */
  async activeCallsForUser(user: {
    id: string;
    companyId?: string | null;
    organizationId?: string | null;
    role?: RoleType | string;
    roles?: Array<RoleType | string>;
  }) {
    const roles = (user.roles?.length ? user.roles : [user.role])
      .filter(Boolean)
      .map((r) => String(r).toUpperCase());
    const isBackOfficeOrAdmin =
      roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE);
    const companyId = user.companyId || user.organizationId || undefined;
    const windowStart = new Date(Date.now() - POPUP_WINDOW_MS);

    const calls = await this.prisma.callLog.findMany({
      where: {
        createdAt: { gte: windowStart },
        endedAt: null,
        OR: [
          {
            callType: 'INBOUND',
            callStatus: 'ringing',
            ...(isBackOfficeOrAdmin
              ? {
                  OR: [
                    { userId: user.id },
                    {
                      userId: null,
                      ...(companyId
                        ? {
                            OR: [{ lead: { companyId } }, { leadId: null }],
                          }
                        : {}),
                    },
                  ],
                }
              : { userId: user.id }),
          },
          {
            callType: 'OUTBOUND',
            userId: user.id,
            callOutcome: 'INITIATED',
            OR: [
              { callStatus: null },
              {
                callStatus: {
                  notIn: ['completed', 'busy', 'no-answer', 'failed', 'canceled'],
                },
              },
            ],
          },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 4,
      select: {
        id: true,
        createdAt: true,
        startedAt: true,
        callType: true,
        callStatus: true,
        fromNumber: true,
        toNumber: true,
        ivrOption: true,
        contactId: true,
        lead: {
          select: {
            id: true,
            leadCode: true,
            title: true,
            contact: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    const resolved = await Promise.all(
      calls.map(async (c: any) => {
        const direction: 'INBOUND' | 'OUTBOUND' =
          String(c.callType || '').toUpperCase() === 'OUTBOUND'
            ? 'OUTBOUND'
            : 'INBOUND';
        const phoneNumber =
          direction === 'OUTBOUND'
            ? c.toNumber || null
            : c.fromNumber || null;

        let leadData: {
          id: string;
          leadCode: string;
          title: string;
          customerName: string;
        } | null = null;
        if (c.lead) {
          leadData = {
            id: c.lead.id,
            leadCode: c.lead.leadCode,
            title: c.lead.title,
            customerName:
              `${c.lead.contact?.firstName || ''} ${c.lead.contact?.lastName || ''}`.trim(),
          };
        } else if (c.contactId && this.prisma.contact?.findUnique) {
          const contact = await this.prisma.contact.findUnique({
            where: { id: c.contactId },
            select: { firstName: true, lastName: true, companyId: true },
          });
          if (companyId && contact?.companyId && contact.companyId !== companyId) {
            return null;
          }
          if (contact) {
            leadData = {
              id: '',
              leadCode: '',
              title: '',
              customerName: `${contact.firstName || ''} ${contact.lastName || ''}`.trim(),
            };
          }
        }

        let counterpartyName = leadData?.customerName || '';
        if (!counterpartyName && phoneNumber && direction === 'OUTBOUND') {
          const teamMember = await this.findTeamMemberNameByPhone(
            phoneNumber,
            companyId,
          );
          if (teamMember) {
            counterpartyName = teamMember;
          }
        }
        if (!counterpartyName && phoneNumber) {
          counterpartyName = await this.findCustomerNameByPhone(
            phoneNumber,
            companyId,
          );
        }

        return {
          id: c.id,
          createdAt: c.createdAt,
          startedAt: c.startedAt || c.createdAt,
          callType: direction,
          callStatus: c.callStatus || (direction === 'OUTBOUND' ? 'initiating' : 'ringing'),
          phoneNumber,
          fromNumber: c.fromNumber || null,
          toNumber: c.toNumber || null,
          counterpartyName: counterpartyName || null,
          ivrOption: c.ivrOption || null,
          lead: leadData,
        };
      }),
    );
    return resolved.filter((item): item is NonNullable<typeof item> => item !== null);
  }

  /**
   * Creates or increments an unread grouped MISSED_CALL notification per caller
   * so users immediately see who tried to call and how many missed calls occurred.
   */
  async notifyMissedCall(params: {
    callLogId: string;
    providerCallSid?: string | null;
    callerNumber?: string | null;
    leadId?: string | null;
    contactId?: string | null;
    userId?: string | null;
    occurredAt?: Date | null;
  }): Promise<void> {
    if (
      typeof this.prisma.notification?.findFirst !== 'function' ||
      typeof this.prisma.notification?.create !== 'function'
    ) {
      return;
    }

    const dedupeToken = params.providerCallSid || params.callLogId;
    if (dedupeToken && this.notifiedMissedCallIds.has(dedupeToken)) {
      return;
    }
    if (dedupeToken) {
      this.notifiedMissedCallIds.add(dedupeToken);
      if (this.notifiedMissedCallIds.size > 1000) {
        const first = this.notifiedMissedCallIds.values().next().value;
        if (first) this.notifiedMissedCallIds.delete(first);
      }
    }

    const companyId = this.config.get<string>('EXOTEL_COMPANY_ID');
    const cleanPhone = params.callerNumber?.trim() || '';
    const last10Digits = cleanPhone ? this.last10(cleanPhone) : null;
    const callerKey = last10Digits || cleanPhone || params.callLogId;

    let leadInfo: {
      companyId?: string | null;
      assignedToId?: string | null;
      createdById?: string | null;
      contact?: { firstName?: string | null; lastName?: string | null; companyId?: string | null } | null;
    } | null = null;
    if (params.leadId && typeof this.prisma.lead?.findUnique === 'function') {
      leadInfo = await this.prisma.lead.findUnique({
        where: { id: params.leadId },
        select: {
          companyId: true,
          assignedToId: true,
          createdById: true,
          contact: { select: { firstName: true, lastName: true, companyId: true } },
        },
      });
    }

    let contactInfo: {
      companyId?: string | null;
      firstName?: string | null;
      lastName?: string | null;
    } | null = null;
    if (
      !leadInfo?.contact &&
      params.contactId &&
      typeof this.prisma.contact?.findUnique === 'function'
    ) {
      contactInfo = await this.prisma.contact.findUnique({
        where: { id: params.contactId },
        select: { companyId: true, firstName: true, lastName: true },
      });
    }

    const resolvedCompanyId =
      leadInfo?.companyId ||
      leadInfo?.contact?.companyId ||
      contactInfo?.companyId ||
      companyId ||
      undefined;

    let callerName = leadInfo?.contact
      ? `${leadInfo.contact.firstName || ''} ${leadInfo.contact.lastName || ''}`.trim()
      : contactInfo
        ? `${contactInfo.firstName || ''} ${contactInfo.lastName || ''}`.trim()
        : '';

    if (!callerName && cleanPhone) {
      callerName = await this.findCustomerNameByPhone(
        cleanPhone,
        resolvedCompanyId,
      );
    }

    const displayCaller = callerName || cleanPhone || 'Unknown caller';
    const recipientSet = new Set<string>();
    const assignedAgentUserId =
      params.userId || leadInfo?.assignedToId || leadInfo?.createdById || null;

    if (assignedAgentUserId) {
      recipientSet.add(assignedAgentUserId);
    } else if (typeof this.prisma.user?.findMany === 'function') {
      const staff = await this.prisma.user.findMany({
        where: {
          deletedAt: null,
          status: 'ACTIVE',
          ...(resolvedCompanyId ? { companyId: resolvedCompanyId } : {}),
          role: { type: { in: [RoleType.ADMIN, RoleType.BACK_OFFICE] } },
        },
        select: { id: true },
      });
      for (const s of staff) {
        if (s?.id) recipientSet.add(s.id);
      }
    }

    if (recipientSet.size === 0) return;

    const occurredAt = params.occurredAt || new Date();
    const actionUrl = last10Digits
      ? `/calls?type=MISSED&phone=${encodeURIComponent(last10Digits)}`
      : '/calls?type=MISSED';

    for (const recipientId of recipientSet) {
      const existingUnread = await this.prisma.notification.findFirst({
        where: {
          userId: recipientId,
          entityType: 'MISSED_CALL',
          entityId: callerKey,
          isRead: false,
        },
        orderBy: { createdAt: 'desc' },
      });

      const prevCountMatch = existingUnread?.title?.match(/^(\d+)\s+missed call/i);
      const nextCount = existingUnread
        ? prevCountMatch
          ? Number(prevCountMatch[1]) + 1
          : 2
        : 1;

      const title =
        nextCount === 1
          ? `Missed call from ${displayCaller}`
          : `${nextCount} missed calls from ${displayCaller}`;
      const numberHint =
        cleanPhone && callerName ? ` (${cleanPhone})` : '';
      const message =
        nextCount === 1
          ? `${displayCaller}${numberHint} tried calling and nobody answered.`
          : `${displayCaller}${numberHint} tried calling (${nextCount} missed calls).`;

      if (existingUnread && typeof this.prisma.notification?.update === 'function') {
        await this.prisma.notification.update({
          where: { id: existingUnread.id },
          data: {
            title,
            message,
            priority:
              nextCount >= 2
                ? NotificationPriority.HIGH
                : NotificationPriority.MEDIUM,
            actionUrl,
            color: 'rose',
            icon: 'phone-missed',
            createdAt: occurredAt,
          },
        });
      } else {
        await this.prisma.notification.create({
          data: {
            userId: recipientId,
            title,
            message,
            type: NotificationType.SYSTEM,
            priority: NotificationPriority.MEDIUM,
            entityType: 'MISSED_CALL',
            entityId: callerKey,
            actionUrl,
            color: 'rose',
            icon: 'phone-missed',
            createdAt: occurredAt,
          },
        });
      }
    }
  }

  private async findCustomerNameByPhone(
    number: string,
    companyId?: string,
  ): Promise<string> {
    const last10 = this.last10(number);
    if (!last10) return '';

    if (typeof (this.prisma as any).customer?.findFirst === 'function') {
      const customer = await (this.prisma as any).customer.findFirst({
        where: {
          deletedAt: null,
          mobile: { endsWith: last10 },
          ...(companyId ? { companyId } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        select: { firstName: true, lastName: true },
      });
      const name = customer
        ? `${customer.firstName || ''} ${customer.lastName || ''}`.trim()
        : '';
      if (name) return name;
    }

    if (typeof this.prisma.contact?.findFirst === 'function') {
      const contact = await this.prisma.contact.findFirst({
        where: {
          deletedAt: null,
          OR: [
            { phone: { endsWith: last10 } },
            { alternatePhone: { endsWith: last10 } },
          ],
          ...(companyId ? { companyId } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        select: { firstName: true, lastName: true },
      });
      const name = contact
        ? `${contact.firstName || ''} ${contact.lastName || ''}`.trim()
        : '';
      if (name) return name;
    }

    return '';
  }

  private async findTeamMemberNameByPhone(
    number: string,
    companyId?: string,
  ): Promise<string> {
    const last10 = this.last10(number);
    if (!last10 || typeof this.prisma.user?.findFirst !== 'function') return '';
    const user = await this.prisma.user.findFirst({
      where: {
        phone: { endsWith: last10 },
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
      },
      select: { firstName: true, lastName: true },
    });
    return user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : '';
  }

  /** Matches the caller's number to a contact and their latest lead */
  async findCaller(number: string) {
    const last10 = this.last10(number);
    if (!last10) return null;
    const companyId = this.config.get<string>('EXOTEL_COMPANY_ID');

    let contact = await this.prisma.contact.findFirst({
      where: {
        deletedAt: null,
        OR: [
          { phone: { endsWith: last10 } },
          { alternatePhone: { endsWith: last10 } },
        ],
        ...(companyId ? { companyId } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });

    if (!contact && (this.prisma as any).customer?.findFirst) {
      const customer = await (this.prisma as any).customer.findFirst({
        where: {
          mobile: { endsWith: last10 },
          ...(companyId ? { companyId } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        select: { id: true, contactId: true },
      });
      if (customer?.contactId) {
        contact = { id: customer.contactId };
      }
    }
    if (!contact) return null;

    const lead = await this.prisma.lead.findFirst({
      where: { contactId: contact.id, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      select: { id: true },
    });
    return { contactId: contact.id, leadId: lead?.id ?? null };
  }

  /** The CRM user (agent) with this phone number, in the company that owns Exotel */
  async findUserByPhone(number: string) {
    const last10 = this.last10(number);
    if (!last10) return null;
    const companyId = this.config.get<string>('EXOTEL_COMPANY_ID');
    return this.prisma.user.findFirst({
      where: {
        phone: { endsWith: last10 },
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
      },
      select: { id: true },
    });
  }

  /** "Call back" task for the lead's owner after a missed incoming call */
  async createCallbackTask(leadId: string, callerNumber?: string) {
    const lead = await this.prisma.lead.findUnique({
      where: { id: leadId },
      select: { assignedToId: true, createdById: true },
    });
    await this.prisma.activity.create({
      data: {
        leadId,
        type: 'CALL',
        subject: 'Call back: missed incoming call',
        description: callerNumber
          ? `Customer called from ${callerNumber} and nobody answered.`
          : 'Customer called and nobody answered.',
        dueDate: new Date(),
        assignedToId: lead?.assignedToId ?? lead?.createdById ?? null,
      },
    });
  }

  private param(
    params: Record<string, unknown>,
    ...names: string[]
  ): string | undefined {
    for (const name of names) {
      const value = params[name];
      if (typeof value === 'string' && value.trim() !== '') {
        return value.trim();
      }
    }
    return undefined;
  }

  /** Exotel sends the pressed key with quotes, e.g. "1" → 1 */
  private digits(value?: string): string | undefined {
    const cleaned = value?.replace(/[^0-9*#]/g, '');
    return cleaned ? cleaned : undefined;
  }

  private last10(number: string): string | null {
    const digits = number.replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : null;
  }

  /** Exotel sends "2026-11-12 14:05:00" in Indian time */
  private parseExotelTime(value?: string): Date | undefined {
    if (!value) return undefined;
    const date = new Date(`${value.replace(' ', 'T')}+05:30`);
    return isNaN(date.getTime()) ? undefined : date;
  }
}
