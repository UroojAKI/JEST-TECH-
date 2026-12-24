import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DownloadRenewalNoticeButton } from './DownloadRenewalNoticeButton';
import { policiesRepository } from '../../repositories/policies.repository';
import { toast } from 'sonner';

vi.mock('../../repositories/policies.repository', () => ({
  policiesRepository: {
    downloadRenewalNotice: vi.fn(),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('DownloadRenewalNoticeButton', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows loading state while downloading and displays success toast on completion', async () => {
    let resolveDownload!: (value: { fileName: string }) => void;
    vi.mocked(policiesRepository.downloadRenewalNotice).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDownload = resolve;
        }),
    );

    render(
      <DownloadRenewalNoticeButton
        policyId="pol-123"
        policyNumber="OG/2025/001"
      />,
    );

    const button = screen.getByRole('button', {
      name: /download renewal notice/i,
    });
    expect(button).toBeEnabled();

    fireEvent.click(button);

    expect(policiesRepository.downloadRenewalNotice).toHaveBeenCalledWith(
      'pol-123',
      'OG/2025/001',
    );
    expect(screen.getByRole('button', { name: /generating/i })).toBeDisabled();

    resolveDownload({ fileName: 'Renewal-Notice-OG_2025_001.pdf' });

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Renewal notice PDF downloaded');
      expect(
        screen.getByRole('button', { name: /download renewal notice/i }),
      ).toBeEnabled();
    });
  });

  it('displays error toast when download fails', async () => {
    vi.mocked(policiesRepository.downloadRenewalNotice).mockRejectedValue(
      new Error('Policy not found'),
    );

    render(<DownloadRenewalNoticeButton policyId="pol-404" />);

    fireEvent.click(
      screen.getByRole('button', { name: /download renewal notice/i }),
    );

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
      expect(
        screen.getByRole('button', { name: /download renewal notice/i }),
      ).toBeEnabled();
    });
  });
});
