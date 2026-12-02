import { requireSupabase } from './supabase';
import { sanitizeFileName } from './validation';

export const STORAGE_BUCKET_BRIEF_REFERENCES = 'brief-references';
export const STORAGE_BUCKET_DELIVERABLES = 'deliverables';
export const STORAGE_BUCKET_PAYMENT_PROOFS = 'payment-proofs';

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
  expiresIn = 300
) {
  const client = requireSupabase();
  const { data, error } = await client.storage
    .from(bucket)
    .createSignedUrl(path, expiresIn);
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
  expiresIn = 300
): Promise<string> {
  return createPrivateDownloadUrl(bucket, storagePath, expiresIn);
}

