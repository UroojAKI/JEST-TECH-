import { Body, Controller, Get, Param, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RoleType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/decorators/current-user.decorator';
import { ParseUUIDPipe } from '../../common/utils/parse-uuid.pipe';
import { VoiceCallsService } from './voice-calls.service';
import { VoiceCallReviewDto } from './dto/voice-call-review.dto';

/** CRM user API for the "AI Calls" pages: list AI voice calls and read one with its transcript. */
@ApiTags('AI Voice Calls')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('voice/calls')
export class VoiceCallsController {
  constructor(private readonly calls: VoiceCallsService) {}

  @Get()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'List AI voice calls (helpline and renewal) for the company' })
  list(
    @CurrentUser() user: RequestUser,
    @Query('direction') direction?: string,
    @Query('outcome') outcome?: string,
    @Query('status') status?: string,
    @Query('review') review?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.calls.list(user, { direction, outcome, status, review, page: Number(page), limit: Number(limit) });
  }

  /** Declared before ':id' so "stats" is not read as a call id. */
  @Get('stats')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Accuracy figures for AI voice calls' })
  stats(@CurrentUser() user: RequestUser) {
    return this.calls.stats(user);
  }

  @Patch(':id/review')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({ summary: 'Mark an AI call as correct or incorrect (accuracy review)' })
  review(
    @CurrentUser() user: RequestUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: VoiceCallReviewDto,
  ) {
    return this.calls.review(user, id, body);
  }

  @Get(':id')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'One AI voice call with its transcript and the tasks it created' })
  findOne(@CurrentUser() user: RequestUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.calls.findOne(user, id);
  }
}
