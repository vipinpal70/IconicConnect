# Fix: scans look shredded ("crumpled film") in the 3D preview

**Branches:** `no-supabase-rewrite` (live) and `phase2-integration`. The patch and the test file are identical on both.

**Status:** **fixed and live.** Implemented and verified on `no-supabase-rewrite` (`3585c8d`), ported to `phase2-integration` (`9b74fc3`), both pushed, deployed to the live server, and confirmed working on live by the user on 2026-12-22 (see §8.1 and §12).

**Date:** 2026-12-22

This file is the single source of truth for this issue: what users see, why it happens, how it was proven, the fix, the decisions taken and what changed. Update §11 (change log) as the work proceeds.

---

## 1. Summary

Some 3Shape scans look shredded in the live 3D preview. The same files look perfect in 3Shape's own viewer.

**Cause:** our speed-up patch for the 3Shape file reader (`patches/3shape-dcm+1.0.0.patch`) is broken by the code minifier that Next.js uses for production builds (SWC).

- The minifier rewrites one line of the patch so that a write is saved into an array that has just been thrown away.
- From that point on, the reader joins the wrong points into triangles.
- Every point number is still valid and the triangle count is still correct, so no error appears. The mesh looks like crumpled film over the scan.

**What is not the cause:**
- The browser.
- The graphics card or driver.
- The case files.
- The download or unzip.
- The viewer's drawing code.

**Why nobody saw it in development:** development (`next dev`) and the unit tests run unminified code, which is correct. Only the minified production build is broken.

**Fix:** change the patch so the reader's edge arrays are never replaced inside the function the minifier rewrites. Then add a test that minifies the reader with Next's own minifier and checks the output, so this cannot come back unnoticed.

---

## 2. What users see

**Case 35831 (upper jaw, lab model scan from a 3Shape D750 scanner):**
- In the live preview, the upper `PreparationScan.dcm` is covered in long, stretched slivers and speckled "foil".
- The lower jaw in the same view is perfect.
- 3Shape's viewer shows the same case correctly.

**Earlier video, from another case:**
- The white (preparation) scan is shredded.
- The other scans in the same frame are fine.
- The slivers rotate rigidly with the model, so it is broken geometry, not screen flicker.

**Earlier image:** half of a scan is clean and half is shredded. This matches the mechanism in §3: everything decoded after the corrupted step is wrong.

---

## 3. Root cause

### 3.1 How a 3Shape `.dcm` scan stores triangles

A DCM file has two parts:
- **Points (vertices).** These are encrypted in schema CE and protected by a checksum.
- **A stream of small instructions (facets).** The reader replays them to build triangles. While doing so it keeps a running loop of "open edges": the current boundary of the surface built so far.

Each instruction emits at most one triangle. The facet section has **no checksum**. The library only checks that the final triangle count matches the header.

### 3.2 Our patch (added 2026-11-18, commit `ffe0fde`)

The upstream library used `Array.splice` on plain arrays, which makes decoding quadratic: several seconds per scan. Our patch stores the edge loop as a doubly linked list in four typed arrays:
- `edgeStart`
- `edgeEnd`
- `nextNode`
- `prevNode`

The arrays start at 1,024 slots. `allocNode()` doubles them when they are full, which means it **assigns new arrays** to those variables.

```js
// patched parser.mjs (source, correct)
const extendCurrentEdge = (v) => {
  ...
  edgeEnd[cur] = v;
  insertAfter(cur, allocNode(v, e));   // allocNode may replace nextNode/prevNode/... with bigger arrays
};
const insertAfter = (anchor, id) => {
  nextNode[id] = nextNode[anchor];     // runs after allocNode, so it sees the new arrays
  ...
};
```

### 3.3 What the production minifier makes of it

SWC's compress step inlines `insertAfter` and moves the `allocNode` call into the index position.

Taken from a real Next.js 16.3.8 production build (`h` is `nextNode`, `p` is `allocNode`):

```js
h[r = p(e, l)] = h[t]
// i.e. nextNode[id = allocNode(v, e)] = nextNode[anchor]
```

JavaScript works out *which array* `nextNode` is **before** it runs `allocNode`. When `allocNode` grows the arrays, that one link is written into the old array, which is then discarded. In the new array, the new edge's "next" pointer stays 0.

From then on, walking the edge loop takes a wrong turn, and every later triangle joins the wrong points. The points are all real and in range, and the triangle count is unchanged, so the library accepts the result.

### 3.4 Why only some scans break

- The arrays grow at 1,024, 2,048, 4,096 and 8,192 live edge nodes. Every scan in case 35831 passes 1,024.
- Each growth loses one link. Whether that lost link is ever followed depends on the scan's data.
- In case 35831, the two upper files break and the lower and bite files come out identical. The same pattern explains why some cases look fine and others don't.

---

## 4. Evidence: what was tested and ruled out

All tests ran locally on this machine. Patient files were never uploaded anywhere. Temporary copies were deleted afterwards.

| # | Test | Result | Conclusion |
|---|---|---|---|
| 1 | Decode every DCM in case 35831 with the patched and the original library (unminified) | Identical output. Both preparation scans are watertight, with no open, non-manifold or degenerate edges | Files and source code are correct |
| 2 | Draw the decoded scans like the viewer does: software renderer, then this PC's Intel GPU through D3D11, Vulkan and D3D11on12 | Clean | GPU and driver are not the cause |
| 3 | Run the app's real loading code (download, streaming unzip, decode) on the zip in Edge | Clean | Loading pipeline (unminified) is correct |
| 4 | Feed the zip to `extractMeshEntries` in 8 chunk patterns, from 1 byte to the whole file | Byte-identical files every time | Download and unzip are not the cause |
| 5 | Change 1–32 characters of the facet section | Reader **rejects** the file with an error | Damaged bytes would show an error, not shredding |
| 6 | Run the real `Dental3DViewer` (React, R3F, worker, cache, BVH) on the Intel GPU | Clean from every angle | Viewer code (unminified) is correct |
| 7 | Minify the patched reader with Next's SWC (compress + mangle) and decode | **Upper PreparationScan: 323,105 point references wrong; SID.UpperPrep: 279,621 wrong.** Same triangle count, no error. Lower and bite scans identical | Minified reader is broken |
| 8 | Minifier variants | Compress only: broken. Mangle only: fine. **Original library** fully minified: fine | The compress step plus **our patch** triggers it |
| 9 | Minified reader with arrays big enough never to grow | Identical | Array growth is the trigger |
| 10 | **Real Next.js 16.3.8 production build** decoding the scans in the browser | Lower: same as source. Upper: different (hash `-1797487032` vs source `1164996036`) | Confirmed in a real production build |
| 11 | Library's public sample `example_ce.dcm` (no patient data), minified | 213,075 point references wrong | A regression test needs no patient data |

**Edge-node counts:** these are the highest edge-node slot each file uses while decoding. Growth happens at 1,024.

| File | Points | Highest slot | Minified result |
|---|---|---|---|
| Upper `PreparationScan.dcm` (case 35831) | 102,650 | 9,910 | **broken** |
| `AuxScanDir/SID.UpperPrep.DCM` | 102,650 | 8,571 | **broken** |
| Lower `PreparationScan.dcm` | 46,716 | 5,960 | fine (lucky) |
| `AuxScanDir/SID.LowerPrep.DCM` | 50,700 | 4,093 | fine (lucky) |
| `AuxScanDir/SID.BiteScan.DCM` | 128,688 | 7,659 | fine (lucky) |
| Library sample `example_ce.dcm` | 59,091 | 6,327 | **broken** |
| Library sample `example_ca.dcm` | 7,755 | 1,182 | fine (lucky) |

**Other code checked:**
- Our STL weld code (`stl-weld.ts`) uses fixed-size arrays and has no such pattern.
- The viewer never converts point numbers to 16-bit.
- The drawing helper (BVH) never changes a mesh's triangle list.

---

## 5. What is affected

- **Every DCM preview on a production build since the patch went live.**
  - On `no-supabase-rewrite`: since commit `ffe0fde` (2026-11-18).
  - On `phase2-integration`: since commit `aebbf1d` (2026-12-09).
  - This covers case submissions and design outputs. Whether a given scan breaks depends on its data.
- **Not affected:**
  - STL, PLY and OBJ files (they don't use this reader).
  - Stored files: the R2 objects are untouched and correct.
  - Downloads.
- **No data migration is needed.** The reader runs in the user's browser, so a deploy plus a page reload fixes every case. Parsed models are kept in memory only, so there's no stale saved copy to clear.
- **Possible side effect: saved annotations.** If a user drew marks on a shredded scan, the marks were placed on the wrong surface and may float off the real scan after the fix (see §10).

---

## 6. Solution options and decision

| Option | Description | Verdict |
|---|---|---|
| **A. Grow arrays only between instructions** | `allocNode` never replaces arrays. Growth runs as its own statement at the top of the instruction loop. Each instruction needs at most one new node, so one free slot per step is enough | **Chosen.** Same speed and memory as today. Removes the pattern the minifier breaks. Small change to the patch |
| B. Size the arrays once, up front | Allocate for the worst case (facet payload length) so they never grow | Rejected: about 16 bytes per facet byte. Fine for normal scans, but hundreds of MB for very large files (files up to 400 MB are allowed) |
| C. Store `allocNode`'s result in a local variable first | `const id = allocNode(...); insertAfter(cur, id)` | Rejected: the minifier merges single-use variables back into the expression, so it could re-create the bug |
| D. Remove the patch (upstream library) | Original code survives minification | Rejected: quadratic decoding, several seconds per scan and ~21 s for large cases (see `enhance-3d-preview-plan.md`) |
| E. Turn off minification or the compress step | Avoids the miscompile | Rejected: Next has no per-file switch. Turning it off for the whole app makes every page bigger and slower |
| F. Upgrade Next/SWC | Might contain a fix | Rejected for now: unknown whether it's fixed, and a much larger change. The new test will detect this either way |
| G. Move the reader into our own source code | Easier to own and test | Rejected for now: bigger change, and the same minifier still runs over it. The test (§7.2) is what matters |

**Decision:** A, plus a minification regression test (§7.2).

Two small robustness changes go in the same edit:
- `faces` (the output triangle array) is already sized for the maximum possible triangle count, so its never-used growth branch is removed. An explicit error replaces it.
- `freeNodes` is cleared in place instead of being replaced.

After this, no array used inside the hot helpers is ever replaced mid-expression.

---

## 7. Planned changes, file by file

### 7.1 `patches/3shape-dcm+1.0.0.patch`

Edit `node_modules/3shape-dcm/parser.mjs` (inside `decodeFacets`), then regenerate the patch with `npx patch-package 3shape-dcm`. Planned code, as a sketch:

```js
// One triangle per instruction at most, so `faces` never needs to grow
const faces = new Uint32Array(data.length * 3 + 3);
let faceCount = 0;
const pushFace = (a, b, c) => {
  if (faceCount + 3 > faces.length) throw new HPSError('Facet stream produced more triangles than instructions', 'PARSE_ERROR');
  faces[faceCount++] = a; faces[faceCount++] = b; faces[faceCount++] = c;
};

// Edge nodes. The arrays are replaced ONLY in growNodes(), which runs as its own statement at the
// top of the instruction loop, never inside allocNode(). Production minifiers (SWC) inline
// allocNode() into `nextNode[allocNode(..)] = ...`, which picks the array before the call; if the
// call replaced the array, that write was lost and the rest of the mesh came out scrambled.
let capacity = 1024;
let edgeStart = new Int32Array(capacity); /* edgeEnd, nextNode, prevNode likewise */
const freeNodes = [];
const growNodes = () => { capacity *= 2; /* copy the four arrays into new ones of `capacity` */ };
const allocNode = (s, e) => {
  const id = freeNodes.length > 0 ? freeNodes.pop() : nodeTop++;
  if (id >= capacity) throw new HPSError('Edge list outgrew its buffer', 'PARSE_ERROR'); // cannot happen: see loop
  edgeStart[id] = s; edgeEnd[id] = e;
  return id;
};
// restartFace(): `freeNodes.length = 0` instead of `freeNodes = []`

while (!reader.eof) {
  // Each instruction allocates at most one new node (a restart resets to 3), so keep one free slot
  if (nodeTop >= capacity) growNodes();
  ...
}
```

**Unchanged:**
- Every decoding rule and the output order (triangle for triangle).
- The 16- then 32-bit retry.
- All error messages for real format errors.

### 7.2 `src/lib/__tests__/model-pipeline.test.ts`

Add a test block named "patched 3shape-dcm decoder survives production minification". It will:
1. Minify `node_modules/3shape-dcm/parser.mjs` and `crypto.mjs` with **Next's own SWC minifier** (`next/dist/build/swc` → `loadBindings()`, `minify(src, { compress: true, mangle: true, module: true })`).
2. Write the result to a temporary folder and import it.
3. Decode `example_ca.dcm` and `example_ce.dcm` (the library's public samples; no patient data).
4. Expect the **same triangle digests** as the existing upstream test (`2a2a01f901269e34`, `25b7393cb1f12c95`).

It must **fail before the fix**: `example_ce.dcm` currently gives a different digest. It must pass after.

Note: `next/dist/build/swc` is an internal Next API. It is the same engine the production build uses, as confirmed in §4 test 10. If a Next upgrade moves it, this test fails loudly and must be pointed at the new location; it must not be deleted.

### 7.3 No other files

There are no changes to:
- the viewer components;
- `model-pipeline.ts`;
- the API, database or stored files.

---

## 8. Verification plan

**Acceptance criteria:**
- Case 35831's upper scan decodes identically in a minified production build and in source.
- No regression in other decoding or in speed.

1. **Red:** run the new test before changing the patch. It fails on `example_ce.dcm`.
2. **Green:** after the fix, `npx vitest run src/lib/__tests__/model-pipeline.test.ts` passes, including the existing upstream-identity tests.
3. **Patch applies cleanly:** apply the regenerated patch to a clean copy of upstream `parser.mjs` (`patch -p3`). This proves that `npm ci` plus `postinstall: patch-package` on the server produces the fixed file.
4. **Real production build, case 35831:**
   - Rebuild the scratch Next.js 16.3.8 mini app with the fixed library. It lives in a temporary folder and is not committed.
   - Decode all 5 DCMs of case 35831 in the browser.
   - Every hash must match the source: upper `1164996036`, lower `-537051637`, plus the 3 helper scans.
   - Patient files stay local and are deleted afterwards.
5. **Visual check:** run the real `Dental3DViewer` on case 35831. The upper scan is clean (as in §4 test 6).
6. **Speed:** decoding time for case 35831 is unchanged; it is still linear.
7. **Project checks:** `npm test` (non-database tests), `npx tsc --noEmit`, `npm run lint`, `npm run build`.
8. **Wider check (recommended):** use the production-build method (step 4) on the sample cases in `D:\case files` (DCM, STL and PLY). This confirms nothing else in the model worker is changed by the minifier.
9. **After deploy (live):**
   - Open case 35831: the upper scan must be clean.
   - Reopen the case from the earlier video: the white scan must be clean.

### 8.1 Results (2026-12-22, `no-supabase-rewrite`)

| Step | Result |
|---|---|
| 1. Red | New test failed before the fix: `example_ce.dcm` had the right triangle count but the wrong triangles (digest `e2f17493df9cc09a` instead of `25b7393cb1f12c95`) |
| 2. Green | `model-pipeline.test.ts`: 13 of 13 pass, including the new minification test |
| 3. Patch applies cleanly | Applied to pristine upstream `parser.mjs` (blob `d4a5d66`): result is byte-identical to the fixed file (blob `75d6a86`) |
| 4. Real production build (Next.js 16.3.8, browser) | All 5 DCMs of case 35831 match upstream: upper `1164996036`, lower `-537051637`, SID.UpperPrep `1319484046`, SID.LowerPrep `-1814092469`, SID.BiteScan `1837981899`. The minified code still contains `h[r=A(e,l)]=h[t]`, but `A` (allocNode) no longer replaces `h`, so it is harmless. This confirms why option C would not have been enough |
| 5. Visual check | Real `Dental3DViewer` with an SWC-minified model worker on this PC's Intel GPU. **Old patch:** the upper scan is crumpled, matching the live screenshot. **Fixed patch:** the upper scan is clean |
| 6. Speed | Minified, all 5 scans of case 35831: old 141 ms, fixed 141 ms (median of 5 runs). No change |
| 7. Project checks | `vitest run`: 248 passed, 129 skipped (the skipped tests are database integration tests, which need the test database and were not run). `tsc --noEmit`: clean. `eslint` on the changed test: clean. `npm run build`: succeeds, and the built chunk `3u2sh-dbko0bt.js` contains the fixed reader |
| 8. Wider check | Whole model pipeline (unzip, decode, weld, normals, drawing BVH, display LOD), SWC-minified vs plain, on 8 archives: the 7 in `D:\case files` (3Shape DCM, iTero STL, Medit PLY with colours, STL model bases) plus case 35831. **All 35 meshes are bit-identical**: points, triangles, normals, colours, BVH and the 1 simplified display copy. Nothing else in the model worker is changed by the minifier |
| 9. After deploy | Done on 2026-12-22: the user deployed `no-supabase-rewrite` to the live server and confirmed the 3D preview is working on live. This was checked by the user in the live app, not by me |

---

## 9. Rollout

1. Implement and verify on `no-supabase-rewrite` (live), as one commit: `fix(viewer3d): stop the production minifier from scrambling large 3Shape scans`. It contains the patch, the test, and this plan's status update.
2. Cherry-pick to `phase2-integration` (worktree `D:\IconicConnect-phase2`). Run the same tests.
3. Push both branches **only after approval**.
4. **Deploy on the live server** (the user does this manually): pull, run `npm ci --include=dev` (applies the patch), build, restart PM2.
5. Users reload the page. Nothing else to clear.

---

## 10. Risks and open questions

| Risk / question | Handling |
|---|---|
| Saved annotations drawn on shredded scans now sit off the real surface | Check (read-only) whether any saved annotations exist on DCM cases. If so, tell the affected users or labs |
| The minifier may have other bugs in other code (three.js loaders, meshoptimizer, fflate, our code) | §8 step 8 checks all formats through a real production build. The new test only guards the 3Shape reader |
| The test depends on a Next internal path | Documented in §7.2. It fails loudly if moved |
| Report the bug to SWC upstream so others are protected | Optional follow-up. It's an outward-facing action, so it needs your approval |
| Exact list of affected cases is unknown (it depends on the data) | Not needed: the fix is in the browser and applies to every case on reload |

---

## 11. Decision log

| Date | Decision | Reason |
|---|---|---|
| 2026-12-22 | Root cause: SWC compress miscompiles our patch at array growth | §4 tests 7–11. The source, GPU, files and download were all ruled out (tests 1–6) |
| 2026-12-22 | Fix with option A (grow only between instructions) | Same speed and memory. Removes the miscompiled pattern (§6) |
| 2026-12-22 | Guard with a minification test that uses Next's SWC and the library's public samples | Unminified tests could never catch this. No patient data in the repo |
| 2026-12-22 | No code changes until this plan is approved | User instruction |
| 2026-12-22 | Plan approved; implemented as planned | User approval |
| 2026-12-22 | Also remove `faces` growth (it could never trigger) and clear `freeNodes` in place | No array or list used by the helpers is replaced inside an expression any more. Same output (step 4) |
| 2026-12-22 | The regression test uses the library's public samples, not case 35831 | `example_ce.dcm` reproduces the bug (red step), so no patient data goes in the repo |

## 12. Change log

| Date | Change | Files | Commit |
|---|---|---|---|
| 2026-12-22 | Plan written and approved | `fix-3d-preview-implementation-plan.md` | with the fix |
| 2026-12-22 | **Fix:** edge arrays grow only between instructions (`growNodes()` at the top of the loop); `allocNode()` never replaces them. `faces` has a fixed size with an explicit error. `freeNodes` is cleared in place | `patches/3shape-dcm+1.0.0.patch` (regenerated with `npx patch-package 3shape-dcm`) | `no-supabase-rewrite`: `3585c8d` |
| 2026-12-22 | **Test:** "decodes the samples identically after production minification (SWC)" added. Shared `UPSTREAM_TRIANGLES` and `triangleDigest` helpers | `src/lib/__tests__/model-pipeline.test.ts` | same commit |
| 2026-12-22 | Ported (cherry-pick, no conflicts). Worktree reinstalled from the pristine file with `npx patch-package`; tests (283 passed, 3 skipped), `tsc` and `npm run build` pass | same files | `phase2-integration`: `9b74fc3` |
| 2026-12-22 | Both branches pushed to origin (user approved) | — | `3585c8d`, `9b74fc3` |
| 2026-12-22 | Deployed `no-supabase-rewrite` to the live server; user confirmed the 3D preview works on live | — | `3585c8d` |
| 2026-12-22 | Plan updated with the deploy result | `fix-3d-preview-implementation-plan.md` | not committed yet |

### Still open

- **Saved marks:** marks saved on a shredded scan before the fix may now sit off the real surface (§10). This hasn't been checked, because the live database wasn't available.
- **Report the minifier bug upstream to SWC:** optional, and it needs approval because it's an outward-facing action (§10).
- **`phase2-integration` is pushed but not deployed:** it goes live whenever that branch is deployed.

---

## Appendix: earlier explanations that turned out wrong

These were considered during the investigation and disproved. They are listed so nobody chases them again.

- **"3Shape's closing triangles (long flat base) cause the slivers."** The base is real geometry and draws cleanly (§4 test 2).
- **"The browser or graphics card."** It draws correctly on software, D3D11, Vulkan and D3D11on12 (§4 test 2), and the real viewer is clean (test 6).
- **"Point numbers cut to 16 bits."** This produces a similar but different look (big fans). The viewer never does it.
- **"A different file or case."** The same file breaks only after minification (§4 tests 7–10).
