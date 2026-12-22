import { NextRequest } from 'next/server'
import { opsDashboardSection } from '@/src/lib/ops-dashboard'
import { getDashboardKpis } from '@/src/lib/dashboard-kpis'

// "Right now" counts per open group and the period's results, for every case or the user's own (?scope=mine).
// Same numbers as the admin dashboard for the same scope (fix-dashboard-kpi-plan.md §7.2).
export async function GET(req: NextRequest) {
  return opsDashboardSection(req, 'kpis', async ({ period, scopeCondition }) => ({
    range: period.range,
    from: period.from.toISOString(),
    ...(await getDashboardKpis(period, scopeCondition)),
  }))
}
