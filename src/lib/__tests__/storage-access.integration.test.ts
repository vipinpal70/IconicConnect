/**
 * Labs can only use their own files, and never see a staff email. Real Postgres + Redis, through the routes.
 * Off by default:
 *
 *   SUPPORT_DB_TEST=1 DATABASE_URL=postgresql://…localhost… REDIS_URL=redis://localhost:6380 npx vitest run storage-access
 *
 * Creates throwaway users and removes them. Never point this at production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ userId: '' }))
const getUser = async () => ({ data: { user: { id: session.userId } }, error: null })
vi.mock('@/src/lib/auth/server', () => ({
  getCurrentSession: async () => ({ userId: session.userId }),
  createClient: async () => ({ auth: { getUser } }),
}))
vi.mock('@/src/lib/auth/request-user', () => ({ getRequestUser: async () => ({ id: session.userId }) }))
// No storage calls: .html files are answered with a signed link, which is all these tests need
const r2Send = vi.hoisted(() => vi.fn(async () => ({ UploadId: 'upload-1' })))
vi.mock('@/src/lib/r2', () => ({ r2: { send: r2Send }, R2_BUCKET: 'test' }))
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: async () => 'https://signed.invalid/file' }))
vi.mock('@/src/lib/queue/chat-jobs', () => ({ announceChatMessage: async () => {} }))

const enabled = process.env.SUPPORT_DB_TEST === '1'

describe.runIf(enabled)('lab file access (database + Redis)', async () => {
  const { NextRequest } = await import('next/server')
  const { db } = await import('@/src/db')
  const { eq, inArray, sql } = await import('drizzle-orm')
  const { users, profiles } = await import('@/src/db/schema/profile')
  const { cases } = await import('@/src/db/schema/case')
  const { files } = await import('@/src/db/schema/files')
  const fileRoute = await import('@/src/app/api/cases/files/route')
  const upload = await import('@/src/app/api/cases/upload/route')
  const chat = await import('@/src/app/api/cases/[id]/chat/route')
  const list = await import('@/src/app/api/cases/route')

  const tag = crypto.randomUUID().slice(0, 8)
  const u: Record<string, string> = {}
  const caseOf: Record<string, string> = {}
  const named = `Victim Lab ${tag}`
  const old = (name: string) => `Client/${tag}-${name}.html`

  async function make(key: string, role: string, extra: { labName?: string | null; fullName?: string | null; clientId?: string } = {}) {
    const id = (u[key] = crypto.randomUUID())
    const staff = !['client', 'subuser'].includes(role)
    await db.insert(users).values({ id, email: `storage-test-${key}-${tag}@example.invalid`, passwordHash: 'x' })
    await db.insert(profiles).values({
      id, userType: staff ? 'admin_portal' : 'lab_portal', role: role as never, status: 'active',
      fullName: extra.fullName === undefined ? `Storage ${key}` : extra.fullName,
      labName: extra.labName ?? null,
      clientId: role === 'client' ? id : extra.clientId ?? null,
      createdBy: extra.clientId ?? null,
    })
  }
  async function makeCase(lab: string, designerId?: string) {
    const [row] = await db.insert(cases).values({
      clientId: u[lab], caseNumber: `ST-${tag}-${lab}`, category: 'Appliances', createdById: u[lab], designerId: designerId ?? null,
    } as never).returning({ id: cases.id })
    caseOf[lab] = row.id
  }
  const record = (lab: string, r2Key: string) =>
    db.insert(files).values({ clientId: u[lab], caseId: caseOf[lab], kind: 'scan', fileName: 'x.html', r2Key, status: 'ready' })

  const link = (key: string) => {
    const i = key.indexOf('/')
    return `/api/cases/files?labName=${encodeURIComponent(key.slice(0, i))}&fileName=${encodeURIComponent(key.slice(i + 1))}`
  }
  async function open(who: string, key: string) {
    session.userId = u[who]
    return (await fileRoute.GET(new NextRequest(`http://localhost${link(key)}`))).status
  }
  async function attach(who: string, lab: string, fileUrl: string) {
    session.userId = u[who]
    const req = new NextRequest('http://localhost/api', { method: 'POST', body: JSON.stringify({ messageText: 'file', fileUrl, fileName: 'x.html' }) })
    return (await chat.POST(req, { params: Promise.resolve({ id: caseOf[lab] }) })).status
  }

  beforeAll(async () => {
    await make('victim', 'client', { labName: named })
    await make('sub', 'subuser', { clientId: u.victim })
    await make('nameless', 'client', { fullName: null })
    await make('other', 'client', { fullName: null })
    await make('slash', 'client', { labName: `${named}/uploads` })
    await make('backup', 'client', { labName: 'db-backups' })
    await make('designer', 'designer', { fullName: null })
    await makeCase('victim', u.designer)
    await makeCase('nameless')
    await makeCase('other')
    await record('victim', `${named}/scan.html`)
    await record('nameless', old('mine'))
    await record('other', old('theirs'))
  })

  afterAll(async () => {
    const ids = Object.values(u)
    if (!ids.length) return
    await db.delete(files).where(inArray(files.clientId, ids))
    await db.delete(cases).where(inArray(cases.clientId, ids))
    await db.execute(sql`delete from activity_logs where user_id in ${ids}`)
    await db.delete(users).where(inArray(users.id, [u.sub]))
    await db.delete(users).where(inArray(users.id, ids))
  })

  it('a lab, its sub-users and staff can open the lab’s files', async () => {
    for (const who of ['victim', 'sub', 'designer']) expect(await open(who, `${named}/scan.html`)).toBe(302)
    expect(await open('victim', `${named}/uploads/${crypto.randomUUID()}/just-uploaded.html`)).toBe(302)
  })

  it('labs without a name open their own older files, not each other’s', async () => {
    expect(await open('nameless', old('mine'))).toBe(302)
    expect(await open('nameless', old('theirs'))).toBe(403)
    expect(await open('other', old('mine'))).toBe(403)
    expect(await open('nameless', old('unknown'))).toBe(403)
  })

  it('changing the contact name to another lab’s name gives no access', async () => {
    await db.update(profiles).set({ fullName: named }).where(eq(profiles.id, u.nameless))
    expect(await open('nameless', `${named}/scan.html`)).toBe(403)
    expect(await open('nameless', old('mine'))).toBe(302)
  })

  it('a lab name that points inside another lab’s folder gives no access', async () => {
    expect(await open('slash', `${named}/uploads/x.html`)).toBe(403)
  })

  it('nobody opens system folders or other folders through "..", staff included', async () => {
    for (const who of ['backup', 'victim', 'designer']) {
      expect(await open(who, 'db-backups/dump.html')).toBe(403)
      expect(await open(who, `${named}/../Client/x.html`)).toBe(403)
    }
  })

  it('labs without a name upload to separate folders', async () => {
    const keyFor = async (who: string) => {
      session.userId = u[who]
      const res = (await upload.POST(new NextRequest('http://localhost/api?action=init&fileName=a.html', { method: 'POST' })))!
      return ((await res.json()) as { key: string }).key
    }
    const [a, b] = [await keyFor('nameless'), await keyFor('other')]
    expect(a.startsWith(`lab-${u.nameless}/`)).toBe(true)
    expect(b.startsWith(`lab-${u.other}/`)).toBe(true)
    expect(await open('nameless', a)).toBe(302)
    expect(await open('other', a)).toBe(403)

    // Nor can one lab continue an upload in the other's folder
    session.userId = u.other
    const body = JSON.stringify({ key: a, uploadId: 'upload-1', totalParts: 1 })
    expect((await upload.POST(new NextRequest('http://localhost/api?action=sign', { method: 'POST', body })))!.status).toBe(403)
  })

  it('chat: labs attach only their own files, and nobody attaches other links', async () => {
    expect(await attach('victim', 'victim', link(`${named}/scan.html`))).toBe(200)
    expect(await attach('sub', 'victim', link(`${named}/scan.html`))).toBe(200)
    expect(await attach('nameless', 'nameless', link(`${named}/scan.html`))).toBe(400)
    expect(await attach('nameless', 'nameless', link(old('theirs')))).toBe(400)
    for (const who of ['victim', 'designer']) {
      for (const bad of ['javascript:alert(1)', `//evil.invalid${link(`${named}/scan.html`)}`, link('db-backups/dump.html')]) {
        expect(await attach(who, 'victim', bad)).toBe(400)
      }
    }
  })

  it('a chat record planted earlier proves nothing and locks nobody out', async () => {
    await db.insert(files).values({ clientId: u.other, kind: 'chat', caseId: caseOf.other, fileName: 'x.html', r2Key: `${named}/scan.html`, status: 'ready' })
    await db.insert(files).values({ clientId: u.other, kind: 'chat', caseId: caseOf.other, fileName: 'x.html', r2Key: old('unregistered'), status: 'ready' })
    expect(await open('other', `${named}/scan.html`)).toBe(403)
    expect(await open('other', old('unregistered'))).toBe(403)
    expect(await open('victim', `${named}/scan.html`)).toBe(302)
  })

  it('a lab’s case list shows "Designer", staff see the email', async () => {
    const designerName = async (who: string) => {
      session.userId = u[who]
      const res = await list.GET(new NextRequest(`http://localhost/api/cases?ids=${caseOf.victim}`))
      const text = await res.text()
      return { name: JSON.parse(text).data[0].designerName as string, leaks: text.includes(`storage-test-designer-${tag}`) }
    }
    expect(await designerName('victim')).toEqual({ name: 'Designer', leaks: false })
    expect(await designerName('sub')).toEqual({ name: 'Designer', leaks: false })
    expect((await designerName('designer')).name).toBe(`storage-test-designer-${tag}@example.invalid`)
  })
})
