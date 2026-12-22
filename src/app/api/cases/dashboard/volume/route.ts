import { NextRequest } from 'next/server'
import { and, gte, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { opsDashboardSection } from '@/src/lib/ops-dashboard'
import { volumeSeries } from '@/src/lib/dashboard-range'
import { localBucketKey } from '@/src/lib/dashboard-range-sql'

// Cases received per hour (today), day (up to 30 days) or week (90 days), in the viewer's time zone.
export async function GET(req: NextRequest) {
  return opsDashboardSection(req, 'volume', async ({ period: p, scopeCondition }) => {
    const rows = await db.select({
      key: localBucketKey(cases.createdAt, p),
      n: sql<number>`count(*)::int`,
    }).from(cases).where(and(gte(cases.createdAt, p.from), scopeCondition)).groupBy(sql`1`)
    return volumeSeries(p, rows)
  })
}
