import { describe, it, expect } from 'vitest';
import {
  buildClientBriefUpdateFromAdminOrder,
  buildNewClientBriefFromAdminOrder,
  buildOrderUpdateFromClientBrief,
  isOrderDownloadUnlocked,
  isSyncEcho,
} from '../syncMappers';

describe('Brief Sync Mappers & Client Isolation', () => {
  const sampleDeliverables = [
    {
      id: 'deliv_1',
      name: 'final_vector_seps.ai',
      url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/deliverables/final.ai',
      version: 1,
      fileType: 'Vector AI',
      fileSize: '4.2 MB',
      uploadedAt: '2026-05-01T10:00:00.000Z',
      notes: 'Spot white underbase included',
    },
  ];

  it('withholds original deliverable download URLs before client acceptance while exposing watermarked proofs & deliverableSummaries', () => {
    const adminOrder = {
      orderNumber: 'PRA-5001',
      clientName: 'Client Studio',
      clientEmail: 'buyer@studio.com',
      designName: 'Skull Crest',
      status: 'Delivered',
      paymentStatus: 'Paid',
      quoteAmount: 120,
      internalAdminNotes: 'PRIVATE ADMIN MARGIN NOTE',
      paymentVerifiedBy: 'txrespect6@gmail.com',
      watermarkedProofUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/proofs/watermarked.png',
      finalFilesUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/deliverables/bundle.zip',
      finalPrintReadyUrls: [
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/deliverables/final.ai',
      ],
      deliverables: sampleDeliverables,
      activityHistory: [
        {
          id: 'act1',
          action: 'Order Marked Delivered',
          details: 'Uploaded watermarked proof',
          actorRole: 'admin',
          actorEmail: 'txrespect6@gmail.com',
          timestamp: '2026-05-01T10:00:00.000Z',
        },
      ],
    };

    expect(isOrderDownloadUnlocked(adminOrder)).toBe(false);

    const newBrief = buildNewClientBriefFromAdminOrder(
      adminOrder,
      'o1',
      '2026-05-01T10:00:00.000Z',
      'admin_sync:tok_1'
    );
    expect(newBrief).not.toBeNull();
    expect(newBrief!.watermarkedProofUrl).toBe(adminOrder.watermarkedProofUrl);
    expect(newBrief!.deliverables).toEqual([]);
    expect(newBrief!.finalPrintReadyUrls).toEqual([]);
    expect(newBrief!.finalFilesUrl).toBe('');
    expect(newBrief!.downloadUnlocked).toBe(false);
    expect(newBrief!.deliverableSummaries).toEqual([
      {
        id: 'deliv_1',
        name: 'final_vector_seps.ai',
        version: 1,
        fileType: 'Vector AI',
        fileSize: '4.2 MB',
        uploadedAt: '2026-05-01T10:00:00.000Z',
        notes: 'Spot white underbase included',
      },
    ]);
    expect(newBrief!.internalAdminNotes).toBeUndefined();
    expect(newBrief!.paymentVerifiedBy).toBeUndefined();
    expect((newBrief!.activityHistory as Array<Record<string, unknown>>)[0].actorEmail).toBeUndefined();
  });

  it('unlocks original deliverables & final URLs once Paid + client accepted (Completed/acceptedAt)', () => {
    const oldOrder = {
      status: 'Delivered',
      paymentStatus: 'Paid',
      deliverables: sampleDeliverables,
      finalFilesUrl:
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/deliverables/bundle.zip',
      finalPrintReadyUrls: [
        'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o1/deliverables/final.ai',
      ],
    };
    const acceptedOrder = {
      ...oldOrder,
      status: 'Completed',
      acceptedAt: '2026-05-02T14:00:00.000Z',
      clientAcceptanceNotes: 'Looks awesome!',
    };
    const existingClientBrief = {
      status: 'Delivered',
      paymentStatus: 'Paid',
      deliverables: [],
      finalFilesUrl: '',
      finalPrintReadyUrls: [],
      downloadUnlocked: false,
    };

    expect(isOrderDownloadUnlocked(acceptedOrder)).toBe(true);

    const patch = buildClientBriefUpdateFromAdminOrder(
      acceptedOrder,
      oldOrder,
      existingClientBrief,
      '2026-05-02T14:00:01.000Z',
      'admin_sync:tok_2'
    );
    expect(patch).not.toBeNull();
    expect(patch!.downloadUnlocked).toBe(true);
    expect(patch!.deliverables).toEqual(sampleDeliverables);
    expect(patch!.finalPrintReadyUrls).toEqual(acceptedOrder.finalPrintReadyUrls);
    expect(patch!.finalFilesUrl).toBe(acceptedOrder.finalFilesUrl);
  });

  it('detects sync echoes via _syncToken changes without skipping real subsequent edits', () => {
    expect(
      isSyncEcho(
        { lastSyncedBy: 'admin_sync', _syncToken: 'admin_sync:evt_1' },
        { lastSyncedBy: 'client_sync', _syncToken: 'client_sync:evt_0' },
        'admin_sync'
      )
    ).toBe(true);

    expect(
      isSyncEcho(
        { lastSyncedBy: 'admin_sync', _syncToken: 'admin_sync:evt_1', revisionNotes: 'Fix red stroke' },
        { lastSyncedBy: 'admin_sync', _syncToken: 'admin_sync:evt_1', revisionNotes: '' },
        'admin_sync'
      )
    ).toBe(false);
  });

  it('syncs client payment confirmation timestamp and reference without ever auto-marking Paid', () => {
    const oldBrief = {
      clientEmail: 'buyer@studio.com',
      status: 'Payment Pending',
      paymentStatus: 'Pending Payment',
      _syncToken: 'admin_sync:tok_1',
      lastSyncedBy: 'admin_sync',
    };
    const newBrief = {
      ...oldBrief,
      clientPaymentConfirmedAt: '2026-05-01T12:30:00.000Z',
      clientPaymentReference: 'ZELLE-88412',
      paymentStatus: 'Paid',
      paymentVerifiedAt: '2026-05-01T12:30:00.000Z',
    };
    const existingAdminOrder = {
      clientEmail: 'buyer@studio.com',
      status: 'Payment Pending',
      paymentStatus: 'Pending Payment',
      quoteAmount: 95,
    };

    const patch = buildOrderUpdateFromClientBrief(
      newBrief,
      oldBrief,
      existingAdminOrder,
      'o1',
      '2026-05-01T12:30:01.000Z',
      'client_sync:tok_2'
    );
    expect(patch).not.toBeNull();
    expect(patch!.clientPaymentConfirmedAt).toBe('2026-05-01T12:30:00.000Z');
    expect(patch!.clientPaymentReference).toBe('ZELLE-88412');
    expect(patch!.paymentStatus).toBeUndefined();
    expect(patch!.paymentVerifiedAt).toBeUndefined();
  });
});
