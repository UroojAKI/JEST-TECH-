'use client';

import { useQuery, useMutation, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { adminRepository } from '../repositories/admin.repository';
import { toast } from 'sonner';

export function useAdminDashboard() {
  return useQuery({
    queryKey: ['admin-dashboard'],
    queryFn: () => adminRepository.getDashboardMetrics(),
  });
}

export function useAdminUsers(params?: {
  status?: string;
  role?: string;
  search?: string;
  page?: number;
  limit?: number;
  viewAll?: boolean;
}) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin-users', params],
    queryFn: () => adminRepository.getUsersPage(params),
    placeholderData: keepPreviousData,
  });

  const updateStatusMutation = useMutation({
    mutationFn: ({ id, status, reason }: { id: string; status: string; reason?: string }) =>
      adminRepository.updateUserStatus(id, status, reason),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      toast.success('User status updated successfully!');
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to update user status');
    },
  });

  const updateUserMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) =>
      adminRepository.updateUser(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to update user');
    },
  });

  const items = query.data?.items || [];

  return {
    users: items,
    total: query.data?.total ?? items.length,
    page: query.data?.page ?? params?.page ?? 1,
    limit: query.data?.limit ?? params?.limit ?? 50,
    totalPages: query.data?.totalPages ?? 1,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    isError: query.isError,
    updateUserStatus: updateStatusMutation.mutate,
    updateUser: updateUserMutation.mutateAsync,
    isUpdating: updateStatusMutation.isPending || updateUserMutation.isPending,
  };
}

export function useAdminRoles() {
  return useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => adminRepository.getRoles(),
  });
}

export function useRolePermissions(roleId?: string) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin-role-permissions', roleId],
    queryFn: () => (roleId ? adminRepository.getRolePermissions(roleId) : null),
    enabled: !!roleId,
  });

  const updateMutation = useMutation({
    mutationFn: ({ roleId, permissions }: { roleId: string; permissions: any[] }) =>
      adminRepository.updateRolePermissions(roleId, permissions),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-role-permissions', roleId] });
      toast.success('Role permissions updated successfully!');
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to update role permissions');
    },
  });

  return {
    rolePermissions: query.data,
    isLoading: query.isLoading,
    isError: query.isError,
    updateRolePermissions: updateMutation.mutateAsync,
    isUpdating: updateMutation.isPending,
  };
}

export function useAdminBranches() {
  return useQuery({
    queryKey: ['admin-branches'],
    queryFn: () => adminRepository.getBranches(),
  });
}

export function useAdminLookups(type?: string) {
  return useQuery({
    queryKey: ['admin-lookups', type],
    queryFn: () => adminRepository.getLookups(type),
  });
}

export function useNumberSeries() {
  return useQuery({
    queryKey: ['admin-number-series'],
    queryFn: () => adminRepository.getNumberSeries(),
  });
}

export function useSystemConfig() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin-system-config'],
    queryFn: () => adminRepository.getSystemConfig(),
  });

  const updateConfigMutation = useMutation({
    mutationFn: (data: any) => adminRepository.updateSystemConfig(data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-system-config'] });
      toast.success('System configuration updated successfully!');
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.message || 'Failed to update configuration');
    },
  });

  return {
    config: query.data,
    isLoading: query.isLoading,
    updateConfig: updateConfigMutation.mutate,
    isUpdating: updateConfigMutation.isPending,
  };
}

export function useFeatureFlags() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['admin-feature-flags'],
    queryFn: () => adminRepository.getFeatureFlags(),
  });

  const toggleFlagMutation = useMutation({
    mutationFn: ({ id, isEnabled }: { id: string; isEnabled: boolean }) => adminRepository.toggleFeatureFlag(id, isEnabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin-feature-flags'] });
      toast.success('Feature flag state updated!');
    },
  });

  return {
    flags: query.data || [],
    isLoading: query.isLoading,
    toggleFlag: toggleFlagMutation.mutate,
  };
}

export function useAuditLogs(params?: {
  search?: string;
  entity?: string;
  action?: string;
  userId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}) {
  return useQuery({
    queryKey: ['admin-audit-logs', params],
    queryFn: () => adminRepository.getAuditLogs(params),
  });
}


export function useAuditSummary(params?: {
  startDate?: string;
  endDate?: string;
}) {
  return useQuery({
    queryKey: ['admin-audit-summary', params],
    queryFn: () => adminRepository.getAuditSummary(params),
    refetchInterval: 30000,
  });
}

export function useAuditSessions(params?: {
  userId?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}) {
  return useQuery({
    queryKey: ['admin-audit-sessions', params],
    queryFn: () => adminRepository.getUserSessions(params),
    refetchInterval: 30000,
  });
}

export function useAuditTimeline(params?: {
  userId?: string;
  action?: string;
  entity?: string;
  startDate?: string;
  endDate?: string;
  page?: number;
  limit?: number;
}) {
  return useQuery({
    queryKey: ['admin-audit-timeline', params],
    queryFn: () => adminRepository.getActivityTimeline(params),
  });
}

export function useSystemHealth() {
  return useQuery({
    queryKey: ['admin-system-health'],
    queryFn: () => adminRepository.getSystemHealth(),
    refetchInterval: 15000,
  });
}
