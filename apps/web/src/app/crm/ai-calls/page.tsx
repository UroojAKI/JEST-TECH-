'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Bot,
  CheckCircle2,
  CircleDashed,
  Loader2,
  Mic,
  PhoneIncoming,
  PhoneOutgoing,
  RefreshCw,
  ShieldCheck,
  ShieldX,
  X,
  XCircle,
} from 'lucide-react';
import { AppShell } from '../../../components/layout/app-shell';
import { voiceCallsRepository } from '../../../repositories/voice-calls.repository';
import {
  LANGUAGE_LABELS,
  OUTCOME_LABELS,
  STATUS_LABELS,
  contactName,
  formatDateTime,
  formatDuration,
  outcomeTone,
} from './labels';

const PAGE_SIZE = 25;

/**
 * The voice bot's own test console (services/voice-agent, `python -m agent.web`).
 * Set NEXT_PUBLIC_VOICE_BOT_URL to its address; when unset, the test panel is offered
 * only in local development, where the bot runs on port 8080.
 */
const VOICE_BOT_URL =
  process.env.NEXT_PUBLIC_VOICE_BOT_URL ||
  (process.env.NODE_ENV === 'development' ? 'http://localhost:8080' : '');

export default function AiCallsPage() {
  const router = useRouter();
  const [direction, setDirection] = useState('');
  const [outcome, setOutcome] = useState('');
  const [review, setReview] = useState('');
  const [page, setPage] = useState(1);
  // Changes each time the panel opens, so the browser never shows a stale copy of the bot console.
  const [consoleKey, setConsoleKey] = useState(0);
  const [showConsole, setShowConsole] = useState(false);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['ai-calls', direction, outcome, review, page],
    queryFn: () =>
      voiceCallsRepository.list({
        direction: direction || undefined,
        outcome: outcome || undefined,
        review: review || undefined,
        page,
        limit: PAGE_SIZE,
      }),
    refetchInterval: 15_000, // new bot calls appear without a manual refresh
  });

  const { data: stats, refetch: refetchStats } = useQuery({
    queryKey: ['ai-calls-stats'],
    queryFn: () => voiceCallsRepository.stats(),
    refetchInterval: 15_000,
  });

  const calls = data?.data ?? [];

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
              <Bot className="h-6 w-6 text-primary" /> AI Calls
            </h1>
            <p className="text-sm text-muted-foreground">
              Every call handled by the AI voice bot: who it was, what was said and what happened.
            </p>
          </div>
          <div className="flex gap-2">
            {VOICE_BOT_URL && (
              <button
                onClick={() => {
                  if (!showConsole) setConsoleKey(Date.now());
                  setShowConsole((v) => !v);
                }}
                className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {showConsole ? <X className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                {showConsole ? 'Close test call' : 'Talk to the bot'}
              </button>
            )}
            <button
              onClick={() => { refetch(); refetchStats(); }}
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border bg-background hover:bg-accent"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>

        {showConsole && VOICE_BOT_URL && (
          <div className="rounded-2xl border bg-card shadow-sm overflow-hidden">
            <div className="px-4 py-2 border-b bg-muted/40 text-xs text-muted-foreground">
              Test call with the AI voice bot. When you hang up, the call appears in the list below within a few seconds.
              If this panel stays blank, start the bot: <code className="font-mono">python -m agent.web --real-crm</code>
            </div>
            <iframe
              src={`${VOICE_BOT_URL}${VOICE_BOT_URL.includes('?') ? '&' : '?'}v=${consoleKey}`}
              title="AI voice bot test call"
              allow="microphone; autoplay"
              className="w-full h-[620px] bg-background"
            />
          </div>
        )}

        {stats && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <StatCard
                label="Accuracy"
                value={stats.accuracyPercent === null ? '—' : `${stats.accuracyPercent}%`}
                hint={`${stats.correctCalls} correct of ${stats.reviewedCalls} reviewed`}
                tone={
                  stats.accuracyPercent === null ? '' : stats.accuracyPercent >= 95 ? 'text-emerald-600' : stats.accuracyPercent >= 80 ? 'text-amber-600' : 'text-rose-600'
                }
              />
              <StatCard
                label="Waiting for review"
                value={String(stats.pendingReview)}
                hint="Finished calls nobody has checked"
                onClick={() => { setReview('PENDING'); setPage(1); }}
              />
              <StatCard
                label="Callers verified"
                value={stats.verifiedPercent === null ? '—' : `${stats.verifiedPercent}%`}
                hint={`of ${stats.completedCalls} finished calls`}
              />
              <StatCard
                label="Average reply time"
                value={stats.avgReplySeconds === null ? '—' : `${stats.avgReplySeconds}s`}
                hint="Target: under 1 second"
                tone={stats.avgReplySeconds !== null && stats.avgReplySeconds > 1 ? 'text-amber-600' : ''}
              />
              <StatCard
                label="Safety warnings"
                value={String(stats.safetyFlaggedLines)}
                hint="Bot lines flagged by safety checks"
                tone={stats.safetyFlaggedLines > 0 ? 'text-rose-600' : 'text-emerald-600'}
              />
            </div>
            {stats.outcomes.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs">
                <span className="text-muted-foreground py-1">Results:</span>
                {stats.outcomes.map((o) => (
                  <button
                    key={o.outcome}
                    onClick={() => { setOutcome(o.outcome); setPage(1); }}
                    className={`px-2 py-1 rounded-full border font-semibold ${outcomeTone(o.outcome)}`}
                  >
                    {OUTCOME_LABELS[o.outcome] ?? o.outcome}: {o.count}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <select
            value={review}
            onChange={(e) => { setReview(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm rounded-lg border bg-background"
          >
            <option value="">Any review</option>
            <option value="PENDING">Waiting for review</option>
            <option value="CORRECT">Marked correct</option>
            <option value="INCORRECT">Marked wrong</option>
          </select>
          <select
            value={direction}
            onChange={(e) => { setDirection(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm rounded-lg border bg-background"
          >
            <option value="">All calls</option>
            <option value="INBOUND">Helpline (customer called)</option>
            <option value="OUTBOUND">Renewal (bot called)</option>
          </select>
          <select
            value={outcome}
            onChange={(e) => { setOutcome(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm rounded-lg border bg-background"
          >
            <option value="">All results</option>
            {Object.entries(OUTCOME_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </div>

        <div className="rounded-2xl border bg-card shadow-sm overflow-hidden">
          {isLoading ? (
            <div className="p-10 flex items-center justify-center text-sm text-muted-foreground gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading AI calls…
            </div>
          ) : isError ? (
            <div className="p-10 text-center text-sm text-rose-600">Could not load AI calls. Is the API running?</div>
          ) : calls.length === 0 ? (
            <div className="p-10 text-center text-sm text-muted-foreground">
              No AI calls yet. Calls appear here as soon as the voice bot finishes one.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">When</th>
                    <th className="text-left px-4 py-3 font-semibold">Type</th>
                    <th className="text-left px-4 py-3 font-semibold">Customer</th>
                    <th className="text-left px-4 py-3 font-semibold">Verified</th>
                    <th className="text-left px-4 py-3 font-semibold">Result</th>
                    <th className="text-left px-4 py-3 font-semibold">Language</th>
                    <th className="text-left px-4 py-3 font-semibold">Length</th>
                    <th className="text-left px-4 py-3 font-semibold">Lines</th>
                    <th className="text-left px-4 py-3 font-semibold">Review</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {calls.map((call) => (
                    <tr
                      key={call.id}
                      onClick={() => router.push(`/crm/ai-calls/${call.id}`)}
                      className="hover:bg-muted/30 cursor-pointer"
                      title="Open this call to read the conversation"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">{formatDateTime(call.createdAt)}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {call.direction === 'INBOUND' ? (
                          <span className="inline-flex items-center gap-1.5"><PhoneIncoming className="h-3.5 w-3.5 text-sky-600" /> Helpline</span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5"><PhoneOutgoing className="h-3.5 w-3.5 text-violet-600" /> Renewal</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-medium">{contactName(call.contact)}</div>
                        <div className="text-xs text-muted-foreground font-mono">
                          {call.contact?.phone || call.callerPhone || '—'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {call.verified ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700"><ShieldCheck className="h-3.5 w-3.5" /> Yes</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-muted-foreground"><ShieldX className="h-3.5 w-3.5" /> No</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {call.outcome ? (
                          <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${outcomeTone(call.outcome)}`}>
                            {OUTCOME_LABELS[call.outcome] ?? call.outcome}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">{STATUS_LABELS[call.status] ?? call.status}</span>
                        )}
                      </td>
                      <td className="px-4 py-3">{LANGUAGE_LABELS[call.language] ?? call.language}</td>
                      <td className="px-4 py-3 whitespace-nowrap">{formatDuration(call.durationSeconds)}</td>
                      <td className="px-4 py-3">{call.turnCount}</td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        {call.reviewResult === 'CORRECT' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700"><CheckCircle2 className="h-3.5 w-3.5" /> Correct</span>
                        ) : call.reviewResult === 'INCORRECT' ? (
                          <span className="inline-flex items-center gap-1 text-rose-700"><XCircle className="h-3.5 w-3.5" /> Wrong</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-muted-foreground"><CircleDashed className="h-3.5 w-3.5" /> To review</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <Link href={`/crm/ai-calls/${call.id}`} className="text-xs font-semibold text-primary hover:underline whitespace-nowrap">
                          View conversation →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {data && data.totalPages > 1 && (
          <div className="flex items-center justify-between text-sm">
            <span className="text-muted-foreground">{data.total} calls · page {data.page} of {data.totalPages}</span>
            <div className="flex gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1.5 rounded-lg border disabled:opacity-40"
              >
                Previous
              </button>
              <button
                disabled={page >= data.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg border disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}

function StatCard({
  label,
  value,
  hint,
  tone = '',
  onClick,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className={`text-2xl font-bold mt-1 ${tone}`}>{value}</div>
      <div className="text-xs text-muted-foreground mt-1">{hint}</div>
    </>
  );
  return onClick ? (
    <button onClick={onClick} className="text-left rounded-2xl border bg-card p-4 shadow-sm hover:border-primary/50">
      {body}
    </button>
  ) : (
    <div className="rounded-2xl border bg-card p-4 shadow-sm">{body}</div>
  );
}
