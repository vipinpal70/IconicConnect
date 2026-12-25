/**
 * The three case workflows through the real routes, against real Postgres (final-plan.md §7). Off by default:
 *
 *   SUPPORT_DB_TEST=1 DATABASE_URL=postgresql://…localhost… npx vitest run case-workflows
 *
 * Creates throwaway people, centres and cases. Never point this at production.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ userId: '', notes: [] as { targetUserId: string; title: string; message: string }[] }))
vi.mock('@/src/lib/auth/server', () => ({
  createAuthServerClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: h.userId } }, error: null }) } }),
}))
vi.mock('@/src/lib/auth/request-user', () => ({ getRequestUser: async () => ({ id: h.userId }) }))
vi.mock('@/src/lib/queue/jobs', () => ({ queueEmail: vi.fn(async () => ({})) }))
vi.mock('@/src/lib/queue/client', () => ({ connection: { status: 'end' } }))
vi.mock('@/src/lib/queue/case-cleanup', () => ({ caseObjectKeys: vi.fn(async () => []), enqueueCaseCleanup: vi.fn() }))
vi.mock('@/src/lib/queue/chat-jobs', () => ({ announceChatMessage: vi.fn() }))
vi.mock('@/src/lib/live/publish', () => ({ lightStaffBadge: vi.fn(), lightLabBadge: vi.fn(), MAX_CASE_IDS: 100 }))
vi.mock('@/src/lib/redis-cache', () => ({
  invalidateCasesCache: vi.fn(async () => {}), deleteCachedData: vi.fn(async () => {}), getCachedData: vi.fn(async () => null),
  setCachedData: vi.fn(async () => {}), invalidateInvoiceCache: vi.fn(async () => {}), invalidatePriceListCache: vi.fn(async () => {}),
}))
vi.mock('@/src/lib/notifications/notification-service', () => ({
  NotificationService: {
    dispatch: vi.fn(async (n) => { h.notes.push(n); return { success: true } }),
    dispatchMany: vi.fn(async (all) => { h.notes.push(...all); return all.map(() => ({ success: true })) }),
  },
}))

type Handler = (req: never, ctx: never) => Promise<Response>

describe.runIf(process.env.SUPPORT_DB_TEST === '1')('case workflows (database)', async () => {
  const { NextRequest } = await import('next/server')
  const { db } = await import('@/src/db')
  const { and, eq, sql } = await import('drizzle-orm')
  const { profiles } = await import('@/src/db/schema/profile')
  const { cases, caseFiles, caseReferenceFiles } = await import('@/src/db/schema/case')
  const m = await import('@/src/db/schema/milling')
  const { CASE_APPROVAL_CHECKLIST } = await import('@/src/lib/case-approval')
  const { millingCanUseKey, labCanUseKey, proxyUrlForKey } = await import('@/src/lib/storage-access')
  const { runCentreReminders } = await import('@/src/lib/queue/centre-reminder-task')
  const caseRoute = await import('@/src/app/api/cases/[id]/route')
  const casesRoute = await import('@/src/app/api/cases/route')
  const filesRoute = await import('@/src/app/api/cases/[id]/files/route')
  const previewRoute = await import('@/src/app/api/cases/[id]/preview-files/route')
  const referenceRoute = await import('@/src/app/api/cases/[id]/reference-files/route')
  const checklistRoute = await import('@/src/app/api/cases/[id]/approval-checklist/route')
  const designAssign = await import('@/src/app/api/cases/[id]/design-assign/route')
  const millingAssign = await import('@/src/app/api/cases/[id]/milling-assign/route')
  const remakeRoute = await import('@/src/app/api/cases/[id]/remake/route')
  const respondRoute = await import('@/src/app/api/milling/cases/[id]/respond/route')
  const statusRoute = await import('@/src/app/api/milling/cases/[id]/status/route')
  const centreCase = await import('@/src/app/api/milling/cases/[id]/route')
  const centreRoute = await import('@/src/app/api/admin/milling/centers/[id]/route')
  const invoiceRoute = await import('@/src/app/api/admin/invoices/route')
  const billingRoute = await import('@/src/app/api/billing/clients/[clientId]/route')

  const tag = crypto.randomUUID().slice(0, 8)
  const u: Record<string, string> = {}
  const centre: Record<string, string> = {}
  const OUTPUT = proxyUrlForKey(`WF Lab ${tag}/design.zip`)

  const call = async (as: string, handler: unknown, method: string, params: Record<string, string>, body?: unknown, query = '') => {
    h.userId = u[as]
    const req = new NextRequest(`http://localhost/api${query}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) })
    const res = await (handler as Handler)(req as never, { params: Promise.resolve(params) } as never)
    return { status: res.status, body: await res.json() }
  }
  const put = (as: string, id: string, body: unknown) => call(as, caseRoute.PUT, 'PUT', { id }, body)
  const ok = async (p: ReturnType<typeof call>) => {
    const r = await p
    expect(r, JSON.stringify(r.body)).toMatchObject({ status: r.status < 300 ? r.status : 200 })
    return r.body.data ?? r.body
  }
  const row = async (id: string) => (await db.select().from(cases).where(eq(cases.id, id)))[0]
  const job = async (id: string) => (await db.select().from(m.millingCaseAssignments).where(eq(m.millingCaseAssignments.caseId, id)))[0]
  const respond = (as: string, id: string, leg: string, accept: boolean, reason?: string) => call(as, respondRoute.POST, 'POST', { id }, { leg, accept, reason })
  const step = (as: string, id: string, status: string) => call(as, statusRoute.PATCH, 'PATCH', { id }, { status })
  const giveMilling = (as: string, id: string, to: string, extra = {}) => call(as, millingAssign.POST, 'POST', { id }, { millingCenterId: centre[to], ...extra })
  const giveDesign = (id: string, to: string, extra = {}) => call('admin', designAssign.POST, 'POST', { id }, { centerId: centre[to], qcId: u.qc, ...extra })
  const approve = (id: string) => call('qc', checklistRoute.POST, 'POST', { id }, { checkedItems: CASE_APPROVAL_CHECKLIST })
  const told = (who: string) => h.notes.filter((n) => n.targetUserId === u[who]).map((n) => n.title)
  const flush = () => new Promise((r) => setTimeout(r, 200))

  const newCase = async (serviceType: string, values: Record<string, unknown> = {}) => {
    const [c] = await db.insert(cases).values({
      clientId: u.lab, caseNumber: `WF-${crypto.randomUUID().slice(0, 6)}`, category: 'Crown & Bridge', serviceType: serviceType as never,
      subTypeData: { caseType: 'Crown', teeth: [11, 12], modelRequired: 'no', notes: 'Lab secret note' }, ...values,
    }).returning()
    return c.id
  }
  /** An internally designed case, up to a completed QC checklist. */
  const designed = async () => {
    const id = await newCase('design_milling', { status: 'internal_qc', designerId: u.designer, qcId: u.qc, outputFile: OUTPUT })
    await ok(approve(id))
    return id
  }
  const milledUpTo = async (id: string, last: string, as = 'centreA') => {
    for (const s of ['milling_in_progress', 'milling_qc', 'dispatched', 'delivered']) {
      await ok(step(as, id, s))
      if (s === last) return
    }
  }

  beforeAll(async () => {
    for (const key of ['A', 'B']) {
      const [c] = await db.insert(m.millingCenters).values({ name: `Centre ${key} ${tag}`, enabledServiceTypes: ['design_only', 'design_milling', 'milling_only'] } as never).returning()
      centre[key] = c.id
      await db.insert(m.millingServiceCatalog).values(
        ([['design_only', '3'], ['design_milling', '20'], ['milling_only', '15']] as const).map(([serviceType, partnerRate]) => ({
          millingCenterId: c.id, serviceType, category: 'Crown & Bridge', subCategory: 'Crown', unitType: 'per_tooth' as const, partnerRate,
        })) as never,
      )
    }
    const add = async (key: string, role: string, userType: string, extra = {}) => {
      u[key] = crypto.randomUUID()
      await db.insert(profiles).values({ id: u[key], email: `${key}-${tag}@example.invalid`, role: role as never, userType: userType as never, status: 'active', fullName: `${key} ${tag}`, ...extra })
    }
    await add('admin', 'admin', 'admin_portal')
    await add('qc', 'qc', 'admin_portal')
    await add('designer', 'designer', 'admin_portal')
    await add('lab', 'client', 'lab_portal', { labName: `WF Lab ${tag}`, city: 'Austin', enabledServiceTypes: ['design_only', 'design_milling', 'milling_only'] })
    await add('centreA', 'milling_admin', 'milling_portal', { millingCenterId: centre.A })
    await add('centreB', 'milling_admin', 'milling_portal', { millingCenterId: centre.B })
  })

  it('Design + Milling: a designer designs, QC approves, one centre refuses and another mills', async () => {
    h.notes = []
    const id = await newCase('design_milling', { status: 'internal_qc', designerId: u.designer, qcId: u.qc, outputFile: OUTPUT })
    expect((await giveMilling('designer', id, 'A')).body.error).toMatch(/QC checklist/)
    for (const status of ['ready_for_milling', 'delivered', 'submitted_to_client']) expect((await put('admin', id, { status })).status).toBe(400)
    await ok(approve(id))
    await ok(giveMilling('designer', id, 'A'))
    expect(told('centreA')).toEqual([expect.stringMatching(/^New milling job/)])
    expect((await job(id)).productionCost).toBe('30.00') // mills only: 15 × 2 teeth

    expect((await step('centreA', id, 'milling_in_progress')).body.error).toMatch(/accept/)
    expect((await respond('centreB', id, 'milling', true)).status).toBe(404)
    expect((await respond('centreA', id, 'milling', false)).body.error).toMatch(/reason/)
    await ok(respond('centreA', id, 'milling', false, 'Machine broken'))
    expect((await row(id)).status).toBe('internal_qc')
    expect(await job(id)).toMatchObject({ productionCenterId: null, millingStatus: null, productionCost: null })
    expect(told('admin').at(-1)).toMatch(/^Milling refused/)
    expect(told('qc').at(-1)).toMatch(/^Milling refused/)
    expect((await call('centreA', centreCase.GET, 'GET', { id })).status).toBe(404)

    await ok(giveMilling('qc', id, 'B')) // the checklist still counts
    await ok(respond('centreB', id, 'milling', true))
    expect((await respond('centreB', id, 'milling', false, 'late')).status).toBe(409)
    expect((await step('centreB', id, 'delivered')).body.error).toMatch(/next step/)
    await milledUpTo(id, 'dispatched', 'centreB')

    const design = `WF Lab ${tag}/design.zip`
    const lab = { id: u.lab, role: 'client' as const, labName: `WF Lab ${tag}` }
    expect((await ok(call('lab', caseRoute.GET, 'GET', { id }))).outputFile).toBeNull()
    expect(await labCanUseKey(lab, design)).toBe(false)
    expect(told('lab').at(-1)).toMatch(/status updated/)
    await ok(step('centreB', id, 'delivered'))
    const seen = await ok(call('lab', caseRoute.GET, 'GET', { id }))
    expect(seen.outputFile).toBe(OUTPUT)
    expect(await labCanUseKey(lab, design)).toBe(true)
    // The lab never reads that a centre was involved
    expect(JSON.stringify(seen)).not.toMatch(/centre|refused|designSource/i)

    const invoice = await ok(call('admin', invoiceRoute.POST, 'POST', {}, { clientId: u.lab, startDate: '2026-01-01', endDate: '2026-12-31', caseIds: [id] }))
    expect(invoice.items).toEqual([expect.objectContaining({ qty: 2, description: 'Crown & Bridge - Crown (Design + Milling)' })])
  })

  it('a centre designs and mills as one job, at its Design + Milling price', async () => {
    h.notes = []
    const id = await newCase('design_milling', { status: 'scan_received' })
    expect((await giveDesign(id, 'A', { autoAdvanceToMilling: true })).body.error).toMatch(/Validate/)
    await ok(put('qc', id, { status: 'scan_verified' }))
    await ok(giveDesign(id, 'A', { autoAdvanceToMilling: true }))
    expect(await job(id)).toMatchObject({ designCost: '6.00', productionCost: '34.00' }) // 40 together
    expect((await put('centreA', id, { status: 'in_progress' })).status).toBe(409)
    await ok(respond('centreA', id, 'design', true))
    expect(await ok(put('centreA', id, { status: 'in_progress' }))).toEqual({ id, status: 'in_progress' })
    await ok(put('centreA', id, { outputFile: OUTPUT }))
    await ok(put('centreA', id, { status: 'internal_qc' }))
    expect((await put('centreA', id, { outputFile: OUTPUT })).status).toBe(409)
    // QC sends it back: the centre is told, and the next round needs a new checklist
    await ok(put('admin', id, { status: 'in_progress' }))
    await flush()
    expect(told('centreA').at(-1)).toMatch(/^Revision/)
    await ok(put('centreA', id, { status: 'internal_qc' }))
    expect(((await row(id)).approvalChecklist as string[] | null) ?? []).toHaveLength(0)
    await ok(approve(id))
    expect((await row(id)).status).toBe('ready_for_milling')
    expect((await job(id)).productionAcceptedAt).not.toBeNull()
    await ok(step('centreA', id, 'milling_in_progress'))
  })

  it('Milling Only: validated first, then accepted and milled', async () => {
    const id = await newCase('milling_only')
    expect((await giveMilling('qc', id, 'A')).body.error).toMatch(/Validate/)
    await ok(put('qc', id, { status: 'scan_verified' }))
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', false, 'Too busy'))
    expect((await row(id)).status).toBe('scan_verified')
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', true))
    await milledUpTo(id, 'delivered')
  })

  it('Design Only by a centre, refused then done by another', async () => {
    const id = await newCase('design_only', { status: 'scan_verified' })
    await ok(giveDesign(id, 'A'))
    await ok(respond('centreA', id, 'design', false, 'No capacity'))
    expect(await row(id)).toMatchObject({ status: 'scan_verified', designSource: 'internal' })
    await ok(giveDesign(id, 'B'))
    await ok(respond('centreB', id, 'design', true))
    await ok(put('centreB', id, { status: 'in_progress' }))
    await ok(put('centreB', id, { outputFile: OUTPUT, status: 'internal_qc' }))
    await ok(approve(id))
    expect((await row(id)).status).toBe('submitted_to_client')
    expect((await ok(call('lab', caseRoute.GET, 'GET', { id }))).outputFile).toBe(OUTPUT)
    await ok(put('lab', id, { status: 'approved' }))
  })

  it('warns when a centre is full, and gives capacity back when a case is moved', async () => {
    const [full] = await db.insert(m.millingCenters).values({ name: `Full ${tag}`, enabledServiceTypes: ['milling_only'], monthlyCapacity: 1 } as never).returning()
    centre.full = full.id
    await db.insert(m.millingServiceCatalog).values({ millingCenterId: full.id, serviceType: 'milling_only', category: 'Crown & Bridge', subCategory: 'Crown', unitType: 'per_tooth', partnerRate: '1' } as never)
    const [first, second] = [await designed(), await designed()]
    await ok(giveMilling('qc', first, 'full'))
    const refused = await giveMilling('qc', second, 'full')
    expect(refused).toMatchObject({ status: 409, body: { code: 'centre_full', capacity: { limit: 1, used: 1, remaining: 0, percent: 100 } } })
    expect((await row(second)).status).toBe('internal_qc')
    await ok(giveMilling('qc', second, 'full', { overrideCapacity: true }))
    const used = async () => (await ok(call('admin', centreRoute.GET, 'GET', { id: full.id }))).capacity.used
    expect(await used()).toBe(2)
    await ok(giveMilling('qc', second, 'A'))
    expect(await used()).toBe(1)
    await ok(put('admin', first, { status: 'cancelled' })) // before milling started: no charge asked
    expect(await used()).toBe(0)
  })

  it('only Admin moves a case after milling started, and the first centre loses it', async () => {
    const id = await designed()
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', true))
    await ok(step('centreA', id, 'milling_in_progress'))
    expect((await giveMilling('qc', id, 'B', { reason: 'x' })).status).toBe(403)
    expect((await giveMilling('admin', id, 'B')).body.error).toMatch(/reason/)
    h.notes = []
    await ok(giveMilling('admin', id, 'B', { reason: 'Machine broke' }))
    expect(told('centreA')).toEqual([expect.stringMatching(/withdrawn/)])
    expect((await step('centreA', id, 'milling_qc')).status).toBe(404)
    expect(await job(id)).toMatchObject({ millingStatus: 'ready_for_milling', productionAcceptedAt: null })
    const [last] = await db.select().from(m.caseCenterAssignmentHistory)
      .where(and(eq(m.caseCenterAssignmentHistory.caseId, id), eq(m.caseCenterAssignmentHistory.action, 'reassigned')))
    expect(last).toMatchObject({ reason: 'Machine broke', previousCenterId: centre.A, millingCenterId: centre.B })
  })

  it('a resumed hold starts from the beginning without the centre; a design still with a centre returns to it', async () => {
    const id = await designed()
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', true))
    await ok(step('centreA', id, 'milling_in_progress'))
    await ok(put('admin', id, { status: 'on_hold', holdReason: 'wait' }))
    expect((await step('centreA', id, 'milling_qc')).status).toBe(409)
    await ok(put('admin', id, { status: 'scan_received' }))
    expect((await row(id)).status).toBe('scan_received')
    expect(await job(id)).toMatchObject({ productionCenterId: null, millingStatus: null })
    expect((await call('centreA', centreCase.GET, 'GET', { id })).status).toBe(404)

    const partner = await newCase('design_milling', { status: 'scan_verified' })
    await ok(giveDesign(partner, 'B', { autoAdvanceToMilling: true }))
    await ok(put('admin', partner, { status: 'on_hold' }))
    expect((await respond('centreB', partner, 'design', true)).status).toBe(409)
    await ok(put('admin', partner, { status: 'scan_received' }))
    expect((await row(partner)).status).toBe('allocated_to_designer')
    expect(await job(partner)).toMatchObject({ designCenterId: centre.B, productionCenterId: centre.B, autoAdvanceToMilling: true })
  })

  it('cancelling after milling started asks for a charge, which can be invoiced', async () => {
    const id = await designed()
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', true))
    await ok(step('centreA', id, 'milling_in_progress'))
    expect((await put('admin', id, { status: 'cancelled' })).body).toMatchObject({ code: 'charge_required' })
    expect((await put('admin', id, { status: 'cancelled', chargePercent: 120 })).status).toBe(400)
    const bill = () => call('admin', invoiceRoute.POST, 'POST', {}, { clientId: u.lab, startDate: '2026-01-01', endDate: '2026-12-31', caseIds: [id] })
    expect((await bill()).status).toBe(400) // not delivered
    h.notes = []
    await ok(put('admin', id, { status: 'cancelled', chargePercent: 50 }))
    await flush()
    expect(told('centreA')).toEqual([expect.stringMatching(/cancelled/)])
    const [full] = await db.execute<{ price: string }>(sql`SELECT default_price AS price FROM service_catalog WHERE category = 'Crown & Bridge' AND sub_category = 'Crown' AND service_type = 'design_milling'`)
    const invoice = await ok(bill())
    expect(invoice.items[0].description).toMatch(/cancelled, 50% of the price/)
    expect(Number(invoice.subtotal)).toBe(Number(full.price)) // half of two teeth
    const listed = await ok(call('admin', billingRoute.GET, 'GET', { clientId: u.lab }))
    expect(listed.cases.find((c: { id: string }) => c.id === id)).toMatchObject({ billable: true, price: Number(full.price) })
  })

  it('remakes a delivered case for free with its approved design', async () => {
    const id = await designed()
    await db.insert(caseFiles).values({ caseId: id, uploadedBy: u.lab, fileName: 'scan.stl', fileUrl: proxyUrlForKey(`WF Lab ${tag}/scan.stl`) })
    await db.insert(caseFiles).values({ caseId: id, uploadedBy: u.centreA, fileName: 'photo.jpg', fileUrl: proxyUrlForKey(`WF Lab ${tag}/photo.jpg`) })
    const remake = (as: string, body: unknown) => call(as, remakeRoute.POST, 'POST', { id }, body)
    expect((await remake('admin', { reason: 'Broken', charge: false, startAt: 'milling' })).status).toBe(400)
    await ok(giveMilling('qc', id, 'A'))
    await ok(respond('centreA', id, 'milling', true))
    await milledUpTo(id, 'delivered')
    expect((await ok(call('lab', filesRoute.GET, 'GET', { id }))).map((f: { fileName: string }) => f.fileName)).toEqual(['scan.stl'])
    expect((await remake('qc', { reason: 'Broken', charge: false, startAt: 'milling' })).status).toBe(403)
    const made = await ok(remake('admin', { reason: 'Broken', charge: false, startAt: 'milling' }))
    expect(made).toMatchObject({ remakeOfId: id, status: 'internal_qc', chargePercent: 0, outputFile: OUTPUT })
    const copied = await db.select().from(caseFiles).where(eq(caseFiles.caseId, made.id))
    expect(copied.map((f) => f.fileName)).toEqual(['scan.stl'])
    await ok(giveMilling('qc', made.id, 'B')) // no second QC needed
    await ok(respond('centreB', made.id, 'milling', true))
    await milledUpTo(made.id, 'delivered', 'centreB')
    const invoice = await ok(call('admin', invoiceRoute.POST, 'POST', {}, { clientId: u.lab, startDate: '2026-01-01', endDate: '2026-12-31', caseIds: [id, made.id] }))
    expect(invoice.items.map((i: { description: string; totalPrice: number }) => [/free remake/.test(i.description), i.totalPrice > 0]).sort()).toEqual([[false, true], [true, false]])
  })

  it('shows a centre only its own cases, without the lab, and only what was shared', async () => {
    const id = await designed()
    const refs = await db.insert(caseReferenceFiles).values(['one', 'two'].map((n) => ({ caseId: id, uploadedBy: u.lab, fileName: `${n}-${tag}.png`, fileUrl: proxyUrlForKey(`WF Lab ${tag}/${n}-${tag}.png`) }))).returning()
    await ok(giveMilling('qc', id, 'A', { shareNotes: false, shareReferenceFileIds: [refs[0].id, crypto.randomUUID()] }))
    for (const [handler] of [[caseRoute.GET], [filesRoute.GET], [previewRoute.GET], [referenceRoute.GET]]) {
      expect((await call('centreA', handler, 'GET', { id })).status).toBe(404)
      expect((await call('centreB', handler, 'GET', { id })).status).toBe(404)
    }
    const seen = await ok(call('centreA', centreCase.GET, 'GET', { id }))
    expect(seen).toMatchObject({ labNotes: null, needsMillingAnswer: true })
    expect(seen.sharedImages.map((i: { id: string }) => i.id)).toEqual([refs[0].id])
    expect(JSON.stringify({ ...seen, shipToName: '', sharedImages: [], outputFile: '', designFileUrl: '' })).not.toMatch(/WF Lab|secret/)
    expect(await millingCanUseKey(centre.A, `WF Lab ${tag}/one-${tag}.png`)).toBe(true)
    expect(await millingCanUseKey(centre.A, `WF Lab ${tag}/two-${tag}.png`)).toBe(false)
    expect(await millingCanUseKey(centre.B, `WF Lab ${tag}/one-${tag}.png`)).toBe(false)
    const list = await ok(call('lab', casesRoute.GET, 'GET', {}, undefined, '?limit=100'))
    expect(list.find((c: { id: string }) => c.id === id)).toMatchObject({ outputFile: null })
  })

  it('alerts Admin and QC once when a centre has not answered in 24 hours', async () => {
    const id = await designed()
    await ok(giveMilling('qc', id, 'A'))
    h.notes = []
    await runCentreReminders()
    expect(told('admin')).toHaveLength(0)
    await db.update(m.millingCaseAssignments).set({ productionAssignedAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(m.millingCaseAssignments.caseId, id))
    expect(await runCentreReminders()).toBe(1)
    expect(await runCentreReminders()).toBe(0)
    expect(told('admin')).toHaveLength(1)
    expect(told('qc')).toHaveLength(1)
    expect((await row(id)).status).toBe('ready_for_milling')
  })

  it('totals what a centre charges per month', async () => {
    const { monthlyCosts } = await ok(call('admin', centreRoute.GET, 'GET', { id: centre.B }))
    expect(monthlyCosts.length).toBeGreaterThan(0)
    expect(monthlyCosts[0].total).toBeCloseTo(monthlyCosts[0].designCost + monthlyCosts[0].millingCost, 2)
    expect(monthlyCosts[0].millingCost).toBeGreaterThanOrEqual(60)
  })
})
