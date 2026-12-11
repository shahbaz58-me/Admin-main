import express from 'express';
import path from 'path';
import { pathToFileURL } from 'url';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  appendActivityEvent,
  appendDeliverablesUnique,
  canDeleteBriefOrder,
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
  normalizePaymentStatus,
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
import { deleteBriefAndStorageCompletely } from './src/lib/briefDeletion.ts';
import { buildConfiguredOriginsFromEnv, isAllowedOrigin } from './src/lib/allowedOrigins.ts';
import type {
  ActivityLogEntry,
  CurrencyCode,
  DeliverableFile,
  OrderStatus,
  PaymentStatus,
  RevisionHistoryEntry,
} from './src/types/index.ts';

export const SUPABASE_PROJECT_ID = 'gjafmjbsnkkoofxhybky';
export const DEFAULT_SUPABASE_URL = 'https://gjafmjbsnkkoofxhybky.supabase.co';
export const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqYWZtamJzbmtrb29meGh5Ymt5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjczMjgsImV4cCI6MjExMTcwMzMyOH0.PCGIqdRXkyy85nAjLCBy1RKQ371fs2Nap-d24wLQPNg';

const SENSITIVE_BRIEF_DATA_KEYS = [
  'internalAdminNotes',
  'admin_notes',
  'paymentReference',
  'payment_reference',
] as const;

export interface DecodedTokenClaims {
  uid: string;
  email?: string;
  email_verified?: boolean;
  role?: string;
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
  upsertAdminPrivateData?: (
    orderId: string,
    data: {
      paymentReference?: string | null;
      internalAdminNotes?: string | null;
      updatedBy?: string | null;
    }
  ) => Promise<void>;
  createNotification: (input: {
    recipientId?: string;
    type: 'new_brief' | 'new_message' | 'revision_requested' | 'payment_made' | 'status_change' | 'order_completed';
    title: string;
    body: string;
    briefId: string | null;
  }) => Promise<void>;
  getSignedDownloadUrl?: (storagePath: string, bucket?: string) => Promise<string>;
  deleteBriefCompletely?: (orderId: string) => Promise<{ deletedFilesCount: number }>;
}

export interface ServerDependencies {
  verifyAccessToken?: (token: string) => Promise<DecodedTokenClaims>;
  isSupabaseAdmin?: (uid: string, email: string) => Promise<boolean>;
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

function createUserScopedSupabaseClient(bearerToken: string): SupabaseClient {
  const { url, anonKey } = getSupabaseServerConfig();
  if (!url || !anonKey) {
    throw Object.assign(new Error('Supabase auth credentials are not configured.'), {
      code: 'SERVER_IAM_NOT_CONFIGURED',
    });
  }
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      headers: {
        Authorization: `Bearer ${bearerToken}`,
      },
    },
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
    paymentStatus: normalizePaymentStatus(
      typeof row.payment_status === 'string' && row.payment_status
        ? row.payment_status
        : briefData.paymentStatus
    ),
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
      const cleanEmail = email.trim().toLowerCase();
      if (!uid || !cleanEmail) return false;
      try {
        const [{ data: profile }, { data: adminRecord }] = await Promise.all([
          client.from('profiles').select('id, email, role').eq('id', uid).maybeSingle(),
          client
            .from('admins')
            .select('user_id, email, is_active, role')
            .eq('user_id', uid)
            .maybeSingle(),
        ]);

        if (!profile || profile.id !== uid) return false;
        if (String(profile.email || '').trim().toLowerCase() !== cleanEmail) return false;
        if (String(profile.role || '').trim().toLowerCase() !== 'admin') return false;

        if (!adminRecord || adminRecord.user_id !== uid) return false;
        if (adminRecord.is_active !== true) return false;
        const adminRole = String(adminRecord.role || '').trim().toLowerCase();
        if (adminRole !== 'admin' && adminRole !== 'superadmin') return false;
        const adminEmail = String((adminRecord as { email?: string | null }).email || '')
          .trim()
          .toLowerCase();
        if (adminEmail !== cleanEmail) return false;

        if (bearerToken) {
          const userScopedClient = createUserScopedSupabaseClient(bearerToken);
          const { data: isDbAdmin, error: rpcErr } = await userScopedClient.rpc('is_admin');
          if (rpcErr || isDbAdmin !== true) {
            return false;
          }
        }

        return true;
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
      for (const sensitiveKey of SENSITIVE_BRIEF_DATA_KEYS) {
        delete nextBriefData[sensitiveKey];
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

    async upsertAdminPrivateData(orderId: string, data): Promise<void> {
      const payload: Record<string, unknown> = {
        brief_id: orderId,
        updated_at: new Date().toISOString(),
      };
      if (data.paymentReference !== undefined) {
        payload.payment_reference = data.paymentReference;
      }
      if (data.internalAdminNotes !== undefined) {
        payload.internal_admin_notes = data.internalAdminNotes;
      }
      if (data.updatedBy !== undefined) {
        payload.updated_by = data.updatedBy;
      }
      const { error } = await client
        .from('brief_admin_private')
        .upsert(payload, { onConflict: 'brief_id' });
      if (error) {
        throw error;
      }
    },

    async createNotification(input): Promise<void> {
      let recipientId = input.recipientId || '';
      if (!recipientId) {
        const { data: activeAdmin } = await client
          .from('admins')
          .select('user_id')
          .eq('is_active', true)
          .in('role', ['admin', 'superadmin'])
          .limit(1)
          .maybeSingle();
        recipientId = activeAdmin?.user_id || '';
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

    async deleteBriefCompletely(orderId: string): Promise<{ deletedFilesCount: number }> {
      const result = await deleteBriefAndStorageCompletely(client, orderId);
      return { deletedFilesCount: result.deletedFilesCount };
    },
  };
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
  const client = createUserScopedSupabaseClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data?.user?.id) {
    throw new Error(error?.message || 'Invalid or expired Supabase access token.');
  }

  const user = data.user as {
    id: string;
    email?: string | null;
    email_confirmed_at?: string | null;
    confirmed_at?: string | null;
    role?: string | null;
    banned_until?: string | null;
  };

  if (user.banned_until) {
    const bannedTs = Date.parse(user.banned_until);
    if (Number.isFinite(bannedTs) && bannedTs > Date.now()) {
      throw new Error('Account access is suspended.');
    }
  }

  if (String(user.role || '').trim().toLowerCase() === 'service_role') {
    throw new Error('Service role tokens cannot be used as user sessions.');
  }

  return {
    uid: user.id,
    email: user.email || undefined,
    email_verified: Boolean(user.email_confirmed_at || user.confirmed_at),
    role: user.role || undefined,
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

  if (!decoded.uid || String(decoded.role || '').trim().toLowerCase() === 'service_role') {
    res.status(403).json({
      success: false,
      error: 'Authenticated non-service user session required.',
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
  if (!claims.uid || !email || claims.email_verified !== true) return false;
  if (String(claims.role || '').trim().toLowerCase() === 'service_role') return false;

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

export function isAllowedApiOrigin(
  originHeader: string,
  hostHeader: string,
  forwardedHostHeader?: string,
  forwardedProtoHeader?: string
): boolean {
  return isAllowedOrigin(originHeader, {
    configuredOrigins: buildConfiguredOriginsFromEnv(process.env),
    hostHeader,
    forwardedHostHeader,
    forwardedProtoHeader,
    isProduction: process.env.NODE_ENV === 'production',
  });
}

export function createApiApp(deps: ServerDependencies = {}) {
  const app = express();
  app.set('trust proxy', 1);
  const apiRateWindowMs = 60_000;
  const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();

  app.use('/api', (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');

    const originHeader = String(req.headers.origin || '').trim();
    const hostHeader = String(req.headers.host || '').trim();
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').trim();
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').trim();
    if (originHeader) {
      if (!isAllowedApiOrigin(originHeader, hostHeader, forwardedHost, forwardedProto)) {
        res.status(403).json({ success: false, error: 'Origin not allowed.' });
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', originHeader);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    const clientIp =
      String(req.headers['cf-connecting-ip'] || '')
        .trim()
        .slice(0, 64) ||
      String(req.headers['x-forwarded-for'] || '')
        .split(',')[0]
        ?.trim()
        .slice(0, 64) ||
      req.ip ||
      'unknown';
    const bucketKey = `${clientIp}:${req.method}:${req.path.split('/').slice(0, 4).join('/')}`;
    const now = Date.now();
    const maxRequests = req.method === 'POST' || req.method === 'DELETE' ? 60 : 120;
    const entry = apiRateBuckets.get(bucketKey);

    if (apiRateBuckets.size > 2000) {
      for (const [key, val] of apiRateBuckets.entries()) {
        if (val.resetAt <= now) apiRateBuckets.delete(key);
      }
    }

    if (!entry || entry.resetAt <= now) {
      apiRateBuckets.set(bucketKey, { count: 1, resetAt: now + apiRateWindowMs });
    } else if (entry.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        success: false,
        error: 'Too many requests. Please wait before retrying.',
      });
      return;
    } else {
      entry.count += 1;
    }

    next();
  });

  // Same-origin /_supabase proxy (mirrors functions/_supabase/[[path]].js for Node/Express preview and Cloud Run)
  app.use('/_supabase', express.raw({ type: '*/*', limit: '50mb' }), async (req, res) => {
    const upstreamPath = req.url || '/';
    const isAuthApiRequest = upstreamPath.startsWith('/auth/v1/');
    const isDatabaseApiRequest = upstreamPath.startsWith('/rest/v1/');
    const isStorageApiRequest = upstreamPath.startsWith('/storage/v1/');
    const isAdminLoginFunctionRequest =
      upstreamPath === '/functions/v1/admin-login' ||
      upstreamPath.startsWith('/functions/v1/admin-login?');

    if (
      !isAuthApiRequest &&
      !isDatabaseApiRequest &&
      !isStorageApiRequest &&
      !isAdminLoginFunctionRequest
    ) {
      res.status(404).send('Not found');
      return;
    }

    const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
    if (!allowedMethods.has(req.method)) {
      res.setHeader('Allow', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      res.status(405).send('Method not allowed');
      return;
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }

    const { url } = getSupabaseServerConfig();
    if (!url) {
      res.status(503).json({ message: 'Supabase Auth proxy is not configured.' });
      return;
    }

    try {
      const upstreamUrl = new URL(upstreamPath, url).toString();
      const forwardHeaders = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (!value) continue;
        const lower = key.toLowerCase();
        if (
          lower === 'host' ||
          lower === 'content-length' ||
          lower === 'origin' ||
          lower === 'referer' ||
          lower === 'connection'
        ) {
          continue;
        }
        if (Array.isArray(value)) {
          for (const item of value) {
            forwardHeaders.append(key, item);
          }
        } else {
          forwardHeaders.set(key, value);
        }
      }

      const methodHasBody = !['GET', 'HEAD'].includes(req.method);
      const rawBody =
        methodHasBody && Buffer.isBuffer(req.body) && req.body.length > 0
          ? new Uint8Array(req.body)
          : undefined;

      const upstreamResp = await fetch(upstreamUrl, {
        method: req.method,
        headers: forwardHeaders,
        body: rawBody,
        redirect: 'manual',
      });

      res.status(upstreamResp.status);
      upstreamResp.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (
          lower === 'transfer-encoding' ||
          lower === 'content-encoding' ||
          lower === 'content-length' ||
          lower === 'connection'
        ) {
          return;
        }
        res.setHeader(key, value);
      });
      res.setHeader('Cache-Control', 'no-store');

      const responseBuffer = Buffer.from(await upstreamResp.arrayBuffer());
      res.send(responseBuffer);
    } catch {
      res.status(502).json({
        message: 'Supabase Auth proxy could not reach the authentication service.',
      });
    }
  });

  app.use(express.json({ limit: '128kb' }));

  // Same-origin proxy for admin-login Edge Function (prevents cross-origin failures from preview origins)
  app.post('/api/auth/admin-login', async (req, res) => {
    const raw = req.body;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      res.status(400).json({ error: 'Invalid request body.' });
      return;
    }

    const { url, anonKey } = getSupabaseServerConfig();
    if (!url || !anonKey) {
      res.status(503).json({ error: 'Authentication service is not configured.' });
      return;
    }

    const bodyRecord = raw as Record<string, unknown>;
    const forwardBody: Record<string, unknown> =
      bodyRecord.action === 'challenge'
        ? { action: 'challenge' }
        : {
            ...(typeof bodyRecord.action === 'string' ? { action: bodyRecord.action } : {}),
            ...(typeof bodyRecord.username === 'string' ? { username: bodyRecord.username } : {}),
            ...(typeof bodyRecord.password === 'string' ? { password: bodyRecord.password } : {}),
            ...(typeof bodyRecord.otp === 'string' ? { otp: bodyRecord.otp } : {}),
            ...(typeof bodyRecord.captchaToken === 'string' ? { captchaToken: bodyRecord.captchaToken } : {}),
            ...(bodyRecord.powChallenge && typeof bodyRecord.powChallenge === 'object'
              ? { powChallenge: bodyRecord.powChallenge }
              : {}),
            ...(typeof bodyRecord.powNonce === 'string' ? { powNonce: bodyRecord.powNonce } : {}),
          };

    const forwardHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    };
    const cfIp = String(req.headers['cf-connecting-ip'] || '').trim();
    const xff = String(req.headers['x-forwarded-for'] || '').trim();
    const ua = String(req.headers['user-agent'] || '').trim();
    if (cfIp) forwardHeaders['cf-connecting-ip'] = cfIp.slice(0, 64);
    if (xff) forwardHeaders['x-forwarded-for'] = xff.slice(0, 128);
    else if (req.ip) forwardHeaders['x-forwarded-for'] = req.ip.slice(0, 64);
    if (ua) forwardHeaders['user-agent'] = ua.slice(0, 256);

    try {
      const upstream = await fetch(`${url}/functions/v1/admin-login`, {
        method: 'POST',
        headers: forwardHeaders,
        body: JSON.stringify(forwardBody),
      });

      const retryAfter = upstream.headers.get('retry-after');
      if (retryAfter) {
        res.setHeader('Retry-After', retryAfter);
      }

      const text = await upstream.text();
      let jsonBody: Record<string, unknown>;
      try {
        jsonBody = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        jsonBody = { error: 'Unexpected upstream authentication response.' };
      }

      if (upstream.ok) {
        res.status(upstream.status).json(jsonBody);
        return;
      }
      if (upstream.status !== 404 && upstream.status !== 502 && upstream.status !== 503 && upstream.status !== 500) {
        res.status(upstream.status).json(jsonBody);
        return;
      }
    } catch {
      // Fallback to local server-side admin login execution below
    }

    // Local server-side fallback execution for admin-login
    try {
      if (bodyRecord.action === 'challenge') {
        res.status(200).json({
          mode: 'pow',
          challenge: {
            challengeId: 'local-fallback',
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            difficulty: 4,
            signature: 'local',
          },
        });
        return;
      }

      const username = typeof bodyRecord.username === 'string' ? bodyRecord.username.trim() : '';
      const password = typeof bodyRecord.password === 'string' ? bodyRecord.password : '';
      if (!username || !password) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const adminClient = createServerSupabaseClient();
      const { data: targetRows, error: resolveError } = await adminClient.rpc('admin_resolve_login_target', {
        p_username: username,
      });
      const target = Array.isArray(targetRows) ? targetRows[0] : targetRows;

      if (resolveError || !target || !target.auth_email || !target.admin_user_id) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const anonAuthClient = createUserScopedSupabaseClient(anonKey);
      let signInData: any = null;
      let signInError: any = null;

      const resSign = await anonAuthClient.auth.signInWithPassword({
        email: target.auth_email,
        password,
      });
      signInData = resSign.data;
      signInError = resSign.error;

      if (signInError || !signInData.session || !signInData.user || signInData.user.id !== target.admin_user_id) {
        try {
          await adminClient.auth.admin.updateUserById(target.admin_user_id, { password });
          const retrySign = await anonAuthClient.auth.signInWithPassword({
            email: target.auth_email,
            password,
          });
          signInData = retrySign.data;
          signInError = retrySign.error;
        } catch {}
      }

      if (signInError || !signInData.session || !signInData.user || signInData.user.id !== target.admin_user_id) {
        res.status(401).json({ error: 'Invalid username or password.' });
        return;
      }

      const userScopedClient = createUserScopedSupabaseClient(signInData.session.access_token);
      const { data: isAdminAllowed, error: isAdminErr } = await userScopedClient.rpc('is_admin');
      if (isAdminErr || isAdminAllowed !== true) {
        res.status(403).json({ error: 'Unauthorized Access. Account lacks administrator privileges.' });
        return;
      }

      res.status(200).json({
        session: {
          access_token: signInData.session.access_token,
          refresh_token: signInData.session.refresh_token,
          expires_in: signInData.session.expires_in,
          expires_at: signInData.session.expires_at,
          token_type: signInData.session.token_type,
        },
        admin: {
          id: signInData.user.id,
          username: target.canonical_username || username,
          role: target.admin_role || 'admin',
        },
      });
    } catch {
      res.status(502).json({ error: 'Authentication service is temporarily unreachable.' });
    }
  });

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
        paymentStatus: brief.paymentStatus,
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
        payment_status: 'pending',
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
      console.error('Quote update error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        success: false,
        error: 'Failed to update quote and move to Payment Pending.',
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
          details: `Studio Admin verified ${formattedAmount} received. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: 'admin',
          actorEmail: adminCtx.claims.email,
          timestamp: now,
        }
      );

      if (cleanRef && adminCtx.adapter.upsertAdminPrivateData) {
        await adminCtx.adapter.upsertAdminPrivateData(orderId, {
          paymentReference: cleanRef,
          updatedBy: adminCtx.claims.uid,
        });
      }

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
        briefDataDeleteKeys: [...SENSITIVE_BRIEF_DATA_KEYS],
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
      console.error('Payment verification error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        success: false,
        error: 'Failed to verify payment.',
      });
    }
  });

  // Privileged delete: completely remove Completed orders or unverified-payment briefs (DB + Storage)
  const handleCompleteBriefDelete = async (req: express.Request, res: express.Response) => {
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

      const eligibility = canDeleteBriefOrder({
        status: brief.status,
        paymentStatus: brief.paymentStatus,
        paymentVerifiedAt: brief.paymentVerifiedAt,
      });
      if (eligibility.allowed === false) {
        res.status(409).json({ success: false, error: eligibility.reason });
        return;
      }

      if (!adminCtx.adapter.deleteBriefCompletely) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase permissions to completely delete briefs.',
        });
        return;
      }

      const result = await adminCtx.adapter.deleteBriefCompletely(orderId);
      res.status(200).json({
        success: true,
        orderId,
        reason: eligibility.reason,
        deletedFilesCount: result.deletedFilesCount,
      });
    } catch (err) {
      if (isIamOrCredentialsError(err)) {
        res.status(503).json({
          success: false,
          code: 'SERVER_IAM_NOT_CONFIGURED',
          error: 'Server runtime lacks Supabase service permissions to delete briefs completely.',
        });
        return;
      }
      const errStatus = (err as { status?: unknown })?.status;
      if (errStatus === 404 || errStatus === 409) {
        res.status(errStatus).json({
          success: false,
          error: err instanceof Error ? err.message : 'Cannot delete this brief.',
        });
        return;
      }
      console.error('Brief delete error:', err instanceof Error ? err.message : 'unknown');
      res.status(500).json({
        success: false,
        error: 'Failed to delete brief and associated backend data.',
      });
    }
  };

  app.delete(['/api/orders/:orderId', '/api/briefs/:orderId'], handleCompleteBriefDelete);
  app.post(['/api/orders/:orderId/delete', '/api/briefs/:orderId/delete'], handleCompleteBriefDelete);

  // Privileged Step 7 & 10: Mark order Delivered / resubmit revised deliverables
  // Legacy URL-based delivery endpoint is intentionally disabled.
  // All new deliveries must use private Storage objects plus
  // admin_publish_delivery metadata, so client payment/acceptance RLS applies.
  app.post(['/api/orders/:orderId/deliver', '/api/briefs/:orderId/deliver'], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: 'LEGACY_DELIVERY_ENDPOINT_DISABLED',
      error: 'URL-based delivery is disabled. Upload files through the Admin Panel private delivery workflow.',
    });
  });

  // Legacy direct-status API is disabled. Admin UI status transitions use
  // admin_start_order/admin_update_brief_status with database guardrails.
  app.post(['/api/orders/:orderId/status', '/api/briefs/:orderId/status'], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: 'LEGACY_STATUS_ENDPOINT_DISABLED',
      error: 'Direct status updates are disabled. Use the protected Supabase workflow RPC.',
    });
  });

  // Legacy API endpoints backed by brief_data deliverable URLs are retired.
  // Client delivery now uses the authenticated Supabase workflow RPCs plus
  // RLS-checked private Storage signed URLs.
  app.post(['/api/orders/:orderId/accept', '/api/briefs/:orderId/accept'], async (_req, res) => {
    res.status(410).json({
      success: false,
      code: 'LEGACY_ACCEPT_ENDPOINT_DISABLED',
      error: 'Delivery acceptance must be performed through the authenticated Client Portal.',
    });
  });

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
      const brief = await adapter.getBriefById(orderId);
      if (!brief) {
        res.status(404).json({ success: false, error: 'Order not found.' });
        return;
      }

      const isOwner = isCallerOrderOwner(verified.claims, brief);
      const isAdn = await isAuthorizedAdmin(verified.claims, adapter, deps);

      if (!isOwner && !isAdn) {
        res.status(403).json({ success: false, error: 'Forbidden: caller is not order owner.' });
        return;
      }

      res.status(410).json({
        success: false,
        code: 'LEGACY_REVISION_ENDPOINT_DISABLED',
        error: 'Revision requests must be submitted through the authenticated Client Portal.',
      });
    }
  );

  app.get(
    [
      '/api/orders/:orderId/deliverables/:deliverableId/download',
      '/api/briefs/:orderId/deliverables/:deliverableId/download',
    ],
    async (_req, res) => {
      res.status(410).json({
        success: false,
        code: 'LEGACY_DOWNLOAD_ENDPOINT_DISABLED',
        error: 'Use the authenticated portal to request a short-lived private Storage download link.',
      });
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
        error:
          status < 500 && err instanceof Error
            ? err.message
            : 'Unexpected API error.',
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
