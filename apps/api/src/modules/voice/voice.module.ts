import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { NumberingEngineService } from '../tasks/numbering-engine.service';
import { CallContextService } from './call-context.service';
import { DisabledVoiceTelephony } from './telephony/voice-telephony';
import { VOICE_DIAL_QUEUE, VOICE_TELEPHONY } from './voice.constants';
import { VoiceController } from './voice.controller';
import { VoiceDialProcessor } from './voice-dial.processor';
import { VoiceEventsService } from './voice-events.service';
import { VoiceServiceAuthGuard } from './voice-service-auth.guard';

/**
 * AI voice calling (design: "AI Calling Bot: Production Design").
 * Safe by default: no call is queued unless VOICE_CALLS_ENABLED=true, and the
 * telephony adapter refuses to dial until a SIP provider is configured.
 */
@Module({
  imports: [DatabaseModule, BullModule.registerQueue({ name: VOICE_DIAL_QUEUE })],
  controllers: [VoiceController],
  providers: [
    CallContextService,
    VoiceEventsService,
    VoiceDialProcessor,
    VoiceServiceAuthGuard,
    NumberingEngineService,
    { provide: VOICE_TELEPHONY, useClass: DisabledVoiceTelephony },
  ],
})
export class VoiceModule {}
