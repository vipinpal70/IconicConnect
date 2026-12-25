import { getRequestUser } from '@/src/lib/auth/request-user'
import { NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles } from '@/src/db/schema/profile'
import { getCachedData, setCachedData } from '@/src/lib/redis-cache'

const PROFILE_TTL = 3600 // 1 hour

type OwnProfile = Omit<typeof profiles.$inferSelect, 'password'>

/**
 * A sub-user's own row has no lab details: they belong to the lab's owner. Read fresh rather than cached with
 * the sub-user, so the owner's edits are not held back by this cache. Sub-users already see these contact
 * details on the lab's invoices.
 */
async function withLab(profile: OwnProfile) {
  // Phase2 links a sub-user to its lab through profiles.created_by.
  if (profile.role !== 'subuser' || !profile.createdBy) return profile
  const [lab] = await db
    .select({
      labName: profiles.labName,
      fullName: profiles.fullName,
      email: profiles.email,
      phone: profiles.phone,
      address: profiles.address,
      postalCode: profiles.postalCode,
      city: profiles.city,
      state: profiles.state,
      country: profiles.country,
      onBoardedAt: profiles.onBoardedAt,
    })
    .from(profiles)
    .where(eq(profiles.id, profile.createdBy))
    .limit(1)
  return lab ? { ...profile, labName: lab.labName || lab.fullName, lab } : profile
}

export async function GET() {
  try {
    const user = await getRequestUser()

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

    // Never expose the legacy plaintext `password` column (and don't cache it in Redis).
    const { password: _legacyPassword, ...profile } = row

    await setCachedData(key, profile, PROFILE_TTL)
    return NextResponse.json(await withLab(profile))
  } catch (error) {
    console.error('[api/profile] Error:', error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
