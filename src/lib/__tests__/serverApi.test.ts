import { describe, it, expect, afterEach } from 'vitest';
import type { Server } from 'http';
import {
  createApiApp,
  PRIMARY_ADMIN_EMAIL,
  SUPABASE_PROJECT_ID,
  type DecodedTokenClaims,
  type ServerBriefRecord,
  type ServerDataAdapter,
} from '../../../server.ts';

function createMockSupabaseAdapter(initialBriefs: Record<string, Partial<ServerBriefRecord>> = {}) {
  const briefsStore: Record<string, ServerBriefRecord> = {};
  for (const [id, partial] of Object.entries(initialBriefs)) {
    briefsStore[id] = {
      id,
      orderNumber: partial.orderNumber || id,
      clientId: partial.clientId || '',
      clientName: partial.clientName || 'Client',
      clientEmail: (partial.clientEmail || 'client@example.com').toLowerCase(),
      designName: partial.designName || 'Artwork Brief',
      status: partial.status || 'Under Review',
      paymentStatus: partial.paymentStatus || 'Unquoted',
      quoteAmount: partial.quoteAmount ?? 0,
      currency: partial.currency || 'USD',
      deliveryTime: partial.deliveryTime || '',
      numberOfRevisions: partial.numberOfRevisions ?? null,
      paymentLink: partial.paymentLink || '',
      paymentInstructions: partial.paymentInstructions || '',
      acceptedAt: partial.acceptedAt ?? null,
      revisionNote: partial.revisionNote || '',
      revisionsUsed: partial.revisionsUsed ?? 0,
      adminNotes: partial.adminNotes || '',
      paymentVerifiedAt: partial.paymentVerifiedAt ?? null,
      paymentVerifiedBy: partial.paymentVerifiedBy ?? null,
      briefData: partial.briefData ? { ...partial.briefData } : {},
    };
  }

  const notificationsStore: Array<Record<string, unknown>> = [];

  const adapter: ServerDataAdapter = {
    async isAdminUser() {
      return false;
    },
    async getBriefById(orderId: string) {
      const found = briefsStore[orderId];
      if (!found) return null;
      return {
        ...found,
        briefData: { ...found.briefData },
      };
    },
    async updateBrief(orderId: string, patch) {
      const existing = briefsStore[orderId];
      if (!existing) throw new Error(`Brief ${orderId} not found`);

      const nextBriefData = { ...existing.briefData, ...(patch.briefDataPatch || {}) };
      if (patch.briefDataDeleteKeys) {
        for (const key of patch.briefDataDeleteKeys) {
          delete nextBriefData[key];
        }
      }

      const cols = patch.columns || {};
      briefsStore[orderId] = {
        ...existing,
        ...(cols.status !== undefined ? { status: cols.status as ServerBriefRecord['status'] } : {}),
        ...(cols.payment_status !== undefined
          ? { paymentStatus: cols.payment_status as ServerBriefRecord['paymentStatus'] }
          : {}),
        ...(cols.quote_amount !== undefined ? { quoteAmount: Number(cols.quote_amount) } : {}),
        ...(cols.currency !== undefined
          ? { currency: cols.currency as ServerBriefRecord['currency'] }
          : {}),
        ...(cols.delivery_time !== undefined
          ? { deliveryTime: String(cols.delivery_time || '') }
          : {}),
        ...(cols.number_of_revisions !== undefined
          ? {
              numberOfRevisions:
                typeof cols.number_of_revisions === 'number' ? cols.number_of_revisions : null,
            }
          : {}),
        ...(cols.payment_link !== undefined
          ? { paymentLink: String(cols.payment_link || '') }
          : {}),
        ...(cols.payment_verified_at !== undefined
          ? { paymentVerifiedAt: (cols.payment_verified_at as string | null) ?? null }
          : {}),
        ...(cols.payment_verified_by !== undefined
          ? { paymentVerifiedBy: (cols.payment_verified_by as string | null) ?? null }
          : {}),
        ...(cols.accepted_at !== undefined
          ? { acceptedAt: (cols.accepted_at as string | null) ?? null }
          : {}),
        ...(cols.revision_note !== undefined
          ? { revisionNote: String(cols.revision_note || '') }
          : {}),
        ...(cols.revisions_used !== undefined
          ? { revisionsUsed: Number(cols.revisions_used || 0) }
          : {}),
        ...(cols.admin_notes !== undefined
          ? { adminNotes: String(cols.admin_notes || '') }
          : {}),
        briefData: nextBriefData,
      };
    },
    async createNotification(input) {
      notificationsStore.push({ ...input });
    },
  };

  return { briefsStore, notificationsStore, adapter };
}

async function startTestServer(
  adapter: ServerDataAdapter,
  tokens: Record<string, DecodedTokenClaims>
): Promise<{ server: Server; baseUrl: string }> {
  const app = createApiApp({
    dataAdapter: adapter,
    verifyAccessToken: async (token: string) => {
      const claims = tokens[token];
      if (!claims) throw new Error('Invalid token');
      return claims;
    },
    getSignedDownloadUrl: async (storagePath: string) =>
      `https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/${encodeURIComponent(
        storagePath
      )}?token=mock`,
  });

  return await new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Express Privileged Order API Authorization & Workflow (Supabase)', () => {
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
    const { adapter } = createMockSupabaseAdapter({
      ord_1: {
        orderNumber: 'PRA-101',
        clientEmail: 'client@example.com',
        status: 'Under Review',
        paymentStatus: 'Unquoted',
      },
    });
    const { server, baseUrl } = await startTestServer(adapter, tokens);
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

  it('executes full quote-update -> verify-payment -> deliver -> locked/unlocked download gate', async () => {
    const { briefsStore, adapter } = createMockSupabaseAdapter({
      ord_1: {
        orderNumber: 'PRA-101',
        clientName: 'Client Co',
        clientEmail: 'client@example.com',
        designName: 'Front Crest',
        status: 'Under Review',
        paymentStatus: 'Unquoted',
        quoteAmount: 0,
        currency: 'USD',
        briefData: {
          deliverables: [
            {
              id: 'deliv_final_1',
              name: 'front_crest_final.ai',
              url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/ord_1/deliverables/front_crest_final.ai',
              storagePath: 'briefs/ord_1/deliverables/front_crest_final.ai',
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

    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    // 1. Check sync status reports supabase_canonical
    const syncStatusResp = await fetch(`${baseUrl}/api/sync/status`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(syncStatusResp.status).toBe(200);
    const syncStatusBody = (await syncStatusResp.json()) as {
      architecture: string;
      projectId: string;
      canonicalTable: string;
    };
    expect(syncStatusBody.architecture).toBe('supabase_canonical');
    expect(syncStatusBody.projectId).toBe(SUPABASE_PROJECT_ID);
    expect(syncStatusBody.canonicalTable).toBe('briefs');

    // 2. Quote update with optional empty external payment link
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
    expect(briefsStore.ord_1.status).toBe('Payment Pending');
    expect(briefsStore.ord_1.paymentStatus).toBe('Pending Payment');
    expect(briefsStore.ord_1.quoteAmount).toBe(85);
    expect((briefsStore.ord_1.briefData.clientNotification as Record<string, unknown>).type).toBe(
      'payment_pending'
    );

    // Guardrail check: cannot skip directly to In Progress without verifying payment
    const invalidStatus = await fetch(`${baseUrl}/api/orders/ord_1/status`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'In Progress' }),
    });
    expect(invalidStatus.status).toBe(400);

    // 3. Manual payment verification moves brief to Paid + In Progress
    const verifyResp = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'INV-2026-88' }),
    });
    expect(verifyResp.status).toBe(200);
    expect(briefsStore.ord_1.paymentStatus).toBe('Paid');
    expect(briefsStore.ord_1.status).toBe('In Progress');
    expect(briefsStore.ord_1.paymentVerifiedBy).toBe(PRIMARY_ADMIN_EMAIL);

    // 4. Mark Delivered with watermarked proof
    const deliverResp = await fetch(`${baseUrl}/api/orders/ord_1/deliver`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        watermarkedProofUrl:
          'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/ord_1/proofs/watermarked.png',
        finalPrintReadyUrls: [
          'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/ord_1/deliverables/front_crest_final.ai',
        ],
        setReadyForReview: true,
      }),
    });
    expect(deliverResp.status).toBe(200);
    expect(briefsStore.ord_1.status).toBe('Delivered');
    expect((briefsStore.ord_1.briefData.clientNotification as Record<string, unknown>).type).toBe(
      'order_delivered'
    );

    // 5. Client download must remain strictly locked before acceptance
    const lockedDownload = await fetch(
      `${baseUrl}/api/orders/ord_1/deliverables/deliv_final_1/download`,
      {
        headers: { Authorization: 'Bearer client-token' },
      }
    );
    expect(lockedDownload.status).toBe(403);

    // 6. Unauthorized stranger cannot accept delivery; owning client CAN via /api/briefs/:orderId/accept
    const strangerAccept = await fetch(`${baseUrl}/api/briefs/ord_1/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer stranger-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Unauthorized' }),
    });
    expect(strangerAccept.status).toBe(403);

    const clientAccept = await fetch(`${baseUrl}/api/briefs/ord_1/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Approved for press!' }),
    });
    expect(clientAccept.status).toBe(200);
    expect(briefsStore.ord_1.status).toBe('Completed');
    expect(briefsStore.ord_1.briefData.downloadUnlocked).toBe(true);

    // Stranger is still forbidden after completion
    const strangerDownload = await fetch(
      `${baseUrl}/api/orders/ord_1/deliverables/deliv_final_1/download`,
      {
        headers: { Authorization: 'Bearer stranger-token' },
      }
    );
    expect(strangerDownload.status).toBe(403);

    // Duplicate acceptance is rejected (409)
    const duplicateAccept = await fetch(`${baseUrl}/api/briefs/ord_1/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(duplicateAccept.status).toBe(409);

    // 7. Owning client gets signed download URL from Supabase Storage once Completed + Paid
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
    expect(downloadBody.downloadUrl).toContain('gjafmjbsnkkoofxhybky.supabase.co');
  });

  it('validates and authorizes client revision requests and admin revision resubmission', async () => {
    const { briefsStore, adapter } = createMockSupabaseAdapter({
      brief_rev_1: {
        orderNumber: 'PRA-9001',
        clientName: 'Rev Client',
        clientEmail: 'client@example.com',
        designName: 'Sleeve Crest',
        status: 'Delivered',
        paymentStatus: 'Paid',
        numberOfRevisions: 1,
        briefData: {
          revisionHistory: [],
          watermarkedProofUrl:
            'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief_rev_1/proofs/v1.png',
          deliverables: [
            {
              id: 'deliv_rev_1',
              name: 'sleeve_crest.ai',
              url: 'https://gjafmjbsnkkoofxhybky.supabase.co/storage/v1/object/sign/deliverables/briefs/brief_rev_1/deliverables/sleeve_crest.ai',
              storagePath: 'briefs/brief_rev_1/deliverables/sleeve_crest.ai',
              version: 1,
              fileType: 'Vector AI',
              fileSize: '2.0 MB',
              uploadedAt: '2026-05-01T10:00:00.000Z',
            },
          ],
          activityHistory: [],
        },
      },
    });

    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    // Stranger cannot request revision
    const strangerRev = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer stranger-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Change sleeve ink to white.' }),
    });
    expect(strangerRev.status).toBe(403);

    // Too-short feedback fails validation
    const shortRev = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'no' }),
    });
    expect(shortRev.status).toBe(400);

    // Valid client revision request succeeds
    const okRev = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Please change sleeve ink to Pantone Warm Red.' }),
    });
    expect(okRev.status).toBe(200);
    expect(briefsStore.brief_rev_1.status).toBe('In Revision');
    expect((briefsStore.brief_rev_1.briefData.revisionHistory as unknown[]).length).toBe(1);

    // Admin resubmits revision -> Delivered, open revision resolved
    const resubmitResp = await fetch(`${baseUrl}/api/briefs/brief_rev_1/deliver`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        setReadyForReview: true,
        resolutionNotes: 'Updated sleeve ink to Pantone Warm Red.',
      }),
    });
    expect(resubmitResp.status).toBe(200);
    expect(briefsStore.brief_rev_1.status).toBe('Delivered');
    const revs = briefsStore.brief_rev_1.briefData.revisionHistory as Array<Record<string, unknown>>;
    expect(revs[0].status).toBe('resolved');

    // Second revision request is rejected because 1 allowed revision was exhausted
    const exhaustedRev = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Actually make it navy blue instead.' }),
    });
    expect(exhaustedRev.status).toBe(400);
  });

  it('always returns JSON instead of HTML for unmatched /api routes and malformed JSON bodies', async () => {
    const { adapter } = createMockSupabaseAdapter();
    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    const notFoundResp = await fetch(`${baseUrl}/api/orders/does-not-exist/unknown-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(notFoundResp.status).toBe(404);
    expect(notFoundResp.headers.get('content-type')).toContain('application/json');
    const notFoundJson = (await notFoundResp.json()) as { success: boolean; error: string };
    expect(notFoundJson.success).toBe(false);
    expect(notFoundJson.error).toContain('API endpoint not found');

    const badJsonResp = await fetch(`${baseUrl}/api/orders/ord_1/quote-update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    expect(badJsonResp.status).toBe(400);
    expect(badJsonResp.headers.get('content-type')).toContain('application/json');
    const badJsonBody = (await badJsonResp.json()) as { success: boolean; error: string };
    expect(badJsonBody.success).toBe(false);
  });
});
