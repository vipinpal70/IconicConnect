import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/src/db'
import { invoices } from '@/src/db/schema/invoice'
import { cases } from '@/src/db/schema/case'
import { profiles } from '@/src/db/schema/profile'
import { serviceCatalog, clientPriceList } from '@/src/db/schema/price-list'
import { eq, inArray } from 'drizzle-orm'
import { createClient } from '@/src/lib/supabase/server'
import { hasModelAddOn } from '@/src/lib/case-hierarchy'

// ── CSV helpers ────────────────────────────────────────────────────────────────

function cell(value: string | number | null | undefined): string {
  const s = String(value ?? '')
  return s.includes(',') || s.includes('"') || s.includes('\n')
    ? `"${s.replace(/"/g, '""')}"`
    : s
}

function row(...values: (string | number | null | undefined)[]): string {
  return values.map(cell).join(',')
}

// ── Price helpers ──────────────────────────────────────────────────────────────
// Keyed by category:subCategory:serviceType — service_catalog has one row per
// serviceType for the same category/subCategory (Design vs Design+Milling),
// so a plain category:subCategory key would collide between the two.

function buildPriceMap(
  catalogItems: { category: string; subCategory: string; serviceType: string; defaultPrice: string }[],
  clientPrices: { category: string; subCategory: string; serviceType: string; price: string }[]
) {
  const def = new Map<string, number>()
  for (const c of catalogItems) def.set(`${c.category}:${c.subCategory}:${c.serviceType}`, parseFloat(c.defaultPrice))

  const cli = new Map<string, number>()
  for (const c of clientPrices) cli.set(`${c.category}:${c.subCategory}:${c.serviceType}`, parseFloat(c.price))

  return (cat: string, sub: string, serviceType: string) =>
    cli.get(`${cat}:${sub}:${serviceType}`) ?? def.get(`${cat}:${sub}:${serviceType}`) ?? 0
}

// ── Per-case extraction ────────────────────────────────────────────────────────

type CaseRow = {
  caseNumber: string
  category: string
  subType: string
  serviceType: 'design_only' | 'design_milling' | 'milling_only'
  selection: string
  units: number
  unitsLabel: string
  modelRequired: string
  unitPrice: number
  modelPrice: number
  caseTotal: number
}

function extractCaseRow(
  c: { caseNumber: string | null; category: string | null; subTypeData: unknown; clientId: string; serviceType: string | null },
  getPrice: (cat: string, sub: string, serviceType: string) => number
): CaseRow {
  const d = (c.subTypeData as Record<string, unknown>) ?? {}
  const cat = (c.category ?? '').toLowerCase().trim()
  const serviceType: 'design_only' | 'design_milling' | 'milling_only' =
    c.serviceType === 'design_milling' || c.serviceType === 'milling_only' ? c.serviceType : 'design_only'
  const modelRequired = hasModelAddOn(c.category, d)
  let modelPrice = modelRequired ? getPrice('Model', '3D Model', serviceType) : 0

  const archStr = String(d.arch || d.caseType2 || 'Upper').toLowerCase()
  const archCount = archStr.includes('both') || archStr.includes('full') ? 2 : 1

  let subType = '—'
  let selection = '—'
  let units = 0
  let unitPrice = 0
  let isArchBased = false

  if (cat === 'crown & bridge' || cat === 'crown & bridges') {
    subType = String(d.sub_category || d.subCategory || d.caseType || 'Crown')
    const teeth = Array.isArray(d.teeth) ? (d.teeth as number[]) : []
    selection = teeth.length ? teeth.map((t) => `#${t}`).join(', ') : '—'
    units = teeth.length
    unitPrice = getPrice('Crown & Bridge', subType, serviceType)
  } else if (cat === 'implant' || cat === 'implants') {
    const implantSub = String(d.sub_category || d.subCategory || d.caseType1 || 'Ti-Base')
    const cbType = String(d.caseType2 || '')
    subType = cbType && cbType !== 'None' ? `${implantSub} - ${cbType}` : implantSub

    const impTeeth = Array.isArray(d.teeth) ? (d.teeth as number[]) : []
    const cbTeeth = Array.isArray(d.crownBridgeTeeth) ? (d.crownBridgeTeeth as number[]) : []
    const impParts = impTeeth.map((t) => `Imp:#${t}`)
    const cbParts = cbTeeth.map((t) => `CB:#${t}`)
    selection = [...impParts, ...cbParts].join(', ') || '—'
    units = impTeeth.length + cbTeeth.length
    const impPrice = impTeeth.length * getPrice('Implants', implantSub, serviceType)
    const cbPrice = cbTeeth.length > 0 && cbType && cbType !== 'None'
      ? cbTeeth.length * getPrice('Crown & Bridge', cbType, serviceType)
      : 0
    unitPrice = units > 0 ? parseFloat(((impPrice + cbPrice) / units).toFixed(2)) : 0
  } else if (cat === 'implant bars') {
    const cbType = String(d.caseType2 || '')
    const arch = String(d.arch || '')
    subType = [arch, cbType && cbType !== 'None' ? cbType : ''].filter(Boolean).join(' - ') || 'Implant Bars'
    const barTeeth = Array.isArray(d.teeth) ? (d.teeth as number[]) : []
    const cbTeeth = Array.isArray(d.crownBridgeTeeth) ? (d.crownBridgeTeeth as number[]) : []
    selection = [...barTeeth.map((t) => `Bar:#${t}`), ...cbTeeth.map((t) => `CB:#${t}`)].join(', ') || '—'
    units = barTeeth.length + cbTeeth.length
    const barP = barTeeth.length * getPrice('Implant Bars', 'Implant Bars', serviceType)
    const cbP = cbTeeth.length > 0 && cbType && cbType !== 'None' ? cbTeeth.length * getPrice('Crown & Bridge', cbType, serviceType) : 0
    unitPrice = units > 0 ? parseFloat(((barP + cbP) / units).toFixed(2)) : 0
  } else if (cat === 'appliances' || cat === 'appliance') {
    subType = String(d.appliance_type || d.applianceType || d.caseType1 || 'Night Guards')
    selection = String(d.arch || d.caseType2 || 'Upper')
    units = archCount
    unitPrice = getPrice('Appliances', subType, serviceType)
    isArchBased = true
  } else if (cat === 'denture' || cat === 'dentures') {
    subType = String(d.sub_category || d.subCategory || d.caseType1 || 'Full Denture')
    selection = String(d.arch || d.caseType2 || 'Upper')
    units = archCount
    unitPrice = getPrice('Dentures', subType, serviceType)
    isArchBased = true
  } else if (cat === 'cosmetics' || cat === 'cosmetic') {
    subType = String(d.sub_category || d.subCategory || d.caseType || d.caseType1 || 'Veneers')
    selection = String(d.arch || d.caseType2 || 'Upper')
    units = archCount
    unitPrice = getPrice('Cosmetics', subType, serviceType)
    isArchBased = true
  } else if (cat === '3d model') {
    // Distinct from the "Model Required?" add-on above (never both on the
    // same case) — Die scales with teeth, Articulator/Drain Holes are flat.
    subType = String(d.caseType1 || 'Full Arch Model')
    const teeth = Array.isArray(d.teeth) ? (d.teeth as number[]) : []
    const die = String(d.die).toLowerCase() === 'yes'
    const articulator = String(d.articulator).toLowerCase() === 'yes'
    const drainHoles = String(d.drainHoles).toLowerCase() === 'yes'

    selection = die && teeth.length ? teeth.map((t) => `#${t}`).join(', ') : '—'
    units = 1
    unitPrice = getPrice('3D Model', subType, serviceType)

    const dieCharge = die ? teeth.length * getPrice('3D Model', 'Die', serviceType) : 0
    const articulatorCharge = articulator ? getPrice('3D Model', 'Articulator', serviceType) : 0
    const drainHolesCharge = drainHoles ? getPrice('3D Model', 'Drain Holes', serviceType) : 0
    modelPrice = dieCharge + articulatorCharge + drainHolesCharge

    const addOns = [die && 'Die', articulator && 'Articulator', drainHoles && 'Drain Holes'].filter(Boolean).join(', ')
    if (addOns) subType = `${subType} (+${addOns})`
  }

  const unitsLabel = isArchBased
    ? `${units} arch${units !== 1 ? 'es' : ''}`
    : `${units} unit${units !== 1 ? 's' : ''}`

  const caseTotal = parseFloat((units * unitPrice + modelPrice).toFixed(2))

  return {
    caseNumber: c.caseNumber ?? '—',
    category: c.category ?? '—',
    subType,
    serviceType,
    selection,
    units,
    unitsLabel,
    modelRequired: modelRequired ? 'Yes' : 'No',
    unitPrice,
    modelPrice,
    caseTotal,
  }
}

// ── Route ──────────────────────────────────────────────────────────────────────

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const supabase = await createClient()
    const { data: { user }, error } = await supabase.auth.getUser()
    if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const [adminProfile] = await db.select().from(profiles).where(eq(profiles.id, user.id)).limit(1)
    if (!adminProfile || adminProfile.role !== 'admin') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const { id } = await params
    const [inv] = await db.select().from(invoices).where(eq(invoices.id, id)).limit(1)
    if (!inv) return NextResponse.json({ error: 'Invoice not found' }, { status: 404 })

    const [client] = await db.select().from(profiles).where(eq(profiles.id, inv.clientId)).limit(1)
    const clientName = client?.labName || client?.fullName || client?.email || '—'

    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    const caseIds = (inv.caseIds as string[] | null) ?? []

    let csvLines: string[] = []

    // ── Header block ──
    csvLines.push(row('Invoice Number', inv.invoiceNumber))
    csvLines.push(row('Client', clientName))
    csvLines.push(row('Period', `${inv.startDate} to ${inv.endDate}`))
    csvLines.push(row('Generated', today))
    csvLines.push('')

    if (caseIds.length > 0) {
      // ── Per-case mode ──
      const [caseRows, catalogItems, clientPriceRows] = await Promise.all([
        db.select().from(cases).where(inArray(cases.id, caseIds)),
        db.select({
          category: serviceCatalog.category,
          subCategory: serviceCatalog.subCategory,
          serviceType: serviceCatalog.serviceType,
          defaultPrice: serviceCatalog.defaultPrice,
        }).from(serviceCatalog).where(eq(serviceCatalog.isActive, true)),
        db.select({
          category: serviceCatalog.category,
          subCategory: serviceCatalog.subCategory,
          serviceType: serviceCatalog.serviceType,
          price: clientPriceList.price,
        })
          .from(clientPriceList)
          .innerJoin(serviceCatalog, eq(clientPriceList.catalogItemId, serviceCatalog.id))
          .where(eq(clientPriceList.clientId, inv.clientId)),
      ])

      const getPrice = buildPriceMap(catalogItems, clientPriceRows)

      csvLines.push(row('Case Number', 'Category', 'Sub-Type', 'Service Type', 'Teeth / Arch Selection', 'Units / Arches', 'Model Required', 'Unit Price ($)', 'Case Total ($)'))

      let grandTotal = 0
      for (const c of caseRows) {
        const r = extractCaseRow(
          { caseNumber: c.caseNumber, category: c.category, subTypeData: c.subTypeData, clientId: c.clientId, serviceType: c.serviceType },
          getPrice
        )
        csvLines.push(row(
          r.caseNumber,
          r.category,
          r.subType,
          r.serviceType === 'design_milling' ? 'Design + Milling' : r.serviceType === 'milling_only' ? 'Milling Only' : 'Design',
          r.selection,
          r.unitsLabel,
          r.modelRequired,
          r.unitPrice.toFixed(2),
          r.caseTotal.toFixed(2)
        ))
        grandTotal += r.caseTotal
      }

      csvLines.push('')
      csvLines.push(row('', '', '', '', '', '', '', 'Grand Total', grandTotal.toFixed(2)))
    } else {
      // ── Fallback: aggregated items from invoice ──
      csvLines.push(row('Note: Individual case data not available for this invoice (older invoice format).'))
      csvLines.push('')
      csvLines.push(row('Service', 'Qty', 'Unit Price ($)', 'Total ($)'))
      const items = inv.items as Array<{ description: string; qty: number; unitPrice: number; totalPrice: number }> ?? []
      for (const item of items) {
        csvLines.push(row(item.description, item.qty, item.unitPrice.toFixed(2), item.totalPrice.toFixed(2)))
      }
      csvLines.push('')
      csvLines.push(row('', '', 'Subtotal', parseFloat(String(inv.subtotal)).toFixed(2)))
      csvLines.push(row('', '', 'Total', parseFloat(String(inv.total)).toFixed(2)))
    }

    const csv = csvLines.join('\n')
    const filename = `${inv.invoiceNumber}-case-sheet.csv`

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[admin/invoices/[id]/case-sheet GET]', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
