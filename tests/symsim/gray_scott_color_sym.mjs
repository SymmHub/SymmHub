/*
  tests/symsim/gray_scott_color_sym.mjs — Automated verification for
  Shared-Substrate & Phase-Twist Color-Symmetric Gray-Scott (Families 1, 3, 4):

    1. Cyclic shift guard (isCyclicShiftGroup) & estimateDomainBounds (Wallpaper + UHP)
    2. All 24 GS_programs shader assembly (GLSL ES 3.00, single main(), defines)
    3. FluidColorLayers valueGain extension & exact S_N commutativity (light/mix/print)
    4. GrayScottContext + workers integration (zero overhead OFF, S=ceil(N/4),
       disposal, legacy SymmetrizationWorker compat, PickTool formatSample/onPick)
    5. GSColorBrushTool smoke test (keys 1..9, E erase, [ ] radius, B random seeds, undo)
    6. Binary .json.bin (gsVLayers + gsULayers), pre-init queue, flipY restore & base64
    7. All 8 curated subgroup color-symmetry presets validation (schema, cosets, cyclic, UHP)
    8. Phase 3 resolveDihedralCharacter (Z_2, Z_3, D_3 on *632, Klein V_4 rejected) & twist algebra
    9. Phase 3 GrayScottContext + worker (1-buffer mPhaseBuffer, gsPhaseBuffer .json.bin, 4 presets)
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
    location: { search: '', hash: '', pathname: '/apps/symsim/gray_scott/symsim_gray_scott_color.html' },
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
    Group_KLM,
    Group_KLx,
    Group_KLMN,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
} = await import('../../lib/grouplib/grouplib.js');

const {
    FLUID_INK_MODES,
    fluidColorLayersUniforms,
    fluidColorCompositeCPU,
    detectHalfPlaneModel,
    initFragments,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const { BinaryLoader, getDocumentHandler } = await import('../../lib/uilib/uilib.js');

const {
    GS_programs,
    gsFragments,
    createGrayScottContext,
    createGSColorBrushTool,
    isCyclicShiftGroup,
    resolveDihedralCharacter,
    estimateDomainBounds,
    makeGSWorkerFactory,
    makeGSVisualizationManager,
    GrayScottUpgradeData,
} = await import('../../apps/symsim/gray_scott/js/modules.js');

const origLog = console.log;
const origWarn = console.warn;
const quiet = (fn) => {
    console.log = () => {};
    console.warn = () => {};
    try { return fn(); } finally { console.log = origLog; console.warn = origWarn; }
};

function approx(a, b, eps = 1e-9, msg = '') {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${a} ≈ ${b} (diff ${Math.abs(a - b)})`);
}

console.log('=== Gray-Scott Color Symmetry Verification Suite ===\n');

// ── 1. Cyclic shift guard & domain bounds ────────────────────────────────────
{
    const mkWP = (type) => quiet(() => { const m = new Group_WP(); m.params.type = type; return m.getGroup(); });
    const g632 = mkWP('632');
    assert.equal(isCyclicShiftGroup(sidePermutations(g632, cosetsToFoldPerms('abc bca cab', false), false), 3), true);
    const g333 = mkWP('333');
    assert.equal(isCyclicShiftGroup(sidePermutations(g333, cosetsToFoldPerms('bca bca cab cab', false), false), 3), true);
    const gs632 = mkWP('*632');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs632, cosetsToFoldPerms('acb acb bac', false), false), 3), false);
    const gs442 = mkWP('*442');
    assert.equal(isCyclicShiftGroup(sidePermutations(gs442, cosetsToFoldPerms('abdc bacd cdab', false), false), 4), false);
    const g2222 = mkWP('2222');
    assert.equal(isCyclicShiftGroup(sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false), 2), false);

    const bWP = estimateDomainBounds(g2222);
    assert.ok(Math.abs(bWP.center[0]) < 0.3 && Math.abs(bWP.center[1]) < 0.3 && bWP.radius > 0.1);
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const bUHP = estimateDomainBounds(gKLx);
    assert.ok(bUHP.center[1] > 0.05, `UHP centroid must lie in y > 0, got y=${bUHP.center[1]}`);

    console.log('  PASS  1. isCyclicShiftGroup guard and estimateDomainBounds (Wallpaper + UHP)');
}

// ── 2. All 24 GS_programs shader assembly & compilation ──────────────────────
{
    initFragments(gsFragments);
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
        'gsSimulation', 'gsNoise1', 'symSampler', 'symNoise',
        'gsFoldLut', 'gsStepULayers', 'gsStepVLayers',
        'gsSymULayers', 'gsSymVLayers', 'gsSymULayersDirect', 'gsSymVLayersDirect',
        'gsInitULayers', 'gsInitVLayers', 'gsSplatULayer', 'gsSplatVLayer',
        'gsPreviewComposite', 'gsDiagnostics',
        'gsStepPhaseTwist', 'gsSymPhaseTwist', 'gsSymPhaseTwistDirect',
        'gsInitPhaseTwist', 'gsSplatPhaseTwist', 'gsPreviewPhaseTwist',
        'gsDiagnosticsPhaseTwist',
    ];
    assert.equal(names.length, 24, 'expected 24 GS_programs');
    for (const name of names) {
        const prog = GS_programs.getProgram(mockGL, name);
        assert.ok(prog && prog.program, `GS_programs.${name} must compile`);
        const fs = prog.program.shaders.find(s => s.type === mockGL.FRAGMENT_SHADER)?.source || '';
        assert.ok(fs.includes('#version 300 es'), `${name} FS must be GLSL ES 3.00`);
        const mains = fs.match(/\bvoid\s+main\s*\(/g) || [];
        assert.equal(mains.length, 1, `${name} FS must contain exactly one main(), got ${mains.length}`);

        if (name === 'gsFoldLut') {
            assert.ok(fs.includes('outGeom') && fs.includes('outPerm'), 'gsFoldLut must emit MRT outGeom/outPerm');
            assert.ok(fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'gsSymULayersDirect') {
            assert.ok(!fs.includes('#define NO_PLAIN_FOLD 1'), 'gsSymULayersDirect calls plain iToFundamentalDomainSampler');
        }
        if (name === 'gsSymVLayersDirect') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1') && fs.includes('#define NO_PLAIN_FOLD 1'));
        }
        if (name === 'gsStepVLayers') {
            assert.ok(fs.includes('uMiscibility') && fs.includes('uCrossInhib') && fs.includes('uCyclicAsym'));
        }
        if (name === 'gsSymPhaseTwist') {
            assert.ok(fs.includes('#define USE_FOLD_GBUFFER 1'), 'gsSymPhaseTwist must use Fold G-Buffer');
        }
        if (name === 'gsSymPhaseTwistDirect') {
            assert.ok(fs.includes('#define USE_GLOBAL_UPERM 1') && fs.includes('#define NO_PLAIN_FOLD 1'),
                'gsSymPhaseTwistDirect must define USE_GLOBAL_UPERM and NO_PLAIN_FOLD');
        }
        if (name === 'gsStepPhaseTwist') {
            assert.ok(
                fs.includes('uResonanceOrder') && fs.includes('uAlphaDisp') && fs.includes('uBetaDisp') && fs.includes('uDetuning'),
                'gsStepPhaseTwist must declare resonance and dispersion uniforms',
            );
        }
    }
    console.log(`  PASS  2. All ${names.length} GS_programs compile cleanly with exact defines & single main()`);
}

// ── 3. FluidColorLayers valueGain & exact S_N commutativity ──────────────────
{
    const uDef = fluidColorLayersUniforms({ texture: 'tex', n: 3 });
    assert.equal(uDef.uValueGain, 1.0, 'default valueGain must remain 1.0 for Navier-Stokes');
    assert.equal(uDef.uSliceCount, 1, '3 real layers pack into 1 slice');

    const uGs = fluidColorLayersUniforms({ texture: 'tex', n: 5, valueGain: 3.0 });
    assert.equal(uGs.uValueGain, 3.0);
    assert.equal(uGs.uSliceCount, 2, '5 real layers pack into 2 slices');

    const V = [0.28, 0.14, 0.06, 0.22];
    const perm = [2, 0, 3, 1];
    const sigma = [3, 1, 0, 2];
    const palette = [
        [1.0, 0.25, 0.42],
        [0.0, 0.85, 1.0],
        [0.98, 0.82, 0.22],
        [0.35, 0.90, 0.45],
    ];
    for (const inks of FLUID_INK_MODES) {
        const opt = { inks, colors: palette, valueGain: 3.0, paper: [0.97, 0.95, 0.91, 1.0] };
        const a = fluidColorCompositeCPU(V, perm, opt);
        const b = fluidColorCompositeCPU(sigma.map(i => V[i]), sigma.map(i => perm[i]), opt);
        for (let ch = 0; ch < 4; ch++) approx(a[ch], b[ch], 1e-12, `commutativity ${inks} ch=${ch}`);
    }
    const baseOut = fluidColorCompositeCPU([0.25, 0, 0], [0, 1, 2], { inks: 'light', colors: palette.slice(0, 3), valueGain: 1.0 });
    const gainOut = fluidColorCompositeCPU([0.25, 0, 0], [0, 1, 2], { inks: 'light', colors: palette.slice(0, 3), valueGain: 3.0 });
    assert.ok(gainOut[3] > baseOut[3] * 2.5, 'valueGain=3.0 must boost V=0.25 coverage strongly');

    console.log('  PASS  3. FluidColorLayers valueGain (default 1.0) & S_N commutativity across light/mix/print');
}

// ── 4. PipelineManager + Workers Integration & Zero-Overhead OFF Path ────────
{
    const pm = PipelineManager({
        gridSize: 256,
        createContext: (api) => createGrayScottContext(api),
        workerFactory: makeGSWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GrayScottInitializer'),
            f.getObject('GrayScottWorker'),
            f.getObject('GSSymmetrizationWorker'),
        ],
    });
    const ctx = pm.getSimContext();
    assert.ok(ctx, 'PipelineManager must attach GrayScottContext');
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getSubstrateBuffer(), null);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getFluidColorLayers(), null);
    assert.equal(pm.usesFluidColorLayers(), false);

    // Enable subgroup color symmetry on 2222
    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    pm.setGroup(g2222);

    const [initW, simW, symW] = pm.getWorkers();
    assert.equal(initW.getClassName(), 'GrayScottInitializer');
    assert.equal(simW.getClassName(), 'GrayScottWorker');
    assert.equal(symW.getClassName(), 'GSSymmetrizationWorker');

    symW.getParams().cosets.setValue('ba ba ba ba');
    symW.getParams().colorMode.setValue('subgroup');
    assert.equal(ctx.isColorSymActive(), true);
    assert.equal(ctx.getLayerCount(), 2);
    assert.equal(pm.usesFluidColorLayers(), true);

    // 632 index-3 cyclic enables RPS
    const g632 = quiet(() => { const m = new Group_WP(); m.params.type = '632'; return m.getGroup(); });
    pm.setGroup(g632);
    symW.getParams().cosets.setValue('abc bca cab');
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, true);

    // Back to off disables cleanly
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 1);
    assert.equal(pm.usesFluidColorLayers(), false);

    // Visualization manager defaults to unified VisualizationField (+ colormap/image available)
    const vm = makeGSVisualizationManager();
    const layerClasses = vm.getLayers().map(l => l.getClassName());
    assert.ok(layerClasses.includes('VisualizationField'));
    assert.ok(layerClasses.includes('VisualizationColormap'));
    assert.ok(layerClasses.includes('VisualizationImage'));
    assert.ok(layerClasses.includes('VisualizationColorTiles'));
    assert.equal(vm.getLayer('field').enabled, true);

    // Phase 5: visual styling params live on VisualizationField, not GSSymmetrizationWorker
    const symParamKeys = Object.keys(symW.getParams());
    for (const movedKey of ['inks', 'valueGain', 'waveMode', 'waveFreq', 'phaseOffset', 'paperColor', 'colorMask', 'palette']) {
        assert.ok(!symParamKeys.includes(movedKey), `GSSymmetrizationWorker must no longer own '${movedKey}'`);
    }
    const fieldParamKeys = Object.keys(vm.getLayer('field').getParams());
    for (const movedKey of ['inks', 'valueGain', 'waveMode', 'waveFreq', 'phaseOffset', 'paperColor', 'colorMask', 'palette']) {
        assert.ok(fieldParamKeys.includes(movedKey), `VisualizationField must own '${movedKey}'`);
    }

    // Legacy SymmetrizationWorker remains available in factory
    const factory = makeGSWorkerFactory(() => null, () => null, () => g2222, () => [], () => ctx);
    const legacy = factory.getObject('SymmetrizationWorker');
    assert.equal(legacy.getClassName(), 'SymmetrizationWorker');

    console.log('  PASS  4. GrayScottContext, workers pipeline, visualization stack & legacy SymmetrizationWorker');
}

// ── 5. GSColorBrushTool Unit Smoke Test ──────────────────────────────────────
{
    const calls = { splats: [], edits: [], clears: 0, dirty: 0, notify: 0, repaints: 0, activeClass: 0 };
    let onClassCb = null;
    const mockSimCtx = {
        isColorSymActive: () => true,
        getColorSymState: () => ({ n: 3, paletteHex: ['#ff4d6d', '#00e5ff', '#ffd166'] }),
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

    const tool = createGSColorBrushTool({
        simContext: mockSimCtx,
        propertiesChanged: () => {},
        repaint: () => { calls.repaints++; },
    });
    assert.equal(tool.name, 'gsColorBrush');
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
    assert.deepEqual(calls.edits, [['begin', 'GS color brush'], ['end']]);

    tool.runRandomSeeds();
    assert.equal(calls.splats.length, 4);
    assert.deepEqual(calls.splats.slice(1).map(s => s.layerIndex), [0, 1, 2]);

    tool.clearLayers();
    assert.equal(calls.clears, 1);

    console.log('  PASS  5. GSColorBrushTool keys, erase, radius, undo brackets, random seeds & clear');
}

// ── 6. Binary .json.bin (gsVLayers + gsULayers), resize preservation & base64 ─
{
    const W = 4, H = 4, N = 5, S = 2; // 5 real activators -> 2 slices of RGBA32F
    const sliceLen = W * H * 4;
    const expectedV = new Float32Array(sliceLen * S);
    const expectedU = new Float32Array(W * H * 2);
    for (let i = 0; i < expectedV.length; i++) expectedV[i] = Math.abs(Math.sin(i * 0.29)) * 0.4;
    for (let i = 0; i < W * H; i++) { expectedU[2 * i] = 0.6 + 0.02 * i; expectedU[2 * i + 1] = 0.2; }

    const makeMockGL = () => {
        let flipY = false;
        let texSeq = 1;
        let fboSeq = 1;
        let boundDraw = null;
        let boundTex2D = null;
        let boundArr = null;
        const texStore = new Map();
        const fboMap = new Map();
        const uploadedV = [];
        const uploadedU = [];
        const deleted = [];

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
            createTexture: () => { const t = { id: texSeq++ }; texStore.set(t, { slices: [], w: 0, h: 0 }); return t; },
            deleteTexture: (t) => { deleted.push(t); texStore.delete(t); },
            createFramebuffer: () => ({ id: fboSeq++ }),
            deleteFramebuffer: (f) => { fboMap.delete(f); },
            activeTexture() {},
            bindTexture(target, t) { if (target === gl.TEXTURE_2D_ARRAY) boundArr = t; else boundTex2D = t; },
            texParameteri() {},
            texImage2D(target, lvl, ifmt, w, h) {
                const info = texStore.get(boundTex2D);
                if (info) { info.w = w; info.h = h; info.slices = [new Float32Array(w * h * 4)]; }
            },
            texSubImage2D(target, lvl, x, y, w, h, fmt, type, data) {
                uploadedU.push({ data: new Float32Array(data), flipYAtUpload: flipY });
                const info = texStore.get(boundTex2D);
                if (info && info.slices[0]) {
                    for (let i = 0; i < w * h; i++) {
                        info.slices[0][i * 4] = data[i * 2];
                        info.slices[0][i * 4 + 1] = data[i * 2 + 1];
                    }
                }
            },
            texImage3D(target, lvl, ifmt, w, h, d) {
                const info = texStore.get(boundArr);
                if (info) { info.w = w; info.h = h; info.slices = Array.from({ length: d }, () => new Float32Array(w * h * 4)); }
            },
            texSubImage3D(target, lvl, x, y, z, w, h, d, fmt, type, data) {
                uploadedV.push({ data: new Float32Array(data), d, flipYAtUpload: flipY });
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
        return { gl, uploadedV, uploadedU, texStore, deleted, getFlipY: () => flipY, setFlipY: (v) => { flipY = !!v; } };
    };

    const mock = makeMockGL();
    const mainBuf = { width: W, height: H };
    const ctx = createGrayScottContext({});
    ctx.init({ gl: mock.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctx.setColorSymState({ active: true, n: N, cosets: 'dummy', placement: 0 });

    // Seed U & V backing store
    const vBuf = ctx.getLayersBuffer();
    const uBuf = ctx.getSubstrateBuffer();
    assert.equal(vBuf.sliceCount, 2, 'N=5 packs into S=2 slices');
    for (let s = 0; s < S; s++) mock.texStore.get(vBuf.readTex).slices[s].set(expectedV.subarray(s * sliceLen, (s + 1) * sliceLen));
    const uRgba = mock.texStore.get(uBuf.read.texture).slices[0];
    for (let i = 0; i < W * H; i++) { uRgba[i * 4] = expectedU[2 * i]; uRgba[i * 4 + 1] = expectedU[2 * i + 1]; }

    // Binary .json.bin save
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return { async createWritable() { const c = []; return { async write(d) { c.push(d); }, async close() { files.set(name, c[0]); } }; } };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({ name: 'gs_rt_test', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await doc.writeParamsTo(mockFolder, 'gs_rt_test');
    const jsonDoc = JSON.parse(files.get('gs_rt_test.json'));
    const rawBin = files.get('gs_rt_test.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    assert.ok(jsonDoc.params.auxBuffers.gsVLayers.data.binaryData);
    assert.ok(jsonDoc.params.auxBuffers.gsULayers.data.binaryData);

    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // (a) Pre-init pending queue
    const mockPre = makeMockGL();
    const ctxPre = createGrayScottContext({});
    doc.beginLoad(loader);
    try { ctxPre.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockPre.uploadedV.length, 0);
    ctxPre.init({ gl: mockPre.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    assert.equal(mockPre.uploadedV.length, 2, 'must upload read & write V arrays on init');
    assert.equal(mockPre.uploadedU.length, 2, 'must upload read & write U buffers on init');
    assert.deepEqual(Array.from(mockPre.uploadedV[0].data), Array.from(expectedV));
    assert.deepEqual(Array.from(mockPre.uploadedU[0].data), Array.from(expectedU));

    // (b) Live load preserves UNPACK_FLIP_Y_WEBGL=true
    const mockLive = makeMockGL();
    mockLive.setFlipY(true);
    const ctxLive = createGrayScottContext({});
    ctxLive.init({ gl: mockLive.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxLive.setColorSymState({ active: true, n: N, cosets: 'dummy', placement: 0 });
    doc.beginLoad(loader);
    try { ctxLive.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockLive.uploadedV[0].flipYAtUpload, false);
    assert.equal(mockLive.getFlipY(), true);

    // (c) Color-count resize 5 -> 3 -> 2 preserves layers 0..1 and U
    ctx.setColorSymState({ active: true, n: 3, cosets: 'dummy3', placement: 0 });
    assert.equal(ctx.getLayersBuffer().sliceCount, 1);
    const after3 = mock.texStore.get(ctx.getLayersBuffer().readTex).slices[0];
    approx(after3[0], expectedV[0], 1e-6, 'V0 preserved on 5->3');
    approx(after3[2], expectedV[2], 1e-6, 'V2 preserved on 5->3');
    assert.equal(after3[3], 0, 'dropped channel 3 zeroed on 5->3');

    // (d) Disabling disposes all aux GPU textures
    const delBefore = mock.deleted.length;
    ctx.setColorSymState(null);
    assert.equal(ctx.getLayersBuffer(), null);
    assert.equal(ctx.getSubstrateBuffer(), null);
    assert.ok(mock.deleted.length >= delBefore + 4, 'must delete read/write V arrays and read/write U buffers');

    console.log('  PASS  6. .json.bin round-trip (gsVLayers + gsULayers), pre-init queue, flipY, resize & disposal');
}

// ── 7. Curated Color-Symmetry Presets Validation ─────────────────────────────
{
    const presetSpecs = [
        { file: 'wp_2222_2color_mazes.json',         cls: Group_WP,  expectUhp: false },
        { file: 'wp_s632_3color_kaleidoscope.json',  cls: Group_WP,  expectUhp: false },
        { file: 'wp_632_3color_rps_mazes.json',      cls: Group_WP,  expectUhp: false },
        { file: 'wp_333_3color_manakov.json',        cls: Group_WP,  expectUhp: false },
        { file: 'wp_s442_4color_print_coral.json',   cls: Group_WP,  expectUhp: false },
        { file: 'wp_442_2color_uskate.json',         cls: Group_WP,  expectUhp: false },
        { file: 'klm_444_2color_disk.json',          cls: Group_KLM, expectUhp: false },
        { file: 'klmn_nmx_uhp_3color.json',          cls: Group_KLx, expectUhp: true  },
    ];
    for (const { file, cls, expectUhp } of presetSpecs) {
        const full = join(ROOT, 'apps/symsim/gray_scott/presets/color', file);
        const doc = JSON.parse(readFileSync(full, 'utf8'));
        const gNode = doc.params.symmetry.group;
        const workers = doc.params.pattern.patternParams.params.workers.params.children;
        const symW = workers.find(w => w.className === 'GSSymmetrizationWorker');
        const simW = workers.find(w => w.className === 'GrayScottWorker');
        assert.ok(symW && simW, `${file}: must have GrayScottWorker & GSSymmetrizationWorker`);
        assert.equal(symW.params.colorMode, 'subgroup');

        const g = quiet(() => { const m = new cls(); Object.assign(m.params, gNode.params || {}); return m.getGroup(); });
        const problems = cosetTableProblems({ group: g, cosets: symW.params.cosets });
        assert.deepEqual(problems, [], `${file}: invalid cosets "${symW.params.cosets}": ${problems}`);
        assert.equal(Boolean(detectHalfPlaneModel(g)), expectUhp, `${file}: UHP mismatch`);

        if ((simW.params.cyclicAsym || 0) !== 0) {
            const sp = sidePermutations(g, cosetsToFoldPerms(symW.params.cosets, false), false);
            assert.equal(isCyclicShiftGroup(sp, sp[0].length), true, `${file}: cyclicAsym requires cyclic quotient`);
        }
    }
    console.log(`  PASS  7. All ${presetSpecs.length} curated Gray-Scott color-symmetry presets valid`);
}

// ── 8. Phase 3: resolveDihedralCharacter & twist algebra equivariance ────────
{
    const mkWP = (type) => quiet(() => { const m = new Group_WP(); m.params.type = type; return m.getGroup(); });
    const g2222 = mkWP('2222');
    const c2 = resolveDihedralCharacter(sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false), 2);
    assert.ok(c2 && c2.kind === 'cyclic' && c2.order === 2 && c2.isDihedral === false, '2222 idx 2 must be cyclic Z_2');

    const g632 = mkWP('632');
    const c3a = resolveDihedralCharacter(sidePermutations(g632, cosetsToFoldPerms('abc bca cab', false), false), 3);
    assert.ok(c3a && c3a.kind === 'cyclic' && c3a.order === 3 && c3a.isDihedral === false, '632 idx 3 must be cyclic Z_3');

    const g333 = mkWP('333');
    const c3b = resolveDihedralCharacter(sidePermutations(g333, cosetsToFoldPerms('bca bca cab cab', false), false), 3);
    assert.ok(c3b && c3b.kind === 'cyclic' && c3b.order === 3 && c3b.isDihedral === false, '333 idx 3 must be cyclic Z_3');

    const gs632 = mkWP('*632');
    const d3Perms = sidePermutations(gs632, cosetsToFoldPerms('acb acb bac', false), false);
    const d3 = resolveDihedralCharacter(d3Perms, 3);
    assert.ok(d3 && d3.kind === 'dihedral' && d3.order === 3 && d3.isDihedral === true, '*632 idx 3 must be dihedral D_3');

    const gs442 = mkWP('*442');
    const d4Perms = sidePermutations(gs442, cosetsToFoldPerms('abdc bacd cdab', false), false);
    const d4 = resolveDihedralCharacter(d4Perms, 4);
    assert.ok(d4 && d4.kind === 'dihedral' && d4.order === 4 && d4.isDihedral === true, '*442 abdc bacd cdab generates D_4');

    const v4 = resolveDihedralCharacter([[1, 0, 3, 2], [2, 3, 0, 1], [3, 2, 1, 0]], 4);
    assert.equal(v4, null, 'Klein V_4 must be rejected (no 4-cycle)');

    const s4 = resolveDihedralCharacter([[1, 0, 2, 3], [1, 2, 3, 0]], 4);
    assert.equal(s4, null, 'S_4 (order 24 > 8) must be rejected');

    // Twist homomorphism & round-trip exactness T_pi(T_{pi^-1}(Z)) = Z for ALL elements of D_3 (incl. 3-cycles!)
    const fwdTwist = ([zx, zy], perm, n, allowDihedral) => {
        const s = perm[0];
        const y = (allowDihedral && n >= 3 && ((perm[1] - s + n) % n) === n - 1) ? -zy : zy;
        const a = (2 * Math.PI * s) / n;
        return [zx * Math.cos(a) - y * Math.sin(a), zx * Math.sin(a) + y * Math.cos(a)];
    };
    const invertPerm = (p) => { const q = new Array(p.length); for (let i = 0; i < p.length; i++) q[p[i]] = i; return q; };
    const cpw = ([x, y], k) => {
        let rx = 1, ry = 0;
        for (let i = 0; i < k; i++) { const nx = rx * x - ry * y, ny = rx * y + ry * x; rx = nx; ry = ny; }
        return [rx, ry];
    };
    const z0 = [0.37, -0.21];
    const allD3 = [[0, 1, 2], [1, 2, 0], [2, 0, 1], [0, 2, 1], [1, 0, 2], [2, 1, 0]];
    for (const perm of allD3) {
        const invP = invertPerm(perm);
        // Brush formula: homeZ = T_{invPerm}(screenZ), displayed as T_perm(homeZ)
        const rt = fwdTwist(fwdTwist(z0, invP, 3, true), perm, 3, true);
        approx(rt[0], z0[0], 1e-12, `D_3 round-trip re for ${perm}`);
        approx(rt[1], z0[1], 1e-12, `D_3 round-trip im for ${perm}`);
        // Equivariance of resonant force F(Z) = conj(Z)^(N-1) under real gamma
        const fTz = cpw([fwdTwist(z0, perm, 3, true)[0], -fwdTwist(z0, perm, 3, true)[1]], 2);
        const tFz = fwdTwist(cpw([z0[0], -z0[1]], 2), perm, 3, true);
        approx(fTz[0], tFz[0], 1e-12, `D_3 resonance equivariance re for ${perm}`);
        approx(fTz[1], tFz[1], 1e-12, `D_3 resonance equivariance im for ${perm}`);
    }
    // Verify GrayScottContext.splatPhaseTwist uses T_{invPerm} (not double-inverted) and getTransforms()
    const ctxSrc = readFileSync(join(ROOT, 'apps/symsim/gray_scott/js/GrayScottContext.js'), 'utf8');
    assert.ok(!ctxSrc.includes('applyInvDihedralTwistVec'),
        'GrayScottContext must not double-invert via applyInvDihedralTwistVec');
    assert.ok(!ctxSrc.includes('mGroup.getReverseITransforms'),
        'GrayScottContext neighbor stamps must use direct mGroup.getTransforms()');
    assert.ok(ctxSrc.includes('applyDihedralTwistVec(screenZ, folded.invPerm, n, allowDih)'),
        'splatPhaseTwist must map screenZ to homeZ via T_{invPerm}');

    const cclSrc = readFileSync(join(ROOT, 'lib/shaders/complexColorLayers.glsl.mjs'), 'utf8');
    assert.ok(cclSrc.includes('uPhaseChannelOffset') && cclSrc.includes('uAllowDihedral'),
        'complexColorLayers.glsl.mjs must expose uPhaseChannelOffset and uAllowDihedral');

    console.log('  PASS  8. resolveDihedralCharacter (Z_2, Z_3, D_3 on *632, V_4 rejected) & twist equivariance');
}

// ── 9. Phase 3: GrayScottContext 1-buffer phase-twist, .json.bin & 4 presets ─
{
    const W = 4, H = 4;
    const expectedPhase = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        expectedPhase[4 * i + 0] = 0.7 - 0.01 * i;
        expectedPhase[4 * i + 1] = 0.25 * Math.cos(i * 0.4);
        expectedPhase[4 * i + 2] = 0.25 * Math.sin(i * 0.4);
        expectedPhase[4 * i + 3] = 1.0;
    }

    const makePhaseMockGL = () => {
        let flipY = false, texSeq = 1, fboSeq = 1, boundDraw = null, boundTex2D = null;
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
            createTexture: () => { const t = { id: texSeq++ }; texStore.set(t, { data: null, w: 0, h: 0 }); return t; },
            deleteTexture: (t) => { deleted.push(t); texStore.delete(t); },
            createFramebuffer: () => ({ id: fboSeq++ }),
            deleteFramebuffer: (f) => { fboMap.delete(f); },
            activeTexture() {},
            bindTexture(target, t) { if (target === gl.TEXTURE_2D) boundTex2D = t; },
            texParameteri() {},
            texImage2D(target, lvl, ifmt, w, h) {
                const info = texStore.get(boundTex2D);
                if (info) { info.w = w; info.h = h; info.data = new Float32Array(w * h * 4); }
            },
            texSubImage2D(target, lvl, x, y, w, h, fmt, type, data) {
                uploaded.push({ data: new Float32Array(data), flipYAtUpload: flipY });
                const info = texStore.get(boundTex2D);
                if (info && info.data) info.data.set(data.subarray(0, info.data.length));
            },
            bindFramebuffer(target, fbo) { boundDraw = fbo; },
            framebufferTexture2D(target, att, texTarget, tex) { if (boundDraw) fboMap.set(boundDraw, tex); },
            viewport() {}, clearColor() {},
            clear() { const t = fboMap.get(boundDraw); if (t) texStore.get(t)?.data?.fill(0); },
            getParameter: (p) => (p === gl.UNPACK_FLIP_Y_WEBGL ? flipY : null),
            pixelStorei: (p, v) => { if (p === gl.UNPACK_FLIP_Y_WEBGL) flipY = !!v; },
            readPixels(x, y, w, h, fmt, type, out) {
                const t = fboMap.get(boundDraw);
                const info = t ? texStore.get(t) : null;
                if (info && info.data) out.set(info.data.subarray(0, out.length));
            },
        };
        return { gl, texStore, uploaded, deleted, getFlipY: () => flipY, setFlipY: (v) => { flipY = !!v; } };
    };

    // PipelineManager + worker switching & getComplexColorLayers flags
    const mock = makePhaseMockGL();
    const pm = PipelineManager({
        gridSize: W,
        createContext: (api) => createGrayScottContext(api),
        workerFactory: makeGSWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GrayScottInitializer'),
            f.getObject('GrayScottWorker'),
            f.getObject('GSSymmetrizationWorker'),
        ],
    });
    const ctx = pm.getSimContext();
    ctx.init({ gl: mock.gl, ext: { supportLinearFiltering: true } }, { width: W, height: H });
    const [, , symW] = pm.getWorkers();

    const g632 = quiet(() => { const m = new Group_WP(); m.params.type = '632'; return m.getGroup(); });
    pm.setGroup(g632);
    symW.getParams().cosets.setValue('abc bca cab');
    symW.getParams().colorMode.setValue('phase-twist');

    assert.equal(ctx.isPhaseTwistActive(), true);
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.isAnyColorSymActive(), true);
    assert.equal(ctx.getSubstrateBuffer(), null, 'phase-twist must not allocate mUBuffer');
    assert.equal(ctx.getLayersBuffer(), null, 'phase-twist must not allocate mVLayers');
    assert.ok(ctx.getPhaseBuffer(), 'phase-twist must allocate mPhaseBuffer');
    const ccl632 = ctx.getComplexColorLayers();
    assert.equal(ccl632.channelOffset, 1);
    assert.equal(ccl632.allowDihedral, false);

    // Switch to *632 dihedral D_3
    const gs632 = quiet(() => { const m = new Group_WP(); m.params.type = '*632'; return m.getGroup(); });
    pm.setGroup(gs632);
    symW.getParams().cosets.setValue('acb acb bac');
    assert.equal(ctx.getColorSymState().isDihedral, true);
    assert.equal(ctx.getComplexColorLayers().allowDihedral, true);

    // Seed phase buffer & test .json.bin round-trip
    mock.texStore.get(ctx.getPhaseBuffer().read.texture).data.set(expectedPhase);
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return { async createWritable() { const c = []; return { async write(d) { c.push(d); }, async close() { files.set(name, c[0]); } }; } };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({ name: 'gs_phase_rt', params: { getValue: () => ({ auxBuffers: ctx.getAuxBufferData() }) } });
    await doc.writeParamsTo(mockFolder, 'gs_phase_rt');
    const jsonDoc = JSON.parse(files.get('gs_phase_rt.json'));
    const rawBin = files.get('gs_phase_rt.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    assert.ok(jsonDoc.params.auxBuffers.gsPhaseBuffer.data.binaryData);
    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // Pre-init queue
    const mockPre = makePhaseMockGL();
    const ctxPre = createGrayScottContext({});
    ctxPre.setColorSymState({ active: true, mode: 'phase-twist', n: 3, isDihedral: true });
    doc.beginLoad(loader);
    try { ctxPre.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockPre.uploaded.length, 0);
    ctxPre.init({ gl: mockPre.gl, ext: { supportLinearFiltering: true } }, { width: W, height: H });
    assert.equal(mockPre.uploaded.length, 2, 'must upload read & write phase buffers on init');
    assert.deepEqual(Array.from(mockPre.uploaded[0].data), Array.from(expectedPhase));

    // Live flipY restore
    const mockLive = makePhaseMockGL();
    mockLive.setFlipY(true);
    const ctxLive = createGrayScottContext({});
    ctxLive.init({ gl: mockLive.gl, ext: { supportLinearFiltering: true } }, { width: W, height: H });
    ctxLive.setColorSymState({ active: true, mode: 'phase-twist', n: 3, isDihedral: false });
    doc.beginLoad(loader);
    try { ctxLive.setAuxBufferData(jsonDoc.params.auxBuffers); } finally { doc.endLoad(); }
    assert.equal(mockLive.uploaded[0].flipYAtUpload, false);
    assert.equal(mockLive.getFlipY(), true);

    // Clean disposal on switching back to off
    const delBefore = mock.deleted.length;
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isPhaseTwistActive(), false);
    assert.equal(ctx.isAnyColorSymActive(), false);
    assert.equal(ctx.getPhaseBuffer(), null);
    assert.ok(mock.deleted.length >= delBefore + 2, 'must delete read & write phase buffers');

    // Validate all 4 Phase 3 preset JSONs
    const phasePresets = [
        { file: 'wp_2222_2color_signed_z2.json',    expectKind: 'cyclic',   expectOrder: 2 },
        { file: 'wp_632_3color_phase_twist.json',   expectKind: 'cyclic',   expectOrder: 3 },
        { file: 'wp_s632_3color_dihedral_d3.json',  expectKind: 'dihedral', expectOrder: 3 },
        { file: 'wp_632_3color_phase_print.json',   expectKind: 'cyclic',   expectOrder: 3 },
    ];
    for (const { file, expectKind, expectOrder } of phasePresets) {
        const full = join(ROOT, 'apps/symsim/gray_scott/presets/color', file);
        const pdoc = JSON.parse(readFileSync(full, 'utf8'));
        const gNode = pdoc.params.symmetry.group;
        const workers = pdoc.params.pattern.patternParams.params.workers.params.children;
        const pSymW = workers.find(w => w.className === 'GSSymmetrizationWorker');
        const pSimW = workers.find(w => w.className === 'GrayScottWorker');
        assert.ok(pSymW && pSimW, `${file}: must have GrayScottWorker & GSSymmetrizationWorker`);
        assert.equal(pSymW.params.colorMode, 'phase-twist', `${file}: colorMode must be phase-twist`);

        const g = quiet(() => { const m = new Group_WP(); Object.assign(m.params, gNode.params || {}); return m.getGroup(); });
        const problems = cosetTableProblems({ group: g, cosets: pSymW.params.cosets });
        assert.deepEqual(problems, [], `${file}: invalid cosets "${pSymW.params.cosets}": ${problems}`);
        const perms = sidePermutations(g, cosetsToFoldPerms(pSymW.params.cosets, false), false);
        const dc = resolveDihedralCharacter(perms, perms[0].length);
        assert.ok(dc, `${file}: resolveDihedralCharacter must succeed`);
        assert.equal(dc.kind, expectKind, `${file}: kind mismatch`);
        assert.equal(dc.order, expectOrder, `${file}: order mismatch`);
        if (dc.isDihedral) {
            assert.equal(pSimW.params.alphaDisp || 0, 0, `${file}: dihedral requires alphaDisp=0`);
            assert.equal(pSimW.params.betaDisp || 0, 0, `${file}: dihedral requires betaDisp=0`);
            assert.equal(pSimW.params.detuning || 0, 0, `${file}: dihedral requires detuning=0`);
        }
    }

    console.log(`  PASS  9. Phase 3 1-buffer context, gsPhaseBuffer .json.bin, disposal & ${phasePresets.length} presets valid`);
}

// ── 10. Phase 5: GrayScottUpgradeData migration & external brush style ───────
{
    const legacyFixtures = [
        {
            name: 'legacy phase-twist',
            colorMode: 'phase-twist',
            inks: 'print',
            valueGain: 2.6,
            waveMode: 'wave bands',
            waveFreq: 2,
            phaseOffset: 15,
            paperColor: '#f7f5ef',
            colorMask: '',
            edited: { '0': '#c92a42', '1': '#1b59b8', '2': '#d98a00' },
        },
        {
            name: 'legacy subgroup',
            colorMode: 'subgroup',
            inks: 'light',
            valueGain: 3.1,
            waveMode: 'amplitude',
            waveFreq: 1,
            phaseOffset: 0,
            paperColor: '#0a0e17',
            colorMask: '101',
            edited: { '0': '#ff5f6d', '1': '#29d3c3' },
        },
    ];
    for (const fx of legacyFixtures) {
        const raw = {
            params: {
                pattern: {
                    patternParams: {
                        className: 'PipelineManager',
                        params: {
                            workers: {
                                className: 'ObjArray',
                                params: {
                                    id: 'workers',
                                    children: [{
                                        className: 'GSSymmetrizationWorker',
                                        params: {
                                            colorMode: fx.colorMode,
                                            inks: fx.inks,
                                            valueGain: fx.valueGain,
                                            waveMode: fx.waveMode,
                                            waveFreq: fx.waveFreq,
                                            phaseOffset: fx.phaseOffset,
                                            paperColor: fx.paperColor,
                                            colorMask: fx.colorMask,
                                            palette: { className: 'ColorTiles', params: { palette: 'custom', edited: { ...fx.edited } } },
                                        },
                                    }],
                                },
                            },
                        },
                    },
                },
                visualization: {
                    className: 'VisualizationManager',
                    params: {
                        layers: {
                            className: 'ObjArray',
                            params: {
                                id: 'layers',
                                children: [
                                    { className: 'VisualizationImage', params: { id: 'image', imageId: 'gs', enabled: true } },
                                    { className: 'VisualizationColormap', params: { id: 'colormap', enabled: false } },
                                ],
                            },
                        },
                    },
                },
            },
        };

        GrayScottUpgradeData.upgrade(raw);
        const symAfter = raw.params.pattern.patternParams.params.workers.params.children
            .find(w => w.className === 'GSSymmetrizationWorker').params;
        for (const k of ['inks', 'valueGain', 'waveMode', 'waveFreq', 'phaseOffset', 'paperColor', 'colorMask', 'palette']) {
            assert.equal(k in symAfter, false, `${fx.name}: '${k}' must be stripped from GSSymmetrizationWorker`);
        }
        const layers = raw.params.visualization.params.layers.params.children;
        const vf = layers.find(l => l.className === 'VisualizationField');
        assert.ok(vf, `${fx.name}: must migrate to VisualizationField`);
        assert.equal(vf.params.enabled, true);
        assert.equal(vf.params.inks, fx.inks);
        assert.equal(vf.params.valueGain, fx.valueGain);
        assert.equal(vf.params.waveMode, fx.waveMode);
        assert.equal(vf.params.waveFreq, fx.waveFreq);
        assert.equal(vf.params.phaseOffset, fx.phaseOffset);
        assert.equal(vf.params.paperColor, fx.paperColor);
        assert.equal(vf.params.colorMask, fx.colorMask);
        assert.deepEqual(vf.params.palette?.params?.edited, fx.edited);
        assert.equal(layers.some(l => l.className === 'VisualizationImage' && l.params?.imageId === 'gs'), false,
            `${fx.name}: default gs VisualizationImage should be replaced by VisualizationField`);

        // Idempotency check
        const snapshot = JSON.stringify(raw);
        GrayScottUpgradeData.upgrade(raw);
        assert.equal(JSON.stringify(raw), snapshot, `${fx.name}: upgrade must be idempotent`);
    }

    // Re-saved presets on disk stay valid and idempotent under upgrade()
    for (const file of ['wp_632_3color_phase_print.json', 'wp_2222_2color_mazes.json']) {
        const raw = JSON.parse(readFileSync(join(ROOT, 'apps/symsim/gray_scott/presets/color', file), 'utf8'));
        GrayScottUpgradeData.upgrade(raw);
        const snap = JSON.stringify(raw);
        GrayScottUpgradeData.upgrade(raw);
        assert.equal(JSON.stringify(raw), snap, `${file}: upgrade must be idempotent`);
        assert.ok(raw.params.visualization.params.layers.params.children.some(l => l.className === 'VisualizationField'),
            `${file}: must use VisualizationField`);
    }

    // External getColorStyle feeds GSColorBrushTool & GrayScottContext descriptors
    const extStyle = {
        inks: 'print', valueGain: 3.4, waveMode: 'wave bands', waveFreq: 2, phaseOffset: 30,
        paper: [0.95, 0.94, 0.9, 1], colors: [[1, 0, 0], [0, 1, 0]], paletteHex: ['#ff0000', '#00ff00'],
        alphas: [1, 0.5], mask: '1',
    };
    const ctxExt = createGrayScottContext({ getColorStyle: () => extStyle });
    assert.deepEqual(ctxExt.getColorStyle().paletteHex, ['#ff0000', '#00ff00']);
    const toolExt = createGSColorBrushTool({ simContext: ctxExt, propertiesChanged() {}, repaint() {} });
    const imgProp = toolExt.getProperties().find(p => p.kind === 'group')?.controls?.[0];
    assert.ok(imgProp);
    console.log('  PASS 10. Phase 5 GrayScottUpgradeData migration (idempotent) & external getColorStyle');
}

console.log('\nALL GRAY-SCOTT COLOR SYMMETRY TESTS PASSED');
