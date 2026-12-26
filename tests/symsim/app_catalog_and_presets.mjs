/*
  tests/symsim/app_catalog_and_presets.mjs — Phase 5 verification for SymSim:
    1. APP_CATALOG integrity for Gray-Scott and Ginzburg-Landau (index, thumb, pages, thumbPages)
    2. Portal HTML link & asset integrity (apps/symsim/index.html, gray_scott/index.html, ginzburg_landau/index.html)
    3. All published presets across all 8 presets_*.js manifests: JSON parse, companion PNG, and upgrader validation
    4. Shared bootstrap (symsimUI, symsimUIOptions) across all 5 UI modes (studio, classic, workspace, simple, bare)
    5. Pruned shader directory & gs_uniformUV equilibrium sanity checks
*/

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Minimal DOM/window shim for importing symhublib / symsim_app in Node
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
    location: { search: '', hash: '', pathname: '/apps/symsim/gray_scott/symsim_gray_scott_wp.html' },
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

const {
    APP_CATALOG,
    StudioUI,
    ClassicUI,
    WorkspaceUI,
    SimpleUI,
    DataPlotPanel,
} = await import('../../lib/symhublib/symhublib.js');
const { SymRendererUpgradeData }   = await import('../../lib/symhublib/SymRendererUpgradeData.js');
const {
    symsimUI,
    symsimUIOptions,
    SymSimLayerFactory,
    createSymSimVisualizationManager,
    SYMSIM_UPGRADE_MAPPING,
} = await import('../../apps/symsim/js/modules.js');
const { GrayScottUpgradeData, gs_uniformUV } = await import('../../apps/symsim/gray_scott/js/modules.js');
const { GinzburgLandauUpgradeData } = await import('../../apps/symsim/ginzburg_landau/js/modules.js');

// ═════════════════════════════════════════════════════════════════════════════
//  1. APP_CATALOG Integrity for SymSim Apps
// ═════════════════════════════════════════════════════════════════════════════
{
    const gsApp = APP_CATALOG.apps.find(a => a.id === 'gray_scott');
    const glApp = APP_CATALOG.apps.find(a => a.id === 'ginzburg_landau');
    const nsApp = APP_CATALOG.apps.find(a => a.id === 'navier_stokes');
    const lvApp = APP_CATALOG.apps.find(a => a.id === 'lotka_volterra');
    const chApp = APP_CATALOG.apps.find(a => a.id === 'cahn_hillard');
    const shApp = APP_CATALOG.apps.find(a => a.id === 'swift_hohenberg');
    const chnsApp = APP_CATALOG.apps.find(a => a.id === 'ch_navier_stokes');
    const vdpApp = APP_CATALOG.apps.find(a => a.id === 'vdp_duffing');
    const sphApp = APP_CATALOG.apps.find(a => a.id === 'sph_fluid');
    assert.ok(gsApp, 'APP_CATALOG must include gray_scott');
    assert.ok(glApp, 'APP_CATALOG must include ginzburg_landau');
    assert.ok(nsApp, 'APP_CATALOG must include navier_stokes');
    assert.ok(lvApp, 'APP_CATALOG must include lotka_volterra');
    assert.ok(chApp, 'APP_CATALOG must include cahn_hillard');
    assert.ok(shApp, 'APP_CATALOG must include swift_hohenberg');
    assert.ok(chnsApp, 'APP_CATALOG must include ch_navier_stokes');
    assert.ok(vdpApp, 'APP_CATALOG must include vdp_duffing');
    assert.ok(sphApp, 'APP_CATALOG must include sph_fluid');

    for (const app of [gsApp, glApp, nsApp, lvApp, chApp, shApp, chnsApp, vdpApp, sphApp]) {
        assert.equal(existsSync(join(ROOT, app.index)), true, `${app.id}: index missing: ${app.index}`);
        assert.equal(existsSync(join(ROOT, app.parentIndex)), true, `${app.id}: parentIndex missing: ${app.parentIndex}`);
        assert.equal(existsSync(join(ROOT, app.thumb)), true, `${app.id}: thumb missing: ${app.thumb}`);
        const minVariants = (app.id === 'navier_stokes' || app.id === 'lotka_volterra' || app.id === 'cahn_hillard' || app.id === 'swift_hohenberg' || app.id === 'ch_navier_stokes' || app.id === 'vdp_duffing' || app.id === 'sph_fluid') ? 1 : 4;
        assert.ok(app.variants.length >= minVariants, `${app.id}: expected >= ${minVariants} variants`);
        for (const v of app.variants) {
            assert.equal(existsSync(join(ROOT, v.page)), true, `${app.id} (${v.label}): page missing: ${v.page}`);
            if (v.thumbPage) {
                assert.equal(existsSync(join(ROOT, v.thumbPage)), true, `${app.id} (${v.label}): thumbPage missing: ${v.thumbPage}`);
            }
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Portal HTML Relative Link & Asset Integrity
// ═════════════════════════════════════════════════════════════════════════════
{
    const portals = [
        'index.html',
        'apps/symsim/index.html',
        'apps/symsim/gray_scott/index.html',
        'apps/symsim/ginzburg_landau/index.html',
        'apps/symsim/navier_stokes/index.html',
        'apps/symsim/navier_stokes/symsim_navier_stokes_wp.html',
        'apps/symsim/navier_stokes/symsim_navier_stokes_thumb_wp.html',
        'apps/symsim/swift_hohenberg/index.html',
        'apps/symsim/swift_hohenberg/symsim_swift_hohenberg_wp.html',
        'apps/symsim/swift_hohenberg/symsim_swift_hohenberg_thumb_wp.html',
        'apps/symsim/ch_navier_stokes/index.html',
        'apps/symsim/ch_navier_stokes/symsim_ch_navier_stokes_wp.html',
        'apps/symsim/ch_navier_stokes/symsim_ch_navier_stokes_thumb_wp.html',
        'apps/symsim/vdp_duffing/index.html',
        'apps/symsim/vdp_duffing/symsim_vdp_duffing_wp.html',
        'apps/symsim/vdp_duffing/symsim_vdp_duffing_thumb_wp.html',
        'apps/symsim/sph_fluid/index.html',
        'apps/symsim/sph_fluid/symsim_sph_fluid_wp.html',
        'apps/symsim/sph_fluid/symsim_sph_fluid_thumb_wp.html',
    ];
    for (const rel of portals) {
        const full = join(ROOT, rel);
        const html = readFileSync(full, 'utf8');
        const re = /\b(?:href|src)="([^"]+)"/g;
        let m;
        let checked = 0;
        while ((m = re.exec(html))) {
            const url = m[1];
            if (/^(https?:|mailto:|data:|#)/i.test(url)) continue;
            const cleanPath = url.split(/[?#]/)[0];
            const target = resolve(dirname(full), cleanPath);
            assert.equal(existsSync(target), true, `${rel}: broken relative link "${url}" -> ${target}`);
            checked++;
        }
        assert.ok(checked >= 4, `${rel}: expected >= 4 relative links/assets`);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. All Published Presets Across All 8 manifests: JSON + PNG + Upgrade Check
// ═════════════════════════════════════════════════════════════════════════════
{
    const manifests = [
        { app: 'gray_scott',      js: 'apps/symsim/gray_scott/js/presets_wp.js',          dir: 'apps/symsim/gray_scott/presets/wp',          upgrader: GrayScottUpgradeData },
        { app: 'gray_scott',      js: 'apps/symsim/gray_scott/js/presets_wp_inv.js',      dir: 'apps/symsim/gray_scott/presets/wp_inv',      upgrader: GrayScottUpgradeData },
        { app: 'gray_scott',      js: 'apps/symsim/gray_scott/js/presets_klm.js',         dir: 'apps/symsim/gray_scott/presets/klm',         upgrader: GrayScottUpgradeData },
        { app: 'gray_scott',      js: 'apps/symsim/gray_scott/js/presets_klmn.js',        dir: 'apps/symsim/gray_scott/presets/klmn',        upgrader: GrayScottUpgradeData },
        { app: 'gray_scott',      js: 'apps/symsim/gray_scott/js/presets_color.js',       dir: 'apps/symsim/gray_scott/presets/color',       upgrader: GrayScottUpgradeData },
        { app: 'ginzburg_landau', js: 'apps/symsim/ginzburg_landau/js/presets_wp.js',     dir: 'apps/symsim/ginzburg_landau/presets/wp',     upgrader: GinzburgLandauUpgradeData },
        { app: 'ginzburg_landau', js: 'apps/symsim/ginzburg_landau/js/presets_klm.js',    dir: 'apps/symsim/ginzburg_landau/presets/klm',    upgrader: GinzburgLandauUpgradeData },
        { app: 'ginzburg_landau', js: 'apps/symsim/ginzburg_landau/js/presets_klmn.js',   dir: 'apps/symsim/ginzburg_landau/presets/klmn',   upgrader: GinzburgLandauUpgradeData },
        { app: 'ginzburg_landau', js: 'apps/symsim/ginzburg_landau/js/presets_5splanes.js', dir: 'apps/symsim/ginzburg_landau/presets/5splanes', upgrader: GinzburgLandauUpgradeData },
    { app: 'ginzburg_landau', js: 'apps/symsim/ginzburg_landau/js/presets_color.js',    dir: 'apps/symsim/ginzburg_landau/presets/color',    upgrader: GinzburgLandauUpgradeData },
        { app: 'navier_stokes',   js: 'apps/symsim/navier_stokes/js/presets_wp.js',         dir: 'apps/symsim/navier_stokes/presets/wp',         upgrader: null },
        { app: 'swift_hohenberg', js: 'apps/symsim/swift_hohenberg/js/presets_wp.js',       dir: 'apps/symsim/swift_hohenberg/presets/wp',       upgrader: null },
        { app: 'ch_navier_stokes',js: 'apps/symsim/ch_navier_stokes/js/presets_wp.js',      dir: 'apps/symsim/ch_navier_stokes/presets/wp',      upgrader: null },
        { app: 'vdp_duffing',     js: 'apps/symsim/vdp_duffing/js/presets_wp.js',           dir: 'apps/symsim/vdp_duffing/presets/wp',           upgrader: null },
        { app: 'sph_fluid',       js: 'apps/symsim/sph_fluid/js/presets_wp.js',             dir: 'apps/symsim/sph_fluid/presets/wp',             upgrader: null },
    ];

    let totalPresets = 0;
    const origLog = console.log;
    const origWarn = console.warn;
    try {
        console.log = () => {};
        console.warn = () => {};
        for (const m of manifests) {
            const mod = await import(new URL('../../' + m.js, import.meta.url));
            const names = String(mod.presets || '')
                .split(/\r?\n/)
                .map(s => s.trim())
                .filter(Boolean);
            assert.ok(names.length > 0, `${m.js}: expected at least 1 preset`);

            for (const name of names) {
                const jsonPath = join(ROOT, m.dir, name);
                const pngPath  = jsonPath + '.png';
                assert.equal(existsSync(jsonPath), true, `${m.js}: missing preset JSON ${m.dir}/${name}`);
                assert.equal(existsSync(pngPath),  true, `${m.js}: missing preset PNG ${m.dir}/${name}.png`);

                const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
                assert.ok(parsed && typeof parsed === 'object', `${m.dir}/${name}: invalid JSON root`);

                // Run the same upgrade chain SymRenderer executes on document load
                SymRendererUpgradeData(parsed, {});
                if (m.upgrader) m.upgrader.upgrade(parsed);

                const pp = parsed.params?.pattern?.patternParams;
                assert.equal(pp?.className, 'PipelineManager', `${m.dir}/${name}: must upgrade to PipelineManager`);
                const children = pp?.params?.workers?.params?.children;
                assert.ok(Array.isArray(children) && children.length >= 2, `${m.dir}/${name}: upgraded workers missing`);
                totalPresets++;
            }
        }
    } finally {
        console.log = origLog;
        console.warn = origWarn;
    }
    assert.ok(totalPresets >= 80, `Expected >= 80 verified SymSim presets, got ${totalPresets}`);
    console.log(`  verified ${totalPresets} presets across ${manifests.length} manifests`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. Shared Bootstrap (symsimUI & symsimUIOptions) Across All 5 UI Modes
// ═════════════════════════════════════════════════════════════════════════════
{
    globalThis.window.location.search = '';
    assert.equal(symsimUI(), StudioUI, 'default UI is StudioUI');
    assert.equal(symsimUI('simple'), SimpleUI, 'defaultUI="simple" resolves to SimpleUI');

    globalThis.window.location.search = '?ui=classic';
    assert.equal(symsimUI(), ClassicUI);

    globalThis.window.location.search = '?ui=workspace';
    assert.equal(symsimUI(), WorkspaceUI);

    globalThis.window.location.search = '?ui=simple';
    assert.equal(symsimUI(), SimpleUI);

    globalThis.window.location.search = '?ui=bare';
    const bare = symsimUI();
    assert.ok(bare && typeof bare.create === 'function' && bare !== SimpleUI, '?ui=bare returns BareUI wrapper');

    globalThis.window.location.search = '';
    const opts = symsimUIOptions({}, { diagramLabel: 'F–k Diagram' });
    assert.deepEqual(opts.tools, ['move', 'patternTransform', 'symmetry', 'draw', 'pick']);
    assert.equal(opts.defaultTab, 'simulation');
    assert.equal(opts.visualizationWindow, true);
    assert.equal(opts.symmetryWindow, true);
    assert.equal(opts.transformsWindow, true);
    assert.equal(opts.simpleMinimal, true);
    assert.ok(opts.panels.includes(DataPlotPanel));
    assert.equal(typeof opts.patternPanel, 'function');

    // SymSimLayerFactory & VisualizationManager parity (Color Tiles, Image, Color Images + PDE layers)
    const vm = createSymSimVisualizationManager({ imageLabel: 'Gray-Scott' });
    const defLayers = vm.getLayers();
    assert.deepEqual(defLayers.map(l => l.getId()), ['colormap', 'colormap2', 'texmap', 'bumpmap', 'overlay']);
    assert.equal(defLayers[0].enabled, true);
    assert.equal(defLayers[1].enabled, false);
    const kinds = vm.getLayerKinds();
    const kindNames = kinds.map(k => k.name);
    for (const req of ['VisualizationColormap', 'VisualizationImage', 'VisualizationColorTiles', 'VisualizationColorSym', 'VisualizationTexmap', 'VisualizationBumpmap', 'VisualizationOverlay', 'OverlayIsolines', 'OverlayWorldGrid', 'OverlayScreenGrid']) {
        assert.ok(kindNames.includes(req), `SymSimLayerFactory must include ${req}`);
    }
    const labelMap = Object.fromEntries(kinds.map(k => [k.name, k.label]));
    assert.equal(labelMap.VisualizationColormap, 'Colormap');
    assert.equal(labelMap.VisualizationImage, 'Image');
    assert.equal(labelMap.VisualizationColorTiles, 'Color Tiles');
    assert.equal(labelMap.VisualizationColorSym, 'Color Images');
    assert.ok(SYMSIM_UPGRADE_MAPPING.some(m => m.key === 'colorTiles' && m.cls === 'VisualizationColorTiles'));

    // Factory creates enabled layers with unique names & hueShift default on Color Images
    const liveLayers = [];
    const factory = SymSimLayerFactory(() => null, () => () => {}, () => liveLayers, () => null);
    const addedTiles = factory.getObject('VisualizationColorTiles');
    const addedSym   = factory.getObject('VisualizationColorSym');
    assert.equal(addedTiles.enabled, true);
    assert.equal(addedSym.enabled, true);
    assert.equal(addedSym.getParams().coloringType.getValue(), 'hueShift');

    // Per-app docFolderId wired in Gray-Scott, Ginzburg-Landau & Navier-Stokes entry points
    const gsAppSrc = readFileSync(join(ROOT, 'apps/symsim/gray_scott/js/gray_scott_app.js'), 'utf8');
    const glAppSrc = readFileSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/ginzburg_landau_app.js'), 'utf8');
    const nsAppSrc = readFileSync(join(ROOT, 'apps/symsim/navier_stokes/js/navier_stokes_app.js'), 'utf8');
    const shAppSrc = readFileSync(join(ROOT, 'apps/symsim/swift_hohenberg/js/swift_hohenberg_app.js'), 'utf8');
    const chnsAppSrc = readFileSync(join(ROOT, 'apps/symsim/ch_navier_stokes/js/ch_navier_stokes_app.js'), 'utf8');
    const vdpAppSrc = readFileSync(join(ROOT, 'apps/symsim/vdp_duffing/js/vdp_duffing_app.js'), 'utf8');
    const sphAppSrc = readFileSync(join(ROOT, 'apps/symsim/sph_fluid/js/sph_fluid_app.js'), 'utf8');
    assert.ok(gsAppSrc.includes("docFolderId:    'symsim_gray_scott_doc_folder'"), 'gray_scott_app must set docFolderId');
    assert.ok(glAppSrc.includes("docFolderId:    'symsim_ginzburg_landau_doc_folder'"), 'ginzburg_landau_app must set docFolderId');
    assert.ok(nsAppSrc.includes("docFolderId:    'symsim_navier_stokes_doc_folder'"), 'navier_stokes_app must set docFolderId');
    assert.ok(shAppSrc.includes("docFolderId:    'symsim_swift_hohenberg_doc_folder'"), 'swift_hohenberg_app must set docFolderId');
    assert.ok(chnsAppSrc.includes("docFolderId:    'symsim_ch_navier_stokes_doc_folder'"), 'ch_navier_stokes_app must set docFolderId');
    assert.ok(vdpAppSrc.includes("docFolderId:    'symsim_vdp_duffing_doc_folder'"), 'vdp_duffing_app must set docFolderId');
    assert.ok(sphAppSrc.includes("docFolderId:    'symsim_sph_fluid_doc_folder'"), 'sph_fluid_app must set docFolderId');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Shader Pruning & gs_uniformUV Sanity Checks
// ═════════════════════════════════════════════════════════════════════════════
{
    const gsShaders = readdirSync(join(ROOT, 'apps/symsim/gray_scott/js/shaders')).sort();
    assert.deepEqual(gsShaders, [
        'grayScottShader.glsl.mjs',
        'gsNoise1Shader.glsl.mjs',
        'gs_common.glsl.mjs',
        'gs_fold_lut.glsl.mjs',
        'gs_init_layers.glsl.mjs',
        'gs_phase_twist.glsl.mjs',
        'gs_preview_composite.glsl.mjs',
        'gs_splat_layer.glsl.mjs',
        'gs_step_layers.glsl.mjs',
        'gs_sym_layers.glsl.mjs',
        'gs_sym_layers_direct.glsl.mjs',
        'modules.js',
    ]);

    const glShaders = readdirSync(join(ROOT, 'apps/symsim/ginzburg_landau/js/shaders')).sort();
    assert.deepEqual(glShaders, [
        'gl_common.glsl.mjs',
        'gl_fold_lut.glsl.mjs',
        'gl_init_layers.glsl.mjs',
        'gl_preview_composite.glsl.mjs',
        'gl_reset.glsl.mjs',
        'gl_splat_layer.glsl.mjs',
        'gl_step.glsl.mjs',
        'gl_step_layers.glsl.mjs',
        'gl_sym_layers.glsl.mjs',
        'gl_sym_layers_direct.glsl.mjs',
        'gl_sym_scalar.glsl.mjs',
        'gl_utils.glsl.mjs',
        'modules.js',
    ]);

    assert.equal(existsSync(join(ROOT, 'apps/symsim/gray_scott/js/presets_wp_inc.js')), false);

    // Trivial equilibrium when k >= (sqrt(F) - 2F) / 2
    assert.deepEqual(gs_uniformUV(0.01, 0.08), [1.0, 0.0]);
    // Non-trivial equilibrium in active Gray-Scott regime
    const [u, v] = gs_uniformUV(0.062, 0.0609);
    assert.ok(u > 0 && u < 1 && v > 0 && v < 1, `Expected non-trivial (U*, V*), got (${u}, ${v})`);
}

console.log('tests/symsim/app_catalog_and_presets.mjs: ALL PASSED');
