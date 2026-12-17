'use client';

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Phone,
  Search,
  Eye,
  X,
  Users,
  FileSpreadsheet,
  ShieldCheck,
  TrendingUp,
  Building2,
  Mail,
  Loader2,
  Lock,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiClient } from '../../lib/api-client';
import { telephonyRepository } from '../../repositories/telephony.repository';
import { pickPreferredAgentCode } from '../agents/AgentCodeBadge';
import type { UserWorkspaceData } from '../../repositories/admin.repository';

interface AgentDirectoryRow {
  id: string;
  userId: string;
  agentCode?: string | null;
  agentCodeSystem?: string | null;
  agencyName?: string | null;
  licenseNumber?: string | null;
  isActive: boolean;
  clientCodes?: Array<{
    id: string;
    externalCode: string;
    codeSystem: string;
    verificationStatus: string;
    isPrimary: boolean;
  }>;
  user?: {
    id: string;
    employeeCode?: string | null;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    phone?: string | null;
    status?: string | null;
    branch?: { id: string; name: string; code?: string | null } | null;
  } | null;
  _count?: {
    leads?: number;
    quotations?: number;
  };
}

type DrawerTab = 'LEADS' | 'QUOTATIONS' | 'POLICIES' | 'CUSTOMERS';

export function BackOfficeAgentDirectory() {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const [page, setPage] = useState(1);
  const [callingAgentId, setCallingAgentId] = useState<string | null>(null);
  const [selectedAgent, setSelectedAgent] = useState<AgentDirectoryRow | null>(null);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('LEADS');

  const limit = 20;

  const { data, isLoading, isError } = useQuery({
    queryKey: ['back-office-agents', page, search, statusFilter],
    queryFn: async () => {
      const res = await apiClient.get('/agents', {
        params: {
          page,
          limit,
          ...(search.trim() ? { search: search.trim() } : {}),
          ...(statusFilter !== 'ALL' ? { isActive: statusFilter === 'ACTIVE' } : {}),
        },
      });
      const rows = Array.isArray(res.data) ? res.data : res.data?.data || [];
      const meta = res.data?.meta || { total: rows.length, page, limit, totalPages: 1 };
      return { rows: rows as AgentDirectoryRow[], meta };
    },
    placeholderData: (prev) => prev,
  });

  const selectedUserId = selectedAgent?.user?.id || selectedAgent?.userId;
  const {
    data: workspace,
    isLoading: workspaceLoading,
    isError: workspaceError,
  } = useQuery<UserWorkspaceData>({
    queryKey: ['back-office-agent-workspace', selectedUserId],
    queryFn: async () => {
      const res = await apiClient.get(`/users/${selectedUserId}/workspace`);
      return res.data;
    },
    enabled: Boolean(selectedUserId),
  });

  const handleCallAgent = async (agent: AgentDirectoryRow, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    const phone = agent.user?.phone?.trim();
    if (!phone) {
      toast.error('This agent has no phone number registered.');
      return;
    }
    setCallingAgentId(agent.id);
    try {
      await telephonyRepository.callAgent(agent.id);
      const name = `${agent.user?.firstName || ''} ${agent.user?.lastName || ''}`.trim() || 'Agent';
      toast.success(`Calling ${name} (${phone}) — ringing your phone first...`);
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Unable to place call to agent');
    } finally {
      setCallingAgentId(null);
    }
  };

  const rows = data?.rows || [];
  const total = Number(data?.meta?.total ?? rows.length);
  const totalPages = Math.max(1, Number(data?.meta?.totalPages ?? Math.ceil(total / limit)));

  return (
    <div className="space-y-4">
      {/* Read-Only Banner & Filters */}
      <div className="rounded-xl border bg-card p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-foreground">Agent Directory &amp; Leads</h2>
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                <Lock className="h-3 w-3" />
                Read-Only Access
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-0.5">
              View registered agents, assigned leads, quotations, policies, and place calls directly.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search agent name, code, phone..."
                className="w-full rounded-lg border bg-background pl-8 pr-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE');
                setPage(1);
              }}
              className="rounded-lg border bg-background px-2.5 py-1.5 text-xs font-medium"
            >
              <option value="ALL">All Status</option>
              <option value="ACTIVE">Active Only</option>
              <option value="INACTIVE">Inactive Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* Agent List Table */}
      <div className="rounded-xl border bg-card overflow-hidden">
        {isLoading && rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>Loading agents...</span>
          </div>
        ) : isError ? (
          <div className="p-8 text-center text-xs text-destructive">
            Failed to load agent directory. Please refresh and try again.
          </div>
        ) : rows.length === 0 ? (
          <div className="p-10 text-center text-xs text-muted-foreground space-y-1">
            <Users className="h-7 w-7 mx-auto opacity-50" />
            <p className="font-medium text-foreground">No agents found</p>
            <p>Try adjusting your search or status filter.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-xs">
              <thead className="bg-muted/60 text-muted-foreground">
                <tr className="text-left">
                  <th className="px-4 py-3 font-semibold">Agent</th>
                  <th className="px-4 py-3 font-semibold">Codes</th>
                  <th className="px-4 py-3 font-semibold">Branch / Agency</th>
                  <th className="px-4 py-3 font-semibold">Contact</th>
                  <th className="px-4 py-3 text-right font-semibold">Assigned Leads</th>
                  <th className="px-4 py-3 text-right font-semibold">Quotations</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((agent) => {
                  const fullName =
                    `${agent.user?.firstName || ''} ${agent.user?.lastName || ''}`.trim() ||
                    'Registered Agent';
                  const phone = agent.user?.phone?.trim() || '';
                  const isActive = agent.isActive !== false && agent.user?.status !== 'DISABLED';
                  const pickedCode = pickPreferredAgentCode({
                    externalCodes: agent.clientCodes,
                    agentCode: agent.agentCode,
                    employeeCode: agent.user?.employeeCode,
                  });
                  const displayCode = pickedCode.code
                    ? `${pickedCode.codeSystem ? `${pickedCode.codeSystem}:` : agent.agentCodeSystem && pickedCode.code === agent.agentCode ? `${agent.agentCodeSystem}:` : ''}${pickedCode.code}`
                    : null;
                  return (
                    <tr
                      key={agent.id}
                      onClick={() => {
                        setSelectedAgent(agent);
                        setDrawerTab('LEADS');
                      }}
                      className="hover:bg-muted/30 cursor-pointer transition-colors"
                    >
                      <td className="px-4 py-3">
                        <div className="font-semibold text-foreground">{fullName}</div>
                        <div className="text-[11px] text-muted-foreground font-mono">
                          {agent.user?.employeeCode || agent.licenseNumber || 'Agent Profile'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1">
                          {displayCode ? (
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold text-primary">
                              {displayCode}
                            </span>
                          ) : (
                            <span className="text-muted-foreground">No code</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="text-foreground font-medium">
                          {agent.user?.branch?.name || agent.agencyName || 'Unassigned Branch'}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-mono font-semibold text-foreground">
                          {phone || 'No phone'}
                        </div>
                        {agent.user?.email && (
                          <div className="text-[11px] text-muted-foreground truncate max-w-[180px]">
                            {agent.user.email}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold">
                        {agent._count?.leads ?? 0}
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums font-semibold">
                        {agent._count?.quotations ?? 0}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            isActive
                              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                              : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
                          }`}
                        >
                          {isActive ? 'ACTIVE' : 'INACTIVE'}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={(e) => void handleCallAgent(agent, e)}
                            disabled={!phone || callingAgentId !== null}
                            title={phone ? `Call ${fullName} (${phone})` : 'Agent phone number not on file'}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/30 bg-blue-500/10 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-500/20 disabled:cursor-not-allowed disabled:opacity-45 dark:text-blue-300 transition-colors cursor-pointer"
                          >
                            {callingAgentId === agent.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Phone className="h-3.5 w-3.5" />
                            )}
                            <span>Call</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedAgent(agent);
                              setDrawerTab('LEADS');
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border bg-background px-2.5 py-1.5 text-xs font-semibold hover:bg-muted transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span>Details</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {total > 0 && (
          <div className="flex items-center justify-between border-t px-4 py-3 text-xs text-muted-foreground">
            <div>
              Showing {(page - 1) * limit + 1} to {Math.min(page * limit, total)} of {total} agents
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 hover:bg-muted disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Prev</span>
              </button>
              <span className="px-2 font-medium text-foreground">
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 hover:bg-muted disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Read-Only Slide-Over Agent Details Drawer */}
      {selectedAgent && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs"
          onClick={() => setSelectedAgent(null)}
        >
          <div
            className="h-full w-full max-w-2xl bg-card border-l shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-start justify-between gap-4 border-b px-6 py-4 bg-muted/20">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-lg font-bold text-foreground">
                    {`${selectedAgent.user?.firstName || ''} ${selectedAgent.user?.lastName || ''}`.trim() || 'Agent Details'}
                  </h3>
                  <span className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                    <Lock className="h-2.5 w-2.5" /> Read-Only
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                  {(() => {
                    const pickedDrawerCode = pickPreferredAgentCode({
                      externalCodes: selectedAgent.clientCodes,
                      agentCode: selectedAgent.agentCode,
                      employeeCode: selectedAgent.user?.employeeCode,
                    });
                    if (!pickedDrawerCode.code) return null;
                    const prefix = pickedDrawerCode.codeSystem
                      ? `${pickedDrawerCode.codeSystem}:`
                      : selectedAgent.agentCodeSystem &&
                          pickedDrawerCode.code === selectedAgent.agentCode
                        ? `${selectedAgent.agentCodeSystem}:`
                        : '';
                    return (
                      <span className="font-mono font-bold text-primary">
                        Code: {prefix}
                        {pickedDrawerCode.code}
                      </span>
                    );
                  })()}
                  {selectedAgent.user?.branch?.name && (
                    <span className="inline-flex items-center gap-1">
                      <Building2 className="h-3.5 w-3.5" />
                      {selectedAgent.user.branch.name}
                    </span>
                  )}
                  {selectedAgent.user?.phone && (
                    <span className="inline-flex items-center gap-1 font-mono text-foreground">
                      <Phone className="h-3.5 w-3.5 text-primary" />
                      {selectedAgent.user.phone}
                    </span>
                  )}
                  {selectedAgent.user?.email && (
                    <span className="inline-flex items-center gap-1">
                      <Mail className="h-3.5 w-3.5" />
                      {selectedAgent.user.email}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleCallAgent(selectedAgent)}
                  disabled={!selectedAgent.user?.phone || callingAgentId !== null}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-45 transition-colors cursor-pointer"
                >
                  {callingAgentId === selectedAgent.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Phone className="h-3.5 w-3.5" />
                  )}
                  <span>Call Agent</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedAgent(null)}
                  className="rounded-lg p-1.5 hover:bg-muted text-muted-foreground"
                  aria-label="Close drawer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Drawer Content */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {workspaceLoading ? (
                <div className="py-12 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Loading assigned leads and agent data...</span>
                </div>
              ) : workspaceError || !workspace ? (
                <div className="py-12 text-center text-xs text-destructive">
                  Unable to load agent portfolio details.
                </div>
              ) : (
                <>
                  {/* Portfolio Summary KPIs */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Assigned Leads</div>
                      <div className="text-lg font-black text-foreground">{workspace.portfolio.leadsAssigned}</div>
                    </div>
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Converted Leads</div>
                      <div className="text-lg font-black text-emerald-600">{workspace.portfolio.leadsConverted}</div>
                    </div>
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Customers Managed</div>
                      <div className="text-lg font-black text-foreground">{workspace.portfolio.customersManaged}</div>
                    </div>
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Quotations Created</div>
                      <div className="text-lg font-black text-foreground">{workspace.portfolio.quotationsCreated ?? 0}</div>
                    </div>
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Policies Issued</div>
                      <div className="text-lg font-black text-primary">{workspace.portfolio.policiesIssued}</div>
                    </div>
                    <div className="rounded-xl border bg-muted/30 p-3">
                      <div className="text-[10px] font-bold uppercase text-muted-foreground">Pending Renewals</div>
                      <div className="text-lg font-black text-amber-600">{workspace.portfolio.renewalsPending}</div>
                    </div>
                  </div>

                  {/* External Agent Codes (Read-Only) */}
                  {(workspace.profile.agentProfile?.clientCodes?.length || 0) > 0 && (
                    <div className="rounded-xl border p-3.5 space-y-2">
                      <div className="text-xs font-bold text-foreground">Registered Agent Codes</div>
                      <div className="flex flex-wrap gap-2">
                        {workspace.profile.agentProfile!.clientCodes.map((code) => (
                          <span
                            key={code.id}
                            className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2 py-1 font-mono text-[11px] font-semibold"
                          >
                            <span>{code.codeSystem}: {code.value}</span>
                            {code.isPrimary && (
                              <span className="rounded bg-primary/15 px-1 text-[9px] text-primary">PRIMARY</span>
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Read-Only Portfolio Sub-Tabs */}
                  <div className="flex flex-wrap gap-1.5 border-b pb-2">
                    {[
                      { id: 'LEADS' as const, label: `Assigned Leads (${workspace.recentLeads?.length || 0})`, icon: <TrendingUp className="h-3.5 w-3.5" /> },
                      { id: 'QUOTATIONS' as const, label: `Quotations (${workspace.recentQuotations?.length || 0})`, icon: <FileSpreadsheet className="h-3.5 w-3.5" /> },
                      { id: 'POLICIES' as const, label: `Policies (${workspace.recentPolicies?.length || 0})`, icon: <ShieldCheck className="h-3.5 w-3.5" /> },
                      { id: 'CUSTOMERS' as const, label: `Customers (${workspace.recentCustomers?.length || 0})`, icon: <Users className="h-3.5 w-3.5" /> },
                    ].map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setDrawerTab(tab.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                          drawerTab === tab.id
                            ? 'bg-primary text-primary-foreground'
                            : 'bg-muted/50 text-muted-foreground hover:text-foreground'
                        }`}
                      >
                        {tab.icon}
                        <span>{tab.label}</span>
                      </button>
                    ))}
                  </div>

                  {drawerTab === 'LEADS' && (
                    <div className="space-y-2">
                      {!workspace.recentLeads?.length ? (
                        <p className="py-6 text-center text-xs text-muted-foreground">No assigned leads recorded.</p>
                      ) : (
                        workspace.recentLeads.map((lead) => (
                          <div key={lead.id} className="rounded-lg border p-3 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{lead.customerName}</div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                <span className="font-mono">{lead.leadCode || lead.id.slice(0, 8)}</span>
                                {lead.title ? ` • ${lead.title}` : ''}
                              </div>
                            </div>
                            <div className="text-right shrink-0 space-y-0.5">
                              <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold">
                                {lead.status}
                              </span>
                              <div className="text-[10px] text-muted-foreground">
                                {lead.createdAt ? new Date(lead.createdAt).toLocaleDateString('en-IN') : ''}
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {drawerTab === 'QUOTATIONS' && (
                    <div className="space-y-2">
                      {!workspace.recentQuotations?.length ? (
                        <p className="py-6 text-center text-xs text-muted-foreground">No quotations recorded.</p>
                      ) : (
                        workspace.recentQuotations.map((q) => (
                          <div key={q.id} className="rounded-lg border p-3 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{q.customerName}</div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                <span className="font-mono">{q.quotationCode}</span> • {q.insurerName} ({q.productType})
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="font-bold text-foreground">
                                ₹{Number(q.totalPremium || 0).toLocaleString('en-IN')}
                              </div>
                              <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold">
                                {q.status}
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {drawerTab === 'POLICIES' && (
                    <div className="space-y-2">
                      {!workspace.recentPolicies?.length ? (
                        <p className="py-6 text-center text-xs text-muted-foreground">No issued policies recorded.</p>
                      ) : (
                        workspace.recentPolicies.map((pol) => (
                          <div key={pol.id} className="rounded-lg border p-3 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{pol.customerName}</div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                <span className="font-mono">{pol.policyNumber}</span> • {pol.insurerName}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="font-bold text-foreground">
                                ₹{Number(pol.premiumAmount || 0).toLocaleString('en-IN')}
                              </div>
                              <span className="inline-flex rounded-full bg-emerald-500/10 text-emerald-700 px-2 py-0.5 text-[10px] font-bold">
                                {pol.status}
                              </span>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {drawerTab === 'CUSTOMERS' && (
                    <div className="space-y-2">
                      {!workspace.recentCustomers?.length ? (
                        <p className="py-6 text-center text-xs text-muted-foreground">No customers mapped.</p>
                      ) : (
                        workspace.recentCustomers.map((cust) => (
                          <div key={cust.id} className="rounded-lg border p-3 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="font-semibold text-foreground truncate">{cust.name}</div>
                              <div className="text-[11px] text-muted-foreground truncate">
                                <span className="font-mono">{cust.customerCode}</span>
                                {cust.phone ? ` • ${cust.phone}` : ''}
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="font-bold text-foreground">
                                {cust.activePoliciesCount} Active Policies
                              </div>
                              <div className="text-[10px] text-muted-foreground">
                                GWP ₹{Number(cust.totalGwp || 0).toLocaleString('en-IN')}
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
