import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../supabase.types';
import { canDeleteBriefOrder } from '../validation';
import { deleteBriefAndStorageCompletely } from '../briefDeletion';

function createFakeSupabaseDeleteClient(options: {
  briefRow: Record<string, unknown> | null;
  deliverables?: Array<Record<string, unknown>>;
  paymentProofs?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
  listedByBucketAndPrefix?: Record<string, Array<{ name: string; id: string | null }>>;
}) {
  const deletedTables: Array<{ table: string; column: string; value: string }> = [];
  const removedStorage: Array<{ bucket: string; paths: string[] }> = [];
  let briefStillExists = Boolean(options.briefRow);

  const client = {
    from(table: string) {
      return {
        select() {
          return {
            eq(_col: string, _val: string) {
              if (table === 'briefs') {
                return {
                  maybeSingle: async () => ({
                    data: briefStillExists ? options.briefRow : null,
                    error: null,
                  }),
                };
              }
              if (table === 'deliverables') {
                return Promise.resolve({ data: options.deliverables ?? [], error: null });
              }
              if (table === 'payment_proofs') {
                return Promise.resolve({ data: options.paymentProofs ?? [], error: null });
              }
              if (table === 'messages') {
                return Promise.resolve({ data: options.messages ?? [], error: null });
              }
              return Promise.resolve({ data: [], error: null });
            },
          };
        },
        delete() {
          return {
            eq(col: string, val: string) {
              deletedTables.push({ table, column: col, value: val });
              if (table === 'briefs') {
                const existed = briefStillExists;
                briefStillExists = false;
                return {
                  select: async () => ({
                    data: existed ? [{ id: val }] : [],
                    error: null,
                  }),
                };
              }
              return Promise.resolve({ data: null, error: null });
            },
          };
        },
      };
    },
    storage: {
      from(bucket: string) {
        return {
          list: async (prefix: string) => {
            const key = `${bucket}::${prefix}`;
            return {
              data: options.listedByBucketAndPrefix?.[key] ?? [],
              error: null,
            };
          },
          remove: async (paths: string[]) => {
            removedStorage.push({ bucket, paths });
            return {
              data: paths.map((p) => ({ name: p })),
              error: null,
            };
          },
        };
      },
    },
  };

  return {
    client: client as unknown as SupabaseClient<Database>,
    deletedTables,
    removedStorage,
    isBriefStillPresent: () => briefStillExists,
  };
}

describe('canDeleteBriefOrder eligibility rules', () => {
  it('allows deleting Completed tasks regardless of payment status', () => {
    expect(
      canDeleteBriefOrder({
        status: 'Completed',
        paymentStatus: 'Paid',
        paymentVerifiedAt: '2026-12-01T10:00:00Z',
      })
    ).toEqual({ allowed: true, reason: 'completed' });

    expect(
      canDeleteBriefOrder({
        status: 'Order Completed',
        paymentStatus: 'Waived',
        paymentVerifiedAt: null,
      })
    ).toEqual({ allowed: true, reason: 'completed' });
  });

  it('allows deleting briefs whose payment is not verified', () => {
    expect(
      canDeleteBriefOrder({
        status: 'Under Review',
        paymentStatus: 'Unquoted',
        paymentVerifiedAt: null,
      })
    ).toEqual({ allowed: true, reason: 'payment_unverified' });

    expect(
      canDeleteBriefOrder({
        status: 'Payment Pending',
        paymentStatus: 'Pending Payment',
        paymentVerifiedAt: null,
      })
    ).toEqual({ allowed: true, reason: 'payment_unverified' });

    expect(
      canDeleteBriefOrder({
        status: 'Payment Pending',
        paymentStatus: 'Quote Sent',
        paymentVerifiedAt: undefined,
      })
    ).toEqual({ allowed: true, reason: 'payment_unverified' });
  });

  it('rejects deleting active uncompleted orders with verified or waived payment', () => {
    expect(
      canDeleteBriefOrder({
        status: 'In Progress',
        paymentStatus: 'Paid',
        paymentVerifiedAt: '2026-12-01T10:00:00Z',
      }).allowed
    ).toBe(false);

    expect(
      canDeleteBriefOrder({
        status: 'Delivered',
        paymentStatus: 'Waived',
        paymentVerifiedAt: null,
      }).allowed
    ).toBe(false);

    expect(
      canDeleteBriefOrder({
        status: 'In Revision',
        paymentStatus: 'Pending Payment',
        paymentVerifiedAt: '2026-12-01T10:00:00Z',
      }).allowed
    ).toBe(false);
  });
});

describe('deleteBriefAndStorageCompletely backend cleanup', () => {
  it('removes all storage files across buckets, all child DB tables, and parent brief for Completed task', async () => {
    const fake = createFakeSupabaseDeleteClient({
      briefRow: {
        id: 'brief_123',
        status: 'Order Completed',
        payment_status: 'verified',
        payment_verified_at: '2026-12-01T10:00:00Z',
        brief_data: {
          referenceFiles: [
            {
              name: 'logo.png',
              storagePath: 'client_uid/brief_123/logo.png',
              bucket: 'brief-references',
            },
          ],
          watermarkedProofStoragePath: 'briefs/brief_123/proofs/proof.png',
        },
      },
      deliverables: [
        { storage_path: 'briefs/brief_123/deliverables/final.pdf', name: 'final.pdf' },
      ],
      paymentProofs: [
        { storage_path: 'client_uid/brief_123/receipt.jpg' },
      ],
      messages: [
        {
          attachments: [
            { storagePath: 'briefs/brief_123/attachments/extra.png', bucket: 'brief-references' },
          ],
        },
      ],
      listedByBucketAndPrefix: {
        'deliverables::briefs/brief_123/deliverables': [
          { name: 'orphan.ai', id: 'obj_1' },
        ],
      },
    });

    const result = await deleteBriefAndStorageCompletely(fake.client, 'brief_123');
    expect(result.orderId).toBe('brief_123');
    expect(result.reason).toBe('completed');
    expect(result.deletedFilesCount).toBe(6);
    expect(fake.isBriefStillPresent()).toBe(false);

    const removedByBucket = Object.fromEntries(
      fake.removedStorage.map((entry) => [entry.bucket, entry.paths])
    );
    expect(removedByBucket['brief-references']).toContain('client_uid/brief_123/logo.png');
    expect(removedByBucket['brief-references']).toContain('briefs/brief_123/attachments/extra.png');
    expect(removedByBucket['deliverables']).toContain('briefs/brief_123/proofs/proof.png');
    expect(removedByBucket['deliverables']).toContain('briefs/brief_123/deliverables/final.pdf');
    expect(removedByBucket['deliverables']).toContain('briefs/brief_123/deliverables/orphan.ai');
    expect(removedByBucket['payment-proofs']).toContain('client_uid/brief_123/receipt.jpg');

    const deletedTableNames = fake.deletedTables.map((d) => d.table);
    expect(deletedTableNames).toEqual([
      'notifications',
      'messages',
      'brief_admin_private',
      'deliverables',
      'payment_proofs',
      'order_events',
      'briefs',
    ]);
  });

  it('allows deleting payment-unverified briefs and rejects active paid orders before touching storage or DB', async () => {
    const unverifiedFake = createFakeSupabaseDeleteClient({
      briefRow: {
        id: 'brief_unpaid',
        status: 'Payment Pending',
        payment_status: 'pending',
        payment_verified_at: null,
        brief_data: {
          referenceFiles: [
            { name: 'sketch.png', storagePath: 'client_uid/sketch.png', bucket: 'brief-references' },
          ],
        },
      },
    });

    const ok = await deleteBriefAndStorageCompletely(unverifiedFake.client, 'brief_unpaid');
    expect(ok.reason).toBe('payment_unverified');
    expect(ok.deletedFilesCount).toBe(1);
    expect(unverifiedFake.isBriefStillPresent()).toBe(false);

    const activePaidFake = createFakeSupabaseDeleteClient({
      briefRow: {
        id: 'brief_active',
        status: 'Order In Progress',
        payment_status: 'verified',
        payment_verified_at: '2026-12-01T10:00:00Z',
        brief_data: {},
      },
    });

    await expect(
      deleteBriefAndStorageCompletely(activePaidFake.client, 'brief_active')
    ).rejects.toMatchObject({ status: 409 });
    expect(activePaidFake.deletedTables).toHaveLength(0);
    expect(activePaidFake.removedStorage).toHaveLength(0);
    expect(activePaidFake.isBriefStillPresent()).toBe(true);
  });
});
