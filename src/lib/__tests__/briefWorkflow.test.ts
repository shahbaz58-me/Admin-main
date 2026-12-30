import { describe, it, expect } from 'vitest';
import {
  isPaymentCleared,
  isDownloadUnlocked,
  getRemainingRevisions,
  validatePaymentRequestInput,
  validateRevisionRequestInput,
  validateReviewNote,
  validateDeliverablesAndProofInput,
  validateStatusTransition,
  normalizeOrderStatus,
  isValidOrderStoragePath,
} from '../validation';
import { buildNewBriefSupabasePayload, mapRecordToOrder } from '../orderMapper';
import {
  extractClientBriefFields,
  normalizeSyncedMessage,
  sanitizeActivityHistoryForClient,
  selectLastDeliveredFiles,
} from '../syncMappers';
import { shouldSendStatusEmail } from '../emailjs';
import { parseApiResponse } from '../apiHelper';
import { Order } from '../../types';

describe('Press Ready Art Admin Workflow & Security Validation', () => {
  const baseOrder: Order = {
    id: 'brief-123',
    orderNumber: 'PRA-1001',
    clientName: 'Test Apparel Co',
    clientEmail: 'client@apparel.com',
    designName: 'Custom Crest',
    briefInstructions: 'Please separate into 4 spot colors.',
    turnaroundUrgency: '24-48h',
    referenceFiles: [],
    revisionHistory: [],
    activityHistory: [],
    deliverables: [],
    status: 'Under Review',
    paymentStatus: 'Unquoted',
    quoteAmount: 0,
    currency: 'USD',
    paymentLink: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  it('correctly identifies payment cleared status', () => {
    expect(isPaymentCleared('Unquoted')).toBe(false);
    expect(isPaymentCleared('Quote Sent')).toBe(false);
    expect(isPaymentCleared('Pending Payment')).toBe(false);
    expect(isPaymentCleared('Paid')).toBe(true);
    expect(isPaymentCleared('Waived')).toBe(true);
    expect(isPaymentCleared('Refunded')).toBe(false);
  });

  it('normalizes canonical database status strings including Order Delivered accurately', () => {
    expect(normalizeOrderStatus('Submitted')).toBe('Under Review');
    expect(normalizeOrderStatus('Brief Reviewed')).toBe('Under Review');
    expect(normalizeOrderStatus('Payment Pending')).toBe('Payment Pending');
    expect(normalizeOrderStatus('Order In Progress')).toBe('In Progress');
    expect(normalizeOrderStatus('Order Delivered')).toBe('Delivered');
    expect(normalizeOrderStatus('Ready for Review')).toBe('Delivered');
    expect(normalizeOrderStatus('Revision')).toBe('In Revision');
    expect(normalizeOrderStatus('Order Completed')).toBe('Completed');
  });

  it('enforces download lock unless payment is cleared AND client has accepted delivery', () => {
    const paidNotAccepted: Order = { ...baseOrder, paymentStatus: 'Paid', acceptedAt: undefined };
    expect(isDownloadUnlocked(paidNotAccepted)).toBe(false);

    const pendingPaymentAccepted: Order = {
      ...baseOrder,
      paymentStatus: 'Pending Payment',
      acceptedAt: new Date().toISOString(),
    };
    expect(isDownloadUnlocked(pendingPaymentAccepted)).toBe(false);

    const fullyUnlockedOrder: Order = {
      ...baseOrder,
      paymentStatus: 'Paid',
      acceptedAt: new Date().toISOString(),
      status: 'Completed',
    };
    expect(isDownloadUnlocked(fullyUnlockedOrder)).toBe(true);

    const waivedUnlockedOrder: Order = {
      ...baseOrder,
      paymentStatus: 'Waived',
      acceptedAt: new Date().toISOString(),
      status: 'Completed',
    };
    expect(isDownloadUnlocked(waivedUnlockedOrder)).toBe(true);
  });

  it('validates payment request input correctly (HTTPS or optional empty link, rejects http/javascript, positive amount)', () => {
    const valid = validatePaymentRequestInput({
      amount: 150,
      currency: 'USD',
      paymentLink: 'https://buy.stripe.com/test_link',
      orderStatus: 'Under Review',
    });
    expect(valid.valid).toBe(true);

    const optionalEmpty = validatePaymentRequestInput({
      amount: 150,
      currency: 'USD',
      paymentLink: '',
      orderStatus: 'Under Review',
    });
    expect(optionalEmpty.valid).toBe(true);

    const invalidLink = validatePaymentRequestInput({
      amount: 150,
      currency: 'USD',
      paymentLink: 'http://insecure-payment.com',
      orderStatus: 'Under Review',
    });
    expect(invalidLink.valid).toBe(false);

    const jsLink = validatePaymentRequestInput({
      amount: 150,
      currency: 'USD',
      paymentLink: 'javascript:alert(1)',
      orderStatus: 'Under Review',
    });
    expect(jsLink.valid).toBe(false);

    const negativeAmount = validatePaymentRequestInput({
      amount: -10,
      currency: 'USD',
      paymentLink: 'https://buy.stripe.com/test_link',
      orderStatus: 'Under Review',
    });
    expect(negativeAmount.valid).toBe(false);
  });

  it('calculates remaining revisions accurately and bounds revision requests', () => {
    expect(getRemainingRevisions(2, [])).toEqual({ remaining: 2, isExhausted: false });
    expect(
      getRemainingRevisions(2, [
        { id: 'r1', round: 1, feedback: 'Change text', requestedAt: '', status: 'resolved' },
      ])
    ).toEqual({ remaining: 1, isExhausted: false });
    expect(
      getRemainingRevisions(1, [
        { id: 'r1', round: 1, feedback: 'Change text', requestedAt: '', status: 'resolved' },
      ])
    ).toEqual({ remaining: 0, isExhausted: true });
    expect(getRemainingRevisions(undefined, [])).toEqual({ remaining: null, isExhausted: false });

    const validRev = validateRevisionRequestInput({
      feedback: 'Please change the yellow to pantone 123.',
      numberOfRevisions: 2,
      revisionHistory: [],
      orderStatus: 'Delivered',
    });
    expect(validRev.valid).toBe(true);

    const shortFeedback = validateRevisionRequestInput({
      feedback: 'fix',
      numberOfRevisions: 2,
      revisionHistory: [],
      orderStatus: 'Delivered',
    });
    expect(shortFeedback.valid).toBe(false);

    const zeroRevisions = validateRevisionRequestInput({
      feedback: 'Please adjust colors.',
      numberOfRevisions: 0,
      revisionHistory: [],
      orderStatus: 'Delivered',
    });
    expect(zeroRevisions.valid).toBe(false);

    const completedOrder = validateRevisionRequestInput({
      feedback: 'Please adjust colors.',
      numberOfRevisions: 2,
      revisionHistory: [],
      orderStatus: 'Completed',
    });
    expect(completedOrder.valid).toBe(false);
  });

  it('validates review note length', () => {
    expect(validateReviewNote('Valid review update note.').valid).toBe(true);
    expect(validateReviewNote('').valid).toBe(true);
    expect(validateReviewNote('a'.repeat(2001)).valid).toBe(false);
  });

  it('enforces payment verification before moving to In Progress or Delivered', () => {
    expect(validateStatusTransition('Payment Pending', 'In Progress', 'Pending Payment').valid).toBe(
      false
    );
    expect(validateStatusTransition('Payment Pending', 'Delivered', 'Pending Payment').valid).toBe(
      false
    );
    expect(validateStatusTransition('Payment Pending', 'In Progress', 'Paid').valid).toBe(true);
    expect(validateStatusTransition('In Progress', 'Delivered', 'Paid').valid).toBe(true);
    expect(validateStatusTransition('Completed', 'In Progress', 'Paid').valid).toBe(false);
  });

  it('locks final print-ready deliverable URLs until payment verification while allowing watermarked proof previews', () => {
    const proofOnlyUnpaid = validateDeliverablesAndProofInput({
      order: { status: 'Payment Pending', paymentStatus: 'Pending Payment', deliverables: [] },
      watermarkedProofUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: [],
      setReadyForReview: false,
    });
    expect(proofOnlyUnpaid.valid).toBe(true);

    const finalFilesBeforePayment = validateDeliverablesAndProofInput({
      order: { status: 'Payment Pending', paymentStatus: 'Pending Payment', deliverables: [] },
      watermarkedProofUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: [
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/deliverables/final.ai',
      ],
      setReadyForReview: false,
    });
    expect(finalFilesBeforePayment.valid).toBe(false);

    const finalFilesUrlBeforePayment = validateDeliverablesAndProofInput({
      order: { status: 'Payment Pending', paymentStatus: 'Pending Payment', deliverables: [] },
      finalFilesUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/deliverables/final.zip',
      setReadyForReview: false,
    });
    expect(finalFilesUrlBeforePayment.valid).toBe(false);

    const finalFilesAfterPaid = validateDeliverablesAndProofInput({
      order: { status: 'In Progress', paymentStatus: 'Paid', deliverables: [] },
      proofUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/proofs/proof.png',
      finalFilesUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/deliverables/final.ai',
      watermarkedProofUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: [
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief-123/deliverables/final.ai',
      ],
      setReadyForReview: true,
    });
    expect(finalFilesAfterPaid.valid).toBe(true);
  });

  it('validates canonical briefs, Supabase UUIDs, and legacy orders storage paths safely', () => {
    expect(isValidOrderStoragePath('briefs/abc123/proofs/watermarked.png')).toBe(true);
    expect(isValidOrderStoragePath('briefs/abc123/deliverables/final_art.pdf')).toBe(true);
    expect(isValidOrderStoragePath('orders/abc123/deliverables/final_art.pdf')).toBe(true);
    expect(
      isValidOrderStoragePath(
        '8e8a4e26-3b7d-4e54-91a3-1e11a65392fb/references/logo.png'
      )
    ).toBe(true);
    expect(isValidOrderStoragePath('briefs/../etc/passwd')).toBe(false);
    expect(isValidOrderStoragePath('unknown/abc123/deliverables/final.pdf')).toBe(false);
  });

  it('maps canonical brief compatibility fields, client payment confirmation, and acceptance notes cleanly', () => {
    const mapped = mapRecordToOrder({
      id: 'brief_xyz',
      data: () => ({
        briefNumber: 'PRA-2042',
        name: 'Client User',
        email: 'user@example.com',
        artworkTitle: 'Back Print Vector',
        amount: 95,
        paymentUrl: 'https://checkout.stripe.com/pay/xyz',
        deliveryTime: '24 Hours',
        clientReviewUpdate: 'Specs verified, ready for quote.',
        clientAcceptanceNotes: 'Looks crisp!',
        clientPaymentConfirmedAt: '2026-01-10T12:00:00.000Z',
        clientPaymentReference: 'STRIPE-TX-991',
        proofUrl: 'https://example.com/proof.png',
        finalFilesUrl: 'https://example.com/final.zip',
        status: 'Ready for Review',
        paymentStatus: 'Paid',
        createdAt: '2026-01-10T10:00:00.000Z',
        updatedAt: '2026-01-11T10:00:00.000Z',
      }),
    });

    expect(mapped.orderNumber).toBe('PRA-2042');
    expect(mapped.clientName).toBe('Client User');
    expect(mapped.clientEmail).toBe('user@example.com');
    expect(mapped.designName).toBe('Back Print Vector');
    expect(mapped.quoteAmount).toBe(95);
    expect(mapped.paymentLink).toBe('https://checkout.stripe.com/pay/xyz');
    expect(mapped.turnaroundUrgency).toBe('24 Hours');
    expect(mapped.reviewNotes).toBe('Specs verified, ready for quote.');
    expect(mapped.clientAcceptanceNotes).toBe('Looks crisp!');
    expect(mapped.clientPaymentConfirmedAt).toBe('2026-01-10T12:00:00.000Z');
    expect(mapped.clientPaymentReference).toBe('STRIPE-TX-991');
    expect(mapped.proofUrl).toBe('https://example.com/proof.png');
    expect(mapped.finalFilesUrl).toBe('https://example.com/final.zip');
    expect(mapped.status).toBe('Delivered');
  });

  it('determines status email triggers accurately', () => {
    expect(shouldSendStatusEmail('In Progress', 'Delivered')).toBe('Ready for Review');
    expect(shouldSendStatusEmail('Delivered', 'Completed')).toBe('Complete');
    expect(shouldSendStatusEmail('Under Review', 'Payment Pending')).toBeNull();
  });

  it('normalizes synced chat messages cleanly', () => {
    const syncedMsg = normalizeSyncedMessage(
      {
        senderUid: 'client_99',
        role: 'client',
        text: 'Looking great',
        files: [{ name: 'ref.pdf', url: 'https://example.com/ref.pdf' }],
        read: false,
        sentAt: '2026-04-01T09:00:00.000Z',
      },
      'brief_123',
      'client_sync'
    );
    expect(syncedMsg).not.toBeNull();
    expect(syncedMsg!.senderUid).toBe('client_99');
    expect(syncedMsg!.senderId).toBe('client_99');
    expect(syncedMsg!.senderRole).toBe('client');
    expect(syncedMsg!.role).toBe('client');
    expect(syncedMsg!.content).toBe('Looking great');
    expect(syncedMsg!.text).toBe('Looking great');
    expect(syncedMsg!.attachments).toHaveLength(1);
    expect(syncedMsg!.files).toHaveLength(1);
    expect(syncedMsg!.readByClient).toBe(true);
    expect(syncedMsg!.readByAdmin).toBe(false);
    expect(syncedMsg!.read).toBe(false);
  });

  it('builds + New Brief Supabase payload with lowercase email, matching clientUid, and no private admin leakage', () => {
    const fixedNow = '2026-06-01T14:30:00.000Z';
    const matchingUuid = '11111111-2222-4333-8444-555555555555';
    const fallbackAdminUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

    const quotedResult = buildNewBriefSupabasePayload({
      orderId: '99999999-8888-4777-8666-555555555555',
      orderData: {
        clientName: '  Alex Rivera  ',
        clientEmail: '  Alex.Rivera@BrandStudio.COM  ',
        designName: '  Vintage Varsity Crest  ',
        briefInstructions: '  6-color simulated process on black fleece.  ',
        internalAdminNotes: 'PRIVATE ADMIN MARGIN NOTE',
        numberOfItems: 2,
        artworkComplexity: 'Premium',
        turnaroundUrgency: 'Standard (24-48h)',
        numberOfRevisions: 3,
        quoteAmount: 145,
        currency: 'USD',
        paymentLink: '',
      },
      existingOrders: [
        {
          orderNumber: 'PRA-1045',
          clientEmail: 'alex.rivera@brandstudio.com',
          clientUid: matchingUuid,
        },
      ],
      fallbackClientId: fallbackAdminUuid,
      now: fixedNow,
    });

    const doc = quotedResult.documentData;
    expect(quotedResult.orderNumber).toBe('PRA-1046');
    expect(quotedResult.initialStatus).toBe('Payment Pending');
    expect(quotedResult.initialPaymentStatus).toBe('Pending Payment');
    expect(quotedResult.briefInsert.client_id).toBe(matchingUuid);
    expect(quotedResult.briefInsert.client_email).toBe('alex.rivera@brandstudio.com');
    expect(quotedResult.briefInsert.quote_amount).toBe(145);
    expect(doc.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(doc.clientUid).toBe(matchingUuid);
    expect(doc.designName).toBe('Vintage Varsity Crest');
    expect(doc.briefInstructions).toBe('6-color simulated process on black fleece.');
    expect(doc.numberOfItems).toBe(2);
    expect(doc.artworkComplexity).toBe('Premium');
    expect(doc.turnaroundUrgency).toBe('Standard (24-48h)');
    expect(doc.numberOfRevisions).toBe(3);
    expect(doc.quoteAmount).toBe(145);
    expect(doc.status).toBe('Payment Pending');
    expect(doc.paymentStatus).toBe('Pending Payment');
    expect(doc.downloadUnlocked).toBe(false);
    expect(doc.internalAdminNotes).toBeUndefined();
    expect(doc.deliverables).toEqual([]);
    expect(doc.paymentRequestedBy).toBe('Press Ready Studio');

    const adminMapped = mapRecordToOrder({
      id: '99999999-8888-4777-8666-555555555555',
      data: () => doc,
    });
    expect(adminMapped.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(adminMapped.status).toBe('Payment Pending');

    const clientExtracted = extractClientBriefFields(
      doc,
      '99999999-8888-4777-8666-555555555555',
      fixedNow
    );
    expect(clientExtracted.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(clientExtracted.clientName).toBe('Alex Rivera');
    expect(clientExtracted.designName).toBe('Vintage Varsity Crest');

    const unquotedResult = buildNewBriefSupabasePayload({
      orderId: '77777777-6666-4555-8444-333333333333',
      orderData: {
        clientName: 'New Client',
        clientEmail: 'NEW.CLIENT@SHOP.IO',
        designName: 'Pocket Logo',
        briefInstructions: 'Single color white ink.',
        numberOfItems: 1,
        artworkComplexity: 'Basic',
        turnaroundUrgency: 'Rush (12h)',
        quoteAmount: 0,
        paymentLink: '',
      },
      existingOrders: [],
      fallbackClientId: fallbackAdminUuid,
      now: fixedNow,
    });

    expect(unquotedResult.initialStatus).toBe('Under Review');
    expect(unquotedResult.initialPaymentStatus).toBe('Unquoted');
    expect(unquotedResult.briefInsert.client_id).toBe(fallbackAdminUuid);
    expect(unquotedResult.documentData.clientEmail).toBe('new.client@shop.io');
    expect(unquotedResult.documentData.clientUid).toBeUndefined();
  });

  it('sanitizes internal activity logs and strips admin emails before publishing', () => {
    const sanitized = sanitizeActivityHistoryForClient([
      {
        id: '1',
        eventKey: 'internal_notes_1',
        action: 'Internal Notes Updated',
        details: 'Secret margin is 60%',
        actorRole: 'admin',
        actorEmail: 'txrespect6@gmail.com',
        timestamp: '2026-06-01T10:00:00.000Z',
      },
      {
        id: '2',
        action: 'Payment Manually Verified',
        details: 'Admin txrespect6@gmail.com verified $120 received.',
        actorRole: 'admin',
        actorEmail: 'txrespect6@gmail.com',
        timestamp: '2026-06-01T11:00:00.000Z',
      },
      {
        id: '3',
        action: 'Brief Submitted',
        details: 'Submitted by buyer@shop.com',
        actorRole: 'client',
        actorEmail: 'buyer@shop.com',
        timestamp: '2026-06-01T09:00:00.000Z',
      },
    ]) as Array<Record<string, unknown>>;

    expect(sanitized).toHaveLength(2);
    expect(sanitized[0].action).toBe('Payment Manually Verified');
    expect(sanitized[0].actorEmail).toBeUndefined();
    expect(sanitized[0].details).toBe('Admin Studio Admin verified $120 received.');
    expect(sanitized[1].actorEmail).toBe('buyer@shop.com');
  });

  it('fails visibly in parseApiResponse when receiving HTML, malformed JSON, non-object JSON, or unconfirmed success', async () => {
    const htmlResp = new Response('<!DOCTYPE html><html><body>SPA</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    await expect(parseApiResponse(htmlResp, '/api/test')).rejects.toThrow(/Received HTML response/);

    const malformedResp = new Response('{not valid json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await expect(parseApiResponse(malformedResp, '/api/test')).rejects.toThrow(/Malformed JSON/);

    const arrayResp = new Response('[1,2,3]', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await expect(parseApiResponse(arrayResp, '/api/test')).rejects.toThrow(/Expected a JSON object/);

    const unconfirmedResp = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await expect(parseApiResponse(unconfirmedResp, '/api/test')).rejects.toThrow(
      /Unconfirmed success response/
    );

    const failedResp = new Response(JSON.stringify({ success: false, error: 'Blocked by policy' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    await expect(parseApiResponse(failedResp, '/api/test')).rejects.toThrow('Blocked by policy');

    const iam503Resp = new Response(
      JSON.stringify({ success: false, code: 'SERVER_IAM_NOT_CONFIGURED' }),
      { status: 503, headers: { 'content-type': 'application/json' } }
    );
    await expect(
      parseApiResponse(iam503Resp.clone(), '/api/test', { allowIamUnavailable: true })
    ).resolves.toMatchObject({ code: 'SERVER_IAM_NOT_CONFIGURED' });
    await expect(
      parseApiResponse(iam503Resp, '/api/test', { allowIamUnavailable: false })
    ).rejects.toThrow(/HTTP 503/);
  });

  it('selects only the single last delivered file by version, timestamp, and order', () => {
    expect(selectLastDeliveredFiles([])).toEqual([]);

    const outOfOrder = [
      { id: 'd2', name: 'second.ai', version: 2, uploadedAt: '2026-06-02T10:00:00.000Z' },
      { id: 'd1', name: 'first.ai', version: 1, uploadedAt: '2026-06-01T10:00:00.000Z' },
      { id: 'd3', name: 'latest.ai', version: 3, uploadedAt: '2026-06-03T10:00:00.000Z' },
    ];
    expect(selectLastDeliveredFiles(outOfOrder)).toEqual([outOfOrder[2]]);

    const sameVersionDifferentDates = [
      { id: 'a', name: 'older.ai', version: 1, uploadedAt: '2026-06-01T08:00:00.000Z' },
      { id: 'b', name: 'newer.ai', version: 1, uploadedAt: '2026-06-01T09:00:00.000Z' },
    ];
    expect(selectLastDeliveredFiles(sameVersionDifferentDates)).toEqual([
      sameVersionDifferentDates[1],
    ]);
  });
});
