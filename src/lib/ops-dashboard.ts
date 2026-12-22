import { NextRequest, NextResponse } from 'next/server'
import type { SQL } from 'drizzle-orm'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { profiles } from '@/src/db/schema/profile'
import { createClient } from '@/src/lib/auth/server'
import { getRequestUser } from '@/src/lib/auth/request-user'
import { isValidRoleForType } from '@/src/lib/auth/role'
import { getCachedData, setCachedData } from '@/src/lib/redis-cache'
import { parseDashboardRange, periodCacheSuffix, type DashboardPeriod } from '@/src/lib/dashboard-range'
import { assignedToUser } from '@/src/lib/dashboard-kpis'

const OPS_DASHBOARD_TTL = 60

/** ?scope=mine|all — "My cases" (designer, QC or account manager on the case) or every case (Q4). */
export type OpsDashboardScope = 'mine' | 'all'

export interface OpsSectionContext {
  period: DashboardPeriod
  scope: OpsDashboardScope
  /** WHERE for the chosen scope; undefined for 'all'. */
  scopeCondition: SQL | undefined
}

/**
 * Shared shell for the per-section ops/admin-portal dashboard routes (/api/cases/dashboard/*): auth +
 * role gate + the ?range=&tz= period + the ?scope= + short Redis cache. 'all' is the same for every
 * admin-portal role, so it shares one key per section and period; 'mine' is keyed per user. Both keys
 * start with dashboard:ops: so invalidateCasesCache() clears them.
 */
export async function opsDashboardSection<T>(
  req: NextRequest,
  section: string,
  compute: (ctx: OpsSectionContext) => Promise<T>,
) {
  try {
    const user = await getRequestUser(await createClient())
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const [profile] = await db.select({ role: profiles.role }).from(profiles).where(eq(profiles.id, user.id)).limit(1)
    if (!profile) return NextResponse.json({ error: 'Profile not found' }, { status: 404 })
    if (!isValidRoleForType('admin_portal', profile.role)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const sp = req.nextUrl.searchParams
    const period = parseDashboardRange(sp)
    if (!period) return NextResponse.json({ error: 'Invalid range' }, { status: 400 })

    const rawScope = sp.get('scope')
    if (rawScope !== null && rawScope !== 'mine' && rawScope !== 'all') {
      return NextResponse.json({ error: 'Invalid scope' }, { status: 400 })
    }
    const scope: OpsDashboardScope = rawScope === 'mine' ? 'mine' : 'all'

    // v2: sections take a scope and the KPI response has the now/period shape (fix-dashboard-kpi-plan.md).
    const scopeKey = scope === 'mine' ? `mine:${user.id}` : 'all'
    const key = `dashboard:ops:v2:${section}:${scopeKey}:${periodCacheSuffix(period)}`
    const cached = await getCachedData<T>(key)
    if (cached) return NextResponse.json(cached)

    const payload = await compute({
      period,
      scope,
      scopeCondition: scope === 'mine' ? assignedToUser(user.id) : undefined,
    })
    await setCachedData(key, payload, OPS_DASHBOARD_TTL)
    return NextResponse.json(payload)
  } catch (error) {
    console.error(`[ops dashboard:${section}]`, error)
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 })
  }
}
