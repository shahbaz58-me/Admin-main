import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRequest } from '../../../functions/_supabase/[[path]].js';

const ADMIN_ORIGIN = 'https://admin.pressreadyart.com';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

  it('emits redacted structured logs that distinguish REST resources from RPC', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })));

    const response = await onRequest({
      request: new Request(
        `${ADMIN_ORIGIN}/_supabase/rest/v1/briefs?select=private_columns`,
        {
          headers: {
            Authorization: 'Bearer do-not-log-this-token',
            Cookie: 'do-not-log-this-cookie',
          },
        }
      ),
    });
    await response.text();

    const logLines = logSpy.mock.calls.map(([line]) => String(line));
    const records = logLines.map((line) => JSON.parse(line));
    const started = records.find((record) => record.event === 'request_started');

    expect(started.endpoint).toBe('rest_resource:briefs');
    expect(records.map((record) => record.event)).toEqual(
      expect.arrayContaining([
        'request_started',
        'request_body_buffered',
        'upstream_response_headers',
        'upstream_body_completed',
      ])
    );
    expect(records.every((record) => record.request_id === started.request_id)).toBe(true);

    const serializedLogs = logLines.join('\n');
    expect(serializedLogs).not.toContain('do-not-log-this-token');
    expect(serializedLogs).not.toContain('do-not-log-this-cookie');
    expect(serializedLogs).not.toContain('select=private_columns');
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
      request: new Request(`${ADMIN_ORIGIN}/_supabase/auth/v1/user`, { method: 'FOO' }),
    });

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toContain('GET');
    expect(upstreamFetch).not.toHaveBeenCalled();
  });

  it('returns a bounded 504 response when the Supabase upstream does not respond', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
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
    const records = logSpy.mock.calls.map(([line]) => JSON.parse(String(line)));

    expect(response.status).toBe(504);
    expect(body.message).toMatch(/timed out/i);
    expect(body.request_id).toBeTruthy();
    expect(response.headers.get('X-Request-ID')).toBe(body.request_id);
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(records.some((record) => record.event === 'upstream_fetch_failed' && record.timed_out)).toBe(true);
    expect(upstreamFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects oversized requests above 55 MiB with 413 before contacting upstream', async () => {
    const upstreamFetch = vi.fn();
    vi.stubGlobal('fetch', upstreamFetch);

    // 1. Declared Content-Length over 55 MiB
    const oversizedHeaderResp = await onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/storage/v1/object/deliverables/file.zip`, {
        method: 'POST',
        headers: {
          'Content-Length': String(56 * 1024 * 1024),
          'Content-Type': 'application/octet-stream',
        },
        body: 'small-placeholder',
      }),
    });
    expect(oversizedHeaderResp.status).toBe(413);
    expect(oversizedHeaderResp.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // 2. Actual body over 55 MiB without trusting Content-Length
    const largeBuffer = new Uint8Array(55 * 1024 * 1024 + 1024);
    const oversizedBodyResp = await onRequest({
      request: new Request(`${ADMIN_ORIGIN}/_supabase/storage/v1/object/deliverables/file.zip`, {
        method: 'POST',
        body: largeBuffer,
      }),
    });
    expect(oversizedBodyResp.status).toBe(413);
    expect(upstreamFetch).not.toHaveBeenCalled();
  });
});
