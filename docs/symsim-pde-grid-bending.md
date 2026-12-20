# Optimal Grid Bending for PDE Solvers in $\mathbb{H}^2$ and Kleinian Geometries

## 1. Executive Summary

- **Your suspicion is partly right—the architecture already bends the PDE grid itself, but solver support is inconsistent and has metric-normalization bugs:**
  - The pattern box's Möbius pose $P(p) = c + \frac{dp}{1-kp}$ already transforms the symmetry group into the computational grid's coordinates $p \in [-1,1]^2$ and maps back during rendering, so PDEs run *on* the curved grid.
  - **Gray-Scott** ignores the transformed group entirely (hardcoded origin-centered unit-disk metric).
  - **Ginzburg-Landau** and **Navier-Stokes** *do* follow the bent grid, **but** `OrbifoldFrame.js` uses a non-Möbius-invariant normalization for Poincaré disk and half-plane metrics (so changing `scale` or `bend` alters the effective curvature/diffusion scale). Navier-Stokes also lacks Kleinian metric support.
- **On optimal grid bending:**
  - For conformal maps $w = f(p)$ (including Möbius `bend`), SymmHub's isotropic 9-point Mehrstellen Laplacian stays exact (scalar $\mu_p^2 \Delta_{\text{Euc}}$).
  - The quality of a curved grid for a PDE on a fundamental domain $F_w$ is governed by the **conformal factor dynamic range** $\kappa = \max_{F_p} \mu_p / \min_{F_p} \mu_p$ (stiffness scales as $\kappa^2$).
  - **Key simplification for the existing `bend` parameters:** $\kappa$ depends **only on the single complex pole** $w_\infty = c - d/k \in \widehat{\mathbb{C}} \setminus F_w$ (2 real DOFs, independent of `center`, `scale`, and `angle`!). Once $w_\infty^*$ is found, `(center, scale, angle)` simply fit $P^{-1}(F_w)$ tightly into $[-1,1]^2$.
  - **Fundamental limit (Liouville equation):** Because $\Delta_p \ln \lambda_p = +\lambda_p^2 > 0$ on $\mathbb{H}^2$, *no* conformal map can flatten $\lambda_p$ completely. For a disk of hyperbolic area $A$, $\kappa \ge 1 + A/(4\pi)$; for cusps (ideal vertices), $\kappa = \infty$ for every conformal map. Moving beyond Möbius leads to **band / bipolar-log conformal maps** (corridors, necks, loxodromic groups), **Riemann / Bers uniformization** (fractal Kleinian quasidisks), or **non-conformal area-equidistributing maps** (Monge–Ampère / MMPDE, at the cost of a full anisotropic tensor Laplacian).

---

## 2. Audit: What Pattern Box `bend` Currently Does in SymSim

All SymSim apps use `PipelineManager`, which enables bending via [PipelineManager.js](../lib/symhublib/PipelineManager.js#L933) (`canBend: () => true`).

In [PatternPose.js](../lib/symhublib/PatternPose.js#L20-L35), the box pose maps grid coordinates $p \in [-1, 1]^2$ to world coordinates $w$:

$$P(p) = c + \frac{d\,p}{1 - k\,p}, \qquad P^{-1}(w) = \frac{w - c}{d + k(w - c)}$$

with $c = \text{centerX} + i\,\text{centerY}$, $d = \text{scale}\,e^{i\,\text{angle}}$, and $k = \text{bendX} + i\,\text{bendY}$.

```mermaid
flowchart LR
    G["World group G"] -->|"poseInverseTransform(ptc)"| TG["Grid group mTransGroup = P^-1(G)"]
    TG -->|"setGroup()"| LUT["Fold LUT & metric mu_p(p) on [-1,1]^2"]
    LUT --> PDE["Isotropic PDE step on uniform grid p"]
    PDE -->|"bufferPose: P^-1(w)"| SCR["Screen render (folded world w)"]
```

- [SymRenderer.js](../lib/symhublib/SymRenderer.js#L3514-L3533) transforms `mGroup` into grid space via `poseInverseTransform(ptc)` and passes `mTransGroup` to `mPattern.setGroup(...)`.
- [bufferPose.glsl.mjs](../lib/shaders/bufferPose.glsl.mjs#L14-L23) and [bufferToScreenColormap.glsl.mjs](../lib/shaders/bufferToScreenColormap.glsl.mjs#L98) evaluate $P^{-1}(w)$ (with `uBufBend = 2k`, `uBufScale = 0.5/d`) when rendering to screen.

### Per-Solver Status & Bugs Found

| Solver | Uses `mTransGroup`? | Metric follows `bend`? | Specific issues found |
| :--- | :--- | :--- | :--- |
| **Gray-Scott** ([GrayScottWorker.js](../apps/symsim/gray_scott/js/GrayScottWorker.js#L176-L219), [grayScottShader.glsl.mjs](../apps/symsim/gray_scott/js/shaders/grayScottShader.glsl.mjs#L55-L61)) | **No** (no `setGroup`) | **No** | Hardcodes `max(0, 1 - \|HMetricScale * pnt\|^2)^2` centered at `(0,0)`. Bending warps the symmetrization and display lookup while leaving the PDE diffusion metric pinned to an unbent unit disk. |
| **Ginzburg-Landau** ([GinzburgLandauWorker.js](../apps/symsim/ginzburg_landau/js/GinzburgLandauWorker.js#L87-L97), [gl_common.glsl.mjs](../apps/symsim/ginzburg_landau/js/shaders/gl_common.glsl.mjs#L53-L79), [gl_step.glsl.mjs](../apps/symsim/ginzburg_landau/js/shaders/gl_step.glsl.mjs#L56-L95)) | **Yes** | **Yes** (incl. Kleinian KP texture) | (1) Non-Möbius-invariant $\mu$ normalization for `hyperbolic` and `halfplane` (see below). (2) `alphaGradient`/`betaGradient` use raw grid `pnt` instead of world coords. (3) `mKleinianTex` is baked at `96×96` ([GinzburgLandauContext.js](../apps/symsim/ginzburg_landau/js/GinzburgLandauContext.js#L348-L352)), coarse if a Kleinian limit set hugs $F_p$. (4) Grid edges wrap periodically `(x ± 1) % w` — requires a ≥1-texel folded halo inside $[0,1]^2$. |
| **Navier-Stokes** ([NavierStokesWorker.js](../apps/symsim/navier_stokes/js/NavierStokesWorker.js#L86-L88), [ns_common.glsl.mjs](../apps/symsim/navier_stokes/js/shaders/ns_common.glsl.mjs#L21-L49)) | **Yes** | **Partial** (`hyperbolic`, `halfplane`, `spherical`) | (1) Same `OrbifoldFrame.js` normalization issues. (2) No `kleinian` / Kulkarni–Pinkall metric kind (kinds 0–3 only). |

### Concrete Bugs in `OrbifoldFrame.js` Under `scale` and `bend`

1. **Missing $R/2$ factor in `hyperbolic`:** [OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L380-L393) sets $\mu(p) = 1 - |p - c_p|^2 / r_p^2$, whereas the exact $K=-1$ Poincaré disk inverse conformal factor is
   $$\mu_{K=-1}(p) = \frac{r_p^2 - |p - c_p|^2}{2 r_p} = \frac{r_p}{2}\left(1 - \frac{|p - c_p|^2}{r_p^2}\right).$$
   Whenever `scale` or `bend` changes the transformed disk radius $r_p$, the PDE solves at effective Gaussian curvature $K = -4/r_p^2$ (diffusion shifts by $4/r_p^2$), rather than keeping the physical PDE invariant. By contrast, `evalKulkarniPinkallMu` ([OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L456-L474)) *includes* the $1/(2r)$ factor and **is** Möbius-invariant.
2. **Discontinuous `halfplane` scaling:** [OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L342-L350) sets `refScale = (maxFdR >= 0.25 && maxFdR <= 2.5) ? 1.0 : maxFdR`, causing a jump discontinuity at `maxFdR = 0.25` and `2.5` while scaling/bending. The exact $K=-1$ UHP factor is simply $\mu_{K=-1}(p) = |n \cdot p - d|$ (independent of `maxFdR`).
3. **`metricScale` shifts the horizon circle instead of scaling diffusion:** In [OrbifoldFrame.js](../lib/symhublib/OrbifoldFrame.js#L390), `radius = baseR / safeScale` moves the boundary where $\mu \to 0$ rather than multiplying $\mu$ by `safeScale` (unlike `kleinian`, which multiplies `2 * raw * safeScale`).

*(Note: in [gl_sym_scalar.glsl.mjs](../apps/symsim/ginzburg_landau/js/shaders/gl_sym_scalar.glsl.mjs#L40-L57) and [gl_fold_lut.glsl.mjs](../apps/symsim/ginzburg_landau/js/shaders/gl_fold_lut.glsl.mjs#L42-L96), points outside the domain return `fg.w = 0` and damp to zero, and `gl_fold_lut` already supports arbitrary precomputed coordinate lookups—a big asset for Tier 2 below. Also, [ns_sym_velocity.glsl.mjs](../apps/symsim/navier_stokes/js/shaders/ns_sym_velocity.glsl.mjs#L53-L57) properly leaves `conformalScale` off by default since `Q` is orthogonal for orthonormal velocity.)*

---

## 3. Mathematical Formulation of Optimal Grid Bending

Let the world domain $\Omega \subset \widehat{\mathbb{C}}$ carry the conformal metric $ds^2 = \lambda_w(w)^2 |dw|^2 = \mu_w(w)^{-2} |dw|^2$ ($\mu_w = 1/\lambda_w$), where:
- For $\mathbb{H}^2$ disk $B(c_0, r_0)$: $\mu_w(w) = (r_0^2 - |w - c_0|^2)/(2 r_0)$.
- For $\mathbb{H}^2$ half-plane: $\mu_w(w) = |(w - p_0) \cdot n|$.
- For a Kleinian domain of discontinuity $\Omega(G)$: Kulkarni–Pinkall (Thurston) metric $\mu_w(w) = \mu_{\text{KP}}(w) = 1/\lambda_{\Delta(w)}(w)$, where $\Delta(w) \subset \Omega(G)$ is the maximal empty disk touching the limit set $\Lambda(G)$ whose hyperbolic convex hull of $\partial\Delta \cap \Lambda(G)$ contains $w$ (Kulkarni & Pinkall, 1994). It is Möbius-invariant and bilipschitz equivalent to the exact Poincaré metric on simply connected components (quasidisks).

For any **conformal** (holomorphic) grid map $w = f(p)$ from the computational square $p \in [-1,1]^2$ (grid spacing $h = 2/N$):
1. The **Laplace–Beltrami operator stays isotropic:**
   $$\Delta_g u = \mu_p(p)^2 (\partial_\xi^2 u + \partial_\eta^2 u), \qquad \mu_p(p) = \frac{\mu_w(f(p))}{|f'(p)|} = \mu_w(w)\,|(f^{-1})'(w)|.$$
   So SymmHub's 9-point Mehrstellen stencil in [gl_step.glsl.mjs](../apps/symsim/ginzburg_landau/js/shaders/gl_step.glsl.mjs#L85) remains exact to $O(h^2)$ without changing a single stencil weight.
2. **Physical grid spacing:** $h_{\text{phys}}(p) = h / \mu_p(p) = \lambda_p(p)\,h$.
3. **Explicit stability (CFL):** $\Delta t \le C / \max_{p \in F_p} \mu_p(p)^2$ (and in GL, `uCflClamp` clips diffusion wherever $\mu_p$ exceeds the threshold).

### Why "where the metric is large" and "where the metric changes" coincide

In both $\mathbb{H}^2$ and Kleinian geometries, the Euclidean gradient of $\ln \lambda_w$ scales directly with $\lambda_w$ itself:
- Poincaré disk: $|\nabla_{\text{Euc}} \ln \lambda| = \frac{2r}{1 - r^2} = r\,\lambda$ (while the *intrinsic* gradient $|\nabla_g \ln \lambda| = \mu|\nabla_{\text{Euc}}\ln\lambda| = r < 1$).
- UHP: $|\nabla_{\text{Euc}} \ln \lambda| = 1/y = \lambda$ (intrinsic gradient $|\nabla_g \ln \lambda| = 1$).
- Kulkarni–Pinkall: $\lambda_{\text{KP}} \asymp 1/\operatorname{dist}(w, \Lambda(G))$ and $|\nabla_{\text{Euc}}\ln\lambda_{\text{KP}}| \asymp \lambda_{\text{KP}}$.

So clustering points where $\lambda_w$ is large simultaneously resolves both small physical wavelength ($\propto \mu_w$) and rapid Euclidean metric variation.

### The Core Objective Function

Because SymmHub solves on a single fundamental domain $F_p = f^{-1}(F_w)$ (folded copies only supply a 1–2 texel ghost halo), the optimal grid map minimizes the **metric dynamic range (condition number)** over $F_w$:

$$\kappa(f; F_w) = \frac{\max_{w \in F_w} \mu_p(w)}{\min_{w \in F_w} \mu_p(w)} = \frac{\max_{w \in F_w} \lambda_p(w)}{\min_{w \in F_w} \lambda_p(w)}$$

(with stiffness ratio $\kappa^2$), subject to $F_p$ plus a ghost-halo margin fitting tightly inside $[-1,1]^2$ (maximizing filling factor $\eta_{\text{fill}} = \operatorname{Area}(F_p) / 4$).

---

## 4. Exact Optimization for Tier 1: Möbius `bend` (Zero Shader Changes)

For `PatternPose`, $p = P^{-1}(w) = \frac{w - c}{d + k(w - c)}$, so:

$$\left|\frac{dp}{dw}\right| = \frac{|d|}{|d + k(w - c)|^2} = \frac{|d|}{|k|^2}\,\frac{1}{|w - w_\infty|^2}, \qquad w_\infty = c - \frac{d}{k}.$$

Therefore:

$$\mu_p(w) = \frac{|d|}{|k|^2}\,\frac{\mu_w(w)}{|w - w_\infty|^2} \quad (w_\infty \ne \infty), \qquad \mu_p(w) = \frac{1}{|d|}\,\mu_w(w) \quad (w_\infty = \infty).$$

### Key Theorem: Decoupling the 6 `PatternPose` Parameters

1. **`center`, `scale`, and `angle` do not affect $\kappa$ at all.**
2. **Metric uniformity $\kappa$ depends *only* on the single complex pole $w_\infty \in \widehat{\mathbb{C}} \setminus F_w$** (2 real DOFs on the Riemann sphere):
   $$w_\infty^* = \arg\min_{w_\infty \in \widehat{\mathbb{C}} \setminus F_w} \frac{\max_{w \in F_w} \mu_w(w) / |w - w_\infty|^2}{\min_{w \in F_w} \mu_w(w) / |w - w_\infty|^2}.$$
3. **Closed-form solution for $\mathbb{H}^2$ (Fuchsian disk or UHP):**
   Let $w_0 \in F_w$ be the **hyperbolic circumcenter** (minimax center minimizing $\max_{w \in F_w} d_{\mathbb{H}^2}(w_0, w)$). Then $w_\infty^*$ is the **inversive reflection** of $w_0$ across the boundary circle/line $\partial \mathbb{H}^2$:
   - Disk $B(c_0, r_0)$ with $\delta = w_0 - c_0$:
     $$w_\infty^* = c_0 + \frac{r_0^2}{\bar\delta} \quad\Longrightarrow\quad k = -\frac{d\,\bar\delta}{r_0^2 - |\delta|^2}.$$
   - Half-plane $\{w : \operatorname{Re}((w - p_0)e^{-i\phi}) > 0\}$ at normal distance $y_0$:
     $$w_\infty^* = w_0 - 2 y_0 e^{i\phi} \quad\Longrightarrow\quad k = \frac{d\,e^{-i\phi}}{2 y_0}.$$
   - **Concrete gain:** Centering a fundamental domain of hyperbolic diameter $D$ gives $\kappa = \cosh^2(D/4)$. An off-center placement (edge at origin) gives $\kappa = \cosh^2(D/2) \approx 4\kappa_{\text{opt}}^2$ (e.g., for $D=2$: $\kappa = 1.27$ vs $2.38$, stiffness $1.6\times$ vs $5.7\times$). For UHP, $\kappa = y_{\max}/y_{\min}$ (often $3\text{–}10\times$, stiffness $9\text{–}100\times$) collapses to $\cosh^2(D/4)$ via this exact Cayley map.
4. **Algorithm for Kleinian groups:**
   - Sample $F_w$ (and evaluate $\mu_{\text{KP}}(w)$ once on those samples — cheap since $F_w$ is fixed).
   - Search $w_\infty \in \widehat{\mathbb{C}} \setminus F_w$ (parameterize the sphere $\widehat{\mathbb{C}}$ via stereographic projection, initialize at the reflection of $w_0$ across the maximal disk $\Delta(w_0)$, then polish with Nelder–Mead on the 2D objective $\ln \kappa(w_\infty)$).
   - Note: sending a point of the limit set $\Lambda(G)$ to $\infty$ straightens the nearby limit-set boundary arc, which is useful when $F_w$ hugs a curved boundary circle or wraps around $\infty$.
5. **Recovering all 6 pose parameters from $w_\infty^*$:**
   Map $F_w$ by $q(w) = 1/(w - w_\infty^*)$ (or $q(w) = w$ if $w_\infty^* = \infty$). Fit the minimum-area oriented bounding square of $q(F_w)$ (plus halo margin) with center $q_c$, half-side $r_q$, and angle $\theta$, giving:
   $$c = w_\infty^* + \frac{1}{q_c}, \qquad d = -\frac{r_q e^{i\theta}}{q_c^2}, \qquad k = -\frac{r_q e^{i\theta}}{q_c}$$
   (equivalently via `poseConfig` on the composed Möbius matrix in `PatternPose.js` to avoid division by zero if $\infty \in F_w$).

*(Remember to normalize $\mu_{\text{KP}}$ and $\mathbb{H}^2$ to exact $K=-1$ units so the optimal `bend` doesn't drift the physical PDE scale!)*

---

## 5. Fundamental Limits & Comparison of Grid-Bending Tiers

### The Liouville Obstruction (Why Conformal Bending Hits a Wall)

For *any* conformal map $w = f(p)$ into $\mathbb{H}^2$ ($K = -1$), the conformal factor obeys Liouville's equation:

$$\Delta_p (\ln \lambda_p) = +\,\lambda_p^2 > 0.$$

Because $\ln \lambda_p$ is strictly subharmonic, it can never be flat on any open set; its maximum is forced onto $\partial F_p$. For a hyperbolic geodesic disk of area $A$, **no conformal map** can beat:

$$\kappa_{\min} = 1 + \frac{A}{4\pi} = \cosh^2\!\left(\frac{\rho}{2}\right).$$

| Domain example | Hyperbolic area $A$ | Best conformal $\kappa$ | Stiffness $\kappa^2$ |
| :--- | :--- | :--- | :--- |
| $(2,3,7)$ Hurwitz triangle (with mirrors) | $\pi/21 \approx 0.15$ | $\approx 1.01$ | $\approx 1.02$ |
| Moderate Fuchsian quad (e.g. area $3\pi/2$) | $\approx 4.7$ | $\approx 1.38$ | $\approx 1.9$ |
| Closed genus-2 surface | $4\pi \approx 12.6$ | $\approx 2.0$ | $\approx 4.0$ |
| Ideal vertex / cusp (e.g. $(2,3,\infty)$) | $\pi$ (finite area, $\infty$ diameter) | **$\infty$** | **$\infty$** |

### Comparing All Three Tiers

| Tier | Grid map $w = f(p)$ | PDE stencil | Shader / infra changes | Best for | Key limitations |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Möbius pose** *(existing `PatternPose`)* | $c + \frac{dp}{1-kp}$ (6 real DOFs; 2 for $\kappa$) | **Scalar $\mu_p^2 \Delta_{\text{Euc}}$** (unchanged) | **None** in shaders — fix `OrbifoldFrame.js` + Gray-Scott + add "Auto-fit bend" button | Compact $\mathbb{H}^2$ polygons, UHP $\to$ disk Cayley transform, mildly bent Kleinian domains | Cannot handle high-aspect corridors, fractal quasicircles, or cusps; circular/square filling factor limited |
| **2. Non-Möbius conformal** *(band, bipolar-log, uniformization)* | (a) **Band / bipolar-log:** $w = \frac{a e^{\alpha p} + b}{e^{\alpha p} + 1}$<br>(b) **Uniformization / Riemann map** $\phi: \Omega_0 \to \mathbb{D}$ (e.g. zipper / Beltrami / Schwarz–Christoffel) | **Scalar $\mu_p^2 \Delta_{\text{Euc}}$** (unchanged!) | Add closed-form map (a) or baked 2D UV warp texture (b) in `gl_fold_lut`, `gl_common`, and `bufferPose` | **(a)** Elongated $\mathbb{H}^2$ quads, loxodromic/Schottky corridors, pinched limit-set necks ($\kappa$ constant along the axis!).<br>**(b)** Bent quasi-Fuchsian Kleinian groups (conjugates fractal quasicircle $\to$ clean Poincaré disk!) | Group sides become curved in $p$ (needs baked Fold LUT, which GL already has). Still hits Liouville bound; **cusps** still have $\kappa = \infty$. Note: Schwarz–Christoffel to a square has $|f'(p)| \sim |p - p_j|^{2\theta_j/\pi - 1}$, making acute corners ($\theta_j < \pi/2$) *coarser*. |
| **3. Non-conformal $r$-adaptive** *(Monge–Ampère / Winslow / MMPDE)* | Bijective map solving $\det(Df) = c_0 / \lambda_w^2$ (optimal transport) or elliptic Winslow/MMPDE with monitor $M = \lambda_w^2$ (equal hyperbolic area per cell) | **Full anisotropic** $\frac{1}{\sqrt{g}}\partial_i(\sqrt{g}\,g^{ij}\partial_j u)$ | Rewrite PDE step shaders with per-texel precomputed $g^{ij}, \sqrt{g}$ (breaks isotropic 9-pt Mehrstellen & complicates NS pressure Poisson/divergence) | Extreme distortion: **deep cusps**, high-genus surfaces, very tight Kleinian limit-set pinches where $\kappa_{\text{conf}} \gg 10$ | Major shader rewrite; cross-derivative terms degrade accuracy/stability if skewness grows; loses exact conformal simplicity in NS. |

*(Related numerical references: Tee & Trefethen 2006, SIAM J. Sci. Comput. 28(5), for adaptive conformal maps clustering grid points away from complex singularities in PDEs; Kulkarni & Pinkall 1994 for the canonical Möbius-invariant metric on domains $\Omega \subset \widehat{\mathbb{C}}$; Huang & Russell for equidistribution / MMPDE moving meshes.)*

### Quick Note on the Hyperbolic Band Model (Tier 2a)

For $w(p) = \tanh(\frac{\pi}{4}(\xi + i\eta))$ mapping the infinite strip $\eta \in (-1, 1)$ to $\mathbb{D}$:

$$1 - |w|^2 = \frac{\cos(\frac{\pi}{2}\eta)}{|\cosh(\frac{\pi}{4}p)|^2}, \qquad |w'(p)| = \frac{\pi}{4|\cosh(\frac{\pi}{4}p)|^2} \implies \mu_p(\xi, \eta) = \frac{2}{\pi}\cos\!\left(\frac{\pi}{2}\eta\right).$$

The $\cosh$ factors cancel identically—giving **constant resolution along the entire axis $\eta = 0$** (and similarly in bipolar-log coordinates $p = \frac{1}{\alpha}\ln\frac{w-b}{a-w}$ connecting two limit points $a, b \in \Lambda(G)$). Both `tanh` and `atanh` are closed-form and cheap in GLSL, so Tier 2a requires no baked forward/inverse warp texture.

### Practical Handling of Cusps ($\theta_j = 0$)

For finite-area cusps in reaction-diffusion (Gray-Scott / GL), solutions are exponentially pinched off once the cusp width drops well below the intrinsic wavelength $\ell_{\text{phys}}$:
- Simply placing the cusp tip *outside* the main grid (or truncating at a horocycle where physical width $W/y \ll \ell_{\text{phys}}$) with zero-flux/damped halo is usually far more effective than spending texels chasing $\mu \to \infty$ or $\mu \to 0$.
- In UHP coordinates, the non-conformal log-height map $(x, v) \mapsto (x, y_0 e^v)$ keeps uniform radial step $ds_y = dv$ and makes the cusp tractable if you genuinely need to resolve deep into it (with metric $ds^2 = e^{-2v} dx^2 + dv^2$, diagonal so no cross-derivative term!).

---

## 6. Recommended Phased Roadmap for SymmHub

1. **Phase 1 — Fix existing bugs (prerequisites for any bending to work correctly):**
   - **Metric invariance in `OrbifoldFrame.js`:** Use exact $K=-1$ formulas $\mu = (r_p^2 - |p - c_p|^2)/(2 r_p)$ for `hyperbolic` and $\mu = |n \cdot p - d|$ for `halfplane` (removing the discontinuous `refScale` branch), and separate `metricScale` (diffusion/curvature scale) from horizon radius.
   - **Gray-Scott:** Wire `setGroup(mTransGroup)` into `GrayScottWorker` and reuse `OrbifoldFrame` / `gl_common` (with `uMetricTex` for Kleinian) so bending affects the PDE metric consistently with symmetrization and rendering.
   - **Navier-Stokes:** Add `METRIC_KIND_KLEINIAN` (`uMetricTex` + `gradMu` from KP field) to `ns_common.glsl.mjs`.
   - **Kleinian metric resolution:** Allow raising `mKleinianTex` above `96×96` (or evaluate near $F_p$ bounds) when a limit set approaches $F_p$, and double-check `alphaGradient`/`betaGradient` in GL if world-space gradients are desired.
2. **Phase 2 — Automatic Optimal Möbius `bend` (Tier 1, biggest win per line of code):**
   - Add an "Auto-optimize grid (pose)" action for SymSim that finds $w_\infty^*$ (exact closed-form hyperbolic circumcenter reflection for $\mathbb{H}^2$, 2D Nelder–Mead on $\ln\kappa(w_\infty)$ for Kleinian), then fits `(centerX, centerY, scale, angle)` to the oriented bounding square of $F_p$ plus a 2–4 texel ghost-halo margin.
   - Display live grid diagnostics: $\kappa = \mu_{\max}/\mu_{\min}$, stiffness $\kappa^2$, and filling factor $\eta_{\text{fill}}$ so you can immediately see when Möbius bending is already near-optimal ($\kappa \lesssim 2$) vs when a stronger map is warranted.
3. **Phase 3 — Optional Tier 2 (if you hit high-aspect corridors or heavily fractal Kleinian groups):**
   - **Tier 2a (closed-form bipolar-log / band map):** Adds 2 complex anchor points $(a, b) \in \Lambda(G)$ (with $\kappa = \text{const}$ along the geodesic between them), inexpensive in shaders and ideal for loxodromic/Schottky/stretched `KLMN` groups.
   - **Tier 2b (Riemann / Bers uniformization to Poincaré disk):** Computes a baked conformal map texture once per group change (zipper / discrete conformal map / Beltrami); leverages the existing `mFoldLut` in Ginzburg-Landau. Only worthwhile for strongly distorted quasi-Fuchsian Kleinian groups where Möbius + bipolar-log still leaves $\kappa \gg 4$.
   - **Skip Tier 3 (Monge–Ampère)** unless you specifically need to resolve deep into ideal cusps or extreme pinches—the engineering cost of anisotropic operators (especially for Navier-Stokes projection) is high relative to Phase 1–2 gains.
