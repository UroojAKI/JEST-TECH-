import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Headers,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { RoleType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { RequestUser } from '../auth/decorators/current-user.decorator';
import { CustomersService } from './customers.service';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { CustomerQueryDto } from './dto/customer-query.dto';
import { CheckDuplicateDto } from './dto/check-duplicate.dto';
import { ReassignCustomerAgentDto } from './dto/reassign-customer-agent.dto';
import { CreateCustomerAlertDto } from './dto/create-alert.dto';
import { ParseUUIDPipe } from '../../common/utils/parse-uuid.pipe';

@ApiTags('Customers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('customers')
export class CustomersController {
  constructor(private readonly customersService: CustomersService) {}

  @Get('check-duplicate')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({
    summary: 'Soft check for duplicate customer by mobile or email',
  })
  checkDuplicate(
    @Query() query: CheckDuplicateDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.checkDuplicate(query, user);
  }

  @Post('deduplication-check')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Soft check for duplicate customer with normalized POST body',
  })
  deduplicationCheck(
    @Body() body: CheckDuplicateDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.checkDuplicate(body, user);
  }

  @Get()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'List customers with pagination and filtering' })
  findAll(@Query() query: CustomerQueryDto, @CurrentUser() user: RequestUser) {
    return this.customersService.findAll(query, user);
  }

  @Get(':id')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get customer by ID with full 360 overview' })
  findById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.findById(id, user);
  }

  @Post(':id/assign-agent')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  @ApiOperation({
    summary:
      'Assign or reassign primary agent for customer with version concurrency lock',
  })
  assignAgent(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReassignCustomerAgentDto,
    @CurrentUser() user: RequestUser,
    @Headers('x-correlation-id') correlationId?: string,
  ) {
    return this.customersService.assignAgent(id, dto, user, correlationId);
  }

  @Post()
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create customer with soft duplicate warning' })
  create(
    @Body() dto: CreateCustomerDto,
    @CurrentUser() user: RequestUser,
    @Headers('x-correlation-id') correlationId?: string,
  ) {
    return this.customersService.create(dto, user, correlationId);
  }

  @Patch(':id')
  @Roles(RoleType.ADMIN)
  @ApiOperation({ summary: 'Update customer details directly (Admin only; non-Admin must submit an Edit Request)' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.update(id, dto, user);
  }

  @Get(':id/alerts')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get alerts for customer' })
  getAlerts(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.getAlerts(id, user);
  }

  @Post(':id/alerts')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create alert for customer' })
  createAlert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomerAlertDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.createAlert(id, dto, user);
  }

  @Patch(':id/alerts/:alertId/read')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Mark customer alert as read' })
  markAlertRead(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('alertId', ParseUUIDPipe) alertId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.markAlertRead(id, alertId, user);
  }

  @Get(':id/vehicles')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get all vehicle assets owned by customer' })
  getCustomerVehicles(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.getCustomerVehicles(id, user);
  }

  @Post(':id/vehicles')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Add a new vehicle asset to customer' })
  addCustomerVehicle(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: any,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.addCustomerVehicle(id, dto, user);
  }

  @Patch(':id/vehicles/:vehicleId')
  @Roles(RoleType.ADMIN)
  @ApiOperation({ summary: 'Update vehicle specifications for customer directly (Admin only)' })
  updateCustomerVehicle(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: any,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.updateCustomerVehicle(id, vehicleId, dto, user);
  }

  @Get(':id/vehicles/:vehicleId/history')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
  @ApiOperation({ summary: 'Get vehicle complete asset history across quotes, policies, and claims' })
  getVehicleHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.customersService.getVehicleHistory(id, vehicleId, user);
  }

}
