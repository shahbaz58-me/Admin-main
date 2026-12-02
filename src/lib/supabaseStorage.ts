import { requireSupabase } from './supabase';

export const STORAGE_BUCKET_BRIEF_REFERENCES = 'brief-references';
export const STORAGE_BUCKET_DELIVERABLES = 'deliverables';
export const STORAGE_BUCKET_PAYMENT_PROOFS = 'payment-proofs';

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
