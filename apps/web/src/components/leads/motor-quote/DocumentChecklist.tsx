'use client';

import React, { useEffect, useRef, useState } from 'react';
import { DOCUMENT_CHECKLISTS } from './motorFormConfig';
import type { VehicleCategory, PolicyType, UploadedDoc } from './motorFormTypes';
import { CheckCircle2, Upload, FileText, AlertCircle, X, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

interface StagedProposalFile {
  id: string;
  file: File;
  name: string;
  size: number;
  isImage: boolean;
  previewUrl: string | null;
}

interface Props {
  category: VehicleCategory;
  policyType: PolicyType;
  uploadedDocs: UploadedDoc[];
  onDocChange: (docs: UploadedDoc[]) => void;
  quoteFile: File | null;
  onQuoteFileChange: (file: File | null) => void;
  quoteFileKey?: string | null;
}

const ACCEPTED_MIME_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const MAX_FILE_BYTES = 10 * 1024 * 1024;

function isSupportedProposalFile(file: File): boolean {
  if (ACCEPTED_MIME_TYPES.has(file.type.toLowerCase())) return true;
  return /\.(pdf|jpe?g|png|webp)$/i.test(file.name);
}

export function DocumentChecklist({
  category,
  policyType,
  uploadedDocs,
  onDocChange,
  quoteFile,
  onQuoteFileChange,
  quoteFileKey,
}: Props) {
  const [checkedDocs, setCheckedDocs] = useState<Set<string>>(new Set());
  const [stagedFiles, setStagedFiles] = useState<StagedProposalFile[]>([]);
  const [isBatchDragOver, setIsBatchDragOver] = useState(false);
  const [dragOverSlot, setDragOverSlot] = useState<string | null>(null);
  const [selectedStagedId, setSelectedStagedId] = useState<string | null>(null);
  const batchInputRef = useRef<HTMLInputElement>(null);
  const quoteInputRef = useRef<HTMLInputElement>(null);
  const stagedFilesRef = useRef<StagedProposalFile[]>([]);
  const docs = DOCUMENT_CHECKLISTS[category] || [];

  useEffect(() => {
    stagedFilesRef.current = stagedFiles;
  }, [stagedFiles]);

  useEffect(() => {
    return () => {
      stagedFilesRef.current.forEach((item) => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      });
    };
  }, []);

  const toggleDoc = (docName: string) => {
    const updated = new Set(checkedDocs);
    if (updated.has(docName)) {
      updated.delete(docName);
    } else {
      updated.add(docName);
    }
    setCheckedDocs(updated);
  };

  const assignFileToSlot = (docType: string, file: File) => {
    if (!isSupportedProposalFile(file)) {
      toast.error(`${file.name}: Only PDF, JPG, PNG, or WEBP files are supported.`);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error(`${file.name}: Maximum allowed file size is 10MB.`);
      return;
    }
    const updated = uploadedDocs.filter((d) => d.docType !== docType);
    updated.push({ docType, fileName: file.name, file });
    onDocChange(updated);
    setCheckedDocs((prev) => new Set([...prev, docType]));
  };

  const unassignDocSlot = (docType: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    onDocChange(uploadedDocs.filter((d) => d.docType !== docType));
  };

  const handleFileUpload = (docType: string, e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    assignFileToSlot(docType, file);
    e.target.value = '';
  };

  const handleAddBatchFiles = (files: FileList | File[]) => {
    const validFiles: File[] = [];
    Array.from(files).forEach((f) => {
      if (!isSupportedProposalFile(f)) {
        toast.error(`${f.name}: Unsupported format. Use PDF, JPG, PNG, or WEBP.`);
        return;
      }
      if (f.size > MAX_FILE_BYTES) {
        toast.error(`${f.name}: File exceeds 10MB limit.`);
        return;
      }
      validFiles.push(f);
    });
    if (!validFiles.length) return;

    const newStaged: StagedProposalFile[] = validFiles.map((file, idx) => {
      const isImage = file.type.startsWith('image/');
      return {
        id: `proposal-staged-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        name: file.name,
        size: file.size,
        isImage,
        previewUrl: isImage ? URL.createObjectURL(file) : null,
      };
    });

    setStagedFiles((prev) => [...prev, ...newStaged]);
  };

  const assignStagedToSlot = (stagedId: string, docType: string) => {
    const item = stagedFiles.find((s) => s.id === stagedId);
    if (!item) return;

    // Remove this exact File from any previous checklist slot before reassigning
    const withoutSameFile = uploadedDocs.filter(
      (d) => d.docType !== docType && d.file !== item.file,
    );
    withoutSameFile.push({ docType, fileName: item.name, file: item.file });
    onDocChange(withoutSameFile);
    setCheckedDocs((prev) => new Set([...prev, docType]));
    if (quoteFile === item.file) {
      onQuoteFileChange(null);
    }
    setSelectedStagedId(null);
  };

  const assignQuoteFile = (file: File | null) => {
    if (!file) {
      onQuoteFileChange(null);
      return;
    }
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    if (!isPdf) {
      toast.error(`${file.name}: Insurer Quote must be a PDF document.`);
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error(`${file.name}: Maximum allowed file size is 10MB.`);
      return;
    }
    // Unassign from checklist if same file was previously placed there
    if (uploadedDocs.some((d) => d.file === file)) {
      onDocChange(uploadedDocs.filter((d) => d.file !== file));
    }
    onQuoteFileChange(file);
  };

  const assignStagedToQuote = (stagedId: string) => {
    const item = stagedFiles.find((s) => s.id === stagedId);
    if (!item) return;
    assignQuoteFile(item.file);
    setSelectedStagedId(null);
  };

  const getAssignedSlotLabel = (file: File): string | null => {
    const matchedDoc = uploadedDocs.find((d) => d.file === file);
    if (matchedDoc) return matchedDoc.docType;
    if (quoteFile === file) return 'Insurer Quote';
    return null;
  };

  const isUploaded = (docType: string) =>
    uploadedDocs.some((d) => d.docType === docType);

  const isSAOD = policyType === 'SAOD';

  return (
    <div className="space-y-5">
      {/* ── 1. Batch Upload Dropzone (Upload multiple files in one go) ── */}
      <div className="p-4 rounded-2xl border bg-card space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Step 1: Batch Upload Documents
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Select or drag &amp; drop multiple files all at once. Then drag each file into its matching slot below (or click a file then click a slot).
            </p>
          </div>
          <span className="px-2 py-0.5 rounded-full text-[9px] font-bold bg-primary/10 text-primary border border-primary/20 shrink-0">
            Multi-Upload Enabled
          </span>
        </div>

        <div
          className={`p-5 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center gap-2 cursor-pointer transition-all ${
            isBatchDragOver
              ? 'border-primary bg-primary/10 scale-[1.01]'
              : 'border-border hover:border-primary bg-muted/20'
          }`}
          onClick={() => batchInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setIsBatchDragOver(true);
          }}
          onDragLeave={() => setIsBatchDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsBatchDragOver(false);
            if (e.dataTransfer.files?.length) {
              handleAddBatchFiles(e.dataTransfer.files);
            }
          }}
        >
          <input
            type="file"
            ref={batchInputRef}
            multiple
            accept=".pdf,.jpg,.jpeg,.png,.webp"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) handleAddBatchFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="h-10 w-10 rounded-full bg-primary/10 text-primary flex items-center justify-center">
            <Upload className="h-5 w-5" />
          </div>
          <div className="text-center">
            <span className="text-xs font-bold text-foreground">Click to select multiple files</span>
            <span className="text-xs text-muted-foreground"> or drag &amp; drop all documents here</span>
          </div>
          <div className="text-[10px] text-muted-foreground">
            Supports PDF, JPG, PNG, WEBP (up to 10MB per file) • Select multiple files at once
          </div>
        </div>

        {/* Staging Pool / Tray */}
        {stagedFiles.length > 0 && (
          <div className="pt-2">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Uploaded Files Tray ({stagedFiles.length} {stagedFiles.length === 1 ? 'file' : 'files'})
              </span>
              <span className="text-[10px] text-primary font-semibold">
                Drag file into a slot, or click file then click slot
              </span>
            </div>

            <div className="flex items-center gap-2.5 overflow-x-auto pb-2 pt-1">
              {stagedFiles.map((item) => {
                const assignedSlot = getAssignedSlotLabel(item.file);
                const isSelected = selectedStagedId === item.id;
                return (
                  <div
                    key={item.id}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', item.id);
                      e.dataTransfer.effectAllowed = 'copyMove';
                    }}
                    onClick={() => setSelectedStagedId(isSelected ? null : item.id)}
                    className={`relative w-24 h-24 rounded-xl border-2 overflow-hidden shrink-0 cursor-grab active:cursor-grabbing transition-all ${
                      isSelected
                        ? 'ring-2 ring-primary border-primary scale-105'
                        : assignedSlot
                        ? 'border-emerald-500 opacity-95'
                        : 'border-border hover:border-primary/70'
                    }`}
                  >
                    {item.isImage && item.previewUrl ? (
                      <img
                        src={item.previewUrl}
                        alt={item.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center bg-muted/40 p-2 text-center">
                        <FileText className="h-7 w-7 text-rose-600 mb-1" />
                        <span className="text-[8px] font-bold uppercase text-muted-foreground">
                          {(item.size / 1024).toFixed(0)} KB
                        </span>
                      </div>
                    )}
                    <div className="absolute inset-x-0 bottom-0 bg-background/85 backdrop-blur-xs p-1 text-[9px] font-bold truncate">
                      {item.name}
                    </div>
                    {assignedSlot && (
                      <div
                        className="absolute top-1 left-1 max-w-[68px] truncate px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[8px] font-black uppercase"
                        title={assignedSlot}
                      >
                        {assignedSlot}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDocChange(uploadedDocs.filter((d) => d.file !== item.file));
                        if (quoteFile === item.file) onQuoteFileChange(null);
                        setStagedFiles((prev) => prev.filter((s) => s.id !== item.id));
                        if (selectedStagedId === item.id) setSelectedStagedId(null);
                      }}
                      className="absolute top-1 right-1 p-0.5 rounded bg-black/60 text-white hover:bg-destructive hover:text-white"
                      title="Remove from tray"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* ── 2. Document Checklist (Drop Targets) ── */}
      <div className="space-y-3">
        <div>
          <h3 className="font-black text-sm text-foreground">Step 2: Assign Documents to Checklist</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            Drop files from the tray above (or directly from your device) into each required document slot
          </p>
        </div>

        {isSAOD && (
          <div className="p-3 rounded-xl border border-amber-400/40 bg-amber-50/30 dark:bg-amber-900/10 flex gap-2">
            <AlertCircle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-400">
              SAOD: Vehicle inspection report / photographs are mandatory for break-in cases. Ensure active TP policy copy is included.
            </p>
          </div>
        )}

        <div className="space-y-2">
          {docs.map((doc, idx) => {
            const isChecked = checkedDocs.has(doc);
            const uploadedDoc = uploadedDocs.find((d) => d.docType === doc);
            const uploaded = isUploaded(doc);
            const isDragTarget = dragOverSlot === doc;
            return (
              <div
                key={idx}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'copy';
                  setDragOverSlot(doc);
                }}
                onDragLeave={() => setDragOverSlot(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverSlot(null);
                  const stagedId = e.dataTransfer.getData('text/plain');
                  if (stagedId) {
                    assignStagedToSlot(stagedId, doc);
                  } else if (e.dataTransfer.files?.[0]) {
                    assignFileToSlot(doc, e.dataTransfer.files[0]);
                  }
                }}
                onClick={() => {
                  if (selectedStagedId) {
                    assignStagedToSlot(selectedStagedId, doc);
                  }
                }}
                className={`flex items-center justify-between p-3 rounded-xl border-2 transition-all ${
                  isDragTarget
                    ? 'border-primary bg-primary/10 ring-2 ring-primary/40 scale-[1.01]'
                    : uploaded
                    ? 'border-emerald-500/40 bg-emerald-500/5'
                    : selectedStagedId
                    ? 'border-primary/40 border-dashed bg-primary/5 hover:border-primary cursor-pointer'
                    : isChecked
                    ? 'border-primary/30 bg-primary/5'
                    : 'border-border border-dashed bg-card hover:border-primary/50'
                }`}
              >
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleDoc(doc);
                    }}
                    className={`flex-shrink-0 h-5 w-5 rounded border-2 flex items-center justify-center transition-colors ${
                      isChecked || uploaded
                        ? 'bg-emerald-500 border-emerald-500'
                        : 'border-border hover:border-primary'
                    }`}
                  >
                    {(isChecked || uploaded) && (
                      <svg className="h-3 w-3 text-white" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                      </svg>
                    )}
                  </button>
                  <div className="min-w-0">
                    <p className={`text-[11px] font-semibold truncate ${isChecked || uploaded ? 'text-foreground' : 'text-muted-foreground'}`}>
                      {doc}
                    </p>
                    {uploaded && (
                      <p className="text-[9px] text-emerald-600 font-bold flex items-center gap-1 mt-0.5 truncate">
                        <CheckCircle2 className="h-2.5 w-2.5 shrink-0" />
                        <span className="truncate">{uploadedDoc?.fileName}</span>
                        {uploadedDoc?.fileKey && (
                          <span className="px-1 py-0.2 rounded bg-emerald-500/15 text-[8px] uppercase">Saved</span>
                        )}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-shrink-0 ml-3">
                  {uploaded && (
                    <button
                      type="button"
                      onClick={(e) => unassignDocSlot(doc, e)}
                      className="p-1.5 rounded-lg border border-border bg-background text-muted-foreground hover:text-destructive hover:border-destructive/40 transition-colors"
                      title="Remove document from slot"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                  <label onClick={(e) => e.stopPropagation()}>
                    <input
                      type="file"
                      className="hidden"
                      accept=".pdf,.jpg,.jpeg,.png,.webp"
                      onChange={(e) => handleFileUpload(doc, e)}
                    />
                    <span className={`flex items-center gap-1 text-[10px] font-bold px-2.5 py-1.5 rounded-lg cursor-pointer transition-colors ${
                      uploaded
                        ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                        : 'bg-primary/10 text-primary hover:bg-primary/20'
                    }`}>
                      <Upload className="h-3 w-3" />
                      {selectedStagedId && !uploaded
                        ? 'Assign Selected'
                        : uploaded
                          ? 'Re-upload'
                          : 'Drop / Upload'}
                    </span>
                  </label>
                </div>
              </div>
            );
          })}
        </div>

        {/* Progress Summary */}
        <div className="flex items-center justify-between p-3 rounded-xl bg-muted/30 border">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-muted-foreground" />
            <span className="text-[11px] font-bold text-foreground">
              {checkedDocs.size} / {docs.length} documents confirmed ({uploadedDocs.length} attached)
            </span>
          </div>
          <div className="h-1.5 w-24 bg-muted rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-500 rounded-full transition-all"
              style={{ width: `${docs.length ? (checkedDocs.size / docs.length) * 100 : 0}%` }}
            />
          </div>
        </div>
      </div>

      {/* Quote Upload Section (Drop Target) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDragOverSlot('__QUOTE_PDF__');
        }}
        onDragLeave={() => setDragOverSlot(null)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverSlot(null);
          const stagedId = e.dataTransfer.getData('text/plain');
          if (stagedId) {
            assignStagedToQuote(stagedId);
          } else if (e.dataTransfer.files?.[0]) {
            assignQuoteFile(e.dataTransfer.files[0]);
          }
        }}
        onClick={() => {
          if (selectedStagedId) {
            assignStagedToQuote(selectedStagedId);
          } else {
            quoteInputRef.current?.click();
          }
        }}
        className={`p-4 rounded-xl border-2 border-dashed space-y-3 cursor-pointer transition-all ${
          dragOverSlot === '__QUOTE_PDF__'
            ? 'border-primary bg-primary/15 scale-[1.01]'
            : 'border-primary/30 bg-primary/5 hover:border-primary/60'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-primary" />
            <span className="text-xs font-black text-primary">Upload Insurer Quote (PDF)</span>
          </div>
          {quoteFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQuoteFileChange(null);
              }}
              className="text-[10px] font-bold text-destructive hover:underline flex items-center gap-1"
            >
              <Trash2 className="h-3 w-3" /> Remove
            </button>
          )}
        </div>
        <p className="text-[10px] text-muted-foreground">
          Drag &amp; drop a PDF from the tray above, drop a file from your computer, or click to attach
        </p>
        <input
          ref={quoteInputRef}
          type="file"
          className="hidden"
          accept=".pdf"
          onChange={(e) => {
            assignQuoteFile(e.target.files?.[0] || null);
            e.target.value = '';
          }}
        />
        <div className={`flex items-center gap-3 p-3 rounded-xl border transition-all ${
          quoteFile ? 'border-emerald-500/40 bg-emerald-500/5' : 'border-border bg-background'
        }`}>
          <div className={`h-8 w-8 rounded-lg flex items-center justify-center ${quoteFile ? 'bg-emerald-500/20' : 'bg-primary/10'}`}>
            <FileText className={`h-4 w-4 ${quoteFile ? 'text-emerald-600' : 'text-primary'}`} />
          </div>
          <div className="min-w-0 flex-1">
            <p className={`text-[11px] font-bold truncate ${quoteFile ? 'text-emerald-700 dark:text-emerald-400' : 'text-foreground'}`}>
              {quoteFile
                ? quoteFile.name
                : selectedStagedId
                  ? 'Click to assign selected file as Insurer Quote PDF'
                  : 'Click or drop Insurer Quote PDF here'}
            </p>
            <p className="text-[9px] text-muted-foreground">
              {quoteFileKey ? 'Uploaded to server • ' : ''}PDF format, max 10MB
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
