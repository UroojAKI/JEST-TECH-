'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { apiClient, showApiErrorToast } from '../../lib/api-client';
import { toast } from 'sonner';
import { Car, Plus, Search, RefreshCw, FileSpreadsheet, Award, AlertTriangle, History, ArrowLeft, CheckCircle2, HeartPulse, Shield, Landmark, Loader2, Send } from 'lucide-react';

import { MotorQuoteWizard } from '../leads/motor-quote/MotorQuoteWizard';
import { loadMotorRenewalWizardData } from '../leads/motor-quote/motorRenewalPrefill';
import { InspectionDialog } from '../leads/motor-quote/InspectionDialog';
import { MotorProposalWizard } from '../leads/motor-quote/MotorProposalWizard';
import { PolicyCompletionDialog } from '../leads/motor-quote/PolicyCompletionDialog';
import { QuotationCompletionView } from '../leads/motor-quote/QuotationCompletionView';
import { QuotationManagementDialog } from './QuotationManagementDialog';
import type { VehicleCategory, SavedMotorQuote } from '../leads/motor-quote/motorFormTypes';
import { MotorProductCards } from '../workspaces/sales/MotorProductCards';
import { AgentCodeBadge, matchesAgentSearch } from '../agents/AgentCodeBadge';
import { QuotationContactActions } from './QuotationContactActions';
import { useAuthStore } from '../../store/auth-store';
import { policiesRepository } from '../../repositories/policies.repository';
import {
  canUserSubmitToBackOffice,
  canQuotationRecordPayment,
  isQuotationPaymentPaid,
  isQuotationBackOfficeApproved,
  quotationsRepository,
} from '../../repositories/quotations.repository';

export function getMotorQuoteCustomerGroupKey(quote: SavedMotorQuote): string {
  const contactId = String(quote.contactId || quote.contact?.id || '').trim();
  if (contactId) return `CUSTOMER:${contactId}`;

  const rawMobile =
    quote.proposerDetails?.mobileNumber || quote.contact?.phone || '';
  const normalizedMobile = String(rawMobile).replace(/\D/g, '').slice(-10);
  if (normalizedMobile) return `MOBILE:${normalizedMobile}`;

  if (quote.leadId) return `LEAD:${quote.leadId}`;

  const customerName = String(quote.proposerDetails?.customerName || '')
    .trim()
    .toLowerCase();
  if (customerName) return `NAME:${customerName}`;

  const caseId = (quote as any).caseId;
  if (caseId) return `CASE:${caseId}`;

  return `QUOTE:${quote.id}`;
}

/**
 * Groups motor quotations into one section per customer so all quotes for the
 * same customer (e.g., an earlier quote and a renewal quote) appear together
 * for comparison and selection before sending to Back Office.
 */
export function groupMotorQuotesByCustomer(
  quotes: SavedMotorQuote[],
): Record<string, SavedMotorQuote[]> {
  return quotes.reduce((acc, quote) => {
    const key = getMotorQuoteCustomerGroupKey(quote);
    (acc[key] ||= []).push(quote);
    return acc;
  }, {} as Record<string, SavedMotorQuote[]>);
}

function isTerminalQuoteStatusValue(quote: SavedMotorQuote): boolean {
  return (
    ['ISSUED', 'CONVERTED_TO_POLICY', 'REJECTED', 'EXPIRED'].includes(
      String(quote.status || '').toUpperCase(),
    ) || String((quote as any).issuanceStatus || '').toUpperCase() === 'ISSUED'
  );
}

export function MotorQuotationsWorkspace() {
  const authUser = useAuthStore((s) => s.user);
  const userRoles = [
    ...(authUser?.roles || []),
    authUser?.role,
  ].filter(Boolean).map((r) => String(r).toUpperCase());
  const isBackOfficeOrAdmin = userRoles.some((r) =>
    ['ADMIN', 'SUPER_ADMIN', 'SYSTEM_ADMINISTRATOR', 'BACK_OFFICE', 'OPERATIONS', 'UNDERWRITER'].includes(r)
  );
  const canSubmitToBackOffice = canUserSubmitToBackOffice(userRoles);

  const searchParams = useSearchParams();
  const leadIdParam = searchParams?.get('leadId') || undefined;
  const contactIdParam = searchParams?.get('contactId') || undefined;
  const customerIdParam = searchParams?.get('customerId') || undefined;
  const typeParam = searchParams?.get('type') || undefined;
  const openQuoteParam = searchParams?.get('openQuote');
  const renewPolicyId = searchParams?.get('renewPolicyId') || undefined;
  const customerNameParam = searchParams?.get('customerName') || undefined;
  const customerPhoneParam = searchParams?.get('customerPhone') || searchParams?.get('mobile') || searchParams?.get('phone') || undefined;
  const customerEmailParam = searchParams?.get('customerEmail') || searchParams?.get('email') || undefined;
  const customerPanParam = searchParams?.get('customerPan') || searchParams?.get('pan') || undefined;
  const customerAddressParam = searchParams?.get('customerAddress') || searchParams?.get('address') || undefined;
  const vehicleIdParam = searchParams?.get('vehicleId') || undefined;
  const regNumberParam = searchParams?.get('regNumber') || undefined;
  const [leadFilterActive, setLeadFilterActive] = useState<boolean>(!!leadIdParam);

  const [activeTab, setActiveTab] = useState<'ACTIVE' | 'RENEWALS'>('ACTIVE');
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [initialCategory, setInitialCategory] = useState<VehicleCategory | null>(null);
  const [cloneQuoteData, setCloneQuoteData] = useState<{
    vehicleDetails?: any;
    proposerDetails?: any;
    previousPolicyDetails?: any;
    category?: VehicleCategory;
    policyType?: any;
    policyDetails?: any;
    caseId?: string;
    renewalOfPolicyId?: string;
  } | null>(null);
  const [inspectionQuoteId, setInspectionQuoteId] = useState<string | null>(null);
  const [proposalQuote, setProposalQuote] = useState<SavedMotorQuote | null>(null);
  const [completionQuote, setCompletionQuote] = useState<SavedMotorQuote | null>(null);
  const [completionEditQuote, setCompletionEditQuote] = useState<{ id: string; quotationCode?: string } | null>(null);
  const [managementQuoteId, setManagementQuoteId] = useState<string | null>(null);
  const [acceptanceQuoteId, setAcceptanceQuoteId] = useState<string | null>(null);
  const [acceptanceMethod, setAcceptanceMethod] = useState<'EMAIL' | 'SMS' | 'WHATSAPP' | 'PHYSICAL_SIGNATURE' | 'VERBAL_CALL_RECORDING' | 'PORTAL_CLICK'>('EMAIL');
  const [acceptanceReference, setAcceptanceReference] = useState('');
  const [acceptanceComments, setAcceptanceComments] = useState('');
  const [acceptanceSubmitting, setAcceptanceSubmitting] = useState(false);
  const [submittingQuoteId, setSubmittingQuoteId] = useState<string | null>(null);
  const [comparisonQuotes, setComparisonQuotes] = useState<SavedMotorQuote[] | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const hasHandledRenewRef = React.useRef<string | null>(null);

  // Authoritative single-consumption of renewPolicyId parameter
  useEffect(() => {
    if (!renewPolicyId || hasHandledRenewRef.current === renewPolicyId) return;
    hasHandledRenewRef.current = renewPolicyId;

    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('renewPolicyId');
      window.history.replaceState({}, '', url.pathname + (url.search ? url.search : ''));
    }

    (async () => {
      try {
        const wizardData = await loadMotorRenewalWizardData(renewPolicyId);
        if (wizardData) {
          setInitialCategory(wizardData.initialCategory);
          setCloneQuoteData(wizardData.cloneQuoteData);
          setIsWizardOpen(true);
          if (wizardData.warnings.length > 0) {
            wizardData.warnings.forEach((w: string) => toast.warning(w));
          }
          toast.success(`Renewal prefilled for Policy ${wizardData.policyNumber || renewPolicyId}`);
        }
      } catch (err: any) {
        toast.error(err.response?.data?.message || 'Failed to prefill renewal policy data');
      }
    })();
  }, [renewPolicyId]);

  // Fetch linked lead context if leadId is provided in URL
  const { data: linkedLead } = useQuery({
    queryKey: ['linked-lead-context', leadIdParam],
    queryFn: async () => {
      try {
        const res = await apiClient.get(`/leads/${leadIdParam}/context`);
        return res.data;
      } catch {
        return null;
      }
    },
    enabled: !!leadIdParam && leadIdParam !== 'new',
  });

  // Fetch linked contact directly if contactId is provided in URL
  const { data: linkedContact } = useQuery({
    queryKey: ['linked-contact-context', contactIdParam],
    queryFn: async () => {
      try {
        const res = await apiClient.get(`/contacts/${contactIdParam}`);
        return res.data;
      } catch {
        return null;
      }
    },
    enabled: !!contactIdParam,
  });

  // Fetch linked customer directly if customerId is provided in URL
  const { data: linkedCustomer } = useQuery({
    queryKey: ['linked-customer-context', customerIdParam],
    queryFn: async () => {
      try {
        const res = await apiClient.get(`/customers/${customerIdParam}`);
        return res.data;
      } catch {
        return null;
      }
    },
    enabled: !!customerIdParam,
  });

  const leadContact = useMemo(() => {
    if (linkedCustomer) {
      const c = linkedCustomer;
      const addr = [c.addressLine1, c.addressLine2, c.city, c.state, c.pincode].filter(Boolean).join(', ');
      return {
        name: `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.name || customerNameParam || '',
        phone: c.mobile || c.phone || customerPhoneParam || '',
        email: c.email || customerEmailParam || '',
        address: addr || customerAddressParam || '',
        pan: c.panNumber || c.pan || customerPanParam || '',
      };
    }
    if (linkedContact) {
      const c = linkedContact;
      return {
        name: `${c.firstName || ''} ${c.lastName || ''}`.trim() || c.name || customerNameParam || '',
        phone: c.phone || c.mobile || customerPhoneParam || '',
        email: c.email || customerEmailParam || '',
        address: c.address || customerAddressParam || '',
        pan: c.panNumber || c.pan || customerPanParam || '',
      };
    }
    if (linkedLead?.contact) {
      const c = linkedLead.contact;
      return {
        name: c.fullName || `${c.firstName || ''} ${c.lastName || ''}`.trim() || customerNameParam || '',
        phone: c.phone || customerPhoneParam || '',
        email: c.email || customerEmailParam || '',
        address: c.address || customerAddressParam || '',
        pan: c.panNumber || customerPanParam || '',
      };
    }
    if (customerNameParam || customerPhoneParam || customerEmailParam || customerPanParam || customerAddressParam) {
      return {
        name: customerNameParam || '',
        phone: customerPhoneParam || '',
        email: customerEmailParam || '',
        address: customerAddressParam || '',
        pan: customerPanParam || '',
      };
    }
    return undefined;
  }, [linkedCustomer, linkedContact, linkedLead, customerNameParam, customerPhoneParam, customerEmailParam, customerAddressParam, customerPanParam]);

  const initialVehicleDetails = useMemo(() => {
    if (regNumberParam) {
      return { registrationNumber: regNumberParam };
    }
    return undefined;
  }, [regNumberParam]);

  // Auto-launch wizard if requested via URL
  useEffect(() => {
    if (openQuoteParam === '1' && (leadIdParam || contactIdParam || customerIdParam || customerNameParam || customerPhoneParam)) {
      if (typeParam) {
        const typeMap: Record<string, VehicleCategory> = {
          private_car: 'PRIVATE_CAR',
          bike: 'BIKE',
          two_wheeler: 'BIKE',
          gcv: 'GCV',
        };
        if (typeMap[typeParam.toLowerCase()]) {
          setInitialCategory(typeMap[typeParam.toLowerCase()]);
        }
      }
      setIsWizardOpen(true);
    }
  }, [openQuoteParam, leadIdParam, contactIdParam, customerIdParam, customerNameParam, customerPhoneParam, typeParam]);

  const { data = { quotes: [], total: 0 }, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['motor-quotations-all', page, pageSize, searchQuery],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/quotations', {
          params: {
            productType: 'MOTOR',
            page,
            limit: pageSize,
            search: searchQuery.trim() || undefined,
          },
        });
        const list = res.data?.data || res.data?.items || res.data || [];
        const total = res.data?.meta?.total || res.data?.total || list.length;
        const quotes = (Array.isArray(list) ? list : []).map((item: any) => {
          const rawWfState = String(
            item.motorWorkflowState ||
              (typeof item.workflowState === 'string' ? item.workflowState : '') ||
              item.motorMetadata?.workflowStatus ||
              '',
          ).toUpperCase();
          const paymentStatus = String(item.motorPaymentRecord?.status || '').toUpperCase();
          const proposalStatus = String(item.proposalStatus || item.proposal?.status || '').toUpperCase();
          const normalizedStatus =
            item.status === 'CONVERTED_TO_POLICY' || item.issuanceStatus === 'ISSUED'
              ? 'ISSUED'
              : paymentStatus === 'PAID' || rawWfState === 'PAYMENT_DONE' || item.issuanceStatus === 'ISSUANCE_PENDING'
                ? 'PENDING_ISSUANCE'
                : paymentStatus === 'UNDER_PROCESS' || rawWfState === 'PAYMENT_UNDER_PROCESS'
                  ? 'PAYMENT_UNDER_PROCESS'
                  : rawWfState === 'PROPOSAL_APPROVED' || proposalStatus === 'APPROVED'
                    ? 'APPROVED'
                    : rawWfState === 'INSPECTION_REQUIRED'
                      ? 'PENDING_INSPECTION'
                      : item.status === 'APPROVED'
                        ? 'APPROVED'
                        : item.status === 'ACCEPTED'
                          ? 'ACCEPTED'
                          : item.status || item.motorMetadata?.workflowStatus || 'DRAFT';

          return {
            id: item.id,
            quotationCode: item.quotationCode,
            version: item.version || item.latestVersion?.versionNumber || null,
            insurerId: item.insurerId || null,
            customerAcceptance: item.motorMetadata?.customerAcceptance || null,
            vehicleCategory: item.motorMetadata?.vehicleCategory || item.vehicleCategory || 'PRIVATE_CAR',
            policyType: item.motorMetadata?.policyType || item.policyType || 'PACKAGE',
            registrationNumber: item.motorMetadata?.registrationNumber || item.registrationNumber || '',
            insurerName: item.insurerName?.trim() && item.insurerName.trim().toLowerCase() !== 'partner insurer' ? item.insurerName.trim() : 'Insurer missing',
            totalPremium: Number(item.totalPremium || 0),
            idv: Number(item.sumInsured || 0),
            ncbPercentage: Number(item.ncbPercentage || 0),
            status: normalizedStatus,
            workflowState: rawWfState || undefined,
            motorWorkflowState: rawWfState || null,
            issuanceStatus: item.issuanceStatus || null,
            proposalStatus: proposalStatus || undefined,
            paymentRecord: item.motorPaymentRecord || undefined,
            motorPaymentRecord: item.motorPaymentRecord || null,
          createdAt: item.createdAt || new Date().toISOString(),
          updatedAt: item.updatedAt || item.createdAt || new Date().toISOString(),
          policyStartDate: item.motorMetadata?.policyDetails?.policyStartDate,
          policyEndDate: item.motorMetadata?.policyDetails?.policyEndDate,
          proposerDetails: item.motorMetadata?.proposerDetails,
          contactId: item.contactId || item.contact?.id || null,
          contact: item.contact || null,
          vehicleDetails: item.motorMetadata?.vehicleDetails,
          policyDetails: item.motorMetadata?.policyDetails,
          leadId: item.leadId,
          caseId: item.caseId,
          renewalOfPolicyId: item.renewalOfPolicyId,
          agentId: item.agentId || null,
          agent: item.agent || null,
          agentExternalCode: item.agentExternalCode || null,
          motorMetadata: item.motorMetadata || null,
          backOfficeSubmittedAt: item.backOfficeSubmittedAt,
          previousPolicyDetails: item.motorMetadata?.previousPolicyDetails,
          } as SavedMotorQuote;
        });
        return { quotes, total };
      } catch (error: any) {
        console.error('Failed to load quotations:', error);
        // Let React Query expose the failure to the existing error/retry UI.
        // Do not disguise an API outage as a genuinely empty quotation register.
        throw error;
      }
    },
    refetchInterval: 10_000,

    placeholderData: (prevData) => prevData,
  });

  const allQuotes = useMemo(() => {
    const seen = new Set<string>();
    return (Array.isArray(data.quotes) ? data.quotes : [])
      .filter((q) => {
        const key = q.quotationCode || q.id;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
  }, [data.quotes]);

  const { activeFiltered, renewalsFiltered } = useMemo(() => {
    const matched = allQuotes.filter((q) => {
      if (!searchQuery) return true;
      const term = searchQuery.toLowerCase();
      return String(q.registrationNumber || '').toLowerCase().includes(term) ||
        String(q.quotationCode || '').toLowerCase().includes(term) ||
        String(q.proposerDetails?.customerName || '').toLowerCase().includes(term) ||
        String(q.proposerDetails?.mobileNumber || '').includes(term) ||
        matchesAgentSearch(q, term);
    });

    const active: SavedMotorQuote[] = [];
    const renewals: SavedMotorQuote[] = [];

    for (const q of matched) {
      const qAny = q as any;
      const isPolicyIssued =
        qAny.issuanceStatus === 'ISSUED' ||
        q.status === 'CONVERTED_TO_POLICY' ||
        qAny.workflowState === 'ACTIVE' ||
        qAny.workflowState === 'POLICY_ISSUED' ||
        Boolean(qAny.policy);

      const effectiveExpiry =
        qAny.policyEndDate ||
        qAny.policy?.expiryDate ||
        qAny.policy?.odExpiryDate ||
        qAny.expiryDate;

      if (isPolicyIssued && effectiveExpiry) {
        const endDate = new Date(effectiveExpiry);
        if (!isNaN(endDate.getTime())) {
          renewals.push(q);
          continue;
        }
      }
      active.push(q);
    }

    // Sort renewals in days order: renewals ending soonest on top, more renewal days last
    renewals.sort((a, b) => {
      const expA = new Date(
        (a as any).policyEndDate ||
        (a as any).policy?.expiryDate ||
        (a as any).policy?.odExpiryDate ||
        (a as any).expiryDate ||
        0,
      ).getTime();
      const expB = new Date(
        (b as any).policyEndDate ||
        (b as any).policy?.expiryDate ||
        (b as any).policy?.odExpiryDate ||
        (b as any).expiryDate ||
        0,
      ).getTime();
      return expA - expB;
    });

    return { activeFiltered: active, renewalsFiltered: renewals };
  }, [allQuotes, searchQuery]);

  const filteredQuotes = useMemo(() => {
    let target = activeTab === 'ACTIVE' ? activeFiltered : renewalsFiltered;
    if (leadFilterActive && leadIdParam && leadIdParam !== 'new') {
      target = target.filter((q) => q.leadId === leadIdParam);
    }
    return target;
  }, [activeFiltered, renewalsFiltered, activeTab, leadFilterActive, leadIdParam]);

  const groupedQuotes = useMemo(() => {
    return groupMotorQuotesByCustomer(filteredQuotes);
  }, [filteredQuotes]);

  const handleOpenWizard = (category?: VehicleCategory | string, cloneData?: any) => {
    let finalCat = category as VehicleCategory | undefined;
    const map: Record<string, VehicleCategory> = {
      private_car: 'PRIVATE_CAR', bike: 'BIKE', two_wheeler: 'BIKE', gcv: 'GCV', tractor: 'TRACTOR',
      auto: 'AUTO', taxi: 'TAXI', bus: 'BUS_COACH', misc: 'MISC_CLASS_D',
    };
    if (typeof category === 'string' && map[category.toLowerCase()]) finalCat = map[category.toLowerCase()];
    setInitialCategory(finalCat || null);
    setCloneQuoteData(cloneData ? { ...cloneData, category: finalCat || cloneData.category } : null);
    setIsWizardOpen(true);
  };

  const totalValue = filteredQuotes.reduce((sum, q) => sum + Number(q.totalPremium || 0), 0);

  return (
    <div className="space-y-6 pb-12">
      {/* Product Line Switcher Tabs */}
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <Link
          href="/sales/quotations"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-primary text-primary-foreground shadow-xs"
        >
          <Car className="h-4 w-4" />
          <span>Motor Quotations</span>
        </Link>
        <Link
          href="/sales/health-quotations"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground"
        >
          <HeartPulse className="h-4 w-4 text-emerald-600" />
          <span>Health Insurance Proposals</span>
        </Link>
        <Link
          href="/sales/life-quotations"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground"
        >
          <Shield className="h-4 w-4 text-amber-500" />
          <span>Life Insurance Proposals</span>
        </Link>
        <Link
          href="/sales/loans"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground"
        >
          <Landmark className="h-4 w-4 text-sky-500" />
          <span>Loans & Financing</span>
        </Link>
      </div>

      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 p-6 rounded-xl border bg-card">
        <div>
          <div className="flex items-center gap-2">
            {leadIdParam && leadIdParam !== 'new' && (
              <Link
                href={`/workspace/sales/leads/${leadIdParam}`}
                className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline mr-1"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back to Lead
              </Link>
            )}
            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">Motor CRM</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground mt-2">Motor Quotations</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">Sales creates and pays quotations. Back Office owns policy issuance.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={() => refetch()} className="p-2.5 rounded-md border bg-background hover:bg-muted text-muted-foreground"><RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} /></button>
          <button onClick={() => handleOpenWizard()} className="px-5 py-2.5 rounded-md bg-foreground text-background font-semibold text-sm flex items-center gap-2"><Plus className="h-4 w-4" />New Quotation</button>
        </div>
      </div>

      {/* Error state banner */}
      {isError && (
        <div className="p-4 rounded-xl border border-destructive/30 bg-destructive/10 text-destructive flex items-center justify-between">
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 shrink-0" />
            <div>
              <p className="font-bold text-sm">Failed to load quotations</p>
              <p className="text-xs opacity-90">
                {(error as any)?.response?.data?.message || (error as any)?.message || 'An error occurred while communicating with the server.'}
              </p>
            </div>
          </div>
          <button
            onClick={() => refetch()}
            className="px-3 py-1.5 text-xs bg-destructive text-destructive-foreground rounded-lg font-bold hover:opacity-90 shadow-xs"
          >
            Retry
          </button>
        </div>
      )}

      {/* Linked Lead Context Banner */}
      {leadIdParam && leadIdParam !== 'new' && (
        <div className="p-4 rounded-xl border border-primary/30 bg-primary/5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center space-x-3">
            <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center font-black">
              <Car className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-primary">Active Lead Context</span>
                <span className="font-mono text-xs font-black text-primary bg-primary/10 px-2 py-0.5 rounded-full">
                  {linkedLead?.leadCode || 'LEAD'}
                </span>
              </div>
              <div className="text-sm font-black text-foreground mt-0.5">
                {linkedLead?.contact?.fullName || linkedLead?.title || 'Prospect Customer'}
                {linkedLead?.contact?.phone && (
                  <span className="text-xs font-semibold text-muted-foreground ml-2">
                    • {linkedLead.contact.phone}
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Quotations created will attach to this lead record and advance workflow to Quotation Prepared.
              </p>
            </div>
          </div>
          <div className="flex items-center space-x-2">
            <Link
              href={`/workspace/sales/leads/${leadIdParam}`}
              className="px-3 py-1.5 rounded-lg border bg-background hover:bg-muted text-xs font-bold transition-colors"
            >
              ← Back to Lead Case
            </Link>
            {leadFilterActive ? (
              <button
                onClick={() => setLeadFilterActive(false)}
                className="px-3 py-1.5 rounded-lg border bg-background hover:bg-muted text-xs font-medium text-muted-foreground transition-colors"
              >
                Show All Quotes
              </button>
            ) : (
              <button
                onClick={() => setLeadFilterActive(true)}
                className="px-3 py-1.5 rounded-lg border bg-primary/10 text-primary text-xs font-bold transition-colors"
              >
                Filter to This Lead
              </button>
            )}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl border bg-card"><div className="flex items-center gap-2"><FileSpreadsheet className="h-4 w-4" /><span className="text-xs">Total Quotes</span></div><div className="text-lg font-bold mt-1">{data.total > filteredQuotes.length ? data.total : filteredQuotes.length}</div></div>
        <div className="p-4 rounded-xl border bg-card"><div className="flex items-center gap-2"><Award className="h-4 w-4" /><span className="text-xs">Quote Value</span></div><div className="text-lg font-bold mt-1">₹{totalValue.toLocaleString('en-IN')}</div></div>
        <div className="p-4 rounded-xl border bg-card"><div className="flex items-center gap-2"><AlertTriangle className="h-4 w-4" /><span className="text-xs">Pending Inspections</span></div><div className="text-lg font-bold mt-1">{filteredQuotes.filter(q => q.status === 'PENDING_INSPECTION').length}</div></div>
        <div className="p-4 rounded-xl border bg-card"><div className="flex items-center gap-2"><History className="h-4 w-4" /><span className="text-xs">Upcoming Renewals</span></div><div className="text-lg font-bold mt-1">{renewalsFiltered.length}</div></div>
      </div>

      <MotorProductCards onSelect={handleOpenWizard} />

      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-b pb-4">
        <div className="flex items-center gap-4 text-sm font-semibold">
          <button onClick={() => setActiveTab('ACTIVE')} className={`pb-1 border-b-2 ${activeTab === 'ACTIVE' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}>Active Quotes ({activeFiltered.length})</button>
          <button onClick={() => setActiveTab('RENEWALS')} className={`pb-1 border-b-2 ${activeTab === 'RENEWALS' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}>Renewals ({renewalsFiltered.length})</button>
        </div>
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }} placeholder="Search leads, vehicles, quotes, agent code..." className="w-full pl-9 pr-4 py-2 rounded-md border bg-background text-sm" />
        </div>
      </div>

      {Object.keys(groupedQuotes).length === 0 ? (
        <div className="text-center py-16 rounded-xl border bg-card/50"><Car className="h-8 w-8 mx-auto mb-3 text-muted-foreground" /><p className="font-medium">No {activeTab === 'RENEWALS' ? 'renewals' : 'quotations'} found.</p></div>
      ) : (
        <div className="space-y-6">
          {Object.entries(groupedQuotes)
            .sort(([_, quotesA], [__, quotesB]) => {
              if (activeTab !== 'RENEWALS') return 0;
              const expA = new Date(
                (quotesA[0] as any)?.policyEndDate ||
                (quotesA[0] as any)?.policy?.expiryDate ||
                (quotesA[0] as any)?.policy?.odExpiryDate ||
                (quotesA[0] as any)?.expiryDate ||
                0,
              ).getTime();
              const expB = new Date(
                (quotesB[0] as any)?.policyEndDate ||
                (quotesB[0] as any)?.policy?.expiryDate ||
                (quotesB[0] as any)?.policy?.odExpiryDate ||
                (quotesB[0] as any)?.expiryDate ||
                0,
              ).getTime();
              return expA - expB;
            })
            .map(([groupId, quotes]) => {
            const first = quotes[0];
            const customerName =
              quotes.find((q) => q?.proposerDetails?.customerName?.trim())
                ?.proposerDetails?.customerName ||
              [first?.contact?.firstName, first?.contact?.lastName]
                .filter(Boolean)
                .join(' ')
                .trim() ||
              'Customer';
            const mobile =
              quotes.find((q) => q?.proposerDetails?.mobileNumber || q?.contact?.phone)
                ?.proposerDetails?.mobileNumber ||
              first?.contact?.phone ||
              '';
            const altMobile =
              quotes.find(
                (q) =>
                  q?.proposerDetails?.alternateMobileNumber ||
                  q?.contact?.alternatePhone,
              )?.proposerDetails?.alternateMobileNumber ||
              first?.contact?.alternatePhone ||
              '';
            const distinctVehicles = Array.from(
              new Set(
                quotes
                  .map((q) => String(q.registrationNumber || '').trim().toUpperCase())
                  .filter((reg) => reg && reg !== 'NA' && reg !== 'NEW VEHICLE'),
              ),
            );
            const vehicle =
              distinctVehicles.length > 0
                ? distinctVehicles.join(', ')
                : 'New Vehicle';
            const editableQuote = quotes.find((q) => !isTerminalQuoteStatusValue(q));
            const openCaseQuote = quotes.find(
              (q) =>
                !isTerminalQuoteStatusValue(q) &&
                !(q as any).backOfficeSubmittedAt &&
                q.status !== 'ACCEPTED' &&
                !(q as any).customerAcceptance,
            );
            const insurerCounts = quotes.reduce((counts, quote) => {
              const insurer = String(quote.insurerName || '').trim().toLowerCase();
              if (insurer && insurer !== 'insurer missing') counts[insurer] = (counts[insurer] || 0) + 1;
              return counts;
            }, {} as Record<string, number>);
            const duplicateInsurers = Object.entries(insurerCounts).filter(([, count]) => count > 1).map(([insurer]) => insurer);
            return (
              <div key={groupId} className="rounded-xl border bg-card p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between pb-3 border-b gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
                      <span className="truncate max-w-[200px]">{customerName}</span>
                      <span className="text-muted-foreground">|</span>
                      <span className="shrink-0">{vehicle}</span>
                      <div className="inline-flex items-center gap-2 shrink-0 whitespace-nowrap">
                        <AgentCodeBadge record={first} size="xs" />
                        <QuotationContactActions quote={first} />
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {mobile}
                      {altMobile && altMobile !== mobile ? ` / ${altMobile}` : ''} · {quotes.length} version{quotes.length === 1 ? '' : 's'}
                    </div>
                    {duplicateInsurers.length > 0 && <div className="mt-1 text-[11px] font-medium text-amber-700">Duplicate insurer records detected: {duplicateInsurers.join(', ')}. Review history and snapshots before selecting a winner.</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {editableQuote && (
                      <button
                        type="button"
                        onClick={() =>
                          setCompletionEditQuote({
                            id: editableQuote.id,
                            quotationCode: editableQuote.quotationCode,
                          })
                        }
                        className="cursor-pointer px-3 py-1.5 rounded-md border bg-background hover:bg-muted active:scale-[0.98] transition-all text-xs font-semibold"
                        title="Complete missing customer or KYC details for this customer group"
                      >
                        Complete Details
                      </button>
                    )}
                    {quotes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setComparisonQuotes(quotes)}
                        className="cursor-pointer px-3 py-1.5 rounded-md border bg-background hover:bg-muted text-xs font-semibold"
                      >
                        Compare saved alternatives
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenWizard(first?.vehicleCategory, {
                        category: first?.vehicleCategory,
                        vehicleDetails: first?.vehicleDetails,
                        proposerDetails: first?.proposerDetails,
                        previousPolicyDetails: (first as any)?.previousPolicyDetails,
                        caseId: (openCaseQuote as any)?.caseId,
                        renewalOfPolicyId:
                          (openCaseQuote as any)?.renewalOfPolicyId ||
                          (first as any)?.renewalOfPolicyId ||
                          (first as any)?.policyId,
                        agentId: first?.agentId || first?.agent?.id || undefined,
                        agentCode:
                          first?.agentExternalCode?.externalCode &&
                          first?.agentExternalCode?.codeSystem
                            ? first.agentExternalCode.externalCode
                            : undefined,
                        agentCodeSystem:
                          first?.agentExternalCode?.externalCode &&
                          first?.agentExternalCode?.codeSystem
                            ? first.agentExternalCode.codeSystem
                            : undefined,
                      })}
                      className="cursor-pointer px-3 py-1.5 rounded-md border bg-background hover:bg-muted active:scale-[0.98] transition-all text-xs font-semibold"
                    >
                      {activeTab === 'RENEWALS' ? 'Generate Renewal Quote' : 'New Quote Version'}
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full min-w-[980px] text-xs">
                    <thead className="bg-muted/60 text-muted-foreground">
                      <tr className="text-left">
                        <th className="px-3 py-3 font-semibold">Insurer / Quote</th>
                        <th className="px-3 py-3 font-semibold">Cover</th>
                        <th className="px-3 py-3 text-right font-semibold">IDV</th>
                        <th className="px-3 py-3 text-right font-semibold">NCB</th>
                        <th className="px-3 py-3 text-right font-semibold">Premium</th>
                        <th className="px-3 py-3 font-semibold">Status</th>
                        <th className="px-3 py-3 font-semibold">Updated</th>
                        <th className="px-3 py-3 font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {quotes.map((quote) => {
                        const submitted = Boolean((quote as any).backOfficeSubmittedAt);
                        const isTerminalQuoteStatus = isTerminalQuoteStatusValue(quote);
                        const customerAccepted = quote.status === 'ACCEPTED' || Boolean((quote as any).customerAcceptance);
                        const validInsurer = Boolean((quote as any).insurerId && quote.insurerName && !['insurer missing', 'partner insurer'].includes(quote.insurerName.toLowerCase()));
                        const backOfficeApproved = isQuotationBackOfficeApproved(quote);
                        const paymentAlreadyPaid = isQuotationPaymentPaid(quote);
                        const proposalReady = !isTerminalQuoteStatus && canQuotationRecordPayment(quote);
                        const issuanceReady = paymentAlreadyPaid && (quote as any).issuanceStatus !== 'ISSUED';
                        return (
                          <tr key={quote.id} className="hover:bg-muted/30">
                            <td className="px-3 py-3">
                              <div className="font-semibold text-foreground">{quote.insurerName || 'Insurer not recorded'}</div>
                              <div className="font-mono text-[10px] text-muted-foreground">{quote.quotationCode}</div>
                              <div className="text-[10px] text-muted-foreground">Version {(quote as any).version ? `V${(quote as any).version}` : '—'}</div>
                              <div className="mt-1">
                                <AgentCodeBadge record={quote} size="xs" />
                              </div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-medium">{(quote as any).policyType || '—'}</div>
                              <div className="text-muted-foreground">{(quote as any).vehicleCategory || 'MOTOR'}</div>
                              {(quote.registrationNumber || quote.renewalOfPolicyId) && (
                                <div className="mt-1 flex flex-wrap items-center gap-1">
                                  {quote.registrationNumber && (
                                    <span className="font-mono text-[10px] text-muted-foreground">
                                      {quote.registrationNumber}
                                    </span>
                                  )}
                                  {quote.renewalOfPolicyId && (
                                    <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-blue-700">
                                      Renewal
                                    </span>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-3 text-right tabular-nums">₹{Number((quote as any).idv || (quote as any).sumInsured || 0).toLocaleString('en-IN')}</td>
                            <td className="px-3 py-3 text-right tabular-nums">{quote.ncbPercentage ?? 0}%</td>
                            <td className="px-3 py-3 text-right font-bold tabular-nums">₹{Number(quote.totalPremium || 0).toLocaleString('en-IN')}</td>
                            <td className="px-3 py-3">
                              <span className="inline-flex rounded-full border px-2 py-1 text-[10px] font-semibold">{String(quote.status || 'UNKNOWN').replaceAll('_', ' ')}</span>
                              {submitted && <div className="mt-1 text-[10px] text-emerald-700">Sent to Back Office</div>}
                            </td>
                            <td className="px-3 py-3 text-muted-foreground whitespace-nowrap">{quote.updatedAt ? new Date(quote.updatedAt).toLocaleDateString('en-IN') : '—'}</td>
                            <td className="px-3 py-3">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setManagementQuoteId(quote.id)}
                                  className="cursor-pointer rounded border px-2 py-1 text-xs hover:bg-muted"
                                  title="View full quotation, completion checklist, premium, documents, payment and history"
                                >
                                  View / Complete
                                </button>
                                {!['ACCEPTED', 'ISSUED', 'REJECTED', 'EXPIRED'].includes(String(quote.status)) && !submitted && (
                                  <button
                                    type="button"
                                    onClick={() => { setAcceptanceQuoteId(quote.id); setAcceptanceReference(''); }}
                                    className="cursor-pointer rounded border border-emerald-600/40 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-50"
                                    title="Record customer acceptance with auditable evidence"
                                  >
                                    Record Acceptance
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleOpenWizard(quote.vehicleCategory, {
                                    vehicleDetails: quote.vehicleDetails,
                                    proposerDetails: quote.proposerDetails,
                                    previousPolicyDetails: (quote as any).previousPolicyDetails,
                                    caseId: (quote as any).caseId,
                                    renewalOfPolicyId: (quote as any).renewalOfPolicyId,
                                    agentId: quote.agentId || quote.agent?.id || first?.agentId || first?.agent?.id || undefined,
                                    agentCode: (() => {
                                      const ext = quote.agentExternalCode?.externalCode
                                        ? quote.agentExternalCode
                                        : first?.agentExternalCode;
                                      return ext?.externalCode && ext?.codeSystem
                                        ? ext.externalCode
                                        : undefined;
                                    })(),
                                    agentCodeSystem: (() => {
                                      const ext = quote.agentExternalCode?.externalCode
                                        ? quote.agentExternalCode
                                        : first?.agentExternalCode;
                                      return ext?.externalCode && ext?.codeSystem
                                        ? ext.codeSystem
                                        : undefined;
                                    })(),
                                  })}
                                  className="cursor-pointer rounded border px-2 py-1 text-xs transition-all hover:bg-muted active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
                                  disabled={submitted || customerAccepted || isTerminalQuoteStatus || submittingQuoteId === quote.id}
                                  title={customerAccepted ? 'Customer acceptance has locked this quotation case' : 'Create another insurer alternative from this case'}
                                >
                                  Add insurer quote
                                </button>
                                {canSubmitToBackOffice && !submitted && !isTerminalQuoteStatus && validInsurer && (
                                  <button
                                    type="button"
                                    disabled={submittingQuoteId === quote.id}
                                    onClick={async () => {
                                      if (!customerAccepted) {
                                        toast.info('Record customer acceptance evidence before sending to Back Office.');
                                        setAcceptanceQuoteId(quote.id);
                                        return;
                                      }
                                      const selected = allQuotes.find((item) => item.id === quote.id);
                                      setSubmittingQuoteId(quote.id);
                                      try {
                                        await quotationsRepository.selectAndSubmitMotorQuotation(
                                          quote.id,
                                          selected?.caseId,
                                        );
                                        toast.success('Selected quotation sent to Back Office');
                                        await refetch();
                                      } catch (error: any) {
                                        showApiErrorToast(error, 'Could not submit quotation to Back Office');
                                        const completionPayload =
                                          error?.response?.data?.error?.completion ||
                                          error?.response?.data?.completion;
                                        if (completionPayload) {
                                          setCompletionEditQuote({
                                            id: quote.id,
                                            quotationCode: quote.quotationCode,
                                          });
                                        }
                                      } finally {
                                        setSubmittingQuoteId((prev) => (prev === quote.id ? null : prev));
                                      }
                                    }}
                                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white shadow-xs transition-all hover:bg-blue-700 active:scale-[0.97] active:bg-blue-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40 disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    {submittingQuoteId === quote.id ? (
                                      <>
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                        <span>Sending…</span>
                                      </>
                                    ) : (
                                      <>
                                        <Send className="h-3 w-3" />
                                        <span>Select &amp; Send</span>
                                      </>
                                    )}
                                  </button>
                                )}
                                {canSubmitToBackOffice && !submitted && !isTerminalQuoteStatus && !validInsurer && (
                                  <span className="rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-700" title="Correct this quotation against Insurer Master before Back Office submission">Insurer data issue</span>
                                )}
                                {quote.status === 'PENDING_INSPECTION' && (
                                  <button type="button" onClick={() => setInspectionQuoteId(quote.id)} className="cursor-pointer rounded border border-amber-300 px-2 py-1 text-xs text-amber-700 hover:bg-amber-50">Inspection</button>
                                )}
                                {proposalReady && (
                                  <button type="button" onClick={() => setProposalQuote(quote)} className="cursor-pointer rounded border border-emerald-600/40 px-2 py-1 text-xs text-emerald-700 hover:bg-emerald-50">Complete Payment</button>
                                )}
                                {proposalReady && (
                                  <button type="button" onClick={() => setProposalQuote(quote)} className="cursor-pointer rounded border px-2 py-1 text-xs hover:bg-muted">Proposal / Payment</button>
                                )}
                                {paymentAlreadyPaid && !isTerminalQuoteStatus && (
                                  <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-700">Payment Recorded</span>
                                )}
                                {submitted && !backOfficeApproved && !paymentAlreadyPaid && !isTerminalQuoteStatus && (
                                  <span className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-700">Awaiting Approval</span>
                                )}
                                {issuanceReady && isBackOfficeOrAdmin && (
                                  <button type="button" onClick={() => setCompletionQuote(quote)} className="cursor-pointer rounded bg-emerald-600 px-2 py-1 text-xs text-white hover:bg-emerald-700">Issue</button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
          
          <div className="flex flex-col sm:flex-row items-center justify-between p-4 rounded-xl border bg-card text-xs text-muted-foreground gap-3 mt-6">
            <div className="flex items-center gap-3">
              <div>
                Showing {data.total === 0 ? 0 : (page - 1) * pageSize + 1} to{' '}
                {Math.min(page * pageSize, data.total)} of {data.total} quotations
              </div>
              <div className="flex items-center gap-1.5 pl-2 border-l border-border">
                <span>Rows:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  className="px-1.5 py-0.5 rounded border bg-background text-foreground font-semibold"
                >
                  {[10, 20, 50, 100].map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex items-center space-x-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="px-2.5 py-1 rounded border disabled:opacity-40 hover:bg-accent font-semibold"
              >
                Previous
              </button>
              <span className="font-semibold text-foreground">
                Page {page} of {Math.max(1, Math.ceil(data.total / pageSize))}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(Math.max(1, Math.ceil(data.total / pageSize)), p + 1))}
                disabled={page >= Math.ceil(data.total / pageSize)}
                className="px-2.5 py-1 rounded border disabled:opacity-40 hover:bg-accent font-semibold"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      <MotorQuoteWizard
        isOpen={isWizardOpen}
        leadId={leadIdParam}
        contactId={contactIdParam}
        customerId={customerIdParam}
        leadContact={leadContact}
        initialCategory={initialCategory || undefined}
        cloneQuoteData={cloneQuoteData}
        onClose={() => {
          setIsWizardOpen(false);
          setCloneQuoteData(null);
          setInitialCategory(null);
          hasHandledRenewRef.current = null;
        }}
        onSaved={(saved) => {
          void refetch();
          setIsWizardOpen(false);
          setCloneQuoteData(null);
          setInitialCategory(null);
          hasHandledRenewRef.current = null;
          if (saved?.workflowState === 'INSPECTION_REQUIRED' || saved?.status === 'PENDING_INSPECTION' || saved?.status === 'INSPECTION_REQUIRED') {
            setInspectionQuoteId(saved.id);
            toast.info(`Quotation ${saved?.quotationCode || ''} requires vehicle inspection. Opening inspection capture...`);
          } else {
            toast.success(`Quotation ${saved?.quotationCode || ''} saved and ready for proposal!`);
          }
        }}
      />

      {inspectionQuoteId && <InspectionDialog isOpen quotationId={inspectionQuoteId} onClose={() => setInspectionQuoteId(null)} onSuccess={() => { setInspectionQuoteId(null); void refetch(); }} />}

      {proposalQuote && (
        <MotorProposalWizard
          isOpen
          quote={proposalQuote}
          onClose={() => setProposalQuote(null)}
          onSuccess={(updated) => {
            setProposalQuote(null);
            void refetch();
            if (isBackOfficeOrAdmin && (updated?.status === 'PENDING_ISSUANCE' || updated?.status === 'PAYMENT_DONE')) {
              setCompletionQuote(updated);
            }
          }}
        />
      )}

      {completionQuote && (
        <PolicyCompletionDialog
          isOpen
          quote={completionQuote}
          onClose={() => setCompletionQuote(null)}
          onSuccess={() => {
            setCompletionQuote(null);
            void refetch();
          }}
        />
      )}

      <QuotationManagementDialog
        quotationId={managementQuoteId || ''}
        isOpen={Boolean(managementQuoteId)}
        onClose={() => setManagementQuoteId(null)}
        onUpdated={() => { void refetch(); }}
      />

      {acceptanceQuoteId && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border bg-background p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between"><h3 className="font-bold">Record customer acceptance</h3><button type="button" onClick={() => setAcceptanceQuoteId(null)} className="rounded p-1 hover:bg-muted" aria-label="Close">×</button></div>
            <p className="text-xs text-muted-foreground">Record the evidence source for the selected quotation. Internal approval alone is not customer acceptance.</p>
            <label className="block space-y-1 text-xs font-semibold">Evidence method
              <select value={acceptanceMethod} onChange={(event) => setAcceptanceMethod(event.target.value as any)} className="w-full rounded border bg-background px-3 py-2">
                <option value="EMAIL">Email</option><option value="SMS">SMS</option><option value="WHATSAPP">WhatsApp</option><option value="PHYSICAL_SIGNATURE">Physical signature</option><option value="VERBAL_CALL_RECORDING">Verbal call recording</option><option value="PORTAL_CLICK">Customer portal click</option>
              </select>
            </label>
            <label className="block space-y-1 text-xs font-semibold">Evidence reference
              <input value={acceptanceReference} onChange={(event) => setAcceptanceReference(event.target.value)} className="w-full rounded border bg-background px-3 py-2" placeholder="Email ID, message ID, document reference…" />
            </label>
            <label className="block space-y-1 text-xs font-semibold">Comments
              <textarea value={acceptanceComments} onChange={(event) => setAcceptanceComments(event.target.value)} className="w-full rounded border bg-background px-3 py-2" rows={2} placeholder="Optional acceptance notes" />
            </label>
            <div className="flex justify-end gap-2"><button type="button" onClick={() => setAcceptanceQuoteId(null)} className="rounded border px-3 py-2 text-xs">Cancel</button><button type="button" disabled={acceptanceSubmitting} onClick={async () => {
              setAcceptanceSubmitting(true);
              try {
                await quotationsRepository.acceptQuotation(acceptanceQuoteId, { evidenceMethod: acceptanceMethod, evidenceReference: acceptanceReference.trim() || undefined, comments: acceptanceComments.trim() || undefined });
                toast.success('Customer acceptance recorded');
                setAcceptanceQuoteId(null);
                setAcceptanceReference('');
                setAcceptanceComments('');
                await refetch();
              } catch (error) {
                showApiErrorToast(error, 'Could not record customer acceptance');
              } finally {
                setAcceptanceSubmitting(false);
              }
            }} className="rounded bg-primary px-3 py-2 text-xs font-bold text-primary-foreground disabled:opacity-50">{acceptanceSubmitting ? 'Saving…' : 'Record acceptance'}</button></div>
          </div>
        </div>
      )}

      {completionEditQuote && (
        <QuotationCompletionView
          quotationId={completionEditQuote.id}
          quotationCode={completionEditQuote.quotationCode}
          open={true}
          hideTrigger={true}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setCompletionEditQuote(null);
          }}
          onSaved={() => {
            void refetch();
          }}
        />
      )}

      {managementQuoteId && (
        <QuotationManagementDialog
          isOpen
          quotationId={managementQuoteId}
          onClose={() => setManagementQuoteId(null)}
          onUpdated={() => { void refetch(); }}
        />
      )}

      {comparisonQuotes && (
        <div className="fixed inset-0 z-[105] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Compare saved insurer alternatives">
          <div className="max-h-[85vh] w-full max-w-5xl overflow-auto rounded-xl border bg-background p-5 shadow-xl">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div><h3 className="font-bold">Saved insurer alternatives</h3><p className="text-xs text-muted-foreground">Read-only comparison of existing quotation snapshots. No quotation records are created.</p></div>
              <button type="button" onClick={() => setComparisonQuotes(null)} className="rounded-lg border px-3 py-1.5 text-xs">Close</button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[700px] text-sm">
                <thead className="bg-muted/60"><tr><th className="p-2 text-left">Comparison field</th>{comparisonQuotes.map((quote) => <th key={quote.id} className="p-2 text-left">{quote.insurerName}<div className="font-mono text-[10px] font-normal text-muted-foreground">{quote.quotationCode}</div></th>)}</tr></thead>
                <tbody className="divide-y">
                  {[
                    ['Premium', (quote: SavedMotorQuote) => `₹${Number(quote.totalPremium || 0).toLocaleString('en-IN')}`],
                    ['IDV', (quote: SavedMotorQuote) => `₹${Number((quote as any).idv || (quote as any).sumInsured || 0).toLocaleString('en-IN')}`],
                    ['NCB', (quote: SavedMotorQuote) => `${quote.ncbPercentage ?? 0}%`],
                    ['Policy type', (quote: SavedMotorQuote) => String((quote as any).policyType || '—')],
                    ['Vehicle category', (quote: SavedMotorQuote) => String((quote as any).vehicleCategory || '—')],
                    ['Registration', (quote: SavedMotorQuote) => String(quote.registrationNumber || '—')],
                    ['Version', (quote: SavedMotorQuote) => String((quote as any).version ? `V${(quote as any).version}` : '—')],
                    ['Status', (quote: SavedMotorQuote) => String(quote.status || '—').replaceAll('_', ' ')],
                    ['Created', (quote: SavedMotorQuote) => quote.createdAt ? new Date(quote.createdAt).toLocaleDateString('en-IN') : '—'],
                  ].map(([label, getter]: any) => (
                    <tr key={label}><th className="p-2 text-left font-medium text-muted-foreground">{label}</th>{comparisonQuotes.map((quote) => <td key={quote.id} className="p-2">{getter(quote)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-muted-foreground">Open View / Complete on any alternative to inspect its full saved premium calculation, documents, payment record and history before selecting a winner.</p>
          </div>
        </div>
      )}

      {acceptanceQuoteId && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Record customer acceptance">
          <div className="w-full max-w-md space-y-4 rounded-xl border bg-background p-5 shadow-xl">
            <div>
              <h3 className="font-bold">Record customer acceptance</h3>
              <p className="mt-1 text-xs text-muted-foreground">This records the customer's acceptance of this quotation version and may lock the selected version and supersede competing drafts. Do not record acceptance without customer confirmation.</p>
            </div>
            <label className="block text-xs font-semibold">Evidence method
              <select value={acceptanceMethod} onChange={(event) => setAcceptanceMethod(event.target.value as any)} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm">
                <option value="EMAIL">Email</option>
                <option value="SMS">SMS</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="PHYSICAL_SIGNATURE">Physical signature</option>
                <option value="VERBAL_CALL_RECORDING">Verbal call recording</option>
                <option value="PORTAL_CLICK">Customer portal</option>
              </select>
            </label>
            <label className="block text-xs font-semibold">Evidence reference
              <input value={acceptanceReference} onChange={(event) => setAcceptanceReference(event.target.value)} className="mt-1 w-full rounded-lg border bg-background px-3 py-2 text-sm" placeholder="Email/message/document reference" />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAcceptanceQuoteId(null)} className="rounded-lg border px-3 py-2 text-sm">Cancel</button>
              <button
                type="button"
                disabled={acceptanceSubmitting || !acceptanceReference.trim()}
                onClick={async () => {
                  setAcceptanceSubmitting(true);
                  try {
                    await quotationsRepository.acceptQuotation(acceptanceQuoteId, {
                      evidenceMethod: acceptanceMethod,
                      evidenceReference: acceptanceReference.trim(),
                      comments: 'Customer acceptance recorded from Motor Quotations workspace.',
                    });
                    toast.success('Customer acceptance recorded with evidence.');
                    setAcceptanceQuoteId(null);
                    await refetch();
                  } catch (error: any) {
                    toast.error(error?.response?.data?.message || 'Could not record customer acceptance');
                  } finally {
                    setAcceptanceSubmitting(false);
                  }
                }}
                className="rounded-lg bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
              >{acceptanceSubmitting ? 'Saving…' : 'Confirm acceptance'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
