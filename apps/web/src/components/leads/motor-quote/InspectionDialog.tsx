'use client';

import React, { useState, useEffect } from 'react';
import { X, Loader2, Camera, ShieldCheck, CheckCircle2, AlertTriangle, XCircle, FileCheck } from 'lucide-react';
import { toast } from 'sonner';
import { apiClient, getApiErrorMessage } from '../../../lib/api-client';
import { InspectionForm } from './InspectionForm';
import type { InspectionDetails, InspectionPhotoType } from './motorFormTypes';
import { useAuth } from '../../../hooks/useAuth';

interface Props {
  isOpen: boolean;
  quotationId: string;
  inspectionId?: string;
  onClose: () => void;
  onSuccess: () => void;
}

const PHOTO_TYPES: InspectionPhotoType[] = [
  'front',
  'back',
  'left',
  'right',
  'windshield',
  'chassis',
  'odometer',
];

export function InspectionDialog({
  isOpen,
  quotationId,
  inspectionId: initialInspectionId,
  onClose,
  onSuccess,
}: Props) {
  const { user } = useAuth();
  const userRoles: string[] = Array.isArray((user as any)?.roles)
    ? (user as any).roles
    : (user as any)?.role
    ? [(user as any).role]
    : [];
  const userRole = (user as any)?.role || userRoles[0] || 'AGENT';
  const isBackOfficeOrAdmin =
    userRoles.includes('ADMIN') ||
    userRoles.includes('BACK_OFFICE') ||
    userRole === 'ADMIN' ||
    userRole === 'BACK_OFFICE';
  const canWorkInspection =
    isBackOfficeOrAdmin ||
    userRoles.includes('AGENT') ||
    userRole === 'AGENT';

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [serverInspection, setServerInspection] = useState<any>(null);
  const [inspection, setInspection] = useState<InspectionDetails>({
    photos: {
      front: null,
      back: null,
      left: null,
      right: null,
      windshield: null,
      chassis: null,
      odometer: null,
    },
  });

  const [rejectionModalOpen, setRejectionModalOpen] = useState(false);
  const [rejectionCode, setRejectionCode] = useState('BLURRY_PHOTO');
  const [rejectionReason, setRejectionReason] = useState('');
  const [waiverModalOpen, setWaiverModalOpen] = useState(false);
  const [waiverReason, setWaiverReason] = useState('');

  // Fetch or initialize inspection aggregate from server
  const loadInspection = async () => {
    setIsLoading(true);
    try {
      const res = await apiClient.get(`/motor/inspections/${quotationId}`);
      if (res.data) {
        setServerInspection(res.data);
        if (res.data.conductedByType) {
          setInspection((prev) => ({
            ...prev,
            conductedByType: res.data.conductedByType,
            inspectorName: res.data.inspectorName || '',
            inspectorPhone: res.data.inspectorPhone || '',
            inspectorCompany: res.data.inspectorCompany || '',
            inspectionDate: res.data.inspectionDate ? String(res.data.inspectionDate).split('T')[0] : '',
            inspectionTime: res.data.inspectionTime || '',
          }));
        }
      } else if (canWorkInspection) {
        // Opening the dialog requests initialization for this assigned user.
        const createRes = await apiClient.post('/motor/inspections', { quotationId });
        setServerInspection(createRes.data);
      } else {
        setServerInspection(null);
      }
    } catch (e: any) {
      console.warn('Failed to load inspection:', e);
      if (isBackOfficeOrAdmin) {
        toast.error(e?.response?.data?.message || 'Failed to load inspection details');
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && quotationId) {
      loadInspection();
    }
  }, [isOpen, quotationId]);

  if (!isOpen) return null;

  const status = serverInspection?.status || 'REQUIRED';
  const inspectionId = serverInspection?.id || initialInspectionId;

  const uploadedCount = Object.values(inspection.photos).filter(Boolean).length;
  const canSubmitReview =
    Boolean(inspectionId) && (uploadedCount === 7 || serverInspection?.canSubmit);

  // Agent action: Upload 7 photos and call submit-for-review
  const handleSubmitForReview = async () => {
    if (!inspectionId) {
      toast.error('No inspection record found to submit.');
      return;
    }

    const missing = PHOTO_TYPES.filter((type) => !inspection.photos[type]);
    if (missing.length > 0) {
      toast.error(`Please assign all 7 mandatory vehicle inspection photos. Missing: ${missing.join(', ')}`);
      return;
    }

    setIsSaving(true);
    try {
      // 1. Upload 7 mandatory photo files
      const assignments: Array<{ slot: InspectionPhotoType; storageKey: string }> = [];

      for (const photoType of PHOTO_TYPES) {
        const file = inspection.photos[photoType];
        if (file) {
          const formData = new FormData();
          formData.append('file', file);
          formData.append('name', `Motor inspection — ${photoType}`);
          formData.append('entityType', 'INSPECTION');
          formData.append('entityId', inspectionId);
          formData.append('category', `MOTOR_INSPECTION_${photoType.toUpperCase()}`);
          formData.append('tags', `motor,inspection,${photoType}`);

          const upload = await apiClient.post('/documents/upload', formData, {
            headers: { 'Content-Type': 'multipart/form-data' },
          });
          const storageKey = upload.data?.storageKey;
          if (!storageKey) throw new Error(`Storage key missing after ${photoType} upload`);

          assignments.push({ slot: photoType, storageKey });
        }
      }

      // 2. Upload any additional evidence items
      const additionalEvidencePayload: Array<{ storageKey: string; label?: string; notes?: string }> = [];
      if (inspection.additionalEvidence && inspection.additionalEvidence.length > 0) {
        for (const ev of inspection.additionalEvidence) {
          if (ev.file) {
            const formData = new FormData();
            formData.append('file', ev.file);
            formData.append('name', `Additional evidence — ${ev.label || 'Detail'}`);
            formData.append('entityType', 'INSPECTION');
            formData.append('entityId', inspectionId);
            formData.append('category', 'MOTOR_INSPECTION_ADDITIONAL');

            const upload = await apiClient.post('/documents/upload', formData, {
              headers: { 'Content-Type': 'multipart/form-data' },
            });
            const storageKey = upload.data?.storageKey;
            if (storageKey) {
              additionalEvidencePayload.push({
                storageKey,
                label: ev.label,
                notes: ev.notes,
              });
            }
          }
        }
      }

      // 3. Batch assign slots
      await apiClient.post(`/motor/inspections/${inspectionId}/assign-slots`, {
        assignments,
        additionalEvidence: additionalEvidencePayload.length ? additionalEvidencePayload : undefined,
      });

      // 4. Submit for review (transitions IN_PROGRESS -> SUBMITTED_FOR_REVIEW)
      const res = await apiClient.post(`/motor/inspections/${inspectionId}/submit-for-review`, {
        conductedByType: inspection.conductedByType,
        inspectorName: inspection.inspectorName,
        inspectorPhone: inspection.inspectorPhone,
        inspectorCompany: inspection.inspectorCompany,
        inspectionDate: inspection.inspectionDate,
        inspectionTime: inspection.inspectionTime,
        additionalEvidence: additionalEvidencePayload.length ? additionalEvidencePayload : undefined,
      });
      setServerInspection(res.data);

      toast.success('All 7 mandatory photos verified. Inspection submitted for underwriting review!');
      onSuccess();
    } catch (err: any) {
      console.warn('Inspection submit error:', err);
      toast.error(getApiErrorMessage(err, 'Failed to submit inspection for review'));
    } finally {
      setIsSaving(false);
    }
  };

  // Back Office / Admin action: Approve
  const handleApprove = async () => {
    if (!inspectionId) return;
    setIsSaving(true);
    try {
      const res = await apiClient.post(`/motor/inspections/${inspectionId}/approve`, {});
      setServerInspection(res.data);
      toast.success('Inspection approved! Issuance gate cleared.');
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to approve inspection');
    } finally {
      setIsSaving(false);
    }
  };

  // Back Office / Admin action: Reject
  const handleReject = async () => {
    if (!inspectionId || !rejectionReason.trim()) {
      toast.error('Rejection reason is required.');
      return;
    }
    setIsSaving(true);
    try {
      const res = await apiClient.post(`/motor/inspections/${inspectionId}/reject`, {
        reasonCode: rejectionCode,
        reasonText: rejectionReason.trim(),
      });
      setServerInspection(res.data);
      setRejectionModalOpen(false);
      toast.warning('Inspection rejected. Rework requested from agent.');
      onSuccess();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to reject inspection');
    } finally {
      setIsSaving(false);
    }
  };

  // Back Office / Admin action: Waive
  const handleWaive = async () => {
    if (!inspectionId || !waiverReason.trim()) {
      toast.error('Waiver reason is required.');
      return;
    }
    setIsSaving(true);
    try {
      const res = await apiClient.post(`/motor/inspections/${inspectionId}/waive`, {
        reason: waiverReason.trim(),
      });
      setServerInspection(res.data);
      setWaiverModalOpen(false);
      toast.success('Inspection waived by underwriting override.');
      onSuccess();
      onClose();
    } catch (err: any) {
      toast.error(err?.response?.data?.message || 'Failed to waive inspection');
    } finally {
      setIsSaving(false);
    }
  };

  const getStatusBadge = () => {
    switch (status) {
      case 'COMPLETED':
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-600 border border-emerald-500/20"><CheckCircle2 className="h-3.5 w-3.5" /> Approved</span>;
      case 'WAIVED':
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-purple-500/10 text-purple-600 border border-purple-500/20"><FileCheck className="h-3.5 w-3.5" /> Waived</span>;
      case 'SUBMITTED_FOR_REVIEW':
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-blue-500/10 text-blue-600 border border-blue-500/20"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Submitted for Review</span>;
      case 'REJECTED':
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-rose-500/10 text-rose-600 border border-rose-500/20"><XCircle className="h-3.5 w-3.5" /> Rework Required</span>;
      case 'IN_PROGRESS':
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/10 text-amber-600 border border-amber-500/20"><Camera className="h-3.5 w-3.5" /> In Progress</span>;
      default:
        return <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/10 text-amber-600 border border-amber-500/20"><AlertTriangle className="h-3.5 w-3.5" /> Inspection Required</span>;
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-3xl bg-card rounded-xl border shadow-xl flex flex-col max-h-[95vh] overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b bg-muted/10">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-primary/10 flex items-center justify-center border border-primary/20">
              <Camera className="h-5 w-5 text-primary" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-bold text-base text-foreground tracking-tight">
                  Vehicle Inspection
                </h2>
                {getStatusBadge()}
              </div>
              <p className="text-xs text-muted-foreground font-medium">
                {serverInspection?.inspectionCode
                  ? `Code: ${serverInspection.inspectionCode} • `
                  : ''}
                7 mandatory evidence photographs required for policy issuance.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-md hover:bg-muted text-muted-foreground"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 bg-background space-y-4">
          {isLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-muted-foreground">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
              <span className="text-xs">Loading inspection status...</span>
            </div>
          ) : (
            <>
              {status === 'SUBMITTED_FOR_REVIEW' && (
                <div className="p-4 rounded-xl border border-blue-500/30 bg-blue-500/10 text-xs text-blue-700 dark:text-blue-300">
                  <div className="font-bold mb-1">Inspection Under Review</div>
                  All 7 mandatory photos have been submitted. An Underwriting or Back-Office officer must sign off or approve before policy issuance.
                </div>
              )}

              {status === 'REJECTED' && (
                <div className="p-4 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs text-rose-700 dark:text-rose-300">
                  <div className="font-bold mb-1">Inspection Rejected / Rework Requested</div>
                  Reason: {serverInspection?.rejectionReason || 'Photos unclear or invalid'}. Please re-upload the required photos and submit again.
                </div>
              )}

              {status === 'COMPLETED' && (
                <div className="p-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Inspection sign-off is complete. You may now proceed with policy issuance.</span>
                </div>
              )}

              {status === 'WAIVED' && (
                <div className="p-4 rounded-xl border border-purple-500/30 bg-purple-500/10 text-xs text-purple-700 dark:text-purple-300 flex items-center gap-2">
                  <FileCheck className="h-4 w-4 shrink-0" />
                  <span>Inspection has been waived by underwriter override ({serverInspection?.waiverReason || 'Approved'}).</span>
                </div>
              )}

              {/* Assigned agents provide evidence; Back Office reviews it. */}
              {status !== 'COMPLETED' && status !== 'WAIVED' && (
                canWorkInspection && inspectionId ? (
                  <InspectionForm value={inspection} onChange={setInspection} />
                ) : (
                  <div className="p-4 rounded-xl border border-muted bg-muted/20 text-xs text-muted-foreground flex items-center gap-3">
                    <ShieldCheck className="h-5 w-5 shrink-0 text-primary" />
                    <div>
                      <div className="font-bold text-foreground">
                        {inspectionId ? 'Underwriting Process' : 'Inspection Not Initialized'}
                      </div>
                      {inspectionId
                        ? 'Back Office reviews the submitted evidence and clears this gate after approval.'
                        : 'The quotation workflow has not created an inspection record yet. Return to the quotation and retry after inspection is required.'}
                    </div>
                  </div>
                )
              )}
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 border-t bg-card flex items-center justify-between">
          <div className="text-xs text-muted-foreground">
            {canWorkInspection && inspectionId
              ? `${uploadedCount}/7 photos selected locally`
              : 'Underwriting Verification'}
          </div>

          <div className="flex items-center gap-2">
            {/* Assigned Agent submits evidence; Back Office/Admin may submit corrections. */}
            {canWorkInspection && inspectionId && status !== 'COMPLETED' && status !== 'WAIVED' && status !== 'SUBMITTED_FOR_REVIEW' && (
              <button
                type="button"
                onClick={handleSubmitForReview}
                disabled={!canSubmitReview || isSaving}
                className="flex items-center gap-2 px-5 py-2 rounded-md bg-primary text-primary-foreground font-medium text-xs hover:bg-primary/90 disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                Submit for Underwriting Review
              </button>
            )}

            {/* Back Office / Admin Actions */}
            {isBackOfficeOrAdmin && status === 'SUBMITTED_FOR_REVIEW' && (
              <>
                <button
                  type="button"
                  onClick={() => setRejectionModalOpen(true)}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-md border border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 font-medium text-xs"
                >
                  Reject Inspection
                </button>
                <button
                  type="button"
                  onClick={() => setWaiverModalOpen(true)}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-md border border-purple-500/30 bg-purple-500/10 text-purple-600 hover:bg-purple-500/20 font-medium text-xs"
                >
                  Waive Inspection
                </button>
                <button
                  type="button"
                  onClick={handleApprove}
                  disabled={isSaving}
                  className="flex items-center gap-2 px-5 py-2 rounded-md bg-emerald-600 text-white font-medium text-xs hover:bg-emerald-700"
                >
                  {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  Approve Inspection
                </button>
              </>
            )}

            {(status === 'COMPLETED' || status === 'WAIVED') && (
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2 rounded-md bg-primary text-primary-foreground font-medium text-xs hover:bg-primary/90"
              >
                Done
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Rejection Reason Modal */}
      {rejectionModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-card rounded-xl border shadow-xl p-6 space-y-4">
            <h3 className="font-bold text-sm text-foreground">Reject Vehicle Inspection</h3>
            <p className="text-xs text-muted-foreground">
              Please specify the rejection reason so the agent knows what evidence to rectify.
            </p>
            <select
              value={rejectionCode}
              onChange={(e) => setRejectionCode(e.target.value)}
              className="w-full rounded-md border bg-background p-2.5 text-xs"
              aria-label="Rejection reason code"
            >
              <option value="BLURRY_PHOTO">Blurry photo</option>
              <option value="MISSING_EVIDENCE">Missing evidence</option>
              <option value="VEHICLE_MISMATCH">Vehicle mismatch</option>
              <option value="OTHER">Other</option>
            </select>
            <textarea
              value={rejectionReason}
              onChange={(e) => setRejectionReason(e.target.value)}
              placeholder="e.g. Odometer photo is blurry; chassis number is obscured..."
              rows={3}
              className="w-full rounded-md border bg-background p-2.5 text-xs focus:ring-1 focus:ring-primary focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRejectionModalOpen(false)}
                className="px-4 py-2 text-xs rounded-md border hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleReject}
                disabled={!rejectionReason.trim() || isSaving}
                className="px-4 py-2 text-xs rounded-md bg-rose-600 text-white font-bold hover:bg-rose-700 disabled:opacity-50"
              >
                Confirm Rejection
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Waiver Reason Modal */}
      {waiverModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-background/80 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-card rounded-xl border shadow-xl p-6 space-y-4">
            <h3 className="font-bold text-sm text-foreground">Underwriting Waiver Override</h3>
            <p className="text-xs text-muted-foreground">
              Provide the underwriting justification for waiving mandatory inspection.
            </p>
            <textarea
              value={waiverReason}
              onChange={(e) => setWaiverReason(e.target.value)}
              placeholder="e.g. Direct renewal with same insurer; underwriter approved waiver..."
              rows={3}
              className="w-full rounded-md border bg-background p-2.5 text-xs focus:ring-1 focus:ring-primary focus:outline-none"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setWaiverModalOpen(false)}
                className="px-4 py-2 text-xs rounded-md border hover:bg-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleWaive}
                disabled={!waiverReason.trim() || isSaving}
                className="px-4 py-2 text-xs rounded-md bg-purple-600 text-white font-bold hover:bg-purple-700 disabled:opacity-50"
              >
                Confirm Waiver
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
