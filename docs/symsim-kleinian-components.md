# Kleinian Multi-Component Domains & Unbounded Outer Regions

Plan for fixing `GridPoseOptimizer` / `OrbifoldFrame` / `GroupGeometry` when a symmetry group becomes Kleinian (e.g., bent `Group_KLMN`), handling unbounded ordinary-set components containing $\infty$, and designing optional dual simulation grids for simulating both components simultaneously.

Companion to [symsim-pde-grid-bending.md](symsim-pde-grid-bending.md).

---

## 1. Problem Summary & Root Causes

### Reproducer
- Preset: `apps/symsim/gray_scott/presets/klmn/par-24-09-07-16-23-58-209.json`
- Group: `Group_KLMN` with `{ s: false, type: '0', K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.61, bend: -1, uhp: false }`, `rotation: -20`
- Wall `c/C` (`fd[4]`, `fd[5]`) flips from a line to a large positive-radius circle: `center = [53.835, -19.594]`, `r = +57.299`.
- Limit set sample (`limitSetSample` with `minScale: 0.015, maxWords: 2000, maxPoints: 3000`): `count = 3000`, `infinity = false`, `r ∈ [1.0000, 1.0417]`, max angular gap `27.13°` (`[-166.2°, -139.1°]`).

### Two Interacting Bugs

1. **`sampleFundamentalDomain` collects both ordinary-set components when `kind === 'kleinian'`.**
   - For `Group_KLMN` (`uhp: false`), `fd` is symmetric across the limit set $\Lambda(G)$ and contains both $F_{\text{in}}$ (5 corners, `r ∈ [0.009, 0.601]`) and $F_{\text{out}}$ (4 corners, `r ∈ [1.663, 2.464]`).
   - When `bend = 0`, `groupGeometry` returns `hyperbolic`, so [GridPoseOptimizer.js](../lib/symhublib/GridPoseOptimizer.js#L324-L326) clips points to `|z| ≤ 1`.
   - As soon as `bend ≠ 0`, that clip disappears. The outlier filter ([GridPoseOptimizer.js](../lib/symhublib/GridPoseOptimizer.js#L346-L355)) only cuts corners past `r ≥ 8`, so both components enter `corners`, `bbox`, `interiorPoints` (`14` inner / `188` outer out of `202`), and `fitPoints` (`251` points out to `[2.55, 2.21]`).
   - Affects all bent `KLMN` variants tested (including the existing `bend: 0.25, twist: 0.15` test in [grid_pose_optimizer.mjs](../tests/symsim/grid_pose_optimizer.mjs#L512-L523), `uhp: true`, `s: true`, and `type: '1'`).

2. **`maximalDiskFinder` drops exterior-disk orientation, so `evalKulkarniPinkallMu` zeroes all of $F_{\text{out}}$.**
   - In [GroupGeometry.js](../lib/grouplib/GroupGeometry.js#L251-L269) (`maximalDiskAt`) and [GroupGeometry.js](../lib/grouplib/GroupGeometry.js#L350-L365) (`diskBehind`), the sign of `q = cx^2 + cy^2 - r^2` is discarded. For points in $F_{\text{out}}$ (e.g., `[1.5, 0.5]`), `q > 0`, meaning the maximal disk is the **exterior** $\{z : |z - c| > R\}$, yet it is returned as `{ kind: 'hyperbolic', c, r: R }` indistinguishable from an interior disk.
   - [OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L469-L473) (`evalKulkarniPinkallMu`) and [OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L551-L555) (`buildKulkarniPinkallMetricField`) compute `max(0, (r^2 - |p - c|^2) / (2r))`, clamping all `188` outer points to `minMu = 0.05`.
   - In [GridPoseOptimizer.js](../lib/symhublib/GridPoseOptimizer.js#L525-L534), striding (`step = 2`) happens *before* filtering `mu > minMu * 1.02`, leaving only `sampleCount = 7` inner points while `fitPoints` still includes $F_{\text{out}}$.
   - `findOptimalPoleKleinian` then places `wInf = [3.324, 2.166]` just behind $F_{\text{out}}$ (fake `κ = 1.047` on those 7 points), and `poseFromPoleAndPoints` frames $F_{\text{out}}$ (`center = [2.007, 1.803]`, `scale = 0.997`, `angle = -86.89°`, `bend = [0.155, 0.713]`, `requiredSize = 2163` in Node / `8652` in the browser session from conversation `5bf68953-6501-42f2-85e1-66eb4c5a4171`).

### Why Simpler Filters Fail (Verified in Node)

| Candidate filter | Failure mode |
| :--- | :--- |
| Reuse `domainPolygon(fd, { absolute })` ([GeneratorElements.js](../lib/grouplib/GeneratorElements.js#L723-L858)) | Returns `null` on `KLMN(3,2,2,2)` `bend = -1`, `0.25`, `20`, `uhp: true`, and `type: '1'`; keeps an `r = 114.6` far-side corner on `s = true`. |
| Hard-clip by `groupModelAbsolute(worldGroup)` | Misclassifies bent corners when `M` or `N ≠ 2`: on `KLMN(2,3,4,5)` with `bend = ±20`, corners of $F_{\text{in}}$ and $F_{\text{out}}$ actually cross `group.absolute` (in both disk and UHP models). |
| Filter by `mu > minMu` | Fails on `uhp: true` (half-plane `mu` uses `abs`, positive on both sides) and on strongly bent `uhp: false` (e.g., `bend = -45`, where $F_{\text{out}}$ has finite interior disks with `mu = 0.994`). |
| Straight-line distance to `limitSetSample` points | Leaks across sparse angular gaps in the 3000-point sample (e.g., `27.13°` gap, giving a `0.066` chord gap between `[0.381, -0.139]` and `[2.316, -0.843]` on `bend = -1`). |

---

## 2. Phase 1 — Active Component Isolation & Exterior KP Metric

### Key Idea: Oriented Maximal-Disk Overlap Connectivity

Every Kulkarni–Pinkall maximal disk $\widetilde{D}_x \subset \Omega(G)$ (interior disk, exterior disk, or oriented half-plane) is a connected subset of a single ordinary-set component. Two points in different components $\Omega_1 \ne \Omega_2$ therefore have strictly disjoint oriented maximal disks $\widetilde{D}_x \cap \widetilde{D}_y = \emptyset$—even when `limitSetSample` has sparse angular gaps, because Welzl's enclosing circle still preserves the separation.

In Node prototyping, this cleanly separated **all** quasi-Fuchsian test cases into the exact 2 components with zero misclassified corners:
- `KLMN(3,2,2,2)` `bend = -1, +20` (`uhp: false`, `rot = -20`)
- `KLMN(3,2,2,2)` `bend = -1, +10` (`uhp: true`)
- `KLMN(2,3,4,5)` `bend = +20` (`uhp: true`) and `bend = -20` (`uhp: false`)
- `KLMN(2,3,2,2)` `bend = 0.25, twist = 0.15` (`uhp: false`)
- `KLMN(3,2,2,2)` `type = '1'`, `bend = -1` (`uhp: false`)

*(Caveat to track separately: at extreme bends like `KLMN(3,2,2,2) bend = +45`, `limitSetSample(..., maxPoints: 3000)` yielded only 6 points; at `bend = -45`, the oriented disks overlapped into 1 component.)*

### Planned File Changes

1. **[lib/grouplib/GroupGeometry.js](../lib/grouplib/GroupGeometry.js)** — preserve maximal-disk orientation (backward-compatible)
   - In `maximalDiskAt` and `diskBehind`:
     - Add `exterior: q > 0` on `kind: 'hyperbolic'` results (keep `r > 0` for `drawlib` compatibility).
     - In the `q ≈ 0` and `R > HUGE_R` half-plane branches, orient `e` so normal `n = (-e.y, e.x)` points away from `A` (`n · A - d ≤ 0`).
   - In `diskSplane` / `splaneDisk` ([L273-L292](../lib/grouplib/GroupGeometry.js#L273-L292)):
     - Encode `exterior` as signed radius `-disk.r` (matching `iSplane` convention) before `fold.inverseTransform`, and decode back to `{ kind: 'hyperbolic', c, r: Math.abs(v[3]), exterior: v[3] < 0 }`.
     - After transforming back to world point `p`, flip the radius/normal sign if the returned side does not strictly contain `p`.

2. **[lib/symhublib/OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js)** — exact KP metric on exterior disks
   - Extract a shared helper used by both `evalKulkarniPinkallMu` ([L469-L473](../lib/symhublib/OrbifoldFrame.js#L469-L473)) and `buildKulkarniPinkallMetricField` ([L551-L555](../lib/symhublib/OrbifoldFrame.js#L551-L555)):
     ```js
     const raw = disk.exterior
         ? Math.max(0, (d2 - r * r) / (2 * r))
         : Math.max(0, (r * r - d2) / (2 * r));
     ```
   - Ensures exterior components (when bounded, or in an inverted chart) receive the exact positive Kulkarni–Pinkall conformal factor instead of clamping to `minMu`.

3. **[lib/symhublib/GridPoseOptimizer.js](../lib/symhublib/GridPoseOptimizer.js)** — partition, cache, and select active component
   - Add two small helpers:
     - `diskSplaneSigned(disk)` and `disksOverlap(a, b, tol = 1e-4)` handling all 6 oriented region pairs (`int/int`, `ext/ext`, `int/ext`, `plane/plane`, `plane/int`, `plane/ext`):
       - `int` vs `int`: $d < R_a + R_b - \text{tol}$
       - `ext` vs `ext`: always `true` (both contain $\infty$)
       - `int` vs `ext`: $d + R_i > R_h + \text{tol}$ (interior disk is not contained inside the excluded hole)
       - `plane` vs `plane`: opposite parallel iff $d_a + d_b > \text{tol}$, else `true`
       - `plane` vs `int`: signed center distance $s_c < R - \text{tol}$
       - `plane` vs `ext`: always `true`
     - `partitionKleinianComponents(corners, arcPts, finder)`: BFS/union-find over non-degenerate disks (`r > 1e-4`); degenerate cusp corners (`r ≈ TINY_R`) attach to the nearest non-degenerate component rather than bridging components.
   - Cache **all components** plus the shared `maximalDiskFinder` instance in `sDomainCache` ([L62](../lib/symhublib/GridPoseOptimizer.js#L62)) keyed by `${metricMode}|${minMu.toFixed(4)}`, keeping live slider drags O(1).
   - **Active component selection priority:**
     1. If `options.seedPoint` (finite `[x, y]`) is supplied and its oriented disk is non-degenerate, pick the component whose disks overlap `disk(seedPoint)` (tie-break by closest centroid; fall through if `seedPoint` lies on $\Lambda(G)$ or overlaps none).
     2. Otherwise, fall back to `groupModelAbsolute(worldGroup)` (fewest corners with `sigDist > tol`, matching `domainPolygon` [L845-L856](../lib/grouplib/GeneratorElements.js#L845-L856)), tie-broken by smaller bounding-box extent.
   - When `components.length ≥ 2`:
     - Restrict `corners`, `arcPts`, and `bbox` to the active component.
     - During the `25×25` `interiorPoints` fill, reject points whose oriented disk belongs to another component (prevents concave bbox leakage) and cache each point's disk/metric so `buildWorldMetricData` reuses it with zero duplicate `finder` calls.
   - In `buildWorldMetricData`: filter `mu > minMu * 1.02` *before* subsampling down to `maxKP = 160` (never stride away valid points first).
   - Thread optional `seedPoint` through `sampleFundamentalDomain`, `analyzeGridPose`, and `optimizeGridPose`, and expose a helper (e.g., `sampleFundamentalDomainComponents`) for Phase 3.

4. **[lib/symhublib/panels/PipelinePanel.js](../lib/symhublib/panels/PipelinePanel.js)** — pass current box center
   - Pass `seedPoint: [oldPose.centerX, oldPose.centerY]` to `optimizeGridPose` in `autoFitGrid` ([L259](../lib/symhublib/panels/PipelinePanel.js#L259)).
   - Pass `seedPoint: [pose.centerX, pose.centerY]` to `analyzeGridPose` in `updateGridStats` ([L240](../lib/symhublib/panels/PipelinePanel.js#L240)).
   - Default/inner boxes (including `(0, 0)` in `uhp: false`) stay locked to $F_{\text{in}}$; dragging the box into $F_{\text{out}}$ cleanly frames $F_{\text{out}}$ without bridging $\Lambda(G)$.

---

## 3. Phase 2 — Unbounded External Components ($\infty \in F_{\text{out}}$)

### When This Occurs (Verified in Node)
In `Group_KLMN` with `uhp: false`, $F_{\text{out}}$ contains $\infty$ whenever no wall in `fd` has a positive radius:
- `KLMN(3,2,2,2, aspect: 0.61, bend: +1, uhp: false, rot: -20)`: `fd[4]/fd[5]` flip to `r = -57.3` → **`holdsInf: true`** (same for `bend = 0` and `bend = +20`).
- `KLMN(2,3,4,5, aspect: 0.61, bend: ±20, uhp: false)`: all circle sides negative → **`holdsInf: true`**.
- Contrast with `bend = -1` and `bend = -20` (`fd[4]/fd[5]` positive) or `uhp: true` (`fd[0]` positive unit circle): **`holdsInf: false`**.

### Solution: Riemann-Sphere Chart Inversion (Zero Shader Changes)

Pick an inversion pole $p_0 \in \widehat{\mathbb{C}} \setminus F_{\text{out}}$ and map into the inverted chart:

$$\Phi(w) = \frac{1}{w - p_0}, \qquad \Phi^{-1}(z) = p_0 + \frac{1}{z}.$$

Because `PatternPose` is already a Möbius map, optimizing $\widetilde{P}$ on `gInv = Φ(G)` and composing back gives:

$$P_{\text{world}} = \Phi^{-1} \circ \widetilde{P},$$

which wraps the simulation box `[-1, 1]^2` around $\infty$ while keeping the transformed simulation group `mTransGroup = P_world^-1(G)` **completely bounded** inside `[-1, 1]^2`. `GrayScottWorker`, `SymmetrizationWorker`, and `buildKulkarniPinkallMetricField` never see $\infty$ at all.

#### Prototype Verification on `KLMN(3,2,2,2, bend = +1, uhp: false, rot = -20)`
With $p_0 = [0.25, 0.1] \in F_{\text{in}}$:
- $\Phi(F_{\text{out}})$ becomes a compact polygon around $z = 0$ (while $\Phi(F_{\text{in}})$ becomes unbounded and is excluded).
- World $\infty$ maps cleanly to `p_box = [0.0687, -0.1740]` inside `[-1, 1]^2` (`world [1e6, 0]` → `[0.0687, -0.1740]`).
- Composed `PatternPose` is well within [SymRenderer.js](../lib/symhublib/SymRenderer.js#L1468-L1476) limits (`center ∈ [-10, 10]`, `scale ∈ [1e-4, 100]`, `bend ∈ [-100, 100]`):
  - `center = [-0.105, -0.799]`
  - `scale = 5.166`, `angle = -43.09°`
  - `bend = [1.962, 4.971]` (`|k| = 5.344`)
- Pole $p_0 \in F_{\text{in}}$ maps to `~1e15` (safely outside the grid).

### Implementation Details

1. **Detecting $\infty \in F_k$:**
   - **Fast reject:** if any circle in `fd` has `r > 0`, `F` is contained inside that disk and cannot contain $\infty$.
   - **Skip UHP cusps:** if `halfPlane` or `limitSetSample.infinity === true`, $\infty \in \Lambda(G)$ is an ideal cusp (handled by the standard half-plane / hyperbolic model), not an interior point of an ordinary-set component.
   - **Otherwise:** probe a small ring of far points (e.g., 8 points at `R_far = max(1e4, 1e3 * sideScale)`). Any point passing `isInsideDomain(fd, x, y)` with a non-degenerate oriented maximal disk confirms $\infty \in F_k$ and attaches $\infty$ to that component's disk-overlap cluster.

2. **Choosing the inversion pole $p_0 \in \widehat{\mathbb{C}} \setminus F_{\text{out}}$:**
   - If a bounded complementary component exists (e.g., $F_{\text{in}}$ in bent `KLMN`), use `p0 = centroid(F_in)` — strictly outside $F_{\text{out}}$ and far from $\Lambda(G)$.
   - For single-component unbounded exteriors (e.g., Schottky domains), fall back to the center of a negative-radius circle in `fd` (lying outside `F`).

3. **Run sampling, metric evaluation, and optimization in the inverted chart:**
   - Build `gInv = g.clone(); gInv.applyTransform(new ITransform(mobiusToSplanes(M_Phi), ''))`.
   - Call `sampleFundamentalDomain`, `buildWorldMetricData`, `findOptimalPoleKleinian`, and `analyzeGridPose` on `gInv` (`seedPoint = [0, 0]` when targeting $\infty$, or `Φ(seedPoint)` when `seedPoint` is finite in $F_{\text{out}}$).
   - Pull `pose` into the chart via $M_{\widetilde{P}} = M_\Phi \circ M_{\text{pose}}$. By Möbius invariance of $\mu_{\text{KP}}$, the Jacobian of $\Phi$ cancels identically in $\mu_p = \mu_z |dz/dp| = \mu_w |dw/dp|$, so `kappa`, `stiffness`, `muMin`, `muMax`, `fillFactor`, and `recommendGridResolution` are exact with zero $\infty$ blowups.

4. **Handling the `center = ∞` coordinate singularity:**
   - [SymRenderer.js](../lib/symhublib/SymRenderer.js#L1468-L1476) and [GridPoseOptimizer.js](../lib/symhublib/GridPoseOptimizer.js#L932-L934) reject `|center| > 10`, `scale ∉ [1e-4, 100]`, and `|bend| > 100`.
   - If $F_{\text{out}}$ is nearly symmetric around $\infty$, $p = 0$ can land near $z = 0$ (`|P_inv(0)| ≈ 0` ⇒ `|center_world| > 10`).
   - **For Phase 1–2 (no format/shader changes):** if `poseConfig(M_world)` fails the bounds check, nudge `qc` slightly inside `haloMargin` (or retry with a nearby $p_0 \in F_{\text{in}}$) so $p = 0$ maps to a finite point inside bounds while keeping $F_{\text{out}}$ framed inside `[-1, 1]^2`.
   - **For Phase 3 (dual-grid, long-term fix):** store each slot's pose directly as a normalized $2\times 2$ Möbius matrix `[[a, b], [c, d]]` (matching `poseResampleMatrix` / `gridResampleShader`) to eliminate the `center = ∞` and `bend → ∞` singularities completely.

5. **Shader & UI behavior:**
   - In [bufferPose.glsl.mjs](../lib/shaders/bufferPose.glsl.mjs#L14-L23), `cDiv(t, 1 + uBufBend * t)` naturally converges to `1 / (2k)` as $|w| \to \infty$ (valid in float32 up to $|t| \sim 10^{17}$). An optional overflow normalization (`max(1.0, max(|den.x|, |den.y|))`) protects arbitrarily far views.
   - `iToFundamentalDomainSampler` returns `inDomain = 1, refcount = 0` immediately for far points in $F_{\text{out}}$ when all circles have negative radii.
   - Expected visual behavior: the `PatternTransformRenderer` box outline wraps through $\infty$ (appearing as an inverted curved quad around $F_{\text{in}}$) whenever $1/k$ lies inside `[-1, 1]^2`.

---

## 4. Phase 3 — Architecture Design: Dual Simulation Grids (Inner + Outer)

*(Design only — not scheduled for implementation until requested.)*

For a quasi-Fuchsian Kleinian group $\Omega(G) = \Omega_{\text{in}} \sqcup \Omega_{\text{out}}$, no PDE flux crosses $\Lambda(G)$ (infinite hyperbolic distance) and group folding never jumps between components. Fitting one square over both regions wastes ~75–95% of texels on the dead band along $\Lambda(G)$ and explodes $\kappa$. Two independent grids match the topology cleanly:

### 1. Data Model (One `Group`, Two Domain Slots)
- Keep a single world `Group` `G` (no changes to `Group_KLMN` or other group makers).
- Each slot $i \in \{0, 1\}$ owns:
  ```js
  { componentIndex, pose, poseMatrix, transGroup, buffer, gridSize, kpMetricTex }
  ```
  - Slot 0 tracks the primary (inner) component $F_{\text{in}}$.
  - Slot 1 tracks the outer component $F_{\text{out}}$ (using Phase 2 chart inversion whenever $\infty \in F_{\text{out}}$).
  - For each slot's `findOptimalPoleKleinian`, seed `wInf` with the **other** component's centroid as an instant high-quality pole guess.
- Use `sampleFundamentalDomainComponents(worldGroup)` from Phase 1 to obtain both components from the same cached decomposition.
- `SymmetrizationWorker` and `GrayScottWorker` are already stateless per `(buffer, group)` pair, so stepping both slots only requires invoking `worker.setGroup(slot.transGroup); worker.process(slot.buffer, t)` (with GL/NS auxiliary contexts keyed per slot).
- Because $\mu_{\text{KP}}$ is Möbius-invariant, sharing `metricScale`, `feed`, `kill`, and `Diff` produces matching physical wavelengths in both regions automatically.

### 2. Rendering & Cross-Component Isolation
- **Option A — Reuse `VisualizationColormap.bufferSource` (minimal changes):**
  [VisualizationColormap.js](../lib/symhublib/VisualizationColormap.js#L43) already supports `bufferSource`. Register slot 1 as a secondary buffer component and let each layer bind its source slot's `(uBufScale, uBufCenter, uBufBend)` (or normalized Möbius matrix `a, b, c, d`) instead of only the renderer's single pose. Zero display-shader rewrite, and inner/outer regions can even use independent colormaps.
- **Option B — Single-pass dual-buffer shader:**
  Bind `uSimBuffer1/2` and both poses in [bufferToScreenColormap.glsl.mjs](../lib/shaders/bufferToScreenColormap.glsl.mjs#L98-L125) and composite by box SDF masks (`mask1`, `mask2`) in a single fold pass per screen pixel.
- **Bleed prevention for concave quasicircles:**
  Store a 0/1 component membership bit in the currently unused `.b` channel of `uMetricTex` ([OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L568)) if a tight square box ever grazes the opposite component.

### 3. UX, Lifecycle & Serialization
- Mode selector: `Single (active)` (default) vs `Dual (inner + outer)` (enabled when ≥ 2 components are detected).
- When `bend → 0` (Fuchsian) or the group becomes Euclidean, fall back cleanly to single-grid mode (optionally keeping slot 1 dormant so its buffer survives toggling `bend`).
- Share PDE parameters across both slots by default, with optional per-slot overrides (init seed, resolution, colormap).
- Serialize slot 1 as an optional `pattern.secondaryRegion` + `simData2` binary chunk so existing single-grid presets remain fully unchanged.

---

## 5. Planned Verification Checklist (for Phases 1 & 2)

Add regression tests in [tests/symsim/grid_pose_optimizer.mjs](../tests/symsim/grid_pose_optimizer.mjs):
1. **Reproducer (`KLMN(3,2,2,2)`, `aspect: 0.61`, `bend: -1`, `uhp: false`, `rot: -20`):**
   - Default / inner `seedPoint` selects only the 5 inner corners (`r ≤ 0.61`), `interiorPoints` are 100% inside $F_{\text{in}}$, `sampleCount` is high (not `7`), `fitsWithHalo === true`, `center` stays inside $F_{\text{in}}$, and `requiredSize` is sensible.
   - Outer `seedPoint` (e.g., `[1.5, 0.5]`) selects only the 4 outer corners (`r ∈ [1.66, 2.46]`), with strictly positive exterior KP `mu` values (`> minMu`) and `fitsWithHalo === true`.
2. **Unbounded $F_{\text{out}}$ (`KLMN(3,2,2,2)`, `bend: +1` and `+20`, `uhp: false`, `rot: -20`; `KLMN(2,3,4,5)`, `bend: ±20`):**
   - Detects `holdsInf === true`, runs optimization in the inverted chart, composes back to an in-bounds `PatternPose`, maps `world [1e6, 0]` inside `[-1, 1]^2` (with halo), and keeps $F_{\text{in}}$ far outside the box.
3. **Bent groups crossing `group.absolute` (`KLMN(2,3,4,5)` `bend = ±20`, both disk and UHP):**
   - Exact 2-component split matching oriented disk connectivity (not misclassified by `group.absolute`).
4. **UHP bent group (`KLMN(3,2,2,2)`, `bend = -1, +10`, `uhp: true`):**
   - Splits `y > 0` vs `y < 0` cleanly; does not trigger unbounded chart inversion because `limitSetSample.infinity === true`.
5. **Existing tests:** `WP`, `KLM(2,3,7)`, off-center `H^2`, `KLx` UHP, `BentKLMN` (`bend: 0.25, twist: 0.15`), `5splanes`, `Spherical *532`, and `PipelineManager.resampleToPose` continue to pass.
6. **Caching / drag performance:** `sDomainCache` keeps `limitSetSample` / `maximalDiskFinder` from re-running when `seedPoint` changes.
