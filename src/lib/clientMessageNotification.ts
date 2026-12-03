import type { Tables } from './supabase.types';
import type { NotificationItem } from '../types';

export type IncomingMessagePayload = Pick<
  Tables<'messages'>,
  'id' | 'brief_id' | 'sender_id' | 'sender_role' | 'sender_name' | 'content' | 'attachments' | 'created_at'
>;

export interface BuiltClientMessageNotification {
  dedupKey: string;
  orderId: string;
  orderNumber: string;
  title: string;
  message: string;
}

export function isInboundClientMessage(
  row: Partial<IncomingMessagePayload> | null | undefined,
  currentAdminUid?: string | null
): row is IncomingMessagePayload {
  if (!row || !row.id || !row.brief_id) return false;
  if (String(row.sender_role || '').trim().toLowerCase() !== 'client') return false;
  if (currentAdminUid && row.sender_id === currentAdminUid) return false;
  return true;
}

export function buildClientMessageNotification(
  row: IncomingMessagePayload,
  briefMeta?: { orderNumber?: string | null; clientName?: string | null }
): BuiltClientMessageNotification {
  const orderNumber = (briefMeta?.orderNumber || '').trim().toUpperCase();
  const senderName = (row.sender_name || briefMeta?.clientName || 'Client').trim() || 'Client';
  const rawText = typeof row.content === 'string' ? row.content.trim() : '';
  const hasAttachments = Array.isArray(row.attachments) && row.attachments.length > 0;
  const preview = rawText
    ? rawText.slice(0, 140)
    : hasAttachments
    ? 'Sent an attachment.'
    : 'Sent a new message.';

  const title = orderNumber
    ? `New client message: ${orderNumber}`
    : `New message from ${senderName}`;

  const message = `${senderName}: ${preview}`;

  return {
    dedupKey: `msg_${row.id}`,
    orderId: row.brief_id,
    orderNumber,
    title,
    message,
  };
}

export function hasDuplicateRecentMessageNotification(
  existingNotifications: NotificationItem[],
  candidate: BuiltClientMessageNotification,
  messageCreatedAt?: string
): boolean {
  const candidateTime = messageCreatedAt ? Date.parse(messageCreatedAt) : NaN;

  return existingNotifications.some((existing) => {
    if (existing.type !== 'new_message') return false;
    if (existing.orderId !== candidate.orderId) return false;

    const existingMsg = existing.message.trim();
    const candidateBodyWithPrefix = candidate.orderNumber
      ? `[${candidate.orderNumber}] ${candidate.message}`
      : candidate.message;

    const sameBody =
      existingMsg === candidate.message ||
      existingMsg === candidateBodyWithPrefix ||
      existingMsg.endsWith(candidate.message);

    if (!sameBody) return false;

    if (!Number.isFinite(candidateTime)) return true;
    const existingTime = Date.parse(existing.createdAt);
    if (!Number.isFinite(existingTime)) return true;

    return Math.abs(existingTime - candidateTime) < 15_000;
  });
}
