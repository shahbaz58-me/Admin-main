import type { ActivityLogEntry } from '../types';
import {
  appendActivityEvent,
  extractSupabaseStorageLocation,
  isValidReferenceStoragePath,
  normalizeOrderStatus,
} from './validation';
import { sanitizeActivityHistoryForClient } from './syncMappers';

export const COMPLETED_ORDER_RETENTION_DAYS = 10;
export const COMPLETED_ORDER_RETENTION_MS =
  COMPLETED_ORDER_RETENTION_DAYS * 24 * 60 * 60 * 1000;

export const ORDER_STORAGE_BUCKETS = [
  'deliverables',
  'brief-references',
  'payment-proofs',
  'order-files',
] as const;

export const BRIEF_DATA_REFERENCE_ARRAY_KEYS = [
  'referenceFiles',
  'files',
  'attachments',
  'reference_files',
  'referenceArtwork',
  'reference_artwork',
  'artworkFiles',
  'artwork_files',
  'uploadedFiles',
  'uploaded_files',
] as const;

export const BRIEF_DATA_EMPTY_ARRAY_ON_PURGE_KEYS = [
  ...BRIEF_DATA_REFERENCE_ARRAY_KEYS,
  'deliverables',
  'deliverableSummaries',
  'finalPrintReadyUrls',
] as const;

export const BRIEF_DATA_DELETE_ON_PURGE_KEYS = [
  'watermarkedProofStoragePath',
  'watermarked_proof_storage_path',
  'watermarkedProofUrl',
  'watermarked_proof_url',
  'proofUrl',
  'proof_url',
  'finalFilesUrl',
  'final_files_url',
  'proofReadyAt',
  'proof_ready_at',
] as const;

const SENSITIVE_BRIEF_DATA_KEYS = [
  'internalAdminNotes',
  'admin_notes',
  'paymentReference',
  'payment_reference',
] as const;

export interface RetentionOrderLike {
  id?: string;
  status?: unknown;
  acceptedAt?: string | null;
  accepted_at?: string | null;
  updatedAt?: string | null;
  updated_at?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
  filesPurgedAt?: string | null;
  files_purged_at?: string | null;
  briefData?: Record<string, unknown> | null;
  brief_data?: Record<string, unknown> | null;
}

export interface CompletedOrderRetentionState {
  isCompleted: boolean;
  isPurged: boolean;
  isExpired: boolean;
  needsPurge: boolean;
  completedAt: string | null;
  expiresAt: string | null;
  purgedAt: string | null;
  daysRemaining: number | null;
  msRemaining: number | null;
  retentionDays: number;
}

export interface StorageObjectTarget {
  bucket: string;
  storagePath: string;
}

function readValidIsoTimestamp(value: unknown): { iso: string; ms: number } | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return { iso: new Date(ms).toISOString(), ms };
}

function extractBriefDataRecord(input: RetentionOrderLike): Record<string, unknown> {
  const raw = input.briefData ?? input.brief_data;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw;
  }
  return {};
}

export function getCompletedOrderRetentionState(
  input: RetentionOrderLike,
  nowMs: number = Date.now()
): CompletedOrderRetentionState {
  const normalizedStatus = normalizeOrderStatus(input.status);
  if (normalizedStatus !== 'Completed') {
    return {
      isCompleted: false,
      isPurged: false,
      isExpired: false,
      needsPurge: false,
      completedAt: null,
      expiresAt: null,
      purgedAt: null,
      daysRemaining: null,
      msRemaining: null,
      retentionDays: COMPLETED_ORDER_RETENTION_DAYS,
    };
  }

  const briefData = extractBriefDataRecord(input);
  const purged =
    readValidIsoTimestamp(input.filesPurgedAt) ??
    readValidIsoTimestamp(input.files_purged_at) ??
    readValidIsoTimestamp(briefData.filesPurgedAt) ??
    readValidIsoTimestamp(briefData.files_purged_at);

  const completed =
    readValidIsoTimestamp(input.acceptedAt) ??
    readValidIsoTimestamp(input.accepted_at) ??
    readValidIsoTimestamp(briefData.acceptedAt) ??
    readValidIsoTimestamp(briefData.accepted_at) ??
    readValidIsoTimestamp(input.updatedAt) ??
    readValidIsoTimestamp(input.updated_at) ??
    readValidIsoTimestamp(briefData.updatedAt) ??
    readValidIsoTimestamp(input.createdAt) ??
    readValidIsoTimestamp(input.created_at) ??
    readValidIsoTimestamp(briefData.createdAt);

  if (!completed) {
    return {
      isCompleted: true,
      isPurged: Boolean(purged),
      isExpired: false,
      needsPurge: false,
      completedAt: null,
      expiresAt: null,
      purgedAt: purged?.iso ?? null,
      daysRemaining: null,
      msRemaining: null,
      retentionDays: COMPLETED_ORDER_RETENTION_DAYS,
    };
  }

  const expiresAtMs = completed.ms + COMPLETED_ORDER_RETENTION_MS;
  const msRemaining = Math.max(0, expiresAtMs - nowMs);
  const isExpired = nowMs >= expiresAtMs;
  const isPurged = Boolean(purged);
  const daysRemaining = isExpired
    ? 0
    : Math.ceil(msRemaining / (24 * 60 * 60 * 1000));

  return {
    isCompleted: true,
    isPurged,
    isExpired,
    needsPurge: isExpired && !isPurged,
    completedAt: completed.iso,
    expiresAt: new Date(expiresAtMs).toISOString(),
    purgedAt: purged?.iso ?? null,
    daysRemaining,
    msRemaining,
    retentionDays: COMPLETED_ORDER_RETENTION_DAYS,
  };
}

function readFirstString(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim();
    }
  }
  return '';
}

export function collectOrderStorageLocations(params: {
  orderId: string;
  briefData?: Record<string, unknown> | null;
  deliverables?: Array<{
    url?: unknown;
    storagePath?: unknown;
    storage_path?: unknown;
    bucket?: unknown;
  }> | null;
  paymentProofs?: Array<{
    storagePath?: unknown;
    storage_path?: unknown;
    bucket?: unknown;
  }> | null;
  messages?: Array<{
    attachments?: unknown;
  }> | null;
}): {
  objects: StorageObjectTarget[];
  folderPrefixes: string[];
} {
  const seen = new Set<string>();
  const objects: StorageObjectTarget[] = [];

  const pushTarget = (bucket: string, rawPath: string) => {
    const cleanBucket = bucket.trim();
    const cleanPath = rawPath.trim().replace(/^\/+/, '');
    if (!cleanBucket || !cleanPath) return;
    if (!isValidReferenceStoragePath(cleanPath, { allowSingleSegment: true })) return;

    for (const knownBucket of ORDER_STORAGE_BUCKETS) {
      if (cleanPath.startsWith(`${knownBucket}/`)) {
        const stripped = cleanPath.slice(knownBucket.length + 1);
        if (stripped) {
          const strippedKey = `${knownBucket}::${stripped}`;
          if (!seen.has(strippedKey)) {
            seen.add(strippedKey);
            objects.push({ bucket: knownBucket, storagePath: stripped });
          }
        }
      }
    }

    const key = `${cleanBucket}::${cleanPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    objects.push({ bucket: cleanBucket, storagePath: cleanPath });
  };

  const inspectEntry = (entry: unknown, fallbackBuckets: readonly string[]) => {
    if (typeof entry === 'string' && entry.trim()) {
      const raw = entry.trim();
      const extracted = extractSupabaseStorageLocation(raw);
      if (extracted) {
        pushTarget(extracted.bucket, extracted.storagePath);
        return;
      }
      if (isValidReferenceStoragePath(raw, { allowSingleSegment: false })) {
        for (const bucket of fallbackBuckets) {
          pushTarget(bucket, raw);
        }
      }
      return;
    }

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return;
    }

    const rec = entry as Record<string, unknown>;
    const explicitBucket = readFirstString(rec, [
      'bucket',
      'storageBucket',
      'storage_bucket',
      'bucketName',
      'bucket_name',
      'bucketId',
      'bucket_id',
    ]);
    const rawStoragePath = readFirstString(rec, [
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
    const rawUrl = readFirstString(rec, [
      'url',
      'downloadUrl',
      'download_url',
      'fileUrl',
      'file_url',
      'signedUrl',
      'signed_url',
      'publicUrl',
      'public_url',
    ]);

    if (rawStoragePath) {
      const targetBuckets = explicitBucket ? [explicitBucket] : fallbackBuckets;
      for (const bucket of targetBuckets) {
        pushTarget(bucket, rawStoragePath);
      }
    }

    if (rawUrl) {
      const extracted = extractSupabaseStorageLocation(rawUrl);
      if (extracted) {
        pushTarget(extracted.bucket, extracted.storagePath);
      } else if (isValidReferenceStoragePath(rawUrl, { allowSingleSegment: false })) {
        const targetBuckets = explicitBucket ? [explicitBucket] : fallbackBuckets;
        for (const bucket of targetBuckets) {
          pushTarget(bucket, rawUrl);
        }
      }
    }
  };

  const briefData =
    params.briefData && typeof params.briefData === 'object' && !Array.isArray(params.briefData)
      ? params.briefData
      : {};

  for (const arrayKey of BRIEF_DATA_REFERENCE_ARRAY_KEYS) {
    const items = briefData[arrayKey];
    if (Array.isArray(items)) {
      for (const item of items) {
        inspectEntry(item, ['brief-references', 'order-files']);
      }
    }
  }

  if (Array.isArray(briefData.deliverables)) {
    for (const deliv of briefData.deliverables) {
      inspectEntry(deliv, ['deliverables']);
    }
  }

  if (Array.isArray(briefData.finalPrintReadyUrls)) {
    for (const url of briefData.finalPrintReadyUrls) {
      inspectEntry(url, ['deliverables']);
    }
  }

  const singlePathCandidates: Array<[string, readonly string[]]> = [
    [readFirstString(briefData, ['watermarkedProofStoragePath', 'watermarked_proof_storage_path']), ['deliverables']],
    [readFirstString(briefData, ['watermarkedProofUrl', 'watermarked_proof_url']), ['deliverables']],
    [readFirstString(briefData, ['proofUrl', 'proof_url']), ['deliverables']],
    [readFirstString(briefData, ['finalFilesUrl', 'final_files_url']), ['deliverables']],
  ];
  for (const [val, buckets] of singlePathCandidates) {
    if (val) {
      inspectEntry(val, buckets);
    }
  }

  if (Array.isArray(params.deliverables)) {
    for (const row of params.deliverables) {
      inspectEntry(row, ['deliverables']);
    }
  }

  if (Array.isArray(params.paymentProofs)) {
    for (const row of params.paymentProofs) {
      inspectEntry(row, ['payment-proofs']);
    }
  }

  if (Array.isArray(params.messages)) {
    for (const msg of params.messages) {
      if (Array.isArray(msg.attachments)) {
        for (const att of msg.attachments) {
          inspectEntry(att, ['brief-references', 'order-files', 'deliverables']);
        }
      }
    }
  }

  const cleanOrderId = params.orderId.trim();
  const folderPrefixes = cleanOrderId
    ? [
        `briefs/${cleanOrderId}/deliverables`,
        `briefs/${cleanOrderId}/proofs`,
        `briefs/${cleanOrderId}/references`,
        `briefs/${cleanOrderId}/attachments`,
        `briefs/${cleanOrderId}`,
        cleanOrderId,
      ]
    : [];

  return { objects, folderPrefixes };
}

export function buildPurgedBriefData(
  existingBriefData: Record<string, unknown> | null | undefined,
  options: {
    purgedAt: string;
    deletedFileCount: number;
    existingActivityHistory?: ActivityLogEntry[];
  }
): Record<string, unknown> {
  const next: Record<string, unknown> =
    existingBriefData &&
    typeof existingBriefData === 'object' &&
    !Array.isArray(existingBriefData)
      ? { ...existingBriefData }
      : {};

  for (const key of BRIEF_DATA_EMPTY_ARRAY_ON_PURGE_KEYS) {
    next[key] = [];
  }

  for (const key of BRIEF_DATA_DELETE_ON_PURGE_KEYS) {
    delete next[key];
  }

  for (const key of SENSITIVE_BRIEF_DATA_KEYS) {
    delete next[key];
  }

  next.downloadUnlocked = false;
  next.filesPurgedAt = options.purgedAt;
  next.filesPurgeReason = '10_day_retention';
  next.retentionPolicyDays = COMPLETED_ORDER_RETENTION_DAYS;
  next.deletedFileCount = Math.max(0, Math.floor(options.deletedFileCount));
  next.updatedAt = options.purgedAt;
  next.lastSyncedBy = 'retention_policy';

  const baseHistory = Array.isArray(options.existingActivityHistory)
    ? options.existingActivityHistory
    : Array.isArray(next.activityHistory)
    ? (next.activityHistory as ActivityLogEntry[])
    : [];

  const updatedHistory = appendActivityEvent(baseHistory, {
    eventKey: 'retention_purge_10d',
    action: 'Files & Attachments Auto-Deleted (10-Day Retention)',
    details:
      'All uploaded reference files, deliverables, payment proofs, and chat attachments were automatically deleted 10 days after order completion.',
    actorRole: 'system',
    timestamp: options.purgedAt,
  });

  next.activityHistory = sanitizeActivityHistoryForClient(updatedHistory);
  return next;
}
