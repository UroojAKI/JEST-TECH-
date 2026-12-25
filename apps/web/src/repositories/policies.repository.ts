import { apiClient } from '../lib/api-client';
import { PaginatedResult, PaginationParams } from '../types';

export interface PolicyDocumentItem {
  id: string;
  documentId?: string | null;
  documentType: string;
  fileKey?: string;
  fileName: string;
  fileSize?: number;
  mimeType?: string | null;
  createdAt: string;
  source?: 'POLICY' | 'QUOTATION';
  verificationStatus?: string | null;
}

export interface PolicyVehicle {
  id?: string;
  registrationNumber?: string | null;
  makeModel?: string | null;
  manufactureYearMonth?: string | null;
  engineNumber?: string | null;
  chassisNumber?: string | null;
  fuelType?: string | null;
  rtoLocation?: string | null;
  category?: string | null;
}

export interface PolicyItem {
  id: string;
  policyNumber: string;
  actualPolicyNumber?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  customerName?: string | null;
  customerId?: string | null;
  productLine?: string;
  policyType?: string | null;
  insurerName?: string;
  quotationId?: string | null;
  quotationCode?: string | null;
  idvValue?: number;
  totalPremium?: number;
  netPremium?: number;
  odPremium?: number;
  tpPremium?: number;
  addonPremium?: number;
  discountAmount?: number;
  ncbPercentage?: number;
  gstAmount?: number;
  netPayable?: number;
  premiumAmount?: number;
  status: 'ACTIVE' | 'RENEWAL_DUE' | 'GRACE_PERIOD' | 'EXPIRED' | 'CANCELLED' | string;
  startDate?: string;
  endDate?: string;
  expiryDate?: string;
  odStartDate?: string | null;
  odExpiryDate?: string | null;
  tpStartDate?: string | null;
  tpExpiryDate?: string | null;
  paymentStatus?: string | null;
  documentComplianceStatus?: 'VERIFIED' | 'REQUIRES_VERIFICATION' | 'PENDING_UPLOAD' | 'INVALID' | 'MISSING_LEGACY' | string | null;
  hasPendingApproval?: boolean;
  pendingApprovalCount?: number;
  version?: number;
  paidAmount?: number;
  receiptAmount?: number;
  outstandingBalance?: number;
  renewalExecutive?: string | null;
  healthScore?: number;
  claimsCount?: number;
  createdAt: string;
  vehicle?: PolicyVehicle | null;
  claims?: any[];
  endorsements?: any[];
  documents?: PolicyDocumentItem[];
  payments?: any[];
  renewals?: any[];
  histories?: any[];
}

export const policiesRepository = {
  async getPolicies(params?: Partial<PaginationParams> & { status?: string }): Promise<PaginatedResult<PolicyItem>> {
    const response = await apiClient.get('/policies', { params });
    return response.data;
  },

  async getPolicyAuditReport(params?: Partial<PaginationParams> & { status?: string; search?: string }): Promise<PaginatedResult<PolicyItem>> {
    try {
      const response = await apiClient.get('/policies/audit-report', { params });
      return response.data;
    } catch {
      const response = await apiClient.get('/policies', { params });
      return response.data;
    }
  },

  async getPolicyWorkspace(id: string): Promise<PolicyItem & { health: any; financial: any; campaign: any }> {
    const response = await apiClient.get(`/policies/${id}`);
    return response.data;
  },

  async getPolicyHistory(id: string): Promise<any[]> {
    const response = await apiClient.get(`/policies/${id}/history`);
    return response.data;
  },

  async createPolicy(data: any): Promise<PolicyItem> {
    const quotationId = data?.quotationId || data?.quoteId;
    if (quotationId) {
      const response = await apiClient.post(`/back-office/issue/${quotationId}`, data);
      return response.data;
    }
    const response = await apiClient.post('/policies', data);
    return response.data;
  },

  async renewPolicy(id: string, data: any): Promise<PolicyItem> {
    const response = await apiClient.post(`/policies/${id}/renew`, data);
    return response.data;
  },

  async cancelPolicy(id: string, comments: string): Promise<PolicyItem> {
    const response = await apiClient.post(`/policies/${id}/cancel`, { comments });
    return response.data;
  },

  async issuePolicy(data: any): Promise<PolicyItem> {
    const quotationId = data?.quotationId || data?.quoteId;
    if (quotationId) {
      const response = await apiClient.post(`/back-office/issue/${quotationId}`, data);
      return response.data;
    }
    const response = await apiClient.post('/policies/issue', data);
    return response.data;
  },

  async getBackOfficeQueue(params?: { search?: string; status?: string; page?: number; limit?: number; productType?: 'MOTOR' | 'HEALTH' | 'LIFE' }): Promise<any> {
    // Preserve transport/API failures. An unavailable queue must never look like
    // a successful empty result, otherwise operators may assume work disappeared.
    const response = await apiClient.get('/back-office/queue', { params });
    return response.data;
  },

  async issueFromQueue(quotationId: string, data?: any): Promise<any> {
    const response = await apiClient.post(`/back-office/issue/${quotationId}`, data || {});
    return response.data;
  },

  async getRenewalQueue(params?: { search?: string; urgency?: string; status?: string; productType?: 'ALL' | 'MOTOR' | 'HEALTH' | 'LIFE'; page?: number; limit?: number; maxDays?: number }): Promise<any> {
    const response = await apiClient.get('/policies/renewals/queue', { params });
    return response.data;
  },

  async createRenewalTaskQuote(taskId: string): Promise<any> {
    const response = await apiClient.post(`/renewals/tasks/${taskId}/quote`);
    return response.data;
  },

  async sendRenewalReminder(policyId: string): Promise<any> {
    const response = await apiClient.post(`/policies/renewals/${policyId}/remind`);
    return response.data;
  },

  async escalateRenewal(policyId: string): Promise<any> {
    const response = await apiClient.post(`/policies/renewals/${policyId}/escalate`);
    return response.data;
  },

  async markRenewalLost(
    taskOrPolicyId: string,
    payload: { reason: string; competitorName?: string; notes?: string },
  ): Promise<any> {
    const response = await apiClient.post(`/policies/renewals/${taskOrPolicyId}/lost`, payload);
    return response.data;
  },

  async getRenewalKpis(params?: { from?: string; to?: string }): Promise<any> {
    const response = await apiClient.get('/policies/renewals/kpis', { params });
    return response.data;
  },

  async getRenewalQuotePrefill(policyId: string): Promise<any> {
    const response = await apiClient.get(`/renewals/policies/${policyId}/quote-prefill`);
    const raw = response.data;
    const prefill = raw?.prefill || raw?.data?.prefill || raw?.data || raw;
    return { success: true, prefill };
  },

  async downloadRenewalNotice(policyId: string, policyNumber?: string): Promise<{ fileName: string }> {
    let response;
    try {
      response = await apiClient.get(`/policies/renewals/${policyId}/notice-pdf`, {
        responseType: 'blob',
      });
    } catch (error: any) {
      if (error?.response?.data instanceof Blob) {
        try {
          const text = await error.response.data.text();
          const parsed = JSON.parse(text);
          if (parsed?.message) {
            error.message = Array.isArray(parsed.message)
              ? parsed.message.join(', ')
              : String(parsed.message);
          }
        } catch {
          // Ignore non-JSON error blob and fall through with original error
        }
      }
      throw error;
    }

    const disposition = String(response.headers?.['content-disposition'] || '');
    const match = disposition.match(/filename="?([^"]+)"?/i);
    const safePolicyNo = (policyNumber || policyId).replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = match?.[1] || `Renewal-Notice-${safePolicyNo}.pdf`;

    const blob =
      response.data instanceof Blob
        ? response.data
        : new Blob([response.data], { type: 'application/pdf' });

    if (typeof window !== 'undefined') {
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    }

    return { fileName };
  },
};
