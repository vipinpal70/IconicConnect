import { NextResponse } from 'next/server'
import { getRequestUser } from '@/src/lib/auth/request-user'
import { isAgentRole } from '@/src/lib/live/channels'
import { markPresent } from '@/src/lib/live/presence'
import { liveSessionFor } from '@/src/lib/live/session'

/** POST: a tab of this person is visible (sent when one is shown, and every few minutes while it stays so). */
export async function POST() {
  const user = await getRequestUser()
  const session = user ? await liveSessionFor(user.id) : null
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  await markPresent(session.userId, isAgentRole(session.role))
  return new NextResponse(null, { status: 204 })
}
