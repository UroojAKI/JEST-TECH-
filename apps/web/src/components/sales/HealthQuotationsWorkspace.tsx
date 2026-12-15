'use client';

import React, { useState, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../lib/api-client';
import { HeartPulse, Plus, Search, RefreshCw, Users, FileText, CheckCircle2, AlertCircle, X, Loader2, Car, Shield, Landmark, Building2, ChevronRight } from 'lucide-react';
import { labelOf, PLAN_CATEGORIES, POLICY_FORMS } from '../health-quote/healthFormConfig';
import { AgentCodeBadge, matchesAgentSearch } from '../agents/AgentCodeBadge';
import { QuotationContactActions } from './QuotationContactActions';

export function HealthQuotationsWorkspace() {
  const router = useRouter();
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState<'ALL' | 'OPEN'>('ALL');
  
  // Contact Selector Modal state
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');

  const { data: apiCases = [], isLoading, refetch } = useQuery({
    queryKey: ['health-cases-all'],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/health/quotation-cases');
        return Array.isArray(res.data) ? res.data : (res.data?.data || res.data?.items || res.data || []);
      } catch (error) {
        return [];
      }
    },
  });

  const { data: customersData = [], isLoading: isLoadingCustomers } = useQuery({
    queryKey: ['customers-search', customerSearchQuery],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/customers', { params: { search: customerSearchQuery, limit: 50 } });
        return Array.isArray(res.data) ? res.data : (res.data?.data || res.data?.items || []);
      } catch {
        return [];
      }
    },
    enabled: isCustomerModalOpen,
  });

  const filteredCases = useMemo(() => {
    let result = apiCases;
    
    // Filter by tab
    if (activeTab === 'OPEN') {
      result = result.filter((c: any) => c.status === 'OPEN' || c.status === 'QUOTED');
    }

    // Filter by search query
    if (searchQuery) {
      const term = searchQuery.toLowerCase();
      result = result.filter((c: any) => 
        String(c.caseCode || '').toLowerCase().includes(term) ||
        String((c.customerSnapshot as any)?.firstName || c.contact?.firstName || '').toLowerCase().includes(term) ||
        String((c.customerSnapshot as any)?.lastName ?? c.contact?.lastName ?? '').toLowerCase().includes(term) ||
        String((c.customerSnapshot as any)?.phone || c.contact?.phone || '').includes(term) ||
        matchesAgentSearch(c, term) ||
        (c.quotations || []).some((q: any) => matchesAgentSearch(q, term, c))
      );
    }
    
    return result;
  }, [apiCases, searchQuery, activeTab]);

  return (
    <div className="space-y-6 pb-12">
      {/* Product Line Switcher Tabs */}
      <div className="flex items-center gap-2 border-b border-border pb-3">
        <Link
          href="/sales/quotations"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground"
        >
          <Car className="h-4 w-4" />
          <span>Motor Quotations</span>
        </Link>
        <Link
          href="/sales/health-quotations"
          className="flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition bg-primary text-primary-foreground shadow-xs"
        >
          <HeartPulse className="h-4 w-4 text-emerald-300" />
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
            <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">Health CRM</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground mt-2">Health Proposals</h1>
          <p className="text-sm text-muted-foreground max-w-2xl">Manage your health insurance proposals, members, and quotes.</p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={() => refetch()} className="p-2.5 rounded-md border bg-background hover:bg-muted text-muted-foreground">
            <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
          <button onClick={() => router.push('/sales/health-quotations/new')} className="px-5 py-2.5 rounded-md bg-foreground text-background font-semibold text-sm flex items-center gap-2 hover:opacity-90 transition-opacity">
            <Plus className="h-4 w-4" /> New Proposal
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center gap-2"><HeartPulse className="h-4 w-4" /><span className="text-xs">Total Cases</span></div>
          <div className="text-lg font-bold mt-1">{apiCases.length}</div>
        </div>
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center gap-2"><FileText className="h-4 w-4" /><span className="text-xs">Total Quotes</span></div>
          <div className="text-lg font-bold mt-1">
            {apiCases.reduce((sum: number, c: any) => sum + (c.quotations?.length || 0), 0)}
          </div>
        </div>
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center gap-2"><AlertCircle className="h-4 w-4 text-amber-500" /><span className="text-xs">Open Cases</span></div>
          <div className="text-lg font-bold mt-1">{apiCases.filter((c: any) => c.status === 'OPEN').length}</div>
        </div>
        <div className="p-4 rounded-xl border bg-card">
          <div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-emerald-500" /><span className="text-xs">Selected Quotes</span></div>
          <div className="text-lg font-bold mt-1">{apiCases.filter((c: any) => c.status === 'SELECTED').length}</div>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 border-b pb-4">
        <div className="flex items-center gap-4 text-sm font-semibold">
          <button onClick={() => setActiveTab('ALL')} className={`pb-1 border-b-2 ${activeTab === 'ALL' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}>All Cases</button>
          <button onClick={() => setActiveTab('OPEN')} className={`pb-1 border-b-2 ${activeTab === 'OPEN' ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground'}`}>Open & Quoted</button>
        </div>
        <div className="relative w-full sm:max-w-xs">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search case code, customer, agent code..." className="w-full pl-9 pr-4 py-2 rounded-md border bg-background text-sm" />
        </div>
      </div>

      {filteredCases.length === 0 ? (
        <div className="text-center py-16 rounded-xl border bg-card/50">
          <HeartPulse className="h-8 w-8 mx-auto mb-3 text-muted-foreground" />
          <p className="font-medium text-foreground">No health cases found.</p>
          <p className="text-xs text-muted-foreground mt-1">
            {searchQuery
              ? 'No proposals matched your search query. Try another term.'
              : 'Create your first Health Insurance proposal case to start comparing insurer quotes.'}
          </p>
          {!searchQuery && (
            <button
              onClick={() => router.push('/sales/health-quotations/new')}
              className="mt-4 px-5 py-2.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold inline-flex items-center gap-2"
            >
              <Plus className="h-4 w-4" />
              <span>New Health Proposal</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {filteredCases.map((hc: any) => {
            const customerName = `${(hc.customerSnapshot as any)?.firstName || hc.contact?.firstName || ''} ${(hc.customerSnapshot as any)?.lastName ?? hc.contact?.lastName ?? ''}`.trim() || 'Prospect Customer';
            const mobile = (hc.customerSnapshot as any)?.phone || (hc.customerSnapshot as any)?.mobileNumber || hc.contact?.phone || 'No phone';
            const altMobile = (hc.customerSnapshot as any)?.alternatePhone || (hc.customerSnapshot as any)?.alternateMobileNumber || hc.contact?.alternatePhone || '';
            const quotes = hc.quotations || [];
            return (
              <div key={hc.id} className="rounded-xl border bg-card p-5 space-y-4">
                {/* Header matching Motor */}
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between pb-3 border-b gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-foreground flex items-center gap-2 flex-wrap">
                      <span className="truncate max-w-[200px]">{customerName}</span>
                      <span className="text-muted-foreground">|</span>
                      <span className="font-mono text-xs font-black text-primary shrink-0">{hc.caseCode}</span>
                      <span className="text-muted-foreground">|</span>
                      <span className="text-xs font-semibold text-muted-foreground shrink-0">{labelOf(PLAN_CATEGORIES, hc.planCategory)}</span>
                      <div className="inline-flex items-center gap-2 shrink-0 whitespace-nowrap">
                        <AgentCodeBadge record={hc} size="xs" />
                        <QuotationContactActions record={hc} resourceType="HEALTH_CASE" />
                      </div>
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {mobile}{altMobile && altMobile !== mobile ? ` / ${altMobile}` : ''} · {labelOf(POLICY_FORMS, hc.policyForm)} · {hc.members?.length || 0} member{(hc.members?.length || 0) === 1 ? '' : 's'} · {quotes.length} quote{quotes.length === 1 ? '' : 's'}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => router.push(`/sales/health-quotations/${hc.id}`)}
                      className="cursor-pointer px-3 py-1.5 rounded-md border bg-primary text-primary-foreground hover:bg-primary/90 active:scale-[0.98] transition-all text-xs font-semibold flex items-center gap-1.5"
                    >
                      <span>Open Workspace</span>
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Embedded Quotes Table matching Motor */}
                <div className="overflow-x-auto rounded-lg border">
                  <table className="w-full min-w-[980px] text-xs">
                    <thead className="bg-muted/60 text-muted-foreground">
                      <tr className="text-left">
                        <th className="px-3 py-3 font-semibold">Insurer / Quote</th>
                        <th className="px-3 py-3 font-semibold">Plan Name</th>
                        <th className="px-3 py-3 text-right font-semibold">Sum Insured</th>
                        <th className="px-3 py-3 text-right font-semibold">Base Premium</th>
                        <th className="px-3 py-3 text-right font-semibold">GST</th>
                        <th className="px-3 py-3 text-right font-semibold">Total Premium</th>
                        <th className="px-3 py-3 font-semibold">Status</th>
                        <th className="px-3 py-3 font-semibold">Updated</th>
                        <th className="px-3 py-3 font-semibold">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y">
                      {quotes.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="px-4 py-6 text-center text-muted-foreground">
                            No quotations created yet for this proposal case.{' '}
                            <button
                              type="button"
                              onClick={() => router.push(`/sales/health-quotations/${hc.id}`)}
                              className="font-bold text-primary hover:underline ml-1"
                            >
                              Add first insurer quote →
                            </button>
                          </td>
                        </tr>
                      ) : (
                        quotes.map((quote: any) => {
                          const isSelected = quote.id === hc.selectedQuoteId;
                          const submitted = Boolean((quote as any).backOfficeSubmittedAt);
                          const p = quote.healthMetadata?.premium ?? {};
                          return (
                            <tr key={quote.id} className={`hover:bg-muted/30 ${isSelected ? 'bg-emerald-500/[0.03]' : ''}`}>
                              <td className="px-3 py-3">
                                <div className="font-semibold text-foreground flex items-center gap-1.5">
                                  <Building2 className="h-3.5 w-3.5 text-primary shrink-0" />
                                  <span>{quote.insurerName || 'Insurer not recorded'}</span>
                                </div>
                                <div className="font-mono text-[10px] text-muted-foreground">{quote.quotationCode}</div>
                                <div className="mt-1">
                                  <AgentCodeBadge record={quote} fallback={hc} size="xs" />
                                </div>
                              </td>
                              <td className="px-3 py-3">
                                <div className="font-medium text-foreground">{quote.healthMetadata?.planName || quote.productType || 'Health Plan'}</div>
                                {quote.healthMetadata?.indemnityType && (
                                  <span className="text-[10px] text-muted-foreground">{quote.healthMetadata.indemnityType}</span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-right tabular-nums font-medium">
                                ₹{Number(quote.sumInsured || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                                ₹{Number(p.basePremium || quote.basePremium || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                                ₹{Number(p.gstAmount || quote.gstAmount || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-3 py-3 text-right font-bold tabular-nums text-foreground">
                                ₹{Number(p.totalPremium || quote.totalPremium || 0).toLocaleString('en-IN')}
                              </td>
                              <td className="px-3 py-3">
                                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                  isSelected ? 'bg-emerald-500/10 text-emerald-600 border-emerald-500/30 font-bold' : 'bg-muted text-foreground'
                                }`}>
                                  {isSelected ? 'SELECTED' : String(quote.status || 'DRAFT').replaceAll('_', ' ')}
                                </span>
                                {submitted && <div className="mt-0.5 text-[10px] text-emerald-700 font-medium">Sent to Back Office</div>}
                              </td>
                              <td className="px-3 py-3 text-muted-foreground whitespace-nowrap">
                                {quote.updatedAt ? new Date(quote.updatedAt).toLocaleDateString('en-IN') : '—'}
                              </td>
                              <td className="px-3 py-3">
                                <button
                                  type="button"
                                  onClick={() => router.push(`/sales/health-quotations/${hc.id}`)}
                                  className="cursor-pointer rounded border px-2.5 py-1 text-[11px] font-semibold transition-all hover:bg-muted active:scale-[0.97]"
                                >
                                  {isSelected ? 'Manage Proposal' : 'View / Select'}
                                </button>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isCustomerModalOpen && (
        <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden flex flex-col max-h-[80vh]">
            <div className="flex items-center justify-between p-4 border-b">
              <h2 className="text-lg font-bold">Select Customer for Proposal</h2>
              <button onClick={() => setIsCustomerModalOpen(false)} className="p-1 rounded-md hover:bg-muted"><X className="h-5 w-5" /></button>
            </div>
            <div className="p-4 border-b">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <input 
                  autoFocus
                  value={customerSearchQuery} 
                  onChange={(e) => setCustomerSearchQuery(e.target.value)} 
                  placeholder="Search by name, phone, or email..." 
                  className="w-full pl-9 pr-4 py-2 rounded-md border bg-background text-sm" 
                />
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              {isLoadingCustomers ? (
                <div className="p-8 text-center text-muted-foreground flex flex-col items-center gap-2">
                  <Loader2 className="h-6 w-6 animate-spin" />
                  <span className="text-sm">Searching customers...</span>
                </div>
              ) : customersData && customersData.length > 0 ? (
                <div className="flex flex-col gap-1">
                  {customersData.map((c: any) => (
                    <button 
                      key={c.id} 
                      onClick={() => router.push(`/sales/health-quotations/new?customerId=${c.id}&contactId=${c.contactId || c.id}`)}
                      className="flex flex-col text-left p-3 rounded-lg hover:bg-muted/50 transition-colors"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">{c.firstName} {c.lastName}</span>
                        {c.customerCode && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                            {c.customerCode}
                          </span>
                        )}
                      </div>
                      <span className="text-xs text-muted-foreground mt-0.5">{c.mobile || c.phone} {c.email ? `• ${c.email}` : ''}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="p-8 text-center text-muted-foreground text-sm space-y-3">
                  <p>No matching customers found.</p>
                  <button
                    onClick={() => {
                      setIsCustomerModalOpen(false);
                      router.push('/sales/health-quotations/new');
                    }}
                    className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90"
                  >
                    Start Proposal for New Customer Directly
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
