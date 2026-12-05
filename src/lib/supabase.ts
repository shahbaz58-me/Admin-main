import { createClient } from '@supabase/supabase-js';
import type { Database } from './supabase.types';

const DEFAULT_SUPABASE_URL = 'https://gjafmjbsnkkoofxhybky.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqYWZtamJzbmtrb29meGh5Ymt5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjczMjgsImV4cCI6MjExMTcwMzMyOH0.PCGIqdRXkyy85nAjLCBy1RKQ371fs2Nap-d24wLQPNg';

const configuredUrl =
  (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
export const SUPABASE_PROJECT_URL = configuredUrl || DEFAULT_SUPABASE_URL;

const configuredAnonKey =
  (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';
const hasUnsupportedBrowserKey =
  configuredAnonKey.startsWith('sb_publishable_') ||
  configuredAnonKey.startsWith('sb_secret_');

// Supabase Auth for this project requires its legacy anon JWT. Never expose or use
// a secret key in the browser; fall back only for this fixed production project.
export const SUPABASE_ANON_KEY =
  configuredAnonKey && !hasUnsupportedBrowserKey
    ? configuredAnonKey
    : SUPABASE_PROJECT_URL === DEFAULT_SUPABASE_URL
      ? DEFAULT_SUPABASE_ANON_KEY
      : '';

if (!SUPABASE_ANON_KEY) {
  throw new Error(
    `Supabase is not configured. Set VITE_SUPABASE_URL and a legacy anon JWT for that project.`
  );
}

const DEFAULT_SUPABASE_ORIGIN = new URL(DEFAULT_SUPABASE_URL).origin;

/**
 * Route browser Auth, PostgREST, Storage, and the single admin-login Function
 * through this Cloudflare Pages Function. Only the fixed Supabase project and
 * explicitly allow-listed API paths are reachable through this proxy.
 */
const supabaseBrowserFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  if (typeof window === 'undefined' || SUPABASE_PROJECT_URL !== DEFAULT_SUPABASE_URL) {
    return fetch(request);
  }

  const requestUrl = new URL(request.url);
  const isAuthApiRequest = requestUrl.pathname.startsWith('/auth/v1/');
  const isDatabaseApiRequest = requestUrl.pathname.startsWith('/rest/v1/');
  const isStorageApiRequest = requestUrl.pathname.startsWith('/storage/v1/');
  const isAdminLoginFunctionRequest =
    requestUrl.pathname === '/functions/v1/admin-login';

  if (
    requestUrl.origin !== DEFAULT_SUPABASE_ORIGIN ||
    (!isAuthApiRequest &&
      !isDatabaseApiRequest &&
      !isStorageApiRequest &&
      !isAdminLoginFunctionRequest)
  ) {
    return fetch(request);
  }

  const proxyUrl = new URL(
    `/_supabase${requestUrl.pathname}${requestUrl.search}`,
    window.location.origin
  );
  const proxyRequest = new Request(proxyUrl, request.clone() as unknown as RequestInit);
  return fetch(proxyRequest);
};

export function isSecureTransport(): boolean {
  if (typeof window === 'undefined') return true;
  const { protocol, hostname } = window.location;
  if (protocol === 'https:') return true;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

const localStorageAdapter =
  typeof window !== 'undefined' && typeof window.localStorage !== 'undefined'
    ? {
        getItem: (key: string) => window.localStorage.getItem(key),
        setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
        removeItem: (key: string) => window.localStorage.removeItem(key),
      }
    : undefined;

export const supabase =
  SUPABASE_PROJECT_URL && SUPABASE_ANON_KEY
    ? createClient<Database>(SUPABASE_PROJECT_URL, SUPABASE_ANON_KEY, {
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
          storageKey: 'pra-admin-auth-v1',
          ...(localStorageAdapter ? { storage: localStorageAdapter } : {}),
        },
        global: {
          fetch: supabaseBrowserFetch,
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
