import { PutObjectCommand } from '@aws-sdk/client-s3'
import { r2, R2_BUCKET } from '@/src/lib/r2'
import { proxyUrlForKey } from '@/src/lib/storage-access'

/**
 * Server-side upload of a small file (a form post, not the chunked uploader) to R2 at
 * `<labFolder>/<storageName>`. Returns the proxy URL the rest of the app stores and serves.
 * Replaces Supabase Storage. Pick `storageName` with uploadStorageName / caseScopedStorageName,
 * so two uploads never share an object.
 */
export async function putLabFile(labFolder: string, storageName: string, file: File): Promise<string> {
  const key = `${labFolder}/${storageName}`
  await r2.send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: key,
    Body: Buffer.from(await file.arrayBuffer()),
    ContentType: file.type || 'application/octet-stream',
  }))
  return proxyUrlForKey(key)
}
