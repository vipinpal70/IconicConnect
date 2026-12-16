import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles } from '@/src/db/schema/profile'
import { createClient } from '@/src/lib/auth/server'
import { getRequestUser } from '@/src/lib/auth/request-user'
import { isValidRoleForType } from '@/src/lib/auth/role'
import { getCachedData, setCachedData } from '@/src/lib/redis-cache'
import { parseDashboardRange, periodCacheSuffix, type DashboardPeriod } from '@/src/lib/dashboard-range'

const OPS_DASHBOARD_TTL = 60

/**
 * Shared shell for the per-section ops/admin-portal dashboard routes (/api/cases/dashboard/*): auth +
 * role gate + the ?range=&tz= period + short Redis cache. The data is the same for every admin-portal role
 * (they all see all cases), so one cache key per section and period is safe; it is cleared by
 * invalidateCasesCache().
 */
export async function opsDashboardSection<T>(
  req: NextRequest,
  section: string,
  compute: (period: DashboardPeriod) => Promise<T>,
) {
  try {
    const user = await getRequestUser(await createClient())
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const [profile] = await db.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, user.id)).limit(1)
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    if (!isValidRoleForType('admin_portal', profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const period = parseDashboardRange(req.nextUrl.searchParams)
    if (!period) return NextResponse.json({ error: 'Invalid range' }, { status: 400 })

    const key = `dashboard:ops:${section}:${periodCacheSuffix(period)}`
    const cached = await getCachedData<T>(key)
    if (cached) return NextResponse.json(cached)

    const payload = await compute(period)
    await setCachedData(key, payload, OPS_DASHBOARD_TTL)
    return NextResponse.json(payload)
  } catch (error) {
    console.error(`[ops dashboard:${section}]`, error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
