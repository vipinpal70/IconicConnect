import { and, eq, gte, sql, type SQL } from 'drizzle-orm'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { chatMessages } from '@/src/db/schema/chat'
import { notifications } from '@/src/db/schema/notification'
import type { Profile } from '@/src/db/schema/profile'
import { logActivity } from '@/src/lib/activity-log'
import { canAccessCaseChat, chatNotificationText, resolveCaseChatParticipantIds } from '@/src/lib/chat'
import {
  CASE_ACTION_PREFIXES, CHAT_CLOSE_AFTER_COMPLETION_MS, CHAT_CLOSE_AFTER_REJECTION_MS, CHAT_MODIFY_GRACE_MS,
  CHAT_MODIFY_WINDOW_MS, isCaseActionLine,
} from '@/src/lib/chat-rules'
import { NotificationType } from '@/src/lib/notifications/notification-events'
import { publishChat } from '@/src/lib/live/chat'
import { notificationsChanged } from '@/src/lib/notifications/changed'
import { isRemovableUploadKey, scheduleAttachmentCleanup } from '@/src/lib/queue/chat-jobs'
import { keyFromProxyUrl } from '@/src/lib/r2-objects'

/**
 * Editing and deleting case chat messages. Every rule (sender, time window, not deleted, not a case-action
 * line, chat not closed) is part of the UPDATE's WHERE clause, so nothing can change between the check and
 * the write. Only when no row matched do we look up why, to give a useful answer.
 */

export class ChatModifyError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

const ALLOWED_AGE_SECONDS = (CHAT_MODIFY_WINDOW_MS + CHAT_MODIFY_GRACE_MS) / 1000

// clock_timestamp(), not now(): now() is frozen at the start of the transaction.
// created_at has no time zone: it is compared in the session's zone, the zone now() wrote it in.
const withinWindow = sql<boolean>`${chatMessages.createdAt} > clock_timestamp() - make_interval(secs => ${ALLOWED_AGE_SECONDS}::int)`
// Phase 2 keeps the attachment on the message row
const hasAttachment = sql<boolean>`(${chatMessages.fileUrl} is not null)`
// chatState() in SQL: no date counts as closed, and admins can always write. These dates are written by the
// app, in UTC, unlike created_at
const recent = (column: 'delivered_time' | 'delivered_at' | 'rejected_at', ms: number) =>
  sql`coalesce(c.${sql.raw(column)} > (clock_timestamp() at time zone 'UTC') - make_interval(secs => ${ms / 1000}::int), false)`
const chatOpen = (profile: Pick<Profile, 'role'>) => profile.role === 'admin'
  ? sql<boolean>`true`
  : sql<boolean>`exists (select 1 from cases c where c.id = chat_messages.case_id and case
      when c.status = 'client_reject' then ${recent('rejected_at', CHAT_CLOSE_AFTER_REJECTION_MS)}
      when c.service_type <> 'design_only' then c.status <> 'delivered' or ${recent('delivered_at', CHAT_CLOSE_AFTER_COMPLETION_MS)}
      when c.status in ('approved', 'delivered') then ${recent('delivered_time', CHAT_CLOSE_AFTER_COMPLETION_MS)}
      else true end)`

function modifiable(caseId: string, messageId: string, sender: Pick<Profile, 'id' | 'role'>): SQL {
  return and(
    eq(chatMessages.id, messageId),
    eq(chatMessages.caseId, caseId),
    eq(chatMessages.senderId, sender.id),
    sql`${chatMessages.deletedAt} is null`,
    withinWindow,
    chatOpen(sender),
    ...CASE_ACTION_PREFIXES.map((p) => sql`not starts_with(${chatMessages.messageText}, ${p}::text)`),
  )!
}

async function assertChatAccess(caseId: string, profile: Profile) {
  const [caseRecord] = await db.select().from(cases).where(eq(cases.id, caseId)).limit(1)
  if (!caseRecord) throw new ChatModifyError(404, 'not_found', 'Case not found')
  if (!canAccessCaseChat(caseRecord, profile)) {
    throw new ChatModifyError(403, 'forbidden', 'You do not have access to this case chat')
  }
  return caseRecord
}

/** Open chats show the change at once. Never throws: the change is already saved. */
async function announceChange(caseRecord: typeof cases.$inferSelect) {
  try {
    await publishChat(caseRecord, await resolveCaseChatParticipantIds(caseRecord), 'changed')
  } catch (err) {
    console.error('[chat-modify] could not announce the change:', (err as Error).message)
  }
}

/** Why the UPDATE matched nothing. */
async function explain(tx: Tx, caseId: string, messageId: string, viewer: Pick<Profile, 'id' | 'role'>): Promise<ChatModifyError> {
  const [row] = await tx
    .select({
      senderId: chatMessages.senderId,
      deletedAt: chatMessages.deletedAt,
      text: chatMessages.messageText,
      inWindow: withinWindow,
      open: chatOpen(viewer),
    })
    .from(chatMessages)
    .where(and(eq(chatMessages.id, messageId), eq(chatMessages.caseId, caseId)))
    .limit(1)
  if (!row) return new ChatModifyError(404, 'not_found', 'Message not found')
  if (row.senderId !== viewer.id) return new ChatModifyError(403, 'not_sender', 'You can only change your own messages')
  if (row.deletedAt) return new ChatModifyError(409, 'deleted', 'This message was already deleted')
  if (!row.open) return new ChatModifyError(409, 'chat_closed', 'This chat is closed: messages can no longer be changed')
  if (isCaseActionLine(row.text)) {
    return new ChatModifyError(409, 'case_action', 'This message records a case action and cannot be changed')
  }
  if (!row.inWindow) {
    return new ChatModifyError(409, 'window_closed', 'Messages can only be changed within 1 hour of sending')
  }
  return new ChatModifyError(409, 'attachment', 'A message with an attachment cannot be edited, only deleted')
}

/** In-app notifications created for this message (they quote its text). */
const notificationsOf = (messageId: string, createdAt: Date) =>
  and(
    eq(notifications.type, NotificationType.CHAT_MESSAGE),
    gte(notifications.createdAt, createdAt),
    sql`${notifications.metadata}->>'messageId' = ${messageId}`,
  )

// The content is never logged. The case id goes in the details: rows with a case_id are the timeline labs see.
function audit(profile: Profile, action: 'chat.message_edited' | 'chat.message_deleted', caseId: string, messageId: string) {
  return logActivity({ actor: profile, action, details: { caseId, messageId } }).catch((err) =>
    console.error(`[${action}] logActivity`, err),
  )
}

export async function editChatMessage(profile: Profile, caseId: string, messageId: string, text: string) {
  const caseRecord = await assertChatAccess(caseId, profile)
  const { message, notified } = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(chatMessages)
      .set({ messageText: text, editedAt: sql`clock_timestamp()` })
      .where(and(modifiable(caseId, messageId, profile), sql`not ${hasAttachment}`))
      .returning()
    if (!updated) throw await explain(tx, caseId, messageId, profile)
    const changed = await tx
      .update(notifications)
      .set({ message: chatNotificationText(profile.fullName, text) })
      .where(notificationsOf(messageId, updated.createdAt))
      .returning({ userId: notifications.userId })
    return { message: updated, notified: changed.map((n) => n.userId) }
  })
  await announceChange(caseRecord)
  await notificationsChanged(notified)
  await audit(profile, 'chat.message_edited', caseId, messageId)
  return message
}

export async function deleteChatMessage(profile: Profile, caseId: string, messageId: string) {
  const caseRecord = await assertChatAccess(caseId, profile)
  // The file link is read in the same statement that erases it, so a concurrent delete can't race it
  const { keys, notified } = await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ fileUrl: chatMessages.fileUrl })
      .from(chatMessages)
      .where(and(eq(chatMessages.id, messageId), eq(chatMessages.caseId, caseId)))
      .for('update')
      .limit(1)
    const [deleted] = await tx
      .update(chatMessages)
      .set({ messageText: '', fileUrl: null, fileName: null, fileType: null, fileSize: null, deletedAt: sql`clock_timestamp()` })
      .where(modifiable(caseId, messageId, profile))
      .returning({ createdAt: chatMessages.createdAt })
    if (!deleted) throw await explain(tx, caseId, messageId, profile)
    const fileKey = keyFromProxyUrl(before?.fileUrl)
    const removed = await tx
      .delete(notifications)
      .where(notificationsOf(messageId, deleted.createdAt))
      .returning({ userId: notifications.userId })
    return {
      keys: fileKey && isRemovableUploadKey(fileKey) ? [fileKey] : [],
      notified: removed.map((n) => n.userId),
    }
  })
  // After commit: the job re-checks that nothing else uses the file. Other keys are left to the orphan sweep.
  if (keys.length > 0) await scheduleAttachmentCleanup(messageId, keys)
  await announceChange(caseRecord)
  await notificationsChanged(notified)
  await audit(profile, 'chat.message_deleted', caseId, messageId)
}
