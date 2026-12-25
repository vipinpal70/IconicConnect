import { NextRequest, NextResponse } from 'next/server'
import { requireMillingUser } from '@/src/lib/milling/portal-guard'
import { assignmentErrorResponse, respondToAssignment } from '@/src/lib/milling/assignment'
import { logActivity } from '@/src/lib/activity-log'
import { invalidateCasesCache } from '@/src/lib/redis-cache'

/** A centre accepts or refuses a design or milling job: { leg, accept, reason? }. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMillingUser(['milling_admin', 'milling_production'])
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const body = await req.json().catch(() => ({}))
    if ((body.leg !== 'design' && body.leg !== 'milling') || typeof body.accept !== 'boolean') {
      return NextResponse.json({ error: 'leg (design or milling) and accept (true or false) are required' }, { status: 400 })
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : ''
    const { clientId } = await respondToAssignment({
      caseId: id,
      centerId: auth.millingCenterId,
      leg: body.leg,
      accept: body.accept,
      reason,
      actorId: auth.profile.id,
    })

    await invalidateCasesCache(clientId, id).catch(() => {})
    await logActivity({
      actor: auth.profile,
      action: body.accept ? 'case.centre_accepted' : 'case.centre_refused',
      caseId: id,
      details: { leg: body.leg, reason: reason || null, millingCenterId: auth.millingCenterId },
    })
    return NextResponse.json({ data: { accepted: body.accept } })
  } catch (error) {
    const known = assignmentErrorResponse(error)
    if (known) return known
    console.error('[milling/cases/[id]/respond POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
