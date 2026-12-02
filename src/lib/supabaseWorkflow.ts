import { requireSupabase } from './supabase';
import type { Json, Tables, TablesInsert, TablesUpdate } from './supabase.types';

export type AdminBriefRow = Tables<'briefs'>;
export type AdminDeliverableRow = Tables<'deliverables'>;
export type AdminPrivateBriefRow = Tables<'brief_admin_private'>;
export type AdminOrderEventRow = Tables<'order_events'>;

export interface AdminOrderDataSnapshot {
  briefs: AdminBriefRow[];
  deliverables: AdminDeliverableRow[];
  privateBriefs: AdminPrivateBriefRow[];
}

export async function adminListBriefs(): Promise<AdminBriefRow[]> {
  const { data, error } = await requireSupabase()
    .from('briefs')
    .select('*')
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function adminListDeliverables(briefIds: string[]): Promise<AdminDeliverableRow[]> {
  if (briefIds.length === 0) return [];
  const { data, error } = await requireSupabase()
    .from('deliverables')
    .select('*')
    .in('brief_id', briefIds)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}

export async function adminListPrivateBriefs(briefIds: string[]): Promise<AdminPrivateBriefRow[]> {
  if (briefIds.length === 0) return [];
  const { data, error } = await requireSupabase()
    .from('brief_admin_private')
    .select('*')
    .in('brief_id', briefIds);
  if (error) throw error;
  return data ?? [];
}

export async function adminListOrderData(): Promise<AdminOrderDataSnapshot> {
  const briefs = await adminListBriefs();
  const ids = briefs.map((brief) => brief.id);
  const [deliverables, privateBriefs] = await Promise.all([
    adminListDeliverables(ids),
    adminListPrivateBriefs(ids),
  ]);
  return { briefs, deliverables, privateBriefs };
}

export async function adminCreateBrief(input: {
  clientEmail: string;
  clientName: string;
  designName: string;
  briefData: Json;
  deliveryTime?: string | null;
  numberOfRevisions?: number | null;
  quoteAmount?: number;
  currency?: string;
  paymentLink?: string | null;
}) {
  const { data, error } = await requireSupabase().rpc('admin_create_brief', {
    p_client_email: input.clientEmail,
    p_client_name: input.clientName,
    p_design_name: input.designName,
    p_brief_data: input.briefData,
    p_delivery_time: input.deliveryTime ?? null,
    p_number_of_revisions: input.numberOfRevisions ?? null,
    p_quote_amount: input.quoteAmount ?? 0,
    p_currency: input.currency ?? 'USD',
    p_payment_link: input.paymentLink ?? null,
  });
  if (error) throw error;
  return data;
}

export async function adminUpdatePrivateBrief(
  briefId: string,
  patch: TablesUpdate<'brief_admin_private'>
): Promise<AdminPrivateBriefRow> {
  const client = requireSupabase();
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError || !authData.user) throw new Error('Administrator session is unavailable.');
  const payload = {
    ...patch,
    brief_id: briefId,
    updated_at: new Date().toISOString(),
    updated_by: authData.user.id,
  };
  const { data, error } = await client
    .from('brief_admin_private')
    .upsert(payload, { onConflict: 'brief_id' })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function adminUpdateBriefData(
  briefId: string,
  patch: Record<string, unknown>,
  rowPatch: TablesUpdate<'briefs'> = {}
): Promise<AdminBriefRow> {
  const client = requireSupabase();
  const { data: existing, error: readError } = await client
    .from('briefs')
    .select('brief_data')
    .eq('id', briefId)
    .single();
  if (readError) throw readError;

  const current =
    existing.brief_data && typeof existing.brief_data === 'object' && !Array.isArray(existing.brief_data)
      ? (existing.brief_data as Record<string, unknown>)
      : {};
  const nextBriefData = { ...current, ...patch } as Json;

  const { data, error } = await client
    .from('briefs')
    .update({
      ...rowPatch,
      brief_data: nextBriefData,
      updated_at: new Date().toISOString(),
    })
    .eq('id', briefId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function adminSetBriefStatus(id: string, status: string, adminNotes?: string) {
  const { data, error } = await requireSupabase().rpc('admin_update_brief_status', {
    p_brief_id: id,
    p_status: status,
    p_note: null,
  });
  if (error) throw error;
  if (adminNotes !== undefined) {
    await adminUpdatePrivateBrief(id, { internal_admin_notes: adminNotes });
  }
  return data;
}

export async function adminStartOrder(id: string) {
  const { data, error } = await requireSupabase().rpc('admin_start_order', { p_brief_id: id });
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

export async function adminVerifyPaymentProof(proofId: string, decision: 'approved' | 'rejected') {
  const { data, error } = await requireSupabase().rpc('admin_review_payment_proof', {
    p_proof_id: proofId,
    p_decision: decision,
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
  });
  if (error) throw error;
  return data;
}

export async function adminInsertDeliverables(rows: TablesInsert<'deliverables'>[]) {
  if (rows.length === 0) return [];
  const { data, error } = await requireSupabase().from('deliverables').insert(rows).select('*');
  if (error) throw error;
  return data ?? [];
}

export async function adminUpdateDeliverable(
  id: string,
  patch: TablesUpdate<'deliverables'>
): Promise<AdminDeliverableRow> {
  const { data, error } = await requireSupabase()
    .from('deliverables')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function adminDeleteDeliverable(id: string): Promise<void> {
  const { error } = await requireSupabase().from('deliverables').delete().eq('id', id);
  if (error) throw error;
}

export async function adminAddMessage(input: TablesInsert<'messages'>) {
  const { data, error } = await requireSupabase().from('messages').insert(input).select().single();
  if (error) throw error;
  return data;
}

export async function adminCreateNotification(input: {
  recipientId: string;
  briefId: string | null;
  type: string;
  title: string;
  body: string;
}) {
  const { data, error } = await requireSupabase().rpc('admin_create_notification', {
    p_recipient_id: input.recipientId,
    p_brief_id: input.briefId,
    p_type: input.type,
    p_title: input.title,
    p_body: input.body,
  });
  if (error) throw error;
  return data;
}

export async function adminInsertOrderEvent(input: {
  briefId: string;
  action: string;
  actorRole?: 'admin' | 'client' | 'system';
  details?: Record<string, unknown>;
  visibleToClient?: boolean;
}) {
  const client = requireSupabase();
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError || !authData.user) throw new Error('Administrator session is unavailable.');
  const { error } = await client.from('order_events').insert({
    brief_id: input.briefId,
    actor_id: authData.user.id,
    actor_role: input.actorRole ?? 'admin',
    action: input.action.slice(0, 100),
    details: (input.details ?? {}) as Json,
    visible_to_client: input.visibleToClient ?? true,
  });
  if (error) throw error;
}

export async function adminSubscribeBriefs(
  callback: (
    rows: AdminBriefRow[],
    deliverables: AdminDeliverableRow[],
    privateBriefs: AdminPrivateBriefRow[]
  ) => void,
  onError?: (error: Error) => void
): Promise<() => void> {
  const client = requireSupabase();
  let active = true;
  let refreshQueued = false;
  const refresh = async () => {
    if (!active || refreshQueued) return;
    refreshQueued = true;
    try {
      const snapshot = await adminListOrderData();
      if (active) callback(snapshot.briefs, snapshot.deliverables, snapshot.privateBriefs);
    } catch (error) {
      if (active) onError?.(error instanceof Error ? error : new Error(String(error)));
    } finally {
      refreshQueued = false;
    }
  };
  const channel = client
    .channel('admin-order-data')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'briefs' }, () => void refresh())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deliverables' }, () => void refresh())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brief_admin_private' }, () => void refresh())
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void refresh();
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        onError?.(new Error('Supabase realtime connection failed. Refresh the panel to retry.'));
      }
    });
  void refresh();
  return () => {
    active = false;
    void client.removeChannel(channel);
  };
}

/** Subscribe to a single brief; details refresh on brief or deliverable changes. */
export async function adminSubscribeBrief(
  id: string,
  callback: (row: AdminBriefRow | null) => void
): Promise<() => void> {
  const client = requireSupabase();
  let active = true;
  const refresh = async () => {
    const { data, error } = await client.from('briefs').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (active) callback(data);
  };
  const channel = client
    .channel(`admin-brief:${id}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'briefs', filter: `id=eq.${id}` }, () => void refresh())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'deliverables', filter: `brief_id=eq.${id}` }, () => void refresh())
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void refresh();
    });
  void refresh();
  return () => {
    active = false;
    void client.removeChannel(channel);
  };
}
