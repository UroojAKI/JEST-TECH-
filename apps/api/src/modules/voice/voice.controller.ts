import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { CallContextService } from './call-context.service';
import { VoiceEventDto, VoiceLookupDto, VoiceVerifyDto } from './dto/voice-event.dto';
import { VoiceEventsService } from './voice-events.service';
import { VoiceServiceAuthGuard } from './voice-service-auth.guard';

/**
 * Internal API for the voice worker (services/voice-agent).
 * Not a user API: no JWT, every request must carry a valid HMAC signature.
 */
@ApiExcludeController()
@Public()
@UseGuards(VoiceServiceAuthGuard)
@Controller('voice/internal/calls')
export class VoiceController {
  constructor(
    private readonly context: CallContextService,
    private readonly events: VoiceEventsService,
  ) {}

  /** Which renewal call is this live stream? Must be declared before the ':id' routes. */
  @Post('lookup')
  @HttpCode(200)
  lookup(@Body() body: VoiceLookupDto) {
    return this.context.findLiveOutbound(body.providerCallId, body.phones ?? []);
  }

  @Get(':id/context')
  getContext(@Param('id', ParseUUIDPipe) id: string) {
    return this.context.buildContext(id);
  }

  @Post(':id/verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @Body() body: VoiceVerifyDto) {
    return this.context.verify(id, body);
  }

  @Post(':id/events')
  @HttpCode(200)
  event(@Param('id', ParseUUIDPipe) id: string, @Body() body: VoiceEventDto) {
    return this.events.handle(id, body);
  }
}
