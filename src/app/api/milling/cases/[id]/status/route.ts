import { NextRequest, NextResponse } from 'next/server'
import { and, eq } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases, INTERNAL_STATUS_LABELS } from '@/src/db/schema/case'
import { millingCaseAssignments, millingStatusEnum } from '@/src/db/schema/milling'
import { requireMillingUser } from '@/src/lib/milling/portal-guard'
import { logActivity } from '@/src/lib/activity-log'
import { nextMillingStep } from '@/src/lib/case-rules'
import { notifyCaseStatusChanged } from '@/src/lib/notifications/notification-dispatcher'
import { invalidateCasesCache } from '@/src/lib/redis-cache'

// A hold lasts until it is released and a cancellation is final: production progress must not end either.
const BLOCKED_MESSAGES: Partial<Record<string, string>> = {
  on_hold: 'This case is On Hold. Its production status cannot change until the hold is released.',
  cancelled: 'This case has been cancelled. Its production status can no longer change.',
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireMillingUser(['milling_admin', 'milling_production'])
  if ('error' in auth) return auth.error

  try {
    const { id } = await params
    const body = await req.json()
    const { status } = body

    if (!(millingStatusEnum.enumValues as readonly string[]).includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    const [assignment] = await db
      .select()
      .from(millingCaseAssignments)
      .where(and(eq(millingCaseAssignments.caseId, id), eq(millingCaseAssignments.productionCenterId, auth.millingCenterId)))
      .limit(1)

    if (!assignment) {
      return NextResponse.json({ error: 'Case not found or not assigned to your centre' }, { status: 404 })
    }

    const result = await db.transaction(async (tx) => {
      // Locked, so a hold or cancellation made at the same moment is either seen here or applied after this
      const [current] = await tx.select({ status: cases.status }).from(cases).where(eq(cases.id, id)).for('update')
      const blocked = BLOCKED_MESSAGES[current?.status ?? '']
      if (blocked) return { blocked }

      // Read again under the lock: the case may have moved to another centre, or a second click came first
      const [now] = await tx.select().from(millingCaseAssignments).where(eq(millingCaseAssignments.id, assignment.id)).for('update')
      if (!now?.millingStatus || now.productionCenterId !== auth.millingCenterId) return { blocked: 'This case is no longer with your centre.' }
      if (!now.productionAcceptedAt) return { blocked: 'Please accept this milling job before starting.' }
      const next = nextMillingStep(now.millingStatus)
      if (status !== next) {
        return { blocked: next ? `The next step for this case is "${INTERNAL_STATUS_LABELS[next]}".` : 'This case has already been delivered.' }
      }

      const [updated] = await tx
        .update(millingCaseAssignments)
        .set({ millingStatus: status, updatedAt: new Date() })
        .where(eq(millingCaseAssignments.id, assignment.id))
        .returning()

      const [caseRecord] = await tx
        .update(cases)
        // The delivery time starts the 24 hours after which the case chat closes
        .set({ status, updatedAt: new Date(), ...(status === 'delivered' ? { deliveredAt: new Date() } : {}) })
        .where(eq(cases.id, id))
        .returning()

      return { updated, caseRecord }
    })

    if ('blocked' in result) {
      return NextResponse.json({ error: result.blocked }, { status: 409 })
    }
    const { updated, caseRecord } = result

    await invalidateCasesCache(caseRecord?.clientId, id).catch(() => {})
    if (caseRecord && (status === 'dispatched' || status === 'delivered')) {
      await notifyCaseStatusChanged({
        actorUserId: auth.profile.id,
        targetUserId: caseRecord.clientId,
        caseId: id,
        caseNumber: caseRecord.caseNumber ?? '',
        status,
        serviceType: caseRecord.serviceType,
      }).catch((err) => console.error('[milling status] Failed to notify the lab:', err))
    }

    await logActivity({
      actor: auth.profile,
      action: 'case.milling_status_updated',
      caseId: id,
      details: { status, previousStatus: assignment.millingStatus },
    }).catch((err) => console.error('[case.milling_status_updated logActivity]', err))

    return NextResponse.json({ data: updated })
  } catch (error) {
    console.error('[milling/cases/[id]/status PATCH]', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
