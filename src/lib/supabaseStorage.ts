import { requireSupabase } from './supabase';

export const STORAGE_BUCKET_BRIEF_REFERENCES = 'brief-references';
export const STORAGE_BUCKET_DELIVERABLES = 'deliverables';
export const STORAGE_BUCKET_PAYMENT_PROOFS = 'payment-proofs';

export function resolveStorageLocation(
  storagePath: string,
  defaultBucket = STORAGE_BUCKET_DELIVERABLES
): { bucket: string; path: string } {
  const cleaned = (storagePath || '').trim().replace(/^\\/+/, '');
  const knownBuckets = [
    STORAGE_BUCKET_BRIEF_REFERENCES,
    STORAGE_BUCKET_DELIVERABLES,
    STORAGE_BUCKET_PAYMENT_PROOFS,
  ];
  for (const bucket of knownBuckets) {
    if (cleaned.startsWith(`${bucket}/`)) {
      return { bucket, path: cleaned.slice(bucket.length + 1) };
    }
  }
  return { bucket: defaultBucket, path: cleaned };
}

/** Upload to the same private Supabase bucket/path structure used by the Client Panel. */
export async function uploadPrivateFile(bucket: string, path: string, file: File) {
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
): Promise<string> {
  const { data, error } = await requireSupabase().storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

export async function removePrivateFile(bucket: string, path: string): Promise<void> {
  const { error } = await requireSupabase().storage.from(bucket).remove([path]);
  if (error) throw error;
}

/**
 * Compatibility helper for the Admin UI. Files are stored under
 * client_id/brief_id so the Client Panel's storage RLS can read them.
 */
export async function uploadOrderFile(
  orderId: string,
  category: 'deliverables' | 'proofs' | 'references' | 'attachments',
  file: File,
  onProgress?: (percent: number) => void,
  _collectionName?: 'orders' | 'briefs'
): Promise<{ url: string; storagePath: string; sizeBytes: number }> {
  const client = requireSupabase();
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) throw new Error('Please sign in again before uploading files.');

  const { data: brief, error: briefError } = await client
    .from('briefs')
    .select('client_id')
    .eq('id', orderId)
    .single();
  if (briefError) throw briefError;
  const clientId = brief.client_id;
  if (!clientId) throw new Error('The brief has no linked client account.');

  const bucket = category === 'references' ? STORAGE_BUCKET_BRIEF_REFERENCES : STORAGE_BUCKET_DELIVERABLES;
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180) || 'upload.bin';
  const objectPath = `${clientId}/${orderId}/${Date.now()}_${safeName}`;
  const uploaded = await uploadPrivateFile(bucket, objectPath, file);
  onProgress?.(100);
  return {
    url: '',
    storagePath: `${bucket}/${objectPath}`,
    sizeBytes: uploaded.sizeBytes,
  };
}

export async function deleteOrderStorageFile(storagePath: string): Promise<void> {
  const { bucket, path } = resolveStorageLocation(storagePath);
  if (!path) return;
  await removePrivateFile(bucket, path);
}

/** Returns a temporary object URL for authenticated Admin preview/download. */
export async function getAuthorizedOrderFileBlobUrl(storagePath: string): Promise<string> {
  const { bucket, path } = resolveStorageLocation(storagePath);
  if (!path) throw new Error('Invalid Supabase Storage path.');
  const { data, error } = await requireSupabase().storage.from(bucket).download(path);
  if (error) throw error;
  return URL.createObjectURL(data);
}
