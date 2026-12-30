import { describe, it, expect } from 'vitest';
import {
  buildClientBriefUpdateFromAdminOrder,
  buildNewClientBriefFromAdminOrder,
  buildOrderUpdateFromClientBrief,
  isOrderDownloadUnlocked,
  isSyncEcho,
  selectLastDeliveredFiles,
  selectLastFinalPrintReadyUrls,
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

  it('exposes ONLY the last delivered file (not all historical delivered files) after client acceptance', () => {
    const multiDeliverables = [
      {
        id: 'deliv_1',
        name: 'draft_v1.ai',
        url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o2/deliverables/draft_v1.ai',
        version: 1,
        fileType: 'Vector AI',
        fileSize: '3.1 MB',
        uploadedAt: '2026-05-01T10:00:00.000Z',
        notes: 'Initial delivery',
      },
      {
        id: 'deliv_2',
        name: 'revised_v2.ai',
        url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o2/deliverables/revised_v2.ai',
        version: 2,
        fileType: 'Vector AI',
        fileSize: '3.4 MB',
        uploadedAt: '2026-05-02T12:00:00.000Z',
        notes: 'First revision',
      },
      {
        id: 'deliv_3',
        name: 'final_v3.ai',
        url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/o2/deliverables/final_v3.ai',
        version: 3,
        fileType: 'Vector AI',
        fileSize: '3.8 MB',
        uploadedAt: '2026-05-03T15:30:00.000Z',
        notes: 'Final approved artwork',
      },
    ];

    expect(selectLastDeliveredFiles(multiDeliverables)).toEqual([multiDeliverables[2]]);
    expect(
      selectLastFinalPrintReadyUrls(
        multiDeliverables.map((d) => d.url),
        selectLastDeliveredFiles(multiDeliverables)
      )
    ).toEqual([multiDeliverables[2].url]);

    const adminOrder = {
      orderNumber: 'PRA-5002',
      clientName: 'Client Studio',
      clientEmail: 'buyer@studio.com',
      designName: 'Eagle Crest',
      status: 'Completed',
      paymentStatus: 'Paid',
      acceptedAt: '2026-05-04T09:00:00.000Z',
      deliverables: multiDeliverables,
      finalPrintReadyUrls: multiDeliverables.map((d) => d.url),
      finalFilesUrl: multiDeliverables[2].url,
    };

    const syncedNew = buildNewClientBriefFromAdminOrder(
      adminOrder,
      'o2',
      '2026-05-04T09:00:01.000Z',
      'admin_sync:tok_3'
    );
    expect(syncedNew).not.toBeNull();
    expect(syncedNew!.deliverables).toEqual([multiDeliverables[2]]);
    expect(syncedNew!.finalPrintReadyUrls).toEqual([multiDeliverables[2].url]);
    expect(syncedNew!.deliverableSummaries).toEqual([
      {
        id: 'deliv_3',
        name: 'final_v3.ai',
        version: 3,
        fileType: 'Vector AI',
        fileSize: '3.8 MB',
        uploadedAt: '2026-05-03T15:30:00.000Z',
        notes: 'Final approved artwork',
      },
    ]);

    const existingBriefBeforeAccept = {
      status: 'Delivered',
      paymentStatus: 'Paid',
      deliverables: [],
      deliverableSummaries: [],
      finalPrintReadyUrls: [],
      downloadUnlocked: false,
    };
    const updatePatch = buildClientBriefUpdateFromAdminOrder(
      adminOrder,
      { ...adminOrder, status: 'Delivered', acceptedAt: undefined },
      existingBriefBeforeAccept,
      '2026-05-04T09:00:01.000Z',
      'admin_sync:tok_4'
    );
    expect(updatePatch).not.toBeNull();
    expect(updatePatch!.downloadUnlocked).toBe(true);
    expect(updatePatch!.deliverables).toEqual([multiDeliverables[2]]);
    expect(updatePatch!.finalPrintReadyUrls).toEqual([multiDeliverables[2].url]);
    expect(updatePatch!.deliverableSummaries).toHaveLength(1);
    expect((updatePatch!.deliverableSummaries as Array<{ id: string }>)[0].id).toBe('deliv_3');
  });
});
