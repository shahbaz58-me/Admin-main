/**
 * Authoritative allowlist of origins permitted to communicate with
 * the Press Ready Art Admin Panel API and Supabase Edge Functions.
 */
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'https://pressreadyart.com',
  'https://www.pressreadyart.com',
  'https://admin.pressreadyart.com',
  'https://ais-dev-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
  'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

export function parseConfiguredOrigins(rawConfig?: string | null): string[] {
  if (!rawConfig || typeof rawConfig !== 'string') return [];
  return rawConfig
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter((s) => s.length > 0 && !s.includes('*')); // Strict: never accept wildcards
}

export function getAllowedOriginsSet(extraOrigins: (string | undefined | null)[] = []): Set<string> {
  const set = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  for (const extra of extraOrigins) {
    if (extra && typeof extra === 'string') {
      const trimmed = extra.trim().replace(/\/+$/, '');
      if (trimmed && !trimmed.includes('*')) {
        set.add(trimmed);
      }
    }
  }
  return set;
}

export function isAllowedOrigin(
  originHeader: string | null | undefined,
  options: {
    configuredOrigins?: string[];
    hostHeader?: string | null;
    forwardedHostHeader?: string | null;
    isProduction?: boolean;
  } = {}
): boolean {
  if (!originHeader || typeof originHeader !== 'string') {
    // Non-browser or server-to-server proxy call
    return true;
  }

  const cleanOrigin = originHeader.trim().replace(/\/+$/, '');
  if (!cleanOrigin) return true;

  const allowedSet = getAllowedOriginsSet(options.configuredOrigins);
  if (allowedSet.has(cleanOrigin)) {
    return true;
  }

  try {
    const parsed = new URL(cleanOrigin);

    // Exact host matching against req.headers.host
    if (options.hostHeader && typeof options.hostHeader === 'string') {
      const cleanHost = options.hostHeader.trim().toLowerCase();
      if (parsed.host.toLowerCase() === cleanHost) {
        return true;
      }
    }

    // Exact host matching against req.headers['x-forwarded-host']
    if (options.forwardedHostHeader && typeof options.forwardedHostHeader === 'string') {
      const firstForwarded = options.forwardedHostHeader.split(',')[0].trim().toLowerCase();
      if (firstForwarded && parsed.host.toLowerCase() === firstForwarded) {
        return true;
      }
    }

    // Development local origins
    if (
      options.isProduction !== true &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
  } catch {
    return false;
  }

  return false;
}
