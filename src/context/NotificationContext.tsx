import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { NotificationItem } from '../types';
import { supabase } from '../lib/supabase';
import type { Tables } from '../lib/supabase.types';
import { useAuth } from './AuthContext';

type NotificationRow = Tables<'notifications'>;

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

function mapNotification(row: NotificationRow): NotificationItem {
  const normalizedType: NotificationItem['type'] =
    row.type === 'new_brief' ||
    row.type === 'new_message' ||
    row.type === 'revision_requested' ||
    row.type === 'payment_made' ||
    row.type === 'status_change' ||
    row.type === 'order_completed'
      ? row.type
      : row.type === 'brief_submitted'
      ? 'new_brief'
      : row.type === 'deliverable'
      ? 'status_change'
      : 'status_change';

  return {
    id: row.id,
    type: normalizedType,
    title: row.title,
    message: row.body,
    orderId: row.brief_id || '',
    orderNumber: '',
    read: Boolean(row.read_at),
    createdAt: row.created_at,
  };
}

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAdmin, loading: authLoading } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [liveAlertNotifications, setLiveAlertNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const hasInitializedRef = useRef(false);
  const seenIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (authLoading || !user || !isAdmin || !supabase) {
      setNotifications([]);
      setLiveAlertNotifications([]);
      hasInitializedRef.current = false;
      seenIdsRef.current.clear();
      setLoading(authLoading);
      return;
    }

    let active = true;
    const refresh = async () => {
      const { data, error } = await supabase
        .from('notifications')
        .select('*')
        .eq('recipient_id', user.uid)
        .order('created_at', { ascending: false })
        .limit(60);
      if (error) throw error;
      if (!active) return;
      const items = (data || []).map(mapNotification);
      const newlyAddedUnread: NotificationItem[] = [];

      for (const item of items) {
        if (!seenIdsRef.current.has(item.id)) {
          seenIdsRef.current.add(item.id);
          if (hasInitializedRef.current && !item.read) newlyAddedUnread.push(item);
        }
      }
      hasInitializedRef.current = true;
      setNotifications(items);
      setLiveAlertNotifications((previous) => {
        const unreadIds = new Set(items.filter((item) => !item.read).map((item) => item.id));
        const merged = [...newlyAddedUnread, ...previous.filter((item) => unreadIds.has(item.id))];
        const deduped = merged.filter((item, index) => merged.findIndex((x) => x.id === item.id) === index);
        return deduped.slice(0, 4);
      });
    };

    setLoading(true);
    void refresh()
      .catch((error: unknown) => {
        if (active) {
          console.error('Supabase notifications load failed:', error);
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const channel = supabase
      .channel(`admin-notifications:${user.uid}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${user.uid}`,
        },
        () => {
          void refresh().catch((error: unknown) =>
            console.error('Supabase notification refresh failed:', error)
          );
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void refresh().catch((error: unknown) =>
            console.error('Supabase notification refresh failed:', error)
          );
        }
      });

    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [authLoading, user?.uid, isAdmin]);

  const dismissLiveToast = useCallback((id: string) => {
    setLiveAlertNotifications((previous) => previous.filter((item) => item.id !== id));
  }, []);

  const markAsRead = useCallback(async (id: string) => {
    if (!supabase || !user) throw new Error('Administrator session is unavailable.');
    dismissLiveToast(id);
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .eq('recipient_id', user.uid);
    if (error) throw error;
  }, [dismissLiveToast, user?.uid]);

  const markAllAsRead = useCallback(async () => {
    if (!supabase || !user) throw new Error('Administrator session is unavailable.');
    setLiveAlertNotifications([]);
    const { error } = await supabase
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('recipient_id', user.uid)
      .is('read_at', null);
    if (error) throw error;
  }, [user?.uid]);

  const deleteNotification = useCallback(async (id: string) => {
    if (!supabase || !user) throw new Error('Administrator session is unavailable.');
    dismissLiveToast(id);
    const { error } = await supabase
      .from('notifications')
      .delete()
      .eq('id', id)
      .eq('recipient_id', user.uid);
    if (error) throw error;
  }, [dismissLiveToast, user?.uid]);

  const createNotification = useCallback(async (
    type: NotificationItem['type'],
    title: string,
    message: string,
    orderId: string,
    _orderNumber: string,
    _dedupKey?: string
  ) => {
    if (!supabase || !user) throw new Error('Administrator session is unavailable.');
    const { error } = await supabase.from('notifications').insert({
      recipient_id: user.uid,
      brief_id: orderId || null,
      type,
      title: title.slice(0, 180),
      body: message.slice(0, 500),
    });
    if (error) throw error;
  }, [user?.uid]);

  const unreadCount = notifications.filter((item) => !item.read).length;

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
