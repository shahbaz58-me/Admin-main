const SUPABASE_UPSTREAM_ORIGIN = 'https://gjafmjbsnkkoofxhybky.supabase.co';
const AUTH_PROXY_PREFIX = '/_supabase';

export async function onRequest({ request }) {
  const incomingUrl = new URL(request.url);
  const upstreamPath = incomingUrl.pathname.slice(AUTH_PROXY_PREFIX.length);

  // This route is deliberately limited to this project's Auth, PostgREST,
  // Storage APIs, and the one server-side username/password admin-login function.
  const isAuthApiRequest = upstreamPath.startsWith('/auth/v1/');
  const isDatabaseApiRequest = upstreamPath.startsWith('/rest/v1/');
  const isStorageApiRequest = upstreamPath.startsWith('/storage/v1/');
  const isAdminLoginFunctionRequest =
    upstreamPath === '/functions/v1/admin-login';

  if (
    !isAuthApiRequest &&
    !isDatabaseApiRequest &&
    !isStorageApiRequest &&
    !isAdminLoginFunctionRequest
  ) {
    return new Response('Not found', { status: 404 });
  }

  const allowedMethods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
  if (!allowedMethods.has(request.method)) {
    return new Response('Method not allowed', {
      status: 405,
      headers: { Allow: 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS' },
    });
  }

  try {
    const upstreamUrl = new URL(
      `${upstreamPath}${incomingUrl.search}`,
      SUPABASE_UPSTREAM_ORIGIN
    );
    const headers = new Headers(request.headers);
    headers.delete('host');
    headers.delete('content-length');
    // The Function performs a server-to-server request; browser CORS headers
    // are not needed on the upstream hop.
    headers.delete('origin');
    headers.delete('referer');

    const methodHasBody = !['GET', 'HEAD'].includes(request.method);
    const body = methodHasBody ? await request.arrayBuffer() : undefined;
    const upstreamRequest = new Request(upstreamUrl.toString(), {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
    });

    const upstreamResponse = await fetch(upstreamRequest);
    const responseHeaders = new Headers(upstreamResponse.headers);
    responseHeaders.set('Cache-Control', 'no-store');

    return new Response(upstreamResponse.body, {
      status: upstreamResponse.status,
      statusText: upstreamResponse.statusText,
      headers: responseHeaders,
    });
  } catch {
    return Response.json(
      { message: 'Supabase Auth proxy could not reach the authentication service.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
