'use client';

import React, { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import Link from 'next/link';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Search,
  Star,
  XCircle,
} from 'lucide-react';
import { AppShell } from '../../../components/layout/app-shell';
import { policiesRepository } from '../../../repositories/policies.repository';
import {
  buildHealthRenewalUrl,
  buildLifeRenewalUrl,
} from '../../../lib/renewal-url';
import { MotorQuoteWizard } from '../../../components/leads/motor-quote/MotorQuoteWizard';
import { InspectionDialog } from '../../../components/leads/motor-quote/InspectionDialog';
import {
  loadMotorRenewalWizardData,
  type MotorRenewalWizardData,
} from '../../../components/leads/motor-quote/motorRenewalPrefill';

type PortalTab = 'DUE_TODAY' | '7_DAYS' | '15_DAYS' | '30_DAYS' | 'OVERDUE' | 'RENEWED';

export default function RenewalManagementPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<PortalTab>('DUE_TODAY');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [selectedLostTask, setSelectedLostTask] = useState<any>(null);
  const [lostReason, setLostReason] = useState('Lost To Competitor');
  const [competitorName, setCompetitorName] = useState('');
  const [quotingTaskId, setQuotingTaskId] = useState<string | null>(null);
  const [loadingRenewalId, setLoadingRenewalId] = useState<string | null>(null);
  const [renewalWizardData, setRenewalWizardData] = useState<MotorRenewalWizardData | null>(null);
  const [inspectionQuoteId, setInspectionQuoteId] = useState<string | null>(null);

  const handleStartMotorRenewal = async (policyId: string) => {
    if (!policyId || loadingRenewalId) return;
    setLoadingRenewalId(policyId);
    try {
      const wizardData = await loadMotorRenewalWizardData(policyId);
      if (!wizardData) {
        toast.error('Unable to load renewal prefill data for this policy.');
        return;
      }
      setRenewalWizardData(wizardData);
      if (wizardData.warnings.length > 0) {
        wizardData.warnings.forEach((w: string) => toast.warning(w));
      }
      toast.success(`Renewal prefilled for Policy ${wizardData.policyNumber || policyId}`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to prefill renewal policy data');
    } finally {
      setLoadingRenewalId(null);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [activeTab, debouncedSearch]);

  const { data: kpis } = useQuery({
    queryKey: ['renewal-kpis'],
    queryFn: () => policiesRepository.getRenewalKpis(),
  });

  const isRenewedTab = activeTab === 'RENEWED';

  const {
    data: queueResponse = {
      data: [],
      summary: {},
      meta: { page: 1, limit: pageSize, total: 0, totalPages: 1 },
    },
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ['renewals-queue', 'portal', activeTab, debouncedSearch, page, pageSize],
    queryFn: () =>
      policiesRepository.getRenewalQueue({
        ...(isRenewedTab ? { status: 'RENEWED' } : { urgency: activeTab }),
        search: debouncedSearch || undefined,
        page,
        limit: pageSize,
      }),
    placeholderData: (prev) => prev,
  });

  const markLostMutation = useMutation({
    mutationFn: ({ id, reason, competitorName }: { id: string; reason: string; competitorName?: string }) =>
      policiesRepository.markRenewalLost(id, { reason, competitorName }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
      queryClient.invalidateQueries({ queryKey: ['renewal-kpis'] });
      toast.success('Renewal marked as Lost with reason captured.');
      setSelectedLostTask(null);
      setCompetitorName('');
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.message || 'Failed to record lost renewal');
    },
  });

  const handleQuickQuote = async (taskId: string) => {
    setQuotingTaskId(taskId);
    try {
      const res = await policiesRepository.createRenewalTaskQuote(taskId);
      queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
      queryClient.invalidateQueries({ queryKey: ['renewal-kpis'] });
      toast.success(
        res?.idempotent
          ? `Opened existing renewal quote ${res?.quotation?.quotationCode || ''}`.trim()
          : `Created renewal quote ${res?.quotation?.quotationCode || ''}`.trim(),
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to create renewal quote');
    } finally {
      setQuotingTaskId(null);
    }
  };

  const handleMarkLostSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLostTask) return;
    markLostMutation.mutate({
      id: selectedLostTask.renewalTaskId || selectedLostTask.id,
      reason: lostReason,
      competitorName: competitorName.trim() || undefined,
    });
  };

  const renewalsList: any[] = Array.isArray(queueResponse?.data) ? queueResponse.data : [];
  const summary = queueResponse?.summary || {};
  const meta = queueResponse?.meta || {
    page,
    limit: pageSize,
    total: renewalsList.length,
    totalPages: 1,
  };
  const currentPage = Number(meta.page) || page;
  const totalPages = Math.max(1, Number(meta.totalPages) || 1);
  const totalItems = Number(meta.total ?? renewalsList.length);

  const getRenewalHref = (item: any): string => {
    const product = String(item.productType || '').toUpperCase();
    if (product === 'LIFE') {
      return buildLifeRenewalUrl(item.id, {
        contactId: item.contactId || undefined,
        leadId: item.leadId || undefined,
      });
    }
    return buildHealthRenewalUrl(item.id, {
      contactId: item.contactId || undefined,
      leadId: item.leadId || undefined,
    });
  };

  const formatCurrency = (amount: number | null | undefined): string | null => {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return null;
    return `₹${Number(amount).toLocaleString('en-IN')}`;
  };

  const formatMetric = (value: unknown): string => {
    if (value === null || value === undefined || value === '') return '—';
    return String(value);
  };

  const emptyMessage = isRenewedTab
    ? 'No policies have been renewed yet.'
    : debouncedSearch
      ? `No renewals matched "${debouncedSearch}".`
      : 'No renewal policies found in this bucket.';

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="p-6 rounded-3xl bg-gradient-to-r from-primary/10 via-primary/5 to-transparent border flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-[10px] uppercase font-bold text-primary tracking-wider">
              Customer Retention Operating System • Canonical Renewal Worklist
            </div>
            <h1 className="text-xl sm:text-2xl font-black text-foreground tracking-tight mt-0.5">
              Renewal & Retention Management Workspace
            </h1>
            <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
              Authoritative renewal queue with verified customer identity, lifecycle KPIs, CustomerAnalytics retention scores, and server-side search & pagination.
            </p>
          </div>
          <Link
            href="/renewals"
            className="px-3.5 py-2 rounded-xl border bg-card text-xs font-bold hover:bg-muted transition"
          >
            Open Command Center →
          </Link>
        </div>

        {/* Live Lifecycle Renewal KPI Telemetry (R-22, R-23: distinct policies, zero fabricated values) */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
          <div className="p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs">
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Opportunities</div>
            <div className="text-lg font-black text-foreground mt-1">{formatMetric(kpis?.renewalOpportunities)}</div>
            <div className="text-[9px] text-muted-foreground">Active Policies</div>
          </div>

          <div
            onClick={() => setActiveTab('DUE_TODAY')}
            className={`p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs cursor-pointer transition hover:border-primary/50 ${
              activeTab === 'DUE_TODAY' ? 'ring-2 ring-primary/40' : ''
            }`}
          >
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Due Today</div>
            <div className="text-lg font-black text-rose-600 mt-1">{formatMetric(kpis?.policiesDue?.dueToday ?? kpis?.dueToday)}</div>
            <div className="text-[9px] text-rose-600 font-bold">Action Required</div>
          </div>

          <div
            onClick={() => setActiveTab('7_DAYS')}
            className={`p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs cursor-pointer transition hover:border-amber-500/50 ${
              activeTab === '7_DAYS' ? 'ring-2 ring-amber-500/50' : ''
            }`}
          >
            <div className="text-[10px] font-bold text-muted-foreground uppercase">In 7 Days</div>
            <div className="text-lg font-black text-amber-600 mt-1">{formatMetric(kpis?.policiesDue?.in7Days ?? kpis?.in7Days)}</div>
            <div className="text-[9px] text-muted-foreground">Urgent Follow-up</div>
          </div>

          <div
            onClick={() => setActiveTab('OVERDUE')}
            className={`p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs cursor-pointer transition hover:border-rose-500/50 ${
              activeTab === 'OVERDUE' ? 'ring-2 ring-rose-500/50' : ''
            }`}
          >
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Overdue</div>
            <div className="text-lg font-black text-rose-600 mt-1">{formatMetric(kpis?.policiesDue?.overdue ?? kpis?.overdue)}</div>
            <div className="text-[9px] text-rose-600 font-bold">Grace / Lapsed</div>
          </div>

          <div className="p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs">
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Quotes Gen / Acc</div>
            <div className="text-lg font-black text-sky-600 mt-1">
              {formatMetric(kpis?.quotationsGenerated)} / {formatMetric(kpis?.quotationsAccepted)}
            </div>
            <div className="text-[9px] text-muted-foreground">Renewal Quotes</div>
          </div>

          <div
            onClick={() => setActiveTab('RENEWED')}
            className={`p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs cursor-pointer transition hover:border-emerald-500/50 ${
              activeTab === 'RENEWED' ? 'ring-2 ring-emerald-500/50' : ''
            }`}
          >
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Renewed / Lost</div>
            <div className="text-lg font-black text-emerald-600 mt-1">
              {formatMetric(kpis?.policiesRenewed ?? kpis?.completed)} / {formatMetric(kpis?.policiesLost)}
            </div>
            <div className="text-[9px] text-emerald-600 font-bold">Decided Policies</div>
          </div>

          <div className="p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs">
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Retention %</div>
            <div className="text-lg font-black text-emerald-600 mt-1">{formatMetric(kpis?.conversionPercentage)}</div>
            <div className="text-[9px] text-muted-foreground">Renewed / Decided</div>
          </div>

          <div className="p-3.5 rounded-2xl border bg-card text-card-foreground shadow-xs">
            <div className="text-[10px] font-bold text-muted-foreground uppercase">Recovered GWP</div>
            <div className="text-base font-black text-primary mt-1 truncate">{formatMetric(kpis?.recoveredRevenue)}</div>
            <div className="text-[9px] text-muted-foreground">PolicyRenewal Sum</div>
          </div>
        </div>

        {/* Worklist Tabs (R-21, R-22: real dynamic counts + working RENEWED tab) */}
        <div className="flex border-b text-xs font-semibold overflow-x-auto space-x-4">
          {[
            { id: 'DUE_TODAY', label: 'Due Today', count: kpis?.policiesDue?.dueToday ?? kpis?.dueToday ?? summary.dueTodayCount },
            { id: '7_DAYS', label: 'Expiring in 7 Days', count: kpis?.policiesDue?.in7Days ?? kpis?.in7Days ?? summary.criticalCount },
            { id: '15_DAYS', label: 'Expiring in 15 Days', count: kpis?.policiesDue?.in15Days ?? kpis?.in15Days ?? summary.highCount },
            { id: '30_DAYS', label: 'Expiring in 30 Days', count: kpis?.policiesDue?.in30Days ?? kpis?.in30Days ?? summary.mediumCount },
            { id: 'OVERDUE', label: 'Overdue / Expired', count: kpis?.policiesDue?.overdue ?? kpis?.overdue },
            { id: 'RENEWED', label: 'Successfully Renewed', count: kpis?.policiesRenewed ?? kpis?.completed },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as PortalTab)}
              className={`pb-2.5 border-b-2 transition-all whitespace-nowrap ${
                activeTab === tab.id
                  ? 'border-primary text-primary font-bold'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
              {tab.count !== undefined && tab.count !== null ? ` (${tab.count})` : ''}
            </button>
          ))}
        </div>

        {/* Renewal Worklist Table */}
        <div className="p-5 rounded-2xl border bg-card text-card-foreground shadow-xs overflow-hidden space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="relative max-w-xs w-full">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by customer, vehicle #, insurer, or policy #..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border bg-background focus:ring-1 focus:ring-primary"
              />
            </div>
            <span className="text-[11px] font-semibold text-muted-foreground">
              {totalItems} matching {totalItems === 1 ? 'policy' : 'policies'}
            </span>
          </div>

          {isError ? (
            <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/5 text-xs text-rose-600 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4" />
                <span>Failed to load the canonical renewal queue.</span>
              </div>
              <button onClick={() => refetch()} className="underline font-bold">
                Retry
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b text-[10px] uppercase font-bold text-muted-foreground bg-muted/20">
                    <th className="py-3 px-3">Urgency</th>
                    <th className="py-3 px-3">Product / Asset</th>
                    <th className="py-3 px-3">Customer</th>
                    <th className="py-3 px-3">Policy Number</th>
                    <th className="py-3 px-3">Insurer</th>
                    <th className="py-3 px-3">Last Premium</th>
                    <th className="py-3 px-3">NCB / Est. Renewal</th>
                    <th className="py-3 px-3">Retention</th>
                    <th className="py-3 px-3">Expiry</th>
                    <th className="py-3 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y text-xs font-semibold">
                  {isLoading ? (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-muted-foreground font-normal">
                        <span className="inline-flex items-center gap-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Loading canonical renewal worklist...
                        </span>
                      </td>
                    </tr>
                  ) : renewalsList.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-8 text-center text-muted-foreground font-normal">
                        {emptyMessage}
                      </td>
                    </tr>
                  ) : (
                    renewalsList.map((r: any) => {
                      const lastPremText = formatCurrency(r.lastPremium);
                      const estPremText = formatCurrency(r.estimatedRenewalPremium);
                      const isMotor = String(r.productType || '').toUpperCase() === 'MOTOR';
                      const canQuickQuote =
                        !isRenewedTab &&
                        isMotor &&
                        Boolean(r.renewalTaskId) &&
                        r.pricingSource !== 'RENEWAL_QUOTATION';
                      return (
                        <tr key={r.id} className="hover:bg-muted/10 transition-colors">
                          <td className="py-3 px-3">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                r.urgency === 'RENEWED'
                                  ? 'bg-emerald-500/10 text-emerald-700'
                                  : r.urgency === 'CRITICAL' || r.urgency === 'EXPIRED'
                                    ? 'bg-rose-500/10 text-rose-600'
                                    : r.urgency === 'HIGH'
                                      ? 'bg-amber-500/10 text-amber-600'
                                      : 'bg-sky-500/10 text-sky-600'
                              }`}
                            >
                              {r.urgency || '—'}
                            </span>
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-[10px] uppercase font-bold text-muted-foreground">
                              {r.productType || '—'}
                            </div>
                            <div className="font-mono font-bold text-primary">
                              {r.registrationNumber || (isMotor ? (
                                <span className="text-amber-600 font-sans font-semibold">Missing reg #</span>
                              ) : (
                                <span className="text-muted-foreground font-sans font-normal">Not applicable</span>
                              ))}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            <div className="font-bold text-foreground">
                              {r.customerName || <span className="text-amber-600">Missing customer</span>}
                            </div>
                            <div className="text-[10px] text-muted-foreground">
                              {r.customerPhone || 'Phone not recorded'}
                            </div>
                          </td>
                          <td className="py-3 px-3 font-mono text-muted-foreground">
                            {r.policyNumber || <span className="text-amber-600 font-sans">Missing policy #</span>}
                          </td>
                          <td className="py-3 px-3 text-muted-foreground">
                            {r.insurerName || <span className="text-amber-600">Missing insurer</span>}
                          </td>
                          <td className="py-3 px-3 font-bold text-foreground">
                            {lastPremText || <span className="text-amber-600 font-normal">Not recorded</span>}
                          </td>
                          <td className="py-3 px-3">
                            {isMotor ? (
                              <div className="text-[11px]">
                                {r.currentNcb !== null && r.currentNcb !== undefined && r.nextNcb !== null && r.nextNcb !== undefined ? (
                                  <span>{r.currentNcb}% → <strong>{r.nextNcb}%</strong></span>
                                ) : (
                                  <span className="text-amber-600">NCB missing</span>
                                )}
                              </div>
                            ) : (
                              <div className="text-[10px] text-muted-foreground">Continuity</div>
                            )}
                            <div className="text-[11px] font-bold text-emerald-600">
                              {estPremText ? (
                                <>
                                  {estPremText}{' '}
                                  <span className="text-[9px] font-semibold uppercase text-emerald-700">(Quoted)</span>
                                </>
                              ) : (
                                <span className="text-muted-foreground font-normal">
                                  {isRenewedTab ? formatCurrency(r.renewedPremium) || '—' : 'Pending quote'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-3">
                            {r.retentionScore !== null && r.retentionScore !== undefined ? (
                              <div>
                                <div className="flex items-center text-amber-500">
                                  {Array.from({ length: r.retentionScore }).map((_, i) => (
                                    <Star key={i} className="h-3 w-3 fill-current" />
                                  ))}
                                </div>
                                {r.renewalProbability !== null && r.renewalProbability !== undefined && (
                                  <div className="text-[10px] text-muted-foreground">
                                    {r.renewalProbability}%
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-[10px] font-normal text-muted-foreground">Not scored</span>
                            )}
                          </td>
                          <td className="py-3 px-3">
                            <div className="text-rose-600 font-bold">
                              {r.expiryDate ? new Date(r.expiryDate).toLocaleDateString('en-IN') : 'Missing date'}
                            </div>
                            {r.dataQualityStatus === 'INCOMPLETE' && (
                              <div
                                className="text-[10px] text-amber-600 font-medium"
                                title={`Missing mandatory fields: ${(r.missingMandatoryFields || []).join(', ')}`}
                              >
                                Incomplete record
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right">
                            {isRenewedTab ? (
                              <span className="text-[10px] text-emerald-700 font-bold">
                                {r.renewedAt ? `Renewed ${new Date(r.renewedAt).toLocaleDateString('en-IN')}` : 'Renewed'}
                              </span>
                            ) : (
                              <div className="flex items-center justify-end gap-1.5">
                                {canQuickQuote && (
                                  <button
                                    type="button"
                                    disabled={quotingTaskId === r.renewalTaskId}
                                    onClick={() => handleQuickQuote(r.renewalTaskId)}
                                    className="px-2 py-1 rounded-lg border border-primary/40 text-primary hover:bg-primary/5 text-[11px] font-bold disabled:opacity-50"
                                  >
                                    {quotingTaskId === r.renewalTaskId ? 'Quoting...' : 'Quick Quote'}
                                  </button>
                                )}
                                {isMotor ? (
                                  <button
                                    type="button"
                                    disabled={loadingRenewalId === r.id}
                                    onClick={() => void handleStartMotorRenewal(r.id)}
                                    className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-[11px] font-extrabold shadow-xs hover:bg-primary/90 disabled:opacity-60 cursor-pointer"
                                  >
                                    {loadingRenewalId === r.id ? 'Loading...' : 'Renewal Quote'}
                                  </button>
                                ) : (
                                  <Link
                                    href={getRenewalHref(r)}
                                    className="px-2.5 py-1 rounded-lg bg-primary text-primary-foreground text-[11px] font-extrabold shadow-xs hover:bg-primary/90"
                                  >
                                    Renewal Quote
                                  </Link>
                                )}
                                <button
                                  onClick={() => setSelectedLostTask(r)}
                                  className="px-2 py-1 rounded-lg border text-muted-foreground hover:text-rose-600 text-[11px] font-semibold"
                                >
                                  Mark Lost
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          )}

          {/* Server-Side Pagination Controls (R-26) */}
          {totalItems > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t pt-3 text-xs text-muted-foreground">
              <div>
                Showing {(currentPage - 1) * pageSize + 1} to{' '}
                {Math.min(currentPage * pageSize, totalItems)} of {totalItems} policies
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1 || isLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 bg-card hover:bg-muted disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>Prev</span>
                </button>
                <span className="px-2 font-semibold text-foreground">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages || isLoading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 bg-card hover:bg-muted disabled:opacity-40 cursor-pointer"
                >
                  <span>Next</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Lost Reason Analysis Modal */}
        {selectedLostTask && (
          <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-xs flex items-center justify-center p-4">
            <div className="w-full max-w-md p-6 rounded-2xl border bg-card shadow-2xl space-y-4 text-xs">
              <div className="flex items-center space-x-2 text-rose-600">
                <XCircle className="h-5 w-5" />
                <h3 className="text-sm font-extrabold text-foreground">Lost Renewal Analysis</h3>
              </div>

              <p className="text-muted-foreground">
                Capturing lost reason for policy{' '}
                <strong className="text-foreground">{selectedLostTask.policyNumber || selectedLostTask.id}</strong>
                {selectedLostTask.customerName ? ` (${selectedLostTask.customerName})` : ''}.
              </p>

              <form onSubmit={handleMarkLostSubmit} className="space-y-3">
                <div>
                  <label className="font-bold text-foreground block mb-1">Reason for Loss *</label>
                  <select
                    value={lostReason}
                    onChange={(e) => setLostReason(e.target.value)}
                    className="w-full p-2.5 rounded-xl border bg-background font-semibold"
                  >
                    <option value="Lost To Competitor">Lost To Competitor</option>
                    <option value="Price Too High">Price Too High</option>
                    <option value="Vehicle Sold">Vehicle Sold</option>
                    <option value="Duplicate Insurance">Duplicate Insurance</option>
                    <option value="No Response">No Response / Unreachable</option>
                    <option value="Policy Cancelled">Policy Cancelled</option>
                  </select>
                </div>

                <div>
                  <label className="font-bold text-foreground block mb-1">Competitor Insurer Name</label>
                  <input
                    type="text"
                    value={competitorName}
                    onChange={(e) => setCompetitorName(e.target.value)}
                    placeholder="e.g. Digit Insurance"
                    className="w-full p-2.5 rounded-xl border bg-background"
                  />
                </div>

                <div className="flex justify-end space-x-2 pt-3 border-t">
                  <button
                    type="button"
                    onClick={() => setSelectedLostTask(null)}
                    className="px-3.5 py-1.5 font-semibold rounded-xl border hover:bg-accent"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={markLostMutation.isPending}
                    className="px-4 py-1.5 font-extrabold rounded-xl bg-rose-600 text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
                  >
                    Confirm Lost Entry
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>

      <MotorQuoteWizard
        isOpen={Boolean(renewalWizardData)}
        initialCategory={renewalWizardData?.initialCategory}
        cloneQuoteData={renewalWizardData?.cloneQuoteData || null}
        onClose={() => setRenewalWizardData(null)}
        onSaved={(saved) => {
          setRenewalWizardData(null);
          queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
          queryClient.invalidateQueries({ queryKey: ['renewal-kpis'] });
          if (
            saved?.workflowState === 'INSPECTION_REQUIRED' ||
            saved?.status === 'PENDING_INSPECTION' ||
            saved?.status === 'INSPECTION_REQUIRED'
          ) {
            setInspectionQuoteId(saved.id);
            toast.info(`Quotation ${saved?.quotationCode || ''} requires vehicle inspection. Opening capture...`);
          } else {
            toast.success(`Renewal quotation ${saved?.quotationCode || ''} created!`);
          }
        }}
      />

      {inspectionQuoteId && (
        <InspectionDialog
          isOpen
          quotationId={inspectionQuoteId}
          onClose={() => setInspectionQuoteId(null)}
          onSuccess={() => {
            setInspectionQuoteId(null);
            queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
            queryClient.invalidateQueries({ queryKey: ['renewal-kpis'] });
          }}
        />
      )}
    </AppShell>
  );
}
