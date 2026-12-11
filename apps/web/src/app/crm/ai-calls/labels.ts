/** Plain-English labels for AI voice call fields, shared by the list and detail pages. */

export const OUTCOME_LABELS: Record<string, string> = {
  PAYMENT_LINK_REQUESTED: 'Payment link requested',
  CALLBACK_SCHEDULED: 'Call back booked',
  TRANSFERRED: 'Asked for a person',
  OPTED_OUT: 'Opted out',
  NOT_INTERESTED: 'Not interested',
  ALREADY_RENEWED: 'Already renewed',
  WRONG_NUMBER: 'Wrong number',
  VERIFICATION_FAILED: 'Verification failed',
  NO_OUTCOME: 'No result',
  APPOINTMENT_BOOKED: 'Appointment booked',
  COMPLAINT_REGISTERED: 'Complaint registered',
  RESOLVED: 'Answered / resolved',
};

export const STATUS_LABELS: Record<string, string> = {
  QUEUED: 'Queued',
  SKIPPED: 'Skipped',
  DIALING: 'Dialling',
  IN_PROGRESS: 'In progress',
  COMPLETED: 'Completed',
  NO_ANSWER: 'No answer',
  FAILED: 'Failed',
};

export const LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  hi: 'Hindi',
  kn: 'Kannada',
  ta: 'Tamil',
  te: 'Telugu',
};

export function outcomeTone(outcome: string | null): string {
  switch (outcome) {
    case 'RESOLVED':
    case 'APPOINTMENT_BOOKED':
    case 'CALLBACK_SCHEDULED':
    case 'PAYMENT_LINK_REQUESTED':
    case 'ALREADY_RENEWED':
      return 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20';
    case 'COMPLAINT_REGISTERED':
    case 'TRANSFERRED':
      return 'bg-amber-500/10 text-amber-700 border-amber-500/20';
    case 'VERIFICATION_FAILED':
    case 'OPTED_OUT':
    case 'WRONG_NUMBER':
    case 'NOT_INTERESTED':
      return 'bg-rose-500/10 text-rose-700 border-rose-500/20';
    default:
      return 'bg-muted text-muted-foreground border-border';
  }
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds === undefined) return '—';
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m ? `${m}m ${s}s` : `${s}s`;
}

export function formatDateTime(value: string | null): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

export function contactName(contact: { firstName: string; lastName: string } | null): string {
  if (!contact) return 'Unknown caller';
  return `${contact.firstName} ${contact.lastName}`.trim() || 'Unnamed contact';
}
