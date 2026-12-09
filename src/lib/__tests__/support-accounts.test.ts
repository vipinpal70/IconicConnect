import { describe, expect, it, vi } from 'vitest'

// accounts.ts queries through the db only in customerRecipients/accountsOf; the pure rules need none
vi.mock('@/src/db', () => ({ db: {} }))

import { isAccountOwner, supportAccountOf } from '@/src/lib/support/accounts'
import { canCreateTicketFor, canUseSupport, canViewTicket, type SupportActor } from '@/src/lib/support/policy'
import { supportPath } from '@/src/lib/support/constants'
import { channelsFor } from '@/src/lib/live/channels'

const LAB = '11111111-1111-4111-8111-111111111111'
const CENTRE = '22222222-2222-4222-8222-222222222222'
const OTHER_CENTRE = '33333333-3333-4333-8333-333333333333'
const person = (role: string, over: { createdBy?: string | null; millingCenterId?: string | null } = {}) => ({
  id: '44444444-4444-4444-8444-444444444444',
  role: role as never,
  createdBy: over.createdBy ?? null,
  millingCenterId: over.millingCenterId ?? null,
})

describe('support accounts (phase 2: labs and milling centres)', () => {
  it('puts each person in the right account', () => {
    expect(supportAccountOf({ ...person('client'), id: LAB })).toBe(LAB)
    expect(supportAccountOf(person('subuser', { createdBy: LAB }))).toBe(LAB)
    for (const role of ['milling_admin', 'milling_production', 'milling_support']) {
      expect(supportAccountOf(person(role, { millingCenterId: CENTRE }))).toBe(CENTRE)
    }
    // A milling user without a centre has no support access; staff have no account
    expect(supportAccountOf(person('milling_support'))).toBeNull()
    for (const role of ['admin', 'qc', 'account_manager', 'consultant', 'designer']) expect(supportAccountOf(person(role))).toBeNull()
  })

  it('treats the lab owner and a centre\'s milling admins as account owners', () => {
    expect(isAccountOwner({ ...person('client'), id: LAB }, LAB)).toBe(true)
    expect(isAccountOwner(person('subuser', { createdBy: LAB }), LAB)).toBe(false)
    expect(isAccountOwner(person('milling_admin', { millingCenterId: CENTRE }), CENTRE)).toBe(true)
    expect(isAccountOwner(person('milling_admin', { millingCenterId: OTHER_CENTRE }), CENTRE)).toBe(false)
    expect(isAccountOwner(person('milling_production', { millingCenterId: CENTRE }), CENTRE)).toBe(false)
  })

  it('keeps milling centres to their own conversations', () => {
    const millingUser: SupportActor = { id: 'm', role: 'milling_production', clientId: CENTRE }
    const orphanMilling: SupportActor = { id: 'o', role: 'milling_support', clientId: null }
    const consultant: SupportActor = { id: 'c', role: 'consultant', clientId: null }
    expect(canUseSupport(millingUser)).toBe(true)
    expect(canUseSupport(orphanMilling)).toBe(false)
    expect(canViewTicket(millingUser, { clientId: CENTRE })).toBe(true)
    expect(canViewTicket(millingUser, { clientId: OTHER_CENTRE })).toBe(false)
    expect(canViewTicket(millingUser, { clientId: LAB })).toBe(false)
    expect(canCreateTicketFor(millingUser, LAB)).toBe(false)
    // Consultants work the inbox like account managers
    expect(canUseSupport(consultant)).toBe(true)
    expect(canViewTicket(consultant, { clientId: CENTRE })).toBe(true)
  })

  it('links each portal to its own support page', () => {
    expect(supportPath('admin')).toBe('/admin/support')
    expect(supportPath('client')).toBe('/client/support')
    expect(supportPath('subuser')).toBe('/client/support')
    expect(supportPath('milling_admin')).toBe('/milling/support')
    expect(supportPath('consultant')).toBe('/support')
  })
})

describe('live channels for support', () => {
  const support = (role: string, clientId: string | null, supportAccountId: string | null) =>
    channelsFor({ userId: 'u', role, clientId, supportAccountId }).filter((c) => c.area === 'support').map((c) => c.channel)

  it('gives customers their account\'s channel and agents the inbox', () => {
    expect(support('client', LAB, LAB)).toEqual([`sup:lab:${LAB}`])
    expect(support('milling_admin', null, CENTRE)).toEqual([`sup:lab:${CENTRE}`])
    expect(support('consultant', null, null)).toEqual(['sup:agents'])
    expect(support('qc', null, null)).toEqual(['sup:agents'])
  })

  it('gives designers and centre-less milling users nothing from support', () => {
    expect(support('designer', null, null)).toEqual([])
    expect(support('milling_support', null, null)).toEqual([])
  })

  it('never gives milling users lab or staff channels', () => {
    const areas = channelsFor({ userId: 'u', role: 'milling_admin', clientId: null, supportAccountId: CENTRE }).map((c) => c.area)
    expect(areas).toEqual(['user', 'support'])
  })
})
