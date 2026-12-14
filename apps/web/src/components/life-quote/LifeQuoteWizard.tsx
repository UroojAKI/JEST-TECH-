'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ArrowRight,
  Shield,
  ShieldCheck,
  User,
  Heart,
  Users,
  CheckCircle2,
  FileText,
  Loader2,
  Activity,
  AlertCircle,
  Building2,
  Upload,
  X,
  FileCheck,
  Calculator,
  Percent,
} from 'lucide-react';
import { lifeQuotationRepository } from '../../repositories/life-quotation.repository';
import { AgentSelector } from '../agents/AgentSelector';
import { usePincodeLookup } from '../../hooks/usePincodeLookup';
import {
  ANNUITY_OPTIONS,
  AVAILABLE_LIFE_INSURERS,
  CATEGORY_TO_PRISMA_MAP,
  GENDERS,
  OCCUPATIONS,
  PLAN_CATEGORIES,
  POLICY_FORMS,
  PROPOSER_RELATIONS,
  SECTION_A_FIELDS,
  SMOKER_STATUSES,
  calculateBmi,
  isJointLifeAnnuity,
  labelOf,
} from './lifeFormConfig';
import { FieldLabel, LifeFields, YesNo, inputCls } from './LifeFields';

const STEPS = [
  'Proposer & Contact',
  'Life Assured & Underwriting',
  'Plan Category & Quotation',
];

export function LifeQuoteWizard({
  contactId: initialContactId,
  leadId,
}: {
  contactId?: string;
  leadId?: string;
}) {
  const router = useRouter();
  const [step, setStep] = useState(0);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Agent Assignment State
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [selectedAgentCode, setSelectedAgentCode] = useState<string>('');
  const [selectedAgentCodeSystem, setSelectedAgentCodeSystem] = useState<string>('');
  const [isManualAgent, setIsManualAgent] = useState(false);
  const [manualAgentDetails, setManualAgentDetails] = useState<{ name: string; code?: string; phone?: string } | null>(null);

  // Step 0: Proposer & Contact State
  const [proposer, setProposer] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    alternatePhone: '',
    email: '',
    panNumber: '',
    aadhaarNumber: '',
    dateOfBirth: '',
    gender: 'MALE',
    occupation: 'SALARIED',
    annualIncome: '' as number | '',
    existingLifeCoverAmount: '' as number | '',
    addressLine1: '',
    city: '',
    state: '',
    pincode: '',
  });

  const {
    isLoading: isPincodeLoading,
    infoMessage: pincodeInfoMessage,
    isKarnataka: isPincodeKarnataka,
    lookupPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city: autoCity, state: autoState }) => {
      setProposer((prev) => ({ ...prev, city: autoCity, state: autoState }));
    },
  });

  // Step 1: Life Assured & Underwriting State (Swapped: Now Step 1)
  const [isLifeAssuredDifferent, setIsLifeAssuredDifferent] = useState(false);
  const [proposerRelation, setProposerRelation] = useState('SELF');
  const [lifeAssuredName, setLifeAssuredName] = useState('');
  const [lifeAssuredDob, setLifeAssuredDob] = useState('');
  const [lifeAssuredGender, setLifeAssuredGender] = useState('MALE');

  const [smokerStatus, setSmokerStatus] = useState('NON_SMOKER');
  const [heightCm, setHeightCm] = useState<number | ''>('');
  const [weightKg, setWeightKg] = useState<number | ''>('');
  const [occupationRiskCategory, setOccupationRiskCategory] = useState('CLASS_1_STANDARD');
  const [hasPreExistingIllness, setHasPreExistingIllness] = useState(false);
  const [medicalHistoryDetails, setMedicalHistoryDetails] = useState('');

  // Secondary Life Assured for Joint Life Annuity
  const [secondaryLife, setSecondaryLife] = useState({
    fullName: '',
    dateOfBirth: '',
    gender: 'FEMALE',
    relationToPrimary: 'SPOUSE',
    hasPreExistingIllness: false,
    medicalNotes: '',
  });

  // Step 2: Plan Category & Quotation State (Swapped: Now Step 2)
  const [planCategory, setPlanCategory] = useState<string>('TERM_LIFE');
  const [policyForm, setPolicyForm] = useState<string>('NEW_POLICY');
  const [categoryData, setCategoryData] = useState<Record<string, any>>({
    deathBenefitPayoutOption: 'LUMP_SUM',
    terminalIllnessBenefitIncluded: true,
  });

  // Quotation Pricing & Calculation State
  const [quotationPricing, setQuotationPricing] = useState({
    insurerName: 'HDFC Life Insurance Co.',
    customInsurerName: '',
    basePremium: '' as number | '',
    gstRate: 18 as number | '',
    gstAmount: '' as number | '',
    totalAmount: '' as number | '',
    discountPercent: 0 as number | '',
    discountAmount: 0 as number | '',
    payableAmount: '' as number | '',
  });

  // Preload contact if ID passed
  const { data: contactData } = useQuery({
    queryKey: ['life-contact-preload', initialContactId],
    queryFn: () => (initialContactId ? lifeQuotationRepository.getContact(initialContactId) : null),
    enabled: Boolean(initialContactId),
  });

  useEffect(() => {
    if (contactData) {
      setProposer((prev) => ({
        ...prev,
        firstName: contactData.firstName || prev.firstName,
        lastName: contactData.lastName || prev.lastName,
        phone: contactData.phone || prev.phone,
        alternatePhone: contactData.alternatePhone || prev.alternatePhone,
        email: contactData.email || prev.email,
        panNumber: contactData.panNumber || prev.panNumber,
        aadhaarNumber: contactData.aadhaarNumber || prev.aadhaarNumber,
        addressLine1: contactData.addressLine1 || prev.addressLine1,
        city: contactData.city || prev.city,
        state: contactData.state || prev.state,
        pincode: contactData.pincode || prev.pincode,
      }));
    }
  }, [contactData]);

  // Reset categoryData defaults on category switch
  const handleCategoryChange = (newCat: string) => {
    setPlanCategory(newCat);
    const fields = SECTION_A_FIELDS[newCat] || [];
    const defaults: Record<string, any> = {};
    for (const f of fields) {
      if (f.defaultValue !== undefined && f.type !== 'number') {
        defaults[f.key] = f.defaultValue;
      }
    }
    setCategoryData(defaults);
  };

  // Live BMI calculation
  const calculatedBmi = useMemo(() => {
    return calculateBmi(
      typeof weightKg === 'number' ? weightKg : null,
      typeof heightCm === 'number' ? heightCm : null,
    );
  }, [weightKg, heightCm]);

  // Check if current category requires Joint Life Annuity
  const isJointAnnuity = useMemo(() => {
    return planCategory === 'ANNUITY_PENSION' && isJointLifeAnnuity(categoryData.annuityOption);
  }, [planCategory, categoryData.annuityOption]);

  // Pricing calculation handlers
  const handleBasePremiumChange = (val: string) => {
    if (val === '') {
      setQuotationPricing((prev) => ({
        ...prev,
        basePremium: '',
        gstAmount: '',
        totalAmount: '',
        discountAmount: '',
        payableAmount: '',
      }));
      return;
    }
    const base = Math.max(0, Number(val));
    const rate = typeof quotationPricing.gstRate === 'number' ? quotationPricing.gstRate : 18;
    const gst = Math.round(base * (rate / 100));
    const total = base + gst;
    const discPct = typeof quotationPricing.discountPercent === 'number' ? quotationPricing.discountPercent : 0;
    const discAmt = Math.round(base * (discPct / 100));
    const payable = Math.max(0, total - discAmt);
    setQuotationPricing((prev) => ({
      ...prev,
      basePremium: base,
      gstAmount: gst,
      totalAmount: total,
      discountAmount: discAmt,
      payableAmount: payable,
    }));
  };

  const handleGstRateChange = (val: string) => {
    if (val === '') {
      setQuotationPricing((prev) => ({
        ...prev,
        gstRate: '',
        gstAmount: '',
        totalAmount: prev.basePremium !== '' ? Number(prev.basePremium) : '',
        payableAmount: prev.basePremium !== '' ? Math.max(0, Number(prev.basePremium) - (typeof prev.discountAmount === 'number' ? prev.discountAmount : 0)) : '',
      }));
      return;
    }
    const rate = Math.max(0, Number(val));
    const base = typeof quotationPricing.basePremium === 'number' ? quotationPricing.basePremium : 0;
    const gst = Math.round(base * (rate / 100));
    const total = base + gst;
    const discAmt = typeof quotationPricing.discountAmount === 'number' ? quotationPricing.discountAmount : 0;
    const payable = Math.max(0, total - discAmt);
    setQuotationPricing((prev) => ({
      ...prev,
      gstRate: rate,
      gstAmount: base > 0 ? gst : '',
      totalAmount: base > 0 ? total : '',
      payableAmount: base > 0 ? payable : '',
    }));
  };

  const handleDiscountPercentChange = (val: string) => {
    if (val === '') {
      const total = typeof quotationPricing.totalAmount === 'number' ? quotationPricing.totalAmount : 0;
      setQuotationPricing((prev) => ({
        ...prev,
        discountPercent: '',
        discountAmount: 0,
        payableAmount: total > 0 ? total : '',
      }));
      return;
    }
    const discPct = Math.max(0, Math.min(100, Number(val)));
    const base = typeof quotationPricing.basePremium === 'number' ? quotationPricing.basePremium : 0;
    const total = typeof quotationPricing.totalAmount === 'number' ? quotationPricing.totalAmount : 0;
    const discAmt = Math.round(base * (discPct / 100));
    const payable = Math.max(0, total - discAmt);
    setQuotationPricing((prev) => ({
      ...prev,
      discountPercent: discPct,
      discountAmount: discAmt,
      payableAmount: total > 0 ? payable : '',
    }));
  };

  const handlePayableChange = (val: string) => {
    const payable = val === '' ? '' : Math.max(0, Number(val));
    const base = typeof quotationPricing.basePremium === 'number' ? quotationPricing.basePremium : 0;
    const total = typeof quotationPricing.totalAmount === 'number' ? quotationPricing.totalAmount : 0;
    if (typeof payable === 'number' && total > 0 && base > 0) {
      const discAmt = Math.max(0, total - payable);
      const discPct = Number(((discAmt / base) * 100).toFixed(2));
      setQuotationPricing((prev) => ({
        ...prev,
        payableAmount: payable,
        discountAmount: discAmt,
        discountPercent: discPct,
      }));
    } else {
      setQuotationPricing((prev) => ({
        ...prev,
        payableAmount: payable,
      }));
    }
  };

  // Validation per step
  const validateStep = (currentStep: number): boolean => {
    // Step 0: Proposer & Contact
    if (currentStep === 0) {
      if (!proposer.firstName.trim()) {
        toast.error('Proposer first name is required.');
        return false;
      }
      const cleanPhone = proposer.phone.replace(/\D/g, '');
      if (cleanPhone.length < 10) {
        toast.error('Please enter a valid 10-digit mobile number.');
        return false;
      }
      return true;
    }

    // Step 1: Life Assured & Underwriting
    if (currentStep === 1) {
      if (isLifeAssuredDifferent) {
        if (!lifeAssuredName.trim()) {
          toast.error('Please enter the Life Assured full legal name.');
          return false;
        }
        if (!lifeAssuredDob) {
          toast.error('Please enter the Life Assured date of birth.');
          return false;
        }
      }
      if (!heightCm || !weightKg) {
        toast.error('Height and weight are required for underwriting mortality calculation.');
        return false;
      }
      if (isJointAnnuity) {
        if (!secondaryLife.fullName.trim() || !secondaryLife.dateOfBirth) {
          toast.error('Secondary Life Assured details are mandatory for Joint Life Annuity plans.');
          return false;
        }
      }
      return true;
    }

    // Step 2: Plan Category & Quotation
    if (currentStep === 2) {
      const effectiveInsurer =
        quotationPricing.insurerName === 'OTHER'
          ? quotationPricing.customInsurerName.trim()
          : quotationPricing.insurerName;
      if (!effectiveInsurer) {
        toast.error('Please select or specify the Insurance Company.');
        return false;
      }
      const fields = SECTION_A_FIELDS[planCategory] || [];
      for (const f of fields) {
        if (f.required && (categoryData[f.key] === undefined || categoryData[f.key] === '')) {
          toast.error(`Please provide ${f.label}`);
          return false;
        }
      }
      if (!quotationPricing.basePremium || Number(quotationPricing.basePremium) <= 0) {
        toast.error('Please enter a valid Base Premium amount.');
        return false;
      }
      return true;
    }

    return true;
  };

  const handleNext = () => {
    if (validateStep(step)) {
      setStep((s) => Math.min(s + 1, STEPS.length - 1));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleBack = () => {
    setStep((s) => Math.max(s - 1, 0));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async () => {
    if (!validateStep(step)) return;

    try {
      setIsSubmitting(true);

      // 1. Resolve contact or create a new contact
      const contactId =
        initialContactId ||
        (await lifeQuotationRepository.resolveOrCreateContact({
          firstName: proposer.firstName,
          lastName: proposer.lastName,
          phone: proposer.phone,
          alternatePhone: proposer.alternatePhone?.replace(/\D/g, '') || undefined,
          email: proposer.email,
          panNumber: proposer.panNumber,
          aadhaarNumber: proposer.aadhaarNumber,
          dateOfBirth: proposer.dateOfBirth,
          gender: proposer.gender,
        }));

      // 2. Prepare Proposal Case Payload matching CreateLifeQuotationCaseDto
      const canonicalPlanCategory = CATEGORY_TO_PRISMA_MAP[planCategory] || planCategory;
      const canonicalPolicyForm = policyForm === 'RENEWAL_PORTABILITY' ? 'RENEWAL' : policyForm;

      const payload: Record<string, any> = {
        contactId,
        leadId: leadId || undefined,
        agentId: selectedAgentId || undefined,
        planCategory: canonicalPlanCategory,
        policyForm: canonicalPolicyForm,
        occupation: proposer.occupation,
        annualIncome: proposer.annualIncome !== '' ? Number(proposer.annualIncome) : undefined,
        address: proposer.addressLine1
          ? {
              addressLine1: proposer.addressLine1,
              city: proposer.city,
              state: proposer.state,
              pincode: proposer.pincode,
            }
          : undefined,
        proposerKyc: {
          panNumber: proposer.panNumber?.trim() ? proposer.panNumber.trim().toUpperCase() : undefined,
          aadhaarNumber: proposer.aadhaarNumber?.trim() ? proposer.aadhaarNumber.trim() : undefined,
          email: proposer.email?.trim() ? proposer.email.trim() : undefined,
        },
        isLifeAssuredDifferent,
        proposerRelation: isLifeAssuredDifferent ? proposerRelation : 'SELF',
        lifeAssuredName: isLifeAssuredDifferent
          ? lifeAssuredName.trim()
          : `${proposer.firstName} ${proposer.lastName}`.trim(),
        lifeAssuredDob: (isLifeAssuredDifferent ? lifeAssuredDob : proposer.dateOfBirth) || undefined,
        lifeAssuredGender: isLifeAssuredDifferent ? lifeAssuredGender : proposer.gender,

        // Underwriting Mortality
        smokerStatus,
        heightCm: heightCm !== '' ? Number(heightCm) : undefined,
        weightKg: weightKg !== '' ? Number(weightKg) : undefined,
        occupationRiskCategory,
        hasPreExistingIllness,
        medicalHistoryDetails: hasPreExistingIllness ? medicalHistoryDetails : undefined,

        // Category-Specific Parameters
        categoryData: {
          ...categoryData,
          existingLifeCoverAmount:
            proposer.existingLifeCoverAmount !== ''
              ? Number(proposer.existingLifeCoverAmount)
              : undefined,
        },
      };

      // Secondary Life Assured for Joint Life
      if (isJointAnnuity && secondaryLife.fullName.trim()) {
        payload.secondaryLifeAssured = {
          name: secondaryLife.fullName.trim(),
          dateOfBirth: secondaryLife.dateOfBirth,
          gender: secondaryLife.gender,
          relationship: secondaryLife.relationToPrimary || 'SPOUSE',
          smokerStatus: 'NON_SMOKER',
          hasPreExistingIllness: secondaryLife.hasPreExistingIllness,
          medicalNotes: secondaryLife.medicalNotes || undefined,
        };
      }

      // 3. Submit proposal case
      const createdCase = await lifeQuotationRepository.createCase(payload);

      // 4. Submit Quote with calculation
      const effectiveInsurer =
        quotationPricing.insurerName === 'OTHER'
          ? quotationPricing.customInsurerName.trim()
          : quotationPricing.insurerName;

      const sumIns = Number(
        categoryData.sumAssured ||
          categoryData.sumInsured ||
          categoryData.guaranteedDeathBenefit ||
          1000000,
      );
      const termYears = Number(categoryData.policyTermYears || categoryData.tenureYears || 10);
      const pptYears = Number(
        categoryData.premiumPayingTermYears || categoryData.pptYears || termYears,
      );

      const quotePayload = {
        insurerName: effectiveInsurer,
        sumInsured: sumIns,
        basePremium: Number(quotationPricing.basePremium),
        discountAmount: Number(quotationPricing.discountAmount || 0),
        policyTermYears: termYears,
        premiumPayingTermYears: pptYears,
        lifePolicyType: categoryData.policyType || 'INDIVIDUAL_PURE_RISK',
        premiumPaymentType: categoryData.premiumPaymentType || 'LIMITED_PAY',
        premiumFrequency: categoryData.premiumFrequency || 'ANNUAL',
        planCategory: planCategory,
        metadata: {
          gstRate: quotationPricing.gstRate,
          gstAmount: quotationPricing.gstAmount,
          discountPercent: quotationPricing.discountPercent,
          discountAmount: quotationPricing.discountAmount,
          totalAmount: quotationPricing.totalAmount,
          payableAmount: quotationPricing.payableAmount,
          planCategory: planCategory,
          planName: labelOf(PLAN_CATEGORIES, planCategory),
        },
      };

      const createdQuote = await lifeQuotationRepository.addQuote(createdCase.id, quotePayload);

      // 5. Select the created quotation as winning quote
      if (createdQuote?.id) {
        try {
          await lifeQuotationRepository.selectQuote(createdCase.id, createdQuote.id);
        } catch (selErr) {
          console.warn('Select quote warning:', selErr);
        }
      }

      toast.success(`Proposal case ${createdCase.caseCode || ''} created with quotation successfully!`);
      router.push(`/sales/life-quotations/${createdCase.id}`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to create Life proposal case');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-20">
      {/* Back Link */}
      <div className="flex items-center justify-between">
        <Link
          href="/sales/life-quotations"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Life Proposals</span>
        </Link>
        <span className="text-[11px] font-mono text-muted-foreground">
          Step {step + 1} of {STEPS.length}
        </span>
      </div>

      {/* Header */}
      <div className="p-6 rounded-2xl border border-border bg-card shadow-xs">
        <div className="flex items-center gap-2 mb-2">
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-primary/10 text-primary border border-primary/20">
            Life CRM Engine
          </span>
          <span className="text-xs text-muted-foreground">• New Business Proposal</span>
        </div>
        <h1 className="text-2xl font-black text-foreground">Create Life Insurance Proposal</h1>
        <p className="text-xs text-muted-foreground mt-1 max-w-xl">
          Capture proposer details, underwriting metrics, plan parameters, and quotation calculations to generate a verified life insurance proposal.
        </p>

        {/* Wizard Stepper Tabs (3 Steps) */}
        <div className="grid grid-cols-3 gap-3 mt-6">
          {STEPS.map((s, idx) => {
            const isCompleted = idx < step;
            const isCurrent = idx === step;
            return (
              <div
                key={s}
                className={`flex flex-col gap-1 p-3 rounded-xl border transition-all text-left ${
                  isCurrent
                    ? 'border-primary bg-primary/5 text-primary'
                    : isCompleted
                      ? 'border-border bg-muted/40 text-foreground'
                      : 'border-border/60 bg-background/50 text-muted-foreground opacity-60'
                }`}
              >
                <div className="flex items-center gap-1.5">
                  {isCompleted ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />
                  ) : (
                    <div
                      className={`h-3.5 w-3.5 rounded-full flex items-center justify-center text-[9px] font-bold ${
                        isCurrent ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                      }`}
                    >
                      {idx + 1}
                    </div>
                  )}
                  <span className="text-xs font-bold truncate">{s}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Step Content */}
      <div className="p-6 rounded-2xl border border-border bg-card shadow-xs">
        {/* ========================================================================= */}
        {/* STEP 0: PROPOSER & CONTACT                                               */}
        {/* ========================================================================= */}
        {step === 0 && (
          <div className="space-y-6">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <User className="h-5 w-5 text-primary" />
                <div>
                  <h2 className="text-base font-bold text-foreground">Proposer (Policyholder) Information</h2>
                  <p className="text-xs text-muted-foreground">The legal entity or individual entering into the insurance contract.</p>
                </div>
              </div>
              <div className="hidden sm:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-muted/40 border border-border text-[11px] text-muted-foreground">
                <span className="font-semibold text-foreground">Brokerage:</span> JestPolizy Insurance Brokers
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <FieldLabel label="First Name" required>
                <input
                  className={inputCls}
                  placeholder="e.g. Rahul"
                  value={proposer.firstName}
                  onChange={(e) => setProposer({ ...proposer, firstName: e.target.value })}
                />
              </FieldLabel>

              <FieldLabel label="Last Name">
                <input
                  className={inputCls}
                  placeholder="e.g. Sharma"
                  value={proposer.lastName}
                  onChange={(e) => setProposer({ ...proposer, lastName: e.target.value })}
                />
              </FieldLabel>

              <FieldLabel label="Mobile Phone Number" required hint="Used for OTP, communications, and customer matching">
                <input
                  className={inputCls}
                  placeholder="10-digit mobile number"
                  maxLength={10}
                  value={proposer.phone}
                  onChange={(e) => setProposer({ ...proposer, phone: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>

              <FieldLabel label="Alternative Mobile Number" hint="Optional second mobile number">
                <input
                  className={inputCls}
                  placeholder="10-digit alternative number"
                  maxLength={10}
                  value={proposer.alternatePhone}
                  onChange={(e) => setProposer({ ...proposer, alternatePhone: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>

              <FieldLabel label="Email Address">
                <input
                  className={inputCls}
                  type="email"
                  placeholder="rahul.sharma@example.com"
                  value={proposer.email}
                  onChange={(e) => setProposer({ ...proposer, email: e.target.value })}
                />
              </FieldLabel>

              <FieldLabel label="Date of Birth (Proposer)">
                <input
                  className={inputCls}
                  type="date"
                  value={proposer.dateOfBirth}
                  onChange={(e) => setProposer({ ...proposer, dateOfBirth: e.target.value })}
                />
              </FieldLabel>

              <FieldLabel label="Gender (Proposer)">
                <select
                  className={inputCls}
                  value={proposer.gender}
                  onChange={(e) => setProposer({ ...proposer, gender: e.target.value })}
                >
                  {GENDERS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>

              <FieldLabel label="Permanent Account Number (PAN)" hint="Mandatory for high-value term policies">
                <input
                  className={inputCls}
                  placeholder="ABCDE1234F"
                  maxLength={10}
                  value={proposer.panNumber}
                  onChange={(e) => setProposer({ ...proposer, panNumber: e.target.value.toUpperCase() })}
                />
              </FieldLabel>

              <FieldLabel label="Aadhaar Number (12 Digits)">
                <input
                  className={inputCls}
                  placeholder="123456789012"
                  maxLength={12}
                  value={proposer.aadhaarNumber}
                  onChange={(e) => setProposer({ ...proposer, aadhaarNumber: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>

              <FieldLabel label="Proposer Occupation">
                <select
                  className={inputCls}
                  value={proposer.occupation}
                  onChange={(e) => setProposer({ ...proposer, occupation: e.target.value })}
                >
                  {OCCUPATIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>

              <FieldLabel label="Annual Income (INR)" hint="Required for financial underwriting and sum assured justification">
                <input
                  className={inputCls}
                  type="number"
                  step="50000"
                  min="0"
                  placeholder="e.g. 1200000"
                  value={proposer.annualIncome !== undefined ? proposer.annualIncome : ''}
                  onChange={(e) =>
                    setProposer({
                      ...proposer,
                      annualIncome: e.target.value === '' ? '' : Number(e.target.value),
                    })
                  }
                />
              </FieldLabel>

              <div className="sm:col-span-2">
                <FieldLabel label="Existing Life Insurance Covers (Total Sum Assured in INR)" hint="Sum assured of all active policies held across insurers for underwriting limit justification">
                  <input
                    className={inputCls}
                    type="number"
                    step="500000"
                    min="0"
                    placeholder="e.g. 5000000 (Leave blank if no existing life covers)"
                    value={proposer.existingLifeCoverAmount !== undefined ? proposer.existingLifeCoverAmount : ''}
                    onChange={(e) =>
                      setProposer({
                        ...proposer,
                        existingLifeCoverAmount: e.target.value === '' ? '' : Number(e.target.value),
                      })
                    }
                  />
                </FieldLabel>
              </div>
            </div>

            {/* Address Details */}
            <div className="pt-2 border-t border-border">
              <h3 className="text-xs font-bold text-foreground mb-3">Communication Address</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <FieldLabel label="Street Address">
                    <input
                      className={inputCls}
                      placeholder="Flat, building, street..."
                      value={proposer.addressLine1}
                      onChange={(e) => setProposer({ ...proposer, addressLine1: e.target.value })}
                    />
                  </FieldLabel>
                </div>

                <FieldLabel label="City">
                  <input
                    className={inputCls}
                    placeholder="Mumbai"
                    value={proposer.city}
                    onChange={(e) => setProposer({ ...proposer, city: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="State">
                  <input
                    className={inputCls}
                    placeholder="Maharashtra"
                    value={proposer.state}
                    onChange={(e) => setProposer({ ...proposer, state: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Pincode (6 Digits)">
                  <div className="space-y-1">
                    <div className="relative">
                      <input
                        className={`${inputCls} font-mono`}
                        maxLength={6}
                        placeholder="560001"
                        value={proposer.pincode}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setProposer((prev) => ({ ...prev, pincode: val }));
                          lookupPincode(val);
                        }}
                      />
                      {isPincodeLoading && (
                        <div className="absolute right-2.5 top-2.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                        </div>
                      )}
                    </div>
                    {pincodeInfoMessage && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight">
                        {pincodeInfoMessage}
                      </p>
                    )}
                    {isPincodeKarnataka && (
                      <p className="text-[10px] text-emerald-600 dark:text-emerald-400 leading-tight font-medium">
                        ✓ Karnataka PIN code detected. City & State auto-populated.
                      </p>
                    )}
                  </div>
                </FieldLabel>
              </div>
            </div>

            {/* Agent Assignment */}
            <div className="pt-2 border-t border-border">
              <AgentSelector
                value={selectedAgentId}
                onChange={(agentId, agentCode, codeSystem) => {
                  setSelectedAgentId(agentId);
                  setSelectedAgentCode(agentCode);
                  setSelectedAgentCodeSystem(codeSystem || '');
                }}
                isManualAgent={isManualAgent}
                manualAgentName={manualAgentDetails?.name}
                onManualAgentChange={(manual, details) => {
                  setIsManualAgent(manual);
                  if (details) setManualAgentDetails(details);
                }}
                label="Authoritative Assigned Agent (Ownership & Commission)"
              />
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 1: LIFE ASSURED & UNDERWRITING (Swapped: Now Step 1)                */}
        {/* ========================================================================= */}
        {step === 1 && (
          <div className="space-y-6">
            <div className="flex items-center gap-2 border-b border-border pb-3">
              <Heart className="h-5 w-5 text-primary" />
              <div>
                <h2 className="text-base font-bold text-foreground">Life Assured & Medical Underwriting</h2>
                <p className="text-xs text-muted-foreground">Information describing the person whose life is being covered.</p>
              </div>
            </div>

            {/* Self vs Different Person Toggle */}
            <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold text-foreground">Is the Life Assured different from the Proposer?</span>
                  <p className="text-[10px] text-muted-foreground">Select Yes if proposing on behalf of a spouse, child, or parent.</p>
                </div>
                <YesNo value={isLifeAssuredDifferent} onChange={(v) => setIsLifeAssuredDifferent(v)} />
              </div>

              {isLifeAssuredDifferent && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-border">
                  <FieldLabel label="Relation to Proposer" required>
                    <select
                      className={inputCls}
                      value={proposerRelation}
                      onChange={(e) => setProposerRelation(e.target.value)}
                    >
                      {PROPOSER_RELATIONS.filter((r) => r.value !== 'SELF').map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Life Assured Legal Name" required>
                    <input
                      className={inputCls}
                      placeholder="e.g. Sunita Sharma"
                      value={lifeAssuredName}
                      onChange={(e) => setLifeAssuredName(e.target.value)}
                    />
                  </FieldLabel>

                  <FieldLabel label="Life Assured Date of Birth" required>
                    <input
                      className={inputCls}
                      type="date"
                      value={lifeAssuredDob}
                      onChange={(e) => setLifeAssuredDob(e.target.value)}
                    />
                  </FieldLabel>

                  <FieldLabel label="Life Assured Gender" required>
                    <select
                      className={inputCls}
                      value={lifeAssuredGender}
                      onChange={(e) => setLifeAssuredGender(e.target.value)}
                    >
                      {GENDERS.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>
                </div>
              )}
            </div>

            {/* Underwriting Mortality Details */}
            <div>
              <div className="flex items-center gap-2 mb-3">
                <Activity className="h-4 w-4 text-primary" />
                <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                  Underwriting & Mortality Risk Factors
                </h3>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <FieldLabel label="Tobacco / Smoker Status" required hint="Used to determine non-smoker discount table">
                  <select
                    className={inputCls}
                    value={smokerStatus}
                    onChange={(e) => setSmokerStatus(e.target.value)}
                  >
                    {SMOKER_STATUSES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </FieldLabel>

                <FieldLabel label="Height (cm)" required>
                  <input
                    className={inputCls}
                    type="number"
                    min="50"
                    max="250"
                    placeholder="175"
                    value={heightCm !== undefined ? heightCm : ''}
                    onChange={(e) => setHeightCm(e.target.value === '' ? '' : Number(e.target.value))}
                  />
                </FieldLabel>

                <FieldLabel label="Weight (kg)" required>
                  <input
                    className={inputCls}
                    type="number"
                    min="20"
                    max="200"
                    placeholder="70"
                    value={weightKg !== undefined ? weightKg : ''}
                    onChange={(e) => setWeightKg(e.target.value === '' ? '' : Number(e.target.value))}
                  />
                </FieldLabel>
              </div>

              {/* BMI Indicator Badge */}
              {calculatedBmi && (
                <div className="mt-3 p-3 rounded-xl bg-muted/40 border border-border flex items-center justify-between text-xs">
                  <span className="text-muted-foreground font-semibold">Body Mass Index (BMI):</span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-bold text-foreground">{calculatedBmi} kg/m²</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        calculatedBmi < 18.5
                          ? 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                          : calculatedBmi <= 24.9
                            ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                            : calculatedBmi <= 29.9
                              ? 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                              : 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                      }`}
                    >
                      {calculatedBmi < 18.5
                        ? 'Underweight'
                        : calculatedBmi <= 24.9
                          ? 'Standard / Optimal'
                          : calculatedBmi <= 29.9
                            ? 'Overweight'
                            : 'Obese (Underwriter Review)'}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Medical History */}
            <div className="p-4 rounded-xl border border-border bg-muted/10 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold text-foreground">Any Pre-Existing Medical Illnesses or Surgeries?</span>
                  <p className="text-[10px] text-muted-foreground">Hypertension, Diabetes, Cardiovascular, Respiratory, etc.</p>
                </div>
                <YesNo value={hasPreExistingIllness} onChange={(v) => setHasPreExistingIllness(v)} />
              </div>

              {hasPreExistingIllness && (
                <div className="pt-2 border-t border-border">
                  <FieldLabel label="Medical Illness / History Details" required hint="Describe diagnosis year, medication, and current status">
                    <textarea
                      className={`${inputCls} min-h-[70px] resize-y`}
                      placeholder="e.g. Diagnosed with Type-2 Diabetes in 2021, controlled on oral medication..."
                      value={medicalHistoryDetails}
                      onChange={(e) => setMedicalHistoryDetails(e.target.value)}
                    />
                  </FieldLabel>
                </div>
              )}
            </div>

            {/* Secondary Life Assured for Joint Life Annuity */}
            {isJointAnnuity && (
              <div className="p-5 rounded-xl border border-primary/20 bg-primary/5 space-y-4">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-primary" />
                  <div>
                    <h3 className="text-xs font-black uppercase tracking-wider text-primary">
                      Secondary Life Assured (Joint Life Annuity)
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Both lives are evaluated for joint survivorship pension benefit.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FieldLabel label="Secondary Life Full Name" required>
                    <input
                      className={inputCls}
                      placeholder="e.g. Smt. Sunita Sharma"
                      value={secondaryLife.fullName}
                      onChange={(e) => setSecondaryLife({ ...secondaryLife, fullName: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Date of Birth" required>
                    <input
                      className={inputCls}
                      type="date"
                      value={secondaryLife.dateOfBirth}
                      onChange={(e) => setSecondaryLife({ ...secondaryLife, dateOfBirth: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Gender" required>
                    <select
                      className={inputCls}
                      value={secondaryLife.gender}
                      onChange={(e) => setSecondaryLife({ ...secondaryLife, gender: e.target.value })}
                    >
                      {GENDERS.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Relationship to Primary Life" required>
                    <select
                      className={inputCls}
                      value={secondaryLife.relationToPrimary}
                      onChange={(e) => setSecondaryLife({ ...secondaryLife, relationToPrimary: e.target.value })}
                    >
                      {PROPOSER_RELATIONS.filter((r) => r.value !== 'SELF').map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================================================= */}
        {/* STEP 2: PLAN CATEGORY & QUOTATION (Swapped: Now Step 2 with Calculation) */}
        {/* ========================================================================= */}
        {step === 2 && (
          <div className="space-y-6">
            <div className="flex items-center gap-2 border-b border-border pb-3">
              <Shield className="h-5 w-5 text-primary" />
              <div>
                <h2 className="text-base font-bold text-foreground">Plan Category, Parameters & Quotation Pricing</h2>
                <p className="text-xs text-muted-foreground">Select life insurance plan parameters, configure quotation pricing, and attach quotation files.</p>
              </div>
            </div>

            <div className="flex items-center gap-4">
              <FieldLabel label="Proposal Type" required>
                <select className={inputCls} value={policyForm} onChange={(e) => setPolicyForm(e.target.value)}>
                  {POLICY_FORMS.map((pf) => (
                    <option key={pf.value} value={pf.value}>
                      {pf.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>
            </div>

            {/* Plan Category Cards */}
            <div>
              <label className="block text-[11px] font-bold text-foreground mb-2">
                Insurance Category <span className="text-rose-500">*</span>
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {PLAN_CATEGORIES.map((cat) => {
                  const isSelected = planCategory === cat.value;
                  return (
                    <button
                      key={cat.value}
                      type="button"
                      onClick={() => handleCategoryChange(cat.value)}
                      className={`p-3.5 rounded-xl border text-left transition-all flex flex-col justify-between ${
                        isSelected
                          ? 'border-primary bg-primary/5 ring-1 ring-primary shadow-xs'
                          : 'border-border bg-background hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-black text-foreground">{cat.label}</span>
                        {isSelected && <CheckCircle2 className="h-4 w-4 text-primary shrink-0" />}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-1">{cat.hint}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Section A Fields */}
            <div className="pt-4 border-t border-border">
              <div className="flex items-center gap-2 mb-4">
                <FileText className="h-4 w-4 text-primary" />
                <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                  Section A: {labelOf(PLAN_CATEGORIES, planCategory)} Parameters
                </h3>
              </div>

              <LifeFields
                fields={SECTION_A_FIELDS[planCategory] || []}
                values={categoryData}
                onChange={(newVals) => setCategoryData(newVals)}
              />
            </div>

            {/* QUOTATION CALCULATION PART */}
            <div className="pt-6 border-t border-border space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    Quotation Calculation & Pricing
                  </h3>
                </div>
                <span className="text-[11px] text-muted-foreground font-semibold">
                  Initial Insurer Quote
                </span>
              </div>

              <div className="p-5 rounded-2xl border border-border bg-muted/20 space-y-4">
                {/* Company Name Dropdown */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FieldLabel label="Insurance Company" required hint="Select issuing insurer">
                    <div className="relative">
                      <select
                        className={inputCls}
                        value={quotationPricing.insurerName}
                        onChange={(e) => setQuotationPricing({ ...quotationPricing, insurerName: e.target.value })}
                      >
                        {AVAILABLE_LIFE_INSURERS.map((ins) => (
                          <option key={ins.value} value={ins.value}>
                            {ins.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </FieldLabel>

                  {quotationPricing.insurerName === 'OTHER' && (
                    <FieldLabel label="Specify Insurer Name" required>
                      <input
                        className={inputCls}
                        placeholder="e.g. Bandhan Life Insurance"
                        value={quotationPricing.customInsurerName}
                        onChange={(e) => setQuotationPricing({ ...quotationPricing, customInsurerName: e.target.value })}
                      />
                    </FieldLabel>
                  )}
                </div>

                {/* Pricing Fields: Premium, GST %, Total, Discount %, Payable */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                  <FieldLabel label="Base Premium (₹)" required hint="Net premium before GST">
                    <input
                      className={inputCls}
                      type="number"
                      min="0"
                      step="500"
                      placeholder="e.g. 25000"
                      value={quotationPricing.basePremium !== '' ? quotationPricing.basePremium : ''}
                      onChange={(e) => handleBasePremiumChange(e.target.value)}
                    />
                  </FieldLabel>

                  <FieldLabel label="GST Rate (%)" hint="Statutory tax rate (e.g. 18%, 4.5%)">
                    <div className="relative">
                      <input
                        className={`${inputCls} pr-8`}
                        type="number"
                        min="0"
                        max="100"
                        step="any"
                        placeholder="18"
                        value={quotationPricing.gstRate !== '' ? quotationPricing.gstRate : ''}
                        onChange={(e) => handleGstRateChange(e.target.value)}
                      />
                      <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-bold pointer-events-none">%</span>
                    </div>
                    <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                      <span>GST Amount:</span>
                      <span className="font-mono font-bold text-foreground">
                        ₹{Number(quotationPricing.gstAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </FieldLabel>

                  <FieldLabel label="Total Amount (₹)" hint="Base Premium + GST">
                    <input
                      className={`${inputCls} bg-muted/60 font-semibold`}
                      type="number"
                      readOnly
                      placeholder="Auto-calculated"
                      value={quotationPricing.totalAmount !== '' ? quotationPricing.totalAmount : ''}
                    />
                    <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                      <span>Base + GST:</span>
                      <span className="font-mono font-bold text-foreground">
                        ₹{Number(quotationPricing.totalAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </FieldLabel>

                  <FieldLabel label="Discount (%)" hint="Customer concession / discount percentage">
                    <div className="relative">
                      <input
                        className={`${inputCls} pr-8`}
                        type="number"
                        min="0"
                        max="100"
                        step="any"
                        placeholder="0"
                        value={quotationPricing.discountPercent !== '' ? quotationPricing.discountPercent : ''}
                        onChange={(e) => handleDiscountPercentChange(e.target.value)}
                      />
                      <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-bold pointer-events-none">%</span>
                    </div>
                    <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                      <span>Discount Amount:</span>
                      <span className="font-mono font-bold text-emerald-600">
                        -₹{Number(quotationPricing.discountAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </FieldLabel>

                  <FieldLabel label="Payable Amount (₹)" required hint="Final payable by customer">
                    <input
                      className={`${inputCls} font-bold text-emerald-600 bg-emerald-500/5 border-emerald-500/30`}
                      type="number"
                      min="0"
                      placeholder="e.g. 29500"
                      value={quotationPricing.payableAmount !== '' ? quotationPricing.payableAmount : ''}
                      onChange={(e) => handlePayableChange(e.target.value)}
                    />
                    <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                      <span>Net Payable:</span>
                      <span className="font-mono font-bold text-emerald-600">
                        ₹{Number(quotationPricing.payableAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </FieldLabel>
                </div>

                {/* Live Summary Bar */}
                {typeof quotationPricing.basePremium === 'number' && quotationPricing.basePremium > 0 && (
                  <div className="p-3.5 rounded-xl bg-card border border-border flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-4 text-muted-foreground">
                      <span>Base: <strong>₹{Number(quotationPricing.basePremium).toLocaleString('en-IN')}</strong></span>
                      <span>+ GST ({quotationPricing.gstRate}%): <strong>₹{Number(quotationPricing.gstAmount || 0).toLocaleString('en-IN')}</strong></span>
                      {Number(quotationPricing.discountAmount || 0) > 0 && (
                        <span className="text-amber-600 font-semibold">
                          - Disc ({quotationPricing.discountPercent}%): ₹{Number(quotationPricing.discountAmount).toLocaleString('en-IN')}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground font-bold">Customer Payable:</span>
                      <span className="text-base font-black text-emerald-600">
                        ₹{Number(quotationPricing.payableAmount || 0).toLocaleString('en-IN')}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Wizard Controls */}
        <div className="flex items-center justify-between pt-6 border-t border-border mt-6">
          {step > 0 ? (
            <button
              type="button"
              onClick={handleBack}
              disabled={isSubmitting}
              className="px-5 py-2.5 rounded-xl border border-border text-xs font-bold hover:bg-muted transition flex items-center gap-2"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back</span>
            </button>
          ) : (
            <div />
          )}

          {step < STEPS.length - 1 ? (
            <button
              type="button"
              onClick={handleNext}
              className="px-6 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition flex items-center gap-2 shadow-xs"
            >
              <span>Continue</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="px-7 py-2.5 rounded-xl bg-foreground text-background text-xs font-bold hover:opacity-90 transition flex items-center gap-2 shadow-sm disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Creating Proposal & Quote...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Create Proposal & Open Workspace</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
