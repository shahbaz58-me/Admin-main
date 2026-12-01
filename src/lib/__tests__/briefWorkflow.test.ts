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
  isValidOrderStoragePath,
} from '../validation';
import { buildNewBriefFirestorePayload, mapFirestoreDocToOrder } from '../orderMapper';
import { extractClientBriefFields, normalizeSyncedMessage, sanitizeActivityHistoryForClient } from '../../../functions/src/syncMappers';
import { buildAdminMessagePayload, mapFirestoreDocToMessage } from '../../hooks/useOrderMessages';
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
      watermarkedProofUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: [],
      setReadyForReview: false,
    });
    expect(proofOnlyUnpaid.valid).toBe(true);

    const finalFilesBeforePayment = validateDeliverablesAndProofInput({
      order: { status: 'Payment Pending', paymentStatus: 'Pending Payment', deliverables: [] },
      watermarkedProofUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: ['https://storage.googleapis.com/bucket/briefs/brief-123/deliverables/final.ai'],
      setReadyForReview: false,
    });
    expect(finalFilesBeforePayment.valid).toBe(false);

    const finalFilesUrlBeforePayment = validateDeliverablesAndProofInput({
      order: { status: 'Payment Pending', paymentStatus: 'Pending Payment', deliverables: [] },
      finalFilesUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/deliverables/final.zip',
      setReadyForReview: false,
    });
    expect(finalFilesUrlBeforePayment.valid).toBe(false);

    const finalFilesAfterPaid = validateDeliverablesAndProofInput({
      order: { status: 'In Progress', paymentStatus: 'Paid', deliverables: [] },
      proofUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/proofs/proof.png',
      finalFilesUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/deliverables/final.ai',
      watermarkedProofUrl: 'https://storage.googleapis.com/bucket/briefs/brief-123/proofs/proof.png',
      finalPrintReadyUrls: ['https://storage.googleapis.com/bucket/briefs/brief-123/deliverables/final.ai'],
      setReadyForReview: true,
    });
    expect(finalFilesAfterPaid.valid).toBe(true);
  });

  it('validates canonical briefs and legacy orders storage paths safely', () => {
    expect(isValidOrderStoragePath('briefs/abc123/proofs/watermarked.png')).toBe(true);
    expect(isValidOrderStoragePath('briefs/abc123/deliverables/final_art.pdf')).toBe(true);
    expect(isValidOrderStoragePath('orders/abc123/deliverables/final_art.pdf')).toBe(true);
    expect(isValidOrderStoragePath('briefs/../etc/passwd')).toBe(false);
    expect(isValidOrderStoragePath('unknown/abc123/deliverables/final.pdf')).toBe(false);
  });

  it('maps canonical /briefs compatibility fields, client payment confirmation, and acceptance notes cleanly', () => {
    const mapped = mapFirestoreDocToOrder({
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

  it('deserializes and normalizes chat message snapshots across senderUid, text, files, timestamps, and read receipts', () => {
    const textOnlyMsg = mapFirestoreDocToMessage(
      {
        id: 'm_text',
        data: () => ({
          text: 'Please check the sleeve print dimensions.',
          uid: 'client_uid_1',
          name: 'Jane Doe',
          role: 'client',
          files: [{ name: 'sleeve.png', url: 'https://example.com/sleeve.png' }],
          read: true,
          timestamp: { seconds: 1735689600, nanoseconds: 0 },
        }),
      },
      'brief_123',
      { collection: 'briefs', parentId: 'brief_123' }
    );
    expect(textOnlyMsg.content).toBe('Please check the sleeve print dimensions.');
    expect(textOnlyMsg.text).toBe('Please check the sleeve print dimensions.');
    expect(textOnlyMsg.senderId).toBe('client_uid_1');
    expect(textOnlyMsg.senderUid).toBe('client_uid_1');
    expect(textOnlyMsg.senderName).toBe('Jane Doe');
    expect(textOnlyMsg.senderRole).toBe('client');
    expect(textOnlyMsg.role).toBe('client');
    expect(textOnlyMsg.attachments).toHaveLength(1);
    expect(textOnlyMsg.files).toHaveLength(1);
    expect(textOnlyMsg.readByAdmin).toBe(true);
    expect(textOnlyMsg.readByClient).toBe(true);
    expect(textOnlyMsg.read).toBe(true);
    expect(textOnlyMsg.createdAt).toBe('2025-01-01T00:00:00.000Z');
    expect(textOnlyMsg.timestamp).toBe('2025-01-01T00:00:00.000Z');
    expect(textOnlyMsg.sentAt).toBe('2025-01-01T00:00:00.000Z');
    expect(textOnlyMsg._sourceCollection).toBe('briefs');

    const adminContentMsg = mapFirestoreDocToMessage(
      {
        id: 'm_admin',
        data: () => ({
          content: 'Separations uploaded for review.',
          senderRole: 'Admin',
          senderId: 'admin_1',
          createdAt: { toDate: () => new Date('2026-02-01T12:00:00.000Z') },
          attachments: [{ name: 'proof.png', url: 'https://example.com/proof.png' }],
        }),
      },
      'brief_123'
    );
    expect(adminContentMsg.content).toBe('Separations uploaded for review.');
    expect(adminContentMsg.text).toBe('Separations uploaded for review.');
    expect(adminContentMsg.senderRole).toBe('admin');
    expect(adminContentMsg.role).toBe('admin');
    expect(adminContentMsg.senderUid).toBe('admin_1');
    expect(adminContentMsg.readByAdmin).toBe(true);
    expect(adminContentMsg.readByClient).toBe(false);
    expect(adminContentMsg.read).toBe(false);
    expect(adminContentMsg.createdAt).toBe('2026-02-01T12:00:00.000Z');
    expect(adminContentMsg.attachments).toHaveLength(1);
    expect(adminContentMsg.files).toHaveLength(1);

    const nestedMsg = mapFirestoreDocToMessage(
      {
        id: 'm_nested',
        data: () => ({
          message: { text: 'Nested message body' },
          sender: { name: 'Studio Rep', role: 'admin', email: 'rep@studio.com' },
          sentAt: '2026-03-01T08:30:00.000Z',
        }),
      },
      'brief_123'
    );
    expect(nestedMsg.content).toBe('Nested message body');
    expect(nestedMsg.senderRole).toBe('admin');
    expect(nestedMsg.senderName).toBe('Studio Rep');
    expect(nestedMsg.senderEmail).toBe('rep@studio.com');
    expect(nestedMsg.createdAt).toBe('2026-03-01T08:30:00.000Z');
    expect(nestedMsg.sentAt).toBe('2026-03-01T08:30:00.000Z');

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

  it('builds + New Brief /briefs payload with lowercase email, matching clientUid, client-website aliases, and no private admin leakage', () => {
    const fixedNow = '2026-06-01T14:30:00.000Z';

    // Case 1: Quoted fee with no link yet -> Payment Pending + Pending Payment + all client aliases
    const quotedResult = buildNewBriefFirestorePayload({
      orderId: 'brief_new_1',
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
          clientUid: 'uid_alex_99',
        },
      ],
      adminEmail: 'txrespect6@gmail.com',
      now: fixedNow,
    });

    const doc = quotedResult.documentData;
    expect(quotedResult.orderNumber).toBe('PRA-1046');
    expect(quotedResult.initialStatus).toBe('Payment Pending');
    expect(quotedResult.initialPaymentStatus).toBe('Pending Payment');
    expect(doc.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(doc.email).toBe('alex.rivera@brandstudio.com');
    expect(doc.clientName).toBe('Alex Rivera');
    expect(doc.name).toBe('Alex Rivera');
    expect(doc.clientUid).toBe('uid_alex_99');
    expect(doc.userId).toBe('uid_alex_99');
    expect(doc.designName).toBe('Vintage Varsity Crest');
    expect(doc.artworkTitle).toBe('Vintage Varsity Crest');
    expect(doc.title).toBe('Vintage Varsity Crest');
    expect(doc.projectTitle).toBe('Vintage Varsity Crest');
    expect(doc.briefInstructions).toBe('6-color simulated process on black fleece.');
    expect(doc.description).toBe('6-color simulated process on black fleece.');
    expect(doc.instructions).toBe('6-color simulated process on black fleece.');
    expect(doc.numberOfItems).toBe(2);
    expect(doc.itemCount).toBe(2);
    expect(doc.artworkComplexity).toBe('Premium');
    expect(doc.complexityLevel).toBe('Premium');
    expect(doc.turnaroundUrgency).toBe('Standard (24-48h)');
    expect(doc.deliveryTime).toBe('Standard (24-48h)');
    expect(doc.turnaround).toBe('Standard (24-48h)');
    expect(doc.numberOfRevisions).toBe(3);
    expect(doc.revisionsIncluded).toBe(3);
    expect(doc.quoteAmount).toBe(145);
    expect(doc.amount).toBe(145);
    expect(doc.status).toBe('Payment Pending');
    expect(doc.paymentStatus).toBe('Pending Payment');
    expect(doc.paymentRequestedAt).toBe(fixedNow);
    expect(doc.createdAt).toBe(fixedNow);
    expect(doc.submittedAt).toBe(fixedNow);
    expect(doc.updatedAt).toBe(fixedNow);
    expect(doc.downloadUnlocked).toBe(false);
    expect(doc.deliverableSummaries).toEqual([]);
    expect(doc.internalAdminNotes).toBeUndefined();
    expect(doc.deliverables).toEqual([]);
    expect(doc.paymentRequestedBy).toBe('Press Ready Studio');
    expect(JSON.stringify(doc.activityHistory)).not.toContain('txrespect6@gmail.com');

    // Round-trip through Admin mapper and Client Brief extractor
    const adminMapped = mapFirestoreDocToOrder({ id: 'brief_new_1', data: () => doc });
    expect(adminMapped.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(adminMapped.status).toBe('Payment Pending');
    expect(adminMapped.paymentStatus).toBe('Pending Payment');
    expect(adminMapped.clientUid).toBe('uid_alex_99');

    const clientExtracted = extractClientBriefFields(doc, 'brief_new_1', fixedNow);
    expect(clientExtracted.clientEmail).toBe('alex.rivera@brandstudio.com');
    expect(clientExtracted.clientName).toBe('Alex Rivera');
    expect(clientExtracted.designName).toBe('Vintage Varsity Crest');
    expect(clientExtracted.briefInstructions).toBe('6-color simulated process on black fleece.');
    expect(clientExtracted.numberOfItems).toBe(2);
    expect(clientExtracted.artworkComplexity).toBe('Premium');
    expect(clientExtracted.numberOfRevisions).toBe(3);

    // Case 2: $0 quote and no payment link -> Under Review + Unquoted, no clientUid when new client
    const unquotedResult = buildNewBriefFirestorePayload({
      orderId: 'brief_new_2',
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
      adminEmail: 'txrespect6@gmail.com',
      now: fixedNow,
    });

    expect(unquotedResult.initialStatus).toBe('Under Review');
    expect(unquotedResult.initialPaymentStatus).toBe('Unquoted');
    expect(unquotedResult.documentData.clientEmail).toBe('new.client@shop.io');
    expect(unquotedResult.documentData.email).toBe('new.client@shop.io');
    expect(unquotedResult.documentData.clientUid).toBeUndefined();
    expect(unquotedResult.documentData.paymentRequestedAt).toBeUndefined();
  });

  it('includes normalized fields and trimmed lowercase clientEmail in admin chat message documents', () => {
    const fixedNow = '2026-11-29T10:30:00.000Z';
    const payload = buildAdminMessagePayload({
      senderId: 'admin_uid_1',
      senderName: 'Studio Admin',
      senderEmail: '  TxRespect6@GMAIL.com ',
      clientEmail: '  Client.Buyer@ExampleShop.COM ',
      content: '  Proof is ready for your review!  ',
      attachments: [{ name: 'proof.png', url: 'https://example.com/proof.png' }],
      now: fixedNow,
    });

    expect(payload.clientEmail).toBe('client.buyer@exampleshop.com');
    expect(payload.senderEmail).toBe('txrespect6@gmail.com');
    expect(payload.senderRole).toBe('admin');
    expect(payload.role).toBe('admin');
    expect(payload.senderId).toBe('admin_uid_1');
    expect(payload.senderUid).toBe('admin_uid_1');
    expect(payload.content).toBe('Proof is ready for your review!');
    expect(payload.text).toBe('Proof is ready for your review!');
    expect(payload.attachments).toHaveLength(1);
    expect(payload.files).toHaveLength(1);
    expect(payload.readByAdmin).toBe(true);
    expect(payload.readByClient).toBe(false);
    expect(payload.read).toBe(false);
    expect(payload.createdAt).toBe(fixedNow);
    expect(payload.timestamp).toBe(fixedNow);
    expect(payload.sentAt).toBe(fixedNow);

    const mapped = mapFirestoreDocToMessage(
      { id: 'msg_1', data: () => payload as unknown as Record<string, unknown> },
      'brief_123'
    );
    expect(mapped.clientEmail).toBe('client.buyer@exampleshop.com');
    expect(mapped.senderRole).toBe('admin');
    expect(mapped.senderUid).toBe('admin_uid_1');
    expect(mapped.text).toBe('Proof is ready for your review!');
  });

  it('sanitizes internal activity logs and strips admin emails before publishing to /briefs', () => {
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
});

