import express from 'express';
import path from 'path';
import { pathToFileURL } from 'url';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import {
  appendActivityEvent,
  appendDeliverablesUnique,
  canEditDeliveryAndRevisions,
  formatCurrency,
  getAdminInviteLookupId,
  inferDeliverableFileNameFromUrl,
  inferDeliverableFileType,
  isPaymentCleared,
  isSafeExternalUrl,
  isValidEmail,
  isValidHttpsUrl,
  isValidOrderStoragePath,
  normalizeCurrency,
  normalizeEmail,
  normalizeOrderStatus,
  resolveOpenRevisions,
  validateDeliverablesAndProofInput,
  validateDeliveryTime,
  validateNumberOfRevisions,
  validatePaymentRequestInput,
  validatePaymentVerification,
  validateReviewNote,
  validateStatusTransition,
} from './src/lib/validation.ts';
import {
  DEFAULT_PORTAL_URL,
  buildStatusNotificationEmail,
  resolveEmailNotificationStage,
  sendEmailViaEmailJS,
  sendEmailViaSendGrid,
} from './functions/src/statusEmailNotifier.ts';
import type { ActivityLogEntry, DeliverableFile, Order, OrderStatus, PaymentStatus, RevisionHistoryEntry } from './src/types/index.ts';

export const PRIMARY_ADMIN_EMAIL = 'txrespect6@gmail.com';
export const SHARED_DATABASE_ID = 'ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26';
export const ADMIN_DATABASE_ID = SHARED_DATABASE_ID;
const STORAGE_BUCKET = 'round-benefit-5zp2g.firebasestorage.app';

const firebaseAdminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: 'round-benefit-5zp2g', storageBucket: STORAGE_BUCKET });

export interface DecodedTokenClaims {
  uid: string;
  email?: string;
  email_verified?: boolean;
}

export interface ServerDocRefLike {
  id: string;
  get: () => Promise<AdminLookupDocSnapshot>;
  update: (data: Record<string, unknown>) => Promise<unknown>;
  set: (data: Record<string, unknown>, options?: { merge?: boolean }) => Promise<unknown>;
}

export interface ServerFirestoreLike extends AdminLookupFirestore {
  collection: (name: string) => {
    doc: (id: string) => ServerDocRefLike;
  };
}

export interface ServerDependencies {
  verifyIdToken?: (token: string) => Promise<DecodedTokenClaims>;
  isFirestoreAdmin?: (uid: string, email: string) => Promise<boolean>;
  allowedAdminEmails?: string[];
  adminDb?: ServerFirestoreLike;
  getSignedDownloadUrl?: (storagePath: string) => Promise<string>;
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

export interface AdminLookupDocSnapshot {
  exists: boolean;
  id?: string;
  data?: () => Record<string, unknown> | undefined;
}

export interface AdminLookupFirestore {
  collection: (name: string) => {
    doc: (id: string) => {
      get: () => Promise<AdminLookupDocSnapshot>;
    };
  };
}

export async function checkFirestoreAdminRecord(
  adminDb: AdminLookupFirestore,
  uid: string,
  email: string
): Promise<boolean> {
  const normalizedEmail = getAdminInviteLookupId(email);
  if (!uid || !normalizedEmail) {
    return false;
  }

  const [adminDoc, inviteDoc] = await Promise.all([
    adminDb.collection('admins').doc(uid).get(),
    adminDb.collection('adminInvites').doc(normalizedEmail).get(),
  ]);

  if (adminDoc.exists) {
    const adminData = adminDoc.data?.();
    const role = adminData?.role;
    if (role === 'superadmin' || role === 'admin' || role === 'designer') {
      return true;
    }
  }

  if (inviteDoc.exists) {
    const inviteData = inviteDoc.data?.();
    const inviteRole = inviteData?.role;
    const inviteEmail = typeof inviteData?.email === 'string' ? normalizeEmail(inviteData.email) : '';
    if (
      (inviteRole === 'admin' || inviteRole === 'designer') &&
      (!inviteEmail || inviteEmail === normalizedEmail)
    ) {
      return true;
    }
  }

  return false;
}

function getDefaultAdminDb(): ServerFirestoreLike {
  return getFirestore(firebaseAdminApp, ADMIN_DATABASE_ID) as unknown as ServerFirestoreLike;
}

function isIamOrCredentialsError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 7 ||
    code === 16 ||
    code === 'permission-denied' ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('Could not refresh access token') ||
    msg.includes('iam.serviceAccounts.signBlob')
  );
}

async function defaultIsFirestoreAdmin(uid: string, email: string): Promise<boolean> {
  try {
    const adminDb = getDefaultAdminDb();
    return await checkFirestoreAdminRecord(adminDb, uid, email);
  } catch {
    return false;
  }
}

async function resolveDefaultSignedDownloadUrl(storagePath: string): Promise<string> {
  const bucket = getStorage(firebaseAdminApp).bucket(STORAGE_BUCKET);
  const file = bucket.file(storagePath);
  const [signedUrl] = await file.getSignedUrl({
    version: 'v4',
    action: 'read',
    expires: Date.now() + 5 * 60 * 1000,
  });
  return signedUrl;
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

async function verifyBearerTokenClaims(
  req: express.Request,
  res: express.Response,
  deps: ServerDependencies = {}
): Promise<DecodedTokenClaims | null> {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (!token) {
    res.status(401).json({
      success: false,
      error: 'Missing Bearer Firebase ID token.',
    });
    return null;
  }

  let decoded: DecodedTokenClaims;
  try {
    const verifyFn =
      deps.verifyIdToken || ((idToken: string) => getAuth(firebaseAdminApp).verifyIdToken(idToken));
    decoded = await verifyFn(token);
  } catch {
    res.status(401).json({
      success: false,
      error: 'Invalid or expired Firebase ID token.',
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

  return { ...decoded, email };
}

async function isAuthorizedAdmin(
  decoded: DecodedTokenClaims,
  deps: ServerDependencies = {}
): Promise<boolean> {
  const email = (decoded.email || '').trim().toLowerCase();
  if (!email) return false;
  const allowedEmails = resolveAllowedAdminEmails(deps.allowedAdminEmails);
  if (allowedEmails.has(email)) return true;
  if (deps.isFirestoreAdmin) {
    return deps.isFirestoreAdmin(decoded.uid, email);
  }
  if (deps.adminDb) {
    try {
      return await checkFirestoreAdminRecord(deps.adminDb, decoded.uid, email);
    } catch {
      return false;
    }
  }
  return defaultIsFirestoreAdmin(decoded.uid, email);
}

async function verifyBearerAdminToken(
  req: express.Request,
  res: express.Response,
  deps: ServerDependencies = {}
): Promise<DecodedTokenClaims | null> {
  const decoded = await verifyBearerTokenClaims(req, res, deps);
  if (!decoded) return null;

  const authorized = await isAuthorizedAdmin(decoded, deps);
  if (!authorized) {
    res.status(403).json({
      success: false,
      error: 'Forbidden: authorized studio admin access required.',
    });
    return null;
  }

  return decoded;
}

async function loadOrderDocument(
  adminDb: ServerFirestoreLike,
  orderId: string
): Promise<{ ref: ServerDocRefLike; data: Record<string, unknown>; collectionName: 'orders' | 'briefs' } | null> {
  const briefsRef = adminDb.collection('briefs').doc(orderId);
  const briefsSnap = await briefsRef.get();
  if (briefsSnap.exists) {
    return {
      ref: briefsRef,
      data: (briefsSnap.data?.() || {}) as Record<string, unknown>,
      collectionName: 'briefs',
    };
  }

  const ordersRef = adminDb.collection('orders').doc(orderId);
  const ordersSnap = await ordersRef.get();
  if (ordersSnap.exists) {
    return {
      ref: ordersRef,
      data: (ordersSnap.data?.() || {}) as Record<string, unknown>,
      collectionName: 'orders',
    };
  }

  return null;
}

function isValidOrderIdParam(orderId: string): boolean {
  return /^[a-zA-Z0-9_\-]{1,128}$/.test(orderId);
}

async function writeServerAdminNotification(
  adminDb: ServerFirestoreLike,
  params: {
    docId: string;
    type: 'new_brief' | 'new_message' | 'revision_requested' | 'payment_made' | 'status_change' | 'order_completed';
    title: string;
    message: string;
    orderId: string;
    orderNumber: string;
  }
) {
  const safeId = params.docId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  await adminDb
    .collection('notifications')
    .doc(safeId)
    .set(
      {
        type: params.type,
        title: params.title.slice(0, 128),
        message: params.message.slice(0, 500),
        orderId: params.orderId.slice(0, 128),
        orderNumber: params.orderNumber.slice(0, 32),
        read: false,
        createdAt: new Date().toISOString(),
      },
      { merge: false }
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
    `<p>Press Ready Art Studio</p>`,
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
      'Email provider is not configured. Missing SENDGRID_API_KEY (or MAILGUN_API_KEY + MAILGUN_DOMAIN) in environment variables. Brief created successfully in Firestore, but automated email dispatch is disabled until a provider is configured.',
  };
}

export function createApiApp(deps: ServerDependencies = {}) {
  const app = express();
  app.use(express.json({ limit: '128kb' }));

  // Protected synchronization architecture & capability status endpoint
  app.get('/api/sync/status', async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

    res.status(200).json({
      success: true,
      architecture: 'single_database_shared_canonical',
      databaseId: ADMIN_DATABASE_ID,
      canonicalCollection: 'briefs',
      legacyCollection: 'orders',
      checkedAt: new Date().toISOString(),
    });
  });

  // Protected sync trigger endpoint
  app.post('/api/sync/trigger', async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

    res.status(200).json({
      success: true,
      architecture: 'single_database_shared_canonical',
      databaseId: ADMIN_DATABASE_ID,
      canonicalCollection: 'briefs',
      message:
        'Single shared Firestore database architecture on ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26. Client Website and Admin Panel connect directly to canonical /briefs.',
    });
  });

  // Privileged Step 3-4: Set price, delivery time, revision allowance, optional external payment link -> Payment Pending
  app.post(['/api/orders/:orderId/quote-update', '/api/briefs/:orderId/quote-update'], async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = (typeof existingData.paymentStatus === 'string'
        ? existingData.paymentStatus
        : 'Unquoted') as PaymentStatus;
      const amount = Number(raw.amount);
      const currency = normalizeCurrency(raw.currency);
      const paymentLink = typeof raw.paymentLink === 'string' ? raw.paymentLink.trim() : '';
      const deliveryTime = typeof raw.deliveryTime === 'string' ? raw.deliveryTime : undefined;
      const numberOfRevisions = raw.numberOfRevisions as string | number | null | undefined;

      const check = validatePaymentRequestInput({
        amount,
        currency,
        paymentLink,
        orderStatus: currentStatus,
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
          : ({ valid: true, value: String(existingData.turnaroundUrgency || '') } as const);
      if (dtCheck.valid === false) {
        res.status(400).json({ success: false, error: dtCheck.error });
        return;
      }

      const revCheck =
        numberOfRevisions !== undefined
          ? validateNumberOfRevisions(numberOfRevisions)
          : ({
              valid: true,
              value:
                typeof existingData.numberOfRevisions === 'number'
                  ? existingData.numberOfRevisions
                  : null,
            } as const);
      if (revCheck.valid === false) {
        res.status(400).json({ success: false, error: revCheck.error });
        return;
      }

      const deliveryChanged =
        deliveryTime !== undefined && dtCheck.value !== String(existingData.turnaroundUrgency || '');
      const revisionsChanged =
        numberOfRevisions !== undefined &&
        (revCheck.value ?? undefined) !== existingData.numberOfRevisions;

      if (deliveryChanged || revisionsChanged) {
        const lockCheck = canEditDeliveryAndRevisions({
          status: currentStatus,
          paymentStatus: currentPaymentStatus,
          deliveryRevisionsUnlocked: Boolean(existingData.deliveryRevisionsUnlocked),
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
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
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
        existingData.activityHistory as ActivityLogEntry[] | undefined,
        {
          eventKey: `payment_requested_${orderId}_${now}`,
          action: 'Quote & Payment Pending Updated',
          details: `Updated fee to ${formattedAmount}${
            paymentLink ? ' with verified HTTPS external payment link' : ' (no external payment link)'
          }.${summaryParts.length ? ` (${summaryParts.join(' · ')})` : ''}${
            cleanReviewNotes ? ` Note: "${cleanReviewNotes}"` : ''
          }`,
          actorRole: 'admin',
          actorEmail: admin.email,
          timestamp: now,
        }
      );

      const updatePayload: Record<string, unknown> = {
        quoteAmount: Math.round(amount * 100) / 100,
        amount: Math.round(amount * 100) / 100,
        currency,
        quoteBreakdown: cleanBreakdown,
        paymentLink,
        paymentUrl: paymentLink,
        paymentInstructions: cleanInstructions,
        paymentStatus: 'Pending Payment',
        paymentRequestedAt: now,
        paymentRequestedBy: admin.email || 'Admin',
        status: 'Payment Pending',
        clientNotification: {
          type: 'payment_pending',
          title: `Quote ready for ${orderNumber}`,
          message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
          createdAt: now,
        },
        activityHistory: updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };

      if (deliveryTime !== undefined) {
        updatePayload.turnaroundUrgency = dtCheck.value;
        updatePayload.deliveryTime = dtCheck.value;
      }
      if (numberOfRevisions !== undefined) {
        updatePayload.numberOfRevisions =
          revCheck.value !== null
            ? revCheck.value
            : deps.adminDb
            ? null
            : FieldValue.delete();
      }
      if (cleanReviewNotes) {
        updatePayload.reviewNotes = cleanReviewNotes;
        updatePayload.clientReviewUpdate = cleanReviewNotes;
        updatePayload.reviewRecordedAt = now;
        updatePayload.reviewRecordedBy = admin.email || 'Admin';
      }

      await found.ref.update(updatePayload);
      await writeServerAdminNotification(adminDb, {
        docId: `status_change_${orderId}_pay_req_${now}`,
        type: 'status_change',
        title: `Order ${orderNumber} moved to Payment Pending`,
        message: `Quote updated to ${formattedAmount}${paymentLink ? ' with external payment link' : ''}.`,
        orderId,
        orderNumber,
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
          error: 'Server runtime lacks Cloud Datastore IAM permissions for direct Firestore writes.',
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
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = (typeof existingData.paymentStatus === 'string'
        ? existingData.paymentStatus
        : 'Unquoted') as PaymentStatus;
      const quoteAmount = Number(existingData.quoteAmount ?? existingData.amount ?? 0);

      const check = validatePaymentVerification({
        status: currentStatus,
        paymentStatus: currentPaymentStatus,
        quoteAmount,
      });
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const raw = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const cleanRef =
        typeof raw.paymentReference === 'string' ? raw.paymentReference.trim().slice(0, 128) : '';
      const currency = normalizeCurrency(existingData.currency);
      const formattedAmount = formatCurrency(quoteAmount, currency);
      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const now = new Date().toISOString();

      const updatedHistory = appendActivityEvent(
        existingData.activityHistory as ActivityLogEntry[] | undefined,
        {
          eventKey: `payment_verified_${orderId}`,
          action: 'Payment Manually Verified',
          details: `Admin ${admin.email || 'Studio Admin'} verified ${formattedAmount} received${
            cleanRef ? ` (Ref: ${cleanRef})` : ''
          }. Order moved to In Progress and Delivery & Revisions locked.`,
          actorRole: 'admin',
          actorEmail: admin.email,
          timestamp: now,
        }
      );

      await found.ref.update({
        paymentStatus: 'Paid',
        paymentVerifiedAt: now,
        paymentVerifiedBy: admin.email || 'Admin',
        paymentReference: cleanRef,
        deliveryRevisionsUnlocked: false,
        status: 'In Progress',
        clientNotification: {
          type: 'payment_verified',
          title: `Payment verified for ${orderNumber}`,
          message: `Payment of ${formattedAmount} confirmed. Artwork production is now In Progress.`,
          createdAt: now,
        },
        activityHistory: updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      });

      await writeServerAdminNotification(adminDb, {
        docId: `payment_made_${orderId}_payment_verified`,
        type: 'payment_made',
        title: `Payment verified for ${orderNumber}`,
        message: `Admin confirmed ${formattedAmount}. Production started (In Progress).`,
        orderId,
        orderNumber,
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
          error: 'Server runtime lacks Cloud Datastore IAM permissions for manual payment verification.',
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
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

    const { orderId } = req.params;
    if (!isValidOrderIdParam(orderId)) {
      res.status(400).json({ success: false, error: 'Invalid orderId.' });
      return;
    }

    const adminDb = deps.adminDb || getDefaultAdminDb();
    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = (typeof existingData.paymentStatus === 'string'
        ? existingData.paymentStatus
        : 'Unquoted') as PaymentStatus;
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

      const check = validateDeliverablesAndProofInput({
        order: {
          status: currentStatus,
          paymentStatus: currentPaymentStatus,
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
      const paymentCleared = isPaymentCleared(currentPaymentStatus);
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
            uploadedBy: admin.email || 'Admin',
            notes: 'Final Print-Ready File',
          });
        });
      }

      const mergedDeliverables =
        extraDeliverables.length > 0
          ? appendDeliverablesUnique(mergedFromIncoming, extraDeliverables)
          : mergedFromIncoming;
      const nextStatus: OrderStatus = setReadyForReview ? 'Delivered' : currentStatus;
      const resolutionNotes =
        typeof raw.resolutionNotes === 'string' ? raw.resolutionNotes.trim().slice(0, 500) : undefined;
      const existingRevisions = Array.isArray(existingData.revisionHistory)
        ? (existingData.revisionHistory as RevisionHistoryEntry[])
        : [];
      const nextRevisions =
        setReadyForReview && currentStatus === 'In Revision'
          ? resolveOpenRevisions(existingRevisions, admin.email || 'Admin', resolutionNotes)
          : existingRevisions;

      const orderNumber = String(existingData.orderNumber || existingData.briefNumber || orderId);
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory as ActivityLogEntry[] | undefined,
        {
          action:
            setReadyForReview && currentStatus === 'In Revision'
              ? 'Revised Delivery Sent'
              : setReadyForReview
              ? 'Order Marked Delivered'
              : 'Deliverables & Proof Updated',
          details: setReadyForReview
            ? `Watermarked proof preview and deliverables published for client review (${orderNumber}).`
            : `Deliverables & proof metadata saved for ${orderNumber}.`,
          actorRole: 'admin',
          actorEmail: admin.email,
          timestamp: now,
        }
      );

      const updatePayload: Record<string, unknown> = {
        deliverables: mergedDeliverables,
        finalPrintReadyUrls: paymentCleared ? check.finalPrintReadyUrls : [],
        revisionHistory: nextRevisions,
        status: nextStatus,
        activityHistory: updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };

      if (check.watermarkedProofUrl) {
        updatePayload.watermarkedProofUrl = check.watermarkedProofUrl;
      }
      if (typeof raw.watermarkedProofStoragePath === 'string' && raw.watermarkedProofStoragePath.trim()) {
        updatePayload.watermarkedProofStoragePath = raw.watermarkedProofStoragePath.trim();
      }
      if (check.proofUrl !== undefined) {
        updatePayload.proofUrl = check.proofUrl;
      }
      if (check.finalFilesUrl !== undefined && paymentCleared) {
        updatePayload.finalFilesUrl = check.finalFilesUrl;
      }
      if (setReadyForReview) {
        updatePayload.proofReadyAt = now;
        updatePayload.clientNotification = {
          type: 'order_delivered',
          title: `Proof ready for review: ${orderNumber}`,
          message:
            'Your watermarked delivery preview is ready. Review and accept delivery or request a revision.',
          createdAt: now,
        };
      }

      await found.ref.update(updatePayload);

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
          error: 'Server runtime lacks Cloud Datastore IAM permissions for delivery updates.',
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
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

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
    const adminDb = deps.adminDb || getDefaultAdminDb();

    try {
      const found = await loadOrderDocument(adminDb, orderId);
      if (!found) {
        res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
        return;
      }

      const existingData = found.data;
      const currentStatus = normalizeOrderStatus(existingData.status);
      const currentPaymentStatus = (typeof existingData.paymentStatus === 'string'
        ? existingData.paymentStatus
        : 'Unquoted') as PaymentStatus;

      const check = validateStatusTransition(currentStatus, targetStatus, currentPaymentStatus);
      if (check.valid === false) {
        res.status(400).json({ success: false, error: check.error });
        return;
      }

      const now = new Date().toISOString();
      const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, 2000) : undefined;
      const updatedHistory = appendActivityEvent(
        existingData.activityHistory as ActivityLogEntry[] | undefined,
        {
          action: `Status Changed to ${targetStatus}`,
          details: `Order moved from ${currentStatus} to ${targetStatus}.${note ? ` Note: ${note}` : ''}`,
          actorRole: 'admin',
          actorEmail: admin.email,
          timestamp: now,
        }
      );

      const updatePayload: Record<string, unknown> = {
        status: targetStatus,
        activityHistory: updatedHistory,
        updatedAt: now,
        lastSyncedBy: 'admin_panel',
      };
      if (note !== undefined) {
        updatePayload.internalAdminNotes = note;
      }

      await found.ref.update(updatePayload);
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
          error: 'Server runtime lacks Cloud Datastore IAM permissions for status transition.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to update order status.',
      });
    }
  });

  // Privileged Step 11: Sensitive final deliverable download authorization & signed URL broker
  app.get(
    [
      '/api/orders/:orderId/deliverables/:deliverableId/download',
      '/api/briefs/:orderId/deliverables/:deliverableId/download',
    ],
    async (req, res) => {
      const claims = await verifyBearerTokenClaims(req, res, deps);
      if (!claims) return;

      const { orderId, deliverableId } = req.params;
      if (!isValidOrderIdParam(orderId) || !isValidOrderIdParam(deliverableId)) {
        res.status(400).json({ success: false, error: 'Invalid orderId or deliverableId.' });
        return;
      }

      const adminDb = deps.adminDb || getDefaultAdminDb();
      try {
        const callerIsAdmin = await isAuthorizedAdmin(claims, deps);
        const found = await loadOrderDocument(adminDb, orderId);
        if (!found) {
          res.status(404).json({ success: false, error: `Order ${orderId} not found.` });
          return;
        }

        const orderData = found.data;
        const clientEmail =
          typeof orderData.clientEmail === 'string'
            ? orderData.clientEmail.trim().toLowerCase()
            : typeof orderData.email === 'string'
            ? orderData.email.trim().toLowerCase()
            : '';
        const clientUid = typeof orderData.clientUid === 'string' ? orderData.clientUid.trim() : '';
        const callerIsOwner =
          Boolean(claims.email && clientEmail && claims.email === clientEmail) ||
          Boolean(claims.uid && clientUid && claims.uid === clientUid);

      if (!callerIsAdmin && !callerIsOwner) {
        res.status(403).json({
          success: false,
          error: 'Forbidden: you do not have access to this order.',
        });
        return;
      }

      const paymentCleared = isPaymentCleared(
        typeof orderData.paymentStatus === 'string' ? orderData.paymentStatus : ''
      );
      const orderStatus = normalizeOrderStatus(orderData.status);
      const hasAcceptedAt =
        typeof orderData.acceptedAt === 'string'
          ? orderData.acceptedAt.trim() !== ''
          : Boolean(orderData.acceptedAt);
      const unlocked = paymentCleared && (orderStatus === 'Completed' || hasAcceptedAt);

      if (!unlocked) {
        res.status(403).json({
          success: false,
          code: 'DOWNLOAD_LOCKED',
          error:
            'Final unwatermarked deliverable downloads remain locked until payment is verified AND the client accepts final delivery.',
        });
        return;
      }

      const deliverables = Array.isArray(orderData.deliverables)
        ? (orderData.deliverables as Array<Record<string, unknown>>)
        : [];
      const target = deliverables.find((item) => item && item.id === deliverableId);
      if (!target) {
        res.status(404).json({ success: false, error: `Deliverable ${deliverableId} not found.` });
        return;
      }

      const storagePath = typeof target.storagePath === 'string' ? target.storagePath.trim() : '';
      const fallbackUrl = typeof target.url === 'string' ? target.url.trim() : '';
      const fileName = typeof target.name === 'string' ? target.name : 'deliverable';

      if (isValidOrderStoragePath(storagePath)) {
        try {
          const signFn = deps.getSignedDownloadUrl || resolveDefaultSignedDownloadUrl;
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
                error:
                  'Server runtime requires roles/iam.serviceAccountTokenCreator to mint signed Storage download URLs.',
              });
              return;
            }
            throw signErr;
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
          error: 'Server runtime lacks Cloud Datastore IAM permissions for deliverable verification.',
        });
        return;
      }
      res.status(500).json({
        success: false,
        error: err instanceof Error ? err.message : 'Failed to authorize deliverable download.',
      });
    }
  });

  // Protected brief invitation email dispatch endpoint (requires authorized studio admin and real email provider)
  app.post('/api/briefs/send-invitation', async (req, res) => {
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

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
    const admin = await verifyBearerAdminToken(req, res, deps);
    if (!admin) return;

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

  const configuredPort = Number.parseInt(process.env.PORT || '3000', 10);
  const port = Number.isFinite(configuredPort) && configuredPort > 0 ? configuredPort : 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${port}`);
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint && process.env.VITEST !== 'true') {
  startServer();
}
