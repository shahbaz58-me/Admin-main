import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { requireSupabase, supabase } from '../lib/supabase';
import type { Tables } from '../lib/supabase.types';
import { NotificationItem } from '../types';
import { buildNotificationDocId } from '../lib/validation';
import { filterClientNotifications, isClientNotification } from '../lib/notificationFilter';
import {
  buildClientMessageNotification,
  hasDuplicateRecentMessageNotification,
  isInboundClientMessage,
  type IncomingMessagePayload,
} from '../lib/clientMessageNotification';
import { useAuth } from './AuthContext';

interface NotificationContextType {
  notifications: NotificationItem[];
  unreadCount: number;
  loading: boolean;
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
const VALID_NOTIFICATION_TYPES: ReadonlyArray<NotificationItem['type']> = [
  'new_brief',
  'new_message',
  'revision_requested',
  'payment_made',
  'status_change',
  'order_completed',
];

function extractOrderNumber(title: string, body: string): string {
  const match = `${title} ${body}`.match(/\b(PRA-\d{2,10})\b/i);
  return match ? match[1].toUpperCase() : '';
}

function normalizeNotificationType(rawType: string): NotificationItem['type'] {
  if ((VALID_NOTIFICATION_TYPES as readonly string[]).includes(rawType)) {
    return rawType as NotificationItem['type'];
  }
  return 'status_change';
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
  const hasInitializedRef = useRef<boolean>(false);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const seenDedupKeysRef = useRef<Set<string>>(new Set());
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const notificationsRef = useRef<NotificationItem[]>([]);
  const briefMetaCacheRef = useRef<
    Map<string, { orderNumber?: string | null; clientName?: string | null }>
  >(new Map());

  notificationsRef.current = notifications;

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

        const { data, error } = await supabase
          .from('notifications')
          .insert({
            recipient_id: user.uid,
            brief_id: briefId,
            type,
            title: cleanTitle,
            body: bodyText,
            read_at: null,
          })
          .select('*')
          .single();

        if (error) {
          console.warn('Could not persist notification to Supabase:', error.message);
          return;
        }

        if (data) {
          const mapped = mapSupabaseNotificationRow(data);
          if (isClientNotification(mapped)) {
            seenIdsRef.current.add(mapped.id);
            setNotifications((prev) =>
              [mapped, ...prev.filter((item) => item.id !== mapped.id)].slice(0, 60)
            );
            setLiveAlertNotifications((prev) =>
              [mapped, ...prev.filter((item) => item.id !== mapped.id)].slice(0, 4)
            );
          }
        }
      } catch (err) {
        console.warn('Could not persist notification:', err);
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
      seenMessageIdsRef.current.clear();
      briefMetaCacheRef.current.clear();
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

    const resolveBriefMeta = async (briefId: string) => {
      const cached = briefMetaCacheRef.current.get(briefId);
      if (cached) return cached;

      const { data: briefRow } = await client
        .from('briefs')
        .select('order_number, client_name')
        .eq('id', briefId)
        .maybeSingle();

      const meta = {
        orderNumber: briefRow?.order_number ?? null,
        clientName: briefRow?.client_name ?? null,
      };
      briefMetaCacheRef.current.set(briefId, meta);
      return meta;
    };

    const handleIncomingClientMessage = async (rawRow: unknown) => {
      if (!active) return;
      const row = rawRow as Partial<IncomingMessagePayload> | null | undefined;
      if (!isInboundClientMessage(row, user.uid)) {
        return;
      }

      if (seenMessageIdsRef.current.has(row.id)) {
        return;
      }
      seenMessageIdsRef.current.add(row.id);

      const briefMeta = await resolveBriefMeta(row.brief_id).catch(() => ({
        orderNumber: null,
        clientName: null,
      }));
      if (!active) return;

      const built = buildClientMessageNotification(row, briefMeta);

      if (
        hasDuplicateRecentMessageNotification(
          notificationsRef.current,
          built,
          row.created_at
        )
      ) {
        return;
      }

      await createNotificationRef.current(
        'new_message',
        built.title,
        built.message,
        built.orderId,
        built.orderNumber,
        built.dedupKey
      );
    };

    void fetchNotifications();

    const notificationsChannel = client
      .channel(`admin-notifications-${user.uid}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'notifications' },
        () => {
          void fetchNotifications();
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && hasInitializedRef.current) {
          void fetchNotifications();
        }
      });

    const messagesChannel = client
      .channel(`admin-inbound-client-messages-${user.uid}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'messages',
          filter: 'sender_role=eq.client',
        },
        (payload) => {
          void handleIncomingClientMessage(payload.new);
        }
      )
      .subscribe();

    return () => {
      active = false;
      void client.removeChannel(notificationsChannel);
      void client.removeChannel(messagesChannel);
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
