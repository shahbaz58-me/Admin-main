import { isSecureTransport, SUPABASE_ANON_KEY, SUPABASE_PROJECT_URL } from './supabase';

export const SUPER_ADMIN_EMAIL = 'txrespect6@gmail.com';
export const REQUIRED_ADMIN_ROLE = 'admin';
export const UNAUTHORIZED_ACCESS_ERROR = 'Unauthorized Access';
export const ADMIN_USERNAME_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;
export const GENERIC_LOGIN_ERROR = 'Invalid email/username or password.';
export const GENERIC_RATE_LIMIT_ERROR =
  'Too many login attempts. Please wait a few minutes before trying again.';
export const GENERIC_SERVICE_ERROR =
  'Unable to complete sign-in right now. Please try again shortly.';

/**
 * Resolves an email or username identifier to the Supabase Auth email.
 * If 'PressAdmin' (or case-insensitive) is provided, resolves to txrespect6@gmail.com.
 */
export function resolveAdminIdentifier(identifier: string): string {
  const trimmed = identifier.trim();
  if (trimmed.includes('@')) {
    return trimmed.toLowerCase();
  }
  if (trimmed.toLowerCase() === 'pressadmin') {
    return SUPER_ADMIN_EMAIL;
  }
  return `${trimmed.toLowerCase()}@pressreadyart.internal`;
}

/**
 * Strict Admin Access Check helper:
 * Verifies that the user's email is txrespect6@gmail.com AND their profile role is 'admin'.
 */
export function isAuthorizedSuperAdmin(
  email: string | null | undefined,
  role: string | null | undefined
): boolean {
  if (!email || !role) return false;
  return (
    email.trim().toLowerCase() === SUPER_ADMIN_EMAIL.toLowerCase() &&
    role.trim().toLowerCase() === REQUIRED_ADMIN_ROLE
  );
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

  const endpoint = `${supabaseUrl}/functions/v1/admin-login`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };

  const payload: Record<string, unknown> = {
    username: checked.username,
    password: checked.password,
  };

  const cleanCaptchaToken = (options.captchaToken || '').trim();
  if (cleanCaptchaToken) {
    payload.captchaToken = cleanCaptchaToken;
  } else {
    const challengeRes = await fetchFn(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'challenge' }),
    });

    if (!challengeRes.ok) {
      throw new Error(GENERIC_SERVICE_ERROR);
    }

    const challengeData = (await challengeRes.json()) as {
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

  const loginRes = await fetchFn(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await loginRes.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  if (!loginRes.ok) {
    throw new Error(mapAuthHttpError(loginRes.status, parsed.error));
  }

  const session = parsed.session as AdminLoginResult['session'] | undefined;
  const admin = parsed.admin as AdminLoginResult['admin'] | undefined;

  if (!session?.access_token || !session?.refresh_token || !admin?.id) {
    throw new Error(GENERIC_SERVICE_ERROR);
  }

  return {
    session,
    admin: {
      id: admin.id,
      username: admin.username || checked.username,
      role: normalizeAdminRole(admin.role) || 'admin',
    },
  };
}
