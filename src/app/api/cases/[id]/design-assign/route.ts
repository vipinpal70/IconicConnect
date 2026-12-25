import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { millingCaseAssignments, millingCenters } from '@/src/db/schema/milling'
import { requireStaffRole } from '@/src/lib/milling/admin-guard'
import { getEligibleCenters } from '@/src/lib/milling/eligibility'
import { assignDesignCentre, assignmentErrorResponse, withdrawDesignCentreToInternal } from '@/src/lib/milling/assignment'
import { readSharing, sharingOptions } from '@/src/lib/milling/sharing'
import { logActivity } from '@/src/lib/activity-log'
import { invalidateCasesCache, deleteCachedData } from '@/src/lib/redis-cache'

// Only admin/qc may hand a case to a design partner — case-flow-update-plan.md
// §6.1. Unlike production assignment, a designer cannot self-serve this
// (there's no partner-centre equivalent of designer self-allocation).
const ASSIGN_ROLES = ['admin', 'qc']

async function getDesignableCase(id: string) {
  const [caseRecord] = await db.select().from(cases).where(eq(cases.id, id)).limit(1)
  if (!caseRecord || (caseRecord.serviceType !== 'design_only' && caseRecord.serviceType !== 'design_milling')) return null
  return caseRecord
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaffRole(ASSIGN_ROLES)
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const caseRecord = await getDesignableCase(id)
    if (!caseRecord) {
      return NextResponse.json({ error: 'Design Only or Design + Milling case not found' }, { status: 404 })
    }

    const [assignment] = await db
      .select({
        designCenterId: millingCaseAssignments.designCenterId,
        designCenterName: millingCenters.name,
        autoAdvanceToMilling: millingCaseAssignments.autoAdvanceToMilling,
        designAssignedAt: millingCaseAssignments.designAssignedAt,
        designAcceptedAt: millingCaseAssignments.designAcceptedAt,
        sharedNotes: millingCaseAssignments.sharedNotes,
        sharedReferenceFileIds: millingCaseAssignments.sharedReferenceFileIds,
      })
      .from(millingCaseAssignments)
      .leftJoin(millingCenters, eq(millingCenters.id, millingCaseAssignments.designCenterId))
      .where(eq(millingCaseAssignments.caseId, id))
      .limit(1)

    const forCase = { category: caseRecord.category, subTypeData: caseRecord.subTypeData, serviceType: caseRecord.serviceType }
    const [designers, millers, sharing] = await Promise.all([
      getEligibleCenters({ ...forCase, leg: 'design' }),
      caseRecord.serviceType === 'design_milling' ? getEligibleCenters({ ...forCase, leg: 'milling' }) : [],
      sharingOptions(caseRecord),
    ])
    const eligibleCenters = designers.map((c) => ({ ...c, canMill: millers.some((m) => m.id === c.id) }))

    return NextResponse.json({
      data: {
        assignment: assignment?.designCenterId ? assignment : null,
        eligibleCenters,
        canAutoAdvance: caseRecord.serviceType === 'design_milling',
        sharing: { ...sharing, notes: assignment?.sharedNotes ?? false, fileIds: assignment?.sharedReferenceFileIds ?? [] },
      },
    })
  } catch (error) {
    console.error('[cases/[id]/design-assign GET]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaffRole(ASSIGN_ROLES)
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const caseRecord = await getDesignableCase(id)
    if (!caseRecord) {
      return NextResponse.json({ error: 'Design Only or Design + Milling case not found' }, { status: 404 })
    }

    const body = await req.json()
    const { centerId, qcId, autoAdvanceToMilling, notes } = body

    if (!centerId || typeof centerId !== 'string') {
      return NextResponse.json({ error: 'centerId is required' }, { status: 400 })
    }
    if (!qcId || typeof qcId !== 'string') {
      return NextResponse.json({ error: 'A QC lead must be assigned in the same action — a design partner has no way to pick one itself' }, { status: 400 })
    }
    if (autoAdvanceToMilling && caseRecord.serviceType !== 'design_milling') {
      return NextResponse.json({ error: 'Auto-advance to milling only applies to Design + Milling cases' }, { status: 400 })
    }

    const [center] = await db.select().from(millingCenters).where(eq(millingCenters.id, centerId)).limit(1)
    if (!center || !center.active) {
      return NextResponse.json({ error: 'Milling centre not found or inactive' }, { status: 404 })
    }

    const forCase = { category: caseRecord.category, subTypeData: caseRecord.subTypeData, serviceType: caseRecord.serviceType }
    const [design, milling] = await Promise.all([
      getEligibleCenters({ ...forCase, leg: 'design' }).then((all) => all.find((c) => c.id === centerId)),
      autoAdvanceToMilling
        ? getEligibleCenters({ ...forCase, leg: 'milling', designCenterId: centerId }).then((all) => all.find((c) => c.id === centerId))
        : undefined,
    ])
    if (!design || (autoAdvanceToMilling && !milling)) {
      return NextResponse.json(
        { error: `This centre has not enabled or priced this restoration for ${design ? 'milling' : 'design'}` },
        { status: 400 }
      )
    }

    const [qc] = await db.select().from(profiles).where(eq(profiles.id, qcId)).limit(1)
    if (!qc || qc.role !== 'qc') {
      return NextResponse.json({ error: 'qcId must be an active QC lead' }, { status: 400 })
    }

    await assignDesignCentre({
      caseId: id,
      centerId,
      qcId,
      autoAdvanceToMilling: Boolean(autoAdvanceToMilling),
      actorId: auth.profile.id,
      notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
      designCost: design.cost,
      // One price for both parts: what the design doesn't already cover
      productionCost: milling
        ? milling.pricedAs === 'design_milling' ? Math.max(milling.cost - design.cost, 0) : milling.cost
        : null,
      ...(await readSharing(id, body)),
    })

    await invalidateCasesCache(caseRecord.clientId, id).catch(() => {})
    await deleteCachedData(`case:detail:${id}`).catch(() => {})

    await logActivity({
      actor: auth.profile,
      action: 'case.design_partner_assigned',
      caseId: id,
      details: {
        millingCenterId: centerId,
        millingCenterName: center.name,
        qcId,
        autoAdvanceToMilling: Boolean(autoAdvanceToMilling),
      },
    }).catch((err) => console.error('[case.design_partner_assigned logActivity]', err))

    const [updatedCase] = await db.select().from(cases).where(eq(cases.id, id)).limit(1)
    return NextResponse.json({ data: updatedCase })
  } catch (error) {
    const known = assignmentErrorResponse(error)
    if (known) return known
    console.error('[cases/[id]/design-assign POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaffRole(ASSIGN_ROLES)
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const caseRecord = await getDesignableCase(id)
    if (!caseRecord) {
      return NextResponse.json({ error: 'Design Only or Design + Milling case not found' }, { status: 404 })
    }

    const body = await req.json().catch(() => ({}))
    const { designerId, status: nextStatus } = body
    if (!designerId || typeof designerId !== 'string') {
      return NextResponse.json({ error: 'designerId is required to reassign the case internally' }, { status: 400 })
    }

    // Optional — only sent when switching a rejected/feedback case straight
    // to an internal designer, so the lifecycle resumes at the same point
    // the plain internal re-allocation path already resumes it at.
    let status: 'allocated_to_designer' | 'in_progress' | undefined
    if (nextStatus !== undefined) {
      if (nextStatus === 'allocated_to_designer' && caseRecord.status === 'client_reject') {
        status = 'allocated_to_designer'
      } else if (nextStatus === 'in_progress' && caseRecord.status === 'client_feedback') {
        status = 'in_progress'
      } else {
        return NextResponse.json({ error: 'Invalid status transition for this withdrawal' }, { status: 400 })
      }
    }

    await withdrawDesignCentreToInternal({ caseId: id, designerId, actorId: auth.profile.id, status })

    await invalidateCasesCache(caseRecord.clientId, id).catch(() => {})
    await deleteCachedData(`case:detail:${id}`).catch(() => {})

    await logActivity({
      actor: auth.profile,
      action: 'case.design_partner_withdrawn',
      caseId: id,
      details: { designerId },
    }).catch((err) => console.error('[case.design_partner_withdrawn logActivity]', err))

    const [updatedCase] = await db.select().from(cases).where(eq(cases.id, id)).limit(1)
    return NextResponse.json({ data: updatedCase })
  } catch (error) {
    const known = assignmentErrorResponse(error)
    if (known) return known
    console.error('[cases/[id]/design-assign DELETE]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
