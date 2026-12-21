# Phase 6 Detailed Plan — Subgroup Color-Symmetric Navier-Stokes Fluid

## 1. Goal & Motivation

Extend SymSim's orbifold Navier-Stokes fluid simulation (`apps/symsim/navier_stokes/`) so that fluid dye (and optionally velocity) obeys any finite-index color subgroup $H \le G$ of index $N = [G:H]$ ($2 \le N \le 24$) chosen through SymmHub's unified `SubgroupChooser` + `ColorTiles` + `Perm24FoldState` + `FoldBuffer` architecture.

Unlike view-only hue shifting (`VisualizationColorSym`), **true physical color-symmetric fluid** requires **separated dye concentration buffers** — one per coset class $k \in \{0, \dots, N-1\}$ — so that distinct color plumes (e.g., red and blue in an index-2 subgroup, or 6 colors in a `*632` subgroup) can swirl, interpenetrate, and cross fundamental-domain boundaries into permuted color classes without ever muddling into a single RGBA channel.

---

## 2. Mathematical & Permutation Conventions

Let $G$ be the parent orbifold group with fundamental domain $F$ and side pairing transforms $T_s$, and let $H \le G$ be a subgroup of index $N \in [2, 24]$ specified in SymmHub's canonical `cosets` format (validated by `cosetTableProblems(group, cosets) === []`).

For a point $p$ folded into $p_0 = g(p) \in F$ via a sequence of side crossings $s_1, \dots, s_m$ with differential $Dg(p) = s_g(p) Q_g(p)$ ($Q_g \in O(2)$):

- Using SymmHub's shared `Perm24FoldState` with `generatorPerms = cosetsToFoldPerms(cosets, false)` (cosets-only — `useOrbit` / `orbitGrid` was removed from Navier-Stokes so color symmetry matches Ginzburg-Landau in $O(N)$ storage up to $N = 24$, while `useOrbit` remains in SymChaos, SymDraw, and SymPix):
  - **By cosets (`useOrbit = false`):** $\pi(p) = c_{s_1} \circ \dots \circ c_{s_m} = C_w$.
- **Exact alignment with `ColorTiles`:** In `colorTiles.glsl.mjs`, a tile at $p$ carries screen color $\pi(p)[j]$ for home class $j$ in $F$.
- **Separated dye boundary condition (in simulation space `[-1, 1]^2`):**
  A dye layer stored as class $j$ inside $F$ appears as class $\pi(p)[j]$ at tile $p$. Therefore, the symmetrization pass writes buffer layer $k$ at $p \notin F$ by sampling layer $j = \pi(p)^{-1}[k]$ at $p_0 = g(p) \in F$:
  $$c_k(p) = c_{\pi(p)^{-1}[k]}(g(p)), \qquad k \in \{0, \dots, N-1\}.$$
  Inside $F$ (`alreadyInside`), all $N$ layers remain untouched (zero interior resampling blur).
- **Infinite-plane screen compositing (via `FoldBuffer.ensurePerm24`):**
  At any screen pixel $q$ (at any zoom level, conformal projection, or sphere view), `foldPassPerm24` computes $(q_0, \pi(q))$ once — **deduplicated with `Color Tiles` in the same frame** when both use the same subgroup! For each stored layer $j \in \{0, \dots, N-1\}$ sampled at $q_0$, its screen palette color index is:
  $$c = \tau_{0, s}(\pi(q)[j])$$
  where $\tau_{0, s}$ is the optional `placement` swap ($0 \leftrightarrow s$). Because every ink blend formula sums or multiplies symmetrically over $j$, color symmetry is exact across the entire infinite orbifold plane.

### Two Velocity Symmetry Modes
1. **Phase 6A — Shared $G$-Symmetric Velocity (Default & Primary):**
   $$\mathbf{v}(p) = Q_g(p)^T \mathbf{v}(g(p)), \qquad P(p) = P(g(p)).$$
   - Single velocity, curl, divergence, and pressure solve — **identical solver cost to non-color fluid** regardless of $N$ (60 FPS even for $N = 12$ or $24$).
   - Advecting all $N$ dye layers by a $G$-equivariant $\mathbf{v}$ commutes identically with the subgroup permutation action.
2. **Phase 6B — Per-Coset $H$-Symmetric Velocity (Optional Advanced Mode, $N \le 8$):**
   $$\mathbf{v}_k(p) = Q_g(p)^T \mathbf{v}_{\pi(p)^{-1}[k]}(g(p)), \qquad P_k(p) = P_{\pi(p)^{-1}[k]}(g(p)).$$
   - Allows each color class to carry its own $H$-symmetric velocity field (e.g., counter-rotating red and blue streams whose flow itself breaks $G$ down to $H$).
   - Uses a new `iToFundamentalDomainFramePerm24` helper in `lib/shaders/inversiveFrame.glsl.mjs` (extending the standalone `iReflectFrame` seam already built in Phase 2).

### Visual & Physical Behavior: Why Shared Velocity Resists Color Mixing

The two velocity modes produce qualitatively different mixing behavior because **one incompressible velocity field is a bijection (diffeomorphism) of the plane, whereas $N$ independent velocity fields are not**:

- **Shared $G$-symmetric velocity (`shared (G)`) looks like immiscible marbled inks:**
  - All dye classes obey $\partial_t u_k + \mathbf{v}(\mathbf{x}, t) \cdot \nabla u_k = -\alpha u_k$ under the *same* flow map $\Phi_t$. By uniqueness of ODE trajectories, streamlines cannot cross: two parcels starting at distinct locations never arrive at the same pixel simultaneously, so initially separated colors satisfy $u_a(\mathbf{x}, t) \cdot u_b(\mathbf{x}, t) = 0$ under exact advection.
  - Because a single pressure field $P$ enforces $\nabla \cdot \mathbf{v} = 0$, a jet of one color physically *displaces* neighboring colors aside rather than passing through them — creating crisp stagnation boundaries and stretched, non-mixing marbling ribbons.
  - The solver has viscosity for velocity, but no explicit molecular dye diffusion ($D \nabla^2 u_k = 0$), so the only blending occurs from 1–2 pixels of numerical interpolation blur along stretched filament edges.
  - Full $G$-symmetry also forces $\mathbf{v} \cdot \mathbf{n} = 0$ on every reflection mirror wall, keeping plumes sliding along mirrors rather than crossing through one another.
- **Per-class $H$-symmetric velocity (`per-class (H)`) looks like independent translucent ink sheets:**
  - Each class $k$ evolves under its own velocity $\mathbf{v}_k$ and its own pressure $P_k$ ($\nabla \cdot \mathbf{v}_k = 0$ independently). At the same pixel $\mathbf{x}$, $\mathbf{v}_a$ and $\mathbf{v}_b$ can point in completely different directions, so trajectories freely cross.
  - Pressure $P_a$ only pushes class $a$ — class $b$ feels no repulsion from it — and color-swapping mirror walls become permeable ($\mathbf{v}_a \cdot \mathbf{n}$ need not vanish). Plumes pass straight *through* one another across mirrors, producing broad regions where multiple $u_k(\mathbf{x}, t) > 0$ overlap and are blended by the ink compositor (`light` / `mix` / `print`) like stacked transparent ink layers.
- **Interpolating between the two regimes:**
  - **`layer drag` (`velocityCoupling`)** in `per-class (H)` mode relaxes each $\mathbf{v}_k$ toward the $G$-symmetric mean $\bar{\mathbf{v}}$ via $\mathbf{v}_k \leftarrow \bar{\mathbf{v}} + (\mathbf{v}_k - \bar{\mathbf{v}}) e^{-\gamma \Delta t}$: `0` gives fully independent overlapping sheets; intermediate values (`1`–`5`) add viscous inter-layer drag so crossing jets pull neighboring colors along; very high values lock all layers onto $\bar{\mathbf{v}}$ and recover the non-mixing marbled look of `shared (G)`.
  - Conversely, soft color bleeding inside `shared (G)` would require adding an explicit dye diffusion step ($D \nabla^2 u_k$) so adjacent marbled filaments diffuse across their sharp boundaries.

---

## 3. GPU Data Layout (Zero Overhead When Off)

### Packed 4-Layer `TEXTURE_2D_ARRAY` (`RGBA16F` / `RGBA32F`)
Instead of allocating $N$ separate full RGBA FBOs (expensive VRAM & draw-call multiplier), each coset class $k \in \{0, \dots, N-1\}$ stores a **scalar linear dye concentration** $c_k \in [0, 1]$, packed **4 classes per slice** into a ping-pong WebGL2 `TEXTURE_2D_ARRAY`:

- **Slice count:** $S = \lceil N / 4 \rceil$ ($S \in [1, 6]$ for $N \le 24$).
  - $N \in \{2, 3, 4\} \implies S = 1$ (**1 single draw call** for advection and symmetrization — same speed as non-color fluid!).
  - $N \in \{5..8\} \implies S = 2$; $N \in \{9..12\} \implies S = 3$; $N = 24 \implies S = 6$.
- **Format:** `RGBA32F` with `LINEAR` when `OES_texture_float_linear` is supported, automatic `RGBA16F` (`HALF_FLOAT`, `LINEAR`) fallback otherwise (guaranteed linearly filterable in core WebGL2).
- **Per-slice render targets:** `FluidContext` attaches each slice `s` of the write `TEXTURE_2D_ARRAY` to a lightweight cached `FBO` via `gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texArray, 0, s)`.
- **Memory footprint (ping-pong at `512×512`):**
  - $N \le 4$ ($S=1$, `RGBA16F`): **4 MB** total (8 MB at `RGBA32F`).
  - $N = 12$ ($S=3$, `RGBA16F`): **12 MB** total.
  - $N = 24$ ($S=6$, `RGBA16F`): **24 MB** total.
- **When color symmetry is OFF (`colorMode === 'off'`):** The `TEXTURE_2D_ARRAY` is not allocated (`0` extra VRAM, `0` extra draw calls); `FluidContext` runs the existing single `RGBA` dye DoubleFBO path unchanged.

---

## 4. Ink Compositing Modes & Live Recoloring

Because separated layers store concentration $c_j \in [0, 1]$ rather than baked RGB, changing palette, hue/saturation, per-class visibility mask, `placement`, or ink mode updates the visual picture **instantly without restarting the simulation**!

Three strictly **order-independent** ink compositors (matching SymChaos's `DENSITY_INKS` vocabulary, adapted for linear fluid concentrations $c_j \in [0, 1]$ with per-class opacity/mask weight $\alpha_c \in [0, 1]$ and palette color $I_c \in [0, 1]^3$):

1. **`light` (Additive Glow — Default on dark backgrounds):**
   $$C = \sum_{j=0}^{N-1} (\alpha_c c_j) I_c, \qquad A = 1 - \prod_{j=0}^{N-1} (1 - \alpha_c c_j)$$
   (soft tone-shoulder $C / (1 + k \cdot \max(C))$ optional to avoid harsh white clipping where 3+ bright plumes collide).
2. **`mix` (Weighted Ink Mix — Natural fluid blending):**
   $$W = \sum_{j=0}^{N-1} \alpha_c c_j, \qquad A = 1 - \prod_{j=0}^{N-1} (1 - \alpha_c c_j), \qquad C_{\text{premult}} = A \cdot \frac{\sum_j (\alpha_c c_j) I_c}{\max(W, 10^{-5})}.$$
3. **`print` (Subtractive Pigment — Watercolor / marbling over paper color $P$):**
   $$F = \prod_{j=0}^{N-1} \left(1 - \alpha_c c_j (1 - I_c)\right), \qquad C = P \cdot F.$$

All three formulas are symmetric in $j$ (sums/products only), guaranteeing mathematical color symmetry even where multiple dye classes overlap!

---

## 5. Module-by-Module Implementation Breakdown

### Step 6.1 — Shared Library Hooks (`lib/symhublib/` & `lib/shaders/`)
1. **[lib/symhublib/PipelineManager.js](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/symhublib/PipelineManager.js):**
   - Add `setGroupTables(tables)` forwarding to `mSimContext.setGroupTables(tables)` and every worker implementing `setGroupTables(tables)` (SymRenderer already calls `mPattern.setGroupTables(mGroupTables)` at line 1156!).
   - Forward `getFluidColorLayers()` (optional) through `PatternData`.
2. **[lib/symhublib/PatternData.js](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/symhublib/PatternData.js):**
   - Allow `makeMultiComponentPatternData({ components, getDensityLayers, getFluidColorLayers })` to forward optional color-layer descriptors alongside named components (`dye`, `velocity`, `vorticity`, `pressure`).
3. **[lib/symhublib/OrbifoldFrame.js](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/symhublib/OrbifoldFrame.js):**
   - Add `foldPointWithFrameAndPerm(group, pnt, sidePerms, useOrbit = false, maxIterations = 80)` returning `{ pnt, Q, scale, det, inDomain, refcount, transform, perm, invPerm }` — exact CPU counterpart to GPU `iToFundamentalDomainSamplerPerm24` for `FluidSplatTool` interactive painting, crown neighbor splats, and `PickTool` per-class readouts.
4. **[lib/shaders/inversiveFrame.glsl.mjs](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/shaders/inversiveFrame.glsl.mjs)** *(needed for Phase 6B per-coset velocity; easy to include cleanly)*:
   - Add `iToFundamentalDomainFramePerm24` reusing the standalone `iReflectFrame` helper and `permutations24`'s `compose_perms` + `ffFastFoldPrefixPerm24`.
5. **[lib/shaders/fluidColorLayers.glsl.mjs](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/shaders/fluidColorLayers.glsl.mjs)** & **[lib/symhublib/FluidColorLayers.js](file:///d:/home/projects/00.docs/250125_symhub/repo_v2/SymmHub/lib/symhublib/FluidColorLayers.js)** (reusing `Perm24FoldState` + `FoldBuffer.ensurePerm24`):
   - Screen-space compositor shader & helper called by `VisualizationImage.render()` when `patternData.getFluidColorLayers()` returns a non-null descriptor (right next to the existing `getDensityLayers()` branch at `VisualizationImage.js:520`!).
   - Samples the packed `sampler2DArray uDyeLayers`, reads `(q0, perm)` from `uFoldGeomBuf` / `uFoldPermBuf` (shared Fold G-Buffer with `Color Tiles`!), maps each layer $j \mapsto c = \tau_{0,s}(\pi[j])$, and renders `light` / `mix` / `print` with `uInterpolation` (`linear` / `biquadratic` / `box`), `uOpacity`, `uLayerColors[24]`, `uLayerAlpha[24]`, and `uPaperColor`.
   - Also supports a fallback when `useSymmetry === false` (unfolded `[-1, 1]^2` box view using identity permutation) so turning off layer symmetry shows the raw simulation domain cleanly!

### Step 6.2 — Navier-Stokes Color-Layer Shaders (`apps/symsim/navier_stokes/js/shaders/`)
1. **`ns_advect_layers.glsl.mjs`:**
   - Advects one packed 4-layer slice `uSliceIndex` of `sampler2DArray uDyeLayers` using the shared `uVelocity` field (`coord = clamp(vUv - 0.5 * uDt * mu * vel, 0, 1)`), dividing by `1 + uDissipation * uDt`.
   - Reuses `nsCommon` (`nsEvalMu`, optional manual bilerp on slice).
2. **`ns_splat_layer.glsl.mjs`:**
   - Stamps a Gaussian / Disk / Ring capsule into channel `uChannelMask` (`vec4` one-hot for `k % 4`) of slice `floor(k / 4)` with concentration alpha `uAlpha` (clamped smoothly to `[0, 1]` via `1 - (1 - old) * (1 - w * a)` or additive `min(1, old + w * a)`).
   - Optional **displacement / exclusive mode** (`uExclusive`: when painting class $k$, optionally attenuates competing classes $j \ne k$ at that spot so crisp pure-color strokes can carve through existing dye!).
3. **`ns_sym_dye_layers.glsl.mjs`:**
   - Requires `isplane`, `inversiveSampler`, `permutations24`, `nsCommon`.
   - Fast interior check (`alreadyInside` $\implies$ copies `texelFetch` of slice `uSliceIndex` untouched, **zero interior blur**).
   - Outside $F$: calls `iToFundamentalDomainSamplerPerm24` ONCE per pixel (with `uFastPermEnabled` + `uFastPermData` for fast Euclidean 2D lattice jumps!), computes `invPerm = layersInverse(currentPerm)`, and for each channel `ch = 0..3` with `dstLayer = 4 * uSliceIndex + ch < uLayerCount`:
     - Looks up `srcLayer = get_perm_val(invPerm, dstLayer)`,
     - Samples `uDyeLayers` at `vec3(uv0, float(srcLayer / 4))` and extracts component `srcLayer % 4`,
     - Blends with `uSymMix`.
4. **`ns_init_noise_layers.glsl.mjs`:**
   - Generates smooth multi-class curl/simplex concentration patches across all $N$ classes (e.g., partition-of-unity Voronoi/simplex blobs assigning each region in $F$ predominantly to one class $k$ so `curl noise` immediately produces vivid multi-color swirls).
5. **`ns_preview_composite.glsl.mjs` (optional for `Bumpmap` / `Colormap` / `Slice Plot` interoperability):**
   - Composites the packed `TEXTURE_2D_ARRAY` into the primary `dye` RGBA buffer on demand (or keeps `dye` synced when `bumpmap`/`colorImages` is active) so `Bumpmap`, `Colormap`, and `DataPlotPanel` continue to work seamlessly even in color-symmetry mode!

### Step 6.3 — `FluidContext` Multi-Layer Extension (`apps/symsim/navier_stokes/js/FluidContext.js`)
Realize the seam already prepared in Phase 3:
- Add `mDyeLayers` (ping-pong `{ read, write, sliceFBOsRead, sliceFBOsWrite, width, height, layerCount, sliceCount }`), allocated lazily when `setColorConfig({ enabled, layerCount, ... })` sets `layerCount > 1` and disposed cleanly when switched back to `off`.
- Update existing seam methods:
  - `getDyeLayerCount()` -> returns `1` (plain RGBA) or `N` (color-symmetry mode).
  - `isColorSymActive()` -> `true` iff color symmetry is enabled with valid subgroup of index $N \ge 2$.
  - `forEachDyeSlice(fn)` -> iterates `s = 0 .. sliceCount - 1` passing `(readTexArray, writeSliceFBO, s)`.
- Extend `splat(opt)`:
  - When `isColorSymActive()`:
    - Uses `foldPointWithFrameAndPerm(mGroup, pA, sidePerms, useOrbit)` to compute `(pA0, pB0, v0, perm, invPerm)`.
    - Maps the user's chosen **screen color** `screenColor = opt.layerIndex` (after placement swap $\tau_{0,s}$) to the **home layer inside $F$**: `homeLayer = invPerm[screenColor]`.
    - Stamps `homeLayer` at `(pA0, pB0)` AND for each immediate crown neighbor transform `tr` of `mGroup` (carrying generator index `g` and side perm `sidePerms[g]`), stamps the exact permuted layer `sidePerms[g][homeLayer]` at the neighbor image `(nbA, nbB)`!
    - Velocity still stamps into `mVelocity` via `pushforwardVector(Q, [vx, vy])`.
- Extend `captureAuxSnapshot` / `restoreAuxSnapshot` & `getAuxBufferData` / `setAuxBufferData`:
  - Include packed dye slices in bounded undo snapshots (respecting `MAX_BUFFER_UNDO` memory cap — e.g. cap to 3 snapshots when $S > 2$) and binary `.bin` document save/load!
- Expose `getFluidColorLayers()` on `FluidContext` and wire into `getPatternData()`!
- Expose `sampleDyeLayersAt(simPnt)` for `PickTool` (`K`) so hovering shows per-class concentrations + dominant color class + velocity!

### Step 6.4 — Color Symmetry State, Subgroup Chooser & Palette UI
Where should the subgroup & palette controls live so they feel 100% native to SymmHub (matching `Color Tiles` and `SymChaos`)?
- Add a clean **`ColorSymConfig`** section inside **`FluidSymmetrizationWorker`** (which already owns orbifold folding and receives `setGroup` & `setGroupTables`!):
  - `colorMode`: `'off' | 'subgroup'` (default `'off'` — 100% backward compatible with Phases 1–5 presets!)
  - `SubgroupChooser` (`makeSubgroupChooser`): `maxIndex` (default `12`, up to `24`), `index`, `subgroup`, `cosets`, `status` (validation feedback via `cosetTableProblems`), menu (`Load table…`, `Use group's table`, `Copy presentation`, `Recalculate`).
- `FluidSymmetrizationWorker` runs cosets-only (matching `GLSymmetrizationWorker`); `useOrbit` stays in `ColorTiles`, SymChaos, SymDraw, and SymPix.
  - `placement`: `ParamInt` (`0 .. N-1`, swaps color `0` and `s` live without restarting!).
  - `inks`: `ParamChoice` (`'light' | 'mix' | 'print'`, default `'light'`).
  - `paperColor`: `ParamColor` (used by `'print'` and `'mix'`, default `'#0B0F1800'` / `'#FAF8F2FF'` for print).
  - `ColorTiles` palette instance (`palette`, cosine recipe, HSL adjustments, `ParamColorStrip` swatch strip with click-to-edit color, eye-toggle mask, solo-click mask!).
  - `velocityMode`: `'parent (G)'` (Phase 6A default; Phase 6B adds `'per-class (H)'` for $N \le 8$).
- **One-click "Sync with Color Tiles" helper (nice UX bonus):**
  - If a `VisualizationColorTiles` layer exists in `VisualizationManager`, a small action button or menu entry copies `(cosets, useOrbit, placement, palette)` between Fluid Color Symmetry and `Color Tiles` so users can immediately pair matching background tiles + color-symmetric fluid!

### Step 6.5 — `FluidInitializer`, `FluidEmitterWorker`, & `FluidSplatTool` Color-Symmetry Support
1. **`FluidInitializer`:**
   - In `'symmetric splats'` mode when color symmetry is active: assigns each initial splat a distinct coset class `layerIndex = i % N` (at well-separated points in $F$) so the initial paused frame immediately displays all $N$ color classes in crisp symmetry!
   - In `'vortex pairs'` mode: pairs opposing dipoles with contrasting classes `(2i) % N` and `(2i + 1) % N` — watching two different-colored vortices collide and exchange colors across mirror/rotation walls is mesmerizing!
   - In `'curl noise'` mode: runs `nsInitNoiseLayers` across all $S$ slices + symmetrizes.
   - `Random Splats` quick action injects splats cycling across all $N$ classes!
2. **`FluidEmitterWorker`:**
   - When color symmetry is active, jet `i` injects into class `i % N` (or cycles class in `'periodic splats'`) so orbiting jets continuously feed distinct colors into the orbifold!
3. **`FluidSplatTool`:**
   - When `simCtx.isColorSymActive()` is `true`, the PropertyBar dynamically swaps `Rainbow / color` for:
     - **Active Color Class selector** (`Auto` cycle or explicit class buttons/swatches `0 .. N-1` styled with the live `ColorTiles` palette colors, plus digit keys `1`–`9` to pick classes fast!),
     - **`Exclusive` toggle** (whether painting class $k$ displaces competing classes at the brush).
   - Hover brush center dot displays the live swatch color of the active class `layerIndex`!
4. **`PickTool` (`K`):**
   - When color symmetry is active, shows `Class c (#k): 0.74 (top classes...) · Vel(vx, vy, |v|)`; clicking picks the dominant color class at the cursor into `FluidSplatTool`'s `layerIndex`!

### Step 6.6 — Curated Color-Symmetric Wallpaper Presets & Verification
1. **5 curated Color-Symmetric Wallpaper presets** in `apps/symsim/navier_stokes/presets/wp/` (or `presets/wp/` alongside existing presets):
   - `wp_2222_2color.json` — `2222` index-2 (`ba ab ba ab`) red/cyan checkerboard fluid swap!
   - `wp_442_2color.json` — `442` index-2 rotational 2-color vortices with orbiting jets!
   - `wp_s632_3color.json` — `*632` index-3 mirror-kaleidoscope 3-color fluid!
   - `wp_632_3color_print.json` — `632` index-3 chiral 3-color fluid in `print` watercolor ink mode on warm paper!
   - `wp_s442_4color.json` — `*442` index-4 4-color kaleidoscope fluid with matching `Color Tiles` backdrop!
2. **Automated Verification (`tests/symsim/navier_stokes_color_sym.mjs`):**
   - **Algebraic exactness on non-abelian subgroups:** Verify `foldPointWithFrameAndPerm` + `nsSymDyeLayers` permutation law $c_k(p) = c_{\pi(p)^{-1}[k]}(g(p))$ across abelian (index 2, 3, 4) AND non-abelian (index 6, 12 on `*632`, `632`, `442`) wallpaper subgroups, confirming exact path-independence and 1-to-1 agreement with `ColorTiles` and `Perm24FoldState`!
   - **Buffer layout & fallback:** Verify `TEXTURE_2D_ARRAY` allocation ($S = \lceil N / 4 \rceil$), `RGBA32F` vs `RGBA16F` fallback, zero allocation when `colorMode === 'off'`, atomic undo/redo across packed slices, and JSON/binary save+load round-trip.
   - **Ink compositor math:** Verify exact commutativity (shuffling class indices gives identical output RGB for `light`, `mix`, `print`), `placement` swap invariance, and per-class visibility mask (`'0'` hides class $c$).
   - **Live WebGL2 Browser Verification:** Verify `2222` 2-color, `*632` 3-color, `632` 3-color `print` mode, zooming far out (confirming infinite-plane color permutation via `FoldBuffer.ensurePerm24`), interactive painting of a chosen color class in non-home tiles, live palette / ink / mask switching without restart, and `Color Tiles` alignment with zero console/shader/network errors!

---

## 6. Suggested Execution Sub-Phases

| Sub-phase | Scope | Deliverable |
|---|---|---|
| **6.1** | Shared hooks & math | `PipelineManager.setGroupTables`, `PatternData` color-layer hook, `OrbifoldFrame.foldPointWithFrameAndPerm`, unit tests on abelian & non-abelian subgroups |
| **6.2** | GPU multi-layer solver | Packed `TEXTURE_2D_ARRAY` in `FluidContext`, `ns_advect_layers`, `ns_splat_layer`, `ns_sym_dye_layers`, `ns_init_noise_layers`, `FluidSymmetrizationWorker` subgroup + `ColorTiles` params |
| **6.3** | Infinite-plane screen compositor | `fluidColorLayers.glsl.mjs` + `FluidColorLayers.js` integrated into `VisualizationImage` (sharing `FoldBuffer.ensurePerm24` with `Color Tiles`) |
| **6.4** | Interactive tools & presets | `FluidSplatTool` color-class swatches + `1`–`9` shortcuts + `Exclusive` toggle, `PickTool` class readout, `FluidInitializer`/`FluidEmitterWorker` multi-class modes, 5 color-symmetry WP presets + thumbnails |
| **6.5** | Verification & Phase 6B | Full Node + live WebGL2 browser verification; **Phase 6B Per-Class $H$-Symmetric Velocity** (`iToFundamentalDomainFramePerm24`, `#ifdef NS_LAYER_MODE` dual-mode Stam solver, `nsSymVelocityLayers`, `nsSymPressureLayers`, `nsVelocityCoupling`, lazy `mVelocityLayers`/`mPressureLayers`/`mDivergenceLayers` arrays for $N \le 8$, `velocityMode` & `layer drag` UI controls, 2 H-velocity mirror-crossing WP showcase presets) |
