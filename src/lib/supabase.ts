import { createClient } from '@supabase/supabase-js';
import type { Database } from './supabase.types';

export const SUPABASE_PROJECT_URL =
  (import.meta.env?.VITE_SUPABASE_URL as string | undefined) ||
  'https://gjafmjbsnkkoofxhybky.supabase.co';
export const SUPABASE_ANON_KEY =
  (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined) ||
  'sb_publishable_a-_vh2tKHtGhP6qY2Wh0BA_R7_KV297';

export function isSecureTransport(): boolean {
  if (typeof window === 'undefined') return true;
  const { protocol, hostname } = window.location;
  if (protocol === 'https:') return true;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

const sessionStorageAdapter =
  typeof window !== 'undefined' && typeof window.sessionStorage !== 'undefined'
    ? {
        getItem: (key: string) => window.sessionStorage.getItem(key),
        setItem: (key: string, value: string) => window.sessionStorage.setItem(key, value),
        removeItem: (key: string) => window.sessionStorage.removeItem(key),
      }
    : undefined;

export const supabase =
  SUPABASE_PROJECT_URL && SUPABASE_ANON_KEY
    ? createClient<Database>(SUPABASE_PROJECT_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: false,
          ...(sessionStorageAdapter ? { storage: sessionStorageAdapter } : {}),
        },
      })
    : null;

export function requireSupabase() {
  if (!supabase) {
    throw new Error(
      `Supabase database is not connected. Set VITE_SUPABASE_ANON_KEY for project ${SUPABASE_PROJECT_URL}.`
    );
  }
  return supabase;
}
