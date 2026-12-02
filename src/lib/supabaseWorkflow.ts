import { requireSupabase } from './supabase';
import type { Tables, TablesInsert } from './supabase.types';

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
  const { data, error } = await requireSupabase().rpc('admin_publish_delivery', {
    p_brief_id: input.briefId,
    p_name: input.name,
    p_storage_path: input.storagePath,
    p_content_type: input.contentType,
    p_size_bytes: input.sizeBytes,
    p_is_preview: input.isPreview ?? false,
    p_notes: input.notes ?? null,
    p_idempotency_key: input.idempotencyKey ?? null,
    ...(input.publishForReview ? { p_publish_for_review: true } : {}),
  });
  if (error) throw error;
  return data;
}

export async function adminAddMessage(input: TablesInsert<'messages'>) {
  const safeKind = !input.kind || input.kind === 'message' ? 'text' : input.kind;
  const { data, error } = await requireSupabase()
    .from('messages')
    .insert({ ...input, kind: safeKind })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function adminSubscribeBriefs(
  callback: (rows: AdminBriefRow[]) => void,
  onError?: (message: string) => void
) {
  const client = requireSupabase();
  let active = true;

  const refresh = async () => {
    try {
      const { data, error } = await client
        .from('briefs')
        .select('*')
        .order('created_at', { ascending: false });
      if (!active) return;
      if (error) {
        onError?.(formatSupabaseWorkflowError(error, 'Failed to sync briefs from Supabase.'));
        return;
      }
      const hydrated = await attachAdminPrivateNotes(data ?? []);
      if (!active) return;
      callback(hydrated);
    } catch (err) {
      if (!active) return;
      onError?.(formatSupabaseWorkflowError(err, 'Failed to load private admin notes.'));
    }
  };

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
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        onError?.(
          formatSupabaseWorkflowError(
            err,
            `Realtime subscription ${status === 'TIMED_OUT' ? 'timed out' : 'encountered an error'}.`
          )
        );
      }
    });

  return () => {
    active = false;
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

  const refresh = async () => {
    try {
      const { data, error } = await client.from('briefs').select('*').eq('id', id).maybeSingle();
      if (!active) return;
      if (error) {
        onError?.(formatSupabaseWorkflowError(error, 'Failed to load brief details.'));
        return;
      }
      const hydrated = data ? (await attachAdminPrivateNotes([data]))[0] : null;
      if (!active) return;
      callback(hydrated);
    } catch (err) {
      if (!active) return;
      onError?.(formatSupabaseWorkflowError(err, 'Failed to load private brief notes.'));
    }
  };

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
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        onError?.(
          formatSupabaseWorkflowError(
            err,
            `Realtime brief subscription ${status === 'TIMED_OUT' ? 'timed out' : 'errored'}.`
          )
        );
      }
    });

  return () => {
    active = false;
    void client.removeChannel(channel);
  };
}
