'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  ExternalLink,
  Eye,
  Loader2,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AppShell } from '../../../components/layout/app-shell';
import {
  customerEditRequestsRepository,
  CustomerEditRequestItem,
} from '../../../repositories/customer-edit-requests.repository';
import { EditRequestsComparisonTable } from '../../../components/customer/EditRequestsComparisonTable';

type StatusTab = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';

export default function AdminEditRequestsPage() {
  const queryClient = useQueryClient();
  const [statusTab, setStatusTab] = useState<StatusTab>('PENDING');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedRequest, setSelectedRequest] =
    useState<CustomerEditRequestItem | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['admin-edit-requests', statusTab, search, page],
    queryFn: () =>
      customerEditRequestsRepository.getAdminEditRequests({
        status: statusTab,
        search: search.trim() || undefined,
        page,
        limit: 20,
      }),
    staleTime: 15_000,
  });

  const requests = data?.data || [];
  const meta = data?.meta || { page: 1, limit: 20, total: 0, totalPages: 1, pendingCount: 0 };

  const approveMutation = useMutation({
    mutationFn: (requestId: string) =>
      customerEditRequestsRepository.approveRequest(requestId),
    onSuccess: () => {
      toast.success('Edit request approved and applied to records!');
      setSelectedRequest(null);
      setShowRejectBox(false);
      setRejectionReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin-edit-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['customer-detail'] });
      void queryClient.invalidateQueries({ queryKey: ['customer-edit-requests'] });
    },
    onError: (err: any) => {
      toast.error(
        err?.response?.data?.message || 'Failed to approve edit request',
      );
    },
  });

  const rejectMutation = useMutation({
    mutationFn: ({
      requestId,
      reason,
    }: {
      requestId: string;
      reason: string;
    }) => customerEditRequestsRepository.rejectRequest(requestId, reason),
    onSuccess: () => {
      toast.success('Edit request rejected. Original records were not modified.');
      setSelectedRequest(null);
      setShowRejectBox(false);
      setRejectionReason('');
      void queryClient.invalidateQueries({ queryKey: ['admin-edit-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['customer-edit-requests'] });
    },
    onError: (err: any) => {
      toast.error(
        err?.response?.data?.message || 'Failed to reject edit request',
      );
    },
  });

  const openReview = (req: CustomerEditRequestItem) => {
    setSelectedRequest(req);
    setShowRejectBox(false);
    setRejectionReason('');
  };

  return (
    <AppShell>
      <div className="space-y-6 p-6 text-foreground">
        {/* Header */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div>
            <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-primary" />
              <span>Customer Edit Requests</span>
              {meta.pendingCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-500/15 text-amber-700 border border-amber-500/30">
                  {meta.pendingCount} Pending
                </span>
              )}
            </h1>
            <p className="text-xs text-muted-foreground">
              Review and approve or reject Customer, Vehicle, and Policy correction requests submitted by Agents and Backoffice users.
            </p>
          </div>
        </div>

        {/* Status Tabs & Search */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                { id: 'PENDING', label: `Pending (${meta.pendingCount})` },
                { id: 'APPROVED', label: 'Approved' },
                { id: 'REJECTED', label: 'Rejected' },
                { id: 'ALL', label: 'All Requests' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setStatusTab(tab.id);
                  setPage(1);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  statusTab === tab.id
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'border bg-card text-muted-foreground hover:text-foreground hover:bg-accent/50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 rounded-xl border bg-card px-3 py-2 w-full md:w-80">
            <Search className="h-4 w-4 text-muted-foreground shrink-0" />
            <input
              type="text"
              placeholder="Search request #, customer name, or mobile..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="w-full bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            />
          </div>
        </div>

        {/* Requests Table */}
        <div className="border rounded-xl overflow-hidden bg-card text-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead className="bg-muted/40 text-[10px] text-muted-foreground font-bold border-b uppercase">
                <tr>
                  <th className="px-4 py-3">Request #</th>
                  <th className="px-4 py-3">Customer</th>
                  <th className="px-4 py-3">Affected Sections</th>
                  <th className="px-4 py-3">Changed Fields</th>
                  <th className="px-4 py-3">Requested By</th>
                  <th className="px-4 py-3">Request Date</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {isLoading ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-muted-foreground">
                      <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary mb-2" />
                      Loading edit requests...
                    </td>
                  </tr>
                ) : requests.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-12 text-center text-muted-foreground">
                      No {statusTab === 'ALL' ? '' : statusTab.toLowerCase()} edit requests found.
                    </td>
                  </tr>
                ) : (
                  requests.map((req) => (
                    <tr key={req.id} className="hover:bg-accent/30">
                      <td className="px-4 py-3 font-mono font-bold text-primary">
                        {req.requestCode}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-foreground">
                          {req.customer
                            ? `${req.customer.firstName} ${req.customer.lastName || ''}`.trim()
                            : 'Customer'}
                        </div>
                        <div className="text-[11px] text-muted-foreground font-mono">
                          {req.customer?.customerCode}
                          {req.customer?.mobile ? ` • ${req.customer.mobile}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1 flex-wrap">
                          {(req.affectedSections || []).map((sec) => (
                            <span
                              key={sec}
                              className="px-2 py-0.5 rounded text-[10px] font-bold bg-muted text-foreground"
                            >
                              {sec}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-semibold">
                        {(req.changedFields || []).length} field
                        {(req.changedFields || []).length === 1 ? '' : 's'}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold">
                          {req.requestedBy
                            ? `${req.requestedBy.firstName || ''} ${req.requestedBy.lastName || ''}`.trim() ||
                              req.requestedBy.email
                            : '—'}
                        </div>
                        {req.requestedBy?.role?.name && (
                          <div className="text-[10px] text-muted-foreground">
                            {req.requestedBy.role.name}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                        {new Date(req.requestDate || req.createdAt).toLocaleString(
                          'en-IN',
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                            req.status === 'APPROVED'
                              ? 'bg-emerald-500/10 text-emerald-600'
                              : req.status === 'REJECTED'
                                ? 'bg-rose-500/10 text-rose-600'
                                : 'bg-amber-500/10 text-amber-700'
                          }`}
                        >
                          {req.status === 'PENDING' && <Clock className="h-3 w-3" />}
                          {req.status === 'APPROVED' && (
                            <CheckCircle2 className="h-3 w-3" />
                          )}
                          {req.status === 'REJECTED' && (
                            <XCircle className="h-3 w-3" />
                          )}
                          <span>{req.status}</span>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openReview(req)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary/10 text-primary hover:bg-primary/20 font-bold text-xs"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          <span>
                            {req.status === 'PENDING' ? 'Review' : 'View'}
                          </span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Pagination */}
        {meta.totalPages > 1 && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>
              Page {meta.page} of {meta.totalPages} ({meta.total} total)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border bg-card disabled:opacity-50"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= meta.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg border bg-card disabled:opacity-50"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Review Modal */}
      {selectedRequest && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="w-full max-w-2xl rounded-2xl border bg-card shadow-xl flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between px-6 py-4 border-b bg-muted/20">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold font-mono">
                    {selectedRequest.requestCode}
                  </h3>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                      selectedRequest.status === 'APPROVED'
                        ? 'bg-emerald-500/10 text-emerald-600'
                        : selectedRequest.status === 'REJECTED'
                          ? 'bg-rose-500/10 text-rose-600'
                          : 'bg-amber-500/10 text-amber-700'
                    }`}
                  >
                    {selectedRequest.status}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Customer:{' '}
                  <Link
                    href={`/crm/customers/${selectedRequest.customerId}`}
                    className="font-semibold text-primary hover:underline inline-flex items-center gap-1"
                  >
                    <span>
                      {selectedRequest.customer
                        ? `${selectedRequest.customer.firstName} ${selectedRequest.customer.lastName || ''}`.trim()
                        : selectedRequest.customerId}
                    </span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRequest(null)}
                className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 rounded-xl border bg-muted/20">
                <div>
                  <span className="text-[10px] uppercase font-bold text-muted-foreground block">
                    Requested By
                  </span>
                  <span className="font-semibold">
                    {selectedRequest.requestedBy
                      ? `${selectedRequest.requestedBy.firstName || ''} ${selectedRequest.requestedBy.lastName || ''}`.trim() ||
                        selectedRequest.requestedBy.email
                      : '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-muted-foreground block">
                    Request Date
                  </span>
                  <span className="font-semibold">
                    {new Date(
                      selectedRequest.requestDate || selectedRequest.createdAt,
                    ).toLocaleString('en-IN')}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-muted-foreground block">
                    Affected Sections
                  </span>
                  <span className="font-semibold">
                    {(selectedRequest.affectedSections || []).join(', ')}
                  </span>
                </div>
              </div>

              <div className="space-y-2">
                <h4 className="font-bold text-xs uppercase text-muted-foreground">
                  Proposed Changes (Only Modified Fields)
                </h4>
                <EditRequestsComparisonTable
                  changedFields={selectedRequest.changedFields || []}
                />
              </div>

              {selectedRequest.status === 'APPROVED' && (
                <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                  Approved by{' '}
                  <strong>
                    {selectedRequest.reviewedBy
                      ? `${selectedRequest.reviewedBy.firstName || ''} ${selectedRequest.reviewedBy.lastName || ''}`.trim() ||
                        selectedRequest.reviewedBy.email
                      : 'Admin'}
                  </strong>
                  {selectedRequest.reviewedAt
                    ? ` on ${new Date(selectedRequest.reviewedAt).toLocaleString('en-IN')}`
                    : ''}
                  .
                </div>
              )}

              {selectedRequest.status === 'REJECTED' && (
                <div className="p-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300 space-y-1">
                  <div className="font-bold">
                    Rejected by{' '}
                    {selectedRequest.reviewedBy
                      ? `${selectedRequest.reviewedBy.firstName || ''} ${selectedRequest.reviewedBy.lastName || ''}`.trim() ||
                        selectedRequest.reviewedBy.email
                      : 'Admin'}
                    {selectedRequest.reviewedAt
                      ? ` on ${new Date(selectedRequest.reviewedAt).toLocaleString('en-IN')}`
                      : ''}
                  </div>
                  <div>Reason: {selectedRequest.rejectionReason || '—'}</div>
                </div>
              )}

              {selectedRequest.status === 'PENDING' && showRejectBox && (
                <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/5 space-y-2">
                  <label className="font-bold block text-rose-700 dark:text-rose-300">
                    Rejection Reason *
                  </label>
                  <textarea
                    rows={3}
                    placeholder="Enter reason for rejecting this edit request..."
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border bg-background text-xs"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-6 py-4 border-t bg-muted/10">
              {selectedRequest.status === 'PENDING' ? (
                showRejectBox ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setShowRejectBox(false);
                        setRejectionReason('');
                      }}
                      className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-muted"
                    >
                      Back
                    </button>
                    <button
                      type="button"
                      disabled={
                        !rejectionReason.trim() || rejectMutation.isPending
                      }
                      onClick={() =>
                        rejectMutation.mutate({
                          requestId: selectedRequest.id,
                          reason: rejectionReason.trim(),
                        })
                      }
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 disabled:opacity-50"
                    >
                      {rejectMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                      <span>Confirm Reject</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowRejectBox(true)}
                      disabled={approveMutation.isPending}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-rose-500/40 text-rose-600 hover:bg-rose-500/10 text-xs font-bold"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Reject</span>
                    </button>
                    <button
                      type="button"
                      disabled={approveMutation.isPending}
                      onClick={() => approveMutation.mutate(selectedRequest.id)}
                      className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {approveMutation.isPending ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      )}
                      <span>Approve & Apply</span>
                    </button>
                  </>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => setSelectedRequest(null)}
                  className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-muted"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
