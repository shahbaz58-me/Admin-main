const SUPABASE_UPSTREAM_ORIGIN = 'https://gjafmjbsnkkoofxhybky.supabase.co';
const AUTH_PROXY_PREFIX = '/_supabase';
const UPSTREAM_TIMEOUT_MS = 20_000;
const MAX_REQUEST_BODY_BYTES = 55 * 1024 * 1024;

function createRequestId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  // Diagnostic fallback for runtimes without Web Crypto.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function jsonError(message, status, requestId) {
  return Response.json(
    { message, request_id: requestId },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'X-Request-ID': requestId,
      },
    }
  );
}

// Keep endpoint labels useful for diagnosis without logging query strings,
// credentials, request bodies, or user-supplied storage paths.
function getSafeEndpointLabel(upstreamPath) {
  const segments = upstreamPath.split('/').filter(Boolean);
  const safeSegment = (value) =>
    value && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : 'other';

  if (segments[0] === 'auth' && segments[1] === 'v1') {
    return `auth:${safeSegment(segments[2])}`;
  }

  if (segments[0] === 'rest' && segments[1] === 'v1') {
    if (segments[2] === 'rpc') {
      return `rest_rpc:${safeSegment(segments[3])}`;
    }
    return `rest_resource:${safeSegment(segments[2])}`;
  }

  if (segments[0] === 'storage' && segments[1] === 'v1') {
    return 'storage';
  }

  if (upstreamPath === '/functions/v1/admin-login') {
    return 'admin_login';
  }

  return 'other';
}

// Logging must never change request handling if the runtime logger is unavailable.
function logProxyEvent(event, fields = {}) {
  try {
    console.log(JSON.stringify({
      component: 'admin-supabase-proxy',
      event,
      timestamp: new Date().toISOString(),
      ...fields,
    }));
  } catch {
    // Intentionally ignore diagnostic logging failures.
  }
}

export async function onRequest({ request }) {
  const requestId = createRequestId();
  const requestStartedAt = Date.now();
  const incomingUrl = new URL(request.url);
  const upstreamPath = incomingUrl.pathname.slice(AUTH_PROXY_PREFIX.length);
  const endpoint = getSafeEndpointLabel(upstreamPath);
  const cfRay = request.headers.get('cf-ray') || null;

  const logContext = {
    request_id: requestId,
    cf_ray: cfRay,
    method: request.method,
    endpoint,
  };

  logProxyEvent('request_started', logContext);

  // Keep the upstream allowlist limited to the Supabase APIs used by this panel.
  const isAuthApiRequest = upstreamPath.startsWith('/auth/v1/');
  const isDatabaseApiRequest = upstreamPath.startsWith('/rest/v1/');
  const isStorageApiRequest = upstreamPath.startsWith('/storage/v1/');
  const isAdminLoginFunctionRequest = upstreamPath === '/functions/v1/admin-login';

  if (
    !isAuthApiRequest &&
    !isDatabaseApiRequest &&
    !isStorageApiRequest &&
    !isAdminLoginFunctionRequest
  ) {
    logProxyEvent('request_rejected', { ...logContext, status: 404, reason: 'path_not_allowed' });
    return new Response('Not found', {
      status: 404,
      headers: { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' },
    });
  }

  const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
  if (!allowedMethods.has(request.method)) {
    logProxyEvent('request_rejected', { ...logContext, status: 405, reason: 'method_not_allowed' });
    return new Response('Method not allowed', {
      status: 405,
      headers: {
        Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      },
    });
  }

  const upstreamUrl = new URL(`${upstreamPath}${incomingUrl.search}`, SUPABASE_UPSTREAM_ORIGIN);
  if (upstreamUrl.origin !== SUPABASE_UPSTREAM_ORIGIN) {
    logProxyEvent('request_rejected', { ...logContext, status: 403, reason: 'upstream_origin_not_allowed' });
    return new Response('Forbidden', {
      status: 403,
      headers: { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' },
    });
  }

  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('content-length');
  headers.delete('cookie');
  headers.delete('origin');
  headers.delete('referer');
  headers.set('X-Request-ID', requestId);

  const methodHasBody = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const declaredContentLength = Number(request.headers.get('content-length') || '');
  if (
    methodHasBody &&
    Number.isFinite(declaredContentLength) &&
    declaredContentLength > MAX_REQUEST_BODY_BYTES
  ) {
    logProxyEvent('request_rejected', {
      ...logContext,
      status: 413,
      reason: 'payload_too_large',
      declared_bytes: declaredContentLength,
    });
    return jsonError('Request payload exceeds the maximum allowed size.', 413, requestId);
  }

  const bodyReadStartedAt = Date.now();
  const rawBody = methodHasBody ? await request.arrayBuffer() : undefined;
  if (rawBody && rawBody.byteLength > MAX_REQUEST_BODY_BYTES) {
    logProxyEvent('request_rejected', {
      ...logContext,
      status: 413,
      reason: 'payload_too_large',
      body_bytes: rawBody.byteLength,
    });
    return jsonError('Request payload exceeds the maximum allowed size.', 413, requestId);
  }
  const body = rawBody && rawBody.byteLength > 0 ? rawBody : undefined;

  logProxyEvent('request_body_buffered', {
    ...logContext,
    body_bytes: body ? body.byteLength : 0,
    body_read_ms: Date.now() - bodyReadStartedAt,
  });

  const upstreamRequest = new Request(upstreamUrl.toString(), {
    method: request.method,
    headers,
    body,
    redirect: 'manual',
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('upstream_timeout'), UPSTREAM_TIMEOUT_MS);
  const upstreamStartedAt = Date.now();

  try {
    const upstreamResponse = await fetch(new Request(upstreamRequest, {
      signal: controller.signal,
    }));

    const timeToHeadersMs = Date.now() - upstreamStartedAt;
    logProxyEvent('upstream_response_headers', {
      ...logContext,
      upstream_status: upstreamResponse.status,
      upstream_ttfb_ms: timeToHeadersMs,
    });

    const responseHeaders = new Headers(upstreamResponse.headers);
    responseHeaders.set('Cache-Control', 'no-store');
    responseHeaders.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    responseHeaders.set('X-Content-Type-Options', 'nosniff');
    responseHeaders.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    responseHeaders.set('X-Request-ID', requestId);
    responseHeaders.set('Server-Timing', `supabase_upstream;dur=${timeToHeadersMs}`);

    if (!upstreamResponse.body) {
      clearTimeout(timeout);
      logProxyEvent('upstream_body_completed', {
        ...logContext,
        upstream_status: upstreamResponse.status,
        response_bytes: 0,
        total_duration_ms: Date.now() - requestStartedAt,
      });
      return new Response(null, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders,
      });
    }

    const reader = upstreamResponse.body.getReader();
    let responseBytes = 0;
    const bodyStream = new ReadableStream({
      async pull(streamController) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            clearTimeout(timeout);
            logProxyEvent('upstream_body_completed', {
              ...logContext,
              upstream_status: upstreamResponse.status,
              response_bytes: responseBytes,
              total_duration_ms: Date.now() - requestStartedAt,
            });
            streamController.close();
            return;
          }

          responseBytes += value.byteLength;
          streamController.enqueue(value);
        } catch (error) {
          clearTimeout(timeout);
          logProxyEvent('upstream_body_failed', {
            ...logContext,
            upstream_status: upstreamResponse.status,
            response_bytes: responseBytes,
            timed_out: controller.signal.aborted,
            error_name: error instanceof Error ? error.name : 'UnknownError',
            total_duration_ms: Date.now() - requestStartedAt,
          });
          streamController.error(error);
        }
      },
      async cancel(reason) {
        clearTimeout(timeout);
        logProxyEvent('client_cancelled_upstream_body', {
          ...logContext,
          upstream_status: upstreamResponse.status,
          response_bytes: responseBytes,
          total_duration_ms: Date.now() - requestStartedAt,
        });
        await reader.cancel(reason);
      },
    });

    return new Response(bodyStream, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    });
  } catch (error) {
    clearTimeout(timeout);
    const timedOut = controller.signal.aborted;
    const responseStatus = timedOut ? 504 : 502;

    logProxyEvent('upstream_fetch_failed', {
      ...logContext,
      response_status: responseStatus,
      timed_out: timedOut,
      error_name: error instanceof Error ? error.name : 'UnknownError',
      upstream_duration_ms: Date.now() - upstreamStartedAt,
      total_duration_ms: Date.now() - requestStartedAt,
    });

    return jsonError(
      timedOut
        ? 'Supabase upstream request timed out. Please retry.'
        : 'Supabase upstream request failed. Please retry.',
      responseStatus,
      requestId
    );
  }
}
