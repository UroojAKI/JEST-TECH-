import { PosPartnersModule } from '../pos-partners/pos-partners.module';
import { HealthInsuranceModule } from '../health-insurance/health-insurance.module';
import { PolicyAddressResolverService } from './services/policy-address-resolver.service';
import { Module } from '@nestjs/common';
import { VOICE_DIAL_QUEUE } from '../voice/voice.constants';
import { LegacyPoliciesController } from './controllers/legacy-policies.controller';
import { LegacyPoliciesService } from './services/legacy-policies.service';

import { QuotationModule } from '../quotation/quotation.module';
import { ContactsModule } from '../contacts/contacts.module';
import { AccountsModule } from '../accounts/accounts.module';
import { ReportsModule } from '../platform/reporting/reports.module';

import { PolicyRepository } from './repositories/policy.repository';
import { PoliciesController } from './controllers/policies.controller';
import { RenewalsController } from './controllers/renewals.controller';

// CQRS Commands
import { IssuePolicyService } from './services/commands/issue-policy.service';
import { CancelPolicyService } from './services/commands/cancel-policy.service';
import { RenewPolicyService } from './services/commands/renew-policy.service';

// CQRS Queries
import { GetPolicyService } from './services/queries/get-policy.service';
import { GetPolicyHistoryService } from './services/queries/get-policy-history.service';

// Policy Domain Service
import { PolicyDomainService } from './domain/policy.domain-service';

// Report Providers
import { PolicyReportProvider } from './providers/policy-report.provider';
import { RevenueReportProvider } from './providers/revenue-report.provider';

import { BullModule } from '@nestjs/bullmq';
import { RenewalEngineService } from './services/renewal-engine.service';
import { RenewalReminderProcessor } from './processors/renewal-reminder.processor';
import { RenewalSchedulerCron } from './crons/renewal-scheduler.cron';
import { BackOfficeController } from './controllers/back-office.controller';
import { BackOfficeQueueService } from './services/queries/back-office-queue.service';

import { OutboxModule } from '../platform/outbox/outbox.module';
import { AdministrationModule } from '../administration/administration.module';
import { MotorModule } from '../motor/motor.module';
import { EndorsementModule } from '../endorsements/endorsements.module';

@Module({
  imports: [
    QuotationModule,
    ContactsModule,
    AccountsModule,
    ReportsModule,
    OutboxModule,
    AdministrationModule,
    MotorModule,
    EndorsementModule,
    PosPartnersModule,
    HealthInsuranceModule,
    BullModule.registerQueue({ name: 'renewal-reminders' }),
    BullModule.registerQueue({ name: VOICE_DIAL_QUEUE }),
  ],
  controllers: [PoliciesController, BackOfficeController, RenewalsController, LegacyPoliciesController],
  providers: [
    PolicyRepository,
    LegacyPoliciesService,
    PolicyDomainService,
    PolicyAddressResolverService,
    BackOfficeQueueService,
    PolicyAddressResolverService,
    // CQRS Commands
    IssuePolicyService,
    CancelPolicyService,
    RenewPolicyService,
    // CQRS Queries
    GetPolicyService,
    GetPolicyHistoryService,
    // Report Providers
    PolicyReportProvider,
    RevenueReportProvider,
    // Renewal Automation
    RenewalEngineService,
    RenewalReminderProcessor,
    RenewalSchedulerCron,
  ],
  exports: [
    GetPolicyService,
    PolicyRepository,
    PolicyDomainService,
    PolicyReportProvider,
    RevenueReportProvider,
  ],
})
export class PoliciesModule {}
