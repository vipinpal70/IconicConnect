# Fix: dashboard KPI numbers don't match

**Branches:** `no-supabase-rewrite` (live) first, then `phase2-integration`. Phase 2 has the same code plus extra statuses and roles (see §5.2).

**Status:** **`no-supabase-rewrite`: implemented, verified locally, committed (`09f1d3f`, `32787b8`, `6dd15c8`) and pushed. `phase2-integration`: ported and verified locally (§14), committed (`dde2aa7`, `5019ff0`, `80df7b9`, `c66e7c0`), not pushed.** Approved on 2026-12-22 with the recommended answer to every question in §6 (see §12). What was built is in §8.1; the checks and their results are in §9.1; the phase 2 port is in §14.

**Date:** 2026-12-22

This file is the single source of truth for this issue: what users see, why it happens, the decisions to take, the planned changes and how they will be checked. Update §12 (decision log) and §13 (change log) as the work proceeds.

---

## 1. Summary

A client reported that the numbers on the dashboard don't match. I reviewed every KPI card for every role: admin, designer, QC, account manager, client (lab) and sub-user.

**No query counts wrongly.** Each card counts exactly what its own code says. The trouble is that the rules behind the cards don't agree with each other:

1. Cards count **cases received in the period, by their status now**. They don't count what *happened* in the period. On the default **Today**, "Delivered" and "Awaiting Approval" are nearly always 0, even on a busy day.
2. **Some statuses aren't counted by any card**, so the cards never add up to the total.
3. **The same card name counts different statuses** in each portal, and differently from the status filters on the case lists.
4. Cards open the **unfiltered** case list, so nobody can check a card's number.
5. The designer/QC dashboard shows **company-wide** numbers, not the user's own.

The fix is to define one status-to-group map and use it on every dashboard and every case list. Each card gets one clear meaning: **"right now"** for work queues, **"in the selected period"** for results. Each card then opens the list filtered to exactly the cases it counts.

---

## 2. What users see

The kind of thing a user would see today, all at the same moment (these are illustrations, not readings from live data):

- **Lab, Today:** "Awaiting Action **0**", while 8 designs from earlier days are waiting for its approval.
- **Lab, Today:** "Delivered **0**", next to "Avg. Turnaround **2.4d**". Turnaround is worked out from cases approved today; "Delivered" counts cases *received* today that are already approved.
- **Lab:** asks for changes on a case, and the case disappears from its dashboard until QC acts on it.
- **Admin, Today:** "Received **20**", while the other cards add up to about 3. The 17 new, unchecked cases have no card of their own.
- **Designer:** "On Hold **5**". The case list's "On Hold" filter shows 3. The dashboard also counts "Scan Rejected" cases as on hold; the list doesn't.
- **Admin vs designer:** the On Hold numbers differ at the same moment, because only the designer's dashboard includes "Scan Rejected".
- **Hold card:** shows two numbers: "2" and "7 on hold in total".

I couldn't reproduce these with real numbers. The local dev database has only 4 cases, and I didn't query production. We don't yet know which screen and which two numbers the client compared. Asking them would confirm which of the causes below they hit.

---

## 3. How the cards count today

### 3.1 The shared rule

Agreed in [dashboard-changes-implement-plan.md](dashboard-changes-implement-plan.md) (Q1, option A): every card counts the **cases received in the selected period** (`created_at >= start of period`, Today by default, in the viewer's time zone), grouped by **their status now**.

There are two exceptions:
- **Avg. Turnaround** covers cases **approved** in the period (`completed_at >= start`).
- The **"N on hold in total"** note, the pulsing border and the red "Cases On Hold" panel count **every case on hold now**, whatever the period (`holdOpenAll`).

### 3.2 The cards on each dashboard

**Admin** — [admin/dashboard/route.ts:63-79](src/app/api/admin/dashboard/route.ts#L63-L79), page [admin dashboard:61-77](src/app/admin/(dashboard)/dashboard/page.tsx#L61-L77)

| Card | Statuses counted |
|---|---|
| Received | all statuses (the total) |
| In Validation | `scan_verified`, `scan_not_verified` |
| In Progress | `allocated_to_designer`, `in_progress`, `client_feedback` |
| Internal QC | `internal_qc` |
| Client Approval | `submitted_to_client` |
| Hold Cases | `on_hold` (note: all on hold now) |
| Delivered | `approved`, `delivered` |
| Cancelled | `cancelled` |

**Designer, QC, account manager** (one shared page) — [cases/dashboard/kpis/route.ts:13-20](src/app/api/cases/dashboard/kpis/route.ts#L13-L20), page [ops dashboard:88-97](src/app/(ops)/dashboard/page.tsx#L88-L97)

| Card | Statuses counted |
|---|---|
| Active / In Progress | `scan_received`, `scan_verified`, `allocated_to_designer`, `in_progress`, `internal_qc` |
| Delivered | `approved`, `delivered` |
| Pending Approval | `submitted_to_client` |
| On Hold | `on_hold`, `scan_not_verified` (note and red panel: same two, all now) |
| Cancelled | `cancelled` |

These counts cover **all cases in the system**, for every one of these roles ([ops-dashboard.ts](src/lib/ops-dashboard.ts)).

**Client and sub-user** — [client/dashboard/route.ts:61-117](src/app/api/client/dashboard/route.ts#L61-L117), page [client dashboard:64-79](src/app/client/(dashboard)/dashboard/page.tsx#L64-L79)

| Card | Statuses counted |
|---|---|
| Active Designs | `scan_received`, `scan_verified`, `scan_not_verified`, `allocated_to_designer`, `in_progress`, `internal_qc`, `client_feedback` |
| Delivered | `approved`, `delivered` |
| Awaiting Action | `submitted_to_client` |
| Avg. Turnaround | cases approved in the period; shows `"0.0d"` when there are none |
| Hold Cases | `on_hold` (note: all on hold now) |

A sub-user sees the whole lab's numbers, the same as its case list.

### 3.3 Which card counts each status

| Status (staff label) | Admin | Designer / QC / AM | Client / Sub-user |
|---|---|---|---|
| `scan_received` (Scan Received) | only in "Received" | Active | Active |
| `scan_verified` (Scan Verified) | In Validation | Active | Active |
| `scan_not_verified` (Scan Rejected) | In Validation | **On Hold** | Active |
| `allocated_to_designer` | In Progress | Active | Active |
| `in_progress` | In Progress | Active | Active |
| `internal_qc` | Internal QC | Active | Active |
| `client_feedback` (rework) | In Progress | **none** | Active |
| `submitted_to_client` | Client Approval | Pending Approval | Awaiting Action |
| `change_requested` | **none** | **none** | **none** |
| `on_hold` | Hold Cases | On Hold | Hold Cases |
| `approved`, `delivered` | Delivered | Delivered | Delivered |
| `cancelled` | Cancelled | Cancelled | **none** |
| `client_reject` (Rejected) | **none** | **none** | **none** |

### 3.4 The case lists' status filters

| List | Filter → statuses | Gaps |
|---|---|---|
| Designer/QC/AM [ops cases:211-227](src/app/(ops)/cases/page.tsx#L211-L227) | Submitted → `scan_received`, `allocated_to_designer` · In Validation → `scan_verified`, `scan_not_verified` · In Design → `in_progress`, `client_feedback` · Internal QC · Pending Client Approval → `submitted_to_client`, `change_requested` · Feedback → `client_feedback` · On Hold → `on_hold` · Completed → `approved`, `delivered` · Cancelled | `client_feedback` is in two filters; `client_reject` in none |
| Client [client cases:113-129](src/app/client/(dashboard)/cases/page.tsx#L113-L129) | Same names, but Submitted → `scan_received` only, and In Design → `allocated_to_designer`, `in_progress` | `client_reject` in none, although the status map files Rejected under Completed |
| Admin [admin cases:215-229](src/app/admin/(dashboard)/cases/page.tsx#L215-L229) | One filter per raw status | no `cancelled`, no `client_reject` |

All lists show every case ever by default. Their date filter takes UTC calendar days ([cases/route.ts:546-572](src/app/api/cases/route.ts#L546-L572)); the dashboard periods start at local midnight.

---

## 4. Findings

**F1. "Received in the period" doesn't fit work queues or results.** This is the most likely cause of the complaint.
- A queue card answers "what is waiting now?". Under this rule, a case received yesterday and waiting today isn't counted on Today. That applies to Awaiting Action, Pending Approval and Client Approval.
- A result card answers "what did we finish in this period?". "Delivered" counts cases received in the period that are approved now, not cases approved in the period.
- Avg. Turnaround uses cases approved in the period, so it disagrees with "Delivered" on the same row.
- Hold already had to break the rule (`holdOpenAll`), which is why the hold card shows two numbers.

**F2. Statuses that no card counts.**
- **Admin:** since commit `41c4235` (2026-12-17), "Received" is the total. No card covers `scan_received`, `change_requested` or `client_reject`.
- **Designer/QC/AM:** cases in rework (`client_feedback`), `change_requested` and `client_reject` aren't counted.
- **Client:** `cancelled`, `change_requested` and `client_reject` aren't counted.

**F3. The same card name means different statuses.**
- `scan_not_verified` is "On Hold" on the designer/QC dashboard, including the red "Immediate Attention" panel ([ops dashboard:212](src/app/(ops)/dashboard/page.tsx#L212)). On admin it's "In Validation"; on client it's "Active".
- `client_feedback` is In Progress on admin, Active on client, and not counted on designer/QC.

**F4. Dashboard groups and list filters disagree** (§3.4). The admin list can't show cancelled or rejected cases, yet the admin dashboard has a Cancelled card.

**F5. Cards can't be checked.** Every card opens the unfiltered list.

**F6. The designer/QC dashboard isn't personal.**
- A designer sees the whole company's numbers. The case list also shows everyone's cases by default ("Assigned: All"), so the two agree, but "Active 40" reads like "my 40".
- `/api/cases/tat` behaves the same way.

**F7. Designer Workload counts closed and parked cases** ([admin/dashboard/route.ts:165-183](src/app/api/admin/dashboard/route.ts#L165-L183)).
- It counts everything not approved or delivered: cancelled, on-hold, rejected and change-requested cases too.
- It only counts cases received in the period, so on Today most designers show 0.

**F8. Turnaround wording.**
- The client card shows `"0.0d"` when nothing was approved in the period, which reads as "instant". The Analytics page shows "N/A" in the same situation.
- The measure runs from the first "In Progress" to client approval ([cases/[id]/route.ts:469-476](src/app/api/cases/[id]/route.ts#L469-L476), and the auto-approve task). That includes up to 7 days waiting in client review. Labs may measure from the day they submitted the case. Cases approved without ever reaching "In Progress" have no turnaround at all.

**F9. Smaller issues.**
- The client "Active Design Queue" lists cases updated in the period, including cancelled and rejected ones ([client/dashboard/route.ts:80-97](src/app/api/client/dashboard/route.ts#L80-L97)).
- The Analytics pages set midnight by the server's clock ([analytics-utils.ts:47-59](src/lib/analytics-utils.ts#L47-L59)), while the dashboard uses the viewer's time zone. Analytics also defaults to 30 days, against Today on the dashboard. The same period can give different numbers on the two pages.

**Checked and not a cause: caching.** Every case change clears the dashboard caches (`invalidateCasesCache` on create, update, delete, bulk confirm, approval checklist, bulk download tracking, auto-approve and client delete). The pages also refresh every 60 s and on live updates.

---

## 5. What is affected

### 5.1 `no-supabase-rewrite` (live)

- Roles: admin, designer, QC, account manager, client, sub-user.
- Pages:
  - The three dashboards: admin, ops (designer/QC/AM) and client.
  - The three case lists: admin, ops and client.
  - The Analytics pages, for F9 only.
- Data: read only. Nothing in the database changes, and no migration is needed for the recommended plan.

### 5.2 `phase2-integration`

Phase 2 has the same buckets and the same gaps, and three things more:
- **Five milling statuses that no card counts:** `ready_for_milling`, `milling_in_progress`, `milling_qc`, `packaging`, `dispatched`. Design + Milling cases disappear from the dashboards once the design is approved.
- **The `consultant` role** also uses the ops dashboard.
- **Timestamps without time zone**, and **no index on `delivered_time`**. Counting "Delivered in the period" by approval time may need an index there; this will be checked with `EXPLAIN ANALYZE` first (§9).

---

## 6. Decisions needed

Each question has a recommended answer. The rest of this plan assumes the recommended answers.

**Q1. What should a card mean?**
- **(A) Keep the current rule** (cases received in the period, by status now). Only fix the gaps, labels and links (F2–F5).
  - Smaller change.
  - Queue cards still read 0 on Today, which is the main complaint.
- **(B) Recommended: two kinds of cards, in two labelled rows.**
  - **"Right now"** (not affected by the period filter): work queues, counted over all open cases.
  - **"<period>"** (follows the filter):
    - Received, by `created_at`.
    - Delivered, by approval time (`completed_at`), the same rule as Avg. Turnaround.
    - Cancelled and Rejected, by last update time (see Q6).
    - Avg. Turnaround.
- This replaces the earlier Q1 answer in `dashboard-changes-implement-plan.md`. That file gets a note pointing here.

**Q2. Where does "Scan Rejected" (`scan_not_verified`) belong?**
- **Recommended: In Validation, everywhere.**
  - This matches the status map (lifecycle step "In Validation"), all three case lists, and what the lab already sees.
  - The red "Cases On Hold" panel then counts `on_hold` only, the same on every portal.
- Alternative: On Hold, everywhere, including the lists.

**Q3. Where does "Change Requested" (`change_requested`) belong?**
- The lab asked for changes, and QC must review the request before it goes back to the designer (`client_feedback`) or to the lab.
- **Recommended: one "Changes Requested" group** with `change_requested` and `client_feedback`. Staff see it as a card; for the lab it is part of "In Progress".
- Alternative: count `change_requested` with Internal QC (QC acts on it) and `client_feedback` with In Design.

**Q4. Personal numbers for designer and QC.**
- **Recommended:** a "My cases / All cases" switch on the ops dashboard.
  - "My cases" means cases where the user is the designer, the QC or the account manager.
  - Default: **My cases** for designers; **All cases** for QC and account managers (and consultants on phase 2).
  - The case list's "Assigned: Mine" uses the same rule, so the two match.
- Alternative: keep company-wide numbers and rename the cards (for example, "All cases · Active").

**Q5. Designer Workload.**
- **Recommended:** count each designer's open design work **now**, not cases received in the period. That means `allocated_to_designer`, `in_progress` and `client_feedback`. Cancelled, rejected, on-hold and finished cases don't count.
- Alternative: keep the period rule and only drop the closed statuses.

**Q6. "Cancelled" and "Rejected" in a period.**
- There is no `cancelled_at` or `rejected_at` column.
- **Recommended:** count cases in those statuses whose last update (`updated_at`) falls in the period.
  - This assumes closed cases are rarely edited afterwards. §9 includes a read-only check of how often that happens.
  - No migration is needed.
  - Found in the re-review (2026-12-22): the most likely way a closed case gets touched is not an edit but a **staff file download**. Staff may bulk-download the files of a case in any status, and each download writes its time on the case, which moves `updated_at` (`src/lib/bulk-download/tracking.ts`). Approval-checklist changes and admin edits do the same. Such a case then counts again, in the period of the download. Kept as approved; if the §9 check shows it happens often, count by the status change recorded in `activity_logs` instead, or add the columns of the alternative below.
- Alternative: add `cancelled_at` and `rejected_at` columns, filled by the case update route and backfilled from `activity_logs`. That needs a migration, which needs its own approval.

**Q7. Turnaround.**
- **Recommended:** keep the measure (design start to approval), because it's what `tat_minutes` stores and what Analytics uses.
  - Caption: "From design start to approval · cases approved <period>".
  - Show "—" instead of `"0.0d"` when there are none.
- Alternative: measure from submission (`created_at`) to approval, which is closer to the lab's view. That changes Analytics too.

**Q8. Analytics pages (F9).**
- **Recommended: a separate, later change.** Use the viewer's time zone for midnight there too, and show "—" when there's nothing.
- Not part of this fix unless you want it included.

---

## 7. Proposed solution (with the recommended answers)

### 7.1 One status-group map

New file `src/lib/case-status-groups.ts`. It puts every status in exactly one group, with a staff label and a lab label. Every dashboard query, every card and every list filter is built from it, and a test fails if a status is missing or appears twice.

| Group | Statuses | Staff label | Lab label | Card kind |
|---|---|---|---|---|
| `new` | `scan_received` | New | Submitted | right now |
| `validation` | `scan_verified`, `scan_not_verified` | In Validation | In Validation | right now |
| `design` | `allocated_to_designer`, `in_progress` | In Design | In Design | right now |
| `changes` | `change_requested`, `client_feedback` | Changes Requested | Changes Requested | right now |
| `qc` | `internal_qc` | Internal QC | Internal QC | right now |
| `client_review` | `submitted_to_client` | Awaiting Client Approval | Awaiting Your Approval | right now |
| `hold` | `on_hold` | On Hold | On Hold | right now |
| `delivered` | `approved`, `delivered` | Delivered | Delivered | period (`completed_at`) |
| `cancelled` | `cancelled` | Cancelled | Cancelled | period (`updated_at`) |
| `rejected` | `client_reject` | Rejected | Rejected | period (`updated_at`) |

On phase 2 there is one more group: `milling` (the five milling statuses), labelled "In Milling", a "right now" card. Whether an approved Design + Milling case counts as Delivered on phase 2 is an open question there (§11).

### 7.2 Cards on each dashboard

**Admin** (all cases)
- Right now: New · In Validation · In Design · Changes Requested · Internal QC · Awaiting Client Approval · On Hold
- `<period>`: Received · Delivered · Cancelled · Rejected · Avg. Turnaround

The seven "right now" cards add up to all open cases. The hold card loses its second number, because it now is the "all on hold" number.

**Designer / QC / account manager** (switch: My cases / All cases)
- The same cards as admin, with the same names, so a designer and an admin looking at "All cases" see the same numbers.
- Volume, breakdown, recent cases and turnaround follow the switch too.
- The red "Cases On Hold" panel counts `on_hold` for the chosen scope.

**Client / sub-user** (whole lab)
- Right now: In Progress (`new` + `validation` + `design` + `changes` + `qc`) · Awaiting Your Approval · On Hold
- `<period>`: Received · Delivered · Cancelled / Rejected · Avg. Turnaround
- The "Active Design Queue" drops cancelled and rejected cases.

Each row gets a small heading: "Right now" and "Received / finished <period>", so it's clear which numbers the filter moves.

### 7.3 Cards open the matching list

Each card opens its case list filtered to exactly the cases it counts:
- A "right now" card sets the group's statuses.
- A period card sets the statuses plus the period start, as an exact timestamp, and which date it applies to (received, approved or last update).

This needs three small additions:
- The case lists read `statuses`, `from` and `dateBy` from the page URL on first load.
- `/api/cases` accepts a full timestamp in `from`/`to`, besides today's `YYYY-MM-DD`.
- `/api/cases` accepts `dateBy=created|completed|updated` (default `created`, today's behaviour).

### 7.4 Case list filters

- **Ops and client lists:** the filter options become the groups of §7.1, with the same names as the cards. Each status sits in exactly one filter, and a "Rejected" option is added.
- **Admin list:** keeps one option per raw status, adds `cancelled` and `client_reject`, and gains the group options on top.
- **`assignedTo=mine`** also matches the account manager (Q4).

### 7.5 Turnaround and empty values

- Show "—" when nothing was approved in the period, and add the caption from Q7.
- `/api/cases/tat` follows the My/All switch.

---

## 8. Planned changes, file by file

| File | Change |
|---|---|
| `src/lib/case-status-groups.ts` (new) | The group map of §7.1; helpers for SQL `count(*) filter (where …)` lists, card definitions and list filter maps. |
| `src/app/api/admin/dashboard/route.ts` | "Right now" counts over all open cases; period counts by `created_at`, `completed_at` and `updated_at`; Designer Workload per Q5. Cache key moves to `dashboard:admin:v5:…`. |
| `src/app/admin/(dashboard)/dashboard/page.tsx` | Two labelled rows; the cards of §7.2; each card links to its filtered list. |
| `src/app/api/cases/dashboard/kpis/route.ts` | Same counts as admin; takes the My/All scope. |
| `src/app/api/cases/dashboard/{volume,breakdown,recent}/route.ts`, `src/app/api/cases/tat/route.ts` | Take the My/All scope. |
| `src/lib/ops-dashboard.ts` | Reads the scope (`mine` / `all`) and puts it in the cache key: `dashboard:ops:v2:<section>:<scope>:…`, with the user id for `mine`. The key keeps its `dashboard:ops:` prefix so cache clearing still applies. |
| `src/app/(ops)/dashboard/page.tsx` | The My/All switch with the role defaults of Q4; the cards of §7.2; card links. |
| `src/app/api/client/dashboard/route.ts` | The client cards of §7.2; queue without closed cases; "—" for no turnaround. The cache key keeps the `dashboard:client:<id>:` prefix and adds `v2`. |
| `src/app/client/(dashboard)/dashboard/page.tsx` | Two labelled rows; card links. |
| `src/app/api/cases/route.ts` | `from`/`to` accept a timestamp; `dateBy`; `assignedTo=mine` includes the account manager. |
| `src/app/(ops)/cases/page.tsx`, `src/app/client/(dashboard)/cases/page.tsx`, `src/app/admin/(dashboard)/cases/page.tsx` | Filters built from the group map; read the filters from the URL on first load; admin gains Cancelled and Rejected. |
| `src/lib/__tests__/case-status-groups.test.ts` (new) | See §9. |
| `dashboard-changes-implement-plan.md` | A short note that Q1 and the hold rule are replaced by this plan. |

No database migration (unless Q6 picks the new columns). No new dependencies.

**Work in steps, each its own commit:**
1. Group map and its test.
2. Dashboard APIs and pages.
3. Case list filters and card links.
4. My/All switch for the ops dashboard.

---

### 8.1 As built (2026-12-22, `no-supabase-rewrite`)

Built as planned, with these differences:

| Plan said | Built | Why |
|---|---|---|
| `/api/cases` accepts a timestamp in `from`/`to` plus `dateBy` | New `since` (exact ISO instant) and `sinceBy=created\|completed\|updated` parameters; `from`/`to` unchanged | The date inputs keep meaning "received between", and a card's date filter can't silently change what they mean. |
| Lab card "Cancelled / Rejected" | Two cards, "Cancelled" and "Rejected" | Each card then maps to exactly one list filter. |
| `/api/cases/tat` follows the My/All switch | The ops dashboard takes its turnaround from the KPI response, which already follows the switch | One query less. `/api/cases/tat` is no longer used by any page; it was left in place. |
| — | The list header shows "N match · M shown" after a filtered load (`total` in the `/api/cases` response, first page only) | A card's number can be checked even when more than one page (100 cases) matches. |
| — | Cards are links (keyboard and screen-reader friendly) instead of clickable `div`s | Accessibility. |

New files:
- `src/lib/case-status-groups.ts`: the group map, list filter options, and card-link helpers (pure, used by pages and API).
- `src/lib/dashboard-kpis.ts`: one server function that every dashboard uses for its counts (`getDashboardKpis(period, scope)`).
- `src/components/dashboard/KpiRow.tsx`: one labelled row of KPI cards. `src/components/dashboard/kpi-cards.ts` builds the cards for staff and labs.
- `src/lib/__tests__/case-status-groups.test.ts` and `src/lib/__tests__/dashboard-kpis.integration.test.ts`.

Cache keys: `dashboard:admin:v5:…`, `dashboard:ops:v2:<section>:<all | mine:userId>:…`, `dashboard:client:<id>:v2:…`. Each keeps the prefix that ties it to its cache epoch, so case changes still clear it.

The "Right now" query filters on "status not finished", which selects the same cases as the open groups (the unit test checks this). It is written that way so the planner can use the partial indexes `idx_cases_client_open` and `idx_cases_designer_open`.

**Changed after the re-review (2026-12-23):**
- **"N match" only while it is true.** On the lists, "Apply" filters the rows already loaded without asking the server, so the count from the last server load could describe a different filter (open "In Design: 5", choose Internal QC, Apply: "5 match · 1 shown"). Each list now remembers which filter the count belongs to and shows it only while that filter is the one applied. Live refreshes ask the server with the applied filter, so they bring the count back.
- **No My/All switch for account managers.** No screen assigns an account manager to a case, so their "My cases" would always be 0 (§11). They always see all cases. "My cases" itself still matches the account manager, ready for when assignment exists.
- **Admin list opened from a card** shows its loading rows, not "No cases", during the moment before it has read the card's filter.
- **Card links' spoken labels** include the hint line ("From submission to QC", "Design start to approval") and read "—" as "none yet". The pulsing On Hold card stops pulsing when the user asks for reduced motion.

## 9. Verification plan

**Automated**
- New unit test:
  - Every value of the status enum is in exactly one group.
  - Every group appears on each dashboard (directly or inside "In Progress" for the lab).
  - The list filter maps contain the same statuses as the matching cards.
  - Adding a status to the enum without a group fails the test.
- An integration test in the existing `*.integration.test.ts` style (skipped without a test database):
  - Seed cases in every status, received and approved on different days.
  - Call the three dashboard handlers for Today and 7 days.
  - Check each card, and check that the "right now" cards add up to all open cases.
  - Check that a card's link query returns the same count from `/api/cases`.
- `dashboard-range.test.ts` still passes. Then run `vitest`, `tsc`, `eslint` and `npm run build`.

**Read-only data checks** (on a copy, or on production only with your approval)
- How many approved or delivered cases have no `completed_at` (they would drop out of the period's Delivered count).
- How often cancelled or rejected cases were edited after being closed (tests the Q6 shortcut against `activity_logs`).
- `EXPLAIN ANALYZE` of the new admin and client queries over 90 days, to check that the existing indexes on `status`, `created_at` and `completed_at` are used.

**Manual, in the local Docker setup with a throwaway test database**
- Log in as admin, designer, QC, account manager, client and sub-user.
- For each card, click it and check that the list shows the same number.
- Switch periods: the "right now" row doesn't move; the period row only grows from Today to 90 days.
- Designer: "My cases" shows only their cases, and the list with "Assigned: Mine" matches.
- The hold panel and the hold card show the same number on every portal.

---

### 9.1 Results (2026-12-22, `no-supabase-rewrite`, local Docker)

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| ESLint, new files | clean |
| ESLint, changed files vs. the committed versions | no new problems; existing ones unchanged or fewer |
| `vitest` (all unit tests) | 258 passed, 136 skipped (database tests, off by default); 10 of the passes are new |
| New database test `dashboard-kpis.integration.test.ts` (local Postgres + Redis) | 7/7 passed. It seeds 20 cases in every status, some back-dated, across two labs, and checks: lab and sub-user cards; "My cases" for designer, QC and account manager; admin = ops "All cases", with both growing by exactly the seeded cases; Designer Workload; and that each card's list query returns the same number. It removes its data afterwards (checked: 0 rows left). |
| Existing database test `live-cases.integration.test.ts` (uses the changed list API) | 13/13 passed |
| `npm run build` | compiled successfully |
| Each commit on its own (`09f1d3f`, `32787b8`; the last one is the full tree) | `tsc --noEmit` clean, in a temporary worktree |
| Visual check in headless Edge against the running dev server, logged in as admin, designer and client (throwaway users and cases, removed afterwards) | Numbers as expected on all three dashboards. Clicking "Awaiting Your Approval" (lab), "Changes Requested" (designer, My cases) and "Delivered" (admin) opened lists showing the same number, with the right filter and the date chip. The lab list included the case received 10 days earlier that the old card missed. The card layout was fixed so numbers line up when labels wrap. |
| After the re-review fixes (2026-12-23): all of the above re-run (`tsc`, ESLint, 258 unit tests, 20/20 database tests, build), plus a second headless-Edge check, 12/12 passed | Designer: list from "In Design" shows "3 match · 3 shown"; after choosing Internal QC and Apply, "0 shown" with no count; after Fetch, "1 match · 1 shown". Lab: the same after Apply. Account manager: no My/All switch, subtitle "Every case, all client labs"; designer still has it. Spoken labels: "In Progress: 5 (From submission to QC)", "Avg. Turnaround: none yet (Design start to approval)". Admin list from "Awaiting Client Approval": "2 match · 2 shown", and its table had no "No cases" text right after opening (a single sample, so it shows the empty state isn't there at that moment, not that it can never flash). Throwaway data removed afterwards (checked: 0 rows left). |

Not checked:
- The read-only production data checks of §9: approved cases without `completed_at`, and closed cases edited after closing. These need production access and your approval.
- `EXPLAIN ANALYZE` on realistic volume. The dev database has 4 cases, so its plans say nothing.
- Phones and tablets: only a 1440 px wide screen was checked.

## 10. Rollout

1. Implement and verify on `no-supabase-rewrite`; commit in the steps of §8.
2. Push and deploy only with your approval.
3. The new cache keys mean the first load after deploy is uncached, then normal.
4. A short note to staff and labs that the dashboard now has "Right now" and "<period>" rows. I can draft it.
5. Port to `phase2-integration`, adding the `milling` group, the `consultant` role and phase 2's time-zone handling. Check the `delivered_time` index there first; a new index would be a separate migration, asked for first.

---

## 11. Risks and open questions

- **The meaning changes again**, a few days after the period filter shipped. Users who learned the current numbers will see different ones. The row headings and the staff/lab note are there to soften this.
- **The "right now" row ignores the period filter** by design. Without clear headings it could look broken.
- **Q6 shortcut:** a cancelled or rejected case touched later moves into a later period. Besides edits, a staff download of its files does this (see Q6). §9 measures how often this happens.
- **Account managers are never assigned to cases:** no screen sets a case's account manager, so their "My cases" would always be 0. The ops dashboard shows them no My/All switch (they always see all cases) until assignment exists.
- **Designer default "My cases"** may surprise designers who are used to company-wide numbers; the switch keeps both one click away.
- **Phase 2:** an approved Design + Milling case: decided in §14 (it counts as Delivered at approval; if it is then sent to milling it moves to "In Milling"). Phase 2 has no approval step on that flow unless an admin loops the lab in, so this is rare.
- **Which screen did the client mean?** Still unknown; the fix covers all of them, but their answer confirms the cause.

---

## 12. Decision log

| # | Question | Decision | Date |
|---|---|---|---|
| Q1 | Card meaning | (B) two rows: "Right now" queues and "<period>" results | 2026-12-22 |
| Q2 | Scan Rejected group | In Validation, everywhere | 2026-12-22 |
| Q3 | Change Requested group | one "Changes Requested" group (`change_requested` + `client_feedback`) | 2026-12-22 |
| Q4 | My/All for designer and QC | My/All switch; designers default to My cases, other staff to All | 2026-12-22 |
| Q5 | Designer Workload | open design work now (`allocated_to_designer`, `in_progress`, `client_feedback`) | 2026-12-22 |
| Q6 | Cancelled/Rejected in a period | last update time (`updated_at`), no migration | 2026-12-22 |
| Q7 | Turnaround measure | keep the measure; caption and "—" when empty | 2026-12-22 |
| Q8 | Analytics pages in scope | separate, later change (not in this fix) | 2026-12-22 |
| Q4 (follow-up) | Switch for account managers | hidden; they always see all cases, because no screen assigns them to cases yet | 2026-12-23 |
| Q6 (follow-up) | Closed cases touched by downloads | keep `updated_at` as approved; name downloads as the main cause and measure it (§9) | 2026-12-23 |
| P1 (phase 2) | Milling statuses | one "In Milling" group ("In Production" for labs), a "Right now" card | 2026-12-23 |
| P2 (phase 2) | Approved Design + Milling case | stays in Delivered, as on the other flows (§14) | 2026-12-23 |
| P3 (phase 2) | When a milled case counts as Delivered | when the milling centre marks it delivered (its `updated_at`); an approved design at approval (`delivered_time`) | 2026-12-23 |

---

## 13. Change log

- **2026-12-22** — Review of all dashboard KPI cards and case list filters on `no-supabase-rewrite`, with a comparison against `phase2-integration`. This plan written. No code changed.
- **2026-12-22** — Plan approved with the recommended answers (Q1–Q8). Implementation started on `no-supabase-rewrite`.
- **2026-12-22** — Implemented on `no-supabase-rewrite` (§8.1) and verified locally (§9.1). Not committed, pushed or deployed.
- **2026-12-22** — Re-review of the uncommitted work. Found: the lists' "N match" could describe another filter after "Apply"; account managers' "My cases" is always 0; staff file downloads move closed cases into a later Cancelled/Rejected period; a possible "No cases" flash on the admin list; two screen-reader gaps.
- **2026-12-23** — Fixed the above as approved (§8.1, "Changed after the re-review"; Q6 note; §11; §12 follow-ups), re-verified (§9.1), and committed on `no-supabase-rewrite` without pushing: `09f1d3f` status-group map and test, `32787b8` dashboards and the My/All switch, `6dd15c8` case lists and card links (with the database test), then this plan.
- **2026-12-23** — Pushed `no-supabase-rewrite` (`8ebfbb4..148e07d`). Not deployed yet.
- **2026-12-23** — Ported to `phase2-integration` (§14), verified locally, committed without pushing: `dde2aa7` status-group map, `5019ff0` `updated_at` on case updates, `80df7b9` dashboards, `c66e7c0` case lists, then this plan.

---

## 14. Phase 2 port (`phase2-integration`, 2026-12-23)

Same design as the live branch (§7, §8.1, including the re-review fixes), with these differences. Each was decided from phase 2's own code; the ones that change what a number means are in §12 (P1–P3).

**Statuses and cards**
- Phase 2 has 19 statuses: the 14 of the live branch plus five milling ones (`ready_for_milling`, `milling_in_progress`, `milling_qc`, `packaging`, `dispatched`). They form one group, **"In Milling"** for staff and **"In Production"** for labs (phase 2's lab labels), counted "right now". Staff dashboards get eight "Right now" cards; the lab gets four (In Progress, Awaiting Your Approval, In Production, On Hold). The case lists had no filter for these statuses at all; now each list has one, and the admin list also lists them one by one.
- **`approved` stays in Delivered** on every flow (P2). On Design + Milling the normal path has no approval step; an approved case there is one an admin looped the lab into. Approval is what stamps `delivered_time` and the turnaround, as on Design Only. If the case is then sent to a milling centre, it moves to "In Milling" (its status changes), and counts as Delivered again when the centre delivers it. Rare, and easy to change in `case-status-groups.ts` if you want otherwise.
- **When a milled case counts as Delivered** (P3): the milling status route marks a case `delivered` without setting `delivered_time`, so the live rule (`delivered_time` in the period) would never count a milled delivery. Phase 2 uses: `delivered` → its `updated_at` (stamped by that route when it delivers); `approved` → `delivered_time`. One rule in two places: `completedDateOf` (browser) and `caseCompletedAt` (SQL, used by the dashboards and by the list's "approved or delivered since" filter). Avg. Turnaround is unchanged: only cases with a turnaround (approved designs) count in it.
- **Consultants** use the ops dashboard and are never on a case: like account managers they get no My/All switch.

**Fixes phase 2 needed first**
- **`updated_at` was not kept** (`5019ff0`). Phase 2 has no database trigger for it (the live branch does), and the case update route and the approval checklist never set it. Cancelling or rejecting a case left `updated_at` unchanged, so the Cancelled/Rejected counts (Q6) would have missed them, and the recent-activity lists and the lab's sidebar badge missed status changes. Both routes now set it on every write. Staff file downloads still don't touch it on phase 2, so the download issue of Q6 does not arise there.
- **Cache clearing by pattern.** Phase 2 clears dashboard caches by key pattern, and the admin pattern named `dashboard:admin:v4:*` only; the new `v5` key would never have been cleared. The pattern is now `dashboard:admin:*`.
- Phase 2's own auth (`getRequestUser()` without arguments, `supabase/server` → `auth/server`), `profiles.email` instead of a users table, a sub-user's lab in `created_by`, and the lab timeline without a `client_visible` column were kept as they are.

**Indexes and time zones**
- Phase 2 has no index on `delivered_time` and none of the live branch's partial "open cases" indexes. The counts work without them, but may scan the cases table; not measured (the local database has 7 cases). An index would be a separate migration, asked for first.
- Phase 2's timestamps have no time zone and hold UTC wall-clock time. The period start is compared as a column value is (the raw SQL comparisons encode it with the column's encoder), the same as the rest of phase 2's dashboard code.

**Verification (local only)**

| Check | Result |
|---|---|
| `tsc --noEmit` | clean (after each step) |
| ESLint, changed files vs. phase 2's committed versions | no new problems; new files clean |
| `vitest` (all unit tests) | 295 passed; the status-group test has 12 tests on phase 2 (milling group, finish dates) |
| Database test `dashboard-kpis.integration.test.ts`, on the throwaway database `iconic_phase2_ui_test` and Redis db 1 | 7/7 passed. Seeds milling cases too: one with the centre, one dispatched, one delivered by the centre in the period (no `delivered_time`), one before it. Lab: In Progress 9, Awaiting 2, In Production 2, On Hold 1; Received 10, Delivered 3, Cancelled 1, Rejected 1, turnaround 1.5d; each card's list returns the same number. Removed its data afterwards (checked: 0 rows left). |
| `npm run build` | compiled successfully |

Not checked on phase 2: the screens in a browser, phones and tablets, query speed on real volume, and production data.

