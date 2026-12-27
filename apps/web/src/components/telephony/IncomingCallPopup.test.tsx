import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IncomingCallPopup } from './IncomingCallPopup';
import { telephonyRepository } from '../../repositories/telephony.repository';
import NotificationDrawer from '../dashboard/notification-drawer';
import { apiClient } from '../../lib/api-client';

vi.mock('next/navigation', () => ({
  usePathname: () => '/calls',
}));

vi.mock('next/link', () => ({
  default: ({ href, children, onClick, ...props }: any) => (
    <a href={href} onClick={onClick} {...props}>
      {children}
    </a>
  ),
}));

vi.mock('../../store/auth-store', () => ({
  useAuthStore: (selector: any) =>
    selector({
      isAuthenticated: true,
      _hasHydrated: true,
    }),
}));

vi.mock('../../repositories/telephony.repository', () => ({
  telephonyRepository: {
    getActiveCalls: vi.fn(),
  },
}));

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

describe('Global Incoming/Outgoing Call Popup & Missed Call Notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays incoming and outgoing call popups and closes cleanly via the Close button', async () => {
    vi.mocked(telephonyRepository.getActiveCalls).mockResolvedValue([
      {
        id: 'call-in-1',
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        callType: 'INBOUND',
        callStatus: 'ringing',
        phoneNumber: '+919876543210',
        fromNumber: '+919876543210',
        toNumber: null,
        counterpartyName: 'Kuber Dash',
        ivrOption: '1',
        lead: null,
      },
      {
        id: 'call-out-1',
        createdAt: new Date().toISOString(),
        startedAt: new Date().toISOString(),
        callType: 'OUTBOUND',
        callStatus: 'in-progress',
        phoneNumber: '9123456789',
        fromNumber: '09000000011',
        toNumber: '9123456789',
        counterpartyName: 'Ramesh Kulkarni',
        ivrOption: null,
        lead: {
          id: 'lead-1',
          leadCode: 'LD-001',
          title: 'Renewal',
          customerName: 'Ramesh Kulkarni',
        },
      },
    ]);

    render(<IncomingCallPopup />);

    expect(await screen.findByText('Incoming call')).toBeInTheDocument();
    expect(screen.getByText('Kuber Dash')).toBeInTheDocument();
    expect(screen.getByText('Outgoing call')).toBeInTheDocument();
    expect(screen.getByText('Ramesh Kulkarni')).toBeInTheDocument();

    const closeButtons = screen.getAllByRole('button', { name: 'Close' });
    expect(closeButtons).toHaveLength(2);

    fireEvent.click(closeButtons[0]);
    await waitFor(() => {
      expect(screen.queryByText('Kuber Dash')).not.toBeInTheDocument();
    });
    expect(screen.getByText('Ramesh Kulkarni')).toBeInTheDocument();
  });

  it('shows unread missed call count summary and missed call link inside NotificationDrawer', async () => {
    vi.mocked(apiClient.get).mockResolvedValueOnce({
      data: [
        {
          id: 'n-1',
          title: '3 missed calls from Ramesh Kulkarni',
          message: 'Ramesh Kulkarni (9876543210) tried calling (3 missed calls).',
          type: 'SYSTEM',
          priority: 'HIGH',
          entityType: 'MISSED_CALL',
          entityId: '9876543210',
          actionUrl: '/calls?type=MISSED&phone=9876543210',
          color: 'rose',
          isRead: false,
          createdAt: new Date().toISOString(),
        },
      ],
    });

    render(<NotificationDrawer isOpen onClose={vi.fn()} />);

    expect(await screen.findByText('3 unread missed calls')).toBeInTheDocument();
    expect(screen.getByText('From 1 caller')).toBeInTheDocument();
    expect(screen.getByText('3 missed calls from Ramesh Kulkarni')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View Missed Calls/i })).toHaveAttribute(
      'href',
      '/calls?type=MISSED&phone=9876543210',
    );
  });
});
