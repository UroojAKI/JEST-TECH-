import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, RoleType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ResourceAuthorizationService } from '../../common/services/resource-authorization.service';
import type { ActorContext } from '../../common/interfaces/actor-context.interface';
import { RecordingArchiveService } from './recording-archive.service';

export interface CallHistoryItem {
  id: string;
  createdAt: Date;
  callType: string;
  callOutcome: string;
  callStatus: string | null;
  provider: string | null;
  durationSeconds: number;
  startedAt: Date | null;
  endedAt: Date | null;
  toNumber: string | null;
  fromNumber: string | null;
  notes: string | null;
  /** The agent's name; null when no CRM user has the agent's number (or nobody answered) */
  agentName: string | null;
  /** The agent's phone number (incoming: who answered) */
  agentNumber: string | null;
  /** The customer's name from the CRM; null when the number is not in the CRM */
  customerName: string | null;
  /** The customer's phone number */
  customerNumber: string | null;
  ivrOption: string | null;
  hasRecording: boolean;
}

/** A call on the "Call Logs" page — also shows which lead it belongs to */
export interface CallLogListItem extends CallHistoryItem {
  lead: { id: string; leadCode: string; customerName: string } | null;
}

export interface CallLogFilters {
  /** INBOUND, OUTBOUND or MISSED (incoming calls nobody answered) */
  type?: string;
  /** connected = talked; not_connected = missed / busy / failed */
  result?: string;
  /** Part of a phone number */
  phone?: string;
  /** First day, "YYYY-MM-DD" (Indian time) */
  from?: string;
  /** Last day, "YYYY-MM-DD" (Indian time), included */
  to?: string;
  /** Only calls handled by this CRM user */
  agentId?: string;
  /** known = the caller is a contact / lead in the CRM; unknown = not in the CRM */
  caller?: string;
  page?: number;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "2026-12-15" → that day's start (or end) in Indian time; null if not a real date */
function istDay(day: string | undefined, endOfDay: boolean): Date | null {
  if (!day || !DAY_RE.test(day)) return null;
  const date = new Date(`${day}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}+05:30`);
  return isNaN(date.getTime()) ? null : date;
}

const PAGE_SIZE = 25;

const CALL_SELECT = {
  id: true,
  createdAt: true,
  callType: true,
  callOutcome: true,
  callStatus: true,
  provider: true,
  durationSeconds: true,
  startedAt: true,
  endedAt: true,
  toNumber: true,
  notes: true,
  ivrOption: true,
  fromNumber: true,
  contactId: true,
  recordingUrl: true,
  recordingStorageKey: true,
  recordingDeletedAt: true,
  user: { select: { firstName: true, lastName: true } },
} satisfies Prisma.CallLogSelect;

type SelectedCall = Prisma.CallLogGetPayload<{ select: typeof CALL_SELECT }>;

/** Incoming calls nobody answered */
const MISSED_WHERE: Prisma.CallLogWhereInput = {
  callType: 'INBOUND',
  callOutcome: 'NO_ANSWER',
};

function last10(number?: string | null): string | null {
  const digits = (number ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

function fullName(person?: { firstName: string | null; lastName: string | null } | null): string | null {
  const name = `${person?.firstName ?? ''} ${person?.lastName ?? ''}`.trim();
  return name || null;
}

@Injectable()
export class CallHistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authz: ResourceAuthorizationService,
    private readonly recordings: RecordingArchiveService,
    private readonly config: ConfigService,
  ) {}

  /** Admin and back office see every call of their company */
  private seesAllCalls(user: ActorContext): boolean {
    const roles = user.roles?.length ? user.roles : [user.role];
    return roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE);
  }

  /**
   * Which calls this user may see:
   *  - Admin / back office: all calls of their company, including incoming
   *    calls from unknown numbers (not linked to any lead or agent)
   *  - Agent: their own calls and calls on leads they own
   */
  private callScope(user: ActorContext): Prisma.CallLogWhereInput {
    const companyId = user.companyId;
    // Unlinked incoming calls belong to the company that owns the Exotel account
    const ownsExotel =
      Boolean(companyId) &&
      this.config.get<string>('EXOTEL_COMPANY_ID') === companyId;

    const companyScope: Prisma.CallLogWhereInput = {
      OR: [
        { lead: { companyId } },
        { user: { companyId } },
        ...(ownsExotel ? [{ leadId: null, userId: null }] : []),
      ],
    };
    if (this.seesAllCalls(user)) return companyScope;

    return {
      AND: [
        companyScope,
        {
          OR: [
            { userId: user.userId },
            { lead: { assignedToId: user.userId } },
            { lead: { createdById: user.userId } },
          ],
        },
      ],
    };
  }

  /** All calls the user may see, newest first, 25 per page */
  async listCalls(user: ActorContext, filters: CallLogFilters) {
    // Scope + search + filters: shared by the list and the tab counts
    const base: Prisma.CallLogWhereInput[] = [this.callScope(user)];
    const digits = (filters.phone ?? '').replace(/\D/g, '').slice(-10);
    if (digits.length >= 3) {
      base.push({
        OR: [
          { fromNumber: { contains: digits } },
          { toNumber: { contains: digits } },
        ],
      });
    }
    const from = istDay(filters.from, false);
    const to = istDay(filters.to, true);
    if (from || to) {
      base.push({ createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });
    }
    if (filters.agentId && UUID_RE.test(filters.agentId)) {
      base.push({ userId: filters.agentId });
    }
    if (filters.caller === 'known') {
      base.push({ OR: [{ contactId: { not: null } }, { leadId: { not: null } }] });
    } else if (filters.caller === 'unknown') {
      base.push({ contactId: null, leadId: null });
    }

    const where: Prisma.CallLogWhereInput[] = [...base];
    if (filters.type === 'INBOUND' || filters.type === 'OUTBOUND') {
      where.push({ callType: filters.type });
    } else if (filters.type === 'MISSED') {
      where.push(MISSED_WHERE);
    }
    if (filters.result === 'connected') {
      where.push({ callOutcome: 'CONNECTED' });
    } else if (filters.result === 'not_connected') {
      where.push({ callOutcome: { in: ['NO_ANSWER', 'BUSY', 'FAILED'] } });
    }

    const page = Math.max(1, Math.floor(Number(filters.page) || 1));
    const [all, incoming, outgoing, missed] = await Promise.all([
      this.prisma.callLog.count({ where: { AND: base } }),
      this.prisma.callLog.count({ where: { AND: [...base, { callType: 'INBOUND' }] } }),
      this.prisma.callLog.count({ where: { AND: [...base, { callType: 'OUTBOUND' }] } }),
      this.prisma.callLog.count({ where: { AND: [...base, MISSED_WHERE] } }),
    ]);
    const [total, calls] = await Promise.all([
      this.prisma.callLog.count({ where: { AND: where } }),
      this.prisma.callLog.findMany({
        where: { AND: where },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          ...CALL_SELECT,
          lead: {
            select: {
              id: true,
              leadCode: true,
              contact: { select: { firstName: true, lastName: true } },
            },
          },
        },
      }),
    ]);

    const named = await this.withNames(user, calls);
    const items: CallLogListItem[] = calls.map((c, i) => ({
      ...named[i],
      lead: c.lead
        ? {
            id: c.lead.id,
            leadCode: c.lead.leadCode,
            customerName: fullName(c.lead.contact) ?? '',
          }
        : null,
    }));

    return {
      items,
      total,
      page,
      pageSize: PAGE_SIZE,
      counts: { all, incoming, outgoing, missed },
    };
  }

  /**
   * Calls with the people's names ("Hanumant → Urooj") instead of only
   * numbers. The customer is the call's contact, else its lead's contact,
   * else a CRM contact with that number; the agent is the call's user, else a
   * CRM user with that number. All lookups stay inside the viewer's company.
   */
  private async withNames(
    user: ActorContext,
    calls: (SelectedCall & { lead?: { contact: { firstName: string | null; lastName: string | null } | null } | null })[],
  ): Promise<CallHistoryItem[]> {
    const companyId = user.companyId;
    const numbersOf = (c: SelectedCall) => ({
      customer: c.callType === 'INBOUND' ? c.fromNumber : c.toNumber,
      agent: c.callType === 'INBOUND' ? c.toNumber : c.fromNumber,
    });

    // Contacts linked to the calls
    const contactIds = [...new Set(calls.map((c) => c.contactId).filter((id): id is string => Boolean(id)))];
    const linkedContacts = contactIds.length
      ? await this.prisma.contact.findMany({
          where: { id: { in: contactIds }, ...(companyId ? { companyId } : {}) },
          select: { id: true, firstName: true, lastName: true },
        })
      : [];
    const contactName = new Map(linkedContacts.map((c) => [c.id, fullName(c)]));

    // Numbers still without a name: look them up once each
    const unknownCustomers = new Set<string>();
    const unknownAgents = new Set<string>();
    for (const c of calls) {
      const { customer, agent } = numbersOf(c);
      const hasCustomer = (c.contactId && contactName.get(c.contactId)) || fullName(c.lead?.contact);
      const customerKey = last10(customer);
      if (!hasCustomer && customerKey) unknownCustomers.add(customerKey);
      const agentKey = last10(agent);
      if (!c.user && agentKey) unknownAgents.add(agentKey);
    }

    const customerByNumber = new Map<string, string>();
    if (companyId && unknownCustomers.size) {
      const found = await this.prisma.contact.findMany({
        where: {
          companyId,
          deletedAt: null,
          OR: [...unknownCustomers].flatMap((n) => [
            { phone: { endsWith: n } },
            { alternatePhone: { endsWith: n } },
          ]),
        },
        orderBy: { updatedAt: 'desc' },
        select: { firstName: true, lastName: true, phone: true, alternatePhone: true },
      });
      for (const contact of found) {
        const name = fullName(contact);
        for (const n of [last10(contact.phone), last10(contact.alternatePhone)]) {
          if (name && n && unknownCustomers.has(n) && !customerByNumber.has(n)) customerByNumber.set(n, name);
        }
      }
    }

    // Team members by number: agents, and the other side of calls to a team member
    const userNumbers = new Set([
      ...unknownAgents,
      ...[...unknownCustomers].filter((n) => !customerByNumber.has(n)),
    ]);
    const agentByNumber = new Map<string, string>();
    if (companyId && userNumbers.size) {
      const found = await this.prisma.user.findMany({
        where: {
          companyId,
          deletedAt: null,
          OR: [...userNumbers].map((n) => ({ phone: { endsWith: n } })),
        },
        select: { firstName: true, lastName: true, phone: true },
      });
      for (const agent of found) {
        const name = fullName(agent);
        const n = last10(agent.phone);
        if (name && n && !agentByNumber.has(n)) agentByNumber.set(n, name);
      }
    }

    return calls.map((c) => {
      const { customer, agent } = numbersOf(c);
      const customerKey = last10(customer);
      const agentKey = last10(agent);
      return this.toItem(c, {
        customerName:
          (c.contactId ? contactName.get(c.contactId) : null) ??
          fullName(c.lead?.contact) ??
          (customerKey ? customerByNumber.get(customerKey) ?? agentByNumber.get(customerKey) : undefined) ??
          null,
        agentName:
          fullName(c.user) ?? (agentKey ? agentByNumber.get(agentKey) : undefined) ?? null,
      });
    });
  }

  private toItem(
    c: SelectedCall,
    names: { customerName: string | null; agentName: string | null },
  ): CallHistoryItem {
    const inbound = c.callType === 'INBOUND';
    return {
      id: c.id,
      createdAt: c.createdAt,
      callType: c.callType,
      callOutcome: c.callOutcome,
      callStatus: c.callStatus,
      provider: c.provider,
      durationSeconds: c.durationSeconds,
      startedAt: c.startedAt,
      endedAt: c.endedAt,
      toNumber: c.toNumber,
      fromNumber: c.fromNumber,
      notes: c.notes,
      agentName: names.agentName,
      agentNumber: inbound ? c.toNumber : c.fromNumber,
      customerName: names.customerName,
      customerNumber: inbound ? c.fromNumber : c.toNumber,
      ivrOption: c.ivrOption,
      // The recording link itself is never sent to the browser
      hasRecording:
        !c.recordingDeletedAt && Boolean(c.recordingStorageKey || c.recordingUrl),
    };
  }

  /**
   * People for the "Agent" filter: admin / back office get every team member
   * of the company with a phone number (calls are matched by phone); an agent
   * only gets themselves.
   */
  async listCallAgents(user: ActorContext) {
    const users = await this.prisma.user.findMany({
      where: this.seesAllCalls(user)
        ? { companyId: user.companyId, deletedAt: null, phone: { not: null } }
        : { id: user.userId, companyId: user.companyId },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      select: { id: true, firstName: true, lastName: true },
      take: 500,
    });
    return users.map((u) => ({ id: u.id, name: fullName(u) ?? 'Unnamed user' }));
  }

  /** Loads the lead and checks the user is allowed to see it */
  async getAuthorizedLead(leadId: string, user: ActorContext) {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, deletedAt: null },
      select: {
        id: true,
        companyId: true,
        createdById: true,
        assignedToId: true,
        contactId: true,
        contact: { select: { phone: true } },
      },
    });
    if (!lead) {
      throw new NotFoundException('Lead not found');
    }
    this.authz.authorize(user, 'LEAD', 'READ', lead);
    return lead;
  }

  /** All calls for a lead (Exotel and manually logged), newest first */
  async listForLead(
    leadId: string,
    user: ActorContext,
  ): Promise<CallHistoryItem[]> {
    await this.getAuthorizedLead(leadId, user);

    const calls = await this.prisma.callLog.findMany({
      where: { leadId },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        ...CALL_SELECT,
        lead: { select: { contact: { select: { firstName: true, lastName: true } } } },
      },
    });

    return this.withNames(user, calls);
  }

  /** Downloads a call's recording after checking the user may see the call */
  async getRecording(callId: string, user: ActorContext) {
    const call = await this.prisma.callLog.findUnique({
      where: { id: callId },
      select: {
        leadId: true,
        recordingUrl: true,
        recordingStorageKey: true,
        recordingDeletedAt: true,
      },
    });
    if (
      !call ||
      call.recordingDeletedAt ||
      !(call.recordingStorageKey || call.recordingUrl)
    ) {
      throw new NotFoundException('Recording not found');
    }
    if (call.leadId) {
      await this.getAuthorizedLead(call.leadId, user);
    } else {
      // Not linked to a lead (e.g. unknown caller): same rules as Call Logs
      const allowed = await this.prisma.callLog.count({
        where: { AND: [{ id: callId }, this.callScope(user)] },
      });
      if (!allowed) {
        throw new ForbiddenException('You cannot access this recording');
      }
    }
    // Our own stored copy first, Exotel's copy as a fallback
    return this.recordings.read(callId);
  }
}
