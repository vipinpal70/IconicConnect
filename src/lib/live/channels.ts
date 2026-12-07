import { isValidRoleForType, type UserRole } from '@/src/lib/auth/role'
import { allLabsChannel, labChannel, staffChannel, userChannel } from './names'

/** What changed, from a browser's point of view. Each area is one channel and one counter. */
export type LiveArea = 'user' | 'lab' | 'labs' | 'staff'

/** Who a live stream belongs to. Phase 2 sessions hold only the user id, so this is read from the profile. */
export type LiveSession = { userId: string; role: string; clientId: string | null }

const CUSTOMER_ROLES = ['client', 'subuser'] as const
/** Roles counted as "support is online" (same as the live branch's support agents). */
const AGENT_ROLES = ['admin', 'qc', 'account_manager'] as const

export const isCustomerRole = (role: string | null | undefined) => (CUSTOMER_ROLES as readonly string[]).includes(role ?? '')
export const isAgentRole = (role: string | null | undefined) => (AGENT_ROLES as readonly string[]).includes(role ?? '')

/**
 * What a person may hear about: decided by the server, never by the browser.
 * Milling users get only their own channel for now (their bell); milling case lists come later.
 */
export function channelsFor(session: LiveSession): Array<{ area: LiveArea; channel: string }> {
  const channels: Array<{ area: LiveArea; channel: string }> = [{ area: 'user', channel: userChannel(session.userId) }]
  if (isCustomerRole(session.role)) {
    if (!session.clientId) return channels
    channels.push(
      { area: 'lab', channel: labChannel(session.clientId) },
      { area: 'labs', channel: allLabsChannel },
    )
    return channels
  }
  // An allow-list: a role nobody decided about hears nothing shared
  if (!isValidRoleForType('admin_portal', session.role as UserRole)) return channels
  channels.push({ area: 'staff', channel: staffChannel })
  return channels
}
