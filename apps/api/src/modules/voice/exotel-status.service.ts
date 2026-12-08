import { Injectable, Logger } from '@nestjs/common';
import { VoiceCallDirection, VoiceCallStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { VoiceEventType } from './dto/voice-event.dto';
import { VoiceEventsService } from './voice-events.service';

/**
 * Exotel's report at the end of a renewal call it dialled (StatusCallback, "terminal" event).
 * The voice agent reports calls it talked on; this covers the rest: the customer did not
 * answer, the line was busy, the call failed, or it was answered but the bot never joined.
 * Both go through VoiceEventsService, which ignores whichever arrives second.
 *
 * Docs: https://developer.exotel.com/docs/voice-v1/api-reference/status-callback
 */
export interface ExotelStatus {
  CallSid?: unknown;
  Status?: unknown;
  CustomField?: unknown;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ExotelStatusService {
  private readonly logger = new Logger(ExotelStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: VoiceEventsService,
  ) {}

  async handle(report: ExotelStatus): Promise<{ ok: true; action: string }> {
    const sid = typeof report.CallSid === 'string' ? report.CallSid.trim().slice(0, 64) : '';
    const status = typeof report.Status === 'string' ? report.Status.trim().toLowerCase() : '';
    if (!sid || !status) return { ok: true, action: 'ignored:incomplete' };

    const call = await this.findCall(sid, report.CustomField);
    if (!call) {
      this.logger.warn(`Exotel status for unknown call ${sid}: ${status}`);
      return { ok: true, action: 'ignored:unknown_call' };
    }

    const notReached = call.status === VoiceCallStatus.QUEUED || call.status === VoiceCallStatus.DIALING;
    let type: VoiceEventType | null = null;
    let reason = `exotel:${status}`;
    if (status === 'busy' || status === 'no-answer') {
      type = VoiceEventType.CALL_NOT_ANSWERED;
    } else if (status === 'failed') {
      type = VoiceEventType.CALL_FAILED;
    } else if (status === 'completed' && notReached) {
      // Exotel connected the customer but the bot never reported in: the stream did not reach it.
      type = VoiceEventType.CALL_FAILED;
      reason = 'exotel:completed_without_bot';
    }
    if (!type) return { ok: true, action: 'none' };

    await this.events.handle(call.id, { type, reason });
    this.logger.log(`Voice call ${call.id}: Exotel reported ${status}`);
    return { ok: true, action: type };
  }

  private async findCall(sid: string, customField: unknown) {
    const select = { id: true, status: true } as const;
    const bySid = await this.prisma.voiceCall.findFirst({
      where: { providerCallId: sid, direction: VoiceCallDirection.OUTBOUND },
      select,
    });
    if (bySid) return bySid;
    // The report beat the dialer's own update (CallSid not stored yet): CustomField holds our id.
    if (typeof customField === 'string' && UUID.test(customField)) {
      return this.prisma.voiceCall.findFirst({
        where: { id: customField, providerCallId: null, direction: VoiceCallDirection.OUTBOUND },
        select,
      });
    }
    return null;
  }
}
