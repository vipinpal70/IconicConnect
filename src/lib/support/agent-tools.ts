import { and, asc, count, desc, eq, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { millingCaseAssignments, millingCenters } from '@/src/db/schema/milling'
import { supCannedReplies, supTickets } from '@/src/db/schema/support'
import { getStatusLabel, type CaseStatus } from '@/src/lib/case-status-mapping'
import { isUniqueViolation } from '@/src/lib/db-errors'
import { formatTicketNumber } from './constants'
import { SupportError, notFound } from './http'
import { isAgent, type SupportActor } from './policy'
import { personName } from './queries'
import type { CannedReply, CustomerContext, SupportMetrics } from './types'
import type { CannedReplyInput } from './validation'

/**
 * Agent tools (support-system.md §8): canned replies and the customer panel. Agents only.
 *
 * Canned replies: shared ones (owner NULL) are visible to every agent and managed by admins; personal
 * ones belong to one agent. A shortcut is unique within the shared set and within each agent's set.
 */

function requireAgent(actor: SupportActor) {
  if (!isAgent(actor)) throw new SupportError(403, 'forbidden', 'Only the support team can do this')
}

const toView = (row: typeof supCannedReplies.$inferSelect, actor: SupportActor): CannedReply => ({
  id: row.id,
  title: row.title,
  body: row.body,
  shortcut: row.shortcut,
  shared: row.ownerId === null,
  editable: row.ownerId === actor.id || (row.ownerId === null && actor.role === 'admin'),
})

const isShortcutTaken = (error: unknown) => isUniqueViolation(error, 'uq_sup_canned_shortcut')

export async function listCannedReplies(actor: SupportActor): Promise<CannedReply[]> {
  requireAgent(actor)
  const rows = await db
    .select()
    .from(supCannedReplies)
    .where(or(isNull(supCannedReplies.ownerId), eq(supCannedReplies.ownerId, actor.id)))
    .orderBy(asc(supCannedReplies.title))
  return rows.map((r) => toView(r, actor))
}

export async function createCannedReply(actor: SupportActor, input: CannedReplyInput): Promise<CannedReply> {
  requireAgent(actor)
  if (input.shared && actor.role !== 'admin') throw new SupportError(403, 'forbidden', 'Only admins can create shared replies')
  try {
    const [row] = await db
      .insert(supCannedReplies)
      .values({
        title: input.title,
        body: input.body,
        shortcut: input.shortcut ?? null,
        ownerId: input.shared ? null : actor.id,
        createdBy: actor.id,
      })
      .returning()
    return toView(row, actor)
  } catch (error) {
    if (isShortcutTaken(error)) throw new SupportError(409, 'shortcut_taken', `The shortcut /${input.shortcut} is already in use`)
    throw error
  }
}

async function editableReply(actor: SupportActor, id: string) {
  requireAgent(actor)
  const [row] = await db.select().from(supCannedReplies).where(eq(supCannedReplies.id, id)).limit(1)
  // Someone else's personal reply is invisible: same answer as "doesn't exist"
  if (!row || (row.ownerId !== null && row.ownerId !== actor.id)) throw notFound()
  if (!toView(row, actor).editable) throw new SupportError(403, 'forbidden', 'Only admins can change shared replies')
  return row
}

export async function updateCannedReply(actor: SupportActor, id: string, input: Partial<CannedReplyInput>): Promise<CannedReply> {
  await editableReply(actor, id)
  const patch: Partial<typeof supCannedReplies.$inferInsert> = {}
  if (input.title !== undefined) patch.title = input.title
  if (input.body !== undefined) patch.body = input.body
  if (input.shortcut !== undefined) patch.shortcut = input.shortcut
  try {
    const [row] = await db.update(supCannedReplies).set(patch).where(eq(supCannedReplies.id, id)).returning()
    return toView(row, actor)
  } catch (error) {
    if (isShortcutTaken(error)) throw new SupportError(409, 'shortcut_taken', `The shortcut /${input.shortcut} is already in use`)
    throw error
  }
}

export async function deleteCannedReply(actor: SupportActor, id: string) {
  await editableReply(actor, id)
  await db.delete(supCannedReplies).where(eq(supCannedReplies.id, id))
}

// ── Customers ───────────────────────────────────────────────────────────────────────────────────────

/** Who an agent can start a conversation with: every lab, and (phase 2) every active milling centre. */
export async function supportCustomers(actor: SupportActor): Promise<Array<{ id: string; name: string; kind: 'lab' | 'milling_center' }>> {
  requireAgent(actor)
  const [labs, centres] = await Promise.all([
    db
      .select({ id: profiles.id, labName: profiles.labName, fullName: profiles.fullName, email: profiles.email })
      .from(profiles)
      .where(eq(profiles.role, 'client'))
      .orderBy(asc(profiles.labName)),
    db
      .select({ id: millingCenters.id, name: millingCenters.name })
      .from(millingCenters)
      .where(eq(millingCenters.active, true))
      .orderBy(asc(millingCenters.name)),
  ])
  return [
    ...labs.map((l) => ({ id: l.id, name: l.labName || l.fullName || l.email || 'Lab', kind: 'lab' as const })),
    ...centres.map((c) => ({ id: c.id, name: c.name, kind: 'milling_center' as const })),
  ]
}

// ── Customer panel ────────────────────────────────────────────────────────────────────────────────

/** Finished cases. Phase 2: "approved" is final only for design-only cases; design+milling ones go on to milling. */
const CLOSED_CASE_STATUSES = ['delivered', 'cancelled', 'client_reject'] as const

/** The account's header and the cases that belong to it: a lab's own cases, or a centre's assigned cases. */
async function accountFor(accountId: string): Promise<{ header: CustomerContext['lab']; caseScope: SQL; peopleScope: SQL } | null> {
  const [lab] = await db
    .select({
      id: profiles.id,
      fullName: profiles.fullName,
      labName: profiles.labName,
      phone: profiles.phone,
      plan: profiles.plan,
      status: profiles.status,
      createdAt: profiles.createdAt,
      email: profiles.email,
    })
    .from(profiles)
    .where(and(eq(profiles.id, accountId), eq(profiles.role, 'client')))
    .limit(1)
  if (lab) {
    return {
      header: {
        kind: 'lab',
        id: lab.id,
        name: personName({ fullName: lab.fullName, labName: lab.labName, role: 'client' }),
        ownerName: lab.fullName,
        email: lab.email,
        phone: lab.phone,
        plan: lab.plan,
        status: lab.status,
        memberSince: lab.createdAt.toISOString(),
        members: 0,
      },
      caseScope: eq(cases.clientId, accountId),
      // The owner and their sub-users
      peopleScope: or(eq(profiles.id, accountId), and(eq(profiles.createdBy, accountId), eq(profiles.role, 'subuser')))!,
    }
  }

  const [centre] = await db
    .select({
      id: millingCenters.id,
      name: millingCenters.name,
      ownerName: millingCenters.ownerName,
      contactName: millingCenters.contactName,
      email: millingCenters.email,
      phone: millingCenters.phone,
      active: millingCenters.active,
      createdAt: millingCenters.createdAt,
    })
    .from(millingCenters)
    .where(eq(millingCenters.id, accountId))
    .limit(1)
  if (!centre) return null
  return {
    header: {
      kind: 'milling_center',
      id: centre.id,
      name: centre.name,
      ownerName: centre.ownerName ?? centre.contactName,
      email: centre.email,
      phone: centre.phone,
      plan: null,
      status: centre.active ? 'active' : 'inactive',
      memberSince: centre.createdAt.toISOString(),
      members: 0,
    },
    // Cases the centre designs or manufactures
    caseScope: inArray(
      cases.id,
      db
        .select({ id: millingCaseAssignments.caseId })
        .from(millingCaseAssignments)
        .where(or(eq(millingCaseAssignments.designCenterId, accountId), eq(millingCaseAssignments.productionCenterId, accountId))),
    ),
    peopleScope: eq(profiles.millingCenterId, accountId),
  }
}

/** `clientId` is the conversation's account: a lab or (phase 2) a milling centre. */
export async function customerContext(actor: SupportActor, clientId: string, excludeTicketId?: string): Promise<CustomerContext> {
  requireAgent(actor)
  const account = await accountFor(clientId)
  if (!account) throw notFound()
  const { header, caseScope, peopleScope } = account

  const otherTickets = excludeTicketId ? ne(supTickets.id, excludeTicketId) : undefined
  const [members, caseCounts, recentCases, ticketCounts, recentTickets, csat] = await Promise.all([
    db.select({ n: count() }).from(profiles).where(peopleScope),
    db
      .select({
        total: count(),
        open: sql<number>`count(*) filter (where ${cases.status}::text not in (${sql.join(CLOSED_CASE_STATUSES.map((s) => sql`${s}`), sql`, `)}) and not (${cases.status} = 'approved' and ${cases.serviceType} = 'design_only'))`.mapWith(Number),
      })
      .from(cases)
      .where(caseScope),
    db
      .select({ id: cases.id, caseNumber: cases.caseNumber, status: cases.status, serviceType: cases.serviceType, createdAt: cases.createdAt })
      .from(cases)
      .where(caseScope)
      .orderBy(desc(cases.createdAt))
      .limit(5),
    db
      .select({ total: count(), open: sql<number>`count(*) filter (where ${supTickets.status} <> 'closed')`.mapWith(Number) })
      .from(supTickets)
      .where(and(eq(supTickets.clientId, clientId), otherTickets)),
    db
      .select({ id: supTickets.id, number: supTickets.number, subject: supTickets.subject, status: supTickets.status, lastMessageAt: supTickets.lastMessageAt })
      .from(supTickets)
      .where(and(eq(supTickets.clientId, clientId), otherTickets))
      .orderBy(desc(supTickets.lastMessageAt))
      .limit(5),
    db
      .select({ average: sql<number | null>`avg(${supTickets.csatScore})`.mapWith((v) => (v === null ? null : Number(v))), ratings: count(supTickets.csatScore) })
      .from(supTickets)
      .where(eq(supTickets.clientId, clientId)),
  ])

  return {
    lab: { ...header, members: Number(members[0]?.n ?? 0) },
    cases: {
      total: Number(caseCounts[0]?.total ?? 0),
      open: caseCounts[0]?.open ?? 0,
      recent: recentCases.map((c) => ({
        id: c.id,
        caseNumber: c.caseNumber ?? c.id.slice(0, 8),
        status: c.status,
        statusLabel: getStatusLabel(c.serviceType, c.status as CaseStatus, 'admin'),
        createdAt: c.createdAt.toISOString(),
      })),
    },
    conversations: {
      total: Number(ticketCounts[0]?.total ?? 0),
      open: ticketCounts[0]?.open ?? 0,
      recent: recentTickets.map((t) => ({
        id: t.id,
        number: formatTicketNumber(t.number),
        subject: t.subject,
        status: t.status,
        lastMessageAt: t.lastMessageAt.toISOString(),
      })),
    },
    satisfaction: {
      average: csat[0]?.average === null || csat[0]?.average === undefined ? null : Math.round(csat[0].average * 10) / 10,
      ratings: Number(csat[0]?.ratings ?? 0),
    },
  }
}

// ── Metrics ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Team numbers for the last `days` days: one aggregate scan of sup_tickets (small table: one row per
 * conversation). First-response figures only count conversations a lab started; "on time" counts replies
 * within target out of conversations that were answered or are already past their target.
 */
export async function supportMetrics(actor: SupportActor, days: number, now = new Date()): Promise<SupportMetrics> {
  requireAgent(actor)
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
  const nowIso = now.toISOString()
  const t = supTickets
  const inPeriod = sql`${t.createdAt} >= ${since}::timestamptz`
  const labStarted = sql`${inPeriod} and ${t.source} <> 'agent'`
  const [row] = await db
    .select({
      created: sql<number>`count(*) filter (where ${inPeriod})`.mapWith(Number),
      closed: sql<number>`count(*) filter (where ${t.closedAt} >= ${since}::timestamptz)`.mapWith(Number),
      autoClosed: sql<number>`count(*) filter (where ${t.closedAt} >= ${since}::timestamptz and ${t.closeReason} = 'no_reply' and ${t.closedBy} is null)`.mapWith(Number),
      medianFirst: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from ${t.firstRespondedAt} - ${t.createdAt}) / 60)
        filter (where ${labStarted} and ${t.firstRespondedAt} is not null)`.mapWith((v) => (v === null ? null : Number(v))),
      onTime: sql<number>`count(*) filter (where ${labStarted} and ${t.firstRespondedAt} <= ${t.firstResponseDueAt})`.mapWith(Number),
      measured: sql<number>`count(*) filter (where ${labStarted} and ${t.firstResponseDueAt} is not null
        and (${t.firstRespondedAt} is not null or ${t.firstResponseDueAt} <= ${nowIso}::timestamptz))`.mapWith(Number),
      ratingAverage: sql<number | null>`avg(${t.csatScore}) filter (where ${t.csatAt} >= ${since}::timestamptz)`.mapWith((v) => (v === null ? null : Number(v))),
      ratingCount: sql<number>`count(${t.csatScore}) filter (where ${t.csatAt} >= ${since}::timestamptz)`.mapWith(Number),
      openNow: sql<number>`count(*) filter (where ${t.status} <> 'closed')`.mapWith(Number),
      overdueNow: sql<number>`count(*) filter (where ${t.status} <> 'closed' and ${t.replyDueAt} <= ${nowIso}::timestamptz)`.mapWith(Number),
    })
    .from(t)

  return {
    days,
    created: row.created,
    closed: row.closed,
    autoClosed: row.autoClosed,
    medianFirstResponseMinutes: row.medianFirst === null ? null : Math.round(row.medianFirst),
    firstResponseOnTime: row.onTime,
    firstResponseMeasured: row.measured,
    rating: { average: row.ratingAverage === null ? null : Math.round(row.ratingAverage * 10) / 10, count: row.ratingCount },
    openNow: row.openNow,
    overdueNow: row.overdueNow,
  }
}
