import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import RenewalManagementPage from './page';
import { policiesRepository } from '../../../repositories/policies.repository';

vi.mock('../../../components/layout/app-shell', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...props }: any) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../../repositories/policies.repository', () => ({
  policiesRepository: {
    getRenewalKpis: vi.fn(),
    getRenewalQueue: vi.fn(),
    markRenewalLost: vi.fn(),
    createRenewalTaskQuote: vi.fn(),
  },
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RenewalManagementPage />
    </QueryClientProvider>,
  );
}

describe('Portal RenewalManagementPage (R-01 to R-03, R-20 to R-26)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (policiesRepository.getRenewalKpis as any).mockResolvedValue({
      dueToday: 1,
      in7Days: 2,
      in15Days: 3,
      in30Days: 4,
      overdue: 0,
      completed: 0,
      renewalOpportunities: 2,
      quotationsGenerated: 1,
      quotationsAccepted: 0,
      policiesRenewed: 0,
      policiesLost: 0,
      conversionPercentage: '0.0%',
      recoveredRevenue: '₹0',
      policiesDue: { dueToday: 1, in7Days: 2, in15Days: 3, in30Days: 4, overdue: 0 },
    });
  });

  it('uses canonical getRenewalQueue, shows real missing/unscored states, and never fabricates fallbacks', async () => {
    (policiesRepository.getRenewalQueue as any).mockResolvedValue({
      data: [
        {
          id: 'pol-incomplete',
          renewalTaskId: 'task-100',
          policyNumber: 'POL-REAL-100',
          productType: 'MOTOR',
          customerName: null,
          customerPhone: null,
          registrationNumber: null,
          insurerName: null,
          lastPremium: null,
          estimatedRenewalPremium: null,
          currentNcb: null,
          nextNcb: null,
          renewalProbability: null,
          retentionScore: null,
          urgency: 'CRITICAL',
          pricingSource: 'REQUIRES_RATING_ENGINE',
          expiryDate: new Date().toISOString(),
          dataQualityStatus: 'INCOMPLETE',
          missingMandatoryFields: ['customerName', 'insurerName', 'registrationNumber', 'currentNcb', 'lastPremium'],
        },
      ],
      meta: { total: 1, page: 1, limit: 25, totalPages: 1 },
      summary: { totalExpiring: 1, dueTodayCount: 1, criticalCount: 1, highCount: 0, mediumCount: 0 },
    });

    (policiesRepository.createRenewalTaskQuote as any).mockResolvedValueOnce({
      success: true,
      quotation: { quotationCode: 'QT-REN-99' },
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('POL-REAL-100')).toBeInTheDocument();
    });

    expect(screen.getByText('Missing customer')).toBeInTheDocument();
    expect(screen.getByText('Missing reg #')).toBeInTheDocument();
    expect(screen.getByText('Missing insurer')).toBeInTheDocument();
    expect(screen.getByText('NCB missing')).toBeInTheDocument();
    expect(screen.getByText('Pending quote')).toBeInTheDocument();
    expect(screen.getByText('Not scored')).toBeInTheDocument();
    expect(screen.getByText('Incomplete record')).toBeInTheDocument();

    // Must NEVER display fabricated placeholders
    expect(screen.queryByText('KA-PENDING')).not.toBeInTheDocument();
    expect(screen.queryByText('Valued Customer')).not.toBeInTheDocument();
    expect(screen.queryByText('POL-REF')).not.toBeInTheDocument();
    expect(screen.queryByText('HDFC ERGO')).not.toBeInTheDocument();
    expect(screen.queryByText('82.5%')).not.toBeInTheDocument();
    expect(screen.queryByText('₹3,42,500')).not.toBeInTheDocument();

    // R-24: Quick Quote calls POST /renewals/tasks/:id/quote
    fireEvent.click(screen.getByRole('button', { name: 'Quick Quote' }));
    await waitFor(() => {
      expect(policiesRepository.createRenewalTaskQuote).toHaveBeenCalledWith('task-100');
    });
  });

  it('wires search to API query and filters RENEWED tab with status-specific empty state (R-20, R-21, R-26)', async () => {
    (policiesRepository.getRenewalQueue as any).mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 25, totalPages: 1 },
      summary: {},
    });

    renderPage();

    // Switch to RENEWED tab
    fireEvent.click(screen.getByRole('button', { name: /Successfully Renewed/i }));
    await waitFor(() => {
      expect(policiesRepository.getRenewalQueue).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'RENEWED', page: 1, limit: 25 }),
      );
      expect(screen.getByText('No policies have been renewed yet.')).toBeInTheDocument();
    });

    // Type search query -> wired to server-side queue search
    fireEvent.change(
      screen.getByPlaceholderText(/Search by customer, vehicle #, insurer, or policy #/i),
      { target: { value: 'KA22AB1234' } },
    );
    await waitFor(
      () => {
        expect(policiesRepository.getRenewalQueue).toHaveBeenCalledWith(
          expect.objectContaining({ status: 'RENEWED', search: 'KA22AB1234' }),
        );
      },
      { timeout: 1500 },
    );
  });
});
