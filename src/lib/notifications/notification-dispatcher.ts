import { and, eq, inArray } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { NotificationType } from './notification-events'
import { NotificationService } from './notification-service'
import { getStatusLabel, type ServiceType, type CaseStatus } from '@/src/lib/case-status-mapping'

type PortalRole = 'admin' | 'qc' | 'account_manager' | 'client' | 'subuser' | 'consultant'

type DispatchPayload = {
  actorUserId: string
  title: string
  message: string
  link?: string
  metadata?: Record<string, unknown>
}

async function resolveActiveProfileIds(roles: PortalRole[]) {
  if (!roles.length) return []

  const rows = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(and(eq(profiles.status, 'active'), inArray(profiles.role, roles)))

  return rows.map((row) => row.id)
}

async function dispatchToUserIds(
  targetUserIds: string[],
  buildPayload: (targetUserId: string) => DispatchPayload & { type: NotificationType | string }
) {
  const payloads = targetUserIds.map((targetUserId) => ({ ...buildPayload(targetUserId), targetUserId }))
  try {
    const results = await NotificationService.dispatchMany(payloads)
    const succeeded = results.filter((r) => r.success).length
    return { attempted: targetUserIds.length, succeeded, failed: targetUserIds.length - succeeded }
  } catch (err) {
    console.error('[NotificationDispatcher] Fan-out failed:', err)
    return { attempted: targetUserIds.length, succeeded: 0, failed: targetUserIds.length }
  }
}

export async function notifyCaseSubmitted(input: {
  actorUserId: string
  caseId: string
  caseNumber: string
  category: string
  clientName: string
}) {
  const adminIds = await resolveActiveProfileIds(['admin', 'qc', 'account_manager', 'consultant'])

  return dispatchToUserIds(adminIds, (targetUserId) => ({
    type: NotificationType.CASE_CREATED,
    actorUserId: input.actorUserId,
    title: `New case submitted: ${input.caseNumber}`,
    message: `${input.clientName} submitted a new ${input.category} case.`,
    link: '/admin/cases',
    metadata: {
      caseId: input.caseId,
      caseNumber: input.caseNumber,
      category: input.category,
      targetUserId,
    },
  }))
}

export async function notifyCaseStatusChanged(input: {
  actorUserId: string
  targetUserId: string
  caseId: string
  caseNumber: string
  status: string
  clientName?: string
  serviceType?: ServiceType
}) {
  // Client-safe, flow-aware label — e.g. milling_only's "scan_received" reads
  // as "File Submitted" here, not the design-flow "Case Submitted"/raw status.
  const statusLabel = getStatusLabel(input.serviceType ?? 'design_only', input.status as CaseStatus, 'client')
  const statusKey = input.status.toLowerCase()
  let type = NotificationType.CASE_STATUS_CHANGED
  let title = `Case ${input.caseNumber} status updated`
  let message = input.clientName
    ? `${input.clientName}'s case ${input.caseNumber} is now ${statusLabel}.`
    : `Your case ${input.caseNumber} is now ${statusLabel}.`

  if (statusKey === 'approved') {
    type = NotificationType.CASE_APPROVED
    title = `Case ${input.caseNumber} approved`
    message = input.clientName
      ? `${input.clientName}'s case ${input.caseNumber} has been approved.`
      : `Your case ${input.caseNumber} has been approved.`
  } else if (statusKey === 'client_feedback') {
    type = NotificationType.CASE_FEEDBACK
    title = `Case ${input.caseNumber} feedback received`
    message = input.clientName
      ? `${input.clientName}'s case ${input.caseNumber} has new feedback.`
      : `Your case ${input.caseNumber} has new feedback.`
  } else if (statusKey === 'on_hold') {
    type = NotificationType.CASE_HOLD
    title = `Case ${input.caseNumber} placed on hold`
    message = input.clientName
      ? `${input.clientName}'s case ${input.caseNumber} has been placed on hold.`
      : `Your case ${input.caseNumber} has been placed on hold.`
  } else if (statusKey === 'cancelled') {
    type = NotificationType.CASE_CANCEL
    title = `Case ${input.caseNumber} cancelled`
    message = input.clientName
      ? `${input.clientName}'s case ${input.caseNumber} has been cancelled.`
      : `Your case ${input.caseNumber} has been cancelled.`
  } else if (statusKey === 'change_requested') {
    type = NotificationType.CASE_FEEDBACK
    title = `Case ${input.caseNumber} change requested`
    message = input.clientName
      ? `${input.clientName}'s case ${input.caseNumber} has requested changes.`
      : `Changes have been requested on case ${input.caseNumber}.`
  }

  return NotificationService.dispatch({
    type,
    actorUserId: input.actorUserId,
    targetUserId: input.targetUserId,
    title,
    message,
    link: '/client/cases',
    metadata: {
      caseId: input.caseId,
      caseNumber: input.caseNumber,
      status: input.status,
    },
  })
}

export async function notifyOfferCreated(input: {
  actorUserId: string
  offerId: string
  title: string
  brand: string
  discount: string
  category: string
}) {
  const clientIds = await resolveActiveProfileIds(['client', 'subuser'])

  return dispatchToUserIds(clientIds, (targetUserId) => ({
    type: NotificationType.OFFER_CREATED,
    actorUserId: input.actorUserId,
    title: `New offer: ${input.title}`,
    message: `${input.brand} has published a new offer with ${input.discount}.`,
    link: '/client/offers',
    metadata: {
      offerId: input.offerId,
      title: input.title,
      brand: input.brand,
      discount: input.discount,
      category: input.category,
      targetUserId,
    },
  }))
}

export async function notifyTutorialCreated(input: {
  actorUserId: string
  tutorialId: string
  title: string
  category: string
  description: string
}) {
  const clientIds = await resolveActiveProfileIds(['client', 'subuser'])

  return dispatchToUserIds(clientIds, (targetUserId) => ({
    type: NotificationType.TUTORIAL_CREATED,
    actorUserId: input.actorUserId,
    title: `New tutorial: ${input.title}`,
    message: `A new ${input.category.toLowerCase()} tutorial is now available for the client portal.`,
    link: '/client/tutorials',
    metadata: {
      tutorialId: input.tutorialId,
      title: input.title,
      category: input.category,
      description: input.description,
      targetUserId,
    },
  }))
}

export type CentreEvent =
  | 'design_assigned' | 'milling_assigned' | 'milling_ready' | 'withdrawn' | 'cancelled' | 'on_hold' | 'revision_requested' | 'resumed'

/** Tells everyone active at a milling centre (admins and production) about one of its cases. */
export async function notifyCentre(millingCenterId: string, caseId: string, event: CentreEvent, actorUserId: string) {
  const [caseRecord] = await db.select().from(cases).where(eq(cases.id, caseId)).limit(1)
  if (!caseRecord) return

  const centreUserIds = await db
    .select({ id: profiles.id })
    .from(profiles)
    .where(
      and(
        eq(profiles.status, 'active'),
        eq(profiles.userType, 'milling_portal'),
        eq(profiles.millingCenterId, millingCenterId),
        inArray(profiles.role, ['milling_admin', 'milling_production'])
      )
    )
    .then((rows) => rows.map((r) => r.id))

  const number = caseRecord.caseNumber
  const copy: Record<CentreEvent, { type: NotificationType; title: string; message: string }> = {
    design_assigned: {
      type: NotificationType.CASE_ASSIGNED,
      title: `New design job: ${number}`,
      message: caseRecord.status === 'on_hold'
        ? `Case ${number} has been given to your centre for design. It is On Hold, so please wait for the hold to be released before starting.`
        : `Case ${number} has been given to your centre for design. Please accept or refuse it.`,
    },
    milling_assigned: {
      type: NotificationType.CASE_ASSIGNED,
      title: `New milling job: ${number}`,
      message: `Case ${number} has been given to your centre for milling. Please accept or refuse it.`,
    },
    milling_ready: {
      type: NotificationType.CASE_STATUS_CHANGED,
      title: `Ready for milling: ${number}`,
      message: `Your design for case ${number} was approved. You can start milling.`,
    },
    resumed: {
      type: NotificationType.CASE_STATUS_CHANGED,
      title: `Hold released: ${number}`,
      message: `Case ${number} is no longer On Hold. You can continue.`,
    },
    withdrawn: {
      type: NotificationType.CASE_STATUS_CHANGED,
      title: `Case withdrawn: ${number}`,
      message: `Case ${number} is no longer with your centre. Please stop any work on it.`,
    },
    on_hold: {
      type: NotificationType.CASE_HOLD,
      title: `Case on hold: ${number}`,
      message: `Case ${number} has been put On Hold. Please stop work on it until the hold is released.`,
    },
    cancelled: {
      type: NotificationType.CASE_CANCEL,
      title: `Case cancelled: ${number}`,
      message: `Case ${number} has been cancelled. Please stop any work on it.`,
    },
    revision_requested: {
      type: NotificationType.CASE_REJECTED,
      title: `Revision requested: ${number}`,
      message: `Case ${number} was sent back by Internal QC. Please review and resubmit.`,
    },
  }

  return dispatchToUserIds(centreUserIds, () => ({
    ...copy[event],
    actorUserId,
    link: event === 'withdrawn' ? '/milling/cases' : `/milling/cases/${caseId}`,
    metadata: { caseId, caseNumber: number },
  }))
}

/** Tells every admin and the case's QC lead (every QC when it has none) that a case needs them. */
export async function notifyIconicTeam(input: {
  caseId: string
  qcId: string | null
  actorUserId: string
  title: string
  message: string
}) {
  const [adminIds, qcIds] = await Promise.all([
    resolveActiveProfileIds(['admin']),
    input.qcId ? [input.qcId] : resolveActiveProfileIds(['qc']),
  ])
  return dispatchToUserIds([...adminIds, ...qcIds], (targetUserId) => ({
    type: NotificationType.CASE_STATUS_CHANGED,
    actorUserId: input.actorUserId,
    title: input.title,
    message: input.message,
    link: adminIds.includes(targetUserId) ? `/admin/cases/${input.caseId}` : `/cases/${input.caseId}`,
    metadata: { caseId: input.caseId },
  }))
}

export async function notifyClientRegistered(input: {
  clientId: string
  clientName: string
  labName?: string | null
  email: string
}) {
  const adminIds = await resolveActiveProfileIds(['admin', 'qc', 'account_manager', 'consultant'])

  return dispatchToUserIds(adminIds, (targetUserId) => ({
    type: NotificationType.CLIENT_REGISTERED,
    actorUserId: input.clientId,
    title: 'New Client Registered',
    message: `${input.clientName}${input.labName ? ` (${input.labName})` : ''} has registered a new account and is pending approval.`,
    link: '/admin/clients',
    metadata: {
      clientId: input.clientId,
      clientName: input.clientName,
      labName: input.labName || null,
      email: input.email,
      targetUserId,
    },
  }))
}
