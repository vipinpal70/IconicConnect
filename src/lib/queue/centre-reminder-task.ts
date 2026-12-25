import { and, eq, isNotNull, isNull, lte } from 'drizzle-orm'
import { db } from '../../db'
import { cases } from '../../db/schema/case'
import { millingCaseAssignments as assignments, millingCenters } from '../../db/schema/milling'
import { notifyIconicTeam } from '../notifications/notification-dispatcher'

const ANSWER_HOURS = 24

/**
 * Tells Admin and QC, once per job, that a centre hasn't accepted or refused it in 24 hours. Nothing is moved.
 * Held and cancelled cases have another status, so they are left alone.
 */
export async function runCentreReminders(now = new Date()): Promise<number> {
  const threshold = new Date(now.getTime() - ANSWER_HOURS * 60 * 60 * 1000)
  let sent = 0
  for (const leg of ['design', 'milling'] as const) {
    const [center, assignedAt, acceptedAt, alertedAt] = leg === 'design'
      ? [assignments.designCenterId, assignments.designAssignedAt, assignments.designAcceptedAt, assignments.designAlertedAt]
      : [assignments.productionCenterId, assignments.productionAssignedAt, assignments.productionAcceptedAt, assignments.productionAlertedAt]
    const waiting = and(isNotNull(center), isNull(acceptedAt), isNull(alertedAt), lte(assignedAt, threshold))
    const rows = await db
      .select({ id: assignments.id, caseId: cases.id, caseNumber: cases.caseNumber, qcId: cases.qcId, clientId: cases.clientId, centre: millingCenters.name })
      .from(assignments)
      .innerJoin(cases, eq(cases.id, assignments.caseId))
      .innerJoin(millingCenters, eq(millingCenters.id, center))
      .where(and(waiting, eq(cases.status, leg === 'design' ? 'allocated_to_designer' : 'ready_for_milling')))

    for (const row of rows) {
      try {
        // Checked again in the write: the centre may just have answered, or another run may be at it
        const claimed = await db
          .update(assignments)
          .set(leg === 'design' ? { designAlertedAt: now } : { productionAlertedAt: now })
          .where(and(eq(assignments.id, row.id), waiting))
          .returning({ id: assignments.id })
        if (!claimed.length) continue
        await notifyIconicTeam({
          caseId: row.caseId,
          qcId: row.qcId,
          actorUserId: row.clientId, // a system event has no person behind it; as in the auto-approval
          title: `No answer from the centre: ${row.caseNumber ?? 'case'}`,
          message: `${row.centre} has not accepted or refused the ${leg} of case ${row.caseNumber ?? ''} in ${ANSWER_HOURS} hours. Contact them or choose another centre.`,
        })
        sent++
      } catch (err) {
        console.error(`[CentreReminder] Failed for case ${row.caseId}:`, err)
      }
    }
  }
  if (sent) console.log(`[CentreReminder] ${sent} job(s) without an answer reported.`)
  return sent
}
