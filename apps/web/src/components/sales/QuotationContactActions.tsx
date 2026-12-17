'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Phone, ChevronDown, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { telephonyRepository } from '../../repositories/telephony.repository';
import type { SavedMotorQuote } from '../leads/motor-quote/motorFormTypes';

export type ContactActionResourceType =
  | 'QUOTATION'
  | 'HEALTH_CASE'
  | 'LIFE_CASE'
  | 'LOAN_CASE'
  | 'POLICY';

interface Props {
  quote?: SavedMotorQuote;
  record?: Record<string, any>;
  resourceType?: ContactActionResourceType;
  showCallAgent?: boolean;
  alignPicker?: 'left' | 'right';
  customerCallLabel?: string;
}

interface CustomerPhoneOption {
  label: string;
  number: string;
}

function normalizePhoneKey(value?: string | null): string {
  return String(value || '').replace(/\D/g, '').slice(-10);
}

/**
 * Renders Call Agent, Call Customer (with 2-number selector when alternate exists),
 * and WhatsApp placeholder buttons beside the Agent Code badge across Motor, Health, Life, and Loans.
 */
export function QuotationContactActions({
  quote,
  record,
  resourceType = 'QUOTATION',
  showCallAgent = true,
  alignPicker = 'left',
  customerCallLabel,
}: Props) {
  const resolvedCustomerLabel = customerCallLabel ?? (showCallAgent ? 'Call Customer' : 'Call');
  const entity: any = quote ?? record ?? {};
  const [callingTarget, setCallingTarget] = useState<'AGENT' | 'CUSTOMER' | null>(null);
  const [showNumberPicker, setShowNumberPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setShowNumberPicker(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const agentPhone = useMemo(() => {
    const manualAgent = entity?.motorMetadata?.manualAgent || {};
    return String(
      entity?.agent?.user?.phone ||
        entity?.agentExternalCode?.agent?.user?.phone ||
        manualAgent.contact ||
        manualAgent.phone ||
        '',
    ).trim();
  }, [entity]);

  const customerNumbers = useMemo<CustomerPhoneOption[]>(() => {
    const primaryRaw = String(
      entity?.proposerDetails?.mobileNumber ||
        entity?.customerSnapshot?.phone ||
        entity?.customerSnapshot?.mobileNumber ||
        entity?.contact?.phone ||
        entity?.customerPhone ||
        '',
    ).trim();
    const alternateRaw = String(
      entity?.proposerDetails?.alternateMobileNumber ||
        entity?.proposerDetails?.alternatePhone ||
        entity?.customerSnapshot?.alternatePhone ||
        entity?.customerSnapshot?.alternateMobileNumber ||
        entity?.contact?.alternatePhone ||
        entity?.customerAlternatePhone ||
        '',
    ).trim();

    const list: CustomerPhoneOption[] = [];
    const seen = new Set<string>();

    if (primaryRaw) {
      const key = normalizePhoneKey(primaryRaw) || primaryRaw;
      seen.add(key);
      list.push({ label: 'Primary', number: primaryRaw });
    }
    if (alternateRaw) {
      const key = normalizePhoneKey(alternateRaw) || alternateRaw;
      if (!seen.has(key)) {
        seen.add(key);
        list.push({ label: 'Alternative', number: alternateRaw });
      }
    }
    return list;
  }, [entity]);

  const initiateCall = async (target: 'AGENT' | 'CUSTOMER', phoneNumber: string) => {
    if (!entity?.id) return;
    setShowNumberPicker(false);
    setCallingTarget(target);
    try {
      const payload = { target, phoneNumber };
      if (resourceType === 'HEALTH_CASE') {
        await telephonyRepository.callHealthCase(entity.id, payload);
      } else if (resourceType === 'LIFE_CASE') {
        await telephonyRepository.callLifeCase(entity.id, payload);
      } else if (resourceType === 'LOAN_CASE') {
        await telephonyRepository.callLoanCase(entity.id, payload);
      } else if (resourceType === 'POLICY') {
        await telephonyRepository.callPolicy(entity.id, payload);
      } else {
        await telephonyRepository.callQuotation(entity.id, payload);
      }
      toast.success(
        target === 'AGENT'
          ? `Calling Agent (${phoneNumber}) — ringing your phone first...`
          : `Calling Customer (${phoneNumber}) — ringing your phone first...`,
      );
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Unable to start call');
    } finally {
      setCallingTarget(null);
    }
  };

  const handleCustomerCallClick = () => {
    if (customerNumbers.length === 0 || callingTarget !== null) return;
    if (customerNumbers.length === 1) {
      void initiateCall('CUSTOMER', customerNumbers[0].number);
      return;
    }
    setShowNumberPicker((prev) => !prev);
  };

  return (
    <div className="inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap">
      {/* 1. Call Agent */}
      {showCallAgent && (
        <button
          type="button"
          onClick={() => agentPhone && void initiateCall('AGENT', agentPhone)}
          disabled={!agentPhone || callingTarget !== null}
          title={agentPhone ? `Call Agent (${agentPhone})` : 'Agent mobile number not available'}
          className="inline-flex items-center gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3.5 py-2 text-[13px] font-semibold text-blue-700 hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-45 dark:text-blue-300 transition-colors cursor-pointer"
        >
          {callingTarget === 'AGENT' ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Phone className="h-4 w-4" />
          )}
          <span>Call Agent</span>
        </button>
      )}

      {/* 2. Call Customer (single click for 1 number, dropdown picker for 2 numbers) */}
      <div ref={pickerRef} className="relative inline-flex">
        <button
          type="button"
          onClick={handleCustomerCallClick}
          disabled={customerNumbers.length === 0 || callingTarget !== null}
          title={
            customerNumbers.length === 0
              ? 'Customer mobile number not available'
              : customerNumbers.length === 1
                ? `Call Customer (${customerNumbers[0].number})`
                : 'Select customer mobile number to call'
          }
          className={`inline-flex items-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 font-semibold text-emerald-700 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-45 dark:text-emerald-300 transition-colors cursor-pointer ${
            showCallAgent
              ? 'gap-2 px-3.5 py-2 text-[13px]'
              : 'gap-1.5 px-3 py-1.5 text-xs'
          }`}
        >
          {callingTarget === 'CUSTOMER' ? (
            <Loader2 className={`${showCallAgent ? 'h-4 w-4' : 'h-3.5 w-3.5'} animate-spin`} />
          ) : (
            <Phone className={showCallAgent ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
          )}
          <span>{resolvedCustomerLabel}</span>
          {customerNumbers.length > 1 && (
            <ChevronDown className={showCallAgent ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
          )}
        </button>

        {showNumberPicker && customerNumbers.length > 1 && (
          <div
            className={`absolute ${
              alignPicker === 'right' ? 'right-0' : 'left-0'
            } top-full z-30 mt-1 w-56 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-lg`}
          >
            <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-muted-foreground">
              Choose Customer Number
            </div>
            {customerNumbers.map((option) => (
              <button
                key={`${option.label}-${option.number}`}
                type="button"
                onClick={() => void initiateCall('CUSTOMER', option.number)}
                className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs hover:bg-muted transition-colors cursor-pointer"
              >
                <span className="font-medium text-muted-foreground">{option.label}</span>
                <span className="font-mono font-bold text-foreground">{option.number}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 3. WhatsApp placeholder icon (ready for future integration) */}
      <button
        type="button"
        onClick={() => {
          setShowNumberPicker(false);
          toast.info('WhatsApp integration will be enabled soon.');
        }}
        title="WhatsApp (Integration coming soon)"
        aria-label="WhatsApp (Integration coming soon)"
        className={`inline-flex items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-400 transition-colors cursor-pointer ${
          showCallAgent ? 'h-9 w-9' : 'h-8 w-8'
        }`}
      >
        <svg
          viewBox="0 0 24 24"
          className={`${showCallAgent ? 'h-5 w-5' : 'h-4 w-4'} fill-current`}
          aria-hidden="true"
        >
          <path d="M20.52 3.48A11.8 11.8 0 0 0 12.06 0C5.5 0 .16 5.33.16 11.9c0 2.1.55 4.15 1.59 5.96L0 24l6.33-1.66a11.87 11.87 0 0 0 5.73 1.46h.01c6.56 0 11.9-5.34 11.9-11.9 0-3.18-1.24-6.17-3.45-8.42ZM12.07 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.76.99 1-3.66-.24-.38a9.87 9.87 0 0 1-1.51-5.26c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.82 9.82 0 0 1 2.9 7c0 5.46-4.44 9.89-9.88 9.89Zm5.42-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.25-.46-2.38-1.47-.88-.78-1.48-1.75-1.65-2.05-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.18.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.08-.8.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.22 3.08.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.42-.07-.12-.27-.2-.57-.35Z" />
        </svg>
      </button>
    </div>
  );
}
