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
import { mapFirestoreDocToOrder } from '../orderMapper';
import { shouldSendStatusEmail } from '../emailjs';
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
});
