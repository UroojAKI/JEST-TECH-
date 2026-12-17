'use client';

import React, { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { AppShell } from '../../../../components/layout/app-shell';
import {
  UserCheck,
  ShieldCheck,
  Car,
  FileSpreadsheet,
  FileText,
  TrendingUp,
  Clock,
  AlertTriangle,
  Star,
  Phone,
  Mail,
  MapPin,
  CreditCard,
  Plus,
  Edit,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  ArrowLeft,
  Loader2,
  Bell,
  RefreshCw,
  HeartPulse,
  Shield,
  Landmark,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { customerRepository, Customer } from '../../../../repositories/customer.repository';
import { taskRepository } from '../../../../repositories/task.repository';
import { motorQuotationRepository } from '../../../../repositories/motor-quotation.repository';
import { toast } from 'sonner';
import { apiClient } from '../../../../lib/api-client';
import { NewLeadModal } from '../../../../components/leads/NewLeadModal';
import { ClickToCallButton } from '../../../../components/telephony/ClickToCallButton';
import { CustomerAcceptanceDialog } from '../../../../components/leads/motor-quote/CustomerAcceptanceDialog';
import { usePincodeLookup } from '../../../../hooks/usePincodeLookup';

const formatCurrency = (val: any, fallback = '—'): string => {
  if (val === null || val === undefined || val === '') return fallback;
  const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/,/g, '').trim());
  if (isNaN(num)) return fallback;
  return `₹${num.toLocaleString('en-IN')}`;
};

export default function CustomerDetailPage() {
  const params = useParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const customerId = (params?.id as string) || '';

  const [activeTab, setActiveTab] = useState<'OVERVIEW' | 'VEHICLES' | 'QUOTATIONS' | 'POLICIES' | 'PAYMENTS' | 'LEADS' | 'TASKS' | 'CLAIMS'>('OVERVIEW');
  const [quotationTab, setQuotationTab] = useState<'MOTOR' | 'HEALTH' | 'LIFE' | 'LOANS'>('MOTOR');
  const [showEditModal, setShowEditModal] = useState(false);
  const [showNewLeadModal, setShowNewLeadModal] = useState(false);
  const [selectedQuoteForAcceptance, setSelectedQuoteForAcceptance] = useState<any>(null);

  // Edit form state
  const [editFormData, setEditFormData] = useState<Partial<Customer>>({});

  const {
    isLoading: isPincodeLoading,
    infoMessage: pincodeInfoMessage,
    isKarnataka: isPincodeKarnataka,
    lookupPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setEditFormData((prev) => ({ ...prev, city, state }));
    },
  });

  const { data: customer, isLoading, isError, refetch } = useQuery({
    queryKey: ['customer-detail', customerId],
    queryFn: () => customerRepository.getCustomerById(customerId),
    enabled: !!customerId,
    staleTime: 30_000,
  });

  const { data: healthCases = [] } = useQuery({
    queryKey: ['customer-health-cases', customerId, customer?.contactId],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/health/quotation-cases');
        const all = Array.isArray(res.data) ? res.data : (res.data?.data || []);
        return all.filter((c: any) =>
          c.contactId === customer?.contactId ||
          c.contactId === customer?.id ||
          (customer?.contactId && c.contact?.id === customer.contactId)
        );
      } catch {
        return [];
      }
    },
    enabled: !!customer,
  });

  const { data: lifeCases = [] } = useQuery({
    queryKey: ['customer-life-cases', customerId, customer?.contactId],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/life/quotation-cases');
        const all = Array.isArray(res.data) ? res.data : (res.data?.data || []);
        return all.filter((c: any) =>
          c.contactId === customer?.contactId ||
          c.contactId === customer?.id ||
          (customer?.contactId && c.contact?.id === customer.contactId)
        );
      } catch {
        return [];
      }
    },
    enabled: !!customer,
  });

  const { data: loanCases = [] } = useQuery({
    queryKey: ['customer-loan-cases', customerId, customer?.contactId],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/loans');
        const all = Array.isArray(res.data) ? res.data : (res.data?.data || []);
        return all.filter((c: any) =>
          c.contactId === customer?.contactId ||
          c.contactId === customer?.id ||
          (customer?.contactId && c.contact?.id === customer.contactId)
        );
      } catch {
        return [];
      }
    },
    enabled: !!customer,
  });

  // Edit customer mutation
  const updateMutation = useMutation({
    mutationFn: (data: Partial<Customer>) => {
      const cleanData: Record<string, any> = { ...data };
      if (typeof cleanData.email === 'string' && !cleanData.email.trim()) {
        delete cleanData.email;
      }
      if (typeof cleanData.panNumber === 'string' && !cleanData.panNumber.trim()) {
        delete cleanData.panNumber;
      }
      if (typeof cleanData.aadhaarNumber === 'string' && !cleanData.aadhaarNumber.trim()) {
        delete cleanData.aadhaarNumber;
      }
      if (typeof cleanData.mobile === 'string') {
        cleanData.mobile = cleanData.mobile.replace(/\D/g, '').slice(-10);
      }
      if (typeof cleanData.alternatePhone === 'string') {
        const cleanedAlt = cleanData.alternatePhone.replace(/\D/g, '');
        cleanData.alternatePhone = cleanedAlt ? cleanedAlt.slice(-10) : '';
      }
      return customerRepository.updateCustomer(customerId, cleanData);
    },
    onSuccess: () => {
      toast.success('Customer profile updated successfully!');
      setShowEditModal(false);
      void queryClient.invalidateQueries({ queryKey: ['customer-detail', customerId] });
      void queryClient.invalidateQueries({ queryKey: ['customers-list'] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to update customer');
    },
  });

  // Mark alert read mutation
  const readAlertMutation = useMutation({
    mutationFn: (alertId: string) => customerRepository.markAlertRead(customerId, alertId),
    onSuccess: () => {
      toast.success('Alert marked as read');
      void queryClient.invalidateQueries({ queryKey: ['customer-detail', customerId] });
    },
  });

  // Complete task mutation
  const completeTaskMutation = useMutation({
    mutationFn: (taskId: string) => taskRepository.completeTask(taskId),
    onSuccess: () => {
      toast.success('Task marked as completed');
      void queryClient.invalidateQueries({ queryKey: ['customer-detail', customerId] });
    },
  });

  // Accept quote mutation
  const acceptQuoteMutation = useMutation({
    mutationFn: ({ quoteId, evidence }: { quoteId: string; evidence?: any }) =>
      motorQuotationRepository.acceptQuotation(quoteId, evidence),
    onSuccess: (res) => {
      toast.success(res.message || 'Quotation accepted!');
      setSelectedQuoteForAcceptance(null);
      void queryClient.invalidateQueries({ queryKey: ['customer-detail', customerId] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to accept quotation');
    },
  });

  const reconciledLedger = React.useMemo(() => {
    if (!customer) {
      return { items: [], receiptCount: 0, paymentCount: 0, totalAmount: 0 };
    }
    const allReceipts = customer.receipts || [];
    const rawPayments = customer.payments || [];
    const basePolicyPayments =
      rawPayments.length > 0
        ? rawPayments
        : (customer.policies || [])
            .filter((p: any) => Number(p.actualPremium || p.premiumAmount || 0) > 0)
            .map((p: any) => ({
              id: `pol-pay-${p.id}`,
              policyId: p.id,
              policyNumber: p.policyNumber || p.actualPolicyNumber || 'POLICY',
              insurerName: p.insurerNameSnapshot || p.insurerName || 'Insurer',
              amount: Number(p.actualPremium || p.premiumAmount || 0),
              paymentDate: p.issueDate || p.startDate || p.createdAt,
              paymentMethod: p.motorMetadata?.paymentMethod || 'ONLINE / GATEWAY',
              transactionRef:
                p.motorMetadata?.transactionRef ||
                p.actualPolicyNumber ||
                p.policyNumber ||
                `TXN-${p.id.slice(0, 8).toUpperCase()}`,
              status: p.paymentStatus || 'SUCCESS',
            }));

    const receiptPolicyKeys = new Set<string>();
    const receiptRefs = new Set<string>();

    const receiptRows = allReceipts.map((r: any) => {
      const policyNum = r.allocations?.[0]?.invoice?.policyNumber || r.policyNumber;
      const policyId = r.allocations?.[0]?.invoice?.entityId || r.policyId;
      if (policyNum) receiptPolicyKeys.add(String(policyNum).trim().toUpperCase());
      if (policyId) receiptPolicyKeys.add(String(policyId));
      if (r.reference) receiptRefs.add(String(r.reference).trim().toUpperCase());
      return {
        id: r.id,
        date: r.date || r.createdAt,
        refNumber: r.receiptNum,
        subRef: r.reference ? `Ref: ${r.reference}` : undefined,
        policyDisplay: policyNum || 'General Account Receipt',
        insurerName: r.insurerName,
        paymentMethod: r.paymentMode || 'ONLINE',
        status: r.status || 'CLEARED',
        amount: r.amount,
        badgeLabel: 'Official Receipt',
        badgeClass: 'bg-emerald-500/10 text-emerald-600',
        policyId: policyId,
      };
    });

    const seenPaymentKeys = new Set<string>();
    const paymentRows: any[] = [];

    for (const p of basePolicyPayments) {
      const policyNum = p.policyNumber ? String(p.policyNumber).trim().toUpperCase() : '';
      const policyId = p.policyId ? String(p.policyId) : '';
      const ref = (p.transactionRef || p.reference) ? String(p.transactionRef || p.reference).trim().toUpperCase() : '';

      if (policyNum && receiptPolicyKeys.has(policyNum)) continue;
      if (policyId && receiptPolicyKeys.has(policyId)) continue;
      if (ref && receiptRefs.has(ref)) continue;

      const dedupKey = policyId || policyNum || ref || p.id;
      if (seenPaymentKeys.has(dedupKey)) continue;
      seenPaymentKeys.add(dedupKey);

      paymentRows.push({
        id: p.id,
        date: p.paymentDate || p.createdAt,
        refNumber: p.transactionRef || p.reference || 'PAY-REF',
        subRef: 'Policy Payment',
        policyDisplay: p.policyNumber || 'POLICY',
        insurerName: p.insurerName,
        paymentMethod: p.paymentMethod || 'BANK_TRANSFER',
        status: p.status || 'SUCCESS',
        amount: p.amount,
        badgeLabel: 'Policy Payment',
        badgeClass: 'bg-primary/10 text-primary',
        policyId: p.policyId,
      });
    }

    const allLedgerItems = [...receiptRows, ...paymentRows];
    const totalAmount = allLedgerItems.reduce((acc: number, item: any) => {
      const val = Number(item.amount);
      return acc + (isNaN(val) ? 0 : val);
    }, 0);

    return {
      items: allLedgerItems,
      receiptCount: receiptRows.length,
      paymentCount: paymentRows.length,
      totalAmount,
    };
  }, [customer]);

  if (isLoading) {
    return (
      <AppShell>
        <div className="flex flex-col items-center justify-center min-h-[60vh] space-y-3">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-xs text-muted-foreground font-semibold">Loading Customer 360 Profile...</p>
        </div>
      </AppShell>
    );
  }

  if (isError || !customer) {
    return (
      <AppShell>
        <div className="p-8 text-center space-y-4">
          <AlertTriangle className="h-10 w-10 text-amber-500 mx-auto" />
          <h2 className="text-lg font-bold">Customer Not Found</h2>
          <p className="text-xs text-muted-foreground">The requested customer record does not exist or has been deleted.</p>
          <button
            onClick={() => router.push('/crm/customers')}
            className="px-4 py-2 bg-primary text-primary-foreground text-xs font-semibold rounded-lg shadow-sm"
          >
            Return to Customers
          </button>
        </div>
      </AppShell>
    );
  }

  const fullName = `${customer.firstName} ${customer.lastName || ''}`.trim();
  const unreadAlerts = (customer.alerts || []).filter((a: any) => !a.isRead);

  const customerMobile = customer.mobile || '';
  const customerEmail = customer.email || '';
  const customerPan = customer.panNumber || '';
  const customerAddress = [customer.addressLine1, customer.addressLine2, customer.city, customer.state, customer.pincode].filter(Boolean).join(', ');

  const motorQuoteParams = new URLSearchParams();
  motorQuoteParams.set('customerId', customer.id);
  if (customer.contactId) {
    motorQuoteParams.set('contactId', customer.contactId);
  }
  motorQuoteParams.set('openQuote', '1');
  if (fullName) {
    motorQuoteParams.set('customerName', fullName);
  }
  if (customerMobile) {
    motorQuoteParams.set('customerPhone', customerMobile);
  }
  if (customerEmail) {
    motorQuoteParams.set('customerEmail', customerEmail);
  }
  if (customerPan) {
    motorQuoteParams.set('customerPan', customerPan);
  }
  if (customerAddress) {
    motorQuoteParams.set('customerAddress', customerAddress);
  }
  const motorQuoteUrl = `/sales/quotations?${motorQuoteParams.toString()}`;

  const loanApplicationParams = new URLSearchParams();
  loanApplicationParams.set('customerId', customer.id);
  if (customer.contactId) {
    loanApplicationParams.set('contactId', customer.contactId);
  }
  loanApplicationParams.set('openWizard', '1');
  if (fullName) {
    loanApplicationParams.set('customerName', fullName);
  }
  if (customerMobile) {
    loanApplicationParams.set('customerPhone', customerMobile);
  }
  if (customerEmail) {
    loanApplicationParams.set('customerEmail', customerEmail);
  }
  if (customerPan) {
    loanApplicationParams.set('customerPan', customerPan);
  }
  if (customer.aadhaarNumber || (customer as any).aadhaar) {
    loanApplicationParams.set(
      'customerAadhaar',
      customer.aadhaarNumber || (customer as any).aadhaar
    );
  }
  const loanApplicationUrl = `/sales/loans?${loanApplicationParams.toString()}`;

  const getVehicleMotorQuoteUrl = (v: any) => {
    const params = new URLSearchParams();
    params.set('customerId', customer.id);
    if (customer.contactId) params.set('contactId', customer.contactId);
    params.set('openQuote', '1');
    if (fullName) params.set('customerName', fullName);
    if (customerMobile) params.set('customerPhone', customerMobile);
    if (customerEmail) params.set('customerEmail', customerEmail);
    if (customerPan) params.set('customerPan', customerPan);
    if (customerAddress) params.set('customerAddress', customerAddress);
    if (v?.id) params.set('vehicleId', v.id);
    if (v?.registrationNumber) params.set('regNumber', v.registrationNumber);
    const cat = (v?.vehicleCategory || v?.category || '').toLowerCase();
    if (cat.includes('bike') || cat.includes('two')) params.set('type', 'bike');
    else if (cat.includes('gcv') || cat.includes('commercial')) params.set('type', 'gcv');
    else if (cat.includes('car') || cat.includes('private')) params.set('type', 'private_car');
    return `/sales/quotations?${params.toString()}`;
  };

  const getVehicleRto = (v: any): string => {
    if (v?.rto && v.rto !== '—') return v.rto;
    if (v?.rtoLocation && v.rtoLocation !== '—') return v.rtoLocation;
    if (v?.categorySpecificData?.rtoLocation) return v.categorySpecificData.rtoLocation;
    if (v?.categorySpecificData?.rtoCode) return v.categorySpecificData.rtoCode;
    if (v?.categorySpecificData?.rto) return v.categorySpecificData.rto;

    // Search in customer quotations for actual RTO details filled during quotation
    const quotes = customer?.quotations || [];
    const matchedQuote = quotes.find((q: any) => {
      const qMeta = q.motorMetadata?.vehicleDetails || {};
      return (
        (v.id && q.vehicleId === v.id) ||
        (v.registrationNumber && v.registrationNumber !== 'NA' && (q.registrationNumber === v.registrationNumber || qMeta.registrationNumber === v.registrationNumber)) ||
        (v.engineNumber && qMeta.engineNumber === v.engineNumber) ||
        (v.chassisNumber && qMeta.chassisNumber === v.chassisNumber)
      );
    });

    if (matchedQuote?.motorMetadata?.vehicleDetails?.rtoLocation) {
      return matchedQuote.motorMetadata.vehicleDetails.rtoLocation;
    }
    if (matchedQuote?.motorMetadata?.vehicleDetails?.rtoCode) {
      return matchedQuote.motorMetadata.vehicleDetails.rtoCode;
    }
    if (matchedQuote?.motorMetadata?.rtoLocation) {
      return matchedQuote.motorMetadata.rtoLocation;
    }

    // Search in customer policies
    const policies = customer?.policies || [];
    const matchedPolicy = policies.find((p: any) => {
      const pMeta = p.motorMetadata?.vehicleDetails || p.motorMetadata || {};
      return (
        (v.id && p.vehicleId === v.id) ||
        (v.registrationNumber && v.registrationNumber !== 'NA' && (p.registrationNumber === v.registrationNumber || pMeta.registrationNumber === v.registrationNumber)) ||
        (v.engineNumber && pMeta.engineNumber === v.engineNumber) ||
        (v.chassisNumber && pMeta.chassisNumber === v.chassisNumber)
      );
    });

    if (matchedPolicy?.motorMetadata?.vehicleDetails?.rtoLocation) {
      return matchedPolicy.motorMetadata.vehicleDetails.rtoLocation;
    }
    if (matchedPolicy?.motorMetadata?.vehicleDetails?.rtoCode) {
      return matchedPolicy.motorMetadata.vehicleDetails.rtoCode;
    }
    if (matchedPolicy?.motorMetadata?.rtoLocation) {
      return matchedPolicy.motorMetadata.rtoLocation;
    }

    // Fallback: Check if registration number starts with Indian state/RTO prefix (e.g. KA22)
    if (v?.registrationNumber && v.registrationNumber !== 'NA' && v.registrationNumber.length >= 4) {
      const prefix = v.registrationNumber.slice(0, 4).toUpperCase();
      if (/^[A-Z]{2}[0-9]{2}/.test(prefix)) {
        return prefix;
      }
    }

    return '—';
  };

  return (
    <AppShell>
      <div className="space-y-6 pb-12">
        {/* Navigation Breadcrumb & Back */}
        <div className="flex items-center justify-between">
          <button
            onClick={() => router.push('/crm/customers')}
            className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground transition"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back to All Customers</span>
          </button>
          <button
            onClick={() => void refetch()}
            className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground p-1.5 rounded-lg border bg-card shadow-xs transition"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Refresh 360</span>
          </button>
        </div>

        {/* 1. Master Customer Header Card */}
        <div className="rounded-2xl border bg-card p-6 shadow-xs relative overflow-hidden">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-6">
            <div className="space-y-3">
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="px-2.5 py-1 rounded-md bg-primary/10 text-primary font-mono text-xs font-bold border border-primary/20">
                  {customer.customerCode}
                </span>
                <h1 className="text-2xl font-black tracking-tight">{fullName}</h1>
                {customer.isVip && (
                  <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-600 border border-amber-500/30 text-xs font-bold">
                    <Star className="h-3 w-3 fill-amber-500" />
                    VIP Customer
                  </span>
                )}
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-500/10 text-emerald-600 border border-emerald-500/20">
                  Active
                </span>
              </div>

              {/* Contact Information Bar */}
              <div className="flex items-center gap-5 flex-wrap text-xs text-muted-foreground pt-1">
                <div className="flex items-center gap-1.5 font-medium">
                  <Phone className="h-3.5 w-3.5 text-primary" />
                  <span className="font-mono text-foreground font-semibold">
                    {customer.mobile}
                  </span>
                </div>
                {customer.alternatePhone && customer.alternatePhone !== customer.mobile && (
                  <div className="flex items-center gap-1.5 font-medium px-2 py-0.5 rounded-md bg-muted/60 border border-border/60">
                    <Phone className="h-3 w-3 text-primary" />
                    <span className="text-[11px] text-muted-foreground">Alt:</span>
                    <span className="font-mono text-foreground font-semibold">{customer.alternatePhone}</span>
                  </div>
                )}
                {customer.email && (
                  <div className="flex items-center gap-1.5 font-medium">
                    <Mail className="h-3.5 w-3.5 text-primary" />
                    <span>{customer.email}</span>
                  </div>
                )}
                {(customer.city || customer.state) && (
                  <div className="flex items-center gap-1.5 font-medium">
                    <MapPin className="h-3.5 w-3.5 text-primary" />
                    <span>{[customer.city, customer.state, customer.pincode].filter(Boolean).join(', ')}</span>
                  </div>
                )}
                {customer.panNumber && (
                  <div className="flex items-center gap-1.5 font-medium">
                    <CreditCard className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-mono uppercase text-foreground">PAN: {customer.panNumber}</span>
                  </div>
                )}
                {customer.aadhaarNumber && (
                  <div className="flex items-center gap-1.5 font-medium">
                    <UserCheck className="h-3.5 w-3.5 text-muted-foreground" />
                    <span className="font-mono text-foreground">Aadhaar: •••• {customer.aadhaarNumber.slice(-4)}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Quick Actions */}
            <div className="flex items-center gap-2 flex-wrap">
              {customer.mobile && (
                <ClickToCallButton target="customer" id={customer.id} compact />
              )}
              <button
                onClick={() => {
                  setEditFormData({
                    firstName: customer.firstName,
                    lastName: customer.lastName || '',
                    mobile: customer.mobile,
                    alternatePhone: customer.alternatePhone || '',
                    email: customer.email || '',
                    panNumber: customer.panNumber || '',
                    aadhaarNumber: customer.aadhaarNumber || '',
                    city: customer.city || '',
                    state: customer.state || '',
                    addressLine1: customer.addressLine1 || '',
                    pincode: customer.pincode || '',
                    isVip: customer.isVip,
                  });
                  setShowEditModal(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-card hover:bg-accent text-xs font-semibold shadow-xs transition"
              >
                <Edit className="h-3.5 w-3.5" />
                <span>Edit Profile</span>
              </button>
              <button
                onClick={() => setShowNewLeadModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-card hover:bg-accent text-xs font-semibold shadow-xs transition"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Lead</span>
              </button>
              <Link
                href={motorQuoteUrl}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 shadow-xs transition"
              >
                <Car className="h-3.5 w-3.5" />
                <span>Motor Quote</span>
              </Link>
              <Link
                href={`/sales/health-quotations/new?customerId=${customer.id}&contactId=${customer.contactId || customer.id}`}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 shadow-xs transition"
              >
                <HeartPulse className="h-3.5 w-3.5" />
                <span>Health Quote</span>
              </Link>
              <Link
                href={`/sales/life-quotations/new?customerId=${customer.id}&contactId=${customer.contactId || customer.id}`}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 shadow-xs transition"
              >
                <Shield className="h-3.5 w-3.5" />
                <span>Life Proposal</span>
              </Link>
              <Link
                href={loanApplicationUrl}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 shadow-xs transition"
              >
                <Landmark className="h-3.5 w-3.5" />
                <span>Loan Application</span>
              </Link>
            </div>
          </div>

          {/* Quick Metrics Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3 mt-6 pt-5 border-t border-border">
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Active Policies</span>
              <div className="text-xl font-black text-foreground">{customer._count?.policies || 0}</div>
            </div>
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Vehicles</span>
              <div className="text-xl font-black text-foreground">{customer._count?.vehicles || 0}</div>
            </div>
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Quotations</span>
              <div className="text-xl font-black text-foreground">{customer._count?.quotations || 0}</div>
            </div>
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Pipeline Leads</span>
              <div className="text-xl font-black text-foreground">{customer._count?.leads || 0}</div>
            </div>
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Claims</span>
              <div className="text-xl font-black text-foreground">{customer._count?.claims || 0}</div>
            </div>
            <div className="p-3 rounded-xl bg-muted/40 border space-y-0.5">
              <span className="text-[10px] uppercase font-bold text-muted-foreground">Open Tasks</span>
              <div className="text-xl font-black text-foreground">{customer._count?.tasks || 0}</div>
            </div>
          </div>
        </div>

        {/* 2. Proactive Customer Alerts Banner (if any unread alerts) */}
        {unreadAlerts.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-600">
                <Bell className="h-4 w-4" />
                <span>Actionable Customer Alerts ({unreadAlerts.length})</span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {unreadAlerts.map((alert: any) => (
                <div
                  key={alert.id}
                  className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 ${
                    alert.severity === 'CRITICAL'
                      ? 'bg-rose-500/10 border-rose-500/30'
                      : alert.severity === 'HIGH'
                      ? 'bg-amber-500/10 border-amber-500/30'
                      : 'bg-primary/5 border-primary/20'
                  }`}
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${
                        alert.severity === 'CRITICAL'
                          ? 'bg-rose-600 text-white'
                          : alert.severity === 'HIGH'
                          ? 'bg-amber-600 text-white'
                          : 'bg-primary text-primary-foreground'
                      }`}>
                        {alert.alertType.replace('_', ' ')}
                      </span>
                      <h4 className="font-bold text-xs">{alert.title}</h4>
                    </div>
                    <p className="text-xs text-muted-foreground">{alert.message}</p>
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(alert.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <button
                    onClick={() => readAlertMutation.mutate(alert.id)}
                    className="text-[10px] font-bold px-2 py-1 rounded border bg-card hover:bg-accent shadow-xs whitespace-nowrap"
                  >
                    Mark Read
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 3. Tabbed Navigation */}
        <div className="flex items-center gap-2 border-b border-border overflow-x-auto pb-2">
          {[
            { id: 'OVERVIEW', label: 'Overview', icon: <TrendingUp className="h-3.5 w-3.5" /> },
            { id: 'VEHICLES', label: 'Vehicles', icon: <Car className="h-3.5 w-3.5" />, count: customer.vehicles?.length },
            { id: 'QUOTATIONS', label: 'Proposals & Quotes', icon: <FileSpreadsheet className="h-3.5 w-3.5" />, count: (customer.quotations?.length || 0) + healthCases.length + lifeCases.length + loanCases.length },
            { id: 'POLICIES', label: 'Policies', icon: <ShieldCheck className="h-3.5 w-3.5" />, count: customer.policies?.length },
            { id: 'PAYMENTS', label: 'Payments & Receipts', icon: <CreditCard className="h-3.5 w-3.5" />, count: reconciledLedger.items.length },
            { id: 'LEADS', label: 'Leads', icon: <TrendingUp className="h-3.5 w-3.5" />, count: customer.leads?.length },
            { id: 'TASKS', label: 'Tasks', icon: <Clock className="h-3.5 w-3.5" />, count: customer.tasks?.length },
            { id: 'CLAIMS', label: 'Claims', icon: <FileText className="h-3.5 w-3.5" />, count: customer.claims?.length },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-all ${
                activeTab === tab.id
                  ? 'bg-primary text-primary-foreground font-bold shadow-xs'
                  : 'text-muted-foreground hover:text-foreground hover:bg-accent/60'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.count !== undefined && tab.count > 0 && (
                <span className={`px-1.5 py-0.2 rounded-full text-[10px] ${
                  activeTab === tab.id ? 'bg-primary-foreground/20 text-white' : 'bg-muted text-muted-foreground font-bold'
                }`}>
                  {tab.count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* 4. Tab Content */}
        {activeTab === 'OVERVIEW' && (
          <div className="space-y-6">
            {/* Quick Leads & Active Policies in 2 Columns */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Active Pipeline Leads */}
              <div className="rounded-xl border bg-card p-5 space-y-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-sm flex items-center gap-2">
                    <TrendingUp className="h-4 w-4 text-primary" />
                    <span>Pipeline Leads</span>
                  </h3>
                  <button
                    onClick={() => setActiveTab('LEADS')}
                    className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                  >
                    View all <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
                {(!customer.leads || customer.leads.length === 0) ? (
                  <p className="text-xs text-muted-foreground py-4 text-center">No active leads in pipeline.</p>
                ) : (
                  <div className="space-y-2.5">
                    {customer.leads.slice(0, 3).map((lead: any) => (
                      <div
                        key={lead.id}
                        onClick={() => router.push(`/crm/leads/${lead.id}`)}
                        className="p-3 rounded-lg border bg-muted/20 hover:bg-accent/40 cursor-pointer flex items-center justify-between gap-3 transition"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-foreground">{lead.leadCode || lead.title}</span>
                            <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-primary/10 text-primary">
                              {lead.status}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground truncate">{lead.title}</p>
                        </div>
                        <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Registered Vehicles */}
              <div className="rounded-xl border bg-card p-5 space-y-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-sm flex items-center gap-2">
                    <Car className="h-4 w-4 text-primary" />
                    <span>Vehicles on Record</span>
                  </h3>
                  <button
                    onClick={() => setActiveTab('VEHICLES')}
                    className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                  >
                    View all <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
                {(!customer.vehicles || customer.vehicles.length === 0) ? (
                  <p className="text-xs text-muted-foreground py-4 text-center">No vehicles registered yet.</p>
                ) : (
                  <div className="space-y-2.5">
                    {customer.vehicles.slice(0, 3).map((v: any) => (
                      <div
                        key={v.id}
                        className="p-3 rounded-lg border bg-muted/20 flex items-center justify-between gap-3"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-black tracking-wider px-2 py-0.5 rounded bg-zinc-900 text-zinc-100 dark:bg-zinc-100 dark:text-zinc-900">
                              {v.registrationNumber}
                            </span>
                            <span className="px-2 py-0.5 rounded text-[9px] font-bold uppercase bg-blue-500/10 text-blue-600">
                              {v.vehicleCategory || v.category || 'VEHICLE'}
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {[v.make, v.model, v.variant, v.manufactureYear || v.manufactureYearMonth].filter(Boolean).join(' ') || v.makeModel || 'Motor Vehicle'}
                          </p>
                        </div>
                        <button
                          onClick={() => router.push(getVehicleMotorQuoteUrl(v))}
                          className="px-2.5 py-1 rounded bg-primary/10 text-primary text-[11px] font-bold hover:bg-primary/20 transition"
                        >
                          Quote
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Recent Quotations Comparison */}
            <div className="rounded-xl border bg-card p-5 space-y-4 shadow-xs">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-sm flex items-center gap-2">
                  <FileSpreadsheet className="h-4 w-4 text-primary" />
                  <span>Recent Motor Quotations</span>
                </h3>
                <button
                  onClick={() => setActiveTab('QUOTATIONS')}
                  className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                >
                  View all <ChevronRight className="h-3 w-3" />
                </button>
              </div>
              {(!customer.quotations || customer.quotations.length === 0) ? (
                <p className="text-xs text-muted-foreground py-6 text-center">No motor quotations generated yet.</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {customer.quotations.slice(0, 3).map((q: any) => (
                    <div key={q.id} className="p-4 rounded-xl border bg-muted/10 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-bold">{q.quotationNumber || q.quotationCode || 'QUOTE'}</span>
                        <span className={`px-2 py-0.5 rounded text-[9px] font-black uppercase ${
                          q.status === 'ACCEPTED'
                            ? 'bg-emerald-500/10 text-emerald-600'
                            : 'bg-primary/10 text-primary'
                        }`}>
                          {q.status}
                        </span>
                      </div>
                      <div>
                        <h4 className="font-bold text-sm">{q.insurerName}</h4>
                        <span className="text-[11px] text-muted-foreground">{q.policyType} Plan</span>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-border">
                        <span className="text-xs text-muted-foreground">Final Premium</span>
                        <span className="text-base font-black text-foreground">
                          {formatCurrency(q.finalPremium ?? q.totalPremium ?? q.netPremium ?? q.basePremium ?? q.premiumAmount)}
                        </span>
                      </div>
                      {q.status === 'SHARED' && (
                        <button
                          onClick={() => setSelectedQuoteForAcceptance(q)}
                          className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
                        >
                          Accept Quotation
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 5. Vehicles Tab (8-Category Motor Domain) */}
        {activeTab === 'VEHICLES' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Registered Motor Vehicles</h3>
                <p className="text-xs text-muted-foreground">8-category fleet supporting Bike, Private Car, GCV, Tractor, Auto, Taxi, Bus & Misc.</p>
              </div>
              <button
                onClick={() => setShowNewLeadModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Add Vehicle / Lead</span>
              </button>
            </div>

            {(!customer.vehicles || customer.vehicles.length === 0) ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <Car className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Vehicles Registered</h4>
                <p className="text-xs text-muted-foreground">This customer does not have any motor vehicles on record.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {customer.vehicles.map((v: any) => (
                  <div key={v.id} className="rounded-xl border bg-card p-4 space-y-3 shadow-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-black tracking-widest px-2.5 py-1 rounded bg-zinc-900 text-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 border">
                        {v.registrationNumber}
                      </span>
                      <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-blue-500/10 text-blue-600">
                        {v.vehicleCategory || v.category || 'MOTOR'}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h4 className="font-bold text-sm text-foreground">
                        {[v.make, v.model].filter(Boolean).join(' ') || v.makeModel || 'Motor Vehicle'}
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        {[v.variant, v.fuelType, v.manufactureYear || v.manufactureYearMonth].filter(Boolean).join(' • ')}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-border text-muted-foreground">
                      <div>
                        <span className="block text-[10px] uppercase font-bold">RTO</span>
                        <span className="font-semibold text-foreground">{getVehicleRto(v)}</span>
                      </div>
                      <div>
                        <span className="block text-[10px] uppercase font-bold">Engine / Chassis</span>
                        <span className="font-mono text-[11px] text-foreground truncate block">
                          {v.engineNumber || v.chassisNumber ? `${v.engineNumber || ''} / ${v.chassisNumber || ''}` : '—'}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-border flex items-center gap-2">
                      <button
                        onClick={() => router.push(getVehicleMotorQuoteUrl(v))}
                        className="flex-1 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 transition text-center"
                      >
                        Generate Quote
                      </button>
                      <button
                        onClick={() => router.push(`/sales/quotations?vehicleId=${v.id}`)}
                        className="px-3 py-1.5 rounded-lg border bg-card hover:bg-accent text-xs font-semibold transition"
                      >
                        Quotes
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 6. Quotations Tab */}
        {activeTab === 'QUOTATIONS' && (
          <div className="space-y-4">
            {/* Cross-Product Sub-tabs */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b pb-3">
              <div className="flex items-center gap-2 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setQuotationTab('MOTOR')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                    quotationTab === 'MOTOR'
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Car className="h-3.5 w-3.5" />
                  <span>Motor Quotations ({customer.quotations?.length || 0})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuotationTab('HEALTH')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                    quotationTab === 'HEALTH'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <HeartPulse className="h-3.5 w-3.5" />
                  <span>Health Proposals ({healthCases.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuotationTab('LIFE')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                    quotationTab === 'LIFE'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" />
                  <span>Life Proposals ({lifeCases.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setQuotationTab('LOANS')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                    quotationTab === 'LOANS'
                      ? 'bg-amber-600 text-white shadow-xs'
                      : 'border bg-card text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Landmark className="h-3.5 w-3.5" />
                  <span>Loan Applications ({loanCases.length})</span>
                </button>
              </div>

              {quotationTab === 'MOTOR' && (
                <Link
                  href={motorQuoteUrl}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 shadow-xs transition whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Motor Quote</span>
                </Link>
              )}
              {quotationTab === 'HEALTH' && (
                <Link
                  href={`/sales/health-quotations/new?customerId=${customer.id}&contactId=${customer.contactId || customer.id}`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 shadow-xs transition whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Health Proposal</span>
                </Link>
              )}
              {quotationTab === 'LIFE' && (
                <Link
                  href={`/sales/life-quotations/new?customerId=${customer.id}&contactId=${customer.contactId || customer.id}`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 shadow-xs transition whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Life Proposal</span>
                </Link>
              )}
              {quotationTab === 'LOANS' && (
                <Link
                  href={loanApplicationUrl}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 shadow-xs transition whitespace-nowrap"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>New Loan Application</span>
                </Link>
              )}
            </div>

            {quotationTab === 'MOTOR' && (
              (!customer.quotations || customer.quotations.length === 0) ? (
                <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                  <FileSpreadsheet className="h-8 w-8 text-muted-foreground mx-auto" />
                  <h4 className="font-bold text-sm">No Motor Quotations Found</h4>
                  <p className="text-xs text-muted-foreground">Generate a motor quotation from an active lead or registered vehicle.</p>
                </div>
              ) : (
                <div className="rounded-xl border bg-card overflow-hidden shadow-xs">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                      <tr>
                        <th className="px-4 py-3">Quote #</th>
                        <th className="px-4 py-3">Insurer & Plan</th>
                        <th className="px-4 py-3">Type</th>
                        <th className="px-4 py-3">Agent Code</th>
                        <th className="px-4 py-3">Final Premium</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {customer.quotations.map((q: any) => (
                        <tr key={q.id} className="hover:bg-muted/20">
                          <td className="px-4 py-3 font-mono font-bold text-foreground">{q.quotationNumber || q.quotationCode || 'QUOTE'}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-foreground block">{q.insurerName}</span>
                            <span className="text-[11px] text-muted-foreground">{q.planName || 'Standard'}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-primary/10 text-primary">
                              {q.policyType}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-muted-foreground">
                            {q.agentCodeSnapshot || '—'}
                          </td>
                          <td className="px-4 py-3 font-bold text-foreground">
                            {formatCurrency(q.finalPremium ?? q.totalPremium ?? q.netPremium ?? q.basePremium ?? q.premiumAmount)}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              q.status === 'ACCEPTED'
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : 'bg-primary/10 text-primary'
                            }`}>
                              {q.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            {q.status === 'SHARED' && (
                              <button
                                onClick={() => setSelectedQuoteForAcceptance(q)}
                                className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                              >
                                Accept
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {quotationTab === 'HEALTH' && (
              healthCases.length === 0 ? (
                <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                  <HeartPulse className="h-8 w-8 text-emerald-600 mx-auto" />
                  <h4 className="font-bold text-sm">No Health Proposals Found</h4>
                  <p className="text-xs text-muted-foreground">Create a new health insurance proposal for this customer.</p>
                </div>
              ) : (
                <div className="rounded-xl border bg-card overflow-hidden shadow-xs">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                      <tr>
                        <th className="px-4 py-3">Case Code</th>
                        <th className="px-4 py-3">Plan Category</th>
                        <th className="px-4 py-3">Policy Form</th>
                        <th className="px-4 py-3">Members</th>
                        <th className="px-4 py-3">Quotes</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {healthCases.map((hc: any) => (
                        <tr key={hc.id} className="hover:bg-muted/20">
                          <td className="px-4 py-3 font-mono font-bold text-foreground">{hc.caseCode}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-foreground block">{hc.planCategory?.replace(/_/g, ' ') || 'HEALTH'}</span>
                            <span className="text-[11px] text-muted-foreground">{hc.planDetails?.basePlan?.planName || 'Comprehensive'}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/10 text-emerald-600">
                              {hc.policyForm === 'NEW_POLICY' ? 'New Policy' : 'Renewal / Portability'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {hc.members?.length || 1} member(s)
                          </td>
                          <td className="px-4 py-3 font-bold text-foreground">
                            {hc.quotes?.length || 0} quote(s)
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              hc.status === 'ISSUED' || hc.status === 'APPROVED'
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : hc.status === 'QUOTED' || hc.status === 'PAYMENT_DONE'
                                ? 'bg-blue-500/10 text-blue-600'
                                : 'bg-primary/10 text-primary'
                            }`}>
                              {hc.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Link
                              href={`/sales/health-quotations/${hc.id}`}
                              className="px-2.5 py-1 rounded bg-emerald-600/10 text-emerald-600 hover:bg-emerald-600/20 font-bold text-[11px] inline-block"
                            >
                              Open Case
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {quotationTab === 'LIFE' && (
              lifeCases.length === 0 ? (
                <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                  <Shield className="h-8 w-8 text-indigo-600 mx-auto" />
                  <h4 className="font-bold text-sm">No Life Proposals Found</h4>
                  <p className="text-xs text-muted-foreground">Create a new life insurance proposal for this customer.</p>
                </div>
              ) : (
                <div className="rounded-xl border bg-card overflow-hidden shadow-xs">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                      <tr>
                        <th className="px-4 py-3">Case Code</th>
                        <th className="px-4 py-3">Plan Category</th>
                        <th className="px-4 py-3">Policy Form</th>
                        <th className="px-4 py-3">Proposer</th>
                        <th className="px-4 py-3">Premium / Sum Assured</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {lifeCases.map((lc: any) => (
                        <tr key={lc.id} className="hover:bg-muted/20">
                          <td className="px-4 py-3 font-mono font-bold text-foreground">{lc.caseCode}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-foreground block">{lc.planCategory?.replace(/_/g, ' ') || 'TERM LIFE'}</span>
                            <span className="text-[11px] text-muted-foreground">{lc.selectedQuote?.insurerName || 'Life Insurance'}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-500/10 text-indigo-600">
                              {lc.policyForm === 'NEW_POLICY' ? 'New Policy' : 'Renewal'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {lc.contact ? `${lc.contact.firstName} ${lc.contact.lastName || ''}`.trim() : 'Customer'}
                          </td>
                          <td className="px-4 py-3 font-bold text-foreground">
                            {formatCurrency(lc.selectedQuote?.totalPremium ?? lc.selectedQuote?.finalPremium ?? lc.selectedQuote?.basePremium, 'Quote Pending')}
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              lc.status === 'ISSUED' || lc.status === 'APPROVED'
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : lc.status === 'QUOTED' || lc.status === 'PAYMENT_DONE'
                                ? 'bg-blue-500/10 text-blue-600'
                                : 'bg-primary/10 text-primary'
                            }`}>
                              {lc.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Link
                              href={`/sales/life-quotations/${lc.id}`}
                              className="px-2.5 py-1 rounded bg-indigo-600/10 text-indigo-600 hover:bg-indigo-600/20 font-bold text-[11px] inline-block"
                            >
                              Open Case
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {quotationTab === 'LOANS' && (
              loanCases.length === 0 ? (
                <div className="p-12 text-center rounded-xl border bg-card space-y-3">
                  <Landmark className="h-8 w-8 text-amber-600 mx-auto" />
                  <h4 className="font-bold text-sm">No Loan Applications Found</h4>
                  <p className="text-xs text-muted-foreground">Start a new loan application for this customer.</p>
                  <div>
                    <Link
                      href={loanApplicationUrl}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 shadow-xs transition"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Start Loan Application</span>
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border bg-card overflow-hidden shadow-xs">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/50 border-b border-border text-muted-foreground font-semibold">
                      <tr>
                        <th className="px-4 py-3">Case Code</th>
                        <th className="px-4 py-3">Loan Category</th>
                        <th className="px-4 py-3">Employment / Business</th>
                        <th className="px-4 py-3">Monthly Income</th>
                        <th className="px-4 py-3">Facilities</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {loanCases.map((loan: any) => (
                        <tr key={loan.id} className="hover:bg-muted/20">
                          <td className="px-4 py-3 font-mono font-bold text-foreground">{loan.caseCode}</td>
                          <td className="px-4 py-3">
                            <span className="font-bold text-foreground block">{loan.category?.replace(/_/g, ' ') || 'LOAN'}</span>
                            <span className="text-[11px] text-muted-foreground">{loan.occupationType || 'Salaried'}</span>
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {loan.employerBusinessName || '—'}
                          </td>
                          <td className="px-4 py-3 font-bold text-foreground">
                            {formatCurrency(loan.monthlyIncome)}
                          </td>
                          <td className="px-4 py-3 text-muted-foreground">
                            {loan.facilities?.length || 0} facility(ies)
                          </td>
                          <td className="px-4 py-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              loan.status === 'SANCTIONED' || loan.status === 'DISBURSED'
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : loan.status === 'SUBMITTED_TO_LENDER' || loan.status === 'OFFER_RECEIVED'
                                ? 'bg-blue-500/10 text-blue-600'
                                : 'bg-primary/10 text-primary'
                            }`}>
                              {loan.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <Link
                              href={`/sales/loans`}
                              className="px-2.5 py-1 rounded bg-amber-600/10 text-amber-600 hover:bg-amber-600/20 font-bold text-[11px] inline-block"
                            >
                              Open Pipeline
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>
        )}

        {/* 7. Policies Tab */}
        {activeTab === 'POLICIES' && (
          <div className="space-y-4">
            <div>
              <h3 className="font-bold text-base">Active & Historical Policies</h3>
              <p className="text-xs text-muted-foreground">Issued insurance policies under this customer's account.</p>
            </div>

            {(!customer.policies || customer.policies.length === 0) ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <ShieldCheck className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Policies Issued</h4>
                <p className="text-xs text-muted-foreground">Policies appear here once approved and issued by the back-office.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {customer.policies.map((p: any) => (
                  <div key={p.id} className="rounded-xl border bg-card p-4 space-y-3 shadow-xs">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-foreground">{p.policyNumber || 'POLICY-PENDING'}</span>
                        <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                          p.policyType === 'HEALTH'
                            ? 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                            : 'bg-primary/10 text-primary border border-primary/20'
                        }`}>
                          {p.policyType === 'HEALTH' ? 'Health' : 'Motor'}
                        </span>
                      </div>
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-500/10 text-emerald-600">
                        {p.status || 'ACTIVE'}
                      </span>
                    </div>
                    <div>
                      <h4 className="font-bold text-sm">{p.insurerName || 'Insurer'}</h4>
                      <span className="text-xs text-muted-foreground">{p.planName || (p.policyType === 'HEALTH' ? 'Comprehensive Health Policy' : 'Comprehensive Motor Policy')}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 text-xs pt-2 border-t border-border text-muted-foreground">
                      <div>
                        <span className="block text-[10px] uppercase font-bold">Policy Period</span>
                        <span>
                          {p.startDate ? new Date(p.startDate).toLocaleDateString() : '—'} to{' '}
                          {p.endDate ? new Date(p.endDate).toLocaleDateString() : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="block text-[10px] uppercase font-bold">Total Premium</span>
                        <span className="font-bold text-foreground">
                          {formatCurrency(p.finalPremium ?? p.premiumAmount ?? p.totalPremium, '₹0')}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t border-border text-xs">
                      <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                        {p.payments?.length ? (
                          <span className="font-semibold text-emerald-600">✓ {p.payments.length} Payment(s)</span>
                        ) : null}
                        {p.renewals?.length ? (
                          <span className="font-semibold text-primary">• {p.renewals.length} Renewal(s)</span>
                        ) : null}
                        {p.documents?.length ? (
                          <span>• {p.documents.length} Doc(s)</span>
                        ) : null}
                      </div>
                      <Link
                        href={`/policies/${p.id}`}
                        className="inline-flex items-center gap-1 text-primary hover:text-primary/80 font-bold text-xs"
                      >
                        <span>View Policy</span>
                        <ExternalLink className="h-3 w-3" />
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 8. Leads Tab */}
        {activeTab === 'LEADS' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-bold text-base">Pipeline Opportunities & Leads</h3>
                <p className="text-xs text-muted-foreground">Track lead progression through the finite state lifecycle.</p>
              </div>
              <button
                onClick={() => setShowNewLeadModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-bold"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Lead</span>
              </button>
            </div>

            {(!customer.leads || customer.leads.length === 0) ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <TrendingUp className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Leads in Pipeline</h4>
                <p className="text-xs text-muted-foreground">Create a new lead to begin quotation and conversion.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {customer.leads.map((l: any) => (
                  <div
                    key={l.id}
                    onClick={() => router.push(`/crm/leads/${l.id}`)}
                    className="p-4 rounded-xl border bg-card hover:bg-accent/30 cursor-pointer flex items-center justify-between gap-4 transition shadow-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-foreground">{l.leadCode || 'LEAD'}</span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-primary/10 text-primary">
                          {l.status}
                        </span>
                      </div>
                      <h4 className="font-bold text-sm">{l.title}</h4>
                      <p className="text-xs text-muted-foreground">Created on {new Date(l.createdAt).toLocaleDateString()}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground" />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 9. Tasks Tab */}
        {activeTab === 'TASKS' && (
          <div className="space-y-4">
            <div>
              <h3 className="font-bold text-base">Operational Tasks & Follow-ups</h3>
              <p className="text-xs text-muted-foreground">Tasks linked to this customer account across renewals, inspections, and follow-ups.</p>
            </div>

            {(!customer.tasks || customer.tasks.length === 0) ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <Clock className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Pending Tasks</h4>
                <p className="text-xs text-muted-foreground">All operational tasks for this customer are up to date.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {customer.tasks.map((t: any) => (
                  <div
                    key={t.id}
                    className="p-4 rounded-xl border bg-card flex items-center justify-between gap-4 shadow-xs"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-foreground">{t.taskCode}</span>
                        <span className={`px-2 py-0.5 rounded text-[9px] font-bold uppercase ${
                          t.priority === 'URGENT'
                            ? 'bg-rose-500/10 text-rose-600'
                            : t.priority === 'HIGH'
                            ? 'bg-amber-500/10 text-amber-600'
                            : 'bg-muted text-muted-foreground'
                        }`}>
                          {t.priority}
                        </span>
                        <span className="px-2 py-0.5 rounded text-[9px] font-black uppercase bg-primary/10 text-primary">
                          {t.status}
                        </span>
                      </div>
                      <h4 className="font-bold text-sm">{t.title}</h4>
                      {t.description && <p className="text-xs text-muted-foreground">{t.description}</p>}
                    </div>

                    {t.status !== 'COMPLETED' && (
                      <button
                        onClick={() => completeTaskMutation.mutate(t.id)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border bg-card hover:bg-emerald-50 text-xs font-bold text-emerald-700 transition"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Complete</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 10. Claims Tab */}
        {activeTab === 'CLAIMS' && (
          <div className="space-y-4">
            <div>
              <h3 className="font-bold text-base">Insurance Claims History</h3>
              <p className="text-xs text-muted-foreground">All motor and general claims filed under this customer.</p>
            </div>

            {(!customer.claims || customer.claims.length === 0) ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <FileText className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Claims Recorded</h4>
                <p className="text-xs text-muted-foreground">Zero claims filed under this customer account.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {customer.claims.map((c: any) => (
                  <div key={c.id} className="p-4 rounded-xl border bg-card flex items-center justify-between gap-4 shadow-xs">
                    <div>
                      <span className="font-mono text-xs font-bold">{c.claimNumber}</span>
                      <h4 className="font-bold text-sm mt-1">{c.reason || 'Motor Claim'}</h4>
                      <p className="text-xs text-muted-foreground">Incident Date: {c.incidentDate ? new Date(c.incidentDate).toLocaleDateString() : '—'}</p>
                    </div>
                    <div className="text-right">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-primary/10 text-primary">
                        {c.status}
                      </span>
                      <div className="text-sm font-bold mt-1">{formatCurrency(c.claimAmount, '₹0')}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 11. Payments & Receipts Ledger Tab */}
        {activeTab === 'PAYMENTS' && (
          <div className="space-y-4">
            <div>
              <h3 className="font-bold text-base">Payments & Receipts Ledger</h3>
              <p className="text-xs text-muted-foreground">Reconciled customer receipts, policy premium payments, and financial settlement records.</p>
            </div>

            {/* Financial Overview Metrics */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3.5 rounded-xl border bg-card space-y-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground">Total Paid / Receipts</span>
                <div className="font-black text-emerald-600 text-sm">
                  {formatCurrency(reconciledLedger.totalAmount, '₹0')}
                </div>
                <span className="text-[10px] text-muted-foreground font-semibold">Authoritative collected premium</span>
              </div>
              <div className="p-3.5 rounded-xl border bg-card space-y-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground">Receipts Issued</span>
                <div className="font-black text-foreground text-sm">
                  {reconciledLedger.receiptCount}
                </div>
                <span className="text-[10px] text-muted-foreground font-semibold">Official double-entry receipts</span>
              </div>
              <div className="p-3.5 rounded-xl border bg-card space-y-1">
                <span className="text-[10px] font-bold uppercase text-muted-foreground">Policy Reconciliations</span>
                <div className="font-black text-primary text-sm">
                  {reconciledLedger.paymentCount}
                </div>
                <span className="text-[10px] text-muted-foreground font-semibold">Linked policy payment records</span>
              </div>
            </div>

            {/* Ledger Items */}
            {reconciledLedger.items.length === 0 ? (
              <div className="p-12 text-center rounded-xl border bg-card space-y-2">
                <CreditCard className="h-8 w-8 text-muted-foreground mx-auto" />
                <h4 className="font-bold text-sm">No Payment Records Found</h4>
                <p className="text-xs text-muted-foreground">Payments and official receipts appear here once premiums are settled.</p>
              </div>
            ) : (
              <div className="rounded-xl border bg-card overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-muted/40 text-[10px] text-muted-foreground font-bold border-b uppercase">
                        <th className="p-3">Date</th>
                        <th className="p-3">Record / Ref</th>
                        <th className="p-3">Policy / Plan</th>
                        <th className="p-3">Mode</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">Amount</th>
                        <th className="p-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {reconciledLedger.items.map((item: any) => (
                        <tr key={item.id} className="hover:bg-accent/40">
                          <td className="p-3 whitespace-nowrap text-muted-foreground">
                            {item.date ? new Date(item.date).toLocaleDateString('en-IN') : '—'}
                          </td>
                          <td className="p-3 font-mono font-bold text-foreground">
                            <div>{item.refNumber}</div>
                            {item.subRef && <div className="text-[10px] text-muted-foreground font-normal">{item.subRef}</div>}
                          </td>
                          <td className="p-3 text-muted-foreground">
                            <span className="font-mono text-xs font-semibold">{item.policyDisplay}</span>
                            {item.insurerName && <div className="text-[10px] text-muted-foreground">{item.insurerName}</div>}
                          </td>
                          <td className="p-3 uppercase font-semibold text-muted-foreground">
                            {item.paymentMethod || 'ONLINE'}
                          </td>
                          <td className="p-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              item.status === 'CLEARED' || item.status === 'SUCCESS' || item.status === 'PAID'
                                ? 'bg-emerald-500/10 text-emerald-600'
                                : 'bg-primary/10 text-primary'
                            }`}>
                              {item.status || 'CLEARED'}
                            </span>
                          </td>
                          <td className="p-3 text-right font-mono font-bold text-foreground">
                            {formatCurrency(item.amount, '₹0')}
                          </td>
                          <td className="p-3 text-right">
                            <div className="flex items-center justify-end gap-2">
                              <span className={`text-[10px] font-bold ${item.badgeClass}`}>
                                {item.badgeLabel}
                              </span>
                              {item.policyId ? (
                                <Link
                                  href={`/policies/${item.policyId}`}
                                  className="inline-flex items-center gap-1 text-primary hover:underline font-bold text-[11px]"
                                >
                                  View Policy <ExternalLink className="h-3 w-3" />
                                </Link>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Edit Customer Profile Modal */}
        {showEditModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
            <div className="w-full max-w-lg rounded-2xl border bg-card p-6 shadow-xl space-y-5 animate-in fade-in zoom-in-95">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold">Edit Customer Profile</h3>
                  <p className="text-xs text-muted-foreground">Update permanent record for {customer.customerCode}</p>
                </div>
                <button
                  onClick={() => setShowEditModal(false)}
                  className="p-1 rounded-lg hover:bg-muted text-muted-foreground"
                >
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="font-semibold block mb-1">First Name *</label>
                  <input
                    type="text"
                    value={editFormData.firstName || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, firstName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Last Name</label>
                  <input
                    type="text"
                    value={editFormData.lastName || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, lastName: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>

                <div>
                  <label className="font-semibold block mb-1">Mobile (10 digits) *</label>
                  <input
                    type="text"
                    value={editFormData.mobile || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, mobile: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                  />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Alternative Mobile (Optional)</label>
                  <input
                    type="text"
                    maxLength={10}
                    placeholder="10-digit alternative number"
                    value={editFormData.alternatePhone || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, alternatePhone: e.target.value.replace(/\D/g, '').slice(0, 10) })}
                    className={`w-full px-3 py-2 rounded-lg border bg-background font-mono ${
                      editFormData.alternatePhone && editFormData.alternatePhone.replace(/\D/g, '').length !== 10
                        ? 'border-red-400'
                        : ''
                    }`}
                  />
                  {editFormData.alternatePhone && editFormData.alternatePhone.replace(/\D/g, '').length !== 10 && (
                    <p className="text-[10px] text-red-500 mt-0.5">Alternative mobile must be 10 digits</p>
                  )}
                </div>
                <div className="col-span-2">
                  <label className="font-semibold block mb-1">Email</label>
                  <input
                    type="email"
                    value={editFormData.email || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, email: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>

                <div>
                  <label className="font-semibold block mb-1">PAN Number</label>
                  <input
                    type="text"
                    value={editFormData.panNumber || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, panNumber: e.target.value.toUpperCase() })}
                    className="w-full px-3 py-2 rounded-lg border bg-background font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="font-semibold block mb-1">Aadhaar Number</label>
                  <input
                    type="text"
                    value={editFormData.aadhaarNumber || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, aadhaarNumber: e.target.value.replace(/\D/g, '').slice(0, 12) })}
                    className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                  />
                </div>

                <div className="col-span-2">
                  <label className="font-semibold block mb-1">Address Line</label>
                  <input
                    type="text"
                    value={editFormData.addressLine1 || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, addressLine1: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>

                <div>
                  <label className="font-semibold block mb-1">PIN Code (6 digits)</label>
                  <div className="relative">
                    <input
                      type="text"
                      maxLength={6}
                      value={editFormData.pincode || ''}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setEditFormData({ ...editFormData, pincode: val });
                        lookupPincode(val);
                      }}
                      placeholder="560001"
                      className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                    />
                    {isPincodeLoading && (
                      <div className="absolute right-2.5 top-2.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="font-semibold block mb-1">City</label>
                  <input
                    type="text"
                    value={editFormData.city || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, city: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>

                <div className="col-span-2">
                  <label className="font-semibold block mb-1">State</label>
                  <input
                    type="text"
                    value={editFormData.state || ''}
                    onChange={(e) => setEditFormData({ ...editFormData, state: e.target.value })}
                    className="w-full px-3 py-2 rounded-lg border bg-background"
                  />
                </div>

                {pincodeInfoMessage && (
                  <div className="col-span-2">
                    <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight">
                      {pincodeInfoMessage}
                    </p>
                  </div>
                )}
                {isPincodeKarnataka && (
                  <div className="col-span-2">
                    <p className="text-[10px] text-emerald-600 dark:text-emerald-400 leading-tight font-medium">
                      ✓ Karnataka PIN code detected. City & State auto-populated.
                    </p>
                  </div>
                )}

                <div className="col-span-2 flex items-center gap-2 pt-2">
                  <input
                    type="checkbox"
                    id="vip-check"
                    checked={editFormData.isVip || false}
                    onChange={(e) => setEditFormData({ ...editFormData, isVip: e.target.checked })}
                    className="rounded border-border"
                  />
                  <label htmlFor="vip-check" className="font-semibold cursor-pointer select-none">
                    Mark as VIP Customer (Priority Processing)
                  </label>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-4 border-t border-border">
                <button
                  onClick={() => setShowEditModal(false)}
                  className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  onClick={() => updateMutation.mutate(editFormData)}
                  disabled={
                    updateMutation.isPending ||
                    !editFormData.firstName ||
                    !editFormData.mobile ||
                    Boolean(
                      editFormData.alternatePhone &&
                        editFormData.alternatePhone.replace(/\D/g, '').length !== 10,
                    )
                  }
                  className="px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 disabled:opacity-50"
                >
                  {updateMutation.isPending ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
      {showNewLeadModal && (
        <NewLeadModal
          isOpen={true}
          onClose={() => setShowNewLeadModal(false)}
          defaultContactId={customer?.contactId || undefined}
          defaultCustomerId={customer?.id}
          defaultName={fullName}
          defaultPhone={customer?.mobile || ''}
        />
      )}
      {selectedQuoteForAcceptance && (
        <CustomerAcceptanceDialog
          isOpen={true}
          quotation={selectedQuoteForAcceptance}
          isLoading={acceptQuoteMutation.isPending}
          onClose={() => setSelectedQuoteForAcceptance(null)}
          onConfirm={(evidence) =>
            acceptQuoteMutation.mutate({
              quoteId: selectedQuoteForAcceptance.id,
              evidence,
            })
          }
        />
      )}
    </AppShell>
  );
}
