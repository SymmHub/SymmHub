/*
  tests/symsim/lotka_volterra_color_sym.mjs — Automated verification for
  Cyclic Competition / Generalized Lotka-Volterra (Proposal #1 in build order):

    1. isCyclicShiftGroup guard & estimateDomainBounds (Wallpaper + UHP)
    2. Exact PDE math: VisualPDE 3-species equivalence, S_N / Z_N equivariance,
       N=1 Fisher-KPP reduction, and bounded [0, 1]^N stability + RPS oscillation
    3. All 12 LV_programs shader assembly & GLSL ES 3.00 structural checks
    4. FluidColorLayers / fieldSpecFromFluidLayers & S_N commutativity (light/mix/print)
    5. PipelineManager + LotkaVolterraContext + workers integration (zero overhead OFF,
       non-cyclic alpha gating, visualization stack, regimeInfo, PickTool formatSample/onPick)
    6. LVBrushTool smoke test (keys 1..9, E erase, [ ] radius, B random seeds, Clear, undo)
    7. WebGL2 TEXTURE_2D_ARRAY packing (N=2,3,4,5,12,24 -> S=ceil(N/4)), RGBA16F fallback,
       resize 5->3 preservation, disposal, .json.bin round-trip (pre-init + flipY), snapshots
    8. Local HTML/CSS relative link & asset integrity inside apps/symsim/lotka_volterra/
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
    location: { search: '', hash: '', pathname: '/apps/symsim/lotka_volterra/symsim_lotka_volterra_wp.html' },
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
    normalizeWallpaperGroupName,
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
    LV_programs,
    lvFragments,
    createLotkaVolterraContext,
    createLVBrushTool,
    analyzeCyclicShiftGroup,
    isCyclicShiftGroup,
    estimateDomainBounds,
    LV_DEFAULT_PARAMS,
    LV_REGIME_PRESETS,
    makeLVWorkerFactory,
    makeLVVisualizationManager,
} = await import('../../apps/symsim/lotka_volterra/js/modules.js');
const { presets: wpPresets } = await import('../../apps/symsim/lotka_volterra/js/presets_wp.js');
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

console.log('=== Lotka-Volterra Cyclic Competition Verification Suite ===\n');

// ── 1. Cyclic shift guard & domain bounds ────────────────────────────────────
{
    const mkWP = (type, extra = {}) => quiet(() => {
        const m = new Group_WP();
        m.params.type = type;
        Object.assign(m.params, extra);
        return m.getGroup();
    });

    const g632 = mkWP('632', LV_DEFAULT_PARAMS.symmetry.group.params);
    assert.deepEqual(cosetTableProblems({ group: g632, cosets: 'abc bca cab' }), [], 'default 632 cosets must be valid');
    assert.equal(isCyclicShiftGroup(sidePermutations(g632, cosetsToFoldPerms('abc bca cab', false), false), 3), true);

    const g333 = mkWP('333');
    assert.equal(isCyclicShiftGroup(sidePermutations(g333, cosetsToFoldPerms('bca bca cab cab', false), false), 3), true);

    const gs632 = mkWP('*632');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs632, cosetsToFoldPerms('acb acb bac', false), false), 3), false);

    const gs442 = mkWP('*442');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs442, cosetsToFoldPerms('abdc bacd cdab', false), false), 4), false);

    const g2222 = mkWP('2222');
    assert.equal(isCyclicShiftGroup(sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false), 2), false);

    // Non-standard coset labelings (as emitted by SubgroupTables) for wallpaper O
    const gO = mkWP('o');
    assert.equal(normalizeWallpaperGroupName('o'), 'O');
    assert.equal(normalizeWallpaperGroupName('*x'), '*X');
    assert.equal(normalizeWallpaperGroupName('22x'), '22X');
    assert.equal(normalizeWallpaperGroupName('xx'), 'XX');
    assert.equal(normalizeWallpaperGroupName('trivial'), 'trivial');
    const wpO = quiet(() => new Group_WP({ type: 'o' }));
    assert.equal(wpO.params.type, 'O', 'Group_WP constructor must uppercase o -> O');
    wpO.getParams().type.setValue('xx');
    assert.equal(wpO.params.type, 'XX', 'Group_WP type ParamChoice must auto-uppercase xx -> XX');
    wpO.getParams().type.setValue('o');
    assert.equal(wpO.params.type, 'O');
    assert.equal(wpO.getPresentation().preset, 'wallpaper:O');

    const spO4Table = sidePermutations(gO, cosetsToFoldPerms('bdac cadb bdac cadb', false), false);
    const cycO4 = analyzeCyclicShiftGroup(spO4Table, 4);
    assert.ok(cycO4, 'SubgroupTables G.4.5 (bdac cadb bdac cadb) must be detected as cyclic Z_4');
    assert.deepEqual(cycO4.order, [0, 1, 3, 2]);
    assert.deepEqual(cycO4.next,  [1, 3, 0, 2]);
    assert.deepEqual(cycO4.prev,  [2, 0, 3, 1]);
    assert.equal(isCyclicShiftGroup(spO4Table, 4), true);

    const spO4Klein = sidePermutations(gO, cosetsToFoldPerms('badc badc cdab cdab', false), false);
    assert.equal(analyzeCyclicShiftGroup(spO4Klein, 4), null, 'Klein-4 G.4.2 must NOT be detected as cyclic Z_4');

    const spO5Table = sidePermutations(gO, cosetsToFoldPerms('bdaec caebd bdaec caebd', false), false);
    assert.ok(analyzeCyclicShiftGroup(spO5Table, 5), 'SubgroupTables G.5.3 must be detected as cyclic Z_5');

    // Z_6 generated by <+2, +3> (neither generator alone is a 6-cycle), plus relabeled conjugate
    assert.ok(analyzeCyclicShiftGroup([[2, 3, 4, 5, 0, 1], [3, 4, 5, 0, 1, 2]], 6), '<+2,+3> generates transitive Z_6');
    const conj6 = [0, 2, 4, 1, 5, 3];
    const conj6Inv = conj6.reduce((inv, v, i) => { inv[v] = i; return inv; }, []);
    const relab = (p) => conj6Inv.map((_, k) => conj6[p[conj6Inv[k]]]);
    assert.ok(analyzeCyclicShiftGroup([relab([2, 3, 4, 5, 0, 1]), relab([3, 4, 5, 0, 1, 2])], 6), 'relabeled <+2,+3> generates transitive Z_6');
    // Non-transitive <+2> on 4 elements must be rejected
    assert.equal(analyzeCyclicShiftGroup([[2, 3, 0, 1]], 4), null, 'non-transitive <+2> on 4 elements is not Z_4');

    // Exact equivariance of reaction using analyzeCyclicShiftGroup next/prev on G.4.5
    const uG45 = [0.51, 0.24, 0.13, 0.37];
    const reactCyc = (u, c, alpha, next, prev) => {
        const S = u.reduce((a, v) => a + v, 0);
        return u.map((uk, k) => uk * (1 - uk - c * (S - uk) - alpha * (u[next[k]] - u[prev[k]])));
    };
    const rG45 = reactCyc(uG45, 1.25, 0.75, cycO4.next, cycO4.prev);
    for (const sigma of spO4Table) {
        const rPerm = reactCyc(sigma.map(i => uG45[i]), 1.25, 0.75, cycO4.next, cycO4.prev);
        for (let k = 0; k < 4; k++) approx(rPerm[k], rG45[sigma[k]], 1e-12, `G.4.5 Z_4 eq k=${k}`);
    }

    const bWP = estimateDomainBounds(g632);
    assert.ok(Number.isFinite(bWP.center[0]) && Number.isFinite(bWP.center[1]) && bWP.radius > 0.1);
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const bUHP = estimateDomainBounds(gKLx);
    assert.ok(bUHP.center[1] > 0.05, `UHP centroid must lie in y > 0, got y=${bUHP.center[1]}`);

    console.log('  PASS  1. isCyclicShiftGroup guard, default 632 cosets, and estimateDomainBounds (WP + UHP)');
}

// ── 2. Exact PDE algebra: VisualPDE equivalence, S_N / Z_N symmetry & bounds ─
{
    const reactionON = (u, c, alpha) => {
        const n = u.length;
        const S = u.reduce((acc, v) => acc + v, 0);
        return u.map((uk, k) => {
            const others = S - uk;
            const cyc = (n >= 3) ? alpha * (u[(k + 1) % n] - u[(k + n - 1) % n]) : 0;
            return uk * (1 - uk - c * others - cyc);
        });
    };

    // VisualPDE 3-species exact equivalence: du/dt = u(1 - u - a*v - b*w)
    const a = 2.0, b = 0.5;
    const c = (a + b) / 2;
    const alpha = (a - b) / 2;
    const u3 = [0.43, 0.27, 0.19];
    const rON = reactionON(u3, c, alpha);
    const rVP = [
        u3[0] * (1 - u3[0] - a * u3[1] - b * u3[2]),
        u3[1] * (1 - u3[1] - a * u3[2] - b * u3[0]),
        u3[2] * (1 - u3[2] - a * u3[0] - b * u3[1]),
    ];
    for (let k = 0; k < 3; k++) approx(rON[k], rVP[k], 1e-12, `VisualPDE eq k=${k}`);

    // Exact S_N equivariance for alpha = 0
    const u4 = [0.11, 0.48, 0.29, 0.07];
    const sigma = [2, 0, 3, 1];
    const rBase4 = reactionON(u4, 1.45, 0.0);
    const rPerm4 = reactionON(sigma.map(i => u4[i]), 1.45, 0.0);
    for (let k = 0; k < 4; k++) approx(rPerm4[k], rBase4[sigma[k]], 1e-12, `S_4 equivariance k=${k}`);

    // Exact Z_N equivariance for alpha != 0 (cyclic shift)
    const u5 = [0.31, 0.12, 0.44, 0.08, 0.23];
    const shift2 = [2, 3, 4, 0, 1];
    const rBase5 = reactionON(u5, 1.25, 0.75);
    const rShift5 = reactionON(shift2.map(i => u5[i]), 1.25, 0.75);
    for (let k = 0; k < 5; k++) approx(rShift5[k], rBase5[shift2[k]], 1e-12, `Z_5 equivariance k=${k}`);

    // Exact N = 1 reduction to Fisher-KPP
    approx(reactionON([0.37], 1.5, 0.75)[0], 0.37 * (1 - 0.37), 1e-12, 'N=1 Fisher-KPP');

    // Boundedness in [0, 1]^N & cyclic oscillation under multi-step explicit Euler
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    let state = [0.6, 0.25, 0.15];
    const dt = 0.08;
    const leaders = new Set();
    for (let step = 0; step < 300; step++) {
        const rhs = reactionON(state, c, alpha);
        state = state.map((v, k) => clamp01(v + dt * rhs[k]));
        for (const v of state) assert.ok(v >= 0 && v <= 1 && Number.isFinite(v), 'density must stay in [0, 1]');
        let best = 0;
        for (let k = 1; k < 3; k++) if (state[k] > state[best]) best = k;
        leaders.add(best);
    }
    assert.equal(leaders.size, 3, `RPS cyclic competition must cycle through all 3 species, saw ${[...leaders]}`);

    // Winner-take-all demixing for c = 1.5, alpha = 0
    let wta = [0.52, 0.31, 0.17];
    for (let step = 0; step < 250; step++) {
        const rhs = reactionON(wta, 1.5, 0.0);
        wta = wta.map((v, k) => clamp01(v + dt * rhs[k]));
    }
    assert.ok(wta[0] > 0.99 && wta[1] < 0.01 && wta[2] < 0.01, `expected winner-take-all [1,0,0], got ${wta}`);

    console.log('  PASS  2. VisualPDE eq, S_4/Z_5 equivariance, N=1 Fisher-KPP, RPS oscillation & WTA');
}

// ── 3. All 12 LV_programs shader assembly & structural checks ────────────────
{
    initFragments(lvFragments);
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
        'lvFoldLut',
        'lvStepScalar',
        'lvInitScalar',
        'lvStepLayers',
        'lvSymLayers',
        'lvSymLayersDirect',
        'lvInitLayers',
        'lvSplatLayer',
        'lvSplatScalar',
        'lvPreviewComposite',
        'lvDiagnostics',
    ];
    for (const name of names) {
        const prog = LV_programs.getProgram(mockGL, name);
        assert.ok(prog && prog.program, `LV_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mockGL.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must contain exactly one main(), got ${mains.length}`);

        if (name === 'lvFoldLut') {
            assert.ok(fs.includes('outGeom') && fs.includes('outPerm'), 'lvFoldLut must emit MRT outGeom/outPerm');
            assert.ok(fs.includes('#define NO_PLAIN_FOLD 1') && fs.includes('#define USE_GLOBAL_UPERM 1'));
        }
        if (name === 'symSampler') {
            assert.ok(!fs.includes('#define NO_PLAIN_FOLD 1'), 'symSampler calls plain iToFundamentalDomainSampler');
        }
        if (name === 'lvSymLayers') {
            assert.ok(fs.includes('#define USE_FOLD_GBUFFER 1'), 'lvSymLayers must use Fold G-Buffer');
        }
        if (name === 'lvSymLayersDirect') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1') && fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'lvStepLayers') {
            assert.ok(
                fs.includes('uCompetition') && fs.includes('uCyclicAsym') && fs.includes('uDiffusivity') && fs.includes('lvEvalDiffusionFactor'),
                'lvStepLayers must declare competition, cyclic, diffusivity, and conformal metric helpers',
            );
        }
        if (name === 'lvStepScalar') {
            assert.ok(fs.includes('c * (1.0 - c)'), 'lvStepScalar must implement Fisher-KPP reduction');
        }
    }
    console.log(`  PASS  3. All ${names.length} LV_programs compile cleanly with exact defines & single main()`);
}

// ── 4. FluidColorLayers / fieldSpecFromFluidLayers & S_N commutativity ───────
{
    const u3 = fluidColorLayersUniforms({ texture: 'tex', n: 3, valueGain: 1.0 });
    assert.equal(u3.uSliceCount, 1);
    const u5 = fluidColorLayersUniforms({ texture: 'tex', n: 5, valueGain: 1.0 });
    assert.equal(u5.uSliceCount, 2);

    const spec = fieldSpecFromFluidLayers({ texture: 'tex', n: 3, inks: 'mix', valueGain: 1.0 }, 'u_layers');
    assert.equal(spec.id, 'u_layers');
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
        gridSize: 256,
        createContext: (api) => createLotkaVolterraContext(api),
        workerFactory: makeLVWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('LotkaVolterraInitializer'),
            f.getObject('LotkaVolterraWorker'),
            f.getObject('LVSymmetrizationWorker'),
        ],
    });
    const ctx = pm.getSimContext();
    const g632 = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, LV_DEFAULT_PARAMS.symmetry.group.params);
        return m.getGroup();
    });
    pm.setGroup(g632);

    const [initW, simW, symW] = pm.getWorkers();
    assert.equal(initW.getClassName(), 'LotkaVolterraInitializer');
    assert.equal(simW.getClassName(), 'LotkaVolterraWorker');
    assert.equal(symW.getClassName(), 'LVSymmetrizationWorker');

    // Default startup: 632 index-3 cyclic RPS active
    assert.equal(ctx.isColorSymActive(), true);
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, true);
    assert.equal(pm.usesFluidColorLayers(), true);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('Z_3 RPS'), 'default regimeInfo must report Z_3 RPS');

    // Switch to non-cyclic *632 index-3 -> alpha must be gated to 0
    const gs632 = quiet(() => { const m = new Group_WP(); m.params.type = '*632'; return m.getGroup(); });
    pm.setGroup(gs632);
    symW.getParams().cosets.setValue('acb acb bac');
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, false);
    simW.updateRegimeInfo();
    assert.ok(simW.getParams().regimeInfo.getValue().includes('α gated to 0'), 'non-cyclic *632 must gate alpha to 0');

    // Preset regime switching
    simW.getParams().preset.setValue('Winner-Take-All (S_N, c=1.5)');
    assert.equal(simW.getParams().competition.getValue(), LV_REGIME_PRESETS['Winner-Take-All (S_N, c=1.5)'].competition);
    assert.equal(simW.getParams().cyclicAsym.getValue(), 0.0);

    // Off disables cleanly with zero layer buffers
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 1);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getFluidColorLayers(), null);
    assert.equal(pm.usesFluidColorLayers(), false);

    // Visualization manager defaults to VisualizationField (inks: mix, valueGain: 1.0)
    const vm = makeLVVisualizationManager();
    const field = vm.getLayer('field');
    assert.ok(field && field.enabled, 'VisualizationField must be enabled by default');
    assert.equal(field.getParams().inks.getValue(), 'mix');
    assert.equal(field.getParams().valueGain.getValue(), 1.0);
    assert.ok(vm.getLayers().some(l => l.getClassName() === 'VisualizationColorTiles'));
    assert.ok(vm.getLayers().some(l => l.getClassName() === 'VisualizationColormap'));

    // Visual styling lives on VisualizationField, not LVSymmetrizationWorker
    const symKeys = Object.keys(symW.getParams());
    for (const movedKey of ['inks', 'valueGain', 'paperColor', 'colorMask', 'palette']) {
        assert.ok(!symKeys.includes(movedKey), `LVSymmetrizationWorker must not own '${movedKey}'`);
    }

    // Legacy SymmetrizationWorker remains available in factory
    const factory = makeLVWorkerFactory(() => null, () => null, () => g632, () => [], () => ctx);
    assert.equal(factory.getObject('SymmetrizationWorker').getClassName(), 'SymmetrizationWorker');

    // Regression: setGroup/setGroupTables during loading must NOT overwrite preset cosets
    const mockTables = { current: () => ({ data: { subgroups: [{ index: 2, cosets: 'ba ba ba' }] } }) };
    const ctxLoad = createLotkaVolterraContext({ isLoading: () => true });
    const symLoad = makeLVWorkerFactory(() => null, () => null, () => g632, () => [], () => ctxLoad).getObject('LVSymmetrizationWorker');
    symLoad.setGroupTables(mockTables);
    symLoad.getParams().cosets.setValue('acb acb bac');
    symLoad.setGroup(gs632);
    assert.equal(symLoad.getParams().cosets.getValue(), 'acb acb bac', 'isLoading() must prevent pickDefaultSubgroupIfEmpty from clobbering preset cosets');

    // Regression: wp_2222 (4 gens, 2 colors) -> wp_632 (3 gens, 3 colors) switch
    // When PipelineManager.setParamsMap finishes, mGroup/mGroupTables can briefly still be
    // the previous 4-generator group while cosets is already 'abc bca cab'. Even with
    // isLoading() === false, non-empty cosets must NOT be overwritten before setGroup(632).
    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    const staleTables4 = {
        state: 'ready',
        current: () => ({
            state: 'ready',
            key: '333 | a b c d | a^3, b^3, a*c, b*d, (a*d)^3',
            namer: { hasNames: () => true, nameOf: (e) => e?.subgroup || '3#1', indexOfName: () => null, entryByName: () => null },
            data: {
                maxIndex: 12,
                countPerIndex: [{ index: 3, count: 1 }],
                subgroups: [{ index: 3, subgroup: '3#1', cosets: 'abc bca abc cab' }],
            },
        }),
    };
    let loadingFlag = false;
    const ctxSwitch = createLotkaVolterraContext({ isLoading: () => loadingFlag });
    const symSwitch = makeLVWorkerFactory(() => null, () => null, () => g2222, () => [], () => ctxSwitch).getObject('LVSymmetrizationWorker');
    symSwitch.setGroup(g2222);
    symSwitch.setGroupTables(staleTables4);
    symSwitch.getParams().cosets.setValue('ba ba ba ba');
    assert.equal(ctxSwitch.getLayerCount(), 2);

    // Incoming 632 preset applies params while group is still 2222 (loading true -> false)
    loadingFlag = true;
    symSwitch.getParams().cosets.setValue('abc bca cab');
    symSwitch.setGroup(g2222);
    loadingFlag = false;
    symSwitch.setGroup(g2222);
    symSwitch.setGroupTables(staleTables4);
    assert.equal(symSwitch.getParams().cosets.getValue(), 'abc bca cab', 'stale 4-gen group must not clobber 3-word cosets');

    // Deferred prepareGroupData() now delivers 632
    symSwitch.setGroup(g632);
    assert.equal(symSwitch.getParams().cosets.getValue(), 'abc bca cab');
    assert.equal(ctxSwitch.isColorSymActive(), true);
    assert.equal(ctxSwitch.getLayerCount(), 3);
    assert.equal(ctxSwitch.getColorSymState().isCyclic, true);

    console.log('  PASS  5. PipelineManager + workers, alpha gating, regime presets, loading guard & visualization stack');
}

// ── 6. LVBrushTool Unit Smoke Test ───────────────────────────────────────────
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

    const tool = createLVBrushTool({
        simContext: mockSimCtx,
        propertiesChanged: () => {},
        repaint: () => { calls.repaints++; },
    });
    assert.equal(tool.name, 'lvBrush');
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
    assert.deepEqual(calls.edits, [['begin', 'LV species brush'], ['end']]);

    tool.runRandomSeeds();
    assert.equal(calls.splats.length, 4);
    assert.deepEqual(calls.splats.slice(1).map(s => s.layerIndex), [0, 1, 2]);

    tool.clearLayers();
    assert.equal(calls.clears, 1);

    console.log('  PASS  6. LVBrushTool keys, erase, radius, undo brackets, random seeds & clear');
}

// ── 7. TEXTURE_2D_ARRAY packing, RGBA16F fallback, resize, .json.bin & undo ─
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

    // Slice counts across N = 2, 3, 4, 5, 12, 24
    const mock = makeMockGL();
    const mainBuf = { width: W, height: H };
    const ctx = createLotkaVolterraContext({});
    ctx.init({ gl: mock.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    for (const [n, wantS] of [[2, 1], [3, 1], [4, 1], [5, 2], [12, 3], [24, 6]]) {
        ctx.setColorSymState({ active: true, n, cosets: `c${n}`, placement: 0 });
        assert.equal(ctx.getLayersBuffer().sliceCount, wantS, `N=${n} must pack into S=${wantS} slices`);
        assert.equal(ctx.getLayersBuffer().internalFormat, mock.gl.RGBA32F);
    }

    // RGBA16F fallback when OES_texture_float_linear is missing
    const mockHalf = makeMockGL();
    const ctxHalf = createLotkaVolterraContext({});
    ctxHalf.init({ gl: mockHalf.gl, ext: { supportLinearFiltering: false } }, mainBuf);
    ctxHalf.setColorSymState({ active: true, n: 4, cosets: 'c4', placement: 0 });
    assert.equal(ctxHalf.getLayersBuffer().internalFormat, mockHalf.gl.RGBA16F, 'must fall back to RGBA16F');
    assert.equal(ctxHalf.getLayersBuffer().type, mockHalf.gl.HALF_FLOAT);

    // Seed N=5 backing store & test captureAuxSnapshot/restoreAuxSnapshot
    ctx.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    const layers = ctx.getLayersBuffer();
    for (let s = 0; s < S; s++) mock.texStore.get(layers.readTex).slices[s].set(expectedU.subarray(s * sliceLen, (s + 1) * sliceLen));
    const snap = ctx.captureAuxSnapshot();
    assert.equal(snap.layerCount, N);
    mock.texStore.get(layers.readTex).slices[0].fill(0);
    ctx.restoreAuxSnapshot(snap);
    assert.deepEqual(Array.from(mock.texStore.get(layers.readTex).slices[0]), Array.from(expectedU.subarray(0, sliceLen)));

    // Binary .json.bin save & load round-trip
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return { async createWritable() { const c = []; return { async write(d) { c.push(d); }, async close() { files.set(name, c[0]); } }; } };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({ name: 'lv_rt_test', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await doc.writeParamsTo(mockFolder, 'lv_rt_test');
    const jsonDoc = JSON.parse(files.get('lv_rt_test.json'));
    const rawBin = files.get('lv_rt_test.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    assert.ok(jsonDoc.params.auxBuffers.lvSpeciesLayers.data.binaryData);
    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // (a) Pre-init pending queue
    const mockPre = makeMockGL();
    const ctxPre = createLotkaVolterraContext({});
    ctxPre.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    doc.beginLoad(loader);
    try { ctxPre.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockPre.uploaded.length, 0);
    ctxPre.init({ gl: mockPre.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    assert.equal(mockPre.uploaded.length, 2, 'must upload read & write species arrays on init');
    assert.deepEqual(Array.from(mockPre.uploaded[0].data), Array.from(expectedU));

    // (b) Live load restores UNPACK_FLIP_Y_WEBGL=true
    const mockLive = makeMockGL();
    mockLive.setFlipY(true);
    const ctxLive = createLotkaVolterraContext({});
    ctxLive.init({ gl: mockLive.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxLive.setColorSymState({ active: true, n: N, cosets: 'dummy5', placement: 0 });
    doc.beginLoad(loader);
    try { ctxLive.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockLive.uploaded[0].flipYAtUpload, false);
    assert.equal(mockLive.getFlipY(), true);

    // (c) Color-count resize 5 -> 3 preserves species 0..2 & zeroes dropped channel 3
    ctx.setColorSymState({ active: true, n: 3, cosets: 'dummy3', placement: 0 });
    assert.equal(ctx.getLayersBuffer().sliceCount, 1);
    const after3 = mock.texStore.get(ctx.getLayersBuffer().readTex).slices[0];
    approx(after3[0], expectedU[0], 1e-6, 'u0 preserved on 5->3');
    approx(after3[2], expectedU[2], 1e-6, 'u2 preserved on 5->3');
    assert.equal(after3[3], 0, 'dropped channel 3 zeroed on 5->3');

    // (d) Disabling disposes aux GPU textures cleanly
    const delBefore = mock.deleted.length;
    ctx.setColorSymState(null);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.ok(mock.deleted.length >= delBefore + 2, 'must delete read/write species arrays');

    // (e) Queued aux data (layerCount=3) survives transient null state during group switch
    const mockSw = makeMockGL();
    const ctxSw = createLotkaVolterraContext({});
    ctxSw.init({ gl: mockSw.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxSw.setColorSymState({ active: true, n: 2, cosets: 'ba ba ba ba', placement: 0 });
    doc.beginLoad(loader);
    try {
        ctxSw.setAuxBufferData({ lvSpeciesLayers: { ...jsonDoc.params.auxBuffers.lvSpeciesLayers, layerCount: 3, sliceCount: 1 } });
    } finally { doc.endLoad(); }
    assert.equal(mockSw.uploaded.length, 0, 'mismatched layerCount must queue in mPendingAux');
    ctxSw.setColorSymState(null);
    assert.equal(mockSw.uploaded.length, 0, 'transient null state must not drop mPendingAux');
    ctxSw.setColorSymState({ active: true, n: 3, cosets: 'abc bca cab', placement: 0 });
    assert.equal(mockSw.uploaded.length, 2, 'queued 3-color aux must upload to read/write arrays once 632 arrives');
    approx(mockSw.uploaded[0].data[0], expectedU[0], 1e-6, 'uploaded 3-color aux preserves values');

    console.log('  PASS  7. TEXTURE_2D_ARRAY packing (N=2..24), RGBA16F fallback, undo, .json.bin, resize & disposal');
}

// ── 8. Local HTML / CSS link & asset integrity ───────────────────────────────
{
    const htmlFiles = [
        'apps/symsim/lotka_volterra/index.html',
        'apps/symsim/lotka_volterra/symsim_lotka_volterra_wp.html',
        'apps/symsim/lotka_volterra/symsim_lotka_volterra_thumb_wp.html',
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
        'apps/symsim/lotka_volterra/css/main.css',
        'apps/symsim/lotka_volterra/css/index.css',
        'apps/symsim/lotka_volterra/css/thumbnails.css',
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
    console.log('  PASS  8. Local HTML/CSS link & asset integrity inside apps/symsim/lotka_volterra/');
}

// ── 9. Curated Wallpaper presets manifest & thumbnails validation ────────────
{
    const presetNames = String(wpPresets || '')
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
    assert.equal(presetNames.length, 9, `expected 9 wallpaper presets, got ${presetNames.length}`);

    for (const file of presetNames) {
        const jsonPath = join(ROOT, 'apps/symsim/lotka_volterra/presets/wp', file);
        const pngPath  = jsonPath + '.png';
        assert.equal(existsSync(jsonPath), true, `missing preset JSON: ${file}`);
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
        const symW = workers.find(w => w.className === 'LVSymmetrizationWorker');
        const simW = workers.find(w => w.className === 'LotkaVolterraWorker');
        assert.ok(symW && simW, `${file}: must include LotkaVolterraWorker & LVSymmetrizationWorker`);
        assert.equal(symW.params.colorMode, 'subgroup', `${file}: colorMode must be subgroup`);

        const gNode = pdoc.params.symmetry.group;
        const g = quiet(() => {
            const m = new Group_WP();
            Object.assign(m.params, gNode.params || {});
            return m.getGroup();
        });
        assert.deepEqual(cosetTableProblems({ group: g, cosets: symW.params.cosets }), [], `${file}: invalid cosets "${symW.params.cosets}"`);

        if ((simW.params.cyclicAsym || 0) !== 0) {
            const sp = sidePermutations(g, cosetsToFoldPerms(symW.params.cosets, false), false);
            assert.equal(isCyclicShiftGroup(sp, sp[0].length), true, `${file}: cyclicAsym != 0 requires cyclic Z_N quotient`);
        }
    }
    assert.equal(existsSync(join(ROOT, 'apps/symsim/lotka_volterra/img/tmb_wp.png')), true, 'img/tmb_wp.png must exist');
    console.log(`  PASS  9. All ${presetNames.length} curated wallpaper presets & 256x256 PNG thumbnails valid`);
}

console.log('\ntests/symsim/lotka_volterra_color_sym.mjs: ALL PASSED');
