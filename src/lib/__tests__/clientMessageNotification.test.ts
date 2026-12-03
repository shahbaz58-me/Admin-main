import { describe, it, expect } from 'vitest';
import {
  buildClientMessageNotification,
  hasDuplicateRecentMessageNotification,
  isInboundClientMessage,
  type IncomingMessagePayload,
} from '../clientMessageNotification';
import type { NotificationItem } from '../../types';

describe('Realtime Client Chat Notification Helpers (FUNC-02)', () => {
  const baseClientMsg: IncomingMessagePayload = {
    id: 'msg-uuid-1',
    brief_id: 'brief-uuid-1',
    sender_id: 'client-uid-1',
    sender_role: 'client',
    sender_name: 'Alice Client',
    content: 'Please adjust the gold foil bleed by 2mm.',
    attachments: [],
    created_at: '2026-12-03T10:00:00.000Z',
  };

  it('accepts only messages with sender_role = client and non-admin sender_id', () => {
    expect(isInboundClientMessage(baseClientMsg, 'admin-uid-1')).toBe(true);

    expect(
      isInboundClientMessage({ ...baseClientMsg, sender_role: 'admin' }, 'admin-uid-1')
    ).toBe(false);

    expect(
      isInboundClientMessage({ ...baseClientMsg, sender_id: 'admin-uid-1' }, 'admin-uid-1')
    ).toBe(false);

    expect(isInboundClientMessage({ ...baseClientMsg, id: '' }, 'admin-uid-1')).toBe(false);
    expect(isInboundClientMessage(null, 'admin-uid-1')).toBe(false);
  });

  it('builds formatted text and attachment-only notifications', () => {
    const built = buildClientMessageNotification(baseClientMsg, {
      orderNumber: 'pra-405',
      clientName: 'Alice',
    });

    expect(built).toEqual({
      dedupKey: 'msg_msg-uuid-1',
      orderId: 'brief-uuid-1',
      orderNumber: 'PRA-405',
      title: 'New client message: PRA-405',
      message: 'Alice Client: Please adjust the gold foil bleed by 2mm.',
    });

    const attachmentOnly = buildClientMessageNotification(
      {
        ...baseClientMsg,
        id: 'msg-uuid-2',
        content: '',
        attachments: [{ name: 'logo.ai', url: 'https://example.com/logo.ai' }],
      },
      { orderNumber: 'PRA-406' }
    );
    expect(attachmentOnly.message).toBe('Alice Client: Sent an attachment.');
  });

  it('prevents duplicate notifications during reconnects or reloads', () => {
    const candidate = buildClientMessageNotification(baseClientMsg, {
      orderNumber: 'PRA-405',
    });

    const existing: NotificationItem[] = [
      {
        id: 'notif-1',
        type: 'new_message',
        title: 'New client message: PRA-405',
        message: 'Alice Client: Please adjust the gold foil bleed by 2mm.',
        orderId: 'brief-uuid-1',
        orderNumber: 'PRA-405',
        read: false,
        createdAt: '2026-12-03T10:00:02.000Z',
      },
    ];

    expect(
      hasDuplicateRecentMessageNotification(existing, candidate, baseClientMsg.created_at)
    ).toBe(true);

    // Different message timestamp far later is NOT suppressed
    expect(
      hasDuplicateRecentMessageNotification(existing, candidate, '2026-12-03T10:05:00.000Z')
    ).toBe(false);
  });
});
