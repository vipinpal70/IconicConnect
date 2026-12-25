/**
 * src/app/api/billing/route.ts
 * Purpose: Returns all dynamic invoices overview by grouping completed cases by client and month.
 * Authors: Antigravity AI
 */

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { eq, inArray } from 'drizzle-orm'
import { createClient } from '@/src/lib/supabase/server'
import { mapCaseToPricingInput, calculateCasePrice } from '@/src/lib/pricing'
import { chargeShare, isBillable } from '@/src/lib/case-rules'
import { getCachedData, setCachedData } from '@/src/lib/redis-cache'

const BILLING_ALL_KEY = 'billing:all'
const BILLING_TTL = 1800 // 30 minutes

export async function GET(req: NextRequest) {
  try {
    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Verify admin role
    const [adminProfile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1)
    if (!adminProfile || adminProfile.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const cached = await getCachedData<unknown[]>(BILLING_ALL_KEY)
    if (cached) return NextResponse.json(cached)

    // Everything that can be billed (see isBillable)
    const completedCases = (await db.select()
      .from(cases)
      .where(inArray(cases.status, ['approved', 'delivered', 'cancelled']))
      .orderBy(cases.createdAt)).filter(isBillable)

    // Fetch all clients to map their names
    const clients = await db.select().from(profiles).where(eq(profiles.role, 'client'))
    const clientMap = new Map(clients.map(c => [c.id, c.labName || c.fullName || 'Unknown Client']))

    // Group cases by clientId and month
    const groups: Record<string, { clientId: string, monthKey: string, cases: typeof completedCases }> = {}

    for (const c of completedCases) {
      if (!c.clientId) continue
      const date = new Date(c.createdAt)
      const monthKey = date.toLocaleString('en-US', { month: 'long', year: 'numeric' }) // e.g. "May 2026"
      const groupKey = `${c.clientId}_${monthKey}`

      if (!groups[groupKey]) {
        groups[groupKey] = {
          clientId: c.clientId,
          monthKey,
          cases: []
        }
      }
      groups[groupKey].cases.push(c)
    }

    // Build invoices array
    const invoices = Object.values(groups).map((group) => {
      const clientName = clientMap.get(group.clientId) || 'Unknown Client'
      const caseCount = group.cases.length
      
      // Calculate amount
      let amount = 0
      for (const c of group.cases) {
        const pricingInput = mapCaseToPricingInput(c.category || '', c.subTypeData)
        if (pricingInput) {
          amount += calculateCasePrice(pricingInput) * chargeShare(c)
        }
      }

      // Format month key for short id e.g. "INV-2026-05"
      const date = new Date(group.cases[0].createdAt)
      const year = date.getFullYear()
      const month = String(date.getMonth() + 1).padStart(2, '0')
      const id = `INV-${year}-${month}-${group.clientId.slice(0, 4)}`

      // Status logic: current month is Pending, previous months are Paid
      const now = new Date()
      const isCurrentMonth = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()
      const status = isCurrentMonth ? 'Pending' : 'Paid'

      return {
        id,
        clientId: group.clientId,
        client: clientName,
        month: group.monthKey,
        caseCount,
        amount,
        status
      }
    })

    await setCachedData(BILLING_ALL_KEY, invoices, BILLING_TTL)
    return NextResponse.json(invoices)
  } catch (err) {
    console.error('[api/billing GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
