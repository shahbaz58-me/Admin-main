import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { requireSupabase, supabase } from '../lib/supabase';
import type { Tables } from '../lib/supabase.types';
import { NotificationItem } from '../types';
import { buildNotificationDocId } from '../lib/validation';
import {
  filterClientNotifications,
  isClientNotification,
  normalizeNotificationType,
} from '../lib/notificationFilter';
import { useAuth } from './AuthContext';

interface NotificationContextType {
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
  soundEnabled: boolean;
  setSoundEnabled: (enabled: boolean) => void;
  liveAlertNotifications: NotificationItem[];
  dismissLiveToast: (id: string) => void;
  markAsRead: (id: string) => Promise<void>;
  markAllAsRead: () => Promise<void>;
  deleteNotification: (id: string) => Promise<void>;
  createNotification: (
    type: NotificationItem['type'],
    title: string,
    message: string,
    orderId: string,
    orderNumber: string,
    dedupKey?: string
  ) => Promise<void>;
}

const NotificationContext = createContext<NotificationContextType | undefined>(undefined);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOTIFICATION_SOUND_PREFERENCE_KEY = 'pra-admin-notification-sound-enabled';
function extractOrderNumber(title: string, body: string): string {
  const match = `${title} ${body}`.match(/\b(PRA-\d{2,10})\b/i);
  return match ? match[1].toUpperCase() : '';
}

function mapSupabaseNotificationRow(row: Tables<'notifications'>): NotificationItem {
  return {
    id: row.id,
    type: normalizeNotificationType(row.type),
    title: row.title,
    message: row.body || '',
    orderId: row.brief_id || '',
    orderNumber: extractOrderNumber(row.title, row.body || ''),
    read: Boolean(row.read_at),
    createdAt: row.created_at,
  };
}

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAdmin, loading: authLoading } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [liveAlertNotifications, setLiveAlertNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [soundEnabled, setSoundEnabledState] = useState<boolean>(() => {
    try {
      return typeof window === 'undefined'
        ? true
        : window.localStorage.getItem(NOTIFICATION_SOUND_PREFERENCE_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const hasInitializedRef = useRef<boolean>(false);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const seenDedupKeysRef = useRef<Set<string>>(new Set());
  const notificationsRef = useRef<NotificationItem[]>([]);

  notificationsRef.current = notifications;

  const setSoundEnabled = useCallback((enabled: boolean) => {
    setSoundEnabledState(enabled);
    try {
      window.localStorage.setItem(NOTIFICATION_SOUND_PREFERENCE_KEY, String(enabled));
    } catch {
      // Sound preference remains available for the current app session.
    }
  }, []);

  const createNotification = useCallback(
    async (
      type: NotificationItem['type'],
      title: string,
      message: string,
      orderId: string,
      orderNumber: string,
      dedupKey?: string
    ) => {
      if (!user?.uid || !isAdmin || !supabase) return;

      // Enforce zero admin self-notifications at the persistence boundary
      if (!isClientNotification({ type, title, message })) {
        return;
      }

      const resolvedDedupId = buildNotificationDocId(type, orderId, dedupKey);
      if (resolvedDedupId && seenDedupKeysRef.current.has(resolvedDedupId)) {
        return;
      }

      const briefId = UUID_REGEX.test(orderId) ? orderId : null;
      const cleanTitle = title.slice(0, 128);
      const bodyText = (orderNumber && !cleanTitle.includes(orderNumber)
        ? `[${orderNumber}] ${message}`
        : message
      ).slice(0, 500);

      try {
        if (resolvedDedupId) {
          seenDedupKeysRef.current.add(resolvedDedupId);
        }

        // Single-Writer architecture: Persistent notification routing is handled
        // authoritatively by Supabase database triggers on order_events and messages.
        // Direct frontend inserts into public.notifications are removed to eliminate
        // duplicate rows, self-alerts, and RLS insert violations.
      } catch (err) {
        console.warn('Could not process notification event:', err);
      }
    },
    [user?.uid, isAdmin]
  );

  const createNotificationRef = useRef(createNotification);
  createNotificationRef.current = createNotification;

  useEffect(() => {
    if (authLoading || !user || !isAdmin || !supabase) {
      setNotifications([]);
      setLiveAlertNotifications([]);
      hasInitializedRef.current = false;
      seenIdsRef.current.clear();
      seenDedupKeysRef.current.clear();
      setLoading(authLoading);
      return;
    }

    let active = true;
    const client = supabase;

    const fetchNotifications = async () => {
      const { data, error } = await client
        .from('notifications')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(60);

      if (!active) return;

      if (error) {
        console.warn('Could not load notifications from Supabase:', error.message);
        setLoading(false);
        return;
      }

      // Preserve historical DB rows without deleting them, but show ONLY genuine client updates.
      const items = filterClientNotifications((data ?? []).map(mapSupabaseNotificationRow));
      const newlyAddedUnread: NotificationItem[] = [];

      items.forEach((item) => {
        if (!seenIdsRef.current.has(item.id)) {
          seenIdsRef.current.add(item.id);
          if (hasInitializedRef.current && !item.read) {
            newlyAddedUnread.push(item);
          }
        }
      });

      hasInitializedRef.current = true;
      setNotifications(items);

      setLiveAlertNotifications((prev) => {
        const unreadIdSet = new Set(items.filter((i) => !i.read).map((i) => i.id));
        const stillUnread = prev.filter((p) => unreadIdSet.has(p.id));
        const merged = [...newlyAddedUnread, ...stillUnread];
        const deduped: NotificationItem[] = [];
        const seen = new Set<string>();
        for (const entry of merged) {
          if (!seen.has(entry.id)) {
            seen.add(entry.id);
            deduped.push(entry);
          }
        }
        return deduped.slice(0, 4);
      });

      setLoading(false);
    };

    void fetchNotifications();

    const notificationsChannel = client
      .channel(`admin-notifications-${user.uid}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${user.uid}`,
        },
        () => {
          void fetchNotifications();
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && hasInitializedRef.current) {
          void fetchNotifications();
        }
      });

    return () => {
      active = false;
      void client.removeChannel(notificationsChannel);
    };
  }, [authLoading, user, isAdmin]);

  const dismissLiveToast = (id: string) => {
    setLiveAlertNotifications((prev) => prev.filter((item) => item.id !== id));
  };

  const markAsRead = async (id: string) => {
    dismissLiveToast(id);
    const now = new Date().toISOString();
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    const { error } = await requireSupabase()
      .from('notifications')
      .update({ read_at: now })
      .eq('id', id);
    if (error) {
      throw new Error(error.message);
    }
  };

  const markAllAsRead = async () => {
    setLiveAlertNotifications([]);
    const unread = notifications.filter((n) => !n.read);
    if (unread.length === 0) return;

    const now = new Date().toISOString();
    const unreadIds = unread.map((n) => n.id);
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));

    const { error } = await requireSupabase()
      .from('notifications')
      .update({ read_at: now })
      .in('id', unreadIds);
    if (error) {
      throw new Error(error.message);
    }
  };

  const deleteNotification = async (id: string) => {
    dismissLiveToast(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    const { error } = await requireSupabase().from('notifications').delete().eq('id', id);
    if (error) {
      throw new Error(error.message);
    }
  };

  const unreadCount = notifications.filter((n) => !n.read).length;

  return (
    <NotificationContext.Provider
      value={{
        notifications,
        unreadCount,
        loading,
        soundEnabled,
        setSoundEnabled,
        liveAlertNotifications,
        dismissLiveToast,
        markAsRead,
        markAllAsRead,
        deleteNotification,
        createNotification,
      }}
    >
      {children}
    </NotificationContext.Provider>
  );
};

export const useNotifications = () => {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error('useNotifications must be used within a NotificationProvider');
  }
  return context;
};
