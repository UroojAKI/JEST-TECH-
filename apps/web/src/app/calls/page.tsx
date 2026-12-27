'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import {
  CloudDownload,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '../../components/layout/app-shell';
import { CallRow } from '../../components/telephony/CallHistoryPanel';
import { telephonyRepository, CallLogCounts, CallLogFilters } from '../../repositories/telephony.repository';
import { useAuthStore } from '../../store/auth-store';

const TABS: {
  value: NonNullable<CallLogFilters['type']>;
  label: string;
  count: keyof CallLogCounts;
  icon: React.ElementType;
}[] = [
  { value: '', label: 'All calls', count: 'all', icon: PhoneCall },
  { value: 'INBOUND', label: 'Incoming', count: 'incoming', icon: PhoneIncoming },
  { value: 'OUTBOUND', label: 'Outgoing', count: 'outgoing', icon: PhoneOutgoing },
  { value: 'MISSED', label: 'Missed', count: 'missed', icon: PhoneMissed },
];

const RESULT_OPTIONS: { value: NonNullable<CallLogFilters['result']>; label: string }[] = [
  { value: '', label: 'Any result' },
  { value: 'connected', label: 'Connected' },
  { value: 'not_connected', label: 'Missed / not connected' },
];

/** Today (+/- days) in Indian time, as "YYYY-MM-DD" for date inputs and the API */
function istDayString(plusDays = 0): string {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000 + plusDays * 24 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

/**
 * Call Logs: every Exotel call the user may see — incoming, missed and
 * outgoing, copied from Exotel's own call list every 5 minutes, including
 * callers who are not in the CRM yet. Shows names ("Hanumant → Urooj") when
 * the numbers are in the CRM. Admin and back office see the whole company;
 * agents see their own calls.
 */
function CallLogsContent() {
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const roles = (user?.roles?.length ? user.roles : [user?.role || ''])
    .filter(Boolean)
    .map((r) => String(r).toUpperCase());
  const canSync = roles.includes('ADMIN') || roles.includes('BACK_OFFICE');

  const urlTypeParam = (searchParams?.get('type') || '').toUpperCase();
  const initialType: CallLogFilters['type'] =
    urlTypeParam === 'INBOUND' || urlTypeParam === 'OUTBOUND' || urlTypeParam === 'MISSED'
      ? urlTypeParam
      : '';
  const initialPhone = searchParams?.get('phone') || '';

  const [type, setType] = useState<CallLogFilters['type']>(initialType);
  const [result, setResult] = useState<CallLogFilters['result']>('');
  const [phoneInput, setPhoneInput] = useState(initialPhone);
  const [phone, setPhone] = useState(initialPhone);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [agentId, setAgentId] = useState('');
  const [caller, setCaller] = useState<CallLogFilters['caller']>('');
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);

  useEffect(() => {
    const nextTypeParam = (searchParams?.get('type') || '').toUpperCase();
    if (
      nextTypeParam === 'INBOUND' ||
      nextTypeParam === 'OUTBOUND' ||
      nextTypeParam === 'MISSED'
    ) {
      setType(nextTypeParam);
    }
    const nextPhone = searchParams?.get('phone');
    if (nextPhone !== null) {
      setPhoneInput(nextPhone);
      setPhone(nextPhone);
    }
  }, [searchParams]);

  // Search only after the user stops typing
  useEffect(() => {
    const t = setTimeout(() => setPhone(phoneInput), 400);
    return () => clearTimeout(t);
  }, [phoneInput]);

  // Any filter change starts again from page 1
  useEffect(() => {
    setPage(1);
  }, [type, result, phone, from, to, agentId, caller]);

  const filters: CallLogFilters = { type, result, phone, from, to, agentId, caller, page };
  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['call-logs', filters],
    queryFn: () => telephonyRepository.listCalls(filters),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000, // new calls arrive from Exotel every 5 minutes
  });

  // People for the "Agent" filter (admin / back office: the whole team)
  const { data: agents = [] } = useQuery({
    queryKey: ['call-log-agents'],
    queryFn: () => telephonyRepository.listCallAgents(),
    enabled: canSync,
    staleTime: 5 * 60_000,
  });

  const activeFilterCount = [result, from || to, agentId, caller].filter(Boolean).length;
  const clearFilters = () => {
    setResult('');
    setFrom('');
    setTo('');
    setAgentId('');
    setCaller('');
  };
  const setRange = (days: number, offset = 0) => {
    const end = istDayString(-offset);
    setTo(end);
    setFrom(istDayString(-(offset + days - 1)));
  };

  const sync = useMutation({
    mutationFn: () => telephonyRepository.syncCalls(),
    onSuccess: (res) => {
      if (res.busy) toast.info('A sync with Exotel is already running. Please wait a minute.');
      else toast.success(res.added ? `${res.added} new call${res.added === 1 ? '' : 's'} from Exotel` : 'Call Logs are up to date with Exotel');
      queryClient.invalidateQueries({ queryKey: ['call-logs'] });
    },
    onError: () => toast.error('Could not sync with Exotel. Please try again.'),
  });

  const counts = data?.counts;
  const lastSyncedAt = data?.lastSyncedAt;
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? 25;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="p-6 rounded-3xl bg-gradient-to-r from-primary/10 via-primary/5 to-transparent border flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-xl bg-primary/10">
              <PhoneCall className="h-5 w-5 text-primary" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-foreground">Call Logs</h1>
              <p className="text-xs text-muted-foreground">
                Incoming, missed and outgoing calls from Exotel, with recordings, including callers not yet in the CRM.
              </p>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                {lastSyncedAt
                  ? `Updated from Exotel at ${new Date(lastSyncedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
                  : 'Updates from Exotel every 5 minutes'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {canSync && (
              <button
                onClick={() => sync.mutate()}
                disabled={sync.isPending}
                className="px-3 py-2 rounded-xl border bg-card hover:bg-accent text-xs font-bold flex items-center space-x-1.5 disabled:opacity-50"
                title="Copy the last 7 days of calls from Exotel now"
              >
                <CloudDownload className={`h-3.5 w-3.5 ${sync.isPending ? 'animate-pulse' : ''}`} />
                <span>{sync.isPending ? 'Syncing…' : 'Sync from Exotel'}</span>
              </button>
            )}
            <button
              onClick={() => refetch()}
              className="px-3 py-2 rounded-xl border bg-card hover:bg-accent text-xs font-bold flex items-center space-x-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Tabs: all / incoming / outgoing / missed, with counts */}
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Call type">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = type === tab.value;
            const isMissed = tab.value === 'MISSED';
            return (
              <button
                key={tab.label}
                role="tab"
                aria-selected={active}
                onClick={() => setType(tab.value)}
                className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center space-x-1.5 ${
                  active ? 'bg-primary text-primary-foreground border-primary' : 'bg-card hover:bg-accent'
                }`}
              >
                <Icon className={`h-3.5 w-3.5 ${!active && isMissed ? 'text-rose-600' : ''}`} />
                <span>{tab.label}</span>
                {counts && (
                  <span
                    className={`px-1.5 rounded-full text-[10px] ${
                      active ? 'bg-primary-foreground/20' : isMissed && counts.missed ? 'bg-rose-500/10 text-rose-700' : 'bg-muted'
                    }`}
                  >
                    {counts[tab.count]}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-72">
            <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="Search by phone number…"
              inputMode="tel"
              className="w-full pl-9 pr-3 py-2 rounded-xl border bg-card text-sm"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            className={`px-3 py-2 rounded-xl border text-sm font-semibold flex items-center gap-1.5 ${
              showFilters || activeFilterCount ? 'bg-primary/10 border-primary/40' : 'bg-card hover:bg-accent'
            }`}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="px-1.5 rounded-full bg-primary text-primary-foreground text-[10px]">{activeFilterCount}</span>
            )}
          </button>
          {activeFilterCount > 0 && (
            <button type="button" onClick={clearFilters} className="text-xs font-semibold text-primary hover:underline">
              Clear filters
            </button>
          )}
          <span className="text-xs text-muted-foreground sm:ml-auto">
            {total} call{total === 1 ? '' : 's'}
          </span>
        </div>

        {showFilters && (
          <div className="p-4 rounded-2xl border bg-card grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-sm">
            {/* Date */}
            <div className="space-y-2 lg:col-span-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Date</span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { label: 'Today', days: 1, offset: 0 },
                  { label: 'Yesterday', days: 1, offset: 1 },
                  { label: 'Last 7 days', days: 7, offset: 0 },
                  { label: 'Last 30 days', days: 30, offset: 0 },
                ].map((p) => {
                  const active = from === istDayString(-(p.offset + p.days - 1)) && to === istDayString(-p.offset);
                  return (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setRange(p.days, p.offset)}
                      className={`px-2.5 py-1 rounded-lg border text-xs font-semibold ${active ? 'bg-primary text-primary-foreground border-primary' : 'hover:bg-accent'}`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  From
                  <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1 rounded-lg border bg-background text-foreground" />
                </label>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  To
                  <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="px-2 py-1 rounded-lg border bg-background text-foreground" />
                </label>
              </div>
            </div>

            {/* Result */}
            <label className="space-y-2 block">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Result</span>
              <select
                value={result}
                onChange={(e) => setResult(e.target.value as CallLogFilters['result'])}
                className="w-full px-3 py-2 rounded-xl border bg-background"
              >
                {RESULT_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>

            {/* Caller */}
            <label className="space-y-2 block">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Caller</span>
              <select
                value={caller}
                onChange={(e) => setCaller(e.target.value as CallLogFilters['caller'])}
                className="w-full px-3 py-2 rounded-xl border bg-background"
              >
                <option value="">Anyone</option>
                <option value="known">In the CRM (contact / lead)</option>
                <option value="unknown">Not in the CRM yet</option>
              </select>
            </label>

            {/* Agent (admin / back office) */}
            {canSync && (
              <label className="space-y-2 block">
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">Agent</span>
                <select
                  value={agentId}
                  onChange={(e) => setAgentId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border bg-background"
                >
                  <option value="">All agents</option>
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <span className="block text-[11px] text-muted-foreground">Only team members with a phone number are listed.</span>
              </label>
            )}
          </div>
        )}

        <div className="p-5 rounded-2xl border bg-card space-y-2">
          {isLoading && <p className="text-xs text-muted-foreground">Loading calls…</p>}
          {isError && <p className="text-xs text-rose-600">Could not load calls. Please refresh.</p>}
          {!isLoading && !isError && items.length === 0 && (
            <p className="text-xs text-muted-foreground">No calls match these filters.</p>
          )}
          {items.map((call) => (
            <CallRow key={call.id} call={call} lead={call.lead} />
          ))}
        </div>

        {lastPage > 1 && (
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="px-3 py-1.5 rounded-lg border bg-card text-xs font-bold disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-xs text-muted-foreground">
              Page {page} of {lastPage}
            </span>
            <button
              onClick={() => setPage((p) => Math.min(lastPage, p + 1))}
              disabled={page >= lastPage}
              className="px-3 py-1.5 rounded-lg border bg-card text-xs font-bold disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function CallLogsPage() {
  return (
    <Suspense
      fallback={
        <AppShell>
          <div className="p-6 text-xs text-muted-foreground">
            Loading call logs...
          </div>
        </AppShell>
      }
    >
      <CallLogsContent />
    </Suspense>
  );
}
