'use client';

import React, { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { policiesRepository } from '../../repositories/policies.repository';
import { formatUserFacingError } from '../../lib/api-client';

interface DownloadRenewalNoticeButtonProps {
  policyId: string;
  policyNumber?: string;
  className?: string;
  compact?: boolean;
}

export function DownloadRenewalNoticeButton({
  policyId,
  policyNumber,
  className = '',
  compact = false,
}: DownloadRenewalNoticeButtonProps) {
  const [isDownloading, setIsDownloading] = useState(false);

  const handleDownload = async () => {
    if (!policyId || isDownloading) return;
    setIsDownloading(true);
    try {
      await policiesRepository.downloadRenewalNotice(policyId, policyNumber);
      toast.success('Renewal notice PDF downloaded');
    } catch (error) {
      const formatted = formatUserFacingError(
        error,
        'Failed to download renewal notice PDF',
      );
      toast.error(formatted.message);
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleDownload}
      disabled={isDownloading || !policyId}
      title="Download Renewal Notice PDF"
      className={`inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-card font-semibold text-foreground shadow-xs transition-colors hover:bg-muted disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap ${
        compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-1.5 text-xs'
      } ${className}`}
    >
      {isDownloading ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
      ) : (
        <Download className="h-3.5 w-3.5 shrink-0" />
      )}
      <span>{isDownloading ? 'Generating...' : 'Download Renewal Notice'}</span>
    </button>
  );
}
