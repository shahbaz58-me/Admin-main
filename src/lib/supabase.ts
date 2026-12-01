import { createClient } from '@supabase/supabase-js';
import type { Database } from './supabase.types';

export const SUPABASE_PROJECT_URL =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined) ||
  'https://gjafmjbsnkkoofxhybky.supabase.co';
export const SUPABASE_ANON_KEY =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '';

export const supabase =
  SUPABASE_PROJECT_URL && SUPABASE_ANON_KEY
    ? createClient<Database>(SUPABASE_PROJECT_URL, SUPABASE_ANON_KEY)
    : null;

export function requireSupabase() {
  if (!supabase) {
    throw new Error(
      `Supabase database is not connected. Set VITE_SUPABASE_ANON_KEY for project ${SUPABASE_PROJECT_URL}.`
    );
  }
  return supabase;
}
