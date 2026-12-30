# Phase 2 integration plan: bring live features into `phase2`

**Goal:** every feature and fix that runs today on the live branch `no-supabase-rewrite` also works on `phase2`. Phase 2's own logic stays: the milling portal, its database structure, its roles and its local login.

**Rule for the whole plan:** where the two branches disagree, `phase2` decides **what the data looks like**, and `no-supabase-rewrite` decides **how a feature behaves**. A live feature is rebuilt on top of phase 2's tables; it never brings live's tables with it, except for tables that are purely new (see §5).

Compared at: `no-supabase-rewrite` @ `4a09044` (2026-11-30) and `origin/phase2` @ `7c5ee26` (2026-10-26). `origin/no-supabase/phase2` points at the same commit as `origin/phase2`. `origin/phase2-designOnly` is already fully inside the live branch, so it is ignored.

---

## 1. What each branch is

Both branches split from commit `404632c` (2026-10-07). Since then:

| | `no-supabase-rewrite` (live) | `phase2` |
|---|---|---|
| Commits since the split | **73** | **1** (`7c5ee26 feat(auth): add local PostgreSQL and Redis auth foundation`) |
| Size of change | 529 files, +38k / −25k lines | 53 files, +1.5k / −0.6k lines |
| Product scope | **Design-only**: milling portal, design/milling flows and per-flow pricing removed | **Design + Milling**: full milling portal, service types, model-only labs, flow-based pricing |
| Database | **New schema** written as plain SQL, run by dbmate (`db/migrations/*`, 26 files), on self-hosted Postgres | **Original Supabase-shaped schema** run by Drizzle migrations (`src/db/migrations/0000…0059`) |
| Login | Supabase Auth replaced: `users` table + Redis sessions | Supabase Auth replaced: `auth_credentials` + `auth_recovery_tokens` tables + Redis sessions |
| Supabase still used for | Nothing (2 leftover imports) | Hosted database (pool sized for Supabase), **Supabase Storage** in 2 milling upload routes and `queue/cleanup-task.ts`, and **RPC** `get_case_price` in `pricingDb.ts` |
| File storage | Cloudflare R2 only | R2 for most files; Supabase Storage for the cases above |

Phase 2's single commit is small; what it really adds is the **pre-split codebase it keeps**: the milling portal, the flows and the pricing that the live branch deleted. So phase 2 is behind the live branch by 73 commits of features, fixes and security work, **and** it has a different database underneath. That is why this has to be a careful port, not a `git merge`.

> **Why not just merge?** A merge would bring the live branch's Design-only conversion (`0e68177`), its milling drop (`a6fca94`, `0058_remove_milling.sql`) and its schema rewrite with it, deleting exactly the phase 2 logic we must keep. The two branches also both define Drizzle migrations `0058` and `0059`, with different contents. A merge would conflict in 44 shared files, almost all of them in login and session code.

---

## 2. Where the two branches differ

### 2.1 Database tables

| | Tables |
|---|---|
| **In both** (19) | `activity_logs` `case_bulk_downloads` `cases` `chat_messages` `chat_read_states` `client_price_list` `invoices` `notification_preferences` `notifications` `offer_claims` `offers` `preference_forms` `profiles` `service_catalog` `sidebar_seen_at` `support_callback_requests` `support_tickets` `tutorials` |
| **Only in phase 2: keep all** (13) | `auth_credentials` `auth_recovery_tokens` `sub_users` `case_files` `case_preview_files` `case_reference_files` `case_hold_files` `case_messages` `milling_centers` `milling_service_catalog` `milling_routing_rules` `milling_case_assignments` `case_center_assignment_history` |
| **Only in live: purely new features → add to phase 2** | `annotation_documents` `annotation_versions` `auth_audit_log` `sup_tickets` `sup_messages` `sup_reads` `sup_events` `sup_attachments` `sup_canned_replies` `sup_sla_policies` `sup_email_digests` |
| **Only in live: restructured copies of phase 2 data → do NOT add** | `users` (= phase 2 `auth_credentials`), `files` (= phase 2's 4 `case_*_files` tables), `case_details` / `case_status_meta` / `case_status_transitions` (split out of `cases`), `invoice_cases` (= phase 2 `invoices.caseIds`), `notification_settings` |

### 2.2 Columns in the shared tables

| Table | Only in phase 2 (keep) | Only in live (decide per feature) |
|---|---|---|
| `cases` | `serviceType` `designSource` `outputFile` `previewFile` `outputNote` `approvalChecklist` `timeline` `teethLibraryFile*` `clientMassage` `createdBy` | `caseType` `teeth` `teethCount` `searchText` `rowVersion` `createdById` |
| `profiles` | `email` `enabledServiceTypes` `millingCenterId` `modelOnlyLab` `password` (legacy, already emptied by `0056`) | `clientId` (live folded `sub_users` into this) `deletedAt` |
| `chat_messages` | `fileUrl` `fileName` `fileSize` `fileType` `senderName` (attachments in chat) | `editedAt` `deletedAt` `changedAt` **→ add** (chat edit/delete) |
| `notifications` | `updatedAt` | `entityType` `entityId` `readAt` **→ add** (live bell) |
| `activity_logs` | – | `label` `actorName` `clientLabel` `clientVisible` **→ add** |
| `preference_forms` | – | `isSystemDefault` **→ add** |
| `invoices` | `caseIds` | – |
| `service_catalog` | `serviceType` | – |

### 2.3 Roles

- **Phase 2:** `client` `subuser` `admin` `qc` `account_manager` `designer` **`consultant`** **`milling_admin` `milling_production` `milling_support`**, plus user type **`milling_portal`**.
- **Live:** `consultant` and all milling roles removed.

Every role check copied from the live branch must be widened to phase 2's role list. The milling roles in particular must keep reaching their routes in `src/proxy.ts`.

### 2.4 Login

The two login systems were written separately but are nearly the same design: argon2id hashing with a bcrypt fallback that re-hashes on login, the `iconic_sid` cookie, a 7-hour absolute lifetime, Redis keys per session and per user, and "sign out everywhere". **Phase 2's tables stay** (`auth_credentials`, `auth_recovery_tokens`, and its signup/recovery flows and `scripts/migrate-auth-credentials.ts`). The live branch adds hardening that phase 2 lacks; it is listed in §4, Phase B.

---

## 3. Every live feature, and what to do with it

How each feature comes across:
- **Port**: copy across almost unchanged (pure logic or UI).
- **Adapt**: same behaviour, but its database queries are rewritten for phase 2's tables.
- **Add tables**: needs new, purely additive tables or columns in phase 2.
- **Skip**: conflicts with phase 2's logic, so it is not brought over.

| # | Feature (live commits) | Treatment | Work on phase 2 |
|---|---|---|---|
| 1 | **Security: file ownership checks; staff emails hidden from labs** (`4a09044`) | Adapt | `security/storage-rules.ts` (pure) comes over as is. `storage-access.ts` is rewritten to look up ownership in `case_files`, `case_preview_files`, `case_reference_files` and `case_hold_files`, and in milling assignments (a milling centre may read files of cases routed to it). Applies to `cases/files`, `cases/upload`, `cases/xml-extract`, `cases/bulk/confirm`, `cases/[id]/files`, chat. |
| 2 | **Security: deactivating an account takes effect at once** (`06ca400`, `d04f56f`) | Adapt | Call phase 2's `destroyAllSessions` from admin client/member/milling-user deactivate and delete routes. At sign-in, also refuse a sub-user whose lab is not active (look up the lab through `sub_users.clientId`). |
| 3 | **Security: weak `ADMIN_SIGNUP_SECRET` refused** (`57ee158`) | Port | `api/admin/user/route.ts` |
| 4 | **Security: notification emails escaped, links absolute** (`3a5ccec`) | Port | `notifications/email-template.ts` + its test |
| 5 | **Duplicate email / lab name detected through Drizzle's wrapped errors** (`607870c`) | Port | `db-errors.ts`, then use it in phase 2's `auth-service.ts` and `sign-up` route |
| 6 | **Approved / delivered / submitted cases can never be deleted** (`b3c36e2`) | Port | `cases/[id]/route.ts`. Add phase 2's milling-shipped statuses to the protected list. |
| 7 | **Login audit trail** (`bb13e72`, `auth_audit_hardening`) | Add tables | New table `auth_audit_log`; `auth/audit.ts` `logAuthEvent()` wired into phase 2's sign-in, sign-out, reset, activate and credential routes. Add milling-user events. |
| 8 | **Login hardening** (`228a0dc`, `cbb4192`) | Adapt | `src/lib/redis.ts` with its fail-fast `guarded()`, replacing phase 2's own client in `session.ts`. Sliding-window rate limit on sign-in, forgot-password and reset, **if phase 2 lacks one (check)**. Optional: store `role`, `clientId` and `status` in the session so most requests skip a Postgres read. |
| 9 | **Case list speed**: 100 per page, list indexes, `DB_POOL_MAX`, Server-Timing and slow-request logs (`019f4cf`, `4dc136f`) | Port + add index | Live's `0059_cases_list_indexes.sql` was written for the **old** schema, so it fits phase 2 almost directly; renumber it as phase 2 `0060`. Make the pool size configurable in `src/db/index.ts`. |
| 10 | **Cases sorted by review status** (`63de1d4`) | Port | `api/cases/route.ts` |
| 11 | **Less polling** in chat, case lists and badges (`c6cd3f1`) | Port | `useVisibleInterval` hook |
| 12 | **Live updates**: one live connection per browser; instant bell, sidebar dots, case chat, case lists, case pages and dashboards; staff-first rollout switch and health counters (`b1dbde9` → `24fd92b`) | Adapt + add columns | `src/lib/live/*`, `api/live`, `useAppLive`, `useLiveCases`, `useLiveRefresh`, `UpdatesAvailable`. `live/case-rows.ts` must build rows from phase 2's `cases` columns (including `serviceType` and milling status). Add the `notifications` columns (`entityType`, `entityId`, `readAt`). Then decide whether the **milling portal** also gets live updates (recommended, as a second step). |
| 13 | **Case chat: edit and delete own messages for 2 minutes** (`1c982f1`, chat migrations) | Add columns | `chat_messages.edited_at`, `deleted_at`, `changed_at`; `chat-rules.ts` and `chat-modify.ts`; `api/cases/[id]/chat/[messageId]` and `chat/read`; `CaseChatMessageActions`. **Phase 2's chat messages can carry files**, so deleting a message must also hide its file, and editing must not touch the file. |
| 14 | **3D viewer**: dental CAD and DICOM, 3Shape scans, drawing tools, saved annotations, previews of the submitted case vs. the design output, free 360° rotation, models loaded in a worker (`8985434` → `ffe0fde`) | Add tables + adapt | New `annotation_documents` and `annotation_versions` (they reference only `cases` and `profiles`, both in phase 2). All of `components/viewer3d/*` and `api/cases/[id]/annotations/*`. Dependencies: `three`, `@react-three/fiber`, `@react-three/drei`, `three-mesh-bvh`, `meshoptimizer`, `fflate`, `3shape-dcm`, plus `patch-package` with `patches/3shape-dcm+1.0.0.patch`. `viewer3d/preview-sources.ts` must read phase 2's `case_files`, `case_preview_files` and `cases.outputFile`/`previewFile` instead of the unified `files` table. Phase 2 already has `src/lib/three-shape/r2-zip.ts`; merge it with live's `scan-archive.ts` rather than keeping both. |
| 15 | **HTML previews served from the R2 origin, so exocad viewers render** (`17853d9`, `a195846`) | Port | `api/cases/files/route.ts`, `CaseDetailView.tsx` |
| 16 | **Bulk upload**: safe file keys, scoping to assigned cases, smarter output matching (`e70fb20`, `20c4cc2`) | Adapt | `bulk-output-matching.ts`, `bulk-output-eligibility.ts`, `case-file-keys.ts` and their tests are pure and come over as is. `bulk/confirm`, `bulk/match` and `BulkOutputUploadModal` write to phase 2's `case_files` / `cases.outputFile`. "Assigned case" must also cover milling-routed cases where it applies. |
| 17 | **Support rebuilt as conversations**: attachments up to 500 MB with video streaming, live typing, floating widget, saved replies, lab side panel, linked conversations, reply-time targets, auto-close, email digests, ratings, metrics (`0688078` → `1c7942c`) | Add tables + adapt | All the `sup_*` tables. Phase 2 has no unified `files` table, so **`sup_attachments` stores its own R2 key, size, type and name** instead of a `file_id`. The lab of a sub-user comes from phase 2's `resolve-client-id.ts`, not `profiles.clientId`. Phase 2's old support pages (`api/support`, `api/admin/support`, `api/milling/support`, callback) are replaced for labs and staff. **Milling portal support:** keep it on the old tables at first, or extend `sup_*` with a milling side. Decide in §6. |
| 18 | **Admin clients list**: search, status/plan/payment filters, sort, pagination; blank email and plan labels fixed (`8470f24`) | Adapt | `api/admin/clients/list`. Phase 2 keeps `email` on `profiles`, which makes this simpler. Add a milling-centre filter. |
| 19 | **Plan toggle 500 fixed**: the database enum is lowercase (`3da850c`) | Port | `api/admin/clients/plan/route.ts` and the two pages |
| 20 | **Profiles show missing email, phone and lab details** (`d89125e`) | Adapt | Profile, team, member and admin client routes and pages |
| 21 | **Fast case delete with background cleanup**; scheduled audit purge and rollup refresh (`fe5212c`) | Adapt | Replace phase 2's `queue/cleanup-task.ts`, which **still lists and deletes Supabase Storage objects**, with live's R2 `case-cleanup.ts`, reading phase 2's file tables. Also delete milling design files. |
| 22 | **Preference form flow** (`3df0112`) | Port ✅ (parity audit) | Live's page, `preference-forms.ts` (7 new fields, library file, defaults) and `preference-forms-server.ts`. A default form is created on approval and lazily on first load. `scripts/backfill-default-preference-forms.ts` (dry run by default). No new column: live's code never reads `isSystemDefault`. |
| 23 | **UI polish**: hold-image preview button, profile layout (`8f276fa`, `31de00a` → `c91ed2c`), long hold-image names (`fa3e000`) | Port ✅ (parity audit) | Blinking buttons use `motion-safe:` so they stay still for reduced-motion users. |
| 24 | **`/api/health`** + Redis fail-fast for requests (`cbb4192`) | Port | Health checks phase 2's database and Redis |
| 25 | **`/support` reachable** for qc, designer, account_manager, consultant (`660da12`) | Port | `src/proxy.ts`. Phase 2 keeps `consultant`, so keep it in this list. |
| 26 | **Ops**: Docker Postgres + Redis, `deploy.sh`, PM2 pinning, off-site R2 backups, archive (`903674f` … `9403b9c`) | Depends on §6 decision 1 | Only if phase 2 moves to self-hosted Postgres. The backup and PM2 env pinning are useful either way. |
| — | **Design-only conversion; milling removed** (`0e68177`, `a6fca94`, `0058_remove_milling`) | **Skip** | It deletes phase 2's milling portal. |
| — | **"3D Model only" lab restriction removed** (`c86ced7`) | **Skip** | Phase 2 keeps `modelOnlyLab`. Bring over only the extra preference fields shown on the admin client page. |
| — | **`consultant` role dropped** (part of `ca667f1`) | **Skip** | Phase 2 keeps it. |
| — | **Schema rewrite**: `users`, `files`, `case_details` split, `sub_users` folded into `profiles`, `invoice_cases` (`4366395`, `00968b0`, `626e124`) | **Skip** | Phase 2 keeps its own structure. |
| — | **Supabase → local copy script** (`ca667f1`, `9021173`) | **Skip** | It targets the live schema. Phase 2 already has `scripts/migrate-auth-credentials.ts`. |
| — | **CI workflow branch change** (`409d378`) | **Skip** | It points CI at another branch. |

---

## 4. Order of work

Work on a new branch `phase2-integration` cut from `origin/phase2`. Port **feature by feature with `git checkout <live> -- <file>` followed by hand edits**. Do not cherry-pick: most live commits depend on the schema rewrite. Each phase ends with a green build and is a separate PR into `phase2`.

### Phase A: baseline (before any change)
1. Cut `phase2-integration` from `origin/phase2`.
2. Run `npm ci`, `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build`. Record what already fails, so later failures are not blamed on the port.
3. Settle the decisions in §6.

**Done when:** the baseline results are written down and the §6 decisions are made.

### Phase B: security and login hardening (top priority)
Features 1–8 and 25.
1. Port the pure modules and their tests: `storage-rules.ts`, `email-template.ts`, `db-errors.ts`.
2. Rewrite `storage-access.ts` for phase 2's four file tables and milling assignments, and wire it into every file route listed in feature 1.
3. Add migration `0060_auth_audit_log` and wire `logAuthEvent()` into phase 2's login routes.
4. Instant revocation on deactivate and delete, including for milling users. Add the lab-status check for sub-users at sign-in.
5. Replace the Redis client in `session.ts` with `src/lib/redis.ts` (`guarded`). Add the rate limit if it is missing.
6. `ADMIN_SIGNUP_SECRET` strength check; protect approved cases from deletion.

**Done when:** a lab cannot read another lab's file through any file route, including the bulk and xml routes. A milling centre can read only the files of cases routed to it. A deactivated user's next request is refused. Live's `storage-access`, `auth-revocation` and `email-template` tests are ported and pass against phase 2's schema.

**Status 2026-12-07: Phases A and B done** on `phase2-integration` (worktree `D:\IconicConnect-phase2`, not committed yet).
- Baseline: build passes; type-check passes after a build; 76 tests pass; lint has 114 errors already.
- After Phase B: build passes, type-check passes, 107 tests pass, lint unchanged (218 problems, same as baseline).
- New migrations: `0060_file_url_indexes` (hash indexes on every file URL column, for the ownership lookups) and `0061_auth_audit_log`.
- Ownership rules, migration `0060` and the audit table were checked against an embedded Postgres (PGlite): 16 allow/deny and index checks; `0061` on Postgres both with and without Supabase's roles.
- Already in phase 2, so not ported: per-IP rate limits on sign-in and reset (`security/rate-limit.ts`); fail-fast Redis settings in `session.ts`.
- Not ported: per-email sign-in lockout (phase 2 has none), so no `signin_locked` audit event.
- Phase 2 extras added on top of live's rules: `milling-center-docs/` is a system folder; the milling stages after approval also can't be deleted; milling-user creation, deletion and password changes are audited.

**Found during Phase B, for later phases:**
- Phase 2's Drizzle migrations **cannot build a database from scratch**: `0010_tense_mesmero` recreates `tutorials`. Production relies on the bootstrap in `scripts/migrate.mjs`. Self-hosting (Phase H) needs a clean baseline: a schema dump of production, or a squashed `0000`.
- Phase 2's migrations also run `REVOKE … FROM anon, authenticated` (Supabase-only roles). New migrations skip that when the roles are missing; the older ones still need those roles on a self-hosted database (Phase H).
- More Supabase Storage uploads than listed in §1: the legacy upload fallback in `api/cases/route.ts` POST and `api/cases/[id]/files/route.ts`. Both are for Phase H.
- `purge_auth_audit_log()` exists but nothing schedules it yet. Add it to a queue scheduler in Phase F (live runs it daily from `queue/maintenance.ts`).

### Phase C: speed and case lists
Features 9, 10, 11, 15, 18, 19, 20, 24.
1. Migration `0061_cases_list_indexes`, based on live's `0059` and checked against phase 2's columns.
2. Configurable `DB_POOL_MAX`, Server-Timing and slow-request logs, `/api/health`.
3. 100 per page, sorted by review status, less polling, admin client list filters, plan-toggle fix, profile details, HTML preview fix.

**Done when:** the case list returns 100 rows per page with the new indexes, and `EXPLAIN` on a real-size dataset confirms they are used. All three portals (lab, staff, milling) still render their dashboards.

**Status 2026-12-08: Phase C done in code** on `phase2-integration`. Phase B was committed as `40da77b`.
- Ported from live: 019f4cf (paging, `DB_POOL_MAX`, PM2 cluster), 4dc136f (Server-Timing, slow-request log, `diagnose:latency`), 63de1d4 (sort by review status), 17853d9 (HTML preview through a presigned link, sandboxed iframe), 8470f24 (admin client list with search, filters and pages), d89125e (profile details), plus `describeDbError` and `/api/health`.
- Migration `0062_cases_list_indexes` (live's `0059`). The journal's duplicate `0059` entry is removed.
- Kept for phase 2:
  - Plans stay `'Trial'` / `'Onboarded'` in the database. The plan route and `/api/admin/clients/list` accept and return lowercase and map to the enum.
  - Email stays on `profiles`: live's `users` joins are not ported.
  - A sub-user's lab is found through `profiles.created_by`.
  - The admin check reads the profile, not the session role.
- Added: `/api/cases` caps the page size at 500. `/api/health` is public but shows details only when `x-health-token` matches `HEALTH_TOKEN`. It checks the database, Redis, and that the migrations table count matches the journal.
- Checks: type-check passes, 110 tests pass (3 skipped), build passes. Lint went from 218 to 222 problems, all warnings in code copied from live (2 missing hook dependencies, 1 unused variable, 1 unused disable comment).
- Not verified: `EXPLAIN` on real-size data (no local Postgres; Docker isn't running). Pages were not opened in a browser.
- Note: sorting by review status uses an expression in `ORDER BY`, so that query can't use the `created_at` index. Live accepts the same trade-off.
- New env vars: `DB_POOL_MAX` (optional) and `HEALTH_TOKEN` (optional).

### Phase D: case chat edit/delete, then live updates
Features 12 and 13.
1. Migration `0062_chat_edit_delete`: `edited_at`, `deleted_at`, `changed_at`.
2. Port `chat-rules`, `chat-modify` and their routes and UI. Handle chat messages that carry a file.
3. Migration `0063_notifications_entity`: `entity_type`, `entity_id`, `read_at`.
4. Port `src/lib/live/*`, `api/live`, the hooks and `UpdatesAvailable`. Rewrite `case-rows.ts` for phase 2's `cases`.
5. Turn it on with the staff-first rollout switch (as on live).
6. *(Second step)* Live updates for the milling portal's case list and dashboard.

**Done when:** live's live-updates integration tests (`live`, `live-badges`, `live-cases`, `live-chat`, `chat-modify`) pass on phase 2. Two browsers see bell, dots, chat and case-list changes without a reload. With the rollout switch off, the old behaviour comes back.

**Status 2026-12-08: Phase D done in code (steps 1–5)** on `phase2-integration`, in two commits.
- Ported from live: 1c982f1, c6cd3f1, b1dbde9, 24ddaf8, c893313, 06cc9c3, plus the parts of 5624a20 and 24fd92b that apply.
- What it covers:
  - One live connection per browser (`/api/live`).
  - Bell and sidebar dots update instantly.
  - Case chat: edit or delete your own message for 2 minutes, load only what changed, instant updates, and the chat email waits until a message can no longer change.
  - Live case lists, case pages and dashboards; the "Updates available" notice on filtered lists.
  - `LIVE_UPDATES` switch (`off` | `staff` | unset = everyone). Live counters in `/api/health` (with the token).
- Migration `0063_chat_edit_delete`: `edited_at`, `deleted_at`, `changed_at` with a trigger, plus a check that a deleted message keeps no text and no file.
- No `notifications_entity` migration: phase 2 stamps `updated_at` where live writes `read_at`.
- Adapted for phase 2:
  - Chat attachments and the sender's name stay on `chat_messages`. Deleting a message also clears its file fields.
  - Phase 2 sessions hold only the user ID, so the live stream reads role and lab from the profile (`src/lib/live/session.ts`).
  - Milling users get a live bell (their own channel only).
  - The support dot still clears when the page is visited, until Phase G.
  - The case page also refreshes the milling assignment.
- Phase 2 bugs fixed along the way:
  - The "[CASE REJECTED]" chat line was never saved: the browser sent it after the case was already rejected. The server now writes it together with the rejection.
  - Unread chat was worked out by comparing a raw SQL string with a date. It now uses `max()`, as live does.
  - Cached case lists showed one person's chat badges to everyone in a lab. Badges are now per person.
  - Deleting a lab left its cases in cached staff lists.
- Checks: type-check passes, 125 tests pass (3 skipped), build passes. Lint went from 222 to 225: two `as any` in the queue code, following the existing pattern, and one rule warning in live's own browser code.
- Migration `0063` and the chat SQL were checked on PGlite, with the database session in a non-UTC timezone, because phase 2's `created_at` has no timezone:
  - re-runnable, existing rows backfilled, trigger works, delete check works;
  - the 2-minute window and the change cursor behave correctly;
  - read state never moves backwards.
- **Not verified:**
  - Live's integration tests were not ported. They need a real Postgres and Redis (Docker isn't running), and they are written against live's `users` and `files` tables.
  - Nothing was tested in two browsers.
- **Before turning it on in production:**
  - nginx needs live's `/api/live` block: `proxy_buffering off`, `proxy_read_timeout 1h`, and more `worker_connections`. Phase 2 has no `deploy/` yet; this goes with Phase H.
  - Start with `LIVE_UPDATES=staff`, as live did.
- Left for later:
  - Step 6: live milling case lists and dashboard.
  - Support live events (Phase G).
  - Chat attachment files are only deleted right away when their key is a `uploads/<uuid>/` key. Like live, chat uploads are stored under their plain file name, so in practice the orphan sweep removes them.

### Phase E: 3D viewer and saved annotations
Feature 14.
1. Add the dependencies, `patch-package` with its `postinstall`, and `patches/`.
2. Migration `0064_annotations`.
3. Port `components/viewer3d/*`, `useAnnotationEditor`, `annotation-draft-storage` and the annotation routes. Rewrite `preview-sources.ts` for phase 2's file tables. Merge live's `scan-archive.ts` with phase 2's `three-shape/r2-zip.ts`.
4. Check Next 16 production build and React 19 compiler compatibility, the problem live fixed in `dc6bec8`.

**Done when:** an STL, a 3Shape DCM and a DICOM case open in the viewer from both the submission and the design output. Drawings save, reload and keep versions. `npm run build` passes. Live's `model-pipeline`, `stroke-smoothing`, `viewer3d-rules` and `annotation-api` tests pass.

**Status (2026-12-09): done on `phase2-integration`.**
- Packages, `patch-package` with its `postinstall`, and `patches/3shape-dcm+1.0.0.patch`. The patch was read before use: it only changes `decodeFacets` in the parser. `.gitattributes` keeps it LF so it applies on Windows too.
- `0064_annotations` (journal idx 59) follows live's `20261027000100`, with two changes:
  - the version index is UNIQUE, so two saves can never write the same revision;
  - live's extra `case_id` index is left out, because the UNIQUE constraint already is one.
- `viewer3d/*`, `useAnnotationEditor`, `annotation-draft-storage` and the types were copied unchanged. `preview-sources.ts` and `scan-archive.ts` turned out to be generic, so no rewrite and no merge with `r2-zip.ts` was needed.
- The annotation routes are thin. The logic lives in `src/lib/annotations.ts`. It fixes three problems in live's routes:
  - **Access.** It matches the case page: staff open any case; a lab opens its own cases, and a sub-user its parent's cases through `createdBy`; milling accounts get a 404, since their portal has no viewer and the proxy blocks the route anyway. Live's versions route did no ownership check at all, and live used `profile.clientId`, which phase 2 doesn't have.
  - **Saves at the same moment.** The document row is locked (`FOR UPDATE`) during a save, so the second save gets a 409 instead of a 500 or a duplicate revision. Two first saves racing on a unique key also get a 409.
  - **Input checks.** Bad `expectedRevision` or `schemaVersion` gets a 400. The 10 MB limit is counted in bytes, not characters.
- `CaseDetailView`:
  - a 3D panel showing case submission and design output;
  - "View in 3D" buttons on 3D and ZIP previews;
  - the full-screen viewer through a portal, with its code loaded only on open or hover.
  - A 3D preview in the carousel shows an "Open in the 3D viewer" button instead of an iframe that can't show it.
  - The design output is shown to the lab only after release (`submitted_to_client`, `approved`, `delivered`).
- **Verified:**
  - `tsc` clean;
  - vitest 172 passed, 3 skipped, including live's four viewer tests and a new `annotation-access` test;
  - eslint 225, same as before;
  - `next build` passes;
  - PGlite: 0064 runs twice; a second document and a duplicate revision are refused; deleting a case removes its annotations.
- **Not verified:**
  - Nothing was opened in a browser, so no STL, DCM or DICOM was loaded in the viewer.
  - Two people saving at once was not tested: PGlite has only one connection.
- Phase 2 has no record of which files expired under retention (live's `purged`), so expired files show the viewer's load error. That is Phase F.

### Phase F: bulk upload and background cleanup
Features 16 and 21.
1. Port the pure matching, eligibility and file-key modules and their tests.
2. Rewrite `bulk/match`, `bulk/confirm` and `BulkOutputUploadModal` for `case_files` / `cases.outputFile`.
3. Replace the Supabase-Storage `cleanup-task.ts` with the R2 `case-cleanup.ts` for phase 2's file tables, milling design files included.

**Done when:** live's bulk-output tests pass. Uploading outputs for 50 cases matches each file to the right case. Deleting a case removes every R2 object it owned, and no Supabase Storage call remains in the cleanup path.

**Status (2026-12-09): done on `phase2-integration`.**
- **Storage keys** (from live `e70fb20`):
  - every new upload gets its own `<lab>/uploads/<id>/` folder;
  - design outputs and previews go to `<lab>/case-outputs|case-previews/<case>/<upload>/`, written by staff only.
  - Phase 2's bulk confirm wrote the output to `<lab>/<name>`, so an output named after its scan replaced the lab's scan.
  - Downloads and bulk ZIP entries use the last part of the name.
  - The 3Shape XML import reads the key from the uploaded file's link.
  - "Remove file" buttons delete by exact link. The delete endpoint already refused files in use (Phase B).
- **Bulk upload:**
  - The shared matching and eligibility modules and the modal come from live unchanged.
  - Match and confirm were rewritten for `case_files`, `case_preview_files` and `cases.outputFile`.
  - Designers and QC now see only the in-progress cases assigned to them. Phase 2 showed all of them.
  - Confirm commits the status, the output and the previews in one conditional transaction, and removes the staged upload only after the commit.
  - Milling: bulk upload is staff-only, so no milling rule applies. Milling design files use the same case columns.
- **Case delete:**
  - One short transaction, then a `case-cleanup` job deletes the case's R2 objects (unless another row still uses them) and its stale notifications.
  - Phase 2's single-case delete did not remove preview, reference or hold rows. Those tables have no cascade, so deleting any case with them failed. PGlite confirmed the old order fails with 23503 and the new one succeeds.
  - A foreign-key error now returns a 409 instead of a raw 500.
- **Workers:**
  - The Supabase Storage `cleanup-task.ts` and `cleanup-scheduler.ts` are removed.
  - The worker now runs `case-cleanup` and `maintenance`. Maintenance purges `auth_audit_log` daily at 03:30. Live's rollup refresh is not ported, because phase 2 has no materialized views.
- **Orphan sweep:**
  - The grace period is now 6 hours, and the `db-backups/` prefix is never listed or deleted (from live).
  - **New fix, needed on live too:** preference-form images are protected. Their links sit inside `preference_forms.payload`, which neither branch's sweep read, so the sweep deleted them once the grace period passed.
- **Verified:**
  - `tsc` clean;
  - vitest 200 passed, 3 skipped, including live's `bulk-output-matching`, `bulk-output-safety` and `r2-objects` tests and a new `case-cleanup` test;
  - eslint 222, down from 225;
  - `next build` passes;
  - PGlite: case delete old vs new.
- **Not verified:** nothing was tested in a browser or against R2. Nobody tried a 50-file bulk upload. Redis is not running locally, so no queue job was run end to end.
- **Not done:**
  - Recording which files expired (live's `purged`). It needs a migration across phase 2's file columns; decide separately.
  - The R2 orphan sweep still runs as its own process (`npm run r2:clean:schedule`), as on live. Make sure the server runs it.

### Phase G: support system
Feature 17.
1. Migrations `0065_support_system`, `0066_support_attachments` (R2 key columns instead of `file_id`), `0067_support_canned_replies` and `0068_support_sla_csat`, including the seeded reply-time policies.
2. Port `src/lib/support/*`, `components/support/*` and `api/support/*`. Resolve the lab through `resolve-client-id.ts`.
3. Move phase 2's existing `support_tickets` into `sup_tickets`, as live did with its `import` source, or freeze the old tables read-only.
4. Milling portal support, per the §6 decision.
5. Remove phase 2's old support routes and pages that the new system replaces.

**Done when:** live's support tests (`support-db`, `support-rules`, `support-sla`, `support-attachments`, `support-agent-tools`, `support-realtime`, `support-upload-policy`) pass on phase 2. A lab, its sub-user and a staff agent can hold a conversation with a 500 MB video attachment. Old tickets are still visible.

**Status: done (branch `phase2-integration`).**
- **One migration, `0065_support_system`, instead of four.**
  - It creates every `sup_*` table and seeds the canned replies and reply-time policies.
  - Attachments keep their R2 key, name, type, size and status on `sup_attachments`. Phase 2 has no `files` table, so there is no `file_id`.
  - A conversation's account is a lab (`client_id`, FK profiles) or a milling centre (`milling_center_id`, FK milling_centers). Exactly one is set (`sup_tickets_one_account`). `account_id` is generated from whichever is set; it is what the code calls `clientId`.
  - Old `support_tickets` and callback requests are imported. A milling user's tickets go to their centre; milling users with no centre are skipped. The old tables stay, read-only.
  - PGlite test: `pgtest/support.test.mjs`.
- **Who belongs where** (`src/lib/support/accounts.ts`):
  - A lab owner belongs to their own lab, a sub-user to the lab that created them (`createdBy`), a milling user to their centre.
  - The customer side of a conversation hears about it if they are an account owner (the lab owner, or the centre's active milling admins) or the person who started it.
  - Agents are admin, qc, account manager and consultant. Designers have no access, enforced in the proxy and in the handlers.
- **Changed for milling centres:**
  - Ticket lists left-join the lab and the centre, so centre conversations show up and agents can search them by centre name.
  - The agents' customer panel shows centre details and the cases the centre designs or manufactures.
  - Agents can pick a centre when starting a conversation, from the new `GET /api/support/customers` (labs plus active centres).
  - Notification and email links go to each portal's own page (`supportPath`). The unread-email digest uses `profiles.email` and phase 2's single-row preferences.
  - "Open cases" counts `approved` as finished only for design-only cases, because design+milling cases continue to milling after approval.
- **Wired up:**
  - Live channels: `sup:lab:<account>` for labs and milling users (`LiveSession.supportAccountId`); `sup:agents` for agents.
  - `LIVE_UPDATES=staff` now holds back milling users as well as labs.
  - Sidebar support dot comes from `getSummary` and is not cached. The support area is left out of the badge version.
  - The floating widget is on lab and milling pages. The milling Support page uses the new workspace. The milling case page's "flag" buttons start a conversation linked to the case.
  - New jobs: `support-upload-reaper` (hourly), `support-sla` (every minute), `support-auto-close` (every 15 minutes) and `support-email-digest` (every minute).
  - The orphan sweep now protects `sup_attachments.r2_key`.
  - New `NotificationType` values `SUPPORT_MESSAGE` and `SUPPORT_SLA_ALERT`, in-app only, following the "ticket updated" preference.
- **Removed:**
  - Routes: `api/support` (old root), `api/support/[id]`, `api/support/callback`, `api/admin/support/*` and `api/milling/support`.
  - `lib/support-tickets.ts`, and the three old support dispatchers.
  - `/admin/support` access for qc, account managers and consultants; they use `/support`.
- **Verified:**
  - `tsc` clean;
  - vitest 241 passed, 3 skipped, including live's `support-rules`, `support-sla` and `support-upload-policy` tests and a new `support-accounts` test (accounts, policy, links, live channels);
  - eslint 220, down from 222;
  - `next build` passes;
  - PGlite: the migration and the import.
- **Not verified:**
  - Live's database tests (`support-db`, `support-attachments`, `support-agent-tools`, `support-realtime`) were not ported, because they need a real Postgres and Redis.
  - Nothing was tried in a browser: no conversation, no 500 MB upload, no milling-centre flow, no live event.
  - The scheduled jobs were not run end to end, because there is no Redis locally.
  - The list and customer-panel SQL for milling centres was only type-checked, not run.
- **Before deploying:**
  - Run migration 0065 on a copy of the phase 2 database and compare the ticket counts.
  - Make sure the worker process runs, since it owns the support jobs.

### Phase H: finish removing Supabase (depends on §6 decision 1)
1. Milling `design-files` and `files` upload routes: Supabase Storage → R2 (`r2-put.ts`).
2. `pricingDb.ts`: replace RPC `get_case_price` with a Drizzle query or a plain SQL function call.
3. Remove `@supabase/ssr` and `@supabase/supabase-js`. Replace the `lib/supabase/*` shims with the session-backed `createClient()` from live's `auth/server.ts`; route handlers keep calling `supabase.auth.getUser()` unchanged.
4. Ops from feature 26, if phase 2 moves to self-hosted Postgres.

**Done when:** `git grep "@supabase/"` returns nothing, and phase 2 runs with no Supabase environment variables.

**Status: done in code (branch `phase2-integration`). The data move is still to do.**
- **Storage moved to R2:**
  - Four upload paths used Supabase Storage: the milling design and production uploads, `POST /api/cases/[id]/files`, and the legacy single-file upload in case creation. All four now use `putLabFile()` (`src/lib/r2-put.ts`).
  - Files go under the case's lab folder at unique keys: `uploads/<id>/<name>`, or case-scoped keys for design outputs and previews. They are stored as proxy URLs.
- **New fix: milling users could not open lab files.**
  - Before: milling pages linked to `/api/cases/files`, which the proxy blocked for them, so only Supabase public URLs worked.
  - Now: they may GET a file only if it is a scan, preview file, output or preview of a case assigned to their centre (`millingCanUseKey`).
  - Reference, hold, chat and teeth-library files are still off limits to them, and so is DELETE.
  - PGlite: 10 access checks.
- **Removed:**
  - The `@supabase/ssr` and `@supabase/supabase-js` packages.
  - `pricingDb.ts`, which had no callers. The SQL function `get_case_price` stays in the database.
  - The generated `database.types.ts`.
  - `delete-old-case-files.mjs`. The R2 retention job covers this.
  - The Supabase steps in `clean-test-data.mjs`.
- **Kept on purpose:** the `src/lib/supabase/server.ts` shim. It now returns the session-backed client and nothing else, so the ~100 routes calling `createClient().auth.getUser()` are unchanged.
- **Data move script:** `scripts/move-supabase-storage-to-r2.ts` (`npm run storage:move-from-supabase`, dry run by default, `--apply`).
  - It copies every file still in Supabase Storage to R2 and rewrites the records that point at it.
  - It only reads Supabase.
  - PGlite dry run: finds the right rows and lab folders and skips files already on R2.
  - Not tested: the real download, R2 copy and update.
- **Ops (feature 26), from live:**
  - `deploy/` (provisioning, Docker Postgres and Redis, nightly and R2 backups, restore, verify), `docker-compose.dev.yml`, and `server:up` / `server:down` / `server:status`, `db:backup`, `db:backup:r2`. All use `db:migrate` (Drizzle) in place of dbmate.
  - `deploy.yml`: pinned actions, host-key fingerprint (secret `VPS_FINGERPRINT`), quoted branch names, concurrency, and a health gate. It still triggers on `phase2` and runs `db:migrate`.
  - `provision-infra.yml` is manual only.
  - `ecosystem.config.js`: removed `iconic-connect-cleanup`. Its script was deleted in Phase F, so PM2 would have crash-looped it. Deploys now `pm2 delete` it. The database and Redis URLs are pinned from `.env`.
  - The nginx streaming settings and `/api/health` were already there.
- **Verified:**
  - `tsc` clean;
  - vitest 241 passed, 3 skipped;
  - eslint 220;
  - `next build` passes;
  - every shell script passes `bash -n`.
- **Before going live, in this order:**
  1. **Do not push to `phase2` yet.** Both `deploy.yml` files target the same server folder (`/home/ubuntu/iconicconnect`) and its `.env`. If that `.env` points at live's database, phase 2's migrations would run against live's different schema. Bringing live's data into phase 2 is its own project (§7).
  2. Move phase 2's own database off Supabase (`deploy/README.md`, "Leaving Supabase"): dump and restore `public`, `db:migrate`, compare counts.
  3. Run the storage move (dry run, then `--apply`), then remove the Supabase env vars.
  4. ~~The R2 retention job deleted every object older than 3 months.~~ Fixed (follow-up commit). It now deletes only case files and support chat files, as recorded in the database:
     - **Case files:** everything related to a case. That is case_files (scans and other uploads, including milling uploads), preview files, reference images, hold images, the case output, preview and teeth-library columns, case chat documents, and any file link inside the case's JSON (`sub_type_data`, `timeline`) or its 3D annotations. The orphan sweep treats those JSON links as references too.
     - **Support chat files:** `sup_attachments`.
     - **Kept, whatever their age:** milling contracts, preference-form images (also when the same file is attached to a case), backups, staged uploads, and objects no record explains (the orphan sweep handles those).
     - If the database read fails, nothing is deleted. Tests: `r2-retention.test.ts`.

### Feature-parity audit (after Phase H)
Every one of live's 70 commits since the branch point (`404632c` → `4a09044`) was checked against phase 2, along with every file live has that phase 2 lacks and every file live changed that phase 2 had not.
- **Found missing and ported:**
  - feature 22 (preference form flow);
  - feature 23 (hold-image and reference-image preview buttons, side-by-side profile cards, long hold-image file names);
  - the extra preference fields on the admin client page from `c86ced7` (phase 2 keeps `modelOnlyLab`);
  - `GET /api/admin/security/audit` (admin-only, now checked through phase 2's `requireAdmin`);
  - `redis-guard.test.ts`;
  - `scripts/diagnose-r2.mjs` (`npm run diagnose:r2`);
  - `.env.example`, with phase 2's `LIVE_UPDATES` and Supabase move variables, un-ignored in `.gitignore`.
- **Confirmed present:**
  - the 3D viewer (`components/viewer3d` is identical to live's) and saved annotations;
  - support conversations, with only wording and milling-side additions in the UI;
  - live updates, chat edit and delete, bulk upload, health, and the security fixes.
- **Not ported, on purpose:**
  - live's schema rewrite (`users`, `files`, `case_details`, `invoice_cases`) and the integration tests written against it;
  - the design-only conversion and per-flow pricing removal;
  - dropping `consultant` and `modelOnlyLab`;
  - the Supabase → local migration and archive scripts (`delete-old-case-files.mjs` still uses Supabase).
- **Verified:**
  - `tsc` clean;
  - vitest 245 passed, 3 skipped;
  - eslint 218, below the 220 baseline;
  - `next build` passes.
- **Tested on a local Docker database:**
  - a default form is created on approval;
  - a lab approved before the feature gets its default form on first visit, with no duplicate on later visits;
  - create, edit, duplicate and delete work, and editing or deleting another lab's form is refused (403);
  - the 5-step form works in a browser with the new fields;
  - the admin client page shows the new fields;
  - not tested: the library-file upload, which needs R2.
- **Found while testing:** the first sign-in after a server restart failed (500), because the session store had its own lazily connecting Redis client. Sessions now use the shared client, as live does (`bda85d4`).
- **Fixed (`6e14b53`):** phase 2's migration history could not build an empty database.
  - `0010` re-created tables from `0006`–`0009`.
  - 8 migration files were missing from the journal.
  - An enum value was used in the same transaction that added it.
  - Supabase-only policies, grants and revokes failed on plain Postgres.
  - Now all 69 migrations apply on a fresh database with the real runner. Databases that are already migrated run nothing.
  - The resulting schema covers the Drizzle schema; differences are only constraint names and the migrations' extra checks and indexes.
  - The local dev database `iconic_phase2` has been rebuilt with the real migration runner, with its data carried over: row counts match and all 83 foreign keys are intact. It also gains the migrations' starter support replies and reply-time targets. The previous copy was dropped after the check.

---

## 5. New database changes for phase 2

All of these are **added** with phase 2's tool, Drizzle migrations numbered `0060` onward. Phase 2's existing `0058_auth_credentials` and `0059_auth_recovery_tokens` keep their numbers. Each one is written by hand from the matching live dbmate file, comes with a matching `down` script kept beside it, and is checked against a copy of phase 2's database.

| New migration | From live file | Change |
|---|---|---|
| `0060_auth_audit_log` | `20261010001800_auth_audit_hardening` (+ the table in `00968b0`) | New table |
| `0061_cases_list_indexes` | drizzle `0059_cases_list_indexes` | Indexes only; check the column names |
| `0062_chat_edit_delete` | `20261125000100`, `20261126000100` | 3 nullable columns on `chat_messages` |
| `0063_notifications_entity` | from the live `notifications` schema | 3 nullable columns |
| `0064_annotations` | `20261027000100` | 2 new tables |
| `0065`–`0068` support | `20261122000100` … `20261124000100` | New `sup_*` tables and enums; `sup_attachments` has R2 columns instead of a `files` reference |
| `0069_activity_log_labels` *(with feature 12/20)* | live `activity_logs` schema | 4 nullable columns |
| ~~`0070_preference_system_default`~~ | — | Not needed: live's preference code never uses the column |

None of them changes or drops a phase 2 table or column. Index migrations are built with `CREATE INDEX CONCURRENTLY` so writes are not blocked in production.

---

## 6. Decisions needed before Phase B

**Decided 2026-12-07:**
- **Database:** self-hosted Postgres, Redis and R2, like live. Supabase is removed completely (Phase H goes ahead).
- **Milling portal support:** moves into the new conversations system **now**, in Phase G, not later. `sup_*` must accept milling-portal users: the "customer" side becomes either a lab or a milling centre.
- **Work starts** with Phases A and B on branch `phase2-integration`, then stops for review.
- **Still open:** decision 2 (production data conversion) and decision 4 (live updates for the milling portal).

1. **Where does phase 2's database live?** The connection pool in phase 2 is still sized for Supabase's hosted database, while live runs self-hosted Postgres. This decides Phase H and feature 26. *Recommendation:* self-hosted Postgres and Redis like live, so both branches run on the same infrastructure.
2. **How does production data reach phase 2's schema?** Today the live database is in the **live** schema (`users`, `files`, `case_details`, …). If phase 2 replaces live in production, the data needs a one-time **live schema → phase 2 schema** conversion, the reverse of live's `migrate-from-supabase` script: `files` back into the four `case_*_files` tables, `case_details` back into `cases`, `users` into `auth_credentials`, and `profiles.clientId` into `sub_users`. That is its own project, with a dry run, row counts and checksums. *It cannot be skipped if phase 2 is to go live.*
3. **Milling portal support:** decided: moved into the new conversations system in Phase G (see the Phase G status).
4. **Live updates for the milling portal:** in Phase D, or later? *Recommendation:* later, as the second step of Phase D.

---

## 7. Risks

| Risk | Impact | How we handle it |
|---|---|---|
| Live code assumes the live schema in places that are easy to miss (`files`, `profiles.clientId`, `case_details`) | Wrong rows or crashes after a port | Port per feature, run `tsc` on every PR (Drizzle types catch missing tables and columns), and port live's integration tests along with the code |
| Role checks copied from live drop `consultant` or the milling roles | Milling users lose access | Search every ported file for role lists; test each milling role against its routes in `proxy.ts` |
| File ownership rules miss a milling-routed case | A milling centre either loses access or gets too much | Explicit tests for a centre reading routed and non-routed cases |
| Migration number clash in `_journal.json` | Drizzle refuses to migrate | Phase 2's numbering decides; new files start at `0060` |
| Production data conversion (decision 2) | Data loss at cutover | Separate project: dry run on a copy, row counts and checksums, a rollback plan, backup to R2 before the cutover |
| The live branch keeps moving while this is done | Phase 2 falls behind again | Note the live commit each phase was ported from, and before each PR review `git log <that commit>..no-supabase-rewrite` |

---

## 8. How we verify each phase

- `npm run lint`, `npx tsc --noEmit`, `npm test` and `npm run build`: green, or no worse than the Phase A baseline.
- The ported live tests run against a database migrated with phase 2's migrations.
- A manual click-through of the lab, staff (admin, qc, designer, account manager, consultant) and milling (admin, production, support) portals for the features in that phase.
- Every new migration applied **and** reversed on a copy of phase 2's database.

## 9. Out of scope

- Changing phase 2's existing tables into live's structure.
- Removing the milling portal, the flows, the service types, model-only labs or the `consultant` role.
- The production cutover itself (decision 2). It is planned separately once this integration is done.
