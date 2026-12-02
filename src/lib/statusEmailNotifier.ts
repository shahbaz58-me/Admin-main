export type EmailNotificationStage = 'Ready for Review' | 'Complete';

export type EmailDeliveryProvider = 'emailjs' | 'sendgrid';

export type EmailDeliveryMode = 'auto' | 'emailjs' | 'sendgrid';

export const DEFAULT_PORTAL_URL = 'https://pressreadyart.com';

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  headers?: {
    get: (name: string) => string | null;
  };
}

export type FetchLike = (
  input: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
) => Promise<FetchResponseLike>;

function cleanString(value: unknown, maxLength?: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isValidRecipientEmail(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed.length > 128) return false;
  return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(trimmed);
}

export function resolveEmailNotificationStage(
  rawStatus: unknown
): EmailNotificationStage | null {
  if (typeof rawStatus !== 'string') return null;
  const normalized = rawStatus
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ');

  switch (normalized) {
    case 'ready for review':
    case 'delivered':
      return 'Ready for Review';
    case 'complete':
    case 'completed':
    case 'order completed':
      return 'Complete';
    default:
      return null;
  }
}

export function resolveEmailDeliveryMode(rawMode: unknown): EmailDeliveryMode {
  const normalized = cleanString(rawMode, 32).toLowerCase();
  if (normalized === 'emailjs') return 'emailjs';
  if (normalized === 'sendgrid') return 'sendgrid';
  return 'auto';
}

export interface EmailProviderEnv {
  EMAIL_DELIVERY_PROVIDER?: string;
  EMAILJS_SERVICE_ID?: string;
  EMAILJS_TEMPLATE_ID?: string;
  EMAILJS_PUBLIC_KEY?: string;
  EMAILJS_PRIVATE_KEY?: string;
  SENDGRID_API_KEY?: string;
}

export function hasEmailJsCredentials(env: EmailProviderEnv): boolean {
  return Boolean(
    env.EMAILJS_SERVICE_ID?.trim() &&
      env.EMAILJS_TEMPLATE_ID?.trim() &&
      env.EMAILJS_PUBLIC_KEY?.trim()
  );
}

export function resolveEmailProvider(
  env: EmailProviderEnv
): { provider: EmailDeliveryProvider } | { provider: null; error: string } {
  const mode = resolveEmailDeliveryMode(env.EMAIL_DELIVERY_PROVIDER);
  const hasEmailJs = hasEmailJsCredentials(env);
  const hasSendGridKey = Boolean(env.SENDGRID_API_KEY?.trim());

  if (mode === 'emailjs') {
    if (!hasEmailJs) {
      return {
        provider: null,
        error:
          'EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, and EMAILJS_PUBLIC_KEY are required when EMAIL_DELIVERY_PROVIDER is set to emailjs.',
      };
    }
    return { provider: 'emailjs' };
  }

  if (mode === 'sendgrid') {
    if (!hasSendGridKey) {
      return {
        provider: null,
        error:
          'SENDGRID_API_KEY is required when EMAIL_DELIVERY_PROVIDER is set to sendgrid.',
      };
    }
    return { provider: 'sendgrid' };
  }

  if (hasEmailJs) {
    return { provider: 'emailjs' };
  }
  if (hasSendGridKey) {
    return { provider: 'sendgrid' };
  }
  return {
    provider: null,
    error: 'No email delivery provider configured (EmailJS or SendGrid).',
  };
}

function resolveSafeHttpsUrl(rawUrl: unknown, fallback = DEFAULT_PORTAL_URL): string {
  if (typeof rawUrl === 'string') {
    const trimmed = rawUrl.trim();
    if (trimmed && trimmed.length <= 2048) {
      try {
        const parsed = new URL(trimmed);
        if (
          parsed.protocol === 'https:' &&
          Boolean(parsed.hostname) &&
          parsed.hostname.includes('.')
        ) {
          return parsed.pathname === '/' && !parsed.search && !parsed.hash
            ? parsed.origin
            : parsed.toString();
        }
      } catch {
        // Use fallback below
      }
    }
  }
  return fallback;
}

export interface EmailJsTemplateParams {
  to_email: string;
  client_email: string;
  to_name: string;
  client_name: string;
  order_id: string;
  order_number: string;
  design_name: string;
  project_name: string;
  status: EmailNotificationStage;
  status_label: EmailNotificationStage;
  subject: string;
  status_message: string;
  message: string;
  portal_url: string;
  project_url: string;
  deliverable_count: number;
  from_name: string;
  reply_to: string;
}

export interface BuiltStatusEmail {
  to: string;
  from: string;
  subject: string;
  statusMessage: string;
  portalUrl: string;
  text: string;
  html: string;
  orderNumber: string;
  clientName: string;
  designName: string;
  templateParams: EmailJsTemplateParams;
}

export function buildStatusNotificationEmail(params: {
  orderId: string;
  orderData: Record<string, unknown>;
  stage: EmailNotificationStage;
  portalUrl?: string;
  fromEmail?: string;
}): BuiltStatusEmail | null {
  const rawEmail = params.orderData.clientEmail ?? params.orderData.email;
  const to = cleanString(rawEmail, 128).toLowerCase();
  if (!isValidRecipientEmail(to)) {
    return null;
  }

  const rawFrom = cleanString(params.fromEmail, 128).toLowerCase();
  const from = isValidRecipientEmail(rawFrom) ? rawFrom : 'no-reply@pressreadyart.com';

  const orderNumber =
    cleanString(params.orderData.orderNumber || params.orderData.briefNumber, 32) ||
    `PRA-${params.orderId.substring(0, 4).toUpperCase()}`;
  const clientName =
    cleanString(
      params.orderData.clientName ||
        params.orderData.name ||
        params.orderData.fullName,
      100
    ) || 'Client';
  const designName =
    cleanString(
      params.orderData.designName ||
        params.orderData.artworkTitle ||
        params.orderData.projectTitle ||
        params.orderData.title,
      128
    ) || 'Artwork Project';

  const paymentStatus = cleanString(params.orderData.paymentStatus, 32);
  const paymentCleared = paymentStatus === 'Paid' || paymentStatus === 'Waived';
  const deliverableCount =
    paymentCleared && Array.isArray(params.orderData.deliverables)
      ? params.orderData.deliverables.length
      : 0;

  const safePortalUrl = resolveSafeHttpsUrl(params.portalUrl, DEFAULT_PORTAL_URL);

  const isReviewStage = params.stage === 'Ready for Review';
  const subject = isReviewStage
    ? `Ready for Review: ${designName} (${orderNumber})`
    : `Project Complete: ${designName} (${orderNumber})`;

  const summaryLine = isReviewStage
    ? `Your project "${designName}" (${orderNumber}) is now Ready for Review.`
    : `Your project "${designName}" (${orderNumber}) has been marked Complete.`;

  const detailLine = isReviewStage
    ? deliverableCount > 0
      ? `${deliverableCount} deliverable file(s) are ready in your client portal. Please review your proofs and either approve completion or request revisions.`
      : 'Your artwork proofs are ready for your inspection. Please visit pressreadyart.com to review your proofs and either approve completion or request revisions.'
    : 'All final deliverables for this project are complete and archived in your client portal. Thank you for working with Press Ready Art Studio.';

  const statusMessage = `${summaryLine} ${detailLine}`;

  const text = [
    `Hello ${clientName},`,
    '',
    summaryLine,
    detailLine,
    `Open Client Portal: ${safePortalUrl}`,
    '',
    'Press Ready Art Studio',
  ].join('\n');

  const html = [
    `<div style="font-family:'Plus Jakarta Sans',Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:600px;">`,
    `<p>Hello ${escapeHtml(clientName)},</p>`,
    `<p><strong>${escapeHtml(summaryLine)}</strong></p>`,
    `<p>${escapeHtml(detailLine)}</p>`,
    `<p><a href="${escapeHtml(
      safePortalUrl
    )}" style="display:inline-block;padding:10px 18px;background:#059669;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;">View Project at pressreadyart.com</a></p>`,
    `<p style="color:#475569;font-size:13px;">Project: ${escapeHtml(
      designName
    )} (${escapeHtml(orderNumber)})<br/>Status: ${escapeHtml(
      params.stage
    )}</p>`,
    `<p>Press Ready Art Studio</p>`,
    `</div>`,
  ].join('');

  const templateParams: EmailJsTemplateParams = {
    to_email: to,
    client_email: to,
    to_name: clientName,
    client_name: clientName,
    order_id: params.orderId,
    order_number: orderNumber,
    design_name: designName,
    project_name: designName,
    status: params.stage,
    status_label: params.stage,
    subject: subject.slice(0, 160),
    status_message: statusMessage,
    message: statusMessage,
    portal_url: safePortalUrl,
    project_url: safePortalUrl,
    deliverable_count: deliverableCount,
    from_name: 'Press Ready Art Studio',
    reply_to: from,
  };

  return {
    to,
    from,
    subject: subject.slice(0, 160),
    statusMessage,
    portalUrl: safePortalUrl,
    text,
    html,
    orderNumber,
    clientName,
    designName,
    templateParams,
  };
}

export async function sendEmailViaEmailJS(params: {
  serviceId: string;
  templateId: string;
  publicKey: string;
  privateKey?: string;
  templateParams: EmailJsTemplateParams;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true }
  | { ok: false; statusCode: number; error: string }
> {
  const serviceId = params.serviceId.trim();
  const templateId = params.templateId.trim();
  const publicKey = params.publicKey.trim();
  const privateKey = params.privateKey?.trim();

  if (!serviceId || !templateId || !publicKey) {
    return {
      ok: false,
      statusCode: 503,
      error:
        'Missing EmailJS configuration (EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, EMAILJS_PUBLIC_KEY).',
    };
  }

  const fetchFn =
    params.fetchImpl ||
    (globalThis as unknown as { fetch?: FetchLike }).fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      statusCode: 500,
      error: 'Global fetch API is unavailable in this Node.js runtime.',
    };
  }

  const payload: Record<string, unknown> = {
    service_id: serviceId,
    template_id: templateId,
    user_id: publicKey,
    template_params: params.templateParams,
  };
  if (privateKey) {
    payload.accessToken = privateKey;
  }

  const resp = await fetchFn('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    return {
      ok: false,
      statusCode: resp.status,
      error: `EmailJS dispatch failed (${resp.status})${
        detail ? `: ${detail.slice(0, 300)}` : '.'
      }`,
    };
  }

  return { ok: true };
}

export async function sendEmailViaSendGrid(params: {
  apiKey: string;
  email: Pick<BuiltStatusEmail, 'to' | 'from' | 'subject' | 'text' | 'html'>;
  fetchImpl?: FetchLike;
}): Promise<
  | { ok: true; messageId?: string }
  | { ok: false; statusCode: number; error: string }
> {
  const apiKey = params.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      statusCode: 503,
      error: 'Missing SENDGRID_API_KEY.',
    };
  }

  const fetchFn =
    params.fetchImpl ||
    (globalThis as unknown as { fetch?: FetchLike }).fetch;
  if (typeof fetchFn !== 'function') {
    return {
      ok: false,
      statusCode: 500,
      error: 'Global fetch API is unavailable in this Node.js runtime.',
    };
  }

  const resp = await fetchFn('https://api.sendgrid.com/v3/mail/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: params.email.to }] }],
      from: { email: params.email.from, name: 'Press Ready Art Studio' },
      subject: params.email.subject,
      content: [
        { type: 'text/plain', value: params.email.text },
        { type: 'text/html', value: params.email.html },
      ],
    }),
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => '');
    return {
      ok: false,
      statusCode: resp.status,
      error: `SendGrid dispatch failed (${resp.status})${
        detail ? `: ${detail.slice(0, 300)}` : '.'
      }`,
    };
  }

  const messageId = resp.headers?.get('x-message-id') || undefined;
  return { ok: true, messageId };
}
