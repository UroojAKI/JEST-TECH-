import { apiClient } from '../lib/api-client';

export interface ClickToCallResult {
  id: string;
  providerCallSid: string | null;
  callStatus: string | null;
}

export interface CallHistoryItem {
  id: string;
  createdAt: string;
  callType: string;
  callOutcome: string;
  callStatus: string | null;
  provider: string | null;
  durationSeconds: number;
  startedAt: string | null;
  endedAt: string | null;
  toNumber: string | null;
  fromNumber: string | null;
  notes: string | null;
  /** null when no CRM user has the agent's number (or nobody answered) */
  agentName: string | null;
  agentNumber: string | null;
  /** null when the number is not in the CRM */
  customerName: string | null;
  customerNumber: string | null;
  ivrOption: string | null;
  hasRecording: boolean;
}

export interface CallLogListItem extends CallHistoryItem {
  lead: { id: string; leadCode: string; customerName: string } | null;
}

export interface CallLogCounts {
  all: number;
  incoming: number;
  outgoing: number;
  missed: number;
}

export interface CallLogPage {
  items: CallLogListItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: CallLogCounts;
  /** When calls were last copied from Exotel (null: not yet since the server started) */
  lastSyncedAt: string | null;
}

export interface CallSyncResult {
  read: number;
  added: number;
  busy?: boolean;
  lastSyncedAt: string | null;
}

export interface CallLogFilters {
  /** MISSED = incoming calls nobody answered */
  type?: '' | 'INBOUND' | 'OUTBOUND' | 'MISSED';
  result?: '' | 'connected' | 'not_connected';
  phone?: string;
  /** "YYYY-MM-DD" */
  from?: string;
  /** "YYYY-MM-DD", included */
  to?: string;
  agentId?: string;
  /** known = in the CRM; unknown = not in the CRM */
  caller?: '' | 'known' | 'unknown';
  page?: number;
}

export interface IncomingCall {
  id: string;
  createdAt: string;
  fromNumber: string | null;
  ivrOption: string | null;
  lead: {
    id: string;
    leadCode: string;
    title: string;
    customerName: string;
  } | null;
}

export interface ActiveCall {
  id: string;
  createdAt: string;
  startedAt: string;
  callType: 'INBOUND' | 'OUTBOUND';
  callStatus: string;
  phoneNumber: string | null;
  fromNumber: string | null;
  toNumber: string | null;
  counterpartyName: string | null;
  ivrOption: string | null;
  lead: {
    id: string;
    leadCode: string;
    title: string;
    customerName: string;
  } | null;
}

function notifyCallStarted() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('jest-call-started'));
  }
}

export const telephonyRepository = {
  /** Incoming calls currently ringing on the logged-in agent's phone */
  async getActiveIncomingCalls(): Promise<IncomingCall[]> {
    const response = await apiClient.get('/telephony/incoming/active');
    return Array.isArray(response.data) ? response.data : [];
  },

  /** Active incoming (ringing) and outgoing (initiating/connecting) calls */
  async getActiveCalls(): Promise<ActiveCall[]> {
    const response = await apiClient.get('/telephony/calls/active');
    return Array.isArray(response.data) ? response.data : [];
  },

  /** Asks the backend to connect the logged-in agent to this lead via Exotel */
  async callLead(leadId: string): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/leads/${leadId}/call`);
    notifyCallStarted();
    return response.data;
  },

  /** Same as callLead, for a contact (Contacts page) */
  async callContact(contactId: string): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/contacts/${contactId}/call`);
    notifyCallStarted();
    return response.data;
  },

  /** Same as callLead, for a customer (Customers page) */
  async callCustomer(customerId: string): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/customers/${customerId}/call`);
    notifyCallStarted();
    return response.data;
  },

  /** Call either the quotation customer (optionally choosing primary/alternate) or assigned agent */
  async callQuotation(
    quotationId: string,
    params: { target: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
  ): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/quotations/${quotationId}/call`, params);
    notifyCallStarted();
    return response.data;
  },

  /** Call either customer (primary/alternate) or assigned agent for Health, Life, or Loan cases */
  async callHealthCase(
    caseId: string,
    params: { target: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
  ): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/health-cases/${caseId}/call`, params);
    notifyCallStarted();
    return response.data;
  },

  async callLifeCase(
    caseId: string,
    params: { target: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
  ): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/life-cases/${caseId}/call`, params);
    notifyCallStarted();
    return response.data;
  },

  async callLoanCase(
    caseId: string,
    params: { target: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
  ): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/loan-cases/${caseId}/call`, params);
    notifyCallStarted();
    return response.data;
  },

  async callPolicy(
    policyId: string,
    params: { target: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
  ): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/policies/${policyId}/call`, params);
    notifyCallStarted();
    return response.data;
  },

  /** Call an agent from Back Office / Admin User Management */
  async callAgent(agentId: string): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/agents/${agentId}/call`);
    notifyCallStarted();
    return response.data;
  },

  /** Same as callLead, for a team member (Team & Users page; admin / back office) */
  async callUser(userId: string): Promise<ClickToCallResult> {
    const response = await apiClient.post(`/telephony/users/${userId}/call`);
    notifyCallStarted();
    return response.data;
  },

  /** Team members for the Call Logs "Agent" filter */
  async listCallAgents(): Promise<{ id: string; name: string }[]> {
    const response = await apiClient.get('/telephony/calls/agents');
    return Array.isArray(response.data) ? response.data : [];
  },

  /** All calls for a lead, newest first */
  async listLeadCalls(leadId: string): Promise<CallHistoryItem[]> {
    const response = await apiClient.get(`/telephony/leads/${leadId}/calls`);
    return Array.isArray(response.data) ? response.data : [];
  },

  /** Call Logs page: every call the user may see, 25 per page */
  async listCalls(filters: CallLogFilters): Promise<CallLogPage> {
    const params: Record<string, string> = { page: String(filters.page ?? 1) };
    if (filters.type) params.type = filters.type;
    if (filters.result) params.result = filters.result;
    if (filters.phone?.trim()) params.phone = filters.phone.trim();
    if (filters.from) params.from = filters.from;
    if (filters.to) params.to = filters.to;
    if (filters.agentId) params.agentId = filters.agentId;
    if (filters.caller) params.caller = filters.caller;
    const response = await apiClient.get('/telephony/calls', { params });
    const data = response.data ?? {};
    const counts = data.counts ?? {};
    return {
      items: Array.isArray(data.items) ? data.items : [],
      total: Number(data.total) || 0,
      page: Number(data.page) || 1,
      pageSize: Number(data.pageSize) || 25,
      counts: {
        all: Number(counts.all) || 0,
        incoming: Number(counts.incoming) || 0,
        outgoing: Number(counts.outgoing) || 0,
        missed: Number(counts.missed) || 0,
      },
      lastSyncedAt: data.lastSyncedAt ?? null,
    };
  },

  /** Copies the last 7 days of calls from Exotel into Call Logs (admin / back office) */
  async syncCalls(): Promise<CallSyncResult> {
    const response = await apiClient.post('/telephony/calls/sync');
    const data = response.data ?? {};
    return {
      read: Number(data.read) || 0,
      added: Number(data.added) || 0,
      busy: Boolean(data.busy),
      lastSyncedAt: data.lastSyncedAt ?? null,
    };
  },

  /** Downloads a recording as audio the browser can play */
  async getRecordingBlob(callId: string): Promise<Blob> {
    const response = await apiClient.get(`/telephony/calls/${callId}/recording`, {
      responseType: 'blob',
    });
    return response.data;
  },
};
