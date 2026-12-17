import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RoleType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/decorators/current-user.decorator';
import { ParseUUIDPipe } from '../../common/utils/parse-uuid.pipe';
import { CustomerEditRequestsService } from './customer-edit-requests.service';
import {
  CreateCustomerEditRequestDto,
  ListCustomerEditRequestsQueryDto,
  RejectCustomerEditRequestDto,
} from './dto/customer-edit-request.dto';

@ApiTags('Customer Edit Requests')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller()
export class CustomerEditRequestsController {
  constructor(
    private readonly editRequestsService: CustomerEditRequestsService,
  ) {}

  @Post('customers/:id/edit-requests')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Submit an edit request across customer, vehicle, and policy details for Admin approval',
  })
  submitEditRequest(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomerEditRequestDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.submitEditRequest(id, dto, user);
  }

  @Get('customers/:id/edit-requests')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'List edit requests submitted for a customer' })
  listCustomerEditRequests(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.listCustomerEditRequests(id, user);
  }

  @Patch('customers/:id/direct-edit')
  @Roles(RoleType.ADMIN)
  @ApiOperation({
    summary:
      'Admin-only direct multi-section update across customer, vehicle, and policy details',
  })
  applyDirectAdminEdit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomerEditRequestDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.applyDirectAdminEdit(id, dto, user);
  }

  @Get('customer-edit-requests/my')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'List edit requests submitted by the currently authenticated user',
  })
  listMyEditRequests(
    @Query() query: ListCustomerEditRequestsQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.listMyEditRequests(query, user);
  }

  @Get('admin/edit-requests')
  @Roles(RoleType.ADMIN)
  @ApiOperation({
    summary: 'Admin: list customer edit requests submitted by Agents and Backoffice',
  })
  listAdminEditRequests(
    @Query() query: ListCustomerEditRequestsQueryDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.listAdminEditRequests(query, user);
  }

  @Get('admin/edit-requests/:requestId')
  @Roles(RoleType.ADMIN)
  @ApiOperation({ summary: 'Admin: inspect a single edit request' })
  getAdminEditRequestById(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.getAdminEditRequestById(requestId, user);
  }

  @Post('admin/edit-requests/:requestId/approve')
  @Roles(RoleType.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Admin: atomically verify original values and apply approved edit request',
  })
  approveRequest(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.approveRequest(requestId, user);
  }

  @Post('admin/edit-requests/:requestId/reject')
  @Roles(RoleType.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin: reject an edit request with mandatory rejection reason',
  })
  rejectRequest(
    @Param('requestId', ParseUUIDPipe) requestId: string,
    @Body() dto: RejectCustomerEditRequestDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.editRequestsService.rejectRequest(
      requestId,
      dto.rejectionReason,
      user,
    );
  }
}
