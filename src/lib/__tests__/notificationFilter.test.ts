import { describe, it, expect } from 'vitest';
import {
  isClientNotification,
  filterClientNotifications,
  normalizeNotificationType,
} from '../notificationFilter';
import type { NotificationItem } from '../../types';

describe('Admin Notification Filter (Zero Self-Activity)', () => {
  it('normalizes Supabase event names into Admin Panel notification types', () => {
    expect(normalizeNotificationType('brief_submitted')).toBe('new_brief');
    expect(normalizeNotificationType('message')).toBe('new_message');
    expect(normalizeNotificationType('revision_request')).toBe('revision_requested');
    expect(normalizeNotificationType('revision_requested')).toBe('revision_requested');
    expect(normalizeNotificationType('delivery_accepted')).toBe('order_completed');
    expect(normalizeNotificationType('payment_made')).toBe('payment_made');
    expect(normalizeNotificationType('status_changed')).toBe('status_change');
    expect(normalizeNotificationType('delivery_uploaded')).toBe('status_change');
  });

  it('excludes admin brief reviews', () => {
    expect(
      isClientNotification({
        type: 'status_change',
        title: 'Brief reviewed for PRA-101',
        message: 'Review note: "Checked DPI and bleed"',
      })
    ).toBe(false);
  });

  it('excludes admin quote updates and payment requests', () => {
    expect(
      isClientNotification({
        type: 'status_change',
        title: 'Order PRA-102 moved to Payment Pending',
        message: 'Quote set to $85.00 with payment link.',
      })
    ).toBe(false);
  });

  it('excludes admin manual payment verification', () => {
    expect(
      isClientNotification({
        type: 'payment_made',
        title: 'Payment verified for PRA-103',
        message: 'Admin confirmed $85.00. Production started (In Progress).',
      })
    ).toBe(false);
  });

  it('excludes admin status updates', () => {
    expect(
      isClientNotification({
        type: 'status_change',
        title: 'Order PRA-104 updated to In Progress',
        message: 'Status changed from Payment Pending to In Progress.',
      })
    ).toBe(false);
  });

  it('excludes admin deliverable uploads and revision resubmits', () => {
    expect(
      isClientNotification({
        type: 'status_change',
        title: 'Deliverables ready for review: PRA-105',
        message: '2 file(s) uploaded to private storage.',
      })
    ).toBe(false);

    expect(
      isClientNotification({
        type: 'status_change',
        title: 'Revision completed for PRA-106',
        message: 'Revised private deliverables resubmitted and ready for client review.',
      })
    ).toBe(false);
  });

  it('permits genuine client brief submissions', () => {
    expect(
      isClientNotification({
        type: 'new_brief',
        title: 'New brief submitted: PRA-201',
        message: 'John Doe submitted "Vector Re-draw".',
      })
    ).toBe(true);
  });

  it('permits genuine client payment confirmations', () => {
    expect(
      isClientNotification({
        type: 'payment_made',
        title: 'Payment confirmation submitted: PRA-202',
        message: 'John Doe marked payment completed. Verify funds.',
      })
    ).toBe(true);
  });

  it('permits genuine client revision requests', () => {
    expect(
      isClientNotification({
        type: 'revision_requested',
        title: 'Revision Requested: PRA-203',
        message: 'Client requested changes to text curve.',
      })
    ).toBe(true);
  });

  it('permits genuine client delivery acceptances', () => {
    expect(
      isClientNotification({
        type: 'order_completed',
        title: 'Delivery Accepted: PRA-204',
        message: 'Client accepted final deliverables.',
      })
    ).toBe(true);
  });

  it('permits genuine client chat messages', () => {
    expect(
      isClientNotification({
        type: 'new_message',
        title: 'New message from Alice',
        message: 'Could you use Pantone 286 C for the blue?',
      })
    ).toBe(true);
  });

  it('filters a mixed list to only client notifications', () => {
    const mixed: NotificationItem[] = [
      {
        id: '1',
        type: 'new_brief',
        title: 'New brief submitted: PRA-1',
        message: 'Client brief',
        orderId: 'b1',
        orderNumber: 'PRA-1',
        read: false,
        createdAt: '2026-12-03T00:00:00Z',
      },
      {
        id: '2',
        type: 'status_change',
        title: 'Brief reviewed for PRA-1',
        message: 'Admin note',
        orderId: 'b1',
        orderNumber: 'PRA-1',
        read: false,
        createdAt: '2026-12-03T01:00:00Z',
      },
      {
        id: '3',
        type: 'payment_made',
        title: 'Payment verified for PRA-1',
        message: 'Admin confirmed $50',
        orderId: 'b1',
        orderNumber: 'PRA-1',
        read: false,
        createdAt: '2026-12-03T02:00:00Z',
      },
      {
        id: '4',
        type: 'new_message',
        title: 'New message from Alice',
        message: 'Hello admin',
        orderId: 'b1',
        orderNumber: 'PRA-1',
        read: false,
        createdAt: '2026-12-03T03:00:00Z',
      },
    ];

    const filtered = filterClientNotifications(mixed);
    expect(filtered.map((f) => f.id)).toEqual(['1', '4']);
  });
});
