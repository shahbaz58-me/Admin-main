/**
 * Authoritative origin allowlist and validation policy shared across the
 * Press Ready Art Admin Panel Express proxy and Supabase Edge Functions.
 *
 * Security invariants:
 * - Wildcard origins (`*`) are never permitted.
 * - Production traffic must use HTTPS (localhost HTTP is permitted only in non-production).
 * - Proxy headers (`x-forwarded-host` / `host`) are NEVER trusted blindly; a request host
 *   only matches if the origin is already an authorized production domain, an explicitly
 *   configured env origin, or a verified Cloud Run preview origin pattern over HTTPS.
 */

export const DEFAULT_PRODUCTION_ORIGINS: readonly string[] = [
  'https://pressreadyart.com',
  'https://www.pressreadyart.com',
  'https://admin.pressreadyart.com',
];

export const DEFAULT_LOCAL_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

const AI_STUDIO_PREVIEW_HOST_REGEX =
  /^ais-(?:dev|pre)-[a-z0-9-]+-\d+\.[a-z0-9-]+\.run\.app$/i;

const AUTHORIZED_PROD_HOST_REGEX = /^(?:[a-z0-9-]+\.)*pressreadyart\.com$/i;

export function isLocalOriginHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]';
}

export function extractExactOrigin(rawUrl?: string | null): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('*')) return null;

  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp = parsed.protocol === 'http:' && isLocalOriginHostname(parsed.hostname);
    if (!isHttps && !isLocalHttp) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function parseConfiguredOrigins(rawConfig?: string | null): string[] {
  if (!rawConfig || typeof rawConfig !== 'string') return [];
  const results: string[] = [];
  for (const part of rawConfig.split(',')) {
    const origin = extractExactOrigin(part);
    if (origin && !results.includes(origin)) {
      results.push(origin);
    }
  }
  return results;
}

export function isTrustedCloudRunPreviewOrigin(originUrl: URL): boolean {
  return (
    originUrl.protocol === 'https:' &&
    !originUrl.port &&
    AI_STUDIO_PREVIEW_HOST_REGEX.test(originUrl.hostname)
  );
}

export function isAuthorizedProductionOrigin(originUrl: URL): boolean {
  return (
    originUrl.protocol === 'https:' &&
    !originUrl.port &&
    AUTHORIZED_PROD_HOST_REGEX.test(originUrl.hostname)
  );
}

export function buildConfiguredOriginsFromEnv(env: Record<string, string | undefined>): string[] {
  const collected: string[] = [
    ...parseConfiguredOrigins(env.ADMIN_ALLOWED_ORIGINS),
    ...parseConfiguredOrigins(env.ADMIN_PREVIEW_ORIGINS),
  ];

  for (const singleUrl of [env.APP_URL, env.VITE_APP_URL, env.ADMIN_PANEL_ORIGIN]) {
    const origin = extractExactOrigin(singleUrl);
    if (origin && !collected.includes(origin)) {
      collected.push(origin);
    }
  }

  return collected;
}

export function getAllowedOriginsSet(
  extraOrigins: (string | undefined | null)[] = [],
  options: { includeLocalDefaults?: boolean } = {}
): Set<string> {
  const set = new Set<string>(DEFAULT_PRODUCTION_ORIGINS);
  if (options.includeLocalDefaults) {
    for (const localOrigin of DEFAULT_LOCAL_ORIGINS) {
      set.add(localOrigin);
    }
  }
  for (const extra of extraOrigins) {
    const normalized = extractExactOrigin(extra);
    if (normalized) {
      set.add(normalized);
    }
  }
  return set;
}

export interface OriginValidationOptions {
  configuredOrigins?: string[];
  hostHeader?: string | null;
  forwardedHostHeader?: string | null;
  forwardedProtoHeader?: string | null;
  isProduction?: boolean;
}

export function isAllowedOrigin(
  originHeader: string | null | undefined,
  options: OriginValidationOptions = {}
): boolean {
  if (!originHeader || typeof originHeader !== 'string') {
    // Non-browser or server-to-server proxy request (no Origin header)
    return true;
  }

  const cleanOrigin = extractExactOrigin(originHeader);
  if (!cleanOrigin) {
    return false;
  }

  const includeLocalDefaults = options.isProduction !== true;
  const allowedSet = getAllowedOriginsSet(options.configuredOrigins, {
    includeLocalDefaults,
  });

  if (allowedSet.has(cleanOrigin)) {
    return true;
  }

  try {
    const parsed = new URL(cleanOrigin);
    const originHostLower = parsed.host.toLowerCase();

    // Development localhost/127.0.0.1 any port in non-production
    if (options.isProduction !== true && isLocalOriginHostname(parsed.hostname)) {
      return true;
    }

    // Check same-origin proxy headers ONLY when the target host itself is a trusted
    // deployment preview or authorized studio domain over HTTPS — never blindly trust x-forwarded-host.
    const rawHost = typeof options.hostHeader === 'string' ? options.hostHeader.trim().toLowerCase() : '';
    const rawForwardedHost =
      typeof options.forwardedHostHeader === 'string'
        ? options.forwardedHostHeader.split(',')[0].trim().toLowerCase()
        : '';
    const rawForwardedProto =
      typeof options.forwardedProtoHeader === 'string'
        ? options.forwardedProtoHeader.split(',')[0].trim().toLowerCase()
        : '';

    const matchesHost = Boolean(rawHost && originHostLower === rawHost);
    const matchesForwardedHost = Boolean(
      rawForwardedHost &&
        originHostLower === rawForwardedHost &&
        (!rawForwardedProto || rawForwardedProto === 'https')
    );

    if (matchesHost || matchesForwardedHost) {
      if (isAuthorizedProductionOrigin(parsed) || isTrustedCloudRunPreviewOrigin(parsed)) {
        return true;
      }
    }
  } catch {
    return false;
  }

  return false;
}
