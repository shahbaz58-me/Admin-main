import {
  ActivityLogEntry,
  CurrencyCode,
  DeliverableFile,
  NotificationItem,
  Order,
  OrderStatus,
  PaymentStatus,
  RevisionHistoryEntry,
} from '../types';

export const CURRENCY_SYMBOLS: Record<CurrencyCode, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
  CAD: 'CA$',
  AUD: 'A$',
};

export const SUPPORTED_CURRENCIES: CurrencyCode[] = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'];

export function formatCurrency(amount: number, currency: CurrencyCode = 'USD'): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const symbol = CURRENCY_SYMBOLS[currency] || '$';
  return `${symbol}${safeAmount.toFixed(2)} ${currency}`;
}

/**
 * Normalizes both canonical statuses and legacy database status strings
 * so existing production documents load cleanly without breaking transitions.
 */
export function normalizeOrderStatus(rawStatus: unknown): OrderStatus {
  if (typeof rawStatus !== 'string') return 'Under Review';
  const normalized = rawStatus.trim().toLowerCase().replace(/[_\-]+/g, ' ').replace(/\s+/g, ' ');
  switch (normalized) {
    case 'brief submitted':
    case 'brief reviewed':
    case 'brief review':
    case 'submitted':
    case 'reviewed':
    case 'new':
    case 'pending':
    case 'under review':
      return 'Under Review';
    case 'quote sent':
    case 'payment submitted':
    case 'payment pending':
    case 'pending payment':
    case 'awaiting payment':
      return 'Payment Pending';
    case 'order in progress':
    case 'in progress':
    case 'processing':
      return 'In Progress';
    case 'order delivered':
    case 'ready for review':
    case 'delivered':
      return 'Delivered';
    case 'revision requested':
    case 'revision':
    case 'revisions':
    case 'in revision':
      return 'In Revision';
    case 'order completed':
    case 'completed':
    case 'complete':
    case 'done':
      return 'Completed';
    default:
      return 'Under Review';
  }
}

export function normalizePaymentStatus(rawPaymentStatus: unknown): PaymentStatus {
  if (typeof rawPaymentStatus !== 'string') return 'Unquoted';
  const normalized = rawPaymentStatus
    .trim()
    .toLowerCase()
    .replace(/[_\-]+/g, ' ')
    .replace(/\s+/g, ' ');
  switch (normalized) {
    case 'unquoted':
      return 'Unquoted';
    case 'quote sent':
      return 'Quote Sent';
    case 'pending payment':
    case 'payment pending':
    case 'pending':
      return 'Pending Payment';
    case 'paid':
    case 'verified':
      return 'Paid';
    case 'waived':
      return 'Waived';
    case 'refunded':
      return 'Refunded';
    default:
      return 'Unquoted';
  }
}

export function normalizeCurrency(rawCurrency: unknown): CurrencyCode {
  if (typeof rawCurrency === 'string' && SUPPORTED_CURRENCIES.includes(rawCurrency as CurrencyCode)) {
    return rawCurrency as CurrencyCode;
  }
  return 'USD';
}

/**
 * Strictly validates that a payment link is a verified HTTPS URL with a real hostname.
 * Blocks javascript:, data:, file:, ftp:, and insecure http:// links.
 */
export function isValidHttpsUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && parsed.hostname.includes('.');
  } catch {
    return false;
  }
}

/**
 * Validates any external file or preview link before rendering an anchor/img/iframe.
 * Allows only https: or http: (for dev/CDN assets), rejecting javascript: and data: URIs.
 */
export function isSafeExternalUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeDataPreviewUrl(rawUrl: string | undefined | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  return /^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif|svg\+xml)|application\/pdf);base64,[a-zA-Z0-9+/=\s]+$/i.test(
    trimmed
  );
}

export function isSafePreviewUrl(rawUrl: string | undefined | null): boolean {
  return isSafeExternalUrl(rawUrl) || isSafeDataPreviewUrl(rawUrl);
}

export function normalizeEmail(email: string | null | undefined): string {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

export function isLowercaseEmailId(emailId: string): boolean {
  if (typeof emailId !== 'string') return false;
  if (!emailId || emailId.length <= 3 || emailId.length > 128) return false;
  if (emailId !== emailId.trim().toLowerCase()) return false;
  return /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/.test(emailId);
}

export function isMixedCaseEmailId(docId: string, recordEmail?: string | null): boolean {
  const lowerDoc = docId.toLowerCase();
  if (docId !== lowerDoc) return true;
  if (typeof recordEmail === 'string' && recordEmail.trim() && recordEmail.trim() !== lowerDoc) {
    return true;
  }
  return false;
}

export function isValidEmail(email: string): boolean {
  const clean = normalizeEmail(email);
  if (!clean || clean.length > 128) return false;
  return isLowercaseEmailId(clean);
}

export function getAdminInviteLookupId(email: string | null | undefined): string | null {
  const normalized = normalizeEmail(email);
  return isLowercaseEmailId(normalized) ? normalized : null;
}

export interface AdminInviteDocInput {
  email: string;
  role: 'admin' | 'superadmin';
  primaryAdminEmail?: string;
  addedBy?: string | null;
  now?: string;
}

export function validateAdminInviteInput(input: AdminInviteDocInput):
  | {
      valid: true;
      docId: string;
      record: {
        email: string;
        role: 'admin' | 'superadmin';
        addedAt: string;
        addedBy: string;
      };
    }
  | { valid: false; error: string } {
  const normalizedEmail = normalizeEmail(input.email);
  if (!isLowercaseEmailId(normalizedEmail)) {
    return { valid: false, error: 'Please enter a valid account email address.' };
  }
  if (input.primaryAdminEmail && normalizedEmail === normalizeEmail(input.primaryAdminEmail)) {
    return { valid: false, error: 'Cannot modify your own active superadmin account from this form.' };
  }
  if (input.role !== 'admin' && input.role !== 'superadmin') {
    return { valid: false, error: 'Invite role must be admin or superadmin.' };
  }
  const cleanAddedBy =
    typeof input.addedBy === 'string' && input.addedBy.trim()
      ? (isValidEmail(input.addedBy) ? normalizeEmail(input.addedBy) : input.addedBy.trim()).slice(0, 128)
      : 'Super Admin';
  const addedAt = (input.now || new Date().toISOString()).slice(0, 64);

  return {
    valid: true,
    docId: normalizedEmail,
    record: {
      email: normalizedEmail,
      role: input.role,
      addedAt,
      addedBy: cleanAddedBy,
    },
  };
}

export interface AdminInviteDocData {
  email?: unknown;
  role?: unknown;
  addedAt?: unknown;
  addedBy?: unknown;
}

export function resolveAdminInviteClaim(
  userEmail: string | null | undefined,
  inviteDocId: string | null | undefined,
  inviteData: AdminInviteDocData | null | undefined
):
  | {
      authorized: true;
      normalizedEmail: string;
      role: 'admin' | 'superadmin';
      adminRecord: {
        email: string;
        role: 'admin' | 'superadmin';
        addedAt: string;
        addedBy: string;
      };
    }
  | { authorized: false; reason: string } {
  const normalizedEmail = getAdminInviteLookupId(userEmail);
  if (!normalizedEmail) {
    return { authorized: false, reason: 'Invalid user email.' };
  }
  if (!inviteDocId || inviteDocId !== normalizedEmail || !isLowercaseEmailId(inviteDocId)) {
    return { authorized: false, reason: 'Invitation document ID must be a lowercase match.' };
  }
  if (!inviteData) {
    return { authorized: false, reason: 'Invitation record not found.' };
  }
  if (typeof inviteData.email !== 'string' || inviteData.email !== normalizedEmail) {
    return { authorized: false, reason: 'Invitation email field does not match normalized document ID.' };
  }
  if (inviteData.role !== 'admin' && inviteData.role !== 'superadmin') {
    return { authorized: false, reason: 'Invitation role is invalid.' };
  }

  const addedAt =
    typeof inviteData.addedAt === 'string' && inviteData.addedAt.trim()
      ? inviteData.addedAt.trim().slice(0, 64)
      : new Date().toISOString();
  const addedBy =
    typeof inviteData.addedBy === 'string' && inviteData.addedBy.trim()
      ? inviteData.addedBy.trim().slice(0, 128)
      : 'Admin Invite';

  return {
    authorized: true,
    normalizedEmail,
    role: inviteData.role,
    adminRecord: {
      email: normalizedEmail,
      role: inviteData.role,
      addedAt,
      addedBy,
    },
  };
}

export function isValidOrderStoragePath(storagePath: string | undefined | null): boolean {
  if (!storagePath || typeof storagePath !== 'string') return false;
  const trimmed = storagePath.trim();
  if (!trimmed || trimmed.includes('..')) return false;
  return (
    /^(briefs|orders)\/[a-zA-Z0-9_-]{1,128}\/(deliverables|proofs|references|attachments)\/[a-zA-Z0-9._-]{1,256}$/.test(
      trimmed
    ) ||
    /^[0-9a-fA-F-]{36}\/(deliverables|proofs|references|attachments)\/[a-zA-Z0-9._-]{1,256}$/.test(
      trimmed
    )
  );
}

/**
 * Validates client-uploaded reference/attachment storage paths.
 * Supports client-scoped (<uid>/<file>, <uid>/<briefId>/<file>), brief-scoped
 * (briefs/<id>/references/<file>, <id>/client-uploads/<file>), and filenames
 * containing spaces or common safe punctuation while blocking traversal/URIs.
 */
export function isValidReferenceStoragePath(
  storagePath: string | undefined | null,
  options: { allowSingleSegment?: boolean } = {}
): boolean {
  if (!storagePath || typeof storagePath !== 'string') return false;
  const trimmed = storagePath.trim().replace(/^\/+/, '');
  if (!trimmed || trimmed.length > 512) return false;
  if (trimmed.includes('..') || trimmed.includes('\\') || /[?#\x00-\x1f\x7f]/.test(trimmed)) {
    return false;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return false;
  }
  const segments = trimmed.split('/');
  const allowSingle = options.allowSingleSegment !== false;
  if (!allowSingle && segments.length < 2) {
    return false;
  }
  return segments.every((seg) => seg.length > 0 && seg !== '.' && seg !== '..');
}

export function extractSupabaseStorageLocation(
  rawUrl: string | undefined | null
): { bucket: string; storagePath: string } | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const supabaseProtoMatch = trimmed.match(/^supabase:\/\/([a-z0-9][a-z0-9._-]{1,62})\/(.+)$/i);
  if (supabaseProtoMatch) {
    const bucket = supabaseProtoMatch[1];
    let storagePath = supabaseProtoMatch[2].split(/[?#]/)[0];
    try {
      storagePath = decodeURIComponent(storagePath);
    } catch {
      // keep raw path if malformed URI sequence
    }
    if (isValidReferenceStoragePath(storagePath)) {
      return { bucket, storagePath: storagePath.replace(/^\/+/, '') };
    }
    return null;
  }

  let pathname = '';
  if (trimmed.startsWith('/storage/v1/')) {
    pathname = trimmed.split(/[?#]/)[0];
  } else {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      const host = parsed.hostname.toLowerCase();
      if (!host.endsWith('.supabase.co') && !host.endsWith('.supabase.in')) {
        return null;
      }
      pathname = parsed.pathname;
    } catch {
      return null;
    }
  }

  const match = pathname.match(
    /^\/storage\/v1\/(?:object|render\/image)\/(?:public|authenticated|sign)\/([a-z0-9][a-z0-9._-]{1,62})\/(.+)$/i
  );
  if (!match) return null;

  const bucket = match[1];
  let storagePath = match[2];
  try {
    storagePath = decodeURIComponent(storagePath);
  } catch {
    // keep raw path if malformed URI sequence
  }
  storagePath = storagePath.replace(/^\/+/, '');
  if (!isValidReferenceStoragePath(storagePath)) return null;
  return { bucket, storagePath };
}

export function redactUrlTokens(raw: string): string {
  return raw.replace(/([?&]token=)[^&\s"']+/gi, '$1[REDACTED]');
}

export function sanitizeFileName(name: string): string {
  const trimmed = name.trim() || 'file';
  return trimmed.replace(/[^a-zA-Z0-9._\-]/g, '_');
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value >= 10 || i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

export function isImageFile(name: string, fileType?: string): boolean {
  const lowerName = (name || '').toLowerCase();
  const lowerType = (fileType || '').toLowerCase();
  return (
    lowerType.startsWith('image/') ||
    lowerType.includes('png') ||
    lowerType.includes('jpeg') ||
    lowerType.includes('jpg') ||
    lowerType.includes('svg') ||
    lowerType.includes('webp') ||
    lowerType.includes('avif') ||
    lowerType.includes('bmp') ||
    /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(lowerName)
  );
}

export function isPdfFile(name: string, fileType?: string): boolean {
  const lowerName = (name || '').toLowerCase();
  const lowerType = (fileType || '').toLowerCase();
  return lowerType.includes('pdf') || /\.pdf$/i.test(lowerName);
}

export function validatePaymentRequestInput(input: {
  amount: number;
  currency: CurrencyCode;
  paymentLink?: string;
  orderStatus?: OrderStatus | string;
  paymentStatus?: PaymentStatus | string;
  deliveryTime?: string;
  numberOfRevisions?: string | number | null;
}): { valid: true } | { valid: false; error: string } {
  const statusStr = String(input.orderStatus || '').trim();
  const paymentStr = String(input.paymentStatus || '').trim().toLowerCase();

  if (statusStr === 'Completed' || statusStr === 'Order Completed') {
    return { valid: false, error: 'Order is already completed and locked.' };
  }
  if (
    statusStr === 'In Progress' ||
    statusStr === 'Order In Progress' ||
    statusStr === 'Delivered' ||
    statusStr === 'Order Delivered' ||
    statusStr === 'Ready for Review' ||
    statusStr === 'In Revision' ||
    statusStr === 'Revision' ||
    statusStr === 'Revision Requested'
  ) {
    return {
      valid: false,
      error: 'Cannot update quote or revert to Payment Pending after production has started.',
    };
  }
  if (
    paymentStr === 'paid' ||
    paymentStr === 'verified' ||
    paymentStr === 'waived'
  ) {
    return {
      valid: false,
      error: 'Payment has already been verified or waived for this order.',
    };
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    return { valid: false, error: 'Project Fee must be greater than 0.' };
  }
  if (!SUPPORTED_CURRENCIES.includes(input.currency)) {
    return { valid: false, error: 'Please select a supported currency.' };
  }
  const cleanLink = typeof input.paymentLink === 'string' ? input.paymentLink.trim() : '';
  if (cleanLink && !isValidHttpsUrl(cleanLink)) {
    return {
      valid: false,
      error: 'Custom Payment Link must be a valid verified HTTPS URL (e.g. https://buy.stripe.com/...).',
    };
  }
  if (input.deliveryTime !== undefined) {
    const dtCheck = validateDeliveryTime(input.deliveryTime, false);
    if (dtCheck.valid === false) {
      return dtCheck;
    }
  }
  if (input.numberOfRevisions !== undefined) {
    const revCheck = validateNumberOfRevisions(input.numberOfRevisions);
    if (revCheck.valid === false) {
      return revCheck;
    }
  }
  return { valid: true };
}

export function validatePaymentVerification(order: Pick<Order, 'status' | 'paymentStatus' | 'quoteAmount'>): {
  valid: true;
} | {
  valid: false;
  error: string;
} {
  const normalizedStatus = String(order.status || '').trim();
  const normalizedPayment = String(order.paymentStatus || '').trim().toLowerCase();
  if (normalizedStatus === 'Completed' || normalizedStatus === 'Order Completed') {
    return { valid: false, error: 'Order is already completed.' };
  }
  if (
    order.paymentStatus === 'Paid' ||
    order.paymentStatus === 'Waived' ||
    normalizedPayment === 'verified' ||
    normalizedPayment === 'paid' ||
    normalizedPayment === 'waived'
  ) {
    return { valid: false, error: 'Payment has already been verified or waived for this order.' };
  }
  if (!Number.isFinite(order.quoteAmount) || order.quoteAmount <= 0) {
    return {
      valid: false,
      error: 'Set a Project Fee and send a payment request before verifying payment.',
    };
  }
  return { valid: true };
}

export function isPaymentCleared(paymentStatus: PaymentStatus | string | undefined): boolean {
  return paymentStatus === 'Paid' || paymentStatus === 'Waived';
}

export function validateDeliverableUpload(
  order: Pick<Order, 'status' | 'paymentStatus'>
): { valid: true } | { valid: false; error: string } {
  if (order.status === 'Completed') {
    return { valid: false, error: 'Order is completed and locked.' };
  }
  if (!isPaymentCleared(order.paymentStatus)) {
    return {
      valid: false,
      error:
        'Payment must be manually verified (Paid) or Waived before uploading or publishing deliverables. Use the Payment tab -> Verify Payment first.',
    };
  }
  return { valid: true };
}

export function validateRevisionResubmit(
  order: Pick<Order, 'status' | 'deliverables'> & { paymentStatus?: PaymentStatus }
): {
  valid: true;
} | {
  valid: false;
  error: string;
} {
  if (order.status === 'Completed') {
    return { valid: false, error: 'Order is already completed and locked by the client.' };
  }
  if (!isPaymentCleared(order.paymentStatus)) {
    return {
      valid: false,
      error: 'Payment must be verified (Paid) or Waived before resubmitting deliverables.',
    };
  }
  if (order.status !== 'In Revision') {
    return {
      valid: false,
      error: 'Only orders currently In Revision can be resubmitted.',
    };
  }
  if (!order.deliverables || order.deliverables.length === 0) {
    return {
      valid: false,
      error: 'Upload at least one revised deliverable file before marking Revision Completed / Resubmit.',
    };
  }
  return { valid: true };
}

/**
 * Appends an activity log entry while deduplicating by eventKey when supplied.
 */
export function appendActivityEvent(
  existingHistory: ActivityLogEntry[] | undefined,
  entry: Omit<ActivityLogEntry, 'id' | 'timestamp'> & { timestamp?: string }
): ActivityLogEntry[] {
  const list = Array.isArray(existingHistory) ? [...existingHistory] : [];
  if (entry.eventKey && list.some((e) => e.eventKey === entry.eventKey)) {
    return list;
  }
  const timestamp = entry.timestamp || new Date().toISOString();
  const id = entry.eventKey || `act_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  return [
    ...list,
    {
      ...entry,
      id,
      timestamp,
    },
  ];
}

/**
 * Deduplicates deliverables by id or exact (name + version + storagePath/url) tuple.
 */
export function appendDeliverablesUnique(
  existing: DeliverableFile[] | undefined,
  incoming: DeliverableFile[]
): DeliverableFile[] {
  const result = Array.isArray(existing) ? [...existing] : [];
  for (const item of incoming) {
    const isDuplicate = result.some(
      (d) =>
        d.id === item.id ||
        (d.name === item.name &&
          d.version === item.version &&
          (d.storagePath ? d.storagePath === item.storagePath : d.url === item.url))
    );
    if (!isDuplicate) {
      result.push(item);
    }
  }
  return result;
}

/**
 * Marks open revision entries as resolved when admin resubmits revised deliverables.
 */
export function resolveOpenRevisions(
  existing: RevisionHistoryEntry[] | undefined,
  resolvedBy: string,
  resolutionNotes?: string
): RevisionHistoryEntry[] {
  const list = Array.isArray(existing) ? [...existing] : [];
  const resolvedAt = new Date().toISOString();
  return list.map((rev) =>
    rev.status === 'open'
      ? {
          ...rev,
          status: 'resolved',
          resolvedAt,
          resolvedBy,
          resolutionNotes: resolutionNotes || rev.resolutionNotes || 'Revised deliverables uploaded and resubmitted.',
        }
      : rev
  );
}

/**
 * Builds deterministic notification IDs to prevent duplicates
 * across retries or duplicate snapshots.
 */
export function buildNotificationDocId(
  type: NotificationItem['type'],
  orderId: string,
  dedupKey?: string
): string | null {
  if (!dedupKey) return null;
  const safe = `${type}_${orderId}_${dedupKey}`.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return safe;
}

export const ARTWORK_COMPLEXITY_OPTIONS = [
  'Basic',
  'Medium',
  'Premium',
] as const;

export const TURNAROUND_OPTIONS = [
  'Standard (24-48h)',
  'Rush (12h)',
  'Same Day (4-6h)',
] as const;

/**
 * Generates the next sequential PRA-<number> order number by inspecting all existing
 * order numbers so deletions never cause duplicate PRA numbers.
 */
export function generateNextOrderNumber(existingOrderNumbers: string[]): string {
  let maxNum = 1039;
  for (const numStr of existingOrderNumbers) {
    const match = /^PRA-(\d+)$/i.exec(String(numStr || '').trim());
    if (match) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed) && parsed > maxNum) {
        maxNum = parsed;
      }
    }
  }
  return `PRA-${maxNum + 1}`;
}

const PRODUCTION_AND_DELIVERY_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'In Progress',
  'Delivered',
  'In Revision',
  'Completed',
]);

export function validateStatusTransition(
  currentStatus: OrderStatus,
  targetStatus: OrderStatus,
  paymentStatus: PaymentStatus
): { valid: true } | { valid: false; error: string } {
  if (currentStatus === 'Completed') {
    return { valid: false, error: 'Completed orders are locked and cannot be modified.' };
  }
  if (
    targetStatus !== currentStatus &&
    PRODUCTION_AND_DELIVERY_STATUSES.has(targetStatus) &&
    !isPaymentCleared(paymentStatus)
  ) {
    return {
      valid: false,
      error:
        `Payment must be manually verified (Paid) or Waived before moving this order to ${targetStatus}. Use the Payment tab -> Verify Payment.`,
    };
  }
  return { valid: true };
}

export function validateDeliveryTime(
  raw: string | null | undefined,
  required = false
): { valid: true; value: string } | { valid: false; error: string } {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (required && !clean) {
    return { valid: false, error: 'Delivery Time is required.' };
  }
  if (clean.length > 64) {
    return {
      valid: false,
      error: 'Delivery Time must be 64 characters or fewer.',
    };
  }
  return { valid: true, value: clean };
}

export function canEditDeliveryAndRevisions(
  order: Pick<Order, 'status' | 'paymentStatus' | 'deliveryRevisionsUnlocked'>
): { allowed: true } | { allowed: false; reason: string } {
  if (order.status === 'Completed') {
    return { allowed: false, reason: 'Completed orders are locked and cannot be modified.' };
  }
  if (order.paymentStatus === 'Paid' && !order.deliveryRevisionsUnlocked) {
    return {
      allowed: false,
      reason:
        'Delivery Time and Number of Revisions are locked because payment has been verified. An authorized Admin must explicitly reopen editing to make changes.',
    };
  }
  return { allowed: true };
}

export function validateNumberOfRevisions(
  raw: string | number | null | undefined
): { valid: true; value: number | null } | { valid: false; error: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { valid: true, value: null };
  }
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0 || num > 100) {
    return {
      valid: false,
      error: 'Number of Revisions must be a whole number between 0 and 100.',
    };
  }
  return { valid: true, value: num };
}

export function validateQuoteAmount(
  raw: string | number | null | undefined
): { valid: true; value: number } | { valid: false; error: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { valid: false, error: 'Payment Amount (USD) is required.' };
  }
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || num < 0 || num > 1000000) {
    return {
      valid: false,
      error: 'Payment Amount (USD) must be a valid amount of 0 or greater.',
    };
  }
  return { valid: true, value: Math.round(num * 100) / 100 };
}

export function parseNumberOfItems(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 1 || num > 100000) {
    return undefined;
  }
  return num;
}

export function normalizeArtworkComplexity(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, 64);
}

export function validateBriefSpecsInput(input: {
  numberOfItems?: string | number | null;
  artworkComplexity?: string | null;
  orderStatus?: OrderStatus;
}):
  | { valid: true; numberOfItems: number | null; artworkComplexity: string | null }
  | { valid: false; error: string } {
  if (input.orderStatus === 'Completed') {
    return { valid: false, error: 'Order is already completed and locked.' };
  }

  let parsedItems: number | null = null;
  if (
    input.numberOfItems !== undefined &&
    input.numberOfItems !== null &&
    String(input.numberOfItems).trim() !== ''
  ) {
    const rawNum = Number(String(input.numberOfItems).trim());
    if (!Number.isFinite(rawNum) || !Number.isInteger(rawNum) || rawNum < 1 || rawNum > 100000) {
      return {
        valid: false,
        error: 'Number of Items must be a whole number between 1 and 100,000.',
      };
    }
    parsedItems = rawNum;
  }

  let cleanComplexity: string | null = null;
  if (input.artworkComplexity !== undefined && input.artworkComplexity !== null) {
    const trimmed = String(input.artworkComplexity).trim();
    if (trimmed.length > 64) {
      return {
        valid: false,
        error: 'Artwork Complexity Level must be 64 characters or fewer.',
      };
    }
    cleanComplexity = trimmed || null;
  }

  return {
    valid: true,
    numberOfItems: parsedItems,
    artworkComplexity: cleanComplexity,
  };
}

export function parseUrlListInput(raw: string | string[] | null | undefined): string[] {
  const entries = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
    ? raw.split(/[\r\n]+/)
    : [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of entries) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

export function inferDeliverableFileNameFromUrl(
  rawUrl: string,
  fallbackPrefix = 'print_ready_file'
): string {
  try {
    const parsed = new URL(rawUrl.trim());
    const rawPath = parsed.pathname.split('/').pop() || '';
    const decoded = decodeURIComponent(rawPath);
    const tail = decoded.split('/').pop() || '';
    const cleaned = tail.replace(/^\d+_[a-z0-9]+_/i, '').trim();
    if (cleaned && cleaned.length <= 128) {
      return cleaned;
    }
  } catch {
    // Fallback below
  }
  return fallbackPrefix;
}

export function inferDeliverableFileType(nameOrUrl: string): string {
  const clean = nameOrUrl.split('?')[0].toLowerCase();
  if (/\.ai$/i.test(clean)) return 'Adobe Illustrator (.AI)';
  if (/\.eps$/i.test(clean)) return 'EPS Vector (.EPS)';
  if (/\.pdf$/i.test(clean)) return 'Print-Ready PDF (.PDF)';
  if (/\.png$/i.test(clean)) return '300 DPI PNG (.PNG)';
  if (/\.svg$/i.test(clean)) return 'Vector SVG (.SVG)';
  if (/\.dst$/i.test(clean)) return 'Embroidery (.DST)';
  if (/\.(jpe?g|webp)$/i.test(clean)) return 'Proof Preview Image';
  return 'Final Print-Ready File';
}

export function validateDeliverablesAndProofInput(input: {
  order: Pick<Order, 'status' | 'paymentStatus' | 'deliverables'>;
  watermarkedProofUrl?: string | null;
  finalPrintReadyUrls?: string[] | string | null;
  proofUrl?: string | null;
  finalFilesUrl?: string | null;
  setReadyForReview?: boolean;
}):
  | {
      valid: true;
      watermarkedProofUrl: string;
      finalPrintReadyUrls: string[];
      proofUrl?: string;
      finalFilesUrl?: string;
    }
  | { valid: false; error: string } {
  if (input.order.status === 'Completed') {
    return { valid: false, error: 'Completed orders are locked and cannot be modified.' };
  }

  const cleanProofUrl =
    typeof input.watermarkedProofUrl === 'string' ? input.watermarkedProofUrl.trim() : '';
  if (cleanProofUrl && !isValidHttpsUrl(cleanProofUrl)) {
    return {
      valid: false,
      error: 'Watermarked Proof Preview URL must be a valid verified HTTPS URL.',
    };
  }

  const hasDirectProofUrl = input.proofUrl !== undefined;
  const cleanDirectProofUrl =
    typeof input.proofUrl === 'string' ? input.proofUrl.trim() : '';
  if (cleanDirectProofUrl && !isValidHttpsUrl(cleanDirectProofUrl)) {
    return {
      valid: false,
      error: 'proofUrl must be a valid verified HTTPS URL.',
    };
  }

  const hasDirectFinalFilesUrl = input.finalFilesUrl !== undefined;
  const cleanDirectFinalFilesUrl =
    typeof input.finalFilesUrl === 'string' ? input.finalFilesUrl.trim() : '';
  if (cleanDirectFinalFilesUrl && !isValidHttpsUrl(cleanDirectFinalFilesUrl)) {
    return {
      valid: false,
      error: 'finalFilesUrl must be a valid verified HTTPS URL.',
    };
  }

  const parsedFinalUrls = parseUrlListInput(input.finalPrintReadyUrls);
  if (parsedFinalUrls.length > 25) {
    return {
      valid: false,
      error: 'You can attach up to 25 Final Print-Ready Files URLs per order.',
    };
  }
  for (const url of parsedFinalUrls) {
    if (!isValidHttpsUrl(url)) {
      return {
        valid: false,
        error: `Final Print-Ready File URL must be a valid verified HTTPS URL: ${url.slice(0, 80)}`,
      };
    }
  }

  if (
    (parsedFinalUrls.length > 0 || Boolean(cleanDirectFinalFilesUrl)) &&
    !isPaymentCleared(input.order.paymentStatus)
  ) {
    return {
      valid: false,
      error:
        'Payment must be manually verified (Paid) or Waived before saving Final Print-Ready Files URLs or finalFilesUrl. Use the Payment tab -> Verify Payment first.',
    };
  }

  if (input.setReadyForReview) {
    const transitionCheck = validateStatusTransition(
      input.order.status,
      'Delivered',
      input.order.paymentStatus
    );
    if (transitionCheck.valid === false) {
      return transitionCheck;
    }
    const hasAnyFiles =
      Boolean(cleanProofUrl) ||
      Boolean(cleanDirectProofUrl) ||
      Boolean(cleanDirectFinalFilesUrl) ||
      parsedFinalUrls.length > 0 ||
      (Array.isArray(input.order.deliverables) && input.order.deliverables.length > 0);
    if (!hasAnyFiles) {
      return {
        valid: false,
        error:
          'Provide a proofUrl, Watermarked Proof Preview URL, finalFilesUrl, or at least one Final Print-Ready File URL before setting status to Ready for Review.',
      };
    }
  }

  return {
    valid: true,
    watermarkedProofUrl: cleanProofUrl,
    finalPrintReadyUrls: parsedFinalUrls,
    ...(hasDirectProofUrl ? { proofUrl: cleanDirectProofUrl } : {}),
    ...(hasDirectFinalFilesUrl ? { finalFilesUrl: cleanDirectFinalFilesUrl } : {}),
  };
}

/**
 * Enforces the strict download gate:
 * Final print-ready deliverables can ONLY be downloaded after BOTH:
 * 1. Admin manual payment verification (Paid or Waived)
 * 2. Client delivery acceptance (acceptedAt is set)
 */
export function isDownloadUnlocked(order: Pick<Order, 'paymentStatus' | 'acceptedAt'> | null | undefined): boolean {
  if (!order) return false;
  return isPaymentCleared(order.paymentStatus) && Boolean(order.acceptedAt);
}

/**
 * Safely computes remaining revisions from allowance and history length.
 */
export function getRemainingRevisions(
  numberOfRevisions: number | null | undefined,
  revisionHistory: { length: number } | undefined | null
): { remaining: number | null; isExhausted: boolean } {
  if (numberOfRevisions === undefined || numberOfRevisions === null) {
    return { remaining: null, isExhausted: false };
  }
  const used = revisionHistory?.length || 0;
  const remaining = Math.max(0, numberOfRevisions - used);
  return { remaining, isExhausted: remaining === 0 };
}

/**
 * Validates bounded client revision requests:
 * - Order cannot be completed/locked
 * - Detailed feedback (5 - 2,000 characters)
 * - Safe remaining revision allowance check
 */
export function validateRevisionRequestInput(input: {
  feedback: string;
  numberOfRevisions?: number | null;
  revisionHistory?: unknown[];
  orderStatus?: OrderStatus;
}): { valid: true; feedback: string } | { valid: false; error: string } {
  if (input.orderStatus === 'Completed') {
    return {
      valid: false,
      error: 'Order has already been accepted and completed. No further revisions can be requested.',
    };
  }
  const clean = (input.feedback || '').trim();
  if (!clean || clean.length < 5) {
    return {
      valid: false,
      error: 'Please provide detailed revision notes (minimum 5 characters).',
    };
  }
  if (clean.length > 2000) {
    return {
      valid: false,
      error: 'Revision notes must be 2,000 characters or fewer.',
    };
  }
  if (input.numberOfRevisions !== undefined && input.numberOfRevisions !== null) {
    const used = input.revisionHistory?.length || 0;
    if (used >= input.numberOfRevisions) {
      return {
        valid: false,
        error: `All included revisions have been used (${used}/${input.numberOfRevisions}). Contact studio to add revisions.`,
      };
    }
  }
  return { valid: true, feedback: clean };
}

/**
 * Validates admin review note / client-visible review update.
 */
export function validateReviewNote(
  note: string | null | undefined
): { valid: true; value: string } | { valid: false; error: string } {
  const clean = typeof note === 'string' ? note.trim() : '';
  if (clean.length > 2000) {
    return { valid: false, error: 'Review update must be 2,000 characters or fewer.' };
  }
  return { valid: true, value: clean };
}

export function canDeleteBriefOrder(
  order:
    | {
        status?: OrderStatus | string | null;
        paymentStatus?: PaymentStatus | string | null;
        paymentVerifiedAt?: string | null;
      }
    | null
    | undefined
): { allowed: true; reason: 'completed' | 'payment_unverified' } | { allowed: false; reason: string } {
  if (!order) {
    return { allowed: false, reason: 'Brief not found.' };
  }

  const normalizedStatus = normalizeOrderStatus(order.status);
  if (normalizedStatus === 'Completed') {
    return { allowed: true, reason: 'completed' };
  }

  const normalizedPayment = normalizePaymentStatus(order.paymentStatus);
  const hasVerifiedTimestamp =
    typeof order.paymentVerifiedAt === 'string' && Boolean(order.paymentVerifiedAt.trim());
  if (!isPaymentCleared(normalizedPayment) && !hasVerifiedTimestamp) {
    return { allowed: true, reason: 'payment_unverified' };
  }

  return {
    allowed: false,
    reason: 'Only Completed tasks or briefs with unverified payment can be deleted.',
  };
}



