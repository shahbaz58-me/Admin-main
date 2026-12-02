import express from 'express';
import path from 'path';
import { pathToFileURL } from 'url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  appendActivityEvent,
  appendDeliverablesUnique,
  canEditDeliveryAndRevisions,
  formatCurrency,
  inferDeliverableFileNameFromUrl,
  inferDeliverableFileType,
  isPaymentCleared,
  isSafeExternalUrl,
  isValidEmail,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  normalizeCurrency,
  normalizeOrderStatus,
  resolveOpenRevisions,
  validateDeliverablesAndProofInput,
  validateDeliveryTime,
  validateNumberOfRevisions,
  validatePaymentRequestInput,
  validatePaymentVerification,
  validateReviewNote,
  validateRevisionRequestInput,
  validateRevisionResubmit,
  validateStatusTransition,
} from './src/lib/validation.ts';
import {
  buildDeliverableSummaries,
  sanitizeActivityHistoryForClient,
} from './src/lib/syncMappers.ts';
import {
  DEFAULT_PORTAL_URL,
  buildStatusNotificationEmail,
  resolveEmailNotificationStage,
  sendEmailViaEmailJS,
  sendEmailViaSendGrid,
} from './src/lib/statusEmailNotifier.ts';
import { STORAGE_BUCKET_DELIVERABLES } from './src/lib/supabaseStorage.ts';
import type {
  ActivityLogEntry,
  CurrencyCode,
  DeliverableFile,
  OrderStatus,
  PaymentStatus,
  RevisionHistoryEntry,
} from './src/types/index.ts';

export const PRIMARY_ADMIN_EMAIL = 'txrespect6@gmail.com';
export const SUPABASE_PROJECT_ID = 'gjafmjbsnkkoofxhybky';
export const DEFAULT_SUPABASE_URL = 'https://gjafmjbsnkkoofxhybky.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'sb_publishable_a-_vh2tKHtGhP6qY2Wh0BA_R7_KV297';

export interface DecodedTokenClaims {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export interface ServerBriefRecord {
  id: string;
  orderNumber: string;
  clientId: string;
  clientName: string;
  clientEmail: string;
  designName: string;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  quoteAmount: number;
  currency: CurrencyCode;
  deliveryTime: string;
  numberOfRevisions: number | null;
  paymentLink: string;
  paymentInstructions: string;
  acceptedAt: string | null;
  revisionNote: string;
  revisionsUsed: number;
  adminNotes: string;
  paymentVerifiedAt: string | null;
  paymentVerifiedBy: string | null;
  briefData: Record<string, unknown>;
}

export interface ServerBriefUpdatePatch {
  columns?: Record<string, unknown>;
  briefDataPatch?: Record<string, unknown>;
  briefDataDeleteKeys?: string[];
}

export interface ServerDataAdapter {
  isAdminUser: (uid: string, email: string) => Promise<boolean>;
  getBriefById: (orderId: string) => Promise<ServerBriefRecord | null>;
  updateBrief: (orderId: string, patch: ServerBriefUpdatePatch) => Promise<void>;
  createNotification: (input: {
    recipientId?: string;
    type: 'new_brief' | 'new_message' | 'revision_requested' | 'payment_made' | 'status_change' | 'order_completed';
    title: string;
    body: string;
    briefId: string | null;
  }) => Promise<void>;
  getSignedDownloadUrl?: (storagePath: string, bucket?: string) => Promise<string>;
}

export interface ServerDependencies {
  verifyAccessToken?: (token: string) => Promise<DecodedTokenClaims>;
  isSupabaseAdmin?: (uid: string, email: string) => Promise<boolean>;
  allowedAdminEmails?: string[];
  dataAdapter?: ServerDataAdapter;
  getSignedDownloadUrl?: (storagePath: string) => Promise<string>;
}

function getSupabaseServerConfig() {
  const url = (
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    DEFAULT_SUPABASE_URL
  ).replace(/\/+$/, '');
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    DEFAULT_SUPABASE_ANON_KEY
  ).trim();
  return { url, serviceRoleKey, anonKey };
}

function createServerSupabaseClient(bearerToken?: string): SupabaseClient {
  const { url, serviceRoleKey, anonKey } = getSupabaseServerConfig();
  const key = serviceRoleKey || anonKey;
  if (!url || !key) {
    throw Object.assign(new Error('Supabase server credentials are not configured.'), {
      code: 'SERVER_IAM_NOT_CONFIGURED',
    });
  }
  return createClient(url, key, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    ...(bearerToken && !serviceRoleKey
      ? {
          global: {
            headers: {
              Authorization: `Bearer ${bearerToken}`,
            },
          },
        }
      : {}),
  });
}

function mapBriefRowToServerRecord(row: Record<string, unknown>): ServerBriefRecord {
  const briefData =
    row.brief_data && typeof row.brief_data === 'object' && !Array.isArray(row.brief_data)
      ? ({ ...(row.brief_data as Record<string, unknown>) } as Record<string, unknown>)
      : {};

  const designName =
    (typeof briefData.designName === 'string' && briefData.designName.trim()) ||
    (typeof briefData.artworkTitle === 'string' && briefData.artworkTitle.trim()) ||
    (typeof briefData.title === 'string' && briefData.title.trim()) ||
    'Artwork Brief';

  return {
    id: String(row.id || ''),
    orderNumber:
      (typeof row.order_number === 'string' && row.order_number.trim()) ||
      (typeof briefData.orderNumber === 'string' && briefData.orderNumber.trim()) ||
      String(row.id || ''),
    clientId: typeof row.client_id === 'string' ? row.client_id : '',
    clientName: typeof row.client_name === 'string' && row.client_name.trim() ? row.client_name : 'Client',
    clientEmail:
      typeof row.client_email === 'string' ? row.client_email.trim().toLowerCase() : '',
    designName,
    status: normalizeOrderStatus(row.status ?? briefData.status),
    paymentStatus: (typeof row.payment_status === 'string' && row.payment_status
      ? row.payment_status
      : typeof briefData.paymentStatus === 'string' && briefData.paymentStatus
      ? briefData.paymentStatus
      : 'Unquoted') as PaymentStatus,
    quoteAmount: Number(row.quote_amount ?? briefData.quoteAmount ?? 0),
    currency: normalizeCurrency(row.currency ?? briefData.currency),
    deliveryTime:
      (typeof row.delivery_time === 'string' && row.delivery_time) ||
      (typeof briefData.turnaroundUrgency === 'string' ? briefData.turnaroundUrgency : ''),
    numberOfRevisions:
      typeof row.number_of_revisions === 'number'
        ? row.number_of_revisions
        : typeof briefData.numberOfRevisions === 'number'
        ? briefData.numberOfRevisions
        : null,
    paymentLink:
      (typeof row.payment_link === 'string' && row.payment_link) ||
      (typeof briefData.paymentLink === 'string' ? briefData.paymentLink : ''),
    paymentInstructions:
      (typeof row.payment_instructions === 'string' && row.payment_instructions) ||
      (typeof briefData.paymentInstructions === 'string' ? briefData.paymentInstructions : ''),
    acceptedAt:
      typeof row.accepted_at === 'string' && row.accepted_at.trim()
        ? row.accepted_at
        : typeof briefData.acceptedAt === 'string' && briefData.acceptedAt.trim()
        ? briefData.acceptedAt
        : null,
    revisionNote:
      (typeof row.revision_note === 'string' && row.revision_note) ||
      (typeof briefData.revisionNotes === 'string' ? briefData.revisionNotes : ''),
    revisionsUsed: typeof row.revisions_used === 'number' ? row.revisions_used : 0,
    adminNotes: typeof row.admin_notes === 'string' ? row.admin_notes : '',
    paymentVerifiedAt:
      typeof row.payment_verified_at === 'string' ? row.payment_verified_at : null,
    paymentVerifiedBy:
      typeof row.payment_verified_by === 'string' ? row.payment_verified_by : null,
    briefData,
  };
}

function createDefaultSupabaseDataAdapter(bearerToken?: string): ServerDataAdapter {
  const client = createServerSupabaseClient(bearerToken);

  return {
    async isAdminUser(uid: string, email: string): Promise<boolean> {
      if (!uid || !email) return false;
      try {
        const [{ data: profile }, { data: adminRecord }] = await Promise.all([
          client.from('profiles').select('role').eq('id', uid).maybeSingle(),
          client.from('admins').select('is_active, role').eq('user_id', uid).maybeSingle(),
        ]);

        if (profile && String(profile.role || '').trim().toLowerCase() === 'admin') {
          if (!adminRecord || adminRecord.is_active !== false) {
            return true;
          }
        }
        return false;
      } catch {
        return false;
      }
    },

    async getBriefById(orderId: string): Promise<ServerBriefRecord | null> {
      const { data, error } = await client
        .from('briefs')
        .select('*')
        .eq('id', orderId)
        .maybeSingle();

      if (error) {
        throw error;
      }
      if (!data) return null;
      return mapBriefRowToServerRecord(data as Record<string, unknown>);
    },

    async updateBrief(orderId: string, patch: ServerBriefUpdatePatch): Promise<void> {
      const { data: existingRow, error: fetchError } = await client
        .from('briefs')
        .select('brief_data')
        .eq('id', orderId)
        .single();

      if (fetchError) {
        throw fetchError;
      }

      const nextBriefData =
        existingRow?.brief_data &&
        typeof existingRow.brief_data === 'object' &&
        !Array.isArray(existingRow.brief_data)
          ? ({ ...(existingRow.brief_data as Record<string, unknown>) } as Record<string, unknown>)
          : {};

      if (patch.briefDataPatch) {
        Object.assign(nextBriefData, patch.briefDataPatch);
      }
      if (patch.briefDataDeleteKeys) {
        for (const key of patch.briefDataDeleteKeys) {
          delete nextBriefData[key];
        }
      }

      const { error: updateError } = await client
        .from('briefs')
        .update({
          ...(patch.columns || {}),
          brief_data: nextBriefData,
          updated_at: new Date().toISOString(),
        })
        .eq('id', orderId);

      if (updateError) {
        throw updateError;
      }
    },

    async createNotification(input): Promise<void> {
      let recipientId = input.recipientId || '';
      if (!recipientId) {
        const { data: adminProfile } = await client
          .from('profiles')
          .select('id')
          .eq('role', 'admin')
          .limit(1)
          .maybeSingle();
        recipientId = adminProfile?.id || '';
      }
      if (!recipientId) return;

      const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      await client.from('notifications').insert({
        recipient_id: recipientId,
        brief_id: input.briefId && UUID_REGEX.test(input.briefId) ? input.briefId : null,
        type: input.type,
        title: input.title.slice(0, 128),
        body: input.body.slice(0, 500),
        read_at: null,
      });
    },

    async getSignedDownloadUrl(
      storagePath: string,
      bucket = STORAGE_BUCKET_DELIVERABLES
    ): Promise<string> {
      const { data, error } = await client.storage.from(bucket).createSignedUrl(storagePath, 300);
      if (error || !data?.signedUrl) {
        throw error || new Error('Could not mint signed download URL.');
      }
      return data.signedUrl;
    },
  };
}

export function resolveAllowedAdminEmails(extraEmails?: string[]): Set<string> {
  const allowed = new Set<string>([PRIMARY_ADMIN_EMAIL]);
  const envList = (process.env.ADMIN_ALLOWED_EMAILS || '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => isValidEmail(entry));

  for (const email of envList) {
    allowed.add(email);
  }
  if (Array.isArray(extraEmails)) {
    for (const raw of extraEmails) {
      const clean = raw.trim().toLowerCase();
      if (isValidEmail(clean)) {
        allowed.add(clean);
      }
    }
  }
  return allowed;
}

function isIamOrCredentialsError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'SERVER_IAM_NOT_CONFIGURED' ||
    code === '42501' ||
    code === 'PGRST301' ||
    msg.includes('permission denied') ||
    msg.includes('row-level security') ||
    msg.includes('not configured') ||
    msg.includes('JWT')
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface InvitationPayload {
  orderId?: string;
  orderNumber?: string;
  clientEmail: string;
  clientName: string;
  designName: string;
  quoteAmount: number;
  paymentLink: string;
  status: string;
}

export function validateInvitationPayload(
  body: unknown
): { valid: true; data: InvitationPayload } | { valid: false; error: string } {
  if (!body || typeof body !== 'object') {
    return { valid: false, error: 'Invalid request body.' };
  }
  const raw = body as Record<string, unknown>;
  const clientEmail = typeof raw.clientEmail === 'string' ? raw.clientEmail.trim().toLowerCase() : '';
  const clientName = typeof raw.clientName === 'string' ? raw.clientName.trim() : '';
  const designName = typeof raw.designName === 'string' ? raw.designName.trim() : '';
  const orderId = typeof raw.orderId === 'string' ? raw.orderId.trim().slice(0, 128) : undefined;
  const orderNumber = typeof raw.orderNumber === 'string' ? raw.orderNumber.trim().slice(0, 32) : undefined;
  const paymentLink = typeof raw.paymentLink === 'string' ? raw.paymentLink.trim() : '';
  const quoteAmount = typeof raw.quoteAmount === 'number' ? raw.quoteAmount : Number(raw.quoteAmount ?? 0);

  if (!isValidEmail(clientEmail)) {
    return { valid: false, error: 'Valid clientEmail is required.' };
  }
  if (!clientName || clientName.length > 100) {
    return { valid: false, error: 'clientName is required (max 100 chars).' };
  }
  if (!designName || designName.length > 128) {
    return { valid: false, error: 'designName is required (max 128 chars).' };
  }
  if (!Number.isFinite(quoteAmount) || quoteAmount < 0 || quoteAmount > 1000000) {
    return { valid: false, error: 'quoteAmount must be a non-negative number.' };
  }
  if (paymentLink && !isValidHttpsUrl(paymentLink)) {
    return { valid: false, error: 'paymentLink must be a valid HTTPS URL.' };
  }

  const normalizedQuote = Math.round(quoteAmount * 100) / 100;
  const status =
    typeof raw.status === 'string' && raw.status.trim()
      ? normalizeOrderStatus(raw.status)
      : normalizedQuote > 0 || Boolean(paymentLink)
      ? 'Payment Pending'
      : 'Under Review';

  return {
    valid: true,
    data: {
      orderId,
      orderNumber,
      clientEmail,
      clientName,
      designName,
      quoteAmount: normalizedQuote,
      paymentLink,
      status,
    },
  };
}

async function defaultVerifySupabaseAccessToken(token: string): Promise<DecodedTokenClaims> {
  const client = createServerSupabaseClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user) {
    throw new Error(error?.message || 'Invalid or expired Supabase access token.');
  }
  return {
    uid: data.user.id,
    email: data.user.email || undefined,
    email_verified: Boolean(data.user.email_confirmed_at || data.user.confirmed_at || data.user.email),
  };
}

async function verifyBearerTokenClaims(
  req: express.Request,
  res: express.Response,
  deps: ServerDependencies = {}
): Promise<{ claims: DecodedTokenClaims; bearerToken: string } | null> {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Missing Bearer Supabase access token.',
    });
    return null;
  }

  let decoded: DecodedTokenClaims;
  try {
    const verifyFn = deps.verifyAccessToken || defaultVerifySupabaseAccessToken;
    decoded = await verifyFn(token);
  } catch {
    res.status(401).json({
      success: false,
      error: 'Invalid or expired Supabase access token.',
    });
    return null;
  }

  const email = typeof decoded.email === 'string' ? decoded.email.trim().toLowerCase() : '';
  if (!decoded.email_verified || !email) {
    res.status(403).json({
      success: false,
      error: 'Verified email address required.',
    });
    return null;
  }

  return {
    claims: { ...decoded, email },
    bearerToken: token,
  };
}

async function isAuthorizedAdmin(
  claims: DecodedTokenClaims,
  adapter: ServerDataAdapter,
  deps: ServerDependencies = {}
): Promise<boolean> {
  const email = (claims.email || '').trim().toLowerCase();
  if (!email) return false;
  const allowedEmails = resolveAllowedAdminEmails(deps.allowedAdminEmails);
  if (allowedEmails.has(email)) return true;
  if (deps.isSupabaseAdmin) {
    return deps.isSupabaseAdmin(claims.uid, email);
  }
  return adapter.isAdminUser(claims.uid, email);
}

async function verifyBearerAdminToken(
  req: express.Request,
  res: express.Response,
  deps: ServerDependencies = {}
): Promise<{ claims: DecodedTokenClaims; adapter: ServerDataAdapter } | null> {
  const verified = await verifyBearerTokenClaims(req, res, deps);
  if (!verified) return null;

  const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);
  const authorized = await isAuthorizedAdmin(verified.claims, adapter, deps);
  if (!authorized) {
    res.status(403).json({
      success: false,
      error: 'Forbidden: authorized studio admin access required.',
    });
    return null;
  }

  return { claims: verified.claims, adapter };
}

function isValidOrderIdParam(orderId: string): boolean {
  return /^[a-zA-Z0-9_\-]{1,128}$/.test(orderId);
}

function isCallerOrderOwner(
  claims: DecodedTokenClaims,
  brief: ServerBriefRecord
): boolean {
  const briefEmail = brief.clientEmail.trim().toLowerCase();
  const briefUid = brief.clientId.trim();

  return (
    Boolean(claims.email && briefEmail && claims.email === briefEmail) ||
    Boolean(claims.uid && briefUid && claims.uid === briefUid)
  );
}

async function dispatchRealEmail(payload: InvitationPayload): Promise<
  | { sent: true; provider: string }
  | { sent: false; statusCode: number; error: string }
> {
  const sendgridKey = process.env.SENDGRID_API_KEY?.trim();
  const mailgunKey = process.env.MAILGUN_API_KEY?.trim();
  const mailgunDomain = process.env.MAILGUN_DOMAIN?.trim();
  const fromAddress = process.env.EMAIL_FROM?.trim() || 'no-reply@pressreadyart.com';

  const subject = `Artwork Brief Recorded: ${payload.designName}${
    payload.orderNumber ? ` (${payload.orderNumber})` : ''
  }`;
  const textBody = [
    `Hello ${payload.clientName},`,
    '',
    `Your artwork brief "${payload.designName}" has been recorded under status ${payload.status}.`,
    `Quoted Amount: $${payload.quoteAmount.toFixed(2)} USD`,
    payload.paymentLink ? `Payment Link: ${payload.paymentLink}` : '',
    '',
    'Press Ready Art Studio',
  ]
    .filter(Boolean)
    .join('\n');

  const htmlBody = [
    `<p>Hello ${escapeHtml(payload.clientName)},</p>`,
    `<p>Your artwork brief <strong>${escapeHtml(payload.designName)}</strong> has been recorded under status <strong>${escapeHtml(payload.status)}</strong>.</p>`,
    `<p><strong>Quoted Amount:</strong> $${payload.quoteAmount.toFixed(2)} USD</p>`,
    payload.paymentLink
      ? `<p><strong>Payment Link:</strong> <a href="${escapeHtml(payload.paymentLink)}">${escapeHtml(payload.paymentLink)}</a></p>`
      : '',
    '<p>Press Ready Art Studio</p>',
  ]
    .filter(Boolean)
    .join('');

  if (sendgridKey) {
    const resp = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sendgridKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: payload.clientEmail, name: payload.clientName }] }],
        from: { email: fromAddress, name: 'Press Ready Art Studio' },
        subject,
        content: [
          { type: 'text/plain', value: textBody },
          { type: 'text/html', value: htmlBody },
        ],
      }),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      return {
        sent: false,
        statusCode: 502,
        error: `SendGrid dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 200)}` : '.'}`,
      };
    }
    return { sent: true, provider: 'sendgrid' };
  }

  if (mailgunKey && mailgunDomain) {
    const form = new URLSearchParams({
      from: `Press Ready Art Studio <${fromAddress}>`,
      to: payload.clientEmail,
      subject,
      text: textBody,
      html: htmlBody,
    });
    const authToken = Buffer.from(`api:${mailgunKey}`).toString('base64');
    const resp = await fetch(`https://api.mailgun.net/v3/${encodeURIComponent(mailgunDomain)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${authToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });

    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      return {
        sent: false,
        statusCode: 502,
        error: `Mailgun dispatch failed (${resp.status})${detail ? `: ${detail.slice(0, 200)}` : '.'}`,
      };
    }
    return { sent: true, provider: 'mailgun' };
  }

  return {
    sent: false,
    statusCode: 503,
    error:
      'Email provider is not configured. Missing SENDGRID_API_KEY (or MAILGUN_API_KEY + MAILGUN_DOMAIN) in environment variables. Brief created successfully in Supabase, but automated email dispatch is disabled until a provider is configured.',
  };
}

export function createApiApp(deps: ServerDependencies = {}) {
  const app = express();
  app.use(express.json({ limit: '128kb' }));

  // Protected synchronization architecture & capability status endpoint
  app.get('/api/sync/status', async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    res.status(200).json({
      success: true,
      architecture: 'supabase_canonical',
      projectId: SUPABASE_PROJECT_ID,
      canonicalTable: 'briefs',
      checkedAt: new Date().toISOString(),
    });
  });

  // Protected sync status refresh endpoint
  app.post('/api/sync/trigger', async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    res.status(200).json({
      success: true,
      architecture: 'supabase_canonical',
      projectId: SUPABASE_PROJECT_ID,
      canonicalTable: 'briefs',
      message:
        'Supabase PostgreSQL canonical architecture active on project gjafmjbsnkkoofxhybky. Admin Panel connects directly to public.briefs and Supabase Storage.',
    });
  });

  // Privileged Step 3-4: Set price, delivery time, revision allowance, optional external payment link -> Payment Pending
  app.post(['/api/orders/:orderId/quote-update', '/api/briefs/:orderId/quote-update'], async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const amount = Number(raw.amount);
      const currency = normalizeCurrency(raw.currency);
      const paymentLink = typeof raw.paymentLink === 'string' ? raw.paymentLink.trim() : '';
      const deliveryTime = typeof raw.deliveryTime === 'string' ? raw.deliveryTime : undefined;
      const numberOfRevisions = raw.numberOfRevisions as string | number | null | undefined;

      const check = validatePaymentRequestInput({
        amount,
        currency,
        paymentLink,
        orderStatus: brief.status,
        deliveryTime,
        numberOfRevisions,
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const dtCheck =
        deliveryTime !== undefined
          ? validateDeliveryTime(deliveryTime, false)
          : ({ valid: true, value: brief.deliveryTime || '' } as const);
      if (dtCheck.valid === false) {
        res.status(400).json({ success: false, error: dtCheck.error });
        return;
      }

      const revCheck =
        numberOfRevisions !== undefined
          ? validateNumberOfRevisions(numberOfRevisions)
          : ({ valid: true, value: brief.numberOfRevisions } as const);
      if (revCheck.valid === false) {
        res.status(400).json({ success: false, error: revCheck.error });
        return;
      }

      const deliveryChanged =
        deliveryTime !== undefined && dtCheck.value !== (brief.deliveryTime || '');
      const revisionsChanged =
        numberOfRevisions !== undefined &&
        (revCheck.value ?? null) !== brief.numberOfRevisions;

      if (deliveryChanged || revisionsChanged) {
        const lockCheck = canEditDeliveryAndRevisions({
          status: brief.status,
          paymentStatus: brief.paymentStatus,
          deliveryRevisionsUnlocked: Boolean(brief.briefData.deliveryRevisionsUnlocked),
        });
        if (lockCheck.allowed === false) {
          res.status(409).json({ success: false, error: lockCheck.reason });
          return;
        }
      }

      const noteCheck = validateReviewNote(
        typeof raw.reviewNotes === 'string' ? raw.reviewNotes : undefined
      );
      if (noteCheck.valid === false) {
        res.status(400).json({ success: false, error: noteCheck.error });
        return;
      }

      const now = new Date().toISOString();
      const formattedAmount = formatCurrency(amount, currency);
      const cleanInstructions =
        typeof raw.paymentInstructions === 'string' ? raw.paymentInstructions.trim().slice(0, 1000) : '';
      const cleanBreakdown =
        typeof raw.quoteBreakdown === 'string' ? raw.quoteBreakdown.trim().slice(0, 1000) : '';
      const cleanReviewNotes = noteCheck.value;

      const summaryParts: string[] = [];
      if (dtCheck.value) summaryParts.push(`Delivery: ${dtCheck.value}`);
      if (revCheck.value !== null) summaryParts.push(`Revisions: ${revCheck.value}`);

      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory as ActivityLogEntry[] | undefined,
        {
          eventKey: `payment_requested_${orderId}_${now}`,
          action: 'Quote & Payment Pending Updated',
          details: `Updated fee to ${formattedAmount}${
            paymentLink ? ' with verified HTTPS external payment link' : ' (no external payment link)'
          }.${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}${
            cleanReviewNotes ? ` Note: "${cleanReviewNotes}"` : ''
          }`,
          actorRole: 'admin',
          actorEmail: adminCtx.claims.email,
          timestamp: now,
        }
      );

      const normalizedQuote = Math.round(amount * 100) / 100;
      const columns: Record<string, unknown> = {
        quote_amount: normalizedQuote,
        currency,
        payment_link: paymentLink || null,
        payment_instructions: cleanInstructions || null,
        payment_status: 'Pending Payment',
        status: 'Payment Pending',
      };
      if (deliveryTime !== undefined) {
        columns.delivery_time = dtCheck.value || null;
      }
      if (numberOfRevisions !== undefined) {
        columns.number_of_revisions = revCheck.value;
      }

      const briefDataPatch: Record<string, unknown> = {
        quoteAmount: normalizedQuote,
        amount: normalizedQuote,
        currency,
        quoteBreakdown: cleanBreakdown,
        paymentLink,
        paymentUrl: paymentLink,
        paymentInstructions: cleanInstructions,
        paymentStatus: 'Pending Payment',
        paymentRequestedAt: now,
        paymentRequestedBy: 'Press Ready Studio',
        status: 'Payment Pending',
        clientNotification: {
          type: 'payment_pending',
          title: `Quote ready for ${brief.orderNumber}`,
          message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
          createdAt: now,
        },
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };
      const briefDataDeleteKeys: string[] = [];

      if (deliveryTime !== undefined) {
        briefDataPatch.turnaroundUrgency = dtCheck.value;
        briefDataPatch.deliveryTime = dtCheck.value;
      }
      if (numberOfRevisions !== undefined) {
        if (revCheck.value !== null) {
          briefDataPatch.numberOfRevisions = revCheck.value;
        } else {
          briefDataDeleteKeys.push('numberOfRevisions');
        }
      }
      if (cleanReviewNotes) {
        briefDataPatch.reviewNotes = cleanReviewNotes;
        briefDataPatch.clientReviewUpdate = cleanReviewNotes;
        briefDataPatch.reviewRecordedAt = now;
        briefDataPatch.reviewRecordedBy = 'Press Ready Studio';
      }

      await adminCtx.adapter.updateBrief(orderId, {
        columns,
        briefDataPatch,
        briefDataDeleteKeys,
      });

      await adminCtx.adapter.createNotification({
        recipientId: adminCtx.claims.uid,
        type: 'status_change',
        title: `Order ${brief.orderNumber} moved to Payment Pending`,
        body: `Quote updated to ${formattedAmount}${paymentLink ? ' with external payment link' : ''}.`,
        briefId: orderId,
      });

      res.status(200).json({
        success: true,
        orderId,
        status: 'Payment Pending',
        paymentStatus: 'Pending Payment',
        updatedAt: now,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions for quote update.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to update quote and move to Payment Pending.',
      });
    }
  });

  // Privileged Step 5-6: Manual admin payment verification -> Paid + In Progress
  app.post(['/api/orders/:orderId/verify-payment', '/api/briefs/:orderId/verify-payment'], async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const check = validatePaymentVerification({
        status: brief.status,
        paymentStatus: brief.paymentStatus,
        quoteAmount: brief.quoteAmount,
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const cleanRef =
        typeof raw.paymentReference === 'string' ? raw.paymentReference.trim().slice(0, 128) : '';
      const formattedAmount = formatCurrency(brief.quoteAmount, brief.currency);
      const now = new Date().toISOString();

      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory as ActivityLogEntry[] | undefined,
        {
          eventKey: `payment_verified_${orderId}`,
          action: 'Payment Manually Verified',
          details: `Studio Admin verified ${formattedAmount} received${
            cleanRef ? ` (Ref: ${cleanRef})` : ''
          }. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: 'admin',
          actorEmail: adminCtx.claims.email,
          timestamp: now,
        }
      );

      await adminCtx.adapter.updateBrief(orderId, {
        columns: {
          // Store canonical database values, not the Admin UI display labels.
          payment_status: 'verified',
          payment_verified_at: now,
          // This column is UUID-typed; never store an email address here.
          payment_verified_by: adminCtx.claims.uid,
          status: 'Order In Progress',
        },
        briefDataPatch: {
          paymentStatus: 'Paid',
          paymentVerifiedAt: now,
          paymentReference: cleanRef,
          deliveryRevisionsUnlocked: false,
          status: 'In Progress',
          clientNotification: {
            type: 'payment_verified',
            title: `Payment verified for ${brief.orderNumber}`,
            message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
            createdAt: now,
          },
          activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
          updatedAt: now,
          lastSyncedBy: 'admin_panel',
        },
      });

      await adminCtx.adapter.createNotification({
        recipientId: adminCtx.claims.uid,
        type: 'payment_made',
        title: `Payment verified for ${brief.orderNumber}`,
        body: `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
        briefId: orderId,
      });

      res.status(200).json({
        success: true,
        orderId,
        paymentStatus: 'Paid',
        status: 'In Progress',
        paymentVerifiedAt: now,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions for manual payment verification.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to verify payment.',
      });
    }
  });

  // Privileged Step 7 & 10: Mark order Delivered / resubmit revised deliverables
  app.post(['/api/orders/:orderId/deliver', '/api/briefs/:orderId/deliver'], async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const existingData = brief.briefData;
      const existingDeliverables = Array.isArray(existingData.deliverables)
        ? (existingData.deliverables as DeliverableFile[])
        : [];

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const watermarkedProofUrl =
        typeof raw.watermarkedProofUrl === 'string'
          ? raw.watermarkedProofUrl
          : typeof existingData.watermarkedProofUrl === 'string'
          ? existingData.watermarkedProofUrl
          : '';
      const proofUrl =
        typeof raw.proofUrl === 'string'
          ? raw.proofUrl
          : typeof existingData.proofUrl === 'string'
          ? existingData.proofUrl
          : undefined;
      const finalFilesUrl =
        typeof raw.finalFilesUrl === 'string'
          ? raw.finalFilesUrl
          : typeof existingData.finalFilesUrl === 'string'
          ? existingData.finalFilesUrl
          : undefined;
      const finalPrintReadyUrls = Array.isArray(raw.finalPrintReadyUrls)
        ? raw.finalPrintReadyUrls
        : Array.isArray(existingData.finalPrintReadyUrls)
        ? existingData.finalPrintReadyUrls
        : [];
      const setReadyForReview = raw.setReadyForReview !== false;

      if (
        setReadyForReview &&
        brief.status === 'In Revision' &&
        !Array.isArray(raw.deliverables) &&
        !Array.isArray(raw.finalPrintReadyUrls) &&
        !raw.watermarkedProofUrl &&
        !raw.proofUrl
      ) {
        const resubmitCheck = validateRevisionResubmit({
          status: brief.status,
          paymentStatus: brief.paymentStatus,
          deliverables: existingDeliverables,
        });
        if (resubmitCheck.valid === false) {
          res.status(400).json({ success: false, error: resubmitCheck.error });
          return;
        }
      }

      const check = validateDeliverablesAndProofInput({
        order: {
          status: brief.status,
          paymentStatus: brief.paymentStatus,
          deliverables: existingDeliverables,
        },
        watermarkedProofUrl,
        finalPrintReadyUrls,
        proofUrl,
        finalFilesUrl,
        setReadyForReview,
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const now = new Date().toISOString();
      const paymentCleared = isPaymentCleared(brief.paymentStatus);
      const incomingDeliverables = Array.isArray(raw.deliverables)
        ? (raw.deliverables as DeliverableFile[])
        : [];
      const mergedFromIncoming =
        incomingDeliverables.length > 0
          ? appendDeliverablesUnique(existingDeliverables, incomingDeliverables)
          : existingDeliverables;

      const existingUrls = new Set(mergedFromIncoming.map((d) => d.url));
      const nextVersion = mergedFromIncoming.length + 1;
      const extraDeliverables: DeliverableFile[] = [];
      const finalFileMetaByUrl =
        raw.finalFileMetaByUrl && typeof raw.finalFileMetaByUrl === 'object'
          ? (raw.finalFileMetaByUrl as Record<
              string,
              { name?: string; storagePath?: string; fileSize?: string; fileType?: string }
            >)
          : {};

      if (paymentCleared) {
        check.finalPrintReadyUrls.forEach((url, idx) => {
          if (existingUrls.has(url)) return;
          const meta = finalFileMetaByUrl[url];
          const fileName =
            meta?.name || inferDeliverableFileNameFromUrl(url, `print_ready_${idx + 1}`);
          extraDeliverables.push({
            id: `deliv_url_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
            name: fileName,
            url,
            storagePath: meta?.storagePath,
            version: nextVersion,
            fileType: meta?.fileType || inferDeliverableFileType(fileName || url),
            fileSize: meta?.fileSize || 'External HTTPS URL',
            uploadedAt: now,
            uploadedBy: adminCtx.claims.email || 'Admin',
            notes: 'Final Print-Ready File',
          });
        });
      }

      const mergedDeliverables =
        extraDeliverables.length > 0
          ? appendDeliverablesUnique(mergedFromIncoming, extraDeliverables)
          : mergedFromIncoming;
      const nextStatus: OrderStatus = setReadyForReview ? 'Delivered' : brief.status;
      const downloadUnlocked =
        paymentCleared && (nextStatus === 'Completed' || Boolean(brief.acceptedAt));
      const resolutionNotes =
        typeof raw.resolutionNotes === 'string' ? raw.resolutionNotes.trim().slice(0, 500) : undefined;
      const existingRevisions = Array.isArray(existingData.revisionHistory)
        ? (existingData.revisionHistory as RevisionHistoryEntry[])
        : [];
      const nextRevisions =
        setReadyForReview && brief.status === 'In Revision'
          ? resolveOpenRevisions(existingRevisions, 'Studio Admin', resolutionNotes)
          : existingRevisions;

      const updatedHistory = appendActivityEvent(
        existingData.activityHistory as ActivityLogEntry[] | undefined,
        {
          action:
            setReadyForReview && brief.status === 'In Revision'
              ? 'Revised Delivery Sent'
              : setReadyForReview
              ? 'Order Marked Delivered'
              : 'Deliverables & Proof Updated',
          details: setReadyForReview
            ? `Watermarked proof preview and deliverables published for client review (${brief.orderNumber}).`
            : `Deliverables & proof metadata saved for ${brief.orderNumber}.`,
          actorRole: 'admin',
          actorEmail: adminCtx.claims.email,
          timestamp: now,
        }
      );

      const briefDataPatch: Record<string, unknown> = {
        deliverableSummaries: buildDeliverableSummaries(mergedDeliverables),
        deliverables: mergedDeliverables,
        finalPrintReadyUrls: paymentCleared ? check.finalPrintReadyUrls : [],
        downloadUnlocked,
        revisionHistory: nextRevisions,
        status: nextStatus,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };

      if (check.watermarkedProofUrl) {
        briefDataPatch.watermarkedProofUrl = check.watermarkedProofUrl;
      }
      if (
        typeof raw.watermarkedProofStoragePath === 'string' &&
        raw.watermarkedProofStoragePath.trim()
      ) {
        briefDataPatch.watermarkedProofStoragePath = raw.watermarkedProofStoragePath.trim();
      }
      if (check.proofUrl !== undefined) {
        briefDataPatch.proofUrl = check.proofUrl;
      }
      if (check.finalFilesUrl !== undefined && paymentCleared) {
        briefDataPatch.finalFilesUrl = check.finalFilesUrl;
      }
      if (setReadyForReview) {
        briefDataPatch.proofReadyAt = now;
        briefDataPatch.clientNotification = {
          type: 'order_delivered',
          title: `Proof ready for review: ${brief.orderNumber}`,
          message:
            'Your watermarked delivery preview is ready. Review and accept delivery or request a revision.',
          createdAt: now,
        };
      }

      await adminCtx.adapter.updateBrief(orderId, {
        columns: { status: nextStatus },
        briefDataPatch,
      });

      res.status(200).json({
        success: true,
        orderId,
        status: nextStatus,
        proofReadyAt: setReadyForReview ? now : existingData.proofReadyAt,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions for delivery updates.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to update deliverables.',
      });
    }
  });

  // Privileged status transition endpoint with server-side guardrails
  app.post(['/api/orders/:orderId/status', '/api/briefs/:orderId/status'], async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    if (typeof raw.status !== 'string' || !raw.status.trim()) {
      res.status(400).json({ success: false, error: 'Target status is required.' });
      return;
    }

    const targetStatus = normalizeOrderStatus(raw.status);

    try {
      const brief = await adminCtx.adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const check = validateStatusTransition(brief.status, targetStatus, brief.paymentStatus);
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const now = new Date().toISOString();
      const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 2000) : undefined;
      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory as ActivityLogEntry[] | undefined,
        {
          action: `Status Changed to ${targetStatus}`,
          details: `Order moved from ${brief.status} to ${targetStatus}.`,
          actorRole: 'admin',
          actorEmail: adminCtx.claims.email,
          timestamp: now,
        }
      );

      await adminCtx.adapter.updateBrief(orderId, {
        columns: {
          status: targetStatus,
          ...(note !== undefined ? { admin_notes: note } : {}),
        },
        briefDataPatch: {
          status: targetStatus,
          activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
          updatedAt: now,
          lastSyncedBy: 'admin_panel',
        },
      });

      res.status(200).json({
        success: true,
        orderId,
        status: targetStatus,
        updatedAt: now,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions for status transition.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to update order status.',
      });
    }
  });

  // Privileged client/admin acceptance endpoint (unlocks final delivery & marks Completed)
  app.post(['/api/orders/:orderId/accept', '/api/briefs/:orderId/accept'], async (req, res) => {
    const verified = await verifyBearerTokenClaims(req, res, deps);
    if (!verified) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);

    try {
      const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
      const brief = await adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      if (!callerIsAdmin && !isCallerOrderOwner(verified.claims, brief)) {
        res.status(403).json({
          success: false,
          error: 'Forbidden: you do not have access to accept this order.',
        });
        return;
      }

      if (brief.status === 'Completed' || Boolean(brief.acceptedAt)) {
        res.status(409).json({
          success: false,
          error: 'This order has already been accepted and completed.',
        });
        return;
      }

      if (!isPaymentCleared(brief.paymentStatus)) {
        res.status(403).json({
          success: false,
          error: 'Payment must be Paid or Waived before accepting final delivery.',
        });
        return;
      }

      if (brief.status !== 'Delivered' && brief.status !== 'In Revision') {
        res.status(400).json({
          success: false,
          error: 'Order must be Delivered before accepting final deliverables.',
        });
        return;
      }

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const cleanFeedback =
        typeof raw.feedback === 'string' ? raw.feedback.trim().slice(0, 1000) : '';
      const now = new Date().toISOString();

      const updatedHistory = appendActivityEvent(
        brief.briefData.activityHistory as ActivityLogEntry[] | undefined,
        {
          eventKey: `delivery_accepted_${orderId}_${now}`,
          action: 'Delivery Accepted by Client',
          details: cleanFeedback
            ? `Client accepted final artwork deliverables: "${cleanFeedback}". Final unwatermarked downloads unlocked.`
            : 'Client accepted final artwork deliverables. Final unwatermarked downloads unlocked.',
          actorRole: 'client',
          actorEmail: verified.claims.email,
          timestamp: now,
        }
      );

      const briefDataPatch: Record<string, unknown> = {
        status: 'Completed',
        acceptedAt: now,
        downloadUnlocked: true,
        activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
        updatedAt: now,
        lastSyncedBy: callerIsAdmin ? 'admin_panel' : 'client_action',
      };
      if (cleanFeedback) {
        briefDataPatch.clientAcceptanceNotes = cleanFeedback;
      }

      await adapter.updateBrief(orderId, {
        columns: {
          status: 'Completed',
          accepted_at: now,
          accepted_by: verified.claims.uid,
        },
        briefDataPatch,
      });

      await adapter.createNotification({
        type: 'order_completed',
        title: `Delivery Accepted: ${brief.orderNumber}`,
        body: `${brief.clientName} accepted final deliverables for "${brief.designName}". Order completed & print-ready downloads unlocked!`,
        briefId: orderId,
      });

      res.status(200).json({
        success: true,
        orderId,
        status: 'Completed',
        acceptedAt: now,
        downloadUnlocked: true,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions for delivery acceptance.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to accept delivery.',
      });
    }
  });

  // Privileged client/admin revision request endpoint (validated against revision allowance)
  app.post(
    ['/api/orders/:orderId/request-revision', '/api/briefs/:orderId/request-revision'],
    async (req, res) => {
      const verified = await verifyBearerTokenClaims(req, res, deps);
      if (!verified) return;

      const { orderId } = req.params;
      if (!isValidOrderIdParam(orderId)) {
        res.status(400).json({ success: false, error: 'Invalid orderId.' });
        return;
      }

      const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);

      try {
        const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
        const brief = await adapter.getBriefById(orderId);
        if (!brief) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }

        if (!callerIsAdmin && !isCallerOrderOwner(verified.claims, brief)) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: you do not have access to request a revision on this order.',
          });
          return;
        }

        const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
        const existingRevisions = Array.isArray(brief.briefData.revisionHistory)
          ? (brief.briefData.revisionHistory as RevisionHistoryEntry[])
          : [];

        const check = validateRevisionRequestInput({
          feedback: typeof raw.feedback === 'string' ? raw.feedback : '',
          numberOfRevisions: brief.numberOfRevisions ?? undefined,
          revisionHistory: existingRevisions,
          orderStatus: brief.status,
        });
        if (check.valid === false) {
          res.status(400).json({ success: false, error: check.error });
          return;
        }

        const now = new Date().toISOString();
        const roundNumber = existingRevisions.length + 1;
        const newEntry: RevisionHistoryEntry = {
          id: `rev_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          round: roundNumber,
          feedback: check.feedback,
          requestedAt: now,
          requestedBy: verified.claims.email || 'Client',
          status: 'open',
        };

        const nextRevisionHistory = [...existingRevisions, newEntry];
        const updatedHistory = appendActivityEvent(
          brief.briefData.activityHistory as ActivityLogEntry[] | undefined,
          {
            eventKey: `revision_requested_${orderId}_r${roundNumber}`,
            action: `Revision Round #${roundNumber} Requested`,
            details: `Client requested artwork changes: "${check.feedback.slice(0, 200)}"`,
            actorRole: 'client',
            actorEmail: verified.claims.email,
            timestamp: now,
          }
        );

        await adapter.updateBrief(orderId, {
          columns: {
            status: 'In Revision',
            revision_note: check.feedback,
            revisions_used: roundNumber,
          },
          briefDataPatch: {
            status: 'In Revision',
            revisionNotes: check.feedback,
            revisionRequestedAt: now,
            revisionHistory: nextRevisionHistory,
            downloadUnlocked: false,
            activityHistory: sanitizeActivityHistoryForClient(updatedHistory),
            updatedAt: now,
            lastSyncedBy: callerIsAdmin ? 'admin_panel' : 'client_action',
          },
        });

        await adapter.createNotification({
          type: 'revision_requested',
          title: `Revision Requested: ${brief.orderNumber}`,
          body: `${brief.clientName} requested round #${roundNumber}: "${check.feedback.slice(0, 80)}"`,
          briefId: orderId,
        });

        res.status(200).json({
          success: true,
          orderId,
          status: 'In Revision',
          round: roundNumber,
          revisionRequestedAt: now,
        });
      } catch (err) {
        if (isIamOrCredentialsError(err)) {
          res.status(503).json({
            success: false,
            code: 'SERVER_IAM_NOT_CONFIGURED',
            error: 'Server runtime lacks Supabase service permissions for revision request.',
          });
          return;
        }
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to request revision.',
        });
      }
    }
  );

  // Privileged Step 11: Sensitive final deliverable download authorization & signed URL broker
  app.get(
    [
      '/api/orders/:orderId/deliverables/:deliverableId/download',
      '/api/briefs/:orderId/deliverables/:deliverableId/download',
    ],
    async (req, res) => {
      const verified = await verifyBearerTokenClaims(req, res, deps);
      if (!verified) return;

      const { orderId, deliverableId } = req.params;
      if (!isValidOrderIdParam(orderId) || !isValidOrderIdParam(deliverableId)) {
        res.status(400).json({ success: false, error: 'Invalid orderId or deliverableId.' });
        return;
      }

      const adapter = deps.dataAdapter || createDefaultSupabaseDataAdapter(verified.bearerToken);

      try {
        const callerIsAdmin = await isAuthorizedAdmin(verified.claims, adapter, deps);
        const brief = await adapter.getBriefById(orderId);
        if (!brief) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }

        const callerIsOwner = isCallerOrderOwner(verified.claims, brief);
        if (!callerIsAdmin && !callerIsOwner) {
          res.status(403).json({
            success: false,
            error: 'Forbidden: you do not have access to this order.',
          });
          return;
        }

        const paymentCleared = isPaymentCleared(brief.paymentStatus);
        const unlocked =
          paymentCleared && (brief.status === 'Completed' || Boolean(brief.acceptedAt));

        if (!unlocked) {
          res.status(403).json({
            success: false,
            code: 'DOWNLOAD_LOCKED',
            error:
              'Final unwatermarked deliverable downloads remain locked until payment is verified AND the client accepts final delivery.',
          });
          return;
        }

        const deliverables = Array.isArray(brief.briefData.deliverables)
          ? (brief.briefData.deliverables as Array<Record<string, unknown>>)
          : [];
        const target = deliverables.find((item) => item && item.id === deliverableId);

        if (!target) {
          res.status(404).json({ success: false, error: `Deliverable ${deliverableId} not found.` });
          return;
        }

        const storagePath = typeof target.storagePath === 'string' ? target.storagePath.trim() : '';
        const fallbackUrl = typeof target.url === 'string' ? target.url.trim() : '';
        const fileName = typeof target.name === 'string' ? target.name : 'deliverable';
        const belongsToOrderStorage =
          storagePath.startsWith(`orders/${orderId}/`) ||
          storagePath.startsWith(`briefs/${orderId}/`) ||
          storagePath.startsWith(`${orderId}/`);

        if (isValidOrderStoragePath(storagePath) && belongsToOrderStorage) {
          const signFn =
            deps.getSignedDownloadUrl ||
            (adapter.getSignedDownloadUrl
              ? (p: string) => adapter.getSignedDownloadUrl!(p, STORAGE_BUCKET_DELIVERABLES)
              : undefined);
          if (signFn) {
            try {
              const signedUrl = await signFn(storagePath);
              res.status(200).json({
                success: true,
                orderId,
                deliverableId,
                fileName,
                downloadUrl: signedUrl,
                accessMethod: 'signed_url',
                expiresInSeconds: 300,
              });
              return;
            } catch (signErr) {
              if (!isSafeExternalUrl(fallbackUrl)) {
                if (isIamOrCredentialsError(signErr)) {
                  res.status(503).json({
                    success: false,
                    code: 'SERVER_IAM_NOT_CONFIGURED',
                    error: 'Server runtime lacks Supabase Storage permissions to mint signed URLs.',
                  });
                  return;
                }
                throw signErr;
              }
            }
          }
        }

        if (!isSafeExternalUrl(fallbackUrl)) {
          res.status(404).json({ success: false, error: 'No valid download location available.' });
          return;
        }

        res.status(200).json({
          success: true,
          orderId,
          deliverableId,
          fileName,
          downloadUrl: fallbackUrl,
          accessMethod: 'direct_https',
        });
      } catch (err) {
        if (isIamOrCredentialsError(err)) {
          res.status(503).json({
            success: false,
            code: 'SERVER_IAM_NOT_CONFIGURED',
            error: 'Server runtime lacks Supabase service permissions for deliverable verification.',
          });
          return;
        }
        res.status(500).json({
          success: false,
          error: err instanceof Error ? err.message : 'Failed to authorize deliverable download.',
        });
      }
    }
  );

  // Protected brief invitation email dispatch endpoint (requires authorized studio admin and real email provider)
  app.post('/api/briefs/send-invitation', async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const validation = validateInvitationPayload(req.body);
    if (validation.valid === false) {
      res.status(400).json({
        success: false,
        error: validation.error,
      });
      return;
    }

    try {
      const dispatch = await dispatchRealEmail(validation.data);
      if (dispatch.sent === false) {
        res.status(dispatch.statusCode).json({
          success: false,
          error: dispatch.error,
        });
        return;
      }

      res.status(200).json({
        success: true,
        provider: dispatch.provider,
        message: `Brief invitation successfully sent to ${validation.data.clientEmail}`,
        sentAt: new Date().toISOString(),
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unexpected email dispatch error.',
      });
    }
  });

  // Protected order status update notification endpoint (EmailJS primary, SendGrid fallback)
  app.post('/api/orders/notify-status', async (req, res) => {
    const adminCtx = await verifyBearerAdminToken(req, res, deps);
    if (!adminCtx) return;

    const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const orderId = typeof raw.orderId === 'string' ? raw.orderId.trim().slice(0, 128) : '';
    const stage = resolveEmailNotificationStage(raw.status);
    if (!orderId || !stage) {
      res.status(400).json({
        success: false,
        error: 'Valid orderId and target status (Ready for Review or Complete) are required.',
      });
      return;
    }

    const built = buildStatusNotificationEmail({
      orderId,
      orderData: {
        orderNumber: raw.orderNumber,
        clientEmail: raw.clientEmail,
        clientName: raw.clientName,
        designName: raw.designName,
        paymentStatus: 'Paid',
        deliverables: Array.from({
          length:
            typeof raw.deliverableCount === 'number' && Number.isFinite(raw.deliverableCount)
              ? Math.max(0, Math.min(50, Math.floor(raw.deliverableCount)))
              : 0,
        }),
      },
      stage,
      portalUrl:
        (typeof raw.portalUrl === 'string' && raw.portalUrl.trim()) ||
        process.env.CLIENT_PORTAL_URL ||
        DEFAULT_PORTAL_URL,
      fromEmail: process.env.EMAIL_FROM,
    });

    if (!built) {
      res.status(400).json({
        success: false,
        error: 'Valid clientEmail is required to send status notification.',
      });
      return;
    }

    const emailJsServiceId = process.env.EMAILJS_SERVICE_ID?.trim() || '';
    const emailJsTemplateId = process.env.EMAILJS_TEMPLATE_ID?.trim() || '';
    const emailJsPublicKey = process.env.EMAILJS_PUBLIC_KEY?.trim() || '';
    const emailJsPrivateKey = process.env.EMAILJS_PRIVATE_KEY?.trim() || '';

    try {
      if (emailJsServiceId && emailJsTemplateId && emailJsPublicKey) {
        const result = await sendEmailViaEmailJS({
          serviceId: emailJsServiceId,
          templateId: emailJsTemplateId,
          publicKey: emailJsPublicKey,
          privateKey: emailJsPrivateKey || undefined,
          templateParams: built.templateParams,
        });
        if (!result.ok) {
          res.status(502).json({
            success: false,
            error: result.error,
          });
          return;
        }
        res.status(200).json({
          success: true,
          provider: 'emailjs',
          stage,
          sentAt: new Date().toISOString(),
        });
        return;
      }

      const sendgridKey = process.env.SENDGRID_API_KEY?.trim() || '';
      if (sendgridKey) {
        const result = await sendEmailViaSendGrid({
          apiKey: sendgridKey,
          email: built,
        });
        if (!result.ok) {
          res.status(502).json({
            success: false,
            error: result.error,
          });
          return;
        }
        res.status(200).json({
          success: true,
          provider: 'sendgrid',
          stage,
          sentAt: new Date().toISOString(),
        });
        return;
      }

      res.status(503).json({
        success: false,
        error:
          'EmailJS / SendGrid server credentials are not configured. Set EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY (or VITE_EMAILJS_*) to enable automatic status emails.',
      });
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unexpected status email dispatch error.',
      });
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({
      success: false,
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`,
    });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }
    if (req.originalUrl.startsWith('/api')) {
      const status =
        typeof (err as { status?: unknown })?.status === 'number'
          ? (err as { status: number }).status
          : 500;
      res.status(status).json({
        success: false,
        error: err instanceof Error ? err.message : 'Unexpected API error.',
      });
      return;
    }
    return next(err);
  });

  return app;
}

export async function startServer() {
  const app = createApiApp();
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  const port = 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint && process.env.VITEST !== 'true') {
  startServer();
}
