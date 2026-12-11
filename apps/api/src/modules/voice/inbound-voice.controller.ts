import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import {
  BookAppointmentDto,
  InboundVoiceEventDto,
  RegisterComplaintDto,
  ScheduleCallbackDto,
  StartInboundCallDto,
} from './dto/inbound.dto';
import { VoiceVerifyDto } from './dto/voice-event.dto';
import { InboundCallService } from './inbound-call.service';
import { VoiceServiceAuthGuard } from './voice-service-auth.guard';

/**
 * Internal API for the AI helpline (customers calling in), used by the voice worker
 * (services/voice-agent, agent/inbound.py). Not a user API: no JWT, every request must
 * carry a valid HMAC signature, as for the renewal calls in VoiceController.
 */
@ApiExcludeController()
@Public()
@UseGuards(VoiceServiceAuthGuard)
@Controller('voice/internal/inbound/calls')
export class InboundVoiceController {
  constructor(private readonly calls: InboundCallService) {}

  @Post()
  @HttpCode(200)
  start(@Body() body: StartInboundCallDto) {
    return this.calls.startCall(body);
  }

  @Post(':id/verify')
  @HttpCode(200)
  verify(@Param('id', ParseUUIDPipe) id: string, @Body() body: VoiceVerifyDto) {
    return this.calls.verify(id, body);
  }

  @Get(':id/context')
  context(@Param('id', ParseUUIDPipe) id: string) {
    return this.calls.getContext(id);
  }

  @Post(':id/appointments')
  @HttpCode(200)
  appointment(@Param('id', ParseUUIDPipe) id: string, @Body() body: BookAppointmentDto) {
    return this.calls.bookAppointment(id, body);
  }

  @Post(':id/complaints')
  @HttpCode(200)
  complaint(@Param('id', ParseUUIDPipe) id: string, @Body() body: RegisterComplaintDto) {
    return this.calls.registerComplaint(id, body);
  }

  @Post(':id/callbacks')
  @HttpCode(200)
  callback(@Param('id', ParseUUIDPipe) id: string, @Body() body: ScheduleCallbackDto) {
    return this.calls.scheduleCallback(id, body);
  }

  @Post(':id/opt-out')
  @HttpCode(200)
  optOut(@Param('id', ParseUUIDPipe) id: string) {
    return this.calls.recordOptOut(id);
  }

  @Post(':id/events')
  @HttpCode(200)
  event(@Param('id', ParseUUIDPipe) id: string, @Body() body: InboundVoiceEventDto) {
    return this.calls.handleEvent(id, body);
  }
}
