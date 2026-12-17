'use client';

import React from 'react';
import { Bell } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '../../lib/api-client';
import { useAuthStore } from '../../store/auth-store';
import { useUIStore } from '../../store/ui-store';

export function NotificationBellButton({ className }: { className?: string }) {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const setNotificationDrawerOpen = useUIStore(
    (s) => s.setNotificationDrawerOpen,
  );

  const { data } = useQuery<{ count: number }>({
    queryKey: ['notifications-count'],
    queryFn: async () => {
      try {
        const res = await apiClient.get('/notifications/count');
        return { count: Number(res.data?.count || 0) };
      } catch {
        return { count: 0 };
      }
    },
    enabled: isAuthenticated,
    staleTime: 30_000,
    refetchInterval: 30_000,
  });

  const unreadCount = data?.count || 0;

  return (
    <button
      type="button"
      onClick={() => setNotificationDrawerOpen(true)}
      className={
        className ||
        'relative rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground transition-colors'
      }
      title={
        unreadCount > 0
          ? `Notifications (${unreadCount} unread)`
          : 'Notifications'
      }
      aria-label="Open notifications"
    >
      <Bell className="h-4 w-4" />
      {unreadCount > 0 && (
        <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-black flex items-center justify-center leading-none">
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </button>
  );
}
