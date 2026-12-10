import { QuotationStatus } from '@prisma/client';

export class QuotationVersionResponseDto {
  id: string;
  versionNumber: number;
  sumInsured: number;
  basePremium: number;
  gstAmount: number;
  totalPremium: number;
  discountAmount: number;
  metadata: any;
  createdById: string | null;
  createdAt: Date;
}

export class QuotationAddonResponseDto {
  id: string;
  addonCode: string;
  addonName: string;
  premium: number;
  description: string | null;
}

export class QuotationDiscountResponseDto {
  id: string;
  discountType: string;
  percentage: number | null;
  amount: number;
  description: string | null;
}

export class QuotationHistoryResponseDto {
  id: string;
  status: string;
  comments: string | null;
  createdById: string | null;
  createdAt: Date;
}

export class QuotationDocumentResponseDto {
  id: string;
  documentType: string;
  fileKey: string;
  fileName: string;
  fileSize: number;
  createdAt: Date;
}

export class QuotationMotorDocumentResponseDto {
  id: string;
  documentId: string;
  documentType: string;
  verificationStatus: string;
  rejectionReason: string | null;
  fileName?: string;
  fileUrl?: string;
  fileSize?: number;
  createdAt: Date;
}

export class QuotationResponseDto {
  id: string;
  quotationCode: string;
  title: string;
  status: QuotationStatus;
  leadId: string | null;
  contactId: string;
  accountId: string | null;
  insurerName: string;
  productType: string;
  sumInsured: number;
  basePremium: number;
  gstAmount: number;
  totalPremium: number;
  ncbPercentage: number;
  discountAmount: number;
  expiryDate: Date;
  createdById: string | null;
  updatedById: string | null;
  createdAt: Date;
  updatedAt: Date;
  caseId?: string | null;
  agentId?: string | null;
  agent?: {
    id: string;
    agentCode?: string | null;
    user?: {
      id?: string;
      employeeCode?: string | null;
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
    } | null;
  } | null;
  agentExternalCode?: {
    id: string;
    externalCode: string;
    codeSystem: string;
  } | null;
  backOfficeSubmittedAt?: Date | null;
  renewalOfPolicyId?: string | null;

  // Motor-specific workflow fields are intentionally exposed so clients cannot infer state from stale UI metadata.
  vehicleCategory?: string | null;
  policyType?: string | null;
  registrationNumber?: string | null;
  motorMetadata?: any;
  workflowState?:
    | {
        status: string;
        ownerId: string | null;
        ownerName: string | null;
        waitingFor: string;
        nextAction: string;
        blocker: string | null;
        dueAt: Date | null;
        lastTransitionAt: Date;
      }
    | string
    | null;
  issuanceStatus?: string | null;
  calculationSnapshot?: any;

  versions?: QuotationVersionResponseDto[];
  addons?: QuotationAddonResponseDto[];
  discounts?: QuotationDiscountResponseDto[];
  histories?: QuotationHistoryResponseDto[];
  documents?: QuotationDocumentResponseDto[];
  motorDocuments?: QuotationMotorDocumentResponseDto[];
  contact?: any;
  vehicle?: any;
  insurerId?: string | null;
  motorWorkflowState?: string | null;
  proposalStatus?: string | null;
  proposal?: { id: string; status: string; proposalNumber?: string | null } | null;
  motorPaymentRecord?: any;
  healthCaseId?: string | null;
  healthCase?: any;
  healthMetadata?: any;
  healthPlanCategory?: string | null;
  lifeCaseId?: string | null;
  lifeCase?: any;
  lifeMetadata?: any;
}
