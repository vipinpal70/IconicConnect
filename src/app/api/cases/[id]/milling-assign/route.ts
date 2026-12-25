import { NextRequest, NextResponse } from 'next/server'
import { eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { millingCaseAssignments, millingCenters } from '@/src/db/schema/milling'
import { requireStaffRole } from '@/src/lib/milling/admin-guard'
import { routeCase } from '@/src/lib/milling/routing-engine'
import { getEligibleCenters } from '@/src/lib/milling/eligibility'
import { assignProductionCentre, assignmentErrorResponse, isQcComplete } from '@/src/lib/milling/assignment'
import { readSharing, sharingOptions } from '@/src/lib/milling/sharing'
import { checkMillingAssignment } from '@/src/lib/case-rules'
import { resolveCaseSubCategory } from '@/src/lib/pricing'
import { logActivity } from '@/src/lib/activity-log'
import { invalidateCasesCache } from '@/src/lib/redis-cache'

// Admin can assign from anywhere; qc/designer can assign directly from the
// case list once Internal QC is complete — they already own every other
// step of getting a case to this point.
const ASSIGN_ROLES = ['admin', 'qc', 'designer']

async function getMillableCase(id: string) {
  const [caseRecord] = await db.select().from(cases).where(eq(cases.id, id)).limit(1)
  if (!caseRecord || (caseRecord.serviceType !== 'design_milling' && caseRecord.serviceType !== 'milling_only')) return null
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
    const caseRecord = await getMillableCase(id)
    if (!caseRecord) {
      return NextResponse.json({ error: 'Design + Milling or Milling Only case not found' }, { status: 404 })
    }

    const [assignment] = await db
      .select({
        id: millingCaseAssignments.id,
        designCenterId: millingCaseAssignments.designCenterId,
        productionCenterId: millingCaseAssignments.productionCenterId,
        productionCenterName: millingCenters.name,
        millingStatus: millingCaseAssignments.millingStatus,
        carrier: millingCaseAssignments.carrier,
        trackingNumber: millingCaseAssignments.trackingNumber,
        shipmentEta: millingCaseAssignments.shipmentEta,
        notes: millingCaseAssignments.notes,
        autoAdvanceToMilling: millingCaseAssignments.autoAdvanceToMilling,
        productionAssignedAt: millingCaseAssignments.productionAssignedAt,
        productionAcceptedAt: millingCaseAssignments.productionAcceptedAt,
        productionCost: millingCaseAssignments.productionCost,
        sharedNotes: millingCaseAssignments.sharedNotes,
        sharedReferenceFileIds: millingCaseAssignments.sharedReferenceFileIds,
      })
      .from(millingCaseAssignments)
      .leftJoin(millingCenters, eq(millingCenters.id, millingCaseAssignments.productionCenterId))
      .where(eq(millingCaseAssignments.caseId, id))
      .limit(1)

    const [client] = await db.select().from(profiles).where(eq(profiles.id, caseRecord.clientId)).limit(1)
    const subCategory = caseRecord.category ? resolveCaseSubCategory(caseRecord.category, caseRecord.subTypeData) : null

    const [recommendation, eligibleCenters, sharing] = await Promise.all([
      routeCase({
        category: caseRecord.category ?? undefined,
        subCategory: subCategory ?? undefined,
        clientId: caseRecord.clientId,
        state: client?.state ?? undefined,
        country: client?.country ?? undefined,
      }),
      getEligibleCenters({
        category: caseRecord.category ?? '',
        subTypeData: caseRecord.subTypeData,
        serviceType: caseRecord.serviceType,
        leg: 'milling',
        designCenterId: assignment?.designCenterId,
      }),
      sharingOptions(caseRecord),
    ])
    // Without a millingStatus the case isn't in production: only its design is with a centre, or the centre
    // that designs it was also chosen to mill it later.
    const inProduction = Boolean(assignment?.millingStatus)

    return NextResponse.json({
      data: {
        assignment: inProduction ? assignment : null,
        recommendation: inProduction ? null : recommendation,
        eligibleCenters,
        // What stops this person from assigning now (a reason for a move is asked in the dialog)
        blocked: checkMillingAssignment(
          { serviceType: caseRecord.serviceType, status: caseRecord.status, qcComplete: isQcComplete(caseRecord.approvalChecklist) },
          auth.profile.role,
          'given later',
        ),
        reasonRequired: ['milling_in_progress', 'milling_qc'].includes(caseRecord.status),
        sharing: { ...sharing, notes: assignment?.sharedNotes ?? false, fileIds: assignment?.sharedReferenceFileIds ?? [] },
      },
    })
  } catch (error) {
    console.error('[cases/[id]/milling-assign GET]', error)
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
    const caseRecord = await getMillableCase(id)
    if (!caseRecord) {
      return NextResponse.json({ error: 'Design + Milling or Milling Only case not found' }, { status: 404 })
    }

    const body = await req.json()
    const { millingCenterId, notes, reason, overrideCapacity } = body

    if (!millingCenterId || typeof millingCenterId !== 'string') {
      return NextResponse.json({ error: 'millingCenterId is required' }, { status: 400 })
    }

    const [center] = await db.select().from(millingCenters).where(eq(millingCenters.id, millingCenterId)).limit(1)
    if (!center || !center.active) {
      return NextResponse.json({ error: 'Milling centre not found or inactive' }, { status: 404 })
    }

    const [existing] = await db
      .select({ designCenterId: millingCaseAssignments.designCenterId })
      .from(millingCaseAssignments)
      .where(eq(millingCaseAssignments.caseId, id))
      .limit(1)
    const eligibleCenters = await getEligibleCenters({
      category: caseRecord.category ?? '',
      subTypeData: caseRecord.subTypeData,
      serviceType: caseRecord.serviceType,
      leg: 'milling',
      designCenterId: existing?.designCenterId,
    })
    const chosen = eligibleCenters.find((c) => c.id === millingCenterId)
    if (!chosen) {
      return NextResponse.json(
        { error: 'This centre has not enabled or priced this restoration for this part of the work' },
        { status: 400 }
      )
    }

    const { previousCenterId, overCapacity } = await assignProductionCentre({
      caseId: id,
      centerId: millingCenterId,
      actor: auth.profile,
      notes: typeof notes === 'string' && notes.trim() ? notes.trim() : null,
      reason: typeof reason === 'string' ? reason.slice(0, 1000) : '',
      overrideCapacity: overrideCapacity === true,
      cost: chosen.cost,
      costIncludesDesign: chosen.pricedAs === 'design_milling' && existing?.designCenterId === millingCenterId,
      ...(await readSharing(id, body)),
    })

    await invalidateCasesCache(caseRecord.clientId, id).catch(() => {})

    await logActivity({
      actor: auth.profile,
      action: 'case.milling_assigned',
      caseId: id,
      details: {
        millingCenterId,
        millingCenterName: center.name,
        previousCenterId,
        reason: typeof reason === 'string' && reason.trim() ? reason.trim() : null,
        // Recorded when the person went ahead although the centre was full this month
        overCapacity,
      },
    }).catch((err) => console.error('[case.milling_assigned logActivity]', err))

    const [assignment] = await db
      .select()
      .from(millingCaseAssignments)
      .where(eq(millingCaseAssignments.caseId, id))
      .limit(1)

    return NextResponse.json({ data: assignment })
  } catch (error) {
    const known = assignmentErrorResponse(error)
    if (known) return known
    console.error('[cases/[id]/milling-assign POST]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
