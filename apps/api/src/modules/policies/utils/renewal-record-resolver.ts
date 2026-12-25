export type RenewalProductType = 'MOTOR' | 'HEALTH' | 'LIFE';

const NON_NCB_DISQUALIFYING_CLAIM_STATUSES = new Set<string>([
  'REJECTED',
  'CANCELLED',
  'WITHDRAWN',
]);

/**
 * Single authoritative claim-eligibility rule for Motor NCB progression (R-34).
 * Excludes rejected/cancelled/withdrawn claims consistently across queue, prefill, and quote creation.
 */
export function hasNcbDisqualifyingClaim(
  claims?: Array<{ status?: string | null }> | null,
): boolean {
  if (!Array.isArray(claims) || claims.length === 0) return false;
  return claims.some((claim) => {
    const status = String(claim?.status || '').trim().toUpperCase();
    // If a claim row lacks a status, treat conservatively as disqualifying only when present
    if (!status) return true;
    return !NON_NCB_DISQUALIFYING_CLAIM_STATUSES.has(status);
  });
}

export const CANONICAL_RENEWAL_TASK_OFFSET_DAYS = 30;
export const DEFAULT_RENEWAL_OFFSETS: number[] = [45, 30, 15, 7, 0, -1];
export const DEFAULT_LOOK_AHEAD_DAYS = 60;
export const DEFAULT_ESCALATION_DAYS = 3;
export const RENEWAL_GRACE_PERIOD_DAYS = 15;
export const RENEWAL_REMINDER_MAX_ATTEMPTS = 3;
export const RENEWAL_JOB_DEFAULT_OPTIONS = {
  attempts: RENEWAL_REMINDER_MAX_ATTEMPTS,
  backoff: {
    type: 'exponential' as const,
    delay: 5000,
  },
  // R-11: Retain completed/failed jobs so BullMQ does not allow silent re-enqueue of the same jobId
  removeOnComplete: false,
  removeOnFail: false,
};

export type RenewalLifecycleStage =
  | 'UPCOMING'
  | 'PENDING_RENEWAL'
  | 'DUE_TODAY'
  | 'GRACE_PERIOD'
  | 'LAPSED';

export interface RenewalLifecycleResolution {
  stage: RenewalLifecycleStage;
  targetPolicyStatus: 'PENDING_RENEWAL' | 'LAPSED' | null;
  label: string;
  graceDaysElapsed: number;
  gracePeriodDays: number;
  graceDaysRemaining: number;
  isWithinGracePeriod: boolean;
  isLapsed: boolean;
}

/**
 * Authoritative renewal lifecycle state machine (R-12).
 * Reconciles status transitions and customer/agent messaging with the PRD 15-day grace period:
 * - daysBefore > 30: UPCOMING (policy remains ACTIVE)
 * - 1..30: PENDING_RENEWAL
 * - 0: DUE_TODAY (policy is PENDING_RENEWAL — NOT expired/overdue)
 * - -gracePeriodDays..-1: GRACE_PERIOD (policy remains PENDING_RENEWAL during grace window)
 * - < -gracePeriodDays: LAPSED (policy transitions to LAPSED)
 */
export function resolveRenewalLifecycleState(
  daysBefore: number,
  gracePeriodDays: number = RENEWAL_GRACE_PERIOD_DAYS,
): RenewalLifecycleResolution {
  const effectiveGrace = Math.max(0, Number(gracePeriodDays) || RENEWAL_GRACE_PERIOD_DAYS);

  if (daysBefore > 30) {
    return {
      stage: 'UPCOMING',
      targetPolicyStatus: null,
      label: `${daysBefore} Days`,
      graceDaysElapsed: 0,
      gracePeriodDays: effectiveGrace,
      graceDaysRemaining: effectiveGrace,
      isWithinGracePeriod: false,
      isLapsed: false,
    };
  }

  if (daysBefore > 0) {
    return {
      stage: 'PENDING_RENEWAL',
      targetPolicyStatus: 'PENDING_RENEWAL',
      label: `${daysBefore} Days`,
      graceDaysElapsed: 0,
      gracePeriodDays: effectiveGrace,
      graceDaysRemaining: effectiveGrace,
      isWithinGracePeriod: false,
      isLapsed: false,
    };
  }

  if (daysBefore === 0) {
    return {
      stage: 'DUE_TODAY',
      targetPolicyStatus: 'PENDING_RENEWAL',
      label: 'DUE TODAY',
      graceDaysElapsed: 0,
      gracePeriodDays: effectiveGrace,
      graceDaysRemaining: effectiveGrace,
      isWithinGracePeriod: false,
      isLapsed: false,
    };
  }

  const overdueDays = Math.abs(daysBefore);
  if (overdueDays <= effectiveGrace) {
    return {
      stage: 'GRACE_PERIOD',
      targetPolicyStatus: 'PENDING_RENEWAL',
      label: `GRACE PERIOD (Day ${overdueDays} of ${effectiveGrace})`,
      graceDaysElapsed: overdueDays,
      gracePeriodDays: effectiveGrace,
      graceDaysRemaining: Math.max(0, effectiveGrace - overdueDays),
      isWithinGracePeriod: true,
      isLapsed: false,
    };
  }

  return {
    stage: 'LAPSED',
    targetPolicyStatus: 'LAPSED',
    label: 'LAPSED',
    graceDaysElapsed: overdueDays,
    gracePeriodDays: effectiveGrace,
    graceDaysRemaining: 0,
    isWithinGracePeriod: false,
    isLapsed: true,
  };
}

export function buildRenewalIdempotencyKey(
  policyId: string,
  renewalCycle: number | string | undefined,
  offsetDays: number,
): string {
  return `renewal-reminder:${policyId}:${renewalCycle ?? 'LEGACY'}:${offsetDays}`;
}

export interface ResolvedRenewalConfiguration {
  configId: string | null;
  name: string;
  policyType: string | null;
  vehicleCategory: string | null;
  lookAheadDays: number;
  reminderOffsets: number[];
  escalationDays: number;
  source: 'PRODUCT_AND_CATEGORY' | 'PRODUCT' | 'GLOBAL' | 'DEFAULT';
}

function normalizeOffsets(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_RENEWAL_OFFSETS];
  const valid = Array.from(
    new Set(
      raw
        .map((v) => Number(v))
        .filter((v) => Number.isFinite(v) && Number.isInteger(v)),
    ),
  ).sort((a, b) => b - a);
  return valid.length > 0 ? valid : [...DEFAULT_RENEWAL_OFFSETS];
}

/**
 * Authoritative per-product RenewalConfiguration resolver (R-08).
 * Precedence:
 *   1. Active config matching exact (productType, vehicleCategory)
 *   2. Active config matching (productType, null)
 *   3. Active global default config (null, null)
 *   4. Canonical defaults: offsets [45, 30, 15, 7, 0, -1], lookAheadDays 60, escalationDays 3
 */
export async function resolveRenewalConfiguration(
  prisma: any,
  policy?: any,
): Promise<ResolvedRenewalConfiguration> {
  const productType = policy ? resolveRenewalProductType(policy) : null;
  const vehicleCategory = policy?.vehicleCategory
    ? String(policy.vehicleCategory).toUpperCase()
    : policy?.vehicle?.category
      ? String(policy.vehicle.category).toUpperCase()
      : null;

  let configs: any[] = [];
  try {
    if (typeof prisma?.renewalConfiguration?.findMany === 'function') {
      const found = await prisma.renewalConfiguration.findMany({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (Array.isArray(found)) configs = found;
    } else if (typeof prisma?.renewalConfiguration?.findFirst === 'function') {
      const found = await prisma.renewalConfiguration.findFirst({
        where: { isActive: true },
        orderBy: { createdAt: 'asc' },
      });
      if (found) configs = [found];
    }
  } catch {
    configs = [];
  }

  const pick = (match: any, source: ResolvedRenewalConfiguration['source']): ResolvedRenewalConfiguration => ({
    configId: match.id ?? null,
    name: match.name || 'Default',
    policyType: match.policyType ?? null,
    vehicleCategory: match.vehicleCategory ?? null,
    lookAheadDays:
      Number.isFinite(Number(match.lookAheadDays)) && Number(match.lookAheadDays) > 0
        ? Number(match.lookAheadDays)
        : DEFAULT_LOOK_AHEAD_DAYS,
    reminderOffsets: normalizeOffsets(match.reminderOffsets),
    escalationDays:
      Number.isFinite(Number(match.escalationDays)) && Number(match.escalationDays) >= 0
        ? Number(match.escalationDays)
        : DEFAULT_ESCALATION_DAYS,
    source,
  });

  if (productType && vehicleCategory) {
    const exact = configs.find(
      (c) =>
        String(c.policyType || '').toUpperCase() === productType &&
        String(c.vehicleCategory || '').toUpperCase() === vehicleCategory,
    );
    if (exact) return pick(exact, 'PRODUCT_AND_CATEGORY');
  }

  if (productType) {
    const byProduct = configs.find(
      (c) =>
        String(c.policyType || '').toUpperCase() === productType &&
        !c.vehicleCategory,
    );
    if (byProduct) return pick(byProduct, 'PRODUCT');
  }

  const global = configs.find((c) => !c.policyType && !c.vehicleCategory);
  if (global) return pick(global, 'GLOBAL');

  return {
    configId: null,
    name: 'Canonical Default',
    policyType: null,
    vehicleCategory: null,
    lookAheadDays: DEFAULT_LOOK_AHEAD_DAYS,
    reminderOffsets: [...DEFAULT_RENEWAL_OFFSETS],
    escalationDays: DEFAULT_ESCALATION_DAYS,
    source: 'DEFAULT',
  };
}

export type RenewalExpiryComponent = 'OD' | 'TP' | 'POLICY' | 'FALLBACK_NOW';

export interface ResolvedRenewalExpiry {
  effectiveExpiryDate: Date;
  component: RenewalExpiryComponent;
  odExpiryDate: Date | null;
  tpExpiryDate: Date | null;
  policyExpiryDate: Date | null;
  isBundledMultiYearTp: boolean;
}

export interface CanonicalRenewalDates {
  policyExpiryDate: Date;
  expiryComponent: RenewalExpiryComponent;
  odExpiryDate: Date | null;
  tpExpiryDate: Date | null;
  isBundledMultiYearTp: boolean;
  reminderDispatchDate: Date;
  agentFollowUpDeadline: Date;
  quotationDeadline: Date;
  offsetDays: number;
}

function parseValidDate(value: unknown): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Authoritative renewal expiry resolver (R-05).
 * Understands product line (MOTOR / HEALTH / LIFE) and motor coverage components:
 * - HEALTH / LIFE: strictly policy.expiryDate
 * - MOTOR STANDALONE_OD: odExpiryDate (fallback expiryDate)
 * - MOTOR THIRD_PARTY_ONLY: tpExpiryDate (fallback expiryDate)
 * - MOTOR PACKAGE_COMPREHENSIVE: earliest valid date across odExpiryDate, tpExpiryDate, expiryDate
 */
export function resolveEffectiveRenewalExpiry(policy: any): ResolvedRenewalExpiry {
  const productType = resolveRenewalProductType(policy);
  const odExpiryDate = parseValidDate(policy?.odExpiryDate);
  const tpExpiryDate = parseValidDate(policy?.tpExpiryDate);
  const policyExpiryDate = parseValidDate(policy?.expiryDate);
  const isBundledMultiYearTp = Boolean(
    odExpiryDate && tpExpiryDate && tpExpiryDate.getTime() > odExpiryDate.getTime(),
  );

  if (productType === 'HEALTH' || productType === 'LIFE') {
    const chosen = policyExpiryDate || new Date();
    return {
      effectiveExpiryDate: chosen,
      component: policyExpiryDate ? 'POLICY' : 'FALLBACK_NOW',
      odExpiryDate: null,
      tpExpiryDate: null,
      policyExpiryDate,
      isBundledMultiYearTp: false,
    };
  }

  const motorType = normalizeMotorPolicyType(
    policy?.policyType || policy?.quotation?.policyType,
  );

  if (motorType === 'STANDALONE_OD') {
    if (odExpiryDate) {
      return {
        effectiveExpiryDate: odExpiryDate,
        component: 'OD',
        odExpiryDate,
        tpExpiryDate,
        policyExpiryDate,
        isBundledMultiYearTp,
      };
    }
    const chosen = policyExpiryDate || new Date();
    return {
      effectiveExpiryDate: chosen,
      component: policyExpiryDate ? 'POLICY' : 'FALLBACK_NOW',
      odExpiryDate,
      tpExpiryDate,
      policyExpiryDate,
      isBundledMultiYearTp,
    };
  }

  if (motorType === 'THIRD_PARTY_ONLY') {
    if (tpExpiryDate) {
      return {
        effectiveExpiryDate: tpExpiryDate,
        component: 'TP',
        odExpiryDate,
        tpExpiryDate,
        policyExpiryDate,
        isBundledMultiYearTp: false,
      };
    }
    const chosen = policyExpiryDate || new Date();
    return {
      effectiveExpiryDate: chosen,
      component: policyExpiryDate ? 'POLICY' : 'FALLBACK_NOW',
      odExpiryDate,
      tpExpiryDate,
      policyExpiryDate,
      isBundledMultiYearTp: false,
    };
  }

  // PACKAGE_COMPREHENSIVE (and bundled 1yr OD + 3/5yr TP): earliest valid coverage expiry
  const candidates: Array<{ date: Date; component: RenewalExpiryComponent }> = [];
  if (odExpiryDate) candidates.push({ date: odExpiryDate, component: 'OD' });
  if (tpExpiryDate) candidates.push({ date: tpExpiryDate, component: 'TP' });
  if (policyExpiryDate) candidates.push({ date: policyExpiryDate, component: 'POLICY' });

  if (candidates.length === 0) {
    return {
      effectiveExpiryDate: new Date(),
      component: 'FALLBACK_NOW',
      odExpiryDate,
      tpExpiryDate,
      policyExpiryDate,
      isBundledMultiYearTp,
    };
  }

  candidates.sort((a, b) => a.date.getTime() - b.date.getTime());
  return {
    effectiveExpiryDate: candidates[0].date,
    component: candidates[0].component,
    odExpiryDate,
    tpExpiryDate,
    policyExpiryDate,
    isBundledMultiYearTp,
  };
}

/**
 * Resolves the 4 distinct renewal business dates (R-06) so they are never conflated:
 * - policyExpiryDate: actual earliest coverage expiry requiring renewal
 * - reminderDispatchDate: policyExpiryDate - offsetDays (used for RenewalJob.scheduledFor)
 * - agentFollowUpDeadline: actual policyExpiryDate (canonical meaning of RenewalTask.dueDate)
 * - quotationDeadline: 7 days before policyExpiryDate (preferred lead time for renewal quote)
 */
export function resolveRenewalDates(
  policy: any,
  offsetDays: number = 30,
): CanonicalRenewalDates {
  const resolved = resolveEffectiveRenewalExpiry(policy);
  const effective = resolved.effectiveExpiryDate;

  const reminderDispatchDate = new Date(effective.getTime());
  reminderDispatchDate.setDate(reminderDispatchDate.getDate() - offsetDays);

  const quotationDeadline = new Date(effective.getTime());
  quotationDeadline.setDate(quotationDeadline.getDate() - 7);

  return {
    policyExpiryDate: effective,
    expiryComponent: resolved.component,
    odExpiryDate: resolved.odExpiryDate,
    tpExpiryDate: resolved.tpExpiryDate,
    isBundledMultiYearTp: resolved.isBundledMultiYearTp,
    reminderDispatchDate,
    agentFollowUpDeadline: effective,
    quotationDeadline,
    offsetDays,
  };
}

export interface CanonicalPostalAddress {
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  formatted: string;
}

export interface CanonicalRenewalIdentity {
  contactId: string | null;
  customerId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  customerAlternatePhone: string | null;
  customerEmail: string | null;
  customerAddress: CanonicalPostalAddress | null;
}

export interface PreviousPricingBreakdown {
  calculationVersion: string | null;
  policyType: 'THIRD_PARTY_ONLY' | 'STANDALONE_OD' | 'PACKAGE_COMPREHENSIVE' | null;
  tpTenure: number | null;
  odGross: number | null;
  tpGross: number | null;
  paGross: number | null;
  paidDriverGross: number | null;
  addonGross: number | null;
  grossBeforeDiscount: number | null;
  totalGst: number | null;
  totalDiscount: number | null;
  finalPayable: number | null;
  ncbPercentage: number | null;
}

export interface CanonicalRenewalRecord extends CanonicalRenewalIdentity {
  policyId: string;
  policyNumber: string | null;
  internalPolicyNumber: string | null;
  productType: RenewalProductType;
  insurerName: string | null;
  registrationNumber: string | null;
  vehicleCategory: string | null;
  currentNcb: number | null;
  lastPremium: number | null;
  previousPricingBreakdown: PreviousPricingBreakdown | null;
  missingMandatoryFields: string[];
  missingPostalFields: string[];
  optionalFields: string[];
  postalNoticeReady: boolean;
  dataQualityStatus: 'COMPLETE' | 'INCOMPLETE';
}

export function normalizeMotorPolicyType(
  raw?: unknown,
): 'THIRD_PARTY_ONLY' | 'STANDALONE_OD' | 'PACKAGE_COMPREHENSIVE' {
  const val = String(raw || '').toUpperCase().trim();
  if (val === 'THIRD_PARTY_ONLY' || val === 'TP_ONLY' || val === 'THIRD_PARTY' || val === 'TP' || val === 'LIABILITY_ONLY') {
    return 'THIRD_PARTY_ONLY';
  }
  if (val === 'STANDALONE_OD' || val === 'SAOD' || val === 'OD_ONLY') {
    return 'STANDALONE_OD';
  }
  return 'PACKAGE_COMPREHENSIVE';
}

export function extractPreviousPricingBreakdown(
  policy: any,
): PreviousPricingBreakdown | null {
  const snap = (policy?.quotation?.calculationSnapshot as Record<string, any>) || null;
  if (!snap || typeof snap !== 'object') return null;

  const outputs = (snap.outputs as Record<string, any>) || {};
  const inputs = (snap.inputs as Record<string, any>) || {};
  const summary = (outputs.payableSummary as Record<string, any>) || (outputs.summary as Record<string, any>) || {};

  const odGross = toFiniteNumberOrNull(
    outputs.baseOdPremium ?? outputs.od?.gross ?? summary.odGrossPremium,
  );
  const tpGross = toFiniteNumberOrNull(
    outputs.baseTpPremium ?? outputs.tp?.base ?? summary.tpGrossPremium,
  );
  const paGross = toFiniteNumberOrNull(
    outputs.paPremium ?? outputs.pa?.premium ?? summary.paGrossPremium,
  );
  const paidDriverGross = toFiniteNumberOrNull(
    outputs.paidDriverPremium ?? outputs.paidDriver?.premium ?? summary.paidDriverGrossPremium,
  );
  const addonGross = toFiniteNumberOrNull(
    outputs.addonPremium ?? outputs.od?.addons ?? summary.addonGrossPremium,
  );
  const grossBeforeDiscount = toFiniteNumberOrNull(
    outputs.grossBasePremium ?? outputs.basePremium ?? summary.grossPremium,
  );
  const totalGst = toFiniteNumberOrNull(
    outputs.totalGst ?? outputs.gstTotal ?? summary.totalGst ?? summary.componentGstTotal,
  );
  const totalDiscount = toFiniteNumberOrNull(
    outputs.totalDiscountAmount ?? outputs.totalDiscount ?? summary.totalDiscount,
  );
  const finalPayable = toFiniteNumberOrNull(
    outputs.finalPayableAmount ?? outputs.totalPremium ?? summary.finalPayable ?? snap.totalPremium,
  );
  const ncbPercentage = toFiniteNumberOrNull(
    inputs.effectiveNcb ?? outputs.underwriting?.ncbPercentage ?? policy?.quotation?.ncbPercentage,
  );
  const tpTenure = toFiniteNumberOrNull(
    inputs.tpTenure ?? inputs.tpTenureYears ?? outputs.tenure ?? policy?.policyTenure,
  );

  const hasAnyValue =
    odGross !== null ||
    tpGross !== null ||
    grossBeforeDiscount !== null ||
    totalGst !== null ||
    finalPayable !== null;
  if (!hasAnyValue) return null;

  return {
    calculationVersion: cleanText(snap.calculationVersion ?? policy?.quotation?.calculationVersion),
    policyType: inputs.policyType ? normalizeMotorPolicyType(inputs.policyType) : policy?.policyType ? normalizeMotorPolicyType(policy.policyType) : null,
    tpTenure,
    odGross,
    tpGross,
    paGross,
    paidDriverGross,
    addonGross,
    grossBeforeDiscount,
    totalGst,
    totalDiscount,
    finalPayable,
    ncbPercentage,
  };
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\u00a0/g, ' ').trim();
  return trimmed.length > 0 ? trimmed : null;
}

function joinName(first?: unknown, last?: unknown): string | null {
  const f = cleanText(first);
  const l = cleanText(last);
  if (!f && !l) return null;
  return [f, l].filter(Boolean).join(' ');
}

function toFiniteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function resolveRenewalProductType(policy: any): RenewalProductType {
  const policyType = String(policy?.policyType || '').toUpperCase();
  const quotationProductType = String(
    policy?.quotation?.productType || '',
  ).toUpperCase();
  const motorMetaProduct = String(
    (policy?.motorMetadata as Record<string, any>)?.productType || '',
  ).toUpperCase();

  if (
    policyType === 'LIFE' ||
    quotationProductType === 'LIFE' ||
    motorMetaProduct === 'LIFE' ||
    Boolean(policy?.quotation?.lifeCaseId || policy?.quotation?.lifeCase)
  ) {
    return 'LIFE';
  }

  if (
    policyType === 'HEALTH' ||
    quotationProductType === 'HEALTH' ||
    motorMetaProduct === 'HEALTH' ||
    Boolean(policy?.quotation?.healthCaseId || policy?.quotation?.healthCase) ||
    (Array.isArray(policy?.members) && policy.members.length > 0)
  ) {
    return 'HEALTH';
  }

  return 'MOTOR';
}

/**
 * Resolves customer identity across Policy -> Proposer Metadata -> Customer -> Contact -> Migrated Contact.customer.
 * Never fabricates placeholder names, phone numbers, or addresses.
 */
export function resolveCanonicalCustomerIdentity(
  policy: any,
): CanonicalRenewalIdentity {
  const motorMeta = (policy?.motorMetadata as Record<string, any>) || {};
  const quotationMeta =
    (policy?.quotation?.motorMetadata as Record<string, any>) || {};
  const proposer =
    (motorMeta.proposerDetails as Record<string, any>) ||
    (quotationMeta.proposerDetails as Record<string, any>) ||
    {};

  const healthSnap = policy?.quotation?.healthCase?.customerSnapshot || {};
  const lifeCase = policy?.quotation?.lifeCase || {};
  const directCustomer = policy?.customer || policy?.quotation?.customer || null;
  const contact = policy?.contact || policy?.quotation?.contact || null;
  const migratedCustomer = contact?.customer || null;

  const healthName =
    cleanText(healthSnap.customerName) ||
    joinName(healthSnap.firstName, healthSnap.lastName);
  const lifeName =
    cleanText(lifeCase.lifeAssuredName) ||
    cleanText(lifeCase.proposerName) ||
    joinName(lifeCase.firstName, lifeCase.lastName);

  const customerName =
    joinName(directCustomer?.firstName, directCustomer?.lastName) ||
    cleanText(proposer.customerName) ||
    healthName ||
    lifeName ||
    joinName(contact?.firstName, contact?.lastName) ||
    joinName(migratedCustomer?.firstName, migratedCustomer?.lastName) ||
    null;

  const customerPhone =
    cleanText(directCustomer?.mobile) ||
    cleanText(proposer.mobileNumber) ||
    cleanText(quotationMeta.proposerDetails?.mobileNumber) ||
    cleanText(contact?.phone) ||
    cleanText(migratedCustomer?.mobile) ||
    null;

  const customerAlternatePhone =
    cleanText(contact?.alternatePhone) ||
    cleanText(proposer.alternateMobileNumber) ||
    cleanText(quotationMeta.proposerDetails?.alternateMobileNumber) ||
    null;

  const customerEmail =
    cleanText(directCustomer?.email) ||
    cleanText(proposer.emailId) ||
    cleanText(proposer.email) ||
    cleanText(quotationMeta.proposerDetails?.emailId) ||
    cleanText(quotationMeta.proposerDetails?.email) ||
    cleanText(contact?.email) ||
    cleanText(migratedCustomer?.email) ||
    null;

  const addressSource =
    cleanText(policy?.addressLine1) || cleanText(policy?.city) || cleanText(policy?.pincode)
      ? policy
      : cleanText(directCustomer?.addressLine1) ||
          cleanText(directCustomer?.city) ||
          cleanText(directCustomer?.pincode)
        ? directCustomer
        : cleanText(migratedCustomer?.addressLine1) ||
            cleanText(migratedCustomer?.city) ||
            cleanText(migratedCustomer?.pincode)
          ? migratedCustomer
          : null;

  let customerAddress: CanonicalPostalAddress | null = null;
  if (addressSource) {
    const line1 = cleanText(addressSource.addressLine1);
    const line2 = cleanText(addressSource.addressLine2);
    const city = cleanText(addressSource.city);
    const state = cleanText(addressSource.state);
    const pincode = cleanText(addressSource.pincode);
    const formatted = [line1, line2, city, state, pincode]
      .filter(Boolean)
      .join(', ');
    if (formatted) {
      customerAddress = { line1, line2, city, state, pincode, formatted };
    }
  }

  return {
    contactId: policy?.contactId || contact?.id || null,
    customerId: policy?.customerId || directCustomer?.id || migratedCustomer?.id || null,
    customerName,
    customerPhone,
    customerAlternatePhone,
    customerEmail,
    customerAddress,
  };
}

/**
 * Resolves the canonical renewal worklist record from Policy + linked entities without fabricating fallbacks.
 */
export function resolveCanonicalRenewalRecord(
  policy: any,
  effectiveExpiry?: Date | null,
): CanonicalRenewalRecord {
  const productType = resolveRenewalProductType(policy);
  const identity = resolveCanonicalCustomerIdentity(policy);

  const vehicleMeta = (policy?.motorMetadata as Record<string, any>) || {};
  const vehicleMetaDetails =
    (vehicleMeta.vehicleDetails as Record<string, any>) || {};
  const quotationMeta =
    (policy?.quotation?.motorMetadata as Record<string, any>) || {};

  const policyNumber =
    cleanText(policy?.actualPolicyNumber) ||
    cleanText(policy?.policyNumber) ||
    null;
  const internalPolicyNumber = cleanText(policy?.policyNumber) || null;

  const insurerName =
    cleanText(policy?.insurerNameSnapshot) ||
    cleanText((policy?.insurerDetail?.submissionPayload as any)?.insurerName) ||
    cleanText(policy?.quotation?.insurerName) ||
    cleanText(policy?.activeTpInsurer) ||
    cleanText(vehicleMeta.insurerName) ||
    cleanText(quotationMeta.insurerName) ||
    cleanText((policy?.quotation?.calculationSnapshot as any)?.inputs?.insurer) ||
    null;

  const registrationNumber =
    cleanText(policy?.vehicle?.registrationNumber) ||
    cleanText(policy?.quotation?.registrationNumber) ||
    cleanText(vehicleMeta.registrationNumber) ||
    cleanText(vehicleMetaDetails.registrationNumber) ||
    cleanText(quotationMeta.registrationNumber) ||
    null;

  const vehicleCategory =
    cleanText(policy?.vehicleCategory) ||
    cleanText(policy?.vehicle?.category) ||
    cleanText(policy?.quotation?.vehicleCategory) ||
    cleanText(vehicleMeta.vehicleCategory) ||
    cleanText(vehicleMetaDetails.vehicleCategory) ||
    null;

  const normalizedMotorPolicyType =
    productType === 'MOTOR' ? normalizeMotorPolicyType(policy?.policyType || policy?.quotation?.policyType) : null;
  const isMotorTpOnly = normalizedMotorPolicyType === 'THIRD_PARTY_ONLY';

  let currentNcb: number | null = null;
  if (productType === 'MOTOR' && !isMotorTpOnly) {
    const quotePolicyDetails =
      (quotationMeta.policyDetails as Record<string, any>) || {};
    const vehiclePolicyDetails =
      (vehicleMeta.policyDetails as Record<string, any>) || {};
    const quoteSnapInputs =
      ((policy?.quotation?.calculationSnapshot as Record<string, any>)
        ?.inputs as Record<string, any>) || {};

    const ncbCandidates = [
      policy?.quotation?.ncbPercentage,
      vehiclePolicyDetails.ncbPercentage,
      quotePolicyDetails.ncbPercentage,
      quoteSnapInputs.effectiveNcb,
      quoteSnapInputs.ncbPercent,
    ];
    for (const candidate of ncbCandidates) {
      const parsed = toFiniteNumberOrNull(candidate);
      if (parsed !== null && parsed >= 0) {
        currentNcb = parsed;
        break;
      }
    }
  }

  const premiumCandidates = [
    policy?.actualPremium,
    policy?.premiumAmount,
    policy?.quotation?.totalPremium,
  ];
  let lastPremium: number | null = null;
  for (const candidate of premiumCandidates) {
    const parsed = toFiniteNumberOrNull(candidate);
    if (parsed !== null && parsed > 0) {
      lastPremium = parsed;
      break;
    }
  }

  const missingMandatoryFields: string[] = [];
  if (!policyNumber) missingMandatoryFields.push('policyNumber');
  if (!identity.customerName) missingMandatoryFields.push('customerName');
  if (!insurerName) missingMandatoryFields.push('insurerName');
  if (!effectiveExpiry && !policy?.expiryDate && !policy?.odExpiryDate) {
    missingMandatoryFields.push('expiryDate');
  }
  if (lastPremium === null) missingMandatoryFields.push('lastPremium');

  if (productType === 'MOTOR') {
    if (!registrationNumber) missingMandatoryFields.push('registrationNumber');
    if (!isMotorTpOnly && currentNcb === null) missingMandatoryFields.push('currentNcb');
  }

  const missingPostalFields: string[] = [];
  if (!identity.customerName) missingPostalFields.push('customerName');
  if (!policyNumber) missingPostalFields.push('policyNumber');
  if (!insurerName) missingPostalFields.push('insurerName');
  if (!effectiveExpiry && !policy?.expiryDate && !policy?.odExpiryDate) {
    missingPostalFields.push('expiryDate');
  }
  if (!identity.customerAddress) missingPostalFields.push('customerAddress');

  const optionalFields = [
    'customerAlternatePhone',
    'customerEmail',
    'vehicleCategory',
    'renewalTaskId',
    ...(productType !== 'MOTOR' || isMotorTpOnly ? ['currentNcb'] : []),
    ...(productType !== 'MOTOR' ? ['registrationNumber'] : []),
  ];

  const previousPricingBreakdown = extractPreviousPricingBreakdown(policy);

  return {
    policyId: policy?.id,
    policyNumber,
    internalPolicyNumber,
    productType,
    insurerName,
    registrationNumber,
    vehicleCategory,
    currentNcb,
    lastPremium,
    previousPricingBreakdown,
    ...identity,
    missingMandatoryFields,
    missingPostalFields,
    optionalFields,
    postalNoticeReady: missingPostalFields.length === 0,
    dataQualityStatus:
      missingMandatoryFields.length === 0 ? 'COMPLETE' : 'INCOMPLETE',
  };
}
