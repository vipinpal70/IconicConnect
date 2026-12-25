import { NextResponse } from 'next/server'
import { eq, sql } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases, type Case, type ShipTo } from '@/src/db/schema/case'
import { profiles, type Profile } from '@/src/db/schema/profile'
import {
  millingCaseAssignments,
  millingCenters,
  caseCenterAssignmentHistory,
  type MillingCaseAssignment,
} from '@/src/db/schema/milling'
import { CASE_APPROVAL_CHECKLIST, normalizeCaseApprovalChecklist } from '@/src/lib/case-approval'
import { checkMillingAssignment, hasMillingStarted } from '@/src/lib/case-rules'
import { notifyCentre, notifyIconicTeam } from '@/src/lib/notifications/notification-dispatcher'
import { getCapacity } from './capacity'
import { capacityText, type Capacity } from './capacity-view'

/**
 * The one place that changes who designs and who mills a case (final-plan.md). Every function locks the case
 * row first, so a hold, a cancellation or a second click at the same moment is seen or waits.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Something the person can understand and act on; routes send it as is. */
export class AssignmentError extends Error {
  constructor(message: string, readonly status = 400, readonly extra: { code?: string; capacity?: Capacity } = {}) {
    super(message)
  }
}

export function assignmentErrorResponse(error: unknown): NextResponse | null {
  if (!(error instanceof AssignmentError)) return null
  return NextResponse.json({ error: error.message, ...error.extra }, { status: error.status })
}

/** What Iconic chose to share with the centre. Undefined keeps the earlier choice. */
export type Sharing = { sharedNotes?: boolean; sharedReferenceFileIds?: string[] }

/** Where the finished product goes: the address given for the case, or the one in the lab's profile. */
export function buildShipTo(client: Profile, forCase?: ShipTo | null) {
  const to = forCase ?? client
  const name = forCase?.name || client.labName || client.fullName || null
  const address = [to.address, to.city, to.state, to.postalCode, to.country].filter(Boolean).join(', ')
  return {
    shipToName: name,
    shipToAddress: [address, address && forCase?.phone ? `Tel. ${forCase.phone}` : ''].filter(Boolean).join(' · ') || null,
  }
}

async function recordHistory(tx: Tx, entry: {
  caseId: string
  role: 'design' | 'milling'
  action: (typeof caseCenterAssignmentHistory.$inferInsert)['action']
  centerId: string | null
  previousCenterId: string | null
  actorId: string | null
  reason?: string | null
}) {
  await tx.insert(caseCenterAssignmentHistory).values({
    caseId: entry.caseId,
    role: entry.role,
    action: entry.action,
    millingCenterId: entry.centerId,
    previousCenterId: entry.previousCenterId,
    actorId: entry.actorId,
    reason: entry.reason ?? null,
  })
}

async function lockCase(tx: Tx, caseId: string): Promise<Case> {
  const [row] = await tx.select().from(cases).where(eq(cases.id, caseId)).for('update')
  if (!row) throw new AssignmentError('Case not found', 404)
  return row
}

async function getAssignment(caseId: string, exec: Pick<Tx, 'select'> = db): Promise<MillingCaseAssignment | null> {
  const [row] = await exec.select().from(millingCaseAssignments).where(eq(millingCaseAssignments.caseId, caseId)).limit(1)
  return row ?? null
}

async function saveAssignment(tx: Tx, existing: MillingCaseAssignment | null, values: typeof millingCaseAssignments.$inferInsert) {
  if (existing) await tx.update(millingCaseAssignments).set({ ...values, updatedAt: new Date() }).where(eq(millingCaseAssignments.caseId, values.caseId))
  else await tx.insert(millingCaseAssignments).values(values)
}

/** This month's room at a centre. The centre is locked, so two people can't both take the last place. */
async function capacityInTx(tx: Tx, centerId: string): Promise<Capacity | undefined> {
  await tx.select({ id: millingCenters.id }).from(millingCenters).where(eq(millingCenters.id, centerId)).for('update')
  return (await getCapacity([centerId], tx)).get(centerId)
}

const NO_PRODUCTION = {
  productionCenterId: null,
  millingStatus: null,
  productionAssignedAt: null,
  productionAcceptedAt: null,
  productionAlertedAt: null,
  productionCost: null,
  carrier: null,
  trackingNumber: null,
  shipmentEta: null,
}

export const isQcComplete = (checklist: unknown) =>
  normalizeCaseApprovalChecklist(checklist).length === CASE_APPROVAL_CHECKLIST.length

/**
 * Statuses from which the design may be given to a centre or taken back. 'in_progress' and 'internal_qc' are
 * excluded on purpose: once the design has started, the case goes On Hold first.
 */
export const DESIGN_ASSIGNABLE_STATUSES = [
  'scan_verified',
  'allocated_to_designer',
  'on_hold',
  'client_feedback',
  'client_reject',
]

/**
 * Give the design of a case to a centre. The QC lead is set in the same action, since the centre can't pick one.
 * With `autoAdvanceToMilling` the centre also mills the case as soon as QC approves. A case on hold stays on
 * hold: "Resume Case" is what hands it to the centre (see partnerToResume).
 */
export async function assignDesignCentre(params: {
  caseId: string
  centerId: string
  qcId: string
  autoAdvanceToMilling: boolean
  actorId: string
  notes?: string | null
  designCost?: number | null
  productionCost?: number | null
} & Sharing) {
  const previous = await db.transaction(async (tx) => {
    const current = await lockCase(tx, params.caseId)
    if (!DESIGN_ASSIGNABLE_STATUSES.includes(current.status)) {
      throw new AssignmentError(
        current.status === 'scan_received'
          ? 'Validate the scan before assigning the design'
          : 'The design has already started. Put the case On Hold before giving it to another centre',
      )
    }
    const existing = await getAssignment(params.caseId, tx)
    const previousDesignCenterId = existing?.designCenterId ?? null

    await saveAssignment(tx, existing, {
      caseId: params.caseId,
      scope: params.autoAdvanceToMilling ? 'design_milling' : 'design',
      designCenterId: params.centerId,
      ...NO_PRODUCTION,
      // Committed only: millingStatus stays empty until QC approves and the case enters production
      productionCenterId: params.autoAdvanceToMilling ? params.centerId : null,
      productionCost: params.autoAdvanceToMilling && params.productionCost != null ? String(params.productionCost) : null,
      autoAdvanceToMilling: params.autoAdvanceToMilling,
      notes: params.notes ?? existing?.notes ?? null,
      designAssignedAt: new Date(),
      designAcceptedAt: null,
      designAlertedAt: null,
      designCost: params.designCost != null ? String(params.designCost) : null,
      sharedNotes: params.sharedNotes ?? existing?.sharedNotes ?? false,
      sharedReferenceFileIds: params.sharedReferenceFileIds ?? existing?.sharedReferenceFileIds ?? [],
    })

    await tx
      .update(cases)
      .set({
        // Decided in the write itself, so a hold placed at the same moment is kept too
        status: sql`case when ${cases.status} = 'on_hold' then ${cases.status} else 'allocated_to_designer'::case_status end`,
        designSource: 'partner',
        qcId: params.qcId,
        updatedAt: new Date(),
      })
      .where(eq(cases.id, params.caseId))

    await recordHistory(tx, {
      caseId: params.caseId,
      role: 'design',
      action: previousDesignCenterId ? 'reassigned' : 'assigned',
      centerId: params.centerId,
      previousCenterId: previousDesignCenterId,
      actorId: params.actorId,
    })
    return {
      design: previousDesignCenterId,
      milling: existing?.millingStatus ? existing.productionCenterId : null,
    }
  })

  for (const centerId of new Set([previous.design, previous.milling])) {
    if (centerId && centerId !== params.centerId) await notifyCentre(centerId, params.caseId, 'withdrawn', params.actorId).catch(() => {})
  }
  await notifyCentre(params.centerId, params.caseId, 'design_assigned', params.actorId).catch(() => {})
}

/**
 * The centre a resumed case goes back to for design, or null when design isn't with a partner. Scan Received
 * (the usual resume point) is a dead end for a partner case: the centre can only start from
 * `allocated_to_designer`. A case handed to production after its design is not a design hand-off any more.
 */
export async function partnerToResume(caseId: string): Promise<string | null> {
  const a = await getAssignment(caseId)
  if (!a?.designCenterId) return null
  if (a.productionAssignedAt && !(a.designAssignedAt && a.designAssignedAt > a.productionAssignedAt)) return null
  return a.designCenterId
}

/**
 * The case goes back to a step before milling, so the milling centre loses it. With `fromBeginning` a finished
 * design is released as well. Returns the centres that no longer have the case. Runs inside the transaction
 * that changes the status.
 */
export async function releaseAssignments(
  tx: Tx,
  params: { caseId: string; actorId: string; resumedPartnerId?: string | null; fromBeginning?: boolean },
): Promise<string[]> {
  const existing = await getAssignment(params.caseId, tx)
  if (!existing) return []
  const released = new Set<string>()
  const history = { caseId: params.caseId, action: 'released' as const, centerId: null, actorId: params.actorId }
  const values: Partial<typeof millingCaseAssignments.$inferInsert> = {}

  if (existing.millingStatus && existing.productionCenterId) {
    released.add(existing.productionCenterId)
    Object.assign(values, NO_PRODUCTION, { autoAdvanceToMilling: false, scope: 'design' })
    await recordHistory(tx, { ...history, role: 'milling', previousCenterId: existing.productionCenterId })
  }
  if (params.resumedPartnerId) {
    // The centre gets its full 24 hours to answer again
    if (!existing.designAcceptedAt) Object.assign(values, { designAssignedAt: new Date(), designAlertedAt: null })
    released.delete(params.resumedPartnerId)
  } else if (params.fromBeginning && existing.designCenterId) {
    released.add(existing.designCenterId)
    Object.assign(values, NO_PRODUCTION, {
      designCenterId: null, designAssignedAt: null, designAcceptedAt: null, designAlertedAt: null, designCost: null, autoAdvanceToMilling: false,
    })
    await recordHistory(tx, { ...history, role: 'design', previousCenterId: existing.designCenterId })
  } else if (existing.designCenterId) {
    released.delete(existing.designCenterId)
  }
  if (Object.keys(values).length) {
    await tx.update(millingCaseAssignments).set({ ...values, updatedAt: new Date() }).where(eq(millingCaseAssignments.caseId, params.caseId))
  }
  return [...released]
}

/**
 * Take the design back from a centre and give it to an internal designer. Only before the centre has started, or
 * from an exception status; a case already in progress goes On Hold first.
 */
export async function withdrawDesignCentreToInternal(params: {
  caseId: string
  designerId: string
  actorId: string
  // Only for client_reject -> allocated_to_designer and client_feedback -> in_progress, like the internal
  // re-allocation. Left out for on_hold, which stays on hold until "Resume Case".
  status?: 'allocated_to_designer' | 'in_progress'
}) {
  const designCenterId = await db.transaction(async (tx) => {
    const current = await lockCase(tx, params.caseId)
    if (!DESIGN_ASSIGNABLE_STATUSES.includes(current.status)) {
      throw new AssignmentError('The design has already started. Put the case On Hold before taking it back')
    }
    const existing = await getAssignment(params.caseId, tx)
    if (!existing?.designCenterId) return null

    await tx
      .update(millingCaseAssignments)
      .set({
        designCenterId: null,
        designAssignedAt: null,
        designAcceptedAt: null,
        designAlertedAt: null,
        designCost: null,
        autoAdvanceToMilling: false,
        // A commitment to mill the case went with the design
        ...(existing.millingStatus ? { scope: 'milling' as const } : { ...NO_PRODUCTION, scope: 'design' as const }),
        updatedAt: new Date(),
      })
      .where(eq(millingCaseAssignments.caseId, params.caseId))

    await tx
      .update(cases)
      .set({
        designSource: 'internal',
        designerId: params.designerId,
        ...(params.status ? { status: params.status } : {}),
        updatedAt: new Date(),
      })
      .where(eq(cases.id, params.caseId))

    await recordHistory(tx, {
      caseId: params.caseId,
      role: 'design',
      action: 'withdrawn',
      centerId: null,
      previousCenterId: existing.designCenterId,
      actorId: params.actorId,
    })
    return existing.designCenterId
  })
  if (designCenterId) await notifyCentre(designCenterId, params.caseId, 'withdrawn', params.actorId).catch(() => {})
}

/**
 * Give a case to a centre for milling, or move it to another one. A full centre is refused unless the person
 * confirmed (`overrideCapacity`). Returns what the activity log needs.
 */
export async function assignProductionCentre(params: {
  caseId: string
  centerId: string
  actor: Pick<Profile, 'id' | 'role'>
  reason?: string
  overrideCapacity?: boolean
  notes?: string | null
  /** The centre's price, and whether it covers its own design as well. */
  cost?: number | null
  costIncludesDesign?: boolean
} & Sharing): Promise<{ previousCenterId: string | null; overCapacity: Capacity | null }> {
  const reason = params.reason?.trim() ?? ''
  const result = await db.transaction(async (tx) => {
    const current = await lockCase(tx, params.caseId)
    const existing = await getAssignment(params.caseId, tx)
    const problem = checkMillingAssignment(
      { serviceType: current.serviceType, status: current.status, qcComplete: isQcComplete(current.approvalChecklist) },
      params.actor.role,
      reason,
    )
    if (problem) throw new AssignmentError(problem, hasMillingStarted(current.status) && params.actor.role !== 'admin' ? 403 : 400)

    const inProduction = Boolean(existing?.millingStatus)
    if (inProduction && existing?.productionCenterId === params.centerId) {
      throw new AssignmentError('This centre already has the case')
    }

    const capacity = await capacityInTx(tx, params.centerId)
    if (capacity?.full && !params.overrideCapacity) {
      throw new AssignmentError(`This centre is full this month: ${capacityText(capacity)}`, 409, { code: 'centre_full', capacity })
    }

    const [client] = await tx.select().from(profiles).where(eq(profiles.id, current.clientId)).limit(1)
    const designCost = Number(existing?.designCost ?? 0)
    const cost = params.cost == null ? null : params.costIncludesDesign ? Math.max(params.cost - designCost, 0) : params.cost
    const previousCenterId = inProduction ? existing!.productionCenterId : null

    await saveAssignment(tx, existing, {
      caseId: params.caseId,
      ...NO_PRODUCTION,
      scope: existing?.designCenterId === params.centerId ? 'design_milling' : 'milling',
      productionCenterId: params.centerId,
      millingStatus: 'ready_for_milling',
      notes: params.notes ?? existing?.notes ?? null,
      ...(client ? buildShipTo(client, current.shipTo) : {}),
      productionAssignedAt: new Date(),
      productionCost: cost == null ? null : cost.toFixed(2),
      sharedNotes: params.sharedNotes ?? existing?.sharedNotes ?? false,
      sharedReferenceFileIds: params.sharedReferenceFileIds ?? existing?.sharedReferenceFileIds ?? [],
    })
    await tx.update(cases).set({ status: 'ready_for_milling', updatedAt: new Date() }).where(eq(cases.id, params.caseId))
    await recordHistory(tx, {
      caseId: params.caseId,
      role: 'milling',
      action: previousCenterId ? 'reassigned' : 'assigned',
      centerId: params.centerId,
      previousCenterId,
      actorId: params.actor.id,
      reason: reason || null,
    })
    return { previousCenterId, overCapacity: capacity?.full ? capacity : null }
  })

  if (result.previousCenterId) await notifyCentre(result.previousCenterId, params.caseId, 'withdrawn', params.actor.id).catch(() => {})
  await notifyCentre(params.centerId, params.caseId, 'milling_assigned', params.actor.id).catch(() => {})
  return result
}

/**
 * Right after QC approves: a case whose centre was chosen to design and mill goes straight into production there.
 * Returns false, and leaves the case at Internal QC for a person to assign, when there is no such choice, or the
 * centre is no longer active or is full this month.
 */
export async function autoAdvanceIfCommitted(params: { caseId: string; actorId: string }): Promise<boolean> {
  const centerId = await db.transaction(async (tx) => {
    const current = await lockCase(tx, params.caseId)
    const existing = await getAssignment(params.caseId, tx)
    if (!existing?.autoAdvanceToMilling || !existing.productionCenterId) return null
    if (current.status !== 'internal_qc' || !isQcComplete(current.approvalChecklist)) return null

    const capacity = await capacityInTx(tx, existing.productionCenterId)
    const [center] = await tx.select().from(millingCenters).where(eq(millingCenters.id, existing.productionCenterId)).limit(1)
    if (!center?.active || capacity?.full) return null

    const [client] = await tx.select().from(profiles).where(eq(profiles.id, current.clientId)).limit(1)
    await tx
      .update(millingCaseAssignments)
      .set({
        millingStatus: 'ready_for_milling',
        productionAssignedAt: new Date(),
        // The centre accepted designing and milling as one job
        productionAcceptedAt: existing.designAcceptedAt ?? new Date(),
        ...(client ? buildShipTo(client, current.shipTo) : {}),
        updatedAt: new Date(),
      })
      .where(eq(millingCaseAssignments.caseId, params.caseId))
    await tx.update(cases).set({ status: 'ready_for_milling', updatedAt: new Date() }).where(eq(cases.id, params.caseId))
    await recordHistory(tx, {
      caseId: params.caseId,
      role: 'milling',
      action: 'auto_advanced',
      centerId: existing.productionCenterId,
      previousCenterId: null,
      actorId: params.actorId,
    })
    return existing.productionCenterId
  })
  if (centerId) await notifyCentre(centerId, params.caseId, 'milling_ready', params.actorId).catch(() => {})
  return centerId !== null
}

/** A centre accepts or refuses its design or milling job. A refused case goes back to Iconic. */
export async function respondToAssignment(params: {
  caseId: string
  centerId: string
  leg: 'design' | 'milling'
  accept: boolean
  reason: string
  actorId: string
}): Promise<{ clientId: string }> {
  const reason = params.reason.trim()
  if (!params.accept && !reason) throw new AssignmentError('Please give a reason for refusing this case')
  const isDesign = params.leg === 'design'

  const current = await db.transaction(async (tx) => {
    const locked = await lockCase(tx, params.caseId)
    const existing = await getAssignment(params.caseId, tx)
    const mine = isDesign ? existing?.designCenterId === params.centerId : existing?.productionCenterId === params.centerId && existing.millingStatus
    if (!existing || !mine) throw new AssignmentError('Case not found or not assigned to your centre', 404)
    if (locked.status === 'on_hold') throw new AssignmentError('This case is On Hold. Please wait until the hold is released', 409)
    if (locked.status !== (isDesign ? 'allocated_to_designer' : 'ready_for_milling')) {
      throw new AssignmentError('This job can no longer be accepted or refused', 409)
    }
    if (isDesign ? existing.designAcceptedAt : existing.productionAcceptedAt) {
      throw new AssignmentError('Your centre has already accepted this job', 409)
    }

    if (params.accept) {
      await tx
        .update(millingCaseAssignments)
        .set({ ...(isDesign ? { designAcceptedAt: new Date() } : { productionAcceptedAt: new Date() }), updatedAt: new Date() })
        .where(eq(millingCaseAssignments.caseId, params.caseId))
    } else {
      await tx
        .update(millingCaseAssignments)
        .set({
          ...NO_PRODUCTION,
          autoAdvanceToMilling: false,
          scope: 'design',
          ...(isDesign ? { designCenterId: null, designAssignedAt: null, designAlertedAt: null, designCost: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(millingCaseAssignments.caseId, params.caseId))
      await tx
        .update(cases)
        .set({
          status: !isDesign && locked.serviceType === 'design_milling' ? 'internal_qc' : 'scan_verified',
          ...(isDesign ? { designSource: 'internal' as const } : {}),
          updatedAt: new Date(),
        })
        .where(eq(cases.id, params.caseId))
    }
    await recordHistory(tx, {
      caseId: params.caseId,
      role: params.leg,
      action: params.accept ? 'accepted' : 'refused',
      centerId: params.accept ? params.centerId : null,
      previousCenterId: params.accept ? null : params.centerId,
      actorId: params.actorId,
      reason: reason || null,
    })
    return locked
  })

  if (!params.accept) {
    const [center] = await db.select({ name: millingCenters.name }).from(millingCenters).where(eq(millingCenters.id, params.centerId)).limit(1)
    await notifyIconicTeam({
      caseId: params.caseId,
      qcId: current.qcId,
      actorUserId: params.actorId,
      title: `${isDesign ? 'Design' : 'Milling'} refused: ${current.caseNumber ?? 'case'}`,
      message: `${center?.name ?? 'The centre'} refused case ${current.caseNumber ?? ''}: ${reason}. Please choose another centre.`,
    }).catch((err) => console.error('[respondToAssignment] Failed to notify Iconic:', err))
  }
  return { clientId: current.clientId }
}
