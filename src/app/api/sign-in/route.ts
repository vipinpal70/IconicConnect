import { NextRequest, NextResponse } from 'next/server'
import { blockedReason, normalizeEmail, signIn } from '@/src/lib/auth/auth-service'
import { logAuthEvent } from '@/src/lib/auth/audit'
import {
  createSession,
  destroySession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '@/src/lib/auth/session'

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { email, password } = body

    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password || email.length > 254 || password.length > 256) {
      return NextResponse.json(
        { error: 'Email and password are required' },
        { status: 400 }
      )
    }

    const key = normalizeEmail(email)
    const result = await signIn(email, password)
    if (!result.ok && result.reason === 'invalid') {
      logAuthEvent({ event: 'signin_fail', userId: result.userId, email: key, headers: req.headers, details: { reason: result.why } })
      // Same message for every failure so responses don't distinguish unknown email / wrong password / etc.
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 }
      )
    }

    const blockedResponse = (blocked: { status: string; lab: boolean }) => NextResponse.json(
      {
        success: false,
        isBlocked: true,
        message: blocked.status === 'pending' && !blocked.lab
          ? 'Your account is under review. Please wait for admin approval.'
          : `Your ${blocked.lab ? "lab's " : ''}account is ${blocked.status}. Please contact support.`
      },
      { status: 200 }
    )

    if (!result.ok) {
      logAuthEvent({ event: 'signin_blocked', userId: result.userId, email: key, headers: req.headers, details: { status: result.status, lab: result.lab } })
      return blockedResponse(result)
    }

    let redirectUrl = '/dashboard'
    switch (result.role) {
      case 'admin':
        redirectUrl = '/admin/dashboard'
        break
      case 'client':
      case 'subuser':
        redirectUrl = '/client/dashboard'
        break
      case 'qc':
      case 'designer':
      case 'account_manager':
      case 'consultant':
        redirectUrl = '/dashboard'
        break
      case 'milling_admin':
      case 'milling_production':
      case 'milling_support':
        redirectUrl = '/milling/dashboard'
        break
    }

    const sid = await createSession(result.userId)
    // Deactivated or deleted while signing in: that revocation ran before this session existed, so undo it here
    const nowBlocked = await blockedReason(result.userId)
    if (nowBlocked) {
      await destroySession(sid)
      logAuthEvent({ event: 'signin_blocked', userId: result.userId, email: key, headers: req.headers, details: { status: nowBlocked.status, lab: nowBlocked.lab, race: true } })
      return blockedResponse(nowBlocked)
    }
    logAuthEvent({ event: 'signin_ok', userId: result.userId, email: key, headers: req.headers, details: { role: result.role } })

    const response = NextResponse.json(
      {
        success: true,
        redirectUrl,
      },
      { status: 200 }
    )

    response.cookies.set(SESSION_COOKIE, sid, sessionCookieOptions)
    return response
  } catch (err) {
    console.error('[sign-in POST]', err)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}
