# Plan: improve the 3D preview (full 360° rotation and performance)

Branch: `feat/3d-scan-visualization` · Status: **implemented (not yet committed)**. See §10 for what changed and the measured results.

Decisions so far:
- Free 360° rotation is the default.
- Rotation is manual only (no auto-spin).

## 1. Problems reported

1. The model cannot be rotated a full 360°.
2. The viewer is slow.

## 2. Evidence from the sample cases (`D:\case files`)

All 7 ZIPs were run through the viewer's own selection code (`classifyArchiveEntry`, `selectEntries`) and the same decode, weld and BVH steps the worker runs.

- **Machine:** this one, under Node 24.
- **Browser:** V8 is the same engine, so browser times will be similar. GPU frame rates were **not** measured; that needs the app running (see §6).

| Sample | Source | What the viewer loads today | Total triangles loaded | Parse + weld + BVH today |
|---|---|---|---|---|
| Bowman VHDental Z036 | 3Shape (DCM) | 7 scans (incl. `Backup/` copies) | 3.7 M | **≈ 21 s** |
| 840315 Hannes Garrett I061 | 3Shape (DCM) | 6 scans (incl. 4 `AuxScanDir/SID.*`) | 2.2 M | ≈ 11 s |
| LS-4 Nguyen May Chan | 3Shape (DCM) | 3 scans | 1.2 M | ≈ 8 s |
| 17929 Terrance Robinson | 3Shape (DCM) | 6 scans (incl. 4 `AuxScanDir/SID.*`) | 0.6 M | ≈ 3.5 s |
| CN30871 432 | iTero (STL) | 2 jaws | 1.5 M | ≈ 2.4 s |
| MARZIEH MALEKLOO #151 | Medit (PLY, vertex colours) | 4 (2 jaws + 2 bite pieces) | 0.6 M | ≈ 0.3 s |
| Masztalar Kevin #732 | STL (modelbase + jaws) | **fails to open** | (6.6 M jaw + 1.2 M others) | (≈ 15 s if it opened) |

### 2.1 Findings

**F1. The DCM parser is the main cause of slow loading** (3Shape cases).
- The `3shape-dcm` package (MIT) decodes the triangle strip by keeping its edge list in JS arrays and calling `Array.splice` on every triangle, so the cost grows with the square of the mesh size.
- A CPU profile shows 99% of parse time in `usePrevious`, `useNext` and `extendCurrentEdge`.
- **Prototype** (scratchpad only): the same algorithm on a linked list in typed arrays.
  - Output is **byte-identical on all 29 readable DCMs**.
  - Parse time is **38.2 s → 1.2 s (≈ 32× faster)**; for example, MB Preparation scan goes from 4.6 s to 0.12 s.
  - Encrypted library parts fail the same way in both versions.

**F2. The viewer loads (and shows) files it shouldn't.**
- `Backup/Scans/...` and `Scans/AuxScanDir/SID.*` count as scans because their path contains `Scans`.
  - Bowman's `Backup` scans sit in a **different coordinate frame** (about 60 mm away), so if switched on they pull the camera far away.
- Terrance and Hannes have no "MB … scan" files, so the current default-visibility rule shows all 6 meshes at once. These are AuxScanDir copies, a bite scan and a multi-die scan, overlapping the real preparation and antagonist scans. That looks broken and costs draw time.
- Hidden scans are still fully parsed and BVH-indexed. For Bowman that is about 12 s of the 21 s.

**F3. A 316 MB STL (6.6 M triangles) cannot be opened at all.**
- Masztalar's `UpperJaw.stl` exceeds the 128 MB per-file limit and the 320 MB total limit.
- The archive reader then throws, and **the whole case fails**, not just that file.
- Even if allowed, `mergeVertices` takes **10.3 s** on it.
- A prototype hash-based welder that reads binary STL straight into indexed arrays does it in **0.67 s** (iTero jaw: 1.18 s → 0.07 s) with the same vertex count, and without the large temporary arrays.

**F4. Scan orientation differs by vendor.** I measured each mesh's "occlusal axis" (its direction of least spread).

| Source | Occlusal axis |
|---|---|
| 3Shape DCM (all four cases) and iTero STL | **Y** |
| Medit PLY and the Masztalar STLs | **Z** |

The camera assumes Y is up, so Z-up scans open side-on and turntable rotation spins them about the wrong axis.

**F5. Rotation and rendering (from the code).**

| # | Finding | Where |
|---|---|---|
| R1 | `OrbitControls` limits vertical rotation to 0–180° and keeps the camera upright, so you cannot rotate over the top or bottom. **This is the 360° problem.** | [Dental3DViewer.tsx:1088](src/components/viewer3d/Dental3DViewer.tsx#L1088) |
| R2 | The "Top" preset sits exactly on the pole, so the view jumps when you drag from it. | [Dental3DViewer.tsx:258](src/components/viewer3d/Dental3DViewer.tsx#L258) |
| R3 | There are no Bottom or Back presets. | `setCameraView` |
| R4 | Rotation is completely off while any drawing tool is selected. | [DrawingInteraction.tsx:99-104](src/components/viewer3d/DrawingInteraction.tsx#L99-L104) |
| P1 | The scene redraws continuously (about 60 fps) even when idle. | Canvas `frameloop` default |
| P2 | Resolution up to dpr 1.75 with MSAA, even while dragging. | Canvas |
| P3 | Every annotation has pointer handlers, so R3F raycasts all strokes (no BVH for lines) on **every pointer move**. Rotation slows down as markups grow. | [AnnotationRenderer.tsx:63-95](src/components/viewer3d/AnnotationRenderer.tsx#L63-L95) |
| P4 | Each pin and measurement `<Html>` label updates the DOM every frame. | AnnotationRenderer |
| P5 | `shadows` is on with no shadow-casting light (wasted work). | Canvas, ModelMesh |
| P6 | Changing material, opacity or wireframe recreates materials and recompiles shaders (brief freeze). | [ModelMesh.tsx:140-153](src/components/viewer3d/ModelMesh.tsx#L140-L153) |
| P7 | The BVH (only needed for drawing) is built before the model is shown. It takes 2.2 s on the 6.6 M jaw. | model-pipeline.ts |

## 3. Proposed changes

### Phase 1: free 360° rotation

1. **Use drei `TrackballControls`** (already installed).
   - Rotation is unlimited in every direction, with smooth inertia.
   - Left-drag rotates, right-drag pans, wheel zooms, as today.
   - The existing framing logic (distance limits) is kept.
2. **Presets set both camera position and up-direction**: Top, **Bottom**, Front, **Back**, Left, Right, Reset. This removes the pole jump.
3. **Auto-orient each model** (F4).
   - Find the occlusal axis of the visible meshes and snap it to the nearest world axis.
   - Set the camera's "up" and the Front preset from it, so every vendor opens the same way.
   - **Only the camera changes.** Geometry and saved annotation coordinates are never touched.
4. **Rotate while drawing** (R4): with a drawing tool selected, right-drag rotates and left-drag still draws, with a hint in the hint bar. *Needs your OK (Q1).*

### Phase 2: load fast, load only what is shown

1. **Fix the DCM decoder** (F1).
   - Ship the linked-list decoder as a patch to `3shape-dcm` (one function, about 80 lines).
   - Add a parity test against the sample files' triangle counts.
   - Expected 3Shape parse time: **≈ 30× faster.** *How to ship it is Q2.*
2. **Fast STL welder** (F3) for binary STL. ASCII STL keeps the current loader. Expected **≈ 15× faster**, with much lower peak memory.
3. **Smarter selection and default visibility** (F2).

   | Files | Treatment |
   |---|---|
   | `Backup/` folders | Ignored |
   | `Scans/Upper` and `Scans/Lower` | Primary scans; show the best one per jaw: `MB … scan` → `… Scan` → `Raw …` → `PrePreparation…` |
   | `AuxScanDir/SID.*`, `Misc/`, bite scans (`BiteScan`, `TotalJaw*`), other `Raw`/`PrePreparation` | Listed but hidden |
   | CAD restorations in design outputs | Always shown |

4. **Lazy decode.** Hidden meshes are listed in the Layers panel and decoded the first time they are switched on (bytes kept in the worker).
5. **BVH after first view.** Show the model first, then build the drawing BVH in the background. Drawing tools show "preparing…" for the fraction of a second it takes.
6. **Per-file failures don't fail the case** (F3). An over-limit or unreadable file becomes a "skipped" row in the Layers panel and the rest still opens.
7. **Limits for very large scans** (F3).
   - Raise the per-file limit to about **400 MB**, made safe by the low-memory welder.
   - Above about **2 M triangles**, simplify for display in the worker with an error bound of about 0.01 mm, which is invisible at screen scale. Raycasting for drawing still uses the full mesh, so marks land exactly on the surface.
   - This needs `meshoptimizer` (WASM, about 50 KB, MIT). *Q3.*

### Phase 3: smooth rendering

1. **Render on demand** (`frameloop="demand"`). Redraw on camera move, load, visibility, material or annotation change. Idle GPU work drops to about 0.
2. **Adaptive resolution.** Drop to dpr 1 while moving, return to `min(devicePixelRatio, 1.5)` at rest. `PerformanceMonitor` lowers the cap on weak GPUs.
3. **One raycast per click for annotations** (P3). Remove per-annotation pointer handlers, so hover no longer raycasts strokes. Select, erase-drag and locked-layer protection keep today's behaviour.
4. **Labels** (P4). Hide `<Html>` labels while the camera moves and show them on stop.
5. **Remove unused shadows** (P5).
6. **Update materials in place** (P6). Recompile only when a shader-level flag changes.

## 4. Expected results (estimates from the CPU measurements; to be confirmed in the browser)

| Case | Time to first view today | After Phase 2 |
|---|---|---|
| Bowman (3Shape) | ≈ 21 s of processing | ≈ 0.5 s (2 visible MB scans, BVH deferred) |
| Hannes (3Shape) | ≈ 11 s | ≈ 0.3 s |
| iTero CN30871 | ≈ 2.4 s | ≈ 0.4 s |
| Masztalar | fails | opens; ≈ 1.5–2 s including simplification |

Download time is extra and depends on network and file size. `R2_DIRECT_DOWNLOADS=true` in production avoids streaming through the Next.js server; that is a config change for you to decide.

## 5. Out of scope

- No database, API or storage changes.
- No changes to saved annotations.

## 6. Verification

- **Unit tests:**
  - DCM decoder parity: identical triangles to the current parser on fixtures.
  - STL welder: matches `mergeVertices` vertex and triangle counts.
  - Selection and visibility rules for every sample layout above.
  - The over-limit file is skipped instead of failing the case.
- **In the app** (Docker dev stack, each sample ZIP uploaded as both Case Submission and Design Output):
  - Rotate a full 360° in both directions; check every preset, auto-orientation per vendor, and right-drag while drawing.
  - Draw, erase, pin, distance, angle and highlighter all work.
  - DevTools Performance: FPS while rotating, idle GPU, long tasks with 0 / 50 / 200 strokes, time to first view, memory.
- `tsc`, lint, `vitest` and `next build` all pass.

## 7. Risks

- **Patched dependency:** the decoder patch must be reapplied if `3shape-dcm` is updated. The parity test catches drift. An upstream PR would remove this risk.
- **Trackball "roll":** the model can end up tilted. Reset, plus up-direction-aware presets, restores an upright view.
- **Demand rendering:** a missed redraw shows a stale frame. Covered by the in-app checklist.
- **Visibility heuristics:** they could hide a scan a user expects. Everything stays listed in Layers and one click shows it.
- **Simplified display mesh:** it is only a display copy; drawing accuracy uses the full mesh.

## 8. Order

1. Phase 1 + Phase 2 items 1–6 (biggest wins, no new dependency).
2. Phase 3.
3. Phase 2 item 7 (large-file support), after Q3.

## 9. Open questions

1. **Rotate while drawing:** is right-drag OK?
2. **DCM parser fix:** ship it as
   - (a) a `patch-package` patch (adds a dev dependency) — recommended, smallest change
   - (b) a vendored copy of the parser in `src/lib/vendor/`
   - (c) a fork on your GitHub with an upstream PR
3. **Very large scans:** may I add `meshoptimizer` for display simplification above about 2 M triangles?
4. **Masztalar layout:** should the `*-modelbase.stl` files (printable model bases) be visible by default next to the raw `UpperJaw`/`LowerJaw` scans, or hidden?

## 10. Implementation status

Decisions:
- Free 360° rotation is the default; rotation is manual only (no auto-spin).
- Right-drag rotates while a drawing tool is active.
- The DCM parser fix ships through `patch-package`.
- `meshoptimizer` is used for display copies of very dense meshes.
- In case submissions, `*modelbase*` STLs are hidden by default when the jaw scans are present.

### Files

| Area | Files |
|---|---|
| Camera | `ViewerControls.tsx` (new): TrackballControls, presets including Bottom and Back, adaptive resolution, inertia |
| Orientation | `view-orientation.ts` (new): which way is up per scanner |
| Loading | `model-pipeline.ts` (now a session: decodes visible files first, hidden ones on demand, BVH and display copy in the background), `model-loader.worker.ts`, `model-cache.ts` (live model handle) |
| Archive | `scan-archive.ts`: ignores `Backup/`; limits 400 MB per file, 512 MB per archive; skips problem files instead of failing the case |
| Default visibility | `scan-visibility.ts` (new) |
| STL | `stl-weld.ts` (new): fast binary STL welding |
| DCM | `patches/3shape-dcm+1.0.0.patch`, applied by the `postinstall` script |
| Rendering | `ModelMesh.tsx`: raw model coordinates, no re-centring; materials updated in place; lighter display copy for very dense meshes |
| Markup | `annotation-picking.ts` and `AnnotationPicker.tsx` (new): select and erase by clicking; `AnnotationRenderer.tsx` (labels hidden while moving; pins along the surface normal); `DrawingInteraction.tsx` |
| Viewer | `Dental3DViewer.tsx`: render on demand, lights that move with the camera, file status in the Layers panel, hints |

### Measured

**Processing time (Node, same code as the worker):**

| Case | Before | After |
|---|---|---|
| Bowman (first view) | ≈ 21 s | 0.63 s |
| Hannes (first view) | ≈ 11 s | 0.33 s |
| Masztalar | failed to open | opens; first view 6.2 s, mostly unzipping 274 MB, which overlaps the download in the browser |

**DCM parser:** 32× faster, with identical output on all 29 readable sample files.

**Headless Edge on a temporary local page (since removed):**
- All samples load.
- The model rotates over the top.
- The Top, Bottom and Front presets work.
- Z-up (Medit) scans open upright.
- Brush, right-drag rotation while drawing, click-to-select and eraser drag all work.
- Idle draw calls fell from continuous rendering to a few frames.

**Checks:** `tsc`, `eslint` (viewer folder), `vitest` (144 passed) and `next build` all pass.

### Known limits

- **Front of the arch** cannot be detected reliably (see §2). Presets use the scanner's own axes, so some STL exports open viewed from the tongue side.
- **Saved markup positions:** markup is now stored in raw model coordinates. Markup saved earlier on this branch only (it is not on `master`) may appear shifted.
- **Real GPUs:** frame rates have not been measured on real hardware. The headless browser uses software rendering.
