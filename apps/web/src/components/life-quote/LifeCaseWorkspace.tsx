'use client';

import React, { useState, useMemo, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { formatAgentDisplayLabel, resolveAgentBadgeInfo } from '../agents/AgentCodeBadge';
import { QuotationContactActions } from '../sales/QuotationContactActions';
import { toast } from 'sonner';
import {
  ArrowLeft,
  Shield,
  ShieldCheck,
  ShieldAlert,
  FileText,
  Plus,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  X,
  CreditCard,
  Upload,
  User,
  Heart,
  Calendar,
  Building2,
  Trash2,
  ExternalLink,
  Award,
  Loader2,
  Activity,
  Layers,
  Edit3,
  Send,
  ArrowRight,
  Calculator,
  Percent,
  FileCheck,
  Tag,
  Lock,
  Clock,
} from 'lucide-react';
import { lifeQuotationRepository } from '../../repositories/life-quotation.repository';
import { AgentSelector } from '../agents/AgentSelector';
import {
  quotationsRepository,
  isQuotationBackOfficeApproved,
  isQuotationSubmittedToBackOffice,
} from '../../repositories/quotations.repository';
import { apiClient } from '../../lib/api-client';
import { usePincodeLookup } from '../../hooks/usePincodeLookup';
import {
  AVAILABLE_LIFE_INSURERS,
  CATEGORY_TO_PRISMA_MAP,
  FREE_LOOK_PERIODS,
  GENDERS,
  OCCUPATIONS,
  PLAN_CATEGORIES,
  POLICY_FORMS,
  POLICY_TYPES,
  PREMIUM_PAYMENT_TYPES,
  PREMIUM_FREQUENCIES,
  PROPOSER_RELATIONS,
  SECTION_A_FIELDS,
  SMOKER_STATUSES,
  STANDARD_RIDERS,
  NOMINEE_RELATIONS,
  APPOINTEE_RELATIONS,
  isMinor,
  calculateBmi,
  labelOf,
  resolveQuotePlanCategory,
  getLifeCategoryLabel,
  getCategoryBadgeStyle,
} from './lifeFormConfig';
import { FieldLabel, inputCls, LifeFields, YesNo } from './LifeFields';

export const LIFE_DOCUMENT_TYPES = [
  { value: 'PROPOSER_PAN', label: 'Proposer PAN Card (Optional)' },
  { value: 'PROPOSER_AADHAAR', label: 'Proposer Aadhaar Card (Optional)' },
  { value: 'LIFE_ASSURED_AGE_PROOF', label: 'Life Assured Age Proof (Passport / Birth Cert / 10th Marksheet)' },
  { value: 'LIFE_ASSURED_PHOTO', label: 'Life Assured Photograph' },
  { value: 'INCOME_PROOF_ITR', label: 'Income Proof / ITR (Form 16 / 3Y ITR)' },
  { value: 'SALARY_SLIPS_3M', label: 'Latest 3 Months Salary Slips' },
  { value: 'BANK_STATEMENT_6M', label: '6 Months Bank Statement' },
  { value: 'MEDICAL_REPORT', label: 'Medical Health / Tele-MER Report' },
  { value: 'INVESTMENT_RISK_PROFILE', label: 'Investment Risk Profile Questionnaire' },
  { value: 'GROUP_EMPLOYEE_LIST', label: 'Group Member / Employee Census List' },
  { value: 'PREVIOUS_POLICY_COPY', label: 'Previous Policy Schedule / Renewal Notice' },
  { value: 'GUARDIAN_APPOINTEE_KYC', label: 'Guardian / Appointee KYC Document' },
  { value: 'OTHER', label: 'Other Underwriting Document' },
];

export const LIFE_DOC_LABELS: Record<string, string> = {
  PROPOSER_PAN: 'Proposer PAN Card',
  PROPOSER_AADHAAR: 'Proposer Aadhaar Card',
  LIFE_ASSURED_AGE_PROOF: 'Life Assured Age Proof',
  LIFE_ASSURED_PHOTO: 'Life Assured Photograph',
  INCOME_PROOF_ITR: 'Income Proof / ITR',
  SALARY_SLIPS_3M: '3 Months Salary Slips',
  BANK_STATEMENT_6M: '6 Months Bank Statement',
  MEDICAL_REPORT: 'Medical Report',
  INVESTMENT_RISK_PROFILE: 'Investment Risk Profile',
  GROUP_EMPLOYEE_LIST: 'Group Employee List',
  PREVIOUS_POLICY_COPY: 'Previous Policy Copy',
  GUARDIAN_APPOINTEE_KYC: 'Guardian / Appointee KYC',
  OTHER: 'Other Document',
};

export function LifeCaseWorkspace({ caseId }: { caseId: string }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const searchParams = useSearchParams();

  // Active Tab
  const [activeTab, setActiveTab] = useState<'QUOTES' | 'DOCUMENTS' | 'PAYMENT_ISSUANCE' | 'DETAILS'>('QUOTES');

  // Modals
  const [isAddQuoteModalOpen, setIsAddQuoteModalOpen] = useState(false);
  const [isRecordPaymentModalOpen, setIsRecordPaymentModalOpen] = useState(false);
  const [isRejectDocModalOpen, setIsRejectDocModalOpen] = useState(false);
  const [isUploadDocModalOpen, setIsUploadDocModalOpen] = useState(false);
  const [isIssuePolicyModalOpen, setIsIssuePolicyModalOpen] = useState(false);
  const [isEditProposalModalOpen, setIsEditProposalModalOpen] = useState(false);
  const [selectedUploadDocType, setSelectedUploadDocType] = useState('PROPOSER_PAN');
  const [targetDocId, setTargetDocId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [isIssuingPolicy, setIsIssuingPolicy] = useState(false);
  const [issuePolicyFile, setIssuePolicyFile] = useState<File | null>(null);

  // Issue Policy Form State (Autofetched from lifeCase)
  const [issuePolicyForm, setIssuePolicyForm] = useState({
    effectiveDate: new Date().toISOString().slice(0, 10),
    actualPolicyNumber: '',
    nomineeName: '',
    nomineeRelation: 'SPOUSE',
    nomineeDob: '',
    appointeeName: '',
    appointeeRelation: '',
    appointeeDob: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    pincode: '',
  });

  // Edit Proposal Form State
  const [editProposalForm, setEditProposalForm] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    email: '',
    panNumber: '',
    aadhaarNumber: '',
    annualIncome: '' as number | '',
    occupation: 'SALARIED',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    pincode: '',
    isLifeAssuredDifferent: false,
    proposerRelation: 'SELF',
    lifeAssuredName: '',
    lifeAssuredDob: '',
    lifeAssuredGender: 'MALE',
    smokerStatus: 'NON_SMOKER',
    heightCm: '' as number | '',
    weightKg: '' as number | '',
    hasPreExistingIllness: false,
    medicalHistoryDetails: '',
    nomineeName: '',
    nomineeRelation: 'SPOUSE',
    nomineeDob: '',
    appointeeName: '',
    appointeeRelation: '',
    appointeeDob: '',
    planCategory: 'TERM_INSURANCE',
    policyForm: 'NEW_POLICY',
    categoryData: {} as Record<string, any>,
    agentId: '',
  });

  // PIN Code Auto-population Hooks
  const {
    isLoading: isEditProposalPincodeLoading,
    infoMessage: editProposalPincodeInfoMessage,
    isKarnataka: isEditProposalKarnataka,
    lookupPincode: lookupEditProposalPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setEditProposalForm((prev) => ({ ...prev, city, state }));
    },
  });

  const {
    isLoading: isIssuePolicyPincodeLoading,
    infoMessage: issuePolicyPincodeInfoMessage,
    isKarnataka: isIssuePolicyKarnataka,
    lookupPincode: lookupIssuePolicyPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setIssuePolicyForm((prev) => ({ ...prev, city, state }));
    },
  });

  // Add Quote Form State (Matching Plan Category & Quotation Form)
  const [addQuoteForm, setAddQuoteForm] = useState({
    planCategory: 'TERM_INSURANCE',
    categoryData: {} as Record<string, any>,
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

  // Payment Form State
  const [paymentData, setPaymentData] = useState({
    amount: 0,
    paymentMethod: 'NET_BANKING',
    transactionRef: `TXN-LIFE-${Date.now().toString().slice(-6)}`,
  });

  // Query: Proposal Case
  const {
    data: lifeCase,
    isLoading: isLoadingCase,
    refetch: refetchCase,
  } = useQuery({
    queryKey: ['life-case', caseId],
    queryFn: () => lifeQuotationRepository.getCase(caseId),
  });

  // Auto-open Edit Modal if ?edit=true is present in URL (only once on initial navigation)
  const hasAutoOpenedEditRef = useRef(false);
  useEffect(() => {
    if (searchParams?.get('edit') === 'true' && lifeCase && !hasAutoOpenedEditRef.current) {
      hasAutoOpenedEditRef.current = true;
      openEditProposalModal();
      // Clean up ?edit=true from the URL so future refetches (e.g. document uploads) never re-trigger this
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.delete('edit');
        window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
      }
    }
  }, [searchParams, lifeCase]);

  // Query: Checklist
  const {
    data: checklist,
    refetch: refetchChecklist,
  } = useQuery({
    queryKey: ['life-case-checklist', caseId],
    queryFn: () => lifeQuotationRepository.getChecklist(caseId),
    enabled: Boolean(caseId),
  });

  // Selected Quotation
  const selectedQuote = useMemo(() => {
    if (!lifeCase || !lifeCase.quotations) return null;
    return lifeCase.quotations.find((q: any) => q.id === lifeCase.selectedQuoteId) || null;
  }, [lifeCase]);

  // Sync payment amount when selectedQuote changes
  useEffect(() => {
    if (selectedQuote) {
      setPaymentData((prev) => ({
        ...prev,
        amount: Number(selectedQuote.totalPremium || 0),
      }));
    }
  }, [selectedQuote]);

  // Calculation Handlers for Add Quote Modal
  const handleAddQuoteCategoryChange = (newCat: string) => {
    const fields = SECTION_A_FIELDS[newCat] || [];
    const defaults: Record<string, any> = {};
    for (const f of fields) {
      if (f.defaultValue !== undefined && f.type !== 'number') {
        defaults[f.key] = f.defaultValue;
      }
    }
    setAddQuoteForm((prev) => ({
      ...prev,
      planCategory: newCat,
      categoryData: defaults,
    }));
  };

  const editProposalBmi = useMemo(() => {
    return calculateBmi(
      typeof editProposalForm.weightKg === 'number' ? editProposalForm.weightKg : null,
      typeof editProposalForm.heightCm === 'number' ? editProposalForm.heightCm : null,
    );
  }, [editProposalForm.weightKg, editProposalForm.heightCm]);

  const handleAddQuoteBasePremiumChange = (val: string) => {
    if (val === '') {
      setAddQuoteForm((prev) => ({
        ...prev,
        basePremium: '',
        gstAmount: '',
        totalAmount: '',
        discountAmount: '',
        payableAmount: '',
      }));
      return;
    }
    const num = Math.max(0, Number(val));
    const rate = typeof addQuoteForm.gstRate === 'number' ? addQuoteForm.gstRate : 18;
    const gst = Math.round(num * (rate / 100));
    const total = num + gst;
    const discPct = typeof addQuoteForm.discountPercent === 'number' ? addQuoteForm.discountPercent : 0;
    const discAmt = Math.round(num * (discPct / 100));
    const payable = Math.max(0, total - discAmt);
    setAddQuoteForm((prev) => ({
      ...prev,
      basePremium: num,
      gstAmount: gst,
      totalAmount: total,
      discountAmount: discAmt,
      payableAmount: payable,
    }));
  };

  const handleAddQuoteGstRateChange = (val: string) => {
    if (val === '') {
      setAddQuoteForm((prev) => ({
        ...prev,
        gstRate: '',
        gstAmount: '',
        totalAmount: prev.basePremium !== '' ? Number(prev.basePremium) : '',
        payableAmount: prev.basePremium !== '' ? Math.max(0, Number(prev.basePremium) - (typeof prev.discountAmount === 'number' ? prev.discountAmount : 0)) : '',
      }));
      return;
    }
    const rate = Math.max(0, Number(val));
    const base = typeof addQuoteForm.basePremium === 'number' ? addQuoteForm.basePremium : 0;
    const gst = Math.round(base * (rate / 100));
    const total = base + gst;
    const discAmt = typeof addQuoteForm.discountAmount === 'number' ? addQuoteForm.discountAmount : 0;
    const payable = Math.max(0, total - discAmt);
    setAddQuoteForm((prev) => ({
      ...prev,
      gstRate: rate,
      gstAmount: base > 0 ? gst : '',
      totalAmount: base > 0 ? total : '',
      payableAmount: base > 0 ? payable : '',
    }));
  };

  const handleAddQuoteDiscountPercentChange = (val: string) => {
    if (val === '') {
      const total = typeof addQuoteForm.totalAmount === 'number' ? addQuoteForm.totalAmount : 0;
      setAddQuoteForm((prev) => ({
        ...prev,
        discountPercent: '',
        discountAmount: 0,
        payableAmount: total > 0 ? total : '',
      }));
      return;
    }
    const discPct = Math.max(0, Math.min(100, Number(val)));
    const base = typeof addQuoteForm.basePremium === 'number' ? addQuoteForm.basePremium : 0;
    const total = typeof addQuoteForm.totalAmount === 'number' ? addQuoteForm.totalAmount : 0;
    const discAmt = Math.round(base * (discPct / 100));
    const payable = Math.max(0, total - discAmt);
    setAddQuoteForm((prev) => ({
      ...prev,
      discountPercent: discPct,
      discountAmount: discAmt,
      payableAmount: total > 0 ? payable : '',
    }));
  };

  const handleAddQuotePayableChange = (val: string) => {
    const payable = val === '' ? '' : Math.max(0, Number(val));
    const base = typeof addQuoteForm.basePremium === 'number' ? addQuoteForm.basePremium : 0;
    const total = typeof addQuoteForm.totalAmount === 'number' ? addQuoteForm.totalAmount : 0;
    if (typeof payable === 'number' && total > 0 && base > 0) {
      const discAmt = Math.max(0, total - payable);
      const discPct = Number(((discAmt / base) * 100).toFixed(2));
      setAddQuoteForm((prev) => ({
        ...prev,
        payableAmount: payable,
        discountAmount: discAmt,
        discountPercent: discPct,
      }));
    } else {
      setAddQuoteForm((prev) => ({
        ...prev,
        payableAmount: payable,
      }));
    }
  };

  const openAddQuoteModal = () => {
    const curCat = lifeCase?.planCategory || 'TERM_INSURANCE';
    setAddQuoteForm({
      planCategory: curCat,
      categoryData: { ...(lifeCase?.categoryData || {}) },
      insurerName: 'HDFC Life Insurance Co.',
      customInsurerName: '',
      basePremium: '',
      gstRate: 18,
      gstAmount: '',
      totalAmount: '',
      discountPercent: 0,
      discountAmount: 0,
      payableAmount: '',
    });
    setIsAddQuoteModalOpen(true);
  };

  const openEditProposalModal = () => {
    if (!lifeCase) return;
    const contact = lifeCase.contact || {};
    const addr = (lifeCase.addressSnapshot as any) || (contact as any) || {};
    const candidateCategory = lifeCase.planCategory || 'TERM_LIFE';
    const reverseCategoryMap: Record<string, string> = {
      TERM_INSURANCE: 'TERM_LIFE',
      SAVINGS_PLANS: 'ENDOWMENT',
      INVESTMENT_PLANS: 'ULIP',
      CHILD_FUTURE: 'CHILD_PLAN',
      ANNUITY: 'ANNUITY_PENSION',
      WHOLE_LIFE: 'WHOLE_LIFE',
      RETIREMENT_PENSION: 'ANNUITY_PENSION',
    };
    const mappedCategory = reverseCategoryMap[candidateCategory] || candidateCategory;

    setEditProposalForm({
      firstName: contact.firstName || '',
      lastName: contact.lastName || '',
      phone: contact.phone || '',
      email: contact.email || '',
      panNumber: contact.panNumber || (lifeCase as any).proposerKyc?.panNumber || '',
      aadhaarNumber: contact.aadhaarNumber || (lifeCase as any).proposerKyc?.aadhaarNumber || '',
      annualIncome: lifeCase.annualIncome !== undefined ? Number(lifeCase.annualIncome) : '',
      occupation: lifeCase.proposerOccupation || lifeCase.occupation || 'SALARIED',
      addressLine1: addr.addressLine1 || addr.address || '',
      addressLine2: addr.addressLine2 || '',
      city: addr.city || '',
      state: addr.state || '',
      pincode: addr.pincode || '',
      isLifeAssuredDifferent: Boolean(lifeCase.isLifeAssuredDifferent),
      proposerRelation: lifeCase.proposerRelation || 'SELF',
      lifeAssuredName: lifeCase.lifeAssuredName || `${contact.firstName || ''} ${contact.lastName || ''}`.trim(),
      lifeAssuredDob: lifeCase.lifeAssuredDob ? String(lifeCase.lifeAssuredDob).slice(0, 10) : '',
      lifeAssuredGender: lifeCase.lifeAssuredGender || contact.gender || 'MALE',
      smokerStatus: lifeCase.smokerStatus || 'NON_SMOKER',
      heightCm: lifeCase.heightCm !== undefined ? Number(lifeCase.heightCm) : '',
      weightKg: lifeCase.weightKg !== undefined ? Number(lifeCase.weightKg) : '',
      hasPreExistingIllness: Boolean(lifeCase.hasPreExistingIllness),
      medicalHistoryDetails: lifeCase.medicalHistoryDetails || '',
      nomineeName: lifeCase.nomineeName || '',
      nomineeRelation: lifeCase.nomineeRelation || 'SPOUSE',
      nomineeDob: lifeCase.nomineeDob ? String(lifeCase.nomineeDob).slice(0, 10) : '',
      appointeeName: lifeCase.appointeeName || '',
      appointeeRelation: lifeCase.appointeeRelation || '',
      appointeeDob: lifeCase.appointeeDob ? String(lifeCase.appointeeDob).slice(0, 10) : '',
      planCategory: mappedCategory,
      policyForm: lifeCase.policyForm || 'NEW_POLICY',
      categoryData: { ...(lifeCase.categoryData || {}) },
      agentId: lifeCase.agentId || lifeCase.agent?.id || '',
    });
    setIsEditProposalModalOpen(true);
  };

  // Mutation: Update Proposal Details
  const updateProposalMutation = useMutation({
    mutationFn: async (form: typeof editProposalForm) => {
      const rawPhone = form.phone || '';
      const cleanPhone = rawPhone.replace(/\D/g, '').slice(-10);
      const rawAadhaar = form.aadhaarNumber || '';
      const cleanAadhaar = rawAadhaar.replace(/\D/g, '');
      const cleanPan = (form.panNumber || '').trim().toUpperCase();

      if (lifeCase?.contactId) {
        try {
          const contactPayload: Record<string, any> = {};
          if (form.firstName?.trim()) contactPayload.firstName = form.firstName.trim();
          if (form.lastName?.trim() !== undefined) contactPayload.lastName = form.lastName.trim();
          if (cleanPhone && cleanPhone.length === 10 && /^[6-9]/.test(cleanPhone)) contactPayload.phone = cleanPhone;
          if (form.email?.trim() && form.email.includes('@')) contactPayload.email = form.email.trim();
          if (cleanPan.length === 10) contactPayload.panNumber = cleanPan;
          if (cleanAadhaar.length === 12) contactPayload.aadhaarNumber = cleanAadhaar;
          if (form.addressLine1?.trim()) contactPayload.addressLine1 = form.addressLine1.trim();
          if (form.addressLine2?.trim()) contactPayload.addressLine2 = form.addressLine2.trim();
          if (form.city?.trim()) contactPayload.city = form.city.trim();
          if (form.state?.trim()) contactPayload.state = form.state.trim();
          if (form.pincode?.trim()) contactPayload.pincode = form.pincode.trim();

          if (Object.keys(contactPayload).length > 0) {
            await apiClient.patch(`/contacts/${lifeCase.contactId}`, contactPayload);
          }
        } catch (contactErr) {
          console.warn('Contact update warning:', contactErr);
        }
      }

      const categoryMap: Record<string, string> = {
        TERM_LIFE: 'TERM_INSURANCE',
        TERM_WITH_ROP: 'TERM_INSURANCE',
        ULIP: 'INVESTMENT_PLANS',
        ENDOWMENT: 'SAVINGS_PLANS',
        MONEY_BACK: 'SAVINGS_PLANS',
        CHILD_PLAN: 'CHILD_FUTURE',
        ANNUITY_PENSION: 'ANNUITY',
        WHOLE_LIFE: 'WHOLE_LIFE',
      };
      const cleanPlanCategory = categoryMap[form.planCategory] || form.planCategory;

      const hasAddress = Boolean(
        form.addressLine1?.trim() ||
        form.city?.trim() ||
        form.state?.trim() ||
        form.pincode?.trim()
      );

      const payload: Record<string, any> = {
        firstName: form.firstName?.trim() || undefined,
        lastName: form.lastName?.trim() || undefined,
        phone: cleanPhone.length === 10 ? cleanPhone : undefined,
        email: form.email?.trim() || undefined,
        panNumber: cleanPan.length === 10 ? cleanPan : undefined,
        aadhaarNumber: cleanAadhaar.length === 12 ? cleanAadhaar : undefined,
        planCategory: cleanPlanCategory || undefined,
        policyForm: form.policyForm || undefined,
        occupation: form.occupation || undefined,
        annualIncome: form.annualIncome !== '' && !isNaN(Number(form.annualIncome)) ? Number(form.annualIncome) : undefined,
        address: hasAddress
          ? {
              addressLine1: form.addressLine1?.trim() || '',
              addressLine2: form.addressLine2?.trim() || undefined,
              city: form.city?.trim() || '',
              state: form.state?.trim() || '',
              pincode: form.pincode?.trim() || '',
            }
          : undefined,
        isLifeAssuredDifferent: Boolean(form.isLifeAssuredDifferent),
        proposerRelation: form.isLifeAssuredDifferent ? (form.proposerRelation || 'SELF') : 'SELF',
        lifeAssuredName: form.isLifeAssuredDifferent
          ? (form.lifeAssuredName?.trim() || undefined)
          : `${form.firstName || ''} ${form.lastName || ''}`.trim() || undefined,
        lifeAssuredDob: form.lifeAssuredDob?.trim() || undefined,
        lifeAssuredGender: form.lifeAssuredGender || undefined,
        smokerStatus: form.smokerStatus || undefined,
        heightCm: form.heightCm !== '' && !isNaN(Number(form.heightCm)) ? Number(form.heightCm) : undefined,
        weightKg: form.weightKg !== '' && !isNaN(Number(form.weightKg)) ? Number(form.weightKg) : undefined,
        hasPreExistingIllness: Boolean(form.hasPreExistingIllness),
        medicalHistoryDetails: form.hasPreExistingIllness ? (form.medicalHistoryDetails?.trim() || undefined) : undefined,
        nomineeName: form.nomineeName?.trim() || undefined,
        nomineeRelation: form.nomineeName?.trim() ? (form.nomineeRelation || undefined) : undefined,
        nomineeDob: form.nomineeDob?.trim() || undefined,
        appointeeName: form.appointeeName?.trim() || undefined,
        appointeeRelation: form.appointeeName?.trim() ? (form.appointeeRelation || undefined) : undefined,
        appointeeDob: form.appointeeDob?.trim() || undefined,
        categoryData: form.categoryData && Object.keys(form.categoryData).length > 0 ? form.categoryData : undefined,
        agentId: form.agentId || undefined,
      };

      const cleanPayload: Record<string, any> = {};
      for (const [key, val] of Object.entries(payload)) {
        if (val !== undefined && val !== '') {
          cleanPayload[key] = val;
        }
      }

      return lifeQuotationRepository.updateCase(caseId, cleanPayload);
    },
    onSuccess: () => {
      toast.success('Life proposal details updated successfully!');
      setIsEditProposalModalOpen(false);
      refetchCase();
      queryClient.invalidateQueries({ queryKey: ['life-case', caseId] });
    },
    onError: (err: any) => {
      const msg =
        (Array.isArray(err?.response?.data?.message)
          ? err?.response?.data?.message.join(', ')
          : null) ||
        err?.response?.data?.message ||
        err?.message ||
        'Failed to update proposal details';
      toast.error(typeof msg === 'string' ? msg : JSON.stringify(msg));
    },
  });

  // Mutation: Add Quote
  const addQuoteMutation = useMutation({
    mutationFn: (payload: any) => lifeQuotationRepository.addQuote(caseId, payload),
    onSuccess: () => {
      toast.success('Quotation option added successfully!');
      setIsAddQuoteModalOpen(false);
      refetchCase();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to add quotation');
    },
  });

  // Mutation: Select Winning Quote
  const selectQuoteMutation = useMutation({
    mutationFn: (quoteId: string) => lifeQuotationRepository.selectQuote(caseId, quoteId),
    onSuccess: () => {
      toast.success('Quotation selected as winning quote!');
      refetchCase();
      queryClient.invalidateQueries({ queryKey: ['life-case', caseId] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to select quotation');
    },
  });

  // Mutation: Submit to Back Office
  const handoffMutation = useMutation({
    mutationFn: async (quoteId: string) => {
      if (lifeCase && lifeCase.selectedQuoteId !== quoteId) {
        try {
          await lifeQuotationRepository.selectQuote(caseId, quoteId);
        } catch (selErr) {
          console.warn('Auto-select quote warning:', selErr);
        }
      }
      return quotationsRepository.submitToBackOffice(quoteId);
    },
    onSuccess: () => {
      toast.success(
        'Selected quotation sent to Back Office for Policy Issuance! Note: Once approved by the Back Office, please complete the Payment in the "Payment & Policy Issuance" tab to issue the policy.',
        { duration: 6000 }
      );
      refetchCase();
      queryClient.invalidateQueries({ queryKey: ['life-case', caseId] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to submit quotation to Back Office');
    },
  });

  const handleAddQuoteSubmit = async () => {
    if (addQuoteForm.basePremium === '' || Number(addQuoteForm.basePremium) <= 0) {
      toast.error('Base Premium is required.');
      return;
    }
    const effectiveInsurer = addQuoteForm.insurerName === 'OTHER' ? addQuoteForm.customInsurerName.trim() : addQuoteForm.insurerName;
    if (!effectiveInsurer) {
      toast.error('Insurance Company name is required.');
      return;
    }

    const sumIns = Number(
      addQuoteForm.categoryData.sumAssured ||
      addQuoteForm.categoryData.sumInsured ||
      addQuoteForm.categoryData.guaranteedDeathBenefit ||
      1000000
    );
    const termYears = Number(addQuoteForm.categoryData.policyTermYears || addQuoteForm.categoryData.tenureYears || 10);
    const pptYears = Number(addQuoteForm.categoryData.premiumPayingTermYears || addQuoteForm.categoryData.pptYears || termYears);

    const payload = {
      insurerName: effectiveInsurer,
      sumInsured: sumIns,
      basePremium: Number(addQuoteForm.basePremium),
      discountAmount: Number(addQuoteForm.discountAmount || 0),
      policyTermYears: termYears,
      premiumPayingTermYears: pptYears,
      lifePolicyType: addQuoteForm.categoryData.policyType || 'INDIVIDUAL_PURE_RISK',
      premiumPaymentType: addQuoteForm.categoryData.premiumPaymentType || 'LIMITED_PAY',
      premiumFrequency: addQuoteForm.categoryData.premiumFrequency || 'ANNUAL',
      planCategory: addQuoteForm.planCategory,
      metadata: {
        gstRate: addQuoteForm.gstRate,
        gstAmount: addQuoteForm.gstAmount,
        discountPercent: addQuoteForm.discountPercent,
        discountAmount: addQuoteForm.discountAmount,
        totalAmount: addQuoteForm.totalAmount,
        payableAmount: addQuoteForm.payableAmount,
        planCategory: addQuoteForm.planCategory,
        planName: labelOf(PLAN_CATEGORIES, addQuoteForm.planCategory),
        categoryData: addQuoteForm.categoryData,
      },
    };

    addQuoteMutation.mutate(payload);
  };

  const getErrorMessage = (err: any, fallback: string): string => {
    const data = err?.response?.data;
    if (data?.message) {
      if (Array.isArray(data.message)) return data.message.join(', ');
      if (typeof data.message === 'string') return data.message;
    }
    if (data?.error && typeof data.error === 'string') return data.error;
    return err?.message || fallback;
  };

  // Mutation: Record Payment
  const recordPaymentMutation = useMutation({
    mutationFn: (payload: any) => lifeQuotationRepository.recordPayment(caseId, selectedQuote!.id, payload),
    onSuccess: () => {
      toast.success('Authoritative payment recorded successfully!');
      setIsRecordPaymentModalOpen(false);
      refetchCase();
    },
    onError: (err: any) => {
      toast.error(getErrorMessage(err, 'Failed to record payment'));
    },
  });

  // Mutation: Verify Document
  const verifyDocMutation = useMutation({
    mutationFn: ({ docId, payload }: { docId: string; payload: any }) =>
      lifeQuotationRepository.verifyDocument(docId, payload),
    onSuccess: () => {
      toast.success('Document verification status updated!');
      refetchChecklist();
      refetchCase();
    },
    onError: (err: any) => {
      toast.error(getErrorMessage(err, 'Failed to verify document'));
    },
  });

  // File Upload Handler
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>, docType: string) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      setIsUploadingDoc(true);
      await lifeQuotationRepository.uploadAndAttach(
        caseId,
        file,
        docType,
      );

      toast.success(`${file.name} uploaded and attached successfully!`);
      refetchChecklist();
      refetchCase();
      setIsUploadDocModalOpen(false);
    } catch (err: any) {
      toast.error(getErrorMessage(err, 'Failed to upload document'));
    } finally {
      setIsUploadingDoc(false);
      event.target.value = '';
    }
  };

  // Open Issue Policy Modal with Autofetched Nominee & Policyholder Details
  const openIssuePolicyModal = () => {
    if (!selectedQuote) {
      toast.error('A winning quotation must be selected before policy issuance.');
      setActiveTab('QUOTES');
      return;
    }

    if (selectedQuote.motorPaymentRecord?.status !== 'PAID') {
      toast.error('Authoritative payment must be recorded and confirmed as PAID before issuing the policy.');
      setActiveTab('PAYMENT_ISSUANCE');
      return;
    }

    const addrSnapshot = (lifeCase as any)?.addressSnapshot || {};
    const contactAddr = (lifeCase as any)?.contact || {};

    setIssuePolicyFile(null);
    setIssuePolicyForm({
      effectiveDate: new Date().toISOString().slice(0, 10),
      actualPolicyNumber: '',
      nomineeName: (lifeCase as any)?.nomineeName || '',
      nomineeRelation: (lifeCase as any)?.nomineeRelation || 'SPOUSE',
      nomineeDob: (lifeCase as any)?.nomineeDob ? String((lifeCase as any).nomineeDob).slice(0, 10) : '',
      appointeeName: (lifeCase as any)?.appointeeName || '',
      appointeeRelation: (lifeCase as any)?.appointeeRelation || '',
      appointeeDob: (lifeCase as any)?.appointeeDob ? String((lifeCase as any).appointeeDob).slice(0, 10) : '',
      addressLine1: addrSnapshot.addressLine1 || contactAddr.addressLine1 || contactAddr.address || 'Customer Residence, Main Road',
      addressLine2: addrSnapshot.addressLine2 || contactAddr.addressLine2 || '',
      city: addrSnapshot.city || contactAddr.city || 'Mumbai',
      state: addrSnapshot.state || contactAddr.state || 'Maharashtra',
      pincode: addrSnapshot.pincode || contactAddr.pincode || '400001',
    });

    setIsIssuePolicyModalOpen(true);
  };

  // Policy Issuance Handler (Submits confirmed issuance payload)
  const handleIssuePolicy = async (confirmedForm?: typeof issuePolicyForm) => {
    if (!selectedQuote) {
      toast.error('A winning quotation must be selected before policy issuance.');
      setActiveTab('QUOTES');
      return;
    }

    if (selectedQuote.motorPaymentRecord?.status !== 'PAID') {
      toast.error('Authoritative payment must be recorded and confirmed as PAID before issuing the policy.');
      setActiveTab('PAYMENT_ISSUANCE');
      return;
    }

    try {
      setIsIssuingPolicy(true);
      const form = confirmedForm || issuePolicyForm;
      if (!form.nomineeName?.trim()) {
        toast.error('Nominee Full Legal Name is required for policy issuance.');
        setIsIssuingPolicy(false);
        return;
      }
      if (!form.nomineeRelation?.trim()) {
        toast.error('Nominee Relationship is required for policy issuance.');
        setIsIssuingPolicy(false);
        return;
      }
      if (isMinor(form.nomineeDob) && (!form.appointeeName?.trim() || !form.appointeeRelation?.trim())) {
        toast.error('Appointee legal name and relationship are mandatory for minor nominees.');
        setIsIssuingPolicy(false);
        return;
      }
      const nomName = (form.nomineeName || (lifeCase as any)?.nomineeName || '').trim();
      const nomParts = nomName.split(' ');
      const fName = nomParts[0] || 'Nominee';
      const lName = nomParts.slice(1).join(' ') || '';
      const nomRel = (form.nomineeRelation || (lifeCase as any)?.nomineeRelation || 'SPOUSE').toUpperCase();

      const structuredAddress = {
        addressLine1: form.addressLine1 || 'Customer Residence, Main Road',
        addressLine2: form.addressLine2 || undefined,
        city: form.city || 'Mumbai',
        state: form.state || 'Maharashtra',
        pincode: form.pincode || '400001',
      };

      let documentFields: Record<string, unknown> = {};
      if (issuePolicyFile) {
        const formData = new FormData();
        formData.append('file', issuePolicyFile);
        formData.append('name', `Issued Life Policy - ${(form.actualPolicyNumber || '').trim() || 'Schedule'}`);
        formData.append('entityType', 'QUOTATION');
        formData.append('entityId', selectedQuote.id);
        formData.append('category', 'LIFE_POLICY_SCHEDULE');
        formData.append('tags', 'life,policy,issued');

        try {
          const upload = await apiClient.post('/documents/upload', formData, {
            headers: { 'Content-Type': undefined },
          });
          const storageKey = upload.data?.storageKey;
          if (storageKey) {
            documentFields = {
              documentFileKey: storageKey,
              documentFileName: issuePolicyFile.name,
              documentFileSize: issuePolicyFile.size,
            };
          }
        } catch (uploadErr) {
          console.warn('Policy document upload warning:', uploadErr);
        }
      }

      const res = await lifeQuotationRepository.issuePolicy({
        quotationId: selectedQuote.id,
        issueSource: 'DIRECT_ISSUANCE',
        effectiveDate: form.effectiveDate ? new Date(form.effectiveDate).toISOString() : new Date().toISOString(),
        actualPolicyNumber: form.actualPolicyNumber?.trim() || undefined,
        structuredAddress,
        ...documentFields,
        nominees: nomName ? [
          {
            firstName: fName,
            lastName: lName,
            relation: nomRel,
            percentage: 100,
          },
        ] : undefined,
      });

      toast.success(`Policy ${res.policyNumber || res.policy?.policyNumber || ''} issued successfully!`);
      setIssuePolicyFile(null);
      setIsIssuePolicyModalOpen(false);
      refetchCase();
      setActiveTab('PAYMENT_ISSUANCE');
    } catch (err: any) {
      toast.error(getErrorMessage(err, 'Failed to issue life insurance policy'));
    } finally {
      setIsIssuingPolicy(false);
    }
  };

  // Live BMI of life case
  const caseBmi = useMemo(() => {
    if (!lifeCase) return null;
    return calculateBmi(lifeCase.weightKg, lifeCase.heightCm);
  }, [lifeCase]);

  if (isLoadingCase) {
    return (
      <div className="flex flex-col items-center justify-center p-20 text-muted-foreground gap-3">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <span className="text-sm font-semibold">Loading Life Insurance Proposal Case...</span>
      </div>
    );
  }

  if (!lifeCase) {
    return (
      <div className="p-12 text-center border rounded-2xl bg-card space-y-4">
        <AlertCircle className="h-10 w-10 text-rose-500 mx-auto" />
        <h2 className="text-lg font-bold">Proposal Case Not Found</h2>
        <p className="text-xs text-muted-foreground">The requested Life Insurance proposal could not be retrieved.</p>
        <Link href="/sales/life-quotations" className="inline-block px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold">
          Return to Proposals
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24">
      {/* Back Link */}
      <div className="flex items-center justify-between">
        <Link
          href="/sales/life-quotations"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Back to Life Proposals</span>
        </Link>
        <button
          onClick={() => {
            refetchCase();
            refetchChecklist();
          }}
          className="p-2 rounded-lg border border-border bg-background hover:bg-muted text-muted-foreground text-xs font-bold inline-flex items-center gap-1.5"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Main Case Header */}
      <div className="p-6 rounded-2xl border border-border bg-card shadow-xs">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs font-black px-2.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                {lifeCase.caseCode}
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-muted text-foreground">
                {labelOf(PLAN_CATEGORIES, lifeCase.planCategory)}
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${lifeCase.status === 'CONVERTED'
                  ? 'bg-purple-500/10 text-purple-600 border border-purple-500/20'
                  : lifeCase.status === 'ACCEPTED'
                    ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                    : lifeCase.status === 'QUOTES_GENERATED'
                      ? 'bg-blue-500/10 text-blue-600 border border-blue-500/20'
                      : 'bg-primary/10 text-primary border border-primary/20'
                  }`}
              >
                {lifeCase.status}
              </span>
            </div>

            <h1 className="text-2xl font-black text-foreground mt-2">
              {lifeCase.contact?.firstName} {lifeCase.contact?.lastName}
            </h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              Life Assured: <span className="font-bold text-foreground">{lifeCase.lifeAssuredName}</span> • Proposer Relation:{' '}
              <span className="font-semibold">{lifeCase.proposerRelation || 'SELF'}</span>
              {lifeCase.agent
                ? ` • Agent: ${(() => {
                    const info = resolveAgentBadgeInfo({ agent: lifeCase.agent as any });
                    return formatAgentDisplayLabel(info.agentName, info.code) || 'Assigned';
                  })()}`
                : ''}
            </p>
            <div className="mt-2">
              <QuotationContactActions record={lifeCase} resourceType="LIFE_CASE" />
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={openEditProposalModal}
              className="px-4 py-2.5 rounded-xl border border-border bg-background hover:bg-muted text-foreground text-xs font-bold flex items-center gap-2 shadow-xs transition"
              title="Edit Proposal Details"
            >
              <Edit3 className="h-4 w-4 text-muted-foreground" />
              <span>Edit Details</span>
            </button>

            {selectedQuote && lifeCase.status !== 'CONVERTED' && (
              <button
                onClick={openIssuePolicyModal}
                disabled={isIssuingPolicy}
                className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold flex items-center gap-2 hover:opacity-95 shadow-xs disabled:opacity-50"
              >
                {isIssuingPolicy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Award className="h-4 w-4" />}
                <span>Issue Life Policy</span>
              </button>
            )}

            <button
              onClick={openAddQuoteModal}
              disabled={lifeCase.status === 'CONVERTED'}
              className="px-5 py-2.5 rounded-xl bg-foreground text-background text-xs font-bold flex items-center gap-2 hover:opacity-90 shadow-sm disabled:opacity-50"
            >
              <Plus className="h-4 w-4" />
              <span>Add Insurer Quote</span>
            </button>
          </div>
        </div>

        {/* Workspace Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-border mt-6 pt-2">
          {[
            { key: 'QUOTES', label: 'Quotation Matrix', count: lifeCase.quotations?.length || 0 },
            { key: 'DOCUMENTS', label: 'Documents & Verification', count: lifeCase.documents?.length || 0 },
            { key: 'PAYMENT_ISSUANCE', label: 'Payment & Policy Issuance' },
            { key: 'DETAILS', label: 'Proposal & Underwriting Details' },
          ].map((tab) => (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key as any)}
              className={`px-4 py-2.5 border-b-2 text-xs font-bold transition flex items-center gap-2 ${activeTab === tab.key
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
                }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono bg-muted text-muted-foreground">
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: QUOTATION MATRIX                                                  */}
      {/* ========================================================================= */}
      {activeTab === 'QUOTES' && (
        <div className="space-y-6">
          {/* Selected Quote Banner - Compact & Clean */}
          {selectedQuote ? (
            <div className="p-3.5 rounded-xl border border-emerald-500/30 bg-emerald-500/[0.03] shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-600 text-white">
                  Winning Quote
                </span>
                <span className="font-black text-sm text-foreground">{selectedQuote.insurerName}</span>
                {(() => {
                  const selectedCat = resolveQuotePlanCategory(selectedQuote, lifeCase.planCategory);
                  return (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border tracking-wide ${getCategoryBadgeStyle(
                        selectedCat
                      )}`}
                    >
                      <Tag className="h-2.5 w-2.5" />
                      <span>{getLifeCategoryLabel(selectedCat)}</span>
                    </span>
                  );
                })()}
                <span className="font-mono text-xs text-muted-foreground">#{selectedQuote.quotationCode}</span>
                <span className="text-xs text-muted-foreground hidden md:inline">
                  • SA: ₹{Number(selectedQuote.sumInsured || 0).toLocaleString('en-IN')} • {selectedQuote.policyTenure}y Term
                </span>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <div className="text-right">
                  <span className="text-base font-black text-emerald-600">
                    ₹{Number(selectedQuote.totalPremium || 0).toLocaleString('en-IN')}
                  </span>
                  <span className="text-[10px] text-muted-foreground block -mt-0.5">incl. GST</span>
                </div>

                {Boolean((selectedQuote as any).backOfficeSubmittedAt) ? (
                  <div className="flex items-center gap-2">
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600/10 text-emerald-700 border border-emerald-500/20 text-xs font-semibold">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Sent to Back Office</span>
                    </span>
                    <Link
                      href="/workspace/operations/issuance"
                      className="text-xs font-bold text-primary hover:underline flex items-center gap-0.5"
                    >
                      <span>Queue</span>
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => handoffMutation.mutate(selectedQuote.id)}
                    disabled={handoffMutation.isPending || lifeCase.status === 'CONVERTED'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition disabled:opacity-50"
                  >
                    {handoffMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    <span>Send to Back Office</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="p-3 rounded-xl border border-dashed border-border bg-card/60 text-center text-xs text-muted-foreground">
              No quotation selected yet. Choose a winning quote below to proceed.
            </div>
          )}

          {/* Quotes Grid */}
          {!lifeCase.quotations || lifeCase.quotations.length === 0 ? (
            <div className="p-16 rounded-2xl border border-border bg-card text-center space-y-4">
              <FileText className="h-10 w-10 text-muted-foreground mx-auto" />
              <h3 className="text-base font-bold text-foreground">No Insurer Quotations Added</h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Add quotes from insurers (e.g. HDFC Life, Tata AIA, ICICI Prudential, Max Life, SBI Life) to generate pricing options.
              </p>
              <button
                onClick={() => setIsAddQuoteModalOpen(true)}
                className="px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold inline-flex items-center gap-2"
              >
                <Plus className="h-4 w-4" />
                <span>Add First Quotation</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border bg-card shadow-xs">
              <table className="w-full min-w-[980px] text-xs">
                <thead className="bg-muted/60 text-muted-foreground">
                  <tr className="text-left">
                    <th className="px-3 py-3 font-semibold">Insurer / Quote</th>
                    <th className="px-3 py-3 font-semibold">Plan Category</th>
                    <th className="px-3 py-3 text-right font-semibold">Sum Assured</th>
                    <th className="px-3 py-3 text-right font-semibold">Term / PPT</th>
                    <th className="px-3 py-3 text-right font-semibold">Net Base</th>
                    <th className="px-3 py-3 text-right font-semibold">GST</th>
                    <th className="px-3 py-3 text-right font-semibold">Premium</th>
                    <th className="px-3 py-3 font-semibold">Status</th>
                    <th className="px-3 py-3 font-semibold">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {lifeCase.quotations.map((quote: any) => {
                    const isSelected = quote.id === lifeCase.selectedQuoteId;
                    const submitted = Boolean((quote as any).backOfficeSubmittedAt);
                    const quoteCategory = resolveQuotePlanCategory(quote, lifeCase.planCategory);

                    return (
                      <tr key={quote.id} className={`hover:bg-muted/30 ${isSelected ? 'bg-emerald-500/[0.04]' : ''}`}>
                        <td className="px-3 py-3">
                          <div className="font-semibold text-foreground flex items-center gap-1.5">
                            <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                            <span>{quote.insurerName || 'Insurer not recorded'}</span>
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground">{quote.quotationCode}</div>
                          {quote.lifeRiders && quote.lifeRiders.length > 0 && (
                            <div className="flex flex-wrap gap-1 mt-1">
                              {quote.lifeRiders.map((r: any, idx: number) => (
                                <span
                                  key={idx}
                                  className="px-1.5 py-0.5 rounded text-[9px] font-semibold bg-primary/5 text-primary border border-primary/10"
                                >
                                  {r.riderType.replace(/_/g, ' ')} (+₹{Number(r.premium).toLocaleString('en-IN')})
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${getCategoryBadgeStyle(quoteCategory)}`}>
                            <Tag className="h-3 w-3" />
                            <span>{getLifeCategoryLabel(quoteCategory)}</span>
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums font-medium">
                          ₹{Number(quote.sumInsured || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                          {quote.policyTenure}y / {quote.premiumPayingTermYears || quote.policyTenure}y
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                          ₹{Number(quote.netPremium || quote.basePremium || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                          ₹{Number(quote.gstAmount || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-3 text-right font-bold tabular-nums text-foreground">
                          ₹{Number(quote.totalPremium || 0).toLocaleString('en-IN')}
                        </td>
                        <td className="px-3 py-3">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${isSelected ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-bold' : 'bg-muted text-foreground'
                            }`}>
                            {isSelected ? 'SELECTED' : String(quote.status || 'DRAFT').replaceAll('_', ' ')}
                          </span>
                          {submitted && <div className="mt-0.5 text-[10px] text-emerald-700 font-medium">Sent to Back Office</div>}
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {isSelected ? (
                              <>
                                <span className="flex items-center gap-1 text-[11px] font-bold text-emerald-600">
                                  <CheckCircle2 className="h-3.5 w-3.5" /> Winning
                                </span>
                                {submitted ? (
                                  <Link
                                    href="/workspace/operations/issuance"
                                    className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-bold hover:bg-emerald-700 transition"
                                  >
                                    View in Issuance
                                  </Link>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handoffMutation.mutate(quote.id)}
                                    disabled={handoffMutation.isPending || lifeCase.status === 'CONVERTED'}
                                    className="cursor-pointer px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition flex items-center gap-1 disabled:opacity-50"
                                  >
                                    {handoffMutation.isPending ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Send className="h-3 w-3" />
                                    )}
                                    <span>Send to Back Office</span>
                                  </button>
                                )}
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => selectQuoteMutation.mutate(quote.id)}
                                  disabled={selectQuoteMutation.isPending || lifeCase.status === 'CONVERTED'}
                                  className="cursor-pointer rounded border border-primary text-primary hover:bg-primary hover:text-primary-foreground px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-50 whitespace-nowrap"
                                >
                                  {selectQuoteMutation.isPending ? 'Selecting...' : 'Select as Winning'}
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await selectQuoteMutation.mutateAsync(quote.id);
                                    await handoffMutation.mutateAsync(quote.id);
                                  }}
                                  disabled={selectQuoteMutation.isPending || handoffMutation.isPending || lifeCase.status === 'CONVERTED'}
                                  className="cursor-pointer rounded bg-blue-600 hover:bg-blue-700 text-white px-2.5 py-1 text-[11px] font-bold transition disabled:opacity-50 flex items-center gap-1 whitespace-nowrap"
                                  title="Select quote and send to Back Office"
                                >
                                  <Send className="h-3 w-3" />
                                  <span>Select &amp; Send</span>
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: DOCUMENTS & VERIFICATION                                          */}
      {/* ========================================================================= */}
      {activeTab === 'DOCUMENTS' && (
        <div className="space-y-6">
          {/* Checklist Status Card */}
          <div className="p-6 rounded-2xl border border-border bg-card shadow-xs">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-black uppercase tracking-wider text-muted-foreground">Compliance Status</span>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${checklist?.complianceStatus === 'VERIFIED'
                      ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                      : checklist?.complianceStatus === 'REJECTED'
                        ? 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                        : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                      }`}
                  >
                    {checklist?.complianceStatus || 'PENDING'}
                  </span>
                </div>
                <h2 className="text-lg font-bold text-foreground mt-1">Underwriter Verification Checklist</h2>
                <p className="text-xs text-muted-foreground">
                  All mandatory KYC, age, and medical proof documents must be verified before policy issuance.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsUploadDocModalOpen(true)}
                  className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition flex items-center gap-1.5 shadow-xs"
                >
                  <Upload className="h-4 w-4" />
                  <span>Upload Document</span>
                </button>
              </div>
            </div>

            {/* Checklist items dynamic grid */}
            {checklist?.requiredDocuments && checklist.requiredDocuments.length > 0 && (
              <div className="mt-5 space-y-2.5">
                <div className="text-[11px] font-black uppercase tracking-wider text-muted-foreground">
                  Verification Checklist ({checklist.requiredDocuments.length} optional documents)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {checklist.requiredDocuments.map((reqDoc: string) => {
                    const matchingDocs = (lifeCase.documents || []).filter((d: any) => d.documentType === reqDoc);
                    const isVerified = matchingDocs.some((d: any) => d.verificationStatus === 'VERIFIED');
                    const isPending = matchingDocs.some((d: any) => d.verificationStatus === 'PENDING');
                    const isRejected = matchingDocs.some((d: any) => d.verificationStatus === 'REJECTED');
                    const isMissing = matchingDocs.length === 0;

                    return (
                      <div
                        key={reqDoc}
                        className="p-3 rounded-xl border border-border bg-muted/15 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="space-y-0.5">
                          <div className="font-bold text-foreground flex items-center gap-1.5">
                            {isVerified ? (
                              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                            ) : isRejected ? (
                              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
                            ) : (
                              <AlertCircle className="h-4 w-4 text-amber-500 shrink-0" />
                            )}
                            <span>{LIFE_DOC_LABELS[reqDoc] || reqDoc}</span>
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {isVerified
                              ? 'Verified by Underwriting'
                              : isPending
                                ? 'Uploaded — Awaiting verification'
                                : isRejected
                                  ? 'Rejected — Re-upload required'
                                  : 'Optional — Not uploaded yet'}
                          </div>
                        </div>

                        <div>
                          <label className="px-2.5 py-1 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 text-[11px] font-bold cursor-pointer transition flex items-center gap-1 shrink-0">
                            <Upload className="h-3 w-3" />
                            <span>{isMissing ? 'Upload' : 'Re-upload'}</span>
                            <input
                              type="file"
                              className="hidden"
                              disabled={isUploadingDoc}
                              accept=".pdf,.png,.jpg,.jpeg"
                              onChange={(e) => handleFileUpload(e, reqDoc)}
                            />
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Uploaded Documents Table */}
          <div className="p-6 rounded-2xl border border-border bg-card shadow-xs">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-black uppercase tracking-wider text-foreground">Attached Proposal Documents</h3>
              <span className="text-xs text-muted-foreground font-semibold">
                Total: {(lifeCase.documents || []).length} attached
              </span>
            </div>

            {!lifeCase.documents || lifeCase.documents.length === 0 ? (
              <div className="p-12 text-center text-muted-foreground text-xs space-y-3">
                <FileText className="h-8 w-8 mx-auto text-muted-foreground/40" />
                <div>No documents uploaded yet. Click Upload Document above to attach PAN, Aadhaar, Age proof, or medical reports.</div>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {lifeCase.documents.map((doc: any) => (
                  <div key={doc.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="h-9 w-9 rounded-lg bg-muted text-foreground flex items-center justify-center shrink-0">
                        <FileText className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-foreground">
                          {doc.document?.originalFileName || doc.document?.name || doc.fileName || 'Attached Document'}
                        </div>
                        <div className="text-[10px] text-muted-foreground flex flex-wrap items-center gap-2 mt-0.5">
                          <span className="font-semibold text-foreground">
                            {LIFE_DOC_LABELS[doc.documentType] || doc.documentType}
                          </span>
                          {doc.document?.size && (
                            <>
                              <span>•</span>
                              <span>{Math.round(doc.document.size / 1024)} KB</span>
                            </>
                          )}
                          {doc.createdAt && (
                            <>
                              <span>•</span>
                              <span>{new Date(doc.createdAt).toLocaleDateString('en-IN')}</span>
                            </>
                          )}
                        </div>
                        {doc.rejectionReason && (
                          <div className="text-[11px] text-rose-600 font-semibold mt-1">
                            Rejection Reason: {doc.rejectionReason}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${doc.verificationStatus === 'VERIFIED'
                          ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                          : doc.verificationStatus === 'REJECTED'
                            ? 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                            : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                          }`}
                      >
                        {doc.verificationStatus}
                      </span>

                      {/* Underwriter Actions */}
                      {doc.verificationStatus !== 'VERIFIED' && (
                        <button
                          type="button"
                          onClick={() =>
                            verifyDocMutation.mutate({
                              docId: doc.id,
                              payload: { verificationStatus: 'VERIFIED' },
                            })
                          }
                          className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold hover:bg-emerald-700 transition"
                        >
                          Verify
                        </button>
                      )}

                      {doc.verificationStatus !== 'REJECTED' && (
                        <button
                          type="button"
                          onClick={() => {
                            setTargetDocId(doc.id);
                            setIsRejectDocModalOpen(true);
                          }}
                          className="px-3 py-1 rounded-lg border border-rose-500/30 text-rose-600 text-[11px] font-bold hover:bg-rose-500/10 transition"
                        >
                          Reject
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: PAYMENT & POLICY ISSUANCE                                         */}
      {/* ========================================================================= */}
      {activeTab === 'PAYMENT_ISSUANCE' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Payment Reconciliation Card */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-4">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <CreditCard className="h-5 w-5 text-primary" />
                  <h3 className="text-sm font-black uppercase tracking-wider text-foreground">Premium Payment Status</h3>
                </div>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${selectedQuote?.motorPaymentRecord?.status === 'PAID'
                    ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                    : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                    }`}
                >
                  {selectedQuote?.motorPaymentRecord?.status || 'AWAITING PAYMENT'}
                </span>
              </div>

              {selectedQuote ? (
                (() => {
                  const isApproved = isQuotationBackOfficeApproved(selectedQuote);
                  const isSubmittedToBackOffice = isQuotationSubmittedToBackOffice(selectedQuote);
                  const isPaid = selectedQuote?.motorPaymentRecord?.status === 'PAID';

                  return (
                    <div className="space-y-3">
                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">Authoritative Payable Premium</span>
                        <span className="font-mono font-bold text-foreground">
                          ₹{Number(selectedQuote.totalPremium || 0).toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="flex justify-between text-xs">
                        <span className="text-muted-foreground">Reconciled Paid Amount</span>
                        <span className="font-mono font-bold text-emerald-600">
                          ₹{Number(selectedQuote.motorPaymentRecord?.amount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>

                      {selectedQuote.motorPaymentRecord?.referenceNumber && (
                        <div className="flex justify-between text-xs">
                          <span className="text-muted-foreground">UTR / Transaction Reference</span>
                          <span className="font-mono text-foreground font-semibold">
                            {selectedQuote.motorPaymentRecord.referenceNumber}
                          </span>
                        </div>
                      )}

                      {!isPaid && (
                        <div className="pt-2">
                          {isSubmittedToBackOffice && !isApproved ? (
                            <div className="space-y-3">
                              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                                <Lock className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                                <div className="space-y-1">
                                  <p className="font-bold">Payment Option Frozen (Back Office Approval Required)</p>
                                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                                    This quotation is awaiting underwriter verification in the Policy Issuance Queue. Recording customer payment is frozen until the Back Office approves the proposal.
                                  </p>
                                  <Link
                                    href="/workspace/operations/issuance"
                                    className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:underline mt-1"
                                  >
                                    <span>Open Back Office Issuance Queue</span>
                                    <ArrowRight className="h-3 w-3" />
                                  </Link>
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled
                                className="w-full py-2.5 rounded-xl bg-muted text-muted-foreground text-xs font-bold opacity-60 cursor-not-allowed flex items-center justify-center gap-1.5"
                              >
                                <Lock className="h-3.5 w-3.5" />
                                <span>Payment Option Frozen · Awaiting Approval</span>
                              </button>
                            </div>
                          ) : !isSubmittedToBackOffice ? (
                            <div className="space-y-3">
                              <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
                                <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                                <div className="space-y-1">
                                  <p className="font-bold">Quotation Not Yet Sent to Back Office</p>
                                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                                    Please select this winning quotation and send it to the Back Office first. Once approved by the Back Office, client payment can be recorded.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handoffMutation.mutate(selectedQuote.id)}
                                disabled={handoffMutation.isPending}
                                className="w-full py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold hover:bg-blue-700 transition flex items-center justify-center gap-1.5"
                              >
                                {handoffMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                                <span>Send Winning Quote to Back Office</span>
                              </button>
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <div className="p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2.5">
                                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                                <div className="space-y-1">
                                  <p className="font-bold">Proposal Approved by Back Office</p>
                                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                                    Underwriter verification is complete. Please record the customer payment below to proceed to policy issuance.
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setPaymentData((prev) => ({
                                    ...prev,
                                    amount: Number(selectedQuote.totalPremium || 0),
                                    transactionRef: prev.transactionRef || `TXN-LIFE-${Date.now().toString().slice(-6)}`,
                                  }));
                                  setIsRecordPaymentModalOpen(true);
                                }}
                                className="w-full py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 transition"
                              >
                                Record Reconciled Payment
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()
              ) : (
                <div className="text-center py-6 text-xs text-muted-foreground">
                  Select a winning quotation to verify payable premium and record client payment.
                </div>
              )}
            </div>

            {/* Policy Issuance Multi-Gate Check */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-4">
              <div className="flex items-center gap-2 border-b border-border pb-3">
                <Award className="h-5 w-5 text-primary" />
                <h3 className="text-sm font-black uppercase tracking-wider text-foreground">Back-Office Issuance Gates</h3>
              </div>

              <div className="space-y-2.5">
                {/* Gate 1: Winning Quote Selection */}
                <div className="flex items-center justify-between text-xs p-2.5 rounded-xl border border-border bg-muted/20">
                  <span className="font-semibold text-foreground">Winning Quotation Selected</span>
                  {selectedQuote ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-amber-500" />
                  )}
                </div>

                {/* Gate 2: Back-Office Underwriter Approval */}
                <div className="flex items-center justify-between text-xs p-2.5 rounded-xl border border-border bg-muted/20">
                  <span className="font-semibold text-foreground">Back Office Underwriter Approval</span>
                  {selectedQuote && isQuotationBackOfficeApproved(selectedQuote) ? (
                    <div className="flex items-center gap-1 text-[11px] text-emerald-600 font-bold">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      <span>Approved</span>
                    </div>
                  ) : selectedQuote && isQuotationSubmittedToBackOffice(selectedQuote) ? (
                    <div className="flex items-center gap-1 text-[11px] text-amber-600 font-bold">
                      <Clock className="h-4 w-4 text-amber-500" />
                      <span>Pending Approval</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-semibold">
                      <AlertCircle className="h-4 w-4 text-muted-foreground" />
                      <span>Not Submitted</span>
                    </div>
                  )}
                </div>

                {/* Gate 3: Document Verification */}
                <div className="flex items-center justify-between text-xs p-2.5 rounded-xl border border-border bg-muted/20">
                  <span className="font-semibold text-foreground">Documents Cleared (Optional)</span>
                  {checklist?.complianceStatus === 'REJECTED' ? (
                    <AlertCircle className="h-4 w-4 text-rose-600" />
                  ) : checklist?.allMandatoryVerified ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <div className="flex items-center gap-1 text-[11px] text-muted-foreground font-semibold">
                      <span>Optional</span>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    </div>
                  )}
                </div>

                {/* Gate 3: Payment Reconciled */}
                <div className="flex items-center justify-between text-xs p-2.5 rounded-xl border border-border bg-muted/20">
                  <span className="font-semibold text-foreground">Exact Decimal Payment Reconciled</span>
                  {selectedQuote?.motorPaymentRecord?.status === 'PAID' ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-amber-500" />
                  )}
                </div>

                {/* Issue Button */}
                <div className="pt-2">
                  <button
                    onClick={openIssuePolicyModal}
                    disabled={
                      isIssuingPolicy ||
                      !selectedQuote ||
                      selectedQuote.motorPaymentRecord?.status !== 'PAID' ||
                      lifeCase.status === 'CONVERTED'
                    }
                    className="w-full py-2.5 rounded-xl bg-foreground text-background text-xs font-bold hover:opacity-90 transition disabled:opacity-40 flex items-center justify-center gap-2"
                  >
                    {isIssuingPolicy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                    <span>{lifeCase.status === 'CONVERTED' ? 'Policy Already Issued' : 'Issue Life Policy'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 4: PROPOSAL & UNDERWRITING DETAILS                                    */}
      {/* ========================================================================= */}
      {activeTab === 'DETAILS' && (
        <div className="space-y-6">
          <div className="flex items-center justify-between p-4 rounded-2xl border border-primary/20 bg-primary/5">
            <div>
              <h3 className="text-sm font-bold text-foreground">Proposal & Underwriting Particulars</h3>
              <p className="text-xs text-muted-foreground">Review or edit Proposer, Life Assured, Underwriting, and Nominee details for this proposal.</p>
            </div>
            <button
              type="button"
              onClick={openEditProposalModal}
              className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 shadow-xs flex items-center gap-1.5 shrink-0"
            >
              <Edit3 className="h-4 w-4" />
              <span>Edit Details</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {/* Proposer Info */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-muted-foreground">Proposer (Policyholder)</h3>
              <div className="text-base font-bold text-foreground">
                {lifeCase.contact?.firstName} {lifeCase.contact?.lastName}
              </div>
              <div className="text-xs text-muted-foreground">{lifeCase.contact?.phone} • {lifeCase.contact?.email}</div>
              <div className="text-xs font-semibold">
                PAN: <span className="font-mono">{lifeCase.contact?.panNumber || 'Not provided'}</span> • Aadhaar:{' '}
                <span className="font-mono">{lifeCase.contact?.aadhaarNumber || 'Not provided'}</span>
              </div>
              <div className="text-xs">
                Income: ₹{Number(lifeCase.annualIncome || 0).toLocaleString('en-IN')} p.a. • Occupation: {lifeCase.occupation}
              </div>
              {lifeCase.agent && (
                <div className="text-xs pt-2 border-t border-border flex items-center justify-between">
                  <span className="text-muted-foreground">Assigned Agent</span>
                  <span className="font-semibold text-primary">
                    👤 {(() => {
                      const info = resolveAgentBadgeInfo({ agent: lifeCase.agent as any });
                      return formatAgentDisplayLabel(info.agentName, info.code) || 'Assigned';
                    })()}
                  </span>
                </div>
              )}
            </div>

            {/* Life Assured & Underwriting Info */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-muted-foreground">Life Assured Details</h3>
              <div className="text-base font-bold text-foreground">
                {lifeCase.lifeAssuredName} <span className="text-xs text-muted-foreground">({lifeCase.proposerRelation || 'SELF'})</span>
              </div>
              <div className="text-xs text-muted-foreground">
                Smoker Status: <span className="font-bold text-foreground">{lifeCase.smokerStatus}</span>
              </div>
              <div className="text-xs font-semibold">
                Height: {lifeCase.heightCm} cm • Weight: {lifeCase.weightKg} kg • BMI:{' '}
                <span className="font-mono font-bold">{caseBmi || 'N/A'}</span>
              </div>
              {lifeCase.hasPreExistingIllness && (
                <div className="text-xs text-amber-600 font-semibold">
                  Medical Disclosure: {lifeCase.medicalHistoryDetails || 'Yes'}
                </div>
              )}
            </div>

            {/* Nominee Info */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-muted-foreground">Nominee Designation</h3>
              <div className="text-base font-bold text-foreground">{lifeCase.nomineeName}</div>
              <div className="text-xs text-muted-foreground">
                Relation: {lifeCase.nomineeRelation} • DOB: {lifeCase.nomineeDob ? String(lifeCase.nomineeDob).slice(0, 10) : 'N/A'}
              </div>
              {lifeCase.appointeeName && (
                <div className="pt-2 border-t border-border">
                  <span className="text-[10px] font-black uppercase tracking-wider text-amber-600">Minor Appointee</span>
                  <div className="text-xs font-bold text-foreground mt-0.5">{lifeCase.appointeeName} ({lifeCase.appointeeRelation})</div>
                </div>
              )}
            </div>

            {/* Section A Metadata */}
            <div className="p-6 rounded-2xl border border-border bg-card shadow-xs space-y-3">
              <h3 className="text-xs font-black uppercase tracking-wider text-muted-foreground">Category Specification Snapshot</h3>
              <pre className="p-3 rounded-xl bg-muted/40 font-mono text-[11px] text-foreground overflow-x-auto max-h-48">
                {JSON.stringify(lifeCase.categoryData || {}, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: ADD INSURER QUOTATION (PLAN CATEGORY & QUOTATION COMPLIANT)        */}
      {/* ========================================================================= */}
      {isAddQuoteModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-3xl rounded-2xl border shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between p-5 border-b border-border">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <Calculator className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-bold text-foreground">Add Insurer Quotation</h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-primary/10 text-primary border border-primary/20">
                    {labelOf(PLAN_CATEGORIES, addQuoteForm.planCategory)}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">Configure plan category, Section A parameters, and insurer pricing for proposal {lifeCase.caseCode}</p>
              </div>
              <button onClick={() => setIsAddQuoteModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* Category Selector */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">
                  Select Plan Category <span className="text-rose-500">*</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                  {PLAN_CATEGORIES.map((cat) => {
                    const isSelected = addQuoteForm.planCategory === cat.value;
                    return (
                      <button
                        key={cat.value}
                        type="button"
                        onClick={() => handleAddQuoteCategoryChange(cat.value)}
                        className={`p-3 rounded-xl border text-left transition flex flex-col justify-between ${isSelected
                          ? 'border-primary bg-primary/5 ring-1 ring-primary shadow-xs'
                          : 'border-border bg-background hover:bg-muted/40'
                          }`}
                      >
                        <div className="flex items-start justify-between gap-1">
                          <span className="text-xs font-bold text-foreground">{cat.label}</span>
                          {isSelected && <CheckCircle2 className="h-3.5 w-3.5 text-primary shrink-0" />}
                        </div>
                        <p className="text-[10px] text-muted-foreground mt-1 line-clamp-1">{cat.hint}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Section A Parameters */}
              <div className="pt-4 border-t border-border space-y-3">
                <div className="flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    Section A: {labelOf(PLAN_CATEGORIES, addQuoteForm.planCategory)} Parameters
                  </h3>
                </div>
                <LifeFields
                  fields={SECTION_A_FIELDS[addQuoteForm.planCategory] || []}
                  values={addQuoteForm.categoryData}
                  onChange={(newVals) => setAddQuoteForm((prev) => ({ ...prev, categoryData: newVals }))}
                />
              </div>

              {/* Quotation Calculation & Pricing */}
              <div className="pt-4 border-t border-border space-y-4">
                <div className="flex items-center gap-2">
                  <Calculator className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    Quotation Calculation & Pricing
                  </h3>
                </div>

                <div className="p-4 rounded-xl border border-border bg-muted/20 space-y-4">
                  {/* Insurance Company Dropdown */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <FieldLabel label="Insurance Company" required hint="Select issuing insurer">
                      <select
                        className={inputCls}
                        value={addQuoteForm.insurerName}
                        onChange={(e) => setAddQuoteForm({ ...addQuoteForm, insurerName: e.target.value })}
                      >
                        {AVAILABLE_LIFE_INSURERS.map((ins) => (
                          <option key={ins.value} value={ins.value}>
                            {ins.label}
                          </option>
                        ))}
                      </select>
                    </FieldLabel>

                    {addQuoteForm.insurerName === 'OTHER' && (
                      <FieldLabel label="Specify Insurer Name" required>
                        <input
                          className={inputCls}
                          placeholder="e.g. Bandhan Life Insurance"
                          value={addQuoteForm.customInsurerName}
                          onChange={(e) => setAddQuoteForm({ ...addQuoteForm, customInsurerName: e.target.value })}
                        />
                      </FieldLabel>
                    )}
                  </div>

                  {/* Pricing Fields: Premium, GST %, Total, Discount %, Payable */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <FieldLabel label="Base Premium (₹)" required hint="Net premium before GST">
                      <input
                        className={inputCls}
                        type="number"
                        min="0"
                        step="500"
                        placeholder="e.g. 25000"
                        value={addQuoteForm.basePremium !== '' ? addQuoteForm.basePremium : ''}
                        onChange={(e) => handleAddQuoteBasePremiumChange(e.target.value)}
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
                          value={addQuoteForm.gstRate !== '' ? addQuoteForm.gstRate : ''}
                          onChange={(e) => handleAddQuoteGstRateChange(e.target.value)}
                        />
                        <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-bold pointer-events-none">%</span>
                      </div>
                      <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                        <span>GST Amount:</span>
                        <span className="font-mono font-bold text-foreground">
                          ₹{Number(addQuoteForm.gstAmount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    </FieldLabel>

                    <FieldLabel label="Total Amount (₹)" hint="Base Premium + GST">
                      <input
                        className={`${inputCls} bg-muted/60 font-semibold`}
                        type="number"
                        readOnly
                        placeholder="Auto-calculated"
                        value={addQuoteForm.totalAmount !== '' ? addQuoteForm.totalAmount : ''}
                      />
                      <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                        <span>Base + GST:</span>
                        <span className="font-mono font-bold text-foreground">
                          ₹{Number(addQuoteForm.totalAmount || 0).toLocaleString('en-IN')}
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
                          value={addQuoteForm.discountPercent !== '' ? addQuoteForm.discountPercent : ''}
                          onChange={(e) => handleAddQuoteDiscountPercentChange(e.target.value)}
                        />
                        <span className="absolute right-3 top-2.5 text-xs text-muted-foreground font-bold pointer-events-none">%</span>
                      </div>
                      <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                        <span>Discount Amount:</span>
                        <span className="font-mono font-bold text-emerald-600">
                          -₹{Number(addQuoteForm.discountAmount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    </FieldLabel>

                    <FieldLabel label="Payable Amount (₹)" required hint="Final payable by customer">
                      <input
                        className={`${inputCls} font-bold text-emerald-600 bg-emerald-500/5 border-emerald-500/30`}
                        type="number"
                        min="0"
                        placeholder="e.g. 29500"
                        value={addQuoteForm.payableAmount !== '' ? addQuoteForm.payableAmount : ''}
                        onChange={(e) => handleAddQuotePayableChange(e.target.value)}
                      />
                      <div className="text-[11px] font-semibold text-muted-foreground mt-1.5 flex items-center justify-between">
                        <span>Customer Payable:</span>
                        <span className="font-mono font-bold text-emerald-600">
                          ₹{Number(addQuoteForm.payableAmount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    </FieldLabel>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 p-4 border-t border-border bg-muted/20">
              <button
                type="button"
                onClick={() => setIsAddQuoteModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAddQuoteSubmit}
                disabled={addQuoteMutation.isPending}
                className="px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 disabled:opacity-50 flex items-center gap-2"
              >
                {addQuoteMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                <span>Add Quotation</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: EDIT PROPOSAL DETAILS                                              */}
      {/* ========================================================================= */}
      {isEditProposalModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-4xl rounded-2xl border shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between p-5 border-b border-border">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <Edit3 className="h-5 w-5 text-primary" />
                  <h2 className="text-base font-bold text-foreground">Edit Proposal Details</h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-black uppercase bg-primary/10 text-primary border border-primary/20">
                    {lifeCase.caseCode}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">Update Proposer, Life Assured Underwriting, Nominee & Appointee, and Plan specifications.</p>
              </div>
              <button onClick={() => setIsEditProposalModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-6">
              {/* 1. Proposer & Contact Information */}
              <div className="space-y-4">
                <div className="flex items-center gap-2 pb-2 border-b">
                  <User className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    1. Proposer & Contact Details
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                  <FieldLabel label="First Name">
                    <input
                      className={inputCls}
                      value={editProposalForm.firstName}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, firstName: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Last Name">
                    <input
                      className={inputCls}
                      value={editProposalForm.lastName}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, lastName: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Mobile Phone">
                    <input
                      className={inputCls}
                      value={editProposalForm.phone}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, phone: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Email Address">
                    <input
                      className={inputCls}
                      type="email"
                      value={editProposalForm.email}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, email: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="PAN Number (Optional)">
                    <input
                      className={`${inputCls} uppercase`}
                      placeholder="e.g. ABCDE1234F"
                      maxLength={10}
                      value={editProposalForm.panNumber}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, panNumber: e.target.value.toUpperCase() })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Aadhaar Number (Optional)">
                    <input
                      className={inputCls}
                      placeholder="e.g. 123456789012"
                      maxLength={12}
                      value={editProposalForm.aadhaarNumber}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, aadhaarNumber: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Occupation">
                    <select
                      className={inputCls}
                      value={editProposalForm.occupation}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, occupation: e.target.value })}
                    >
                      {OCCUPATIONS.map((occ) => (
                        <option key={occ.value} value={occ.value}>
                          {occ.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Annual Income (₹)">
                    <input
                      className={inputCls}
                      type="number"
                      placeholder="e.g. 1200000"
                      value={editProposalForm.annualIncome !== '' ? editProposalForm.annualIncome : ''}
                      onChange={(e) =>
                        setEditProposalForm({
                          ...editProposalForm,
                          annualIncome: e.target.value === '' ? '' : Number(e.target.value),
                        })
                      }
                    />
                  </FieldLabel>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 pt-2">
                  <FieldLabel label="Address Line 1">
                    <input
                      className={inputCls}
                      placeholder="Building, Flat, Street"
                      value={editProposalForm.addressLine1}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, addressLine1: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Address Line 2 (Optional)">
                    <input
                      className={inputCls}
                      placeholder="Landmark, Area"
                      value={editProposalForm.addressLine2}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, addressLine2: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="City">
                    <input
                      className={inputCls}
                      placeholder="City"
                      value={editProposalForm.city}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, city: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="State">
                    <input
                      className={inputCls}
                      placeholder="State"
                      value={editProposalForm.state}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, state: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Pincode">
                    <div className="relative">
                      <input
                        className={inputCls}
                        placeholder="6-digit Pincode"
                        maxLength={6}
                        value={editProposalForm.pincode}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setEditProposalForm({ ...editProposalForm, pincode: val });
                          lookupEditProposalPincode(val);
                        }}
                      />
                      {isEditProposalPincodeLoading && (
                        <div className="absolute right-2.5 top-2.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                        </div>
                      )}
                    </div>
                    {editProposalPincodeInfoMessage && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1 leading-tight">
                        {editProposalPincodeInfoMessage}
                      </p>
                    )}
                    {isEditProposalKarnataka && (
                      <p className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-1 leading-tight font-medium">
                        ✓ Karnataka PIN code detected. City & State auto-populated.
                      </p>
                    )}
                  </FieldLabel>
                </div>

                <div className="pt-2 border-t border-border">
                  <AgentSelector
                    value={editProposalForm.agentId}
                    onChange={(agentId) => setEditProposalForm({ ...editProposalForm, agentId })}
                    label="Assigned Agent"
                  />
                </div>
              </div>

              {/* 2. Life Assured & Underwriting Particulars */}
              <div className="space-y-4 pt-4 border-t border-border">
                <div className="flex items-center gap-2 pb-2 border-b">
                  <Heart className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    2. Life Assured & Underwriting Particulars
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FieldLabel label="Is Life Assured someone other than the Proposer?">
                    <YesNo
                      value={editProposalForm.isLifeAssuredDifferent}
                      onChange={(v) => setEditProposalForm({ ...editProposalForm, isLifeAssuredDifferent: v })}
                    />
                  </FieldLabel>

                  {editProposalForm.isLifeAssuredDifferent && (
                    <FieldLabel label="Proposer's Relation to Life Assured">
                      <select
                        className={inputCls}
                        value={editProposalForm.proposerRelation}
                        onChange={(e) => setEditProposalForm({ ...editProposalForm, proposerRelation: e.target.value })}
                      >
                        {PROPOSER_RELATIONS.map((pr) => (
                          <option key={pr.value} value={pr.value}>
                            {pr.label}
                          </option>
                        ))}
                      </select>
                    </FieldLabel>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                  <FieldLabel label="Life Assured Full Name">
                    <input
                      className={inputCls}
                      value={editProposalForm.lifeAssuredName}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, lifeAssuredName: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Date of Birth">
                    <input
                      className={inputCls}
                      type="date"
                      value={editProposalForm.lifeAssuredDob}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, lifeAssuredDob: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Gender">
                    <select
                      className={inputCls}
                      value={editProposalForm.lifeAssuredGender}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, lifeAssuredGender: e.target.value })}
                    >
                      {GENDERS.map((g) => (
                        <option key={g.value} value={g.value}>
                          {g.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Smoker Status">
                    <select
                      className={inputCls}
                      value={editProposalForm.smokerStatus}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, smokerStatus: e.target.value })}
                    >
                      {SMOKER_STATUSES.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Height (cm)">
                    <input
                      className={inputCls}
                      type="number"
                      placeholder="e.g. 175"
                      value={editProposalForm.heightCm !== '' ? editProposalForm.heightCm : ''}
                      onChange={(e) =>
                        setEditProposalForm({
                          ...editProposalForm,
                          heightCm: e.target.value === '' ? '' : Number(e.target.value),
                        })
                      }
                    />
                  </FieldLabel>

                  <FieldLabel label="Weight (kg)">
                    <input
                      className={inputCls}
                      type="number"
                      placeholder="e.g. 72"
                      value={editProposalForm.weightKg !== '' ? editProposalForm.weightKg : ''}
                      onChange={(e) =>
                        setEditProposalForm({
                          ...editProposalForm,
                          weightKg: e.target.value === '' ? '' : Number(e.target.value),
                        })
                      }
                    />
                  </FieldLabel>

                  {editProposalBmi !== null && (
                    <div className="flex flex-col justify-end">
                      <div className="p-2.5 rounded-xl border bg-muted/30 flex items-center justify-between">
                        <span className="text-[11px] font-medium text-muted-foreground">Calculated BMI:</span>
                        <span className="text-xs font-black font-mono text-primary">
                          {editProposalBmi}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-3 pt-2">
                  <FieldLabel label="Does the Life Assured have any Pre-Existing Illness or Medical History?">
                    <YesNo
                      value={editProposalForm.hasPreExistingIllness}
                      onChange={(v) => setEditProposalForm({ ...editProposalForm, hasPreExistingIllness: v })}
                    />
                  </FieldLabel>

                  {editProposalForm.hasPreExistingIllness && (
                    <FieldLabel label="Medical History & Illness Details">
                      <textarea
                        className={`${inputCls} min-h-[70px]`}
                        placeholder="Specify medical diagnosis, treatments, medications, or surgical history..."
                        value={editProposalForm.medicalHistoryDetails}
                        onChange={(e) => setEditProposalForm({ ...editProposalForm, medicalHistoryDetails: e.target.value })}
                      />
                    </FieldLabel>
                  )}
                </div>
              </div>

              {/* 3. Nominee & Appointee */}
              <div className="space-y-4 pt-4 border-t border-border">
                <div className="flex items-center gap-2 pb-2 border-b">
                  <ShieldCheck className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    3. Nominee & Appointee Details
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <FieldLabel label="Nominee Legal Full Name">
                    <input
                      className={inputCls}
                      placeholder="e.g. Sunita Sharma"
                      value={editProposalForm.nomineeName}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, nomineeName: e.target.value })}
                    />
                  </FieldLabel>

                  <FieldLabel label="Nominee Relationship">
                    <select
                      className={inputCls}
                      value={editProposalForm.nomineeRelation}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, nomineeRelation: e.target.value })}
                    >
                      {NOMINEE_RELATIONS.map((nr) => (
                        <option key={nr.value} value={nr.value}>
                          {nr.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Nominee Date of Birth">
                    <input
                      className={inputCls}
                      type="date"
                      value={editProposalForm.nomineeDob}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, nomineeDob: e.target.value })}
                    />
                  </FieldLabel>
                </div>

                {/* Minor Nominee Appointee Particulars */}
                {isMinor(editProposalForm.nomineeDob) && (
                  <div className="p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-3">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="h-4 w-4 text-amber-500" />
                      <span className="text-xs font-bold text-amber-700 dark:text-amber-400">
                        Nominee is a minor (&lt;18 years). Appointee details are legally mandatory under Sec 39 of Insurance Act.
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <FieldLabel label="Appointee Legal Name">
                        <input
                          className={inputCls}
                          placeholder="e.g. Ramesh Sharma"
                          value={editProposalForm.appointeeName}
                          onChange={(e) => setEditProposalForm({ ...editProposalForm, appointeeName: e.target.value })}
                        />
                      </FieldLabel>

                      <FieldLabel label="Appointee Relationship">
                        <select
                          className={inputCls}
                          value={editProposalForm.appointeeRelation}
                          onChange={(e) => setEditProposalForm({ ...editProposalForm, appointeeRelation: e.target.value })}
                        >
                          {APPOINTEE_RELATIONS.map((ar) => (
                            <option key={ar.value} value={ar.value}>
                              {ar.label}
                            </option>
                          ))}
                        </select>
                      </FieldLabel>

                      <FieldLabel label="Appointee Date of Birth">
                        <input
                          className={inputCls}
                          type="date"
                          value={editProposalForm.appointeeDob}
                          onChange={(e) => setEditProposalForm({ ...editProposalForm, appointeeDob: e.target.value })}
                        />
                      </FieldLabel>
                    </div>
                  </div>
                )}
              </div>

              {/* 4. Plan Category & Parameters */}
              <div className="space-y-4 pt-4 border-t border-border">
                <div className="flex items-center gap-2 pb-2 border-b">
                  <Layers className="h-4 w-4 text-primary" />
                  <h3 className="text-xs font-black uppercase tracking-wider text-foreground">
                    4. Plan Category & Specification Parameters
                  </h3>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <FieldLabel label="Plan Category">
                    <select
                      className={inputCls}
                      value={editProposalForm.planCategory}
                      onChange={(e) => {
                        const newCat = e.target.value;
                        const fields = SECTION_A_FIELDS[newCat] || [];
                        const defaults: Record<string, any> = {};
                        for (const f of fields) {
                          if (f.defaultValue !== undefined && f.type !== 'number') {
                            defaults[f.key] = f.defaultValue;
                          }
                        }
                        setEditProposalForm({
                          ...editProposalForm,
                          planCategory: newCat,
                          categoryData: defaults,
                        });
                      }}
                    >
                      {PLAN_CATEGORIES.map((cat) => (
                        <option key={cat.value} value={cat.value}>
                          {cat.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <FieldLabel label="Policy Proposal Form Type">
                    <select
                      className={inputCls}
                      value={editProposalForm.policyForm}
                      onChange={(e) => setEditProposalForm({ ...editProposalForm, policyForm: e.target.value })}
                    >
                      {POLICY_FORMS.map((pf) => (
                        <option key={pf.value} value={pf.value}>
                          {pf.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>
                </div>

                <div className="p-4 rounded-xl border border-border bg-muted/10 space-y-3">
                  <h4 className="text-xs font-bold text-foreground">
                    Section A: {labelOf(PLAN_CATEGORIES, editProposalForm.planCategory)} Parameters
                  </h4>
                  <LifeFields
                    fields={(SECTION_A_FIELDS[editProposalForm.planCategory] || []).map((f) => ({ ...f, required: false }))}
                    values={editProposalForm.categoryData}
                    onChange={(newVals) => setEditProposalForm({ ...editProposalForm, categoryData: newVals })}
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-3 p-4 border-t border-border bg-muted/20">
              <button
                type="button"
                onClick={() => setIsEditProposalModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => updateProposalMutation.mutate(editProposalForm)}
                disabled={updateProposalMutation.isPending}
                className="px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 disabled:opacity-50 flex items-center gap-2"
              >
                {updateProposalMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                <span>Save & Update Proposal</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: RECORD PAYMENT                                                    */}
      {/* ========================================================================= */}
      {isRecordPaymentModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl border shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-sm font-bold text-foreground">Record Authoritative Client Payment</h3>
              <button onClick={() => setIsRecordPaymentModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <FieldLabel label="Exact Reconciliation Amount (INR)" required>
                <input
                  className={inputCls}
                  type="number"
                  value={paymentData.amount}
                  onChange={(e) => setPaymentData({ ...paymentData, amount: Number(e.target.value) })}
                />
              </FieldLabel>

              <FieldLabel label="Payment Method" required>
                <select
                  className={inputCls}
                  value={paymentData.paymentMethod}
                  onChange={(e) => setPaymentData({ ...paymentData, paymentMethod: e.target.value })}
                >
                  <option value="NET_BANKING">Net Banking / NEFT / RTGS</option>
                  <option value="UPI">UPI / QR Code</option>
                  <option value="DEBIT_CARD">Debit Card</option>
                  <option value="CREDIT_CARD">Credit Card</option>
                  <option value="CHEQUE">Cheque / Demand Draft</option>
                  <option value="CASH">Cash Deposit / Cash Payment</option>
                </select>
              </FieldLabel>

              <FieldLabel
                label={
                  paymentData.paymentMethod === 'CASH'
                    ? 'Receipt / Voucher Reference (Optional for Cash)'
                    : 'Transaction / UTR Reference'
                }
                required={paymentData.paymentMethod !== 'CASH'}
                hint={
                  paymentData.paymentMethod === 'CASH'
                    ? 'Optional for Cash deposits. A unique cash receipt reference will be auto-generated if left blank.'
                    : 'Bank transaction ID or UTR for financial reconciliation.'
                }
              >
                <input
                  className={inputCls}
                  placeholder={
                    paymentData.paymentMethod === 'CASH'
                      ? 'e.g. Cash Receipt No. (Auto-generated if blank)'
                      : 'e.g. UTR-HDFC-9988776655'
                  }
                  value={paymentData.transactionRef}
                  onChange={(e) => setPaymentData({ ...paymentData, transactionRef: e.target.value })}
                />
              </FieldLabel>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={() => setIsRecordPaymentModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  const isCash = paymentData.paymentMethod === 'CASH';
                  const refNo =
                    paymentData.transactionRef?.trim() ||
                    (isCash ? `CASH-REC-${Date.now().toString().slice(-8)}` : '');
                  if (!isCash && !refNo) {
                    toast.error('Transaction / UTR reference number is required');
                    return;
                  }
                  recordPaymentMutation.mutate({
                    ...paymentData,
                    amount: paymentData.amount || Number(selectedQuote?.totalPremium || 0),
                    referenceNumber: refNo,
                    status: 'PAID',
                  });
                }}
                disabled={recordPaymentMutation.isPending}
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95"
              >
                {recordPaymentMutation.isPending ? 'Recording...' : 'Confirm Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: ISSUE OFFICIAL LIFE POLICY                                         */}
      {/* ========================================================================= */}
      {isIssuePolicyModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-lg rounded-2xl border shadow-xl p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-5 w-5 text-emerald-600" />
                <h3 className="text-sm font-bold text-foreground">Issue Official Life Insurance Policy</h3>
              </div>
              <button onClick={() => setIsIssuePolicyModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3 rounded-xl bg-muted/30 border border-border space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Proposal Case:</span>
                <span className="font-mono font-bold text-foreground">{lifeCase.caseCode}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Insurer / Plan:</span>
                <span className="font-semibold text-foreground">{selectedQuote?.insurerName} · {selectedQuote?.title || getLifeCategoryLabel(resolveQuotePlanCategory(selectedQuote, lifeCase.planCategory))}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Sum Assured:</span>
                <span className="font-mono font-bold text-foreground">₹{Number(selectedQuote?.sumInsured || lifeCase.sumAssured || 0).toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Paid Premium:</span>
                <span className="font-mono font-bold text-emerald-600">₹{Number(selectedQuote?.totalPremium || 0).toLocaleString('en-IN')}</span>
              </div>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FieldLabel label="Effective Start Date" required>
                  <input
                    className={inputCls}
                    type="date"
                    value={issuePolicyForm.effectiveDate}
                    onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, effectiveDate: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Actual Policy Number Override" hint="Auto-generated sequential if blank">
                  <input
                    className={inputCls}
                    placeholder="e.g. LIC-TRM-2026-000123"
                    value={issuePolicyForm.actualPolicyNumber}
                    onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, actualPolicyNumber: e.target.value })}
                  />
                </FieldLabel>
              </div>

              {/* Nominee Details Section */}
              <div className="p-4 rounded-xl border border-border bg-muted/10 space-y-3">
                <div className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <Award className="h-3.5 w-3.5 text-primary" />
                  <span>Beneficiary / Nominee Designation</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FieldLabel label="Nominee Full Legal Name" required>
                    <input
                      className={inputCls}
                      required
                      value={issuePolicyForm.nomineeName}
                      onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, nomineeName: e.target.value })}
                      placeholder="e.g. Priya Sharma"
                    />
                  </FieldLabel>

                  <FieldLabel label="Nominee Relationship" required>
                    <select
                      className={inputCls}
                      value={issuePolicyForm.nomineeRelation}
                      onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, nomineeRelation: e.target.value })}
                    >
                      {NOMINEE_RELATIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>

                  <div className="sm:col-span-2">
                    <FieldLabel label="Nominee Date of Birth" hint="Under-18 nominees require an adult Appointee">
                      <input
                        className={inputCls}
                        type="date"
                        value={issuePolicyForm.nomineeDob}
                        onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, nomineeDob: e.target.value })}
                      />
                    </FieldLabel>
                  </div>
                </div>

                {isMinor(issuePolicyForm.nomineeDob) && (
                  <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/5 space-y-3">
                    <div className="text-[11px] font-bold text-amber-600 flex items-center gap-1.5">
                      <AlertCircle className="h-3.5 w-3.5" />
                      <span>Minor Nominee (&lt; 18) - Adult Appointee Details Required</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <FieldLabel label="Appointee Legal Name" required>
                        <input
                          className={inputCls}
                          required
                          value={issuePolicyForm.appointeeName}
                          onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, appointeeName: e.target.value })}
                          placeholder="e.g. Ramesh Sharma"
                        />
                      </FieldLabel>

                      <FieldLabel label="Appointee Relationship" required>
                        <select
                          className={inputCls}
                          value={issuePolicyForm.appointeeRelation}
                          onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, appointeeRelation: e.target.value })}
                        >
                          {APPOINTEE_RELATIONS.map((ar) => (
                            <option key={ar.value} value={ar.value}>
                              {ar.label}
                            </option>
                          ))}
                        </select>
                      </FieldLabel>

                      <FieldLabel label="Appointee Date of Birth">
                        <input
                          className={inputCls}
                          type="date"
                          value={issuePolicyForm.appointeeDob}
                          onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, appointeeDob: e.target.value })}
                        />
                      </FieldLabel>
                    </div>
                  </div>
                )}
              </div>

              {/* Structured Address */}
              <div className="p-3 rounded-xl border border-border bg-muted/10 space-y-2">
                <div className="text-xs font-bold text-foreground">Delivery Address</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <input
                    className={inputCls}
                    placeholder="Address Line 1"
                    value={issuePolicyForm.addressLine1}
                    onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, addressLine1: e.target.value })}
                  />
                  <input
                    className={inputCls}
                    placeholder="Address Line 2 (Optional)"
                    value={issuePolicyForm.addressLine2}
                    onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, addressLine2: e.target.value })}
                  />
                  <input
                    className={inputCls}
                    placeholder="City"
                    value={issuePolicyForm.city}
                    onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, city: e.target.value })}
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      className={inputCls}
                      placeholder="State"
                      value={issuePolicyForm.state}
                      onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, state: e.target.value })}
                    />
                    <div className="relative">
                      <input
                        className={inputCls}
                        placeholder="Pincode (6 digits)"
                        maxLength={6}
                        value={issuePolicyForm.pincode}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setIssuePolicyForm({ ...issuePolicyForm, pincode: val });
                          lookupIssuePolicyPincode(val);
                        }}
                      />
                      {isIssuePolicyPincodeLoading && (
                        <div className="absolute right-2.5 top-2.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
                {issuePolicyPincodeInfoMessage && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 mt-1 leading-tight">
                    {issuePolicyPincodeInfoMessage}
                  </p>
                )}
                {isIssuePolicyKarnataka && (
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-1 leading-tight font-medium">
                    ✓ Karnataka PIN code detected. City & State auto-populated.
                  </p>
                )}
              </div>

              {/* Policy Schedule Document (PDF) Upload */}
              <div className="p-3 rounded-xl border border-border bg-card space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileText className={`h-4 w-4 ${issuePolicyFile ? 'text-emerald-600' : 'text-primary'}`} />
                    <span className="text-xs font-bold text-foreground">
                      Official Policy Schedule Document (PDF)
                    </span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-primary/10 text-primary border border-primary/20">
                    Policy Issuance
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Attach official signed policy schedule PDF document for customer records.
                </p>
                <label className={`flex items-center justify-between gap-3 px-3 py-2.5 border-2 border-dashed rounded-xl cursor-pointer transition ${issuePolicyFile ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-border/80 hover:border-primary/80 bg-muted/20'
                  }`}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    {issuePolicyFile ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    ) : (
                      <Upload className="h-5 w-5 shrink-0 text-muted-foreground" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold truncate text-foreground">
                        {issuePolicyFile ? issuePolicyFile.name : 'Upload Policy Schedule (PDF / Image)'}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {issuePolicyFile ? `${(issuePolicyFile.size / 1024).toFixed(1)} KB • Attached` : 'PDF format or scanned copy'}
                      </div>
                    </div>
                  </div>
                  {issuePolicyFile ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setIssuePolicyFile(null);
                      }}
                      className="p-1 rounded text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10 transition"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  ) : (
                    <span className="px-2.5 py-1 rounded-md text-[10px] font-bold bg-primary text-primary-foreground shrink-0 shadow-xs">
                      Browse File
                    </span>
                  )}
                  <input
                    type="file"
                    accept="application/pdf,image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0] || null;
                      if (file) {
                        setIssuePolicyFile(file);
                      }
                    }}
                  />
                </label>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={() => setIsIssuePolicyModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => handleIssuePolicy()}
                disabled={isIssuingPolicy || !issuePolicyForm.nomineeName.trim()}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition disabled:opacity-50 flex items-center gap-1.5"
              >
                {isIssuingPolicy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                <span>Confirm & Issue Policy</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: REJECT DOCUMENT (UNDERWRITER)                                      */}
      {/* ========================================================================= */}
      {isRejectDocModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl border shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-sm font-bold text-foreground">Reject Proposal Document</h3>
              <button onClick={() => setIsRejectDocModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <FieldLabel label="Mandatory Rejection Reason" required hint="Provide clear instructions to the agent/client">
                <textarea
                  className={`${inputCls} min-h-[80px]`}
                  placeholder="e.g. Unclear / blurry scan of PAN card; upload fresh color copy with visible signature."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                />
              </FieldLabel>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={() => setIsRejectDocModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!rejectionReason.trim() || verifyDocMutation.isPending}
                onClick={() => {
                  if (targetDocId) {
                    verifyDocMutation.mutate({
                      docId: targetDocId,
                      payload: {
                        verificationStatus: 'REJECTED',
                        rejectionReason: rejectionReason.trim(),
                      },
                    });
                    setIsRejectDocModalOpen(false);
                    setRejectionReason('');
                  }
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: UPLOAD PROPOSAL DOCUMENT                                           */}
      {/* ========================================================================= */}
      {isUploadDocModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-md rounded-2xl border shadow-xl p-5 space-y-4">
            <div className="flex items-center justify-between border-b pb-3">
              <h3 className="text-sm font-bold text-foreground">Upload Proposal Document</h3>
              <button onClick={() => setIsUploadDocModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <FieldLabel label="Select Document Type" required>
                <select
                  className={inputCls}
                  value={selectedUploadDocType}
                  onChange={(e) => setSelectedUploadDocType(e.target.value)}
                >
                  {LIFE_DOCUMENT_TYPES.map((dt) => (
                    <option key={dt.value} value={dt.value}>
                      {dt.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>

              <FieldLabel label="Select File (.pdf, .png, .jpg)" required>
                <input
                  type="file"
                  className={inputCls}
                  accept=".pdf,.png,.jpg,.jpeg"
                  disabled={isUploadingDoc}
                  onChange={(e) => handleFileUpload(e, selectedUploadDocType)}
                />
              </FieldLabel>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t">
              <button
                type="button"
                onClick={() => setIsUploadDocModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

