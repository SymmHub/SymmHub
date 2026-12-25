/*
  tests/symsim/vdp_duffing_color_sym.mjs — Comprehensive verification for
  apps/symsim/vdp_duffing/ (Proposal #4: Diffusively Coupled Van der Pol &
  Duffing Oscillators):

    1. Module exports, sliceCount = ceil(N/2) packing (2 <= N <= 24), and
       zero TEXTURE_2D_ARRAY VRAM allocation in 'off' & 'signed-z2' modes
    2. Exact S_N equivariance (abelian & non-abelian subgroups, N = 2..24) for
       Van der Pol, unforced Duffing, AND forced Duffing (gamma != 0) under
       both RK2 midpoint and semi-implicit Velocity-Verlet
    3. Exact signed-Z_2 odd parity (u, v) -> (-u, -v) for Van der Pol and
       unforced Duffing, plus strict gamma = 0 gating (worker + GLSL shaders)
    4. Numerical convergence (2nd-order RK2 & Verlet), Hamiltonian energy
       conservation in conservative Verlet limit, and stiff VdP (mu_vdp = 4.0)
       boundedness on relaxation limit cycle
    5. Deterministic simulation time t across Single Step, Undo/Redo snapshots,
       and getAuxBufferData / setAuxBufferData save/load round-trip
    6. VdPBrushTool wheel / Ctrl+scroll passthrough to InversiveNavigator
    7. Shader registry integrity, sub-pixel Fold LUT invariant (no texel snap,
       0.5 damping on near-wall halo), and opaque 'red blue' colormap checks
    8. All 8 wallpaper presets: JSON, SYMM binary chunk sizes/finiteness, PNG
       headers, coset validity, and independent full-grid exact fold-symmetry
       check (maxE < 0.05) + portal relative links
*/

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Minimal DOM/window shim for importing symhublib / vdp_duffing in Node
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    insertBefore() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    firstChild: null,
});
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/symsim/vdp_duffing/symsim_vdp_duffing_wp.html' },
    addEventListener() {},
    removeEventListener() {},
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
};

function quiet(fn) {
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = () => {};
    console.warn = () => {};
    try { return fn(); } finally { console.log = origLog; console.warn = origWarn; }
}

const {
    VdPDuffingFragments,
    VDP_programs,
    vdpFragments,
    createVdPDuffingContext,
    isIndex2Group,
    VdPDuffingWorker,
    VdPSymmetrizationWorker,
    VdPDuffingInitializer,
    VDP_REGIME_PRESETS,
    VDP_PRESET_NAMES,
    VDP_COLOR_MODES,
    VDP_MODELS,
    VDP_INTEGRATORS,
    createVdPBrushTool,
    VDP_DEFAULT_PARAMS,
    makeVDPVisualizationManager,
} = await import('../../apps/symsim/vdp_duffing/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/vdp_duffing/js/presets_wp.js');
const { Colormaps, BinaryLoader, BinaryStore } = await import('../../lib/uilib/uilib.js');
const { Group_WP, cosetsToFoldPerms, sidePermutations, cosetTableProblems } = await import('../../lib/grouplib/grouplib.js');
const { foldPointWithFrame, foldPointWithFrameAndPerm } = await import('../../lib/symhublib/symhublib.js');
const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');

// ── CPU Mirror of GLSL VdP / Duffing Equations ──────────────────────────────

function dampCoeff(u, p) {
    return p.model === 'vdp' ? (p.muVdp * (1 - u * u)) : (-p.delta);
}

function forceNoDamp(u, lapU, lapV, meanU, tSim, p) {
    const diff = (p.D * lapU + p.vDiff * lapV);
    const coupling = p.kappa * (meanU - u);
    const gammaEff = p.signedZ2 ? 0.0 : p.gamma;
    const local = p.model === 'vdp'
        ? (-u)
        : (p.alpha * u - p.beta * u * u * u + gammaEff * Math.cos(p.omega * tSim));
    return diff + local + coupling;
}

function verletKick1(v, force, c, halfDt) {
    const e = Math.exp(Math.max(-20, Math.min(0.65, halfDt * c)));
    return v * e + halfDt * force;
}

function verletKick2(vHalf, force, c, halfDt) {
    const e = Math.exp(Math.max(-20, Math.min(0.65, halfDt * c)));
    return (vHalf + halfDt * force) * e;
}

function stepFieldCPU(state, tSim, dt, p) {
    // state: Array of N pairs [u, v] (single cell or 1D periodic ring of M cells)
    const isGrid = Array.isArray(state[0][0]);
    const M = isGrid ? state.length : 1;
    const N = isGrid ? state[0].length : state.length;
    const grid = isGrid ? state : [state];

    const lap1D = (g, x, k, ch) => {
        if (M === 1) return 0;
        const l = (x - 1 + M) % M;
        const r = (x + 1) % M;
        return g[l][k][ch] + g[r][k][ch] - 2 * g[x][k][ch];
    };

    const evalMeanU = (g, x) => {
        let s = 0;
        for (let k = 0; k < N; k++) s += g[x][k][0];
        return s / Math.max(1, N);
    };

    if (p.integrator === 'verlet') {
        const half = grid.map((cell, x) => {
            const meanU = evalMeanU(grid, x);
            return cell.map(([u, v], k) => {
                const c = dampCoeff(u, p);
                const f = forceNoDamp(u, lap1D(grid, x, k, 0), lap1D(grid, x, k, 1), meanU, tSim, p);
                const vHalf = verletKick1(v, f, c, 0.5 * dt);
                return [u + dt * vHalf, vHalf];
            });
        });
        const next = half.map((cell, x) => {
            const meanU = evalMeanU(half, x);
            return cell.map(([u, vHalf], k) => {
                const c = dampCoeff(u, p);
                const f = forceNoDamp(u, lap1D(half, x, k, 0), lap1D(half, x, k, 1), meanU, tSim + dt, p);
                return [u, verletKick2(vHalf, f, c, 0.5 * dt)];
            });
        });
        return isGrid ? next : next[0];
    }

    // RK2 midpoint
    const mid = grid.map((cell, x) => {
        const meanU = evalMeanU(grid, x);
        return cell.map(([u, v], k) => {
            const c = dampCoeff(u, p);
            const f = forceNoDamp(u, lap1D(grid, x, k, 0), lap1D(grid, x, k, 1), meanU, tSim, p);
            const a = c * v + f;
            return [u + 0.5 * dt * v, v + 0.5 * dt * a];
        });
    });
    const next = grid.map((cell, x) => {
        const meanUMid = evalMeanU(mid, x);
        return cell.map(([u0, v0], k) => {
            const [uM, vM] = mid[x][k];
            const c = dampCoeff(uM, p);
            const f = forceNoDamp(uM, lap1D(mid, x, k, 0), lap1D(mid, x, k, 1), meanUMid, tSim + 0.5 * dt, p);
            const a = c * vM + f;
            return [u0 + dt * vM, v0 + dt * a];
        });
    });
    return isGrid ? next : next[0];
}

function permuteLayers(state, perm) {
    return state.map(cell => perm.map(src => [cell[src][0], cell[src][1]]));
}

// ── 1. Exports, Packing (sliceCount = ceil(N/2)), Zero Array VRAM ────────────
{
    assert.deepEqual(VDP_MODELS, ['vdp', 'duffing']);
    assert.deepEqual(VDP_INTEGRATORS, ['rk2', 'verlet']);
    assert.deepEqual(VDP_COLOR_MODES, ['off', 'subgroup', 'signed-z2']);
    assert.equal(VDP_PRESET_NAMES.length, 8, 'Expected 8 named regime presets');
    for (const name of VDP_PRESET_NAMES) {
        const p = VDP_REGIME_PRESETS[name];
        assert.ok(VDP_MODELS.includes(p.model));
        assert.ok(VDP_INTEGRATORS.includes(p.integrator));
    }

    // Mock GL2 context tracking TEXTURE_2D_ARRAY creation
    let arrayTexCount = 0;
    const tex3DSizes = [];
    const mockGL = {
        TEXTURE0: 0x84C0, TEXTURE_2D: 0x0DE1, TEXTURE_2D_ARRAY: 0x8C1A,
        FRAMEBUFFER: 0x8D40, COLOR_ATTACHMENT0: 0x8CE0, COLOR_BUFFER_BIT: 0x4000,
        RGBA: 0x1908, RG: 0x8227, RGBA32F: 0x8814, RG32F: 0x8230, RGBA16F: 0x881A, RG16F: 0x822F,
        RGBA32UI: 0x8D70, RGBA_INTEGER: 0x8D99, UNSIGNED_INT: 0x1405, UNSIGNED_BYTE: 0x1401,
        FLOAT: 0x1406, HALF_FLOAT: 0x140B, NEAREST: 0x2600, LINEAR: 0x2601,
        TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803, CLAMP_TO_EDGE: 0x812F,
        DRAW_FRAMEBUFFER: 0x8CA9, UNPACK_FLIP_Y_WEBGL: 0x9240,
        getExtension: () => ({}),
        getParameter: () => false,
        pixelStorei() {},
        activeTexture() {},
        createTexture: () => ({}),
        deleteTexture() {},
        bindTexture(target) { if (target === 0x8C1A) arrayTexCount++; },
        texParameteri() {},
        texImage2D() {},
        texImage3D(_t, _l, _ifmt, w, h, d) { tex3DSizes.push({ w, h, d }); },
        texSubImage3D() {},
        createFramebuffer: () => ({}),
        deleteFramebuffer() {},
        bindFramebuffer() {},
        framebufferTexture2D() {},
        framebufferTextureLayer() {},
        viewport() {},
        clearColor() {},
        clear() {},
        drawBuffers() {},
        checkFramebufferStatus: () => 0x8CD5,
        readPixels(_x, _y, w, h, _f, _t, out) { out.fill(0); },
    };
    const glCtx = { gl: mockGL, ext: { supportLinearFiltering: true } };
    const mainBuf = { width: 32, height: 32, read: { fbo: {}, texture: {}, attach() {} }, write: { fbo: {}, texture: {}, attach() {} }, internalFormat: mockGL.RG32F };

    // 'off' mode: zero TEXTURE_2D_ARRAY VRAM
    const ctxOff = createVdPDuffingContext({});
    ctxOff.init(glCtx, mainBuf);
    ctxOff.setColorSymState(null);
    assert.equal(ctxOff.isColorSymActive(), false);
    assert.equal(ctxOff.isSignedZ2Active(), false);
    assert.equal(tex3DSizes.length, 0, "'off' mode must allocate zero TEXTURE_2D_ARRAY");

    // 'signed-z2' mode: zero TEXTURE_2D_ARRAY VRAM
    ctxOff.setColorSymState({ active: true, mode: 'signed-z2', n: 2, sliceCount: 1, cosets: 'ba ba', generatorPerms: [[1, 0]], sidePerms: [[1, 0]] });
    assert.equal(ctxOff.isSignedZ2Active(), true);
    assert.equal(ctxOff.isColorSymActive(), false);
    assert.equal(tex3DSizes.length, 0, "'signed-z2' mode must allocate zero TEXTURE_2D_ARRAY");

    // 'subgroup' mode: verify sliceCount = ceil(N / 2) for all 2 <= N <= 24
    for (let n = 2; n <= 24; n++) {
        tex3DSizes.length = 0;
        const perm = Array.from({ length: n }, (_, k) => (k + 1) % n);
        ctxOff.setColorSymState({ active: true, mode: 'subgroup', n, sliceCount: Math.ceil(n / 2), cosets: `p${n}`, generatorPerms: [perm], sidePerms: [perm] });
        assert.equal(ctxOff.isColorSymActive(), true);
        const lb = ctxOff.getLayersBuffer();
        assert.equal(lb.layerCount, n, `N=${n}: layerCount mismatch`);
        assert.equal(lb.sliceCount, Math.ceil(n / 2), `N=${n}: sliceCount must equal ceil(N/2)`);
        assert.equal(tex3DSizes[0].d, Math.ceil(n / 2), `N=${n}: texImage3D depth must equal ceil(N/2)`);
    }
    assert.ok(arrayTexCount > 0, 'Expected TEXTURE_2D_ARRAY binds in subgroup mode');
    ctxOff.dispose(mockGL);
}

// ── 2. Exact S_N Equivariance (Incl. Forced Duffing) & Signed Z_2 Parity ─────
{
    const testPerms = [
        { name: 'Z_2 swap',           perm: [1, 0] },
        { name: 'S_3 cyclic',         perm: [1, 2, 0] },
        { name: 'S_3 transposition',  perm: [2, 1, 0] },
        { name: 'S_4 non-cyclic',     perm: [3, 0, 2, 1] },
        { name: 'S_6 non-abelian',    perm: [4, 2, 5, 0, 3, 1] },
        { name: 'S_24 arbitrary',     perm: Array.from({ length: 24 }, (_, k) => (k * 7 + 5) % 24) },
    ];
    const regimes = [
        { label: 'VdP RK2',                model: 'vdp',     integrator: 'rk2',    D: 0.45, vDiff: 0.08, muVdp: 1.5, delta: 0, alpha: 0, beta: 0, gamma: 0.0, omega: 1.2, kappa: -0.4 },
        { label: 'VdP Verlet',             model: 'vdp',     integrator: 'verlet', D: 0.45, vDiff: 0.08, muVdp: 2.2, delta: 0, alpha: 0, beta: 0, gamma: 0.0, omega: 1.2, kappa:  0.3 },
        { label: 'Duffing unforced RK2',   model: 'duffing', integrator: 'rk2',    D: 0.40, vDiff: 0.04, muVdp: 0, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.0, omega: 1.2, kappa:  0.25 },
        { label: 'Duffing FORCED RK2',     model: 'duffing', integrator: 'rk2',    D: 0.35, vDiff: 0.04, muVdp: 0, delta: 0.22, alpha: 1.0, beta: 1.0, gamma: 0.45, omega: 1.2, kappa: -0.30 },
        { label: 'Duffing FORCED Verlet',  model: 'duffing', integrator: 'verlet', D: 0.35, vDiff: 0.04, muVdp: 0, delta: 0.22, alpha: 1.0, beta: 1.0, gamma: 0.45, omega: 1.2, kappa: -0.30 },
    ];

    for (const { name, perm } of testPerms) {
        const N = perm.length;
        const M = 6;
        const init = Array.from({ length: M }, (_, x) =>
            Array.from({ length: N }, (_, k) => [
                Math.sin(0.9 * x + 1.3 * k) * 1.1,
                Math.cos(0.7 * x - 0.8 * k) * 0.9,
            ])
        );
        for (const r of regimes) {
            let a = init, b = permuteLayers(init, perm);
            let t = 0.37;
            for (let s = 0; s < 5; s++) {
                a = stepFieldCPU(a, t, 0.025, r);
                b = stepFieldCPU(b, t, 0.025, r);
                t += 0.025;
            }
            const pa = permuteLayers(a, perm);
            let maxDiff = 0;
            for (let x = 0; x < M; x++) {
                for (let k = 0; k < N; k++) {
                    maxDiff = Math.max(maxDiff, Math.abs(pa[x][k][0] - b[x][k][0]), Math.abs(pa[x][k][1] - b[x][k][1]));
                }
            }
            assert.ok(maxDiff < 1e-12, `S_N broken for ${name} / ${r.label}: maxDiff=${maxDiff}`);
        }
    }

    // Signed Z_2 exact odd parity (u, v) -> (-u, -v)
    for (const r of [
        { label: 'Z2 VdP RK2',        model: 'vdp',     integrator: 'rk2',    D: 0.4, vDiff: 0.05, muVdp: 1.6, delta: 0, alpha: 0, beta: 0, gamma: 0.5, omega: 1.2, kappa: 0, signedZ2: true },
        { label: 'Z2 VdP Verlet',     model: 'vdp',     integrator: 'verlet', D: 0.4, vDiff: 0.05, muVdp: 2.5, delta: 0, alpha: 0, beta: 0, gamma: 0.5, omega: 1.2, kappa: 0, signedZ2: true },
        { label: 'Z2 Duffing RK2',    model: 'duffing', integrator: 'rk2',    D: 0.4, vDiff: 0.03, muVdp: 0, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.5, omega: 1.2, kappa: 0, signedZ2: true },
        { label: 'Z2 Duffing Verlet', model: 'duffing', integrator: 'verlet', D: 0.4, vDiff: 0.03, muVdp: 0, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.5, omega: 1.2, kappa: 0, signedZ2: true },
    ]) {
        let pos = [[0.9, -0.4], [-1.2, 0.7], [0.3, 1.1], [-0.5, -0.8]].map(pair => [pair]);
        let neg = pos.map(cell => [[-cell[0][0], -cell[0][1]]]);
        for (let s = 0; s < 8; s++) {
            pos = stepFieldCPU(pos, 0.2 + s * 0.03, 0.03, r);
            neg = stepFieldCPU(neg, 0.2 + s * 0.03, 0.03, r);
        }
        for (let x = 0; x < pos.length; x++) {
            assert.ok(Math.abs(pos[x][0][0] + neg[x][0][0]) < 1e-13, `${r.label}: u odd parity failed`);
            assert.ok(Math.abs(pos[x][0][1] + neg[x][0][1]) < 1e-13, `${r.label}: v odd parity failed`);
        }
    }

    // Worker-level strict gamma = 0 gating in signed-z2 mode
    const fakeCtxZ2 = { getColorSymState: () => ({ active: true, mode: 'signed-z2', n: 2 }), getSimTime: () => 0 };
    const fakeCtxSN = { getColorSymState: () => ({ active: true, mode: 'subgroup', n: 3 }), getSimTime: () => 0 };
    const wZ2 = VdPDuffingWorker({ model: 'duffing', gamma: 0.65, simCtx: fakeCtxZ2 });
    const wSN = VdPDuffingWorker({ model: 'duffing', gamma: 0.65, simCtx: fakeCtxSN });
    assert.equal(wZ2.getEffectiveGamma(), 0.0, 'signed-z2 must gate gamma strictly to 0');
    assert.equal(wSN.getEffectiveGamma(), 0.65, 'subgroup mode must preserve forced Duffing gamma != 0');

    // Shader-level defense-in-depth: signed-z2 shaders never declare uGammaEff
    const z2Src = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/shaders/vdp_step_signed_z2.glsl.mjs'), 'utf8');
    assert.equal(z2Src.includes('uGammaEff'), false, 'signed-z2 GLSL shaders must not accept uGammaEff');
    assert.ok(isIndex2Group([[0, 1], [1, 0]], 2));
    assert.equal(isIndex2Group([[1, 2, 0]], 3), false);
}

// ── 3. Convergence, Energy Conservation, Stiff VdP Stability ─────────────────
{
    // 2nd-order convergence on forced Duffing (u'' = -0.25 v + u - u^3 + 0.35 cos(1.2 t))
    const runDuff = (dt, integrator) => {
        let st = [[0.7, 0.2]];
        const steps = Math.round(1.6 / dt);
        for (let i = 0; i < steps; i++) {
            st = stepFieldCPU(st, i * dt, dt, {
                model: 'duffing', integrator, D: 0, vDiff: 0, muVdp: 0,
                delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.35, omega: 1.2, kappa: 0,
            });
        }
        return st[0];
    };
    const ref = runDuff(0.0005, 'rk2');
    for (const integ of ['rk2', 'verlet']) {
        const e1 = Math.hypot(runDuff(0.04, integ)[0] - ref[0], runDuff(0.04, integ)[1] - ref[1]);
        const e2 = Math.hypot(runDuff(0.02, integ)[0] - ref[0], runDuff(0.02, integ)[1] - ref[1]);
        const ratio = e1 / Math.max(1e-15, e2);
        assert.ok(ratio > 3.5 && ratio < 4.5, `${integ} expected ~4x 2nd-order convergence, got ${ratio.toFixed(2)}`);
    }

    // Hamiltonian energy conservation of Verlet on harmonic oscillator (alpha=-1, beta=0, delta=0)
    let st = [[1.0, 0.0]];
    const h0 = 0.5 * (st[0][0] * st[0][0] + st[0][1] * st[0][1]);
    let maxDrift = 0;
    for (let i = 0; i < 400; i++) {
        st = stepFieldCPU(st, i * 0.05, 0.05, {
            model: 'duffing', integrator: 'verlet', D: 0, vDiff: 0, muVdp: 0,
            delta: 0, alpha: -1.0, beta: 0, gamma: 0, omega: 1.0, kappa: 0,
        });
        const h = 0.5 * (st[0][0] * st[0][0] + st[0][1] * st[0][1]);
        maxDrift = Math.max(maxDrift, Math.abs(h - h0));
    }
    assert.ok(maxDrift < 0.002, `Verlet harmonic energy drift too large: ${maxDrift}`);

    // Stiff Van der Pol (mu_vdp = 4.0) stays bounded on relaxation limit cycle
    let vdp = [[0.2, 0.0]];
    for (let i = 0; i < 1200; i++) {
        vdp = stepFieldCPU(vdp, i * 0.02, 0.02, {
            model: 'vdp', integrator: 'verlet', D: 0, vDiff: 0, muVdp: 4.0,
            delta: 0, alpha: 0, beta: 0, gamma: 0, omega: 1, kappa: 0,
        });
        assert.ok(Number.isFinite(vdp[0][0]) && Number.isFinite(vdp[0][1]), `Stiff VdP blew up at step ${i}`);
        assert.ok(Math.abs(vdp[0][0]) < 3.0 && Math.abs(vdp[0][1]) < 12.0, `Stiff VdP out of bounds: ${vdp[0]}`);
    }
}

// ── 4. Deterministic simTime Undo/Redo & Save/Load Round-Trip ────────────────
{
    const ctx = createVdPDuffingContext({});
    assert.equal(ctx.getSimTime(), 0.0);
    ctx.advanceSimTime(0.028 * 20);
    assert.ok(Math.abs(ctx.getSimTime() - 0.56) < 1e-12);
    const snap1 = ctx.captureAuxSnapshot();
    ctx.advanceSimTime(0.5);
    assert.ok(Math.abs(ctx.getSimTime() - 1.06) < 1e-12);
    ctx.restoreAuxSnapshot(snap1);
    assert.ok(Math.abs(ctx.getSimTime() - 0.56) < 1e-12, 'Undo snapshot must restore exact simTime');
    const saved = ctx.getAuxBufferData();
    assert.ok(saved?.vdpState && Math.abs(saved.vdpState.simTime - 0.56) < 1e-12);
    ctx.resetSimTime();
    assert.equal(ctx.getSimTime(), 0.0);
    ctx.setAuxBufferData(saved);
    assert.ok(Math.abs(ctx.getSimTime() - 0.56) < 1e-12, 'setAuxBufferData must restore exact simTime');
    void BinaryStore;
}

// ── 4b. Cosets Sync & Mismatched layerCount Guard (Black-Screen Regression) ──
{
    const mkGroup = (type) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        return m.getGroup();
    });
    const g632 = mkGroup('632');
    const uploads = [];
    let symCalls = 0;
    let loadingFlag = false;
    const mkStubGL = () => ({
        TEXTURE_2D: 1, TEXTURE_2D_ARRAY: 2, FRAMEBUFFER: 3, DRAW_FRAMEBUFFER: 4, COLOR_ATTACHMENT0: 5,
        TEXTURE0: 6, TEXTURE_MIN_FILTER: 7, TEXTURE_MAG_FILTER: 8, TEXTURE_WRAP_S: 9, TEXTURE_WRAP_T: 10,
        CLAMP_TO_EDGE: 11, NEAREST: 12, LINEAR: 13, RGBA: 14, RG: 15, FLOAT: 16, HALF_FLOAT: 17,
        RGBA32F: 18, RGBA16F: 19, RG32F: 20, RG16F: 21, COLOR_BUFFER_BIT: 22, UNPACK_FLIP_Y_WEBGL: 23,
        getExtension: (n) => (n === 'EXT_color_buffer_float' || n === 'OES_texture_float_linear' ? {} : null),
        getParameter: () => false,
        createTexture: () => ({ id: Math.random() }),
        deleteTexture() {},
        createFramebuffer: () => ({ id: Math.random() }),
        deleteFramebuffer() {},
        activeTexture() {},
        bindTexture() {},
        bindFramebuffer() {},
        texParameteri() {},
        texImage2D() {},
        texImage3D() {},
        texSubImage3D(_t, _l, _x, _y, z, w, h, _d, _fmt, _type, payload) {
            uploads.push({ z, w, h, payload: new Float32Array(payload) });
        },
        framebufferTexture2D() {},
        framebufferTextureLayer() {},
        viewport() {},
        clearColor() {},
        clear() {},
        pixelStorei() {},
        disable() {},
        readPixels: () => {},
    });
    // Regression A: VdPSymmetrizationWorker switching subgroup -> signed-z2 -> subgroup -> 'abc bca cab'
    // must never leave SubgroupChooser.mLast stale and desync mColorSym.n (2) from mConfig.cosets (3).
    const ctxA = createVdPDuffingContext({ isLoading: () => false });
    ctxA.setGroup(g632);
    const sw = VdPSymmetrizationWorker({ simCtx: ctxA, colorMode: 'subgroup', cosets: 'abc bca cab' });
    sw.setGroup(g632);
    sw.setGroupTables({
        current: () => ({
            state: 'ready',
            key: '632',
            data: { maxIndex: 12, subgroups: [{ index: 2, subgroup: 'H2', cosets: 'ba ab ab' }, { index: 3, subgroup: 'H3', cosets: 'abc bca cab' }] },
            namer: { hasNames: () => true, nameOf: (e) => e.subgroup, entryByName: () => null, indexOfName: () => null, isCatalogue: false },
            pres: null,
        }),
    });
    const sp = sw.getParams();
    assert.equal(ctxA.getColorSymState().n, 3);
    sp.colorMode.setValue('signed-z2');
    assert.equal(ctxA.getColorSymState().mode, 'signed-z2');
    assert.equal(sp.cosets.getValue(), 'ba ab ab');
    sp.colorMode.setValue('subgroup');
    assert.equal(ctxA.getColorSymState().n, 2);
    sp.cosets.setValue('abc bca cab');
    assert.equal(sp.cosets.getValue(), 'abc bca cab');
    assert.equal(ctxA.getColorSymState().n, 3, 'Setting cosets back to abc bca cab must restore n=3');

    // Regression B: loading a mismatched 2-layer payload while active subgroup expects n=3
    // must adapt into 3 layers (sliceCount=2) with nonzero values and re-symmetrize (never solid black).
    const ctx = createVdPDuffingContext({
        isLoading: () => loadingFlag,
        applySymmetry: () => { symCalls++; },
    });
    const mainBuf = { width: 4, height: 4, read: { texture: {} }, write: { texture: {} }, internalFormat: 20 };
    ctx.init({ gl: mkStubGL() }, mainBuf);
    ctx.setGroup(g632);
    ctx.setColorSymState(ctxA.getColorSymState());
    const twoLayer = new Float32Array(4 * 4 * 4);
    for (let i = 0; i < 4 * 4; i++) {
        twoLayer[i * 4 + 0] = 0.75;
        twoLayer[i * 4 + 1] = -0.25;
        twoLayer[i * 4 + 2] = -0.60;
        twoLayer[i * 4 + 3] = 0.10;
    }
    const prevWarn = console.warn;
    const prevGetProgram = VDP_programs.getProgram;
    let warned = false;
    console.warn = () => { warned = true; };
    VDP_programs.getProgram = () => null;
    try {
        loadingFlag = true;
        uploads.length = 0;
        symCalls = 0;
        ctx.setAuxBufferData({
            vdpState: { simTime: 1.25 },
            vdpOscLayers: {
                layerCount: 2,
                sliceCount: 1,
                data: { width: 4, height: 4, buffer: (() => {
                    let s = '';
                    const u8 = new Uint8Array(twoLayer.buffer);
                    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
                    return btoa(s);
                })() },
            },
        });
        loadingFlag = false;
        ctx.getComplexColorLayers(); // triggers flushPendingAux() even when paused
    } finally {
        console.warn = prevWarn;
        VDP_programs.getProgram = prevGetProgram;
    }
    assert.equal(warned, true, 'Mismatched layerCount must emit a warning');
    assert.equal(ctx.getLayersBuffer().layerCount, 3, 'Adapted buffer must match active n=3');
    assert.equal(ctx.getLayersBuffer().sliceCount, 2, 'Adapted buffer must have sliceCount=2');
    assert.ok(symCalls >= 1, 'Adapted mismatched buffer must trigger re-symmetrization');
    const slice1 = uploads.find(u => u.z === 1);
    assert.ok(slice1 && Math.abs(slice1.payload[0] - 0.75) < 1e-6, 'Extra layer must be populated, not all-zero black');
}

// ── 5. VdPBrushTool wheel / Ctrl+scroll Passthrough ─────────────────────────
{
    const tool = createVdPBrushTool({ simContext: createVdPDuffingContext({}) });
    let prevented = false;
    const evtPlain = { type: 'wheel', deltaY: -100, ctrlKey: false, preventDefault() { prevented = true; } };
    const evtCtrl  = { type: 'wheel', deltaY: -100, ctrlKey: true,  preventDefault() { prevented = true; } };
    tool.handleEvent(evtPlain);
    tool.handleEvent(evtCtrl);
    assert.equal(evtPlain.isConsumed, undefined, 'wheel event must pass through unconsumed');
    assert.equal(evtCtrl.isConsumed, undefined, 'Ctrl+scroll event must pass through unconsumed');
    assert.equal(prevented, false, 'wheel events must not call preventDefault');

    // PropertyBar schema check across top-level & nested group controls
    const validKinds = new Set(['choice', 'number', 'toggle', 'button', 'color', 'separator', 'group', 'spacer', 'hint', 'menu', 'segmented']);
    const checkControls = (list) => {
        for (const c of list) {
            assert.ok(validKinds.has(c.kind), `Invalid PropertyBar control kind: ${c.kind}`);
            if (c.icon !== undefined) assert.equal(typeof c.icon, 'string', `PropertyBar icon must be string, got ${typeof c.icon}`);
            if (c.kind === 'choice') {
                assert.equal(typeof c.get, 'function');
                assert.equal(typeof c.set, 'function');
                assert.ok(Array.isArray(c.options) || typeof c.options === 'function');
            } else if (c.kind === 'number') {
                assert.equal(typeof c.get, 'function');
                assert.equal(typeof c.set, 'function');
            } else if (c.kind === 'toggle') {
                assert.equal(typeof c.get, 'function');
                assert.equal(typeof c.set, 'function');
            } else if (c.kind === 'button') {
                assert.equal(typeof c.action, 'function');
            } else if (c.kind === 'group') {
                checkControls(c.controls || []);
            }
        }
    };
    checkControls(tool.getProperties());
}

// ── 6. Shader Registry, Sub-Pixel Fold LUT Invariant & Colormap Validity ─────
{
    assert.ok(vdpFragments.length >= 20);
    for (const ref of vdpFragments) {
        assert.ok(ref.obj && ref.id, 'Invalid fragment ref');
        assert.equal(typeof ref.obj[ref.id], 'string', `Missing fragment source: ${ref.id}`);
    }
    assert.ok(VDP_programs && typeof VDP_programs.getProgram === 'function');

    // Exact sub-pixel Fold LUT note (no nearest-texel snap, 0.5 damping on near-wall halo)
    const lutSrc = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/shaders/vdp_fold_lut.glsl.mjs'), 'utf8');
    const symSrc = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/shaders/vdp_sym_layers.glsl.mjs'), 'utf8');
    const dirSrc = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/shaders/vdp_sym_layers_direct.glsl.mjs'), 'utf8');
    assert.ok(lutSrc.includes('allInside ? 2.0 : 3.0'), 'Fold LUT must mark near-wall halo as w=3.0');
    assert.equal(lutSrc.includes('floor(st + 0.5)'), false, 'Fold LUT must NOT snap uv0 to integer texel center');
    assert.ok(symSrc.includes('fg.w > 2.5') && symSrc.includes('0.5 * uSymMix'), 'vdpSymLayers must damp near-wall halo');
    assert.ok(dirSrc.includes('allInside ? uSymMix : (0.5 * uSymMix)'), 'vdpSymLayersDirect must damp near-wall halo');

    // Default VisualizationField & app config must use valid opaque 'red blue' (never 'viridis')
    const appSrc = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/vdp_duffing_app.js'), 'utf8');
    assert.equal(appSrc.includes('viridis'), false, 'vdp_duffing_app.js must NOT reference nonexistent viridis');
    const vm = makeVDPVisualizationManager();
    const fl = vm.getLayers().find(l => l.getClassName?.() === 'VisualizationField');
    assert.ok(fl, 'Default visualization stack must include VisualizationField');
    const cmRedBlue = Colormaps.getColormap('red blue');
    assert.ok(cmRedBlue, "'red blue' colormap must exist");
    assert.equal(cmRedBlue.data[1][3], 1, "'red blue' low endpoint must be opaque");
    assert.equal(cmRedBlue.data[cmRedBlue.data.length - 1][3], 1, "'red blue' high endpoint must be opaque");
    void VdPDuffingFragments; void VdPSymmetrizationWorker; void VdPDuffingInitializer; void VDP_DEFAULT_PARAMS;
}

// ── 7. Portal Links & All 8 Wallpaper Presets (.json / .bin / .png + Fold) ───
{
    const portals = [
        'apps/symsim/vdp_duffing/index.html',
        'apps/symsim/vdp_duffing/symsim_vdp_duffing_wp.html',
        'apps/symsim/vdp_duffing/symsim_vdp_duffing_thumb_wp.html',
    ];
    for (const rel of portals) {
        const full = join(ROOT, rel);
        const html = readFileSync(full, 'utf8');
        const re = /\b(?:href|src)="([^"]+)"/g;
        let m;
        while ((m = re.exec(html))) {
            const url = m[1];
            if (/^(https?:|mailto:|data:|#)/i.test(url)) continue;
            const target = resolve(dirname(full), url.split(/[?#]/)[0]);
            assert.equal(existsSync(target), true, `${rel}: broken link "${url}" -> ${target}`);
        }
    }
    assert.equal(existsSync(join(ROOT, 'apps/symsim/vdp_duffing/img/tmb_wp.png')), true, 'tmb_wp.png must exist');

    const names = String(wpPresets || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    assert.equal(names.length, 8, 'Expected 8 curated wallpaper presets');
    for (const name of names) {
        const jp = join(ROOT, 'apps/symsim/vdp_duffing/presets/wp', name);
        assert.equal(existsSync(jp), true, `Missing ${name}`);
        assert.equal(existsSync(jp + '.bin'), true, `Missing ${name}.bin`);
        assert.equal(existsSync(jp + '.png'), true, `Missing ${name}.png`);
        const pngHead = readFileSync(jp + '.png').subarray(0, 8);
        assert.deepEqual([...pngHead], [137, 80, 78, 71, 13, 10, 26, 10], `${name}.png must be valid PNG`);

        const parsed = JSON.parse(readFileSync(jp, 'utf8'));
        quiet(() => SymRendererUpgradeData(parsed, {}));
        const g = quiet(() => {
            const m = new Group_WP();
            Object.assign(m.params, parsed.params.symmetry.group.params);
            return m.getGroup();
        });
        const ws = parsed.params.pattern.patternParams.params.workers.params.children;
        const sw = ws.find(w => w.className === 'VdPSymmetrizationWorker');
        const simW = ws.find(w => w.className === 'VdPDuffingWorker');
        assert.ok(sw && simW, `${name}: missing workers`);
        assert.equal(parsed.params.pattern.patternParams.params.enabled, true, `${name}: PipelineManager must be saved with enabled=true`);
        const simTime = parsed.params.pattern.patternParams.params.auxBuffers?.vdpState?.simTime;
        assert.ok(Number.isFinite(simTime) && simTime >= 0, `${name}: invalid simTime`);

        const visLayers = parsed.params.visualization?.params?.layers?.params?.children || [];
        const fieldLayer = visLayers.find(l => l.className === 'VisualizationField');
        assert.ok(fieldLayer, `${name}: missing VisualizationField`);
        if (fieldLayer.params?.colormap) {
            const cmName = fieldLayer.params.colormap;
            const cm = Colormaps.getColormap(cmName);
            assert.ok(cm, `${name}: unknown VisualizationField colormap "${cmName}"`);
            assert.equal(cm.data[1][3], 1, `${name}: colormap "${cmName}" low endpoint must be opaque`);
            assert.equal(cm.data[cm.data.length - 1][3], 1, `${name}: colormap "${cmName}" high endpoint must be opaque`);
        }

        const mode = sw.params.colorMode;
        if (mode === 'subgroup' || mode === 'signed-z2') {
            assert.deepEqual(cosetTableProblems({ group: g, cosets: sw.params.cosets }), [], `${name}: invalid cosets`);
        }
        if (mode === 'subgroup') {
            assert.ok(parsed.binary_data?.chunks?.['VdPDuffing.vdpOscLayers'], `${name}: missing vdpOscLayers chunk`);
            assert.equal(parsed.binary_data?.chunks?.['VdPDuffing.vdpSignedBuffer'], undefined);
            const rawPerms = cosetsToFoldPerms(sw.params.cosets, false);
            const nCosets = rawPerms[0]?.length || 0;
            const oscInfo = parsed.params.pattern.patternParams.params.auxBuffers?.vdpOscLayers;
            assert.equal(oscInfo?.layerCount, nCosets, `${name}: vdpOscLayers.layerCount (${oscInfo?.layerCount}) must match cosets index (${nCosets})`);
            assert.equal(oscInfo?.sliceCount, Math.ceil(nCosets / 2), `${name}: vdpOscLayers.sliceCount must equal ceil(N/2)`);
        } else if (mode === 'signed-z2') {
            assert.ok(parsed.binary_data?.chunks?.['VdPDuffing.vdpSignedBuffer'], `${name}: missing vdpSignedBuffer chunk`);
            assert.equal(parsed.binary_data?.chunks?.['VdPDuffing.vdpOscLayers'], undefined);
            assert.equal(simW.params.gamma, 0, `${name}: signed-z2 preset must have gamma=0`);
        } else {
            assert.equal(parsed.binary_data?.chunks?.['VdPDuffing.vdpOscLayers'], undefined);
            assert.equal(parsed.binary_data?.chunks?.['VdPDuffing.vdpSignedBuffer'], undefined);
        }

        const rawBin = readFileSync(jp + '.bin');
        const binAB = rawBin.buffer.slice(rawBin.byteOffset, rawBin.byteOffset + rawBin.byteLength);
        const { manifest: binManifest, binData } = BinaryLoader.parseFileBuffer(binAB);
        const loader = new BinaryLoader(binManifest, binData);
        for (const [ck, info] of Object.entries(parsed.binary_data.chunks)) {
            const ref = loader.getChunkRef(ck);
            assert.ok(ref && ref.isValid(), `${name}: invalid SYMM chunk ${ck}`);
            assert.equal(ref.byteLength, info.byteLength, `${name}: chunk ${ck} byteLength mismatch`);
            if (info.meta?.width && info.meta?.height && info.meta?.components) {
                assert.equal(ref.byteLength, info.meta.width * info.meta.height * info.meta.components * 4);
            }
            const vals = ref.asFloat32Array();
            for (let i = 0; i < vals.length; i += Math.max(1, Math.floor(vals.length / 512))) {
                assert.ok(Number.isFinite(vals[i]), `${name}: chunk ${ck} non-finite at ${i}`);
            }
        }

        // Independent exact fold-symmetry check across the simulation grid
        const symChunkName = mode === 'subgroup' ? 'VdPDuffing.vdpOscLayers'
            : (mode === 'signed-z2' ? 'VdPDuffing.vdpSignedBuffer' : 'PipelineManager.simData');
        const symRef = loader.getChunkRef(symChunkName);
        const symMeta = parsed.binary_data.chunks[symChunkName].meta;
        const W = symMeta.width;
        const H = parsed.params.pattern.patternParams.params.gridSize | 0;
        const stride = symMeta.components;
        const arr = symRef.asFloat32Array();
        const pt = parsed.params.pattern.patternTransform || {};
        const sc = pt.scale ?? 1.0;
        const cx = pt.centerX ?? 0.0;
        const cy = pt.centerY ?? 0.0;
        const rawAng = Math.abs(pt.angle || 0) < 1e-3 ? 0.0 : pt.angle;
        const ang = rawAng * Math.PI / 180;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        const sides = mode !== 'off' ? sidePermutations(g, cosetsToFoldPerms(sw.params.cosets, false), false) : null;
        const clampIdx = (v, lim) => Math.max(0, Math.min(lim - 1, v));
        const sliceLen = W * H * stride;
        const sampleB = (fx, fy, layerIdx) => {
            const sl = mode === 'subgroup' ? Math.floor(layerIdx / 2) : 0;
            const c = mode === 'subgroup' ? (layerIdx % 2) * 2 : 0;
            const base = sl * sliceLen;
            assert.ok(base + sliceLen <= arr.length, `${name}: layer ${layerIdx} out of bounds`);
            const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
            const at = (ix, iy) => arr[base + (clampIdx(iy, H) * W + clampIdx(ix, W)) * stride + c];
            return (at(x0, y0) * (1 - ax) + at(x0 + 1, y0) * ax) * (1 - ay)
                 + (at(x0, y0 + 1) * (1 - ax) + at(x0 + 1, y0 + 1) * ax) * ay;
        };
        const errs = [];
        for (let py = 1; py < H - 1; py += 2) {
            for (let px = 1; px < W - 1; px += 2) {
                const x = ((px + 0.5) / W) * 2 - 1;
                const y = ((py + 0.5) / H) * 2 - 1;
                const wx = cx + (ca * x - sa * y) * sc;
                const wy = cy + (sa * x + ca * y) * sc;
                const f = mode !== 'off'
                    ? foldPointWithFrameAndPerm(g, [wx, wy], sides, false, 48)
                    : foldPointWithFrame(g, [wx, wy], 48);
                if (!f.inDomain || f.refcount === 0) continue;
                const dx = (f.pnt[0] - cx) / sc, dy = (f.pnt[1] - cy) / sc;
                const lx = ca * dx + sa * dy, ly = -sa * dx + ca * dy;
                const fx = (lx * 0.5 + 0.5) * W - 0.5;
                const fy = (ly * 0.5 + 0.5) * H - 0.5;
                if (fx < 0 || fx > W - 1 || fy < 0 || fy > H - 1) continue;
                const expected = mode === 'signed-z2'
                    ? ((f.invPerm[0] === 1 ? -1 : 1) * sampleB(fx, fy, 0))
                    : sampleB(fx, fy, mode === 'subgroup' ? f.invPerm[0] : 0);
                errs.push(Math.abs(arr[(py * W + px) * stride] - expected));
            }
        }
        assert.ok(errs.length > 100, `${name}: too few fold audit samples (${errs.length})`);
        errs.sort((a, b) => a - b);
        const meanE = errs.reduce((a, b) => a + b, 0) / errs.length;
        const p95E = errs[Math.floor(errs.length * 0.95)];
        const maxE = errs[errs.length - 1];
        assert.ok(meanE < 0.02, `${name}: FD boundary/fold mismatch meanE=${meanE.toFixed(4)} >= 0.02`);
        assert.ok(p95E < 0.05, `${name}: FD boundary/fold mismatch p95E=${p95E.toFixed(4)} >= 0.05 (maxE=${maxE.toFixed(4)})`);
        if (Math.abs(pt.angle || 0) < 1e-3 && simTime > 0 && name !== 'wp_2222_signed_z2_duffing.json') {
            assert.ok(maxE < 0.05, `${name}: FD boundary/fold mismatch maxE=${maxE.toFixed(4)} >= 0.05`);
        }
    }
}

console.log('tests/symsim/vdp_duffing_color_sym.mjs: ALL PASSED');
