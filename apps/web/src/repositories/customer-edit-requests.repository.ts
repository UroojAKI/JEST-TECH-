import { apiClient } from '../lib/api-client';

export type CustomerEditRequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface ChangedFieldDiff {
  section: 'CUSTOMER' | 'VEHICLE' | 'POLICY';
  entityId: string;
  entityLabel: string;
  field: string;
  label: string;
  previousValue: string | boolean | null;
  newValue: string | boolean | null;
}

export interface CustomerEditRequestItem {
  id: string;
  requestCode: string;
  companyId: string;
  customerId: string;
  requestedById: string;
  requestDate: string;
  affectedSections: Array<'CUSTOMER' | 'VEHICLE' | 'POLICY'>;
  previousValues: Record<string, any>;
  proposedValues: Record<string, any>;
  changedFields: ChangedFieldDiff[];
  status: CustomerEditRequestStatus;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
  customer?: {
    id: string;
    customerCode: string;
    firstName: string;
    lastName?: string | null;
    mobile?: string;
  };
  requestedBy?: {
    id: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    role?: { name?: string } | null;
  };
  reviewedBy?: {
    id: string;
    firstName?: string;
    lastName?: string;
    email?: string;
  } | null;
}

export interface SubmitCustomerEditPayload {
  customer?: Record<string, any>;
  vehicles?: Array<Record<string, any>>;
  policies?: Array<Record<string, any>>;
  reason?: string;
}

export const customerEditRequestsRepository = {
  async submitEditRequest(
    customerId: string,
    payload: SubmitCustomerEditPayload,
  ): Promise<CustomerEditRequestItem> {
    const res = await apiClient.post(
      `/customers/${customerId}/edit-requests`,
      payload,
    );
    return res.data;
  },

  async applyDirectAdminEdit(
    customerId: string,
    payload: SubmitCustomerEditPayload,
  ): Promise<{ appliedDirectly: boolean }> {
    const res = await apiClient.patch(
      `/customers/${customerId}/direct-edit`,
      payload,
    );
    return res.data;
  },

  async getCustomerEditRequests(
    customerId: string,
  ): Promise<CustomerEditRequestItem[]> {
    const res = await apiClient.get(`/customers/${customerId}/edit-requests`);
    return Array.isArray(res.data) ? res.data : res.data?.data || [];
  },

  async getMyEditRequests(params?: {
    status?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    data: CustomerEditRequestItem[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const res = await apiClient.get('/customer-edit-requests/my', { params });
    return res.data;
  },

  async getAdminEditRequests(params?: {
    status?: string;
    search?: string;
    page?: number;
    limit?: number;
  }): Promise<{
    data: CustomerEditRequestItem[];
    meta: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
      pendingCount: number;
    };
  }> {
    const res = await apiClient.get('/admin/edit-requests', { params });
    return res.data;
  },

  async approveRequest(requestId: string): Promise<CustomerEditRequestItem> {
    const res = await apiClient.post(`/admin/edit-requests/${requestId}/approve`);
    return res.data;
  },

  async rejectRequest(
    requestId: string,
    rejectionReason: string,
  ): Promise<CustomerEditRequestItem> {
    const res = await apiClient.post(`/admin/edit-requests/${requestId}/reject`, {
      rejectionReason,
    });
    return res.data;
  },
};
