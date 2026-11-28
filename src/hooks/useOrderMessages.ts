import { useEffect, useState } from 'react';
import {
  collection,
  query,
  orderBy,
  onSnapshot,
  addDoc,
  doc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { Message } from '../types';
import { useAuth } from '../context/AuthContext';

export function useOrderMessages(
  orderId: string | null,
  parentCollection: 'briefs' | 'orders' = 'briefs'
) {
  const { user, isAdmin } = useAuth();
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    if (!orderId || !isAdmin) {
      setMessages([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const messagesPath = `${parentCollection}/${orderId}/messages`;
    const q = query(collection(db, messagesPath), orderBy('createdAt', 'asc'));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const msgs: Message[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          msgs.push({
            id: docSnap.id,
            orderId,
            senderId: data.senderId || '',
            senderName: data.senderName || 'Anonymous',
            senderRole: data.senderRole || 'client',
            senderEmail: data.senderEmail || '',
            content: data.content || '',
            attachments: Array.isArray(data.attachments) ? data.attachments : [],
            readByAdmin: data.readByAdmin ?? true,
            readByClient: data.readByClient ?? false,
            createdAt: data.createdAt?.toDate
              ? data.createdAt.toDate().toISOString()
              : data.createdAt || new Date().toISOString(),
          });
        });
        setMessages(msgs);
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, messagesPath);
        } catch {
          // Handled via handleFirestoreError
        }
      }
    );

    return () => unsubscribe();
  }, [orderId, parentCollection, isAdmin]);

  const sendMessage = async (
    content: string,
    attachments: { name: string; url: string; size?: string; storagePath?: string }[] = []
  ) => {
    if (!orderId || !content.trim() || !user?.uid) return;

    const messagesPath = `${parentCollection}/${orderId}/messages`;
    try {
      await addDoc(collection(db, messagesPath), {
        senderId: user.uid,
        senderName: user.displayName || 'Press Ready Studio Admin',
        senderRole: 'admin',
        senderEmail: user.email || '',
        content: content.trim().slice(0, 2000),
        attachments,
        readByAdmin: true,
        readByClient: false,
        createdAt: new Date().toISOString(),
        lastSyncedBy: 'admin_panel',
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, messagesPath);
    }
  };

  const markAllAsRead = async () => {
    if (!orderId || messages.length === 0) return;
    const unread = messages.filter((m) => !m.readByAdmin);
    if (unread.length === 0) return;

    try {
      const batch = writeBatch(db);
      unread.forEach((m) => {
        batch.update(doc(db, `${parentCollection}/${orderId}/messages`, m.id), { readByAdmin: true });
      });
      await batch.commit();
    } catch (err) {
      console.warn('Could not mark messages as read:', err);
    }
  };

  return {
    messages,
    loading,
    sendMessage,
    markAllAsRead,
  };
}
