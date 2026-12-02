import { Order, ReferenceFile, DeliverableFile } from '../types';
import type { AdminBriefRow, AdminDeliverableRow, AdminPrivateBriefRow } from './supabaseWorkflow';
import {
  formatFileSize,
  normalizeArtworkComplexity,
  normalizeCurrency,
  normalizeOrderStatus,
  normalizePaymentStatus,
  parseNumberOfItems,
} from './validation';

export function parseIsoTimestamp(value: unknown, fallback?: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value.trim() : parsed.toISOString();
  }
  return fallback || new Date().toISOString();
}

export function mapReferenceFiles(rawFilesInput: unknown): ReferenceFile[] {
  if (!Array.isArray(rawFilesInput)) return [];
  return rawFilesInput
    .map((item: unknown, idx: number): ReferenceFile | null => {
      if (typeof item === 'string' && item.trim()) {
        const url = item.trim();
        const tail = url.split('?')[0].split('/').pop() || `reference_${idx + 1}`;
        return {
          id: `ref_${idx + 1}`,
          name: decodeURIComponent(tail).slice(0, 128) || `reference_${idx + 1}`,
          url,
          fileType: 'Reference File',
          fileSize: '',
        };
      }
      if (!item || typeof item !== 'object') return null;
      const file = item as Record<string, unknown>;
      const url = [file.url, file.downloadUrl, file.fileUrl]
        .find((value): value is string => typeof value === 'string') || '';
      const storagePath =
        typeof file.storagePath === 'string' && file.storagePath.trim()
          ? file.storagePath.trim()
          : typeof file.storage_path === 'string' && file.storage_path.trim()
          ? file.storage_path.trim()
          : undefined;
      if (!url.trim() && !storagePath) return null;
      const name =
        [file.name, file.fileName, file.title].find(
          (value): value is string => typeof value === 'string' && Boolean(value.trim())
        ) || `reference_${idx + 1}`;
      return {
        id: typeof file.id === 'string' && file.id.trim() ? file.id : `ref_${idx + 1}`,
        name,
        url: url.trim(),
        ...(storagePath ? { storagePath } : {}),
        fileType: typeof file.fileType === 'string'
          ? file.fileType
          : typeof file.contentType === 'string'
          ? file.contentType
          : 'Reference File',
        fileSize: typeof file.fileSize === 'string' ? file.fileSize : '',
      };
    })
    .filter((file): file is ReferenceFile => file !== null);
}

function readFirstNonEmptyString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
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

function mapDeliverableRowToOrderFile(row: AdminDeliverableRow): DeliverableFile {
  const size = typeof row.size_bytes === 'number' ? row.size_bytes : 0;
  return {
    id: row.id,
    name: row.name,
    url: '',
    storagePath: row.storage_path,
    version: row.version,
    fileType: row.content_type || 'application/octet-stream',
    fileSize: formatFileSize(size),
    uploadedAt: parseIsoTimestamp(row.created_at),
    uploadedBy: row.uploaded_by,
    notes: row.notes || undefined,
  };
}

export function mapSupabaseBriefToOrder(
  row: AdminBriefRow,
  deliverableRows: AdminDeliverableRow[] = [],
  privateData: AdminPrivateBriefRow | null = null
): Order {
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
    : [];
  const referenceFiles = mapReferenceFiles(rawFilesInput);
  const clientAcceptanceNotes =
    readFirstNonEmptyString(briefData, [
      'clientAcceptanceNotes', 'clientFeedback', 'client_acceptance_notes', 'client_feedback',
    ]) || undefined;
  const clientPaymentConfirmedAtRaw =
    briefData.clientPaymentConfirmedAt ?? briefData.paymentClaimedAt ?? briefData.client_payment_confirmed_at;
  const proofReadyAtRaw = briefData.proofReadyAt ?? briefData.proof_ready_at;
  const reviewRecordedAtRaw = briefData.reviewRecordedAt ?? briefData.review_recorded_at;
  const revisionRequestedAtRaw = briefData.revisionRequestedAt ?? briefData.revision_requested_at;
  const paymentRequestedAtRaw = briefData.paymentRequestedAt ?? briefData.payment_requested_at;
  const quoteAmount =
    readOptionalFiniteNumber(row.quote_amount) ??
    readOptionalFiniteNumber(briefData.quoteAmount) ??
    readOptionalFiniteNumber(briefData.amount) ?? 0;
  const numberOfRevisions =
    readOptionalFiniteNumber(row.number_of_revisions) ??
    readOptionalFiniteNumber(briefData.numberOfRevisions) ??
    readOptionalFiniteNumber(briefData.revisionsIncluded);
  const finalPrintReadyUrls = Array.isArray(briefData.finalPrintReadyUrls)
    ? briefData.finalPrintReadyUrls.filter(
        (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim())
      )
    : undefined;
  const reviewNotes =
    readFirstNonEmptyString(briefData, ['reviewNotes', 'clientReviewUpdate', 'review_notes']) || '';
  const externalDeliverables = Array.isArray(briefData.deliverables)
    ? briefData.deliverables.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    : [];
  const mappedDeliverables = deliverableRows.map(mapDeliverableRowToOrderFile);
  const externalMapped: DeliverableFile[] = externalDeliverables
    .filter((item) => typeof item.url === 'string' && Boolean(item.url.trim()))
    .map((item, index) => ({
      id: typeof item.id === 'string' ? item.id : `external_${row.id}_${index}`,
      name: typeof item.name === 'string' ? item.name : 'External deliverable',
      url: typeof item.url === 'string' ? item.url : '',
      ...(typeof item.storagePath === 'string' ? { storagePath: item.storagePath } : {}),
      version: typeof item.version === 'number' ? item.version : 1,
      fileType: typeof item.fileType === 'string' ? item.fileType : 'External file',
      fileSize: typeof item.fileSize === 'string' ? item.fileSize : 'External HTTPS URL',
      uploadedAt: typeof item.uploadedAt === 'string' ? item.uploadedAt : createdAt,
      uploadedBy: typeof item.uploadedBy === 'string' ? item.uploadedBy : 'Admin',
      notes: typeof item.notes === 'string' ? item.notes : undefined,
    }));

  return {
    id: row.id,
    orderNumber: row.order_number?.trim() ||
      readFirstNonEmptyString(briefData, ['orderNumber', 'briefNumber', 'order_number']) ||
      `PRA-${row.id.substring(0, 4).toUpperCase()}`,
    clientName: row.client_name?.trim() ||
      readFirstNonEmptyString(briefData, ['clientName', 'name', 'client_name']) || 'Anonymous Client',
    clientEmail: row.client_email?.trim() ||
      readFirstNonEmptyString(briefData, ['clientEmail', 'email', 'client_email']),
    clientCompany: readFirstNonEmptyString(briefData, ['clientCompany', 'company', 'client_company']),
    clientPhone: readFirstNonEmptyString(briefData, ['clientPhone', 'phone', 'client_phone']),
    designName: readFirstNonEmptyString(briefData, [
      'designName', 'artworkTitle', 'projectTitle', 'title', 'design_name',
    ]) || 'Untitled Artwork',
    serviceType: readFirstNonEmptyString(briefData, ['serviceType', 'service', 'service_type']),
    printMethod: readFirstNonEmptyString(briefData, ['printMethod', 'method', 'print_method']),
    dimensions: readFirstNonEmptyString(briefData, ['dimensions', 'size']),
    colorRequirements: readFirstNonEmptyString(briefData, ['colorRequirements', 'colors', 'color_requirements']),
    garmentType: readFirstNonEmptyString(briefData, ['garmentType', 'garment', 'substrate', 'garment_type']),
    turnaroundUrgency: row.delivery_time?.trim() ||
      readFirstNonEmptyString(briefData, ['turnaroundUrgency', 'turnaround', 'deliveryTime', 'delivery_time']) || '',
    numberOfItems: parseNumberOfItems(
      briefData.numberOfItems ?? briefData.itemCount ?? briefData.itemsCount ?? briefData.number_of_items
    ),
    artworkComplexity: normalizeArtworkComplexity(
      briefData.artworkComplexity ?? briefData.complexityLevel ?? briefData.complexity ?? briefData.artwork_complexity
    ),
    numberOfRevisions,
    deliveryRevisionsUnlocked: briefData.deliveryRevisionsUnlocked === true,
    sourceBriefId: readFirstNonEmptyString(briefData, ['sourceBriefId', 'source_brief_id']) || row.id,
    clientUid: row.client_id?.trim() || readFirstNonEmptyString(briefData, ['clientUid', 'userId', 'client_id']) || undefined,
    briefInstructions: readFirstNonEmptyString(briefData, ['briefInstructions', 'instructions', 'description', 'notes', 'brief_instructions']),
    emailSent: typeof briefData.emailSent === 'boolean' ? briefData.emailSent : undefined,
    emailSentAt: briefData.emailSentAt ? parseIsoTimestamp(briefData.emailSentAt, '') : undefined,
    emailDeliveryError: readFirstNonEmptyString(briefData, ['emailDeliveryError']) || undefined,
    lastStatusEmailStage: readFirstNonEmptyString(briefData, ['lastStatusEmailStage']) || undefined,
    lastStatusEmailProvider: readFirstNonEmptyString(briefData, ['lastStatusEmailProvider']) || undefined,
    lastStatusEmailSentAt: briefData.lastStatusEmailSentAt ? parseIsoTimestamp(briefData.lastStatusEmailSentAt, '') : undefined,
    lastStatusEmailError: readFirstNonEmptyString(briefData, ['lastStatusEmailError']) || undefined,
    referenceFiles,
    status: normalizeOrderStatus(row.status),
    quoteAmount,
    currency: normalizeCurrency(row.currency),
    quoteBreakdown: readFirstNonEmptyString(briefData, ['quoteBreakdown', 'quote_breakdown']),
    paymentLink: row.payment_link?.trim() || readFirstNonEmptyString(briefData, ['paymentLink', 'paymentUrl', 'payment_link']) || '',
    paymentInstructions: row.payment_instructions?.trim() || readFirstNonEmptyString(briefData, ['paymentInstructions', 'payment_instructions']) || '',
    paymentStatus: normalizePaymentStatus(row.payment_status),
    paymentRequestedAt: paymentRequestedAtRaw ? parseIsoTimestamp(paymentRequestedAtRaw, '') : undefined,
    paymentRequestedBy: readFirstNonEmptyString(briefData, ['paymentRequestedBy', 'payment_requested_by']) || undefined,
    paymentVerifiedAt: row.payment_verified_at ? parseIsoTimestamp(row.payment_verified_at, '') : undefined,
    paymentVerifiedBy: row.payment_verified_by?.trim() || undefined,
    paymentReference: privateData?.payment_reference?.trim() || undefined,
    clientPaymentConfirmedAt: clientPaymentConfirmedAtRaw ? parseIsoTimestamp(clientPaymentConfirmedAtRaw, '') : undefined,
    clientPaymentReference: row.client_payment_reference?.trim() || undefined,
    deliverables: [...mappedDeliverables, ...externalMapped],
    deliverableSummaries: mappedDeliverables.map((file) => ({
      id: file.id, name: file.name, version: file.version, fileType: file.fileType,
      fileSize: file.fileSize, uploadedAt: file.uploadedAt, notes: file.notes,
    })),
    proofUrl: readFirstNonEmptyString(briefData, ['proofUrl', 'proof_url']) || undefined,
    finalFilesUrl: readFirstNonEmptyString(briefData, ['finalFilesUrl', 'final_files_url']) || undefined,
    watermarkedProofUrl: readFirstNonEmptyString(briefData, ['watermarkedProofUrl', 'watermarked_proof_url']) || undefined,
    watermarkedProofStoragePath: readFirstNonEmptyString(briefData, [
      'watermarkedProofStoragePath', 'watermarked_proof_storage_path', 'proofStoragePath',
    ]) || undefined,
    finalPrintReadyUrls,
    proofReadyAt: proofReadyAtRaw ? parseIsoTimestamp(proofReadyAtRaw, '') : undefined,
    reviewNotes,
    clientReviewUpdate: reviewNotes,
    reviewRecordedAt: reviewRecordedAtRaw ? parseIsoTimestamp(reviewRecordedAtRaw, '') : undefined,
    reviewRecordedBy: readFirstNonEmptyString(briefData, ['reviewRecordedBy', 'review_recorded_by']) || undefined,
    revisionNotes: row.revision_note?.trim() || readFirstNonEmptyString(briefData, ['revisionNotes', 'revision_note']) || '',
    revisionRequestedAt: revisionRequestedAtRaw ? parseIsoTimestamp(revisionRequestedAtRaw, '') : undefined,
    revisionHistory: Array.isArray(briefData.revisionHistory) ? briefData.revisionHistory : [],
    activityHistory: Array.isArray(briefData.activityHistory) ? briefData.activityHistory : [],
    acceptedAt: row.accepted_at ? parseIsoTimestamp(row.accepted_at, '') : undefined,
    clientAcceptanceNotes,
    clientFeedback: clientAcceptanceNotes,
    internalAdminNotes: privateData?.internal_admin_notes || '',
    createdAt,
    updatedAt,
  };
}
