import { CurrencyCode, Order, OrderStatus, PaymentStatus, ReferenceFile } from '../types';
import type { AdminBriefRow } from './supabaseWorkflow';
import {
  appendActivityEvent,
  extractSupabaseStorageLocation,
  formatCurrency,
  formatFileSize,
  generateNextOrderNumber,
  isPaymentCleared,
  isSafeExternalUrl,
  isValidEmail,
  isValidHttpsUrl,
  isValidReferenceStoragePath,
  normalizeArtworkComplexity,
  normalizeCurrency,
  normalizeOrderStatus,
  normalizePaymentStatus,
  parseNumberOfItems,
  validateBriefSpecsInput,
  validateNumberOfRevisions,
  validateQuoteAmount,
  validateStatusTransition,
} from './validation';

export function parseIsoTimestamp(value: unknown, fallback?: string): string {
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const seconds =
      typeof record._seconds === 'number'
        ? record._seconds
        : typeof record.seconds === 'number'
        ? record.seconds
        : null;
    if (seconds !== null && Number.isFinite(seconds)) {
      return new Date(seconds * 1000).toISOString();
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
    return value;
  }
  return fallback || new Date().toISOString();
}

export function mapReferenceFiles(
  rawFilesInput: unknown
): ReferenceFile[] {
  if (!Array.isArray(rawFilesInput)) return [];

  return rawFilesInput
    .map((item: unknown, idx: number): ReferenceFile | null => {
      if (typeof item === 'string' && item.trim()) {
        const raw = item.trim();
        const extracted = extractSupabaseStorageLocation(raw);
        const isStoragePathString =
          !isSafeExternalUrl(raw) &&
          !extracted &&
          isValidReferenceStoragePath(raw, { allowSingleSegment: false });
        const storagePath = extracted
          ? extracted.storagePath
          : isStoragePathString
          ? raw.replace(/^\/+/, '')
          : undefined;
        const bucket = extracted?.bucket;
        const tailSource = storagePath || raw.split('?')[0];
        const tail = tailSource.split('/').pop() || `reference_${idx + 1}`;
        let decodedName = tail;
        try {
          decodedName = decodeURIComponent(tail);
        } catch {
          // keep raw basename
        }
        return {
          id: `ref_${idx + 1}`,
          name: decodedName.slice(0, 128) || `reference_${idx + 1}`,
          url: isStoragePathString ? '' : raw,
          ...(storagePath ? { storagePath } : {}),
          ...(bucket ? { bucket } : {}),
          fileType: 'Reference File',
          fileSize: '',
        };
      }
      if (item && typeof item === 'object') {
        const f = item as Record<string, unknown>;
        const rawUrl = readFirstNonEmptyString(f, [
          'url',
          'downloadUrl',
          'download_url',
          'fileUrl',
          'file_url',
          'signedUrl',
          'signed_url',
          'publicUrl',
          'public_url',
          'src',
          'href',
        ]);
        const rawStoragePath = readFirstNonEmptyString(f, [
          'storagePath',
          'storage_path',
          'path',
          'filePath',
          'file_path',
          'objectPath',
          'object_path',
          'storageKey',
          'storage_key',
          'key',
        ]);
        const explicitBucket = readFirstNonEmptyString(f, [
          'bucket',
          'storageBucket',
          'storage_bucket',
          'bucketName',
          'bucket_name',
          'bucketId',
          'bucket_id',
        ]);

        const extractedFromUrl = extractSupabaseStorageLocation(rawUrl);
        const urlIsBareStoragePath =
          Boolean(rawUrl) &&
          !isSafeExternalUrl(rawUrl) &&
          !extractedFromUrl &&
          isValidReferenceStoragePath(rawUrl, { allowSingleSegment: false });

        const storagePath = rawStoragePath
          ? rawStoragePath.replace(/^\/+/, '')
          : extractedFromUrl
          ? extractedFromUrl.storagePath
          : urlIsBareStoragePath
          ? rawUrl.replace(/^\/+/, '')
          : undefined;

        const bucket = explicitBucket || extractedFromUrl?.bucket || undefined;
        const normalizedUrl = urlIsBareStoragePath ? '' : rawUrl;

        if (!normalizedUrl && !storagePath) return null;

        const fallbackBasenameSource = storagePath || normalizedUrl.split('?')[0];
        const rawTail = fallbackBasenameSource.split('/').pop() || '';
        let decodedTail = rawTail;
        try {
          decodedTail = rawTail ? decodeURIComponent(rawTail) : '';
        } catch {
          // keep raw tail
        }

        const name =
          readFirstNonEmptyString(f, [
            'name',
            'fileName',
            'file_name',
            'filename',
            'originalName',
            'original_name',
            'title',
          ]) ||
          decodedTail.slice(0, 128) ||
          `reference_${idx + 1}`;

        const fileType =
          readFirstNonEmptyString(f, [
            'fileType',
            'file_type',
            'contentType',
            'content_type',
            'mimeType',
            'mime_type',
            'type',
          ]) || 'Reference File';

        let fileSize = readFirstNonEmptyString(f, [
          'fileSize',
          'file_size',
          'sizeFormatted',
          'size_formatted',
        ]);
        if (!fileSize) {
          const numericSize = readOptionalFiniteNumber(
            f.fileSize ?? f.file_size ?? f.size ?? f.sizeBytes ?? f.size_bytes
          );
          if (numericSize !== undefined && numericSize > 0) {
            fileSize = formatFileSize(numericSize);
          }
        }

        return {
          id: readFirstNonEmptyString(f, ['id']) || `ref_${idx + 1}`,
          name,
          url: normalizedUrl,
          ...(storagePath ? { storagePath } : {}),
          ...(bucket ? { bucket } : {}),
          fileType,
          fileSize,
        };
      }
      return null;
    })
    .filter((f): f is ReferenceFile => f !== null);
}

function readFirstNonEmptyString(
  record: Record<string, unknown>,
  keys: string[]
): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

function readOptionalFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function mapSupabaseBriefToOrder(row: AdminBriefRow): Order {
  const briefData =
    row.brief_data && typeof row.brief_data === 'object' && !Array.isArray(row.brief_data)
      ? (row.brief_data as Record<string, unknown>)
      : {};

  const createdAt = parseIsoTimestamp(row.created_at ?? briefData.createdAt);
  const updatedAt = parseIsoTimestamp(row.updated_at ?? briefData.updatedAt, createdAt);

  const rawFilesInput = Array.isArray(briefData.referenceFiles)
    ? briefData.referenceFiles
    : Array.isArray(briefData.files)
    ? briefData.files
    : Array.isArray(briefData.attachments)
    ? briefData.attachments
    : Array.isArray(briefData.reference_files)
    ? briefData.reference_files
    : Array.isArray(briefData.referenceArtwork)
    ? briefData.referenceArtwork
    : Array.isArray(briefData.reference_artwork)
    ? briefData.reference_artwork
    : Array.isArray(briefData.artworkFiles)
    ? briefData.artworkFiles
    : Array.isArray(briefData.artwork_files)
    ? briefData.artwork_files
    : Array.isArray(briefData.uploadedFiles)
    ? briefData.uploadedFiles
    : Array.isArray(briefData.uploaded_files)
    ? briefData.uploaded_files
    : [];
  const referenceFiles = mapReferenceFiles(rawFilesInput);

  const clientAcceptanceNotes =
    readFirstNonEmptyString(briefData, [
      'clientAcceptanceNotes',
      'clientFeedback',
      'client_acceptance_notes',
      'client_feedback',
    ]) || undefined;

  const clientPaymentConfirmedAtRaw =
    briefData.clientPaymentConfirmedAt ??
    briefData.paymentClaimedAt ??
    briefData.client_payment_confirmed_at;

  const proofReadyAtRaw = briefData.proofReadyAt ?? briefData.proof_ready_at;
  const reviewRecordedAtRaw = briefData.reviewRecordedAt ?? briefData.review_recorded_at;
  const revisionRequestedAtRaw =
    briefData.revisionRequestedAt ?? briefData.revision_requested_at;
  const paymentRequestedAtRaw =
    briefData.paymentRequestedAt ?? briefData.payment_requested_at;

  const quoteAmount =
    readOptionalFiniteNumber(row.quote_amount) ??
    readOptionalFiniteNumber(briefData.quoteAmount) ??
    readOptionalFiniteNumber(briefData.amount) ??
    0;

  const numberOfRevisions =
    readOptionalFiniteNumber(row.number_of_revisions) ??
    readOptionalFiniteNumber(briefData.numberOfRevisions) ??
    readOptionalFiniteNumber(briefData.revisionsIncluded);

  const finalPrintReadyUrls = Array.isArray(briefData.finalPrintReadyUrls)
    ? briefData.finalPrintReadyUrls.filter(
        (u: unknown): u is string => typeof u === 'string' && Boolean(u.trim())
      )
    : undefined;

  const reviewNotes =
    readFirstNonEmptyString(briefData, ['reviewNotes', 'clientReviewUpdate', 'review_notes']) || '';

  return {
    id: row.id,
    orderNumber:
      row.order_number?.trim() ||
      readFirstNonEmptyString(briefData, ['orderNumber', 'briefNumber', 'order_number']) ||
      `PRA-${row.id.substring(0, 4).toUpperCase()}`,
    clientName:
      row.client_name?.trim() ||
      readFirstNonEmptyString(briefData, ['clientName', 'name', 'client_name']) ||
      'Anonymous Client',
    clientEmail:
      row.client_email?.trim() ||
      readFirstNonEmptyString(briefData, ['clientEmail', 'email', 'client_email']) ||
      '',
    clientCompany: readFirstNonEmptyString(briefData, [
      'clientCompany',
      'company',
      'client_company',
    ]),
    clientPhone: readFirstNonEmptyString(briefData, ['clientPhone', 'phone', 'client_phone']),
    designName:
      readFirstNonEmptyString(briefData, [
        'designName',
        'artworkTitle',
        'projectTitle',
        'title',
        'design_name',
      ]) || 'Untitled Artwork',
    serviceType: readFirstNonEmptyString(briefData, ['serviceType', 'service', 'service_type']),
    printMethod: readFirstNonEmptyString(briefData, ['printMethod', 'method', 'print_method']),
    dimensions: readFirstNonEmptyString(briefData, ['dimensions', 'size']),
    colorRequirements: readFirstNonEmptyString(briefData, [
      'colorRequirements',
      'colors',
      'color_requirements',
    ]),
    garmentType: readFirstNonEmptyString(briefData, [
      'garmentType',
      'garment',
      'substrate',
      'garment_type',
    ]),
    turnaroundUrgency:
      row.delivery_time?.trim() ||
      readFirstNonEmptyString(briefData, [
        'turnaroundUrgency',
        'turnaround',
        'deliveryTime',
        'delivery_time',
      ]) ||
      '',
    numberOfItems: parseNumberOfItems(
      briefData.numberOfItems ??
        briefData.itemCount ??
        briefData.itemsCount ??
        briefData.number_of_items
    ),
    artworkComplexity: normalizeArtworkComplexity(
      briefData.artworkComplexity ??
        briefData.complexityLevel ??
        briefData.complexity ??
        briefData.artwork_complexity
    ),
    numberOfRevisions,
    deliveryRevisionsUnlocked:
      typeof briefData.deliveryRevisionsUnlocked === 'boolean'
        ? briefData.deliveryRevisionsUnlocked
        : false,
    sourceBriefId:
      readFirstNonEmptyString(briefData, ['sourceBriefId', 'source_brief_id']) || row.id,
    clientUid:
      row.client_id?.trim() ||
      readFirstNonEmptyString(briefData, ['clientUid', 'userId', 'client_id']) ||
      undefined,
    briefInstructions: readFirstNonEmptyString(briefData, [
      'briefInstructions',
      'instructions',
      'description',
      'notes',
      'brief_instructions',
    ]),
    emailSent: typeof briefData.emailSent === 'boolean' ? briefData.emailSent : undefined,
    emailSentAt: briefData.emailSentAt ? parseIsoTimestamp(briefData.emailSentAt, '') : undefined,
    emailDeliveryError:
      readFirstNonEmptyString(briefData, ['emailDeliveryError']) || undefined,
    lastStatusEmailStage:
      readFirstNonEmptyString(briefData, ['lastStatusEmailStage']) || undefined,
    lastStatusEmailProvider:
      readFirstNonEmptyString(briefData, ['lastStatusEmailProvider']) || undefined,
    lastStatusEmailSentAt: briefData.lastStatusEmailSentAt
      ? parseIsoTimestamp(briefData.lastStatusEmailSentAt, '')
      : undefined,
    lastStatusEmailError:
      readFirstNonEmptyString(briefData, ['lastStatusEmailError']) || undefined,
    referenceFiles,
    status: normalizeOrderStatus(row.status),
    quoteAmount,
    currency: normalizeCurrency(row.currency),
    quoteBreakdown: readFirstNonEmptyString(briefData, ['quoteBreakdown', 'quote_breakdown']),
    paymentLink:
      row.payment_link?.trim() ||
      readFirstNonEmptyString(briefData, ['paymentLink', 'paymentUrl', 'payment_link']) ||
      '',
    paymentInstructions:
      row.payment_instructions?.trim() ||
      readFirstNonEmptyString(briefData, ['paymentInstructions', 'payment_instructions']) ||
      '',
    paymentStatus: normalizePaymentStatus(row.payment_status),
    paymentRequestedAt: paymentRequestedAtRaw
      ? parseIsoTimestamp(paymentRequestedAtRaw, '')
      : undefined,
    paymentRequestedBy:
      readFirstNonEmptyString(briefData, ['paymentRequestedBy', 'payment_requested_by']) ||
      undefined,
    paymentVerifiedAt: row.payment_verified_at
      ? parseIsoTimestamp(row.payment_verified_at, '')
      : undefined,
    paymentVerifiedBy: row.payment_verified_by?.trim() || undefined,
    paymentReference: row.private_payment_reference?.trim() || undefined,
    clientPaymentConfirmedAt: clientPaymentConfirmedAtRaw
      ? parseIsoTimestamp(clientPaymentConfirmedAtRaw, '')
      : undefined,
    clientPaymentReference: row.client_payment_reference?.trim() || undefined,
    deliverables: Array.isArray(briefData.deliverables) ? briefData.deliverables : [],
    deliverableSummaries: Array.isArray(briefData.deliverableSummaries)
      ? briefData.deliverableSummaries
      : undefined,
    proofUrl: readFirstNonEmptyString(briefData, ['proofUrl', 'proof_url']) || undefined,
    finalFilesUrl:
      readFirstNonEmptyString(briefData, ['finalFilesUrl', 'final_files_url']) || undefined,
    watermarkedProofUrl:
      readFirstNonEmptyString(briefData, ['watermarkedProofUrl', 'watermarked_proof_url']) ||
      undefined,
    watermarkedProofStoragePath:
      readFirstNonEmptyString(briefData, [
        'watermarkedProofStoragePath',
        'watermarked_proof_storage_path',
      ]) || undefined,
    finalPrintReadyUrls,
    proofReadyAt: proofReadyAtRaw ? parseIsoTimestamp(proofReadyAtRaw, '') : undefined,
    reviewNotes,
    clientReviewUpdate: reviewNotes,
    reviewRecordedAt: reviewRecordedAtRaw
      ? parseIsoTimestamp(reviewRecordedAtRaw, '')
      : undefined,
    reviewRecordedBy:
      readFirstNonEmptyString(briefData, ['reviewRecordedBy', 'review_recorded_by']) || undefined,
    revisionNotes:
      row.revision_note?.trim() ||
      readFirstNonEmptyString(briefData, ['revisionNotes', 'revision_note']) ||
      '',
    revisionRequestedAt: revisionRequestedAtRaw
      ? parseIsoTimestamp(revisionRequestedAtRaw, '')
      : undefined,
    revisionHistory: Array.isArray(briefData.revisionHistory) ? briefData.revisionHistory : [],
    activityHistory: Array.isArray(briefData.activityHistory) ? briefData.activityHistory : [],
    acceptedAt: row.accepted_at ? parseIsoTimestamp(row.accepted_at, '') : undefined,
    clientAcceptanceNotes,
    clientFeedback: clientAcceptanceNotes,
    internalAdminNotes: row.admin_notes ?? '',
    createdAt,
    updatedAt,
  };
}

export function mapRecordToOrder(record: {
  id: string;
  data: () => Record<string, unknown>;
}): Order {
  const data = record.data();
  const createdAt = parseIsoTimestamp(
    data.createdAt ?? data.submittedAt ?? data.created_at ?? data.timestamp
  );
  const rawFilesInput = Array.isArray(data.referenceFiles)
    ? data.referenceFiles
    : Array.isArray(data.files)
    ? data.files
    : Array.isArray(data.attachments)
    ? data.attachments
    : [];
  const rawFiles = mapReferenceFiles(rawFilesInput);

  const clientAcceptanceNotes =
    typeof data.clientAcceptanceNotes === 'string' && data.clientAcceptanceNotes.trim()
      ? data.clientAcceptanceNotes.trim()
      : typeof data.clientFeedback === 'string' && data.clientFeedback.trim()
      ? data.clientFeedback.trim()
      : undefined;

  return {
    id: record.id,
    orderNumber:
      (typeof data.orderNumber === 'string' && data.orderNumber) ||
      (typeof data.briefNumber === 'string' && data.briefNumber) ||
      `PRA-${record.id.substring(0, 4).toUpperCase()}`,
    clientName:
      (typeof data.clientName === 'string' && data.clientName) ||
      (typeof data.name === 'string' && data.name) ||
      'Anonymous Client',
    clientEmail:
      (typeof data.clientEmail === 'string' && data.clientEmail) ||
      (typeof data.email === 'string' && data.email) ||
      '',
    clientCompany:
      (typeof data.clientCompany === 'string' && data.clientCompany) ||
      (typeof data.company === 'string' && data.company) ||
      '',
    clientPhone:
      (typeof data.clientPhone === 'string' && data.clientPhone) ||
      (typeof data.phone === 'string' && data.phone) ||
      '',
    designName:
      (typeof data.designName === 'string' && data.designName) ||
      (typeof data.artworkTitle === 'string' && data.artworkTitle) ||
      (typeof data.projectTitle === 'string' && data.projectTitle) ||
      (typeof data.title === 'string' && data.title) ||
      'Untitled Artwork',
    serviceType:
      (typeof data.serviceType === 'string' && data.serviceType) ||
      (typeof data.service === 'string' && data.service) ||
      '',
    printMethod:
      (typeof data.printMethod === 'string' && data.printMethod) ||
      (typeof data.method === 'string' && data.method) ||
      '',
    dimensions:
      (typeof data.dimensions === 'string' && data.dimensions) ||
      (typeof data.size === 'string' && data.size) ||
      '',
    colorRequirements:
      (typeof data.colorRequirements === 'string' && data.colorRequirements) ||
      (typeof data.colors === 'string' && data.colors) ||
      '',
    garmentType:
      (typeof data.garmentType === 'string' && data.garmentType) ||
      (typeof data.garment === 'string' && data.garment) ||
      (typeof data.substrate === 'string' && data.substrate) ||
      '',
    turnaroundUrgency:
      (typeof data.turnaroundUrgency === 'string' && data.turnaroundUrgency) ||
      (typeof data.turnaround === 'string' && data.turnaround) ||
      (typeof data.deliveryTime === 'string' && data.deliveryTime) ||
      '',
    numberOfItems: parseNumberOfItems(
      data.numberOfItems ?? data.itemCount ?? data.itemsCount
    ),
    artworkComplexity: normalizeArtworkComplexity(
      data.artworkComplexity ?? data.complexityLevel ?? data.complexity
    ),
    numberOfRevisions:
      typeof data.numberOfRevisions === 'number' && Number.isFinite(data.numberOfRevisions)
        ? data.numberOfRevisions
        : undefined,
    deliveryRevisionsUnlocked:
      typeof data.deliveryRevisionsUnlocked === 'boolean'
        ? data.deliveryRevisionsUnlocked
        : false,
    sourceBriefId:
      typeof data.sourceBriefId === 'string' && data.sourceBriefId.trim()
        ? data.sourceBriefId.trim()
        : undefined,
    clientUid:
      typeof data.clientUid === 'string' && data.clientUid.trim()
        ? data.clientUid.trim()
        : typeof data.userId === 'string' && data.userId.trim()
        ? data.userId.trim()
        : undefined,
    briefInstructions:
      (typeof data.briefInstructions === 'string' && data.briefInstructions) ||
      (typeof data.instructions === 'string' && data.instructions) ||
      (typeof data.description === 'string' && data.description) ||
      (typeof data.notes === 'string' && data.notes) ||
      '',
    emailSent: typeof data.emailSent === 'boolean' ? data.emailSent : undefined,
    emailSentAt: data.emailSentAt ? parseIsoTimestamp(data.emailSentAt, '') : undefined,
    emailDeliveryError:
      typeof data.emailDeliveryError === 'string' && data.emailDeliveryError.trim()
        ? data.emailDeliveryError.trim()
        : undefined,
    lastStatusEmailStage:
      typeof data.lastStatusEmailStage === 'string' && data.lastStatusEmailStage.trim()
        ? data.lastStatusEmailStage.trim()
        : undefined,
    lastStatusEmailProvider:
      typeof data.lastStatusEmailProvider === 'string' && data.lastStatusEmailProvider.trim()
        ? data.lastStatusEmailProvider.trim()
        : undefined,
    lastStatusEmailSentAt: data.lastStatusEmailSentAt
      ? parseIsoTimestamp(data.lastStatusEmailSentAt, '')
      : undefined,
    lastStatusEmailError:
      typeof data.lastStatusEmailError === 'string' && data.lastStatusEmailError.trim()
        ? data.lastStatusEmailError.trim()
        : undefined,
    referenceFiles: rawFiles,
    status: normalizeOrderStatus(data.status),
    quoteAmount:
      data.quoteAmount !== undefined
        ? Number(data.quoteAmount)
        : data.amount !== undefined
        ? Number(data.amount)
        : 0,
    currency: normalizeCurrency(data.currency),
    quoteBreakdown: typeof data.quoteBreakdown === 'string' ? data.quoteBreakdown : '',
    paymentLink:
      (typeof data.paymentLink === 'string' && data.paymentLink) ||
      (typeof data.paymentUrl === 'string' && data.paymentUrl) ||
      '',
    paymentInstructions:
      typeof data.paymentInstructions === 'string' ? data.paymentInstructions : '',
    paymentStatus:
      typeof data.paymentStatus === 'string' && data.paymentStatus
        ? (data.paymentStatus as Order['paymentStatus'])
        : 'Unquoted',
    paymentRequestedAt: data.paymentRequestedAt
      ? parseIsoTimestamp(data.paymentRequestedAt, '')
      : undefined,
    paymentRequestedBy:
      typeof data.paymentRequestedBy === 'string' ? data.paymentRequestedBy : undefined,
    paymentVerifiedAt: data.paymentVerifiedAt
      ? parseIsoTimestamp(data.paymentVerifiedAt, '')
      : undefined,
    paymentVerifiedBy:
      typeof data.paymentVerifiedBy === 'string' ? data.paymentVerifiedBy : undefined,
    paymentReference:
      typeof data.paymentReference === 'string' ? data.paymentReference : undefined,
    clientPaymentConfirmedAt: data.clientPaymentConfirmedAt
      ? parseIsoTimestamp(data.clientPaymentConfirmedAt, '')
      : data.paymentClaimedAt
      ? parseIsoTimestamp(data.paymentClaimedAt, '')
      : undefined,
    clientPaymentReference:
      typeof data.clientPaymentReference === 'string' && data.clientPaymentReference.trim()
        ? data.clientPaymentReference.trim()
        : undefined,
    deliverables: Array.isArray(data.deliverables) ? data.deliverables : [],
    deliverableSummaries: Array.isArray(data.deliverableSummaries) ? data.deliverableSummaries : undefined,
    proofUrl:
      typeof data.proofUrl === 'string' && data.proofUrl.trim()
        ? data.proofUrl.trim()
        : undefined,
    finalFilesUrl:
      typeof data.finalFilesUrl === 'string' && data.finalFilesUrl.trim()
        ? data.finalFilesUrl.trim()
        : undefined,
    watermarkedProofUrl:
      typeof data.watermarkedProofUrl === 'string' && data.watermarkedProofUrl.trim()
        ? data.watermarkedProofUrl.trim()
        : undefined,
    watermarkedProofStoragePath:
      typeof data.watermarkedProofStoragePath === 'string' &&
      data.watermarkedProofStoragePath.trim()
        ? data.watermarkedProofStoragePath.trim()
        : undefined,
    finalPrintReadyUrls: Array.isArray(data.finalPrintReadyUrls)
      ? data.finalPrintReadyUrls.filter(
          (u: unknown): u is string => typeof u === 'string' && Boolean(u.trim())
        )
      : undefined,
    proofReadyAt: data.proofReadyAt ? parseIsoTimestamp(data.proofReadyAt, '') : undefined,
    reviewNotes:
      (typeof data.reviewNotes === 'string' && data.reviewNotes) ||
      (typeof data.clientReviewUpdate === 'string' && data.clientReviewUpdate) ||
      '',
    clientReviewUpdate:
      (typeof data.clientReviewUpdate === 'string' && data.clientReviewUpdate) ||
      (typeof data.reviewNotes === 'string' && data.reviewNotes) ||
      '',
    reviewRecordedAt: data.reviewRecordedAt
      ? parseIsoTimestamp(data.reviewRecordedAt, '')
      : undefined,
    reviewRecordedBy:
      typeof data.reviewRecordedBy === 'string' ? data.reviewRecordedBy : undefined,
    revisionNotes: typeof data.revisionNotes === 'string' ? data.revisionNotes : '',
    revisionRequestedAt: data.revisionRequestedAt
      ? parseIsoTimestamp(data.revisionRequestedAt, '')
      : undefined,
    revisionHistory: Array.isArray(data.revisionHistory) ? data.revisionHistory : [],
    activityHistory: Array.isArray(data.activityHistory) ? data.activityHistory : [],
    acceptedAt: data.acceptedAt ? parseIsoTimestamp(data.acceptedAt, '') : undefined,
    clientAcceptanceNotes,
    clientFeedback: clientAcceptanceNotes,
    internalAdminNotes:
      typeof data.internalAdminNotes === 'string' ? data.internalAdminNotes : '',
    createdAt,
    updatedAt: parseIsoTimestamp(data.updatedAt ?? data.updated_at, createdAt),
  };
}

export interface BuildNewBriefPayloadParams {
  orderId: string;
  orderData: Partial<Order>;
  existingOrders: Array<Pick<Order, 'orderNumber' | 'clientEmail' | 'clientUid'>>;
  fallbackClientId?: string;
  now?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildNewBriefSupabasePayload({
  orderId,
  orderData,
  existingOrders,
  fallbackClientId = '',
  now = new Date().toISOString(),
}: BuildNewBriefPayloadParams): {
  orderNumber: string;
  initialStatus: OrderStatus;
  initialPaymentStatus: PaymentStatus;
  documentData: Record<string, unknown>;
  briefInsert: {
    id: string;
    order_number: string;
    client_id: string;
    client_name: string;
    client_email: string;
    status: OrderStatus;
    payment_status: PaymentStatus;
    quote_amount: number;
    currency: CurrencyCode;
    delivery_time: string | null;
    number_of_revisions: number | null;
    payment_link: string | null;
    payment_instructions: string | null;
    created_at: string;
    updated_at: string;
    brief_data: Record<string, unknown>;
  };
} {
  const specsCheck = validateBriefSpecsInput({
    numberOfItems: orderData.numberOfItems,
    artworkComplexity: orderData.artworkComplexity,
  });
  if (specsCheck.valid === false) {
    throw new Error(specsCheck.error);
  }

  const revCheck = validateNumberOfRevisions(orderData.numberOfRevisions);
  if (revCheck.valid === false) {
    throw new Error(revCheck.error);
  }

  const quoteCheck = validateQuoteAmount(orderData.quoteAmount ?? 0);
  if (quoteCheck.valid === false) {
    throw new Error(quoteCheck.error);
  }

  const cleanPaymentLink = (orderData.paymentLink || '').trim();
  if (cleanPaymentLink && !isValidHttpsUrl(cleanPaymentLink)) {
    throw new Error('Custom Payment Link must be a valid verified HTTPS URL.');
  }

  const clientName = (orderData.clientName || '').trim().slice(0, 100);
  if (!clientName) {
    throw new Error('Client Name is required.');
  }

  const clientEmail = (orderData.clientEmail || '').trim().toLowerCase().slice(0, 128);
  if (!isValidEmail(clientEmail)) {
    throw new Error('Valid Client Email address is required.');
  }

  const designName = (orderData.designName || '').trim().slice(0, 128);
  if (!designName) {
    throw new Error('Brief Title is required.');
  }

  const hasQuoteOrLink = quoteCheck.value > 0 || Boolean(cleanPaymentLink);
  const initialPaymentStatus: PaymentStatus =
    orderData.paymentStatus || (hasQuoteOrLink ? 'Pending Payment' : 'Unquoted');
  const initialStatus: OrderStatus = normalizeOrderStatus(
    orderData.status || (hasQuoteOrLink ? 'Payment Pending' : 'Under Review')
  );

  const transitionCheck = validateStatusTransition(
    'Under Review',
    initialStatus,
    initialPaymentStatus
  );
  if (transitionCheck.valid === false) {
    throw new Error(transitionCheck.error);
  }

  if (
    Array.isArray(orderData.deliverables) &&
    orderData.deliverables.length > 0 &&
    !isPaymentCleared(initialPaymentStatus)
  ) {
    throw new Error('Deliverables cannot be attached before payment is verified or waived.');
  }

  const explicitClientUid =
    typeof orderData.clientUid === 'string' ? orderData.clientUid.trim().slice(0, 128) : '';
  const matchedClientUid =
    explicitClientUid ||
    existingOrders
      .find(
        (o) =>
          typeof o.clientEmail === 'string' &&
          o.clientEmail.trim().toLowerCase() === clientEmail &&
          typeof o.clientUid === 'string' &&
          Boolean(o.clientUid.trim())
      )
      ?.clientUid?.trim() ||
    '';

  const resolvedSourceBriefId = orderData.sourceBriefId?.trim() || orderId;
  const orderNumber =
    orderData.orderNumber?.trim() ||
    generateNextOrderNumber(existingOrders.map((o) => o.orderNumber));

  const clientCompany = (orderData.clientCompany || '').trim().slice(0, 128);
  const clientPhone = (orderData.clientPhone || '').trim().slice(0, 32);
  const turnaroundUrgency = (orderData.turnaroundUrgency || '').trim().slice(0, 64);
  const briefInstructions = (orderData.briefInstructions || '').trim().slice(0, 4000);
  const currency = normalizeCurrency(orderData.currency || 'USD');
  const referenceFiles = Array.isArray(orderData.referenceFiles) ? orderData.referenceFiles : [];

  const initialHistory = appendActivityEvent([], {
    eventKey: `brief_created_${orderNumber}`,
    action: 'Brief Submitted',
    details: `Order ${orderNumber} created for ${clientName}.`,
    actorRole: 'admin',
    timestamp: now,
  });

  const documentData: Record<string, unknown> = {
    orderNumber,
    briefNumber: orderNumber,
    sourceBriefId: resolvedSourceBriefId,
    sourceOrderId: orderId,
    clientName,
    name: clientName,
    clientEmail,
    email: clientEmail,
    clientCompany,
    company: clientCompany,
    clientPhone,
    phone: clientPhone,
    designName,
    artworkTitle: designName,
    title: designName,
    projectTitle: designName,
    serviceType: orderData.serviceType || '',
    printMethod: orderData.printMethod || '',
    dimensions: orderData.dimensions || '',
    colorRequirements: orderData.colorRequirements || '',
    garmentType: orderData.garmentType || '',
    turnaroundUrgency,
    deliveryTime: turnaroundUrgency,
    turnaround: turnaroundUrgency,
    briefInstructions,
    description: briefInstructions,
    instructions: briefInstructions,
    referenceFiles,
    files: referenceFiles,
    status: initialStatus,
    quoteAmount: quoteCheck.value,
    amount: quoteCheck.value,
    currency,
    quoteBreakdown: orderData.quoteBreakdown || '',
    paymentLink: cleanPaymentLink,
    paymentUrl: cleanPaymentLink,
    paymentInstructions: orderData.paymentInstructions || '',
    paymentStatus: initialPaymentStatus,
    deliverables: [],
    deliverableSummaries: [],
    finalPrintReadyUrls: [],
    downloadUnlocked: false,
    proofUrl: '',
    finalFilesUrl: '',
    watermarkedProofUrl: '',
    revisionNotes: orderData.revisionNotes || '',
    revisionHistory: [],
    activityHistory: initialHistory,
    createdAt: now,
    submittedAt: now,
    updatedAt: now,
    lastSyncedBy: 'admin_panel',
  };

  if (initialPaymentStatus === 'Pending Payment') {
    const formattedAmount = formatCurrency(quoteCheck.value, currency);
    documentData.paymentRequestedAt = now;
    documentData.paymentRequestedBy = 'Press Ready Studio';
    documentData.clientNotification = {
      type: 'payment_pending',
      title: `Quote ready for ${orderNumber}`,
      message: `Price set to ${formattedAmount}. Status moved to Payment Pending.`,
      createdAt: now,
    };
  }

  if (specsCheck.numberOfItems !== null) {
    documentData.numberOfItems = specsCheck.numberOfItems;
    documentData.itemCount = specsCheck.numberOfItems;
  }
  if (specsCheck.artworkComplexity !== null) {
    documentData.artworkComplexity = specsCheck.artworkComplexity;
    documentData.complexityLevel = specsCheck.artworkComplexity;
  }
  if (revCheck.value !== null) {
    documentData.numberOfRevisions = revCheck.value;
    documentData.revisionsIncluded = revCheck.value;
  }
  if (matchedClientUid) {
    documentData.clientUid = matchedClientUid;
    documentData.userId = matchedClientUid;
  }

  const resolvedClientUuid = UUID_REGEX.test(matchedClientUid)
    ? matchedClientUid
    : fallbackClientId;

  return {
    orderNumber,
    initialStatus,
    initialPaymentStatus,
    documentData,
    briefInsert: {
      id: orderId,
      order_number: orderNumber,
      client_id: resolvedClientUuid,
      client_name: clientName,
      client_email: clientEmail,
      status: initialStatus,
      payment_status: initialPaymentStatus,
      quote_amount: quoteCheck.value,
      currency,
      delivery_time: turnaroundUrgency || null,
      number_of_revisions: revCheck.value,
      payment_link: cleanPaymentLink || null,
      payment_instructions: orderData.paymentInstructions || null,
      created_at: now,
      updated_at: now,
      brief_data: documentData,
    },
  };
}


