import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './supabase.types';
import {
  ORDER_STORAGE_BUCKETS,
  collectOrderStorageLocations,
} from './completedOrderRetention';
import { canDeleteBriefOrder } from './validation';

const MISSING_RELATION_CODES = new Set(['42P01', 'PGRST205']);
const RLS_PERMISSION_CODES = new Set(['42501', 'PGRST301']);

function getErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? code.trim() : '';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object') {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return String(err || '');
}

function isMissingRelationError(err: unknown): boolean {
  const code = getErrorCode(err);
  if (MISSING_RELATION_CODES.has(code)) return true;
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes('does not exist') || msg.includes('could not find the table');
}

function isMissingStorageResourceError(err: unknown): boolean {
  const statusCode = String((err as { statusCode?: unknown; status?: unknown })?.statusCode ?? (err as { status?: unknown })?.status ?? '');
  const msg = getErrorMessage(err).toLowerCase();
  return (
    statusCode === '404' ||
    msg.includes('bucket not found') ||
    msg.includes('object not found') ||
    msg.includes('not found')
  );
}

function isRlsDeniedError(err: unknown): boolean {
  const code = getErrorCode(err);
  if (RLS_PERMISSION_CODES.has(code)) return true;
  const msg = getErrorMessage(err).toLowerCase();
  return msg.includes('permission denied') || msg.includes('row-level security');
}

async function listPathsUnderPrefix(
  client: SupabaseClient<Database>,
  bucket: string,
  prefix: string,
  depth = 0
): Promise<string[]> {
  if (depth > 3 || !prefix) return [];

  const { data, error } = await client.storage.from(bucket).list(prefix, {
    limit: 1000,
    sortBy: { column: 'name', order: 'asc' },
  });

  if (error) {
    if (isMissingStorageResourceError(error) || isRlsDeniedError(error)) {
      return [];
    }
    return [];
  }

  const collected: string[] = [];
  for (const item of data || []) {
    if (!item?.name || item.name === '.emptyFolderPlaceholder') continue;
    const fullPath = `${prefix}/${item.name}`.replace(/\/+/g, '/');
    if (item.id === null) {
      const nested = await listPathsUnderPrefix(client, bucket, fullPath, depth + 1);
      collected.push(...nested);
    } else {
      collected.push(fullPath);
    }
  }
  return collected;
}

export interface CompleteBriefDeleteResult {
  orderId: string;
  reason: 'completed' | 'payment_unverified';
  deletedFilesCount: number;
}

export async function deleteBriefAndStorageCompletely(
  client: SupabaseClient<Database>,
  orderId: string
): Promise<CompleteBriefDeleteResult> {
  const cleanOrderId = orderId.trim();
  if (!cleanOrderId) {
    throw Object.assign(new Error('Invalid brief ID.'), { status: 400 });
  }

  const { data: briefRow, error: briefError } = await client
    .from('briefs')
    .select('id, status, payment_status, payment_verified_at, brief_data')
    .eq('id', cleanOrderId)
    .maybeSingle();

  if (briefError) {
    throw briefError;
  }

  if (!briefRow) {
    throw Object.assign(new Error(`Order ${cleanOrderId} not found.`), {
      code: 'BRIEF_NOT_FOUND',
      status: 404,
    });
  }

  const briefData =
    briefRow.brief_data && typeof briefRow.brief_data === 'object' && !Array.isArray(briefRow.brief_data)
      ? (briefRow.brief_data as Record<string, unknown>)
      : {};

  const eligibility = canDeleteBriefOrder({
    status: briefRow.status,
    paymentStatus:
      typeof briefRow.payment_status === 'string' && briefRow.payment_status
        ? briefRow.payment_status
        : (briefData.paymentStatus as string | undefined),
    paymentVerifiedAt:
      briefRow.payment_verified_at ??
      (typeof briefData.paymentVerifiedAt === 'string' ? briefData.paymentVerifiedAt : null),
  });

  if (eligibility.allowed === false) {
    throw Object.assign(new Error(eligibility.reason), {
      code: 'BRIEF_DELETE_NOT_ELIGIBLE',
      status: 409,
    });
  }

  const [delivRes, proofsRes, msgsRes] = await Promise.all([
    client.from('deliverables').select('storage_path, name').eq('brief_id', cleanOrderId),
    client.from('payment_proofs').select('storage_path').eq('brief_id', cleanOrderId),
    client.from('messages').select('attachments').eq('brief_id', cleanOrderId),
  ]);

  if (delivRes.error && !isMissingRelationError(delivRes.error)) {
    throw delivRes.error;
  }
  if (proofsRes.error && !isMissingRelationError(proofsRes.error)) {
    throw proofsRes.error;
  }
  if (msgsRes.error && !isMissingRelationError(msgsRes.error)) {
    throw msgsRes.error;
  }

  const locations = collectOrderStorageLocations({
    orderId: cleanOrderId,
    briefData,
    deliverables: delivRes.data ?? [],
    paymentProofs: proofsRes.data ?? [],
    messages: msgsRes.data ?? [],
  });

  const pathsByBucket = new Map<string, Set<string>>();
  for (const obj of locations.objects) {
    if (!pathsByBucket.has(obj.bucket)) {
      pathsByBucket.set(obj.bucket, new Set());
    }
    pathsByBucket.get(obj.bucket)!.add(obj.storagePath);
  }

  for (const bucket of ORDER_STORAGE_BUCKETS) {
    for (const prefix of locations.folderPrefixes) {
      const listed = await listPathsUnderPrefix(client, bucket, prefix);
      if (listed.length > 0) {
        if (!pathsByBucket.has(bucket)) {
          pathsByBucket.set(bucket, new Set());
        }
        const bucketSet = pathsByBucket.get(bucket)!;
        for (const p of listed) {
          bucketSet.add(p);
        }
      }
    }
  }

  let deletedFilesCount = 0;
  for (const [bucket, pathSet] of pathsByBucket.entries()) {
    const allPaths = Array.from(pathSet).filter(Boolean);
    for (let i = 0; i < allPaths.length; i += 100) {
      const chunk = allPaths.slice(i, i + 100);
      const { data: removed, error: removeErr } = await client.storage.from(bucket).remove(chunk);
      if (removeErr) {
        if (isMissingStorageResourceError(removeErr)) {
          continue;
        }
        throw removeErr;
      }
      deletedFilesCount += Array.isArray(removed) ? removed.length : chunk.length;
    }
  }

  // Delete explicit child rows first (notably notifications where FK may be ON DELETE SET NULL)
  const strictChildTables: Array<'notifications' | 'messages' | 'brief_admin_private'> = [
    'notifications',
    'messages',
    'brief_admin_private',
  ];
  for (const table of strictChildTables) {
    const { error } = await client.from(table).delete().eq('brief_id', cleanOrderId);
    if (error && !isMissingRelationError(error)) {
      throw error;
    }
  }

  // Delete cascade child tables gracefully (falls back cleanly to briefs ON DELETE CASCADE if RLS denies direct child delete)
  const cascadeChildTables: Array<'deliverables' | 'payment_proofs' | 'order_events'> = [
    'deliverables',
    'payment_proofs',
    'order_events',
  ];
  for (const table of cascadeChildTables) {
    const { error } = await client.from(table).delete().eq('brief_id', cleanOrderId);
    if (error && !isMissingRelationError(error) && !isRlsDeniedError(error)) {
      throw error;
    }
  }

  const { data: deletedBriefs, error: deleteBriefError } = await client
    .from('briefs')
    .delete()
    .eq('id', cleanOrderId)
    .select('id');

  if (deleteBriefError) {
    throw deleteBriefError;
  }
  if (!deletedBriefs || deletedBriefs.length === 0) {
    throw new Error('Brief could not be deleted from database.');
  }

  return {
    orderId: cleanOrderId,
    reason: eligibility.reason,
    deletedFilesCount,
  };
}
