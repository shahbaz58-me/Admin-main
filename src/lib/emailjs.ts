import emailjs from '@emailjs/browser';
import { Order } from '../types';
import { isPaymentCleared, isValidEmail, isValidHttpsUrl } from './validation';
import { parseApiResponse } from './apiHelper';

export type EmailNotificationStage = 'Ready for Review' | 'Complete';

export const DEFAULT_PORTAL_URL = 'https://pressreadyart.com';

export interface ClientEmailJsConfig {
  serviceId: string;
  templateId: string;
  publicKey: string;
  portalUrl: string;
}

export interface OrderStatusEmailTemplateParams extends Record<string, unknown> {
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

export function shouldSendStatusEmail(
  previousStatus: unknown,
  nextStatus: unknown
): EmailNotificationStage | null {
  const prevStage = resolveEmailNotificationStage(previousStatus);
  const nextStage = resolveEmailNotificationStage(nextStatus);
  if (!nextStage || nextStage === prevStage) {
    return null;
  }
  return nextStage;
}

export function getClientEmailJsConfig(
  override?: Partial<ClientEmailJsConfig>
): ClientEmailJsConfig {
  const metaEnv = (
    typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env
      ? (import.meta as { env?: Record<string, string | undefined> }).env
      : {}
  ) as Record<string, string | undefined>;

  const rawPortal = (override?.portalUrl ?? metaEnv.VITE_PORTAL_URL ?? '').trim();
  const portalUrl = rawPortal && isValidHttpsUrl(rawPortal) ? rawPortal : DEFAULT_PORTAL_URL;

  return {
    serviceId: (override?.serviceId ?? metaEnv.VITE_EMAILJS_SERVICE_ID ?? '').trim(),
    templateId: (override?.templateId ?? metaEnv.VITE_EMAILJS_TEMPLATE_ID ?? '').trim(),
    publicKey: (override?.publicKey ?? metaEnv.VITE_EMAILJS_PUBLIC_KEY ?? '').trim(),
    portalUrl,
  };
}

export function isClientEmailJsConfigured(
  override?: Partial<ClientEmailJsConfig>
): boolean {
  const cfg = getClientEmailJsConfig(override);
  return Boolean(cfg.serviceId && cfg.templateId && cfg.publicKey);
}

export function buildOrderStatusEmailParams(
  order: Pick<
    Order,
    'id' | 'orderNumber' | 'clientName' | 'clientEmail' | 'designName' | 'paymentStatus' | 'deliverables'
  >,
  stage: EmailNotificationStage,
  portalUrl = DEFAULT_PORTAL_URL
): OrderStatusEmailTemplateParams | null {
  const clientEmail = (order.clientEmail || '').trim().toLowerCase();
  if (!isValidEmail(clientEmail)) {
    return null;
  }

  const clientName = (order.clientName || '').trim().slice(0, 100) || 'Client';
  const designName = (order.designName || '').trim().slice(0, 128) || 'Artwork Project';
  const orderNumber = (order.orderNumber || '').trim().slice(0, 32) || order.id;
  const safePortalUrl = isValidHttpsUrl(portalUrl) ? portalUrl.trim() : DEFAULT_PORTAL_URL;
  const deliverableCount =
    isPaymentCleared(order.paymentStatus) && Array.isArray(order.deliverables)
      ? order.deliverables.length
      : 0;

  const isReviewStage = stage === 'Ready for Review';
  const subject = isReviewStage
    ? `Ready for Review: ${designName} (${orderNumber})`
    : `Project Complete: ${designName} (${orderNumber})`;

  const summaryLine = isReviewStage
    ? `Your project "${designName}" (${orderNumber}) is now Ready for Review.`
    : `Your project "${designName}" (${orderNumber}) has been marked Complete.`;

  const detailLine = isReviewStage
    ? deliverableCount > 0
      ? `${deliverableCount} deliverable file(s) are ready in your client portal at pressreadyart.com. Please review your proofs and either approve completion or request revisions.`
      : 'Your artwork proofs are ready for review. Please visit pressreadyart.com to inspect your proofs and either approve completion or request revisions.'
    : 'All final deliverables for this project are complete and archived in your client portal at pressreadyart.com. Thank you for working with Press Ready Art Studio.';

  const statusMessage = `${summaryLine} ${detailLine}`;

  return {
    to_email: clientEmail,
    client_email: clientEmail,
    to_name: clientName,
    client_name: clientName,
    order_id: order.id,
    order_number: orderNumber,
    design_name: designName,
    project_name: designName,
    status: stage,
    status_label: stage,
    subject: subject.slice(0, 160),
    status_message: statusMessage,
    message: statusMessage,
    portal_url: safePortalUrl,
    project_url: safePortalUrl,
    deliverable_count: deliverableCount,
    from_name: 'Press Ready Art Studio',
    reply_to: 'no-reply@pressreadyart.com',
  };
}

export type OrderStatusEmailDispatchResult =
  | {
      sent: true;
      provider: 'emailjs' | 'sendgrid' | 'mailgun';
      stage: EmailNotificationStage;
      sentAt: string;
    }
  | {
      sent: false;
      skipped: boolean;
      stage?: EmailNotificationStage;
      reason?: string;
      error?: string;
    };

export async function sendOrderStatusEmailNotification(params: {
  order: Pick<
    Order,
    'id' | 'orderNumber' | 'clientName' | 'clientEmail' | 'designName' | 'paymentStatus' | 'deliverables'
  >;
  previousStatus: unknown;
  nextStatus: unknown;
  idToken?: string | null;
  configOverride?: Partial<ClientEmailJsConfig>;
  emailJsSender?: (
    serviceId: string,
    templateId: string,
    templateParams: Record<string, unknown>,
    options: { publicKey: string }
  ) => Promise<unknown>;
  fetchImpl?: typeof fetch;
}): Promise<OrderStatusEmailDispatchResult> {
  const stage = shouldSendStatusEmail(params.previousStatus, params.nextStatus);
  if (!stage) {
    return { sent: false, skipped: true, reason: 'not_a_target_transition' };
  }

  const cfg = getClientEmailJsConfig(params.configOverride);
  const templateParams = buildOrderStatusEmailParams(params.order, stage, cfg.portalUrl);
  if (!templateParams) {
    return {
      sent: false,
      skipped: true,
      stage,
      reason: 'missing_or_invalid_client_email',
    };
  }

  if (cfg.serviceId && cfg.templateId && cfg.publicKey) {
    try {
      const sender = params.emailJsSender || emailjs.send;
      await sender(cfg.serviceId, cfg.templateId, templateParams, {
        publicKey: cfg.publicKey,
      });
      return {
        sent: true,
        provider: 'emailjs',
        stage,
        sentAt: new Date().toISOString(),
      };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'text' in err
          ? String((err as { text?: unknown }).text)
          : String(err);
      return {
        sent: false,
        skipped: false,
        stage,
        error: message.slice(0, 500),
      };
    }
  }

  if (params.idToken) {
    try {
      const fetchFn = params.fetchImpl || fetch;
      const resp = await fetchFn('/api/orders/notify-status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.idToken}`,
        },
        body: JSON.stringify({
          orderId: params.order.id,
          orderNumber: params.order.orderNumber,
          clientEmail: templateParams.to_email,
          clientName: templateParams.client_name,
          designName: templateParams.design_name,
          status: stage,
          deliverableCount: templateParams.deliverable_count,
          portalUrl: cfg.portalUrl,
        }),
      });
      if (resp.status === 404 || resp.status === 405 || resp.status === 501 || resp.status === 503) {
        const contentType = (resp.headers.get('content-type') || '').toLowerCase();
        const rawText = await resp.text();
        const isHtml =
          contentType.includes('text/html') ||
          rawText.trim().toLowerCase().startsWith('<!doctype') ||
          /<html[\s>]/i.test(rawText);
        if (isHtml || resp.status === 404 || resp.status === 405 || resp.status === 501) {
          return {
            sent: false,
            skipped: true,
            stage,
            reason:
              'Automated status email backend (/api/orders/notify-status) is not available on this static host. Configure VITE_EMAILJS_* environment variables to send status emails directly.',
          };
        }
        let jsonErr: { error?: string } = {};
        try {
          jsonErr = JSON.parse(rawText) as { error?: string };
        } catch {
          throw new Error(
            `API operation failed: Malformed JSON response received from /api/orders/notify-status (HTTP ${resp.status}).`
          );
        }
        return {
          sent: false,
          skipped: true,
          stage,
          reason: jsonErr.error || 'Email notification provider not configured.',
        };
      }
      const clonedResp = resp.clone();
      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('text/html')) {
        return {
          sent: false,
          skipped: true,
          stage,
          reason:
            'Automated status email backend (/api/orders/notify-status) is unavailable on this static host. Configure VITE_EMAILJS_* environment variables to enable status emails.',
        };
      }
      const previewText = (await clonedResp.text()).trim().toLowerCase();
      if (previewText.startsWith('<!doctype') || /^<html[\s>]/i.test(previewText)) {
        return {
          sent: false,
          skipped: true,
          stage,
          reason:
            'Automated status email backend (/api/orders/notify-status) is unavailable on this static host. Configure VITE_EMAILJS_* environment variables to enable status emails.',
        };
      }
      const json = await parseApiResponse<{
        success?: boolean;
        provider?: 'emailjs' | 'sendgrid' | 'mailgun';
        sentAt?: string;
        error?: string;
      }>(resp, '/api/orders/notify-status', { allowIamUnavailable: false });
      return {
        sent: true,
        provider: json.provider || 'emailjs',
        stage,
        sentAt: json.sentAt || new Date().toISOString(),
      };
    } catch (err) {
      return {
        sent: false,
        skipped: false,
        stage,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    sent: false,
    skipped: true,
    stage,
    reason: 'EmailJS client credentials not configured.',
  };
}

export type BriefInvitationDispatchResult =
  | {
      sent: true;
      provider: 'emailjs' | 'sendgrid' | 'mailgun';
      sentAt: string;
    }
  | {
      sent: false;
      skipped: boolean;
      reason?: string;
      error?: string;
    };

export async function sendBriefInvitationEmail(params: {
  orderId: string;
  orderNumber?: string;
  clientEmail: string;
  clientName: string;
  designName: string;
  quoteAmount: number;
  paymentLink?: string;
  status: string;
  idToken?: string | null;
  configOverride?: Partial<ClientEmailJsConfig>;
  emailJsSender?: (
    serviceId: string,
    templateId: string,
    templateParams: Record<string, unknown>,
    options: { publicKey: string }
  ) => Promise<unknown>;
  fetchImpl?: typeof fetch;
}): Promise<BriefInvitationDispatchResult> {
  const cleanEmail = (params.clientEmail || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) {
    return {
      sent: false,
      skipped: true,
      reason: 'Valid client email address is required for email notification.',
    };
  }

  const cleanName = (params.clientName || '').trim().slice(0, 100) || 'Client';
  const cleanTitle = (params.designName || '').trim().slice(0, 128) || 'Artwork Brief';
  const cleanLink = (params.paymentLink || '').trim();
  const normalizedQuote = Math.round((Number(params.quoteAmount) || 0) * 100) / 100;
  const cfg = getClientEmailJsConfig(params.configOverride);

  if (cfg.serviceId && cfg.templateId && cfg.publicKey) {
    try {
      const subject = `Artwork Brief Recorded: ${cleanTitle}${
        params.orderNumber ? ` (${params.orderNumber})` : ''
      }`;
      const messageLines = [
        `Your artwork brief "${cleanTitle}" has been recorded under status ${params.status}.`,
        `Quoted Amount: $${normalizedQuote.toFixed(2)} USD.`,
        cleanLink ? `Payment Link: ${cleanLink}` : '',
        `View your project portal at ${cfg.portalUrl}.`,
      ].filter(Boolean);
      const message = messageLines.join(' ');

      const sender = params.emailJsSender || emailjs.send;
      await sender(
        cfg.serviceId,
        cfg.templateId,
        {
          to_email: cleanEmail,
          client_email: cleanEmail,
          to_name: cleanName,
          client_name: cleanName,
          order_id: params.orderId,
          order_number: params.orderNumber || params.orderId,
          design_name: cleanTitle,
          project_name: cleanTitle,
          status: params.status,
          status_label: params.status,
          quote_amount: `$${normalizedQuote.toFixed(2)} USD`,
          payment_link: cleanLink,
          subject: subject.slice(0, 160),
          status_message: message,
          message,
          portal_url: cfg.portalUrl,
          project_url: cfg.portalUrl,
          deliverable_count: 0,
          from_name: 'Press Ready Art Studio',
          reply_to: 'no-reply@pressreadyart.com',
        },
        { publicKey: cfg.publicKey }
      );

      return {
        sent: true,
        provider: 'emailjs',
        sentAt: new Date().toISOString(),
      };
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'text' in err
            ? String((err as { text?: unknown }).text)
            : String(err);
      return {
        sent: false,
        skipped: false,
        error: message.slice(0, 500),
      };
    }
  }

  if (!params.idToken) {
    return {
      sent: false,
      skipped: true,
      reason: 'EmailJS credentials are not configured and no API session token was provided.',
    };
  }

  try {
    const fetchFn = params.fetchImpl || fetch;
    const res = await fetchFn('/api/briefs/send-invitation', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.idToken}`,
      },
      body: JSON.stringify({
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        clientEmail: cleanEmail,
        clientName: cleanName,
        designName: cleanTitle,
        quoteAmount: normalizedQuote,
        paymentLink: cleanLink,
        status: params.status,
      }),
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const clonedText = (await res.clone().text()).trim();
    const isHtmlFallback =
      contentType.includes('text/html') ||
      clonedText.toLowerCase().startsWith('<!doctype') ||
      /<html[\s>]/i.test(clonedText);

    if (isHtmlFallback || res.status === 404 || res.status === 405 || res.status === 501) {
      return {
        sent: false,
        skipped: true,
        reason:
          'Brief saved in Supabase. Automated invitation email requires VITE_EMAILJS_* configured for browser dispatch or the Node.js email server (/api/briefs/send-invitation).',
      };
    }

    if (res.status === 503) {
      let parsed503: { error?: string } = {};
      try {
        parsed503 = JSON.parse(clonedText) as { error?: string };
      } catch {
        // fall through cleanly
      }
      return {
        sent: false,
        skipped: true,
        reason:
          parsed503.error ||
          'Email provider is not configured on the server. Brief saved in Supabase; share the portal link with the client.',
      };
    }

    const data = await parseApiResponse<{
      success?: boolean;
      provider?: 'emailjs' | 'sendgrid' | 'mailgun';
      error?: string;
      sentAt?: string;
    }>(res, '/api/briefs/send-invitation', { allowIamUnavailable: false });

    return {
      sent: true,
      provider: data.provider || 'sendgrid',
      sentAt: data.sentAt || new Date().toISOString(),
    };
  } catch (err) {
    return {
      sent: false,
      skipped: false,
      error: err instanceof Error ? err.message : 'Failed to deliver invitation email.',
    };
  }
}
