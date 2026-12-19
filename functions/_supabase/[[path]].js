const SUPABASE_UPSTREAM_ORIGIN = 'https://gjafmjbsnkkoofxhybky.supabase.co';
const AUTH_PROXY_PREFIX = '/_supabase';
const UPSTREAM_TIMEOUT_MS = 20_000;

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
        'X-Request-ID': requestId,
      },
    }
  );
}

export async function onRequest({ request }) {
  const requestId = createRequestId();
  const incomingUrl = new URL(request.url);
  const upstreamPath = incomingUrl.pathname.slice(AUTH_PROXY_PREFIX.length);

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
    return new Response('Not found', {
      status: 404,
      headers: { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' },
    });
  }

  const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
  if (!allowedMethods.has(request.method)) {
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
  const rawBody = methodHasBody ? await request.arrayBuffer() : undefined;
  const body = rawBody && rawBody.byteLength > 0 ? rawBody : undefined;
  const upstreamRequest = new Request(upstreamUrl.toString(), {
    method: request.method,
    headers,
    body,
    redirect: 'manual',
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort('upstream_timeout'), UPSTREAM_TIMEOUT_MS);
  const startedAt = Date.now();

  try {
    const upstreamResponse = await fetch(new Request(upstreamRequest, {
      signal: controller.signal,
    }));

    const responseHeaders = new Headers(upstreamResponse.headers);
    responseHeaders.set('Cache-Control', 'no-store');
    responseHeaders.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    responseHeaders.set('X-Request-ID', requestId);
    responseHeaders.set('Server-Timing', `supabase_upstream;dur=${Date.now() - startedAt}`);

    // Keep the timeout active while the upstream response body is consumed.
    if (!upstreamResponse.body) {
      clearTimeout(timeout);
      return new Response(null, {
        status: upstreamResponse.status,
        statusText: upstreamResponse.statusText,
        headers: responseHeaders,
      });
    }

    const reader = upstreamResponse.body.getReader();
    const bodyStream = new ReadableStream({
      async pull(streamController) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            clearTimeout(timeout);
            streamController.close();
            return;
          }
          streamController.enqueue(value);
        } catch (error) {
          clearTimeout(timeout);
          streamController.error(error);
        }
      },
      async cancel(reason) {
        clearTimeout(timeout);
        await reader.cancel(reason);
      },
    });

    return new Response(bodyStream, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    });
  } catch (_error) {
    clearTimeout(timeout);
    const timedOut = controller.signal.aborted;
    return jsonError(
      timedOut
        ? 'Supabase upstream request timed out. Please retry.'
        : 'Supabase upstream request failed. Please retry.',
      timedOut ? 504 : 502,
      requestId
    );
  }
}
