import { requireSupabase } from './supabase';
import {
  extractSupabaseStorageLocation,
  isPdfFile,
  isSafeDataPreviewUrl,
  isSafeExternalUrl,
  isValidReferenceStoragePath,
  sanitizeFileName,
} from './validation';

export const STORAGE_BUCKET_BRIEF_REFERENCES = 'brief-references';
export const STORAGE_BUCKET_DELIVERABLES = 'deliverables';
export const STORAGE_BUCKET_PAYMENT_PROOFS = 'payment-proofs';
export const STORAGE_BUCKET_ORDER_FILES = 'order-files';

const KNOWN_REFERENCE_BUCKETS = [
  STORAGE_BUCKET_BRIEF_REFERENCES,
  STORAGE_BUCKET_ORDER_FILES,
  STORAGE_BUCKET_DELIVERABLES,
  STORAGE_BUCKET_PAYMENT_PROOFS,
] as const;

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const DEFAULT_LONG_SIGNED_URL_SECONDS = 60 * 60 * 24 * 7;

/** Uploads files into private Supabase Storage buckets matching client website exact bucket names. */
export async function uploadPrivateFile(
  bucket: string,
  path: string,
  file: File
) {
  const client = requireSupabase();
  const { error } = await client.storage.from(bucket).upload(path, file, {
    contentType: file.type || 'application/octet-stream',
    upsert: false,
  });
  if (error) throw error;
  return {
    bucket,
    path,
    sizeBytes: file.size,
    contentType: file.type || 'application/octet-stream',
  };
}

export async function createPrivateDownloadUrl(
  bucket: string,
  path: string,
  expiresIn = 300,
  options?: { download?: string | boolean }
) {
  const client = requireSupabase();
  const { data, error } = await client.storage
    .from(bucket)
    .createSignedUrl(
      path,
      expiresIn,
      options?.download !== undefined ? { download: options.download } : undefined
    );
  if (error) throw error;
  return data.signedUrl;
}

export async function removePrivateFile(bucket: string, path: string) {
  const client = requireSupabase();
  const { error } = await client.storage.from(bucket).remove([path]);
  if (error) throw error;
}

export async function uploadOrderStorageObject(
  orderId: string,
  folder: 'deliverables' | 'proofs',
  file: File,
  onProgress?: (percent: number) => void,
  bucket: string = STORAGE_BUCKET_DELIVERABLES
): Promise<{ storagePath: string; sizeBytes: number; bucket: string }> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`File "${file.name}" exceeds the 50 MB size limit.`);
  }
  if (!orderId.trim()) throw new Error('A valid brief ID is required for file upload.');

  const safeName = sanitizeFileName(file.name);
  const storagePath = `briefs/${orderId}/${folder}/${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 8)}_${safeName}`;

  onProgress?.(20);
  await uploadPrivateFile(bucket, storagePath, file);
  onProgress?.(100);

  return { storagePath, sizeBytes: file.size, bucket };
}

/** Legacy helper for admin-only screens that still need an immediate signed URL. */
export async function uploadOrderStorageFile(
  orderId: string,
  folder: 'deliverables' | 'proofs',
  file: File,
  onProgress?: (percent: number) => void,
  bucket: string = STORAGE_BUCKET_DELIVERABLES
): Promise<{ url: string; storagePath: string; sizeBytes: number; bucket: string }> {
  const uploaded = await uploadOrderStorageObject(orderId, folder, file, onProgress, bucket);
  const signedUrl = await createPrivateDownloadUrl(
    bucket,
    uploaded.storagePath,
    DEFAULT_LONG_SIGNED_URL_SECONDS
  );
  return { ...uploaded, url: signedUrl };
}

export async function getAuthorizedOrderFileUrl(
  storagePath: string,
  bucket: string = STORAGE_BUCKET_DELIVERABLES,
  expiresIn = 300,
  options?: { download?: string | boolean }
): Promise<string> {
  return createPrivateDownloadUrl(bucket, storagePath, expiresIn, options);
}

export interface StorageLocationCandidate {
  bucket: string;
  storagePath: string;
}

export function buildReferenceStorageCandidates(
  file: {
    url?: string;
    storagePath?: string;
    bucket?: string;
  },
  defaultBucket: string = STORAGE_BUCKET_BRIEF_REFERENCES
): StorageLocationCandidate[] {
  const candidates: StorageLocationCandidate[] = [];
  const seen = new Set<string>();

  const pushCandidate = (bucket: string, rawPath: string) => {
    const cleanBucket = bucket.trim();
    const cleanPath = rawPath.trim().replace(/^\/+/, '');
    if (!cleanBucket || !cleanPath || !isValidReferenceStoragePath(cleanPath)) return;
    const key = `${cleanBucket}::${cleanPath}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ bucket: cleanBucket, storagePath: cleanPath });
  };

  const explicitBucket = typeof file.bucket === 'string' ? file.bucket.trim() : '';
  const rawStoragePath =
    typeof file.storagePath === 'string' ? file.storagePath.trim().replace(/^\/+/, '') : '';

  if (rawStoragePath && isValidReferenceStoragePath(rawStoragePath)) {
    for (const knownBucket of KNOWN_REFERENCE_BUCKETS) {
      if (rawStoragePath.startsWith(`${knownBucket}/`)) {
        const stripped = rawStoragePath.slice(knownBucket.length + 1);
        pushCandidate(knownBucket, stripped);
      }
    }

    const bucketOrder = [
      explicitBucket,
      defaultBucket,
      STORAGE_BUCKET_BRIEF_REFERENCES,
      STORAGE_BUCKET_ORDER_FILES,
      STORAGE_BUCKET_DELIVERABLES,
      STORAGE_BUCKET_PAYMENT_PROOFS,
    ].filter(Boolean);

    for (const b of bucketOrder) {
      pushCandidate(b, rawStoragePath);
    }

    if (rawStoragePath.includes('%')) {
      try {
        const decoded = decodeURIComponent(rawStoragePath);
        if (decoded !== rawStoragePath) {
          for (const b of bucketOrder) {
            pushCandidate(b, decoded);
          }
        }
      } catch {
        // ignore invalid URI encoding
      }
    }
  }

  const fromUrl = extractSupabaseStorageLocation(file.url);
  if (fromUrl) {
    pushCandidate(fromUrl.bucket, fromUrl.storagePath);
  }

  return candidates;
}

export async function resolveAuthorizedReferenceFileUrl(
  file: {
    name: string;
    url?: string;
    storagePath?: string;
    bucket?: string;
  },
  options: {
    defaultBucket?: string;
    download?: boolean;
    expiresIn?: number;
  } = {}
): Promise<string> {
  const candidates = buildReferenceStorageCandidates(
    file,
    options.defaultBucket || STORAGE_BUCKET_BRIEF_REFERENCES
  );
  const downloadOpt = options.download ? file.name || true : undefined;
  const expiresIn = options.expiresIn ?? 300;

  let lastError: unknown = null;
  for (const candidate of candidates) {
    try {
      return await createPrivateDownloadUrl(candidate.bucket, candidate.storagePath, expiresIn, {
        ...(downloadOpt !== undefined ? { download: downloadOpt } : {}),
      });
    } catch (err) {
      lastError = err;
    }
  }

  if (isSafeExternalUrl(file.url) || isSafeDataPreviewUrl(file.url)) {
    return file.url!.trim();
  }

  if (lastError instanceof Error) {
    throw lastError;
  }
  throw new Error('No valid authorized URL found for this file.');
}

function inferPreviewMimeType(name: string, fileType?: string, headerType?: string | null): string {
  const cleanHeader = (headerType || '').split(';')[0].trim().toLowerCase();
  const lowerName = (name || '').toLowerCase();
  const lowerType = (fileType || '').toLowerCase();

  if (lowerName.endsWith('.svg') || lowerType.includes('svg')) {
    return 'image/svg+xml';
  }
  if (isPdfFile(name, fileType) || cleanHeader === 'application/pdf') {
    return 'application/pdf';
  }
  if (cleanHeader.startsWith('image/')) {
    return cleanHeader;
  }
  if (lowerName.endsWith('.png') || lowerType.includes('png')) return 'image/png';
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg') || lowerType.includes('jpeg')) {
    return 'image/jpeg';
  }
  if (lowerName.endsWith('.webp') || lowerType.includes('webp')) return 'image/webp';
  if (lowerName.endsWith('.gif') || lowerType.includes('gif')) return 'image/gif';
  if (lowerName.endsWith('.avif') || lowerType.includes('avif')) return 'image/avif';
  if (lowerName.endsWith('.bmp') || lowerType.includes('bmp')) return 'image/bmp';
  return cleanHeader || 'application/octet-stream';
}

export async function createPreviewUrlForAuthorizedFile(
  resolvedUrl: string,
  fileName: string,
  fileType?: string
): Promise<{ url: string; isBlobUrl: boolean }> {
  if (isSafeDataPreviewUrl(resolvedUrl)) {
    return { url: resolvedUrl, isBlobUrl: false };
  }
  if (!isSafeExternalUrl(resolvedUrl)) {
    throw new Error('No valid preview URL found for this file.');
  }

  try {
    const response = await fetch(resolvedUrl);
    if (!response.ok) {
      throw new Error(`Preview request failed (${response.status})`);
    }
    const rawBlob = await response.blob();
    const mimeType = inferPreviewMimeType(fileName, fileType, rawBlob.type || response.headers.get('content-type'));
    const typedBlob =
      rawBlob.type === mimeType ? rawBlob : new Blob([rawBlob], { type: mimeType });
    const blobUrl = URL.createObjectURL(typedBlob);
    return { url: blobUrl, isBlobUrl: true };
  } catch {
    return { url: resolvedUrl, isBlobUrl: false };
  }
}

export async function triggerAuthorizedFileDownload(
  resolvedUrl: string,
  fileName: string
): Promise<void> {
  const safeName = (fileName || 'download').trim() || 'download';

  if (isSafeDataPreviewUrl(resolvedUrl)) {
    const resp = await fetch(resolvedUrl);
    const blob = await resp.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
    return;
  }

  if (!isSafeExternalUrl(resolvedUrl)) {
    throw new Error('No valid download link found for this file.');
  }

  try {
    const response = await fetch(resolvedUrl);
    if (response.ok) {
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000);
      return;
    }
  } catch {
    // Fall back to direct anchor download when CORS blocks fetch on external links
  }

  const a = document.createElement('a');
  a.href = resolvedUrl;
  a.download = safeName;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}
