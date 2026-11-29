import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  collection,
  onSnapshot,
  query,
  orderBy,
  limit,
  doc,
  getDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { NotificationItem } from '../types';
import { buildNotificationDocId } from '../lib/validation';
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

export const NotificationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, isAdmin, loading: authLoading } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [liveAlertNotifications, setLiveAlertNotifications] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const hasInitializedRef = useRef<boolean>(false);
  const seenIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (authLoading || !user || !isAdmin) {
      setNotifications([]);
      setLiveAlertNotifications([]);
      hasInitializedRef.current = false;
      seenIdsRef.current.clear();
      setLoading(authLoading);
      return;
    }

    const notifPath = 'notifications';
    const q = query(collection(db, notifPath), orderBy('createdAt', 'desc'), limit(60));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const items: NotificationItem[] = [];
        const newlyAddedUnread: NotificationItem[] = [];
        snapshot.forEach((docSnap) => {
          const item: NotificationItem = {
            id: docSnap.id,
            ...(docSnap.data() as Omit<NotificationItem, 'id'>),
          };
          items.push(item);

          if (!seenIdsRef.current.has(item.id)) {
            seenIdsRef.current.add(item.id);
            if (hasInitializedRef.current && !item.read) {
              newlyAddedUnread.push(item);
            }
          }
        });

        hasInitializedRef.current = true;
        setNotifications(items);

        // Keep live toast stack synced: drop dismissed/read ones, prepend new live arrivals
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
      },
      (error) => {
        setLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, notifPath);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    return () => unsubscribe();
  }, [authLoading, user, isAdmin]);

  const dismissLiveToast = (id: string) => {
    setLiveAlertNotifications((prev) => prev.filter((item) => item.id !== id));
  };

  const markAsRead = async (id: string) => {
    dismissLiveToast(id);
    const docPath = `notifications/${id}`;
    try {
      await updateDoc(doc(db, 'notifications', id), { read: true });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, docPath);
    }
  };

  const markAllAsRead = async () => {
    setLiveAlertNotifications([]);
    const unread = notifications.filter((n) => !n.read);
    if (unread.length === 0) return;

    try {
      const batch = writeBatch(db);
      unread.forEach((item) => {
        batch.update(doc(db, 'notifications', item.id), { read: true });
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, 'notifications');
    }
  };

  const deleteNotification = async (id: string) => {
    dismissLiveToast(id);
    const docPath = `notifications/${id}`;
    try {
      await deleteDoc(doc(db, 'notifications', id));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, docPath);
    }
  };

  const createNotification = async (
    type: NotificationItem['type'],
    title: string,
    message: string,
    orderId: string,
    orderNumber: string,
    dedupKey?: string
  ) => {
    const notifPath = 'notifications';
    const payload = {
      type,
      title: title.slice(0, 128),
      message: message.slice(0, 500),
      orderId,
      orderNumber: orderNumber.slice(0, 32),
      read: false,
      createdAt: new Date().toISOString(),
    };

    try {
      const deterministicId = buildNotificationDocId(type, orderId, dedupKey);
      if (deterministicId) {
        const notifRef = doc(db, notifPath, deterministicId);
        const existing = await getDoc(notifRef);
        if (existing.exists()) {
          return;
        }
        try {
          await setDoc(notifRef, payload, { merge: false });
        } catch (writeErr) {
          // If a concurrent call wrote the same deterministic notification doc, treat as idempotent success
          const raceSnap = await getDoc(notifRef).catch(() => null);
          if (raceSnap?.exists()) {
            return;
          }
          throw writeErr;
        }
      } else {
        await addDoc(collection(db, notifPath), payload);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, notifPath);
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
