import { requireSupabase } from './supabase';
import type { OrderStatus, PaymentStatus } from '../types';
import { isPaymentCleared, normalizeOrderStatus, normalizePaymentStatus } from './validation';
import type { Tables, TablesInsert } from './supabase.types';
import {
  deleteBriefAndStorageCompletely,
  type CompleteBriefDeleteResult,
} from './briefDeletion';
import { createRealtimeStatusMonitor } from './realtimeRecovery';

export type AdminBriefRow = Tables<'briefs'> & {
  private_payment_reference?: string | null;
};

function formatSupabaseWorkflowError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    const parts = [rec.message, rec.code, rec.details, rec.hint].filter(
      (value): value is string => typeof value === 'string' && Boolean(value.trim())
    );
    if (parts.length > 0) {
      return parts.join(' · ');
    }
  }
  return fallback;
}

async function attachAdminPrivateNotes(rows: Tables<'briefs'>[]): Promise<AdminBriefRow[]> {
  if (rows.length === 0) return [];

  const { data, error } = await requireSupabase()
    .from('brief_admin_private')
    .select('brief_id, internal_admin_notes, payment_reference')
    .in('brief_id', rows.map((row) => row.id));
  if (error) throw error;

  const privateByBriefId = new Map<
    string,
    { internal_admin_notes: string; payment_reference: string | null }
  >(
    (data ?? []).map((item) => [
      item.brief_id,
      {
        internal_admin_notes: item.internal_admin_notes,
        payment_reference: item.payment_reference ?? null,
      },
    ])
  );

  return rows.map((row) => {
    const priv = privateByBriefId.get(row.id);
    return {
      ...row,
      admin_notes: priv?.internal_admin_notes ?? null,
      private_payment_reference: priv?.payment_reference ?? null,
    };
  });
}

export async function adminListBriefs(): Promise<AdminBriefRow[]> {
  const { data, error } = await requireSupabase()
    .from('briefs')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return attachAdminPrivateNotes(data ?? []);
}

export async function adminSetBriefStatus(id: string, status: string, adminNotes?: string) {
  if (status === 'Order In Progress') {
    const { data, error } = await requireSupabase().rpc('admin_start_order', { p_brief_id: id });
    if (error) throw error;
    if (adminNotes !== undefined) {
      const { error: noteError } = await requireSupabase().rpc('admin_update_private_brief_notes', {
        p_brief_id: id,
        p_notes: adminNotes,
      });
      if (noteError) throw noteError;
    }
    return data;
  }

  if (adminNotes !== undefined && status === 'notes-only') {
    const { error } = await requireSupabase().rpc('admin_update_private_brief_notes', {
      p_brief_id: id,
      p_notes: adminNotes,
    });
    if (error) throw error;
    return null;
  }

  const { data, error } = await requireSupabase().rpc('admin_update_brief_status', {
    p_brief_id: id,
    p_status: status,
    p_note: adminNotes ?? null,
  });
  if (error) throw error;
  return data;
}

export async function adminReviewBrief(briefId: string, reviewNotes?: string | null) {
  const { data, error } = await requireSupabase().rpc('admin_review_brief', {
    p_brief_id: briefId,
    p_review_notes: reviewNotes ?? null,
  });
  if (error) throw error;
  return data;
}

export async function adminSendPaymentRequest(input: {
  briefId: string;
  amount: number;
  currency: string;
  paymentLink?: string | null;
  paymentInstructions?: string | null;
  quoteBreakdown?: string | null;
  reviewNotes?: string | null;
  deliveryTime?: string | null;
  numberOfRevisions?: number | null;
}) {
  const { data, error } = await requireSupabase().rpc('admin_send_payment_request', {
    p_brief_id: input.briefId,
    p_amount: input.amount,
    p_currency: input.currency,
    p_payment_link: input.paymentLink ?? null,
    p_payment_instructions: input.paymentInstructions ?? null,
    p_quote_breakdown: input.quoteBreakdown ?? null,
    p_review_notes: input.reviewNotes ?? null,
    p_delivery_time: input.deliveryTime ?? null,
    p_number_of_revisions: input.numberOfRevisions ?? null,
  });
  if (error) throw error;
  return data;
}

export async function adminVerifyPayment(briefId: string, paymentReference?: string | null) {
  const cleanRef = paymentReference?.trim() || null;
  const { data, error } = await requireSupabase().rpc('admin_verify_payment', {
    p_brief_id: briefId,
    p_payment_reference: cleanRef,
  });
  if (error) throw error;
  return data;
}

export async function adminPublishDelivery(input: {
  briefId: string;
  name: string;
  storagePath: string;
  contentType: string;
  sizeBytes: number;
  isPreview?: boolean;
  notes?: string | null;
  idempotencyKey?: string | null;
  publishForReview?: boolean;
}) {
  const safeNotes = typeof input.notes === 'string' ? input.notes.trim() : '';
  const { data, error } = await requireSupabase().rpc('admin_publish_delivery', {
    p_brief_id: input.briefId,
    p_name: input.name,
    p_storage_path: input.storagePath,
    p_content_type: input.contentType,
    p_size_bytes: input.sizeBytes,
    p_is_preview: input.isPreview ?? false,
    p_notes: safeNotes,
    p_idempotency_key: input.idempotencyKey ?? null,
    ...(input.publishForReview ? { p_publish_for_review: true } : {}),
  });
  if (error) throw error;
  return data;
}

export function isDeliveryWorkflowStageError(error: unknown): boolean {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.message);
  }
  if (error && typeof error === 'object') {
    const rec = error as Record<string, unknown>;
    for (const key of ['message', 'code', 'details', 'hint']) {
      if (typeof rec[key] === 'string') {
        parts.push(rec[key] as string);
      }
    }
  }
  const combined = parts.join(' ').toLowerCase();
  return (
    combined.includes('delivery unavailable at current workflow stage') ||
    (combined.includes('p0001') && combined.includes('workflow stage'))
  );
}

export async function adminPublishDeliveryWithStageRecovery(
  input: Parameters<typeof adminPublishDelivery>[0],
  context: {
    status: OrderStatus | string;
    paymentStatus: PaymentStatus | string;
  }
): Promise<{ data: unknown; transitionedToInProgress: boolean }> {
  const normalizedStatus = normalizeOrderStatus(context.status);
  const normalizedPayment = normalizePaymentStatus(context.paymentStatus);

  if (normalizedStatus === 'Completed') {
    throw new Error('Order is completed and locked.');
  }
  if (!isPaymentCleared(normalizedPayment)) {
    throw new Error('Payment must be verified or waived before publishing delivery files.');
  }

  let transitionedToInProgress = false;
  if (normalizedStatus === 'Under Review' || normalizedStatus === 'Payment Pending') {
    await adminSetBriefStatus(input.briefId, 'Order In Progress');
    transitionedToInProgress = true;
  }

  try {
    const data = await adminPublishDelivery(input);
    return { data, transitionedToInProgress };
  } catch (err) {
    if (!transitionedToInProgress && isDeliveryWorkflowStageError(err)) {
      await adminSetBriefStatus(input.briefId, 'Order In Progress');
      const data = await adminPublishDelivery(input);
      return { data, transitionedToInProgress: true };
    }
    throw err;
  }
}

const MESSAGE_KIND_FALLBACK_CANDIDATES = [
  'message',
  'chat',
  'comment',
  'note',
  'reply',
  'admin',
  'user',
  'text',
] as const;

let cachedValidMessageKind: string | null = null;

export function resetCachedMessageKindForTests(): void {
  cachedValidMessageKind = null;
}

function isMessagesKindCheckError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const rec = error as Record<string, unknown>;
  const code = typeof rec.code === 'string' ? rec.code : '';
  const message = typeof rec.message === 'string' ? rec.message : '';
  const details = typeof rec.details === 'string' ? rec.details : '';
  const combined = `${message} ${details}`.toLowerCase();
  return (
    combined.includes('messages_kind_check') ||
    (code === '23514' && combined.includes('kind'))
  );
}

export interface InsertMessageOptions {
  observedKinds?: string[];
  client?: ReturnType<typeof requireSupabase>;
}

export async function insertMessageWithKindFallback(
  input: TablesInsert<'messages'>,
  options: InsertMessageOptions = {}
): Promise<Tables<'messages'>> {
  const client = options.client ?? requireSupabase();
  const { kind: explicitKind, ...baseInput } = input;
  const cleanExplicitKind =
    typeof explicitKind === 'string' && explicitKind.trim() ? explicitKind.trim() : undefined;

  const tryInsert = async (kindOverride?: string) => {
    const payload: TablesInsert<'messages'> =
      kindOverride !== undefined ? { ...baseInput, kind: kindOverride } : { ...baseInput };
    return client.from('messages').insert(payload).select('*').single();
  };

  // Prefer explicit non-'text' kind, or cached valid kind, otherwise omit `kind`
  // so PostgreSQL uses the column's own DEFAULT value.
  const initialKind =
    cleanExplicitKind && cleanExplicitKind !== 'text'
      ? cleanExplicitKind
      : cachedValidMessageKind ?? undefined;

  const firstResult = await tryInsert(initialKind);
  if (!firstResult.error) {
    if (typeof firstResult.data?.kind === 'string' && firstResult.data.kind.trim()) {
      cachedValidMessageKind = firstResult.data.kind.trim();
    }
    return firstResult.data;
  }

  if (!isMessagesKindCheckError(firstResult.error)) {
    throw firstResult.error;
  }

  if (initialKind && initialKind === cachedValidMessageKind) {
    cachedValidMessageKind = null;
  }

  const observed = (options.observedKinds ?? [])
    .map((k) => (typeof k === 'string' ? k.trim() : ''))
    .filter((k) => Boolean(k) && k !== 'system');

  const candidates = Array.from(
    new Set([
      ...(cleanExplicitKind ? [cleanExplicitKind] : []),
      ...observed,
      ...MESSAGE_KIND_FALLBACK_CANDIDATES,
    ])
  ).filter((candidate) => candidate !== initialKind);

  let lastError: unknown = firstResult.error;
  for (const candidate of candidates) {
    const attempt = await tryInsert(candidate);
    if (!attempt.error) {
      cachedValidMessageKind =
        typeof attempt.data?.kind === 'string' && attempt.data.kind.trim()
          ? attempt.data.kind.trim()
          : candidate;
      return attempt.data;
    }
    lastError = attempt.error;
    if (!isMessagesKindCheckError(attempt.error)) {
      throw attempt.error;
    }
  }

  throw lastError;
}

export async function adminAddMessage(input: TablesInsert<'messages'>) {
  return insertMessageWithKindFallback(input);
}

export async function adminSubscribeBriefs(
  callback: (rows: AdminBriefRow[]) => void,
  onError?: (message: string) => void
) {
  const client = requireSupabase();
  let active = true;
  let lastRefreshErrorMessage = '';

  const refresh = async (silentOnError = false): Promise<boolean> => {
    try {
      const { data, error } = await client
        .from('briefs')
        .select('*')
        .order('created_at', { ascending: false });
      if (!active) return true;
      if (error) {
        const msg = formatSupabaseWorkflowError(error, 'Failed to sync briefs from Supabase.');
        lastRefreshErrorMessage = msg;
        if (!silentOnError) {
          onError?.(msg);
        }
        return false;
      }
      const hydrated = await attachAdminPrivateNotes(data ?? []);
      if (!active) return true;
      callback(hydrated);
      return true;
    } catch (err) {
      if (!active) return true;
      const msg = formatSupabaseWorkflowError(err, 'Failed to load private admin notes.');
      lastRefreshErrorMessage = msg;
      if (!silentOnError) {
        onError?.(msg);
      }
      return false;
    }
  };

  const monitor = createRealtimeStatusMonitor({
    refresh: () => refresh(true),
    onPersistentError: (channelMsg) => {
      if (!active) return;
      onError?.(lastRefreshErrorMessage || channelMsg);
    },
  });

  void refresh();
  const channel = client
    .channel('admin-brief-list')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'briefs' }, async () => {
      await refresh();
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brief_admin_private' }, async () => {
      await refresh();
    })
    .subscribe((status, err) => {
      if (!active) return;
      monitor.handleStatus(status, err);
    });

  return () => {
    active = false;
    monitor.dispose();
    void client.removeChannel(channel);
  };
}

export async function adminSubscribeBrief(
  id: string,
  callback: (row: AdminBriefRow | null) => void,
  onError?: (message: string) => void
) {
  const client = requireSupabase();
  let active = true;
  let lastRefreshErrorMessage = '';

  const refresh = async (silentOnError = false): Promise<boolean> => {
    try {
      const { data, error } = await client.from('briefs').select('*').eq('id', id).maybeSingle();
      if (!active) return true;
      if (error) {
        const msg = formatSupabaseWorkflowError(error, 'Failed to load brief details.');
        lastRefreshErrorMessage = msg;
        if (!silentOnError) {
          onError?.(msg);
        }
        return false;
      }
      const hydrated = data ? (await attachAdminPrivateNotes([data]))[0] : null;
      if (!active) return true;
      callback(hydrated);
      return true;
    } catch (err) {
      if (!active) return true;
      const msg = formatSupabaseWorkflowError(err, 'Failed to load private brief notes.');
      lastRefreshErrorMessage = msg;
      if (!silentOnError) {
        onError?.(msg);
      }
      return false;
    }
  };

  const monitor = createRealtimeStatusMonitor({
    refresh: () => refresh(true),
    onPersistentError: (channelMsg) => {
      if (!active) return;
      onError?.(lastRefreshErrorMessage || channelMsg);
    },
  });

  void refresh();
  const channel = client
    .channel('admin-brief:' + id)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'briefs', filter: 'id=eq.' + id },
      async () => {
        await refresh();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'brief_admin_private', filter: 'brief_id=eq.' + id },
      async () => {
        await refresh();
      }
    )
    .subscribe((status, err) => {
      if (!active) return;
      monitor.handleStatus(status, err);
    });

  return () => {
    active = false;
    monitor.dispose();
    void client.removeChannel(channel);
  };
}

export async function adminDeleteBriefCompletely(
  orderId: string
): Promise<CompleteBriefDeleteResult> {
  return deleteBriefAndStorageCompletely(requireSupabase(), orderId);
}

