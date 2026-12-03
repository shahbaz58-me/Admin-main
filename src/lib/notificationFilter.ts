import type { NotificationItem } from '../types';

/**
 * Filter to ensure ONLY genuine client updates appear in the Admin Notification Center.
 * Admin's own activities (reviews, status changes, manual verifications, uploads, etc.)
 * must produce zero notifications for the administrator.
 */
export function isClientNotification(item: {
  type: string;
  title: string;
  message?: string;
}): boolean {
  const title = (item.title || '').trim().toLowerCase();
  const body = (item.message || '').trim().toLowerCase();

  // Explicit admin self-action signatures
  if (
    title.startsWith('brief reviewed') ||
    title.includes('moved to payment pending') ||
    title.startsWith('payment verified') ||
    title.includes('updated to') ||
    title.includes('ready for review') ||
    title.includes('draft deliverables uploaded') ||
    title.includes('delivered for review') ||
    title.includes('private files uploaded') ||
    title.includes('revision completed') ||
    body.includes('admin confirmed') ||
    body.includes('reviewed by admin') ||
    body.includes('admin marked')
  ) {
    return false;
  }

  // Genuine client notification types:
  if (item.type === 'new_brief') {
    return true;
  }
  if (item.type === 'new_message') {
    return true;
  }
  if (item.type === 'revision_requested') {
    return true;
  }
  if (item.type === 'order_completed') {
    return true;
  }
  if (item.type === 'payment_made') {
    // Only genuine client payment confirmations (not admin verifications)
    return !title.startsWith('payment verified');
  }

  return false;
}

export function filterClientNotifications(
  items: NotificationItem[]
): NotificationItem[] {
  return items.filter(isClientNotification);
}
