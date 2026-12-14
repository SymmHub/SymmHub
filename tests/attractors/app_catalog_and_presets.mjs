/*
  tests/attractors/app_catalog_and_presets.mjs — Verification for SymChaos:
    1. APP_CATALOG integrity for attractors (index, thumb, all 6 pages & thumbPages)
    2. Portal & HTML metadata integrity (boot loader, viewport, no stale typos)
    3. All 131 published presets across all 6 manifests: JSON parse, companion PNG,
       and SymRendererUpgradeData + AttractorUpgradeData migration checks
    4. Shared bootstrap (attractorsUI, attractorsUIOptions) across all 5 UI modes
    5. Pruned shader directory & AttPrograms integrity
*/

import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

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
    location: { search: '', hash: '', pathname: '/apps/attractors/att_wp.html' },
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
} = await import('../../lib/symhublib/symhublib.js');
const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');
const {
    attractorsUI,
    attractorsUIOptions,
    AttractorUpgradeData,
    COLORING_TYPES,
    AttPrograms,
} = await import('../../apps/attractors/js/modules.js');

// ═════════════════════════════════════════════════════════════════════════════
//  1. APP_CATALOG Integrity for SymChaos
// ═════════════════════════════════════════════════════════════════════════════
{
    const app = APP_CATALOG.apps.find(a => a.id === 'attractors');
    assert.ok(app, 'APP_CATALOG must include attractors (SymChaos)');
    assert.equal(existsSync(join(ROOT, app.index)), true, `index missing: ${app.index}`);
    assert.equal(existsSync(join(ROOT, app.thumb)), true, `thumb missing: ${app.thumb}`);
    assert.equal(app.variants.length, 6, 'expected 6 SymChaos symmetry variants');

    for (const v of app.variants) {
        assert.equal(existsSync(join(ROOT, v.page)), true, `page missing: ${v.page}`);
        assert.equal(existsSync(join(ROOT, v.thumbPage)), true, `thumbPage missing: ${v.thumbPage}`);

        const appHtml = readFileSync(join(ROOT, v.page), 'utf8');
        assert.ok(appHtml.includes('id="sym-boot-loader"'), `${v.page}: missing #sym-boot-loader`);
        assert.ok(appHtml.includes('boot-loader.css'), `${v.page}: missing boot-loader.css`);
        assert.ok(appHtml.includes('name="viewport"'), `${v.page}: missing viewport meta`);
        assert.ok(!appHtml.includes('">Iterated'), `${v.page}: stale typo in description meta`);

        const thumbHtml = readFileSync(join(ROOT, v.thumbPage), 'utf8');
        assert.ok(thumbHtml.includes('name="viewport"'), `${v.thumbPage}: missing viewport meta`);
        assert.ok(!thumbHtml.includes('Ginzburg-Landau'), `${v.thumbPage}: stale Ginzburg-Landau description`);
        assert.ok(!thumbHtml.includes('LKM Symmetry'), `${v.thumbPage}: stale LKM typo`);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Portal HTML Relative Link & Asset Integrity
// ═════════════════════════════════════════════════════════════════════════════
{
    const full = join(ROOT, 'apps/attractors/index.html');
    const html = readFileSync(full, 'utf8');
    const re = /\b(?:href|src)="([^"]+)"/g;
    let m;
    let checked = 0;
    while ((m = re.exec(html))) {
        const url = m[1];
        if (/^(https?:|mailto:|data:|#)/i.test(url)) continue;
        const cleanPath = url.split(/[?#]/)[0];
        const target = resolve(dirname(full), cleanPath);
        assert.equal(existsSync(target), true, `apps/attractors/index.html: broken link "${url}" -> ${target}`);
        checked++;
    }
    assert.ok(checked >= 10, 'expected >= 10 relative links/assets in apps/attractors/index.html');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. All 131 Published Presets Across All 6 Manifests
// ═════════════════════════════════════════════════════════════════════════════
{
    const manifests = [
        { js: 'apps/attractors/js/presets_nosym.js',     dir: 'apps/attractors/presets/nosym' },
        { js: 'apps/attractors/js/presets_wp.js',        dir: 'apps/attractors/presets/wp' },
        { js: 'apps/attractors/js/presets_frieze.js',    dir: 'apps/attractors/presets/frieze' },
        { js: 'apps/attractors/js/presets_spherical.js', dir: 'apps/attractors/presets/spherical' },
        { js: 'apps/attractors/js/presets_klm.js',       dir: 'apps/attractors/presets/klm' },
        { js: 'apps/attractors/js/presets_color.js',     dir: 'apps/attractors/presets/color' },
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
            assert.ok(names.length > 0, `${m.js}: expected >= 1 preset`);

            for (const name of names) {
                const jsonPath = join(ROOT, m.dir, name);
                const pngPath  = jsonPath + '.png';
                assert.equal(existsSync(jsonPath), true, `missing preset JSON ${m.dir}/${name}`);
                assert.equal(existsSync(pngPath),  true, `missing preset PNG ${m.dir}/${name}.png`);

                const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
                assert.ok(parsed && typeof parsed === 'object', `${m.dir}/${name}: invalid JSON`);

                const hadLegacyGamma = parsed.params?.simulation && ('gamma' in parsed.params.simulation);
                const origGamma = hadLegacyGamma ? parsed.params.simulation.gamma : undefined;

                SymRendererUpgradeData(parsed, {});
                AttractorUpgradeData.upgrade(parsed);

                assert.equal('simTransform' in parsed.params, false, `${name}: simTransform should be cleaned up`);
                const pp = parsed.params?.pattern?.patternParams;
                assert.ok(pp, `${name}: patternParams missing after upgrade`);
                assert.equal(Object.keys(pp)[0], 'attType', `${name}: attType must be first key`);
                assert.ok(pp.attTrans, `${name}: attTrans missing after upgrade`);
                assert.equal(pp.attTrans.autoFitBox, true, `${name}: upgraded legacy preset should enable autoFitBox`);
                assert.ok(Number.isFinite(pp.attTrans.scale) && pp.attTrans.scale > 0, `${name}: valid upgraded attTrans.scale`);
                assert.ok(pp.coloring, `${name}: coloring missing after upgrade`);
                if (hadLegacyGamma) {
                    assert.equal(pp.coloring.gamma, origGamma, `${name}: legacy gamma not migrated`);
                }
                if ('coloringType' in pp.coloring) {
                    assert.ok(COLORING_TYPES.includes(pp.coloring.coloringType), `${name}: coloringType should be named string`);
                }
                if ('pointsAA' in pp.coloring) {
                    assert.equal(typeof pp.coloring.pointsAA, 'boolean', `${name}: pointsAA must be boolean`);
                }
                if (pp.symmetry) {
                    assert.equal('iterations' in pp.symmetry, false, `${name}: legacy symmetry.iterations should migrate to maxIter`);
                }
                if (pp.iterations) {
                    assert.equal('iterPerBatch' in pp.iterations, false, `${name}: legacy iterPerBatch should migrate to iterPerFrame`);
                }
                totalPresets++;
            }
        }
    } finally {
        console.log = origLog;
        console.warn = origWarn;
    }
    assert.equal(totalPresets, 131, `expected 131 published SymChaos presets, verified ${totalPresets}`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. Shared Bootstrap & UI Modes
// ═════════════════════════════════════════════════════════════════════════════
{
    const setSearch = (s) => { globalThis.window.location.search = s; };
    setSearch('');              assert.equal(attractorsUI(), StudioUI, 'default UI must be StudioUI');
    setSearch('?ui=studio');    assert.equal(attractorsUI(), StudioUI);
    setSearch('?ui=classic');   assert.equal(attractorsUI(), ClassicUI);
    setSearch('?ui=workspace'); assert.equal(attractorsUI(), WorkspaceUI);
    setSearch('?ui=simple');    assert.equal(attractorsUI(), SimpleUI);
    setSearch('?ui=bare');
    const bare = attractorsUI();
    assert.ok(bare && typeof bare.create === 'function', '?ui=bare must return a UI builder');
    setSearch('');

    const opts = attractorsUIOptions();
    assert.deepEqual(opts.tools, ['move', 'symmetry']);
    assert.equal(opts.defaultTab, 'attractor');
    assert.deepEqual(opts.leaveOut, ['pattern']);
    assert.equal(opts.visualizationWindow, true);
    assert.equal(opts.symmetryWindow, true);
    assert.equal(opts.transformsWindow, true);
    assert.equal(typeof opts.patternPanel, 'function');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Pruned Dead Legacy Files & Program Integrity
// ═════════════════════════════════════════════════════════════════════════════
{
    const deadFiles = [
        'apps/attractors/css/thumbnails__.css',
        'apps/attractors/js/presets.js',
        'apps/attractors/js/shaders/vert_main.glsl.mjs',
        'apps/attractors/js/shaders/frag_main.glsl.mjs',
        'apps/attractors/js/shaders/draw_points_vert.glsl.mjs',
        'apps/attractors/js/shaders/draw_points_frag.glsl.mjs',
    ];
    for (const rel of deadFiles) {
        assert.equal(existsSync(join(ROOT, rel)), false, `dead file should be removed: ${rel}`);
    }
    assert.ok(AttPrograms && typeof AttPrograms.getProgram === 'function');
}

console.log('app_catalog_and_presets: ALL PASSED (131 presets, 6 variants, 5 UI modes)');
