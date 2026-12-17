'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AppShell } from '../../../components/layout/app-shell';
import {
  UserCheck,
  Plus,
  Search,
  AlertTriangle,
  ExternalLink,
  ShieldCheck,
  Car,
  FileText,
  Star,
  Phone,
  Mail,
  Loader2,
  X,
} from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  customerRepository,
  Customer,
} from '../../../repositories/customer.repository';
import { toast } from 'sonner';
import { adminRepository } from '../../../repositories/admin.repository';
import { apiClient } from '../../../lib/api-client';
import { ClickToCallButton } from '../../../components/telephony/ClickToCallButton';
import { usePincodeLookup } from '../../../hooks/usePincodeLookup';
import {
  customerEditRequestsRepository,
  CustomerEditRequestItem,
} from '../../../repositories/customer-edit-requests.repository';
import { EditRequestsComparisonTable } from '../../../components/customer/EditRequestsComparisonTable';
import { useAuthStore } from '../../../store/auth-store';
import { CheckCircle2, RefreshCw } from 'lucide-react';

export default function CustomersPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showMyRequestsModal, setShowMyRequestsModal] = useState(false);

  // Form State
  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    mobile: '',
    email: '',
    panNumber: '',
    aadhaarNumber: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: '',
    pincode: '',
    isVip: false,
    isOldCustomer: false,
    agentId: '',
    externalAgentCode: '',
    agentCodeSystem: '',
  });

  const {
    isLoading: isPincodeLoading,
    infoMessage: pincodeInfoMessage,
    isKarnataka: isPincodeKarnataka,
    lookupPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setFormData((prev) => ({ ...prev, city, state }));
    },
  });

  // Soft Duplicate Checking
  const [checkingDuplicates, setCheckingDuplicates] = useState(false);
  const [duplicateMatches, setDuplicateMatches] = useState<any[]>([]);

  // Fetch Customers
  const { data, isLoading } = useQuery({
    queryKey: ['customers-list', page, search],
    queryFn: () =>
      customerRepository.getCustomers({
        page,
        limit: 20,
        search: search.trim() || undefined,
      }),
    staleTime: 30_000,
  });

  const customers = data?.data || [];
  const total = (data as any)?.meta?.total ?? data?.total ?? 0;
  const totalPages = (data as any)?.meta?.totalPages ?? data?.totalPages ?? 1;

  const { data: availableUsers = [] } = useQuery({
    queryKey: ['customer-agent-options'],
    queryFn: async () => {
      const result = await adminRepository.getUsers({ status: 'ACTIVE', limit: 100 });
      const rows = Array.isArray(result) ? result : (result as any)?.data || (result as any)?.items || [];
      return rows.filter((row: any) => {
        const roleCode = typeof row.role === 'string' ? row.role : row.role?.code;
        return String(roleCode || '').toUpperCase() === 'AGENT' && row.agentProfile?.id;
      });
    },
    staleTime: 60_000,
  });

  const externalAgentLookup = useQuery({
    queryKey: ['customer-external-agent-resolution', formData.externalAgentCode.trim(), formData.agentCodeSystem.trim().toUpperCase()],
    queryFn: async () => (await apiClient.get('/agents/external-codes/resolve', {
      params: {
        identifier: formData.externalAgentCode.trim(),
        identifierType: 'EXTERNAL_CODE',
        codeSystem: formData.agentCodeSystem.trim().toUpperCase(),
      },
    })).data,
    enabled: false,
    retry: false,
  });

  const { data: myEditRequestsRes, isLoading: isLoadingMyRequests } = useQuery({
    queryKey: ['my-edit-requests'],
    queryFn: () => customerEditRequestsRepository.getMyEditRequests({ limit: 50 }),
    enabled: showMyRequestsModal,
    staleTime: 15_000,
  });

  const { data: unreadEditAlerts = [] } = useQuery<any[]>({
    queryKey: ['notifications-unread'],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/notifications/unread');
        const list = Array.isArray(res.data) ? res.data : [];
        return list.filter((n: any) => n.entityType === 'CUSTOMER_EDIT_REQUEST');
      } catch {
        return [];
      }
    },
    enabled: isAuthenticated,
    staleTime: 30_000,
  });

  const dismissAlertMutation = useMutation({
    mutationFn: (id: string) => apiClient.patch(`/notifications/${id}/read`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications-unread'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications-count'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
  });

  // Debounced soft duplicate check
  useEffect(() => {
    const cleanMobile = formData.mobile.replace(/\D/g, '');
    if (cleanMobile.length === 10 || (formData.email && formData.email.includes('@'))) {
      setCheckingDuplicates(true);
      const timer = setTimeout(async () => {
        try {
          const res = await customerRepository.checkDuplicate({
            mobile: cleanMobile.length === 10 ? cleanMobile : undefined,
            email: formData.email.trim() || undefined,
          });
          setDuplicateMatches(res.matches || []);
        } catch {
          // ignore soft check error
        } finally {
          setCheckingDuplicates(false);
        }
      }, 500);
      return () => clearTimeout(timer);
    } else {
      setDuplicateMatches([]);
    }
  }, [formData.mobile, formData.email]);

  // Create Mutation
  const createMutation = useMutation({
    mutationFn: (acknowledge: boolean) =>
      customerRepository.createCustomer({
        ...formData,
        mobile: formData.mobile.replace(/\D/g, '').slice(-10),
        // Normalize empty strings to undefined so DTO optional validators pass
        email: formData.email.trim() || undefined,
        panNumber: formData.panNumber.trim() || undefined,
        aadhaarNumber: formData.aadhaarNumber.trim() || undefined,
        addressLine1: formData.addressLine1.trim() || undefined,
        addressLine2: formData.addressLine2.trim() || undefined,
        city: formData.city.trim() || undefined,
        state: formData.state.trim() || undefined,
        pincode: formData.pincode.trim() || undefined,
        agentId: formData.agentId || undefined,
        externalAgentCode: formData.externalAgentCode.trim() || undefined,
        agentCodeSystem: formData.agentCodeSystem.trim().toUpperCase() || undefined,
        acknowledgeDuplicate: acknowledge,
      }),
    onSuccess: (res) => {
      if (res.duplicateWarning && !res.customer) {
        toast.error(res.message || 'This entry is already used. Duplicate mobile or email is not allowed.');
        setDuplicateMatches(res.matches || []);
      } else {
        const code = res.customer?.customerCode || '';
        toast.success("Customer " + code + " created successfully!");
        setShowAddModal(false);
        setFormData({
          firstName: '',
          lastName: '',
          mobile: '',
          email: '',
          panNumber: '',
          aadhaarNumber: '',
          addressLine1: '',
          addressLine2: '',
          city: '',
          state: '',
          pincode: '',
          isVip: false,
          isOldCustomer: false,
          agentId: '',
          externalAgentCode: '',
          agentCodeSystem: '',
        });
        setDuplicateMatches([]);
        queryClient.invalidateQueries({ queryKey: ['customers-list'] });
        if (res.customer?.id) {
          router.push("/crm/customers/" + res.customer.id);
        }
      }
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'This entry is already used.');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (duplicateMatches.length > 0) {
      return toast.error('This entry is already used. A customer with this mobile or email is already registered.');
    }
    if (formData.agentId && formData.externalAgentCode.trim()) {
      return toast.error('Choose a registered Agent or resolve an external code, not both.');
    }
    if (formData.agentCodeSystem.trim() && !formData.externalAgentCode.trim()) {
      return toast.error('External Agent Code is required with a code system.');
    }
    if (formData.externalAgentCode.trim()) {
      const resolved = externalAgentLookup.data;
      const matchesCurrentInput =
        resolved?.identifier?.value === formData.externalAgentCode.trim() &&
        resolved?.identifier?.codeSystem === formData.agentCodeSystem.trim().toUpperCase();
      if (!matchesCurrentInput) {
        return toast.error('Resolve the external Agent code before creating this customer.');
      }
    }
    if (!formData.firstName.trim()) {
      return toast.error('First name is required');
    }
    const cleanMobile = formData.mobile.replace(/\D/g, '');
    if (!/^[6-9]\d{9}$/.test(cleanMobile)) {
      return toast.error('Please enter a valid 10-digit Indian mobile number (6-9)');
    }
    createMutation.mutate(false);
  };

  return (
    <AppShell>
      <div className="space-y-6 p-6 text-foreground">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-center">
          <div>
            <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-primary" />
              Customer Directory
            </h1>
            <p className="text-xs text-muted-foreground">
              Permanent customer records, soft deduplication signals, and cross-portfolio views
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMyRequestsModal(true)}
              className="flex items-center space-x-1.5 px-3.5 py-2 text-xs font-bold rounded-lg border bg-card hover:bg-accent transition-colors"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>My Edit Requests</span>
              {unreadEditAlerts.length > 0 && (
                <span className="ml-1 px-1.5 py-0.2 rounded-full bg-emerald-600 text-white text-[10px] font-black">
                  {unreadEditAlerts.length}
                </span>
              )}
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              className="flex items-center space-x-1 px-4 py-2 text-xs font-bold rounded-lg bg-primary text-primary-foreground shadow hover:bg-primary/90 transition-colors"
            >
              <Plus className="h-4 w-4" />
              Add Customer
            </button>
          </div>
        </div>

        {/* Unread Edit Request Review Alerts */}
        {unreadEditAlerts.length > 0 && (
          <div className="space-y-2">
            {unreadEditAlerts.slice(0, 3).map((alert: any) => {
              const isRejected = alert.color === 'rose';
              return (
                <div
                  key={alert.id}
                  className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs ${
                    isRejected
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-900 dark:text-rose-200'
                      : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-900 dark:text-emerald-200'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <CheckCircle2
                      className={`h-4 w-4 mt-0.5 shrink-0 ${
                        isRejected ? 'text-rose-600' : 'text-emerald-600'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="font-bold">{alert.title}</div>
                      <p className="text-[11px] opacity-90">{alert.message}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {alert.actionUrl && (
                      <Link
                        href={alert.actionUrl}
                        onClick={() => dismissAlertMutation.mutate(alert.id)}
                        className="px-2.5 py-1 rounded-lg bg-background/80 border font-bold hover:bg-background"
                      >
                        View
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => dismissAlertMutation.mutate(alert.id)}
                      className="px-2.5 py-1 rounded-lg border border-current/20 font-semibold hover:bg-background/50"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Filter Bar */}
        <div className="flex items-center gap-3 rounded-xl border bg-card p-3 shadow-sm">
          <Search className="h-4 w-4 text-muted-foreground ml-2" />
          <input
            type="text"
            placeholder="Search by customer name, code (CUST-XXXXXX), phone, email, or city..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="w-full bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="text-xs text-muted-foreground hover:text-foreground px-2 py-1"
            >
              Clear
            </button>
          )}
        </div>

        {/* Customer Table */}
        <div className="border rounded-xl overflow-hidden bg-card text-xs transition-opacity">
          <table className="w-full text-left border-collapse">
            <thead className="bg-muted/40 text-[10px] text-muted-foreground font-bold border-b uppercase">
              <tr>
                <th className="px-6 py-3.5">Customer Code</th>
                <th className="px-6 py-3.5">Name</th>
                <th className="px-6 py-3.5">Contact Details</th>
                <th className="px-6 py-3.5">Location</th>
                <th className="px-6 py-3.5 text-center">Portfolio</th>
                <th className="px-6 py-3.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    <Loader2 className="mx-auto h-6 w-6 animate-spin text-primary mb-2" />
                    Loading customers...
                  </td>
                </tr>
              ) : customers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-4 text-center text-muted-foreground">
                    No customer records found. Click &quot;Add Customer&quot; to create one.
                  </td>
                </tr>
              ) : (
                customers.map((c: Customer) => (
                  <tr
                    key={c.id}
                    onClick={() => router.push("/crm/customers/" + c.id)}
                    className="cursor-pointer transition hover:bg-accent/40"
                  >
                    <td className="p-3 font-mono font-bold text-primary">
                      {c.customerCode}
                    </td>
                    <td className="p-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold">
                          {c.firstName} {c.lastName || ''}
                        </span>
                        {c.isVip && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 border border-amber-200">
                            <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                            VIP
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="p-3">
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 text-[11px] text-foreground">
                          <Phone className="h-3.5 w-3.5 text-slate-400" />
                          +91 {c.mobile}
                        </div>
                        {c.email && (
                          <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground font-mono">
                            <Mail className="h-3.5 w-3.5 text-slate-400" />
                            {c.email}
                          </div>
                        )}
                      </div>
                    </td>
                    <td className="p-3 text-[11px] text-muted-foreground">
                      {c.city ? (c.city + (c.state ? ", " + c.state : '')) : '?'}
                    </td>
                    <td className="p-3">
                      <div className="flex items-center justify-center gap-2 text-[10px]">
                        <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 font-medium text-blue-700">
                          <FileText className="h-3 w-3" />
                          {c._count?.leads || 0} Leads
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 px-2 py-1 font-medium text-emerald-700">
                          <ShieldCheck className="h-3 w-3" />
                          {c._count?.policies || 0} Policies
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-purple-50 px-2 py-1 font-medium text-purple-700">
                          <Car className="h-3 w-3" />
                          {c._count?.vehicles || 0} Vehicles
                        </span>
                      </div>
                    </td>
                    <td className="p-3 text-right">
                      <div className="inline-flex items-center gap-3">
                      {c.mobile && <ClickToCallButton target="customer" id={c.id} compact />}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push("/crm/customers/" + c.id);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-primary hover:text-primary/80"
                      >
                        View 360
                        <ExternalLink className="h-3.5 w-3.5" />
                      </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t p-3 bg-muted/40 text-[11px] text-muted-foreground">
              <span>
                Showing Page {page} of {totalPages} ({total} Total Customers)
              </span>
              <div className="flex gap-2">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border px-2.5 py-1 hover:bg-background disabled:opacity-50 text-foreground"
                >
                  Previous
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="rounded border px-2.5 py-1 hover:bg-background disabled:opacity-50 text-foreground"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Add Customer Modal with Soft Duplicate Intelligence */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
          <div className="relative w-full max-w-xl rounded-2xl bg-card border p-6 shadow-2xl">
            <button
              onClick={() => setShowAddModal(false)}
              className="absolute right-4 top-4 text-muted-foreground hover:text-foreground"
            >
              <X className="h-5 w-5" />
            </button>

            <h2 className="text-xl font-bold text-foreground flex items-center gap-2">
              <UserCheck className="h-5 w-5 text-primary" />
              Add Customer
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Creates a permanent customer entity with real-time soft duplicate detection
            </p>

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">First Name *</label>
                  <input
                    type="text"
                    required
                    value={formData.firstName}
                    onChange={(e) => setFormData({ ...formData, firstName: e.target.value })}
                    placeholder="e.g. Rajesh"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">Last Name</label>
                  <input
                    type="text"
                    value={formData.lastName}
                    onChange={(e) => setFormData({ ...formData, lastName: e.target.value })}
                    placeholder="e.g. Sharma"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>
              </div>

              <div className="rounded-xl border bg-muted/20 p-3 space-y-3">
                <label className="block text-xs font-bold text-muted-foreground">
                  Assigned Agent (optional)
                  <select
                    value={formData.agentId}
                    onChange={(e) => setFormData({ ...formData, agentId: e.target.value, externalAgentCode: '', agentCodeSystem: '' })}
                    className="mt-1 w-full rounded-lg border bg-background p-2.5 text-xs font-normal text-foreground"
                  >
                    <option value="">No Agent selected</option>
                    {availableUsers.map((agent: any) => (
                      <option key={agent.agentProfile.id} value={agent.agentProfile.id}>
                        {agent.firstName} {agent.lastName || ''} · {agent.agentCode || 'Client code not registered'}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_160px_auto] gap-2">
                  <label className="block text-xs font-bold text-muted-foreground">
                    Client Agent Code
                    <input
                      value={formData.externalAgentCode}
                      onChange={(e) => setFormData({ ...formData, externalAgentCode: e.target.value, agentId: '' })}
                      placeholder="Enter the client's code"
                      maxLength={100}
                      className="mt-1 w-full rounded-lg border bg-background p-2.5 text-xs font-mono font-normal text-foreground"
                    />
                  </label>
                  <label className="block text-xs font-bold text-muted-foreground">
                    Code System
                    <input
                      value={formData.agentCodeSystem}
                      onChange={(e) => setFormData({ ...formData, agentCodeSystem: e.target.value.toUpperCase() })}
                      placeholder="Client code system"
                      maxLength={50}
                      className="mt-1 w-full rounded-lg border bg-background p-2.5 text-xs font-mono font-normal text-foreground"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={externalAgentLookup.isFetching || !formData.externalAgentCode.trim() || !formData.agentCodeSystem.trim()}
                    onClick={async () => {
                      const result = await externalAgentLookup.refetch();
                      if (result.data?.agent) {
                        toast.success(`Resolved to ${result.data.agent.name} (${result.data.agent.clientCode || result.data.identifier.value})`);
                      } else if (result.error) {
                        toast.error((result.error as any).response?.data?.message || 'Agent code could not be resolved');
                      }
                    }}
                    className="self-end rounded-lg border px-3 py-2.5 text-xs font-semibold hover:bg-background disabled:opacity-50"
                  >
                    {externalAgentLookup.isFetching ? 'Resolving…' : 'Resolve code'}
                  </button>
                </div>
                {externalAgentLookup.data?.agent && (
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs">
                    <span className="font-semibold">{externalAgentLookup.data.agent.name}</span>
                    <span className="text-muted-foreground"> · Client code {externalAgentLookup.data.identifier.codeSystem}:{externalAgentLookup.data.identifier.value}</span>
                  </div>
                )}
                {externalAgentLookup.isError && (
                  <p className="text-xs text-destructive">This code is unresolved, inactive, outside its effective dates, or not verified. Resolve a valid identifier before creating an assigned customer.</p>
                )}
                <p className="text-[11px] text-muted-foreground">Select a registered Agent or resolve a verified external code. Assignment is stored against the canonical Agent and its source identifier.</p>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">
                    Mobile Number * (10 Digits)
                    {checkingDuplicates && (
                      <Loader2 className="inline ml-2 h-3 w-3 animate-spin text-muted-foreground" />
                    )}
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={10}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                      setFormData({ ...formData, mobile: val });
                    }}
                    value={formData.mobile}
                    placeholder="e.g. 9876543210"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs font-mono focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">Email Address</label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    placeholder="e.g. rajesh@example.com"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-muted-foreground mb-1">Address Line 1 *</label>
                <input
                  type="text"
                  required
                  value={formData.addressLine1}
                  onChange={(e) => setFormData({ ...formData, addressLine1: e.target.value })}
                  placeholder="Plot/Flat, Building Name, Street"
                  className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-muted-foreground mb-1">Address Line 2 (Optional)</label>
                <input
                  type="text"
                  value={formData.addressLine2}
                  onChange={(e) => setFormData({ ...formData, addressLine2: e.target.value })}
                  placeholder="Area, Landmark"
                  className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">PIN Code (6 digits) *</label>
                  <div className="relative">
                    <input
                      type="text"
                      required
                      maxLength={6}
                      value={formData.pincode}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                        setFormData({ ...formData, pincode: val });
                        lookupPincode(val);
                      }}
                      placeholder="560001"
                      className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs font-mono font-bold focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                    />
                    {isPincodeLoading && (
                      <div className="absolute right-2.5 top-3.5">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                      </div>
                    )}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">City *</label>
                  <input
                    type="text"
                    required
                    value={formData.city}
                    onChange={(e) => setFormData({ ...formData, city: e.target.value })}
                    placeholder="e.g. Bengaluru"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-muted-foreground mb-1">State *</label>
                  <input
                    type="text"
                    required
                    value={formData.state}
                    onChange={(e) => setFormData({ ...formData, state: e.target.value })}
                    placeholder="e.g. Karnataka"
                    className="mt-1 w-full rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary focus:outline-none p-2.5"
                  />
                </div>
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

              <div>
                <label className="block text-xs font-bold text-muted-foreground mb-1">Country</label>
                <input
                  type="text"
                  disabled
                  value="India"
                  className="mt-1 w-full rounded-lg border bg-muted text-muted-foreground text-xs p-2.5 cursor-not-allowed"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="isVip"
                  checked={formData.isVip}
                  onChange={(e) => setFormData({ ...formData, isVip: e.target.checked })}
                  className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                />
                <label htmlFor="isVip" className="text-xs font-bold text-muted-foreground cursor-pointer">
                  Mark as High-Priority / VIP Customer
                </label>
              </div>

              <div className="space-y-0.5 pt-1">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    id="isOldCustomer"
                    checked={formData.isOldCustomer}
                    onChange={(e) => setFormData({ ...formData, isOldCustomer: e.target.checked })}
                    className="h-4 w-4 rounded border-slate-300 text-primary-600 focus:ring-primary-500"
                  />
                  <label htmlFor="isOldCustomer" className="text-xs font-bold text-muted-foreground cursor-pointer">
                    Old Customer
                  </label>
                </div>
                <p className="pl-6 text-[11px] text-muted-foreground">
                  Marks this customer as an existing / old customer on their profile (tick Old Customer on Motor Quotation Step 1 to skip expired-policy inspection).
                </p>
              </div>

              {/* Duplicate Error Warning Card */}
              {duplicateMatches.length > 0 && (
                <div className="rounded-xl border border-rose-300 bg-rose-50/80 p-4 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-bold text-rose-900">
                    <AlertTriangle className="h-4 w-4 text-rose-600 flex-shrink-0" />
                    This Entry is Already Used
                  </div>
                  <p className="text-xs text-rose-800">
                    A customer with this mobile number or email address is already registered in the system. Duplicate entries are strictly not allowed. You can open the existing profile below:
                  </p>
                  <div className="space-y-1.5">
                    {duplicateMatches.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between rounded-lg bg-white p-2.5 border border-rose-200 text-xs"
                      >
                        <div>
                          <span className="font-semibold text-slate-900">{m.firstName} {m.lastName || ''}</span>
                          <span className="ml-2 font-mono text-slate-500">({m.customerCode})</span>
                          <div className="text-[11px] text-slate-500">
                            Mobile: <span className="font-mono font-medium">{m.mobile}</span> {m.email ? `| Email: ${m.email}` : ''}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {m.activePoliciesCount} Policies | {m.activeLeadsCount} Leads | {m.city || 'No city'}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setShowAddModal(false);
                            router.push("/crm/customers/" + m.id);
                          }}
                          className="inline-flex items-center gap-1 rounded bg-rose-100 px-2.5 py-1 text-xs font-medium text-rose-800 hover:bg-rose-200"
                        >
                          View Existing Profile
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Modal Actions */}
              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border px-4 py-2 text-xs font-semibold text-muted-foreground hover:bg-accent"
                >
                  Cancel
                </button>
                {duplicateMatches.length > 0 ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-1.5 rounded-lg bg-rose-100 text-rose-700 border border-rose-200 px-4 py-2 text-xs font-semibold cursor-not-allowed opacity-90"
                  >
                    Entry Already Exists (Cannot Save)
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={createMutation.isPending}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:bg-primary/90 shadow"
                  >
                    {createMutation.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    Save Customer
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Submitted Edit Requests History Modal (Agent / Backoffice) */}
      {showMyRequestsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl rounded-2xl border bg-card shadow-xl flex flex-col max-h-[85vh] overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b bg-muted/20">
              <div>
                <h3 className="text-base font-bold">My Submitted Edit Requests</h3>
                <p className="text-xs text-muted-foreground">
                  Track Admin approval status for your Customer, Vehicle, and Policy change requests.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowMyRequestsModal(false)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
              {isLoadingMyRequests ? (
                <div className="py-10 text-center text-muted-foreground">
                  <Loader2 className="h-5 w-5 animate-spin mx-auto mb-2 text-primary" />
                  Loading your submitted edit requests...
                </div>
              ) : (myEditRequestsRes?.data || []).length === 0 ? (
                <div className="py-10 text-center text-muted-foreground">
                  You have not submitted any customer edit requests yet.
                </div>
              ) : (
                (myEditRequestsRes?.data || []).map((req: CustomerEditRequestItem) => (
                  <div key={req.id} className="rounded-xl border p-4 space-y-3 bg-muted/10">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono font-bold">{req.requestCode}</span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                            req.status === 'APPROVED'
                              ? 'bg-emerald-500/10 text-emerald-600'
                              : req.status === 'REJECTED'
                                ? 'bg-rose-500/10 text-rose-600'
                                : 'bg-amber-500/10 text-amber-700'
                          }`}
                        >
                          {req.status}
                        </span>
                        {req.customer && (
                          <span className="font-semibold text-foreground">
                            {req.customer.firstName} {req.customer.lastName || ''} ({req.customer.customerCode})
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {new Date(req.requestDate || req.createdAt).toLocaleString('en-IN')}
                      </span>
                    </div>

                    <EditRequestsComparisonTable changedFields={req.changedFields || []} />

                    {req.status === 'REJECTED' && req.rejectionReason && (
                      <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-rose-700 dark:text-rose-300">
                        <span className="font-bold">Rejection Reason:</span> {req.rejectionReason}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
