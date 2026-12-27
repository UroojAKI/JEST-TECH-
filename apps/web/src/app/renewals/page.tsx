'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppShell } from '../../components/layout/app-shell';
import { PageLoadingState, PageErrorState } from '../../components/ui/page-states';
import {
  RotateCcw,
  Search,
  Filter,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ArrowRight,
  ShieldAlert,
  Loader2,
  TrendingUp,
  Award,
  Car,
  HeartPulse,
  ShieldCheck,
  Shield,
  Layers,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import Link from 'next/link';
import { policiesRepository } from '../../repositories/policies.repository';
import { apiClient } from '../../lib/api-client';
import { buildHealthRenewalUrl, buildLifeRenewalUrl } from '../../lib/renewal-url';
import { QuotationContactActions } from '../../components/sales/QuotationContactActions';
import { DownloadRenewalNoticeButton } from '../../components/renewals/DownloadRenewalNoticeButton';
import { MotorQuoteWizard } from '../../components/leads/motor-quote/MotorQuoteWizard';
import { InspectionDialog } from '../../components/leads/motor-quote/InspectionDialog';
import {
  loadMotorRenewalWizardData,
  type MotorRenewalWizardData,
} from '../../components/leads/motor-quote/motorRenewalPrefill';

export default function RenewalsWorkspacePage() {
  const queryClient = useQueryClient();
  const [urgencyFilter, setUrgencyFilter] = useState<
    'ALL' | 'DUE_TODAY' | '7_DAYS' | '15_DAYS' | '30_DAYS' | 'GT_30' | 'OVERDUE' | 'ESCALATED' | 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'
  >('ALL');
  const [productFilter, setProductFilter] = useState<'ALL' | 'MOTOR' | 'HEALTH' | 'LIFE'>('ALL');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [escalatingId, setEscalatingId] = useState<string | null>(null);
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
    const timer = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [urgencyFilter, productFilter, debouncedSearch]);

  // Fetch Live Telemetry KPIs
  const { data: kpis = {}, isLoading: isKpisLoading } = useQuery({
    queryKey: ['renewals-kpis'],
    queryFn: () => policiesRepository.getRenewalKpis(),
  });

  // Fetch Policies for Cross-Reference Lookup
  const { data: policiesData = [] } = useQuery({
    queryKey: ['workspace-recent-policies'],
    queryFn: async () => {
      const res = await apiClient.get('/policies', { params: { limit: 100 } });
      const items = res.data?.items || res.data?.data || (Array.isArray(res.data) ? res.data : []);
      return Array.isArray(items) ? items : [];
    },
    staleTime: 60 * 1000,
  });

  const policyMap = useMemo(() => {
    const map = new Map<string, any>();
    (Array.isArray(policiesData) ? policiesData : []).forEach((p: any) => {
      if (p.id) map.set(p.id, p);
      if (p.policyNumber) map.set(p.policyNumber, p);
    });
    return map;
  }, [policiesData]);

  const isLifeItem = (item: any): boolean => {
    if (!item) return false;
    const pt = String(item.productType || '').toUpperCase();
    if (pt === 'LIFE') return true;
    const matched = policyMap.get(item.id) || policyMap.get(item.policyNumber);
    if (matched) {
      const policyType = String(matched.policyType || '').toUpperCase();
      const productLine = String(matched.productLine || '').toUpperCase();
      const productType = String(matched.quotation?.productType || '').toUpperCase();
      if (policyType === 'LIFE' || productLine.includes('LIFE') || productType === 'LIFE') return true;
      if (matched.lifeCaseId || matched.lifeMetadata || matched.quotation?.lifeCaseId || matched.quotation?.lifeCase) return true;
    }
    return false;
  };

  const isHealthItem = (item: any): boolean => {
    if (!item || isLifeItem(item)) return false;
    const pt = String(item.productType || '').toUpperCase();
    if (pt === 'HEALTH') return true;
    const matched = policyMap.get(item.id) || policyMap.get(item.policyNumber);
    if (matched) {
      const policyType = String(matched.policyType || '').toUpperCase();
      const productLine = String(matched.productLine || '').toUpperCase();
      const productType = String(matched.quotation?.productType || '').toUpperCase();
      if (policyType === 'HEALTH' || productLine.includes('HEALTH') || productType === 'HEALTH') return true;
      if (Array.isArray(matched.members) && matched.members.length > 0) return true;
    }
    if ((!item.registrationNumber || item.registrationNumber === 'N/A') && !item.vehicleCategory) {
      if (matched && String(matched.policyType || '').toUpperCase() === 'HEALTH') return true;
    }
    return false;
  };

  // Fetch Authoritative Renewal Queue (open renewals only: overdue + <= 45 days)
  const { data: queueResponse = { data: [], meta: { page: 1, limit: 25, total: 0, totalPages: 1 }, summary: {} }, isLoading: isQueueLoading, isError: isQueueError, refetch } = useQuery({
    queryKey: ['renewals-queue', urgencyFilter, productFilter, debouncedSearch, page, 45],
    queryFn: () =>
      policiesRepository.getRenewalQueue({
        urgency: urgencyFilter,
        productType: productFilter,
        search: debouncedSearch,
        page,
        limit: pageSize,
        maxDays: 45,
      }),
    placeholderData: (prev) => prev,
  });

  const queueItems = useMemo(() => {
    let list = queueResponse.data || [];
    if (urgencyFilter && urgencyFilter !== 'ALL') {
      const u = urgencyFilter;
      list = list.filter((item: any) => {
        const days = item.daysRemaining ?? 0;
        if (u === 'DUE_TODAY') {
          if (days === 0) return true;
          if (item.expiryDate) {
            const exp = new Date(item.expiryDate);
            const today = new Date();
            return (
              exp.getFullYear() === today.getFullYear() &&
              exp.getMonth() === today.getMonth() &&
              exp.getDate() === today.getDate()
            );
          }
          return false;
        }
        if (u === '7_DAYS' || u === 'CRITICAL') return days >= 0 && days <= 7;
        if (u === '15_DAYS' || u === 'HIGH') return days >= 0 && days <= 15;
        if (u === '30_DAYS' || u === 'MEDIUM') return days >= 0 && days <= 30;
        if (u === 'GT_30' || u === 'LOW') return days > 30;
        if (u === 'OVERDUE') return days < 0;
        if (u === 'ESCALATED') return !!item.escalated;
        return true;
      });
    }
    return [...list].sort((a: any, b: any) => (a.daysRemaining ?? 0) - (b.daysRemaining ?? 0));
  }, [queueResponse.data, urgencyFilter]);

  const lifeQueueItems = useMemo(() => queueItems.filter((item: any) => isLifeItem(item)), [queueItems, policyMap]);
  const healthQueueItems = useMemo(() => queueItems.filter((item: any) => isHealthItem(item)), [queueItems, policyMap]);
  const motorQueueItems = useMemo(() => queueItems.filter((item: any) => !isHealthItem(item) && !isLifeItem(item)), [queueItems, policyMap]);

  const displayedItems = useMemo(() => {
    if (productFilter === 'MOTOR') return motorQueueItems;
    if (productFilter === 'HEALTH') return healthQueueItems;
    if (productFilter === 'LIFE') return lifeQueueItems;
    return queueItems;
  }, [queueItems, motorQueueItems, healthQueueItems, lifeQueueItems, productFilter]);

  const summary = queueResponse.summary || {};
  const meta = queueResponse.meta || {
    page,
    limit: pageSize,
    total: displayedItems.length,
    totalPages: 1,
  };
  const currentPage = Number(meta.page) || page;
  const totalPages = Math.max(1, Number(meta.totalPages) || 1);
  const activeTabTotal = Number(meta.total ?? displayedItems.length);
  const allRenewalsCount = Number(summary.totalExpiring ?? meta.total ?? queueItems.length);
  const motorRenewalsCount = Number(summary.motorCount ?? motorQueueItems.length);
  const healthRenewalsCount = Number(summary.healthCount ?? healthQueueItems.length);
  const lifeRenewalsCount = Number(summary.lifeCount ?? lifeQueueItems.length);

  const dueTodayTotal = useMemo(() => {
    if (urgencyFilter === 'DUE_TODAY') return Number(meta.total ?? queueItems.length);
    const rawList = queueResponse.data || [];
    const fromList = rawList.filter((item: any) => {
      const days = item.daysRemaining ?? 0;
      if (days === 0) return true;
      if (item.expiryDate) {
        const exp = new Date(item.expiryDate);
        const today = new Date();
        return (
          exp.getFullYear() === today.getFullYear() &&
          exp.getMonth() === today.getMonth() &&
          exp.getDate() === today.getDate()
        );
      }
      return false;
    }).length;
    return fromList || summary.dueTodayCount || kpis.dueToday || 0;
  }, [queueResponse.data, queueItems.length, urgencyFilter, summary.dueTodayCount, kpis.dueToday]);

  const handleEscalate = async (policyId: string) => {
    setEscalatingId(policyId);
    try {
      const res = await policiesRepository.escalateRenewal(policyId);
      toast.success(res.message || 'Policy renewal escalated to Branch Manager!');
      void refetch();
    } catch (error: any) {
      toast.error(error.response?.data?.message || 'Failed to escalate renewal');
    } finally {
      setEscalatingId(null);
    }
  };

  return (
    <AppShell activeWorkspace="RENEWALS">
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-foreground flex items-center gap-2">
              <RotateCcw className="h-6 w-6 text-primary" />
              Renewals & Retention Command Center (R10)
            </h1>
            <p className="text-xs text-muted-foreground mt-1">
              Automated expiry tracking, early renewal generation ($T-60$, $T-30$, $T-15$, $T-7$ days), NCB roll-over calculation, and customer retention SLA pipeline.
            </p>
          </div>
        </div>

        {/* Real KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          <div
            onClick={() => setUrgencyFilter(urgencyFilter === 'DUE_TODAY' ? 'ALL' : 'DUE_TODAY')}
            className={`p-4 rounded-2xl border bg-card shadow-xs cursor-pointer transition hover:border-primary/50 ${
              urgencyFilter === 'DUE_TODAY' ? 'ring-2 ring-primary/40' : ''
            }`}
          >
            <span className="text-[11px] font-bold text-muted-foreground block">Due Today</span>
            <span className="text-xl font-black text-primary mt-1 block">{dueTodayTotal}</span>
          </div>
          <div
            onClick={() => setUrgencyFilter(urgencyFilter === '7_DAYS' ? 'ALL' : '7_DAYS')}
            className={`p-4 rounded-2xl border bg-red-500/5 border-red-500/20 shadow-xs cursor-pointer transition hover:border-red-500/50 ${
              urgencyFilter === '7_DAYS' || urgencyFilter === 'CRITICAL' ? 'ring-2 ring-red-500/50' : ''
            }`}
          >
            <span className="text-[11px] font-bold text-red-600 block">Critical (&le; 7 Days)</span>
            <span className="text-xl font-black text-red-600 mt-1 block">{summary.criticalCount ?? kpis.in7Days ?? 0}</span>
          </div>
          <div
            onClick={() => setUrgencyFilter(urgencyFilter === '15_DAYS' ? 'ALL' : '15_DAYS')}
            className={`p-4 rounded-2xl border bg-amber-500/5 border-amber-500/20 shadow-xs cursor-pointer transition hover:border-amber-500/50 ${
              urgencyFilter === '15_DAYS' || urgencyFilter === 'HIGH' ? 'ring-2 ring-amber-500/50' : ''
            }`}
          >
            <span className="text-[11px] font-bold text-amber-600 block">High (&le; 15 Days)</span>
            <span className="text-xl font-black text-amber-600 mt-1 block">{summary.highCount ?? kpis.in15Days ?? 0}</span>
          </div>
          <div
            onClick={() => setUrgencyFilter(urgencyFilter === '30_DAYS' ? 'ALL' : '30_DAYS')}
            className={`p-4 rounded-2xl border bg-card shadow-xs cursor-pointer transition hover:border-primary/50 ${
              urgencyFilter === '30_DAYS' || urgencyFilter === 'MEDIUM' ? 'ring-2 ring-primary/40' : ''
            }`}
          >
            <span className="text-[11px] font-bold text-muted-foreground block">Medium (&le; 30 Days)</span>
            <span className="text-xl font-black text-foreground mt-1 block">{summary.mediumCount ?? kpis.in30Days ?? 0}</span>
          </div>
          <div className="p-4 rounded-2xl border bg-card shadow-xs">
            <span className="text-[11px] font-bold text-muted-foreground block">Conversion Rate</span>
            <span className="text-xl font-black text-foreground mt-1 block">{kpis.conversionPercentage || '0%'}</span>
          </div>
          <div className="p-4 rounded-2xl border bg-emerald-500/10 border-emerald-500/20 shadow-xs">
            <span className="text-[11px] font-bold text-emerald-700 block">Recovered Revenue</span>
            <span className="text-sm font-black text-emerald-700 mt-1 block">{kpis.recoveredRevenue || '₹0'}</span>
          </div>
        </div>

        {/* Filter Controls & Search */}
        <div className="flex flex-col sm:flex-row gap-3 items-center justify-between">
          <div className="relative w-full sm:w-80">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search policy, customer, or vehicle plate..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-xs rounded-xl border bg-card focus:outline-none focus:ring-2 focus:ring-primary/20"
              aria-label="Search renewals"
            />
          </div>

          {/* Urgency Filter Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto p-1 bg-muted/40 rounded-xl border">
            {[
              { id: 'ALL', label: 'All Expiring' },
              { id: 'DUE_TODAY', label: 'Due Today' },
              { id: '7_DAYS', label: '< 7 Days' },
              { id: '15_DAYS', label: '< 15 Days' },
              { id: '30_DAYS', label: '< 30 Days' },
              { id: 'GT_30', label: '> 30 Days' },
              { id: 'OVERDUE', label: 'Overdue' },
              { id: 'ESCALATED', label: 'Escalated' },
            ].map((tab) => {
              const isActive =
                urgencyFilter === tab.id ||
                (tab.id === '7_DAYS' && urgencyFilter === 'CRITICAL') ||
                (tab.id === '15_DAYS' && urgencyFilter === 'HIGH') ||
                (tab.id === '30_DAYS' && urgencyFilter === 'MEDIUM') ||
                (tab.id === 'GT_30' && urgencyFilter === 'LOW');
              return (
                <button
                  key={tab.id}
                  onClick={() => setUrgencyFilter(tab.id as any)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                    isActive
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Product Line Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-2xl border bg-card/60">
          <div className="flex items-center gap-1.5 overflow-x-auto text-xs font-bold">
            <button
              onClick={() => setProductFilter('ALL')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                productFilter === 'ALL'
                  ? 'bg-primary text-primary-foreground font-black shadow-xs'
                  : 'bg-muted/40 hover:bg-muted text-muted-foreground'
              }`}
            >
              <Layers className="h-3.5 w-3.5" />
              <span>All Renewals ({allRenewalsCount})</span>
            </button>
            <button
              onClick={() => setProductFilter('MOTOR')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                productFilter === 'MOTOR'
                  ? 'bg-blue-600 text-white font-black shadow-xs'
                  : 'bg-muted/40 hover:bg-muted text-muted-foreground'
              }`}
            >
              <Car className="h-3.5 w-3.5" />
              <span>Motor Renewals ({motorRenewalsCount})</span>
            </button>
            <button
              onClick={() => setProductFilter('HEALTH')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                productFilter === 'HEALTH'
                  ? 'bg-rose-600 text-white font-black shadow-xs'
                  : 'bg-muted/40 hover:bg-muted text-muted-foreground'
              }`}
            >
              <HeartPulse className="h-3.5 w-3.5" />
              <span>Health Renewals ({healthRenewalsCount})</span>
            </button>
            <button
              onClick={() => setProductFilter('LIFE')}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg transition-all ${
                productFilter === 'LIFE'
                  ? 'bg-amber-600 text-white font-black shadow-xs'
                  : 'bg-muted/40 hover:bg-muted text-muted-foreground'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span>Life Renewals ({lifeRenewalsCount})</span>
            </button>
          </div>
          <span className="text-xs font-bold text-muted-foreground">{activeTabTotal} Policies</span>
        </div>

        {/* Renewal Worklist Table */}
        <div className="rounded-2xl border bg-card shadow-xs overflow-hidden">
          <div className="p-4 border-b bg-muted/20 flex items-center justify-between">
            <span className="text-xs font-extrabold text-foreground">
              {productFilter === 'LIFE'
                ? 'Expiring Life Policies Queue (Premium Continuity & Grace Period Protection)'
                : productFilter === 'MOTOR'
                  ? 'Expiring Motor Policies Queue (NCB Roll-over & Reminders)'
                  : productFilter === 'HEALTH'
                    ? 'Expiring Health Policies Queue (Portability & Waiting Period Continuity)'
                    : 'Expiring Policies Queue (Multi-line Motor, Health & Life)'}
            </span>
            <span className="text-[11px] text-muted-foreground font-semibold">{activeTabTotal} Policies</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Renewals list</caption>
              <thead className="bg-muted/40 border-b font-bold text-muted-foreground uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="px-5 py-3">Policy Number</th>
                  <th className="px-5 py-3">
                    {productFilter === 'LIFE'
                      ? 'Life Assured & Nominee'
                      : productFilter === 'HEALTH'
                        ? 'Proposer & Family'
                        : productFilter === 'MOTOR'
                          ? 'Customer & Vehicle'
                          : 'Customer / Asset'}
                  </th>
                  <th className="px-5 py-3">Expiry Date & SLA</th>
                  <th className="px-5 py-3">
                    {productFilter === 'LIFE'
                      ? 'Policy & Premium Continuity'
                      : productFilter === 'HEALTH'
                        ? 'Continuity & Bonus'
                        : 'NCB Roll-over / Continuity'}
                  </th>
                  <th className="px-5 py-3">Est. Renewal Premium</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {isQueueLoading ? (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-muted-foreground">
                      <div className="flex items-center justify-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin text-primary" />
                        <span>Loading renewal worklist...</span>
                      </div>
                    </td>
                  </tr>
                ) : displayedItems.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-10 text-muted-foreground">
                      No renewal policies found matching filter.
                    </td>
                  </tr>
                ) : (
                  displayedItems.map((item: any) => {
                    const isLife = isLifeItem(item);
                    const isHealth = isHealthItem(item);
                    const matchedPolicy = policyMap.get(item.id) || policyMap.get(item.policyNumber);
                    const membersCount = item.membersCount ?? matchedPolicy?.members?.length ?? 1;

                    return (
                      <tr key={item.id} className="hover:bg-muted/20 transition">
                        <td className="px-5 py-3.5">
                          <div className={`font-mono font-bold ${isLife ? 'text-amber-600' : isHealth ? 'text-rose-600' : 'text-primary'}`}>
                            {item.policyNumber}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span className={`px-1.5 py-0.2 rounded text-[9px] font-bold uppercase ${
                              isLife
                                ? 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20'
                                : isHealth
                                  ? 'bg-rose-500/10 text-rose-600 border border-rose-500/20'
                                  : 'bg-blue-500/10 text-blue-600 border border-blue-500/20'
                            }`}>
                              {isLife ? 'Life' : isHealth ? 'Health' : 'Motor'}
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {item.insurerName || <span className="text-amber-600">Insurer missing</span>}
                            </span>
                          </div>
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="font-bold text-foreground">
                            {item.customerName || <span className="text-amber-600">Customer missing</span>}
                          </div>
                          {isLife ? (
                            <div className="text-[11px] text-amber-700 dark:text-amber-400 flex items-center gap-2 mt-0.5">
                              <span className="font-semibold">{matchedPolicy?.quotation?.lifeCase?.planCategory || 'Life Assured Cover'}</span>
                              <span>•</span>
                              <span className="text-muted-foreground font-mono text-[10px]">{item.customerPhone || 'No phone'}</span>
                            </div>
                          ) : isHealth ? (
                            <div className="text-[11px] text-rose-600 flex items-center gap-2 mt-0.5">
                              <span className="font-semibold">{membersCount} {membersCount === 1 ? 'Live' : 'Lives'} Covered</span>
                              <span>•</span>
                              <span className="text-muted-foreground font-mono text-[10px]">{item.customerPhone || 'No phone'}</span>
                            </div>
                          ) : (
                            <div className="text-[11px] text-muted-foreground flex items-center gap-2 mt-0.5">
                              <span>{item.customerPhone || 'No phone'}</span>
                              <span>•</span>
                              <span className="font-mono text-[10px] uppercase font-bold text-foreground/80">
                                {item.registrationNumber || 'Reg # missing'}
                              </span>
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="font-bold text-foreground">
                            {new Date(item.expiryDate).toLocaleDateString('en-IN')}
                          </div>
                          <div className="mt-1 flex items-center gap-1.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                item.urgency === 'CRITICAL'
                                  ? 'bg-red-500/10 text-red-600'
                                  : item.urgency === 'HIGH'
                                    ? 'bg-amber-500/10 text-amber-600'
                                    : item.urgency === 'MEDIUM'
                                      ? 'bg-blue-500/10 text-blue-600'
                                      : 'bg-emerald-500/10 text-emerald-600'
                              }`}
                            >
                              {item.daysRemaining < 0
                                ? 'EXPIRED'
                                : item.daysRemaining === 0
                                  ? 'DUE TODAY'
                                  : `${item.daysRemaining} days left`}
                            </span>
                            {item.escalated && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-600 text-white">
                                ESCALATED
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-5 py-3.5">
                          {isLife ? (
                            <div>
                              <div className="flex items-center gap-1.5 text-amber-600 font-semibold text-xs">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>Term & Premium Continuity</span>
                              </div>
                              <div className="text-[10px] text-muted-foreground">Grace Period Protection (30 Days)</div>
                            </div>
                          ) : isHealth ? (
                            <div>
                              <div className="flex items-center gap-1.5 text-emerald-600 font-semibold text-xs">
                                <ShieldCheck className="h-3.5 w-3.5" />
                                <span>Waiting Period Continuity</span>
                              </div>
                              <div className="text-[10px] text-muted-foreground">Cumulative Bonus Protected</div>
                            </div>
                          ) : (
                            <div>
                              <div className="flex items-center gap-1.5">
                                <Award className="h-3.5 w-3.5 text-primary" />
                                {item.currentNcb !== null &&
                                item.currentNcb !== undefined &&
                                item.nextNcb !== null &&
                                item.nextNcb !== undefined ? (
                                  <span className="font-semibold text-foreground">
                                    {item.currentNcb}% → <strong>{item.nextNcb}%</strong>
                                  </span>
                                ) : (
                                  <span className="font-semibold text-amber-600">NCB missing</span>
                                )}
                              </div>
                              {item.hasClaims ? (
                                <div className="text-[10px] text-red-500 font-medium">Claim reported (NCB reset)</div>
                              ) : item.currentNcb !== null && item.currentNcb !== undefined ? (
                                <div className="text-[10px] text-emerald-600 font-medium">No-claim discount bonus</div>
                              ) : (
                                <div className="text-[10px] text-muted-foreground font-medium">Expiring NCB not recorded</div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5">
                          <div className="font-bold text-foreground font-mono">
                            {item.estimatedRenewalPremium !== null &&
                            item.estimatedRenewalPremium !== undefined ? (
                              <>
                                ₹{Number(item.estimatedRenewalPremium).toLocaleString('en-IN')}
                                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 font-sans text-[9px] font-bold uppercase">
                                  Quoted
                                </span>
                              </>
                            ) : (
                              <span className="font-sans text-muted-foreground font-semibold">Pending quote</span>
                            )}
                          </div>
                          {item.lastPremium !== null && item.lastPremium !== undefined && (
                            <div className="text-[10px] text-muted-foreground">
                              Prev: ₹{Number(item.lastPremium).toLocaleString('en-IN')}
                            </div>
                          )}
                        </td>
                        <td className="px-5 py-3.5 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <QuotationContactActions
                              record={{
                                ...item,
                                contact: matchedPolicy?.contact || undefined,
                                motorMetadata: matchedPolicy?.motorMetadata || undefined,
                              }}
                              resourceType="POLICY"
                              showCallAgent={false}
                              alignPicker="right"
                            />

                            <DownloadRenewalNoticeButton
                              policyId={item.id}
                              policyNumber={item.policyNumber}
                              compact
                            />

                          {!item.escalated && item.urgency === 'CRITICAL' && (
                            <button
                              onClick={() => handleEscalate(item.id)}
                              disabled={escalatingId === item.id}
                              title="Escalate to Branch Manager"
                              aria-label={`Escalate ${item.policyNumber}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-500/30 bg-red-500/5 hover:bg-red-500/10 text-red-600 text-xs font-semibold transition"
                            >
                              {escalatingId === item.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ShieldAlert className="h-3.5 w-3.5 text-red-600" />
                              )}
                              <span>Escalate</span>
                            </button>
                          )}

                          {/* REQ-5: Renew restricted to <= 45 days */}
                          {item.daysRemaining > 45 ? (
                            <button
                              disabled
                              title={`Renewal opens 45 days before expiry (${item.daysRemaining} days remaining)`}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-muted text-muted-foreground font-semibold text-xs border border-border cursor-not-allowed opacity-60"
                            >
                              <span>Renew (in {item.daysRemaining - 45}d)</span>
                            </button>
                          ) : isLife ? (
                            <Link
                              href={buildLifeRenewalUrl(item.id, {
                                contactId: item.contactId || matchedPolicy?.contactId,
                                leadId: item.leadId || matchedPolicy?.leadId,
                              })}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 text-white font-bold text-xs hover:bg-amber-700 transition shadow-xs"
                            >
                              <span>Renew Life</span>
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          ) : isHealth ? (
                            <Link
                              href={buildHealthRenewalUrl(item.id, {
                                contactId: item.contactId || matchedPolicy?.contactId,
                                leadId: item.leadId || matchedPolicy?.leadId,
                              })}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-600 text-white font-bold text-xs hover:bg-rose-700 transition shadow-xs"
                            >
                              <span>Renew Health</span>
                              <ArrowRight className="h-3 w-3" />
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void handleStartMotorRenewal(item.id)}
                              disabled={loadingRenewalId === item.id}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-bold text-xs hover:bg-primary/90 transition shadow-xs disabled:opacity-60 cursor-pointer"
                            >
                              {loadingRenewalId === item.id ? (
                                <>
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  <span>Loading...</span>
                                </>
                              ) : (
                                <>
                                  <span>Renew</span>
                                  <ArrowRight className="h-3 w-3" />
                                </>
                              )}
                            </button>
                          )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {activeTabTotal > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t px-5 py-3 text-xs text-muted-foreground bg-muted/10">
              <div>
                Showing {(currentPage - 1) * pageSize + 1} to{' '}
                {Math.min(currentPage * pageSize, activeTabTotal)} of {activeTabTotal} policies
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1 || isQueueLoading}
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
                  disabled={currentPage >= totalPages || isQueueLoading}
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
      </div>

      <MotorQuoteWizard
        isOpen={Boolean(renewalWizardData)}
        initialCategory={renewalWizardData?.initialCategory}
        cloneQuoteData={renewalWizardData?.cloneQuoteData || null}
        onClose={() => setRenewalWizardData(null)}
        onSaved={(saved) => {
          setRenewalWizardData(null);
          void queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
          void queryClient.invalidateQueries({ queryKey: ['renewals-kpis'] });
          void queryClient.invalidateQueries({ queryKey: ['workspace-recent-policies'] });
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
            void queryClient.invalidateQueries({ queryKey: ['renewals-queue'] });
            void queryClient.invalidateQueries({ queryKey: ['renewals-kpis'] });
          }}
        />
      )}
    </AppShell>
  );
}
