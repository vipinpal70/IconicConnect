/**
 * Dashboard KPI cards against real Postgres and Redis, through the real routes (fix-dashboard-kpi-plan.md §9).
 * Off by default:
 *
 *   SUPPORT_DB_TEST=1 DATABASE_URL=postgresql://…localhost… REDIS_URL=redis://localhost:6380 npx vitest run dashboard-kpis
 *
 * Creates throwaway people and cases (some back-dated) and removes them. Never point this at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ userId: '' }))
// The admin and list routes reach this through src/lib/supabase/server.ts (createClient → createAuthServerClient).
vi.mock('@/src/lib/auth/server', () => ({
  createAuthServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: session.userId } }, error: null }) } }),
}))
vi.mock('@/src/lib/auth/request-user', () => ({ getRequestUser: async () => ({ id: session.userId }) }))
vi.mock('@/src/lib/queue/jobs', () => ({ queueEmail: vi.fn(async () => ({})) }))

const enabled = process.env.SUPPORT_DB_TEST === '1'

describe.runIf(enabled)('dashboard KPI cards (database + Redis)', async () => {
  const { NextRequest } = await import('next/server')
  const { db } = await import('@/src/db')
  const { inArray } = await import('drizzle-orm')
  const { profiles } = await import('@/src/db/schema/profile')
  const { cases } = await import('@/src/db/schema/case')
  const { invalidateCasesCache } = await import('@/src/lib/redis-cache')
  const { getDashboardPeriod } = await import('@/src/lib/dashboard-range')
  const { STATUS_GROUP, LAB_STATUS_FILTERS } = await import('@/src/lib/case-status-groups')
  const adminRoute = await import('@/src/app/api/admin/dashboard/route')
  const opsKpisRoute = await import('@/src/app/api/cases/dashboard/kpis/route')
  const clientRoute = await import('@/src/app/api/client/dashboard/route')
  const listRoute = await import('@/src/app/api/cases/route')

  const tag = crypto.randomUUID().slice(0, 8)
  const u: Record<string, string> = {}
  const caseIds: string[] = []
  const DAY = 86_400_000
  const now = Date.now()
  const at = (daysAgo: number) => new Date(now - daysAgo * DAY)
  // 7-day period in UTC; "old" is outside it, "mid" inside.
  const QUERY = 'range=7d&tz=UTC'
  const OLD = 10, MID = 3

  async function makeUser(key: string, role: string, parent?: string) {
    const id = crypto.randomUUID()
    const staff = !['client', 'subuser'].includes(role)
    u[key] = id
    // A sub-user's lab is its createdBy on this branch.
    await db.insert(profiles).values({
      id, email: `kpi-test-${id}@example.invalid`, userType: staff ? 'admin_portal' : 'lab_portal', role: role as never,
      status: 'active', fullName: `KPI ${key} ${tag}`, createdBy: parent ?? null,
      labName: role === 'client' ? `KPI Lab ${key} ${tag}` : null,
    })
  }

  type Seed = {
    lab: string; designer: string; status: string; created: number; updated?: number; completed?: number; tat?: number
    am?: string; service?: 'design_only' | 'design_milling' | 'milling_only'
  }
  async function makeCase(n: number, s: Seed) {
    const [row] = await db.insert(cases).values({
      caseNumber: `KPI-${tag}-${n}`, clientId: u[s.lab], designerId: u[s.designer], qcId: u.qc,
      accountManagerId: s.am ? u[s.am] : null, category: 'Crown', status: s.status, serviceType: s.service ?? 'design_only',
      createdAt: at(s.created), updatedAt: at(s.updated ?? s.created),
      deliveredTime: s.completed === undefined ? null : at(s.completed), tat: s.tat ?? null,
    } as never).returning({ id: cases.id })
    caseIds.push(row.id)
  }

  async function call(route: { GET: (req: never) => Promise<Response> }, user: string, path: string) {
    session.userId = u[user]
    const res = await route.GET(new NextRequest(`http://localhost${path}`) as never)
    expect(res.status, path).toBe(200)
    return res.json()
  }

  let adminBefore: { kpis: { now: Record<string, number>; period: Record<string, number> } }
  const from = getDashboardPeriod('7d', 'UTC').from.toISOString()

  beforeAll(async () => {
    await makeUser('admin', 'admin')
    await makeUser('designerA', 'designer')
    await makeUser('designerB', 'designer')
    await makeUser('qc', 'qc')
    await makeUser('am', 'account_manager')
    await makeUser('lab1', 'client')
    await makeUser('lab1sub', 'subuser', u.lab1)
    await makeUser('lab2', 'client')

    // Every admin/"All cases" number is a delta: the dev database has other cases too.
    await invalidateCasesCache(null)
    adminBefore = await call(adminRoute, 'admin', `/api/admin/dashboard?${QUERY}`)

    const L1 = { lab: 'lab1', designer: 'designerA' }
    const seeds: Seed[] = [
      { ...L1, status: 'scan_received', created: 0 },
      { ...L1, status: 'scan_received', created: OLD },
      { ...L1, status: 'scan_verified', created: 0 },
      { ...L1, status: 'scan_not_verified', created: 0 },
      { ...L1, status: 'allocated_to_designer', created: MID },
      { ...L1, status: 'in_progress', created: OLD },
      { ...L1, status: 'change_requested', created: MID },
      { ...L1, status: 'client_feedback', created: OLD },
      { ...L1, status: 'internal_qc', created: 0 },
      // Received before the period and still waiting for the lab: the old cards missed it on "Today".
      { ...L1, status: 'submitted_to_client', created: OLD },
      { ...L1, status: 'submitted_to_client', created: 0 },
      { ...L1, status: 'on_hold', created: OLD },
      { ...L1, status: 'approved', created: OLD, completed: MID, tat: 2880 },
      { ...L1, status: 'approved', created: 0, completed: 0, tat: 1440 },
      { ...L1, status: 'delivered', created: 20, completed: OLD, tat: 4320 }, // approved before the period
      { ...L1, status: 'cancelled', created: OLD, updated: MID },
      { ...L1, status: 'cancelled', created: 20, updated: OLD }, // closed before the period
      { ...L1, status: 'client_reject', created: MID, updated: MID },
      // Design + Milling: with the milling centre, and delivered by it. The milling route never sets
      // delivered_time; it stamps updated_at when it delivers.
      { ...L1, status: 'ready_for_milling', created: OLD, service: 'design_milling' },
      { ...L1, status: 'dispatched', created: 0, service: 'design_milling' },
      { ...L1, status: 'delivered', created: OLD, updated: MID, service: 'design_milling' }, // delivered in the period
      { ...L1, status: 'delivered', created: 20, updated: OLD, service: 'milling_only' }, // delivered before it
      { lab: 'lab2', designer: 'designerB', status: 'in_progress', created: 0, am: 'am' },
      { lab: 'lab2', designer: 'designerB', status: 'approved', created: 0, completed: 0, tat: 720 },
    ]
    for (const [i, s] of seeds.entries()) await makeCase(i + 1, s)
    await invalidateCasesCache(u.lab1)
    await invalidateCasesCache(u.lab2)
  })

  afterAll(async () => {
    if (caseIds.length) await db.delete(cases).where(inArray(cases.id, caseIds))
    const ids = Object.values(u)
    // Sub-users first: they point at their lab (created_by).
    if (u.lab1sub) await db.delete(profiles).where(inArray(profiles.id, [u.lab1sub]))
    if (ids.length) await db.delete(profiles).where(inArray(profiles.id, ids))
    await invalidateCasesCache(null)
  })

  // Lab 1, by the rules of fix-dashboard-kpi-plan.md §7
  const LAB1_NOW = { new: 2, validation: 2, design: 2, changes: 2, qc: 1, client_review: 2, milling: 2, hold: 1 }
  // Delivered: two approvals and one milled delivery in the period. The milled case has no turnaround.
  const LAB1_PERIOD = { received: 10, delivered: 3, cancelled: 1, rejected: 1, avgTatDays: 1.5 }

  it('client dashboard: right-now cards add up to every open case, period cards follow their own dates', async () => {
    const body = await call(clientRoute, 'lab1', `/api/client/dashboard?${QUERY}`)
    expect(body.from).toBe(from)
    expect(body.counts).toEqual({
      inProgress: 9, awaitingApproval: 2, inProduction: 2, onHold: 1,
      received: 10, delivered: 3, cancelled: 1, rejected: 1, avgTurnaround: '1.5d',
    })
    // The queue lists open cases only
    for (const c of body.activeDesignQueue) expect(['cancelled', 'client_reject', 'approved', 'delivered']).not.toContain(c.status)
  })

  it('sub-user sees the same numbers as the lab', async () => {
    const lab = await call(clientRoute, 'lab1', `/api/client/dashboard?${QUERY}`)
    const sub = await call(clientRoute, 'lab1sub', `/api/client/dashboard?${QUERY}`)
    expect(sub.counts).toEqual(lab.counts)
  })

  it('ops "My cases" counts the designer\'s, QC\'s and account manager\'s own cases', async () => {
    const designer = await call(opsKpisRoute, 'designerA', `/api/cases/dashboard/kpis?${QUERY}&scope=mine`)
    expect(designer.now).toEqual(LAB1_NOW)
    expect(designer.period).toEqual(LAB1_PERIOD)

    const qc = await call(opsKpisRoute, 'qc', `/api/cases/dashboard/kpis?${QUERY}&scope=mine`)
    expect(qc.now.design).toBe(LAB1_NOW.design + 1) // QC is on lab 2's in-progress case too
    expect(qc.period.received).toBe(LAB1_PERIOD.received + 2)

    const am = await call(opsKpisRoute, 'am', `/api/cases/dashboard/kpis?${QUERY}&scope=mine`)
    expect(am.now).toEqual({ new: 0, validation: 0, design: 1, changes: 0, qc: 0, client_review: 0, milling: 0, hold: 0 })
    expect(am.period.received).toBe(1)
  })

  it('admin and ops "All cases" show the same numbers, and both grew by exactly the seeded cases', async () => {
    const admin = await call(adminRoute, 'admin', `/api/admin/dashboard?${QUERY}`)
    const opsAll = await call(opsKpisRoute, 'designerB', `/api/cases/dashboard/kpis?${QUERY}&scope=all`)
    expect(opsAll.now).toEqual(admin.kpis.now)
    expect(opsAll.period).toEqual(admin.kpis.period)

    const grew = (k: string, after: Record<string, number>, before: Record<string, number>) => after[k] - before[k]
    const expectNow = { ...LAB1_NOW, design: LAB1_NOW.design + 1 }
    for (const [k, v] of Object.entries(expectNow)) expect(grew(k, admin.kpis.now, adminBefore.kpis.now), k).toBe(v)
    for (const k of ['received', 'delivered', 'cancelled', 'rejected'] as const) {
      const extra = k === 'received' ? 2 : k === 'delivered' ? 1 : 0
      expect(grew(k, admin.kpis.period, adminBefore.kpis.period), k).toBe(LAB1_PERIOD[k] + extra)
    }
  })

  it('Designer Workload counts open design work right now only', async () => {
    const admin = await call(adminRoute, 'admin', `/api/admin/dashboard?${QUERY}`)
    const load = (key: string) => admin.designerLoad.find((d: { name: string }) => d.name === `KPI ${key} ${tag}`)?.load
    expect(load('designerA')).toBe(3) // allocated, in progress, client feedback (not cancelled, rejected, on hold, QC)
    expect(load('designerB')).toBe(1)
  })

  it('each card opens a list with the same number of cases', async () => {
    const list = async (user: string, q: string) => (await call(listRoute, user, `/api/cases?limit=100&page=1&${q}`)).total
    const statuses = (key: keyof typeof STATUS_GROUP) => `statuses=${STATUS_GROUP[key].statuses.join(',')}`
    const since = (by: string) => `since=${encodeURIComponent(from)}&sinceBy=${by}`
    const labInProgress = LAB_STATUS_FILTERS.find((o) => o.key === 'in_progress')!.statuses.join(',')

    expect(await list('lab1', `statuses=${labInProgress}`)).toBe(9)
    expect(await list('lab1', statuses('client_review'))).toBe(2)
    expect(await list('lab1', statuses('hold'))).toBe(1)
    expect(await list('lab1', statuses('milling'))).toBe(2)
    expect(await list('lab1', since('created'))).toBe(10)
    expect(await list('lab1', `${statuses('delivered')}&${since('completed')}`)).toBe(3)
    expect(await list('lab1', `${statuses('cancelled')}&${since('updated')}`)).toBe(1)
    expect(await list('lab1', `${statuses('rejected')}&${since('updated')}`)).toBe(1)
    expect(await list('designerA', `${statuses('changes')}&assignedTo=mine`)).toBe(2)
    expect(await list('am', 'assignedTo=mine')).toBe(1)
    // A lab never counts another lab's cases, whatever it asks for
    expect(await list('lab2', statuses('changes'))).toBe(0)
  })

  it('rejects a bad scope', async () => {
    session.userId = u.designerA
    const res = await opsKpisRoute.GET(new NextRequest(`http://localhost/api/cases/dashboard/kpis?${QUERY}&scope=everyone`) as never)
    expect(res.status).toBe(400)
  })
})
