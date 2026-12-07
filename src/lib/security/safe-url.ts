import { keyFromProxyUrl } from '@/src/lib/r2-objects'
import { isCaseFileKey } from './storage-rules'

/**
 * Stored file URLs are rendered into <a href>/<iframe src>/<img src> and (for bulk download)
 * fetched server-side, so a client-supplied value must never be trusted as-is.
 *
 * Accepted:
 *   1. Our auth-gated proxy URL:  /api/cases/files?labName=…&fileName=…
 *      (whether a lab may use that file is a separate check: labCanUseFileUrl in lib/storage-access.ts)
 *   2. Our own Supabase Storage public URL (legacy uploads)
 * Everything else (javascript:, data:, other hosts, internal addresses) is rejected.
 */
export function supabaseStorageHost(): string | null {
  try {
    return process.env.NEXT_PUBLIC_SUPABASE_URL ? new URL(process.env.NEXT_PUBLIC_SUPABASE_URL).host : null
  } catch {
    return null
  }
}

export function isOurSupabaseStorageUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const host = supabaseStorageHost()
    return u.protocol === 'https:' && !!host && u.host === host && u.pathname.startsWith('/storage/v1/object/')
  } catch {
    return false
  }
}

export function isSafeStoredFileUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return false
  if (url.startsWith('/')) {
    // The whole path, not just its end: "//other.site/api/cases/files?…" is a link to another website
    if (!url.startsWith('/api/cases/files?')) return false
    const key = keyFromProxyUrl(url)
    return key !== null && isCaseFileKey(key)
  }
  return isOurSupabaseStorageUrl(url)
}
