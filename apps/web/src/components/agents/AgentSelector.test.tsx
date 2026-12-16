import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSelector } from './AgentSelector';
import { apiClient } from '../../lib/api-client';

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
  },
}));

describe('AgentSelector search filter', () => {
  const sampleAgents = [
    {
      id: 'agent-1',
      agentCode: 'AG-101',
      agentCodeSystem: 'INTERNAL',
      isActive: true,
      user: {
        id: 'u-1',
        firstName: 'Ramesh',
        lastName: 'Kulkarni',
        email: 'ramesh@example.com',
        phone: '9876543210',
      },
    },
    {
      id: 'agent-2',
      agentCode: 'AG-202',
      agentCodeSystem: 'POS',
      isActive: true,
      user: {
        id: 'u-2',
        firstName: 'Sneha',
        lastName: 'Patil',
        email: 'sneha@example.com',
        phone: '9123456789',
      },
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    (apiClient.get as any).mockResolvedValue({ data: { data: sampleAgents, meta: { total: 2 } } });
  });

  it('filters agents by name, code, or phone and selects chosen agent', async () => {
    const onChange = vi.fn();
    render(<AgentSelector value="" onChange={onChange} />);

    const searchInput = await screen.findByLabelText('Search and select agent');
    fireEvent.focus(searchInput);

    expect(screen.getByText('Ramesh Kulkarni')).toBeInTheDocument();
    expect(screen.getByText('Sneha Patil')).toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'AG-202' } });
    expect(screen.queryByText('Ramesh Kulkarni')).not.toBeInTheDocument();
    expect(screen.getByText('Sneha Patil')).toBeInTheDocument();

    fireEvent.click(screen.getByText('Sneha Patil'));

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith('agent-2', 'AG-202', 'POS');
    });
  });

  it('displays employeeCode instead of missing client code when agentCode is null', async () => {
    (apiClient.get as any).mockResolvedValue({
      data: {
        data: [
          {
            id: 'agent-3',
            agentCode: null,
            isActive: true,
            user: {
              id: 'u-3',
              employeeCode: 'EMP-000016',
              firstName: 'IGSK112',
              lastName: 'RAHUL MALAGE',
              email: 'rahul@example.com',
              phone: '9880000000',
            },
          },
        ],
        meta: { total: 1 },
      },
    });

    const onChange = vi.fn();
    render(<AgentSelector value="" onChange={onChange} />);

    const searchInput = await screen.findByLabelText('Search and select agent');
    fireEvent.focus(searchInput);

    expect(screen.getByText('EMP-000016')).toBeInTheDocument();
    expect(screen.queryByText('Client code not registered')).not.toBeInTheDocument();

    fireEvent.change(searchInput, { target: { value: 'EMP-000016' } });
    fireEvent.click(screen.getByText('IGSK112 RAHUL MALAGE'));

    await waitFor(() => {
      // Displays employeeCode in the UI without forwarding it as an externalAgentCode
      expect(onChange).toHaveBeenCalledWith('agent-3', '', undefined);
    });
  });
});
