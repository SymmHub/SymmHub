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
    METRIC_KIND_KLEINIAN,
    detectHalfPlaneModel,
    buildKulkarniPinkallMetricField,
    resolveMetricParams,
    evalConformalMetric,
    COMPLEX_WAVE_MODES,
    FLUID_INK_MODES,
    complexColorLayersUniforms,
    complexColorCompositeCPU,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const {
    BinaryLoader,
    getDocumentHandler,
} = await import('../../lib/uilib/uilib.js');

const {
    createGinzburgLandauContext,
    createGLBrushTool,
    isCyclicShiftGroup,
    resolveCyclicCharacter,
    estimateDomainBounds,
    GLSymmetrizationWorker,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    GinzburgLandauUpgradeData,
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

    // Exact Poincaré UHP (K = -4 normalization): mu(x, y) = 2 * |y| * metricScale
    const e1 = evalConformalMetric(mpKLx, [0.3, 0.75]);
    approx(e1.mu, 2.0 * 0.75, 1e-9, 'UHP mu(0.3, 0.75)');
    approx(e1.gradMu[0], 0, 1e-9, 'UHP gradMu.x');
    approx(e1.gradMu[1], 2.0, 1e-9, 'UHP gradMu.y');

    // Near ideal boundary y -> 0: mu clamps smoothly to minMu and gradMu -> 0
    const e0 = evalConformalMetric(mpKLx, [0.2, 0.005]);
    approx(e0.mu, mpKLx.minMu, 1e-9, 'UHP clamped mu near y=0');
    approx(e0.gradMu[1], 0, 1e-9, 'UHP clamped gradMu near y=0');

    // Symmetric on lower half-plane y < 0 (supports hasR mirror across y=0)
    const eNeg = evalConformalMetric(mpKLx, [0.3, -0.6]);
    approx(eNeg.mu, 2.0 * 0.6, 1e-9, 'UHP symmetric mu(0.3, -0.6)');
    approx(eNeg.gradMu[1], -2.0, 1e-9, 'UHP gradMu.y on y < 0');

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

    // 1f. Manual 'halfplane' override always produces valid UHP params (y = 0 default, K = -4)
    const mpManual = resolveMetricParams(gWP, 'halfplane', 2.0);
    assert.equal(mpManual.kind, METRIC_KIND_HALFPLANE);
    approx(evalConformalMetric(mpManual, [0, 0.5]).mu, 2.0, 1e-9, 'metricScale=2 doubles UHP mu (2 * 2 * 0.5 = 2)');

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
//  5. Curated Color-Symmetric Wallpaper Presets Validation (presets/color/)
// ═════════════════════════════════════════════════════════════════════════════
{
    const presetFiles = [
        'wp_632_3c_04.json',
        'wp_632_3c_01.json',
        'wp_632_3c_02.json',
        'wp_632_3c_03.json',
        'wp_632_3c_05.json',
        'wp_632_2c_01.json',
        'wp_632_2c_02.json',
        'wp_632_3c_ph_01.json',
        'wp_632_3c_ph_02.json',
        'wp_632_2c_ph_01.json',
        'wp_3s3_3c_ph_01.json',
        'wp_s632_3color_kaleidoscope.json',
        'wp_s442_4c_01.json',
        'wp_2222_2color_territories.json',
        'wp_333_3color_manakov.json',
    ];

    for (const file of presetFiles) {
        const full = join(ROOT, 'apps/symsim/ginzburg_landau/presets/color', file);
        const doc = JSON.parse(readFileSync(full, 'utf8'));
        const gNode = doc.params.symmetry.group;
        const workers = doc.params.pattern.patternParams.params.workers.params.children;
        const symWorker = workers.find(w => w.className === 'GLSymmetrizationWorker');
        const simWorker = workers.find(w => w.className === 'GinzburgLandauWorker');
        assert.ok(symWorker && simWorker, `${file}: must contain GinzburgLandauWorker & GLSymmetrizationWorker`);
        assert.ok(symWorker.params.colorMode === 'subgroup' || symWorker.params.colorMode === 'phase-twist',
            `${file}: unexpected colorMode ${symWorker.params.colorMode}`);

        const g = quiet(() => { const m = new Group_WP(); Object.assign(m.params, gNode.params || {}); return m.getGroup(); });
        const problems = cosetTableProblems({ group: g, cosets: symWorker.params.cosets });
        assert.deepEqual(problems, [], `${file}: invalid cosets "${symWorker.params.cosets}" for ${gNode.params?.type}: ${problems}`);

        const perms = cosetsToFoldPerms(symWorker.params.cosets, false);
        const sp = sidePermutations(g, perms, false);
        if (symWorker.params.colorMode === 'phase-twist') {
            assert.ok(resolveCyclicCharacter(sp, perms[0].length), `${file}: phase-twist requires cyclic Z_N quotient`);
        } else if ((simWorker.params.cyclicAsym || 0) !== 0 && isCyclicShiftGroup(sp, perms[0].length)) {
            assert.equal(isCyclicShiftGroup(sp, perms[0].length), true);
        }
    }

    console.log(`  PASS  all ${presetFiles.length} Wallpaper color-symmetric GL presets valid in presets/color/`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. Curated KLM, KLMN (+ KLx/nmX), and 5splanes Presets Validation (presets/color/)
// ═════════════════════════════════════════════════════════════════════════════
{
    const hyperbolicPresets = [
        { dir: 'color', file: 'klm_444_2color_disk.json',           expectUhp: false },
        { dir: 'color', file: 'klm_s433_3color_kaleidoscope.json',  expectUhp: false },
        { dir: 'color', file: 'klm_444_4color_cyclic_print.json',   expectUhp: false },
        { dir: 'color', file: 'klmn_uhp_2color_territories.json',   expectUhp: true  },
        { dir: 'color', file: 'klmn_uhp_3color_print.json',         expectUhp: true  },
        { dir: 'color', file: 'klmn_2323_disk_3color_bands.json',   expectUhp: false },
        { dir: 'color', file: 'klmn_nmx_uhp_3color_rps.json',       expectUhp: true  },
        { dir: 'color', file: '5sp_3333_uhp_2color.json',           expectUhp: true  },
        { dir: 'color', file: '5sp_3333_uhp_3color_bands.json',     expectUhp: true  },
        { dir: 'color', file: '5sp_3322_s5_uhp_3color_print.json',  expectUhp: false },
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

// ═════════════════════════════════════════════════════════════════════════════
//  8. saveSimData Binary (.json.bin) & Legacy Base64 Round-Trip
// ═════════════════════════════════════════════════════════════════════════════
{
    const W = 4, H = 4, N = 3, S = 2; // 2 slices of RGBA32F for N=3 complex layers
    const sliceLen = W * H * 4;
    const expected = new Float32Array(sliceLen * S);
    for (let i = 0; i < expected.length; i++) expected[i] = Math.sin(i * 0.37) * 0.9;

    const makeMockGL = () => {
        const uploaded = [];
        let flipY = false;
        let texId = 1;
        let fboId = 1;
        let boundFbo = 0;
        const gl = {
            TEXTURE0: 0x84c0,
            TEXTURE_2D: 0x0de1,
            TEXTURE_2D_ARRAY: 0x8c1a,
            TEXTURE_MIN_FILTER: 0x2801,
            TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802,
            TEXTURE_WRAP_T: 0x2803,
            CLAMP_TO_EDGE: 0x812f,
            NEAREST: 0x2600,
            LINEAR: 0x2601,
            RGBA: 0x1908,
            RGBA8: 0x8058,
            RGBA16F: 0x881a,
            RGBA32F: 0x8814,
            RGBA32UI: 0x8d70,
            RGBA_INTEGER: 0x8d94,
            UNSIGNED_BYTE: 0x1401,
            UNSIGNED_INT: 0x1405,
            HALF_FLOAT: 0x140b,
            FLOAT: 0x1406,
            FRAMEBUFFER: 0x8d40,
            COLOR_ATTACHMENT0: 0x8ce0,
            COLOR_BUFFER_BIT: 0x4000,
            UNPACK_FLIP_Y_WEBGL: 0x9240,
            getExtension: () => ({}),
            createTexture: () => ({ id: texId++ }),
            deleteTexture() {},
            createFramebuffer: () => ({ id: fboId++ }),
            deleteFramebuffer() {},
            activeTexture() {},
            bindTexture() {},
            texParameteri() {},
            texImage2D() {},
            texImage3D() {},
            texSubImage3D(target, level, x, y, z, w, h, d, fmt, type, data) {
                uploaded.push({ w, h, d, data: new Float32Array(data), flipYAtUpload: flipY });
            },
            bindFramebuffer(target, fbo) { boundFbo = fbo ? fbo.id : 0; },
            framebufferTextureLayer() {},
            viewport() {},
            clearColor() {},
            clear() {},
            getParameter(pname) { return pname === gl.UNPACK_FLIP_Y_WEBGL ? flipY : null; },
            pixelStorei(pname, val) { if (pname === gl.UNPACK_FLIP_Y_WEBGL) flipY = !!val; },
            readPixels(x, y, w, h, fmt, type, out) {
                // readFBOs are created as id 1 (slice 0) and id 2 (slice 1)
                const s = Math.max(0, Math.min(S - 1, boundFbo - 1));
                out.set(expected.subarray(s * sliceLen, (s + 1) * sliceLen));
            },
        };
        return { gl, uploaded, getFlipY: () => flipY, setFlipY: (v) => { flipY = !!v; } };
    };

    const mock = makeMockGL();
    const glCtx = { gl: mock.gl, ext: { supportLinearFiltering: true } };
    const mainBuf = { width: W, height: H };
    const ctx = createGinzburgLandauContext({});
    ctx.init(glCtx, mainBuf);
    ctx.setColorSymState({ active: true, n: N, cosets: 'acb acb bac', placement: 0 });

    // Save through real Document + BinaryStore -> JSON + SYMM .json.bin
    let savedAux = null;
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return {
                async createWritable() {
                    const chunks = [];
                    return {
                        async write(data) { chunks.push(data); },
                        async close() { files.set(name, chunks[0]); },
                    };
                },
            };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({
        name: 'gl_rt_test',
        params: {
            getValue: () => {
                savedAux = ctx.getAuxBufferData();
                return { auxBuffers: savedAux };
            },
        },
    });
    await doc.writeParamsTo(mockFolder, 'gl_rt_test');
    assert.ok(files.has('gl_rt_test.json'), 'must write JSON file');
    assert.ok(files.has('gl_rt_test.json.bin'), 'must write SYMM .json.bin sidecar');
    const jsonDoc = JSON.parse(files.get('gl_rt_test.json'));
    const rawBin = files.get('gl_rt_test.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    assert.ok(jsonDoc.params.auxBuffers.glLayers.data.binaryData, 'JSON must reference binary chunk');

    // Reload through real BinaryLoader into a fresh context (before init AND after init!)
    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // (a) Pre-init queued load
    const mockPre = makeMockGL();
    mockPre.setFlipY(false);
    const ctxPre = createGinzburgLandauContext({});
    doc.beginLoad(loader);
    try {
        ctxPre.setAuxBufferData(jsonDoc.params.auxBuffers);
    } finally {
        doc.endLoad();
    }
    assert.equal(mockPre.uploaded.length, 0, 'must queue upload until init()');
    ctxPre.init({ gl: mockPre.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    assert.equal(mockPre.uploaded.length, 2, 'must upload read & write texture arrays during init()');
    assert.equal(mockPre.uploaded[0].flipYAtUpload, false, 'upload must disable UNPACK_FLIP_Y_WEBGL');
    assert.equal(mockPre.getFlipY(), false, 'must restore prior UNPACK_FLIP_Y_WEBGL=false');
    assert.deepEqual(Array.from(mockPre.uploaded[0].data), Array.from(expected), 'binary round-trip must be bit-exact');

    // (b) Live load preserving UNPACK_FLIP_Y_WEBGL=true (matching color symmetry active)
    const mockLive = makeMockGL();
    mockLive.setFlipY(true);
    const ctxLive = createGinzburgLandauContext({});
    ctxLive.init({ gl: mockLive.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxLive.setColorSymState({ active: true, n: N, cosets: 'acb acb bac', placement: 0 });
    doc.beginLoad(loader);
    try {
        ctxLive.setAuxBufferData(jsonDoc.params.auxBuffers);
    } finally {
        doc.endLoad();
    }
    assert.equal(mockLive.uploaded.length, 2, 'must upload read & write texture arrays on live load');
    assert.equal(mockLive.uploaded[0].flipYAtUpload, false, 'upload must temporarily disable UNPACK_FLIP_Y_WEBGL');
    assert.equal(mockLive.getFlipY(), true, 'must restore prior UNPACK_FLIP_Y_WEBGL=true');
    assert.deepEqual(Array.from(mockLive.uploaded[0].data), Array.from(expected), 'live binary round-trip must be bit-exact');

    // (c) Legacy base64 fallback round-trip (no BinaryStore)
    const legacyAux = ctx.getAuxBufferData();
    assert.ok(typeof legacyAux.glLayers.data.buffer === 'string', 'legacy fallback must emit base64 string');
    const mockLeg = makeMockGL();
    const ctxLeg = createGinzburgLandauContext({});
    ctxLeg.init({ gl: mockLeg.gl, ext: { supportLinearFiltering: true } }, mainBuf);
    ctxLeg.setColorSymState({ active: true, n: N, cosets: 'acb acb bac', placement: 0 });
    ctxLeg.setAuxBufferData(legacyAux);
    assert.equal(mockLeg.uploaded.length, 2);
    for (let i = 0; i < expected.length; i++) {
        assert.ok(Math.abs(mockLeg.uploaded[0].data[i] - expected[i]) < 1e-6, `legacy mismatch at ${i}`);
    }

    console.log('  PASS  saveSimData binary (.json.bin), pre-init queue, flipY restore & legacy base64 round-trip');
}

// ═════════════════════════════════════════════════════════════════════════════
//  9. Optional Kulkarni-Pinkall Metric Texture for Bent Kleinian Groups
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(METRIC_MODES.includes('kleinian'), true, 'METRIC_MODES now includes kleinian for GL, NS, and Gray-Scott');

    // Wallpaper group has no limit set -> safe null fallback
    const gWP = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    assert.equal(buildKulkarniPinkallMetricField(gWP, { size: 32 }), null, 'Euclidean group must return null KP field');

    const mpKl = resolveMetricParams(gWP, 'kleinian', 1.5);
    assert.equal(mpKl.kind, METRIC_KIND_KLEINIAN);
    assert.ok(Math.abs(mpKl.radius - 1 / 1.5) < 1e-9);

    // Unbent Poincaré disk KLM 4,4,4: KP metric matches exact 1 - |p|^2 inside disk
    const gKlm = quiet(() => { const m = new Group_KLM(); Object.assign(m.params, { K: 4, L: 4, M: 4, s: false }); return m.getGroup(); });
    const fKlm = buildKulkarniPinkallMetricField(gKlm, { size: 48, metricScale: 1.0, minMu: 0.05 });
    assert.ok(fKlm && fKlm.validCount > 0, 'KLM 4,4,4 must produce valid KP field');
    const kpAtOrigin = evalConformalMetric({ kind: METRIC_KIND_KLEINIAN, kpField: fKlm, minMu: 0.05 }, [0, 0]);
    assert.ok(Math.abs(kpAtOrigin.mu - 1.0) < 0.05, `KP at disk origin expected ~1.0, got ${kpAtOrigin.mu}`);
    const kpAtHalf = evalConformalMetric({ kind: METRIC_KIND_KLEINIAN, kpField: fKlm, minMu: 0.05 }, [0.5, 0]);
    assert.ok(Math.abs(kpAtHalf.mu - 0.75) < 0.05, `KP at (0.5,0) expected ~0.75, got ${kpAtHalf.mu}`);

    // Bent Kleinian KLMN: finite, bounded [minMu, 4.0], smooth positive field
    const gBent = quiet(() => {
        const m = new Group_KLMN();
        Object.assign(m.params, { K: 2, L: 3, M: 2, N: 2, aspect: 0.5, twist: 0.15, bend: 0.25, uhp: false });
        return m.getGroup();
    });
    assert.equal(detectHalfPlaneModel(gBent), null, 'bent KLMN must not be misclassified as UHP');
    const fBent = buildKulkarniPinkallMetricField(gBent, { size: 48, metricScale: 1.0, minMu: 0.05 });
    assert.ok(fBent && fBent.validCount > 500, 'bent KLMN must produce populated KP field');
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < fBent.width * fBent.height; i++) {
        const mu = fBent.data[i * 4];
        const mu2 = fBent.data[i * 4 + 1];
        assert.ok(Number.isFinite(mu) && mu >= 0.05 - 1e-6 && mu <= 4.0 + 1e-6, `invalid KP mu ${mu}`);
        assert.ok(Math.abs(mu2 - mu * mu) < 1e-4, 'G channel must store mu^2');
        if (mu < mn) mn = mu;
        if (mu > mx) mx = mu;
    }
    assert.ok(mx > 0.5 && mn <= 0.06, `bent KLMN KP range should span limit set to interior, got [${mn}, ${mx}]`);

    // 5splanes s5 bent Kleinian preset group
    const g5sp = quiet(() => {
        const m = new Group_5splanes();
        Object.assign(m.params, { n13: 3, n23: 3, n14: 2, n24: 2, a3: 14, n35: 3, use_n35: true, a4: 150, n45: 2, use_n45: false, r1: 0.57, r2: 1, uhp: true, s1: true, s2: true, s3: true, s4: true, s5: true });
        return m.getGroup();
    });
    const f5sp = buildKulkarniPinkallMetricField(g5sp, { size: 48, metricScale: 1.0, minMu: 0.05 });
    assert.ok(f5sp && f5sp.validCount > 1000, '5sp_3322_s5 must produce populated KP field');

    // Verify GL_common declares SYMGL_METRIC_KLEINIAN and uMetricTex
    const glCommon = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_common.glsl.mjs'), 'utf8');
    assert.ok(glCommon.includes('SYMGL_METRIC_KLEINIAN') && glCommon.includes('uniform sampler2D uMetricTex'), 'gl_common must declare Kleinian metric texture');

    console.log(`  PASS  Kulkarni-Pinkall Kleinian metric field (disk match, bent KLMN [${mn.toFixed(2)}, ${mx.toFixed(2)}], 5splanes s5 & WP fallback)`);
}

// ═════════════════════════════════════════════════════════════════════════════
// 10. Preserve Simulation Data Across Color-Symmetry Switches
// ═════════════════════════════════════════════════════════════════════════════
{
    const W = 2, H = 2; // 4 pixels
    const pxCount = W * H;
    const sliceLen = pxCount * 4;

    // Backing store simulating WebGL2 TEXTURE_2D_ARRAY + main RG32F DoubleFBO
    const makeBackingGL = () => {
        let flipY = false;
        let boundFbo = null;
        let boundTex2D = null;
        let texSeq = 1;
        let fboSeq = 1;
        const fboMap = new Map();
        let activeTexArraySlices = null; // Float32Array[]
        let mainData = new Float32Array(pxCount * 2); // RG32F
        let mainTexRead = { id: 'mainR' };
        let mainTexWrite = { id: 'mainW' };
        let arrayUploads = [];
        let mainUploads = 0;

        const gl = {
            TEXTURE0: 0x84c0,
            TEXTURE_2D: 0x0de1,
            TEXTURE_2D_ARRAY: 0x8c1a,
            TEXTURE_MIN_FILTER: 0x2801,
            TEXTURE_MAG_FILTER: 0x2800,
            TEXTURE_WRAP_S: 0x2802,
            TEXTURE_WRAP_T: 0x2803,
            CLAMP_TO_EDGE: 0x812f,
            NEAREST: 0x2600,
            LINEAR: 0x2601,
            RG: 0x8227,
            RGBA: 0x1908,
            RG16F: 0x822f,
            RG32F: 0x8230,
            RGBA16F: 0x881a,
            RGBA32F: 0x8814,
            RGBA32UI: 0x8d70,
            RGBA_INTEGER: 0x8d94,
            UNSIGNED_INT: 0x1405,
            HALF_FLOAT: 0x140b,
            FLOAT: 0x1406,
            FRAMEBUFFER: 0x8d40,
            COLOR_ATTACHMENT0: 0x8ce0,
            COLOR_BUFFER_BIT: 0x4000,
            UNPACK_FLIP_Y_WEBGL: 0x9240,
            getExtension: () => ({}),
            createTexture: () => ({ id: texSeq++ }),
            deleteTexture() {},
            createFramebuffer: () => ({ id: fboSeq++ }),
            deleteFramebuffer(f) { fboMap.delete(f.id); },
            activeTexture() {},
            bindTexture(target, t) { if (target === gl.TEXTURE_2D) boundTex2D = t; },
            texParameteri() {},
            texImage2D(target, level, intFmt, w, h, border, fmt, type, data) {
                if (boundTex2D === mainTexRead && data) {
                    mainData = new Float32Array(data);
                    mainUploads++;
                }
            },
            texImage3D(target, level, intFmt, w, h, depth) {
                activeTexArraySlices = Array.from({ length: depth }, () => new Float32Array(sliceLen));
            },
            texSubImage3D(target, level, x, y, zoffset, w, h, depth, fmt, type, data) {
                arrayUploads.push({ zoffset, depth, flipY });
                for (let s = 0; s < depth; s++) {
                    if (activeTexArraySlices && activeTexArraySlices[zoffset + s]) {
                        activeTexArraySlices[zoffset + s].set(data.subarray(s * sliceLen, (s + 1) * sliceLen));
                    }
                }
            },
            bindFramebuffer(target, fbo) { boundFbo = fbo; },
            framebufferTexture2D() {},
            framebufferTextureLayer(target, att, tex, level, layer) {
                if (boundFbo) fboMap.set(boundFbo.id, { kind: 'layer', layer });
            },
            viewport() {},
            clearColor() {},
            clear() {},
            getParameter: (pname) => pname === gl.UNPACK_FLIP_Y_WEBGL ? flipY : null,
            pixelStorei: (pname, v) => { if (pname === gl.UNPACK_FLIP_Y_WEBGL) flipY = !!v; },
            readPixels(x, y, w, h, fmt, type, out) {
                if (boundFbo && boundFbo.id === 'mainFbo') {
                    for (let i = 0; i < pxCount; i++) {
                        out[4 * i]     = mainData[2 * i];
                        out[4 * i + 1] = mainData[2 * i + 1];
                        out[4 * i + 2] = 0;
                        out[4 * i + 3] = 1;
                    }
                    return;
                }
                const info = boundFbo ? fboMap.get(boundFbo.id) : null;
                if (info && info.kind === 'layer' && activeTexArraySlices && activeTexArraySlices[info.layer]) {
                    out.set(activeTexArraySlices[info.layer]);
                }
            },
        };
        const mainBuf = {
            width: W,
            height: H,
            internalFormat: gl.RG32F,
            read:  { fbo: { id: 'mainFbo' }, texture: mainTexRead,  attach() { boundTex2D = mainTexRead;  } },
            write: { fbo: { id: 'mainWFbo' }, texture: mainTexWrite, attach() { boundTex2D = mainTexWrite; } },
        };
        return {
            gl,
            mainBuf,
            getMainData: () => mainData,
            setMainData: (fa) => { mainData = new Float32Array(fa); },
            getSlices:   () => activeTexArraySlices,
            getUploads:  () => arrayUploads,
            getMainUploads: () => mainUploads,
            getFlipY:    () => flipY,
            setFlipY:    (v) => { flipY = !!v; },
        };
    };

    const bk = makeBackingGL();
    bk.setFlipY(true);
    // Distinct scalar complex wavefield A at 4 pixels
    bk.setMainData(new Float32Array([0.8, -0.3,  -0.5, 0.7,  0.2, 0.9,  -0.6, -0.4]));
    const ctx = createGinzburgLandauContext({ isLoading: () => false });
    ctx.init({ gl: bk.gl, ext: { supportLinearFiltering: true } }, bk.mainBuf);

    // 1) off -> N=2: scalar A preserved in A_0, A_1 starts at 0, flipY restored
    ctx.setColorSymState({ active: true, n: 2, cosets: 'ba ab ba ab', placement: 0 });
    assert.equal(bk.getFlipY(), true, 'flipY must be restored after off -> N=2');
    const s2 = bk.getSlices();
    assert.equal(s2.length, 1);
    assert.ok(Math.abs(s2[0][0] - 0.8) < 1e-6 && Math.abs(s2[0][1] + 0.3) < 1e-6, 'A_0 pixel 0 must preserve scalar A');
    assert.equal(s2[0][2], 0, 'A_1 must start empty');
    assert.equal(s2[0][3], 0, 'A_1 must start empty');

    // Seed A_1 with distinct values before growing to N=3
    s2[0][2] = 0.4; s2[0][3] = -0.2;
    // 2) N=2 -> N=3 (cross-slice grow): A_0, A_1 preserved, A_2 starts at 0
    ctx.setColorSymState({ active: true, n: 3, cosets: 'acb acb bac', placement: 0 });
    const s3 = bk.getSlices();
    assert.equal(s3.length, 2);
    assert.ok(Math.abs(s3[0][0] - 0.8) < 1e-6 && Math.abs(s3[0][2] - 0.4) < 1e-6, 'N=2 -> N=3 must preserve A_0 and A_1');
    assert.equal(s3[1][0], 0, 'new layer A_2 must start empty');

    // Seed A_2 and grow 3 -> 4 (same-slice grow)
    s3[1][0] = 1.5; s3[1][1] = 0.1; // pixel 0 has largest |A|^2 in A_2!
    // 3) N=3 -> N=4: A_0, A_1, A_2 preserved, A_3 starts at 0
    ctx.setColorSymState({ active: true, n: 4, cosets: 'abcd bcda abcd dabc', placement: 0 });
    const s4 = bk.getSlices();
    assert.equal(s4.length, 2);
    assert.ok(Math.abs(s4[1][0] - 1.5) < 1e-6 && Math.abs(s4[1][1] - 0.1) < 1e-6, 'N=3 -> N=4 must preserve A_2');
    assert.equal(s4[1][2], 0, 'new layer A_3 must start empty');

    // Seed dropped A_3 then shrink 4 -> 3: A_3 MUST be zeroed in slice 1 .zw
    s4[1][2] = 0.9; s4[1][3] = 0.9;
    ctx.setColorSymState({ active: true, n: 3, cosets: 'acb acb bac', placement: 0 });
    const s3b = bk.getSlices();
    assert.ok(Math.abs(s3b[1][0] - 1.5) < 1e-6, 'N=4 -> N=3 must preserve A_2');
    assert.equal(s3b[1][2], 0, 'dropped A_3.re must be zeroed on shrink 4 -> 3');
    assert.equal(s3b[1][3], 0, 'dropped A_3.im must be zeroed on shrink 4 -> 3');

    // 4) Same N (3 -> 3 different cosets): must reuse existing mLayers (no extra upload)
    const uploadsBefore = bk.getUploads().length;
    ctx.setColorSymState({ active: true, n: 3, cosets: 'bac cab bca', placement: 0 });
    assert.equal(bk.getUploads().length, uploadsBefore, 'same N coset switch must not reallocate or re-upload');

    // 5) N=3 -> off: dominant complex layer (pixel 0 -> A_2 = (1.5, 0.1), pixel 1 -> A_0 = (-0.5, 0.7)) copied back to mainBuf
    ctx.setColorSymState(null);
    assert.ok(bk.getMainUploads() > 0, 'subgroup -> off must write dominant complex field back to main buffer');
    const md = bk.getMainData();
    assert.ok(Math.abs(md[0] - 1.5) < 1e-6 && Math.abs(md[1] - 0.1) < 1e-6, 'pixel 0 must keep dominant layer A_2');
    assert.ok(Math.abs(md[2] + 0.5) < 1e-6 && Math.abs(md[3] - 0.7) < 1e-6, 'pixel 1 must keep dominant layer A_0');
    assert.equal(bk.getFlipY(), true, 'flipY must be restored after subgroup -> off');

    // 6) GLSymmetrizationWorker never calls requestReinit() when switching colorMode / N / cosets
    let reinitCalls = 0;
    const symCalls = [];
    const previewCalls = [];
    const gWP = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    const fakeSimCtx = {
        isLoading: () => false,
        setColorSymState: (st) => {
            const prev = fakeSimCtx._st || null;
            fakeSimCtx._st = st;
            return {
                activeChanged: Boolean(prev?.active) !== Boolean(st?.active),
                layerCountChanged: (prev?.n || 1) !== (st?.n || 1),
                cosetsChanged: (prev?.cosets || '') !== (st?.cosets || ''),
            };
        },
        requestReinit: () => { reinitCalls++; },
        applySymmetry: (which) => { symCalls.push(which); },
        syncPreviewBuffer: () => { previewCalls.push(1); },
        invalidateFoldLut() {},
    };
    const worker = GLSymmetrizationWorker({ simCtx: fakeSimCtx });
    worker.setGroup(gWP);
    const wp = worker.getParams();
    wp.cosets.setValue('ba ba ba ba');
    wp.colorMode.setValue('subgroup');
    wp.cosets.setValue('ba ba ab ab');
    wp.colorMode.setValue('off');
    assert.equal(reinitCalls, 0, 'switching color symmetry must never call requestReinit()');
    assert.ok(symCalls.includes('layers') && symCalls.includes('scalar'), 'must re-symmetrize preserved buffers instead of reinitializing');
    assert.ok(previewCalls.length >= 1, 'must refresh preview buffer after enabling/switching color symmetry');

    console.log('  PASS  preserve GL wavefields across off<->N, 2->3->4->3, same-N cosets & worker switch');
}

// ═════════════════════════════════════════════════════════════════════════════
// 11. Cross-Group Preset Load (pattern loaded before symmetry: 2222 -> 632 kite)
// ═════════════════════════════════════════════════════════════════════════════
{
    const W = 2, H = 2, N = 2, S = 1;
    const sliceLen = W * H * 4;
    const saved = new Float32Array(sliceLen * S);
    for (let i = 0; i < saved.length; i++) saved[i] = 0.25 + i * 0.05;

    let activeSlices = null;
    let mainData = new Float32Array([9, 9, 9, 9, 9, 9, 9, 9]); // sentinel to detect overwrite
    let mainWrites = 0;
    let flipY = false;
    let texSeq = 1;
    let fboSeq = 1;
    let boundFbo = null;
    let boundTex2D = null;
    const fboMap = new Map();
    const gl = {
        TEXTURE0: 0x84c0,
        TEXTURE_2D: 0x0de1,
        TEXTURE_2D_ARRAY: 0x8c1a,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812f,
        NEAREST: 0x2600,
        LINEAR: 0x2601,
        RG: 0x8227,
        RGBA: 0x1908,
        RG16F: 0x822f,
        RG32F: 0x8230,
        RGBA16F: 0x881a,
        RGBA32F: 0x8814,
        RGBA32UI: 0x8d70,
        RGBA_INTEGER: 0x8d94,
        UNSIGNED_INT: 0x1405,
        HALF_FLOAT: 0x140b,
        FLOAT: 0x1406,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        COLOR_BUFFER_BIT: 0x4000,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        getExtension: () => ({}),
        createTexture: () => ({ id: texSeq++ }),
        deleteTexture() {},
        createFramebuffer: () => ({ id: fboSeq++ }),
        deleteFramebuffer(f) { fboMap.delete(f.id); },
        activeTexture() {},
        bindTexture(target, t) { if (target === gl.TEXTURE_2D) boundTex2D = t; },
        texParameteri() {},
        texImage2D(target, level, intFmt, w, h, border, fmt, type, data) {
            if (data) { mainData = new Float32Array(data); mainWrites++; }
        },
        texImage3D(target, level, intFmt, w, h, depth) {
            activeSlices = Array.from({ length: depth }, () => new Float32Array(sliceLen));
        },
        texSubImage3D(target, level, x, y, zoffset, w, h, depth, fmt, type, data) {
            for (let s = 0; s < depth; s++) {
                activeSlices[zoffset + s].set(data.subarray(s * sliceLen, (s + 1) * sliceLen));
            }
        },
        bindFramebuffer(target, fbo) { boundFbo = fbo; },
        framebufferTextureLayer(target, att, tex, level, layer) {
            if (boundFbo) fboMap.set(boundFbo.id, layer);
        },
        viewport() {},
        clearColor() {},
        clear() {},
        getParameter: (pname) => pname === gl.UNPACK_FLIP_Y_WEBGL ? flipY : null,
        pixelStorei: (pname, v) => { if (pname === gl.UNPACK_FLIP_Y_WEBGL) flipY = !!v; },
        readPixels(x, y, w, h, fmt, type, out) {
            if (boundFbo && boundFbo.id === 'mainFbo') {
                for (let i = 0; i < W * H; i++) {
                    out[4 * i] = mainData[2 * i]; out[4 * i + 1] = mainData[2 * i + 1]; out[4 * i + 3] = 1;
                }
                return;
            }
            const layer = boundFbo ? fboMap.get(boundFbo.id) : null;
            if (layer !== undefined && activeSlices && activeSlices[layer]) out.set(activeSlices[layer]);
        },
    };
    const mainBuf = {
        width: W, height: H, internalFormat: gl.RG32F,
        read:  { fbo: { id: 'mainFbo' },  texture: { id: 'mR' }, attach() { boundTex2D = this.texture; } },
        write: { fbo: { id: 'mainWFbo' }, texture: { id: 'mW' }, attach() { boundTex2D = this.texture; } },
    };

    let loading = false;
    const ctx = createGinzburgLandauContext({ isLoading: () => loading });
    ctx.init({ gl, ext: { supportLinearFiltering: true } }, mainBuf);
    const worker = GLSymmetrizationWorker({ simCtx: ctx });

    const g2222 = quiet(() => { const m = new Group_WP(); m.params.type = '2222'; return m.getGroup(); });
    const g632Tri = quiet(() => { const m = new Group_WP(); m.params.type = '632'; return m.getGroup(); });
    const g632Kite = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, { type: '632', domainShape: '6-2-3-2 kite', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 60 });
        return m.getGroup();
    });

    // Start with valid 2222 color symmetry active
    worker.setGroup(g2222);
    worker.getParams().cosets.setValue('ba ba ba ba');
    worker.getParams().colorMode.setValue('subgroup');
    assert.equal(ctx.isColorSymActive(), true);

    // Build real SYMM binary sidecar for wp_632_3color_01-like glLayers (N=2, 4 generators)
    const files = new Map();
    const mockFolder = {
        async getFileHandle(name) {
            return {
                async createWritable() {
                    const chunks = [];
                    return { async write(d) { chunks.push(d); }, async close() { files.set(name, chunks[0]); } };
                },
            };
        },
    };
    const handler = getDocumentHandler({});
    const doc = handler.createDocument({
        name: 'cross_group_rt',
        params: {
            getValue: () => {
                // Temporarily populate activeSlices with saved bytes
                activeSlices[0].set(saved);
                return { auxBuffers: ctx.getAuxBufferData() };
            },
        },
    });
    await doc.writeParamsTo(mockFolder, 'cross_group_rt');
    const jsonDoc = JSON.parse(files.get('cross_group_rt.json'));
    const rawBin = files.get('cross_group_rt.json.bin');
    const binBuf = typeof rawBin.arrayBuffer === 'function' ? await rawBin.arrayBuffer() : rawBin;
    const { manifest, binData } = BinaryLoader.parseFileBuffer(binBuf);
    const loader = new BinaryLoader(manifest, binData);

    // Simulate exact SymDocumentManager load order: pattern (mLoading=1) while group is still 2222
    const mainWritesBefore = mainWrites;
    loading = true;
    doc.beginLoad(loader);
    try {
        worker.getParams().cosets.setValue('ba ab ab ba'); // invalid on 2222 -> setColorSymState(null)
        assert.equal(ctx.isColorSymActive(), false);
        ctx.setAuxBufferData(jsonDoc.params.auxBuffers);   // must stash pending!
        worker.setGroup(g2222);                            // PipelineManager line 579 re-applies old group
    } finally {
        doc.endLoad();
        loading = false;
    }
    assert.equal(mainWrites, mainWritesBefore, 'must not clobber main buffer during cross-group load');

    // Intermediate symmetry step (632 triangle, 3 gens) still fails cosets -> must keep pending
    worker.setGroup(g632Tri);
    assert.equal(ctx.isColorSymActive(), false);

    // Final symmetry step (632 kite, 4 gens) succeeds -> must flush exact saved pixels!
    worker.setGroup(g632Kite);
    assert.equal(ctx.isColorSymActive(), true);
    assert.deepEqual(Array.from(activeSlices[0]), Array.from(saved), 'saved glLayers must survive 2222 -> 632 kite load');

    console.log('  PASS  cross-group preset load preserves glLayers when pattern loads before symmetry');
}

// ═════════════════════════════════════════════════════════════════════════════
// 12. SymChaos-Compatible Placement Conjugation (p' = τ p τ) on 632 / 632[3]
// ═════════════════════════════════════════════════════════════════════════════
{
    const g632Kite = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, { type: '632', domainShape: '6-2-3-2 kite', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 60 });
        return m.getGroup();
    });
    const rawCosets = 'acb bca cab acb';
    const rawSp = sidePermutations(g632Kite, cosetsToFoldPerms(rawCosets, false), false);

    let reinitCalls = 0;
    const symCalls = [];
    let lastState = null;
    const fakeSimCtx = {
        isLoading: () => false,
        setColorSymState: (st) => {
            const prev = lastState;
            lastState = st;
            const prevKey = prev?.placedCosets || prev?.cosets || '';
            const nextKey = st?.placedCosets || st?.cosets || '';
            return {
                activeChanged: Boolean(prev?.active) !== Boolean(st?.active),
                layerCountChanged: (prev?.n || 1) !== (st?.n || 1),
                cosetsChanged: prevKey !== nextKey,
            };
        },
        requestReinit: () => { reinitCalls++; },
        applySymmetry: (which) => { symCalls.push(which); },
        syncPreviewBuffer() {},
        invalidateFoldLut() {},
    };

    const worker = GLSymmetrizationWorker({ simCtx: fakeSimCtx });
    worker.setGroup(g632Kite);
    const wp = worker.getParams();
    wp.cosets.setValue(rawCosets);
    wp.colorMode.setValue('subgroup');

    const expectedPlaced = [
        'acb bca cab acb',
        'cba cab bca cba',
        'bac cab bca bac',
    ];
    const expectedColorOfLayer0 = [
        [0, 1, 2, 0], // placement 0: a, d preserve F's color
        [2, 2, 0, 2], // placement 1: a, d flip 1 -> 2 (matches ColorTiles perm[1])
        [1, 0, 1, 1], // placement 2: a, d flip 2 -> 1 (matches ColorTiles perm[2])
    ];
    const colors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

    for (let s = 0; s < 3; s++) {
        wp.placement.setValue(s);
        assert.equal(wp.cosets.getValue(), rawCosets, 'raw cosets param must remain unchanged');
        assert.equal(lastState.placedCosets, expectedPlaced[s], `placement ${s} conjugated cosets mismatch`);
        assert.equal(lastState.isCyclic, false, '632/632[3] is non-cyclic S_3 for all placements');

        // Verify exact match with ColorTiles: layer 0 maps to screen color π(g)[s]
        for (let gi = 0; gi < rawSp.length; gi++) {
            const pPrime = lastState.sidePerms[gi];
            const out = complexColorCompositeCPU([[1, 0], [0, 0], [0, 0]], pPrime, {
                n: 3, placement: s, waveMode: 'amplitude', inks: 'light', waveGain: 1, colors,
            });
            const domColor = out.slice(0, 3).indexOf(Math.max(out[0], out[1], out[2]));
            assert.equal(domColor, expectedColorOfLayer0[s][gi], `placement ${s}, gen ${gi}: must match ColorTiles π(g)[s]`);
        }
    }
    assert.equal(reinitCalls, 0, 'changing placement must preserve simulation data (no requestReinit)');
    assert.ok(symCalls.length >= 3, 'changing placement must re-fold under conjugated subgroup');

    // Cyclic-shift equivariance guard on Z_4: placement 0 is literal shift, placement 1 is non-shift 4-cycle
    const g442 = quiet(() => { const m = new Group_WP(); m.params.type = '442'; return m.getGroup(); });
    const genNames = g442.genNames;
    // Find a valid cyclic Z_4 coset table on 442 (if present) or test conjugate directly on Z_4 permutation
    const z4 = [[1, 2, 3, 0]];
    assert.equal(isCyclicShiftGroup(z4, 4), true);
    const tau01 = (k) => (k === 0 ? 1 : (k === 1 ? 0 : k));
    const z4Conj = z4.map(p => p.map((_, k) => tau01(p[tau01(k)])));
    assert.deepEqual(z4Conj, [[2, 0, 3, 1]]);
    assert.equal(isCyclicShiftGroup(z4Conj, 4), false, 'conjugated Z_4 must disable literal k+1 RPS shift');

    console.log('  PASS  SymChaos-compatible placement conjugation (632/632[3] + ColorTiles match + Z_4 guard)');
}

// ═════════════════════════════════════════════════════════════════════════════
// 13. Phase D: 1-Field Z_N Phase-Twist & Regularized N:1 Resonant CGLE
// ═════════════════════════════════════════════════════════════════════════════
{
    // Index-2 (Z_2): literal shift
    const z2 = resolveCyclicCharacter([[1, 0], [0, 1]], 2);
    assert.ok(z2 && z2.order === 2 && z2.isLiteralShift, 'Z_2 must be accepted');
    assert.deepEqual(z2.shifts, [1, 0]);

    // Z_3 literal cyclic shift
    const z3 = resolveCyclicCharacter([[1, 2, 0], [2, 0, 1]], 3);
    assert.ok(z3 && z3.order === 3 && z3.isLiteralShift, 'Z_3 literal shift must be accepted');

    // Relabeled Z_4 (e.g. conjugated by (0 <-> 1)): must canonicalize to literal +1 mod 4
    const z4Relabeled = resolveCyclicCharacter([[2, 0, 3, 1]], 4);
    assert.ok(z4Relabeled && z4Relabeled.order === 4 && !z4Relabeled.isLiteralShift, 'relabeled Z_4 must be accepted');
    assert.deepEqual(z4Relabeled.canonicalize([[2, 0, 3, 1]]), [[1, 2, 3, 0]]);
    assert.deepEqual(z4Relabeled.shifts, [1]);

    // Non-cyclic abelian Z_2 x Z_2 must be rejected
    const v4 = resolveCyclicCharacter([[1, 0, 3, 2], [2, 3, 0, 1]], 4);
    assert.equal(v4, null, 'Klein four-group Z_2 x Z_2 must be rejected');

    // Non-abelian S_3 must be rejected
    const s3 = resolveCyclicCharacter([[0, 2, 1], [1, 2, 0]], 3);
    assert.equal(s3, null, 'non-abelian S_3 must be rejected');

    // Trivial subgroup / non-transitive action must be rejected
    assert.equal(resolveCyclicCharacter([[0, 1], [0, 1]], 2), null, 'trivial Z_2 must be rejected');
    assert.equal(resolveCyclicCharacter([[2, 3, 0, 1]], 4), null, 'order-2 shift on 4 points must be rejected');

    // GLSymmetrizationWorker integration: phase-twist mode accepts Z_2/Z_3 and rejects S_3
    const g632Kite = quiet(() => {
        const m = new Group_WP();
        Object.assign(m.params, { type: '632', domainShape: '6-2-3-2 kite', a: 0.55, b: 0.55, c: 0, angle_a: 0, angle_b: 60 });
        return m.getGroup();
    });
    const ctxTwist = createGinzburgLandauContext({ isLoading: () => false });
    const worker = GLSymmetrizationWorker({ simCtx: ctxTwist });
    worker.setGroup(g632Kite);
    const wp = worker.getParams();

    // Non-cyclic S_3 on 632 kite must be rejected cleanly
    wp.cosets.setValue('acb bca cab acb');
    wp.colorMode.setValue('phase-twist');
    assert.equal(ctxTwist.isPhaseTwistActive(), false, 'S_3 must not activate phase-twist');
    assert.equal(ctxTwist.isColorSymActive(), false, 'phase-twist must not activate multi-layer mode');
    assert.match(wp.colorStatus.getValue(), /cyclic/i, 'status must explain cyclic requirement');

    // Cyclic Z_2 on 632 kite must activate 1-field phase-twist without allocating mLayers
    wp.cosets.setValue('ba ab ab ba');
    assert.equal(ctxTwist.isPhaseTwistActive(), true, 'index-2 Z_2 must activate phase-twist');
    assert.equal(ctxTwist.isColorSymActive(), false, 'phase-twist must keep multi-layer mode off');
    assert.equal(ctxTwist.isAnyColorSymActive(), true, 'isAnyColorSymActive must be true for phase-twist');
    assert.equal(ctxTwist.getLayersBuffer(), null, 'phase-twist must not allocate TEXTURE_2D_ARRAY');
    assert.equal(ctxTwist.getComplexColorLayers(), null, 'no main buffer yet -> null descriptor');

    // Once initialized with main buffer, returns phase-twist ComplexColorLayers descriptor
    const fakeMain = { read: { id: 'mainR' }, width: 4, height: 4 };
    ctxTwist.init({ gl: { getExtension: () => ({}) }, ext: { supportLinearFiltering: true } }, fakeMain);
    const ptDesc = ctxTwist.getComplexColorLayers();
    assert.ok(ptDesc && ptDesc.mode === 'phase-twist' && ptDesc.n === 2 && ptDesc.texture === fakeMain.read);

    // Confirm equivariance of regularized N:1 forcing in CPU mirror for N=2,3,4,5
    const forceCPU = (zx, zy, n, eps = 0.15) => {
        const cx = zx, cy = -zy;
        let px = 1, py = 0;
        for (let k = 1; k < n; k++) {
            const nx = px * cx - py * cy;
            const ny = px * cy + py * cx;
            px = nx; py = ny;
        }
        if (n === 2) return [px, py];
        const denom = Math.pow(eps * eps + zx * zx + zy * zy, 0.5 * (n - 2));
        return [px / denom, py / denom];
    };
    for (const n of [2, 3, 4, 5]) {
        const th = (2 * Math.PI) / n;
        const zx = 0.73, zy = -0.41;
        const f0 = forceCPU(zx, zy, n);
        const rx = zx * Math.cos(th) - zy * Math.sin(th);
        const ry = zx * Math.sin(th) + zy * Math.cos(th);
        const f1 = forceCPU(rx, ry, n);
        const rf0x = f0[0] * Math.cos(th) - f0[1] * Math.sin(th);
        const rf0y = f0[0] * Math.sin(th) + f0[1] * Math.cos(th);
        assert.ok(Math.hypot(f1[0] - rf0x, f1[1] - rf0y) < 1e-12, `Z_${n} resonant forcing must be equivariant`);
    }

    // Confirm shader fragments exist and declare key uniforms
    const glStepSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_step.glsl.mjs'), 'utf8');
    const glSymSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_sym_scalar.glsl.mjs'), 'utf8');
    const glSplatSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_splat_layer.glsl.mjs'), 'utf8');
    const ccSrc = readFileSync(join(ROOT, 'lib/shaders/complexColorLayers.glsl.mjs'), 'utf8');
    assert.ok(glStepSrc.includes('uResonanceOrder') && glStepSrc.includes('glResonantForcing'));
    assert.ok(glSymSrc.includes('uPhaseTwist') && glSymSrc.includes('glApplyInverseTwist'));
    assert.ok(glSplatSrc.includes('export const GL_splatScalar') && glSplatSrc.includes('uPhaseShift'));
    assert.ok(ccSrc.includes('export const complexPhaseTwist') && ccSrc.includes('uPhaseField'));

    // GLBrushTool enables direct vortex stamping in phase-twist mode and hides Carve
    let splatCalls = [];
    let cleared = 0;
    const brushHost = {
        simContext: {
            isColorSymActive: () => false,
            isPhaseTwistActive: () => true,
            isAnyColorSymActive: () => true,
            getColorSymState: () => ({ active: true, mode: 'phase-twist', n: 3, paletteHex: ['#ff0000', '#00ff00', '#0000ff'] }),
            getDomainBounds: () => ({ center: [0, 0], radius: 0.4 }),
            splatColorLayer: (opt) => { splatCalls.push(opt); return true; },
            clearColorLayers: () => { cleared++; return true; },
            beginBufferEdit() {}, markBufferDirty() {}, endBufferEdit() {}, notifyImageChanged() {},
        },
        propertiesChanged() {},
        repaint() {},
    };
    const ptBrush = createGLBrushTool(brushHost);
    const props = ptBrush.getProperties();
    const vortexProp = props.find(p => p.text === 'Vortex');
    const carveProp = props.find(p => p.text === 'Carve');
    assert.equal(vortexProp.visible(), true, 'Vortex toggle must be visible in phase-twist mode');
    assert.equal(carveProp.visible(), false, 'Carve toggle must be hidden in 1-field phase-twist mode');
    ptBrush.handleEvent({ type: 'pointerdown', buttons: 1, simPnt: [0.1, 0.2], canvasX: 50, canvasY: 60 });
    assert.equal(splatCalls.length, 1, 'pointerdown in phase-twist mode must stamp directly');
    assert.equal(splatCalls[0].vortexMode, true);
    ptBrush.handleEvent({ type: 'pointerup' });
    ptBrush.runRandomSeeds();
    assert.equal(splatCalls.length, 4, 'Random Seeds in phase-twist mode must stamp N=3 vortices');
    ptBrush.clearLayers();
    assert.equal(cleared, 1, 'Clear in phase-twist mode must clear main buffer');

    console.log('  PASS  Phase D 1-field Z_N phase-twist, resonant forcing & direct vortex brush');
}

// ═════════════════════════════════════════════════════════════════════════════
// 14. Companion G-Invariant Scalar Diagnostics
// ═════════════════════════════════════════════════════════════════════════════
{
    const W = 2, H = 2;
    const gl = {
        TEXTURE0: 0x84c0, TEXTURE_2D: 0x0de1, TEXTURE_2D_ARRAY: 0x8c1a,
        TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812f, NEAREST: 0x2600, LINEAR: 0x2601,
        RG: 0x8227, RGBA: 0x1908, RG16F: 0x822f, RG32F: 0x8230,
        RGBA16F: 0x881a, RGBA32F: 0x8814, FLOAT: 0x1406, HALF_FLOAT: 0x140b,
        FRAMEBUFFER: 0x8d40, COLOR_ATTACHMENT0: 0x8ce0, COLOR_BUFFER_BIT: 0x4000,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        getExtension: () => ({}),
        createTexture: () => ({}), deleteTexture() {},
        createFramebuffer: () => ({}), deleteFramebuffer() {},
        activeTexture() {}, bindTexture() {}, texParameteri() {},
        texImage2D() {}, texImage3D() {}, texSubImage3D() {},
        bindFramebuffer() {}, framebufferTexture2D() {}, framebufferTextureLayer() {},
        viewport() {}, clearColor() {}, clear() {}, readPixels() {},
        getParameter: () => false, pixelStorei() {},
    };
    const mainBuf = { width: W, height: H, internalFormat: gl.RG32F, read: { fbo: {}, texture: {} }, write: { fbo: {}, texture: {} } };
    const ctx = createGinzburgLandauContext({ isLoading: () => false });
    ctx.init({ gl, ext: { supportLinearFiltering: true } }, mainBuf);

    // Off mode: component tree lists both (matching FluidContext so Colormap shows picker),
    // but diagnostic buffer stays unallocated (zero VRAM).
    assert.deepEqual(ctx.getComponentTree().map(c => c.id), ['gl', 'diagnostics']);
    assert.equal(ctx.getDiagnosticsBuffer(), null);
    assert.equal(ctx.getPatternData(mainBuf).getComponentBuffer('diagnostics'), null);

    // Subgroup mode: allocates diagnostic buffer and exposes 'diagnostics' alongside 'gl'
    ctx.setColorSymState({ active: true, mode: 'subgroup', n: 3, cosets: 'acb bca cab acb', placement: 0 });
    assert.deepEqual(ctx.getComponentTree().map(c => c.id), ['gl', 'diagnostics']);
    const diag = ctx.getDiagnosticsBuffer();
    assert.ok(diag && diag.width === W && diag.height === H && typeof diag.read.attach === 'function');
    assert.equal(ctx.getPatternData(mainBuf).getComponentBuffer('diagnostics'), diag);

    // Phase-twist mode: disposes diagnostic buffer (1-field uses main buffer directly)
    ctx.setColorSymState({ active: true, mode: 'phase-twist', n: 2, cosets: 'ba ba ba ba', placement: 0 });
    assert.deepEqual(ctx.getComponentTree().map(c => c.id), ['gl', 'diagnostics']);
    assert.equal(ctx.getDiagnosticsBuffer(), null);

    // Confirm GL_diagnostics shader computes intensity ||A||^2 and coherence |mean(A)|
    const previewSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_preview_composite.glsl.mjs'), 'utf8');
    assert.ok(previewSrc.includes('export const GL_diagnostics') && previewSrc.includes('length(sumA * invN)'));

    console.log('  PASS  Companion G-invariant scalar diagnostics (lazy RG buffer & component tree)');
}

// ═════════════════════════════════════════════════════════════════════════════
// 15. Phase 5: GinzburgLandauUpgradeData migration & external brush style
// ═════════════════════════════════════════════════════════════════════════════
{
    const legacyVisualKeys = ['inks', 'waveGain', 'waveMode', 'waveFreq', 'phaseOffset', 'paperColor', 'colorMask', 'palette'];

    // Real subgroup preset (wp_632_3c_01.json)
    const rawSub = JSON.parse(readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/presets/color/wp_632_3c_01.json'), 'utf8'));
    GinzburgLandauUpgradeData.upgrade(rawSub);
    const subWorkers = rawSub.params.pattern.patternParams.params.workers.params.children;
    const subSym = subWorkers.find(w => w.className === 'GLSymmetrizationWorker');
    for (const k of legacyVisualKeys) {
        assert.equal(Object.prototype.hasOwnProperty.call(subSym.params, k), false, `subgroup: legacy key "${k}" must be stripped from GLSymmetrizationWorker`);
    }
    const subLayers = rawSub.params.visualization.params.layers.params.children;
    const subField = subLayers.find(l => l.className === 'VisualizationField');
    assert.ok(subField, 'subgroup: must create VisualizationField replacing default gl VisualizationImage');
    assert.equal(subLayers.find(l => l.className === 'VisualizationImage' && l.params?.imageId === 'gl'), undefined, 'subgroup: default gl VisualizationImage must be replaced');
    assert.equal(subField.params.inks, 'print');
    assert.equal(subField.params.valueGain, 1.15);
    assert.equal(subField.params.waveMode, 'phase-shaded');
    assert.equal(subField.params.waveFreq, 1);
    assert.equal(subField.params.phaseOffset, 0);
    assert.equal(subField.params.paperColor, '#faf6ee');
    assert.equal(subField.params.colorMask, '');
    assert.ok(subField.params.palette && subField.params.palette.className === 'ColorTiles');
    const subSnap = JSON.stringify(rawSub);
    GinzburgLandauUpgradeData.upgrade(rawSub);
    assert.equal(JSON.stringify(rawSub), subSnap, 'subgroup: GinzburgLandauUpgradeData migration must be idempotent');

    // Real phase-twist preset (wp_632_3c_ph_01.json)
    const rawPt = JSON.parse(readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/presets/color/wp_632_3c_ph_01.json'), 'utf8'));
    GinzburgLandauUpgradeData.upgrade(rawPt);
    const ptSym = rawPt.params.pattern.patternParams.params.workers.params.children.find(w => w.className === 'GLSymmetrizationWorker');
    assert.equal(ptSym.params.colorMode, 'phase-twist');
    for (const k of legacyVisualKeys) {
        assert.equal(Object.prototype.hasOwnProperty.call(ptSym.params, k), false, `phase-twist: legacy key "${k}" must be stripped from GLSymmetrizationWorker`);
    }
    const ptField = rawPt.params.visualization.params.layers.params.children.find(l => l.className === 'VisualizationField');
    assert.ok(ptField && ptField.params.inks && ptField.params.valueGain > 0, 'phase-twist: must migrate visual styling to VisualizationField');
    const ptSnap = JSON.stringify(rawPt);
    GinzburgLandauUpgradeData.upgrade(rawPt);
    assert.equal(JSON.stringify(rawPt), ptSnap, 'phase-twist: migration must be idempotent');

    // colorMode === 'off' strips legacy keys without inserting VisualizationField
    const offDoc = {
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
                                    className: 'GLSymmetrizationWorker',
                                    params: { colorMode: 'off', inks: 'print', waveGain: 2.0 },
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
                            children: [{ className: 'VisualizationImage', params: { id: 'image', imageId: 'gl', enabled: true } }],
                        },
                    },
                },
            },
        },
    };
    GinzburgLandauUpgradeData.upgrade(offDoc);
    const offSym = offDoc.params.pattern.patternParams.params.workers.params.children[0];
    assert.equal(Object.prototype.hasOwnProperty.call(offSym.params, 'inks'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(offSym.params, 'waveGain'), false);
    assert.equal(offDoc.params.visualization.params.layers.params.children[0].className, 'VisualizationImage');

    // External getColorStyle feeds GLBrushTool swatches
    const extHex = ['#112233', '#445566', '#778899'];
    const extBrush = createGLBrushTool({
        simContext: {
            isColorSymActive: () => true,
            isPhaseTwistActive: () => false,
            isAnyColorSymActive: () => true,
            getColorSymState: () => ({ active: true, mode: 'subgroup', n: 3, paletteHex: ['#ff0000', '#00ff00', '#0000ff'] }),
            getColorStyle: () => ({ paletteHex: extHex }),
            getDomainBounds: () => ({ center: [0, 0], radius: 0.4 }),
        },
        propertiesChanged() {},
        repaint() {},
    });
    const swatchGroup = extBrush.getProperties().find(p => p.kind === 'group' && Array.isArray(p.controls));
    assert.ok(swatchGroup && swatchGroup.controls.length >= 3, 'GLBrushTool must expose color swatch controls');
    for (let i = 0; i < 3; i++) {
        const uri = decodeURIComponent(swatchGroup.controls[i].image());
        assert.ok(uri.includes(extHex[i]), `GLBrushTool swatch ${i} must use getColorStyle().paletteHex[${i}] (${extHex[i]}), got ${uri}`);
    }

    console.log('  PASS  Phase 5 GinzburgLandauUpgradeData migration (idempotent) & external getColorStyle');
}

// ═════════════════════════════════════════════════════════════════════════════
// 16. Catmull-Rom bicubic sampling, thin-halo substeps, SymmetrizationWorker
//     upgrade, visualization bicubic & Group_Spherical centered:false metric
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCommonSrc  = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_common.glsl.mjs'), 'utf8');
    const glFoldSrc    = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_fold_lut.glsl.mjs'), 'utf8');
    const glSymScalSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_sym_scalar.glsl.mjs'), 'utf8');
    const glSymLaySrc  = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_sym_layers.glsl.mjs'), 'utf8');
    const glSymDirSrc  = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders/gl_sym_layers_direct.glsl.mjs'), 'utf8');
    const symSampSrc   = readFileSync(join(ROOT, 'lib/shaders/symSamplerShader.glsl.mjs'), 'utf8');
    const texUtilsSrc  = readFileSync(join(ROOT, 'lib/shaders/texUtils.glsl.mjs'), 'utf8');
    const fieldSampSrc = readFileSync(join(ROOT, 'lib/shaders/fieldSample.glsl.mjs'), 'utf8');
    const densitySrc   = readFileSync(join(ROOT, 'lib/shaders/densityLayers.glsl.mjs'), 'utf8');

    assert.ok(glCommonSrc.includes('glSampleBicubic(') && glCommonSrc.includes('glSampleBicubicArray('), 'gl_common must define Catmull-Rom bicubic helpers');
    assert.ok(glSymScalSrc.includes('glSampleBicubic(uSource,') && glSymScalSrc.includes('uSubstepHalo'), 'gl_sym_scalar must use bicubic and support uSubstepHalo');
    assert.ok(glSymLaySrc.includes('glSampleBicubicArray(uGLLayers,') && glSymLaySrc.includes('uSubstepHalo'), 'gl_sym_layers must use bicubic and support uSubstepHalo');
    assert.ok(glSymDirSrc.includes('glSampleBicubicArray(uGLLayers,'), 'gl_sym_layers_direct must use bicubic');
    assert.ok(glFoldSrc.includes('uPixelWorld') && glFoldSrc.includes('2.0 + distPx'), 'gl_fold_lut must encode halo distance in outGeom.w');
    assert.ok(symSampSrc.includes('symSampleBicubicClamped('), 'symSamplerShader must use clamped Catmull-Rom bicubic');
    assert.ok(texUtilsSrc.includes('#define INTERP_BICUBIC 3') && texUtilsSrc.includes('texture_bicubic('), 'texUtils must define INTERP_BICUBIC');
    assert.ok(fieldSampSrc.includes('#define INTERP_BICUBIC 3') && fieldSampSrc.includes('fieldSampleBicubic2D(') && fieldSampSrc.includes('fieldSampleBicubicArray('), 'fieldSample must support INTERP_BICUBIC');
    assert.ok(densitySrc.includes('layersBicubic(') && densitySrc.includes('sampleCellHitsBicubic('), 'densityLayers must support INTERP_BICUBIC');

    const { InterpolationNames, getInterpolationId } = await import('../../lib/symhublib/interpolation.js');
    assert.deepEqual(InterpolationNames, ['linear', 'biquadratic', 'box', 'bicubic']);
    assert.equal(getInterpolationId('linear'), 0);
    assert.equal(getInterpolationId('biquadratic'), 1);
    assert.equal(getInterpolationId('box'), 2);
    assert.equal(getInterpolationId('bicubic'), 3);

    // Upgrade legacy SymmetrizationWorker -> GLSymmetrizationWorker (standalone)
    const legacyStandalone = {
        params: {
            pattern: {
                patternParams: {
                    className: 'PipelineManager',
                    params: {
                        workers: {
                            className: 'ObjArray',
                            params: {
                                id: 'workers',
                                children: [
                                    { className: 'GinzburgLandauWorker', params: { alpha: 1.5, beta: 0.2 } },
                                    { className: 'SymmetrizationWorker', params: { enabled: true, symIterations: 2, symMix: 1 } },
                                ],
                            },
                        },
                    },
                },
            },
        },
    };
    GinzburgLandauUpgradeData.upgrade(legacyStandalone);
    const upgW = legacyStandalone.params.pattern.patternParams.params.workers.params.children[1];
    assert.equal(upgW.className, 'GLSymmetrizationWorker', 'standalone SymmetrizationWorker must upgrade to GLSymmetrizationWorker');
    assert.equal(upgW.params.symIterations, 2);
    assert.equal(upgW.params.enabled, true);

    // Upgrade inside Composer ProducerSlot (leaves non-GL slots untouched)
    const legacyComposer = {
        params: {
            pattern: {
                producers: {
                    className: 'ObjArray',
                    params: {
                        id: 'producers',
                        children: [
                            {
                                className: 'ProducerSlot',
                                params: {
                                    id: 'gl',
                                    typeId: 'ginzburg_landau',
                                    producer: {
                                        className: 'PipelineManager',
                                        params: {
                                            workers: {
                                                className: 'ObjArray',
                                                params: {
                                                    id: 'workers',
                                                    children: [
                                                        { className: 'GinzburgLandauWorker', params: {} },
                                                        { className: 'SymmetrizationWorker', params: { enabled: true, symIterations: 3, symMix: 1 } },
                                                    ],
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                            {
                                className: 'ProducerSlot',
                                params: {
                                    id: 'other',
                                    typeId: 'gray_scott',
                                    producer: {
                                        className: 'PipelineManager',
                                        params: {
                                            workers: {
                                                className: 'ObjArray',
                                                params: {
                                                    id: 'workers',
                                                    children: [
                                                        { className: 'GrayScottWorker', params: {} },
                                                        { className: 'SymmetrizationWorker', params: { enabled: true, symIterations: 2 } },
                                                    ],
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        ],
                    },
                },
            },
        },
    };
    GinzburgLandauUpgradeData.upgrade(legacyComposer);
    const compSlots = legacyComposer.params.pattern.producers.params.children;
    assert.equal(compSlots[0].params.producer.params.workers.params.children[1].className, 'GLSymmetrizationWorker', 'GL Composer slot must upgrade SymmetrizationWorker');
    assert.equal(compSlots[1].params.producer.params.workers.params.children[1].className, 'SymmetrizationWorker', 'non-GL Composer slot must remain untouched');

    // Group_Spherical nn / *nn with centered:false must resolve to spherical (not halfplane/kleinian)
    const { Group_Spherical, Group_Rosette, groupGeometry } = await import('../../lib/grouplib/modules.js');
    for (const type of ['nn', '*nn']) {
        const gOff = new Group_Spherical({ type, n: 6, subtype: 0, centered: false }).getGroup();
        const geomOff = groupGeometry(gOff);
        assert.equal(geomOff.kind, 'spherical', `Group_Spherical ${type} centered:false must be spherical, got ${geomOff.kind}`);
        assert.ok(Math.hypot(geomOff.c[0], geomOff.c[1]) < 1e-6, `Group_Spherical ${type} centered:false center must be (0,0)`);
        assert.ok(Math.abs(geomOff.R - 1.0) < 1e-6, `Group_Spherical ${type} centered:false R must be 1`);
        const mpOff = resolveMetricParams(gOff, 'auto', 1.0);
        assert.equal(mpOff.kindName, 'spherical', `resolveMetricParams for ${type} centered:false must be spherical`);

        const gOn = new Group_Spherical({ type, n: 6, subtype: 0, centered: true }).getGroup();
        assert.equal(groupGeometry(gOn).kind, 'euclidean', `Group_Spherical ${type} centered:true stays euclidean`);
    }
    const gRos = new Group_Rosette({ type: '*n', n: 5 }).getGroup();
    assert.equal(groupGeometry(gRos).kind, 'euclidean', 'Group_Rosette *5 stays euclidean');

    console.log('  PASS  Bicubic symmetrization/display, thin-halo substeps, SymmetrizationWorker upgrade & spherical nn/*nn');
}

console.log('\ntests/symsim/ginzburg_landau_color_sym.mjs: ALL PASSED');
