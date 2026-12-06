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
    role: 'superadmin' | 'admin';
  };
}

export type AdminAuthChallenge =
  | {
      mode: 'turnstile';
      siteKey?: string;
    }
  | {
      mode: 'pow';
      challenge: PowChallenge;
    };

export function isExplicitUnauthorizedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    error?: unknown;
  };
  const status = typeof record.status === 'number' ? record.status : undefined;
  if (status === 401 || status === 403) {
    return true;
  }
  if (status !== undefined && status >= 500) {
    return false;
  }

  const code = typeof record.code === 'string' ? record.code.trim().toUpperCase() : '';
  if (
    code === '42501' ||
    code === 'PGRST301' ||
    code === 'PGRST302' ||
    code === 'PGRST303' ||
    code === 'SESSION_NOT_FOUND' ||
    code === 'USER_NOT_FOUND' ||
    code === 'USER_BANNED' ||
    code === 'BAD_JWT'
  ) {
    return true;
  }

  const msg =
    typeof record.message === 'string'
      ? record.message
      : typeof record.error === 'string'
        ? record.error
        : '';
  if (!msg) return false;

  if (
    /failed to fetch|networkerror|network request failed|load failed|timed out|timeout|econnreset|econnrefused|fetcherror/i.test(
      msg
    )
  ) {
    return false;
  }

  return /invalid jwt|jwt expired|session from session_id claim in jwt does not exist|session_not_found|permission denied|insufficient_privilege|not authenticated|unauthorized|forbidden|user from sub claim in jwt does not exist|user is banned/i.test(
    msg
  );
}

export function normalizeAdminRole(
  rawRole: unknown
): 'superadmin' | 'admin' | null {
  if (rawRole === 'superadmin' || rawRole === 'admin') {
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

export function maskEmailAddress(email: string): string {
  const trimmed = (email || '').trim().toLowerCase();
  const parts = trimmed.split('@');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return '*****@*****';
  }
  const [local, domain] = parts;
  const first = local[0] || 'a';
  return `${first}*****@${domain}`;
}

export function validateAdminUsernameInput(
  username: string
): { valid: true; username: string } | { valid: false; error: string } {
  const cleanUsername = username.trim();
  if (!cleanUsername) {
    return {
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin).',
    };
  }
  if (cleanUsername.includes('@')) {
    return {
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin), not an email address.',
    };
  }
  if (!ADMIN_USERNAME_REGEX.test(cleanUsername)) {
    return {
      valid: false,
      error:
        'Sign in using your assigned administrator username (e.g., PressAdmin). Only letters, numbers, hyphens, periods, and underscores are allowed.',
    };
  }
  return { valid: true, username: cleanUsername };
}

export function validateOtpInput(
  otp: string
): { valid: true; otp: string } | { valid: false; error: string } {
  const cleanOtp = (otp || '').trim().replace(/\s+/g, '');
  if (!cleanOtp) {
    return { valid: false, error: 'Please enter the 6-digit verification code.' };
  }
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { valid: false, error: 'Verification code must be exactly 6 digits.' };
  }
  return { valid: true, otp: cleanOtp };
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
  if (typeof bodyError === 'string' && bodyError.trim()) {
    const lower = bodyError.toLowerCase();
    if (
      lower.includes('verification code') ||
      lower.includes('otp') ||
      lower.includes('eligible for verification') ||
      lower.includes('assigned administrator username')
    ) {
      return bodyError;
    }
    if (lower.includes('security verification')) {
      return 'Security verification failed. Please refresh and try again.';
    }
    if (lower.includes('too many') || lower.includes('rate limit')) {
      return GENERIC_RATE_LIMIT_ERROR;
    }
  }
  if (status === 429) {
    return GENERIC_RATE_LIMIT_ERROR;
  }
  if (status === 401 || status === 403) {
    return GENERIC_LOGIN_ERROR;
  }
  if (status === 400) {
    return typeof bodyError === 'string' && bodyError ? bodyError : GENERIC_LOGIN_ERROR;
  }
  return GENERIC_SERVICE_ERROR;
}

export interface FetchChallengeOptions {
  supabaseUrl?: string;
  anonKey?: string;
  fetchImpl?: typeof fetch;
  secureTransportOverride?: boolean;
  allowSameOriginProxyFallback?: boolean;
}

export interface LoginAdminOptions extends FetchChallengeOptions {
  username: string;
  password: string;
  captchaToken?: string;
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

function shouldFallbackToProxy(status: number, parsed: Record<string, unknown>): boolean {
  const msg = typeof parsed.error === 'string' ? parsed.error.toLowerCase() : '';
  return (
    status === 403 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes('origin not allowed')
  );
}

function parseChallengeResponse(
  resp: { ok: boolean; status: number; parsed: Record<string, unknown> }
): { kind: 'ok'; challenge: AdminAuthChallenge } | { kind: 'cors_or_network' } {
  if (!resp.ok) {
    if (shouldFallbackToProxy(resp.status, resp.parsed)) {
      return { kind: 'cors_or_network' };
    }
    throw new Error(GENERIC_SERVICE_ERROR);
  }

  const data = resp.parsed as {
    mode?: 'turnstile' | 'pow';
    siteKey?: unknown;
    challenge?: PowChallenge;
  };

  if (data.mode === 'turnstile') {
    const siteKey =
      typeof data.siteKey === 'string' && data.siteKey.trim()
        ? data.siteKey.trim()
        : undefined;
    return {
      kind: 'ok',
      challenge: {
        mode: 'turnstile',
        ...(siteKey ? { siteKey } : {}),
      },
    };
  }

  if (data.mode === 'pow' && data.challenge) {
    return {
      kind: 'ok',
      challenge: {
        mode: 'pow',
        challenge: data.challenge,
      },
    };
  }

  throw new Error(GENERIC_SERVICE_ERROR);
}

export async function fetchAdminAuthChallenge(
  options: FetchChallengeOptions = {}
): Promise<AdminAuthChallenge> {
  const secureOk =
    options.secureTransportOverride !== undefined
      ? options.secureTransportOverride
      : isSecureTransport();
  if (!secureOk) {
    throw new Error('Secure HTTPS connection is required for administrator login.');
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
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };

  const requestChallenge = async (
    targetEndpoint: string,
    targetHeaders: Record<string, string>
  ) => {
    let challengeResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
    try {
      challengeResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, {
        action: 'challenge',
      });
    } catch {
      return { kind: 'cors_or_network' } as const;
    }
    return parseChallengeResponse(challengeResp);
  };

  const direct = await requestChallenge(directEndpoint, directHeaders);
  if (direct.kind === 'ok') {
    return direct.challenge;
  }

  const canFallbackProxy =
    options.allowSameOriginProxyFallback !== undefined
      ? options.allowSameOriginProxyFallback
      : typeof window !== 'undefined';

  if (canFallbackProxy) {
    const proxy = await requestChallenge('/_supabase/functions/v1/admin-login', proxyHeaders);
    if (proxy.kind === 'ok') {
      return proxy.challenge;
    }
  }

  throw new Error(GENERIC_SERVICE_ERROR);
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
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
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

      const challengeOutcome = parseChallengeResponse(challengeResp);
      if (challengeOutcome.kind === 'cors_or_network') {
        return { kind: 'cors_or_network' };
      }

      if (challengeOutcome.challenge.mode === 'turnstile') {
        throw new Error('Please complete the security verification check before signing in.');
      }

      payload.powChallenge = challengeOutcome.challenge.challenge;
      payload.powNonce = await solvePowChallenge(challengeOutcome.challenge.challenge);
    }

    let loginResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
    try {
      loginResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, payload);
    } catch {
      return { kind: 'cors_or_network' };
    }

    if (!loginResp.ok) {
      if (shouldFallbackToProxy(loginResp.status, loginResp.parsed)) {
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
    const proxyAttempt = await executeAttempt('/_supabase/functions/v1/admin-login', proxyHeaders);
    if (proxyAttempt.kind === 'ok') {
      return proxyAttempt.result;
    }
  }

  throw new Error(GENERIC_SERVICE_ERROR);
}

export interface RequestAdminOtpOptions extends FetchChallengeOptions {
  username: string;
  captchaToken?: string;
}

export interface RequestAdminOtpResult {
  success: boolean;
  maskedEmail: string;
  expiresIn: number;
  resendCooldown: number;
}

export interface VerifyAdminOtpOptions extends FetchChallengeOptions {
  username: string;
  otp: string;
}

export async function requestAdminOtp(
  options: RequestAdminOtpOptions
): Promise<RequestAdminOtpResult> {
  const secureOk =
    options.secureTransportOverride !== undefined
      ? options.secureTransportOverride
      : isSecureTransport();
  if (!secureOk) {
    throw new Error('Secure HTTPS connection is required for administrator login.');
  }

  const checked = validateAdminUsernameInput(options.username);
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
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };

  const executeAttempt = async (
    targetEndpoint: string,
    targetHeaders: Record<string, string>
  ): Promise<
    | { kind: 'ok'; result: RequestAdminOtpResult }
    | { kind: 'cors_or_network' }
  > => {
    const payload: Record<string, unknown> = {
      action: 'request_otp',
      username: checked.username,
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

      const challengeOutcome = parseChallengeResponse(challengeResp);
      if (challengeOutcome.kind === 'cors_or_network') {
        return { kind: 'cors_or_network' };
      }

      if (challengeOutcome.challenge.mode === 'turnstile') {
        throw new Error('Please complete the security verification check before requesting code.');
      }

      payload.powChallenge = challengeOutcome.challenge.challenge;
      payload.powNonce = await solvePowChallenge(challengeOutcome.challenge.challenge);
    }

    let otpResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
    try {
      otpResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, payload);
    } catch {
      return { kind: 'cors_or_network' };
    }

    if (!otpResp.ok) {
      if (shouldFallbackToProxy(otpResp.status, otpResp.parsed)) {
        return { kind: 'cors_or_network' };
      }
      throw new Error(mapAuthHttpError(otpResp.status, otpResp.parsed.error));
    }

    const maskedEmail =
      typeof otpResp.parsed.maskedEmail === 'string' && otpResp.parsed.maskedEmail.trim()
        ? otpResp.parsed.maskedEmail.trim()
        : 'registered administrator email';
    const expiresIn = Number(otpResp.parsed.expiresIn) || 300;
    const resendCooldown = Number(otpResp.parsed.resendCooldown) || 60;

    return {
      kind: 'ok',
      result: {
        success: true,
        maskedEmail,
        expiresIn,
        resendCooldown,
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
    const proxyAttempt = await executeAttempt('/_supabase/functions/v1/admin-login', proxyHeaders);
    if (proxyAttempt.kind === 'ok') {
      return proxyAttempt.result;
    }
  }

  throw new Error(GENERIC_SERVICE_ERROR);
}

export async function verifyAdminOtp(
  options: VerifyAdminOtpOptions
): Promise<AdminLoginResult> {
  const secureOk =
    options.secureTransportOverride !== undefined
      ? options.secureTransportOverride
      : isSecureTransport();
  if (!secureOk) {
    throw new Error('Secure HTTPS connection is required for administrator login.');
  }

  const checkedUser = validateAdminUsernameInput(options.username);
  if (checkedUser.valid === false) {
    throw new Error(checkedUser.error);
  }

  const checkedOtp = validateOtpInput(options.otp);
  if (checkedOtp.valid === false) {
    throw new Error(checkedOtp.error);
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
    apikey: anonKey,
    Authorization: `Bearer ${anonKey}`,
  };

  const executeAttempt = async (
    targetEndpoint: string,
    targetHeaders: Record<string, string>
  ): Promise<
    | { kind: 'ok'; result: AdminLoginResult }
    | { kind: 'cors_or_network' }
  > => {
    const payload: Record<string, unknown> = {
      action: 'verify_otp',
      username: checkedUser.username,
      otp: checkedOtp.otp,
    };

    let verifyResp: { ok: boolean; status: number; parsed: Record<string, unknown> };
    try {
      verifyResp = await postJsonSafe(fetchFn, targetEndpoint, targetHeaders, payload);
    } catch {
      return { kind: 'cors_or_network' };
    }

    if (!verifyResp.ok) {
      if (shouldFallbackToProxy(verifyResp.status, verifyResp.parsed)) {
        return { kind: 'cors_or_network' };
      }
      throw new Error(mapAuthHttpError(verifyResp.status, verifyResp.parsed.error));
    }

    const session = verifyResp.parsed.session as AdminLoginResult['session'] | undefined;
    const admin = verifyResp.parsed.admin as AdminLoginResult['admin'] | undefined;

    if (!session?.access_token || !session?.refresh_token || !admin?.id) {
      throw new Error(GENERIC_SERVICE_ERROR);
    }

    return {
      kind: 'ok',
      result: {
        session,
        admin: {
          id: admin.id,
          username: admin.username || checkedUser.username,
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
    const proxyAttempt = await executeAttempt('/_supabase/functions/v1/admin-login', proxyHeaders);
    if (proxyAttempt.kind === 'ok') {
      return proxyAttempt.result;
    }
  }

  throw new Error(GENERIC_SERVICE_ERROR);
}
