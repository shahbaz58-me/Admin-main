import { describe, it, expect, afterEach } from 'vitest';
import type { Server } from 'http';
import {
  createApiApp,
  SUPABASE_PROJECT_ID,
  type DecodedTokenClaims,
  type ServerBriefRecord,
  type ServerDataAdapter,
} from '../../../server.ts';

function createMockSupabaseAdapter(
  initialBriefs: Record<string, Partial<ServerBriefRecord>> = {},
  activeAdmins: Array<{ uid: string; email: string }> = [
    { uid: 'uid_admin', email: 'admin@pressreadyart.com' },
  ]
) {
  const briefsStore: Record<string, ServerBriefRecord> = {};
  const privateStore: Record<
    string,
    {
      internalAdminNotes?: string | null;
      paymentReference?: string | null;
      updatedBy?: string | null;
    }
  > = {};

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
    async isAdminUser(uid: string, email: string) {
      const normalized = email.trim().toLowerCase();
      return activeAdmins.some(
        (admin) => admin.uid === uid && admin.email.trim().toLowerCase() === normalized
      );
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
      for (const sensitive of [
        'internalAdminNotes',
        'admin_notes',
        'paymentReference',
        'payment_reference',
      ]) {
        delete nextBriefData[sensitive];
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
        ...(cols.payment_instructions !== undefined
          ? { paymentInstructions: String(cols.payment_instructions || '') }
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
        briefData: nextBriefData,
      };
    },
    async upsertAdminPrivateData(orderId: string, data) {
      privateStore[orderId] = {
        ...(privateStore[orderId] || {}),
        ...data,
      };
    },
    async createNotification(input) {
      notificationsStore.push({ ...input });
    },
    async deleteBriefCompletely(orderId: string) {
      if (!briefsStore[orderId]) {
        throw Object.assign(new Error(`Order ${orderId} not found.`), { status: 404 });
      }
      delete briefsStore[orderId];
      delete privateStore[orderId];
      for (let i = notificationsStore.length - 1; i >= 0; i--) {
        if (notificationsStore[i].briefId === orderId) {
          notificationsStore.splice(i, 1);
        }
      }
      return { deletedFilesCount: 2 };
    },
  };

  return { briefsStore, privateStore, notificationsStore, adapter };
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
      email: 'admin@pressreadyart.com',
      email_verified: true,
    },
    'revoked-admin-token': {
      uid: 'uid_revoked_admin',
      email: 'revoked@pressreadyart.com',
      email_verified: true,
    },
    'unverified-admin-token': {
      uid: 'uid_admin',
      email: 'admin@pressreadyart.com',
      email_verified: false,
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

  it('rejects unauthenticated, unverified-email, revoked admin, and non-admin callers on admin endpoints', async () => {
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
    expect(noAuth.headers.get('x-content-type-options')).toBe('nosniff');
    expect(noAuth.headers.get('x-frame-options')).toBe('DENY');

    const unverifiedAdmin = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer unverified-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paymentReference: 'FAKE' }),
    });
    expect(unverifiedAdmin.status).toBe(403);

    const revokedAdmin = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer revoked-admin-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ paymentReference: 'FAKE' }),
    });
    expect(revokedAdmin.status).toBe(403);

    const clientAttempt = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'FAKE' }),
    });
    expect(clientAttempt.status).toBe(403);

    const disallowedOrigin = await fetch(`${baseUrl}/api/sync/status`, {
      headers: {
        Authorization: 'Bearer admin-token',
        Origin: 'https://evil.example.net',
      },
    });
    expect(disallowedOrigin.status).toBe(403);
  });

  it('executes quote-update -> verify-payment with isolated private payment reference and blocks downgrades', async () => {
    const { briefsStore, privateStore, notificationsStore, adapter } = createMockSupabaseAdapter({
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
          internalAdminNotes: 'leaked legacy note',
          paymentReference: 'LEAKED-REF',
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
        paymentInstructions: 'Send wire ref via portal',
        deliveryTime: '24 Hours',
        numberOfRevisions: 2,
      }),
    });
    expect(quoteResp.status).toBe(200);
    expect(briefsStore.ord_1.status).toBe('Payment Pending');
    expect(briefsStore.ord_1.paymentStatus).toBe('pending');
    expect(briefsStore.ord_1.quoteAmount).toBe(85);
    expect(briefsStore.ord_1.paymentInstructions).toBe('Send wire ref via portal');
    expect((briefsStore.ord_1.briefData.clientNotification as Record<string, unknown>).type).toBe(
      'payment_pending'
    );
    expect(briefsStore.ord_1.briefData.internalAdminNotes).toBeUndefined();
    expect(briefsStore.ord_1.briefData.paymentReference).toBeUndefined();

    // 3. Manual payment verification moves brief to verified + Order In Progress
    //    and isolates paymentReference in brief_admin_private (not brief_data or client activityHistory)
    const verifyResp = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'INV-2026-88' }),
    });
    expect(verifyResp.status).toBe(200);
    expect(briefsStore.ord_1.paymentStatus).toBe('verified');
    expect(briefsStore.ord_1.status).toBe('Order In Progress');
    expect(briefsStore.ord_1.paymentVerifiedBy).toBe('uid_admin');
    expect(privateStore.ord_1?.paymentReference).toBe('INV-2026-88');
    expect(briefsStore.ord_1.briefData.paymentReference).toBeUndefined();
    expect(JSON.stringify(briefsStore.ord_1.briefData.activityHistory)).not.toContain('INV-2026-88');

    // 4. Duplicate payment verification is rejected (400)
    const duplicateVerify = await fetch(`${baseUrl}/api/orders/ord_1/verify-payment`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ paymentReference: 'INV-2026-89' }),
    });
    expect(duplicateVerify.status).toBe(400);

    // 5. Quote-update downgrade to Payment Pending is rejected after payment is verified/in progress
    const downgradeQuote = await fetch(`${baseUrl}/api/orders/ord_1/quote-update`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: 50,
        currency: 'USD',
        paymentLink: '',
      }),
    });
    expect(downgradeQuote.status).toBe(400);
    // Zero admin self-notifications created on server quote/verify actions
    expect(notificationsStore).toHaveLength(0);
  });

  it('keeps legacy mutation/download endpoints disabled (410) while enforcing caller authorization', async () => {
    const { adapter } = createMockSupabaseAdapter({
      brief_rev_1: {
        orderNumber: 'PRA-9001',
        clientId: 'uid_client',
        clientName: 'Rev Client',
        clientEmail: 'client@example.com',
        designName: 'Sleeve Crest',
        status: 'Delivered',
        paymentStatus: 'Paid',
        numberOfRevisions: 1,
      },
    });

    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    const statusDisabled = await fetch(`${baseUrl}/api/orders/brief_rev_1/status`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'In Progress' }),
    });
    expect(statusDisabled.status).toBe(410);

    const deliverDisabled = await fetch(`${baseUrl}/api/orders/brief_rev_1/deliver`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(deliverDisabled.status).toBe(410);

    const acceptDisabled = await fetch(`${baseUrl}/api/briefs/brief_rev_1/accept`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(acceptDisabled.status).toBe(410);

    const strangerRev = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer stranger-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Change sleeve ink to white.' }),
    });
    expect(strangerRev.status).toBe(403);

    const ownerRevDisabled = await fetch(`${baseUrl}/api/briefs/brief_rev_1/request-revision`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token', 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback: 'Please change sleeve ink.' }),
    });
    expect(ownerRevDisabled.status).toBe(410);

    const downloadDisabled = await fetch(
      `${baseUrl}/api/orders/brief_rev_1/deliverables/deliv_1/download`,
      {
        headers: { Authorization: 'Bearer client-token' },
      }
    );
    expect(downloadDisabled.status).toBe(410);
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

  it('validates body type and enforces origin checks on /api/auth/admin-login', async () => {
    const { adapter } = createMockSupabaseAdapter();
    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    const arrayBodyResp = await fetch(`${baseUrl}/api/auth/admin-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(['invalid']),
    });
    expect(arrayBodyResp.status).toBe(400);
    const arrayJson = (await arrayBodyResp.json()) as { error: string };
    expect(arrayJson.error).toContain('Invalid request body');

    const badOriginResp = await fetch(`${baseUrl}/api/auth/admin-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://untrusted-site.example.com',
      },
      body: JSON.stringify({ action: 'challenge' }),
    });
    expect(badOriginResp.status).toBe(403);

    const spoofedForwardedOriginResp = await fetch(`${baseUrl}/api/auth/admin-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.attacker.com',
        'X-Forwarded-Host': 'evil.attacker.com',
        'X-Forwarded-Proto': 'https',
      },
      body: JSON.stringify({ action: 'challenge' }),
    });
    expect(spoofedForwardedOriginResp.status).toBe(403);

    const prodOriginSyncResp = await fetch(`${baseUrl}/api/sync/status`, {
      headers: {
        Authorization: 'Bearer admin-token',
        Origin: 'https://pressreadyart.com',
      },
    });
    expect(prodOriginSyncResp.status).toBe(200);
    expect(prodOriginSyncResp.headers.get('access-control-allow-origin')).toBe(
      'https://pressreadyart.com'
    );

    const trustedPreviewSyncResp = await fetch(`${baseUrl}/api/sync/status`, {
      headers: {
        Authorization: 'Bearer admin-token',
        Origin: 'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
        'X-Forwarded-Host':
          'ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
        'X-Forwarded-Proto': 'https',
      },
    });
    expect(trustedPreviewSyncResp.status).toBe(200);
    expect(trustedPreviewSyncResp.headers.get('access-control-allow-origin')).toBe(
      'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
    );
  });

  it('completely deletes Completed tasks and unverified briefs for authorized admins while rejecting active paid orders and non-admins', async () => {
    const { briefsStore, privateStore, adapter } = createMockSupabaseAdapter({
      ord_completed: {
        orderNumber: 'PRA-201',
        status: 'Completed',
        paymentStatus: 'Paid',
        paymentVerifiedAt: '2026-12-01T09:00:00Z',
      },
      ord_unverified: {
        orderNumber: 'PRA-202',
        status: 'Payment Pending',
        paymentStatus: 'Pending Payment',
        paymentVerifiedAt: null,
      },
      ord_active_paid: {
        orderNumber: 'PRA-203',
        status: 'In Progress',
        paymentStatus: 'Paid',
        paymentVerifiedAt: '2026-12-01T10:00:00Z',
      },
    });
    privateStore.ord_completed = { paymentReference: 'INV-201' };

    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    const clientDelete = await fetch(`${baseUrl}/api/orders/ord_completed/delete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer client-token' },
    });
    expect(clientDelete.status).toBe(403);
    expect(briefsStore.ord_completed).toBeDefined();

    const activePaidDelete = await fetch(`${baseUrl}/api/orders/ord_active_paid/delete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(activePaidDelete.status).toBe(409);
    expect(briefsStore.ord_active_paid).toBeDefined();

    const completedDelete = await fetch(`${baseUrl}/api/orders/ord_completed`, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(completedDelete.status).toBe(200);
    const completedJson = (await completedDelete.json()) as {
      success: boolean;
      reason: string;
      deletedFilesCount: number;
    };
    expect(completedJson.success).toBe(true);
    expect(completedJson.reason).toBe('completed');
    expect(completedJson.deletedFilesCount).toBe(2);
    expect(briefsStore.ord_completed).toBeUndefined();
    expect(privateStore.ord_completed).toBeUndefined();

    const unverifiedDelete = await fetch(`${baseUrl}/api/orders/ord_unverified/delete`, {
      method: 'POST',
      headers: { Authorization: 'Bearer admin-token' },
    });
    expect(unverifiedDelete.status).toBe(200);
    const unverifiedJson = (await unverifiedDelete.json()) as {
      success: boolean;
      reason: string;
    };
    expect(unverifiedJson.success).toBe(true);
    expect(unverifiedJson.reason).toBe('payment_unverified');
    expect(briefsStore.ord_unverified).toBeUndefined();
  });

  it('fails closed on /api/auth/admin-login when upstream admin-login Edge Function errors or is unreachable', async () => {
    const { adapter } = createMockSupabaseAdapter();
    const { server, baseUrl } = await startTestServer(adapter, tokens);
    activeServers.push(server);

    const originalFetch = globalThis.fetch;
    let upstreamMode: '404' | '500' | 'throw' = '404';
    const upstreamCalls: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      upstreamCalls.push(url);
      if (upstreamMode === 'throw') {
        throw new Error('Upstream connection refused');
      }
      return new Response(JSON.stringify({ error: `Upstream returned ${upstreamMode}` }), {
        status: Number(upstreamMode),
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      // 1. Upstream 404 must NOT issue a local-fallback challenge
      upstreamMode = '404';
      const challengeResp = await originalFetch(`${baseUrl}/api/auth/admin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'challenge' }),
      });
      expect(challengeResp.status).toBe(404);
      const challengeJson = (await challengeResp.json()) as { challenge?: unknown; error?: string };
      expect(challengeJson.challenge).toBeUndefined();
      expect(challengeJson.error).toContain('Upstream returned 404');

      // 2. Upstream 500 must NOT bypass password verification or mint a session
      upstreamMode = '500';
      const login500Resp = await originalFetch(`${baseUrl}/api/auth/admin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'pressadmin', password: 'wrong-password' }),
      });
      expect(login500Resp.status).toBe(500);
      const login500Json = (await login500Resp.json()) as { session?: unknown; error?: string };
      expect(login500Json.session).toBeUndefined();

      // 3. Upstream network exception returns 502 fail-closed without touching auth admin APIs
      upstreamMode = 'throw';
      const loginThrowResp = await originalFetch(`${baseUrl}/api/auth/admin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'pressadmin', password: 'wrong-password' }),
      });
      expect(loginThrowResp.status).toBe(502);
      const loginThrowJson = (await loginThrowResp.json()) as { session?: unknown; error?: string };
      expect(loginThrowJson.session).toBeUndefined();
      expect(loginThrowJson.error).toContain('temporarily unreachable');

      // Ensure every call went exclusively to the Supabase admin-login Edge Function
      expect(upstreamCalls).toHaveLength(3);
      expect(upstreamCalls.every((u) => u.endsWith('/functions/v1/admin-login'))).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

