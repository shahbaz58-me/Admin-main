import { isSecureTransport, SUPABASE_ANON_KEY, SUPABASE_PROJECT_URL } from './supabase';

export const REQUIRED_ADMIN_ROLE = 'admin';
export const PERMITTED_ADMIN_ROLES: ReadonlySet<string> = new Set(['admin', 'superadmin']);
export const UNAUTHORIZED_ACCESS_ERROR = 'Unauthorized Access';
export const ADMIN_USERNAME_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;
export const GENERIC_LOGIN_ERROR = 'Invalid username or password.';
export const GENERIC_RATE_LIMIT_ERROR =
  'Too many login attempts. Please wait a few minutes before trying again.';
export const GENERIC_SERVICE_ERROR =
  'Unable to complete sign-in right now. Please try again shortly.';

export interface VerifiedAdminSessionInput {
  uid: string | null | undefined;
  email: string | null | undefined;
  emailConfirmedAt?: string | null | undefined;
  confirmedAt?: string | null | undefined;
  userRole?: string | null | undefined;
  bannedUntil?: string | null | undefined;
  profile: {
    id?: string | null;
    email?: string | null;
    role?: string | null;
  } | null | undefined;
  adminRecord: {
    id?: string | null;
    email?: string | null;
    role?: string | null;
    username?: string | null;
    is_active?: boolean | null;
  } | null | undefined;
  isAdminRpcResult: boolean;
}

/**
 * Verifies every required backend and database authorization condition:
 * - Authenticated user UID and normalized verified email
 * - Not service_role and not banned
 * - Matching profiles row with role = 'admin' and matching email
 * - Active public.admins profile returned from the database with role admin/superadmin
 * - Database is_admin() RPC confirmed true
 */
export function isVerifiedAdminSessionClaims(input: VerifiedAdminSessionInput): boolean {
  const uid = (input.uid || '').trim();
  const normalizedEmail = (input.email || '').trim().toLowerCase();
  if (!uid || !normalizedEmail) return false;

  const hasVerifiedEmail = Boolean(
    (typeof input.emailConfirmedAt === 'string' && input.emailConfirmedAt.trim()) ||
      (typeof input.confirmedAt === 'string' && input.confirmedAt.trim())
  );
  if (!hasVerifiedEmail) return false;

  if (String(input.userRole || '').trim().toLowerCase() === 'service_role') {
    return false;
  }

  if (typeof input.bannedUntil === 'string' && input.bannedUntil.trim()) {
    const bannedTs = Date.parse(input.bannedUntil);
    if (Number.isFinite(bannedTs) && bannedTs > Date.now()) {
      return false;
    }
  }

  if (!input.profile || input.profile.id !== uid) return false;
  if ((input.profile.email || '').trim().toLowerCase() !== normalizedEmail) return false;
  if ((input.profile.role || '').trim().toLowerCase() !== REQUIRED_ADMIN_ROLE) return false;

  if (!input.adminRecord || input.adminRecord.id !== uid) return false;
  if (typeof input.adminRecord.email === 'string') {
    if (input.adminRecord.email.trim().toLowerCase() !== normalizedEmail) return false;
  }
  if (input.adminRecord.is_active === false) return false;
  const adminRole = (input.adminRecord.role || '').trim().toLowerCase();
  if (!PERMITTED_ADMIN_ROLES.has(adminRole)) return false;

  return input.isAdminRpcResult === true;
}

export interface PowChallenge {
  challengeId: string;
  expiresAt: string;
  difficulty: number;
  signature: string;
}

export interface AdminLoginResult {
  session: {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    expires_at?: number;
    token_type: string;
  };
  admin: {
    id: string;
    username: string;
    role: 'superadmin' | 'admin' | 'designer';
  };
}

export function getTurnstileSiteKey(): string {
  try {
    return ((import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) || '').trim();
  } catch {
    return '';
  }
}

export function normalizeAdminRole(
  rawRole: unknown
): 'superadmin' | 'admin' | 'designer' | null {
  if (rawRole === 'superadmin' || rawRole === 'admin' || rawRole === 'designer') {
    return rawRole;
  }
  return null;
}

export function validateAdminCredentialsInput(
  username: string,
  password: string
): { valid: true; username: string; password: string } | { valid: false; error: string } {
  const cleanUsername = username.trim();
  if (!cleanUsername || !ADMIN_USERNAME_REGEX.test(cleanUsername)) {
    return { valid: false, error: GENERIC_LOGIN_ERROR };
  }
  if (!password || password.length > 256) {
    return { valid: false, error: GENERIC_LOGIN_ERROR };
  }
  return { valid: true, username: cleanUsername, password };
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function solvePowChallenge(
  challenge: PowChallenge,
  maxIterations = 2_000_000
): Promise<string> {
  const difficulty = Math.max(1, Math.min(6, Number(challenge.difficulty) || 4));
  const targetPrefix = '0'.repeat(difficulty);

  for (let nonce = 0; nonce < maxIterations; nonce++) {
    const candidate = nonce.toString(36);
    const hash = await sha256Hex(`${challenge.challengeId}:${candidate}`);
    if (hash.startsWith(targetPrefix)) {
      return candidate;
    }
    if (nonce > 0 && nonce % 2500 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  throw new Error('Security verification timed out. Please try again.');
}

export function mapAuthHttpError(status: number, bodyError?: unknown): string {
  if (status === 429) {
    return GENERIC_RATE_LIMIT_ERROR;
  }
  if (status === 401 || status === 403) {
    return GENERIC_LOGIN_ERROR;
  }
  if (status === 400) {
    if (
      typeof bodyError === 'string' &&
      bodyError.toLowerCase().includes('security verification')
    ) {
      return 'Security verification failed. Please refresh and try again.';
    }
    return GENERIC_LOGIN_ERROR;
  }
  return GENERIC_SERVICE_ERROR;
}

export interface LoginAdminOptions {
  username: string;
  password: string;
  captchaToken?: string;
  supabaseUrl?: string;
  anonKey?: string;
  fetchImpl?: typeof fetch;
  secureTransportOverride?: boolean;
  allowSameOriginProxyFallback?: boolean;
}

async function postJsonSafe(
  fetchFn: typeof fetch,
  endpoint: string,
  headers: Record<string, string>,
  body: Record<string, unknown>
): Promise<{ ok: boolean; status: number; parsed: Record<string, unknown> }> {
  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { ok: res.ok, status: res.status, parsed };
}

export async function loginAdminWithCredentials(
  options: LoginAdminOptions
): Promise<AdminLoginResult> {
  const secureOk =
    options.secureTransportOverride !== undefined
      ? options.secureTransportOverride
      : isSecureTransport();
  if (!secureOk) {
    throw new Error('Secure HTTPS connection is required for administrator login.');
  }

  const checked = validateAdminCredentialsInput(options.username, options.password);
  if (checked.valid === false) {
    throw new Error(checked.error);
  }

  const supabaseUrl = (options.supabaseUrl ?? SUPABASE_PROJECT_URL).replace(/\/+$/, '');
  const anonKey = (options.anonKey ?? SUPABASE_ANON_KEY).trim();
  const fetchFn = options.fetchImpl ?? fetch;

  if (!supabaseUrl || !anonKey) {
    throw new Error('Authentication service is not configured.');
  }

  const directEndpoint = `${supabaseUrl}/functions/v1/admin-login`;
  const directHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };
  const proxyHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const executeAttempt = async (
    targetEndpoint: string,
    targetHeaders: Record<string, string>
  ): Promise<
    | { kind: 'ok'; result: AdminLoginResult }
    | { kind: 'cors_or_network' }
  > => {
    const payload: Record<string, unknown> = {
      username: checked.username,
      password: checked.password,
    };

    const cleanCaptchaToken = (options.captchaToken || '').trim();
    if (cleanCaptchaToken) {
      payload.captchaToken = cleanCaptchaToken;
    } else {
      let challengeResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
      try {
        challengeResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, {
          action: 'challenge',
        });
      } catch {
        return { kind: 'cors_or_network' };
      }

      if (!challengeResp.ok) {
        const msg = typeof challengeResp.parsed.error === 'string' ? challengeResp.parsed.error : '';
        if (
          challengeResp.status === 403 ||
          challengeResp.status === 502 ||
          challengeResp.status === 503 ||
          challengeResp.status === 504 ||
          msg.toLowerCase().includes('origin not allowed')
        ) {
          return { kind: 'cors_or_network' };
        }
        throw new Error(GENERIC_SERVICE_ERROR);
      }

      const challengeData = challengeResp.parsed as {
        mode?: 'turnstile' | 'pow';
        challenge?: PowChallenge;
      };

      if (challengeData.mode === 'turnstile') {
        throw new Error('Please complete the security verification check before signing in.');
      }

      if (challengeData.mode !== 'pow' || !challengeData.challenge) {
        throw new Error(GENERIC_SERVICE_ERROR);
      }

      payload.powChallenge = challengeData.challenge;
      payload.powNonce = await solvePowChallenge(challengeData.challenge);
    }

    let loginResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
    try {
      loginResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, payload);
    } catch {
      return { kind: 'cors_or_network' };
    }

    if (!loginResp.ok) {
      const msg = typeof loginResp.parsed.error === 'string' ? loginResp.parsed.error : '';
      if (loginResp.status === 403 && msg.toLowerCase().includes('origin not allowed')) {
        return { kind: 'cors_or_network' };
      }
      throw new Error(mapAuthHttpError(loginResp.status, loginResp.parsed.error));
    }

    const session = loginResp.parsed.session as AdminLoginResult['session'] | undefined;
    const admin = loginResp.parsed.admin as AdminLoginResult['admin'] | undefined;

    if (!session?.access_token || !session?.refresh_token || !admin?.id) {
      throw new Error(GENERIC_SERVICE_ERROR);
    }

    return {
      kind: 'ok',
      result: {
        session,
        admin: {
          id: admin.id,
          username: admin.username || checked.username,
          role: normalizeAdminRole(admin.role) || 'admin',
        },
      },
    };
  };

  const canFallbackProxy =
    options.allowSameOriginProxyFallback !== undefined
      ? options.allowSameOriginProxyFallback
      : typeof window !== 'undefined';

  const directAttempt = await executeAttempt(directEndpoint, directHeaders);
  if (directAttempt.kind === 'ok') {
    return directAttempt.result;
  }

  if (canFallbackProxy) {
    const proxyAttempt = await executeAttempt('/api/auth/admin-login', proxyHeaders);
    if (proxyAttempt.kind === 'ok') {
      return proxyAttempt.result;
    }
  }

  throw new Error(GENERIC_SERVICE_ERROR);
}
