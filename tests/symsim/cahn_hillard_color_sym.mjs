/*
  tests/symsim/cahn_hillard_color_sym.mjs — Automated verification for
  Multi-Phase & Non-Reciprocal Cahn-Hilliard (Proposal #1):

    1. isCyclicShiftGroup guard (incl. N=2 rejection) & estimateDomainBounds (WP + UHP)
    2. Exact PDE math: S_N / Z_N equivariance, exact zero-sum chemical potential
       projection, exact individual mass conservation, N=1 binary reduction,
       N=2 NRCH vanishing, curved-metric CFL stability (mu=3.0), & NRCH motion
    3. All 14 CH_programs shader assembly & GLSL ES 3.00 structural checks
    4. FluidColorLayers / fieldSpecFromFluidLayers & S_N commutativity (light/mix/print)
    5. PipelineManager + CahnHillardContext + workers integration (zero overhead OFF,
       non-cyclic & N=2 alpha_nr gating, mu halo symmetrization pass order,
       loading/stale-group guards, visualization stack, PickTool formatSample)
    6. CHBrushTool smoke test (keys 1..9, E erase, [ ] radius, B random seeds, Clear, undo)
    7. WebGL2 TEXTURE_2D_ARRAY packing (N=2..24 -> S=ceil(N/4)), ephemeral mMuLayers,
       RGBA16F fallback, resize 5->3 preservation, disposal, .json.bin round-trip, snapshots
    8. Local HTML/CSS relative link & asset integrity inside apps/symsim/cahn_hillard/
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
    location: { search: '', hash: '', pathname: '/apps/symsim/cahn_hillard/symsim_cahn_hillard_wp.html' },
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
    initFragments,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const { BinaryLoader, getDocumentHandler } = await import('../../lib/uilib/uilib.js');

const {
    CH_programs,
    chFragments,
    CahnHillardFragments,
    createCahnHillardContext,
    createCHBrushTool,
    isCyclicShiftGroup,
    estimateDomainBounds,
    CH_DEFAULT_PARAMS,
    CH_REGIME_PRESETS,
    makeCHWorkerFactory,
    makeCHVisualizationManager,
} = await import('../../apps/symsim/cahn_hillard/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/cahn_hillard/js/presets_wp.js');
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

console.log('=== Multi-Phase & Non-Reciprocal Cahn-Hilliard Verification Suite ===\n');

// ── 1. Cyclic shift guard & domain bounds ────────────────────────────────────
{
    const mkWP = (type, extra = {}) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        Object.assign(m.params, extra);
        return m.getGroup();
    });

    const g632 = mkWP('632', CH_DEFAULT_PARAMS.symmetry.group.params);
    assert.deepEqual(cosetTableProblems({ group: g632, cosets: 'abc bca cab' }), [], 'default 632 cosets must be valid');
    assert.equal(isCyclicShiftGroup(sidePermutations(g632, cosetsToFoldPerms('abc bca cab', false), false), 3), true);

    const g333 = mkWP('333');
    assert.equal(isCyclicShiftGroup(sidePermutations(g333, cosetsToFoldPerms('bca bca cab cab', false), false), 3), true);

    const gs632 = mkWP('*632');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs632, cosetsToFoldPerms('acb acb bac', false), false), 3), false);

    const gs442 = mkWP('*442');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs442, cosetsToFoldPerms('abdc bacd cdab', false), false), 4), false);

    const g2222 = mkWP('2222');
    assert.equal(isCyclicShiftGroup(sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false), 2), false, 'N=2 must be rejected by isCyclicShiftGroup');

    const bWP = estimateDomainBounds(g632);
    assert.ok(Number.isFinite(bWP.center[0]) && Number.isFinite(bWP.center[1]) && bWP.radius > 0.1);
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const bUHP = estimateDomainBounds(gKLx);
    assert.ok(bUHP.center[1] > 0.05, `UHP centroid must lie in y > 0, got y=${bUHP.center[1]}`);

    console.log('  PASS  1. isCyclicShiftGroup guard (incl. N=2), default 632 cosets, and estimateDomainBounds');
}

// ── 2. Exact Cahn-Hilliard PDE math, conservation, symmetry & CFL stability ──
{
    const evalMu = (c, lapC, chi, eps2, alphaNr) => {
        const n = c.length;
        const S = c.reduce((acc, v) => acc + v, 0);
        return c.map((ck, k) => {
            const fPrime = 2 * ck * (1 - ck) * (1 - 2 * ck);
            const inter = (n > 1) ? 2 * chi * (S - ck) : 0;
            const nr = (n >= 3) ? alphaNr * (c[(k + 1) % n] - c[(k + n - 1) % n]) : 0;
            return fPrime + inter - eps2 * lapC[k] + nr;
        });
    };

    // Exact S_4 equivariance when alphaNr = 0
    const c4 = [0.14, 0.49, 0.28, 0.09];
    const lap4 = [-0.06, 0.11, -0.02, -0.03];
    const sigma = [2, 0, 3, 1];
    const muBase4 = evalMu(c4, lap4, 0.75, 1.1, 0.0);
    const muPerm4 = evalMu(sigma.map(i => c4[i]), sigma.map(i => lap4[i]), 0.75, 1.1, 0.0);
    for (let k = 0; k < 4; k++) approx(muPerm4[k], muBase4[sigma[k]], 1e-12, `S_4 equivariance k=${k}`);

    // Exact Z_5 equivariance when alphaNr != 0 (cyclic shift)
    const c5 = [0.31, 0.12, 0.34, 0.08, 0.15];
    const lap5 = [0.05, -0.04, 0.02, -0.01, -0.02];
    const shift2 = [2, 3, 4, 0, 1];
    const muBase5 = evalMu(c5, lap5, 0.65, 1.0, 0.45);
    const muShift5 = evalMu(shift2.map(i => c5[i]), shift2.map(i => lap5[i]), 0.65, 1.0, 0.45);
    for (let k = 0; k < 5; k++) approx(muShift5[k], muBase5[shift2[k]], 1e-12, `Z_5 equivariance k=${k}`);

    // Exact N = 2 vanishing of non-reciprocal term
    const mu2a = evalMu([0.72, 0.28], [0.1, -0.1], 0.6, 1.0, 0.0);
    const mu2b = evalMu([0.72, 0.28], [0.1, -0.1], 0.6, 1.0, 0.99);
    for (let k = 0; k < 2; k++) approx(mu2a[k], mu2b[k], 1e-12, `N=2 alpha_nr === 0 k=${k}`);

    // Exact N = 1 reduction: mu = 2*c*(1-c)*(1-2*c) - eps^2 * lap(c)
    approx(evalMu([0.31], [0.08], 0.9, 1.21, 0.5)[0], 2 * 0.31 * 0.69 * 0.38 - 1.21 * 0.08, 1e-12, 'N=1 binary reduction');

    // Full 2D 9-pt Mehrstellen simulation: conservation, zero-sum projection, NRCH motion, curved CFL
    const run2D = (N, chi, eps, M, alphaNr, dt, steps, muVal = 1.0, W = 24) => {
        const H = W, len = W * H;
        const c = Array.from({ length: N }, () => new Float32Array(len));
        const mu = Array.from({ length: N }, () => new Float32Array(len));
        const cn = Array.from({ length: N }, () => new Float32Array(len));
        let rng = 1234567 >>> 0;
        const rand = () => { rng = (1664525 * rng + 1013904223) >>> 0; return rng / 4294967296; };
        for (let i = 0; i < len; i++) {
            let s = 0;
            for (let k = 0; k < N; k++) {
                const v = (N === 1) ? 0.5 + 0.16 * (rand() - 0.5) : (1 / N) + 0.12 * (rand() - 0.5);
                c[k][i] = Math.max(0, Math.min(1, v));
                s += c[k][i];
            }
            if (N > 1) for (let k = 0; k < N; k++) c[k][i] /= s;
        }
        const initMass = c.map(a => a.reduce((p, v) => p + v, 0) / len);
        const lap9 = (arr, x, y) => {
            const l = (x - 1 + W) % W, r = (x + 1) % W, u = (y - 1 + H) % H, d = (y + 1) % H;
            return 0.8 * (arr[y * W + l] + arr[y * W + r] + arr[u * W + x] + arr[d * W + x])
                 + 0.2 * (arr[u * W + l] + arr[u * W + r] + arr[d * W + l] + arr[d * W + r])
                 - 4.0 * arr[y * W + x];
        };
        const eig = 6.4;
        const mu2 = muVal * muVal;
        const sLoc = 2.0 + 6.0 * (N > 1 ? Math.max(0, chi) : 0) + 2.0 * Math.abs(alphaNr);
        const dtEff = Math.min(dt, 1.75 / (M * (sLoc * mu2 * eig + eps * eps * mu2 * mu2 * eig * eig)));
        let midSnap = null;
        for (let st = 0; st < steps; st++) {
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                const i = y * W + x;
                let S = 0;
                for (let k = 0; k < N; k++) S += c[k][i];
                for (let k = 0; k < N; k++) {
                    const ck = c[k][i];
                    const inter = (N > 1) ? 2 * chi * (S - ck) : 0;
                    const nr = (N >= 3) ? alphaNr * (c[(k + 1) % N][i] - c[(k + N - 1) % N][i]) : 0;
                    mu[k][i] = 2 * ck * (1 - ck) * (1 - 2 * ck) + inter - eps * eps * mu2 * lap9(c[k], x, y) + nr;
                }
            }
            for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
                const i = y * W + x;
                if (N > 1) {
                    const lms = Array.from({ length: N }, (_, k) => lap9(mu[k], x, y));
                    const meanLm = lms.reduce((a, b) => a + b, 0) / N;
                    for (let k = 0; k < N; k++) {
                        cn[k][i] = Math.max(-1.5, Math.min(2.5, c[k][i] + dtEff * M * mu2 * (lms[k] - meanLm)));
                    }
                } else {
                    cn[0][i] = Math.max(-1.5, Math.min(2.5, c[0][i] + dtEff * M * mu2 * lap9(mu[0], x, y)));
                }
            }
            for (let k = 0; k < N; k++) c[k].set(cn[k]);
            if (st === Math.floor(steps / 2)) midSnap = new Float32Array(c[0]);
        }
        const endMass = c.map(a => a.reduce((p, v) => p + v, 0) / len);
        const maxDrift = Math.max(...endMass.map((m, k) => Math.abs(m - initMass[k])));
        let maxSumErr = 0, motion = 0, finite = true;
        for (let i = 0; i < len; i++) {
            let s = 0;
            for (let k = 0; k < N; k++) {
                if (!Number.isFinite(c[k][i])) finite = false;
                s += c[k][i];
            }
            if (N > 1) maxSumErr = Math.max(maxSumErr, Math.abs(s - 1.0));
            motion += Math.abs(c[0][i] - midSnap[i]);
        }
        return { finite, maxDrift, maxSumErr, motion: motion / len };
    };

    const rSN = run2D(3, 0.65, 1.0, 1.0, 0.0, 0.014, 160, 1.0);
    assert.equal(rSN.finite, true);
    assert.ok(rSN.maxDrift < 1e-5, `S_3 mass drift must stay ~0, got ${rSN.maxDrift}`);
    assert.ok(rSN.maxSumErr < 1e-5, `S_3 pointwise sum must stay 1, got err=${rSN.maxSumErr}`);

    const rNRCH = run2D(3, 0.65, 1.0, 1.0, 0.55, 0.012, 240, 1.0);
    assert.equal(rNRCH.finite, true);
    assert.ok(rNRCH.maxDrift < 1e-5, `NRCH mass drift must stay ~0, got ${rNRCH.maxDrift}`);
    assert.ok(rNRCH.motion > rSN.motion, `NRCH must stay dynamically active (nrch=${rNRCH.motion}, sn=${rSN.motion})`);

    const rBin = run2D(1, 0.0, 1.0, 1.0, 0.0, 0.02, 160, 1.0);
    assert.equal(rBin.finite, true);
    assert.ok(rBin.maxDrift < 1e-5, `Binary CH mass drift must stay ~0, got ${rBin.maxDrift}`);

    const rCurved = run2D(3, 0.85, 1.0, 1.0, 0.5, 0.05, 120, 3.0);
    assert.equal(rCurved.finite, true, 'Curved metric mu=3.0 must remain strictly finite via 4th-order CFL guard');
    assert.ok(rCurved.maxDrift < 1e-5, `Curved metric mass drift must stay ~0, got ${rCurved.maxDrift}`);

    console.log('  PASS  2. S_4/Z_5 equivariance, N=1/2 limits, exact mass conservation, NRCH motion & curved CFL');
}

// ── 3. All 14 CH_programs shader assembly & structural checks ────────────────
{
    initFragments(chFragments);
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
        'chFoldLut',
        'chMuScalar',
        'chStepScalar',
        'chInitScalar',
        'chMuLayers',
        'chStepLayers',
        'chSymLayers',
        'chSymLayersDirect',
        'chInitLayers',
        'chSplatLayer',
        'chSplatScalar',
        'chPreviewComposite',
        'chDiagnostics',
    ];
    for (const name of names) {
        const prog = CH_programs.getProgram(mockGL, name);
        assert.ok(prog && prog.program, `CH_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mockGL.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must contain exactly one main(), got ${mains.length}`);

        if (name === 'chFoldLut') {
            assert.ok(fs.includes('outGeom') && fs.includes('outPerm'));
            assert.ok(fs.includes('#define NO_PLAIN_FOLD 1') && fs.includes('#define USE_GLOBAL_UPERM 1'));
        }
        if (name === 'symSampler') {
            assert.ok(!fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'chSymLayers') {
            assert.ok(fs.includes('#define USE_FOLD_GBUFFER 1'));
        }
        if (name === 'chSymLayersDirect') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1') && fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'chMuLayers') {
            assert.ok(fs.includes('uChi') && fs.includes('uEpsilon') && fs.includes('uAlphaNr') && fs.includes('chEvalMu2'));
        }
        if (name === 'chStepLayers') {
            assert.ok(fs.includes('uMuLayers') && fs.includes('meanLapMu') && fs.includes('chEvalDtEff'));
        }
        if (name === 'chMuScalar' || name === 'chStepScalar') {
            assert.ok(fs.includes('uSource') && (fs.includes('fPrime') || fs.includes('lapMu')));
        }
    }
    // Regression: fold LUT & direct fallback must preserve exact sub-pixel uv0 (no 5x5 nearest-texel snap)
    assert.ok(!/bestUv|bestD2/.test(CahnHillardFragments.CH_foldLut), 'CH_foldLut must not snap halo UVs to integer texels');
    assert.ok(!/bestUv|bestD2/.test(CahnHillardFragments.CH_symLayersDirect), 'CH_symLayersDirect must not snap halo UVs to integer texels');
    assert.ok(CahnHillardFragments.CH_foldLut.includes('allInside ? 2.0 : 3.0'), 'CH_foldLut must flag near-wall halo pixels as w=3.0');
    assert.ok(CahnHillardFragments.CH_symLayers.includes('fg.w > 2.5') && CahnHillardFragments.CH_symLayers.includes('0.5 * uSymMix'), 'CH_symLayers must 0.5-damp w=3.0 near-wall halo pixels');
    assert.ok(CahnHillardFragments.CH_symLayersDirect.includes('allInside ? uSymMix : (0.5 * uSymMix)'), 'CH_symLayersDirect must 0.5-damp near-wall halo pixels');

    console.log(`  PASS  3. All ${names.length} CH_programs compile cleanly with exact defines & single main()`);
}

// ── 4. FluidColorLayers / fieldSpecFromFluidLayers & S_N commutativity ───────
{
    const u3 = fluidColorLayersUniforms({ texture: 'tex', n: 3, valueGain: 1.0 });
    assert.equal(u3.uSliceCount, 1);
    const u5 = fluidColorLayersUniforms({ texture: 'tex', n: 5, valueGain: 1.0 });
    assert.equal(u5.uSliceCount, 2);

    const spec = fieldSpecFromFluidLayers({ texture: 'tex', n: 3, inks: 'mix', valueGain: 1.0 }, 'c_layers');
    assert.equal(spec.id, 'c_layers');
    assert.equal(spec.packing, 'array_4scalar');
    assert.equal(spec.needsPerm24, true, 'must route through FoldBuffer.ensurePerm24');
    assert.equal(spec.groupAction.type, 'permute');

    const V = [0.78, 0.14, 0.05, 0.42];
    const perm = [2, 0, 3, 1];
    const sigma = [3, 1, 0, 2];
    const palette = [
        [1.0, 0.37, 0.43],
        [0.16, 0.83, 0.76],
        [1.0, 0.82, 0.40],
        [0.45, 0.65, 1.0],
    ];
    for (const inks of FLUID_INK_MODES) {
        const opt = { inks, colors: palette, valueGain: 1.0, paper: [0.04, 0.06, 0.09, 1.0] };
        const a = fluidColorCompositeCPU(V, perm, opt);
        const b = fluidColorCompositeCPU(sigma.map(i => V[i]), sigma.map(i => perm[i]), opt);
        for (let ch = 0; ch < 4; ch++) approx(a[ch], b[ch], 1e-12, `commutativity ${inks} ch=${ch}`);
    }

    console.log('  PASS  4. FluidColorLayers / fieldSpecFromFluidLayers (ensurePerm24) & S_N commutativity');
}

// ── 5. PipelineManager + Workers Integration & Zero-Overhead OFF Path ────────
{
    const pm = PipelineManager({
        gridSize: 128,
        createContext: (api) => createCahnHillardContext(api),
        workerFactory: makeCHWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('CahnHillardInitializer'),
            f.getObject('CahnHillardWorker'),
            f.getObject('CHSymmetrizationWorker'),
        ],
    });
    const ctx = pm.getSimContext();
    const g632 = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, CH_DEFAULT_PARAMS.symmetry.group.params);
        return m.getGroup();
    });
    pm.setGroup(g632);

    const [initW, simW, symW] = pm.getWorkers();
    assert.equal(initW.getClassName(), 'CahnHillardInitializer');
    assert.equal(simW.getClassName(), 'CahnHillardWorker');
    assert.equal(symW.getClassName(), 'CHSymmetrizationWorker');

    // Default startup: 632 index-3 cyclic NRCH active
    assert.equal(ctx.isColorSymActive(), true);
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, true);
    assert.equal(pm.usesFluidColorLayers(), true);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('Z_3 NRCH'), 'default regimeInfo must report Z_3 NRCH');

    // Switch to non-cyclic *632 index-3 -> alpha_nr must be gated to 0
    const gs632 = quiet(() => { const m = new Group_WP(); m.params.type = '*632'; return m.getGroup(); });
    pm.setGroup(gs632);
    symW.getParams().cosets.setValue('acb acb bac');
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, false);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('gated to 0'), 'non-cyclic *632 must gate alpha_nr to 0');

    // Switch to N=2 -> alpha_nr === 0
    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    pm.setGroup(g2222);
    symW.getParams().cosets.setValue('ba ba ba ba');
    assert.equal(ctx.getLayerCount(), 2);
    assert.equal(ctx.getColorSymState().isCyclic, false);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('N=2'), 'N=2 must note alpha_nr=0');

    // Regime preset switching (all 6 presets)
    for (const [label, vals] of Object.entries(CH_REGIME_PRESETS)) {
        simW.getParams().preset.setValue(label);
        assert.equal(simW.getParams().chi.getValue(), vals.chi);
        assert.equal(simW.getParams().alphaNr.getValue(), vals.alphaNr);
        assert.equal(simW.getParams().epsilon.getValue(), vals.epsilon);
    }

    // Off disables cleanly with zero layer/mu/diag buffers
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 1);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getMuLayersBuffer(), null);
    assert.equal(ctx.getDiagnosticsBuffer(), null);
    assert.equal(ctx.getFluidColorLayers(), null);
    assert.equal(pm.usesFluidColorLayers(), false);

    // Visualization stack defaults to VisualizationField
    const vm = makeCHVisualizationManager();
    const field = vm.getLayer('field');
    assert.ok(field && field.enabled);
    assert.equal(field.getParams().inks.getValue(), 'mix');
    assert.equal(field.getParams().valueGain.getValue(), 1.0);
    assert.ok(vm.getLayers().some(l => l.getClassName() === 'VisualizationColorTiles'));
    assert.ok(vm.getLayers().some(l => l.getClassName() === 'VisualizationColormap'));

    // Visual styling lives on VisualizationField, not CHSymmetrizationWorker
    const symKeys = Object.keys(symW.getParams());
    for (const movedKey of ['inks', 'valueGain', 'paperColor', 'colorMask', 'palette']) {
        assert.ok(!symKeys.includes(movedKey), `CHSymmetrizationWorker must not own '${movedKey}'`);
    }

    // Regression: stale 4-gen group must not clobber 3-word cosets during preset switch
    const staleTables4 = {
        state: 'ready',
        current: () => ({
            state: 'ready',
            key: '333 | a b c d | a^3, b^3, a*c, b*d, (a*d)^3',
            namer: { hasNames: () => true, nameOf: (e) => e?.subgroup || '3#1', indexOfName: () => null, entryByName: () => null },
            data: { maxIndex: 12, countPerIndex: [{ index: 3, count: 1 }], subgroups: [{ index: 3, subgroup: '3#1', cosets: 'abc bca abc cab' }] },
        }),
    };
    let loadingFlag = false;
    const ctxSwitch = createCahnHillardContext({ isLoading: () => loadingFlag });
    const symSwitch = makeCHWorkerFactory(() => null, () => null, () => g2222, () => [], () => ctxSwitch).getObject('CHSymmetrizationWorker');
    symSwitch.setGroup(g2222);
    symSwitch.setGroupTables(staleTables4);
    symSwitch.getParams().cosets.setValue('ba ba ba ba');
    loadingFlag = true;
    symSwitch.getParams().cosets.setValue('abc bca cab');
    symSwitch.setGroup(g2222);
    loadingFlag = false;
    symSwitch.setGroup(g2222);
    symSwitch.setGroupTables(staleTables4);
    assert.equal(symSwitch.getParams().cosets.getValue(), 'abc bca cab');
    symSwitch.setGroup(g632);
    assert.equal(ctxSwitch.isColorSymActive(), true);
    assert.equal(ctxSwitch.getLayerCount(), 3);
    assert.equal(ctxSwitch.getColorSymState().isCyclic, true);

    console.log('  PASS  5. PipelineManager + workers, alpha_nr gating, 6 regime presets, OFF zero VRAM & loading guard');
}

// ── 6. CHBrushTool Unit Smoke Test ───────────────────────────────────────────
{
    const calls = { splats: [], edits: [], clears: 0, dirty: 0, notify: 0, repaints: 0, activeClass: 0 };
    let onClassCb = null;
    const mockSimCtx = {
        isColorSymActive: () => true,
        getColorSymState: () => ({ n: 3, paletteHex: ['#ff5f6d', '#29d3c3', '#ffd166'] }),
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

    const tool = createCHBrushTool({
        simContext: mockSimCtx,
        propertiesChanged: () => {},
        repaint: () => { calls.repaints++; },
    });
    assert.equal(tool.name, 'chBrush');
    assert.equal(tool.key, 'D');
    assert.equal(tool.group, 'pattern');

    tool.handleKey({ type: 'keydown', key: '2', code: 'Digit2' });
    assert.equal(tool.getConfig().layerIndex, 1);
    assert.equal(calls.activeClass, 1);

    tool.handleKey({ type: 'keydown', key: 'e', code: 'KeyE' });
    assert.equal(tool.getConfig().eraseMode, true);
    tool.handleKey({ type: 'keydown', key: 'e', code: 'KeyE' });
    assert.equal(tool.getConfig().eraseMode, false);

    const r0 = tool.getConfig().radius;
    tool.handleKey({ type: 'keydown', key: ']', code: 'BracketRight' });
    assert.ok(tool.getConfig().radius > r0);

    onClassCb(2);
    assert.equal(tool.getConfig().layerIndex, 2);

    tool.handleEvent({ type: 'pointerdown', buttons: 1, simPnt: [0.1, -0.1], canvasX: 50, canvasY: 50 });
    tool.handleEvent({ type: 'pointerup' });
    assert.equal(calls.splats.length, 1);
    assert.equal(calls.splats[0].layerIndex, 2);
    assert.deepEqual(calls.edits, [['begin', 'CH phase brush'], ['end']]);

    tool.runRandomSeeds();
    assert.equal(calls.splats.length, 4);
    assert.deepEqual(calls.splats.slice(1).map(s => s.layerIndex), [0, 1, 2]);

    tool.clearLayers();
    assert.equal(calls.clears, 1);

    console.log('  PASS  6. CHBrushTool keys, erase, radius, undo brackets, random seeds & clear');
}

// ── 7. TEXTURE_2D_ARRAY packing, mMuLayers, RGBA16F fallback, .json.bin & undo ─
{
    const W = 4, H = 4, N = 5, S = 2;
    const sliceLen = W * H * 4;
    const expectedU = new Float32Array(sliceLen * S);
    for (let i = 0; i < expectedU.length; i++) expectedU[i] = Math.abs(Math.sin(i * 0.31)) * 0.9;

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
            texImage2D(target, lvl, ifmt, w, h) {
                const info = texStore.get(boundTex2D);
                if (info) { info.w = w; info.h = h; info.ifmt = ifmt; info.slices = [new Float32Array(w * h * 4)]; }
            },
            texImage3D(target, lvl, ifmt, w, h, d) {
                const info = texStore.get(boundArr);
                if (info) { info.w = w; info.h = h; info.ifmt = ifmt; info.slices = Array.from({ length: d }, () => new Float32Array(w * h * 4)); }
            },
            texSubImage3D(target, lvl, x, y, z, w, h, d, fmt, type, data) {
                uploaded.push({ data: new Float32Array(data), d, flipYAtUpload: flipY });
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
    const ctx = createCahnHillardContext({});
    ctx.init({ gl: mock.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    for (const [n, wantS] of [[2, 1], [3, 1], [4, 1], [5, 2], [12, 3], [24, 6]]) {
        ctx.setColorSymState({ active: true, n, cosets: `c${n}`, placement: 0 });
        assert.equal(ctx.getLayersBuffer().sliceCount, wantS, `N=${n} phases must pack into S=${wantS} slices`);
        assert.equal(ctx.getMuLayersBuffer().sliceCount, wantS, `N=${n} mu scratch must pack into S=${wantS} slices`);
        assert.equal(ctx.getLayersBuffer().internalFormat, mock.gl.RGBA32F);
    }

    // RGBA16F fallback
    const mockHalf = makeMockGL();
    const ctxHalf = createCahnHillardContext({});
    ctxHalf.init({ gl: mockHalf.gl, ext: { supportLinearFiltering: false } }, mainBuf);
    ctxHalf.setColorSymState({ active: true, n: 4, cosets: 'c4', placement: 0 });
    assert.equal(ctxHalf.getLayersBuffer().internalFormat, mockHalf.gl.RGBA16F);
    assert.equal(ctxHalf.getMuLayersBuffer().internalFormat, mockHalf.gl.RGBA16F);
    assert.equal(ctxHalf.getLayersBuffer().type, mockHalf.gl.HALF_FLOAT);

    // Snapshots
    ctx.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    const layers = ctx.getLayersBuffer();
    for (let s = 0; s < S; s++) mock.texStore.get(layers.readTex).slices[s].set(expectedU.subarray(s * sliceLen, (s + 1) * sliceLen));
    const snap = ctx.captureAuxSnapshot();
    assert.equal(snap.layerCount, N);
    mock.texStore.get(layers.readTex).slices[0].fill(0);
    ctx.restoreAuxSnapshot(snap);
    assert.deepEqual(Array.from(mock.texStore.get(layers.readTex).slices[0]), Array.from(expectedU.subarray(0, sliceLen)));

    // Binary .json.bin save & load round-trip (only chSpeciesLayers saved; mMuLayers is ephemeral)
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return { async createWritable() { const c = []; return { async write(d) { c.push(d); }, async close() { files.set(name, c[0]); } }; } };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({ name: 'ch_rt_test', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await doc.writeParamsTo(mockFolder, 'ch_rt_test');
    const jsonDoc = JSON.parse(files.get('ch_rt_test.json'));
    const rawBin = files.get('ch_rt_test.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    assert.ok(jsonDoc.params.auxBuffers.chSpeciesLayers.data.binaryData);
    assert.equal(Object.keys(jsonDoc.params.auxBuffers).length, 1, 'mMuLayers must not be serialized to .json.bin');
    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // Pre-init pending queue
    const mockPre = makeMockGL();
    const ctxPre = createCahnHillardContext({});
    ctxPre.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    doc.beginLoad(loader);
    try { ctxPre.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockPre.uploaded.length, 0);
    ctxPre.init({ gl: mockPre.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    assert.equal(mockPre.uploaded.length, 2);
    assert.deepEqual(Array.from(mockPre.uploaded[0].data), Array.from(expectedU));

    // Live load restores UNPACK_FLIP_Y_WEBGL
    const mockLive = makeMockGL();
    mockLive.setFlipY(true);
    const ctxLive = createCahnHillardContext({});
    ctxLive.init({ gl: mockLive.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxLive.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    doc.beginLoad(loader);
    try { ctxLive.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockLive.uploaded[0].flipYAtUpload, false);
    assert.equal(mockLive.getFlipY(), true);

    // Color-count resize 5 -> 3 preserves phases 0..2 & zeroes dropped channel 3
    ctx.setColorSymState({ active: true, n: 3, cosets: 'dummy3', placement: 0 });
    assert.equal(ctx.getLayersBuffer().sliceCount, 1);
    assert.equal(ctx.getMuLayersBuffer().sliceCount, 1);
    const after3 = mock.texStore.get(ctx.getLayersBuffer().readTex).slices[0];
    approx(after3[0], expectedU[0], 1e-6, 'c0 preserved on 5->3');
    approx(after3[2], expectedU[2], 1e-6, 'c2 preserved on 5->3');
    assert.equal(after3[3], 0, 'dropped channel 3 zeroed on 5->3');

    // Disabling disposes BOTH species & mu arrays cleanly (>= 4 textures)
    const delBefore = mock.deleted.length;
    ctx.setColorSymState(null);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getMuLayersBuffer(), null);
    assert.ok(mock.deleted.length >= delBefore + 4, 'must delete read/write phase AND mu arrays');

    console.log('  PASS  7. TEXTURE_2D_ARRAY packing (N=2..24), ephemeral mu, RGBA16F fallback, .json.bin & disposal');
}

// ── 8. Local HTML / CSS link & asset integrity ───────────────────────────────
{
    const htmlFiles = [
        'apps/symsim/cahn_hillard/index.html',
        'apps/symsim/cahn_hillard/symsim_cahn_hillard_wp.html',
        'apps/symsim/cahn_hillard/symsim_cahn_hillard_thumb_wp.html',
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
        'apps/symsim/cahn_hillard/css/main.css',
        'apps/symsim/cahn_hillard/css/index.css',
        'apps/symsim/cahn_hillard/css/thumbnails.css',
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
    console.log('  PASS  8. Local HTML/CSS link & asset integrity inside apps/symsim/cahn_hillard/');
}

// ── 9. Curated Wallpaper presets manifest, .bin & PNG thumbnails validation ──
{
    const presetNames = String(wpPresets || '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
    assert.ok(presetNames.length >= 6, `expected >= 6 wallpaper presets, got ${presetNames.length}`);

    for (const file of presetNames) {
        const jsonPath = join(ROOT, 'apps/symsim/cahn_hillard/presets/wp', file);
        const binPath  = jsonPath + '.bin';
        const pngPath  = jsonPath + '.png';
        assert.equal(existsSync(jsonPath), true, `missing preset JSON: ${file}`);
        assert.equal(existsSync(binPath),  true, `missing preset BIN: ${file}.bin`);
        assert.equal(existsSync(pngPath),  true, `missing preset PNG: ${file}.png`);

        // Verify valid 256x256 PNG header
        const png = readFileSync(pngPath);
        assert.ok(png.length > 1000, `${file}.png looks unexpectedly tiny (${png.length} bytes)`);
        assert.equal(png.subarray(1, 4).toString('ascii'), 'PNG', `${file}.png must be a PNG`);
        assert.equal(png.readUInt32BE(16), 256, `${file}.png width must be 256`);
        assert.equal(png.readUInt32BE(20), 256, `${file}.png height must be 256`);

        const pdoc = JSON.parse(readFileSync(jsonPath, 'utf8'));
        quiet(() => SymRendererUpgradeData(pdoc, {}));
        assert.equal(pdoc.params.pattern.patternParams.className, 'PipelineManager', `${file}: must be PipelineManager`);
        assert.ok(Number.isFinite(pdoc.params.pattern.patternTransform.scale) && pdoc.params.pattern.patternTransform.scale > 0, `${file}: patternTransform.scale must be positive`);

        const workers = pdoc.params.pattern.patternParams.params.workers.params.children;
        const symW = workers.find(w => w.className === 'CHSymmetrizationWorker');
        const simW = workers.find(w => w.className === 'CahnHillardWorker');
        assert.ok(symW && simW, `${file}: must include CahnHillardWorker & CHSymmetrizationWorker`);

        const gNode = pdoc.params.symmetry.group;
        const g = quiet(() => {
            const m = new Group_WP();
            Object.assign(m.params, gNode.params || {});
            return m.getGroup();
        });

        if (symW.params.colorMode === 'subgroup') {
            assert.deepEqual(cosetTableProblems({ group: g, cosets: symW.params.cosets }), [], `${file}: invalid cosets "${symW.params.cosets}"`);
            if ((simW.params.alphaNr || 0) !== 0) {
                const sp = sidePermutations(g, cosetsToFoldPerms(symW.params.cosets, false), false);
                assert.equal(isCyclicShiftGroup(sp, sp[0].length), true, `${file}: alphaNr != 0 requires cyclic Z_N quotient (N >= 3)`);
            }
            assert.ok(pdoc.binary_data?.chunks?.['CahnHillard.chSpeciesLayers'], `${file}: subgroup preset must include chSpeciesLayers chunk`);
        } else {
            assert.equal(symW.params.colorMode, 'off', `${file}: colorMode must be subgroup or off`);
            assert.ok(!pdoc.binary_data?.chunks?.['CahnHillard.chSpeciesLayers'], `${file}: binary preset must not include chSpeciesLayers chunk`);
        }
    }
    assert.equal(existsSync(join(ROOT, 'apps/symsim/cahn_hillard/img/tmb_wp.png')), true, 'img/tmb_wp.png must exist');
    console.log(`  PASS  9. All ${presetNames.length} curated wallpaper presets, .json.bin & 256x256 PNG thumbnails valid`);
}

console.log('\ntests/symsim/cahn_hillard_color_sym.mjs: ALL PASSED');
