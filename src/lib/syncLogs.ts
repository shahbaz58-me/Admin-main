import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  SyncDirection,
  SyncLogEntry,
  SyncLogStatus,
  SyncOperation,
} from '../types';

export const SYNC_LOGS_COLLECTION = 'sync_logs';
export const SHARED_DATABASE_ID = 'ai-studio-7913c6fb-2aa9-4386-acf7-210eb4b17b26';
export const CLIENT_DATABASE_ID = SHARED_DATABASE_ID;
export const ADMIN_DATABASE_ID = SHARED_DATABASE_ID;

export interface RecordSyncLogInput {
  logId?: string;
  direction: SyncDirection;
  operation: SyncOperation;
  status: SyncLogStatus;
  sourceDatabase?: string;
  targetDatabase?: string;
  sourceDocId?: string;
  targetDocId?: string;
  orderNumber?: string;
  retryCount?: number;
  maxRetries?: number;
  payloadHash?: string;
  errorCode?: string;
  errorMessage?: string;
  details?: string;
  actorEmail?: string;
  lastRetryAt?: string;
  resolvedAt?: string;
}

export interface UpdateSyncLogRetryInput {
  status: SyncLogStatus;
  retryCount: number;
  operation?: SyncOperation;
  targetDocId?: string;
  orderNumber?: string;
  payloadHash?: string;
  errorCode?: string;
  errorMessage?: string;
  details?: string;
  actorEmail?: string;
  lastRetryAt?: string;
  resolvedAt?: string;
}

function clampString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

function clampInt(value: unknown, fallback: number, min = 0, max = 20): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(Math.max(num, min), max);
}

export function extractSyncErrorDetails(error: unknown): {
  errorCode: string;
  errorMessage: string;
} {
  if (error && typeof error === 'object') {
    const errObj = error as { code?: unknown; message?: unknown };
    const code =
      typeof errObj.code === 'string' && errObj.code.trim()
        ? errObj.code.trim().slice(0, 64)
        : 'SYNC_ERROR';
    const message =
      typeof errObj.message === 'string' && errObj.message.trim()
        ? errObj.message.trim().slice(0, 1000)
        : String(error).slice(0, 1000);
    return { errorCode: code, errorMessage: message };
  }

  return {
    errorCode: 'SYNC_ERROR',
    errorMessage: String(error ?? 'Unknown synchronization error').slice(0, 1000),
  };
}

/**
 * Builds a Firestore-safe document ID matching ^[a-zA-Z0-9_-]+$ (max 128 chars).
 */
export function buildSyncLogId(
  direction: SyncDirection,
  sourceDocId?: string,
  suffix?: string
): string | null {
  if (!sourceDocId) return null;
  const raw = `${direction}_${sourceDocId}${suffix ? `_${suffix}` : ''}`;
  const safe = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return safe.length > 0 ? safe : null;
}

/**
 * Normalizes and enforces strict volumetric bounds matching firebase-blueprint.json
 * and firestore.rules before writing to the Admin Database sync_logs collection.
 */
export function buildSyncLogPayload(
  input: RecordSyncLogInput,
  now = new Date().toISOString()
): Omit<SyncLogEntry, 'id'> {
  const safeNow = clampString(now, 64) || new Date().toISOString();
  const payload: Omit<SyncLogEntry, 'id'> = {
    direction: input.direction,
    operation: input.operation,
    status: input.status,
    sourceDatabase: clampString(input.sourceDatabase, 128) || CLIENT_DATABASE_ID,
    targetDatabase: clampString(input.targetDatabase, 128) || ADMIN_DATABASE_ID,
    retryCount: clampInt(input.retryCount, 0, 0, 20),
    maxRetries: clampInt(input.maxRetries, 3, 0, 20),
    createdAt: safeNow,
    updatedAt: safeNow,
  };

  const sourceDocId = clampString(input.sourceDocId, 128);
  if (sourceDocId) payload.sourceDocId = sourceDocId;

  const targetDocId = clampString(input.targetDocId, 128);
  if (targetDocId) payload.targetDocId = targetDocId;

  const orderNumber = clampString(input.orderNumber, 32);
  if (orderNumber) payload.orderNumber = orderNumber;

  const payloadHash = clampString(input.payloadHash, 128);
  if (payloadHash) payload.payloadHash = payloadHash;

  const errorCode = clampString(input.errorCode, 64);
  if (errorCode) payload.errorCode = errorCode;

  const errorMessage = clampString(input.errorMessage, 1000);
  if (errorMessage) payload.errorMessage = errorMessage;

  const details = clampString(input.details, 1000);
  if (details) payload.details = details;

  const actorEmail = clampString(input.actorEmail, 128);
  if (actorEmail) payload.actorEmail = actorEmail;

  const lastRetryAt = clampString(input.lastRetryAt, 64);
  if (lastRetryAt) payload.lastRetryAt = lastRetryAt;

  const resolvedAt =
    clampString(input.resolvedAt, 64) || (input.status === 'success' ? safeNow : undefined);
  if (resolvedAt) payload.resolvedAt = resolvedAt;

  return payload;
}

/**
 * Creates a new audit log entry in the Admin Database `sync_logs` collection.
 */
export async function recordSyncLog(input: RecordSyncLogInput): Promise<string> {
  const payload = buildSyncLogPayload(input);
  const explicitId = input.logId ? input.logId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128) : '';

  try {
    if (explicitId) {
      await setDoc(doc(db, SYNC_LOGS_COLLECTION, explicitId), payload, { merge: false });
      return explicitId;
    }
    const docRef = await addDoc(collection(db, SYNC_LOGS_COLLECTION), payload);
    return docRef.id;
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.CREATE,
      explicitId ? `${SYNC_LOGS_COLLECTION}/${explicitId}` : SYNC_LOGS_COLLECTION
    );
  }
}

/**
 * Updates an existing `sync_logs` entry in the Admin Database with retry count,
 * latest status, error context, or completion timestamp.
 */
export async function recordSyncRetry(
  logId: string,
  input: UpdateSyncLogRetryInput
): Promise<void> {
  const safeId = logId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const docPath = `${SYNC_LOGS_COLLECTION}/${safeId}`;
  const now = new Date().toISOString();

  const updatePayload: Record<string, unknown> = {
    status: input.status,
    retryCount: clampInt(input.retryCount, 0, 0, 20),
    updatedAt: now,
  };

  if (input.operation) updatePayload.operation = input.operation;

  const targetDocId = clampString(input.targetDocId, 128);
  if (targetDocId) updatePayload.targetDocId = targetDocId;

  const orderNumber = clampString(input.orderNumber, 32);
  if (orderNumber) updatePayload.orderNumber = orderNumber;

  const payloadHash = clampString(input.payloadHash, 128);
  if (payloadHash) updatePayload.payloadHash = payloadHash;

  if (input.errorCode !== undefined) {
    updatePayload.errorCode = input.errorCode.trim().slice(0, 64);
  }
  if (input.errorMessage !== undefined) {
    updatePayload.errorMessage = input.errorMessage.trim().slice(0, 1000);
  }

  const details = clampString(input.details, 1000);
  if (details) updatePayload.details = details;

  const actorEmail = clampString(input.actorEmail, 128);
  if (actorEmail) updatePayload.actorEmail = actorEmail;

  const lastRetryAt = clampString(input.lastRetryAt, 64) || (input.retryCount > 0 ? now : undefined);
  if (lastRetryAt) updatePayload.lastRetryAt = lastRetryAt;

  if (input.status === 'success') {
    updatePayload.resolvedAt = clampString(input.resolvedAt, 64) || now;
  }

  try {
    await updateDoc(doc(db, SYNC_LOGS_COLLECTION, safeId), updatePayload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, docPath);
  }
}

export interface ExecuteWithSyncAuditOptions {
  direction: SyncDirection;
  operation: SyncOperation;
  sourceDatabase?: string;
  targetDatabase?: string;
  sourceDocId?: string;
  targetDocId?: string;
  orderNumber?: string;
  payloadHash?: string;
  actorEmail?: string;
  maxRetries?: number;
  baseDelayMs?: number;
  logId?: string;
  createLog?: (input: RecordSyncLogInput) => Promise<string>;
  updateLog?: (logId: string, input: UpdateSyncLogRetryInput) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Executes a synchronization task with exponential backoff retries while recording
 * initial status, each retry attempt, errors, and final resolution in `sync_logs`.
 */
export async function executeWithSyncAudit<T>(
  options: ExecuteWithSyncAuditOptions,
  fn: (attempt: number) => Promise<T>
): Promise<{ result: T; logId: string; attempts: number }> {
  const maxRetries = clampInt(options.maxRetries, 3, 0, 20);
  const baseDelayMs = Math.max(0, options.baseDelayMs ?? 300);
  const createLog = options.createLog ?? recordSyncLog;
  const updateLog = options.updateLog ?? recordSyncRetry;
  const sleepFn = options.sleep ?? defaultSleep;

  const logId = await createLog({
    logId: options.logId,
    direction: options.direction,
    operation: options.operation,
    status: 'pending',
    sourceDatabase: options.sourceDatabase,
    targetDatabase: options.targetDatabase,
    sourceDocId: options.sourceDocId,
    targetDocId: options.targetDocId,
    orderNumber: options.orderNumber,
    retryCount: 0,
    maxRetries,
    payloadHash: options.payloadHash,
    actorEmail: options.actorEmail,
    details: `Started ${options.direction} (${options.operation}).`,
  });

  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn(attempt);
      await updateLog(logId, {
        status: 'success',
        retryCount: attempt,
        targetDocId: options.targetDocId,
        orderNumber: options.orderNumber,
        payloadHash: options.payloadHash,
        errorCode: '',
        errorMessage: '',
        details:
          attempt === 0
            ? `Completed ${options.direction} (${options.operation}) on first attempt.`
            : `Completed ${options.direction} (${options.operation}) after ${attempt} retr${
                attempt === 1 ? 'y' : 'ies'
              }.`,
        actorEmail: options.actorEmail,
      });
      return { result, logId, attempts: attempt + 1 };
    } catch (err) {
      lastError = err;
      const { errorCode, errorMessage } = extractSyncErrorDetails(err);
      const hasMoreRetries = attempt < maxRetries;

      await updateLog(logId, {
        status: hasMoreRetries ? 'retrying' : 'failed',
        operation: hasMoreRetries ? 'retry' : options.operation,
        retryCount: attempt + (hasMoreRetries ? 1 : 0),
        errorCode,
        errorMessage,
        details: hasMoreRetries
          ? `Attempt ${attempt + 1} failed (${errorCode}). Scheduling retry ${attempt + 1}/${maxRetries}.`
          : `Synchronization failed permanently after ${attempt + 1} attempt(s): ${errorCode}.`,
        actorEmail: options.actorEmail,
      });

      if (hasMoreRetries) {
        const backoffMs = baseDelayMs * Math.pow(2, attempt);
        if (backoffMs > 0) {
          await sleepFn(backoffMs);
        }
      }
    }
  }

  throw lastError;
}

/**
 * Fetches recent synchronization audit logs from the Admin Database.
 */
export async function fetchRecentSyncLogs(maxEntries = 50): Promise<SyncLogEntry[]> {
  const safeLimit = Math.min(Math.max(1, Math.trunc(maxEntries)), 200);
  const q = query(
    collection(db, SYNC_LOGS_COLLECTION),
    orderBy('createdAt', 'desc'),
    limit(safeLimit)
  );
  try {
    const snapshot = await getDocs(q);
    return snapshot.docs.map((docSnap) => ({
      id: docSnap.id,
      ...(docSnap.data() as Omit<SyncLogEntry, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, SYNC_LOGS_COLLECTION);
  }
}

/**
 * Subscribes to real-time `sync_logs` entries in the Admin Database.
 */
export function subscribeToSyncLogs(
  onData: (logs: SyncLogEntry[]) => void,
  onError?: (err: unknown) => void,
  maxEntries = 50
): () => void {
  const safeLimit = Math.min(Math.max(1, Math.trunc(maxEntries)), 200);
  const q = query(
    collection(db, SYNC_LOGS_COLLECTION),
    orderBy('createdAt', 'desc'),
    limit(safeLimit)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const entries: SyncLogEntry[] = snapshot.docs.map((docSnap) => ({
        id: docSnap.id,
        ...(docSnap.data() as Omit<SyncLogEntry, 'id'>),
      }));
      onData(entries);
    },
    (error) => {
      if (onError) {
        onError(error);
      }
      try {
        handleFirestoreError(error, OperationType.LIST, SYNC_LOGS_COLLECTION);
      } catch {
        // Logged via handleFirestoreError
      }
    }
  );
}
