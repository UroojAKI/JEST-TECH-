import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { NumberingEngineService } from '../tasks/numbering-engine.service';
import { CallContextService } from './call-context.service';
import { InboundCallService } from './inbound-call.service';
import { InboundVoiceController } from './inbound-voice.controller';
import { PrismaService } from '../../database/prisma.service';
import { ExotelStatusController } from './exotel-status.controller';
import { ExotelStatusService } from './exotel-status.service';
import { exotelTelephonyFromEnv } from './telephony/exotel-telephony';
import { DisabledVoiceTelephony } from './telephony/voice-telephony';
import { VOICE_DIAL_QUEUE, VOICE_TELEPHONY } from './voice.constants';
import { VoiceController } from './voice.controller';
import { VoiceCallsController } from './voice-calls.controller';
import { VoiceCallsService } from './voice-calls.service';
import { VoiceDialProcessor } from './voice-dial.processor';
import { VoiceEventsService } from './voice-events.service';
import { VoiceServiceAuthGuard } from './voice-service-auth.guard';

/**
 * AI voice calling (design: "AI Calling Bot: Production Design").
 * Safe by default: no call is queued unless VOICE_CALLS_ENABLED=true, and the
 * telephony adapter refuses to dial until Exotel is configured (VOICE_TELEPHONY_PROVIDER=exotel).
 */
@Module({
  imports: [DatabaseModule, BullModule.registerQueue({ name: VOICE_DIAL_QUEUE })],
  controllers: [VoiceController, InboundVoiceController, ExotelStatusController, VoiceCallsController],
  providers: [
    CallContextService,
    VoiceCallsService,
    ExotelStatusService,
    InboundCallService,
    VoiceEventsService,
    VoiceDialProcessor,
    VoiceServiceAuthGuard,
    NumberingEngineService,
    {
      // Exotel when VOICE_TELEPHONY_PROVIDER=exotel (start-up fails if its settings are incomplete);
      // otherwise the disabled adapter, which never dials.
      provide: VOICE_TELEPHONY,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => exotelTelephonyFromEnv(prisma) ?? new DisabledVoiceTelephony(),
    },
  ],
})
export class VoiceModule {}
