import { describe, expect, it, vi } from 'vitest'

vi.mock('@/src/db', () => ({ db: {} }))

const { getClientTimelineOverride } = await import('@/src/lib/activity-log')

// The client dashboard's Activity Timeline reads activity_logs directly and uses this rule to decide what a
// lab may see (activity_logs has no visibility column on this branch).
describe('getClientTimelineOverride', () => {
  it('hides staff downloads of the lab files', () => {
    expect(getClientTimelineOverride('case.bulk_download_completed', { scope: 'staff_all' })?.clientHidden).toBe(true)
    expect(getClientTimelineOverride('case.bulk_download_completed', null)?.clientHidden).toBe(true)
  })

  it('keeps the lab’s own output downloads', () => {
    expect(getClientTimelineOverride('case.bulk_download_completed', { scope: 'client_output' })).toBeNull()
  })

  it('hides internal milling steps and rewords the ones labs may see', () => {
    expect(getClientTimelineOverride('case.milling_shipment_recorded', null)?.clientHidden).toBe(true)
    expect(getClientTimelineOverride('case.milling_file_uploaded', null)?.clientHidden).toBe(true)
    expect(getClientTimelineOverride('case.milling_status_updated', { status: 'milling_qc' })?.clientHidden).toBe(true)
    expect(getClientTimelineOverride('case.milling_status_updated', { status: 'dispatched' })).toEqual({ clientLabel: 'Shipped by Iconic' })
    expect(getClientTimelineOverride('case.milling_assigned', { centre: 'X' })).toEqual({ clientLabel: 'Sent to production' })
  })

  it('leaves ordinary case events alone', () => {
    expect(getClientTimelineOverride('case.created', null)).toBeNull()
    expect(getClientTimelineOverride('case.updated', { status: 'internal_qc' })).toBeNull()
  })
})
