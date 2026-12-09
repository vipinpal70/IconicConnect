import { createAuthServerClient } from '@/src/lib/auth/server'

/**
 * Kept so route handlers can go on calling `(await createClient()).auth.getUser()` unchanged. It is the
 * session-backed client from auth/server.ts: no Supabase, only `auth` (storage is R2, data is Drizzle).
 */
export async function createClient() {
  return createAuthServerClient()
}
