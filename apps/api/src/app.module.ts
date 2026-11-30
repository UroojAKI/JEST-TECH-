import { PosPartnersModule } from './modules/pos-partners/pos-partners.module';
import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { CacheModule as NestCacheModule } from '@nestjs/cache-manager';
import { redisStore } from 'cache-manager-redis-yet';
import { ThrottlerModule } from '@nestjs/throttler';

import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { ConfigurationModule } from './modules/platform/configuration/configuration.module';
import { RateLimitingModule } from './modules/platform/rate-limiting/rate-limiting.module';
import { ObservabilityModule } from './modules/platform/observability/observability.module';
import { CacheModule } from './modules/platform/cache/cache.module';
import { OutboxModule } from './modules/platform/outbox/outbox.module';

import { DatabaseModule } from './database/database.module';
import { HealthModule } from './modules/health/health.module';
import { UsersModule } from './modules/users/users.module';
import { AuthModule } from './modules/auth/auth.module';
import { ContactsModule } from './modules/contacts/contacts.module';
import { CrmIdentityModule } from './modules/crm-identity/crm-identity.module';
import { CustomersModule } from './modules/customers/customers.module';
import { AgentsModule } from './modules/agents/agents.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { LeadsModule } from './modules/leads/leads.module';
import { QuotationModule } from './modules/quotation/quotation.module';
import { PoliciesModule } from './modules/policies/policies.module';
import { ClaimsModule } from './modules/claims/claims.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { NotificationsModule } from './modules/platform/notifications/notifications.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { MotorAdminModule } from './modules/motor-admin/motor-admin.module';
import { MotorModule } from './modules/motor/motor.module';
import { HealthInsuranceModule } from './modules/health-insurance/health-insurance.module';
import { LifeInsuranceModule } from './modules/life-insurance/life-insurance.module';
import { LoansModule } from './modules/loans/loans.module';
import { MotorQuotationsModule } from './modules/motor-quotations/motor-quotations.module';
import { ProposalModule } from './modules/proposal/proposal.module';
import { EndorsementModule } from './modules/endorsements/endorsements.module';
import { WarehouseModule } from './modules/warehouse/warehouse.module';
import { BusinessIntelligenceModule } from './modules/business-intelligence/business-intelligence.module';
import { ReportsModule } from './modules/platform/reporting/reports.module';
import { CorrelationIdMiddleware } from './common/middleware/correlation-id.middleware';
import { RequestLoggerMiddleware } from './common/middleware/request-logger.middleware';
import { AuditModule } from './modules/platform/audit/audit.module';
import { QueueModule } from './modules/platform/queue/queue.module';
import { SearchModule } from './modules/platform/search/search.module';
import { WorkflowModule } from './modules/platform/workflow/workflow.module';
import { AdministrationModule } from './modules/administration/administration.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { AccountingModule } from './modules/finance/accounting/accounting.module';
import { RevenueModule } from './modules/finance/revenue/revenue.module';
import { CommissionModule } from './modules/finance/commission/commission.module';
import { Customer360Module } from './modules/customer/customer-360/customer-360.module';
import { CommunicationModule } from './modules/customer/communication/communication.module';
import { AnalyticsModule as CustomerAnalyticsModule } from './modules/customer/analytics/analytics.module';
import { DataWarehouseModule } from './modules/bi/data-warehouse/data-warehouse.module';
import { DashboardsModule } from './modules/bi/dashboards/dashboards.module';
import { ForecastingModule } from './modules/bi/forecasting/forecasting.module';
import { IntegrationsModule } from './modules/platform/integrations/integrations.module';
import { OrganizationModule } from './modules/organization/organization.module';
import { DashboardRegistryModule } from './modules/dashboard-registry/dashboard-registry.module';
import { WorkspaceModule } from './modules/workspace/workspace.module';
import { PortalModule } from './modules/platform/portal/portal.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthorizationModule } from './common/authorization.module';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { IdempotencyInterceptor } from './common/interceptors/idempotency.interceptor';
import { TelephonyModule } from './modules/telephony/telephony.module';
import { PincodesModule } from './modules/pincodes/pincodes.module';

@Module({
  imports: [
    ConfigurationModule,
    AuthorizationModule,
    RateLimitingModule,
    ObservabilityModule,
    CacheModule,
    OutboxModule,
    NestCacheModule.registerAsync({
      isGlobal: true,
      useFactory: async () => {
        if (process.env.REDIS_ENABLED === 'true') {
          try {
            const store = await redisStore({
              url: process.env.REDIS_URL || 'redis://localhost:6380',
              ttl: 60,
            });
            return { store: store };
          } catch (err) {
            console.warn(
              '[CacheModule] Redis connection failed, falling back to in-memory store.',
            );
          }
        }
        return { ttl: 60 };
      },
    }),
    EventEmitterModule.forRoot({
      maxListeners: 25,
      verboseMemoryLeak: true,
    }),
    ScheduleModule.forRoot(),

    DatabaseModule,
    HealthModule,
    UsersModule,
    AuthModule,
    ContactsModule,
    CrmIdentityModule,
    CustomersModule,
    AgentsModule,
    AccountsModule,
    LeadsModule,
    QuotationModule,
    PoliciesModule,
    PosPartnersModule,
    ClaimsModule,
    DashboardModule,
    NotificationsModule,
    AnalyticsModule,
    DocumentsModule,
    MotorAdminModule,
    MotorModule,
    HealthInsuranceModule,
    LifeInsuranceModule,
    LoansModule,
    MotorQuotationsModule,
    ProposalModule,
    EndorsementModule,
    WarehouseModule,
    BusinessIntelligenceModule,
    ReportsModule,
    AuditModule,
    QueueModule,
    SearchModule,
    WorkflowModule,
    AdministrationModule,
    TasksModule,
    AccountingModule,
    RevenueModule,
    CommissionModule,
    Customer360Module,
    CommunicationModule,
    CustomerAnalyticsModule,
    DataWarehouseModule,
    DashboardsModule,
    ForecastingModule,
    IntegrationsModule,
    OrganizationModule,
    DashboardRegistryModule,
    WorkspaceModule,
    PortalModule,
    TelephonyModule,
    PincodesModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_INTERCEPTOR,
      useClass: IdempotencyInterceptor,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply(CorrelationIdMiddleware, RequestLoggerMiddleware)
      .forRoutes('*');
  }
}
