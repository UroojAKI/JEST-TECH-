'use client';

import React from 'react';
import { UserCheck } from 'lucide-react';

export interface AgentBadgeSource {
  agentId?: string | null;
  agent?: {
    id?: string;
    agentCode?: string | null;
    user?: {
      id?: string;
      employeeCode?: string | null;
      firstName?: string | null;
      lastName?: string | null;
    } | null;
  } | null;
  agentExternalCode?: {
    id?: string;
    externalCode?: string | null;
    codeSystem?: string | null;
  } | null;
  manualAgent?: {
    isManual?: boolean;
    name?: string | null;
    code?: string | null;
    manualAgentName?: string | null;
    manualAgentCode?: string | null;
  } | null;
  motorMetadata?: {
    manualAgent?: {
      isManual?: boolean;
      name?: string | null;
      code?: string | null;
      manualAgentName?: string | null;
      manualAgentCode?: string | null;
    } | null;
  } | null;
}

export interface ResolvedAgentBadgeInfo {
  code: string | null;
  agentName: string | null;
  externalCode: string | null;
  codeSystem: string | null;
  isManual: boolean;
  isAssigned: boolean;
}

/**
 * Resolves the authoritative agent code and display name from a quotation or case,
 * falling back across registered agentCode, external insurer code, manual agent,
 * and linked user employeeCode.
 */
export function resolveAgentBadgeInfo(
  record?: AgentBadgeSource | null,
  fallback?: AgentBadgeSource | null,
): ResolvedAgentBadgeInfo {
  const agent = record?.agent ?? fallback?.agent ?? null;
  const external = record?.agentExternalCode ?? fallback?.agentExternalCode ?? null;
  const manual =
    record?.manualAgent ??
    record?.motorMetadata?.manualAgent ??
    fallback?.manualAgent ??
    fallback?.motorMetadata?.manualAgent ??
    null;

  const primaryAgentCode = agent?.agentCode?.trim() || null;
  const externalCode = external?.externalCode?.trim() || null;
  const codeSystem = external?.codeSystem?.trim() || null;
  const manualCode = (manual?.code || manual?.manualAgentCode)?.trim() || null;
  const employeeCode = agent?.user?.employeeCode?.trim() || null;

  const code = primaryAgentCode || externalCode || manualCode || employeeCode || null;

  const userName = agent?.user
    ? `${agent.user.firstName || ''} ${agent.user.lastName || ''}`.trim()
    : '';
  const manualName = (manual?.name || manual?.manualAgentName)?.trim() || '';
  const agentName = userName || manualName || null;

  const hasAgentRecord = Boolean(
    code || record?.agentId || fallback?.agentId || agent || manual?.isManual,
  );

  return {
    code,
    agentName,
    externalCode,
    codeSystem,
    isManual: Boolean(manual?.isManual && !agent),
    isAssigned: hasAgentRecord,
  };
}

/**
 * Returns true if any agent code or agent name on the record (or its parent case)
 * matches the case-insensitive search query.
 */
export function matchesAgentSearch(
  record: AgentBadgeSource | null | undefined,
  term: string,
  fallback?: AgentBadgeSource | null,
): boolean {
  const q = term.trim().toLowerCase();
  if (!q) return false;
  const info = resolveAgentBadgeInfo(record, fallback);
  const candidates = [
    info.code,
    info.externalCode,
    info.agentName,
    record?.agent?.user?.employeeCode,
    fallback?.agent?.user?.employeeCode,
  ];
  return candidates.some((val) => Boolean(val && String(val).toLowerCase().includes(q)));
}

interface AgentCodeBadgeProps {
  record?: AgentBadgeSource | null;
  fallback?: AgentBadgeSource | null;
  size?: 'xs' | 'sm';
  className?: string;
}

/**
 * Compact badge showing the assigned agent code (with agent name in hover tooltip),
 * or a subtle "Unassigned" pill when no agent is linked.
 */
export function AgentCodeBadge({
  record,
  fallback,
  size = 'sm',
  className = '',
}: AgentCodeBadgeProps) {
  const info = resolveAgentBadgeInfo(record, fallback);

  const sizeClasses =
    size === 'xs'
      ? 'px-1.5 py-0.5 text-[10px] gap-1'
      : 'px-2 py-0.5 text-[11px] gap-1.5';

  if (!info.code && !info.isAssigned) {
    return (
      <span
        className={`inline-flex items-center rounded-md border border-dashed border-border bg-muted/40 font-medium text-muted-foreground ${sizeClasses} ${className}`}
        title="No agent assigned to this quotation"
      >
        <UserCheck className="h-3 w-3 shrink-0 opacity-70" />
        <span>Agent: Unassigned</span>
      </span>
    );
  }

  const displayLabel = info.code || info.agentName || 'Assigned';
  const tooltipParts = [
    info.agentName ? `Agent: ${info.agentName}` : null,
    info.code ? `Code: ${info.code}` : null,
    info.externalCode && info.externalCode !== info.code
      ? `External${info.codeSystem ? ` (${info.codeSystem})` : ''}: ${info.externalCode}`
      : null,
    info.isManual ? 'Manual Agent' : null,
  ].filter(Boolean);

  return (
    <span
      className={`inline-flex items-center rounded-md border border-primary/25 bg-primary/10 font-mono font-bold text-primary ${sizeClasses} ${className}`}
      title={tooltipParts.join(' · ') || 'Assigned Agent'}
    >
      <UserCheck className="h-3 w-3 shrink-0" />
      <span>Agent: {displayLabel}</span>
    </span>
  );
}
