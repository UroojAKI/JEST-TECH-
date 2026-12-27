// Motor Insurance CRM — TypeScript Types
// 8 Vehicle Categories × 3 Policy Types

export type VehicleCategory =
  | 'BIKE'
  | 'PRIVATE_CAR'
  | 'GCV'
  | 'TRACTOR'
  | 'AUTO'
  | 'TAXI'
  | 'BUS_COACH'
  | 'MISC_CLASS_D';

export type PolicyType = 'TP_ONLY' | 'SAOD' | 'PACKAGE';

// ------------------------------------------------------------------
// MOTOR ELIGIBILITY CONTEXT — computed ONCE in MotorQuoteWizard,
// passed to all form children. Encodes domain modes: NEW and
// NOT_AVAILABLE are not just UI selections — they are domain modes.
// ------------------------------------------------------------------
export interface MotorEligibilityContext {
  /** Whether the vehicle is brand new (never registered before) */
  vehicleStatus: 'NEW' | 'EXISTING';
  /** Whether the previous policy details are available or declared unavailable */
  previousPolicyStatus: 'AVAILABLE' | 'NOT_AVAILABLE';
  /** True only when vehicleStatus=EXISTING and previousPolicyStatus=AVAILABLE */
  previousPolicyApplicable: boolean;
  /** NCB is applicable only when previous policy is available and no claim/ownership-transfer */
  ncbApplicable: boolean;
  /** Claim history is only applicable when previous policy is available */
  claimHistoryApplicable: boolean;
  /** Previous insurer/policy number fields are applicable only when previous policy is available */
  previousPolicyDetailsApplicable: boolean;
  /** Inspection requirement as determined by the backend rule engine result */
  inspectionApplicable: boolean;
}

// ------------------------------------------------------------------
// PROPOSER / CUSTOMER DETAILS (common across all motor forms)
// ------------------------------------------------------------------
export interface ProposerDetails {
  proposalDate: string;          // Y — Auto-populated
  leadSource: string;            // Y — Dropdown
  customerName: string;          // N — As per RC / KYC
  mobileNumber: string;          // N — OTP verified
  alternateMobileNumber?: string; // N — Secondary contact number
  emailId: string;               // Y
  address: string;
  pincode: string;               // Y
  panNumber: string;             // Y — KYC mandatory
  relationshipManager: string;   // Y — Auto-mapped to logged-in user
  isOldCustomer?: boolean;
}

// ------------------------------------------------------------------
// VEHICLE-SPECIFIC DETAILS
// ------------------------------------------------------------------
export interface BikeVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // Y — Scooter/Motorcycle/Moped/Electric
  makeModel: string;             // N
  engineCapacity: string;        // N — CC or kW
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineNumber: string;          // N
  chassisNumber: string;         // N
  fuelType: string;              // N — Petrol/Electric
  rtoLocation: string;           // N
  usageType: string;             // Y — Personal/Commercial
}

export interface PrivateCarVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // N — Hatchback/Sedan/SUV/MPV
  makeModelVariant: string;      // N
  engineCapacity: string;        // N
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineNumber: string;          // N
  chassisNumber: string;         // N
  fuelType: string;              // N
  seatingCapacity: string;       // N
  rtoLocation: string;           // N
  hypothecationFinancer: string; // N
}

export interface GCVVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // Y — LCV/MCV/HCV/Trailer/Tanker
  makeModel: string;             // N
  grossVehicleWeight: string;    // Y — kg
  carryingCapacity: string;      // N — Tonnes
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  fuelType: string;              // N
  zoneOfOperation: string;       // N
  usageType: string;             // Y
  routePermitType: string;       // N
}

export interface TractorVehicleDetails {
  registrationNumber: string;    // Y
  makeModel: string;             // N
  horsePower: string;            // N
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  attachmentUsed: string;        // Y — Trailer1/Trailer2/Harvester/Cultivator/None
  trailer1RegistrationNumber?: string; // Conditional — structured registration for Trailer 1
  trailer2RegistrationNumber?: string; // Conditional — structured registration for Trailer 2
  usageType: string;             // Y — Agricultural/Commercial
  rtoLocation: string;           // N
}

export interface AutoVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // Y — Passenger/Goods
  makeModel: string;             // N
  seatLoadCapacity: string;      // Y
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  fuelType: string;              // N
  permitType: string;            // N
  rtoLocation: string;           // N
}

export interface TaxiVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // N — Hatchback/Sedan/SUV
  makeModel: string;             // N
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  fuelType: string;              // N
  seatingCapacity: string;       // Y
  permitType: string;            // N
  aggregatorAffiliation: string; // N
  rtoLocation: string;           // N
}

export interface BusVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // Y — School Bus/Staff Bus/Stage Carriage/Luxury Coach
  makeModel: string;             // N
  seatingCapacity: string;       // Y
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  fuelType: string;              // N
  routePermitType: string;       // N
  schoolBusCompliance: string;   // Conditional
  rtoLocation: string;           // N
}

export interface MiscVehicleDetails {
  registrationNumber: string;    // Y
  vehicleSubType: string;        // Y — Crane/Forklift/Excavator/Dumper/Ambulance/Fire Tender/Other
  makeModel: string;             // N
  manufactureYearMonth: string;  // N
  dateOfRegistration: string;    // N
  engineChassisNumber: string;   // N
  purposeOfUse: string;          // N
  rtoLocation: string;           // N
}

export type VehicleDetails =
  | BikeVehicleDetails
  | PrivateCarVehicleDetails
  | GCVVehicleDetails
  | TractorVehicleDetails
  | AutoVehicleDetails
  | TaxiVehicleDetails
  | BusVehicleDetails
  | MiscVehicleDetails;

// ------------------------------------------------------------------
// POLICY FORMS
// ------------------------------------------------------------------
export interface PolicyFormTPOnly {
  policyType: 'TP_ONLY';
  policyTenure: string;          // Y
  previousTPInsurerName: string; // Conditional
  previousTPPolicyNumber: string;// Conditional
  thirdPartyPremium: string;     // N (non-editable, IRDAI tariff)
  paCoverOwner: boolean;         // Y
  legalLiabilityPaidDriver: string; // Conditional
  totalPremiumInclGST: string;   // Y — auto-calc
  policyStartDate: string;       // N
  policyEndDate: string;         // N
  commissionDiscountCalc: string; // Y — free text employee
  discountPercent?: string;       // Y — numeric discount
  tpDiscountPercent?: string;     // Y — numeric discount
  commercialDiscountPercent?: string; // Canonical commercial discount on payable base (legacy %)
  /** Phase 3 canonical: fixed ₹ commercial adjustment */
  commercialAdjustmentAmount?: string;
  commercialAdjustmentDirection?: 'ADD' | 'SUBTRACT';
  addonsSelected?: string[];
  addonPrices?: Record<string, string>;
  addonDiscounts?: Record<string, string>;
  addonGstRates?: Record<string, string>;
  discountReason?: string;        // Justification or approval reference
  tpCommissionCalc?: string;      // Legacy field only; must not be derived from customer discount
  gstRate?: string;               // 5% vs 18% selectable GST
  editedTpPremium?: string;       // Agent editable TP premium within bounds
  editedPaPremium?: string;       // Agent editable PA premium within bounds
  paDiscountPercent?: string;     // Compulsory PA discount percentage
  tpGstRate?: string;             // Component-specific GST rate
  paGstRate?: string;             // Component-specific GST rate
  tpPremiumOverride?: string;
  gstAmountOverride?: string;
  totalPremiumOverride?: string;
  overrides?: Array<{ field: string; overrideValue: number; reason?: string }>;
  calculatedResult?: any;
}

export type SaodVerificationMethod =
  | 'POLICY_DOCUMENT'
  | 'INSURER_PORTAL'
  | 'INSURER_CONFIRMATION'
  | 'OTHER';

export type SaodVerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';

export interface SaodTpVerification {
  // Active TP Policy Details (all mandatory for SAOD)
  tpInsurer: string;             // Which company issued the TP policy
  tpPolicyNumber: string;        // TP policy number
  tpStartDate: string;           // ISO date string
  tpExpiryDate: string;          // ISO date string — must be future date

  // Verification Mechanism
  verificationStatus: SaodVerificationStatus;
  verificationMethod: SaodVerificationMethod | '';
  verifierNotes: string;         // Free text — optional but encouraged
  evidenceDocumentUrl: string;   // Upload reference

  // Final confirmation checkbox
  verifiedByUserConfirmed: boolean; // User must explicitly check this
}

export interface PolicyFormSAOD {
  policyType: 'SAOD';

  // Full structured TP verification (not just a checkbox)
  tpVerification: SaodTpVerification;

  // Legacy simple fields (kept for backwards compat — populated from tpVerification)
  activeTPInsurerName: string;   // Synced from tpVerification.tpInsurer
  activeTPPolicyNumberValidity: string; // Legacy combined field

  previousODInsurerName: string; // Conditional
  previousODPolicyNumber: string;// Conditional
  insuredDeclaredValue: string;  // Y
  ncbPercentage: string;         // Y — 0/20/25/35/45/50
  claimInExpiringODPolicy: string; // Y — Y/N
  addonsSelected: string[];      // N
  addonPrices?: Record<string, string>; // Legacy draft field; authoritative calculator ignores client-entered prices
  odPremium: string;             // Y — insurer-specific OD premium
  odPremiumBase: string;         // Auto-calc: IDV × insurer OD rate
  ncbDiscountAmount: string;     // Auto-calc: odPremiumBase × NCB%
  addOnsPremium: string;         // Sum of selected add-on premiums
  gstAmount: string;             // Auto-calc: 18% of net premium
  totalPremiumInclGST: string;   // Auto-calc: locked, system-generated
  policyStartDate: string;       // N — must be within active TP period
  policyEndDate: string;         // N
  odCommissionPercent: string;   // Legacy draft field; commission requires approved insurer-specific configuration
  commissionAmount: string;      // Legacy draft field; do not calculate locally without approved commission rules
  discountPercent?: string;      // Customer OD discount percentage; premium amount is server-calculated
  odDiscountPercent?: string;    // Customer OD discount percentage; premium amount is server-calculated
  commercialDiscountPercent?: string; // Canonical commercial discount on payable base (legacy %)
  /** Phase 3 canonical: fixed ₹ commercial adjustment */
  commercialAdjustmentAmount?: string;
  commercialAdjustmentDirection?: 'ADD' | 'SUBTRACT';
  addonDiscounts?: Record<string, string>;
  addonGstRates?: Record<string, string>;
  discountReason?: string;        // Justification or approval reference
  discountAmount?: string;       // Server-calculated OD discount amount
  finalPayableAmount?: string;   // Authoritative server-calculated total including applicable tax
  commissionDiscountCalc: string; // Y — formatted calculator string
  gstRate?: string;               // 5% vs 18% selectable GST
  editedOdRate?: string;          // Agent editable OD rate % within permissible bounds (legacy — use odPremiumAmount)
  /** Phase 2 canonical: direct OD premium ₹ input */
  odPremiumAmount?: string;
  odGstRate?: string;             // Component-specific GST rate
  odBasePremiumOverride?: string;
  ncbDiscountOverride?: string;
  addonPremiumOverride?: string;
  netOdPremiumOverride?: string;
  gstAmountOverride?: string;
  totalPremiumOverride?: string;
  overrides?: Array<{ field: string; overrideValue: number; reason?: string }>;
  calculatedResult?: any;
}


export interface PolicyFormPackage {
  policyType: 'PACKAGE';
  policyTenure: string;          // N
  insuredDeclaredValue: string;  // Y
  ncbPercentage: string;         // Y
  previousInsurerName: string;   // Conditional
  previousPolicyNumber: string;  // Conditional
  claimInExpiringPolicy: string; // Y — Y/N
  ownDamagePremium: string;      // Y
  thirdPartyPremium: string;     // Y
  paCoverOwner: boolean;         // Y
  addonsSelected: string[];      // N
  addonPrices?: Record<string, string>; // Legacy draft field; ignored by authoritative calculator
  totalPremiumInclGST: string;   // Y
  policyStartDate: string;       // N
  policyEndDate: string;         // N
  tpCommissionCalc: string;      // Legacy draft field only; not a commission source
  odCommissionCalc: string;      // Legacy draft field only; not a commission source
  finalCommissionCalc: string;   // Legacy draft field only; never store customer discount here
  odDiscountPercent?: string;    // Y — numeric discount on OD
  tpDiscountPercent?: string;    // Y — numeric discount on TP
  commercialDiscountPercent?: string; // Canonical commercial discount on payable base (legacy %)
  /** Phase 3 canonical: fixed ₹ commercial adjustment (supersedes commercialDiscountPercent) */
  commercialAdjustmentAmount?: string;
  commercialAdjustmentDirection?: 'ADD' | 'SUBTRACT';
  addonDiscounts?: Record<string, string>;
  addonGstRates?: Record<string, string>;
  discountReason?: string;        // Justification or approval reference
  odCommissionPercent?: string;  // Legacy draft field; requires an approved insurer/product/component rule
  tpCommissionPercent?: string;  // Legacy draft field; requires an approved insurer/product/component rule
  finalPayableAmount?: string;   // Net premium payable after discount + GST
  finalGstAmount?: string;       // Re-calculated GST after discount
  gstRate?: string;               // 5% vs 18% selectable GST
  editedOdRate?: string;          // Agent editable OD rate % (legacy/deprecated — use odPremiumAmount)
  editedOdGross?: string;         // Agent editable OD Gross ₹ (legacy/deprecated — use odPremiumAmount)
  /** Phase 2 canonical: direct OD premium ₹ input (supersedes editedOdRate + editedOdGross) */
  odPremiumAmount?: string;
  editedTpPremium?: string;       // Agent editable TP premium ₹
  editedPaPremium?: string;       // Agent editable PA premium ₹
  paDiscountPercent?: string;     // Compulsory PA discount percentage
  editedPaidDriverPremium?: string; // Agent editable Paid Driver liability ₹
  odGstRate?: string;             // Component-specific GST rate
  tpGstRate?: string;             // Component-specific GST rate
  paGstRate?: string;             // Component-specific GST rate
  paidDriverGstRate?: string;     // Component-specific GST rate
  odBasePremiumOverride?: string;
  ncbDiscountOverride?: string;
  addonPremiumOverride?: string;
  netOdPremiumOverride?: string;
  gstAmountOverride?: string;
  totalPremiumOverride?: string;
  overrides?: Array<{ field: string; overrideValue: number; reason?: string }>;
  calculatedResult?: any;
}

export type PolicyDetails = PolicyFormTPOnly | PolicyFormSAOD | PolicyFormPackage;

// ------------------------------------------------------------------
// FULL MOTOR QUOTATION FORM
// ------------------------------------------------------------------
export interface MotorQuoteFormData {
  vehicleCategory: VehicleCategory;
  policyType: PolicyType;
  proposerDetails: ProposerDetails;
  vehicleDetails: VehicleDetails;
  policyDetails: PolicyDetails;
  uploadedDocuments: UploadedDoc[];
  quoteUploadFile?: File | null;
  insurerName: string;
}

export interface UploadedDoc {
  docType: string;
  fileName?: string;
  fileKey?: string;
  file?: File | null;
}

// ------------------------------------------------------------------
// SAVED QUOTE CARD (displayed in lead quotations list)
// ------------------------------------------------------------------
export interface SavedMotorQuote {
  id: string;
  quotationCode: string;
  vehicleCategory: VehicleCategory;
  policyType: PolicyType;
  insurerName: string;
  registrationNumber: string;
  totalPremium: number;
  idv?: number;
  ncbPercentage?: number;
  policyStartDate?: string;
  policyEndDate?: string;
  status: string;
  workflowState?: string;
  motorWorkflowState?: string | null;
  issuanceStatus?: string | null;
  insurerId?: string | null;
  createdAt: string;
  updatedAt?: string;
  customerName?: string;
  proposerDetails?: ProposerDetails;
  contactId?: string | null;
  contact?: {
    id?: string;
    firstName?: string;
    lastName?: string;
    phone?: string | null;
    alternatePhone?: string | null;
    email?: string | null;
  } | null;
  vehicleDetails?: Record<string, any>;
  policyDetails?: Record<string, any>;
  leadId?: string;
  caseId?: string;
  renewalOfPolicyId?: string;
  agentId?: string | null;
  agent?: {
    id?: string;
    agentCode?: string | null;
    user?: {
      id?: string;
      employeeCode?: string | null;
      firstName?: string | null;
      lastName?: string | null;
      email?: string | null;
      phone?: string | null;
    } | null;
  } | null;
  agentExternalCode?: {
    id?: string;
    externalCode?: string | null;
    codeSystem?: string | null;
  } | null;
  motorMetadata?: Record<string, any> | null;
  backOfficeSubmittedAt?: string | null;
  proposalStatus?: string;
  paymentRecord?: PaymentRecord;
  motorPaymentRecord?: PaymentRecord | null;
  motorDocuments?: Array<{
    id: string;
    documentId: string;
    documentType: string;
    verificationStatus: 'PENDING' | 'VERIFIED' | 'REJECTED';
    rejectionReason?: string | null;
    fileName?: string;
    fileUrl?: string;
    fileSize?: number;
    createdAt?: string;
  }>;
}

// ------------------------------------------------------------------
// PREVIOUS POLICY
// ------------------------------------------------------------------
export type PreviousPolicyType = 'COMPREHENSIVE' | 'THIRD_PARTY' | 'SAOD' | 'NOT_AVAILABLE';

export interface PreviousPolicyDetails {
  policyExpiryDate: string;             // 'YYYY-MM-DD'
  expiredMoreThan90Days: boolean;        // auto-computed, shown as readonly
  ownershipTransfer: boolean;
  previousPolicyTransferred?: boolean;   // shown when ownershipTransfer = true
  rcTransferStatus?: boolean;            // shown when ownershipTransfer = true
  newOwnerName?: string;                 // shown when ownershipTransfer = true
  previousPolicyType?: PreviousPolicyType;
  previousInsurerName?: string;
  previousPolicyNumber?: string;
  // SAOD-specific — shown when previousPolicyType = 'SAOD' or when new policy = SAOD
  previousOdInsurerName?: string;
  previousOdPolicyNumber?: string;
  odExpiryDate?: string;
  tpExpiryDate?: string;
  claimInPreviousYear: boolean;
  eligibleNcbPercentage: number;         // 0 | 20 | 25 | 35 | 45 | 50 — before resets
  previousPolicyCopyUrl?: string;
}

// ------------------------------------------------------------------
// RULE ENGINE RESULT — from backend, never computed frontend-side
// ------------------------------------------------------------------
export type NcbResetReason =
  | 'CLAIM_IN_PREVIOUS_YEAR'
  | 'OWNERSHIP_TRANSFER'
  | 'POLICY_EXPIRED_MORE_THAN_90_DAYS'
  | 'ELIGIBLE';

export type InspectionReason =
  | 'POLICY_EXPIRED'
  | 'POLICY_EXPIRED_MORE_THAN_90_DAYS'
  | 'OWNERSHIP_TRANSFER_POLICY_NOT_TRANSFERRED'
  | 'OWNERSHIP_TRANSFER_POLICY_EXPIRED'
  | 'TP_TO_PACKAGE_UPGRADE'
  | 'SAOD_OD_POLICY_EXPIRED';

export interface MotorRuleResult {
  inspectionRequired: boolean;
  inspectionReasons: InspectionReason[];
  ncb: number;                           // BACKEND AUTHORITY — frontend cannot override
  ncbReason: NcbResetReason;
  eligibleNcb: number;
  tpVerificationRequired: boolean;
  policyTransferRequired: boolean;
  saodTpValid: boolean;
  saodTpInvalidReason?: string;
  missingDocuments: string[];
  nextStep: 'QUOTATION' | 'INSPECTION' | 'TP_VERIFICATION';
}

// ------------------------------------------------------------------
// INSPECTION
// ------------------------------------------------------------------
export type InspectionConductedBy =
  | 'JEST_TEAM'
  | 'INSURER_EMPLOYEE'
  | 'CUSTOMER_SELF'
  | 'AGENT'
  | 'INSPECTION_AGENCY';

export type InspectionPhotoType = 'front' | 'back' | 'left' | 'right' | 'windshield' | 'chassis' | 'odometer';

export interface InspectionPhotoSlot {
  type: InspectionPhotoType;
  label: string;
  icon: string;
  required: boolean;
  uploaded: boolean;
  file?: File;
  previewUrl?: string;
}

export interface InspectionDetails {
  conductedByType?: InspectionConductedBy;
  inspectorName?: string;
  inspectorPhone?: string;
  inspectorEmail?: string;
  inspectorCompany?: string;
  inspectorEmployeeId?: string;
  inspectionDate?: string;
  inspectionTime?: string;
  photos: Record<InspectionPhotoType, File | null>;
  additionalEvidence?: Array<{
    file: File;
    previewUrl?: string;
    storageKey?: string;
    label?: string;
    notes?: string;
  }>;
}

// ------------------------------------------------------------------
// PAYMENT
// ------------------------------------------------------------------
export type PaymentTrackingStatus = 'NOT_DONE' | 'UNDER_PROCESS' | 'PAID';

export interface PaymentRecord {
  status: PaymentTrackingStatus;
  amount?: number;
  paymentMethod?: string;
  referenceNumber?: string;
  paidAt?: string;
  notes?: string;
}

// ------------------------------------------------------------------
// MOTOR WORKFLOW STATE (mirrors backend enum)
// ------------------------------------------------------------------
export type MotorWorkflowState =
  | 'LEAD_CREATED'
  | 'CUSTOMER_CAPTURED'
  | 'VEHICLE_CAPTURED'
  | 'PREVIOUS_POLICY_CAPTURED'
  | 'POLICY_TYPE_SELECTED'
  | 'RULES_EVALUATED'
  | 'INSPECTION_REQUIRED'
  | 'INSPECTION_COMPLETED'
  | 'QUOTE_FINALIZED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_UNDER_PROCESS'
  | 'PAYMENT_DONE'
  | 'DOCUMENT_CHECK'
  | 'POLICY_CREATED'
  | 'ACTIVE'
  | 'RENEWAL';
