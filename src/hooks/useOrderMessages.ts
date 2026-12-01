import { useCallback, useEffect, useRef, useState } from 'react';
import {
  collection,
  onSnapshot,
  addDoc,
  doc,
  writeBatch,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { parseIsoTimestamp } from '../lib/orderMapper';
import { normalizeEmail } from '../lib/validation';
import { Message } from '../types';
import { useAuth } from '../context/AuthContext';

export interface MappedOrderMessage extends Message {
  senderUid?: string;
  role?: 'admin' | 'client';
  text?: string;
  files?: { name: string; url: string; size?: string; storagePath?: string }[];
  timestamp?: string;
  sentAt?: string;
  read?: boolean;
  _sourceCollection?: 'briefs' | 'orders';
  _sourceParentId?: string;
}

function extractMessageContent(data: Record<string, unknown>): string {
  const candidates = [data.content, data.text, data.message, data.body];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  if (data.message && typeof data.message === 'object') {
    const nested = data.message as Record<string, unknown>;
    if (typeof nested.text === 'string' && nested.text.trim()) return nested.text;
    if (typeof nested.content === 'string' && nested.content.trim()) return nested.content;
  }
  if (data.content && typeof data.content === 'object') {
    const nested = data.content as Record<string, unknown>;
    if (typeof nested.text === 'string' && nested.text.trim()) return nested.text;
  }
  return '';
}

function normalizeSenderRole(data: Record<string, unknown>): 'admin' | 'client' {
  if (data.isAdmin === true) return 'admin';
  const rawSenderObj =
    data.sender && typeof data.sender === 'object'
      ? (data.sender as Record<string, unknown>)
      : null;
  const rawRole =
    data.senderRole ??
    data.role ??
    data.senderType ??
    data.from ??
    rawSenderObj?.role ??
    (typeof data.sender === 'string' ? data.sender : undefined);
  if (typeof rawRole === 'string' && rawRole.trim().toLowerCase() === 'admin') {
    return 'admin';
  }
  return 'client';
}

function normalizeAttachments(
  raw: unknown
): { name: string; url: string; size?: string; storagePath?: string }[] {
  if (!Array.isArray(raw)) return [];
  const result: { name: string; url: string; size?: string; storagePath?: string }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'string' && item.trim()) {
      const url = item.trim();
      const tail = url.split('?')[0].split('/').pop() || `attachment_${i + 1}`;
      result.push({
        name: decodeURIComponent(tail).slice(0, 128) || `attachment_${i + 1}`,
        url,
      });
    } else if (item && typeof item === 'object') {
      const f = item as Record<string, unknown>;
      const url =
        typeof f.url === 'string'
          ? f.url.trim()
          : typeof f.downloadUrl === 'string'
          ? f.downloadUrl.trim()
          : typeof f.fileUrl === 'string'
          ? f.fileUrl.trim()
          : '';
      const storagePath =
        typeof f.storagePath === 'string' && f.storagePath.trim()
          ? f.storagePath.trim()
          : undefined;
      if (!url && !storagePath) continue;
      const name =
        (typeof f.name === 'string' && f.name.trim()) ||
        (typeof f.fileName === 'string' && f.fileName.trim()) ||
        (typeof f.title === 'string' && f.title.trim()) ||
        `attachment_${i + 1}`;
      const size =
        typeof f.size === 'string' && f.size.trim()
          ? f.size.trim()
          : typeof f.fileSize === 'string' && f.fileSize.trim()
          ? f.fileSize.trim()
          : undefined;
      result.push({
        name,
        url,
        ...(size ? { size } : {}),
        ...(storagePath ? { storagePath } : {}),
      });
    }
  }
  return result;
}

export function mapFirestoreDocToMessage(
  docSnap: { id: string; data: () => Record<string, unknown> | undefined },
  orderId: string,
  sourceMeta?: { collection: 'briefs' | 'orders'; parentId: string }
): MappedOrderMessage {
  const raw = typeof docSnap.data === 'function' ? docSnap.data() : undefined;
  const data: Record<string, unknown> = raw && typeof raw === 'object' ? raw : {};
  const rawSenderObj =
    data.sender && typeof data.sender === 'object'
      ? (data.sender as Record<string, unknown>)
      : null;

  const senderRole = normalizeSenderRole(data);
  const senderUid =
    (typeof data.senderUid === 'string' && data.senderUid.trim()) ||
    (typeof data.senderId === 'string' && data.senderId.trim()) ||
    (typeof data.uid === 'string' && data.uid.trim()) ||
    (typeof data.userId === 'string' && data.userId.trim()) ||
    (typeof data.authorId === 'string' && data.authorId.trim()) ||
    (typeof rawSenderObj?.uid === 'string' && rawSenderObj.uid.trim()) ||
    (typeof rawSenderObj?.id === 'string' && rawSenderObj.id.trim()) ||
    '';
  const senderId = senderUid;

  const senderName =
    (typeof data.senderName === 'string' && data.senderName.trim()) ||
    (typeof data.name === 'string' && data.name.trim()) ||
    (typeof data.authorName === 'string' && data.authorName.trim()) ||
    (typeof data.displayName === 'string' && data.displayName.trim()) ||
    (typeof rawSenderObj?.name === 'string' && rawSenderObj.name.trim()) ||
    (senderRole === 'admin' ? 'Press Ready Studio Admin' : 'Client');

  const senderEmail =
    (typeof data.senderEmail === 'string' && data.senderEmail.trim()) ||
    (typeof data.email === 'string' && data.email.trim()) ||
    (typeof rawSenderObj?.email === 'string' && rawSenderObj.email.trim()) ||
    '';

  const clientEmail =
    typeof data.clientEmail === 'string' && data.clientEmail.trim()
      ? normalizeEmail(data.clientEmail)
      : undefined;

  const content = extractMessageContent(data);
  const text = content;
  const attachments = normalizeAttachments(data.attachments ?? data.files);
  const files = attachments;
  const createdAt = parseIsoTimestamp(
    data.createdAt ?? data.timestamp ?? data.sentAt ?? data.created_at
  );
  const timestamp = createdAt;
  const sentAt = createdAt;

  const hasGenericRead = data.read === true || data.isRead === true;
  const readByAdmin =
    typeof data.readByAdmin === 'boolean'
      ? data.readByAdmin
      : senderRole === 'admin'
      ? true
      : hasGenericRead;
  const readByClient =
    typeof data.readByClient === 'boolean'
      ? data.readByClient
      : senderRole === 'client'
      ? true
      : hasGenericRead;
  const read = senderRole === 'admin' ? readByClient : readByAdmin;

  return {
    id: docSnap.id,
    orderId,
    senderId,
    senderUid,
    senderName,
    senderRole,
    role: senderRole,
    senderEmail,
    ...(clientEmail ? { clientEmail } : {}),
    content,
    text,
    attachments,
    files,
    readByAdmin,
    readByClient,
    read,
    createdAt,
    timestamp,
    sentAt,
    ...(sourceMeta
      ? { _sourceCollection: sourceMeta.collection, _sourceParentId: sourceMeta.parentId }
      : {}),
  };
}

export function buildAdminMessagePayload(params: {
  senderId: string;
  senderName?: string | null;
  senderEmail?: string | null;
  clientEmail?: string | null;
  content: string;
  attachments?: { name: string; url: string; size?: string; storagePath?: string }[];
  now?: string;
}) {
  const normalizedClientEmail = normalizeEmail(params.clientEmail).slice(0, 128);
  const normalizedSenderEmail = params.senderEmail
    ? normalizeEmail(params.senderEmail).slice(0, 128)
    : '';
  const trimmedContent = params.content.trim().slice(0, 2000);
  const normalizedAttachments = params.attachments ?? [];
  const nowIso = (params.now || new Date().toISOString()).slice(0, 64);

  return {
    senderId: params.senderId,
    senderUid: params.senderId,
    senderName: (params.senderName || 'Press Ready Studio Admin').slice(0, 100),
    senderRole: 'admin' as const,
    role: 'admin' as const,
    senderEmail: normalizedSenderEmail,
    ...(normalizedClientEmail ? { clientEmail: normalizedClientEmail } : {}),
    content: trimmedContent,
    text: trimmedContent,
    attachments: normalizedAttachments,
    files: normalizedAttachments,
    readByAdmin: true,
    readByClient: false,
    read: false,
    createdAt: nowIso,
    timestamp: nowIso,
    sentAt: nowIso,
    lastSyncedBy: 'admin_panel' as const,
  };
}

export function useOrderMessages(
  orderId: string | null,
  parentCollection: 'briefs' | 'orders' = 'briefs',
  sourceBriefId?: string | null,
  clientEmail?: string | null
) {
  const { user, isAdmin } = useAuth();
  const [messages, setMessages] = useState<MappedOrderMessage[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const markingReadRef = useRef<boolean>(false);

  useEffect(() => {
    if (!orderId || !isAdmin) {
      setMessages([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    const primaryMessagesPath = `${parentCollection}/${orderId}/messages`;

    // Also subscribe to canonical /briefs/{sourceBriefId || orderId}/messages if the
    // order lives in legacy /orders or references a distinct sourceBriefId, so no client
    // messages are missed regardless of which collection received them.
    const cleanSourceBriefId =
      typeof sourceBriefId === 'string' && sourceBriefId.trim() ? sourceBriefId.trim() : null;
    const secondaryBriefId =
      parentCollection === 'orders'
        ? cleanSourceBriefId || orderId
        : cleanSourceBriefId && cleanSourceBriefId !== orderId
        ? cleanSourceBriefId
        : null;
    const secondaryMessagesPath = secondaryBriefId
      ? `briefs/${secondaryBriefId}/messages`
      : null;

    let primaryMap = new Map<string, MappedOrderMessage>();
    let secondaryMap = new Map<string, MappedOrderMessage>();

    const publishMerged = () => {
      const merged = new Map<string, MappedOrderMessage>();
      primaryMap.forEach((msg, id) => merged.set(id, msg));
      // Canonical /briefs takes precedence if the same message ID exists in both
      secondaryMap.forEach((msg, id) => merged.set(id, msg));

      const sorted = Array.from(merged.values()).sort((a, b) => {
        const ta = new Date(a.createdAt).getTime();
        const tb = new Date(b.createdAt).getTime();
        return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
      });
      setMessages(sorted);
      setLoading(false);
    };

    // Query without orderBy('createdAt') so documents using 'timestamp' / 'sentAt'
    // instead of 'createdAt' are never silently dropped by Firestore.
    const unsubPrimary = onSnapshot(
      collection(db, primaryMessagesPath),
      (snapshot) => {
        const nextMap = new Map<string, MappedOrderMessage>();
        snapshot.forEach((docSnap) => {
          nextMap.set(
            docSnap.id,
            mapFirestoreDocToMessage(docSnap, orderId, {
              collection: parentCollection,
              parentId: orderId,
            })
          );
        });
        primaryMap = nextMap;
        publishMerged();
      },
      (error) => {
        setLoading(false);
        try {
          handleFirestoreError(error, OperationType.LIST, primaryMessagesPath);
        } catch {
          // Logged via handleFirestoreError
        }
      }
    );

    let unsubSecondary: (() => void) | null = null;
    if (secondaryMessagesPath && secondaryMessagesPath !== primaryMessagesPath && secondaryBriefId) {
      unsubSecondary = onSnapshot(
        collection(db, secondaryMessagesPath),
        (snapshot) => {
          const nextMap = new Map<string, MappedOrderMessage>();
          snapshot.forEach((docSnap) => {
            nextMap.set(
              docSnap.id,
              mapFirestoreDocToMessage(docSnap, orderId, {
                collection: 'briefs',
                parentId: secondaryBriefId,
              })
            );
          });
          secondaryMap = nextMap;
          publishMerged();
        },
        () => {
          // Secondary fallback listener failure should not block primary thread
        }
      );
    }

    return () => {
      unsubPrimary();
      if (unsubSecondary) unsubSecondary();
    };
  }, [orderId, parentCollection, sourceBriefId, isAdmin]);

  const sendMessage = useCallback(
    async (
      content: string,
      attachments: { name: string; url: string; size?: string; storagePath?: string }[] = [],
      clientEmailOverride?: string | null
    ) => {
      if (!orderId || !content.trim() || !user?.uid) return;

      const messagesPath = `${parentCollection}/${orderId}/messages`;
      const payload = buildAdminMessagePayload({
        senderId: user.uid,
        senderName: user.displayName,
        senderEmail: user.email,
        clientEmail: clientEmailOverride ?? clientEmail,
        content,
        attachments,
      });

      try {
        await addDoc(collection(db, messagesPath), payload);
        const cleanSourceBriefId =
          typeof sourceBriefId === 'string' && sourceBriefId.trim() ? sourceBriefId.trim() : null;
        if (parentCollection === 'orders' && cleanSourceBriefId) {
          const secondaryPath = `briefs/${cleanSourceBriefId}/messages`;
          await addDoc(collection(db, secondaryPath), payload).catch(() => {});
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, messagesPath);
      }
    },
    [orderId, parentCollection, sourceBriefId, clientEmail, user?.uid, user?.displayName, user?.email]
  );

  const markAllAsRead = useCallback(async () => {
    if (!orderId || messages.length === 0 || markingReadRef.current) return;
    const unread = messages.filter((m) => !m.readByAdmin);
    if (unread.length === 0) return;

    markingReadRef.current = true;
    try {
      const batch = writeBatch(db);
      unread.forEach((m) => {
        const col = m._sourceCollection || parentCollection;
        const pid = m._sourceParentId || orderId;
        batch.update(doc(db, `${col}/${pid}/messages`, m.id), { readByAdmin: true });
      });
      await batch.commit();
    } catch (err) {
      console.warn('Could not mark messages as read:', err);
    } finally {
      markingReadRef.current = false;
    }
  }, [orderId, parentCollection, messages]);

  return {
    messages,
    loading,
    sendMessage,
    markAllAsRead,
  };
}
