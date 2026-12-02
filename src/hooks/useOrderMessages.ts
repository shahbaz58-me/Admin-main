import { useCallback, useEffect, useRef, useState } from 'react';
import { parseIsoTimestamp } from '../lib/orderMapper';
import { Message } from '../types';
import { useAuth } from '../context/AuthContext';
import { requireSupabase, supabase } from '../lib/supabase';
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
      const file = item as Record<string, unknown>;
      const url =
        typeof file.url === 'string'
          ? file.url.trim()
          : typeof file.downloadUrl === 'string'
          ? file.downloadUrl.trim()
          : typeof file.fileUrl === 'string'
          ? file.fileUrl.trim()
          : '';
      const storagePath =
        typeof file.storagePath === 'string' && file.storagePath.trim()
          ? file.storagePath.trim()
          : undefined;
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
  const markingReadRef = useRef<boolean>(false);

  const briefId =
    parentCollection === 'orders' && sourceBriefId?.trim()
      ? sourceBriefId.trim()
      : orderId;

  useEffect(() => {
    if (!briefId || !isAdmin || !supabase) {
      setMessages([]);
      setLoading(false);
      return;
    }

    let active = true;
    const client = supabase;
    setLoading(true);

    const refreshMessages = async () => {
      const { data, error } = await client
        .from('messages')
        .select('*')
        .eq('brief_id', briefId)
        .order('created_at', { ascending: true });

      if (!active) return;
      if (error) {
        console.error('Failed to load admin messages from Supabase:', error);
        setMessages([]);
        setLoading(false);
        return;
      }

      setMessages((data ?? []).map((row) => mapSupabaseMessage(row, briefId)));
      setLoading(false);
    };

    void refreshMessages();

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
          void refreshMessages();
        }
      )
      .subscribe();

    return () => {
      active = false;
      void client.removeChannel(channel);
    };
  }, [briefId, isAdmin]);

  const sendMessage = useCallback(
    async (
      content: string,
      attachments: { name: string; url: string; size?: string; storagePath?: string }[] = []
    ) => {
      if (!briefId || !content.trim() || !user?.uid) return;

      const trimmedContent = content.trim().slice(0, 2000);
      const { error } = await requireSupabase()
        .from('messages')
        .insert({
          brief_id: briefId,
          sender_id: user.uid,
          sender_role: 'admin',
          sender_name: (user.displayName || 'Press Ready Studio Admin').slice(0, 100),
          content: trimmedContent,
          // Match the allowed public.messages.kind constraint.
          kind: 'message',
          attachments: attachments as unknown as NonNullable<Json>,
          admin_read_at: new Date().toISOString(),
          client_read_at: null,
        });

      if (error) {
        const details = [error.message, error.code, error.details]
          .filter((value): value is string => typeof value === 'string' && value.trim())
          .join(' · ');
        throw new Error(details || 'Supabase rejected the chat message.');
      }
    },
    [briefId, user?.uid, user?.displayName]
  );

  const markAllAsRead = useCallback(async () => {
    if (!briefId || messages.length === 0 || markingReadRef.current) return;

    const unreadClientMessages = messages.filter(
      (message) => message.senderRole !== 'admin' && !message.readByAdmin
    );
    if (unreadClientMessages.length === 0) return;

    markingReadRef.current = true;
    try {
      const unreadIds = unreadClientMessages.map((message) => message.id);
      const { error } = await requireSupabase()
        .from('messages')
        .update({ admin_read_at: new Date().toISOString() })
        .in('id', unreadIds);

      if (error) throw error;
    } catch (error) {
      console.warn('Could not mark Supabase messages as read:', error);
    } finally {
      markingReadRef.current = false;
    }
  }, [briefId, messages]);

  return {
    messages,
    loading,
    sendMessage,
    markAllAsRead,
  };
}
