import { describe, expect, it, vi } from 'vitest'

// loadRetentionKeys runs 11 selects in a fixed order; each call answers with the next prepared row set
const { answers } = vi.hoisted(() => ({ answers: [] as unknown[][] }))
vi.mock('@/src/db', () => ({ db: {} }))
vi.mock('../../db', () => {
  let call = 0
  const result = () => {
    const rows = answers[call++] ?? []
    const p = Promise.resolve(rows)
    return Object.assign(p, { where: () => Promise.resolve(rows) })
  }
  return { db: { select: () => ({ from: result }), __reset: () => { call = 0 } } }
})
vi.mock('../r2', () => ({ r2: { send: vi.fn() }, R2_BUCKET: 'test' }))

import { loadRetentionKeys, selectExpired, type RetentionKeys } from '../queue/r2-retention-task'

const url = (key: string) => {
  const i = key.indexOf('/')
  return `/api/cases/files?labName=${encodeURIComponent(key.slice(0, i))}&fileName=${encodeURIComponent(key.slice(i + 1))}`
}
const old = new Date('2026-01-01T00:00:00Z')
const fresh = new Date('2026-12-01T00:00:00Z')
const cutoff = new Date('2026-09-01T00:00:00Z')

describe('R2 retention: only case and support files', () => {
  it('collects every file related to a case (records, case JSON, annotations) and support attachments, and what else must be kept', async () => {
    answers.splice(0, answers.length,
      [{ url: url('Lab/uploads/1/scan.stl') }], // case_files
      [{ url: url('Lab/case-previews/c/1/p.html') }], // case_preview_files
      [{ url: url('Lab/uploads/2/ref.png') }], // case_reference_files
      [{ url: url('Lab/hold-images/c/h.png') }], // case_hold_files
      [{
        output: url('Lab/case-outputs/c/1/out.zip'),
        preview: null,
        teeth: url('Lab/uploads/3/teeth.stl'),
        subTypeData: { extra: [url('Lab/uploads/6/sub.png')] },
        timeline: [{ event: 'x', file: url('Lab/uploads/7/timeline.pdf') }],
      }], // cases
      [{ url: url('Lab/uploads/4/chat.pdf') }], // chat_messages
      [{ key: 'support/acc/t/u/video.mp4' }, { key: 'not-support/odd.bin' }], // sup_attachments
      [{ key: 'milling-center-docs/c1/contract.pdf' }], // milling contracts
      [{ payload: { images: [url('Lab/uploads/5/form.png'), url('Lab/uploads/1/scan.stl')] } }], // preference forms
      [{ data: { shapes: [{ image: url('Lab/uploads/8/annot.png') }] } }], // annotation_documents
      [{ data: { note: url('Lab/uploads/9/annot-v1.png') } }], // annotation_versions
    )
    const keys = await loadRetentionKeys()
    expect([...keys.eligible].sort()).toEqual([
      'Lab/case-outputs/c/1/out.zip',
      'Lab/case-previews/c/1/p.html',
      'Lab/hold-images/c/h.png',
      'Lab/uploads/1/scan.stl',
      'Lab/uploads/2/ref.png',
      'Lab/uploads/3/teeth.stl',
      'Lab/uploads/4/chat.pdf',
      'Lab/uploads/6/sub.png',
      'Lab/uploads/7/timeline.pdf',
      'Lab/uploads/8/annot.png',
      'Lab/uploads/9/annot-v1.png',
      'support/acc/t/u/video.mp4',
    ])
    expect(keys.keep.has('milling-center-docs/c1/contract.pdf')).toBe(true)
    expect(keys.keep.has('Lab/uploads/5/form.png')).toBe(true)
    expect(keys.keep.has('Lab/uploads/1/scan.stl')).toBe(true)
  })

  it('deletes only old case/support files that nothing else uses', () => {
    const keys: RetentionKeys = {
      eligible: new Set(['Lab/uploads/1/scan.stl', 'Lab/uploads/2/new.stl', 'support/a/t/u/v.mp4', 'Lab/uploads/9/shared.png', 'Lab/uploads/8/nodate.stl']),
      keep: new Set(['Lab/uploads/9/shared.png', 'milling-center-docs/c/contract.pdf']),
    }
    const result = selectExpired(
      [
        { key: 'Lab/uploads/1/scan.stl', lastModified: old }, // old case file → delete
        { key: 'support/a/t/u/v.mp4', lastModified: old }, // old support file → delete
        { key: 'Lab/uploads/2/new.stl', lastModified: fresh }, // too new
        { key: 'Lab/uploads/9/shared.png', lastModified: old }, // also a preference-form image
        { key: 'Lab/uploads/8/nodate.stl' }, // no timestamp
        { key: 'milling-center-docs/c/contract.pdf', lastModified: old }, // contract
        { key: 'Lab/uploads/7/form-only.png', lastModified: old }, // preference form only
        { key: 'bulk-staging/x/y.stl', lastModified: old }, // staged upload
        { key: 'Lab/uploads/6/orphan.stl', lastModified: old }, // no record at all
      ],
      keys,
      cutoff,
    )
    expect(result.toDelete).toEqual(['Lab/uploads/1/scan.stl', 'support/a/t/u/v.mp4'])
    expect(result).toMatchObject({ recent: 1, noDate: 1, sharedKept: 1, notCaseOrSupport: 4 })
  })
})
