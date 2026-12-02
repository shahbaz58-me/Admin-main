import { describe, it, expect, vi } from 'vitest';
import type { Order } from '../../types';
import { mapSupabaseBriefToOrder } from '../orderMapper';
import { mapSupabaseBriefRowsToOrders, subscribeSupabaseOrderList } from '../supabaseOrderList';
import type { AdminBriefRow } from '../supabaseWorkflow';

function makeBriefRow(overrides: Partial<AdminBriefRow> = {}): AdminBriefRow {
  return {
    id: 'brief_sb_1',
    order_number: 'PRA-3001',
    client_id: 'uid_client_1',
    client_name: 'Acme Apparel',
    client_email: 'buyer@acme.com',
    status: 'Brief Submitted',
    payment_status: 'pending_payment',
    quote_amount: 175,
    currency: 'USD',
    delivery_time: 'Standard (24-48h)',
    number_of_revisions: 2,
    revisions_used: 0,
    payment_link: 'https://buy.stripe.com/test_acme',
    payment_instructions: 'Pay via Stripe link',
    payment_verified_at: null,
    payment_verified_by: null,
    client_payment_reference: 'TX-4421',
    admin_notes: 'Internal margin note',
    revision_note: null,
    accepted_at: null,
    accepted_by: null,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-21T12:00:00.000Z',
    brief_data: {
      designName: 'Varsity Tiger Crest',
      clientCompany: 'Acme Co',
      clientPhone: '+1-555-0199',
      serviceType: 'Color Separation (Spot/Process)',
      printMethod: 'Screen Printing',
      dimensions: '11x14 in',
      colorRequirements: '5 Pantone Spot Colors',
      garmentType: 'Heavyweight Fleece Hoodie',
      numberOfItems: 3,
      artworkComplexity: 'Premium',
      briefInstructions: 'Include white underbase choke.',
      quoteBreakdown: '3 garments separated',
      clientPaymentConfirmedAt: '2026-11-21T11:30:00.000Z',
      reviewNotes: 'Specs checked and queued.',
      referenceFiles: [
        {
          id: 'ref_1',
          name: 'tiger_sketch.png',
          storage_path: 'briefs/brief_sb_1/references/tiger_sketch.png',
          contentType: 'image/png',
          fileSize: '2.4 MB',
        },
      ],
    },
    ...overrides,
  };
}

describe('Phase 1 Supabase Briefs Order List Mapping & Subscription', () => {
  it('maps Supabase briefs row columns and brief_data JSONB into canonical Order shape', () => {
    const order = mapSupabaseBriefToOrder(makeBriefRow());

    expect(order.id).toBe('brief_sb_1');
    expect(order.orderNumber).toBe('PRA-3001');
    expect(order.clientName).toBe('Acme Apparel');
    expect(order.clientEmail).toBe('buyer@acme.com');
    expect(order.clientUid).toBe('uid_client_1');
    expect(order.clientCompany).toBe('Acme Co');
    expect(order.clientPhone).toBe('+1-555-0199');
    expect(order.designName).toBe('Varsity Tiger Crest');
    expect(order.serviceType).toBe('Color Separation (Spot/Process)');
    expect(order.printMethod).toBe('Screen Printing');
    expect(order.dimensions).toBe('11x14 in');
    expect(order.colorRequirements).toBe('5 Pantone Spot Colors');
    expect(order.garmentType).toBe('Heavyweight Fleece Hoodie');
    expect(order.turnaroundUrgency).toBe('Standard (24-48h)');
    expect(order.numberOfItems).toBe(3);
    expect(order.artworkComplexity).toBe('Premium');
    expect(order.numberOfRevisions).toBe(2);
    expect(order.briefInstructions).toBe('Include white underbase choke.');
    expect(order.status).toBe('Under Review');
    expect(order.paymentStatus).toBe('Pending Payment');
    expect(order.quoteAmount).toBe(175);
    expect(order.currency).toBe('USD');
    expect(order.paymentLink).toBe('https://buy.stripe.com/test_acme');
    expect(order.paymentInstructions).toBe('Pay via Stripe link');
    expect(order.clientPaymentReference).toBe('TX-4421');
    expect(order.clientPaymentConfirmedAt).toBe('2026-11-21T11:30:00.000Z');
    expect(order.reviewNotes).toBe('Specs checked and queued.');
    expect(order.internalAdminNotes).toBe('Internal margin note');
    expect(order.referenceFiles).toEqual([
      {
        id: 'ref_1',
        name: 'tiger_sketch.png',
        url: '',
        storagePath: 'briefs/brief_sb_1/references/tiger_sketch.png',
        fileType: 'image/png',
        fileSize: '2.4 MB',
      },
    ]);
  });

  it('normalizes Supabase status and payment_status variants and falls back safely on empty brief_data', () => {
    const minimalRow = makeBriefRow({
      id: 'abcd1234-ef56',
      order_number: null,
      client_name: '',
      status: 'Order In Progress',
      payment_status: 'paid',
      quote_amount: null,
      delivery_time: null,
      number_of_revisions: null,
      payment_link: null,
      payment_instructions: null,
      admin_notes: null,
      revision_note: 'Move text up 0.5in',
      brief_data: {},
    });

    const inProgressOrder = mapSupabaseBriefToOrder(minimalRow);
    expect(inProgressOrder.orderNumber).toBe('PRA-ABCD');
    expect(inProgressOrder.clientName).toBe('Anonymous Client');
    expect(inProgressOrder.designName).toBe('Untitled Artwork');
    expect(inProgressOrder.status).toBe('In Progress');
    expect(inProgressOrder.paymentStatus).toBe('Paid');
    expect(inProgressOrder.quoteAmount).toBe(0);
    expect(inProgressOrder.revisionNotes).toBe('Move text up 0.5in');
    expect(inProgressOrder.referenceFiles).toEqual([]);
    expect(inProgressOrder.deliverables).toEqual([]);

    expect(mapSupabaseBriefToOrder(makeBriefRow({ status: 'Ready for Review' })).status).toBe(
      'Delivered'
    );
    expect(mapSupabaseBriefToOrder(makeBriefRow({ status: 'Revision Requested' })).status).toBe(
      'In Revision'
    );
    expect(mapSupabaseBriefToOrder(makeBriefRow({ status: 'Order Completed' })).status).toBe(
      'Completed'
    );
  });

  it('sorts mapped briefs newest-first and populates briefs collection map', () => {
    const older = makeBriefRow({
      id: 'old_1',
      order_number: 'PRA-1001',
      created_at: '2026-10-01T10:00:00.000Z',
    });
    const newer = makeBriefRow({
      id: 'new_2',
      order_number: 'PRA-1002',
      created_at: '2026-11-28T10:00:00.000Z',
    });

    const { orders, collectionMap } = mapSupabaseBriefRowsToOrders([older, newer]);
    expect(orders.map((o) => o.id)).toEqual(['new_2', 'old_1']);
    expect(collectionMap.get('new_2')).toBe('briefs');
    expect(collectionMap.get('old_1')).toBe('briefs');
  });

  it('loads initial briefs, applies realtime updates, and cleans up subscription cleanly', async () => {
    const row1 = makeBriefRow({ id: 'b1', created_at: '2026-11-20T10:00:00.000Z' });
    const row2 = makeBriefRow({
      id: 'b2',
      status: 'Order In Progress',
      created_at: '2026-11-22T10:00:00.000Z',
    });

    let realtimeHandler: ((rows: AdminBriefRow[]) => void) | undefined;
    const unsubscribeRealtime = vi.fn();
    const listBriefs = vi.fn().mockResolvedValue([row1]);
    const subscribeBriefs = vi.fn().mockImplementation(async (cb) => {
      realtimeHandler = cb;
      return unsubscribeRealtime;
    });
    const onOrders = vi.fn<(orders: Order[], collectionMap: Map<string, 'orders' | 'briefs'>) => void>();
    const onError = vi.fn();

    const stop = subscribeSupabaseOrderList({
      onOrders,
      onError,
      listBriefs,
      subscribeBriefs,
    });

    await vi.waitFor(() => {
      expect(onOrders).toHaveBeenCalledTimes(1);
    });
    expect(onOrders.mock.calls[0][0].map((o) => o.id)).toEqual(['b1']);
    expect(onError).not.toHaveBeenCalled();

    realtimeHandler?.([row1, row2]);
    expect(onOrders).toHaveBeenCalledTimes(2);
    expect(onOrders.mock.calls[1][0].map((o) => o.id)).toEqual(['b2', 'b1']);

    stop();
    expect(unsubscribeRealtime).toHaveBeenCalledTimes(1);
  });

  it('surfaces Supabase authorization or query errors via onError instead of hanging', async () => {
    const listBriefs = vi
      .fn()
      .mockRejectedValue(new Error('permission denied for function is_admin'));
    const subscribeBriefs = vi.fn();
    const onOrders = vi.fn();
    const onError = vi.fn();

    subscribeSupabaseOrderList({
      onOrders,
      onError,
      listBriefs,
      subscribeBriefs,
    });

    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith('permission denied for function is_admin');
    });
    expect(onOrders).not.toHaveBeenCalled();
    expect(subscribeBriefs).not.toHaveBeenCalled();
  });

  it('cleans up pending realtime channel when unsubscribed before subscribeBriefs resolves', async () => {
    const row1 = makeBriefRow({ id: 'b1' });
    const unsubscribeRealtime = vi.fn();
    let resolveSubscribe!: (unsub: () => void) => void;

    const listBriefs = vi.fn().mockResolvedValue([row1]);
    const subscribeBriefs = vi.fn().mockImplementation(
      () =>
        new Promise<() => void>((resolve) => {
          resolveSubscribe = resolve;
        })
    );
    const onOrders = vi.fn();
    const onError = vi.fn();

    const stop = subscribeSupabaseOrderList({
      onOrders,
      onError,
      listBriefs,
      subscribeBriefs,
    });

    await vi.waitFor(() => {
      expect(subscribeBriefs).toHaveBeenCalledTimes(1);
    });

    stop();
    resolveSubscribe(unsubscribeRealtime);

    await vi.waitFor(() => {
      expect(unsubscribeRealtime).toHaveBeenCalledTimes(1);
    });
  });

  it('ignores client-readable brief_data fallback for private admin notes and payment reference', () => {
    const poisonedRow = makeBriefRow({
      admin_notes: null,
      private_payment_reference: 'PRIV-REF-99',
      brief_data: {
        internalAdminNotes: 'poisoned client note',
        admin_notes: 'poisoned snake note',
        paymentReference: 'POISONED-REF',
      },
    });

    const order = mapSupabaseBriefToOrder(poisonedRow);
    expect(order.internalAdminNotes).toBe('');
    expect(order.paymentReference).toBe('PRIV-REF-99');
  });

  it('forwards realtime channel errors via onError', async () => {
    const listBriefs = vi.fn().mockResolvedValue([makeBriefRow({ id: 'b1' })]);
    const subscribeBriefs = vi.fn().mockImplementation(async (_cb, onSubError) => {
      onSubError?.('Realtime subscription encountered an error.');
      return () => {};
    });
    const onOrders = vi.fn();
    const onError = vi.fn();

    subscribeSupabaseOrderList({
      onOrders,
      onError,
      listBriefs,
      subscribeBriefs,
    });

    await vi.waitFor(() => {
      expect(onError).toHaveBeenCalledWith('Realtime subscription encountered an error.');
    });
  });
});
