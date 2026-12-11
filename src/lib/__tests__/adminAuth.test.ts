import { describe, expect, it, vi } from 'vitest';
import {
  GENERIC_LOGIN_ERROR,
  GENERIC_RATE_LIMIT_ERROR,
  GENERIC_SERVICE_ERROR,
  PERMITTED_ADMIN_ROLES,
  REQUIRED_ADMIN_ROLE,
  UNAUTHORIZED_ACCESS_ERROR,
  fetchAdminAuthChallenge,
  isExplicitUnauthorizedError,
  isVerifiedAdminSessionClaims,
  loginAdminWithCredentials,
  mapAuthHttpError,
  maskEmailAddress,
  normalizeAdminRole,
  requestAdminOtp,
  solvePowChallenge,
  validateAdminCredentialsInput,
  validateAdminUsernameInput,
  validateOtpInput,
  verifyAdminOtp,
} from '../adminAuth';

describe('adminAuth validation and error sanitization', () => {
  it('accepts valid PressAdmin username and non-empty password', () => {
    const result = validateAdminCredentialsInput('  PressAdmin  ', 'StrongPass!123');
    expect(result).toEqual({
      valid: true,
      username: 'PressAdmin',
      password: 'StrongPass!123',
    });
  });

  it('rejects empty, malformed, or injection-like usernames with generic error', () => {
    const badUsernames = ['', 'ab', "admin' OR 1=1--", 'user@domain.com', 'admin;drop'];
    for (const u of badUsernames) {
      const result = validateAdminCredentialsInput(u, 'SomePass');
      expect(result).toEqual({ valid: false, error: GENERIC_LOGIN_ERROR });
    }
  });

  it('rejects empty or oversized passwords with generic error', () => {
    expect(validateAdminCredentialsInput('PressAdmin', '')).toEqual({
      valid: false,
      error: GENERIC_LOGIN_ERROR,
    });
    expect(validateAdminCredentialsInput('PressAdmin', 'x'.repeat(257))).toEqual({
      valid: false,
      error: GENERIC_LOGIN_ERROR,
    });
  });

  it('maps HTTP errors to generic messages without leaking internal details', () => {
    expect(mapAuthHttpError(401, 'user not found in table')).toBe(GENERIC_LOGIN_ERROR);
    expect(mapAuthHttpError(403, 'inactive admin')).toBe(GENERIC_LOGIN_ERROR);
    expect(mapAuthHttpError(429, 'bucket locked')).toBe(GENERIC_RATE_LIMIT_ERROR);
    expect(mapAuthHttpError(400, 'Security verification failed')).toBe(
      'Security verification failed. Please refresh and try again.'
    );
    expect(mapAuthHttpError(500, 'postgres relation missing')).toBe(GENERIC_SERVICE_ERROR);
  });

  it('only accepts valid admin roles', () => {
    expect(normalizeAdminRole('superadmin')).toBe('superadmin');
    expect(normalizeAdminRole('admin')).toBe('admin');
    expect(normalizeAdminRole('designer')).toBeNull();
    expect(normalizeAdminRole('client')).toBeNull();
    expect(normalizeAdminRole('root')).toBeNull();
  });
});

describe('isExplicitUnauthorizedError', () => {
  it('returns true for explicit 401/403 statuses, auth/RLS error codes, and JWT/permission denial messages', () => {
    expect(isExplicitUnauthorizedError({ status: 401, message: 'Unauthorized' })).toBe(true);
    expect(isExplicitUnauthorizedError({ status: 403, message: 'Forbidden' })).toBe(true);
    expect(isExplicitUnauthorizedError({ code: '42501', message: 'permission denied for table admins' })).toBe(true);
    expect(isExplicitUnauthorizedError({ code: 'PGRST301', message: 'JWT expired' })).toBe(true);
    expect(isExplicitUnauthorizedError({ code: 'session_not_found', message: 'Session does not exist' })).toBe(true);
    expect(isExplicitUnauthorizedError(new Error('Invalid JWT'))).toBe(true);
  });

  it('returns false for transient 5xx statuses and network errors', () => {
    expect(isExplicitUnauthorizedError({ status: 500, message: 'Internal Server Error' })).toBe(false);
    expect(isExplicitUnauthorizedError({ status: 502, message: 'Bad Gateway' })).toBe(false);
    expect(isExplicitUnauthorizedError({ status: 503, message: 'Service Unavailable' })).toBe(false);
    expect(isExplicitUnauthorizedError(new TypeError('Failed to fetch'))).toBe(false);
    expect(isExplicitUnauthorizedError(new Error('NetworkError when attempting to fetch resource.'))).toBe(false);
    expect(isExplicitUnauthorizedError(new Error('Request timed out'))).toBe(false);
  });
});

describe('adminAuth challenge & Edge Function login flow', () => {
  it('solves proof-of-work challenge matching required leading hex zeros', async () => {
    const challenge = {
      challengeId: '11111111-1111-4111-8111-111111111111',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      difficulty: 2,
      signature: 'deadbeef',
    };
    const nonce = await solvePowChallenge(challenge);
    expect(typeof nonce).toBe('string');
    expect(nonce.length).toBeGreaterThan(0);

    const data = new TextEncoder().encode(`${challenge.challengeId}:${nonce}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    expect(hex.startsWith('00')).toBe(true);
  });

  it('rejects login attempts over non-HTTPS transport', async () => {
    await expect(
      loginAdminWithCredentials({
        username: 'PressAdmin',
        password: 'ValidPassword123',
        supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
        anonKey: 'anon-test-key',
        secureTransportOverride: false,
      })
    ).rejects.toThrow('Secure HTTPS connection is required');
  });

  it('completes two-step PoW + Edge Function login without exposing admin email', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            mode: 'pow',
            challenge: {
              challengeId: '22222222-2222-4222-8222-222222222222',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              difficulty: 2,
              signature: 'sig-123',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session: {
              access_token: 'access-tok',
              refresh_token: 'refresh-tok',
              expires_in: 3600,
              token_type: 'bearer',
            },
            admin: {
              id: 'admin-uuid-1',
              username: 'PressAdmin',
              role: 'superadmin',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const result = await loginAdminWithCredentials({
      username: 'PressAdmin',
      password: 'ValidPassword123',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.session.access_token).toBe('access-tok');
    expect(result.admin).toEqual({
      id: 'admin-uuid-1',
      username: 'PressAdmin',
      role: 'superadmin',
    });
    expect('email' in result.admin).toBe(false);
  });

  it('submits Turnstile CAPTCHA token directly when provided', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session: {
            access_token: 'access-tok-2',
            refresh_token: 'refresh-tok-2',
            expires_in: 3600,
            token_type: 'bearer',
          },
          admin: {
            id: 'admin-uuid-1',
            username: 'PressAdmin',
            role: 'superadmin',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const result = await loginAdminWithCredentials({
      username: 'PressAdmin',
      password: 'ValidPassword123',
      captchaToken: 'turnstile-tok',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const bodySent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(bodySent.captchaToken).toBe('turnstile-tok');
    expect(bodySent.username).toBe('PressAdmin');
    expect(result.admin.username).toBe('PressAdmin');
  });

  it('falls back to /_supabase/functions/v1/admin-login when direct Edge Function returns 403 Origin not allowed', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session: {
              access_token: 'proxy-access-tok',
              refresh_token: 'proxy-refresh-tok',
              expires_in: 3600,
              token_type: 'bearer',
            },
            admin: {
              id: 'admin-uuid-1',
              username: 'PressAdmin',
              role: 'superadmin',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const result = await loginAdminWithCredentials({
      username: 'PressAdmin',
      password: 'ValidPassword123',
      captchaToken: 'turnstile-tok',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
      allowSameOriginProxyFallback: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://gjafmjbsnkkoofxhybky.supabase.co/functions/v1/admin-login'
    );
    expect(mockFetch.mock.calls[1][0]).toBe('/_supabase/functions/v1/admin-login');
    expect(result.session.access_token).toBe('proxy-access-tok');
    expect(result.admin.role).toBe('superadmin');
  });

  it('falls back to /_supabase/functions/v1/admin-login when PoW challenge step hits 403 without body message', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('', { status: 403 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            mode: 'pow',
            challenge: {
              challengeId: '33333333-3333-4333-8333-333333333333',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              difficulty: 2,
              signature: 'sig-proxy',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session: {
              access_token: 'pow-proxy-access',
              refresh_token: 'pow-proxy-refresh',
              expires_in: 3600,
              token_type: 'bearer',
            },
            admin: {
              id: 'admin-uuid-1',
              username: 'PressAdmin',
              role: 'superadmin',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const result = await loginAdminWithCredentials({
      username: 'PressAdmin',
      password: 'ValidPassword123',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
      allowSameOriginProxyFallback: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(mockFetch.mock.calls[0][0]).toBe(
      'https://gjafmjbsnkkoofxhybky.supabase.co/functions/v1/admin-login'
    );
    expect(mockFetch.mock.calls[1][0]).toBe('/_supabase/functions/v1/admin-login');
    expect(mockFetch.mock.calls[2][0]).toBe('/_supabase/functions/v1/admin-login');
    expect(result.session.access_token).toBe('pow-proxy-access');
    expect(GENERIC_LOGIN_ERROR).toBe('Invalid username or password.');
  });

  it('dynamically discovers pow vs turnstile challenge mode and falls back on 403/CORS', async () => {
    const mockFetchPow = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          mode: 'pow',
          challenge: {
            challengeId: '44444444-4444-4444-8444-444444444444',
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
            difficulty: 3,
            signature: 'sig-pow',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const powChallenge = await fetchAdminAuthChallenge({
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetchPow as unknown as typeof fetch,
      secureTransportOverride: true,
    });
    expect(powChallenge.mode).toBe('pow');

    const mockFetchTurnstile = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            mode: 'turnstile',
            siteKey: '0x4AAAAAAATESTSITEKEY',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const turnstileChallenge = await fetchAdminAuthChallenge({
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetchTurnstile as unknown as typeof fetch,
      secureTransportOverride: true,
      allowSameOriginProxyFallback: true,
    });
    expect(mockFetchTurnstile).toHaveBeenCalledTimes(2);
    expect(mockFetchTurnstile.mock.calls[1][0]).toBe('/_supabase/functions/v1/admin-login');
    expect(turnstileChallenge).toEqual({
      mode: 'turnstile',
      siteKey: '0x4AAAAAAATESTSITEKEY',
    });
  });
});

describe('Strict Database-Backed Admin Session Verification', () => {
  const validSessionInput = {
    uid: 'uid-admin-1',
    email: 'ops@pressreadyart.com',
    emailConfirmedAt: '2026-12-01T10:00:00.000Z',
    userRole: 'authenticated',
    bannedUntil: null as string | null,
    profile: {
      id: 'uid-admin-1',
      email: 'ops@pressreadyart.com',
      role: 'admin',
    },
    adminRecord: {
      id: 'uid-admin-1',
      email: 'ops@pressreadyart.com',
      role: 'superadmin',
      username: 'PressAdmin',
      is_active: true,
    },
    isAdminRpcResult: true,
  };

  it('permits only admin and superadmin roles with matching verified database identity', () => {
    expect(REQUIRED_ADMIN_ROLE).toBe('admin');
    expect(UNAUTHORIZED_ACCESS_ERROR).toBe('Unauthorized Access');
    expect(Array.from(PERMITTED_ADMIN_ROLES).sort()).toEqual(['admin', 'superadmin']);

    expect(isVerifiedAdminSessionClaims(validSessionInput)).toBe(true);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, role: 'admin' },
      })
    ).toBe(true);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        emailConfirmedAt: null,
        confirmedAt: '2026-12-01T10:00:00.000Z',
        email: '  OPS@PRESSREADYART.COM ',
        profile: { ...validSessionInput.profile, email: 'ops@pressreadyart.com' },
      })
    ).toBe(true);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        bannedUntil: '2020-01-01T00:00:00.000Z',
      })
    ).toBe(true);
  });

  it('rejects unverified email, banned, service_role, inactive, mismatched, or client accounts', () => {
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        emailConfirmedAt: null,
        confirmedAt: null,
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({ ...validSessionInput, userRole: 'service_role' })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({ ...validSessionInput, bannedUntil: '2099-01-01T00:00:00.000Z' })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, is_active: false },
      })
    ).toBe(false);
    expect(isVerifiedAdminSessionClaims({ ...validSessionInput, adminRecord: null })).toBe(false);
    expect(isVerifiedAdminSessionClaims({ ...validSessionInput, isAdminRpcResult: false })).toBe(
      false
    );
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        profile: { ...validSessionInput.profile, role: 'client' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, role: 'designer' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, role: 'client' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        profile: { ...validSessionInput.profile, id: 'other-uid' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, id: 'other-uid' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        profile: { ...validSessionInput.profile, email: 'spoofed@pressreadyart.com' },
      })
    ).toBe(false);
    expect(
      isVerifiedAdminSessionClaims({
        ...validSessionInput,
        adminRecord: { ...validSessionInput.adminRecord, email: 'other@pressreadyart.com' },
      })
    ).toBe(false);
  });
});

describe('Admin Username + OTP Authentication and Privacy Invariants', () => {
  it('masks email destinations without leaking full email or username characters', () => {
    // Exact prompt example
    expect(maskEmailAddress('sadmin@gmail.com')).toBe('s*****@gmail.com');
    expect(maskEmailAddress('txrespect6@gmail.com')).toBe('t*****@gmail.com');
    expect(maskEmailAddress('studio.ops@pressreadyart.com')).toBe('s*****@pressreadyart.com');
    expect(maskEmailAddress('PressAdmin@pressreadyart.com')).toBe('p*****@pressreadyart.com');
    expect(maskEmailAddress('')).toBe('*****@*****');
    expect(maskEmailAddress('notanemail')).toBe('*****@*****');
  });

  it('validates administrator username input and rejects email addresses and malformed formats', () => {
    expect(validateAdminUsernameInput('  PressAdmin  ')).toEqual({
      valid: true,
      username: 'PressAdmin',
    });
    expect(validateAdminUsernameInput('admin_01')).toEqual({
      valid: true,
      username: 'admin_01',
    });
    expect(validateAdminUsernameInput('txrespect6@gmail.com')).toEqual({
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin), not an email address.',
    });
    expect(validateAdminUsernameInput('admin@pressreadyart.com')).toEqual({
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin), not an email address.',
    });
    expect(validateAdminUsernameInput('')).toEqual({
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin).',
    });
    expect(validateAdminUsernameInput('invalid-email@')).toEqual({
      valid: false,
      error: 'Sign in using your assigned administrator username (e.g., PressAdmin), not an email address.',
    });
    expect(validateAdminUsernameInput('ab')).toEqual({
      valid: false,
      error:
        'Sign in using your assigned administrator username (e.g., PressAdmin). Only letters, numbers, hyphens, periods, and underscores are allowed.',
    });
    expect(validateAdminUsernameInput('admin;drop table')).toEqual({
      valid: false,
      error:
        'Sign in using your assigned administrator username (e.g., PressAdmin). Only letters, numbers, hyphens, periods, and underscores are allowed.',
    });
  });

  it('validates 6-digit OTP code and strips whitespace', () => {
    expect(validateOtpInput(' 123456 ')).toEqual({
      valid: true,
      otp: '123456',
    });
    expect(validateOtpInput('12 34 56')).toEqual({
      valid: true,
      otp: '123456',
    });
    expect(validateOtpInput('')).toEqual({
      valid: false,
      error: 'Please enter the 6-digit verification code.',
    });
    expect(validateOtpInput('12345')).toEqual({
      valid: false,
      error: 'Verification code must be exactly 6 digits.',
    });
    expect(validateOtpInput('1234567')).toEqual({
      valid: false,
      error: 'Verification code must be exactly 6 digits.',
    });
    expect(validateOtpInput('12345a')).toEqual({
      valid: false,
      error: 'Verification code must be exactly 6 digits.',
    });
  });

  it('requests OTP with anti-abuse challenge and returns only masked destination', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            mode: 'pow',
            challenge: {
              challengeId: '55555555-5555-5555-8555-555555555555',
              expiresAt: new Date(Date.now() + 60_000).toISOString(),
              difficulty: 2,
              signature: 'sig-pow-otp',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            maskedEmail: 't*****@gmail.com',
            expiresIn: 300,
            resendCooldown: 60,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const result = await requestAdminOtp({
      username: 'PressAdmin',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    const bodySent = JSON.parse(mockFetch.mock.calls[1][1].body as string);
    expect(bodySent.action).toBe('request_otp');
    expect(bodySent.username).toBe('PressAdmin');
    expect('email' in bodySent).toBe(false); // Client NEVER supplies email
    expect(bodySent.powChallenge).toBeDefined();
    expect(bodySent.powNonce).toBeDefined();

    expect(result.success).toBe(true);
    expect(result.maskedEmail).toBe('t*****@gmail.com');
    expect(result.expiresIn).toBe(300);
    expect(result.resendCooldown).toBe(60);
  });

  it('verifies 6-digit OTP and establishes session without exposing raw email', async () => {
    const mockFetch = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          session: {
            access_token: 'otp-access-token',
            refresh_token: 'otp-refresh-token',
            expires_in: 3600,
            token_type: 'bearer',
          },
          admin: {
            id: 'admin-uuid-otp',
            username: 'PressAdmin',
            role: 'superadmin',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const result = await verifyAdminOtp({
      username: 'PressAdmin',
      otp: '654321',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetch as unknown as typeof fetch,
      secureTransportOverride: true,
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const bodySent = JSON.parse(mockFetch.mock.calls[0][1].body as string);
    expect(bodySent.action).toBe('verify_otp');
    expect(bodySent.username).toBe('PressAdmin');
    expect(bodySent.otp).toBe('654321');
    expect('email' in bodySent).toBe(false); // Server resolves target email

    expect(result.session.access_token).toBe('otp-access-token');
    expect(result.admin.username).toBe('PressAdmin');
    expect(result.admin.role).toBe('superadmin');
    expect('email' in result.admin).toBe(false);
  });

  it('falls back to same-origin proxy on 403 / CORS failure during OTP request and verify', async () => {
    const mockFetchRequest = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            maskedEmail: 's*****@gmail.com',
            expiresIn: 300,
            resendCooldown: 60,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const otpReq = await requestAdminOtp({
      username: 'PressAdmin',
      captchaToken: 'dummy-captcha',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetchRequest as unknown as typeof fetch,
      secureTransportOverride: true,
      allowSameOriginProxyFallback: true,
    });

    expect(mockFetchRequest).toHaveBeenCalledTimes(2);
    expect(mockFetchRequest.mock.calls[0][0]).toBe(
      'https://gjafmjbsnkkoofxhybky.supabase.co/functions/v1/admin-login'
    );
    expect(mockFetchRequest.mock.calls[1][0]).toBe('/_supabase/functions/v1/admin-login');
    expect((mockFetchRequest.mock.calls[1][1] as RequestInit).headers).toMatchObject({
      apikey: 'anon-test-key',
      Authorization: 'Bearer anon-test-key',
    });
    expect(otpReq.maskedEmail).toBe('s*****@gmail.com');

    const mockFetchVerify = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Origin not allowed.' }), {
          status: 403,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            session: {
              access_token: 'proxy-otp-token',
              refresh_token: 'proxy-otp-refresh',
              expires_in: 3600,
              token_type: 'bearer',
            },
            admin: {
              id: 'admin-uuid-proxy',
              username: 'PressAdmin',
              role: 'admin',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const otpVerify = await verifyAdminOtp({
      username: 'PressAdmin',
      otp: '987654',
      supabaseUrl: 'https://gjafmjbsnkkoofxhybky.supabase.co',
      anonKey: 'anon-test-key',
      fetchImpl: mockFetchVerify as unknown as typeof fetch,
      secureTransportOverride: true,
      allowSameOriginProxyFallback: true,
    });

    expect(mockFetchVerify).toHaveBeenCalledTimes(2);
    expect(mockFetchVerify.mock.calls[0][0]).toBe(
      'https://gjafmjbsnkkoofxhybky.supabase.co/functions/v1/admin-login'
    );
    expect(mockFetchVerify.mock.calls[1][0]).toBe('/_supabase/functions/v1/admin-login');
    expect((mockFetchVerify.mock.calls[1][1] as RequestInit).headers).toMatchObject({
      apikey: 'anon-test-key',
      Authorization: 'Bearer anon-test-key',
    });
    expect(otpVerify.session.access_token).toBe('proxy-otp-token');
  });
});

describe('Verified Admin Session with Recreated UID c48e8203-903e-4803-ab5c-586d1da7cdf0', () => {
  it('correctly validates verified admin session claims for the recreated UID and PressAdmin username', () => {
    const recreatedAdminSessionInput = {
      uid: 'c48e8203-903e-4803-ab5c-586d1da7cdf0',
      email: 'txrespect6@gmail.com',
      emailConfirmedAt: '2026-12-11T00:00:00.000Z',
      userRole: 'authenticated',
      bannedUntil: null,
      profile: {
        id: 'c48e8203-903e-4803-ab5c-586d1da7cdf0',
        email: 'txrespect6@gmail.com',
        role: 'admin',
      },
      adminRecord: {
        id: 'c48e8203-903e-4803-ab5c-586d1da7cdf0',
        email: 'txrespect6@gmail.com',
        role: 'superadmin',
        username: 'PressAdmin',
        is_active: true,
      },
      isAdminRpcResult: true,
    };

    expect(isVerifiedAdminSessionClaims(recreatedAdminSessionInput)).toBe(true);
    expect(validateAdminUsernameInput('PressAdmin')).toEqual({
      valid: true,
      username: 'PressAdmin',
    });
  });
});

