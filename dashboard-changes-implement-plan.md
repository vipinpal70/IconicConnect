# Dashboard date filter: implementation plan

> **Superseded in part (2026-12-22):** the KPI rule of Q1 (every card counts cases received in the period) and the hold-alert rule of Q2 are replaced by [fix-dashboard-kpi-plan.md](fix-dashboard-kpi-plan.md). Cards now show open work "right now" plus the period's results. The period filter, time zones and the other widgets described here are unchanged.

**Goal:** every dashboard gets a period filter: **Today** (default), **Last Week**, **Last 15 Days**, **Last 30 Days**, **Last 90 Days**. KPI cards, charts and lists then show data for the chosen period only. This applies to every role that has a dashboard: admin, designer, QC, account manager (plus consultant on phase 2), client and client sub-user.

**Branches:** `no-supabase-rewrite` (live) first, then a port to `phase2-integration` (worktree `D:/IconicConnect-phase2`). No other branch is touched.

**Status:** approved 2026-12-16 with the recommended answer to every question in §2.

---

## 1. What exists today

There are three dashboard pages and three API groups. None of them takes a period today, and each one picks its own time window.

| Page | Who sees it | API | Current time window |
|---|---|---|---|
| `src/app/admin/(dashboard)/dashboard/page.tsx` | admin | `GET /api/admin/dashboard` (one call) | KPIs: all cases ever. Recent activity: newest 10. Designer workload: all open cases. Newest 6 clients. |
| `src/app/(ops)/dashboard/page.tsx` | designer, QC, account manager (+ consultant on phase 2) | `GET /api/cases/dashboard/{kpis,volume,breakdown,recent}` and `GET /api/cases/tat` | KPIs and breakdown: all cases ever. Volume: last 6 months. Avg TAT: last 30 days. Recent: newest 5. |
| `src/app/client/(dashboard)/dashboard/page.tsx` | client, sub-user | `GET /api/client/dashboard` (one call) | KPIs and breakdown: all cases ever. Volume: last 6 months. Avg TAT: last 30 days. Queue and activity: newest 10. |

Facts that shape the design:

- **Scope by role** (not changed by this plan): admin and ops roles see **all** cases. Client and sub-user see their **lab's** cases (`resolveClientId`: a sub-user gets the parent client's data).
- **Caching:** all three APIs cache in Redis. On live, keys are epoch-versioned (`epochDomain()` in `src/lib/redis-cache.ts`), so any key starting with `dashboard:admin`, `dashboard:ops:` or `dashboard:client:<id>` is invalidated automatically when cases change. On **phase 2**, invalidation is an explicit `DEL` list (`dashboard:admin:v2`, `OPS_DASHBOARD_CACHE_KEYS`, `dashboard:client:<id>`). Per-period keys need a different invalidation there (see §5).
- **Timestamps:** live uses `timestamptz`. Phase 2 uses `timestamp` **without time zone** (`created_at`, `delivered_time`). Time-zone math has to be written differently on each branch (see §5).
- **Indexes:** live has `(created_at)`, `(client_id, created_at)`, `(status, created_at)`, `(updated_at)`, `(client_id, updated_at)` and `(completed_at)`. Phase 2 has the `created_at`, `client_id+created_at` and `updated_at` indexes, but **no index on `delivered_time`**.
- The Analytics pages already have a free from/to filter (`getAnalyticsDateRange` in `src/lib/analytics-utils.ts`). That filter counts cases by `created_at`. I use the same rule here so Dashboard and Analytics agree.

---

## 2. Decisions needed from you

Each question has a recommendation. If you approve without comments, I build the recommended option.

**Q1. What do the numbers mean for a period?** *(most important)*

- **(A) Recommended: "cases received in the period, shown by their current status."** Example: with *Last 30 Days*, "In Progress: 12" means 12 of the cases received in the last 30 days are in progress now. Average turnaround is the exception: it covers cases **delivered** in the period, as it does today. This works the same way on both branches and matches the Analytics page.
- (B) "Cases that *moved into* that status during the period." This needs a status-history table. Live has one (`case_status_transitions`); phase 2 does not. It can't be built the same way on both branches, so I don't recommend it.

**Q2. The red "On Hold" alert.** With **Today** as the default, rule (A) means a case put on hold last week no longer appears. The pulsing hold alert, which exists so nobody misses a held case, would then show 0.
- **Recommended:** the On Hold KPI card follows the filter like every other card, but the big red **"Cases On Hold – Immediate Attention Required"** panel (ops page) and the pulsing border keep counting **all** cases on hold now, with the caption *"all open holds"*.
- Alternative: the hold alert follows the filter too.

**Q3. "Last Week".** **Recommended:** the last 7 days including today (a rolling window, like the 15, 30 and 90 day options). The alternative is the previous calendar week (Mon–Sun). Labels stay as you wrote them.

**Q4. Which time zone defines "Today"?** **Recommended:** the viewer's own browser time zone, which the page sends to the API. Labs in other countries then get their own midnight. If the time zone is missing or invalid, the API falls back to `Asia/Kolkata`.

**Q5. Widgets that are lists, not KPIs.** **Recommended:**
- Recent cases (ops), Recent Case Activity (admin), Active Design Queue and Activity Timeline (client): show items **updated** in the period. Each has an empty state: *"No case activity today"* / *"…in the last 30 days"*.
- **Admin "Active Clients Overview"** (newest 6 labs): **not filtered**. It is a shortcut to client management, not a KPI, and with Today it would almost always be empty.
- **Admin "Designer Workload"**: open cases per designer, counting only cases received in the period.

**Q6. Should the choice be remembered?** **Recommended:** no. Every visit opens on **Today**, as you asked. The choice also stays out of the URL. (Storing it in `?range=` is easy to add later.)

**Q7. Scope checks** (both recommended "no change"):
- Designer and QC keep seeing **all** cases on their dashboard, as today. Limiting them to their assigned cases would be a separate change.
- Sub-users keep seeing their **whole lab's** numbers, as today, not only the cases they submitted.

**Q8. Milling portal dashboard** (`src/app/milling/(dashboard)/dashboard`, phase 2 only). You didn't list the milling roles. **Recommended:** leave it out of this change. If you want it, I add the same filter as a follow-up.

---

## 3. Design

### 3.1 The period, one definition shared by all routes

New file `src/lib/dashboard-range.ts` (server, pure, no DB):

```ts
export const DASHBOARD_RANGES = ['today', '7d', '15d', '30d', '90d'] as const
export type DashboardRange = typeof DASHBOARD_RANGES[number]

/** Reads ?range= and ?tz=. Returns null when range is present but not one of DASHBOARD_RANGES (route answers 400). */
export function parseDashboardRange(sp: URLSearchParams): {
  range: DashboardRange          // missing → 'today'
  tz: string                     // validated IANA name, fallback 'Asia/Kolkata'
  from: Date                     // midnight in tz, (N-1) days before today; today → today's midnight
  bucket: 'hour' | 'day' | 'week'  // today → hour, 7d/15d/30d → day, 90d → week
} | null
```

- Periods: `today` = since 00:00 today; `7d` / `15d` / `30d` / `90d` = since 00:00 six / 14 / 29 / 89 days ago, all in the viewer's time zone. There is no upper bound ("up to now").
- Local midnight is found with `Intl.DateTimeFormat` (no new dependency), with a second pass so days when clocks change (DST) come out right.
- The time zone is checked by constructing `Intl.DateTimeFormat(undefined, { timeZone })` inside try/catch. Only a validated value is used, and it only ever goes into a bound SQL parameter, never into SQL text.

Labels (client-side, `src/lib/dashboard-range-labels.ts` or inside the filter component): `today → "Today"`, `7d → "Last Week"`, `15d → "Last 15 Days"`, `30d → "Last 30 Days"`, `90d → "Last 90 Days"`, plus a short phrase for subtitles and empty states ("today", "in the last 7 days", …).

### 3.2 API contract (same on both branches)

All dashboard routes accept `?range=today|7d|15d|30d|90d&tz=<IANA>`.
- Missing `range` → `today`. An unknown value → `400 { error: "Invalid range" }`.
- Auth and role checks are unchanged and run first.
- Response shapes stay the same, with one exception: the volume series becomes `{ label: string, cases: number }[]` (it was `month`), because its points are now hours, days or weeks. Each response also returns `range` so the page can label itself.

| Route | Change |
|---|---|
| `GET /api/admin/dashboard` | KPI counts: `created_at >= from`. **Received** = every case received in the period (any status); the stage cards split those cases by current status; **Delivered** (approved/delivered) and **Cancelled** were added. *(Changed after testing: with only open-stage cards and Received = `scan_received`, the row barely moved between periods, because older cases are usually closed by now.)* Recent activity: `updated_at >= from` (top 10). Designer workload: open cases with `created_at >= from`. Recent clients: unchanged (Q5). |
| `GET /api/cases/dashboard/kpis` | Same counts with `created_at >= from`. Adds `holdOpenAll` (all cases on hold now) for the hold alert (Q2). |
| `GET /api/cases/dashboard/volume` | Cases created from `from` to now, grouped by `bucket` in `tz`, with empty buckets filled in JS (24 hours / 7, 15 or 30 days / 13 weeks). |
| `GET /api/cases/dashboard/breakdown` | `created_at >= from`. |
| `GET /api/cases/dashboard/recent` | `updated_at >= from`, top 5. |
| `GET /api/cases/tat` | Replaces the fixed 30 days with `delivered_time >= from`. |
| `GET /api/client/dashboard` | Counts, volume and breakdown: `created_at >= from`. TAT: `delivered_time >= from`. Queue and activity: `updated_at >= from`. Adds `holdOpenAll`. |

`opsDashboardSection(section, compute)` in `src/lib/ops-dashboard.ts` gains the parsed range, so `compute(range)` receives it and the cache key includes it.

Each KPI route stays **one query** (`count(*) filter (where …)` with `where created_at >= $from`), so no extra round trips.

### 3.3 Caching

Cache key = old key + `:<range>:<from ISO>`. Example: `dashboard:ops:kpis:today:2026-12-15T18:30:00.000Z`. Putting `from` in the key, not just the range name, means a cached "Today" entry stops matching at midnight without any expiry logic, and it already includes the time zone. In practice the number of variants is small: 5 ranges × the handful of time zones your users are in.

- **Live:** the existing `epochDomain()` patterns already match these keys (`^dashboard:admin`, `^dashboard:ops:`, `^dashboard:client:<id>`), so case changes still invalidate them in O(1). The admin key moves from `v2` to `v3` because the response shape changes.
- **Phase 2:** see §5.2.

### 3.4 UI

New shared component `src/components/dashboard/DashboardRangeFilter.tsx`, used by all three pages:
- Built on the existing `src/components/ui/select.tsx` (Radix), so keyboard use, focus handling and screen-reader labels come with it. It has a visible "Period" label (`aria-label` on the trigger), a calendar icon and the 5 options. It is compact enough to fit on mobile.
- Position: top-right of the page header, in the same row as the greeting. On the client page it sits next to "Submit New Case". On small screens it wraps below the title.
- The subtitle reflects the period, e.g. *"Cases received today"* / *"Cases received in the last 30 days"*. Chart title "Monthly Case Volume" becomes "Case Volume". The TAT caption "from completed cases (30d)" becomes "from cases delivered <period>".

Each page:
- `const [range, setRange] = useState<DashboardRange>('today')`. `tz` comes from `Intl.DateTimeFormat().resolvedOptions().timeZone`.
- `range` is added to every query key (`["ops-dashboard-kpis", range]`, …) and to every fetch URL.
- `placeholderData: keepPreviousData` keeps the old numbers visible, slightly dimmed, while the new period loads, instead of every card flashing "…".
- `useLiveRefresh` keeps the base keys (`["ops-dashboard-kpis"]`, …). React Query matches by prefix, so live updates refresh every period that is loaded.
- Empty states name the period ("No cases received today"). The ops page's `lowerEnabled` ordering (KPIs first) is kept.
- Loading, error and empty states stay as they are today. Error handling is unchanged: a failed section stays empty, as now.

---

## 4. Work on `no-supabase-rewrite` (live)

1. `src/lib/dashboard-range.ts` + unit tests (`src/lib/__tests__/dashboard-range.test.ts` or the project's test location).
2. `src/lib/ops-dashboard.ts`: parse the range, extend the cache key, pass the range to `compute`. Add `req` to the 4 ops routes.
3. The 4 `/api/cases/dashboard/*` routes and `/api/cases/tat`, per §3.2.
4. `/api/admin/dashboard` (cache key `v3`), per §3.2.
5. `/api/client/dashboard`, per §3.2.
6. `DashboardRangeFilter` component + the three pages.
7. Checks (§6), then one commit on `no-supabase-rewrite`. I don't push unless you ask.

## 5. Port to `phase2-integration`

This is **not** a cherry-pick. The same files differ on phase 2, so each change is re-applied by hand on top of phase 2's version.

### 5.1 Differences to respect
- **Auth imports:** phase 2's `admin/dashboard` and `cases/tat` routes use `@/src/lib/supabase/server` and `profiles.email`, while ops and client routes call `getRequestUser()` with no argument. Keep phase 2's imports. Only the period logic is ported.
- **Roles:** phase 2's ops page also serves `consultant`, and `ROLE_MAP` has `milling_portal`. Nothing role-related changes.
- **Sub-user lookup in `/api/cases/tat`:** keep phase 2's `subUsers` table fallback.
- **Time zones with `timestamp without time zone`:** comparing against `from` works if values are stored as UTC wall-clock time. Before relying on that, I'll check the DB session time zone (`SHOW timezone`). Hour and day grouping must convert explicitly: `date_trunc($bucket, (created_at AT TIME ZONE 'UTC') AT TIME ZONE $tz)`. On live it is `date_trunc($bucket, created_at AT TIME ZONE $tz)`.
- **Admin plan badge:** phase 2 shows `c.plan || "Trial"`. Keep that.

### 5.2 Cache invalidation on phase 2
Phase 2 deletes a fixed list of keys, which can't cover per-period keys. Change `invalidateCasesCache` in `src/lib/redis-cache.ts` to:
- remove `dashboard:admin:v2` and `OPS_DASHBOARD_CACHE_KEYS` from the fixed `DEL` list;
- add `deleteKeysByPattern('dashboard:admin:v3:*')` and `deleteKeysByPattern('dashboard:ops:*')`, plus `deleteKeysByPattern('dashboard:client:<clientId>:*')` when a client is known.

This is the same SCAN-based pattern phase 2 already runs on every case change (`cases:list:admin:*`, `analytics:client:<id>:*`), so it adds no new kind of cost. `src/lib/ops-dashboard-keys.ts` is then unused and gets deleted.

### 5.3 Index
Phase 2 has no index on `delivered_time`. The TAT query over 90 days may scan the whole table. I'll check `EXPLAIN ANALYZE` on phase 2's dev data and only add an index (a new Drizzle migration) if the plan shows a slow sequential scan. That would be a separate, reversible migration, and I'd ask you before writing it.

Then the checks (§6) and one commit on `phase2-integration`.

---

## 6. Verification plan (on each branch)

- **Unit tests** for `parseDashboardRange`: each range's `from` in `Asia/Kolkata`, `America/New_York` and `UTC`; a DST-change day; missing range → today; invalid range → null; invalid or missing tz → fallback; `bucket` per range.
- **Static checks:** `tsc --noEmit`, `eslint` on the changed files, `vitest run`.
- **Manual check against the dev database**, logged in as each role (admin, designer, QC, account manager, client, sub-user; plus consultant on phase 2):
  - The default is Today. Switching periods changes cards, charts and lists, and the numbers only grow from Today to 90 days.
  - Spot-check one count per page by hand in SQL for one period.
  - A sub-user sees the same numbers as their parent client.
  - A client never sees another lab's numbers (try a second lab).
  - The hold alert follows the Q2 answer.
  - `?range=bogus` returns 400. Without a session the routes still return 401/403.
  - Creating or updating a case refreshes the dashboard for the selected period (cache invalidation + live refresh).
- **Query cost:** `EXPLAIN ANALYZE` on the 90-day KPI and volume queries for admin and for one client, checking that the existing indexes are used.

I'll report which of these actually ran and their results. Anything I can't check (e.g. browser rendering, if no dev server is available) will be listed as unverified.

## 7. Acceptance criteria

1. All three dashboards show a period filter with exactly: Today, Last Week, Last 15 Days, Last 30 Days, Last 90 Days. Today is selected on every visit.
2. Every KPI card, chart and list on those pages follows the selected period by the rules agreed in §2. The exceptions are exactly the ones agreed there.
3. Role scoping is unchanged: admin and ops see all cases, client and sub-user see only their lab.
4. "Today" starts at the viewer's local midnight.
5. Changing cases still refreshes the dashboards on both branches.
6. Type check, lint and tests pass on both branches.

## 8. Risks and limits

- **Mostly-zero default:** with Today as the default, a quiet morning shows many zeros. This is expected; the empty states say "today" so it doesn't look broken.
- **Meaning change:** cards that used to show all-time totals now show the period. Users who are used to the old numbers may notice the change.
- **Deploy skew:** a browser tab left open across the deploy calls the API without `range`, gets Today's data and the renamed volume field. It corrects itself on reload. The risk is low.
- **Phase 2 SCAN cost:** two or three more pattern deletes per case change, on top of the ones phase 2 already runs. Acceptable at today's key counts; I'll re-check if Redis grows large.
- **Not in scope:** the milling dashboard (Q8), Analytics pages, custom date pickers on the dashboard, period comparisons ("vs previous period").

## 9. Files touched

**Both branches:**
- new: `src/lib/dashboard-range.ts`, its test, `src/components/dashboard/DashboardRangeFilter.tsx`
- `src/lib/ops-dashboard.ts`
- `src/app/api/cases/dashboard/{kpis,volume,breakdown,recent}/route.ts`
- `src/app/api/cases/tat/route.ts`
- `src/app/api/admin/dashboard/route.ts`
- `src/app/api/client/dashboard/route.ts`
- `src/app/(ops)/dashboard/page.tsx`
- `src/app/admin/(dashboard)/dashboard/page.tsx`
- `src/app/client/(dashboard)/dashboard/page.tsx`

**Phase 2 only:** `src/lib/redis-cache.ts`; deleted: `src/lib/ops-dashboard-keys.ts`.
