import { NextRequest, NextResponse } from 'next/server'
import { logAuthEvent } from '@/src/lib/auth/audit'
import {
  destroySession,
  getSession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/src/lib/auth/session'

export async function POST(request: NextRequest) {
  try {
    const sid = request.cookies.get(SESSION_COOKIE)?.value
    const session = await getSession(sid)
    await destroySession(sid)
    if (session) logAuthEvent({ event: 'signout', userId: session.userId, headers: request.headers })
    const response = NextResponse.json({ success: true })
    response.cookies.set(SESSION_COOKIE, '', { ...sessionCookieOptions, maxAge: 0 })
    return response
  } catch (error) {
    console.error('[auth sign-out]', error)
    return NextResponse.json({ error: 'Unable to sign out right now.' }, { status: 503 })
  }
}
