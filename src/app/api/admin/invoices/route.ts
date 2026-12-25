import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/src/db'
import { cases } from '@/src/db/schema/case'
import { invoices } from '@/src/db/schema/invoice'
import { profiles } from '@/src/db/schema/profile'
import { eq, desc, inArray } from 'drizzle-orm'
import { createClient } from '@/src/lib/supabase/server'
import {
  buildInvoiceItems,
  computeAdjustment,
  computeTotal,
  generateInvoiceNumber,
  formatInvoiceRow,
} from '@/src/lib/invoice'
import type { AdjustmentType } from '@/src/db/schema/invoice'
import { getCachedData, setCachedData, invalidateInvoiceCache } from '@/src/lib/redis-cache'
import { isBillable } from '@/src/lib/case-rules'
import { logActivity } from '@/src/lib/activity-log'
import { lightLabBadge, lightStaffBadge } from '@/src/lib/live/publish'

const INVOICE_TTL = 1800 // 30 minutes

async function requireAdmin() {
  const supabase = await createClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const [profile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1)
  if (!profile || profile.role !== 'admin') {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { profile }
}

// GET /api/admin/invoices — list all invoices with client info
export async function GET() {
  try {
    const auth = await requireAdmin()
    if ('error' in auth) return auth.error

    const cacheKey = 'invoices:admin:all'
    const cached = await getCachedData<ReturnType<typeof formatInvoiceRow>[]>(cacheKey)
    if (cached) return NextResponse.json(cached)

    const rows = await db
      .select()
      .from(invoices)
      .orderBy(desc(invoices.createdAt))

    const clientIds = [...new Set(rows.map((r) => r.clientId))]
    const clientRows = clientIds.length
      ? await db.select().from(profiles).where(
          clientIds.length === 1
            ? eq(profiles.id, clientIds[0])
            : eq(profiles.role, 'client') // fallback, filtered below
        )
      : []

    const clientMap = new Map(clientRows.map((c) => [c.id, c]))

    const result = rows.map((inv) => {
      const client = clientMap.get(inv.clientId)
      if (!client) return null
      return formatInvoiceRow(inv, client)
    }).filter(Boolean)

    await setCachedData(cacheKey, result, INVOICE_TTL)
    return NextResponse.json(result)
  } catch (err) {
    console.error('[api/admin/invoices GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST /api/admin/invoices — create and persist an invoice
export async function POST(req: NextRequest) {
  try {
    const auth = await requireAdmin()
    if ('error' in auth) return auth.error

    const body = await req.json()
    const {
      clientId,
      startDate,
      endDate,
      caseIds,
      taxType = 'percent',
      taxValue = 0,
      discountType = 'percent',
      discountValue = 0,
      extraChargesType = 'percent',
      extraChargesValue = 0,
      remarks = null,
      termsOfPayment = '7 Days',
    } = body

    if (!clientId || !startDate || !endDate) {
      return NextResponse.json(
        { error: 'clientId, startDate and endDate are required' },
        { status: 400 }
      )
    }

    if (!Array.isArray(caseIds) || caseIds.length === 0) {
      return NextResponse.json({ error: 'Select at least one case' }, { status: 400 })
    }

    // Verify client exists
    const [client] = await db.select().from(profiles).where(eq(profiles.id, clientId)).limit(1)
    if (!client) return NextResponse.json({ error: 'Client not found' }, { status: 404 })

    const selected = await db.select().from(cases).where(inArray(cases.id, caseIds))
    const notBillable = selected.filter((c) => c.clientId !== clientId || !isBillable(c))
    if (selected.length !== new Set(caseIds).size || notBillable.length) {
      return NextResponse.json({
        error: notBillable.length
          ? `Not ready to bill: ${notBillable.map((c) => c.caseNumber).join(', ')}. Design Only cases are billed once approved, milled cases once delivered, and cancelled cases only with a charge.`
          : 'Some of the selected cases no longer exist',
      }, { status: 400 })
    }

    // Build aggregated line items
    const { items, subtotal } = await buildInvoiceItems(clientId, caseIds)
    if (!items.length) {
      return NextResponse.json(
        { error: 'Could not price any of the selected cases' },
        { status: 422 }
      )
    }

    // Compute adjustments
    const taxAmt = computeAdjustment(subtotal, Number(taxValue), taxType as AdjustmentType)
    const discountAmt = computeAdjustment(subtotal, Number(discountValue), discountType as AdjustmentType)
    const extraAmt = computeAdjustment(subtotal, Number(extraChargesValue), extraChargesType as AdjustmentType)
    const total = computeTotal(subtotal, taxAmt, discountAmt, extraAmt)

    const invoiceNumber = await generateInvoiceNumber()

    const [saved] = await db
      .insert(invoices)
      .values({
        invoiceNumber,
        clientId,
        startDate,
        endDate,
        items,
        caseIds,
        subtotal: String(subtotal),
        taxType,
        taxValue: String(taxValue),
        taxAmount: String(taxAmt),
        discountType,
        discountValue: String(discountValue),
        discountAmount: String(discountAmt),
        extraChargesType,
        extraChargesValue: String(extraChargesValue),
        extraChargesAmount: String(extraAmt),
        total: String(total),
        status: 'pending',
        remarks: remarks || null,
        termsOfPayment,
        createdBy: auth.profile.id,
      })
      .returning()

    await invalidateInvoiceCache(clientId, saved.id)
    await Promise.all([lightStaffBadge('billing'), lightLabBadge(clientId, 'billing')])

    await logActivity({
      actor: auth.profile,
      action: 'invoice.created',
      details: {
        invoiceId: saved.id,
        invoiceNumber: saved.invoiceNumber,
        clientId,
        caseCount: caseIds.length,
        subtotal: String(subtotal),
        total: String(total),
      },
    }).catch((err) => console.error('[invoice.created logActivity]', err))

    return NextResponse.json(formatInvoiceRow(saved, client), { status: 201 })
  } catch (err) {
    console.error('[api/admin/invoices POST]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
