import { getEmail } from '@/src/lib/auth/auth-service'
import { getRequestUser } from '@/src/lib/auth/request-user'
import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles, users } from '@/src/db/schema/profile'
import { createClient } from '@/src/lib/auth/server'
import { getCachedData, setCachedData } from '@/src/lib/redis-cache'

const PROFILE_TTL = 3600 // 1 hour

type OwnProfile = typeof profiles.$inferSelect & { email: string }

/**
 * A sub-user's own row has no lab details: they belong to the lab's owner. Read fresh rather than cached with
 * the sub-user, so the owner's edits are not held back by this cache. Sub-users already see these contact
 * details on the lab's invoices.
 */
async function withLab(profile: OwnProfile) {
  if (profile.role !== 'subuser' || !profile.clientId) return profile
  const [lab] = await db
    .select({
      labName: profiles.labName,
      fullName: profiles.fullName,
      email: users.email,
      phone: profiles.phone,
      city: profiles.city,
      state: profiles.state,
      country: profiles.country,
      onBoardedAt: profiles.onBoardedAt,
    })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.id))
    .where(eq(profiles.id, profile.clientId))
    .limit(1)
  return lab ? { ...profile, labName: lab.labName || lab.fullName, lab } : profile
}

export async function GET() {
  try {
    const supabase = await createClient()
    const user = await getRequestUser(supabase)

    if (!user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const key = `profile:${user.id}`
    const cached = await getCachedData<OwnProfile>(key)
    if (cached?.email) {
      return NextResponse.json(await withLab(cached))
    }

    const results = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, user.id))
      .limit(1)

    const row = results[0]

    if (!row) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    }

    // Email lives in `users`, not `profiles`.
    const profile = { ...row, email: await getEmail(row.id) }

    await setCachedData(key, profile, PROFILE_TTL)
    return NextResponse.json(await withLab(profile))
  } catch (error) {
    console.error('[api/profile] Error:', error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
