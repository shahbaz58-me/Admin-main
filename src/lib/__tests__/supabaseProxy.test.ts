import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../../functions/_supabase/[[path]].js';

const ADMIN_ORIGIN = 'https://admin.pressreadyart.com';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Admin Supabase Pages proxy', () => {
  it('forwards allow-listed Auth requests and returns diagnostic headers', async () => {
    const upstreamFetch = vi.fn(async (request: Request) => {
      expect(request.url).toBe('https://gjafmjbsnkkoofxhybky.supabase.co/auth/v1/user');
      expect(request.headers.get('authorization')).toBe('Bearer test-access-token');
      expect(request.headers.get('cookie')).toBeNull();
      return new Response(JSON.stringify({ id: 'test-user' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/auth/v1/user`, {
        headers: {
          Authorization: 'Bearer test-access-token',
          Cookie: 'should-not-be-forwarded',
        },
      }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Strict-Transport-Security')).toContain('max-age=31536000');
    expect(response.headers.get('X-Request-ID')).toBeTruthy();
    expect(response.headers.get('Server-Timing')).toContain('supabase_upstream');
    expect(await response.json()).toEqual({ id: 'test-user' });
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects requests outside the Supabase API allowlist', async () => {
    const upstreamFetch = vi.fn();
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/functions/v1/unapproved`),
    });

    expect(response.status).toBe(404);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('rejects unsupported HTTP methods', async () => {
    const upstreamFetch = vi.fn();
    vi.stubGlobal('fetch', upstreamFetch);

    const response = await onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/auth/v1/user`, { method: 'TRACE' }),
    });

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toContain('GET');
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('returns a bounded 504 response when the Supabase upstream does not respond', async () => {
    vi.useFakeTimers();
    const upstreamFetch = vi.fn((request: Request) =>
      new Promise<Response>((_resolve, reject) => {
        request.signal.addEventListener('abort', () => {
          reject(new DOMException('The upstream request was aborted.', 'AbortError'));
        }, { once: true });
      })
    );
    vi.stubGlobal('fetch', upstreamFetch);

    const responsePromise = onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/rest/v1/briefs`),
    });

    await vi.advanceTimersByTimeAsync(20_000);
    const response = await responsePromise;
    const body = await response.json() as { message: string; request_id: string };

    expect(response.status).toBe(504);
    expect(body.message).toMatch(/timed out/i);
    expect(body.request_id).toBeTruthy();
    expect(response.headers.get('X-Request-ID')).toBe(body.request_id);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });
});
