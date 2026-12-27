import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { RoleType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AnyAuthenticatedRole } from '../auth/decorators/any-authenticated.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/decorators/current-user.decorator';
import { ParseUUIDPipe } from '../../common/utils/parse-uuid.pipe';
import { ClickToCallService } from './click-to-call.service';
import { CallHistoryService } from './call-history.service';
import { IncomingCallService } from './incoming-call.service';
import { CallQuotationDto } from './dto/call-quotation.dto';
import { ExotelCallSyncService } from './exotel-call-sync.service';

/** "Sync from Exotel" copies the last 7 days */
const MANUAL_SYNC_MS = 7 * 24 * 60 * 60 * 1000;

@ApiTags('Telephony')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@AnyAuthenticatedRole()
@Controller('telephony')
export class TelephonyController {
  constructor(
    private readonly clickToCall: ClickToCallService,
    private readonly callHistory: CallHistoryService,
    private readonly incoming: IncomingCallService,
    private readonly exotelSync: ExotelCallSyncService,
  ) {}

  @Post('leads/:leadId/call')
  @ApiOperation({
    summary: 'Click-to-call: connect the logged-in agent to the lead via Exotel',
  })
  callLead(
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callLead(leadId, user);
  }

  @Post('contacts/:contactId/call')
  @ApiOperation({
    summary: 'Click-to-call: connect the logged-in agent to a contact via Exotel',
  })
  callContact(
    @Param('contactId', ParseUUIDPipe) contactId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callContact(contactId, user);
  }

  @Post('customers/:customerId/call')
  @ApiOperation({
    summary: 'Click-to-call: connect the logged-in agent to a customer via Exotel',
  })
  callCustomer(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callCustomer(customerId, user);
  }

  @Post('quotations/:quotationId/call')
  @ApiOperation({
    summary:
      'Click-to-call from a quotation: connect the logged-in user to the quotation customer (primary/alternate) or assigned agent',
  })
  callQuotation(
    @Param('quotationId', ParseUUIDPipe) quotationId: string,
    @Body() dto: CallQuotationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callQuotation(quotationId, dto, user);
  }

  @Post('health-cases/:caseId/call')
  @ApiOperation({
    summary:
      'Click-to-call from a health proposal case: connect to customer (primary/alternate) or assigned agent',
  })
  callHealthCase(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body() dto: CallQuotationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callModuleCase('HEALTH', caseId, dto, user);
  }

  @Post('life-cases/:caseId/call')
  @ApiOperation({
    summary:
      'Click-to-call from a life proposal case: connect to customer (primary/alternate) or assigned agent',
  })
  callLifeCase(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body() dto: CallQuotationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callModuleCase('LIFE', caseId, dto, user);
  }

  @Post('loan-cases/:caseId/call')
  @ApiOperation({
    summary:
      'Click-to-call from a loan application case: connect to customer (primary/alternate) or assigned agent',
  })
  callLoanCase(
    @Param('caseId', ParseUUIDPipe) caseId: string,
    @Body() dto: CallQuotationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callModuleCase('LOAN', caseId, dto, user);
  }

  @Post('policies/:policyId/call')
  @ApiOperation({
    summary:
      'Click-to-call from a policy / renewal hub: connect to customer (primary/alternate) or assigned agent',
  })
  callPolicy(
    @Param('policyId', ParseUUIDPipe) policyId: string,
    @Body() dto: CallQuotationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callPolicy(policyId, dto, user);
  }

  @Post('agents/:agentId/call')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({
    summary:
      'Click-to-call an agent: connect the logged-in Back Office/Admin user to an agent via Exotel',
  })
  callAgent(
    @Param('agentId', ParseUUIDPipe) agentId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callAgent(agentId, user);
  }

  @Post('users/:userId/call')
  @ApiOperation({
    summary: 'Click-to-call a team member (admin / back office, same company)',
  })
  callUser(
    @Param('userId', ParseUUIDPipe) userId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.clickToCall.callUser(userId, user);
  }

  @Get('leads/:leadId/calls')
  @ApiOperation({ summary: 'Call history for a lead, newest first' })
  listLeadCalls(
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.callHistory.listForLead(leadId, user);
  }

  @Get('calls')
  @ApiOperation({
    summary:
      'Call Logs: all calls the user may see (admin/back office: whole company; agent: own)',
  })
  async listCalls(
    @CurrentUser() user: RequestUser,
    @Query('type') type?: string,
    @Query('result') result?: string,
    @Query('phone') phone?: string,
    @Query('page') page?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('agentId') agentId?: string,
    @Query('caller') caller?: string,
  ) {
    const list = await this.callHistory.listCalls(user, {
      type,
      result,
      phone,
      from,
      to,
      agentId,
      caller,
      page: page ? Number(page) : 1,
    });
    return { ...list, lastSyncedAt: this.exotelSync.getLastSyncedAt() };
  }

  @Get('calls/agents')
  @ApiOperation({ summary: 'Team members for the Call Logs "Agent" filter' })
  listCallAgents(@CurrentUser() user: RequestUser) {
    return this.callHistory.listCallAgents(user);
  }

  @Post('calls/sync')
  @ApiOperation({
    summary:
      'Copy the last 7 days of calls from Exotel into Call Logs (admin / back office)',
  })
  async syncCalls(@CurrentUser() user: RequestUser) {
    // The class allows any role, so the role is checked here
    const roles = user.roles?.length ? user.roles : [user.role];
    if (!roles.includes(RoleType.ADMIN) && !roles.includes(RoleType.BACK_OFFICE)) {
      throw new ForbiddenException('Only admin or back office can sync calls from Exotel');
    }
    const result = await this.exotelSync.sync(MANUAL_SYNC_MS);
    return { ...result, lastSyncedAt: this.exotelSync.getLastSyncedAt() };
  }

  @Get('incoming/active')
  @ApiOperation({ summary: 'Incoming calls ringing for the logged-in agent' })
  activeIncomingCalls(@CurrentUser() user: RequestUser) {
    return this.incoming.activeForAgent(user.id);
  }

  @Get('calls/active')
  @ApiOperation({
    summary:
      'Active incoming (ringing) and outgoing (initiating/connecting) calls for popup alerts',
  })
  activeCalls(@CurrentUser() user: RequestUser) {
    return this.incoming.activeCallsForUser(user);
  }

  @Get('calls/:callId/recording')
  @ApiOperation({ summary: 'Stream a call recording (access-checked)' })
  async getRecording(
    @Param('callId', ParseUUIDPipe) callId: string,
    @CurrentUser() user: RequestUser,
    @Res() res: Response,
  ) {
    const { body, contentType } = await this.callHistory.getRecording(
      callId,
      user,
    );
    res.set({
      'Content-Type': contentType,
      'Content-Length': String(body.length),
      'Cache-Control': 'private, no-store',
    });
    res.send(body);
  }
}
