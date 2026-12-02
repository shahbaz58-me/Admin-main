import { describe, expect, it, vi } from 'vitest';
import {
  GENERIC_LOGIN_ERROR,
  GENERIC_RATE_LIMIT_ERROR,
  GENERIC_SERVICE_ERROR,
  REQUIRED_ADMIN_ROLE,
  SUPER_ADMIN_EMAIL,
  UNAUTHORIZED_ACCESS_ERROR,
  isAuthorizedSuperAdmin,
  loginAdminWithCredentials,
  mapAuthHttpError,
  normalizeAdminRole,
  resolveAdminIdentifier,
  solvePowChallenge,
  validateAdminCredentialsInput,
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
    expect(normalizeAdminRole('designer')).toBe('designer');
    expect(normalizeAdminRole('client')).toBeNull();
    expect(normalizeAdminRole('root')).toBeNull();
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
});

describe('Strict Admin Access Check & Identifier Resolution', () => {
  it('correctly maps username PressAdmin and emails to Supabase Auth login emails', () => {
    expect(resolveAdminIdentifier('PressAdmin')).toBe('txrespect6@gmail.com');
    expect(resolveAdminIdentifier('pressadmin')).toBe('txrespect6@gmail.com');
    expect(resolveAdminIdentifier('  PressAdmin  ')).toBe('txrespect6@gmail.com');
    expect(resolveAdminIdentifier('txrespect6@gmail.com')).toBe('txrespect6@gmail.com');
    expect(resolveAdminIdentifier('  TXRESPECT6@GMAIL.COM  ')).toBe('txrespect6@gmail.com');
    expect(resolveAdminIdentifier('user@example.com')).toBe('user@example.com');
    expect(resolveAdminIdentifier('customUser')).toBe('customuser@pressreadyart.internal');
  });

  it('enforces strict admin check requiring txrespect6@gmail.com AND role admin', () => {
    expect(SUPER_ADMIN_EMAIL).toBe('txrespect6@gmail.com');
    expect(REQUIRED_ADMIN_ROLE).toBe('admin');
    expect(UNAUTHORIZED_ACCESS_ERROR).toBe('Unauthorized Access');

    // Authorized
    expect(isAuthorizedSuperAdmin('txrespect6@gmail.com', 'admin')).toBe(true);
    expect(isAuthorizedSuperAdmin('TXRESPECT6@GMAIL.COM', 'admin')).toBe(true);
    expect(isAuthorizedSuperAdmin(' txrespect6@gmail.com ', 'admin')).toBe(true);

    // Unauthorized - wrong email
    expect(isAuthorizedSuperAdmin('otheradmin@gmail.com', 'admin')).toBe(false);
    expect(isAuthorizedSuperAdmin('client@gmail.com', 'admin')).toBe(false);

    // Unauthorized - wrong role
    expect(isAuthorizedSuperAdmin('txrespect6@gmail.com', 'client')).toBe(false);
    expect(isAuthorizedSuperAdmin('txrespect6@gmail.com', 'user')).toBe(false);
    expect(isAuthorizedSuperAdmin('txrespect6@gmail.com', '')).toBe(false);

    // Unauthorized - missing credentials
    expect(isAuthorizedSuperAdmin(null, 'admin')).toBe(false);
    expect(isAuthorizedSuperAdmin('txrespect6@gmail.com', null)).toBe(false);
    expect(isAuthorizedSuperAdmin(undefined, undefined)).toBe(false);
  });
});

