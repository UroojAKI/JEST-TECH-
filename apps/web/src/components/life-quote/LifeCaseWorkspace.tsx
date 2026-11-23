'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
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
} from 'lucide-react';
import { lifeQuotationRepository } from '../../repositories/life-quotation.repository';
import {
  FREE_LOOK_PERIODS,
  PLAN_CATEGORIES,
  POLICY_FORMS,
  POLICY_TYPES,
  PREMIUM_PAYMENT_TYPES,
  PREMIUM_FREQUENCIES,
  STANDARD_RIDERS,
  NOMINEE_RELATIONS,
  APPOINTEE_RELATIONS,
  isMinor,
  calculateBmi,
  labelOf,
} from './lifeFormConfig';
import { FieldLabel, inputCls } from './LifeFields';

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

  // Active Tab
  const [activeTab, setActiveTab] = useState<'QUOTES' | 'DOCUMENTS' | 'PAYMENT_ISSUANCE' | 'DETAILS'>('QUOTES');

  // Modals
  const [isAddQuoteModalOpen, setIsAddQuoteModalOpen] = useState(false);
  const [isRecordPaymentModalOpen, setIsRecordPaymentModalOpen] = useState(false);
  const [isRejectDocModalOpen, setIsRejectDocModalOpen] = useState(false);
  const [isUploadDocModalOpen, setIsUploadDocModalOpen] = useState(false);
  const [isIssuePolicyModalOpen, setIsIssuePolicyModalOpen] = useState(false);
  const [selectedUploadDocType, setSelectedUploadDocType] = useState('PROPOSER_PAN');
  const [targetDocId, setTargetDocId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [isUploadingDoc, setIsUploadingDoc] = useState(false);
  const [isIssuingPolicy, setIsIssuingPolicy] = useState(false);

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

  // New Quote Form State (Clean placeholders without hardcoded defaults)
  const [newQuote, setNewQuote] = useState({
    insurerName: '',
    productCode: '',
    planNameAndUin: '',
    sumInsured: '' as number | '',
    basePremium: '' as number | '',
    topUpPremium: '' as number | '',
    discountAmount: '' as number | '',
    policyTermYears: '' as number | '',
    premiumPayingTermYears: '' as number | '',
    lifePolicyType: 'INDIVIDUAL_PURE_RISK',
    premiumPaymentType: 'REGULAR_PAY',
    premiumFrequency: 'ANNUAL',
    riskCommencementDate: new Date().toISOString().slice(0, 10),
    freeLookPeriodDays: 15,
    brokeragePercent: '' as number | '',
    riders: [] as Array<{
      riderType: string;
      sumAssured: number | '';
      termYears?: number | '';
      pptYears?: number | '';
      premium: number | '';
      description?: string;
    }>,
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
  React.useEffect(() => {
    if (selectedQuote) {
      setPaymentData((prev) => ({
        ...prev,
        amount: Number(selectedQuote.totalPremium || 0),
      }));
    }
  }, [selectedQuote]);

  // Quote Live Calculation
  const quoteCalculation = useMemo(() => {
    const isSinglePay = newQuote.premiumPaymentType === 'SINGLE_PAY';
    const base = Number(newQuote.basePremium || 0);
    const topUp = isSinglePay ? Number(newQuote.topUpPremium || 0) : 0;
    const effectiveGrossBase = base + topUp;
    const disc = Number(newQuote.discountAmount || 0);
    const netBase = Math.max(0, effectiveGrossBase - disc);
    const riderSum = newQuote.riders.reduce((s, r) => s + Number(r.premium || 0), 0);
    const subtotal = netBase + riderSum;

    // GST rate: 1.8% for Single Premium Annuity purchase price, 18.0% for risk
    const isSingleAnnuity =
      (lifeCase?.planCategory === 'ANNUITY_PENSION' || lifeCase?.planCategory === 'ANNUITY') &&
      isSinglePay;
    const gstRate = isSingleAnnuity ? 0.018 : 0.18;
    const gstAmount = Math.round(subtotal * gstRate * 100) / 100;
    const total = subtotal + gstAmount;

    const bPercent = Number(newQuote.brokeragePercent || 0);
    const brokerageAmount = Math.round((((effectiveGrossBase + riderSum) * bPercent) / 100) * 100) / 100;

    return {
      isSinglePay,
      effectiveGrossBase,
      netBase,
      riderSum,
      subtotal,
      gstRatePercent: (gstRate * 100).toFixed(1),
      gstAmount,
      total,
      bPercent,
      brokerageAmount,
    };
  }, [newQuote, lifeCase]);

  // Mutation: Add Quote
  const addQuoteMutation = useMutation({
    mutationFn: (payload: any) => lifeQuotationRepository.addQuote(caseId, payload),
    onSuccess: () => {
      toast.success('Quotation added successfully!');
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
    onSuccess: (updated) => {
      toast.success('Quotation selected as winning quote!');
      refetchCase();
      queryClient.invalidateQueries({ queryKey: ['life-case', caseId] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || err?.message || 'Failed to select quotation');
    },
  });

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

      const res = await lifeQuotationRepository.issuePolicy({
        quotationId: selectedQuote.id,
        issueSource: 'DIRECT_ISSUANCE',
        effectiveDate: form.effectiveDate ? new Date(form.effectiveDate).toISOString() : new Date().toISOString(),
        actualPolicyNumber: form.actualPolicyNumber?.trim() || undefined,
        structuredAddress,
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
                className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                  lifeCase.status === 'CONVERTED'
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
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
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
              onClick={() => setIsAddQuoteModalOpen(true)}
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
              className={`px-4 py-2.5 border-b-2 text-xs font-bold transition flex items-center gap-2 ${
                activeTab === tab.key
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
          {/* Selected Quote Banner */}
          {selectedQuote ? (
            <div className="p-5 rounded-2xl border-2 border-emerald-500/40 bg-emerald-500/5 shadow-xs flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center shrink-0 mt-0.5">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-600 text-white">
                      Selected Winning Quotation
                    </span>
                    <span className="font-mono text-xs font-bold text-foreground">{selectedQuote.quotationCode}</span>
                  </div>
                  <h3 className="text-lg font-black text-foreground mt-1">{selectedQuote.insurerName}</h3>
                  <p className="text-xs text-muted-foreground">
                    Sum Assured: ₹{Number(selectedQuote.sumInsured || 0).toLocaleString('en-IN')} • Tenure:{' '}
                    {selectedQuote.policyTenure} Years • PPT: {selectedQuote.premiumPayingTermYears || selectedQuote.policyTenure} Years
                  </p>
                </div>
              </div>

              <div className="text-right">
                <div className="text-[10px] font-black uppercase tracking-wider text-muted-foreground">Total Premium (incl. GST)</div>
                <div className="text-2xl font-black text-emerald-600">
                  ₹{Number(selectedQuote.totalPremium || 0).toLocaleString('en-IN')}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  Base: ₹{Number(selectedQuote.netPremium || selectedQuote.basePremium || 0).toLocaleString('en-IN')} + GST: ₹
                  {Number(selectedQuote.gstAmount || 0).toLocaleString('en-IN')}
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 rounded-xl border border-dashed border-border bg-card/60 text-center space-y-1">
              <span className="text-xs font-bold text-foreground">No quotation selected yet</span>
              <p className="text-[11px] text-muted-foreground">
                Compare insurer quotes below and select the winning quote to proceed to document clearance and policy issuance.
              </p>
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
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {lifeCase.quotations.map((quote: any) => {
                const isSelected = quote.id === lifeCase.selectedQuoteId;
                const isAccepted = quote.status === 'ACCEPTED';
                return (
                  <div
                    key={quote.id}
                    className={`p-5 rounded-2xl border bg-card transition-all flex flex-col justify-between shadow-xs ${
                      isSelected
                        ? 'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-500/[0.02]'
                        : 'border-border hover:border-primary/50'
                    }`}
                  >
                    <div>
                      {/* Quote Card Header */}
                      <div className="flex items-start justify-between gap-2 border-b border-border pb-3">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <Building2 className="h-3.5 w-3.5 text-primary" />
                            <span className="font-black text-sm text-foreground">{quote.insurerName}</span>
                          </div>
                          <span className="font-mono text-[10px] text-muted-foreground">{quote.quotationCode}</span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${
                            isSelected
                              ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                              : 'bg-muted text-muted-foreground'
                          }`}
                        >
                          {isSelected ? 'SELECTED' : quote.status}
                        </span>
                      </div>

                      {/* Pricing Breakdown */}
                      <div className="py-4 space-y-2 border-b border-border">
                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">Sum Assured</span>
                          <span className="font-bold text-foreground">
                            ₹{Number(quote.sumInsured || 0).toLocaleString('en-IN')}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">Policy Term / PPT</span>
                          <span className="font-bold text-foreground">
                            {quote.policyTenure}y / {quote.premiumPayingTermYears || quote.policyTenure}y
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">Net Base Premium</span>
                          <span className="font-mono font-semibold">
                            ₹{Number(quote.netPremium || quote.basePremium || 0).toLocaleString('en-IN')}
                          </span>
                        </div>

                        {quote.lifeRiders && quote.lifeRiders.length > 0 && (
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-muted-foreground">Riders ({quote.lifeRiders.length})</span>
                            <span className="font-mono font-semibold">
                              +₹
                              {quote.lifeRiders
                                .reduce((s: number, r: any) => s + Number(r.premium || 0), 0)
                                .toLocaleString('en-IN')}
                            </span>
                          </div>
                        )}

                        <div className="flex items-center justify-between text-xs">
                          <span className="text-muted-foreground">GST</span>
                          <span className="font-mono font-semibold">
                            ₹{Number(quote.gstAmount || 0).toLocaleString('en-IN')}
                          </span>
                        </div>

                        <div className="flex items-center justify-between text-sm pt-2 border-t border-border">
                          <span className="font-black text-foreground">Total Premium</span>
                          <span className="font-mono font-black text-base text-primary">
                            ₹{Number(quote.totalPremium || 0).toLocaleString('en-IN')}
                          </span>
                        </div>
                      </div>

                      {/* Line-item Riders pill list */}
                      {quote.lifeRiders && quote.lifeRiders.length > 0 && (
                        <div className="py-3">
                          <span className="text-[10px] font-black uppercase tracking-wider text-muted-foreground">
                            Included Riders
                          </span>
                          <div className="flex flex-wrap gap-1 mt-1.5">
                            {quote.lifeRiders.map((r: any, idx: number) => (
                              <span
                                key={idx}
                                className="px-2 py-0.5 rounded text-[10px] font-semibold bg-primary/5 text-primary border border-primary/10"
                              >
                                {r.riderType.replace(/_/g, ' ')} (₹{Number(r.premium).toLocaleString('en-IN')})
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Card Actions */}
                    <div className="pt-4 mt-auto">
                      {isSelected ? (
                        <div className="w-full py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 text-xs font-black text-center flex items-center justify-center gap-1.5">
                          <CheckCircle2 className="h-4 w-4" />
                          <span>Winning Quote Selected</span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => selectQuoteMutation.mutate(quote.id)}
                          disabled={selectQuoteMutation.isPending || lifeCase.status === 'CONVERTED'}
                          className="w-full py-2 rounded-xl border border-primary text-primary hover:bg-primary hover:text-primary-foreground text-xs font-bold transition shadow-2xs disabled:opacity-50"
                        >
                          {selectQuoteMutation.isPending ? 'Selecting...' : 'Select as Winning Quote'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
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
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${
                      checklist?.complianceStatus === 'VERIFIED'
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
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                          doc.verificationStatus === 'VERIFIED'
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
                  className={`px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    selectedQuote?.motorPaymentRecord?.status === 'PAID'
                      ? 'bg-emerald-500/10 text-emerald-600 border border-emerald-500/20'
                      : 'bg-amber-500/10 text-amber-600 border border-amber-500/20'
                  }`}
                >
                  {selectedQuote?.motorPaymentRecord?.status || 'AWAITING PAYMENT'}
                </span>
              </div>

              {selectedQuote ? (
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

                  {selectedQuote.motorPaymentRecord?.status !== 'PAID' && (
                    <div className="pt-2">
                      <button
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

                {/* Gate 2: Document Verification */}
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
      )}

      {/* ========================================================================= */}
      {/* MODAL: ADD INSURER QUOTATION (FORMS i, ii, iii COMPLIANT)                 */}
      {/* ========================================================================= */}
      {isAddQuoteModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-2xl rounded-2xl border shadow-xl overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between p-5 border-b border-border">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <h2 className="text-base font-bold text-foreground">Add Insurer Quotation</h2>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-primary/10 text-primary border border-primary/20">
                    {newQuote.premiumPaymentType === 'SINGLE_PAY'
                      ? 'Form (ii): Single Premium'
                      : 'Form (i): Regular / Limited Pay'}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">Attach a pricing option to proposal {lifeCase.caseCode}</p>
              </div>
              <button onClick={() => setIsAddQuoteModalOpen(false)} className="p-1 rounded-md hover:bg-muted">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <FieldLabel label="Insurer Name" required>
                  <input
                    className={inputCls}
                    placeholder="e.g. HDFC Life Insurance Co."
                    value={newQuote.insurerName}
                    onChange={(e) => setNewQuote({ ...newQuote, insurerName: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Plan Name & IRDAI UIN">
                  <input
                    className={inputCls}
                    placeholder="e.g. Click 2 Protect Super (UIN: 101N145V01)"
                    value={newQuote.planNameAndUin}
                    onChange={(e) => setNewQuote({ ...newQuote, planNameAndUin: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Product Plan Code">
                  <input
                    className={inputCls}
                    placeholder="e.g. C2P_SUPER_01"
                    value={newQuote.productCode}
                    onChange={(e) => setNewQuote({ ...newQuote, productCode: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Policy Structure" required>
                  <select
                    className={inputCls}
                    value={newQuote.lifePolicyType}
                    onChange={(e) => setNewQuote({ ...newQuote, lifePolicyType: e.target.value })}
                  >
                    {POLICY_TYPES.map((pt) => (
                      <option key={pt.value} value={pt.value}>
                        {pt.label}
                      </option>
                    ))}
                  </select>
                </FieldLabel>

                <FieldLabel label="Payment Type" required>
                  <select
                    className={inputCls}
                    value={newQuote.premiumPaymentType}
                    onChange={(e) => setNewQuote({ ...newQuote, premiumPaymentType: e.target.value })}
                  >
                    {PREMIUM_PAYMENT_TYPES.map((ppt) => (
                      <option key={ppt.value} value={ppt.value}>
                        {ppt.label}
                      </option>
                    ))}
                  </select>
                </FieldLabel>

                <FieldLabel label="Sum Assured (Death Benefit)" required>
                  <input
                    className={inputCls}
                    type="number"
                    step="500000"
                    min="0"
                    placeholder="e.g. 10000000"
                    value={newQuote.sumInsured !== undefined ? newQuote.sumInsured : ''}
                    onChange={(e) =>
                      setNewQuote({
                        ...newQuote,
                        sumInsured: e.target.value === '' ? '' : Number(e.target.value),
                      })
                    }
                  />
                </FieldLabel>

                {/* Conditional: Form (ii) Single Premium vs Form (i) Regular/Limited Pay */}
                {newQuote.premiumPaymentType === 'SINGLE_PAY' ? (
                  <>
                    <FieldLabel label="Single Premium Amount (₹)" required hint="One-time upfront purchase premium">
                      <input
                        className={inputCls}
                        type="number"
                        step="10000"
                        min="0"
                        placeholder="e.g. 5000000"
                        value={newQuote.basePremium !== undefined ? newQuote.basePremium : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            basePremium: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>

                    <FieldLabel label="Top-up Premium (₹)" hint="Optional lump-sum top up">
                      <input
                        className={inputCls}
                        type="number"
                        step="10000"
                        min="0"
                        placeholder="e.g. 100000"
                        value={newQuote.topUpPremium !== undefined ? newQuote.topUpPremium : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            topUpPremium: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>

                    <FieldLabel label="Policy Term (Years)" required>
                      <input
                        className={inputCls}
                        type="number"
                        min="1"
                        placeholder="e.g. 10"
                        value={newQuote.policyTermYears !== undefined ? newQuote.policyTermYears : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            policyTermYears: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>
                  </>
                ) : (
                  <>
                    <FieldLabel label="Base Premium (per installment before GST)" required>
                      <input
                        className={inputCls}
                        type="number"
                        step="1000"
                        min="0"
                        placeholder="e.g. 25000"
                        value={newQuote.basePremium !== undefined ? newQuote.basePremium : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            basePremium: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>

                    <FieldLabel label="Installment Frequency" required>
                      <select
                        className={inputCls}
                        value={newQuote.premiumFrequency}
                        onChange={(e) => setNewQuote({ ...newQuote, premiumFrequency: e.target.value })}
                      >
                        {PREMIUM_FREQUENCIES.map((pf) => (
                          <option key={pf.value} value={pf.value}>
                            {pf.label}
                          </option>
                        ))}
                      </select>
                    </FieldLabel>

                    <FieldLabel label="Policy Term (Years)" required>
                      <input
                        className={inputCls}
                        type="number"
                        min="1"
                        placeholder="e.g. 30"
                        value={newQuote.policyTermYears !== undefined ? newQuote.policyTermYears : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            policyTermYears: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>

                    <FieldLabel label="Premium Paying Term (PPT in Years)" required>
                      <input
                        className={inputCls}
                        type="number"
                        min="1"
                        placeholder="e.g. 10"
                        value={newQuote.premiumPayingTermYears !== undefined ? newQuote.premiumPayingTermYears : ''}
                        onChange={(e) =>
                          setNewQuote({
                            ...newQuote,
                            premiumPayingTermYears: e.target.value === '' ? '' : Number(e.target.value),
                          })
                        }
                      />
                    </FieldLabel>
                  </>
                )}

                <FieldLabel label="Customer Discount (INR)" hint="Subtracted from customer payable">
                  <input
                    className={inputCls}
                    type="number"
                    min="0"
                    placeholder="e.g. 0"
                    value={newQuote.discountAmount !== undefined ? newQuote.discountAmount : ''}
                    onChange={(e) =>
                      setNewQuote({
                        ...newQuote,
                        discountAmount: e.target.value === '' ? '' : Number(e.target.value),
                      })
                    }
                  />
                </FieldLabel>

                <FieldLabel label="Agency Brokerage Rate (%)" hint="Commission earned from insurer (Never deducted from customer)">
                  <input
                    className={inputCls}
                    type="number"
                    step="0.5"
                    min="0"
                    max="100"
                    placeholder="e.g. 25.0"
                    value={newQuote.brokeragePercent !== undefined ? newQuote.brokeragePercent : ''}
                    onChange={(e) =>
                      setNewQuote({
                        ...newQuote,
                        brokeragePercent: e.target.value === '' ? '' : Number(e.target.value),
                      })
                    }
                  />
                </FieldLabel>

                <FieldLabel label="Risk Commencement Date" hint="Policy start date">
                  <input
                    className={inputCls}
                    type="date"
                    value={newQuote.riskCommencementDate}
                    onChange={(e) => setNewQuote({ ...newQuote, riskCommencementDate: e.target.value })}
                  />
                </FieldLabel>

                <FieldLabel label="Free-Look Period" hint="Statutory free-look cancellation window">
                  <select
                    className={inputCls}
                    value={newQuote.freeLookPeriodDays}
                    onChange={(e) => setNewQuote({ ...newQuote, freeLookPeriodDays: Number(e.target.value) })}
                  >
                    <option value={15}>15 Days (Physical Policy Contract)</option>
                    <option value={30}>30 Days (Distance Marketing / Electronic Policy)</option>
                  </select>
                </FieldLabel>
              </div>

              {/* Form (iii): Line-item Riders Section */}
              <div className="pt-3 border-t border-border">
                <div className="flex items-center justify-between mb-2">
                  <div>
                    <span className="text-xs font-bold text-foreground">Form (iii): Riders & Add-on Covers</span>
                    <p className="text-[10px] text-muted-foreground">Optional supplementary risk benefits (18% GST auto-applied)</p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setNewQuote({
                        ...newQuote,
                        riders: [
                          ...newQuote.riders,
                          {
                            riderType: 'CRITICAL_ILLNESS',
                            sumAssured: '' as number | '',
                            premium: '' as number | '',
                          },
                        ],
                      })
                    }
                    className="px-2.5 py-1 rounded-lg border border-border text-[11px] font-bold hover:bg-muted flex items-center gap-1"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add Rider</span>
                  </button>
                </div>

                {newQuote.riders.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground italic py-1">No riders added to this quotation.</p>
                ) : (
                  newQuote.riders.map((r, rIdx) => (
                    <div key={rIdx} className="grid grid-cols-4 gap-2 p-2.5 rounded-xl border border-border bg-muted/20 mb-2 items-center">
                      <select
                        className={`${inputCls} text-[11px]`}
                        value={r.riderType}
                        onChange={(e) => {
                          const updated = [...newQuote.riders];
                          updated[rIdx].riderType = e.target.value;
                          setNewQuote({ ...newQuote, riders: updated });
                        }}
                      >
                        {STANDARD_RIDERS.map((sr) => (
                          <option key={sr.value} value={sr.value}>
                            {sr.label}
                          </option>
                        ))}
                      </select>

                      <input
                        className={`${inputCls} text-[11px]`}
                        type="number"
                        step="100000"
                        min="0"
                        placeholder="Rider Sum Assured (e.g. 2500000)"
                        value={r.sumAssured !== undefined ? r.sumAssured : ''}
                        onChange={(e) => {
                          const updated = [...newQuote.riders];
                          updated[rIdx].sumAssured = e.target.value === '' ? '' : Number(e.target.value);
                          setNewQuote({ ...newQuote, riders: updated });
                        }}
                      />

                      <input
                        className={`${inputCls} text-[11px]`}
                        type="number"
                        step="500"
                        min="0"
                        placeholder="Rider Premium (e.g. 2500)"
                        value={r.premium !== undefined ? r.premium : ''}
                        onChange={(e) => {
                          const updated = [...newQuote.riders];
                          updated[rIdx].premium = e.target.value === '' ? '' : Number(e.target.value);
                          setNewQuote({ ...newQuote, riders: updated });
                        }}
                      />

                      <button
                        type="button"
                        onClick={() => {
                          const updated = newQuote.riders.filter((_, idx) => idx !== rIdx);
                          setNewQuote({ ...newQuote, riders: updated });
                        }}
                        className="p-1.5 text-rose-500 hover:bg-rose-500/10 rounded-lg justify-self-center"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Authoritative Financial Calculation Preview Box */}
              <div className="p-4 rounded-xl border border-primary/30 bg-primary/5 space-y-1.5">
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">Gross Base Premium</span>
                  <span className="font-mono">₹{quoteCalculation.effectiveGrossBase.toLocaleString('en-IN')}</span>
                </div>
                {Number(newQuote.discountAmount || 0) > 0 && (
                  <div className="flex justify-between text-xs text-emerald-600">
                    <span>Customer Discount</span>
                    <span className="font-mono">-₹{Number(newQuote.discountAmount).toLocaleString('en-IN')}</span>
                  </div>
                )}
                {quoteCalculation.riderSum > 0 && (
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Total Riders Premium</span>
                    <span className="font-mono">+₹{quoteCalculation.riderSum.toLocaleString('en-IN')}</span>
                  </div>
                )}
                <div className="flex justify-between text-xs">
                  <span className="text-muted-foreground">GST ({quoteCalculation.gstRatePercent}%)</span>
                  <span className="font-mono">₹{quoteCalculation.gstAmount.toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between text-sm font-black text-foreground pt-1.5 border-t border-primary/20">
                  <span>Authoritative Customer Payable</span>
                  <span className="font-mono text-primary text-base">₹{quoteCalculation.total.toLocaleString('en-IN')}</span>
                </div>
                {quoteCalculation.brokerageAmount > 0 && (
                  <div className="flex justify-between text-[11px] text-muted-foreground pt-1 border-t border-dashed border-border">
                    <span>Agency Brokerage Revenue ({quoteCalculation.bPercent}%)</span>
                    <span className="font-mono font-bold text-foreground">₹{quoteCalculation.brokerageAmount.toLocaleString('en-IN')}</span>
                  </div>
                )}
                <p className="text-[10px] text-muted-foreground italic pt-1">
                  * Brokerage is paid by the insurer directly to JestPolizy and is never deducted from the customer payable premium.
                </p>
              </div>
            </div>

            <div className="p-4 border-t border-border flex items-center justify-end gap-3 bg-muted/10">
              <button
                type="button"
                onClick={() => setIsAddQuoteModalOpen(false)}
                className="px-4 py-2 rounded-xl border text-xs font-bold hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (!newQuote.insurerName.trim()) {
                    toast.error('Insurer Name is required.');
                    return;
                  }
                  if (!newQuote.sumInsured || Number(newQuote.sumInsured) <= 0) {
                    toast.error('Sum Assured is required.');
                    return;
                  }
                  if (!newQuote.basePremium || Number(newQuote.basePremium) <= 0) {
                    toast.error(
                      newQuote.premiumPaymentType === 'SINGLE_PAY'
                        ? 'Single Premium Amount is required.'
                        : 'Base Premium is required.',
                    );
                    return;
                  }

                  const payload = {
                    insurerName: newQuote.insurerName.trim(),
                    productCode: newQuote.productCode.trim() || undefined,
                    sumInsured: Number(newQuote.sumInsured),
                    basePremium: Number(newQuote.basePremium),
                    discountAmount: newQuote.discountAmount !== '' ? Number(newQuote.discountAmount) : 0,
                    policyTermYears: newQuote.policyTermYears !== '' ? Number(newQuote.policyTermYears) : 10,
                    premiumPayingTermYears:
                      newQuote.premiumPaymentType === 'SINGLE_PAY'
                        ? 1
                        : newQuote.premiumPayingTermYears !== ''
                          ? Number(newQuote.premiumPayingTermYears)
                          : 10,
                    lifePolicyType: newQuote.lifePolicyType,
                    premiumPaymentType: newQuote.premiumPaymentType,
                    premiumFrequency:
                      newQuote.premiumPaymentType === 'SINGLE_PAY' ? 'ANNUAL' : newQuote.premiumFrequency,
                    brokeragePercent: newQuote.brokeragePercent !== '' ? Number(newQuote.brokeragePercent) : 0,
                    riders: newQuote.riders
                      .filter((r) => r.premium !== '' && Number(r.premium) > 0)
                      .map((r) => ({
                        riderType: r.riderType,
                        riderName: labelOf(STANDARD_RIDERS, r.riderType),
                        sumAssured: Number(r.sumAssured || 0),
                        basePremium: Number(r.premium || 0),
                        termYears: r.termYears ? Number(r.termYears) : undefined,
                        pptYears: r.pptYears ? Number(r.pptYears) : undefined,
                      })),
                    metadata: {
                      planNameAndUin: newQuote.planNameAndUin.trim() || undefined,
                      riskCommencementDate: newQuote.riskCommencementDate,
                      freeLookPeriodDays: newQuote.freeLookPeriodDays,
                      topUpPremium:
                        newQuote.premiumPaymentType === 'SINGLE_PAY' && newQuote.topUpPremium !== ''
                          ? Number(newQuote.topUpPremium)
                          : 0,
                    },
                  };

                  addQuoteMutation.mutate(payload);
                }}
                disabled={addQuoteMutation.isPending}
                className="px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:opacity-95 disabled:opacity-50"
              >
                {addQuoteMutation.isPending ? 'Attaching...' : 'Add Quotation'}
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
                <span className="font-semibold text-foreground">{selectedQuote?.insurerName} · {selectedQuote?.title || lifeCase.planCategory}</span>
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
                    <input
                      className={inputCls}
                      placeholder="Pincode"
                      value={issuePolicyForm.pincode}
                      onChange={(e) => setIssuePolicyForm({ ...issuePolicyForm, pincode: e.target.value })}
                    />
                  </div>
                </div>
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

