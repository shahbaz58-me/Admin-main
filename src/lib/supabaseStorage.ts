import { requireSupabase } from './supabase';

/** Uploads files into private Supabase Storage buckets; metadata must be written separately. */
export async function uploadPrivateFile(bucket: string, path: string, file: File) {
  const client = requireSupabase();
  const { error } = await client.storage.from(bucket).upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (error) throw error;
  return { bucket, path, sizeBytes: file.size, contentType: file.type || 'application/octet-stream' };
}
export async function createPrivateDownloadUrl(bucket: string, path: string, expiresIn = 300) {
  const { data, error } = await requireSupabase().storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}
export async function removePrivateFile(bucket: string, path: string) {
  const { error } = await requireSupabase().storage.from(bucket).remove([path]);
  if (error) throw error;
}
