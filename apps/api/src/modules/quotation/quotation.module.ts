import { Module } from '@nestjs/common';

import { ContactsModule } from '../contacts/contacts.module';
import { AccountsModule } from '../accounts/accounts.module';
import { MotorModule } from '../motor/motor.module';

import { QuotationRepository } from './repositories/quotation.repository';
import { QuotationController } from './controllers/quotation.controller';

import { PremiumService } from './engine/premium.service';
import { GstService } from './engine/gst.service';
import { DiscountService } from './engine/discount.service';
import { AddonsService } from './engine/addons.service';
import { PdfService } from './engine/pdf.service';
import { IdvService } from './engine/idv.service';
import { ComparisonService } from './engine/comparison.service';
import { NcbService } from './engine/ncb.service';

import { GenerateQuotationService } from './services/commands/generate-quotation.service';
import { ApproveQuotationService } from './services/commands/approve-quotation.service';
import { RejectQuotationService } from './services/commands/reject-quotation.service';
import { ConvertQuotationService } from './services/commands/convert-quotation.service';
import { AcceptQuotationService } from './services/commands/accept-quotation.service';
import { CreateQuotationVersionService } from './services/commands/create-quotation-version.service';

import { GetQuotationService } from './services/queries/get-quotation.service';
import { CompareQuotationService } from './services/queries/compare-quotation.service';
import { GetQuotationHistoryService } from './services/queries/get-quotation-history.service';
import { QuotationListener } from './events/quotation.listener';

import { QuotationCompletionService } from './services/queries/quotation-completion.service';
import { AdministrationModule } from '../administration/administration.module';
import { AuthModule } from '../auth/auth.module';

import { CreateMotorQuotationCommand } from './services/commands/create-motor-quotation.command';
import { AgentsModule } from '../agents/agents.module';
import { CrmIdentityModule } from '../crm-identity/crm-identity.module';
import { DocumentsModule } from '../documents/documents.module';

@Module({
  imports: [ContactsModule, AccountsModule, MotorModule, AdministrationModule, AuthModule, AgentsModule, CrmIdentityModule, DocumentsModule],
  controllers: [QuotationController],
  providers: [
    QuotationRepository,
    PremiumService,
    GstService,
    DiscountService,
    AddonsService,
    PdfService,
    IdvService,
    ComparisonService,
    NcbService,
    GenerateQuotationService,
    ApproveQuotationService,
    RejectQuotationService,
    ConvertQuotationService,
    AcceptQuotationService,
    CreateQuotationVersionService,
    GetQuotationService,
    QuotationCompletionService,
    CompareQuotationService,
    GetQuotationHistoryService,
    QuotationListener,
    CreateMotorQuotationCommand,
  ],
  exports: [
    GenerateQuotationService,
    GetQuotationService,
    QuotationCompletionService,
    AcceptQuotationService,
    CreateQuotationVersionService,
    QuotationRepository,
    PdfService,
    CreateMotorQuotationCommand,
  ],
})
export class QuotationModule {}
