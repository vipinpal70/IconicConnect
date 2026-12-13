# Fix: Case Details for "3D Model" cases

Status: **approved. Steps 1 and 2 and section 6.1 are implemented. Browser check and the check for affected invoices are pending (local database was not running). Section 6.2 is not started.**
Branch: `no-supabase-rewrite`

## 1. Problem

When a 3D Model case is created, the form asks for Case Type, Model Type, Articulator, Drain Holes and Die (with die teeth).
The **Case Details** card on the case page does not show these as separate fields. Their values are joined into one "Case Sub Type" line with no labels.

## 2. Root cause

The bug is in the display code only. The form, API and database handle the data correctly.

`renderSubTypeSummary()` in `src/components/CaseDetailView.tsx:311` takes every text value in `subTypeData`, drops the field names, and joins the values with " - ".
This works for "Crown" or "Full Denture - Upper". It does not work for Yes/No answers.

Output of the current function, run with keys in the order Postgres `jsonb` returns them:

| What the lab selected | What Case Details shows now |
|---|---|
| Quad Model, Hollow, Articulator = Yes, Drain Holes = No | `Quad Model - Hollow - No - Yes` |
| Quad Model, Hollow, Articulator = No, Drain Holes = Yes, Die = Yes | `Yes - Quad Model - Hollow - Yes - No` |
| Quad Model, Hollow, **only Articulator** = Yes | `Quad Model - Hollow - Yes` |
| Quad Model, Hollow, **only Drain Holes** = Yes | `Quad Model - Hollow - Yes` |

- The last two rows are different orders but look the same, so a designer can build the wrong model.
- The order is also misleading. `jsonb` sorts keys by length, so Drain Holes comes before Articulator and Die comes first.

Two other rows on the card are wrong for this category:

- **Model Required** is always shown, although this question does not apply to 3D Model. It normally shows "—".
- **Teeth** does not say that these are the *die* teeth. It can also show leftover teeth when Die is not selected (see 6.1).

## 3. What was reviewed

| Layer | File | Result |
|---|---|---|
| Create forms | `AddCaseDialog.tsx`, `client/(dashboard)/cases/page.tsx` (single and bulk), `ThreeShapeImport/DraftCaseForm.tsx` | Send `caseType1`, `caseType2`, `articulator`, `drainHoles`, `die`, `teeth`. OK |
| Field definitions | `src/lib/case-hierarchy.ts` | Already has the correct labels and order. Will be reused |
| Create API | `POST /api/cases` | Saves `subTypeData` unchanged. OK |
| Database | `cases.sub_type_data` (jsonb), trigger `cases_before_write` | All fields are kept. OK, no migration needed |
| Detail API | `GET /api/cases/[id]`, `src/lib/case-detail.ts` | Returns the full `subTypeData`. OK |
| Detail page | `src/components/CaseDetailView.tsx` | **The bug is here** |
| Other views | Staff, admin and client case lists, their CSV exports, admin case popup | Same unlabelled joining |

The staff, admin and client case pages all use `CaseDetailView`, so one fix covers all three.

**Not checked:** the stored row for case `1c0110a9-01b3-4c16-b59d-cc212cea0ab8`. The local database (port 5433) was not running. The conclusion comes from the code and from running the real function on sample data. I will check this row first, before changing code.

## 4. Proposed result

For the **3D Model** category only:

| Row | Value | If not selected |
|---|---|---|
| Category | 3D Model | |
| Case Type | Quad Model | — |
| Model Type | Hollow | Not specified |
| Articulator | Yes / No | Not specified |
| Drain Holes | Yes / No | Not specified |
| Die (per tooth) | Yes / No | No (an unticked checkbox means No) |
| Die Teeth | #3, #4 (Universal) | Row shown only when Die = Yes |

- "Case Sub Type", "Model Required" and "Teeth" are replaced by the rows above.
- All other rows (files, teeth library, designer, QC, dates, notes) stay the same.
- The line under the case number becomes `3D Model · Quad Model - Hollow (+Articulator, Drain Holes)`. Only add-ons set to Yes are listed. The invoice case sheet already uses this style.
- "Not specified" is kept separate from "No", so staff know when they need to ask the lab.
- Other categories do not change.

## 5. Implementation steps

### Step 1: Case details (the reported bug)

1. `src/lib/case-hierarchy.ts`: add two small pure functions.
   - `getModelDetailRows(subTypeData)` returns the labelled rows, using the labels and order in `CASE_HIERARCHY['3D Model']`.
   - `formatModelSummary(subTypeData)` returns `Quad Model - Hollow (+Articulator, Drain Holes)`.
2. `src/components/CaseDetailView.tsx`: when the category is `3D Model`, show these rows and use the new summary in the page header.
3. Add `src/lib/__tests__/case-hierarchy.test.ts`. Cases: all fields set, only Articulator, only Drain Holes, Die with teeth, Die off with leftover teeth, empty or null data.

### Step 2: Same problem in lists (recommended)

Use `formatModelSummary` for 3D Model cases in:

- `src/app/(ops)/cases/page.tsx`: table and CSV
- `src/app/admin/(dashboard)/cases/page.tsx`: table, CSV and case popup. The popup also shows "Model required", which will be hidden for 3D Model
- `src/app/client/(dashboard)/cases/page.tsx`: table and CSV

### Verification

- Run the new unit tests, the existing test suite, ESLint on changed files and the TypeScript check.
- With the local database running, open the reported case and one 3D Model case per combination above, as staff and as a lab.
- Open one Crown & Bridge, one Denture and one Implants case to confirm nothing changed.

### Risk

Low. Display only: no API, database, cache or pricing change. Existing cases are fixed automatically because their data is already saved. Rollback is a normal revert.

## 6. Other issues found (not part of this fix)

### 6.1 Extra charge on 3D Model invoices (fixed for new invoices)

If a user selects Model Required = Yes (or picks teeth) and **then** changes the category to 3D Model, the forms do not clear those answers. They are hidden but still saved.

`src/lib/invoice.ts:306-311` charges the "Model - 3D Model" add-on for **any** case with `modelRequired = 'yes'`, including 3D Model cases. The client billing total and the case sheet total do not add this charge, so the invoice can be higher than both.

Confirmed with a test. I have not confirmed that any real case or invoice is affected. Suggested fix: clear these fields on category change, ignore them on the server for 3D Model, and skip 3D Model cases in that invoice loop. This affects money, so it should be a separate change.

### 6.2 Implant teeth label

`CaseDetailView.tsx` and the admin popup check for the old category name `"Implant"`, but new cases use `"Implants"` and `"Implant Bars"`. Those cases show "Teeth" instead of "Implant Teeth", and the Crown & Bridge teeth are not shown at all.

## 7. Decisions needed

1. **Scope:** Step 1 only, or Steps 1 and 2? Recommended: both, so the lists and the case page agree.
2. **Empty answers:** show "Not specified"? Recommended: yes.
3. **Section 6:** fix 6.1 and 6.2 as separate changes? Recommended: yes, 6.1 first.
