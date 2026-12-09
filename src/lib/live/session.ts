import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles } from '@/src/db/schema/profile'
import { supportAccountOf } from '@/src/lib/support/accounts'
import type { LiveSession } from './channels'

/**
 * Who is connecting, for the live stream. Phase 2's session record holds only the user id, so role and lab come
 * from the profile: a client is its own lab, a sub-user belongs to the lab that created it (profiles.created_by).
 * Support conversations belong to the lab, or to a milling user's centre.
 */
export async function liveSessionFor(userId: string): Promise<LiveSession | null> {
  const [p] = await db
    .select({ role: profiles.role, createdBy: profiles.createdBy, millingCenterId: profiles.millingCenterId })
    .from(profiles)
    .where(eq(profiles.id, userId))
    .limit(1)
  if (!p) return null
  const clientId = p.role === 'client' ? userId : p.role === 'subuser' ? p.createdBy : null
  return { userId, role: p.role, clientId, supportAccountId: supportAccountOf({ id: userId, ...p }) }
}
