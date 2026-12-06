// Supabase Edge Function: admin-login
// Secure server-side username -> authorized admin account resolution and
// Supabase Auth sign-in with rate limiting, CAPTCHA/PoW abuse prevention,
// strict RLS/is_admin() verification, and audit logging.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.0';

const USERNAME_REGEX = /^[A-Za-z0-9_.-]{3,64}$/;
const POW_DIFFICULTY_HEX_ZEROS = 4; // ~65k hashes average (~40-150ms in browser)
const CHALLENGE_TTL_SECONDS = 120;
const GENERIC_AUTH_ERROR = 'Invalid username or password.';
const GENERIC_RATE_LIMIT_ERROR =
  'Too many login attempts. Please wait a few minutes before trying again.';
const GENERIC_ABUSE_ERROR =
  'Security verification failed. Please refresh and try again.';

const encoder = new TextEncoder();

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
  return toHex(digest);
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return toHex(sig);
}

function maskEmail(email: string): string {
  const trimmed = (email || '').trim().toLowerCase();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return '*****@*****';
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx + 1);
  if (!domain) return '*****@*****';
  const first = local[0] || 'a';
  return `${first}*****@${domain}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function constantJitterDelay(): Promise<void> {
  const jitter = 180 + Math.floor(Math.random() * 120);
  await sleep(jitter);
}

function extractClientIp(req: Request): string {
  const cfIp = req.headers.get('cf-connecting-ip')?.trim();
  if (cfIp) return cfIp.slice(0, 64);

  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first.slice(0, 64);
  }

  const realIp = req.headers.get('x-real-ip')?.trim();
  if (realIp) return realIp.slice(0, 64);

  return 'unknown';
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  );
}

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto) {
    if (forwardedProto === 'https') return true;
  }
  try {
    const url = new URL(req.url);
    if (url.protocol === 'https:') return true;
    if (isLocalHostname(url.hostname)) return true;
  } catch {
    return false;
  }
  return false;
}

const DEFAULT_PRODUCTION_ORIGINS: readonly string[] = [
  'https://pressreadyart.com',
  'https://www.pressreadyart.com',
  'https://admin.pressreadyart.com',
];

const DEFAULT_LOCAL_ORIGINS: readonly string[] = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

function extractExactOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.includes('*')) return null;
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLocalHttp = parsed.protocol === 'http:' && isLocalHostname(parsed.hostname);
    if (!isHttps && !isLocalHttp) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseConfiguredOrigins(rawConfig: string): string[] {
  const results: string[] = [];
  for (const part of rawConfig.split(',')) {
    const origin = extractExactOrigin(part);
    if (origin && !results.includes(origin)) {
      results.push(origin);
    }
  }
  return results;
}

function resolveCorsHeaders(req: Request): Record<string, string> | null {
  const origin = req.headers.get('origin')?.trim() || '';
  if (!origin) {
    return {
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    };
  }

  const cleanOrigin = extractExactOrigin(origin);
  if (!cleanOrigin) {
    return null;
  }

  const isProdEnv =
    (Deno.env.get('ADMIN_ENVIRONMENT') || 'production').trim().toLowerCase() === 'production';

  const configuredList = [
    ...parseConfiguredOrigins(Deno.env.get('ADMIN_ALLOWED_ORIGINS') || ''),
    ...parseConfiguredOrigins(Deno.env.get('ADMIN_PREVIEW_ORIGINS') || ''),
    ...parseConfiguredOrigins(Deno.env.get('ADMIN_PANEL_ORIGIN') || ''),
  ];

  const allowedSet = new Set<string>([
    ...DEFAULT_PRODUCTION_ORIGINS,
    ...(isProdEnv ? [] : DEFAULT_LOCAL_ORIGINS),
    ...configuredList,
  ]);

  if (!allowedSet.has(cleanOrigin)) {
    return null;
  }

  return {
    'Access-Control-Allow-Origin': cleanOrigin,
    Vary: 'Origin',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      Pragma: 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

async function verifyTurnstileToken(
  secretKey: string,
  token: string,
  remoteIp: string
): Promise<boolean> {
  if (!token || token.length > 4096) return false;
  try {
    const formData = new URLSearchParams();
    formData.set('secret', secretKey);
    formData.set('response', token);
    if (remoteIp && remoteIp !== 'unknown') {
      formData.set('remoteip', remoteIp);
    }

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData.toString(),
    });
    if (!res.ok) return false;
    const outcome = (await res.json()) as { success?: boolean };
    return outcome?.success === true;
  } catch {
    return false;
  }
}

interface PowChallengePayload {
  challengeId: string;
  expiresAt: string;
  difficulty: number;
  signature: string;
}

Deno.serve(async (req: Request) => {
  const corsHeaders = resolveCorsHeaders(req);
  if (!corsHeaders) {
    return new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (!isHttpsRequest(req)) {
    return jsonResponse(
      400,
      { error: 'HTTPS is required for admin authentication.' },
      corsHeaders
    );
  }

  if (req.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed.' }, corsHeaders);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')?.trim() || '';
  const configuredSupabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY')?.trim() || '';
  const legacyAnonKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqYWZtamJzbmtrb29meGh5Ymt5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYxMjczMjgsImV4cCI6MjExMTcwMzMyOH0.PCGIqdRXkyy85nAjLCBy1RKQ371fs2Nap-d24wLQPNg';
  const supabaseAnonKey =
    !configuredSupabaseAnonKey ||
    configuredSupabaseAnonKey.startsWith('sb_publishable_') ||
    configuredSupabaseAnonKey.startsWith('sb_secret_')
      ? legacyAnonKey
      : configuredSupabaseAnonKey;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')?.trim() || '';
  const turnstileSecret = Deno.env.get('TURNSTILE_SECRET_KEY')?.trim() || '';
  const turnstileSiteKey = Deno.env.get('TURNSTILE_SITE_KEY')?.trim() || '';
  // Turnstile is active only when both halves of the key pair exist.
  // Otherwise use the existing signed, single-use Proof-of-Work challenge.
  const turnstileEnabled = Boolean(turnstileSecret && turnstileSiteKey);
  const explicitChallengeSecret = Deno.env.get('ADMIN_LOGIN_CHALLENGE_SECRET')?.trim() || '';

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse(
      503,
      { error: 'Authentication service is not configured.' },
      corsHeaders
    );
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const clientIp = extractClientIp(req);
  const ipHash = await sha256Hex(`ip:${clientIp}`);
  const userAgent = (req.headers.get('user-agent') || '').slice(0, 256);

  const writeAuditLog = async (params: {
    eventType: string;
    actorUserId?: string | null;
    usernameAttempted?: string | null;
    details?: Record<string, unknown>;
  }) => {
    try {
      const { error } = await adminClient.from('admin_audit_logs').insert({
        event_type: params.eventType.slice(0, 80),
        actor_user_id: params.actorUserId || null,
        username_attempted: params.usernameAttempted
          ? params.usernameAttempted.slice(0, 64)
          : null,
        ip_hash: ipHash,
        user_agent: userAgent,
        details: params.details || {},
      });

      if (error) {
        console.error('admin audit log insert failed', {
          code: error.code,
          message: error.message,
        });
      }
    } catch (error) {
      console.error(
        'admin audit log insert threw',
        error instanceof Error ? error.message : 'unknown error'
      );
    }
  };

  let body: Record<string, unknown>;
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse(400, { error: GENERIC_AUTH_ERROR }, corsHeaders);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: GENERIC_AUTH_ERROR }, corsHeaders);
  }

  const challengeSecret =
    explicitChallengeSecret || (await sha256Hex(`challenge:${serviceRoleKey}`));

  // Action 1: Issue abuse-prevention challenge metadata / PoW challenge
  if (body.action === 'challenge') {
    if (turnstileEnabled) {
      return jsonResponse(
        200,
        { mode: 'turnstile', siteKey: turnstileSiteKey },
        corsHeaders
      );
    }

    const challengeId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_SECONDS * 1000).toISOString();
    const difficulty = POW_DIFFICULTY_HEX_ZEROS;
    const signature = await hmacSha256Hex(
      challengeSecret,
      `${challengeId}|${ipHash}|${expiresAt}|${difficulty}`
    );

    return jsonResponse(
      200,
      {
        mode: 'pow',
        challenge: {
          challengeId,
          expiresAt,
          difficulty,
          signature,
        },
      },
      corsHeaders
    );
  }

  // Action 2: Request 6-digit OTP to registered Admin email
  if (body.action === 'request_otp' || body.action === 'send_otp') {
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const captchaToken = typeof body.captchaToken === 'string' ? body.captchaToken.trim() : '';

    if (!rawUsername || !USERNAME_REGEX.test(rawUsername)) {
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'otp_request_failed',
        usernameAttempted: rawUsername || null,
        details: { reason: 'malformed_username' },
      });
      return jsonResponse(400, { error: 'Please enter a valid administrator username.' }, corsHeaders);
    }

    const normalizedLowerUsername = rawUsername.toLowerCase();
    const ipBucket = `ip:${ipHash}`;
    const acctBucket = `acct:${await sha256Hex(normalizedLowerUsername)}`;
    const comboBucket = `combo:${await sha256Hex(`${ipHash}|${normalizedLowerUsername}`)}`;
    const rateBuckets = [ipBucket, acctBucket, comboBucket];

    // Check rate limit before proceeding
    const { data: limitRows, error: limitError } = await adminClient.rpc(
      'admin_check_login_rate_limit',
      { p_bucket_keys: rateBuckets }
    );

    if (limitError) {
      return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
    }

    const limitState = Array.isArray(limitRows) ? limitRows[0] : limitRows;
    if (limitState?.is_locked) {
      const retryAfter = Math.max(1, Number(limitState.retry_after_seconds) || 60);
      await writeAuditLog({
        eventType: 'otp_rate_limited',
        usernameAttempted: rawUsername,
        details: { retry_after_seconds: retryAfter },
      });
      return jsonResponse(
        429,
        { error: GENERIC_RATE_LIMIT_ERROR },
        corsHeaders,
        { 'Retry-After': String(retryAfter) }
      );
    }

    // Verify CAPTCHA or Proof-of-Work challenge
    if (turnstileEnabled) {
      const turnstileOk = await verifyTurnstileToken(turnstileSecret, captchaToken, clientIp);
      if (!turnstileOk) {
        await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
        await constantJitterDelay();
        await writeAuditLog({
          eventType: 'otp_captcha_failed',
          usernameAttempted: rawUsername,
          details: { provider: 'turnstile' },
        });
        return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
      }
    } else {
      const powChallenge = body.powChallenge as PowChallengePayload | undefined;
      const powNonce = typeof body.powNonce === 'string' ? body.powNonce.trim() : '';

      if (
        !powChallenge ||
        typeof powChallenge.challengeId !== 'string' ||
        typeof powChallenge.expiresAt !== 'string' ||
        typeof powChallenge.difficulty !== 'number' ||
        typeof powChallenge.signature !== 'string' ||
        !powNonce ||
        powNonce.length > 64
      ) {
        await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
        await constantJitterDelay();
        await writeAuditLog({
          eventType: 'otp_captcha_failed',
          usernameAttempted: rawUsername,
          details: { provider: 'pow', reason: 'missing_challenge' },
        });
        return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
      }

      const expectedSig = await hmacSha256Hex(
        challengeSecret,
        `${powChallenge.challengeId}|${ipHash}|${powChallenge.expiresAt}|${powChallenge.difficulty}`
      );

      if (
        powChallenge.difficulty < POW_DIFFICULTY_HEX_ZEROS ||
        !timingSafeEqualHex(expectedSig, powChallenge.signature)
      ) {
        await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
        await constantJitterDelay();
        await writeAuditLog({
          eventType: 'otp_captcha_failed',
          usernameAttempted: rawUsername,
          details: { provider: 'pow', reason: 'invalid_signature' },
        });
        return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
      }

      const powDigest = await sha256Hex(`${powChallenge.challengeId}:${powNonce}`);
      const requiredPrefix = '0'.repeat(powChallenge.difficulty);
      if (!powDigest.startsWith(requiredPrefix)) {
        await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
        await constantJitterDelay();
        await writeAuditLog({
          eventType: 'otp_captcha_failed',
          usernameAttempted: rawUsername,
          details: { provider: 'pow', reason: 'invalid_solution' },
        });
        return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
      }

      const { data: consumed, error: consumeError } = await adminClient.rpc(
        'admin_consume_auth_challenge',
        {
          p_challenge_id: powChallenge.challengeId,
          p_ip_hash: ipHash,
          p_expires_at: powChallenge.expiresAt,
        }
      );

      if (consumeError || consumed !== true) {
        await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
        await constantJitterDelay();
        await writeAuditLog({
          eventType: 'otp_captcha_failed',
          usernameAttempted: rawUsername,
          details: { provider: 'pow', reason: 'replayed_or_expired' },
        });
        return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
      }
    }

    // Server-side parameterized lookup of username -> authorized admin record + email
    const { data: targetRows, error: resolveError } = await adminClient.rpc(
      'admin_resolve_login_target',
      { p_username: rawUsername }
    );

    if (resolveError) {
      return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
    }

    const target = Array.isArray(targetRows) ? targetRows[0] : targetRows;
    if (!target || !target.auth_email || !target.admin_user_id) {
      const { data: failRows } = await adminClient.rpc('admin_record_login_failure', {
        p_bucket_keys: rateBuckets,
      });
      const failState = Array.isArray(failRows) ? failRows[0] : failRows;
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'otp_request_failed',
        usernameAttempted: rawUsername,
        details: { reason: 'unknown_or_inactive_admin' },
      });
      if (failState?.is_locked) {
        return jsonResponse(
          429,
          { error: GENERIC_RATE_LIMIT_ERROR },
          corsHeaders,
          { 'Retry-After': String(failState.retry_after_seconds || 60) }
        );
      }
      return jsonResponse(401, { error: 'Invalid administrator username or account not eligible for verification.' }, corsHeaders);
    }

    // Trigger OTP sending exclusively to the server-resolved admin email address
    const anonAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { error: otpError } = await anonAuthClient.auth.signInWithOtp({
      email: target.auth_email,
      options: {
        shouldCreateUser: false,
      },
    });

    if (otpError) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await writeAuditLog({
        eventType: 'otp_send_failed',
        actorUserId: target.admin_user_id,
        usernameAttempted: target.canonical_username || rawUsername,
        details: { message: otpError.message },
      });
      if (otpError.status === 429 || /rate limit|security purposes/i.test(otpError.message)) {
        return jsonResponse(429, { error: 'Too many OTP requests. Please wait a minute before requesting another code.' }, corsHeaders);
      }
      return jsonResponse(500, { error: 'Unable to deliver verification code right now. Please try again shortly.' }, corsHeaders);
    }

    await writeAuditLog({
      eventType: 'otp_requested',
      actorUserId: target.admin_user_id,
      usernameAttempted: target.canonical_username || rawUsername,
      details: { role: target.admin_role || 'admin' },
    });

    return jsonResponse(
      200,
      {
        success: true,
        maskedEmail: maskEmail(target.auth_email),
        expiresIn: 300,
        resendCooldown: 60,
      },
      corsHeaders
    );
  }

  // Action 3: Verify 6-digit OTP and establish authorized Admin session
  if (body.action === 'verify_otp') {
    const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
    const rawOtp = typeof body.otp === 'string' ? body.otp.trim().replace(/\s+/g, '') : '';

    if (!rawUsername || !USERNAME_REGEX.test(rawUsername)) {
      await constantJitterDelay();
      return jsonResponse(400, { error: 'Please enter a valid administrator username.' }, corsHeaders);
    }

    if (!rawOtp || !/^\d{6}$/.test(rawOtp)) {
      await constantJitterDelay();
      return jsonResponse(400, { error: 'Please enter a valid 6-digit verification code.' }, corsHeaders);
    }

    const normalizedLowerUsername = rawUsername.toLowerCase();
    const ipBucket = `ip:${ipHash}`;
    const acctBucket = `acct:${await sha256Hex(normalizedLowerUsername)}`;
    const comboBucket = `combo:${await sha256Hex(`${ipHash}|${normalizedLowerUsername}`)}`;
    const rateBuckets = [ipBucket, acctBucket, comboBucket];

    // Check rate limit before proceeding
    const { data: limitRows, error: limitError } = await adminClient.rpc(
      'admin_check_login_rate_limit',
      { p_bucket_keys: rateBuckets }
    );

    if (limitError) {
      return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
    }

    const limitState = Array.isArray(limitRows) ? limitRows[0] : limitRows;
    if (limitState?.is_locked) {
      const retryAfter = Math.max(1, Number(limitState.retry_after_seconds) || 60);
      await writeAuditLog({
        eventType: 'login_rate_limited',
        usernameAttempted: rawUsername,
        details: { retry_after_seconds: retryAfter },
      });
      return jsonResponse(
        429,
        { error: GENERIC_RATE_LIMIT_ERROR },
        corsHeaders,
        { 'Retry-After': String(retryAfter) }
      );
    }

    // Server-side lookup of username -> authorized admin record + email
    const { data: targetRows, error: resolveError } = await adminClient.rpc(
      'admin_resolve_login_target',
      { p_username: rawUsername }
    );

    if (resolveError) {
      return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
    }

    const target = Array.isArray(targetRows) ? targetRows[0] : targetRows;
    if (!target || !target.auth_email || !target.admin_user_id) {
      const { data: failRows } = await adminClient.rpc('admin_record_login_failure', {
        p_bucket_keys: rateBuckets,
      });
      const failState = Array.isArray(failRows) ? failRows[0] : failRows;
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_failed',
        usernameAttempted: rawUsername,
        details: { reason: 'unknown_or_inactive_admin' },
      });
      if (failState?.is_locked) {
        return jsonResponse(
          429,
          { error: GENERIC_RATE_LIMIT_ERROR },
          corsHeaders,
          { 'Retry-After': String(failState.retry_after_seconds || 60) }
        );
      }
      return jsonResponse(401, { error: 'Invalid or expired verification code.' }, corsHeaders);
    }

    // Verify OTP code against Supabase Auth GoTrue
    const anonAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: verifyData, error: verifyError } = await anonAuthClient.auth.verifyOtp({
      email: target.auth_email,
      token: rawOtp,
      type: 'email',
    });

    if (
      verifyError ||
      !verifyData.session ||
      !verifyData.user ||
      verifyData.user.id !== target.admin_user_id
    ) {
      const { data: failRows } = await adminClient.rpc('admin_record_login_failure', {
        p_bucket_keys: rateBuckets,
      });
      const failState = Array.isArray(failRows) ? failRows[0] : failRows;
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_failed',
        actorUserId: target.admin_user_id,
        usernameAttempted: target.canonical_username || rawUsername,
        details: { reason: 'invalid_or_expired_otp' },
      });
      if (failState?.is_locked) {
        return jsonResponse(
          429,
          { error: GENERIC_RATE_LIMIT_ERROR },
          corsHeaders,
          { 'Retry-After': String(failState.retry_after_seconds || 60) }
        );
      }
      return jsonResponse(401, { error: 'Invalid or expired verification code.' }, corsHeaders);
    }

    // Verify database-side is_admin() using the newly minted admin access token
    const userScopedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          Authorization: `Bearer ${verifyData.session.access_token}`,
        },
      },
    });

    const { data: isAdminAllowed, error: isAdminErr } = await userScopedClient.rpc('is_admin');
    if (isAdminErr || isAdminAllowed !== true) {
      await userScopedClient.auth.signOut().catch(() => {});
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await writeAuditLog({
        eventType: 'login_unauthorized_role',
        actorUserId: verifyData.user.id,
        usernameAttempted: target.canonical_username || rawUsername,
        details: { reason: 'is_admin_check_failed' },
      });
      return jsonResponse(403, { error: 'Unauthorized Access. Account lacks administrator privileges.' }, corsHeaders);
    }

    // Success: reset failure counters and record audit log
    await adminClient.rpc('admin_reset_login_attempts', {
      p_bucket_keys: [acctBucket, comboBucket],
    });

    await writeAuditLog({
      eventType: 'login_success',
      actorUserId: verifyData.user.id,
      usernameAttempted: target.canonical_username || rawUsername,
      details: { role: target.admin_role || 'admin', method: 'otp' },
    });

    return jsonResponse(
      200,
      {
        session: {
          access_token: verifyData.session.access_token,
          refresh_token: verifyData.session.refresh_token,
          expires_in: verifyData.session.expires_in,
          expires_at: verifyData.session.expires_at,
          token_type: verifyData.session.token_type,
        },
        admin: {
          id: verifyData.user.id,
          username: target.canonical_username || rawUsername,
          role: target.admin_role || 'admin',
        },
      },
      corsHeaders
    );
  }

  // Action 4: Authenticate with username + password (legacy fallback)
  const rawUsername = typeof body.username === 'string' ? body.username.trim() : '';
  const rawPassword = typeof body.password === 'string' ? body.password : '';
  const captchaToken = typeof body.captchaToken === 'string' ? body.captchaToken.trim() : '';

  if (
    !rawUsername ||
    !USERNAME_REGEX.test(rawUsername) ||
    !rawPassword ||
    rawPassword.length > 256
  ) {
    await constantJitterDelay();
    await writeAuditLog({
      eventType: 'login_failed',
      usernameAttempted: rawUsername || null,
      details: { reason: 'malformed_credentials' },
    });
    return jsonResponse(401, { error: GENERIC_AUTH_ERROR }, corsHeaders);
  }

  const normalizedLowerUsername = rawUsername.toLowerCase();
  const ipBucket = `ip:${ipHash}`;
  const acctBucket = `acct:${await sha256Hex(normalizedLowerUsername)}`;
  const comboBucket = `combo:${await sha256Hex(`${ipHash}|${normalizedLowerUsername}`)}`;
  const rateBuckets = [ipBucket, acctBucket, comboBucket];

  // Check rate limit BEFORE CAPTCHA/DB lookup
  const { data: limitRows, error: limitError } = await adminClient.rpc(
    'admin_check_login_rate_limit',
    { p_bucket_keys: rateBuckets }
  );

  if (limitError) {
    return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
  }

  const limitState = Array.isArray(limitRows) ? limitRows[0] : limitRows;
  if (limitState?.is_locked) {
    const retryAfter = Math.max(1, Number(limitState.retry_after_seconds) || 60);
    await writeAuditLog({
      eventType: 'login_rate_limited',
      usernameAttempted: rawUsername,
      details: { retry_after_seconds: retryAfter },
    });
    return jsonResponse(
      429,
      { error: GENERIC_RATE_LIMIT_ERROR },
      corsHeaders,
      { 'Retry-After': String(retryAfter) }
    );
  }

  // Verify CAPTCHA or signed single-use Proof-of-Work challenge
  if (turnstileEnabled) {
    const turnstileOk = await verifyTurnstileToken(turnstileSecret, captchaToken, clientIp);
    if (!turnstileOk) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_captcha_failed',
        usernameAttempted: rawUsername,
        details: { provider: 'turnstile' },
      });
      return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
    }
  } else {
    const powChallenge = body.powChallenge as PowChallengePayload | undefined;
    const powNonce = typeof body.powNonce === 'string' ? body.powNonce.trim() : '';

    if (
      !powChallenge ||
      typeof powChallenge.challengeId !== 'string' ||
      typeof powChallenge.expiresAt !== 'string' ||
      typeof powChallenge.difficulty !== 'number' ||
      typeof powChallenge.signature !== 'string' ||
      !powNonce ||
      powNonce.length > 64
    ) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_captcha_failed',
        usernameAttempted: rawUsername,
        details: { provider: 'pow', reason: 'missing_challenge' },
      });
      return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
    }

    const expectedSig = await hmacSha256Hex(
      challengeSecret,
      `${powChallenge.challengeId}|${ipHash}|${powChallenge.expiresAt}|${powChallenge.difficulty}`
    );

    if (
      powChallenge.difficulty < POW_DIFFICULTY_HEX_ZEROS ||
      !timingSafeEqualHex(expectedSig, powChallenge.signature)
    ) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_captcha_failed',
        usernameAttempted: rawUsername,
        details: { provider: 'pow', reason: 'invalid_signature' },
      });
      return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
    }

    const powDigest = await sha256Hex(`${powChallenge.challengeId}:${powNonce}`);
    const requiredPrefix = '0'.repeat(powChallenge.difficulty);
    if (!powDigest.startsWith(requiredPrefix)) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_captcha_failed',
        usernameAttempted: rawUsername,
        details: { provider: 'pow', reason: 'invalid_solution' },
      });
      return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
    }

    const { data: consumed, error: consumeError } = await adminClient.rpc(
      'admin_consume_auth_challenge',
      {
        p_challenge_id: powChallenge.challengeId,
        p_ip_hash: ipHash,
        p_expires_at: powChallenge.expiresAt,
      }
    );

    if (consumeError || consumed !== true) {
      await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
      await constantJitterDelay();
      await writeAuditLog({
        eventType: 'login_captcha_failed',
        usernameAttempted: rawUsername,
        details: { provider: 'pow', reason: 'replayed_or_expired' },
      });
      return jsonResponse(400, { error: GENERIC_ABUSE_ERROR }, corsHeaders);
    }
  }

  // Server-side parameterized lookup of username -> admin UUID + Auth email
  const { data: targetRows, error: resolveError } = await adminClient.rpc(
    'admin_resolve_login_target',
    { p_username: rawUsername }
  );

  if (resolveError) {
    return jsonResponse(503, { error: 'Authentication service temporarily unavailable.' }, corsHeaders);
  }

  const target = Array.isArray(targetRows) ? targetRows[0] : targetRows;
  if (!target || !target.auth_email || !target.admin_user_id) {
    const { data: failRows } = await adminClient.rpc('admin_record_login_failure', {
      p_bucket_keys: rateBuckets,
    });
    const failState = Array.isArray(failRows) ? failRows[0] : failRows;
    await constantJitterDelay();
    await writeAuditLog({
      eventType: 'login_failed',
      usernameAttempted: rawUsername,
      details: { reason: 'unknown_or_inactive_admin' },
    });
    if (failState?.is_locked) {
      return jsonResponse(
        429,
        { error: GENERIC_RATE_LIMIT_ERROR },
        corsHeaders,
        { 'Retry-After': String(failState.retry_after_seconds || 60) }
      );
    }
    return jsonResponse(401, { error: GENERIC_AUTH_ERROR }, corsHeaders);
  }

  // Authenticate against Supabase Auth (GoTrue)
  const anonAuthClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: signInData, error: signInError } =
    await anonAuthClient.auth.signInWithPassword({
      email: target.auth_email,
      password: rawPassword,
    });

  if (
    signInError ||
    !signInData.session ||
    !signInData.user ||
    signInData.user.id !== target.admin_user_id
  ) {
    const { data: failRows } = await adminClient.rpc('admin_record_login_failure', {
      p_bucket_keys: rateBuckets,
    });
    const failState = Array.isArray(failRows) ? failRows[0] : failRows;
    await constantJitterDelay();
    await writeAuditLog({
      eventType: 'login_failed',
      actorUserId: target.admin_user_id,
      usernameAttempted: target.canonical_username || rawUsername,
      details: { reason: 'invalid_password' },
    });
    if (failState?.is_locked) {
      return jsonResponse(
        429,
        { error: GENERIC_RATE_LIMIT_ERROR },
        corsHeaders,
        { 'Retry-After': String(failState.retry_after_seconds || 60) }
      );
    }
    return jsonResponse(401, { error: GENERIC_AUTH_ERROR }, corsHeaders);
  }

  // Verify database-side is_admin() using the minted user access token
  const userScopedClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        Authorization: `Bearer ${signInData.session.access_token}`,
      },
    },
  });

  const { data: isAdminAllowed, error: isAdminErr } = await userScopedClient.rpc('is_admin');
  if (isAdminErr || isAdminAllowed !== true) {
    await userScopedClient.auth.signOut().catch(() => {});
    await adminClient.rpc('admin_record_login_failure', { p_bucket_keys: rateBuckets });
    await writeAuditLog({
      eventType: 'login_unauthorized_role',
      actorUserId: signInData.user.id,
      usernameAttempted: target.canonical_username || rawUsername,
      details: { reason: 'is_admin_check_failed' },
    });
    return jsonResponse(403, { error: GENERIC_AUTH_ERROR }, corsHeaders);
  }

  // Success: reset failure counters and record audit log (never log password/tokens/email)
  await adminClient.rpc('admin_reset_login_attempts', {
    p_bucket_keys: [acctBucket, comboBucket],
  });

  await writeAuditLog({
    eventType: 'login_success',
    actorUserId: signInData.user.id,
    usernameAttempted: target.canonical_username || rawUsername,
    details: { role: target.admin_role || 'admin' },
  });

  return jsonResponse(
    200,
    {
      session: {
        access_token: signInData.session.access_token,
        refresh_token: signInData.session.refresh_token,
        expires_in: signInData.session.expires_in,
        expires_at: signInData.session.expires_at,
        token_type: signInData.session.token_type,
      },
      admin: {
        id: signInData.user.id,
        username: target.canonical_username || rawUsername,
        role: target.admin_role || 'admin',
      },
    },
    corsHeaders
  );
});
