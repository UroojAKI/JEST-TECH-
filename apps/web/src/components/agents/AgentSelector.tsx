'use client';

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { UserCheck, Shield, AlertCircle, Loader2, Search, X, ChevronDown, Check } from 'lucide-react';
import { apiClient } from '../../lib/api-client';
import { pickPreferredAgentCode } from './AgentCodeBadge';

export interface AgentOption {
  id: string;
  agentCode?: string | null;
  agentCodeSystem?: string | null;
  externalCodes?: Array<{
    externalCode: string;
    codeSystem: string;
    verificationStatus: string;
    isPrimary: boolean;
  }>;
  isActive: boolean;
  user?: {
    id: string;
    employeeCode?: string | null;
    firstName: string;
    lastName: string;
    email: string;
    phone?: string;
    collectContacts?: boolean;
  };
  collectContacts?: boolean;
}

function resolveOptionIdentity(agent?: AgentOption | null) {
  const name = agent?.user
    ? `${agent.user.firstName || ''} ${agent.user.lastName || ''}`.trim() || 'Agent'
    : 'Direct / System Assigned';
  if (!agent) {
    return { name, code: null, codeSystem: null, badgeText: null };
  }
  const picked = pickPreferredAgentCode({
    externalCodes: agent.externalCodes,
    agentCode: agent.agentCode,
    employeeCode: agent.user?.employeeCode,
  });
  const codeSystem = agent.agentCodeSystem || picked.codeSystem || null;
  const badgeText = picked.code
    ? `${codeSystem ? `${codeSystem}:` : ''}${picked.code}`
    : null;
  return { name, code: picked.code, codeSystem, badgeText };
}

interface Props {
  value?: string | null;
  onChange?: (agentId: string, agentCode: string, codeSystem?: string) => void;
  onManualAgentChange?: (isManual: boolean, details?: { name: string; code?: string; phone?: string }) => void;
  isManualAgent?: boolean;
  manualAgentName?: string;
  readOnly?: boolean;
  className?: string;
  label?: string;
  required?: boolean;
}

export function AgentSelector({
  value,
  onChange,
  onManualAgentChange,
  isManualAgent = false,
  manualAgentName = '',
  readOnly = false,
  className = '',
  label = 'Assigned Agent',
  required = false,
}: Props) {
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isManual, setIsManual] = useState(isManualAgent);
  const [manualName, setManualName] = useState(manualAgentName);
  const [manualCode, setManualCode] = useState('');
  const [manualPhone, setManualPhone] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [totalAgents, setTotalAgents] = useState(0);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setIsManual(isManualAgent);
  }, [isManualAgent]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    let isMounted = true;
    async function loadAgents() {
      try {
        setLoading(true);
        const res = await apiClient.get('/agents?limit=100');
        const data = Array.isArray(res.data) ? res.data : res.data?.data || [];
        const total = Number(res.data?.meta?.total ?? data.length);
        if (isMounted) {
          setAgents(data);
          setTotalAgents(total);
          setError(null);
          if (!value && data.length === 1 && onChange) {
            onChange(data[0].id, data[0].agentCode || '', data[0].agentCodeSystem || undefined);
          }
        }
      } catch (err: any) {
        if (isMounted) {
          setError('Failed to load agents list');
          console.error('AgentSelector fetch error:', err);
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    }
    loadAgents();
    return () => {
      isMounted = false;
    };
  }, []);

  // If agency has more than 100 agents, fetch server-side matches when searching
  useEffect(() => {
    if (totalAgents <= 100) return;
    const term = searchQuery.trim();
    const timer = setTimeout(async () => {
      try {
        const res = await apiClient.get('/agents', {
          params: { limit: 100, ...(term ? { search: term } : {}) },
        });
        const data = Array.isArray(res.data) ? res.data : res.data?.data || [];
        setAgents((prev) => {
          const merged = new Map<string, AgentOption>();
          for (const a of prev) merged.set(a.id, a);
          for (const a of data) merged.set(a.id, a);
          return Array.from(merged.values());
        });
      } catch {
        // Keep cached client results on transient search errors
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, totalAgents]);

  const activeAgents = useMemo(
    () => agents.filter((a) => a.isActive !== false),
    [agents],
  );

  const filteredAgents = useMemo(() => {
    const term = searchQuery.trim().toLowerCase();
    if (!term) return activeAgents;
    return activeAgents.filter((agent) => {
      const fullName = agent.user
        ? `${agent.user.firstName || ''} ${agent.user.lastName || ''}`.trim().toLowerCase()
        : '';
      const code = String(agent.agentCode || '').toLowerCase();
      const employeeCode = String(agent.user?.employeeCode || '').toLowerCase();
      const codeSystem = String(agent.agentCodeSystem || '').toLowerCase();
      const phone = String(agent.user?.phone || '').toLowerCase();
      const email = String(agent.user?.email || '').toLowerCase();
      const extCodes = (agent.externalCodes || [])
        .map((c) => `${c.codeSystem || ''} ${c.externalCode || ''}`.toLowerCase())
        .join(' ');
      return (
        fullName.includes(term) ||
        code.includes(term) ||
        employeeCode.includes(term) ||
        codeSystem.includes(term) ||
        phone.includes(term) ||
        email.includes(term) ||
        extCodes.includes(term)
      );
    });
  }, [activeAgents, searchQuery]);

  const selectedAgent = agents.find((a) => a.id === value);
  const selectedIdentity = resolveOptionIdentity(selectedAgent);

  if (readOnly) {
    return (
      <div className={`space-y-1.5 ${className}`}>
        {label && (
          <label className="text-xs font-semibold text-muted-foreground">
            {label}
          </label>
        )}
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-muted/30 text-sm">
          <Shield className="h-4 w-4 text-primary shrink-0" />
          <span className="font-mono font-bold text-xs bg-primary/10 text-primary px-2 py-0.5 rounded shrink-0">
            {selectedIdentity.code || 'No code'}
          </span>
          <span className="text-foreground font-medium truncate">
            {selectedIdentity.name}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className={`space-y-1.5 ${className}`}>
      {label && (
        <label className="text-xs font-semibold text-foreground flex items-center justify-between">
          <span>
            {label} {required && <span className="text-rose-500">*</span>}
          </span>
          {selectedAgent && (
            <span className="text-[10px] font-mono text-muted-foreground max-w-[180px] truncate">
              {selectedIdentity.badgeText ? `Code: ${selectedIdentity.badgeText}` : selectedIdentity.name}
            </span>
          )}
        </label>
      )}

      {loading ? (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-border bg-card text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Loading agents...</span>
        </div>
      ) : error ? (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-rose-500/30 bg-rose-500/10 text-xs text-rose-600">
          <AlertCircle className="h-3.5 w-3.5" />
          <span>{error}</span>
        </div>
      ) : (
        <div className="space-y-2">
          {/* Mode toggle */}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setIsManual(false);
                onManualAgentChange?.(false);
              }}
              className={`text-[10px] font-bold px-2 py-1 rounded transition-colors ${
                !isManual
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              Registered Agent
            </button>
            <button
              type="button"
              onClick={() => {
                setIsManual(true);
                onChange?.('', 'MANUAL');
                onManualAgentChange?.(true, { name: manualName, code: manualCode, phone: manualPhone });
              }}
              className={`text-[10px] font-bold px-2 py-1 rounded transition-colors ${
                isManual
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted text-muted-foreground hover:bg-muted/80'
              }`}
            >
              Manual Agent Entry
            </button>
          </div>

          {!isManual ? (
            <div ref={dropdownRef} className="relative space-y-1.5">
              {/* Search bar + trigger */}
              <div className="relative flex items-center">
                <Search className="absolute left-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input
                  type="text"
                  value={
                    isDropdownOpen
                      ? searchQuery
                      : selectedAgent
                        ? `${selectedIdentity.badgeText ? `[${selectedIdentity.badgeText}] ` : ''}${selectedIdentity.name}${selectedAgent.user?.phone ? ` • ${selectedAgent.user.phone}` : ''}`
                        : searchQuery
                  }
                  onFocus={() => setIsDropdownOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    if (!isDropdownOpen) setIsDropdownOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setIsDropdownOpen(false);
                    }
                  }}
                  placeholder="Search agent by name, code, or phone..."
                  aria-label="Search and select agent"
                  className="w-full text-xs rounded-lg border border-input bg-card pl-8 pr-14 py-2 text-foreground shadow-xs focus:border-primary focus:outline-hidden focus:ring-1 focus:ring-primary"
                />
                <div className="absolute right-2 flex items-center gap-1">
                  {(searchQuery || selectedAgent) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        if (!isDropdownOpen && selectedAgent) {
                          onChange?.('', '');
                        }
                        setIsDropdownOpen(true);
                      }}
                      className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                      title={searchQuery ? 'Clear search' : 'Clear selected agent'}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setIsDropdownOpen((prev) => !prev)}
                    className="p-0.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                    title="Toggle agent list"
                  >
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${isDropdownOpen ? 'rotate-180' : ''}`} />
                  </button>
                </div>
              </div>

              {isDropdownOpen && (
                <div className="z-30 w-full max-h-56 overflow-y-auto rounded-lg border border-border bg-popover text-popover-foreground shadow-lg divide-y divide-border/50">
                  <button
                    type="button"
                    onClick={() => {
                      onChange?.('', '');
                      setSearchQuery('');
                      setIsDropdownOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 text-xs hover:bg-muted/70 flex items-center justify-between ${
                      !value ? 'bg-primary/5 font-semibold text-primary' : 'text-muted-foreground'
                    }`}
                  >
                    <span>-- Select Authoritative Agent --</span>
                    {!value && <Check className="h-3.5 w-3.5" />}
                  </button>

                  {filteredAgents.length === 0 ? (
                    <div className="px-3 py-3 text-xs text-muted-foreground text-center">
                      No matching agents found for "{searchQuery.trim()}"
                    </div>
                  ) : (
                    filteredAgents.map((agent) => {
                      const identity = resolveOptionIdentity(agent);
                      const isSelected = agent.id === value;
                      return (
                        <button
                          key={agent.id}
                          type="button"
                          onClick={() => {
                            onChange?.(
                              agent.id,
                              identity.code || agent.agentCode || '',
                              identity.codeSystem || undefined,
                            );
                            setSearchQuery('');
                            setIsDropdownOpen(false);
                          }}
                          className={`w-full text-left px-3 py-2 text-xs hover:bg-muted/70 flex items-center justify-between gap-2 transition-colors ${
                            isSelected ? 'bg-primary/10 text-primary font-semibold' : 'text-foreground'
                          }`}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <UserCheck className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            {identity.badgeText && (
                              <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground shrink-0">
                                {identity.badgeText}
                              </span>
                            )}
                            <span className="truncate">{identity.name}</span>
                            {agent.user?.phone && (
                              <span className="text-[11px] text-muted-foreground shrink-0">
                                • {agent.user.phone}
                              </span>
                            )}
                          </div>
                          {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 rounded-lg border border-border bg-muted/20">
              <div>
                <label className="block text-[9px] font-bold text-muted-foreground uppercase mb-0.5">
                  Agent Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  placeholder="Full Name"
                  value={manualName}
                  onChange={(e) => {
                    setManualName(e.target.value);
                    onManualAgentChange?.(true, { name: e.target.value, code: manualCode, phone: manualPhone });
                  }}
                  className="w-full text-xs p-1.5 rounded border border-input bg-background"
                />
              </div>
              <div>
                <label className="block text-[9px] font-bold text-muted-foreground uppercase mb-0.5">
                  Client Agent Code
                </label>
                <input
                  type="text"
                  placeholder="Enter the client's agent code"
                  value={manualCode}
                  onChange={(e) => {
                    setManualCode(e.target.value);
                    onManualAgentChange?.(true, { name: manualName, code: e.target.value, phone: manualPhone });
                  }}
                  className="w-full text-xs p-1.5 rounded border border-input bg-background font-mono"
                />
              </div>
              <div>
                <label className="block text-[9px] font-bold text-muted-foreground uppercase mb-0.5">
                  Phone Number
                </label>
                <input
                  type="tel"
                  maxLength={10}
                  placeholder="10-digit Mobile"
                  value={manualPhone}
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                    setManualPhone(val);
                    onManualAgentChange?.(true, { name: manualName, code: manualCode, phone: val });
                  }}
                  className="w-full text-xs p-1.5 rounded border border-input bg-background"
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
