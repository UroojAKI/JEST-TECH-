import { PosPartnersModule } from '../pos-partners/pos-partners.module';
import { HealthInsuranceModule } from '../health-insurance/health-insurance.module';
import { PolicyAddressResolverService } from './services/policy-address-resolver.service';
import { Module } from '@nestjs/common';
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
import { RenewalNoticePdfService } from './services/renewal-notice-pdf.service';
import { RenewalReminderProcessor } from './processors/renewal-reminder.processor';
import { RenewalSchedulerCron } from './crons/renewal-scheduler.cron';
import { BackOfficeController } from './controllers/back-office.controller';
import { BackOfficeQueueService } from './services/queries/back-office-queue.service';

import { OutboxModule } from '../platform/outbox/outbox.module';
import { AdministrationModule } from '../administration/administration.module';
import { MotorModule } from '../motor/motor.module';
import { EndorsementModule } from '../endorsements/endorsements.module';
import { NotificationsModule } from '../platform/notifications/notifications.module';
import { RENEWAL_JOB_DEFAULT_OPTIONS } from './utils/renewal-record-resolver';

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
    NotificationsModule,
    BullModule.registerQueue({
      name: 'renewal-reminders',
      defaultJobOptions: RENEWAL_JOB_DEFAULT_OPTIONS,
    }),
    BullModule.registerQueue({
      name: 'renewal-reminders-dlq',
    }),
  ],
  controllers: [PoliciesController, BackOfficeController, RenewalsController, LegacyPoliciesController],
  providers: [
    PolicyRepository,
    LegacyPoliciesService,
    PolicyDomainService,
    PolicyAddressResolverService,
    BackOfficeQueueService,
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
    RenewalNoticePdfService,
    RenewalReminderProcessor,
    RenewalSchedulerCron,
  ],
  exports: [
    GetPolicyService,
    PolicyRepository,
    PolicyDomainService,
    PolicyAddressResolverService,
    PolicyReportProvider,
    RevenueReportProvider,
  ],
})
export class PoliciesModule {}
