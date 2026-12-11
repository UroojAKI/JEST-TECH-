'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Bot, CheckCircle2, CheckSquare, ClipboardCheck, Headphones, Loader2, User, Wrench, XCircle } from 'lucide-react';
import { AppShell } from '../../../../components/layout/app-shell';
import { voiceCallsRepository, type VoiceCallDetail, type VoiceCallReviewResult } from '../../../../repositories/voice-calls.repository';
import { useAuthStore } from '../../../../store/auth-store';
import {
  LANGUAGE_LABELS,
  OUTCOME_LABELS,
  STATUS_LABELS,
  contactName,
  formatDateTime,
  formatDuration,
  outcomeTone,
} from '../labels';

export default function AiCallDetailPage() {
  const params = useParams();
  const id = (params?.id as string) || '';

  const { data: call, isLoading, isError } = useQuery({
    queryKey: ['ai-call', id],
    queryFn: () => voiceCallsRepository.get(id),
    enabled: Boolean(id),
  });

  return (
    <AppShell>
      <div className="space-y-6">
        <Link href="/crm/ai-calls" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> All AI calls
        </Link>

        {isLoading ? (
          <div className="p-10 flex items-center justify-center text-sm text-muted-foreground gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading call…
          </div>
        ) : isError || !call ? (
          <div className="p-10 text-center text-sm text-rose-600">This AI call was not found, or you cannot see it.</div>
        ) : (
          <>
            {/* Summary */}
            <div className="rounded-2xl border bg-card p-6 shadow-sm space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold flex items-center gap-2">
                    <Bot className="h-5 w-5 text-primary" />
                    {call.direction === 'INBOUND' ? 'Helpline call' : 'Renewal call'} · {contactName(call.contact)}
                  </h1>
                  <p className="text-xs text-muted-foreground font-mono mt-1">Call ID {call.id}</p>
                </div>
                {call.outcome && (
                  <span className={`self-start px-3 py-1 rounded-full text-xs font-bold border ${outcomeTone(call.outcome)}`}>
                    {OUTCOME_LABELS[call.outcome] ?? call.outcome}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t text-sm">
                <Field label="Customer">
                  {call.contact ? (
                    <Link href={`/crm/contacts/${call.contact.id}`} className="text-primary hover:underline">
                      {contactName(call.contact)}
                    </Link>
                  ) : 'Unknown caller'}
                </Field>
                <Field label="Phone">{call.contact?.phone || call.callerPhone || '—'}</Field>
                <Field label="Identity check">
                  {call.verified ? 'Verified ✅' : `Not verified (${call.verifyAttempts} attempt${call.verifyAttempts === 1 ? '' : 's'})`}
                </Field>
                <Field label="Status">{STATUS_LABELS[call.status] ?? call.status}</Field>
                <Field label="Started">{formatDateTime(call.answeredAt ?? call.createdAt)}</Field>
                <Field label="Ended">{formatDateTime(call.endedAt)}</Field>
                <Field label="Length">{formatDuration(call.durationSeconds)}</Field>
                <Field label="Language">{LANGUAGE_LABELS[call.language] ?? call.language}</Field>
                {call.policy && <Field label="Policy">{call.policy.policyNumber}</Field>}
                {call.agent && (
                  <Field label="Advisor">
                    {`${call.agent.user.firstName} ${call.agent.user.lastName}`.trim()}
                    {call.agent.agentCode ? ` (${call.agent.agentCode})` : ''}
                  </Field>
                )}
                {call.modelVersion && <Field label="AI model">{call.modelVersion}</Field>}
                {call.failureReason && <Field label="Note from the bot">{call.failureReason}</Field>}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Conversation */}
              <div className="lg:col-span-2 rounded-2xl border bg-card p-6 shadow-sm space-y-4">
                <h2 className="font-semibold">Conversation</h2>
                {call.turns.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No conversation saved for this call{call.status === 'IN_PROGRESS' ? ' yet: it is still in progress' : ''}.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {call.turns.map((turn) => {
                      const isBot = turn.speaker.toUpperCase() === 'BOT';
                      return (
                        <div key={turn.seq} className={`flex gap-2 ${isBot ? '' : 'flex-row-reverse'}`}>
                          <div className={`h-7 w-7 shrink-0 rounded-full flex items-center justify-center ${isBot ? 'bg-primary/10 text-primary' : 'bg-sky-500/10 text-sky-700'}`}>
                            {isBot ? <Bot className="h-4 w-4" /> : <User className="h-4 w-4" />}
                          </div>
                          <div className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${isBot ? 'bg-muted' : 'bg-sky-500/10'}`}>
                            <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground mb-0.5">
                              {isBot ? 'AI bot' : 'Customer'}
                              {turn.latencyMs !== null && isBot ? ` · replied in ${(turn.latencyMs / 1000).toFixed(1)}s` : ''}
                            </div>
                            <div className="whitespace-pre-wrap">{turn.text}</div>
                            {turn.toolName && (
                              <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <Wrench className="h-3 w-3" /> Action: {turn.toolName}
                              </div>
                            )}
                            {turn.safetyFlags.length > 0 && (
                              <div className="mt-1 inline-flex items-center gap-1 text-[11px] text-amber-700">
                                <AlertTriangle className="h-3 w-3" /> Safety check: {turn.safetyFlags.join(', ')}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="space-y-6">
                <ReviewPanel call={call} />

                {/* Tasks */}
                <div className="rounded-2xl border bg-card p-6 shadow-sm space-y-3">
                  <h2 className="font-semibold flex items-center gap-2"><CheckSquare className="h-4 w-4" /> Tasks created</h2>
                  {call.tasks.length === 0 ? (
                    <p className="text-sm text-muted-foreground">The bot did not create any tasks on this call.</p>
                  ) : (
                    call.tasks.map((task) => (
                      <div key={task.id} className="rounded-xl border p-3 text-sm space-y-1">
                        <div className="font-medium">{task.title}</div>
                        <div className="text-xs text-muted-foreground">
                          {task.taskCode} · {task.priority} · {task.status}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Due {formatDateTime(task.dueDate)} · For{' '}
                          {task.assignedTo ? `${task.assignedTo.firstName} ${task.assignedTo.lastName}`.trim() : 'nobody yet'}
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Recording */}
                <div className="rounded-2xl border bg-card p-6 shadow-sm space-y-2">
                  <h2 className="font-semibold flex items-center gap-2"><Headphones className="h-4 w-4" /> Recording</h2>
                  <p className="text-sm text-muted-foreground">
                    {call.recordingKey
                      ? 'A recording is stored for this call.'
                      : 'Not stored in the CRM yet. The voice bot keeps the audio on its own server for now.'}
                  </p>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </AppShell>
  );
}

function ReviewPanel({ call }: { call: VoiceCallDetail }) {
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const roles = (user?.roles?.length ? user.roles : [user?.role || '']).filter(Boolean).map((r) => r.toUpperCase());
  const canReview = roles.some((r) => r === 'ADMIN' || r === 'BACK_OFFICE');

  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(call.reviewNote ?? '');
  const [error, setError] = useState('');

  const mutation = useMutation({
    mutationFn: (result: VoiceCallReviewResult) =>
      voiceCallsRepository.review(call.id, { result, note: note.trim() || undefined }),
    onSuccess: () => {
      setEditing(false);
      setError('');
      queryClient.invalidateQueries({ queryKey: ['ai-call', call.id] });
      queryClient.invalidateQueries({ queryKey: ['ai-calls'] });
      queryClient.invalidateQueries({ queryKey: ['ai-calls-stats'] });
    },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : 'Could not save the review.'),
  });

  const submit = (result: VoiceCallReviewResult) => {
    if (result === 'INCORRECT' && !note.trim()) {
      setError('Please write what the bot got wrong.');
      return;
    }
    mutation.mutate(result);
  };

  const reviewed = Boolean(call.reviewResult);
  const showForm = canReview && (!reviewed || editing);
  const reviewer = call.reviewedBy ? `${call.reviewedBy.firstName} ${call.reviewedBy.lastName}`.trim() : null;

  return (
    <div className="rounded-2xl border bg-card p-6 shadow-sm space-y-3">
      <h2 className="font-semibold flex items-center gap-2"><ClipboardCheck className="h-4 w-4" /> Accuracy review</h2>

      {reviewed && !editing && (
        <div className="space-y-2 text-sm">
          {call.reviewResult === 'CORRECT' ? (
            <div className="inline-flex items-center gap-1.5 font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" /> Bot handled this call correctly</div>
          ) : (
            <div className="inline-flex items-center gap-1.5 font-semibold text-rose-700"><XCircle className="h-4 w-4" /> Bot made a mistake</div>
          )}
          {call.reviewNote && <p className="whitespace-pre-wrap rounded-lg bg-muted p-2">{call.reviewNote}</p>}
          <p className="text-xs text-muted-foreground">
            Checked by {reviewer || 'a team member'} · {formatDateTime(call.reviewedAt)}
          </p>
          {canReview && (
            <button onClick={() => { setEditing(true); setNote(call.reviewNote ?? ''); }} className="text-xs text-primary hover:underline">
              Change review
            </button>
          )}
        </div>
      )}

      {!reviewed && !canReview && (
        <p className="text-sm text-muted-foreground">Not checked yet. An admin or back-office user will review this call.</p>
      )}

      {showForm && (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">Read the conversation. Did the bot answer correctly and do the right thing?</p>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            rows={3}
            placeholder="Note (required if wrong): e.g. gave the wrong renewal date, did not understand Hindi…"
            className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
          />
          {error && <p className="text-xs text-rose-600">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              disabled={mutation.isPending}
              onClick={() => submit('CORRECT')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" /> Correct
            </button>
            <button
              disabled={mutation.isPending}
              onClick={() => submit('INCORRECT')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
            >
              <XCircle className="h-4 w-4" /> Wrong
            </button>
            {editing && (
              <button onClick={() => { setEditing(false); setError(''); }} className="px-3 py-2 rounded-lg text-sm border">
                Cancel
              </button>
            )}
            {mutation.isPending && <Loader2 className="h-4 w-4 animate-spin self-center" />}
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[10px] font-bold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="font-medium break-words">{children}</div>
    </div>
  );
}
