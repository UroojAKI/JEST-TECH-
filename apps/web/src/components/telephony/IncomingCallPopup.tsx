'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PhoneIncoming, PhoneOutgoing, X } from 'lucide-react';
import { useAuthStore } from '../../store/auth-store';
import {
  type ActiveCall,
  telephonyRepository,
} from '../../repositories/telephony.repository';

const IVR_OPTION_LABELS: Record<string, string> = {
  '1': 'Policy renewal',
  '2': 'New policy',
  '3': 'Claims',
  '0': 'Speak to team',
};

/**
 * Global CRM live call pop-up displayed across all authenticated pages
 * (including Call Logs) whenever an incoming call is ringing or an outgoing
 * call is connecting (within the 90s ringing/connecting window).
 */
export function IncomingCallPopup() {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const hasHydrated = useAuthStore((s) => s._hasHydrated);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const previousIdsRef = useRef<string[]>([]);

  const isAuthOrPortalRoute =
    pathname === '/login' || pathname?.startsWith('/portal');

  const { data: calls = [], refetch } = useQuery<ActiveCall[]>({
    queryKey: ['active-calls'],
    queryFn: () => telephonyRepository.getActiveCalls(),
    enabled: Boolean(isAuthenticated && hasHydrated && !isAuthOrPortalRoute),
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
    retry: false,
  });

  // Trigger instant refresh when an outgoing click-to-call starts anywhere in the CRM
  useEffect(() => {
    if (typeof window === 'undefined' || !isAuthenticated) return;
    const onCallStarted = () => {
      void refetch();
    };
    window.addEventListener('jest-call-started', onCallStarted);
    return () => window.removeEventListener('jest-call-started', onCallStarted);
  }, [isAuthenticated, refetch]);

  // Refresh Call Logs and Notifications when an active call transitions out of ringing/connecting
  useEffect(() => {
    const currentIds = calls.map((c) => c.id);
    const endedAny = previousIdsRef.current.some((id) => !currentIds.includes(id));
    previousIdsRef.current = currentIds;
    if (endedAny) {
      void queryClient.invalidateQueries({ queryKey: ['call-logs'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['notifications-count'] });
    }
  }, [calls, queryClient]);

  const dismissCall = (id: string) => {
    setDismissed((prev) => (prev.includes(id) ? prev : [...prev, id]));
  };

  const visible = calls.filter((c) => !dismissed.includes(c.id));
  if (!isAuthenticated || isAuthOrPortalRoute || visible.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-[100] space-y-3 w-[calc(100%-2rem)] max-w-sm">
      {visible.map((call) => {
        const isOutbound = call.callType === 'OUTBOUND';
        const displayName =
          call.counterpartyName ||
          call.lead?.customerName ||
          (isOutbound ? 'Calling recipient' : 'Unknown caller');
        const displayPhone =
          call.phoneNumber ||
          (isOutbound ? call.toNumber : call.fromNumber) ||
          'Number hidden';

        return (
          <div
            key={call.id}
            role="alert"
            className={`rounded-2xl border bg-card shadow-xl p-4 space-y-3 ${
              isOutbound ? 'border-sky-500/40' : 'border-emerald-500/40'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center space-x-3 min-w-0">
                <div
                  className={`h-10 w-10 shrink-0 rounded-full flex items-center justify-center animate-pulse ${
                    isOutbound ? 'bg-sky-500/15' : 'bg-emerald-500/15'
                  }`}
                >
                  {isOutbound ? (
                    <PhoneOutgoing className="h-5 w-5 text-sky-600" />
                  ) : (
                    <PhoneIncoming className="h-5 w-5 text-emerald-600" />
                  )}
                </div>
                <div className="min-w-0">
                  <p
                    className={`text-[10px] font-extrabold uppercase tracking-wider ${
                      isOutbound ? 'text-sky-700' : 'text-emerald-700'
                    }`}
                  >
                    {isOutbound ? 'Outgoing call' : 'Incoming call'}
                  </p>
                  <p className="text-sm font-bold text-foreground truncate">
                    {displayName}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">
                    {displayPhone}
                    {call.lead?.leadCode
                      ? ` · ${call.lead.leadCode}`
                      : !isOutbound && !call.lead?.customerName && !call.counterpartyName
                        ? ' · not in CRM'
                        : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => dismissCall(call.id)}
                className="p-1 rounded-lg text-muted-foreground hover:bg-accent cursor-pointer"
                aria-label="Dismiss popup"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {!isOutbound && call.ivrOption && (
              <p className="text-xs">
                Pressed <strong>{call.ivrOption}</strong>
                {IVR_OPTION_LABELS[call.ivrOption]
                  ? ` – ${IVR_OPTION_LABELS[call.ivrOption]}`
                  : ''}
              </p>
            )}

            <div className="flex items-center gap-2 pt-0.5">
              {call.lead?.id ? (
                <Link
                  href={`/workspace/sales/leads/${call.lead.id}`}
                  onClick={() => dismissCall(call.id)}
                  className={`flex-1 text-center px-3 py-2 rounded-xl text-white text-xs font-bold ${
                    isOutbound
                      ? 'bg-sky-600 hover:bg-sky-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  Open lead
                </Link>
              ) : (
                <Link
                  href="/calls"
                  onClick={() => dismissCall(call.id)}
                  className={`flex-1 text-center px-3 py-2 rounded-xl text-white text-xs font-bold ${
                    isOutbound
                      ? 'bg-sky-600 hover:bg-sky-700'
                      : 'bg-emerald-600 hover:bg-emerald-700'
                  }`}
                >
                  View Call Logs
                </Link>
              )}
              <button
                type="button"
                onClick={() => dismissCall(call.id)}
                className="px-3 py-2 rounded-xl border bg-background hover:bg-accent text-xs font-bold text-foreground cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
