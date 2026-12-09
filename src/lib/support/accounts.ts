import { and, eq, inArray, or } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles, type Profile } from '@/src/db/schema/profile'
import { isMillingCustomerRole } from './constants'

/**
 * Phase 2: a support conversation belongs to an account, which is either a lab (the lab owner's profile
 * id) or a milling centre (the centre's id). `sup_tickets.account_id` holds whichever one it is.
 */

export type AccountProfile = Pick<Profile, 'id' | 'role' | 'createdBy' | 'millingCenterId'>

/**
 * The account whose conversations this person sees: a lab owner's own id, a sub-user's lab, a
 * milling user's centre. Null for staff, and for a milling user without a centre (no support access).
 */
export function supportAccountOf(profile: AccountProfile): string | null {
  if (profile.role === 'client') return profile.id
  if (profile.role === 'subuser') return profile.createdBy ?? null
  if (isMillingCustomerRole(profile.role)) return profile.millingCenterId ?? null
  return null
}

/**
 * The account's owners: the lab owner, or a centre's active milling admins. Owners hear about every
 * conversation of their account.
 */
export function isAccountOwner(profile: AccountProfile, accountId: string): boolean {
  if (profile.role === 'client') return profile.id === accountId
  return profile.role === 'milling_admin' && profile.millingCenterId === accountId
}

/**
 * Who on the customer side hears about a conversation: the account's owners, plus the person who
 * started it while they still belong to the account. Active people only.
 */
export async function customerRecipients(accountId: string, createdBy: string | null): Promise<string[]> {
  const rows = await db
    .select({ id: profiles.id, role: profiles.role, createdBy: profiles.createdBy, millingCenterId: profiles.millingCenterId })
    .from(profiles)
    .where(
      and(
        eq(profiles.status, 'active'),
        or(
          eq(profiles.id, accountId),
          and(eq(profiles.millingCenterId, accountId), eq(profiles.role, 'milling_admin')),
          createdBy ? eq(profiles.id, createdBy) : undefined,
        ),
      ),
    )
  return rows
    .filter((p) => supportAccountOf(p) === accountId && (isAccountOwner(p, accountId) || p.id === createdBy))
    .map((p) => p.id)
}

/** Every account each of these people belongs to, for bulk checks (digest). */
export async function accountsOf(ids: string[]): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({ id: profiles.id, role: profiles.role, createdBy: profiles.createdBy, millingCenterId: profiles.millingCenterId })
    .from(profiles)
    .where(inArray(profiles.id, ids))
  return new Map(rows.map((p) => [p.id, supportAccountOf(p)]))
}
