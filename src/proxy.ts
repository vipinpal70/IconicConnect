import { NextResponse, type NextRequest } from 'next/server'
import { db } from '@/src/db'
import { profiles } from '@/src/db/schema/profile'
import { eq } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'

import { VERIFIED_USER_HEADER } from '@/src/lib/auth/request-user'
import { SESSION_COOKIE, getSession } from '@/src/lib/auth/session'
import { getClientIp } from '@/src/lib/security/client-ip'
import { rateLimit, SENSITIVE_PATH_LIMITS } from '@/src/lib/security/rate-limit'

const GLOBAL_RATE_LIMIT = 300
const GLOBAL_WINDOW_SECONDS = 60

// The proxy only needs role/createdBy/status to route and gate the request. Looking that up in Postgres
// on EVERY request (pages + every API call) is a pooler round trip on the critical path, so keep a short,
// bounded per-process cache. A role/status change therefore takes effect within GATE_TTL_MS; every route
// handler still re-reads the full profile itself, so authorization inside handlers is never stale.
const GATE_TTL_MS = 15_000
const GATE_MAX_ENTRIES = 5_000
type GateProfile = { role: string | undefined; createdBy: string | null | undefined; status: string | undefined }
const gateCache = new Map<string, { value: GateProfile; expires: number }>()
const labProfile = alias(profiles, 'lab')

async function getGateProfile(userId: string): Promise<GateProfile> {
  const now = Date.now()
  const hit = gateCache.get(userId)
  if (hit && hit.expires > now) return hit.value

  const [row] = await db
    .select({ role: profiles.role, createdBy: profiles.createdBy, status: profiles.status, labStatus: labProfile.status })
    .from(profiles)
    .leftJoin(labProfile, eq(labProfile.id, profiles.createdBy))
    .where(eq(profiles.id, userId))
    .limit(1)
  // A sub-user can only work while their lab is active, too.
  const status = row?.role === 'subuser' && row.status === 'active' && row.labStatus !== 'active'
    ? (row.labStatus ?? 'inactive')
    : row?.status
  const value: GateProfile = { role: row?.role, createdBy: row?.createdBy, status }

  if (gateCache.size >= GATE_MAX_ENTRIES) {
    for (const [k, v] of gateCache) if (v.expires <= now) gateCache.delete(k)
    if (gateCache.size >= GATE_MAX_ENTRIES) gateCache.clear()
  }
  // Don't cache "no profile": a freshly-created account should be picked up immediately.
  if (row) gateCache.set(userId, { value, expires: now + GATE_TTL_MS })
  return value
}

export async function proxy(request: NextRequest) {
  // CSRF defence in depth (on top of SameSite cookies): a browser-initiated state-changing API call must
  // come from this site. Requests without an Origin header (server-to-server, curl) are unaffected.
  if (request.nextUrl.pathname.startsWith('/api') && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('origin')
    if (origin) {
      let originHost: string | null = null
      try { originHost = new URL(origin).host } catch { /* invalid */ }
      const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
      if (!originHost || originHost !== host) {
        return NextResponse.json({ error: 'Cross-site request blocked' }, { status: 403 })
      }
    }
  }

  // Per-request timings, exposed as a `Server-Timing` header (browser DevTools → Network → Timing) and
  // logged when slow, so a slow page can be traced to the session lookup (Redis), rate limit or profile gate.
  const tAuth = performance.now()
  const sid = request.cookies.get(SESSION_COOKIE)?.value
  const session = await getSession(sid)
  const user = session ? { id: session.userId } : null
  const authMs = Math.round(performance.now() - tAuth)

  // Rate-limit key: user id when logged in, otherwise the real client IP (never the
  // client-controlled first X-Forwarded-For hop). Redis-backed, shared across processes.
  const ip = getClientIp(request.headers)
  const rateLimitKey = user ? `u:${user.id}` : `ip:${ip}`

  const tRate = performance.now()
  const globalLimit = await rateLimit(`global:${rateLimitKey}`, GLOBAL_RATE_LIMIT, GLOBAL_WINDOW_SECONDS)
  const rateMs = Math.round(performance.now() - tRate)
  if (globalLimit.limited) {
    return new NextResponse('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': String(globalLimit.retryAfterSeconds) },
    })
  }

  // Tight per-IP budgets on credential / account-creation endpoints (always by IP so an
  // attacker can't dodge them by rotating accounts).
  const sensitive = request.method !== 'GET' && request.method !== 'HEAD'
    ? SENSITIVE_PATH_LIMITS.find((r) => r.match(request.nextUrl.pathname))
    : undefined
  if (sensitive) {
    const hit = await rateLimit(`${sensitive.name}:ip:${ip}`, sensitive.limit, sensitive.windowSeconds)
    if (hit.limited) {
      return NextResponse.json(
        { error: 'Too many attempts. Please wait and try again.' },
        { status: 429, headers: { 'Retry-After': String(hit.retryAfterSeconds) } },
      )
    }
  }

  const pathname = request.nextUrl.pathname
  const isAuthPage = pathname.startsWith('/auth')
  const isRecoveryAuthPage =
    pathname === '/auth/verify' ||
    pathname === '/auth/reset-password' ||
    pathname === '/auth/forgot-password'
  const isSignUpPage = pathname.startsWith('/admin/sign-up')
  const isPublicApi =
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/sign-in') ||
    pathname.startsWith('/api/sign-up') ||
    pathname === '/api/admin/user' ||
    pathname === '/api/admin/activate' ||
    pathname === '/api/health'            // diagnostics: booleans only unless the HEALTH_TOKEN header is sent

  // 1. Handle unauthorized access
  if (!user && !isAuthPage && !isSignUpPage && !isPublicApi) {
    if (pathname.startsWith('/api')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    return NextResponse.redirect(new URL('/auth/sign-in', request.url))
  }

  let gateMs = 0
  if (user && !isPublicApi) {
    // Fetch profile to get role and parent client ID via Drizzle ORM
    const tGate = performance.now()
    const profile = await getGateProfile(user.id)
    gateMs = Math.round(performance.now() - tGate)
    const role = profile?.role
    const createdBy = profile?.createdBy
    const status = profile?.status

    // Allow password recovery routes even when a session already exists.
    // Other auth pages should still redirect authenticated users away.
    const isLegacySubuserPath = pathname.match(/^\/client\/[^/]+\/subuser(\/.*)?$/)

    if (
      (isAuthPage && !isRecoveryAuthPage) ||
      pathname === '/' ||
      pathname === '/admin' ||
      pathname === '/client' ||
      isLegacySubuserPath
    ) {
      return NextResponse.redirect(new URL(getHomeRoute(role, createdBy), request.url))
    }

    if (status !== 'active') {
      if (pathname.startsWith('/api')) {
        return NextResponse.json({ error: 'Account is not active' }, { status: 403 })
      }
      return NextResponse.redirect(new URL('/auth/sign-in', request.url))
    }

    // 3. Role-based path protection
    if (!isAllowedPath(role, pathname, createdBy)) {
      if (pathname.startsWith('/api')) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      // Redirect to their own dashboard if they try to access restricted area
      return NextResponse.redirect(new URL(getHomeRoute(role, createdBy), request.url))
    }
  }

  // Forward the identity this proxy already verified, so handlers can skip a second Redis
  // Auth round trip (see src/lib/auth/request-user.ts). Any client-supplied copy is dropped first, so the
  // header can only ever originate from here.
  const forwarded = new Headers(request.headers)
  forwarded.delete(VERIFIED_USER_HEADER)
  if (user) forwarded.set(VERIFIED_USER_HEADER, user.id)
  const finalResponse = NextResponse.next({ request: { headers: forwarded } })
  if (!session && sid) finalResponse.cookies.delete(SESSION_COOKIE)
  finalResponse.headers.set('Server-Timing', `auth;dur=${authMs}, ratelimit;dur=${rateMs}, gate;dur=${gateMs}`)
  if (authMs + rateMs + gateMs > 800) {
    console.warn(`[perf] slow proxy ${request.method} ${pathname} auth=${authMs}ms ratelimit=${rateMs}ms gate=${gateMs}ms`)
  }
  return finalResponse
}


function getHomeRoute(role: string | undefined, createdBy: string | null | undefined): string {
  switch (role) {
    case 'admin':
      return '/admin/dashboard'
    case 'client':
    case 'subuser':
      return '/client/dashboard'
    case 'qc':
    case 'designer':
    case 'account_manager':
    case 'consultant':
      return '/dashboard'
    case 'milling_admin':
    case 'milling_production':
    case 'milling_support':
      return '/milling/dashboard'
    default:
      return '/dashboard'
  }
}

// Milling-centre accounts are third-party partners: they get their own portal and a narrow set of
// shared endpoints — NOT the general /api/cases surface, offers, tutorials or preference forms.
// (The one case endpoint they use is /api/cases/<uuid>; the handler additionally checks assignment.)
// File downloads: /api/cases/files serves them only files of cases assigned to their centre (GET only).
// Support: the centre's own conversations; the support handlers scope every query to the centre.
const MILLING_SHARED_PATHS = [
  '/auth/verify', '/auth/reset-password', '/auth/forgot-password',
  '/profile', '/api/profile', '/notifications', '/api/notifications',
  '/api/notification-preferences', '/api/sidebar-badges', '/api/live', '/api/support',
]
const CASE_FILES_PATH = '/api/cases/files'
const CASE_DETAIL_PATH = /^\/api\/cases\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isAllowedMillingPath(pathname: string): boolean {
  return (
    pathname.startsWith('/milling') ||
    pathname.startsWith('/api/milling') ||
    CASE_DETAIL_PATH.test(pathname) ||
    pathname === CASE_FILES_PATH ||
    MILLING_SHARED_PATHS.some((p) => pathname === p || pathname.startsWith(p + '/'))
  )
}

function isAllowedPath(role: string | undefined, pathname: string, createdBy: string | null | undefined): boolean {
  if (role === 'milling_admin' || role === 'milling_production' || role === 'milling_support') {
    return isAllowedMillingPath(pathname)
  }
  // Designers have no support access (support-system.md, decision D10); the handlers refuse them too
  if (role === 'designer' && pathname.startsWith('/api/support')) return false

  // Publicly accessible paths for logged in users (must be checked before role check)
  if (
    pathname === '/auth/verify' ||
    pathname === '/auth/reset-password' ||
    pathname === '/auth/forgot-password' ||
    pathname.startsWith('/profile') ||
    pathname.startsWith('/api/profile') ||
    pathname.startsWith('/api/preference-forms') ||
    pathname.startsWith('/client/preferences') ||
    pathname.startsWith('/api/user') ||
    pathname.startsWith('/api/support') ||
    pathname.startsWith('/api/offers') ||
    pathname.startsWith('/api/tutorials') ||
    pathname.startsWith('/admin/sign-up') ||
    pathname.startsWith('/api/cases') ||
    pathname.startsWith('/notifications') ||
    pathname.startsWith('/admin/notifications') ||
    pathname.startsWith('/api/notifications') ||
    pathname.startsWith('/api/notification-preferences') ||
    pathname.startsWith('/api/sidebar-badges') ||
    pathname === '/api/live' ||
    pathname === '/api/live/presence'
  )
    return true

  if (!role) return false

  // A lab saves its own name, phone and address here. The handler refuses any record but the person's own, and
  // only takes role and status from an admin. Nothing below it (credentials) and not the list.
  if ((role === 'client' || role === 'subuser') && /^\/api\/admin\/members\/[0-9a-f-]{36}$/i.test(pathname)) return true

  switch (role) {
    case 'admin':
      return (
        pathname.startsWith('/admin') ||
        pathname.startsWith('/api/admin') ||
        pathname.startsWith('/api/billing') ||
        pathname.startsWith('/api/service-pricing') ||
        pathname.startsWith('/api/tutorials') ||
        pathname.startsWith('/api/offers') ||
        pathname.startsWith('/api/preference-forms')
      )
    case 'client':
      return pathname.startsWith('/client') || pathname.startsWith('/api/client') || pathname.startsWith('/api/support') || pathname.startsWith('/api/tutorials') || pathname.startsWith('/api/offers') || pathname.startsWith('/client/preferences') || pathname.startsWith('/api/preference-forms')
    case 'subuser':
      return (
        (pathname.startsWith('/client') && !pathname.startsWith('/client/billing')) ||
        (pathname.startsWith('/api/client') && !pathname.startsWith('/api/client/billing')) ||
        pathname.startsWith('/api/support') ||
        pathname.startsWith('/api/tutorials') ||
        pathname.startsWith('/api/offers') ||
        pathname.startsWith('/client/preferences') ||
        pathname.startsWith('/api/preference-forms')
      )
    case 'qc':
      return (
        pathname.startsWith('/dashboard') ||
        pathname.startsWith('/cases') ||
        pathname.startsWith('/case') ||
        pathname.startsWith('/analytics') ||
        pathname === '/support' ||
        pathname.startsWith('/api/admin/members') ||
        pathname === '/api/admin/clients/options' ||
        pathname.startsWith('/api/admin/milling') ||
        pathname.startsWith('/api/tutorials') ||
        pathname.startsWith('/api/offers')
      )
    // Designers have no support access (support-system.md, decision D10)
    case 'designer':
      return (
        pathname.startsWith('/dashboard') ||
        pathname.startsWith('/cases') ||
        pathname.startsWith('/case') ||
        pathname.startsWith('/analytics') ||
        pathname.startsWith('/api/admin/members') ||
        pathname === '/api/admin/clients/options' ||
        pathname.startsWith('/api/admin/milling') ||
        pathname.startsWith('/api/tutorials') ||
        pathname.startsWith('/api/offers')
      )
    case 'account_manager':
    case 'consultant':
      return (
        pathname.startsWith('/dashboard') ||
        pathname.startsWith('/cases') ||
        pathname.startsWith('/case') ||
        pathname.startsWith('/analytics') ||
        pathname === '/support' ||
        pathname.startsWith('/api/admin/members') ||
        pathname === '/api/admin/clients/options' ||
        pathname.startsWith('/api/tutorials') ||
        pathname.startsWith('/api/offers')
      )
    default:
      return false
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}

export default proxy
