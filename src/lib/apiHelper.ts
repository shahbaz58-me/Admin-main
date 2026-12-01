/**
 * Press Ready Art - API Response Helper
 * Enforces visible failure when an API returns HTML, malformed JSON,
 * an HTTP error status, or an unconfirmed success response.
 */

export interface ApiResponseOptions {
  allowIamUnavailable?: boolean;
}

export async function parseApiResponse<T extends Record<string, unknown> = Record<string, unknown>>(
  response: Response,
  endpoint: string,
  options: ApiResponseOptions = { allowIamUnavailable: true }
): Promise<T> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const rawText = await response.text();

  // 1. Detect HTML responses (e.g. Vite SPA fallback index.html, Nginx/Cloud Run error pages)
  const isHtml =
    contentType.includes('text/html') ||
    rawText.trim().toLowerCase().startsWith('<!doctype') ||
    rawText.trim().toLowerCase().startsWith('<html') ||
    /<html[\s>]/i.test(rawText);

  if (isHtml) {
    throw new Error(
      `API operation failed: Received HTML response from ${endpoint} (HTTP ${response.status}). Expected JSON.`
    );
  }

  // 2. Parse JSON
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error(
      `API operation failed: Malformed JSON response received from ${endpoint} (HTTP ${response.status}). Response was: ${rawText.slice(0, 100)}`
    );
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      `API operation failed: Invalid response format received from ${endpoint} (HTTP ${response.status}). Expected a JSON object.`
    );
  }

  const record = parsed as Record<string, unknown>;

  // 3. IAM unavailable handling (status 503 with SERVER_IAM_NOT_CONFIGURED)
  if (
    options.allowIamUnavailable &&
    response.status === 503 &&
    record.code === 'SERVER_IAM_NOT_CONFIGURED'
  ) {
    return record as T;
  }

  // 4. HTTP error code
  if (!response.ok) {
    const errorMsg =
      typeof record.error === 'string' && record.error.trim()
        ? record.error.trim()
        : `Server request failed with HTTP ${response.status}.`;
    throw new Error(errorMsg);
  }

  // 5. Unconfirmed success check: success property must be strictly true
  if (record.success !== true) {
    const errorMsg =
      typeof record.error === 'string' && record.error.trim()
        ? record.error.trim()
        : `API operation failed: Unconfirmed success response from ${endpoint}.`;
    throw new Error(errorMsg);
  }

  return record as T;
}
