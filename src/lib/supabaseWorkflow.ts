import { requireSupabase } from './supabase';
import type { Tables, TablesInsert } from './supabase.types';

export type AdminBriefRow = Tables<'briefs'>;
export async function adminListBriefs() {
  const { data, error } = await requireSupabase().from('briefs').select('*').order('created_at', { ascending: false });
  if (error) throw error;
  return data ?? [];
}
export async function adminSetBriefStatus(id: string, status: string, adminNotes?: string) {
  const { data, error } = await requireSupabase().from('briefs').update({ status, ...(adminNotes !== undefined ? { admin_notes: adminNotes } : {}) }).eq('id', id).select().single();
  if (error) throw error;
  return data;
}
export async function adminVerifyPayment(id: string, adminId: string) {
  const { data, error } = await requireSupabase().from('briefs').update({ payment_status: 'verified', payment_verified_at: new Date().toISOString(), payment_verified_by: adminId }).eq('id', id).select().single();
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
  const refresh = async () => { const { data, error } = await client.from('briefs').select('*').order('created_at', { ascending: false }); if (!error) callback(data ?? []); };
  void refresh();
  const channel = client.channel('admin-brief-list').on('postgres_changes', { event: '*', schema: 'public', table: 'briefs' }, async () => { await refresh(); }).subscribe();
  return () => { void client.removeChannel(channel); };
}

/** Subscribe to the selected order; initial fetch is performed before relying on events. */
export async function adminSubscribeBrief(id: string, callback: (row: AdminBriefRow | null) => void) {
  const client = requireSupabase();
  const refresh = async () => { const { data, error } = await client.from('briefs').select('*').eq('id', id).maybeSingle(); if (!error) callback(data); };
  void refresh();
  const channel = client.channel('admin-brief:'+id).on('postgres_changes', { event: '*', schema: 'public', table: 'briefs', filter: 'id=eq.'+id }, async () => { await refresh(); }).subscribe();
  return () => { void client.removeChannel(channel); };
}
