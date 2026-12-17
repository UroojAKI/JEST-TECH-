import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module';
import { CrmIdentityModule } from '../crm-identity/crm-identity.module';
import { AgentsModule } from '../agents/agents.module';
import { CustomersController } from './customers.controller';
import { CustomersService } from './customers.service';
import { CustomerEditRequestsController } from './customer-edit-requests.controller';
import { CustomerEditRequestsService } from './customer-edit-requests.service';

@Module({
  imports: [DatabaseModule, CrmIdentityModule, AgentsModule],
  controllers: [CustomersController, CustomerEditRequestsController],
  providers: [CustomersService, CustomerEditRequestsService],
  exports: [CustomersService, CustomerEditRequestsService],
})
export class CustomersModule {}
