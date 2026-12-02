import { requireSupabase } from './supabase';
import type { Tables, TablesInsert } from './supabase.types';

export type AdminBriefRow = Tables<'briefs'>;

async function attachAdminPrivateNotes(rows: AdminBriefRow[]): Promise<AdminBriefRow[]> {
  if (rows.length === 0) return rows;

  const { data, error } = await requireSupabase()
    .from('brief_admin_private')
    .select('brief_id, internal_admin_notes')
    .in('brief_id', rows.map((row) => row.id));
  if (error) throw error;

  const notesByBriefId = new Map<string, string>(
    (data ?? []).map((item) => [item.brief_id, item.internal_admin_notes] as const)
  );

  // admin_notes is a compatibility field for the existing Admin UI model.
  // Its database column is kept empty; the actual value comes from the admin-only table.
  return rows.map((row) => ({
    ...row,
    admin_notes: notesByBriefId.get(row.id) ?? null,
  }));
}

export async function adminListBriefs() {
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

export async function adminAddMessage(input: TablesInsert<'messages'>) {
  const { data, error } = await requireSupabase().from('messages').insert(input).select().single();
  if (error) throw error;
  return data;
}


/** Subscribe to the admin order list; fetch once immediately to avoid missing the initial state. */
export async function adminSubscribeBriefs(callback: (rows: AdminBriefRow[]) => void) {
  const client = requireSupabase();
  const refresh = async () => {
    const { data, error } = await client.from('briefs').select('*').order('created_at', { ascending: false });
    if (error) return;
    try {
      callback(await attachAdminPrivateNotes(data ?? []));
    } catch {
      // Preserve the last known list if the private-note query temporarily fails.
    }
  };
  void refresh();
  const channel = client.channel('admin-brief-list')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'briefs' }, async () => { await refresh(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brief_admin_private' }, async () => { await refresh(); })
    .subscribe();
  return () => { void client.removeChannel(channel); };
}

/** Subscribe to the selected order; initial fetch is performed before relying on events. */
export async function adminSubscribeBrief(id: string, callback: (row: AdminBriefRow | null) => void) {
  const client = requireSupabase();
  const refresh = async () => {
    const { data, error } = await client.from('briefs').select('*').eq('id', id).maybeSingle();
    if (error) return;
    try {
      callback(data ? (await attachAdminPrivateNotes([data]))[0] : null);
    } catch {
      // Preserve the last known record if the private-note query temporarily fails.
    }
  };
  void refresh();
  const channel = client.channel('admin-brief:'+id)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'briefs', filter: 'id=eq.'+id }, async () => { await refresh(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'brief_admin_private', filter: 'brief_id=eq.'+id }, async () => { await refresh(); })
    .subscribe();
  return () => { void client.removeChannel(channel); };
}
