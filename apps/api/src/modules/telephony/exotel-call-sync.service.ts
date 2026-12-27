import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { ExotelCallRecord, ExotelClient, fromExotelTime } from './exotel.client';
import { IncomingCallService } from './incoming-call.service';
import { RecordingArchiveService } from './recording-archive.service';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** On startup: the last 30 days (Exotel keeps call details this long in one query) */
const BACKFILL_DAYS = 30;
/** Every 5 minutes: the last 6 hours (overlaps, so a call that was still running is picked up later) */
const RECENT_HOURS = 6;
/** A missed call this recent on a known lead still gets a "call back" task */
const CALLBACK_TASK_WINDOW_MS = 2 * HOUR_MS;
/** Exotel statuses that mean the call is over */
const FINAL_STATUSES = ['completed', 'busy', 'no-answer', 'failed', 'canceled'];

/** An Exotel call, as it is saved in Call Logs */
export interface MappedExotelCall {
  callSid: string;
  callType: 'INBOUND' | 'OUTBOUND';
  callOutcome: 'CONNECTED' | 'NO_ANSWER' | 'BUSY' | 'FAILED';
  callStatus: string;
  /** The customer's number */
  customerNumber: string | null;
  /** The agent's number (incoming: who answered; empty when nobody did) */
  agentNumber: string | null;
  /** Seconds the two people actually talked */
  durationSeconds: number;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
  recordingUrl: string | null;
}

function last10(number?: string | null): string | null {
  const digits = (number ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * Turns one call from Exotel's list into what Call Logs shows.
 * Returns null for calls that are still running.
 *
 *  - Incoming: From = customer. To = the agent who answered, or our ExoPhone
 *    when the call never reached an agent. Answered only if the two people
 *    actually talked (ConversationDuration > 0), otherwise it is MISSED —
 *    Exotel marks these "completed" too, because the IVR answered.
 *  - Outgoing (agent dialled out, or our click-to-call): From = agent,
 *    To = customer.
 */
export function mapExotelCall(call: ExotelCallRecord): MappedExotelCall | null {
  const status = String(call.Status ?? '').toLowerCase();
  if (!call.Sid || !FINAL_STATUSES.includes(status)) return null;

  const talked = Math.max(0, Math.floor(Number(call.Details?.ConversationDuration) || 0));
  const inbound = String(call.Direction ?? '').toLowerCase() === 'inbound';
  const exophone = last10(call.PhoneNumber);
  const createdAt = fromExotelTime(call.DateCreated) ?? fromExotelTime(call.StartTime) ?? new Date();

  let callOutcome: MappedExotelCall['callOutcome'];
  let callStatus: string;
  if (talked > 0) {
    callOutcome = 'CONNECTED';
    callStatus = 'completed';
  } else if (inbound) {
    callOutcome = 'NO_ANSWER';
    callStatus = 'missed';
  } else if (status === 'busy') {
    callOutcome = 'BUSY';
    callStatus = status;
  } else if (status === 'failed' || status === 'canceled') {
    callOutcome = 'FAILED';
    callStatus = status;
  } else {
    callOutcome = 'NO_ANSWER';
    callStatus = 'no-answer';
  }

  const answeredBy = inbound && call.To && last10(call.To) !== exophone ? call.To : null;

  return {
    callSid: call.Sid,
    callType: inbound ? 'INBOUND' : 'OUTBOUND',
    callOutcome,
    callStatus,
    customerNumber: (inbound ? call.From : call.To) || null,
    agentNumber: inbound ? answeredBy : call.From || null,
    durationSeconds: talked,
    createdAt,
    startedAt: fromExotelTime(call.StartTime) ?? createdAt,
    endedAt: fromExotelTime(call.EndTime) ?? null,
    recordingUrl: talked > 0 && call.RecordingUrl ? call.RecordingUrl : null,
  };
}

/**
 * Keeps Call Logs the same as Exotel's own call list: every incoming,
 * missed and outgoing call on our ExoPhone, whichever Exotel flow handled
 * it (the live flow does not send events to the CRM).
 *
 *  - Startup: copies the last 30 days.
 *  - Every 5 minutes: copies new calls.
 *  - "Sync from Exotel" button: copies the last 7 days on demand.
 *
 * Calls already in Call Logs (click-to-call, IVR events) are left as they
 * are. Recordings are copied to our own storage later by
 * RecordingArchiveService, like every other call.
 */
@Injectable()
export class ExotelCallSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ExotelCallSyncService.name);
  private running = false;
  private lastSyncedAt: Date | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly exotel: ExotelClient,
    private readonly incoming: IncomingCallService,
    private readonly recordings: RecordingArchiveService,
  ) {}

  onApplicationBootstrap(): void {
    setTimeout(() => void this.sync(BACKFILL_DAYS * DAY_MS), 30000);
  }

  @Cron(CronExpression.EVERY_5_MINUTES)
  async syncRecent(): Promise<void> {
    await this.sync(RECENT_HOURS * HOUR_MS);
  }

  /** When the calls were last copied from Exotel (null: not yet since start) */
  getLastSyncedAt(): Date | null {
    return this.lastSyncedAt;
  }

  /**
   * Copies the calls of the last `windowMs` from Exotel.
   * `busy` = another copy was already running, nothing done.
   */
  async sync(windowMs: number): Promise<{ read: number; added: number; busy?: boolean }> {
    if (!this.exotel.isConfigured()) return { read: 0, added: 0 };
    if (this.running) return { read: 0, added: 0, busy: true };
    this.running = true;

    let added = 0;
    try {
      const now = new Date();
      const read = await this.exotel.listCalls(
        new Date(now.getTime() - Math.min(windowMs, BACKFILL_DAYS * DAY_MS)),
        now,
        async (calls) => {
          added += await this.savePage(calls);
        },
      );
      this.lastSyncedAt = now;
      if (added) this.logger.log(`Exotel calls read: ${read}, new in Call Logs: ${added}`);
      return { read, added };
    } finally {
      this.running = false;
    }
  }

  /** Saves the calls of one Exotel page that Call Logs does not have yet */
  private async savePage(calls: ExotelCallRecord[]): Promise<number> {
    const mapped = calls.map(mapExotelCall).filter((c): c is MappedExotelCall => c !== null);
    if (!mapped.length) return 0;

    const known = await this.prisma.callLog.findMany({
      where: { providerCallSid: { in: mapped.map((c) => c.callSid) } },
      select: { providerCallSid: true },
    });
    const knownSids = new Set(known.map((k) => k.providerCallSid));
    const fresh = mapped.filter((c) => !knownSids.has(c.callSid));
    if (!fresh.length) return 0;

    // Same number twice on a page: look it up once
    const agents = new Map<string, string | null>();
    const callers = new Map<string, { contactId: string; leadId: string | null } | null>();

    const rows: Prisma.CallLogCreateManyInput[] = [];
    for (const call of fresh) {
      const agentKey = last10(call.agentNumber);
      if (agentKey && !agents.has(agentKey)) {
        agents.set(agentKey, (await this.incoming.findUserByPhone(agentKey))?.id ?? null);
      }
      const callerKey = last10(call.customerNumber);
      if (callerKey && !callers.has(callerKey)) {
        callers.set(callerKey, await this.incoming.findCaller(callerKey));
      }
      const caller = callerKey ? callers.get(callerKey) : null;

      rows.push({
        providerCallSid: call.callSid,
        provider: 'EXOTEL',
        callType: call.callType,
        callOutcome: call.callOutcome,
        callStatus: call.callStatus,
        fromNumber: call.callType === 'INBOUND' ? call.customerNumber : call.agentNumber,
        toNumber: call.callType === 'INBOUND' ? call.agentNumber : call.customerNumber,
        userId: agentKey ? agents.get(agentKey) ?? null : null,
        contactId: caller?.contactId ?? null,
        leadId: caller?.leadId ?? null,
        durationSeconds: call.durationSeconds,
        createdAt: call.createdAt,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        recordingUrl: call.recordingUrl,
        recordingExpiresAt: call.recordingUrl
          ? this.recordings.expiryFor(call.startedAt ?? call.createdAt)
          : null,
      });
    }

    const { count } = await this.prisma.callLog.createMany({ data: rows, skipDuplicates: true });

    // A fresh missed call → "call back" task (if linked to a lead) + Missed Call Notification
    const cutoff = Date.now() - CALLBACK_TASK_WINDOW_MS;
    const freshMissedRows = rows.filter(
      (row) =>
        row.callType === 'INBOUND' &&
        row.callOutcome === 'NO_ANSWER' &&
        new Date(row.createdAt as Date).getTime() >= cutoff,
    );

    if (freshMissedRows.length > 0 && typeof this.prisma.callLog?.findMany === 'function') {
      const missedSids = freshMissedRows
        .map((r) => r.providerCallSid)
        .filter((sid): sid is string => Boolean(sid));
      const insertedMissed = missedSids.length
        ? await this.prisma.callLog.findMany({
            where: { providerCallSid: { in: missedSids } },
            select: {
              id: true,
              providerCallSid: true,
              fromNumber: true,
              leadId: true,
              contactId: true,
              userId: true,
              createdAt: true,
            },
          })
        : [];
      const insertedBySid = new Map(
        insertedMissed.map((m) => [m.providerCallSid, m]),
      );

      for (const row of freshMissedRows) {
        if (row.leadId) {
          await this.incoming.createCallbackTask(
            row.leadId,
            row.fromNumber ?? undefined,
          );
        }
        const saved = row.providerCallSid
          ? insertedBySid.get(row.providerCallSid)
          : undefined;
        await this.incoming.notifyMissedCall({
          callLogId: saved?.id || row.providerCallSid || `sync-${Date.now()}`,
          providerCallSid: row.providerCallSid,
          callerNumber: row.fromNumber ?? undefined,
          leadId: row.leadId ?? null,
          contactId: row.contactId ?? null,
          userId: row.userId ?? null,
          occurredAt: (row.createdAt as Date) || new Date(),
        });
      }
    }
    return count;
  }
}
