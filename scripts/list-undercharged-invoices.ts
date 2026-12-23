import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { asc, eq } from 'drizzle-orm'
import { db } from '../src/db'
import { cases, clientPriceList, invoiceCases, invoices, profiles, serviceCatalog } from '../src/db/schema'
import { checkInvoice, type BilledCase, type InvoiceCheck } from '../src/lib/undercharged-invoices'

/**
 * Lists the invoices that charged too little (or too much) because some products were billed under another product's
 * name. See src/lib/undercharged-invoices.ts. Only reads: it runs in a read-only transaction and changes no invoice.
 *
 * The correct price is the lab's price TODAY (its own, or else the default), because old prices are not kept.
 *
 * Usage:
 *   npm run billing:undercharged
 *   npm run billing:undercharged -- --csv ./undercharged.csv     (also writes a spreadsheet file)
 */

const csvFlag = process.argv.indexOf('--csv')
const csvPath = csvFlag === -1 ? null : process.argv[csvFlag + 1]
if (csvFlag !== -1 && (!csvPath || csvPath.startsWith('--'))) {
  console.error('--csv needs a file name, for example: --csv ./undercharged.csv')
  process.exit(1)
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set')
  process.exit(1)
}

type Row = {
  number: string
  lab: string
  date: string
  status: string
  total: number
  check: Exclude<InvoiceCheck, { result: 'fine' }>
  alsoOn: string[]
}

const usd = (n: number) => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`
const difference = (r: Row) => (r.check.result === 'wrong' ? r.check.totalDifference : 0)
const describe = (r: Row) => r.check.result === 'check'
  ? r.check.reason
  : r.check.lines.map((l) => `${l.product}: ${l.units} x ${usd(l.correct)}, charged ${usd(l.charged)} as "${l.chargedAs}"`).join('; ')

async function load() {
  return db.transaction(async (tx) => ({
    invoices: await tx
      .select({ invoice: invoices, labName: profiles.labName, fullName: profiles.fullName })
      .from(invoices).innerJoin(profiles, eq(profiles.id, invoices.clientId)).orderBy(asc(invoices.createdAt)),
    cases: await tx
      .select({
        invoiceId: invoiceCases.invoiceId, caseNumber: cases.caseNumber, category: cases.category, subTypeData: cases.subTypeData,
      })
      .from(invoiceCases).innerJoin(cases, eq(cases.id, invoiceCases.caseId)).orderBy(asc(cases.caseNumber)),
    catalog: await tx.select().from(serviceCatalog),
    labPrices: await tx
      .select({ clientId: clientPriceList.clientId, catalogItemId: clientPriceList.catalogItemId, price: clientPriceList.price })
      .from(clientPriceList),
  }), { accessMode: 'read only', isolationLevel: 'repeatable read' })
}

function print(title: string, rows: Row[]) {
  console.log(`\n=== ${title}: ${rows.length} ===`)
  for (const r of rows) {
    const amount = r.check.result === 'wrong' ? `  ${usd(Math.abs(difference(r)))}` : ''
    console.log(`\n${r.number}  ${r.lab}  ${r.date}  ${r.status}  total ${usd(r.total)}${amount}`)
    console.log(`  ${describe(r)}`)
    console.log(`  Cases: ${r.check.caseNumbers.join(', ')}`)
    if (r.alsoOn.length) console.log(`  Some of these cases are also on: ${r.alsoOn.join(', ')}`)
  }
}

function writeCsv(file: string, groups: [string, Row[]][]) {
  // A leading quote stops a spreadsheet from running a name such as "=..." as a formula
  const cell = (v: string | number) =>
    `"${(typeof v === 'string' ? v.replace(/^(?=[=+\-@\t\r])/, "'") : v.toFixed(2)).replace(/"/g, '""')}"`
  const lines = groups.flatMap(([kind, rows]) => rows.map((r) => [
    kind, r.number, r.lab, r.date, r.status, r.total,
    r.check.result === 'wrong' ? r.check.subtotalDifference : '', r.check.result === 'wrong' ? r.check.totalDifference : '',
    describe(r), r.check.caseNumbers.join(', '), r.alsoOn.join(', '),
  ].map(cell).join(',')))
  const header = ['Result', 'Invoice', 'Lab', 'Date', 'Status', 'Invoice total', 'Subtotal difference', 'Total difference', 'Details', 'Cases', 'Cases also on']
  fs.writeFileSync(path.resolve(file), '\uFEFF' + [header.map(cell).join(','), ...lines].join('\r\n') + '\r\n', 'utf8')
}

async function main() {
  const { host, pathname } = new URL(process.env.DATABASE_URL!)
  console.log(`Reading ${host}${pathname} (read-only)`)
  const data = await load()

  const casesOf = new Map<string, BilledCase[]>()
  const invoicesOf = new Map<string, string[]>()
  const numberOf = new Map(data.invoices.map((r) => [r.invoice.id, r.invoice.invoiceNumber]))
  for (const c of data.cases) {
    casesOf.set(c.invoiceId, [...(casesOf.get(c.invoiceId) ?? []), c])
    invoicesOf.set(c.caseNumber, [...(invoicesOf.get(c.caseNumber) ?? []), numberOf.get(c.invoiceId) ?? c.invoiceId])
  }
  const labPrice = new Map(data.labPrices.map((p) => [`${p.clientId}:${p.catalogItemId}`, p.price]))

  const rows: Row[] = []
  let withoutCases = 0
  for (const { invoice, labName, fullName } of data.invoices) {
    const billed = casesOf.get(invoice.id)
    if (!billed) { withoutCases++; continue }
    const prices = new Map(data.catalog.map((s) =>
      [`${s.category} - ${s.subCategory}`, Number(labPrice.get(`${invoice.clientId}:${s.id}`) ?? s.defaultPrice)]))
    const check = checkInvoice({
      ...invoice,
      items: invoice.items ?? [],
      subtotal: Number(invoice.subtotal),
      taxValue: Number(invoice.taxValue),
      discountValue: Number(invoice.discountValue),
      extraChargesValue: Number(invoice.extraChargesValue),
    }, billed, prices)
    if (check.result === 'fine') continue
    rows.push({
      number: invoice.invoiceNumber,
      lab: labName || fullName || invoice.clientId,
      date: invoice.createdAt.toISOString().slice(0, 10),
      status: invoice.status,
      total: Number(invoice.total),
      check,
      alsoOn: [...new Set(check.caseNumbers.flatMap((n) => invoicesOf.get(n) ?? []))].filter((n) => n !== invoice.invoiceNumber),
    })
  }

  const under = rows.filter((r) => difference(r) > 0)
  const over = rows.filter((r) => difference(r) < 0)
  const byHand = rows.filter((r) => r.check.result === 'check')
  const same = rows.length - under.length - over.length - byHand.length
  print('Undercharged', under)
  print('Overcharged', over)
  print('Check by hand', byHand)

  const sum = (list: Row[]) => usd(Math.abs(list.reduce((t, r) => t + difference(r), 0)))
  const split = (list: Row[]) => `${sum(list)} on ${list.length} invoice(s)` +
    ` (paid ${sum(list.filter((r) => r.status === 'paid'))}, pending ${sum(list.filter((r) => r.status !== 'paid'))})`
  const labs = new Map<string, number>()
  for (const r of under) labs.set(r.lab, (labs.get(r.lab) ?? 0) + difference(r))

  console.log(`\n=== Summary of ${data.invoices.length} invoice(s) ===`)
  console.log(`Undercharged: ${split(under)}`)
  for (const [lab, amount] of [...labs].sort((a, b) => b[1] - a[1])) console.log(`  ${lab}: ${usd(amount)}`)
  console.log(`Overcharged: ${split(over)}`)
  console.log(`Check by hand: ${byHand.length}`)
  if (same) console.log(`Billed under the wrong name, but for the right amount: ${same}`)
  if (withoutCases) console.log(`Not checked, no cases linked: ${withoutCases}`)
  console.log("Amounts include each invoice's tax, discount and extra charges, and use today's prices.")

  if (csvPath) {
    writeCsv(csvPath, [['Undercharged', under], ['Overcharged', over], ['Check by hand', byHand]])
    console.log(`Saved ${path.resolve(csvPath)}`)
  }
  process.exit(0)
}

main().catch((err) => {
  console.error('Failed:', err)
  process.exit(1)
})
