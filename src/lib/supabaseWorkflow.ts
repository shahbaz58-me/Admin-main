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
