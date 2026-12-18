/*
  tests/symsim/ginzburg_landau_color_sym.mjs — Automated verification for
  Orbifold & Color-Symmetric Ginzburg-Landau (Coupled Multi-Component S_N CGLE):

    1. Poincaré Upper Half Plane (UHP) half-plane metric detection & evaluation
       (unbent Group_KLx / nmX, unbent Group_KLMN, bent KLMN rejection, disk
       KLMN, Wallpaper Euclidean, Spherical, rotated half-plane, gradMu & clamping)
    2. Cyclic shift group guard (isCyclicShiftGroup) across cyclic vs non-abelian
       wallpaper subgroups
    3. Domain centroid/radius estimation (estimateDomainBounds) on Wallpaper & UHP
    4. Complex-to-ink compositor (complexColorCompositeCPU): exact S_N
       commutativity across all 4 wave modes x 3 ink modes = 12 combinations,
       placement swap invariance, per-class visibility mask, uniform slice packing
    5. GinzburgLandauContext + GLSymmetrizationWorker + GinzburgLandauWorker +
       GinzburgLandauInitializer integration & zero-overhead off path
    6. Curated Wallpaper color-symmetric presets: JSON schema & exact coset tables
*/

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Minimal browser/DOM shim for Node execution ──────────────────────────────
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    insertBefore() {},
    replaceChildren() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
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
    location: { search: '', hash: '', pathname: '/apps/symsim/ginzburg_landau/symsim_ginzburg_landau_wp.html' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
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
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

const {
    Group_WP,
    Group_KLM,
    Group_KLx,
    Group_KLMN,
    Group_5splanes,
    Group_Spherical,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
} = await import('../../lib/grouplib/grouplib.js');

const {
    METRIC_MODES,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_HYPERBOLIC,
    METRIC_KIND_SPHERICAL,
    METRIC_KIND_HALFPLANE,
    detectHalfPlaneModel,
    resolveMetricParams,
    evalConformalMetric,
    COMPLEX_WAVE_MODES,
    FLUID_INK_MODES,
    complexColorLayersUniforms,
    complexColorCompositeCPU,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const {
    createGinzburgLandauContext,
    createGLBrushTool,
    isCyclicShiftGroup,
    estimateDomainBounds,
    GLSymmetrizationWorker,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    makeGLWorkerFactory,
    makeGLVisualizationManager,
} = await import('../../apps/symsim/ginzburg_landau/js/modules.js');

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

// ═════════════════════════════════════════════════════════════════════════════
//  1. Poincaré Upper Half Plane (UHP) Metric Detection & Evaluation
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.ok(METRIC_MODES.includes('halfplane'), 'METRIC_MODES must include halfplane');

    // 1a. Unbent Group_KLx (nmX, uhp: true, bend: 0) -> auto-detected as halfplane
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const hpKLx = detectHalfPlaneModel(gKLx);
    assert.ok(hpKLx, 'Group_KLx (nmX, uhp=true) must detect halfplane model');
    approx(hpKLx.normal[0], 0, 1e-5, 'KLx UHP normal.x');
    approx(hpKLx.normal[1], 1, 1e-5, 'KLx UHP normal.y');
    approx(hpKLx.offset, 0, 1e-5, 'KLx UHP offset');

    const mpKLx = resolveMetricParams(gKLx, 'auto', 1.0);
    assert.equal(mpKLx.kind, METRIC_KIND_HALFPLANE, 'Group_KLx auto metric must be METRIC_KIND_HALFPLANE');
    assert.equal(mpKLx.kindName, 'halfplane');

    // Exact Poincaré UHP: mu(x, y) = |y| / R, gradMu = (0, 1/R) for y > minMu*R
    const e1 = evalConformalMetric(mpKLx, [0.3, 0.75]);
    approx(e1.mu, 0.75 / mpKLx.radius, 1e-9, 'UHP mu(0.3, 0.75)');
    approx(e1.gradMu[0], 0, 1e-9, 'UHP gradMu.x');
    approx(e1.gradMu[1], 1 / mpKLx.radius, 1e-9, 'UHP gradMu.y');

    // Near ideal boundary y -> 0: mu clamps smoothly to minMu and gradMu -> 0
    const e0 = evalConformalMetric(mpKLx, [0.2, 0.005]);
    approx(e0.mu, mpKLx.minMu, 1e-9, 'UHP clamped mu near y=0');
    approx(e0.gradMu[1], 0, 1e-9, 'UHP clamped gradMu near y=0');

    // Symmetric on lower half-plane y < 0 (supports hasR mirror across y=0)
    const eNeg = evalConformalMetric(mpKLx, [0.3, -0.6]);
    approx(eNeg.mu, 0.6 / mpKLx.radius, 1e-9, 'UHP symmetric mu(0.3, -0.6)');
    approx(eNeg.gradMu[1], -1 / mpKLx.radius, 1e-9, 'UHP gradMu.y on y < 0');

    // 1b. Unbent Group_KLMN (uhp: true, bend: 0) -> auto-detected as halfplane
    const gKLMN = quiet(() => new Group_KLMN({ uhp: true, bend: 0 }).getGroup());
    const mpKLMN = resolveMetricParams(gKLMN, 'auto', 1.0);
    assert.equal(mpKLMN.kind, METRIC_KIND_HALFPLANE, 'Unbent UHP KLMN must auto-detect halfplane');

    // 1c. Bent Group_KLMN (uhp: true, bend: 0.4) -> Kleinian, NOT halfplane
    const gKLMNBent = quiet(() => new Group_KLMN({ uhp: true, bend: 0.4 }).getGroup());
    assert.equal(detectHalfPlaneModel(gKLMNBent), null, 'Bent Kleinian KLMN must NOT be misclassified as UHP');

    // 1d. Poincaré disk Group_KLMN (uhp: false, bend: 0) -> disk hyperbolic
    const gKLMNDisk = quiet(() => new Group_KLMN({ uhp: false, bend: 0 }).getGroup());
    const mpDisk = resolveMetricParams(gKLMNDisk, 'auto', 1.0);
    assert.equal(mpDisk.kind, METRIC_KIND_HYPERBOLIC, 'Disk KLMN must auto-detect hyperbolic disk');

    // 1e. Wallpaper -> Euclidean; Spherical -> Spherical
    const gWP = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    assert.equal(resolveMetricParams(gWP, 'auto', 1.0).kind, METRIC_KIND_EUCLIDEAN);

    const gSph = quiet(() => new Group_Spherical({ type: '*532' }).getGroup());
    assert.equal(resolveMetricParams(gSph, 'auto', 1.0).kind, METRIC_KIND_SPHERICAL);

    // 1f. Manual 'halfplane' override always produces valid UHP params (y = 0 default)
    const mpManual = resolveMetricParams(gWP, 'halfplane', 2.0);
    assert.equal(mpManual.kind, METRIC_KIND_HALFPLANE);
    approx(evalConformalMetric(mpManual, [0, 0.5]).mu, 1.0, 1e-9, 'metricScale=2 doubles UHP mu');

    console.log('  PASS  Poincaré UHP half-plane detection, bent-Kleinian rejection, disk/spherical/Euclidean metrics');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Cyclic Shift Guard (isCyclicShiftGroup) & Domain Bounds
// ═════════════════════════════════════════════════════════════════════════════
{
    const mkWP = (type) => quiet(() => { const m = new Group_WP(); m.params.type = type; return m.getGroup(); });

    // 632 index-3 cyclic (abc bca cab): pure cyclic shifts -> RPS allowed!
    const g632 = mkWP('632');
    const sp632 = sidePermutations(g632, cosetsToFoldPerms('abc bca cab', false), false);
    assert.equal(isCyclicShiftGroup(sp632, 3), true, '632 index-3 must be detected as cyclic');

    // 333 index-3 cyclic (bca bca cab cab): pure cyclic shifts -> RPS allowed!
    const g333 = mkWP('333');
    const sp333 = sidePermutations(g333, cosetsToFoldPerms('bca bca cab cab', false), false);
    assert.equal(isCyclicShiftGroup(sp333, 3), true, '333 index-3 must be detected as cyclic');

    // *632 index-3 non-abelian S_3 (acb acb bac): reflections -> RPS disallowed!
    const gs632 = mkWP('*632');
    const sps632 = sidePermutations(gs632, cosetsToFoldPerms('acb acb bac', false), false);
    assert.equal(isCyclicShiftGroup(sps632, 3), false, '*632 S_3 must NOT be detected as cyclic');

    // *442 index-4 (badc cdab acbd): non-cyclic -> RPS disallowed!
    const gs442 = mkWP('*442');
    const sps442 = sidePermutations(gs442, cosetsToFoldPerms('badc cdab acbd', false), false);
    assert.equal(isCyclicShiftGroup(sps442, 4), false, '*442 index-4 must NOT be detected as cyclic');

    // 2222 index-2: n < 3 -> RPS disallowed
    const g2222 = mkWP('2222');
    const sp2222 = sidePermutations(g2222, cosetsToFoldPerms('ba ba ba ba', false), false);
    assert.equal(isCyclicShiftGroup(sp2222, 2), false, 'index-2 must not enable 3-cycle RPS');

    // Domain bounds on Wallpaper vs UHP KLx (y > 0)
    const bWP = estimateDomainBounds(g2222);
    assert.ok(Math.abs(bWP.center[0]) < 0.3 && Math.abs(bWP.center[1]) < 0.3 && bWP.radius > 0.1);

    const gKLx = quiet(() => new Group_KLx().getGroup());
    const bUHP = estimateDomainBounds(gKLx);
    assert.ok(bUHP.center[1] > 0.05, `UHP domain centroid must lie in y > 0, got y=${bUHP.center[1]}`);

    console.log('  PASS  isCyclicShiftGroup guard and estimateDomainBounds (Wallpaper + UHP)');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Complex-to-Ink Compositor Commutativity, Placement & Masking
// ═════════════════════════════════════════════════════════════════════════════
{
    const fields = [
        [0.85,  0.32],
        [-0.42, 0.71],
        [0.15, -0.64],
        [-0.78, -0.25],
    ];
    const perm = [2, 0, 3, 1];
    // Shuffled layer storage order (applying permutation sigma = [3, 1, 0, 2])
    const sigma = [3, 1, 0, 2];
    const fieldsShuffled = sigma.map(i => fields[i]);
    const permShuffled   = sigma.map(i => perm[i]);

    const palette = [
        [1.0, 0.25, 0.42],
        [0.0, 0.85, 1.0],
        [0.98, 0.82, 0.22],
        [0.52, 0.96, 0.36],
    ];

    // All 4 wave modes x 3 ink modes = 12 combinations must be strictly S_N-commutative
    for (const waveMode of COMPLEX_WAVE_MODES) {
        for (const inks of FLUID_INK_MODES) {
            const opt = {
                inks,
                waveMode,
                waveFreq: 2.0,
                phaseOffset: 37,
                waveGain: 1.2,
                placement: 1,
                colors: palette,
                paper: [0.97, 0.95, 0.91, 1.0],
            };
            const cA = complexColorCompositeCPU(fields, perm, opt);
            const cB = complexColorCompositeCPU(fieldsShuffled, permShuffled, opt);
            for (let ch = 0; ch < 4; ch++) {
                approx(cA[ch], cB[ch], 1e-12, `commutativity (${waveMode}/${inks}) ch=${ch}`);
            }
            // Non-trivial output
            assert.ok(cA[3] > 0.05, `expected positive alpha for (${waveMode}/${inks})`);
        }
    }

    // Mask '0111' hides screen color 0 completely
    const pureColor0 = [[1.0, 0.0], [0.0, 0.0], [0.0, 0.0], [0.0, 0.0]];
    const maskedOut = complexColorCompositeCPU(pureColor0, [0, 1, 2, 3], {
        inks: 'light', waveMode: 'amplitude', mask: '0111', colors: palette,
    });
    assert.deepEqual(maskedOut, [0, 0, 0, 0], 'mask "0" must hide class 0 completely');

    // Placement swap 0 <-> 2 renders layer 0 in palette[2]
    const swapped = complexColorCompositeCPU(pureColor0, [0, 1, 2, 3], {
        inks: 'mix', waveMode: 'amplitude', placement: 2, colors: palette, paper: [0, 0, 0, 0],
    });
    approx(swapped[0], palette[2][0], 1e-9, 'placement swap R');
    approx(swapped[1], palette[2][1], 1e-9, 'placement swap G');
    approx(swapped[2], palette[2][2], 1e-9, 'placement swap B');

    // Packed slice count: 2 complex fields per RGBA slice
    for (const n of [2, 3, 4, 5, 6, 12, 24]) {
        const u = complexColorLayersUniforms({ texture: 'tex', n });
        assert.equal(u.uLayerCount, n);
        assert.equal(u.uSliceCount, Math.ceil(n / 2), `slice count for N=${n}`);
    }

    console.log('  PASS  Complex-to-ink commutativity (12 wave x ink modes), placement, mask & packing');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. GinzburgLandauContext & Workers Integration (Zero-Overhead OFF Path)
// ═════════════════════════════════════════════════════════════════════════════
{
    const pm = PipelineManager({
        gridSize: 256,
        createContext: (api) => createGinzburgLandauContext(api),
        workerFactory: makeGLWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GinzburgLandauInitializer'),
            f.getObject('GinzburgLandauWorker'),
            f.getObject('GLSymmetrizationWorker'),
        ],
    });

    const ctx = pm.getSimContext();
    assert.ok(ctx, 'PipelineManager must attach GinzburgLandauContext');
    assert.equal(ctx.isColorSymActive(), false, 'Color symmetry defaults to OFF');
    assert.equal(ctx.getLayersBuffer(), null, 'Zero layer allocation when OFF');
    assert.equal(ctx.getComplexColorLayers(), null, 'No complex layers descriptor when OFF');
    assert.equal(pm.usesComplexColorLayers(), false);

    // Enable subgroup color symmetry on 2222
    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    pm.setGroup(g2222);

    const [initW, simW, symW] = pm.getWorkers();
    assert.equal(initW.getClassName(), 'GinzburgLandauInitializer');
    assert.equal(simW.getClassName(), 'GinzburgLandauWorker');
    assert.equal(symW.getClassName(), 'GLSymmetrizationWorker');

    symW.getParams().cosets.setValue('ba ba ba ba');
    symW.getParams().colorMode.setValue('subgroup');
    assert.equal(ctx.isColorSymActive(), true, 'Color symmetry activates cleanly');
    assert.equal(ctx.getLayerCount(), 2);
    assert.equal(pm.usesComplexColorLayers(), true);

    // Switch to 3-color cyclic 632 -> isCyclic becomes true
    const g632 = quiet(() => { const m = new Group_WP(); m.params.type = '632'; return m.getGroup(); });
    pm.setGroup(g632);
    symW.getParams().cosets.setValue('abc bca cab');
    assert.equal(ctx.getLayerCount(), 3);
    assert.equal(ctx.getColorSymState().isCyclic, true);

    // Switch back to OFF -> cleanly disables
    symW.getParams().colorMode.setValue('off');
    assert.equal(ctx.isColorSymActive(), false);
    assert.equal(ctx.getLayerCount(), 1);

    // Visualization manager exposes image + colormap + colorTiles
    const vm = makeGLVisualizationManager();
    const layerClasses = vm.getLayers().map(l => l.getClassName());
    assert.ok(layerClasses.includes('VisualizationImage'), 'GL vis stack must include VisualizationImage');
    assert.ok(layerClasses.includes('VisualizationColormap'), 'GL vis stack must include VisualizationColormap');
    assert.ok(layerClasses.includes('VisualizationColorTiles'), 'GL vis stack must include VisualizationColorTiles');

    console.log('  PASS  GinzburgLandauContext & worker pipeline integration');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Curated Wallpaper Color-Symmetric Presets Validation
// ═════════════════════════════════════════════════════════════════════════════
{
    const presetFiles = [
        'wp_2222_2color_territories.json',
        'wp_s632_3color_kaleidoscope.json',
        'wp_632_3color_rps_print.json',
        'wp_s442_4color_overlap.json',
        'wp_333_3color_manakov.json',
    ];

    for (const file of presetFiles) {
        const full = join(ROOT, 'apps/symsim/ginzburg_landau/presets/wp', file);
        const doc = JSON.parse(readFileSync(full, 'utf8'));
        const wpType = doc.params.symmetry.group.params.type;
        const workers = doc.params.pattern.patternParams.params.workers.params.children;
        const symWorker = workers.find(w => w.className === 'GLSymmetrizationWorker');
        const simWorker = workers.find(w => w.className === 'GinzburgLandauWorker');
        assert.ok(symWorker && simWorker, `${file}: must contain GinzburgLandauWorker & GLSymmetrizationWorker`);
        assert.equal(symWorker.params.colorMode, 'subgroup', `${file}: colorMode must be subgroup`);

        const g = quiet(() => { const m = new Group_WP(); m.params.type = wpType; return m.getGroup(); });
        const problems = cosetTableProblems({ group: g, cosets: symWorker.params.cosets });
        assert.deepEqual(problems, [], `${file}: invalid cosets "${symWorker.params.cosets}" for ${wpType}: ${problems}`);

        // Verify cyclic RPS preset really uses a cyclic shift subgroup
        if ((simWorker.params.cyclicAsym || 0) !== 0) {
            const perms = cosetsToFoldPerms(symWorker.params.cosets, false);
            const sp = sidePermutations(g, perms, false);
            assert.equal(isCyclicShiftGroup(sp, perms[0].length), true, `${file}: cyclicAsym requires cyclic subgroup`);
        }
    }

    console.log(`  PASS  all ${presetFiles.length} curated Wallpaper color-symmetric GL presets valid`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. Curated KLM, KLMN (+ KLx/nmX), and 5splanes Presets Validation
// ═════════════════════════════════════════════════════════════════════════════
{
    const hyperbolicPresets = [
        { dir: 'klm',      file: 'klm_444_2color_disk.json',           expectUhp: false },
        { dir: 'klm',      file: 'klm_s433_3color_kaleidoscope.json',  expectUhp: false },
        { dir: 'klm',      file: 'klm_444_4color_cyclic_print.json',   expectUhp: false },
        { dir: 'klmn',     file: 'klmn_uhp_2color_territories.json',   expectUhp: true  },
        { dir: 'klmn',     file: 'klmn_uhp_3color_print.json',         expectUhp: true  },
        { dir: 'klmn',     file: 'klmn_2323_disk_3color_bands.json',   expectUhp: false },
        { dir: 'klmn',     file: 'klmn_nmx_uhp_3color_rps.json',       expectUhp: true  },
        { dir: '5splanes', file: '5sp_3333_uhp_2color.json',           expectUhp: true  },
        { dir: '5splanes', file: '5sp_3333_uhp_3color_bands.json',     expectUhp: true  },
        { dir: '5splanes', file: '5sp_3322_s5_uhp_3color_print.json',  expectUhp: false },
    ];

    const groupCtors = {
        KLM: Group_KLM,
        KLx: Group_KLx,
        KLMN: Group_KLMN,
        '5splanes': Group_5splanes,
    };

    for (const { dir, file, expectUhp } of hyperbolicPresets) {
        const full = join(ROOT, 'apps/symsim/ginzburg_landau/presets', dir, file);
        const thumb = full + '.png';
        assert.ok(existsSync(thumb), `${file}: missing thumbnail ${thumb}`);

        const doc = JSON.parse(readFileSync(full, 'utf8'));
        const gNode = doc.params.symmetry.group;
        const gClass = gNode.className.replace(/^Group_/, '');
        const Ctor = groupCtors[gClass];
        assert.ok(Ctor, `${file}: unsupported group class ${gNode.className}`);

        const workers = doc.params.pattern.patternParams.params.workers.params.children;
        const symWorker = workers.find(w => w.className === 'GLSymmetrizationWorker');
        const simWorker = workers.find(w => w.className === 'GinzburgLandauWorker');
        assert.ok(symWorker && simWorker, `${file}: must contain GinzburgLandauWorker & GLSymmetrizationWorker`);
        assert.equal(symWorker.params.colorMode, 'subgroup', `${file}: colorMode must be subgroup`);

        const g = quiet(() => {
            const m = new Ctor();
            Object.assign(m.params, gNode.params || {});
            return m.getGroup();
        });
        const problems = cosetTableProblems({ group: g, cosets: symWorker.params.cosets });
        assert.deepEqual(problems, [], `${file}: invalid cosets "${symWorker.params.cosets}" for ${gNode.className}: ${problems}`);

        const hp = detectHalfPlaneModel(g);
        assert.equal(Boolean(hp), expectUhp, `${file}: expected detectHalfPlaneModel=${expectUhp}, got ${Boolean(hp)}`);

        if ((simWorker.params.cyclicAsym || 0) !== 0) {
            const perms = cosetsToFoldPerms(symWorker.params.cosets, false);
            const sp = sidePermutations(g, perms, false);
            assert.equal(isCyclicShiftGroup(sp, perms[0].length), true, `${file}: cyclicAsym requires cyclic subgroup`);
        }
    }

    console.log(`  PASS  all ${hyperbolicPresets.length} curated KLM/KLMN/KLx/5splanes presets + thumbnails valid`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. GLBrushTool Unit Smoke Test
// ═════════════════════════════════════════════════════════════════════════════
{
    const calls = { splats: [], edits: [], clears: 0, dirty: 0, notify: 0, repaints: 0, props: 0, activeClass: 0 };
    let onClassCb = null;
    const mockSimCtx = {
        isColorSymActive: () => true,
        getColorSymState: () => ({ n: 3, paletteHex: ['#e11d48', '#06b6d4', '#eab308'] }),
        getDomainBounds: () => ({ center: [0.1, 0.2], radius: 0.4 }),
        setActiveClass: (c) => { calls.activeClass = c; },
        setOnClassChange: (fn) => { onClassCb = fn; },
        splatColorLayer: (opts) => { calls.splats.push(opts); return true; },
        clearColorLayers: () => { calls.clears++; return true; },
        beginBufferEdit: (label) => { calls.edits.push(['begin', label]); },
        markBufferDirty: () => { calls.dirty++; },
        endBufferEdit: () => { calls.edits.push(['end']); },
        notifyImageChanged: () => { calls.notify++; },
    };

    const tool = createGLBrushTool({
        simContext: mockSimCtx,
        propertiesChanged: () => { calls.props++; },
        repaint: () => { calls.repaints++; },
    });

    assert.equal(tool.name, 'glBrush');
    assert.equal(tool.key, 'D');
    assert.equal(tool.group, 'pattern');
    assert.ok(tool.getProperties().length >= 8, 'GLBrushTool must expose interactive properties');

    // Digit key picks class 2 (index 1), V toggles vortex, [ shrinks radius
    const ev2 = { type: 'keydown', key: '2', code: 'Digit2' };
    tool.handleKey(ev2);
    assert.equal(ev2.isConsumed, true);
    assert.equal(tool.getConfig().layerIndex, 1);
    assert.equal(calls.activeClass, 1);

    const evV = { type: 'keydown', key: 'v', code: 'KeyV' };
    tool.handleKey(evV);
    assert.equal(tool.getConfig().vortexMode, false);
    tool.handleKey(evV);
    assert.equal(tool.getConfig().vortexMode, true);

    const r0 = tool.getConfig().radius;
    tool.handleKey({ type: 'keydown', key: '[', code: 'BracketLeft' });
    assert.ok(tool.getConfig().radius < r0);

    // Sync back from external class change
    onClassCb(2);
    assert.equal(tool.getConfig().layerIndex, 2);

    // Pointer down/up stamps symmetrically with undo bracket
    const pDown = { type: 'pointerdown', buttons: 1, simPnt: [0.25, -0.15], canvasX: 100, canvasY: 80 };
    tool.handleEvent(pDown);
    assert.equal(pDown.isConsumed, true);
    tool.handleEvent({ type: 'pointerup' });
    assert.equal(calls.splats.length, 1);
    assert.equal(calls.splats[0].layerIndex, 2);
    assert.equal(calls.splats[0].vortexMode, true);
    assert.equal(calls.dirty, 1);
    assert.equal(calls.notify, 1);
    assert.deepEqual(calls.edits, [['begin', 'GL color brush'], ['end']]);

    // Random seeds injects 1 per class (n = 3)
    tool.runRandomSeeds();
    assert.equal(calls.splats.length, 4);
    assert.deepEqual(calls.splats.slice(1).map(s => s.layerIndex), [0, 1, 2]);

    // Clear forwards to simCtx.clearColorLayers
    tool.clearLayers();
    assert.equal(calls.clears, 1);

    console.log('  PASS  GLBrushTool keys, swatches, undo brackets, splat, random seeds & clear');
}

console.log('\ntests/symsim/ginzburg_landau_color_sym.mjs: ALL PASSED');
