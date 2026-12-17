import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationBellButton } from './NotificationBellButton';
import NotificationDrawer from './notification-drawer';
import { apiClient } from '../../lib/api-client';
import { useAuthStore } from '../../store/auth-store';
import { useUIStore } from '../../store/ui-store';

vi.mock('../../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const renderWithQuery = (ui: React.ReactElement) => {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

describe('NotificationBellButton & NotificationDrawer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUIStore.setState({ isNotificationDrawerOpen: false });
  });

  it('displays live unread badge count when authenticated and opens drawer on click', async () => {
    useAuthStore.setState({
      user: { id: 'u-1', role: 'AGENT' } as any,
      isAuthenticated: true,
    });
    (apiClient.get as any).mockResolvedValueOnce({ data: { count: 3 } });

    renderWithQuery(<NotificationBellButton />);

    expect(await screen.findByText('3')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open notifications' }));
    expect(useUIStore.getState().isNotificationDrawerOpen).toBe(true);
  });

  it('does not poll /notifications/count when unauthenticated', () => {
    useAuthStore.setState({ user: null, isAuthenticated: false });

    renderWithQuery(<NotificationBellButton />);

    expect(apiClient.get).not.toHaveBeenCalled();
  });

  it('renders edit request approval link and marks notification read when clicked', async () => {
    (apiClient.get as any).mockResolvedValueOnce({
      data: [
        {
          id: 'notif-1',
          title: 'Edit Request Approved (CER-2026-000001)',
          message: 'Admin approved your edit request for Yash Patil.',
          type: 'SYSTEM',
          priority: 'HIGH',
          entityType: 'CUSTOMER_EDIT_REQUEST',
          actionUrl: '/crm/customers/cust-1',
          color: 'emerald',
          isRead: false,
          createdAt: '2026-12-17T10:30:00.000Z',
        },
      ],
    });
    (apiClient.patch as any).mockResolvedValueOnce({ data: { isRead: true } });

    const onClose = vi.fn();
    renderWithQuery(<NotificationDrawer isOpen onClose={onClose} />);

    expect(
      await screen.findByText('Edit Request Approved (CER-2026-000001)'),
    ).toBeInTheDocument();
    const viewLink = screen.getByRole('link', { name: /View Customer/i });
    expect(viewLink).toHaveAttribute('href', '/crm/customers/cust-1');

    fireEvent.click(viewLink);

    await waitFor(() => {
      expect(apiClient.patch).toHaveBeenCalledWith('/notifications/notif-1/read');
    });
    expect(onClose).toHaveBeenCalled();
  });
});
