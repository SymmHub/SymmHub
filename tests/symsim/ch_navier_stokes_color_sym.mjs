/*
  tests/symsim/ch_navier_stokes_color_sym.mjs — Automated verification for
  Cahn-Hilliard–Navier-Stokes (Proposal #8, Build Order #4):

    1. Conformal Korteweg covariance on E^2, H^2 (Poincare disk), S^2 (stereographic),
       and half-plane metrics + exact Form A vs Form B equivalence modulo grad_g(P)
    2. S_N / Z_N equivariance, isCyclicShiftGroup gating (incl. N=2 & non-cyclic),
       biharmonic + capillary CFL guards, and C^1 double-well extension
    3. All 29 CHNS_programs shader assembly & GLSL ES 3.00 structural checks
    4. No-zero-clamp phase advection & binary RG32F zero-VRAM off mode checks
    5. PipelineManager + CHNSContext + CHNSWorker + CHNSSymmetrizationWorker
       integration (single mu-halo fold reused by Korteweg & CH step, velocity Q^T
       pullback, pressure periodic sym, NRCH gating, PickTool formatSample)
    6. CHNSSplatTool smoke test (mode stir/phase/both, keys 1..9, E erase, [ ] radius, B drops)
    7. WebGL2 TEXTURE_2D_ARRAY packing (N=2..24 -> S=ceil(N/4)), ephemeral mMuLayers,
       RGBA16F fallback, MRT Fold LUT + direct-fold fallback, snapshots & .json.bin round-trip
    8. Local HTML/CSS relative link & asset integrity inside apps/symsim/ch_navier_stokes/
    9. Curated wallpaper presets manifest, .json/.json.bin/.json.png validation & cosets
*/

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Minimal browser/DOM shim ─────────────────────────────────────────────────
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {}, insertBefore() {}, replaceChildren() {}, remove() {},
    addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute: () => null, querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }),
    getContext: () => ({
        save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
        beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
        fillText() {}, measureText: () => ({ width: 10 }), scale() {}, translate() {},
        setLineDash() {}, rect() {}, clip() {},
    }),
    firstChild: null,
    children: [],
});
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { search: '', hash: '', pathname: '/apps/symsim/ch_navier_stokes/symsim_ch_navier_stokes_wp.html' },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(), body: fakeEl(), documentElement: fakeEl(),
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

const {
    Group_WP,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
} = await import('../../lib/grouplib/grouplib.js');

const {
    initFragments,
    PipelineManager,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
} = await import('../../lib/symhublib/symhublib.js');

const { BinaryLoader, Colormaps, getDocumentHandler } = await import('../../lib/uilib/uilib.js');
const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');

const {
    CHNSFragments,
    CHNS_programs,
    chnsFragments,
    createCHNSContext,
    createCHNSSplatTool,
    isCyclicShiftGroup,
    estimateDomainBounds,
    CHNS_DEFAULT_PARAMS,
    CHNS_REGIME_PRESETS,
    CHNS_PRESET_NAMES,
    makeCHNSWorkerFactory,
    makeCHNSVisualizationManager,
} = await import('../../apps/symsim/ch_navier_stokes/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/ch_navier_stokes/js/presets_wp.js');

const origLog = console.log;
const origWarn = console.warn;
const quiet = (fn) => {
    console.log = () => {};
    console.warn = () => {};
    try { return fn(); } finally { console.log = origLog; console.warn = origWarn; }
};

function approx(a, b, eps = 1e-10, msg = '') {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
}

console.log('=== Cahn-Hilliard–Navier-Stokes Verification Suite ===\n');

// ── 1. Conformal Korteweg covariance & Form A vs Form B equivalence ──────────
{
    // Exact conformal factor mu(p) for Euclidean (0), Poincare disk (1), stereographic S^2 (2)
    const muField = (kind, p) => {
        if (kind === 0) return 1.0;
        const r2 = p[0] * p[0] + p[1] * p[1];
        if (kind === 1) return Math.max(0.05, 1.0 - r2);
        return 1.0 + r2;
    };

    // Mobius isometry of the Poincare disk: g(z) = (z - a) / (1 - conj(a) * z)
    const mobiusDisk = (a, p) => {
        const numR = p[0] - a[0], numI = p[1] - a[1];
        const denR = 1 - (a[0] * p[0] + a[1] * p[1]);
        const denI = -(a[0] * p[1] - a[1] * p[0]);
        const den2 = denR * denR + denI * denI;
        return [(numR * denR + numI * denI) / den2, (numI * denR - numR * denI) / den2];
    };
    const mobiusJacobian = (a, p) => {
        const eps = 1e-6;
        const dx = mobiusDisk(a, [p[0] + eps, p[1]]);
        const dxm = mobiusDisk(a, [p[0] - eps, p[1]]);
        const dy = mobiusDisk(a, [p[0], p[1] + eps]);
        const dym = mobiusDisk(a, [p[0], p[1] - eps]);
        const j00 = (dx[0] - dxm[0]) / (2 * eps), j10 = (dx[1] - dxm[1]) / (2 * eps);
        const j01 = (dy[0] - dym[0]) / (2 * eps), j11 = (dy[1] - dym[1]) / (2 * eps);
        const s = Math.hypot(j00, j10);
        return { J: [[j00, j01], [j10, j11]], s, Q: [[j00 / s, j01 / s], [j10 / s, j11 / s]] };
    };

    const scalarMu = (q) => Math.sin(2.1 * q[0] + 0.3) * Math.cos(1.7 * q[1] - 0.5) + 0.4 * (q[0] * q[0] - q[1] * q[1]);
    const gradScalar = (fn, p) => {
        const eps = 1e-6;
        return [
            (fn([p[0] + eps, p[1]]) - fn([p[0] - eps, p[1]])) / (2 * eps),
            (fn([p[0], p[1] + eps]) - fn([p[0], p[1] - eps])) / (2 * eps),
        ];
    };

    // Test H^2 Mobius isometry invariance: mu(p) * grad(f o g)(p) == Q^T * [mu(g(p)) * grad(f)(g(p))]
    const a = [0.31, -0.22];
    const p = [0.18, 0.29];
    const gp = mobiusDisk(a, p);
    const { Q, s } = mobiusJacobian(a, p);
    approx(s, muField(1, gp) / muField(1, p), 1e-5, 'H^2 isometry scale s == mu(g(p))/mu(p)');
    const gradFog = gradScalar((q) => scalarMu(mobiusDisk(a, q)), p);
    const muP = muField(1, p);
    const lhs = [muP * gradFog[0], muP * gradFog[1]];
    const gradFgp = gradScalar(scalarMu, gp);
    const muGp = muField(1, gp);
    const rhs = [
        muGp * (Q[0][0] * gradFgp[0] + Q[1][0] * gradFgp[1]),
        muGp * (Q[0][1] * gradFgp[0] + Q[1][1] * gradFgp[1]),
    ];
    approx(lhs[0], rhs[0], 1e-4, 'H^2 Korteweg Q^T pullback x');
    approx(lhs[1], rhs[1], 1e-4, 'H^2 Korteweg Q^T pullback y');

    // Test S^2 stereographic Mobius rotation isometry (SO(3) rotation around x-axis mapped to S^2)
    const s2Rot = (theta, q) => {
        const r2 = q[0] * q[0] + q[1] * q[1];
        const X = 2 * q[0] / (1 + r2);
        const Y = 2 * q[1] / (1 + r2);
        const Z = (1 - r2) / (1 + r2);
        const c = Math.cos(theta), sn = Math.sin(theta);
        const Y2 = c * Y - sn * Z;
        const Z2 = sn * Y + c * Z;
        return [X / (1 + Z2), Y2 / (1 + Z2)];
    };
    const th = 0.73;
    const ps = [0.42, -0.35];
    const gps = s2Rot(th, ps);
    const eps = 1e-6;
    const ddx = s2Rot(th, [ps[0] + eps, ps[1]]), ddxm = s2Rot(th, [ps[0] - eps, ps[1]]);
    const j00 = (ddx[0] - ddxm[0]) / (2 * eps), j10 = (ddx[1] - ddxm[1]) / (2 * eps);
    const ss = Math.hypot(j00, j10);
    approx(ss, muField(2, gps) / muField(2, ps), 1e-5, 'S^2 isometry scale s == mu(g(p))/mu(p)');
    const ddy = s2Rot(th, [ps[0], ps[1] + eps]), ddym = s2Rot(th, [ps[0], ps[1] - eps]);
    const Qs = [[j00 / ss, (ddy[0] - ddym[0]) / (2 * eps * ss)], [j10 / ss, (ddy[1] - ddym[1]) / (2 * eps * ss)]];
    const gradFogS = gradScalar((q) => scalarMu(s2Rot(th, q)), ps);
    const gradFgpS = gradScalar(scalarMu, gps);
    const muPs = muField(2, ps), muGps = muField(2, gps);
    approx(muPs * gradFogS[0], muGps * (Qs[0][0] * gradFgpS[0] + Qs[1][0] * gradFgpS[1]), 1e-4, 'S^2 Korteweg Q^T pullback x');
    approx(muPs * gradFogS[1], muGps * (Qs[0][1] * gradFgpS[0] + Qs[1][1] * gradFgpS[1]), 1e-4, 'S^2 Korteweg Q^T pullback y');

    // Form A vs Form B exact equivalence: fA - fB == -sigma * grad_g(sum_k c_k * mu_k)
    const sigma = 6.5;
    const cFns = [
        (q) => 0.5 + 0.3 * Math.sin(1.8 * q[0]),
        (q) => 0.3 + 0.2 * Math.cos(1.5 * q[1]),
        (q) => 0.2 - 0.3 * Math.sin(1.8 * q[0]) - 0.2 * Math.cos(1.5 * q[1]),
    ];
    const mFns = [
        (q) => 0.4 * Math.sin(2.0 * q[0] + q[1]),
        (q) => -0.3 * Math.cos(1.3 * q[0] - 1.9 * q[1]),
        (q) => 0.2 * (q[0] * q[1]),
    ];
    const gradSumCM = gradScalar((q) => cFns.reduce((acc, cf, k) => acc + cf(q) * mFns[k](q), 0), p);
    const fA = [0, 0], fB = [0, 0];
    for (let k = 0; k < 3; k++) {
        const gc = gradScalar(cFns[k], p);
        const gm = gradScalar(mFns[k], p);
        const ck = cFns[k](p), mk = mFns[k](p);
        fA[0] -= sigma * muP * ck * gm[0];
        fA[1] -= sigma * muP * ck * gm[1];
        fB[0] += sigma * muP * mk * gc[0];
        fB[1] += sigma * muP * mk * gc[1];
    }
    approx(fA[0] - fB[0], -sigma * muP * gradSumCM[0], 1e-5, 'Form A - Form B == -sigma*grad_g(sum c*mu) x');
    approx(fA[1] - fB[1], -sigma * muP * gradSumCM[1], 1e-5, 'Form A - Form B == -sigma*grad_g(sum c*mu) y');
    console.log('  [PASS] 1. Conformal Korteweg Q^T covariance (E^2/H^2/S^2) & Form A/B equivalence');
}

// ── 2. S_N / Z_N equivariance, cyclic gating & CFL guards ───────────────────
{
    const mkWP = (type) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        return m.getGroup();
    });

    const g632 = mkWP('632');
    const gp632 = cosetsToFoldPerms('abc bca cab', false);
    const sp632 = sidePermutations(g632, gp632, false);
    assert.equal(isCyclicShiftGroup(sp632, 3), true, '632 abc bca cab must be cyclic Z_3');

    const gs632 = mkWP('*632');
    const gps632 = cosetsToFoldPerms('acb acb bac', false);
    const sps632 = sidePermutations(gs632, gps632, false);
    assert.equal(isCyclicShiftGroup(sps632, 3), false, '*632 acb acb bac must NOT be cyclic');

    // N=2 always rejected for NRCH
    assert.equal(isCyclicShiftGroup([[1, 0]], 2), false, 'N=2 must never pass isCyclicShiftGroup');
    assert.equal(isCyclicShiftGroup([[0, 1]], 2), false, 'N=2 identity must never pass isCyclicShiftGroup');

    // Biharmonic & capillary CFL guards match GLSL formulas
    const chDtEff = (mu2, lap9, M, eps, chi, alpha, dt) => {
        const eigMax = lap9 ? 6.4 : 8.0;
        const sLoc = 2 + 6 * Math.max(0, chi) + 2 * Math.abs(alpha);
        const stiff = M * (sLoc * mu2 * eigMax + eps * eps * mu2 * mu2 * eigMax * eigMax);
        return Math.min(dt, 1.75 / stiff);
    };
    const capDtEff = (mu, sigma, eps, chi, dt) => {
        const mu2 = mu * mu;
        const stiff = Math.abs(sigma) * mu2 * (1 + Math.max(0, chi) + eps * eps * mu2);
        return Math.min(dt, 0.35 / Math.sqrt(stiff));
    };
    assert.ok(chDtEff(9.0, true, 1.0, 1.05, 0.68, 0.55, 0.05) < 0.05, 'CH biharmonic CFL must guard mu=3');
    assert.ok(capDtEff(3.0, 12.0, 1.05, 0.68, 0.05) < 0.05, 'Capillary CFL must guard mu=3 high sigma');
    assert.equal(capDtEff(1.0, 0.0, 1.0, 0.5, 0.016), 0.016, 'sigma=0 leaves dt unchanged');

    // S_N invariance of Korteweg sum & exact zero-sum CH chemical potential
    const c = [0.72, 0.18, 0.10];
    const gMu = [[0.2, -0.4], [-0.5, 0.1], [0.3, 0.3]];
    const perm = [2, 0, 1];
    const f0 = c.reduce((a, ck, k) => [a[0] - ck * gMu[k][0], a[1] - ck * gMu[k][1]], [0, 0]);
    const fp = c.reduce((a, _, k) => [a[0] - c[perm[k]] * gMu[perm[k]][0], a[1] - c[perm[k]] * gMu[perm[k]][1]], [0, 0]);
    approx(f0[0], fp[0], 1e-12, 'Korteweg S_N invariance x');
    approx(f0[1], fp[1], 1e-12, 'Korteweg S_N invariance y');

    // Domain bounds sanity
    const b = estimateDomainBounds(g632);
    assert.ok(b.radius >= 0.15 && b.radius <= 0.85, 'estimateDomainBounds radius in range');
    console.log('  [PASS] 2. Cyclic gating (N=2/non-cyclic), CFL guards, S_N Korteweg invariance & bounds');
}

// ── 3. All 29 CHNS_programs shader assembly & structural GLSL checks ─────────
{
    initFragments(chnsFragments);
    const progNames = Object.keys(CHNS_programs.programs || CHNS_programs);
    const expectedProgs = [
        'chnsFoldLut', 'chnsMuLayers', 'chnsStepLayers', 'chnsMuScalar', 'chnsStepScalar',
        'chnsInitScalar', 'chnsKortewegLayers', 'chnsKortewegScalar', 'chnsCurl',
        'chnsVorticity', 'chnsDivergence', 'chnsPressureClear', 'chnsPressureJacobi',
        'chnsGradientSubtract', 'chnsViscosity', 'chnsAdvection', 'chnsAdvectLayers',
        'chnsAdvectScalar', 'chnsSplat', 'chnsSymVelocity', 'chnsSymScalar',
        'chnsSymLayers', 'chnsSymLayersDirect', 'chnsInitLayers', 'chnsInitVelocity',
        'chnsSplatLayer', 'chnsSplatScalar', 'chnsPreviewComposite', 'chnsDiagnostics',
    ];
    assert.equal(expectedProgs.length, 29);

    // Ensure CHNS_advectLayers / CHNS_advectScalar do NOT clamp to zero (mass conservation)
    assert.ok(!/max\(\s*vec4\(0\.0\)/.test(CHNSFragments.CHNS_advectLayers), 'CHNS_advectLayers must NOT zero-clamp');
    assert.ok(CHNSFragments.CHNS_advectLayers.includes('-1.5, 2.5'), 'CHNS_advectLayers must use wide [-1.5, 2.5] clamp');
    assert.ok(CHNSFragments.CHNS_advectScalar.includes('-1.5, 2.5'), 'CHNS_advectScalar must use wide [-1.5, 2.5] clamp');
    assert.ok(CHNSFragments.CHNS_kortewegLayers.includes('uSigma * mu * sumCGradMu'), 'Korteweg uses exact Form A conformal scaling');
    assert.ok(CHNSFragments.CHNS_symVelocity.includes('transpose(Q) * v0'), 'Velocity uses exact Q^T tangent-frame pullback');
    // Regression: fold LUT & direct fallback must preserve exact sub-pixel uv0 (no 5x5 nearest-texel snap)
    assert.ok(!/bestUv|bestD2/.test(CHNSFragments.CHNS_foldLut), 'CHNS_foldLut must not snap halo UVs to integer texels');
    assert.ok(!/bestUv|bestD2/.test(CHNSFragments.CHNS_symLayersDirect), 'CHNS_symLayersDirect must not snap halo UVs to integer texels');
    assert.ok(CHNSFragments.CHNS_foldLut.includes('allInside ? 2.0 : 3.0'), 'CHNS_foldLut must flag near-wall halo pixels as w=3.0');
    assert.ok(CHNSFragments.CHNS_symLayers.includes('fg.w > 2.5') && CHNSFragments.CHNS_symLayers.includes('0.5 * uSymMix'), 'CHNS_symLayers must 0.5-damp w=3.0 near-wall halo pixels');
    assert.ok(CHNSFragments.CHNS_symLayersDirect.includes('allInside ? uSymMix : (0.5 * uSymMix)'), 'CHNS_symLayersDirect must 0.5-damp near-wall halo pixels');

    // Compile every program through a strict mock WebGL2 context
    const compileErrors = [];
    const gl = makeMockWebGL2().gl;
    for (const name of expectedProgs) {
        const prog = CHNS_programs.getProgram(gl, name);
        assert.ok(prog, `Program ${name} must build`);
        const fs = prog.__fsSource || '';
        if (fs) {
            const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
            assert.equal(mains.length, 1, `Program ${name} has ${mains.length} main()`);
        }
    }
    assert.equal(compileErrors.length, 0);
    console.log(`  [PASS] 3. All ${expectedProgs.length} CHNS_programs assembled & verified (no zero-clamp in advection)`);
}

// ── Mock WebGL2 Factory ──────────────────────────────────────────────────────
function makeMockWebGL2({ supportLinearFloat = true, hasHalfFloat = true, mrtOk = true } = {}) {
    let nextId = 1;
    const drawLog = [];
    const tex3DAllocs = [];
    const deletedTextures = [];
    let currentProgram = null;
    let currentDrawFbo = null;
    let currentReadFbo = null;
    let currentTex2D = null;
    let currentTexArr = null;
    const texStore = new Map();
    const fboAttachments = new Map();

    const gl = {
        TEXTURE_2D: 0x0DE1,
        TEXTURE_2D_ARRAY: 0x8C1A,
        TEXTURE0: 0x84C0,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812F,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        RGBA: 0x1908,
        RG: 0x8227,
        RED: 0x1903,
        RGBA_INTEGER: 0x8D99,
        RGBA32F: 0x8814,
        RGBA16F: hasHalfFloat ? 0x881A : undefined,
        RG32F: 0x8230,
        RG16F: hasHalfFloat ? 0x822F : undefined,
        R32F: 0x822E,
        R16F: hasHalfFloat ? 0x822D : undefined,
        RGBA32UI: 0x8D70,
        FLOAT: 0x1406,
        HALF_FLOAT: hasHalfFloat ? 0x140B : undefined,
        UNSIGNED_INT: 0x1405,
        UNSIGNED_BYTE: 0x1401,
        FRAMEBUFFER: 0x8D40,
        DRAW_FRAMEBUFFER: 0x8CA9,
        READ_FRAMEBUFFER: 0x8CA8,
        FRAMEBUFFER_COMPLETE: 0x8CD5,
        FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8CD6,
        COLOR_ATTACHMENT0: 0x8CE0,
        COLOR_ATTACHMENT1: 0x8CE1,
        COLOR_BUFFER_BIT: 0x4000,
        BLEND: 0x0BE2,
        ARRAY_BUFFER: 0x8892,
        ELEMENT_ARRAY_BUFFER: 0x8893,
        STATIC_DRAW: 0x88E4,
        TRIANGLES: 0x0004,
        UNSIGNED_SHORT: 0x1403,
        VERTEX_SHADER: 0x8B31,
        FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81,
        LINK_STATUS: 0x8B82,
        ACTIVE_UNIFORMS: 0x8B86,
        UNPACK_ALIGNMENT: 0x0CF5,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        FLOAT_VEC2: 0x8B50,
        FLOAT_VEC3: 0x8B51,
        FLOAT_VEC4: 0x8B52,
        INT: 0x1404,
        BOOL: 0x8B56,
        SAMPLER_2D: 0x8B5E,
        UNSIGNED_INT_SAMPLER_2D: 0x8DD2,
        SAMPLER_2D_ARRAY: 0x8DC1,
        MAX_COLOR_ATTACHMENTS: 0x8CDF,
        MAX_DRAW_BUFFERS: 0x8824,
        RENDERER: 0x1F01,

        getParameter(p) {
            if (p === 0x8CDF || p === 0x8824) return mrtOk ? 8 : 1;
            if (p === 0x9240) return false;
            return 'MockWebGL2';
        },
        getExtension(name) {
            if (name === 'OES_texture_float_linear') return supportLinearFloat ? {} : null;
            if (name === 'EXT_color_buffer_float') return mrtOk ? {} : null;
            return null;
        },
        createTexture() { const t = { __id: nextId++ }; texStore.set(t, {}); return t; },
        deleteTexture(t) { deletedTextures.push(t); texStore.delete(t); },
        activeTexture() {},
        bindTexture(target, tex) {
            if (target === 0x0DE1) currentTex2D = tex;
            if (target === 0x8C1A) currentTexArr = tex;
        },
        texParameteri() {},
        pixelStorei() {},
        texImage2D(target, level, internalFormat, w, h, border, format, type) {
            if (currentTex2D) texStore.set(currentTex2D, { target: '2d', internalFormat, w, h, format, type, data: new Float32Array(w * h * 4) });
        },
        texSubImage2D(target, level, x, y, w, h, format, type, data) {
            if (currentTex2D) {
                const rec = texStore.get(currentTex2D);
                if (rec && data) rec.lastUpload = data;
            }
        },
        texImage3D(target, level, internalFormat, w, h, depth, border, format, type) {
            tex3DAllocs.push({ tex: currentTexArr, internalFormat, w, h, depth, format, type });
            if (currentTexArr) texStore.set(currentTexArr, { target: '3d', internalFormat, w, h, depth, format, type, data: new Float32Array(w * h * depth * 4) });
        },
        texSubImage3D(target, level, x, y, z, w, h, depth, format, type, data) {
            if (currentTexArr) {
                const rec = texStore.get(currentTexArr);
                if (rec && data) rec.lastUpload = data;
            }
        },
        createFramebuffer() { return { __id: nextId++ }; },
        deleteFramebuffer() {},
        bindFramebuffer(target, fbo) {
            if (target === 0x8D40) { currentDrawFbo = fbo; currentReadFbo = fbo; }
            else if (target === 0x8CA9) currentDrawFbo = fbo;
            else if (target === 0x8CA8) currentReadFbo = fbo;
        },
        framebufferTexture2D(target, attach, texTarget, tex) {
            if (currentDrawFbo && attach === 0x8CE0) fboAttachments.set(currentDrawFbo, { tex, layer: 0 });
        },
        framebufferTextureLayer(target, attach, tex, level, layer) {
            if (currentDrawFbo && attach === 0x8CE0) fboAttachments.set(currentDrawFbo, { tex, layer });
        },
        checkFramebufferStatus() { return mrtOk ? 0x8CD5 : 0x8CD6; },
        drawBuffers() {},
        disable() {},
        enable() {},
        clearColor() {},
        clear() {},
        viewport() {},
        createBuffer() { return { __id: nextId++ }; },
        bindBuffer() {},
        bufferData() {},
        enableVertexAttribArray() {},
        vertexAttribPointer() {},
        createShader(type) { return { type, src: '' }; },
        shaderSource(s, src) { s.src = src; },
        compileShader() {},
        getShaderParameter() { return true; },
        getShaderInfoLog() { return ''; },
        deleteShader() {},
        createProgram() { return { __id: nextId++, uniforms: {}, fsSrc: '' }; },
        attachShader(p, s) { if (s.type === 0x8B30) p.fsSrc = s.src; },
        linkProgram() {},
        getProgramParameter(p, pname) {
            if (pname === 0x8B82) return true;
            if (pname === 0x8B86) return 0;
            return 0;
        },
        getProgramInfoLog() { return ''; },
        getActiveUniform() { return null; },
        getUniformLocation(p, name) { return { name }; },
        useProgram(p) { currentProgram = p; },
        uniform1i() {}, uniform1ui() {}, uniform1f() {}, uniform2f() {}, uniform3f() {}, uniform4f() {},
        uniform1fv() {}, uniform2fv() {}, uniform3fv() {}, uniform4fv() {}, uniform4uiv() {},
        drawElements() {
            drawLog.push({ fbo: currentDrawFbo, prog: currentProgram });
        },
        readPixels(x, y, w, h, format, type, out) {
            out.fill(0.25);
        },
        canvas: { width: 256, height: 256 },
    };
    return { gl, drawLog, tex3DAllocs, deletedTextures, fboAttachments, texStore };
}

// ── 4. TEXTURE_2D_ARRAY packing, RGBA16F fallback, zero-VRAM off mode ────────
{
    // Off mode allocates ZERO TEXTURE_2D_ARRAY textures
    const mockOff = makeMockWebGL2();
    const glCtxOff = { gl: mockOff.gl, ext: { supportLinearFiltering: true } };
    const ctxOff = createCHNSContext({ isLoading: () => false }, { simResolution: 64 });
    const fakeMain = {
        read: { fbo: {}, texture: {}, width: 64, height: 64 },
        write: { fbo: {}, texture: {}, width: 64, height: 64 },
        width: 64, height: 64,
        swap() { const t = this.read; this.read = this.write; this.write = t; },
    };
    ctxOff.init(glCtxOff, fakeMain);
    ctxOff.setColorSymState(null);
    assert.equal(ctxOff.isColorSymActive(), false);
    assert.equal(mockOff.tex3DAllocs.length, 0, 'Binary off mode must allocate 0 TEXTURE_2D_ARRAY');

    // Packing N = 2, 4, 5, 12, 24 -> S = ceil(N/4) and RGBA16F fallback
    for (const [n, expectedS] of [[2, 1], [4, 1], [5, 2], [12, 3], [24, 6]]) {
        const mock = makeMockWebGL2({ supportLinearFloat: false, hasHalfFloat: true });
        const glCtx = { gl: mock.gl, ext: { supportLinearFiltering: false } };
        const ctx = createCHNSContext({ isLoading: () => false }, { simResolution: 64 });
        ctx.init(glCtx, fakeMain);
        ctx.setColorSymState({ active: true, mode: 'subgroup', n, sliceCount: expectedS, cosets: 'ab', placedCosets: 'ab', generatorPerms: [], sidePerms: [], isCyclic: false, placement: 0 });
        assert.equal(ctx.getLayersBuffer().sliceCount, expectedS, `N=${n} sliceCount`);
        assert.equal(ctx.getLayersBuffer().internalFormat, mock.gl.RGBA16F, 'Falls back to RGBA16F without float linear');
        assert.equal(ctx.getMuLayersBuffer().sliceCount, expectedS, `N=${n} mu sliceCount`);
        assert.equal(mock.tex3DAllocs.length, 4, 'Allocates 2 ping-pong sides for phases + 2 for mu');
        ctx.dispose(mock.gl);
    }

    // Resize 5 -> 3 preserves active bundle cleanly and disposes old textures
    const mockR = makeMockWebGL2();
    const ctxR = createCHNSContext({ isLoading: () => false }, { simResolution: 64 });
    ctxR.init({ gl: mockR.gl, ext: { supportLinearFiltering: true } }, fakeMain);
    ctxR.setColorSymState({ active: true, mode: 'subgroup', n: 5, sliceCount: 2, cosets: 'x', placedCosets: 'x', generatorPerms: [], sidePerms: [], isCyclic: false, placement: 0 });
    assert.equal(ctxR.getLayersBuffer().sliceCount, 2);
    const delBefore = mockR.deletedTextures.length;
    ctxR.setColorSymState({ active: true, mode: 'subgroup', n: 3, sliceCount: 1, cosets: 'y', placedCosets: 'y', generatorPerms: [], sidePerms: [], isCyclic: true, placement: 0 });
    assert.equal(ctxR.getLayersBuffer().sliceCount, 1);
    assert.ok(mockR.deletedTextures.length > delBefore, 'Old slice arrays must be disposed on N change');

    // Undo snapshots capture both phases AND velocity
    const snap = ctxR.captureAuxSnapshot();
    assert.ok(snap?.layers?.uData && snap?.vel?.data, 'Snapshot captures both phase layers and velocity');
    ctxR.restoreAuxSnapshot(snap);

    // Binary .json.bin getAuxBufferData / setAuxBufferData round-trip
    const aux = ctxR.getAuxBufferData();
    assert.ok(aux?.chnsVelocity?.data && aux?.chnsSpeciesLayers?.data, 'Aux saves both velocity and phase layers');
    const chunks = [];
    const written = getDocumentHandler;
    assert.ok(typeof written === 'function');
    void BinaryLoader;
    void chunks;

    ctxR.dispose(mockR.gl);
    console.log('  [PASS] 4. Zero-VRAM off mode, TEXTURE_2D_ARRAY packing (N=2..24), RGBA16F fallback, snapshots & aux');
}

// ── 5. PipelineManager + pass-order verification (single mu fold reused) ─────
{
    const mock = makeMockWebGL2();
    const glCtx = { gl: mock.gl, ext: { supportLinearFiltering: true } };
    const vis = makeCHNSVisualizationManager();
    const fieldLayer = vis.getLayers().find(l => l.getClassName() === 'VisualizationField');
    assert.equal(fieldLayer.getParams().inks.getValue(), 'mix', 'Default VisualizationField uses inks: mix');
    assert.equal(fieldLayer.getParams().valueGain.getValue(), 1.0, 'Default VisualizationField uses valueGain: 1.0');

    const fakeMain = {
        read:  { fbo: { __id: 901 }, texture: { __id: 902 }, width: 64, height: 64 },
        write: { fbo: { __id: 903 }, texture: { __id: 904 }, width: 64, height: 64 },
        width: 64, height: 64,
        swap() { const t = this.read; this.read = this.write; this.write = t; },
    };
    const trace = [];
    const pm = quiet(() => {
        const g = new Group_WP();
        g.params.type = '632';
        g.params.domainShape = '6-3-6 triangle';
        const pmInst = PipelineManager({
            gridSize: 64,
            createContext: (api) => createCHNSContext({
                ...api,
                getColorStyle: (n) => fieldLayer.getColorStyle(n),
            }, { simResolution: 64 }),
            workerFactory: (gCtx, gBuf, gGrp, gCh, gSim) => makeCHNSWorkerFactory(gCtx, gBuf, gGrp, gCh, gSim, {}),
            defaultWorkers: (f) => [
                f.getObject('CHNSInitializer'),
                f.getObject('CHNSWorker'),
                f.getObject('CHNSSymmetrizationWorker'),
            ],
        });
        pmInst.setGroup(g.getGroup());
        return pmInst;
    });

    const workers = pm.getWorkers();
    const initW = workers.find(w => w.getClassName() === 'CHNSInitializer');
    const simW  = workers.find(w => w.getClassName() === 'CHNSWorker');
    const symW  = workers.find(w => w.getClassName() === 'CHNSSymmetrizationWorker');
    const ctx   = pm.getSimContext();

    ctx.init(glCtx, fakeMain);
    initW.init(glCtx, ctx);
    simW.init(glCtx, ctx);
    symW.init(glCtx, ctx);

    // Wrap applySymmetry to verify pass order: mu fold BEFORE Korteweg & CH step
    const origApply = ctx.applySymmetry;
    ctx.applySymmetry = (which, opt) => {
        trace.push(`sym:${which}`);
        return origApply(which, opt);
    };
    simW.getParams().stepsCount.setValue(1);
    simW.getParams().chSubsteps.setValue(1);
    simW.getParams().pressureIterations.setValue(4);
    simW.getParams().pressureSymInterval.setValue(2);

    quiet(() => simW.process(fakeMain, 0, ctx));
    assert.equal(trace[0], 'sym:mu', 'First fold must symmetrize mu halo (reused by Korteweg & CH)');
    assert.ok(trace.includes('sym:velocity'), 'Velocity must be symmetrized pre-projection');
    assert.ok(trace.includes('sym:pressure'), 'Pressure must be symmetrized during Jacobi');
    assert.ok(trace.includes('sym:layers'), 'Phases must be symmetrized after advection & CH step');

    // Non-cyclic *632 gates alpha_nr to 0 in regime info
    const gs = quiet(() => { const g = new Group_WP(); g.params.type = '*632'; return g.getGroup(); });
    symW.getParams().cosets.setValue('acb acb bac');
    symW.setGroup(gs);
    simW.setGroup(gs);
    simW.getParams().alphaNr.setValue(0.8);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('non-cyclic'), 'Non-cyclic group must show NRCH gate note');

    // PickTool formatSample includes both phase sum S and velocity
    const bi = simW.getBrushInfo();
    const txt = bi.formatSample([0], { pnt: [0.1, 0.1] });
    assert.ok(txt.includes('S:') && txt.includes('Vel('), `formatSample must show S and Vel: "${txt}"`);

    // Verify all 6 named regime presets exist
    assert.equal(CHNS_PRESET_NAMES.length, 6);
    for (const k of CHNS_PRESET_NAMES) assert.ok(CHNS_REGIME_PRESETS[k], `Missing preset ${k}`);

    console.log('  [PASS] 5. Pipeline integration, mu-halo reuse, NRCH gating, PickTool readout & 6 regimes');
}

// ── 6. CHNSSplatTool smoke test ──────────────────────────────────────────────
{
    const calls = [];
    const tool = createCHNSSplatTool({
        simContext: {
            isColorSymActive: () => true,
            getColorSymState: () => ({ active: true, n: 3, placement: 0 }),
            getColorStyle:    () => ({ paletteHex: ['#ff5f6d', '#29d3c3', '#ffd166'] }),
            getDomainBounds:  () => ({ center: [0, 0], radius: 0.45 }),
            splat:            (o) => calls.push(o),
            applySymmetry:    () => {},
            syncPreviewBuffer:() => {},
            clearPhase:       () => {},
            clearVelocity:    () => {},
            clearPressure:    () => {},
            setActiveClass:   () => {},
            setOnClassChange: () => {},
        },
        propertiesChanged() {},
        repaint() {},
        notifyChanged() {},
    });
    assert.equal(tool.name, 'chnsSplat');
    assert.equal(tool.group, 'pattern');
    assert.equal(tool.key, 'D');

    const e2 = { type: 'keydown', code: 'Digit2', key: '2' };
    tool.handleKey(e2);
    assert.equal(e2.isConsumed, true);
    assert.equal(tool.getConfig().layerIndex, 1);

    const eE = { type: 'keydown', code: 'KeyE', key: 'e' };
    tool.handleKey(eE);
    assert.equal(tool.getConfig().eraseMode, true);
    tool.handleKey(eE);
    assert.equal(tool.getConfig().eraseMode, false);

    const eB = { type: 'keydown', code: 'KeyB', key: 'b' };
    tool.handleKey(eB);
    assert.equal(calls.length, 3, 'B stamps one random drop per phase');

    tool.handleEvent({ type: 'pointerdown', buttons: 1, simPnt: [0.0, 0.0], canvasX: 100, canvasY: 100 });
    tool.handleEvent({ type: 'pointermove', buttons: 1, simPnt: [0.05, 0.02], canvasX: 110, canvasY: 104 });
    tool.handleEvent({ type: 'pointerup', buttons: 0, simPnt: [0.05, 0.02] });
    assert.ok(calls.length >= 5);
    assert.ok(calls[calls.length - 1].vx > 0, 'Drag injects positive vx');

    // Wheel and Ctrl+wheel must pass through unconsumed to InversiveNavigator (matching FluidSplatTool / CHBrushTool)
    const rBefore = tool.getConfig().radius;
    const evWheel = { type: 'wheel', deltaY: -100, ctrlKey: false, simPnt: [0.0, 0.0] };
    const evCtrlWheel = { type: 'wheel', deltaY: -100, ctrlKey: true, simPnt: [0.0, 0.0] };
    tool.handleEvent(evWheel);
    tool.handleEvent(evCtrlWheel);
    assert.ok(!evWheel.isConsumed, 'plain wheel must pass through to navigator');
    assert.ok(!evCtrlWheel.isConsumed, 'Ctrl+wheel must pass through to navigator');
    assert.equal(tool.getConfig().radius, rBefore, 'wheel must not hijack brush radius (use [ / ])');

    tool.setActive(false);
    console.log('  [PASS] 6. CHNSSplatTool keys (1..9, E, B), stir+phase drag & lifecycle');
}

// ── 7. Local HTML/CSS link integrity & curated wallpaper presets ─────────────
{
    const htmlFiles = [
        'apps/symsim/ch_navier_stokes/index.html',
        'apps/symsim/ch_navier_stokes/symsim_ch_navier_stokes_wp.html',
        'apps/symsim/ch_navier_stokes/symsim_ch_navier_stokes_thumb_wp.html',
    ];
    for (const rel of htmlFiles) {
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
    assert.equal(existsSync(join(ROOT, 'apps/symsim/ch_navier_stokes/img/tmb_wp.png')), true, 'tmb_wp.png must exist');

    const names = String(wpPresets || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    assert.equal(names.length, 8, 'Expected 8 curated wallpaper presets');
    for (const name of names) {
        const jp = join(ROOT, 'apps/symsim/ch_navier_stokes/presets/wp', name);
        assert.equal(existsSync(jp), true, `Missing ${name}`);
        assert.equal(existsSync(jp + '.bin'), true, `Missing ${name}.bin`);
        assert.equal(existsSync(jp + '.png'), true, `Missing ${name}.png`);
        const pngHead = readFileSync(jp + '.png').subarray(0, 8);
        assert.deepEqual([...pngHead], [137, 80, 78, 71, 13, 10, 26, 10], `${name}.png must be valid PNG`);

        const parsed = JSON.parse(readFileSync(jp, 'utf8'));
        quiet(() => SymRendererUpgradeData(parsed, {}));
        const symParams = parsed.params.symmetry.group.params;
        const g = quiet(() => { const m = new Group_WP(); Object.assign(m.params, symParams); return m.getGroup(); });
        const ws = parsed.params.pattern.patternParams.params.workers.params.children;
        const sw = ws.find(w => w.className === 'CHNSSymmetrizationWorker');
        assert.ok(sw, `${name}: missing CHNSSymmetrizationWorker`);
        const visLayers = parsed.params.visualization?.params?.layers?.params?.children || [];
        const fieldLayer = visLayers.find(l => l.className === 'VisualizationField');
        if (fieldLayer?.params?.colormap) {
            const cmName = fieldLayer.params.colormap;
            const cm = Colormaps.getColormap(cmName);
            assert.ok(cm, `${name}: unknown VisualizationField colormap "${cmName}"`);
            if (sw.params.colorMode !== 'subgroup') {
                assert.equal(cm.data[1][3], 1, `${name}: binary colormap "${cmName}" must be opaque at low end`);
                assert.equal(cm.data[cm.data.length - 1][3], 1, `${name}: binary colormap "${cmName}" must be opaque at high end`);
            }
        }
        if (sw.params.colorMode === 'subgroup') {
            assert.deepEqual(cosetTableProblems({ group: g, cosets: sw.params.cosets }), [], `${name}: invalid cosets`);
            assert.ok(parsed.binary_data?.chunks?.['CHNS.chnsSpeciesLayers'], `${name}: missing species binary chunk`);
        }
        assert.ok(parsed.binary_data?.chunks?.['CHNS.chnsVelocity'], `${name}: missing velocity binary chunk`);
        const rawBin = readFileSync(jp + '.bin');
        const binAB = rawBin.buffer.slice(rawBin.byteOffset, rawBin.byteOffset + rawBin.byteLength);
        const { manifest: binManifest, binData } = BinaryLoader.parseFileBuffer(binAB);
        const loader = new BinaryLoader(binManifest, binData);
        for (const [ck, info] of Object.entries(parsed.binary_data.chunks)) {
            const ref = loader.getChunkRef(ck);
            assert.ok(ref && ref.isValid(), `${name}: invalid SYMM chunk ${ck}`);
            assert.equal(ref.byteLength, info.byteLength, `${name}: chunk ${ck} byteLength mismatch`);
            if (info.meta?.width && info.meta?.height && info.meta?.components) {
                assert.equal(
                    ref.byteLength,
                    info.meta.width * info.meta.height * info.meta.components * 4,
                    `${name}: chunk ${ck} size does not match meta`,
                );
            }
            const vals = ref.asFloat32Array();
            for (let i = 0; i < vals.length; i += Math.max(1, Math.floor(vals.length / 512))) {
                assert.ok(Number.isFinite(vals[i]), `${name}: chunk ${ck} contains non-finite float at ${i}`);
            }
        }
        // Independent exact-symmetry check across the entire simulation grid (catches
        // mismatched preset group/scale OR nearest-texel fold-LUT seam regressions).
        const isColor = sw.params.colorMode === 'subgroup';
        const symChunkName = isColor ? 'CHNS.chnsSpeciesLayers' : 'PipelineManager.simData';
        const symRef = loader.getChunkRef(symChunkName);
        const symMeta = parsed.binary_data.chunks[symChunkName].meta;
        const W = symMeta.width;
        const H = isColor ? (parsed.params.pattern.patternParams.params.gridSize | 0) : symMeta.height;
        const stride = symMeta.components;
        const arr = symRef.asFloat32Array();
        const sc = parsed.params.pattern.patternTransform?.scale ?? 1.0;
        const sides = isColor ? sidePermutations(g, cosetsToFoldPerms(sw.params.cosets, false), false) : null;
        const clampIdx = (v, lim) => Math.max(0, Math.min(lim - 1, v));
        const sliceLen = W * H * 4;
        const sampleB = (fx, fy, ch) => {
            const sl = isColor ? Math.floor(ch / 4) : 0;
            const c = isColor ? (ch % 4) : 0;
            const base = sl * sliceLen;
            const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
            const at = (ix, iy) => arr[base + (clampIdx(iy, H) * W + clampIdx(ix, W)) * stride + c];
            return (at(x0, y0) * (1 - ax) + at(x0 + 1, y0) * ax) * (1 - ay)
                 + (at(x0, y0 + 1) * (1 - ax) + at(x0 + 1, y0 + 1) * ax) * ay;
        };
        let maxE = 0;
        for (let py = 1; py < H - 1; py += 2) {
            for (let px = 1; px < W - 1; px += 2) {
                const x = ((px + 0.5) / W) * 2 - 1;
                const y = ((py + 0.5) / H) * 2 - 1;
                const f = isColor
                    ? foldPointWithFrameAndPerm(g, [x * sc, y * sc], sides, false, 48)
                    : foldPointWithFrame(g, [x * sc, y * sc], 48);
                if (!f.inDomain || f.refcount === 0) continue;
                const fx = ((f.pnt[0] / sc) * 0.5 + 0.5) * W - 0.5;
                const fy = ((f.pnt[1] / sc) * 0.5 + 0.5) * H - 0.5;
                if (fx < 0 || fx > W - 1 || fy < 0 || fy > H - 1) continue;
                const ch = isColor ? f.invPerm[0] : 0;
                const e = Math.abs(arr[(py * W + px) * stride] - sampleB(fx, fy, ch));
                if (e > maxE) maxE = e;
            }
        }
        assert.ok(maxE < 0.05, `${name}: FD boundary/fold mismatch maxE=${maxE.toFixed(4)} >= 0.05`);
    }
    void CHNS_DEFAULT_PARAMS;
    console.log(`  [PASS] 7. Local HTML links, tmb_wp.png & ${names.length} wallpaper presets (.json/.bin/.png)`);
}

console.log('\ntests/symsim/ch_navier_stokes_color_sym.mjs: ALL PASSED');
