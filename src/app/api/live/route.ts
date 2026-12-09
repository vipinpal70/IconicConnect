import { NextResponse, type NextRequest } from 'next/server'
import { SESSION_COOKIE, getSession } from '@/src/lib/auth/session'
import { isStaffRole } from '@/src/lib/live/channels'
import { liveSessionFor } from '@/src/lib/live/session'
import { liveStreamResponse } from '@/src/lib/live/stream'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/**
 * GET: the app's live connection (server-sent events), for every signed-in role. See src/lib/live/stream.ts.
 * LIVE_UPDATES turns it off, for everyone or for labs: browsers then stop reconnecting and use slow polling.
 *   off    nobody
 *   staff  staff only (for rolling it out: staff first, then labs and milling centres)
 *   unset  everyone
 */
export async function GET(req: NextRequest) {
  const mode = process.env.LIVE_UPDATES
  if (mode === 'off') return new NextResponse(null, { status: 204 })
  const sid = req.cookies.get(SESSION_COOKIE)?.value
  const auth = sid ? await getSession(sid).catch(() => null) : null
  if (!sid || !auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const session = await liveSessionFor(auth.userId)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (mode === 'staff' && !isStaffRole(session.role)) return new NextResponse(null, { status: 204 })
  return liveStreamResponse(session, sid, req.signal)
}
