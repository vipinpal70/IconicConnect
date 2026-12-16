import { NextRequest } from 'next/server'
import { gte, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { opsDashboardSection } from '@/src/lib/ops-dashboard'

// Status counts of the cases received in the period. `holdOpenAll` counts every case on hold right now,
// whatever the period, so the hold alert never hides an older hold.
export async function GET(req: NextRequest) {
  return opsDashboardSection(req, 'kpis', async (p) => {
    const [[row], [holds]] = await Promise.all([
      db.select({
        active: sql<number>`count(*) filter (where ${cases.status} in ('scan_received','scan_verified','allocated_to_designer','in_progress','internal_qc'))::int`,
        delivered: sql<number>`count(*) filter (where ${cases.status} in ('approved','delivered'))::int`,
        pending: sql<number>`count(*) filter (where ${cases.status} = 'submitted_to_client')::int`,
        hold: sql<number>`count(*) filter (where ${cases.status} in ('on_hold','scan_not_verified'))::int`,
        cancelled: sql<number>`count(*) filter (where ${cases.status} = 'cancelled')::int`,
      }).from(cases).where(gte(cases.createdAt, p.from)),
      db.select({ n: sql<number>`count(*)::int` }).from(cases)
        .where(sql`${cases.status} in ('on_hold','scan_not_verified')`),
    ])
    return { ...row, holdOpenAll: holds?.n ?? 0, range: p.range }
  })
}
