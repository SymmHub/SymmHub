/*
  tests/symsim/swift_hohenberg_color_sym.mjs — Automated verification for
  Swift-Hohenberg & Phase-Field Crystal (Proposal #2, all variants):

    1. isIndex2Group guard, SH_LP_RATIO = 2*cos(pi/12), default *632 cosets & estimateDomainBounds
    2. Exact PDE math: S_4 equivariance, signed Z_2 odd symmetry (b = 0),
       conserved PFC independent mass conservation per color, Lifshitz-Petrich
       dual-ring spectral zeros & curved-metric CFL stability (mu = 3.0), r(p) modes
    3. All 26 SH_programs shader assembly & GLSL ES 3.00 structural checks
    4. FluidColorLayers / complexPhaseTwist descriptors (ensurePerm24) & S_N commutativity
    5. PipelineManager + workers integration (default *632 subgroup, signed-z2 b=0 gating
       & index-2 rejection, all 8 regime presets, OFF zero VRAM, loading/stale-group guards)
    6. SHBrushTool smoke test (subgroup + signed-z2 modes, keys 1..9, E, [ ], seeds, clear)
    7. WebGL2 TEXTURE_2D_ARRAY packing (N=2..24 -> S=ceil(N/4)), ephemeral mAuxLayers,
       RGBA16F fallback, signed-z2 1-buffer .json.bin round-trip, resize 5->3 & disposal
    8. Local HTML/CSS relative link & asset integrity inside apps/symsim/swift_hohenberg/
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
    location: { search: '', hash: '', pathname: '/apps/symsim/swift_hohenberg/symsim_swift_hohenberg_wp.html' },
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
    Group_KLx,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
} = await import('../../lib/grouplib/grouplib.js');

const {
    FLUID_INK_MODES,
    fluidColorLayersUniforms,
    fluidColorCompositeCPU,
    fieldSpecFromFluidLayers,
    fieldSpecFromComplexLayers,
    foldPointWithFrameAndPerm,
    initFragments,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const { BinaryLoader, getDocumentHandler } = await import('../../lib/uilib/uilib.js');

const {
    SH_programs,
    shFragments,
    SwiftHohenbergFragments,
    createSwiftHohenbergContext,
    createSHBrushTool,
    isIndex2Group,
    estimateDomainBounds,
    SH_LP_RATIO,
    SH_DEFAULT_PARAMS,
    SH_REGIME_PRESETS,
    SH_RMOD_MODES,
    makeSHWorkerFactory,
    makeSHVisualizationManager,
} = await import('../../apps/symsim/swift_hohenberg/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/swift_hohenberg/js/presets_wp.js');
const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');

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

console.log('=== Swift-Hohenberg & Phase-Field Crystal Verification Suite ===\n');

// ── 1. Index-2 guard, LP ratio, default *632 cosets & domain bounds ─────────
{
    approx(SH_LP_RATIO, 2 * Math.cos(Math.PI / 12), 1e-14, 'SH_LP_RATIO must equal 2 cos(pi/12)');
    assert.equal(isIndex2Group([[0, 1], [1, 0]], 2), true);
    assert.equal(isIndex2Group([[1, 0], [1, 0]], 2), true);
    assert.equal(isIndex2Group([[0, 1, 2], [1, 2, 0]], 3), false, 'index 3 must be rejected by isIndex2Group');
    assert.equal(isIndex2Group([], 2), false);

    const mkWP = (type, extra = {}) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        Object.assign(m.params, extra);
        return m.getGroup();
    });
    const gs632 = mkWP('*632', SH_DEFAULT_PARAMS.symmetry.group.params);
    assert.deepEqual(cosetTableProblems({ group: gs632, cosets: 'acb acb bac' }), [], 'default *632 cosets must be valid');
    const g2222 = mkWP('2222');
    assert.equal(isIndex2Group(sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false), 2), true);

    const bWP = estimateDomainBounds(gs632);
    assert.ok(Number.isFinite(bWP.center[0]) && Number.isFinite(bWP.center[1]) && bWP.radius > 0.1);
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const bUHP = estimateDomainBounds(gKLx);
    assert.ok(bUHP.center[1] > 0.05, `UHP centroid must lie in y > 0, got y=${bUHP.center[1]}`);

    console.log('  PASS  1. isIndex2Group, SH_LP_RATIO = 2cos(pi/12), default *632 cosets & estimateDomainBounds');
}

// ── 2. Exact PDE math: S_4, signed Z_2 oddness, PFC conservation, LP & CFL ──
{
    const evalRhs = (u, opU, r, b, kappa) => {
        const Q = u.reduce((s, v) => s + v * v, 0);
        return u.map((uk, k) => r * uk - opU[k] + b * uk * uk - uk * uk * uk - kappa * uk * (Q - uk * uk));
    };

    // Exact S_4 equivariance (including nonzero b and kappa!)
    const u4 = [0.62, -0.35, 0.18, -0.09];
    const op4 = [0.11, -0.07, 0.04, -0.02];
    const sigma = [2, 0, 3, 1];
    const base4 = evalRhs(u4, op4, 0.30, 0.55, 1.45);
    const perm4 = evalRhs(sigma.map(i => u4[i]), sigma.map(i => op4[i]), 0.30, 0.55, 1.45);
    for (let k = 0; k < 4; k++) approx(perm4[k], base4[sigma[k]], 1e-12, `S_4 equivariance k=${k}`);

    // Exact signed Z_2 oddness when b = 0, and broken when b != 0
    approx(evalRhs([-0.47], [-0.12], 0.30, 0.0, 0.0)[0], -evalRhs([0.47], [0.12], 0.30, 0.0, 0.0)[0], 1e-12, 'Z_2 odd symmetry b=0');
    assert.ok(Math.abs(evalRhs([-0.47], [-0.12], 0.30, 0.5, 0.0)[0] + evalRhs([0.47], [0.12], 0.30, 0.5, 0.0)[0]) > 0.1, 'b != 0 must break Z_2 oddness');

    // Lifshitz-Petrich dual-scale operator symbol: zeros at k1 and k2 = 2*cos(pi/12)*k1
    const k1 = 0.85, k2 = k1 * SH_LP_RATIO;
    const lpSym = (k) => Math.pow(k1 * k1 - k * k, 2) * Math.pow(k2 * k2 - k * k, 2);
    approx(lpSym(k1), 0.0, 1e-12, 'LP symbol zero at k1');
    approx(lpSym(k2), 0.0, 1e-12, 'LP symbol zero at k2');
    const midK = Math.sqrt(0.5 * (k1 * k1 + k2 * k2));
    assert.ok(lpSym(midK) > 0.5, `LP barrier between rings must strongly damp mid-band (got ${lpSym(midK)})`);
    assert.ok(lpSym(Math.sqrt(6.4)) > 100, 'LP Nyquist mode must be strongly damped');

    // 2D 9-pt Mehrstellen simulation: PFC independent mass conservation & curved CFL (mu=3)
    const runPFC2D = (N, k0, r, b, kappa, dt, steps, muVal = 1.0, useLP = false, W = 20) => {
        const H = W, len = W * H;
        const u = Array.from({ length: N }, () => new Float32Array(len));
        const w = Array.from({ length: N }, () => new Float32Array(len));
        const w2 = Array.from({ length: N }, () => new Float32Array(len));
        const mu = Array.from({ length: N }, () => new Float32Array(len));
        const un = Array.from({ length: N }, () => new Float32Array(len));
        let rng = 9876543 >>> 0;
        const rand = () => { rng = (1664525 * rng + 1013904223) >>> 0; return rng / 4294967296; };
        for (let k = 0; k < N; k++) {
            for (let i = 0; i < len; i++) u[k][i] = 0.05 * (k + 1) + 0.25 * (rand() - 0.5);
        }
        const initMass = u.map(a => a.reduce((p, v) => p + v, 0) / len);
        const lap9 = (arr, x, y) => {
            const l = (x - 1 + W) % W, rr = (x + 1) % W, up = (y - 1 + H) % H, dn = (y + 1) % H;
            return 0.8 * (arr[y * W + l] + arr[y * W + rr] + arr[up * W + x] + arr[dn * W + x])
                 + 0.2 * (arr[up * W + l] + arr[up * W + rr] + arr[dn * W + l] + arr[dn * W + rr])
                 - 4.0 * arr[y * W + x];
        };
        const mu2 = muVal * muVal;
        const eig = 6.4;
        const k1Sq = k0 * k0, k2Sq = k1Sq * SH_LP_RATIO * SH_LP_RATIO;
        const l1 = Math.max(k1Sq, eig * mu2 - k1Sq);
        const l2 = Math.max(k2Sq, eig * mu2 - k2Sq);
        const opMax = useLP ? (l1 * l1 * l2 * l2) : (l1 * l1);
        const stiff = (opMax + Math.abs(r) + 2 + 2 * Math.abs(b) + 2 * kappa) * (eig * mu2);
        const dtEff = Math.min(dt, 1.75 / stiff);
        for (let st = 0; st < steps; st++) {
            for (let k = 0; k < N; k++) {
                for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                    const i = y * W + x;
                    w[k][i] = k1Sq * u[k][i] + mu2 * lap9(u[k], x, y);
                }
                if (useLP) {
                    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                        const i = y * W + x;
                        w2[k][i] = k2Sq * w[k][i] + mu2 * lap9(w[k], x, y);
                    }
                    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                        const i = y * W + x;
                        w[k][i] = k1Sq * w2[k][i] + mu2 * lap9(w2[k], x, y);
                    }
                }
            }
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                const i = y * W + x;
                let Q = 0;
                for (let k = 0; k < N; k++) Q += u[k][i] * u[k][i];
                for (let k = 0; k < N; k++) {
                    const uk = u[k][i];
                    const opU = (useLP ? k2Sq : k1Sq) * w[k][i] + mu2 * lap9(w[k], x, y);
                    mu[k][i] = -r * uk + opU - b * uk * uk + uk * uk * uk + kappa * uk * Math.max(0, Q - uk * uk);
                }
            }
            for (let k = 0; k < N; k++) {
                for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                    const i = y * W + x;
                    un[k][i] = Math.max(-4, Math.min(4, u[k][i] + dtEff * mu2 * lap9(mu[k], x, y)));
                }
                u[k].set(un[k]);
            }
        }
        const endMass = u.map(a => a.reduce((p, v) => p + v, 0) / len);
        const maxDrift = Math.max(...endMass.map((m, k) => Math.abs(m - initMass[k])));
        const finite = u.every(arr => arr.every(Number.isFinite));
        return { finite, maxDrift };
    };

    const rPFC = runPFC2D(3, 0.72, 0.32, 0.0, 1.4, 0.007, 120, 1.0, false);
    assert.equal(rPFC.finite, true);
    assert.ok(rPFC.maxDrift < 1e-5, `PFC mass drift must stay ~0 per color, got ${rPFC.maxDrift}`);

    const rCurvedLP = runPFC2D(2, 0.85, 0.25, 0.2, 1.2, 0.02, 60, 3.0, true);
    assert.equal(rCurvedLP.finite, true, 'Curved metric mu=3.0 + LP + PFC must remain finite via CFL guard');
    assert.ok(rCurvedLP.maxDrift < 1e-5, `Curved LP+PFC mass drift must stay ~0, got ${rCurvedLP.maxDrift}`);

    // r(p) modulation modes sanity
    assert.deepEqual(SH_RMOD_MODES, ['off', 'center bump', 'center dip', 'ring', 'metric']);

    console.log('  PASS  2. S_4 equivariance, signed Z_2 oddness, LP dual-ring zeros, PFC conservation & curved CFL');
}

// ── 3. All 26 SH_programs shader assembly & structural checks ────────────────
{
    initFragments(shFragments);
    let nextId = 1;
    const mockGL = {
        VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82, ACTIVE_UNIFORMS: 0x8B86,
        FLOAT: 0x1406, INT: 0x1404, BOOL: 0x8B56,
        FLOAT_VEC2: 0x8B50, FLOAT_VEC3: 0x8B51, FLOAT_VEC4: 0x8B52,
        SAMPLER_2D: 0x8B5E, SAMPLER_2D_ARRAY: 0x8DC1,
        INT_SAMPLER_2D: 0x8DCA, UNSIGNED_INT_SAMPLER_2D: 0x8DD2,
        createShader: (type) => ({ id: nextId++, type, source: '' }),
        shaderSource: (sh, src) => { sh.source = src; },
        compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => '',
        createProgram: () => ({ id: nextId++, shaders: [], uniforms: [] }),
        attachShader: (p, sh) => { p.shaders.push(sh); },
        linkProgram: (p) => { p.uniforms = []; },
        getProgramParameter: (p, k) => (k === 0x8B82 ? true : 0),
        getProgramInfoLog: () => '', getActiveUniform: () => null,
        getUniformLocation: (p, n) => ({ p, n }), useProgram() {},
    };

    const names = [
        'symSampler',
        'shFoldLut',
        'shOpScalar',
        'shStepScalar',
        'shPfcMuScalar',
        'shPfcStepScalar',
        'shInitScalar',
        'shOpLayers',
        'shStepLayers',
        'shPfcMuLayers',
        'shPfcStepLayers',
        'shSymLayers',
        'shSymLayersDirect',
        'shOpSignedZ2',
        'shStepSignedZ2',
        'shPfcMuSignedZ2',
        'shPfcStepSignedZ2',
        'shSymSignedZ2',
        'shSymSignedZ2Direct',
        'shSplatSignedZ2',
        'shPreviewSignedZ2',
        'shInitLayers',
        'shSplatLayer',
        'shSplatScalar',
        'shPreviewComposite',
        'shDiagnostics',
    ];
    for (const name of names) {
        const prog = SH_programs.getProgram(mockGL, name);
        assert.ok(prog && prog.program, `SH_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mockGL.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must contain exactly one main(), got ${mains.length}`);

        if (name === 'shFoldLut') {
            assert.ok(fs.includes('outGeom') && fs.includes('outPerm'));
            assert.ok(fs.includes('#define NO_PLAIN_FOLD 1') && fs.includes('#define USE_GLOBAL_UPERM 1'));
        }
        if (name === 'shSymLayers' || name === 'shSymSignedZ2') {
            assert.ok(fs.includes('#define USE_FOLD_GBUFFER 1'));
        }
        if (name === 'shSymLayersDirect' || name === 'shSymSignedZ2Direct') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1') && fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'shStepLayers') {
            assert.ok(fs.includes('uKappa') && fs.includes('shEvalRMod') && fs.includes('shEvalDtEff'));
        }
        if (name === 'shPfcStepLayers' || name === 'shPfcStepScalar' || name === 'shPfcStepSignedZ2') {
            assert.ok(fs.includes('lapMu') && !fs.includes('meanLapMu'), `${name} must conserve each component independently`);
        }
        if (name === 'shStepSignedZ2' || name === 'shPfcMuSignedZ2') {
            assert.ok(!fs.includes('uB'), `${name} must not expose quadratic uB term`);
        }
    }
    // Regression: fold LUT & direct fallback must preserve exact sub-pixel uv0 (no 5x5 nearest-texel snap)
    assert.ok(!/bestUv|bestD2/.test(SwiftHohenbergFragments.SH_foldLut), 'SH_foldLut must not snap halo UVs to integer texels');
    assert.ok(!/bestUv|bestD2/.test(SwiftHohenbergFragments.SH_symLayersDirect), 'SH_symLayersDirect must not snap halo UVs to integer texels');
    assert.ok(!/bestUv|bestD2/.test(SwiftHohenbergFragments.SH_symSignedZ2Direct), 'SH_symSignedZ2Direct must not snap halo UVs to integer texels');
    assert.ok(SwiftHohenbergFragments.SH_foldLut.includes('allInside ? 2.0 : 3.0'), 'SH_foldLut must flag near-wall halo pixels as w=3.0');
    assert.ok(SwiftHohenbergFragments.SH_symLayers.includes('fg.w > 2.5') && SwiftHohenbergFragments.SH_symLayers.includes('0.5 * uSymMix'), 'SH_symLayers must 0.5-damp w=3.0 near-wall halo pixels');
    assert.ok(SwiftHohenbergFragments.SH_symLayersDirect.includes('allInside ? uSymMix : (0.5 * uSymMix)'), 'SH_symLayersDirect must 0.5-damp near-wall halo pixels');
    assert.ok(SwiftHohenbergFragments.SH_symSignedZ2.includes('fg.w > 2.5') && SwiftHohenbergFragments.SH_symSignedZ2.includes('0.5 * uSymMix'), 'SH_symSignedZ2 must 0.5-damp w=3.0 near-wall halo pixels');
    assert.ok(SwiftHohenbergFragments.SH_symSignedZ2Direct.includes('allInside ? uSymMix : (0.5 * uSymMix)'), 'SH_symSignedZ2Direct must 0.5-damp near-wall halo pixels');

    console.log(`  PASS  3. All ${names.length} SH_programs compile cleanly with exact defines & single main()`);
}

// ── 4. FluidColorLayers / complexPhaseTwist descriptors & S_N commutativity ──
{
    assert.equal(fluidColorLayersUniforms({ texture: 'tex', n: 3, valueGain: 1.4 }).uSliceCount, 1);
    assert.equal(fluidColorLayersUniforms({ texture: 'tex', n: 6, valueGain: 1.4 }).uSliceCount, 2);

    const spec = fieldSpecFromFluidLayers({ texture: 'tex', n: 3, inks: 'mix', valueGain: 1.4 }, 'u_layers');
    assert.equal(spec.packing, 'array_4scalar');
    assert.equal(spec.needsPerm24, true, 'subgroup mode must route through FoldBuffer.ensurePerm24');

    const z2Spec = fieldSpecFromComplexLayers({ mode: 'phase-twist', texture: 'tex', n: 2, channelOffset: 0, allowDihedral: false }, 'sh_signed_z2');
    assert.equal(z2Spec.packing, 'tex2d');
    assert.equal(z2Spec.needsPerm24, true, 'signed-z2 mode must route through FoldBuffer.ensurePerm24');
    assert.equal(z2Spec.groupAction.type, 'phase_twist');
    assert.deepEqual(z2Spec.channels, [0, 1], 'signed-z2 reads .r=u, .g=0');

    const V = [0.75, 0.12, 0.08, 0.41];
    const perm = [2, 0, 3, 1];
    const sigma = [3, 1, 0, 2];
    const palette = [
        [1.0, 0.37, 0.43],
        [0.16, 0.83, 0.76],
        [1.0, 0.82, 0.40],
        [0.45, 0.65, 1.0],
    ];
    for (const inks of FLUID_INK_MODES) {
        const opt = { inks, colors: palette, valueGain: 1.4, paper: [0.04, 0.06, 0.09, 1.0] };
        const a = fluidColorCompositeCPU(V, perm, opt);
        const b = fluidColorCompositeCPU(sigma.map(i => V[i]), sigma.map(i => perm[i]), opt);
        for (let ch = 0; ch < 4; ch++) approx(a[ch], b[ch], 1e-12, `commutativity ${inks} ch=${ch}`);
    }

    console.log('  PASS  4. FluidColorLayers / complexPhaseTwist descriptors (ensurePerm24) & S_N commutativity');
}

// ── 5. PipelineManager + Workers Integration & Zero-Overhead OFF Path ────────
{
    const pm = PipelineManager({
        gridSize: 128,
        createContext: (api) => createSwiftHohenbergContext(api),
        workerFactory: makeSHWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('SwiftHohenbergInitializer'),
            f.getObject('SwiftHohenbergWorker'),
            f.getObject('SHSymmetrizationWorker'),
        ],
    });
    const ctx = pm.getSimContext();
    const gs632 = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, SH_DEFAULT_PARAMS.symmetry.group.params);
        return m.getGroup();
    });
    pm.setGroup(gs632);

    const [initW, simW, symW] = pm.getWorkers();
    assert.equal(initW.getClassName(), 'SwiftHohenbergInitializer');
    assert.equal(simW.getClassName(), 'SwiftHohenbergWorker');
    assert.equal(symW.getClassName(), 'SHSymmetrizationWorker');

    // Default startup: *632 index-3 subgroup S_3
    assert.equal(ctx.isColorSymActive(), true);
    assert.equal(ctx.isSignedZ2Active(), false);
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(pm.usesFluidColorLayers(), true);
    assert.equal(pm.usesComplexColorLayers(), false);

    // signed-z2 rejects index-3 cosets cleanly
    symW.getParams().colorMode.setValue('signed-z2');
    assert.equal(ctx.isSignedZ2Active(), false);
    assert.ok(symW.getParams().colorStatus.getValue().includes('index 2'), 'signed-z2 must reject index != 2');

    // signed-z2 accepts 2222 index-2 and gates b != 0
    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    pm.setGroup(g2222);
    symW.getParams().cosets.setValue('ba ba ba ba');
    assert.equal(ctx.isSignedZ2Active(), true);
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 2);
    assert.equal(ctx.getLayersBuffer(), null, 'signed-z2 must not allocate TEXTURE_2D_ARRAY');
    assert.equal(ctx.getAuxLayersBuffer(), null, 'signed-z2 must not allocate mAuxLayers');
    assert.equal(pm.usesComplexColorLayers(), true);
    simW.getParams().b.setValue(0.65);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('b gated to 0'), 'signed-z2 must gate b to 0');

    // All 8 regime presets switch cleanly
    for (const [label, vals] of Object.entries(SH_REGIME_PRESETS)) {
        simW.getParams().preset.setValue(label);
        assert.equal(simW.getParams().r.getValue(), vals.r);
        assert.equal(simW.getParams().k0.getValue(), vals.k0);
        assert.equal(simW.getParams().b.getValue(), vals.b);
        assert.equal(simW.getParams().conservedPFC.getValue(), vals.conservedPFC);
        assert.equal(simW.getParams().lifshitzPetrich.getValue(), vals.lifshitzPetrich);
    }

    // Off disables cleanly with zero extra buffers
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isAnyColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 1);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getAuxLayersBuffer(), null);
    assert.equal(ctx.getSignedBuffer(), null);
    assert.equal(ctx.getDiagnosticsBuffer(), null);
    assert.equal(ctx.getFluidColorLayers(), null);
    assert.equal(ctx.getComplexColorLayers(), null);
    assert.equal(pm.usesFluidColorLayers(), false);
    assert.equal(pm.usesComplexColorLayers(), false);

    // Visualization stack defaults to VisualizationField
    const vm = makeSHVisualizationManager();
    const field = vm.getLayer('field');
    assert.ok(field && field.enabled);
    assert.equal(field.getParams().inks.getValue(), 'mix');
    assert.equal(field.getParams().waveMode.getValue(), 'amplitude');
    assert.equal(field.getParams().valueGain.getValue(), 1.4);

    // Loading guard prevents stale group tables from clobbering cosets
    let loadingFlag = false;
    const ctxSwitch = createSwiftHohenbergContext({ isLoading: () => loadingFlag });
    const symSwitch = makeSHWorkerFactory(() => null, () => null, () => g2222, () => [], () => ctxSwitch).getObject('SHSymmetrizationWorker');
    symSwitch.setGroup(g2222);
    symSwitch.getParams().cosets.setValue('ba ba ba ba');
    loadingFlag = true;
    symSwitch.getParams().cosets.setValue('acb acb bac');
    symSwitch.setGroup(g2222);
    loadingFlag = false;
    assert.equal(symSwitch.getParams().cosets.getValue(), 'acb acb bac');
    symSwitch.setGroup(gs632);
    assert.equal(ctxSwitch.isColorSymActive(), true);
    assert.equal(ctxSwitch.getLayerCount(), 3);

    console.log('  PASS  5. PipelineManager + workers, signed-z2 b=0 gating, 8 presets, OFF zero VRAM & loading guard');
}

// ── 6. SHBrushTool Unit Smoke Test (subgroup + signed-z2) ───────────────────
{
    const calls = { splats: [], edits: [], clears: 0, dirty: 0, notify: 0, repaints: 0, activeClass: 0 };
    let mode = 'subgroup';
    let onClassCb = null;
    const mockSimCtx = {
        isColorSymActive: () => mode === 'subgroup',
        isAnyColorSymActive: () => mode !== 'off',
        getColorSymState: () => ({ mode, n: mode === 'signed-z2' ? 2 : 3, paletteHex: ['#ff5f6d', '#29d3c3', '#ffd166'] }),
        getDomainBounds: () => ({ center: [0, 0], radius: 0.4 }),
        setActiveClass: (c) => { calls.activeClass = c; },
        setOnClassChange: (fn) => { onClassCb = fn; },
        splatColorLayer: (opts) => { calls.splats.push(opts); return true; },
        clearColorLayers: () => { calls.clears++; return true; },
        beginBufferEdit: (label) => { calls.edits.push(['begin', label]); },
        markBufferDirty: () => { calls.dirty++; },
        endBufferEdit: () => { calls.edits.push(['end']); },
        notifyImageChanged: () => { calls.notify++; },
    };

    const tool = createSHBrushTool({ simContext: mockSimCtx, propertiesChanged: () => {}, repaint: () => { calls.repaints++; } });
    assert.equal(tool.name, 'shBrush');
    assert.equal(tool.key, 'D');
    assert.equal(tool.group, 'pattern');

    tool.handleKey({ type: 'keydown', key: '2', code: 'Digit2' });
    assert.equal(tool.getConfig().layerIndex, 1);
    assert.equal(calls.activeClass, 1);
    tool.handleKey({ type: 'keydown', key: 'e', code: 'KeyE' });
    assert.equal(tool.getConfig().eraseMode, true);
    tool.handleKey({ type: 'keydown', key: 'e', code: 'KeyE' });
    const r0 = tool.getConfig().radius;
    tool.handleKey({ type: 'keydown', key: ']', code: 'BracketRight' });
    assert.ok(tool.getConfig().radius > r0);
    onClassCb(2);
    assert.equal(tool.getConfig().layerIndex, 2);

    tool.handleEvent({ type: 'pointerdown', buttons: 1, simPnt: [0.1, -0.1], canvasX: 50, canvasY: 50 });
    tool.handleEvent({ type: 'pointerup' });
    assert.equal(calls.splats.length, 1);
    assert.deepEqual(calls.edits, [['begin', 'SH field brush'], ['end']]);

    tool.runRandomSeeds();
    assert.equal(calls.splats.length, 4);
    tool.clearLayers();
    assert.equal(calls.clears, 1);

    // signed-z2 hides Carve toggle and shows +/- swatches
    mode = 'signed-z2';
    const props = tool.getProperties();
    const carve = props.find(p => p.text === 'Carve');
    assert.equal(carve.visible(), false, 'Carve toggle must be hidden in signed-z2 mode');

    console.log('  PASS  6. SHBrushTool keys, erase, radius, undo brackets, random seeds, clear & signed-z2 UI');
}

// ── 7. TEXTURE_2D_ARRAY packing, mAuxLayers, signed-z2 & .json.bin round-trip ─
{
    const W = 4, H = 4, N = 5, S = 2;
    const sliceLen = W * H * 4;
    const expectedU = new Float32Array(sliceLen * S);
    for (let i = 0; i < expectedU.length; i++) expectedU[i] = Math.sin(i * 0.37) * 0.7;
    const expectedZ2 = new Float32Array(sliceLen);
    for (let i = 0; i < W * H; i++) {
        expectedZ2[i * 4 + 0] = Math.cos(i * 0.5) * 0.6;
        expectedZ2[i * 4 + 1] = 0;
        expectedZ2[i * 4 + 2] = 0;
        expectedZ2[i * 4 + 3] = 1;
    }

    const makeMockGL = () => {
        let flipY = false, texSeq = 1, fboSeq = 1, boundDraw = null, boundTex2D = null, boundArr = null;
        const texStore = new Map(), fboMap = new Map(), uploaded = [], deleted = [];
        const gl = {
            TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1, TEXTURE_2D_ARRAY: 0x8c1a,
            TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
            CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600, LINEAR: 0x2601,
            RGBA: 0x1908, RG: 0x8227, RGBA8: 0x8058,
            RGBA16F: 0x881a, RGBA32F: 0x8814, RG16F: 0x822f, RG32F: 0x8230, RGBA32UI: 0x8d70,
            RGBA_INTEGER: 0x8d94, UNSIGNED_BYTE: 0x1401, UNSIGNED_INT: 0x1405,
            HALF_FLOAT: 0x140b, FLOAT: 0x1406,
            FRAMEBUFFER: 0x8d40, DRAW_FRAMEBUFFER: 0x8ca9, COLOR_ATTACHMENT0: 0x8ce0, COLOR_BUFFER_BIT: 0x4000,
            UNPACK_FLIP_Y_WEBGL: 0x9240,
            getExtension: () => ({}),
            createTexture: () => { const t = { id: texSeq++ }; texStore.set(t, { slices: [], w: 0, h: 0, ifmt: 0 }); return t; },
            deleteTexture: (t) => { deleted.push(t); texStore.delete(t); },
            createFramebuffer: () => ({ id: fboSeq++ }),
            deleteFramebuffer: (f) => { fboMap.delete(f); },
            activeTexture() {},
            bindTexture(target, t) { if (target === gl.TEXTURE_2D_ARRAY) boundArr = t; else boundTex2D = t; },
            texParameteri() {},
            texImage2D(target, lvl, ifmt, w, h, border, fmt, type, data) {
                const info = texStore.get(boundTex2D);
                if (info) {
                    info.w = w; info.h = h; info.ifmt = ifmt;
                    const arr = new Float32Array(w * h * 4);
                    if (data && data instanceof Float32Array) arr.set(data.subarray(0, arr.length));
                    info.slices = [arr];
                }
                if (data) uploaded.push({ target: '2d', data: new Float32Array(data), flipYAtUpload: flipY });
            },
            texImage3D(target, lvl, ifmt, w, h, d) {
                const info = texStore.get(boundArr);
                if (info) { info.w = w; info.h = h; info.ifmt = ifmt; info.slices = Array.from({ length: d }, () => new Float32Array(w * h * 4)); }
            },
            texSubImage3D(target, lvl, x, y, z, w, h, d, fmt, type, data) {
                uploaded.push({ target: 'array', data: new Float32Array(data), d, flipYAtUpload: flipY });
                const info = texStore.get(boundArr);
                if (info) {
                    const pLen = w * h * 4;
                    for (let dz = 0; dz < d; dz++) {
                        if (info.slices[z + dz]) info.slices[z + dz].set(data.subarray(dz * pLen, (dz + 1) * pLen));
                    }
                }
            },
            bindFramebuffer(target, fbo) { boundDraw = fbo; },
            framebufferTexture2D(target, att, texTarget, tex) { if (boundDraw) fboMap.set(boundDraw, { tex, layer: 0 }); },
            framebufferTextureLayer(target, att, tex, lvl, layer) { if (boundDraw) fboMap.set(boundDraw, { tex, layer }); },
            viewport() {}, clearColor() {},
            clear() {
                const a = fboMap.get(boundDraw);
                if (a) texStore.get(a.tex)?.slices[a.layer]?.fill(0);
            },
            getParameter: (p) => (p === gl.UNPACK_FLIP_Y_WEBGL ? flipY : null),
            pixelStorei: (p, v) => { if (p === gl.UNPACK_FLIP_Y_WEBGL) flipY = !!v; },
            readPixels(x, y, w, h, fmt, type, out) {
                const a = fboMap.get(boundDraw);
                const info = a ? texStore.get(a.tex) : null;
                if (info && info.slices[a.layer]) out.set(info.slices[a.layer].subarray(0, out.length));
            },
        };
        return { gl, uploaded, texStore, deleted, getFlipY: () => flipY, setFlipY: (v) => { flipY = !!v; } };
    };

    const mock = makeMockGL();
    const mainBuf = { width: W, height: H };
    const ctx = createSwiftHohenbergContext({});
    ctx.init({ gl: mock.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    for (const [n, wantS] of [[2, 1], [3, 1], [4, 1], [5, 2], [12, 3], [24, 6]]) {
        ctx.setColorSymState({ active: true, mode: 'subgroup', n, cosets: `c${n}`, placement: 0 });
        assert.equal(ctx.getLayersBuffer().sliceCount, wantS, `N=${n} must pack into S=${wantS} slices`);
        assert.equal(ctx.getAuxLayersBuffer().sliceCount, wantS, `N=${n} aux scratch must pack into S=${wantS} slices`);
        assert.equal(ctx.getLayersBuffer().internalFormat, mock.gl.RGBA32F);
    }

    // RGBA16F fallback
    const mockHalf = makeMockGL();
    const ctxHalf = createSwiftHohenbergContext({});
    ctxHalf.init({ gl: mockHalf.gl, ext: { supportLinearFiltering: false } }, mainBuf);
    ctxHalf.setColorSymState({ active: true, mode: 'subgroup', n: 4, cosets: 'c4', placement: 0 });
    assert.equal(ctxHalf.getLayersBuffer().internalFormat, mockHalf.gl.RGBA16F);
    assert.equal(ctxHalf.getAuxLayersBuffer().internalFormat, mockHalf.gl.RGBA16F);

    // Subgroup snapshot & binary .json.bin round-trip (mAuxLayers must NOT be serialized)
    ctx.setColorSymState({ active: true, mode: 'subgroup', n: N, cosets: 'dummy5', placement: 0 });
    const layers = ctx.getLayersBuffer();
    for (let s = 0; s < S; s++) mock.texStore.get(layers.readTex).slices[s].set(expectedU.subarray(s * sliceLen, (s + 1) * sliceLen));
    const snap = ctx.captureAuxSnapshot();
    mock.texStore.get(layers.readTex).slices[0].fill(0);
    ctx.restoreAuxSnapshot(snap);
    assert.deepEqual(Array.from(mock.texStore.get(layers.readTex).slices[0]), Array.from(expectedU.subarray(0, sliceLen)));

    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return { async createWritable() { const c = []; return { async write(d) { c.push(d); }, async close() { files.set(name, c[0]); } }; } };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({ name: 'sh_rt_test', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await doc.writeParamsTo(mockFolder, 'sh_rt_test');
    const jsonDoc = JSON.parse(files.get('sh_rt_test.json'));
    assert.equal(Object.keys(jsonDoc.params.auxBuffers).length, 1, 'mAuxLayers must not be serialized to .json.bin');
    assert.ok(jsonDoc.params.auxBuffers.shSpeciesLayers.data.binaryData);

    // Color-count resize 5 -> 3 preserves 0..2 and zeroes dropped channel 3
    ctx.setColorSymState({ active: true, mode: 'subgroup', n: 3, cosets: 'dummy3', placement: 0 });
    const after3 = mock.texStore.get(ctx.getLayersBuffer().readTex).slices[0];
    approx(after3[0], expectedU[0], 1e-6, 'u0 preserved on 5->3');
    approx(after3[2], expectedU[2], 1e-6, 'u2 preserved on 5->3');
    assert.equal(after3[3], 0, 'dropped channel 3 zeroed on 5->3');

    // Switch to signed-z2 -> deletes species & aux arrays (>= 4 textures), allocates 1 RGBA buffer
    const delBeforeZ2 = mock.deleted.length;
    ctx.setColorSymState({ active: true, mode: 'signed-z2', n: 2, cosets: 'ba', placement: 0 });
    assert.ok(mock.deleted.length >= delBeforeZ2 + 4, 'switching to signed-z2 must dispose species & aux arrays');
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getAuxLayersBuffer(), null);
    assert.ok(ctx.getSignedBuffer() != null);

    // signed-z2 binary .json.bin round-trip
    mock.texStore.get(ctx.getSignedBuffer().read.texture).slices[0].set(expectedZ2);
    const z2Snap = ctx.captureAuxSnapshot();
    assert.equal(z2Snap.mode, 'signed-z2');
    const docZ2 = handler.createDocument({ name: 'sh_z2_rt', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await docZ2.writeParamsTo(mockFolder, 'sh_z2_rt');
    const z2Json = JSON.parse(files.get('sh_z2_rt.json'));
    const rawZ2Bin = files.get('sh_z2_rt.json.bin');
    const z2BinBuf = typeof rawZ2Bin.arrayBuffer === 'function' ? await rawZ2Bin.arrayBuffer() : rawZ2Bin;
    const { manifest, binData } = BinaryLoader.parseFileBuffer(z2BinBuf);
    const loader = new BinaryLoader(manifest, binData);
    assert.ok(z2Json.params.auxBuffers.shSignedBuffer.data.binaryData);

    const mockZ2Live = makeMockGL();
    mockZ2Live.setFlipY(true);
    const ctxZ2Live = createSwiftHohenbergContext({});
    ctxZ2Live.init({ gl: mockZ2Live.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxZ2Live.setColorSymState({ active: true, mode: 'signed-z2', n: 2, cosets: 'ba', placement: 0 });
    docZ2.beginLoad(loader);
    try { ctxZ2Live.setAuxBufferData(z2Json.params.auxBuffers); } finally { docZ2.endLoad(); }
    assert.equal(mockZ2Live.getFlipY(), true, 'UNPACK_FLIP_Y_WEBGL must be restored');
    assert.deepEqual(Array.from(mockZ2Live.texStore.get(ctxZ2Live.getSignedBuffer().read.texture).slices[0]), Array.from(expectedZ2));

    // Disabling disposes signed-z2 buffer (>= 2 textures)
    const delBeforeOff = mock.deleted.length;
    ctx.setColorSymState(null);
    assert.equal(ctx.getSignedBuffer(), null);
    assert.ok(mock.deleted.length >= delBeforeOff + 2, 'disabling signed-z2 must delete read/write textures');

    console.log('  PASS  7. TEXTURE_2D_ARRAY packing (N=2..24), ephemeral aux, RGBA16F fallback, signed-z2 .bin & disposal');
}

// ── 8. Local HTML / CSS link & asset integrity ───────────────────────────────
{
    const htmlFiles = [
        'apps/symsim/swift_hohenberg/index.html',
        'apps/symsim/swift_hohenberg/symsim_swift_hohenberg_wp.html',
        'apps/symsim/swift_hohenberg/symsim_swift_hohenberg_thumb_wp.html',
    ];
    for (const rel of htmlFiles) {
        const full = join(ROOT, rel);
        const html = readFileSync(full, 'utf8');
        const re = /\b(?:href|src)="([^"]+)"/g;
        let m, checked = 0;
        while ((m = re.exec(html))) {
            const url = m[1];
            if (/^(https?:|mailto:|data:|#)/i.test(url)) continue;
            const target = resolve(dirname(full), url.split(/[?#]/)[0]);
            assert.equal(existsSync(target), true, `${rel}: broken relative link "${url}" -> ${target}`);
            checked++;
        }
        assert.ok(checked >= 3, `${rel}: expected >= 3 relative links/assets`);
    }
    const cssFiles = [
        'apps/symsim/swift_hohenberg/css/main.css',
        'apps/symsim/swift_hohenberg/css/index.css',
        'apps/symsim/swift_hohenberg/css/thumbnails.css',
    ];
    for (const rel of cssFiles) {
        const full = join(ROOT, rel);
        const css = readFileSync(full, 'utf8');
        const re = /@import\s+url\(['"]?([^'")]+)['"]?\)/g;
        let m;
        while ((m = re.exec(css))) {
            const target = resolve(dirname(full), m[1]);
            assert.equal(existsSync(target), true, `${rel}: broken CSS import "${m[1]}" -> ${target}`);
        }
    }
    console.log('  PASS  8. Local HTML/CSS link & asset integrity inside apps/symsim/swift_hohenberg/');
}

// ── 9. Curated Wallpaper presets manifest, .bin & PNG thumbnails validation ──
{
    const presetNames = String(wpPresets || '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
    assert.ok(presetNames.length >= 8, `expected >= 8 wallpaper presets, got ${presetNames.length}`);

    for (const file of presetNames) {
        const jsonPath = join(ROOT, 'apps/symsim/swift_hohenberg/presets/wp', file);
        const binPath  = jsonPath + '.bin';
        const pngPath  = jsonPath + '.png';
        assert.equal(existsSync(jsonPath), true, `missing preset JSON: ${file}`);
        assert.equal(existsSync(binPath),  true, `missing preset BIN: ${file}.bin`);
        assert.equal(existsSync(pngPath),  true, `missing preset PNG: ${file}.png`);

        const png = readFileSync(pngPath);
        assert.ok(png.length > 5000, `${file}.png looks unexpectedly tiny (${png.length} bytes)`);
        assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG', `${file}.png must be a PNG`);
        assert.equal(png.readUInt32BE(16), 256, `${file}.png width must be 256`);
        assert.equal(png.readUInt32BE(20), 256, `${file}.png height must be 256`);

        const pdoc = JSON.parse(readFileSync(jsonPath, 'utf8'));
        quiet(() => SymRendererUpgradeData(pdoc, {}));
        assert.equal(pdoc.params.pattern.patternParams.className, 'PipelineManager', `${file}: must be PipelineManager`);
        assert.ok(Number.isFinite(pdoc.params.pattern.patternTransform.scale) && pdoc.params.pattern.patternTransform.scale > 0, `${file}: patternTransform.scale must be positive`);

        const workers = pdoc.params.pattern.patternParams.params.workers.params.children;
        const symW = workers.find(w => w.className === 'SHSymmetrizationWorker');
        const simW = workers.find(w => w.className === 'SwiftHohenbergWorker');
        assert.ok(symW && simW, `${file}: must include SwiftHohenbergWorker & SHSymmetrizationWorker`);

        const gNode = pdoc.params.symmetry.group;
        const g = quiet(() => {
            const m = new Group_WP();
            Object.assign(m.params, gNode.params || {});
            return m.getGroup();
        });

        if (symW.params.colorMode === 'subgroup') {
            assert.deepEqual(cosetTableProblems({ group: g, cosets: symW.params.cosets }), [], `${file}: invalid cosets "${symW.params.cosets}"`);
            assert.ok(pdoc.binary_data?.chunks?.['SwiftHohenberg.shSpeciesLayers'], `${file}: subgroup preset must include shSpeciesLayers chunk`);
        } else if (symW.params.colorMode === 'signed-z2') {
            assert.deepEqual(cosetTableProblems({ group: g, cosets: symW.params.cosets }), [], `${file}: invalid signed-z2 cosets`);
            assert.equal(simW.params.b, 0, `${file}: signed-z2 preset must have b === 0`);
            const sp = sidePermutations(g, cosetsToFoldPerms(symW.params.cosets, false), false);
            assert.equal(isIndex2Group(sp, sp[0].length), true, `${file}: signed-z2 requires index 2`);
            assert.ok(pdoc.binary_data?.chunks?.['SwiftHohenberg.shSignedBuffer'], `${file}: signed-z2 preset must include shSignedBuffer chunk`);
        } else {
            assert.equal(symW.params.colorMode, 'off', `${file}: colorMode must be subgroup, signed-z2, or off`);
            assert.ok(!pdoc.binary_data?.chunks?.['SwiftHohenberg.shSpeciesLayers'], `${file}: off preset must not include shSpeciesLayers chunk`);
            assert.ok(!pdoc.binary_data?.chunks?.['SwiftHohenberg.shSignedBuffer'], `${file}: off preset must not include shSignedBuffer chunk`);
        }

        // Regression: exact FD fold residual across subgroup & signed-z2 presets
        // (catches nearest-texel fold-LUT seam discontinuities along diagonal walls).
        if (symW.params.colorMode === 'subgroup' || symW.params.colorMode === 'signed-z2') {
            const isZ2 = symW.params.colorMode === 'signed-z2';
            const binBuf = readFileSync(binPath);
            const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf.buffer.slice(binBuf.byteOffset, binBuf.byteOffset + binBuf.byteLength));
            const loader = new BinaryLoader(manifest, binData);
            const ck = isZ2 ? 'SwiftHohenberg.shSignedBuffer' : 'SwiftHohenberg.shSpeciesLayers';
            const arr = loader.getChunkRef(ck).asFloat32Array();
            const meta = pdoc.binary_data.chunks[ck].meta;
            const W = meta.width;
            const H = pdoc.params.pattern.patternParams.params.gridSize | 0;
            const stride = meta.components;
            const sliceLen = W * H * 4;
            const sides = sidePermutations(g, cosetsToFoldPerms(symW.params.cosets, false), false);
            const pt = pdoc.params.pattern.patternTransform || {};
            const sc = pt.scale ?? 1.0, px0 = pt.centerX ?? 0.0, py0 = pt.centerY ?? 0.0;
            const ang = (pt.angle ?? 0.0) * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
            const cl = (v, lim) => Math.max(0, Math.min(lim - 1, v));
            const sampleB = (fx, fy, c) => {
                const sl = isZ2 ? 0 : Math.floor(c / 4);
                const ch = isZ2 ? 0 : (c % 4);
                const base = sl * sliceLen;
                const x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
                const at = (ix, iy) => arr[base + (cl(iy, H) * W + cl(ix, W)) * stride + ch];
                return (at(x0, y0) * (1 - ax) + at(x0 + 1, y0) * ax) * (1 - ay)
                     + (at(x0, y0 + 1) * (1 - ax) + at(x0 + 1, y0 + 1) * ax) * ay;
            };
            let maxE = 0;
            for (let py = 1; py < H - 1; py += 2) {
                for (let px = 1; px < W - 1; px += 2) {
                    const lx = ((px + 0.5) / W) * 2 - 1, ly = ((py + 0.5) / H) * 2 - 1;
                    const wx = px0 + sc * (ca * lx - sa * ly), wy = py0 + sc * (sa * lx + ca * ly);
                    const f = foldPointWithFrameAndPerm(g, [wx, wy], sides, false, 48);
                    if (!f.inDomain || f.refcount === 0) continue;
                    const rx = (ca * (f.pnt[0] - px0) + sa * (f.pnt[1] - py0)) / sc;
                    const ry = (-sa * (f.pnt[0] - px0) + ca * (f.pnt[1] - py0)) / sc;
                    const fx = (rx * 0.5 + 0.5) * W - 0.5, fy = (ry * 0.5 + 0.5) * H - 0.5;
                    if (fx < 0 || fx > W - 1 || fy < 0 || fy > H - 1) continue;
                    const expected = isZ2
                        ? ((f.invPerm[0] === 1 ? -1 : 1) * sampleB(fx, fy, 0))
                        : sampleB(fx, fy, f.invPerm[0]);
                    const e = Math.abs(arr[(py * W + px) * stride] - expected);
                    if (e > maxE) maxE = e;
                }
            }
            assert.ok(maxE < 0.05, `${file}: FD boundary/fold mismatch maxE=${maxE.toFixed(4)} >= 0.05`);
        }
    }
    assert.equal(existsSync(join(ROOT, 'apps/symsim/swift_hohenberg/img/tmb_wp.png')), true, 'img/tmb_wp.png must exist');
    console.log(`  PASS  9. All ${presetNames.length} curated wallpaper presets, .json.bin & 256x256 PNG thumbnails valid`);
}

console.log('\ntests/symsim/swift_hohenberg_color_sym.mjs: ALL PASSED');
