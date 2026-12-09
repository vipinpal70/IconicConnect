/**
 * One-time move of files still kept in Supabase Storage into R2, before Supabase is switched off.
 *
 * Older uploads (the legacy single-file case upload, POST /api/cases/[id]/files, and the milling portal's
 * design and production uploads) were stored in Supabase Storage and saved as Supabase public URLs. This
 * copies each one to R2 under its case's lab folder and points every record at the usual proxy URL
 * (/api/cases/files?labName=…&fileName=…), so the file is served and access-checked like any other.
 *
 *   npx tsx scripts/move-supabase-storage-to-r2.ts            dry run: lists what would move, changes nothing
 *   npx tsx scripts/move-supabase-storage-to-r2.ts --apply    copies to R2 and rewrites the records
 *
 * Needs DATABASE_URL, the R2_* variables and NEXT_PUBLIC_SUPABASE_URL (to recognise and fetch the links).
 * SUPABASE_SERVICE_ROLE_KEY is used only if the bucket is not public. Supabase is only ever READ: nothing
 * is deleted there, so a failed run can simply be repeated (rows already moved no longer match).
 * Each file is copied to R2 first and its records updated after, in one transaction; a copy whose update
 * fails is an unreferenced object that the orphan sweep removes.
 */
import 'dotenv/config'
import postgres from 'postgres'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { storageFolder } from '../src/lib/security/storage-rules'
import { uploadStorageName } from '../src/lib/case-file-keys'

const APPLY = process.argv.includes('--apply')

const DATABASE_URL = process.env.DATABASE_URL
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const R2_BUCKET = process.env.R2_BUCKET
if (!DATABASE_URL) throw new Error('DATABASE_URL is not set')
if (!SUPABASE_URL) throw new Error('NEXT_PUBLIC_SUPABASE_URL is not set: it is needed to recognise and fetch the old links')
if (!R2_BUCKET || !process.env.R2_ACCOUNT_ID) throw new Error('R2_BUCKET / R2_ACCOUNT_ID are not set')

const prefix = `${new URL(SUPABASE_URL).origin}/storage/v1/object/`
const sql = postgres(DATABASE_URL, { max: 1, prepare: false })
const r2 = new S3Client({
  region: 'auto',
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID!, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY! },
  requestChecksumCalculation: 'WHEN_REQUIRED',
  responseChecksumValidation: 'WHEN_REQUIRED',
})

/** Every column that stores a file link, with the case it belongs to and the file's name when there is one. */
const SOURCES = [
  { table: 'case_files', column: 'file_url', caseId: 'case_id', name: 'file_name' },
  { table: 'case_preview_files', column: 'file_url', caseId: 'case_id', name: 'file_name' },
  { table: 'case_reference_files', column: 'file_url', caseId: 'case_id', name: 'file_name' },
  { table: 'case_hold_files', column: 'file_url', caseId: 'case_id', name: 'file_name' },
  { table: 'chat_messages', column: 'file_url', caseId: 'case_id', name: 'file_name' },
  { table: 'cases', column: 'output_file', caseId: 'id', name: null },
  { table: 'cases', column: 'preview_file', caseId: 'id', name: null },
  { table: 'cases', column: 'teeth_library_file_url', caseId: 'id', name: null },
] as const

type Found = { url: string; caseId: string; fileName: string | null; source: string }

async function columnsOf(table: string): Promise<Set<string>> {
  const rows = await sql<{ column_name: string }[]>`
    select column_name from information_schema.columns where table_schema = 'public' and table_name = ${table}`
  return new Set(rows.map((r) => r.column_name))
}

async function findLinks(): Promise<Found[]> {
  const found: Found[] = []
  for (const s of SOURCES) {
    const cols = await columnsOf(s.table)
    if (!cols.has(s.column) || !cols.has(s.caseId)) continue
    const nameExpr = s.name && cols.has(s.name) ? sql(s.name) : sql`null`
    const rows = await sql<{ url: string; case_id: string; file_name: string | null }[]>`
      select ${sql(s.column)} as url, ${sql(s.caseId)} as case_id, ${nameExpr} as file_name
      from ${sql(s.table)}
      where ${sql(s.column)} like ${prefix + '%'} and ${sql(s.caseId)} is not null`
    for (const r of rows) found.push({ url: r.url, caseId: r.case_id, fileName: r.file_name, source: `${s.table}.${s.column}` })
  }
  return found
}

/** The public URL first; with the service key, the authenticated path for a private bucket. */
async function download(url: string): Promise<{ body: Buffer; type: string } | { error: string }> {
  const attempts: Array<[string, Record<string, string>]> = [[url, {}]]
  if (SERVICE_KEY && url.includes('/object/public/')) {
    attempts.push([url.replace('/object/public/', '/object/'), { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY }])
  }
  let last = ''
  for (const [u, headers] of attempts) {
    const res = await fetch(u, { headers }).catch((e: unknown) => ({ ok: false, status: 0, statusText: String(e) }) as Response)
    if (res.ok) return { body: Buffer.from(await res.arrayBuffer()), type: res.headers.get('content-type') || 'application/octet-stream' }
    last = `${res.status} ${res.statusText}`
  }
  return { error: last }
}

function lastSegment(url: string): string {
  const path = decodeURIComponent(new URL(url).pathname)
  return path.split('/').pop() || 'file'
}

const proxyUrl = (key: string) => {
  const slash = key.indexOf('/')
  return `/api/cases/files?labName=${encodeURIComponent(key.slice(0, slash))}&fileName=${encodeURIComponent(key.slice(slash + 1))}`
}

async function main() {
  console.log(`=== Supabase Storage → R2 (${APPLY ? 'APPLY' : 'dry run'}) ===`)
  const links = await findLinks()
  const byUrl = new Map<string, Found[]>()
  for (const l of links) byUrl.set(l.url, [...(byUrl.get(l.url) ?? []), l])
  console.log(`${links.length} record(s) point at ${byUrl.size} Supabase file(s).`)
  for (const [source, n] of Object.entries(links.reduce<Record<string, number>>((m, l) => ({ ...m, [l.source]: (m[l.source] ?? 0) + 1 }), {}))) {
    console.log(`  ${source}: ${n}`)
  }

  // Links inside JSON (preference forms) are not rewritten; list them so nobody is surprised
  const inJson = await sql<{ n: number }[]>`select count(*)::int as n from preference_forms where payload::text like ${'%' + prefix + '%'}`.catch(() => [{ n: 0 }])
  if (inJson[0].n > 0) console.warn(`! ${inJson[0].n} preference form(s) contain Supabase links: not moved by this script.`)

  let moved = 0
  const failed: string[] = []
  for (const [url, records] of byUrl) {
    const caseIds = [...new Set(records.map((r) => r.caseId))]
    const labs = await sql<{ id: string; role: string; lab_name: string | null }[]>`
      select distinct p.id, p.user_role::text as role, p.lab_name from cases c join profiles p on p.id = c.client_id where c.id in ${sql(caseIds)}`
    if (labs.length !== 1) {
      failed.push(`${url}: ${labs.length === 0 ? 'case or lab not found' : 'linked from cases of different labs'}`)
      continue
    }
    const lab = labs[0]
    const name = (records.find((r) => r.fileName)?.fileName ?? lastSegment(url)).replace(/[\\/\u0000-\u001f]/g, '_')
    const key = `${storageFolder({ id: lab.id, role: lab.role, labName: lab.lab_name })}/${uploadStorageName(name)}`
    if (!APPLY) {
      console.log(`  would move ${url}\n          → ${key} (${records.length} record(s))`)
      continue
    }

    const file = await download(url)
    if ('error' in file) {
      failed.push(`${url}: download failed (${file.error})`)
      continue
    }
    try {
      await r2.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: key, Body: file.body, ContentType: file.type }))
      const next = proxyUrl(key)
      await sql.begin(async (tx) => {
        for (const s of new Set(records.map((r) => r.source))) {
          const [table, column] = s.split('.')
          await tx`update ${tx(table)} set ${tx(column)} = ${next} where ${tx(column)} = ${url}`
        }
      })
      moved++
      console.log(`  moved ${url} → ${key}`)
    } catch (error) {
      failed.push(`${url}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  console.log(APPLY ? `\nMoved ${moved} of ${byUrl.size} file(s).` : '\nDry run: nothing changed. Re-run with --apply.')
  if (failed.length) {
    console.warn(`${failed.length} file(s) not moved (their records still point at Supabase):`)
    for (const f of failed) console.warn(`  - ${f}`)
    process.exitCode = 1
  }
}

main()
  .catch((error) => {
    console.error('Fatal:', error)
    process.exitCode = 1
  })
  .finally(() => sql.end({ timeout: 5 }))
