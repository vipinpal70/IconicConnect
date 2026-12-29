import { and, desc, eq, sql, type SQL } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { chatMessages } from '@/src/db/schema/chat'
import { profiles } from '@/src/db/schema/profile'
import { canAccessCaseChat } from '@/src/lib/chat'
import { chatModifyState, chatState, chatWriteLeftMs } from '@/src/lib/chat-rules'

type Msg = typeof chatMessages.$inferSelect

export interface ChatViewer {
  id: string
  /** How much longer they can write in this chat (chat-rules.ts). */
  writeLeftMs: number
}

/**
 * Message in the shape the chat UI consumes. Phase 2 keeps the attachment on the message row and a snapshot of
 * the sender's name; the current profile name is preferred when there is one.
 */
export function toChatPayload(m: Msg, senderName: string | null, viewer: ChatViewer, ageMs: number) {
  const deleted = m.deletedAt !== null
  const hasAttachment = !deleted && Boolean(m.fileUrl)
  return {
    id: m.id,
    caseId: m.caseId,
    senderId: m.senderId,
    senderRole: m.senderRole,
    messageText: m.messageText,
    createdAt: m.createdAt,
    editedAt: m.editedAt,
    senderName: senderName || m.senderName || 'User',
    mine: m.senderId === viewer.id,
    deleted,
    fileUrl: hasAttachment ? m.fileUrl : null,
    fileName: hasAttachment ? m.fileName : null,
    fileType: hasAttachment ? m.fileType : null,
    fileSize: hasAttachment ? m.fileSize : null,
    // Remaining time rather than a timestamp: the browser counts down from when it received this, so a
    // wrong clock on someone's computer can't open or close the window early
    ...chatModifyState({
      isSender: m.senderId === viewer.id,
      deleted,
      text: m.messageText,
      hasAttachment,
      writeLeftMs: viewer.writeLeftMs,
      ageMs,
    }),
  }
}

export type ChatPayload = ReturnType<typeof toChatPayload>

/**
 * A little overlap between two looks: a message's time is set just before its transaction commits, so one
 * committed a moment late could otherwise fall between them. The browser merges by id, so repeats are harmless.
 */
const CURSOR_OVERLAP_SECONDS = 10
export const CHAT_PAGE_SIZE = 50
const MAX_CHANGES = 200

/** Who is asking, about which case, and the point in time to ask from next: one query for all of it. */
export async function openChat(caseId: string, userId: string) {
  const [row] = await db
    .select({
      caseRecord: cases,
      profile: profiles,
      // By the database clock, like the edit window. Null when the date isn't known. Unlike created_at, these
      // dates are written by the app, in UTC
      closingSinceMs: sql<number | null>`extract(epoch from (clock_timestamp() at time zone 'UTC') - case
        when ${cases.status} = 'client_reject' then ${cases.rejectedAt}
        when ${cases.serviceType} <> 'design_only' then ${cases.deliveredAt}
        else ${cases.deliveredTime} end) * 1000`.mapWith(Number),
      // Taken before the messages are read, so nothing committed meanwhile is skipped
      cursor: sql<string>`(extract(epoch from clock_timestamp() - make_interval(secs => ${CURSOR_OVERLAP_SECONDS}::int)) * 1000)::bigint::text`,
    })
    .from(cases)
    .innerJoin(profiles, eq(profiles.id, userId))
    .where(eq(cases.id, caseId))
    .limit(1)
  if (!row) return { status: 404 as const }
  if (!canAccessCaseChat(row.caseRecord, row.profile)) return { status: 403 as const }
  const { caseRecord, profile } = row
  const chat = chatState(caseRecord, row.closingSinceMs, profile.role)
  return {
    status: 200 as const,
    cursor: row.cursor,
    caseRecord,
    profile,
    chat,
    viewer: { id: userId, writeLeftMs: chatWriteLeftMs(chat, profile.role) } satisfies ChatViewer,
  }
}

async function selectMessages(where: SQL | undefined, limit: number, viewer: ChatViewer): Promise<ChatPayload[]> {
  const rows = await db
    .select({
      m: chatMessages,
      senderName: profiles.fullName,
      // created_at has no time zone: Postgres reads it in the session's zone, the same zone now() wrote it in
      ageMs: sql<number>`extract(epoch from clock_timestamp() - ${chatMessages.createdAt}) * 1000`.mapWith(Number),
    })
    .from(chatMessages)
    .leftJoin(profiles, eq(profiles.id, chatMessages.senderId))
    .where(where)
    .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
    .limit(limit)
  return rows.map((r) => toChatPayload(r.m, r.senderName, viewer, r.ageMs))
}

/** The newest page, or the page before a message. Newest first. */
export async function loadChatPage(caseId: string, viewer: ChatViewer, before?: string) {
  const older = before
    ? sql`(${chatMessages.createdAt}, ${chatMessages.id}) < (select b.created_at, b.id from chat_messages b where b.id = ${before}::uuid and b.case_id = ${caseId}::uuid)`
    : undefined
  const rows = await selectMessages(and(eq(chatMessages.caseId, caseId), older), CHAT_PAGE_SIZE + 1, viewer)
  return { messages: rows.slice(0, CHAT_PAGE_SIZE), hasMore: rows.length > CHAT_PAGE_SIZE }
}

/** Messages sent, edited or deleted since `cursor`; null when there are too many to send as changes. */
export async function loadChatChanges(caseId: string, viewer: ChatViewer, cursor: string): Promise<ChatPayload[] | null> {
  const rows = await selectMessages(
    and(eq(chatMessages.caseId, caseId), sql`${chatMessages.changedAt} > to_timestamp(${cursor}::bigint / 1000.0)`),
    MAX_CHANGES + 1,
    viewer,
  )
  return rows.length > MAX_CHANGES ? null : rows
}
