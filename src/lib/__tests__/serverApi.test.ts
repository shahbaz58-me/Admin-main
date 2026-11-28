import { describe, it, expect, afterEach } from 'vitest';
import type { Server } from 'http';
import { createApiApp, PRIMARY_ADMIN_EMAIL, type DecodedTokenClaims, type ServerFirestoreLike } from '../../../server.ts';

function createMockFirestore(initialDocs: Record<string, Record<string, Record<string, unknown>>> = {}) {
  const store: Record<string, Record<string, Record<string, unknown>>> = {
    orders: { ...(initialDocs.orders || {}) },
    briefs: { ...(initialDocs.briefs || {}) },
    notifications: { ...(initialDocs.notifications || {}) },
    admins: { ...(initialDocs.admins || {}) },
    adminInvites: { ...(initialDocs.adminInvites || {}) },
  };

  const firestore: ServerFirestoreLike = {
    collection(name: string) {
      if (!store[name]) store[name] = {};
      return {
        doc(id: string) {
          return {
            id,
            async get() {
              const docData = store[name][id];
              return {
                exists: Boolean(docData),
                id,
                data: () => (docData ? { ...docData } : undefined),
              };
            },
            async update(patch: Record<string, unknown>) {
              if (!store[name][id]) {
                throw new Error(`Document ${name}/${id} does not exist`);
              }
              store[name][id] = { ...store[name][id], ...patch };
            },
            async set(data: Record<string, unknown>, options?: { merge?: boolean }) {
              if (options?.merge && store[name][id]) {
                store[name][id] = { ...store[name][id], ...data };
              } else {
                store[name][id] = { ...data };
              }
            },
          };
        },
      };
    },
  };

  return { store, firestore };
}

async function startTestServer(
  mockDb: ServerFirestoreLike,
  tokens: Record<string, DecodedTokenClaims>
): Promise<{ server: Server; baseUrl: string }> {
  const app = createApiApp({
    adminDb: mockDb,
    verifyIdToken: async (token: string) => {
      const claims = tokens[token];
      if (!claims) throw new Error('Invalid token');
      return claims;
    },
    getSignedDownloadUrl: async (storagePath: string) =>
      `https://signed.example.com/${encodeURIComponent(storagePath)}?sig=mock`,
  });

  return await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Express Privileged Order API Authorization & Workflow', () => {
  const activeServers: Server[] = [];

  afterEach(async () => {
    await Promise.all(
      activeServers.splice(0).map(
        (srv) =>
          new Promise<void>((resolve) => {
            srv.close(() => resolve());
          })
      )
    );
  });

  const tokens: Record<string, DecodedTokenClaims> = {
    'admin-token': {
      uid: 'uid_admin',
      email: PRIMARY_ADMIN_EMAIL,
      email_verified: true,
    },
    'client-token': {
      uid: 'uid_client',
      email: 'client@example.com',
      email_verified: true,
    },
    'stranger-token': {
      uid: 'uid_stranger',
      email: 'stranger@example.com',
      email_verified: true,
    },
  };

  it('rejects unauthenticated and non-admin callers on admin endpoints', async () => {
    const { firestore } = createMockFirestore({
      orders: {
        ord_1: {
          orderNumber: 'PRA-101',
          clientEmail: 'client@example.com',
          status: 'Under Review',
          paymentStatus: 'Unquoted',
        },
      },
    });
    const { server, baseUrl } = await startTestServer(firestore, tokens);
    activeServers.push(server);

    const noAuth = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, { method: 'POST' });
    expect(noAuth.status).toBe(401);

    const clientAttempt = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'FAKE' }),
    });
    expect(clientAttempt.status).toBe(403);
  });

  it('executes full quote-update (optional link) -> verify-payment -> deliver -> locked/unlocked download gate', async () => {
    const { store, firestore } = createMockFirestore({
      orders: {
        ord_1: {
          orderNumber: 'PRA-101',
          clientName: 'Client Co',
          clientEmail: 'client@example.com',
          designName: 'Front Crest',
          status: 'Under Review',
          paymentStatus: 'Unquoted',
          quoteAmount: 0,
          currency: 'USD',
          deliverables: [
            {
              id: 'deliv_final_1',
              name: 'front_crest_final.ai',
              url: 'https://storage.googleapis.com/round-benefit-5zp2g.firebasestorage.app/orders/ord_1/deliverables/front_crest_final.ai',
              storagePath: 'orders/ord_1/deliverables/front_crest_final.ai',
              version: 1,
              fileType: 'Vector AI',
              fileSize: '3.1 MB',
              uploadedAt: '2026-05-01T10:00:00.000Z',
            },
          ],
          activityHistory: [],
        },
      },
    });

    const { server, baseUrl } = await startTestServer(firestore, tokens);
    activeServers.push(server);

    // Step 3-4: Quote update with optional empty external payment link
    const quoteResp = await fetch(`${baseUrl}/api/orders/ord_1/quote-update`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: 85,
        currency: 'USD',
        paymentLink: '',
        deliveryTime: '24 Hours',
        numberOfRevisions: 2,
      }),
    });
    expect(quoteResp.status).toBe(200);
    expect(store.orders.ord_1.status).toBe('Payment Pending');
    expect(store.orders.ord_1.paymentStatus).toBe('Pending Payment');
    expect(store.orders.ord_1.quoteAmount).toBe(85);
    expect((store.orders.ord_1.clientNotification as Record<string, unknown>).type).toBe('payment_pending');

    // Guardrail check: cannot skip directly to In Progress without verifying payment
    store.orders.ord_1.paymentStatus = 'Pending Payment';
    const invalidStatus = await fetch(`${baseUrl}/api/orders/ord_1/status`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'In Progress' }),
    });
    expect(invalidStatus.status).toBe(400);

    // Step 5-6: Manual payment verification moves order to Paid + In Progress
    const verifyResp = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'INV-2026-88' }),
    });
    expect(verifyResp.status).toBe(200);
    expect(store.orders.ord_1.paymentStatus).toBe('Paid');
    expect(store.orders.ord_1.status).toBe('In Progress');
    expect(store.orders.ord_1.paymentVerifiedBy).toBe(PRIMARY_ADMIN_EMAIL);

    // Step 7: Mark Delivered with watermarked proof
    const deliverResp = await fetch(`${baseUrl}/api/orders/ord_1/deliver`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        watermarkedProofUrl: 'https://storage.googleapis.com/round-benefit-5zp2g.firebasestorage.app/orders/ord_1/proofs/watermarked.png',
        finalPrintReadyUrls: [
          'https://storage.googleapis.com/round-benefit-5zp2g.firebasestorage.app/orders/ord_1/deliverables/front_crest_final.ai',
        ],
        setReadyForReview: true,
      }),
    });
    expect(deliverResp.status).toBe(200);
    expect(store.orders.ord_1.status).toBe('Delivered');
    expect((store.orders.ord_1.clientNotification as Record<string, unknown>).type).toBe('order_delivered');

    // Step 8: Client download must remain strictly locked before acceptance
    const lockedDownload = await fetch(
      `${baseUrl}/api/orders/ord_1/deliverables/deliv_final_1/download`,
      {
        headers: { Authorization: 'Bearer client-token' },
      }
    );
    expect(lockedDownload.status).toBe(403);

    // Unauthorized stranger is also forbidden even after acceptance
    store.orders.ord_1.status = 'Completed';
    store.orders.ord_1.acceptedAt = '2026-05-02T15:00:00.000Z';

    const strangerDownload = await fetch(
      `${baseUrl}/api/orders/ord_1/deliverables/deliv_final_1/download`,
      {
        headers: { Authorization: 'Bearer stranger-token' },
      }
    );
    expect(strangerDownload.status).toBe(403);

    // Step 11-12: Owning client gets signed download URL once Completed + Paid
    const unlockedDownload = await fetch(
      `${baseUrl}/api/orders/ord_1/deliverables/deliv_final_1/download`,
      {
        headers: { Authorization: 'Bearer client-token' },
      }
    );
    expect(unlockedDownload.status).toBe(200);
    const downloadBody = (await unlockedDownload.json()) as {
      accessMethod: string;
      downloadUrl: string;
    };
    expect(downloadBody.accessMethod).toBe('signed_url');
    expect(downloadBody.downloadUrl).toContain('signed.example.com');
  });

  it('executes canonical /briefs single-database workflow directly with aliased /api/briefs routes', async () => {
    const { store, firestore } = createMockFirestore({
      briefs: {
        brief_shared_1: {
          briefNumber: 'PRA-8001',
          clientName: 'Client Apparel Co',
          clientEmail: 'client@example.com',
          designName: 'Shared Vector Logo',
          status: 'Under Review',
          paymentStatus: 'Unquoted',
          quoteAmount: 0,
          currency: 'USD',
          deliverables: [
            {
              id: 'deliv_shared_1',
              name: 'shared_logo_final.pdf',
              storagePath: 'briefs/brief_shared_1/deliverables/shared_logo_final.pdf',
              version: 1,
              fileType: 'Vector PDF',
              fileSize: '2.5 MB',
              uploadedAt: '2026-05-01T12:00:00.000Z',
            },
          ],
          activityHistory: [],
        },
      },
    });

    const { server, baseUrl } = await startTestServer(firestore, tokens);
    activeServers.push(server);

    // 1. Check sync status reports single_database_shared_canonical
    const syncStatusResp = await fetch(`${baseUrl}/api/sync/status`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(syncStatusResp.status).toBe(200);
    const syncStatusBody = (await syncStatusResp.json()) as { architecture: string; databaseId: string };
    expect(syncStatusBody.architecture).toBe('single_database_shared_canonical');
    expect(syncStatusBody.databaseId).toBe('ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26');

    // 2. Admin quote update via /api/briefs/:orderId/quote-update
    const quoteResp = await fetch(`${baseUrl}/api/briefs/brief_shared_1/quote-update`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: 110,
        currency: 'USD',
        paymentLink: 'https://pay.example.com/inv_8001',
        deliveryTime: 'Same Day (4-6h)',
        numberOfRevisions: 3,
        reviewNotes: 'Reviewed brief, ready for payment.',
      }),
    });
    expect(quoteResp.status).toBe(200);
    expect(store.briefs.brief_shared_1.status).toBe('Payment Pending');
    expect(store.briefs.brief_shared_1.paymentStatus).toBe('Pending Payment');
    expect(store.briefs.brief_shared_1.quoteAmount).toBe(110);
    expect(store.briefs.brief_shared_1.amount).toBe(110);
    expect(store.briefs.brief_shared_1.paymentUrl).toBe('https://pay.example.com/inv_8001');

    // 3. Admin payment verification via /api/briefs/:orderId/verify-payment
    const verifyResp = await fetch(`${baseUrl}/api/briefs/brief_shared_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'CONF-8001' }),
    });
    expect(verifyResp.status).toBe(200);
    expect(store.briefs.brief_shared_1.paymentStatus).toBe('Paid');
    expect(store.briefs.brief_shared_1.status).toBe('In Progress');

    // 4. Admin deliver via /api/briefs/:orderId/deliver
    const deliverResp = await fetch(`${baseUrl}/api/briefs/brief_shared_1/deliver`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        watermarkedProofUrl: 'https://storage.googleapis.com/round-benefit-5zp2g.firebasestorage.app/briefs/brief_shared_1/proofs/proof_wm.png',
        finalPrintReadyUrls: [
          'https://storage.googleapis.com/round-benefit-5zp2g.firebasestorage.app/briefs/brief_shared_1/deliverables/shared_logo_final.pdf',
        ],
        setReadyForReview: true,
      }),
    });
    expect(deliverResp.status).toBe(200);
    expect(store.briefs.brief_shared_1.status).toBe('Delivered');

    // 5. Download locked before client acceptance
    const downloadLocked = await fetch(
      `${baseUrl}/api/briefs/brief_shared_1/deliverables/deliv_shared_1/download`,
      { headers: { Authorization: 'Bearer client-token' } }
    );
    expect(downloadLocked.status).toBe(403);

    // 6. Client accepts delivery -> download unlocks with signed URL
    store.briefs.brief_shared_1.status = 'Completed';
    store.briefs.brief_shared_1.acceptedAt = new Date().toISOString();

    const downloadUnlocked = await fetch(
      `${baseUrl}/api/briefs/brief_shared_1/deliverables/deliv_shared_1/download`,
      { headers: { Authorization: 'Bearer client-token' } }
    );
    expect(downloadUnlocked.status).toBe(200);
    const body = (await downloadUnlocked.json()) as { accessMethod: string; downloadUrl: string };
    expect(body.accessMethod).toBe('signed_url');
    expect(body.downloadUrl).toContain('signed.example.com');
  });
});
