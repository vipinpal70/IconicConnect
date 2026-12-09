import { isValidRoleForType, type UserRole } from '@/src/lib/auth/role'
import { isAgentRole, isMillingCustomerRole } from '@/src/lib/support/constants'
import { agentsChannel, labChannel as supportLabChannel } from '@/src/lib/support/channels'
import { allLabsChannel, labChannel, staffChannel, userChannel } from './names'

/** What changed, from a browser's point of view. Each area is one channel and one counter. */
export type LiveArea = 'user' | 'lab' | 'labs' | 'staff' | 'support'

/**
 * Who a live stream belongs to. Phase 2 sessions hold only the user id, so this is read from the profile.
 * `clientId` is the lab (labs only); `supportAccountId` is whose support conversations they see: their lab,
 * or a milling user's centre.
 */
export type LiveSession = { userId: string; role: string; clientId: string | null; supportAccountId: string | null }

const LAB_ROLES = ['client', 'subuser'] as const

/** Lab people (owner and sub-users). */
export const isCustomerRole = (role: string | null | undefined) => (LAB_ROLES as readonly string[]).includes(role ?? '')
/** Support agents: counted as "support is online", and they hear the support inbox. Consultants included. */
export { isAgentRole }
/** Internal staff (admin portal). */
export const isStaffRole = (role: string | null | undefined) => isValidRoleForType('admin_portal', role as UserRole)

/**
 * What a person may hear about: decided by the server, never by the browser.
 * Milling users hear their own channel and their centre's support conversations; milling case lists come later.
 */
export function channelsFor(session: LiveSession): Array<{ area: LiveArea; channel: string }> {
  const channels: Array<{ area: LiveArea; channel: string }> = [{ area: 'user', channel: userChannel(session.userId) }]
  if (isCustomerRole(session.role)) {
    if (!session.clientId) return channels
    channels.push(
      { area: 'lab', channel: labChannel(session.clientId) },
      { area: 'labs', channel: allLabsChannel },
    )
    if (session.supportAccountId) channels.push({ area: 'support', channel: supportLabChannel(session.supportAccountId) })
    return channels
  }
  if (isMillingCustomerRole(session.role)) {
    if (session.supportAccountId) channels.push({ area: 'support', channel: supportLabChannel(session.supportAccountId) })
    return channels
  }
  // An allow-list: a role nobody decided about hears nothing shared
  if (!isStaffRole(session.role)) return channels
  channels.push({ area: 'staff', channel: staffChannel })
  // Designers have no support access (decision D10)
  if (isAgentRole(session.role)) channels.push({ area: 'support', channel: agentsChannel })
  return channels
}
