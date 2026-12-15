import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackOfficeAgentDirectory } from './BackOfficeAgentDirectory';
import { apiClient } from '../../lib/api-client';
import { telephonyRepository } from '../../repositories/telephony.repository';

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

vi.mock('../../repositories/telephony.repository', () => ({
  telephonyRepository: {
    callAgent: vi.fn().mockResolvedValue({ id: 'call-1', providerCallSid: 'EXO-1', callStatus: 'queued' }),
  },
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

describe('BackOfficeAgentDirectory (Read-Only Agent Management)', () => {
  const sampleAgent = {
    id: 'agent-1',
    userId: 'user-1',
    agentCode: 'IGSK139',
    agentCodeSystem: 'INTERNAL',
    isActive: true,
    user: {
      id: 'user-1',
      employeeCode: 'EMP-139',
      firstName: 'Praveen',
      lastName: 'Kalagoudar',
      phone: '9886343333',
      email: 'praveen@example.com',
      status: 'ACTIVE',
      branch: { id: 'b-1', name: 'Belagavi HQ' },
    },
    _count: { leads: 12, quotations: 8 },
  };

  const sampleWorkspace = {
    profile: {
      id: 'user-1',
      name: 'Praveen Kalagoudar',
      email: 'praveen@example.com',
      phone: '9886343333',
      status: 'ACTIVE',
      companyId: 'comp-1',
      collectContacts: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      agentProfile: {
        id: 'agent-1',
        clientCodes: [
          { id: 'c-1', value: 'IGSK139', codeSystem: 'INTERNAL', verificationStatus: 'VERIFIED', isPrimary: true },
        ],
        isActive: true,
      },
    },
    portfolio: {
      leadsCreated: 12,
      leadsAssigned: 15,
      leadsConverted: 5,
      leadsLost: 1,
      contactsCreated: 10,
      customersCreated: 9,
      customersManaged: 9,
      policiesIssued: 6,
      renewalsPending: 2,
      pendingTasks: 1,
      overdueTasks: 0,
      quotationsCreated: 8,
    },
    recentLeads: [
      {
        id: 'lead-1',
        leadCode: 'LD-1001',
        title: 'Motor Renewal KA23',
        customerName: 'Sanjay Savant',
        status: 'QUALIFIED',
        createdAt: '2026-12-01T00:00:00Z',
      },
    ],
    recentQuotations: [],
    recentPolicies: [],
    recentCustomers: [],
    recentActivities: [],
    recentTasks: [],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.get as any).mockImplementation((url: string) => {
      if (url === '/agents') {
        return Promise.resolve({ data: { data: [sampleAgent], meta: { total: 1, page: 1, limit: 20, totalPages: 1 } } });
      }
      if (url === '/users/user-1/workspace') {
        return Promise.resolve({ data: sampleWorkspace });
      }
      return Promise.resolve({ data: {} });
    });
  });

  function renderDirectory() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <BackOfficeAgentDirectory />
      </QueryClientProvider>,
    );
  }

  it('renders read-only agent list, supports calling, and opens details drawer with assigned leads', async () => {
    renderDirectory();

    expect(await screen.findByText('Praveen Kalagoudar')).toBeInTheDocument();
    expect(screen.getByText('9886343333')).toBeInTheDocument();
    expect(screen.getByText('Read-Only Access')).toBeInTheDocument();

    // Ensure no Admin mutation controls are rendered
    expect(screen.queryByRole('button', { name: /invite/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reset password/i })).not.toBeInTheDocument();

    // Call agent directly
    fireEvent.click(screen.getByRole('button', { name: /^call$/i }));
    await waitFor(() => {
      expect(telephonyRepository.callAgent).toHaveBeenCalledWith('agent-1');
    });

    // Open read-only Details drawer
    fireEvent.click(screen.getByRole('button', { name: /details/i }));
    expect(await screen.findByText('Sanjay Savant')).toBeInTheDocument();
    expect(screen.getByText('LD-1001')).toBeInTheDocument();
    expect(screen.getByText('Read-Only')).toBeInTheDocument();
  });
});
