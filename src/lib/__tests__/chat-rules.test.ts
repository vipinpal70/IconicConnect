import { describe, expect, it } from 'vitest'
import { CHAT_EMAIL_DELAY_MS, CHAT_MODIFY_WINDOW_MS, chatClosedText, chatModifyState, chatState, chatWriteLeftMs, formatTimeLeft } from '@/src/lib/chat-rules'

const own = { isSender: true, deleted: false, text: 'hello', hasAttachment: false, writeLeftMs: Infinity, ageMs: 18_000 }
const nothing = { canEdit: false, canDelete: false, msLeft: 0 }

describe('case chat: what the viewer may change', () => {
  it('lets the sender edit and delete for 1 hour', () => {
    expect(chatModifyState(own)).toEqual({ canEdit: true, canDelete: true, msLeft: 3_582_000 })
    expect(chatModifyState({ ...own, ageMs: 3_599_999 })).toMatchObject({ canEdit: true, canDelete: true, msLeft: 1 })
    expect(chatModifyState({ ...own, ageMs: 3_600_000 })).toEqual(nothing)
  })

  it('never offers more than 1 hour', () => {
    expect(chatModifyState({ ...own, ageMs: -5_000 }).msLeft).toBe(CHAT_MODIFY_WINDOW_MS)
  })

  it('allows deleting but not editing a message with an attachment', () => {
    expect(chatModifyState({ ...own, hasAttachment: true })).toMatchObject({ canEdit: false, canDelete: true })
  })

  it('offers nothing to others, on deleted messages, in a closed chat, or on case-action lines', () => {
    expect(chatModifyState({ ...own, isSender: false })).toEqual(nothing)
    expect(chatModifyState({ ...own, deleted: true })).toEqual(nothing)
    expect(chatModifyState({ ...own, writeLeftMs: 0 })).toEqual(nothing)
    expect(chatModifyState({ ...own, text: '[CHANGE REQUEST]: thinner margins' })).toEqual(nothing)
    expect(chatModifyState({ ...own, text: '[CASE REJECTED]: wrong tooth' })).toEqual(nothing)
    expect(chatModifyState({ ...own, text: 'about the [CHANGE REQUEST]: ok' })).toMatchObject({ canEdit: true })
  })

  it('stops when the chat closes, if that is sooner', () => {
    expect(chatModifyState({ ...own, writeLeftMs: 600_000 })).toEqual({ canEdit: true, canDelete: true, msLeft: 600_000 })
  })

  it('emails do not wait for the whole edit window', () => {
    expect(CHAT_EMAIL_DELAY_MS).toBe(130_000)
  })

  it('formats the countdown', () => {
    expect(formatTimeLeft(3_600_000)).toBe('60 min')
    expect(formatTimeLeft(2_550_000)).toBe('42 min')
    expect(formatTimeLeft(121_000)).toBe('2 min')
    expect(formatTimeLeft(120_000)).toBe('2:00')
    expect(formatTimeLeft(102_000)).toBe('1:42')
    expect(formatTimeLeft(5_200)).toBe('0:06')
    expect(formatTimeLeft(0)).toBe('0:00')
  })
})

const H = 3_600_000
const LAB = ['client', 'subuser']
const STAFF = ['designer', 'qc', 'account_manager']

describe('case chat: when it closes', () => {
  it('never, while the case is neither approved nor rejected', () => {
    for (const status of ['scan_received', 'scan_not_verified', 'scan_verified', 'allocated_to_designer', 'in_progress', 'internal_qc', 'submitted_to_client', 'on_hold', 'client_feedback', 'change_requested', 'cancelled']) {
      for (const role of [...LAB, ...STAFF, 'admin']) {
        // Even with an old date lying around
        expect(chatState(status, 999 * H, role), `${status} ${role}`).toMatchObject({ closed: false, canSend: true, reason: null, closesInMs: null })
      }
    }
  })

  it('24 hours after approval, 48 after rejection; admins can still write', () => {
    for (const [status, hours, reason] of [['approved', 24, 'approved'], ['delivered', 24, 'approved'], ['client_reject', 48, 'rejected']] as const) {
      for (const role of [...LAB, ...STAFF, 'admin']) {
        const admin = role === 'admin'
        expect(chatState(status, 0, role)).toMatchObject({ closed: false, reason, closesInMs: hours * H, canSend: true })
        expect(chatState(status, hours * H - 1, role)).toMatchObject({ closed: false, closesInMs: 1, canSend: true })
        expect(chatState(status, hours * H, role)).toMatchObject({ closed: true, closesInMs: null, canSend: admin })
        expect(chatState(status, null, role)).toMatchObject({ closed: true, dated: false, canSend: admin })
        expect(chatWriteLeftMs(chatState(status, hours * H - 5, role), role)).toBe(admin ? Infinity : 5)
        expect(chatWriteLeftMs(chatState(status, hours * H, role), role)).toBe(admin ? Infinity : 0)
      }
    }
  })

  it('says why, and sends labs to Support', () => {
    expect(chatClosedText(chatState('approved', 30 * H, 'designer'))).toBe('Chat is closed because this case was approved more than 24 hours ago.')
    expect(chatClosedText(chatState('client_reject', 50 * H, 'subuser'))).toBe('Chat is closed because this case was rejected more than 48 hours ago. For help with this case, please contact Support.')
    expect(chatClosedText(chatState('client_reject', null, 'qc'))).toBe('Chat is closed because this case was rejected.')
  })
})
