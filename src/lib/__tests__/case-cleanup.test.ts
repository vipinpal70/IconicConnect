import { describe, expect, it, vi } from 'vitest'

const { returning, notificationsChanged } = vi.hoisted(() => ({
  returning: vi.fn(async () => [{ userId: 'u1' }, { userId: 'u2' }]),
  notificationsChanged: vi.fn<(ids: string[]) => Promise<void>>(async () => {}),
}))
vi.mock('@/src/db', () => ({ db: { delete: () => ({ where: () => ({ returning }) }) } }))
vi.mock('@/src/lib/queue/client', () => ({ caseCleanupQueue: {}, connection: { status: 'end' }, maintenanceQueue: {} }))
vi.mock('@/src/lib/notifications/changed', () => ({ notificationsChanged }))
vi.mock('@/src/lib/storage-access', () => ({ keyRecords: vi.fn() }))
vi.mock('@/src/lib/r2', () => ({ r2: { send: vi.fn() }, R2_BUCKET: 'test' }))

import { processCaseCleanup, enqueueCaseCleanup } from '../queue/case-cleanup'
import { proxyUrlsIn } from '../queue/r2-cleanup-task'

const job = { caseId: 'c1', caseNumber: 'IC-1', keys: ['Lab/a.stl', 'Lab/shared.stl', 'Lab/uploads/x/b.png'] }

describe('processCaseCleanup', () => {
  it('deletes only the objects no surviving row uses, and refreshes the bell of affected users', async () => {
    const deleteKeys = vi.fn(async (keys: string[]) => keys.length)
    const isKeyInUse = vi.fn(async (key: string) => key === 'Lab/shared.stl')
    const r = await processCaseCleanup(job, { deleteKeys, isKeyInUse })
    expect(deleteKeys).toHaveBeenCalledWith(['Lab/a.stl', 'Lab/uploads/x/b.png'])
    expect(r).toEqual({ notificationsRemoved: 2, objectsRequested: 2, objectsKept: 1 })
    expect(notificationsChanged).toHaveBeenCalledWith(['u1', 'u2'])
  })

  it('throws when R2 deletes fewer objects than asked, so the job is retried', async () => {
    const deleteKeys = vi.fn(async () => 1)
    await expect(processCaseCleanup(job, { deleteKeys, isKeyInUse: async () => false })).rejects.toThrow(/retrying/)
  })

  it('does not call R2 when every object is still in use', async () => {
    const deleteKeys = vi.fn(async () => 0)
    const r = await processCaseCleanup(job, { deleteKeys, isKeyInUse: async () => true })
    expect(deleteKeys).not.toHaveBeenCalled()
    expect(r.objectsKept).toBe(3)
  })
})

describe('enqueueCaseCleanup', () => {
  it('never throws or waits when Redis is down (the orphan sweep is the safety net)', async () => {
    await expect(enqueueCaseCleanup(job)).resolves.toBeUndefined()
  })
})

describe('proxyUrlsIn (orphan sweep, links inside jsonb)', () => {
  it('finds proxy URLs at any depth and ignores everything else', () => {
    const payload = {
      preferredSoftware: { option: 'exocad' },
      uploadedImage1: { fileUrl: '/api/cases/files?labName=Lab&fileName=uploads%2Fu1%2Fsmile.png', fileName: 'smile.png' },
      uploadedImage2: null,
      list: ['https://example.com/x.png', '/api/cases/files?labName=Lab&fileName=old.png'],
      comments: '/api/cases/files is mentioned in text',
    }
    expect(proxyUrlsIn(payload)).toEqual([
      '/api/cases/files?labName=Lab&fileName=uploads%2Fu1%2Fsmile.png',
      '/api/cases/files?labName=Lab&fileName=old.png',
    ])
  })
})
