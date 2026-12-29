import { isMilled } from './case-rules'

/**
 * When a case chat closes, and when a message in it may be edited or deleted. Pure and browser-safe: the
 * server enforces these rules (edits and deletes in SQL, chat-modify.ts) and the UI uses them to decide what
 * to show.
 */

/** The sender can change a message for this long after sending it. */
export const CHAT_MODIFY_WINDOW_MS = 60 * 60_000
/** Extra time the server allows, so a click made in the last second isn't lost to network delay. */
export const CHAT_MODIFY_GRACE_MS = 5_000
/**
 * Chat emails wait this long, then use the text of that moment: quick corrections are included, and a message
 * deleted by then is never emailed. Much shorter than the edit window, or every email would be an hour late.
 */
export const CHAT_EMAIL_DELAY_MS = 130_000
export const MAX_CHAT_EDIT_LENGTH = 10_000

/** Lines the case page posts when a lab requests changes or rejects: the record of a case action. */
export const CASE_ACTION_PREFIXES = ['[CHANGE REQUEST]:', '[CASE REJECTED]:'] as const

export const isCaseActionLine = (text: string) => CASE_ACTION_PREFIXES.some((p) => text.startsWith(p))

const HOUR_MS = 60 * 60_000
/**
 * The chat of a finished case closes this long after the approval, or for a milled case after the delivery:
 * production and shipping come after its design is done, and there is still a lot to talk about.
 */
export const CHAT_CLOSE_AFTER_COMPLETION_MS = 24 * HOUR_MS
/** The chat of a rejected case closes this long after the rejection. */
export const CHAT_CLOSE_AFTER_REJECTION_MS = 48 * HOUR_MS

export type ChatCloseReason = 'approved' | 'delivered' | 'rejected'

/** Is this chat open, and until when. No job closes it: this is worked out each time the chat is used. */
export interface ChatState {
  closed: boolean
  /** What closes the chat, or already did. Null while nothing does. */
  reason: ChatCloseReason | null
  /** Time left until it closes. Null when closed, or when it isn't going to close. */
  closesInMs: number | null
  /** False when it isn't known when the case was approved, delivered or rejected. */
  dated: boolean
  /** Admins can write in a closed chat too. */
  canSend: boolean
  forLab: boolean
}

function closeReason({ status, serviceType }: { status: string; serviceType?: string | null }): ChatCloseReason | null {
  if (status === 'client_reject') return 'rejected'
  if (isMilled(serviceType)) return status === 'delivered' ? 'delivered' : null
  return status === 'approved' || status === 'delivered' ? 'approved' : null
}

/** `sinceMs`: time since the approval, delivery or rejection by the database clock, null when unknown. */
export function chatState(c: { status: string; serviceType?: string | null }, sinceMs: number | null, role: string): ChatState {
  const reason = closeReason(c)
  const forLab = role === 'client' || role === 'subuser'
  if (!reason) return { closed: false, reason, closesInMs: null, dated: false, canSend: true, forLab }
  const limit = reason === 'rejected' ? CHAT_CLOSE_AFTER_REJECTION_MS : CHAT_CLOSE_AFTER_COMPLETION_MS
  // The case is finished: without a date the chat counts as closed
  const left = sinceMs === null ? 0 : limit - sinceMs
  const closed = left <= 0
  return { closed, reason, closesInMs: closed ? null : left, dated: sinceMs !== null, canSend: !closed || role === 'admin', forLab }
}

/** How much longer this viewer can write in the chat: 0 = not any more, Infinity = no end. */
export const chatWriteLeftMs = (state: ChatState, role: string) =>
  role === 'admin' ? Infinity : state.closed ? 0 : state.closesInMs ?? Infinity

/** Why someone who can't write in the chat any more can't. */
export function chatClosedText(state: Pick<ChatState, 'reason' | 'dated' | 'forLab'>): string {
  const hours = (state.reason === 'rejected' ? CHAT_CLOSE_AFTER_REJECTION_MS : CHAT_CLOSE_AFTER_COMPLETION_MS) / HOUR_MS
  return `Chat is closed because this case was ${state.reason}${state.dated ? ` more than ${hours} hours ago` : ''}.${
    state.forLab ? ' For help with this case, please contact Support.' : ''}`
}

export interface ChatModifyInput {
  isSender: boolean
  deleted: boolean
  text: string
  hasAttachment: boolean
  /** How much longer the viewer can write in this chat (chatWriteLeftMs). */
  writeLeftMs: number
  /** Milliseconds since the message was sent, by the database clock. */
  ageMs: number
}

/** What the viewer may do with a message, and for how much longer (0 = nothing). */
export function chatModifyState(m: ChatModifyInput): { canEdit: boolean; canDelete: boolean; msLeft: number } {
  const msLeft = Math.max(0, Math.min(CHAT_MODIFY_WINDOW_MS - Math.max(0, m.ageMs), m.writeLeftMs))
  if (!m.isSender || m.deleted || isCaseActionLine(m.text) || msLeft === 0) {
    return { canEdit: false, canDelete: false, msLeft: 0 }
  }
  // An attachment message's text is only "Shared an attachment: name", so there is nothing to edit
  return { canEdit: !m.hasAttachment, canDelete: true, msLeft }
}

/** From here on the time left is shown to the second. */
export const COUNTDOWN_MS = 2 * 60_000

/** "42 min", and "1:42" for the last two minutes */
export function formatTimeLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  if (s * 1000 > COUNTDOWN_MS) return `${Math.floor(s / 60)} min`
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
