import { describe, expect, it, vi } from 'vitest';
import {
  sendBriefInvitationEmail,
  sendOrderStatusEmailNotification,
} from '../emailjs';

describe('EmailJS & static-hosting email dispatch fallback', () => {
  it('dispatches brief invitation directly via EmailJS when configured', async () => {
    const emailJsSender = vi.fn().mockResolvedValue({ status: 200, text: 'OK' });

    const result = await sendBriefInvitationEmail({
      orderId: 'brief-1',
      orderNumber: 'PRA-1010',
      clientEmail: 'Client@Example.com',
      clientName: 'Alex Rivera',
      designName: 'Team Crest',
      quoteAmount: 120,
      paymentLink: 'https://checkout.stripe.com/pay/test',
      status: 'Payment Pending',
      configOverride: {
        serviceId: 'svc_test',
        templateId: 'tpl_test',
        publicKey: 'pub_test',
        portalUrl: 'https://pressreadyart.com',
      },
      emailJsSender,
    });

    expect(result.sent).toBe(true);
    if (result.sent) {
      expect(result.provider).toBe('emailjs');
    }
    expect(emailJsSender).toHaveBeenCalledTimes(1);
    const [, , templateParams] = emailJsSender.mock.calls[0];
    expect(templateParams.to_email).toBe('client@example.com');
    expect(templateParams.quote_amount).toBe('$120.00 USD');
  });

  it('returns clean skipped notice instead of raw HTML parse error when static host has no /api email routes', async () => {
    const htmlFetch = vi.fn(async () =>
      new Response('<!doctype html><html><body>SPA Fallback</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      })
    );

    const inviteResult = await sendBriefInvitationEmail({
      orderId: 'brief-2',
      clientEmail: 'buyer@example.com',
      clientName: 'Buyer',
      designName: 'Back Print',
      quoteAmount: 75,
      status: 'Payment Pending',
      idToken: 'token-123',
      configOverride: { serviceId: '', templateId: '', publicKey: '' },
      fetchImpl: htmlFetch as unknown as typeof fetch,
    });

    expect(inviteResult.sent).toBe(false);
    if (!inviteResult.sent) {
      expect(inviteResult.skipped).toBe(true);
      expect(inviteResult.reason).toContain('VITE_EMAILJS_*');
      expect(inviteResult.error).toBeUndefined();
    }

    const statusResult = await sendOrderStatusEmailNotification({
      order: {
        id: 'brief-2',
        orderNumber: 'PRA-1011',
        clientName: 'Buyer',
        clientEmail: 'buyer@example.com',
        designName: 'Back Print',
        paymentStatus: 'Paid',
        deliverables: [],
      },
      previousStatus: 'In Progress',
      nextStatus: 'Delivered',
      idToken: 'token-123',
      configOverride: { serviceId: '', templateId: '', publicKey: '' },
      fetchImpl: htmlFetch as unknown as typeof fetch,
    });

    expect(statusResult.sent).toBe(false);
    if (!statusResult.sent) {
      expect(statusResult.skipped).toBe(true);
      expect(statusResult.reason).toContain('VITE_EMAILJS_*');
    }
  });
});
