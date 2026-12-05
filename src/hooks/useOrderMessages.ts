import { useCallback, useEffect, useRef, useState } from 'react';
import { parseIsoTimestamp } from '../lib/orderMapper';
import { Message } from '../types';
import { useAuth } from '../context/AuthContext';
import { requireSupabase, supabase } from '../lib/supabase';
import { insertMessageWithKindFallback } from '../lib/supabaseWorkflow';
import { createRealtimeStatusMonitor } from '../lib/realtimeRecovery';
import {
  extractSupabaseStorageLocation,
  isSafeExternalUrl,
  isValidReferenceStoragePath,
} from '../lib/validation';
import type { Json, Tables } from '../lib/supabase.types';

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

type SupabaseMessageRow = Tables<'messages'>;

function formatMessageError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    const parts = [rec.message, rec.code, rec.details, rec.hint].filter(
      (value): value is string => typeof value === 'string' && Boolean(value.trim())
    );
    if (parts.length > 0) {
      return parts.join(' · ');
    }
  }
  return fallback;
}

function normalizeAttachments(
  raw: unknown
): { name: string; url: string; size?: string; storagePath?: string }[] {
  if (!Array.isArray(raw)) return [];
  const result: { name: string; url: string; size?: string; storagePath?: string }[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (typeof item === 'string' && item.trim()) {
      const rawStr = item.trim();
      const extracted = extractSupabaseStorageLocation(rawStr);
      const isBarePath =
        !isSafeExternalUrl(rawStr) &&
        !extracted &&
        isValidReferenceStoragePath(rawStr, { allowSingleSegment: false });
      const storagePath = extracted
        ? extracted.storagePath
        : isBarePath
        ? rawStr.replace(/^\/+/, '')
        : undefined;
      const tailSource = storagePath || rawStr.split('?')[0];
      const tail = tailSource.split('/').pop() || `attachment_${i + 1}`;
      let decodedName = tail;
      try {
        decodedName = decodeURIComponent(tail);
      } catch {
        // keep raw tail
      }
      result.push({
        name: decodedName.slice(0, 128) || `attachment_${i + 1}`,
        url: isBarePath ? '' : rawStr,
        ...(storagePath ? { storagePath } : {}),
      });
    } else if (item && typeof item === 'object') {
      const file = item as Record<string, unknown>;
      const rawUrl =
        typeof file.url === 'string'
          ? file.url.trim()
          : typeof file.downloadUrl === 'string'
          ? file.downloadUrl.trim()
          : typeof file.fileUrl === 'string'
          ? file.fileUrl.trim()
          : '';
      const rawStoragePath =
        typeof file.storagePath === 'string' && file.storagePath.trim()
          ? file.storagePath.trim()
          : typeof file.storage_path === 'string' && file.storage_path.trim()
          ? file.storage_path.trim()
          : typeof file.path === 'string' && file.path.trim()
          ? file.path.trim()
          : '';
      const extracted = extractSupabaseStorageLocation(rawUrl);
      const isBarePath =
        Boolean(rawUrl) &&
        !isSafeExternalUrl(rawUrl) &&
        !extracted &&
        isValidReferenceStoragePath(rawUrl, { allowSingleSegment: false });
      const storagePath = rawStoragePath
        ? rawStoragePath.replace(/^\/+/, '')
        : extracted
        ? extracted.storagePath
        : isBarePath
        ? rawUrl.replace(/^\/+/, '')
        : undefined;
      const url = isBarePath ? '' : rawUrl;
      if (!url && !storagePath) continue;
      const name =
        (typeof file.name === 'string' && file.name.trim()) ||
        (typeof file.fileName === 'string' && file.fileName.trim()) ||
        (typeof file.title === 'string' && file.title.trim()) ||
        `attachment_${i + 1}`;
      const size =
        typeof file.size === 'string' && file.size.trim()
          ? file.size.trim()
          : typeof file.fileSize === 'string' && file.fileSize.trim()
          ? file.fileSize.trim()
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

function mapSupabaseMessage(row: SupabaseMessageRow, briefId: string): MappedOrderMessage {
  const senderRole: 'admin' | 'client' =
    row.sender_role.trim().toLowerCase() === 'admin' ? 'admin' : 'client';
  const content = row.content || '';
  const attachments = normalizeAttachments(row.attachments);
  const createdAt = parseIsoTimestamp(row.created_at);
  const readByAdmin = Boolean(row.admin_read_at);
  const readByClient = Boolean(row.client_read_at);

  return {
    id: row.id,
    orderId: briefId,
    senderId: row.sender_id,
    senderUid: row.sender_id,
    senderName: row.sender_name || (senderRole === 'admin' ? 'Press Ready Studio Admin' : 'Client'),
    senderEmail: '',
    senderRole,
    role: senderRole,
    content,
    text: content,
    attachments,
    files: attachments,
    readByAdmin,
    readByClient,
    read: senderRole === 'admin' ? readByClient : readByAdmin,
    createdAt,
    timestamp: createdAt,
    sentAt: createdAt,
    _sourceCollection: 'briefs',
    _sourceParentId: briefId,
  };
}

export function useOrderMessages(
  orderId: string | null,
  parentCollection: 'briefs' | 'orders' = 'briefs',
  sourceBriefId?: string | null,
  _clientEmail?: string | null
) {
  const { user, isAdmin } = useAuth();
  const [messages, setMessages] = useState<MappedOrderMessage[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const markingReadRef = useRef<boolean>(false);
  const observedKindsRef = useRef<string[]>([]);

  const briefId =
    parentCollection === 'orders' && sourceBriefId?.trim()
      ? sourceBriefId.trim()
      : orderId;

  const refreshMessages = useCallback(async () => {
    if (!briefId || !isAdmin || !supabase) {
      setMessages([]);
      setLoading(false);
      return;
    }

    const { data, error: fetchError } = await supabase
      .from('messages')
      .select('*')
      .eq('brief_id', briefId)
      .order('created_at', { ascending: true });

    if (fetchError) {
      const formatted = formatMessageError(fetchError, 'Failed to load chat thread.');
      setError(formatted);
      setLoading(false);
      return;
    }

    const rows = data ?? [];
    observedKindsRef.current = Array.from(
      new Set(
        rows
          .map((row) => (typeof row.kind === 'string' ? row.kind.trim() : ''))
          .filter(Boolean)
      )
    );
    setError(null);
    setMessages(rows.map((row) => mapSupabaseMessage(row, briefId)));
    setLoading(false);
  }, [briefId, isAdmin]);

  useEffect(() => {
    if (!briefId || !isAdmin || !supabase) {
      setMessages([]);
      setError(null);
      setLoading(false);
      return;
    }

    let active = true;
    const client = supabase;
    setLoading(true);
    setError(null);

    let lastLoadError = '';

    const loadInitial = async (silentOnError = false): Promise<boolean> => {
      try {
        const { data, error: fetchError } = await client
          .from('messages')
          .select('*')
          .eq('brief_id', briefId)
          .order('created_at', { ascending: true });

        if (!active) return true;
        if (fetchError) {
          const msg = formatMessageError(fetchError, 'Failed to load admin messages from Supabase.');
          lastLoadError = msg;
          if (!silentOnError) {
            setError(msg);
            setMessages([]);
          }
          setLoading(false);
          return false;
        }

        const rows = data ?? [];
        observedKindsRef.current = Array.from(
          new Set(
            rows
              .map((row) => (typeof row.kind === 'string' ? row.kind.trim() : ''))
              .filter(Boolean)
          )
        );
        setError(null);
        setMessages(rows.map((row) => mapSupabaseMessage(row, briefId)));
        setLoading(false);
        return true;
      } catch (err) {
        if (!active) return true;
        const msg = formatMessageError(err, 'Failed to load admin messages from Supabase.');
        lastLoadError = msg;
        if (!silentOnError) {
          setError(msg);
        }
        setLoading(false);
        return false;
      }
    };

    const monitor = createRealtimeStatusMonitor({
      refresh: () => loadInitial(true),
      onRecovered: () => {
        if (active) setError(null);
      },
      onPersistentError: (channelMsg) => {
        if (active) {
          setError(lastLoadError || channelMsg);
        }
      },
    });

    void loadInitial();

    const channel = client
      .channel(`admin-brief-messages-${briefId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messages',
          filter: `brief_id=eq.${briefId}`,
        },
        () => {
          if (active) {
            void loadInitial();
          }
        }
      )
      .subscribe((status, subErr) => {
        if (!active) return;
        monitor.handleStatus(status, subErr);
      });

    return () => {
      active = false;
      monitor.dispose();
      void client.removeChannel(channel);
    };
  }, [briefId, isAdmin]);

  const sendMessage = useCallback(
    async (
      content: string,
      attachments: { name: string; url: string; size?: string; storagePath?: string }[] = []
    ) => {
      if (!isAdmin || !user?.uid) {
        throw new Error('Authorized admin session required to send messages.');
      }
      const trimmedContent = content.trim().slice(0, 2000);
      if (!briefId || (!trimmedContent && attachments.length === 0)) return;

      const resolvedContent =
        trimmedContent || (attachments.length > 0 ? 'Sent an attachment' : '');

      let data: SupabaseMessageRow;
      try {
        data = await insertMessageWithKindFallback(
          {
            brief_id: briefId,
            sender_id: user.uid,
            sender_role: 'admin',
            sender_name: (user.displayName || 'Press Ready Studio Admin').slice(0, 100),
            content: resolvedContent,
            attachments: attachments as unknown as NonNullable<Json>,
            admin_read_at: new Date().toISOString(),
            client_read_at: null,
          },
          { observedKinds: observedKindsRef.current }
        );
      } catch (insertError) {
        throw new Error(formatMessageError(insertError, 'Supabase rejected the chat message.'));
      }

      setError(null);
      if (data) {
        const mapped = mapSupabaseMessage(data, briefId);
        setMessages((prev) =>
          prev.some((m) => m.id === mapped.id) ? prev : [...prev, mapped]
        );
      } else {
        await refreshMessages();
      }
    },
    [briefId, isAdmin, user?.uid, user?.displayName, refreshMessages]
  );

  const markAllAsRead = useCallback(async () => {
    if (!briefId || !isAdmin || messages.length === 0 || markingReadRef.current) return;

    const unreadClientMessages = messages.filter(
      (message) => message.senderRole !== 'admin' && !message.readByAdmin
    );
    if (unreadClientMessages.length === 0) return;

    markingReadRef.current = true;
    try {
      const unreadIds = unreadClientMessages.map((message) => message.id);
      const { error: updateError } = await requireSupabase()
        .from('messages')
        .update({ admin_read_at: new Date().toISOString() })
        .in('id', unreadIds);

      if (updateError) throw updateError;
    } catch (err) {
      console.warn('Could not mark Supabase messages as read:', err);
    } finally {
      markingReadRef.current = false;
    }
  }, [briefId, isAdmin, messages]);

  return {
    messages,
    loading,
    error,
    sendMessage,
    markAllAsRead,
  };
}
