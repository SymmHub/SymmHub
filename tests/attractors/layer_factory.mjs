/*
  tests/attractors/layer_factory.mjs — Phase 5 verification for SymChaos's
  AttractorLayerFactory and VisualizationManager integration:

    1. Default initial layers & offered layer kinds (Image, Color Tiles, Color Images,
       Overlay, plus standalone overlay items)
    2. Real GL init() across every layer kind (catches uninitialized GPU resources /
       mFoldState.init regressions) and collision-free unique layer ids
    3. Live GroupTables wiring: dynamically added Color Tiles and Color Images layers
       receive groupTables, respond to onGroupChanged / onPresentationChanged, and
       populate subgroup choices
    4. Document serialization round-trip (stack with Color Tiles + Image + Color Images +
       Overlay), legacy flat-key SymChaos upgrade, and legacy `permutations` auto-upgrade
    5. SymChaos integration contracts: usesPatternBuffer(), crownFilterReach() with
       VisualizationColorSym.interpolation, and getRequiredPrograms() preloading
*/

import assert from 'node:assert/strict';

// Minimal DOM/storage shims required by uilib / ColorTiles / Palettes in Node
const storage = { getItem: () => null, setItem() {}, removeItem() {} };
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
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || {
    localStorage: storage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/attractors/att_color.html' },
    addEventListener() {},
    removeEventListener() {},
};
globalThis.document = globalThis.document || {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
};

const { getParamValues } = await import('../../lib/uilib/uilib.js');
const { Group_WP, makeGroupTables } = await import('../../lib/grouplib/grouplib.js');
const {
    AttractorLayerFactory,
    createAttractorVisualizationManager,
    crownFilterReach,
    CROWN_FILTER_REACH,
} = await import('../../apps/attractors/js/modules.js');

const tick = () => new Promise(r => setTimeout(r, 0));

/** Minimal WebGL2 stub sufficient for layer.init({ glCtx, onChange, groupTables }) */
function makeStubGLCtx() {
    let nextTexId = 1;
    const gl = {
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        NEAREST: 0x2600,
        LINEAR: 0x2601,
        CLAMP_TO_EDGE: 0x812f,
        RGBA: 0x1908,
        RGBA32F: 0x8814,
        RGBA32I: 0x8d82,
        RGBA_INTEGER: 0x8d99,
        R32I: 0x8235,
        RED_INTEGER: 0x8d94,
        UNSIGNED_BYTE: 0x1401,
        FLOAT: 0x1406,
        INT: 0x1404,
        UNPACK_ALIGNMENT: 0x0cf5,
        createTexture: () => ({ id: nextTexId++ }),
        bindTexture() {},
        pixelStorei() {},
        texParameteri() {},
        texImage2D() {},
        deleteTexture() {},
        getExtension: () => null,
    };
    return { gl, isWebGL2: true };
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. Default Initial Layers & Offered Layer Kinds
// ═════════════════════════════════════════════════════════════════════════════
{
    const vm = createAttractorVisualizationManager();
    const layers = vm.getLayers();
    assert.deepEqual(
        layers.map(l => ({ id: l.getId(), cls: l.getClassName(), enabled: l.enabled })),
        [
            { id: 'image',   cls: 'VisualizationImage',   enabled: true  },
            { id: 'overlay', cls: 'VisualizationOverlay', enabled: false },
        ],
        'SymChaos default initial layers must remain image (enabled) + overlay (disabled)',
    );

    const kinds = vm.getLayerKinds();
    assert.deepEqual(kinds, [
        { name: 'VisualizationImage',      label: 'Image'        },
        { name: 'VisualizationColorTiles', label: 'Color Tiles'  },
        { name: 'VisualizationColorSym',   label: 'Color Images' },
        { name: 'VisualizationOverlay',    label: 'Overlay'      },
        { name: 'OverlayIsolines',         label: 'isolines'     },
        { name: 'OverlayWorldGrid',        label: 'world grid'   },
        { name: 'OverlayScreenGrid',       label: 'screen grid'  },
    ], 'AttractorLayerFactory must expose Image, Color Tiles, Color Images, Overlay, and overlay items');

    // Direct factory defaultName check
    const rawFactory = AttractorLayerFactory(() => null, () => () => {}, () => [], () => null);
    assert.equal(rawFactory.getDefaultName(), 'VisualizationImage');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Real GL init() Across Every Layer Kind & Unique Naming
// ═════════════════════════════════════════════════════════════════════════════
{
    const vm = createAttractorVisualizationManager();
    const glCtx = makeStubGLCtx();
    let changes = 0;

    const pres = new Group_WP({ type: '*442' }).getPresentation();
    const groupTables = makeGroupTables({
        getPresentation: () => pres,
        onChanged: (info) => vm.onPresentationChanged(info),
    });

    vm.init({
        glCtx,
        onChange: () => { changes++; },
        groupTables,
    });

    const layersParam = vm.getParams().layers;

    // Add every kind via the ParamObjArray factory (same path as VisualizationLayersWindow '+')
    const origLog = console.log;
    console.log = () => {};
    let ct1, ct2, ci1, ci2, img2, ov2, iso, wg, sg;
    try {
        ct1  = layersParam.addChild('VisualizationColorTiles', 0);
        ct2  = layersParam.addChild('VisualizationColorTiles', 1);
        ci1  = layersParam.addChild('VisualizationColorSym');
        ci2  = layersParam.addChild('VisualizationColorSym');
        img2 = layersParam.addChild('VisualizationImage');
        ov2  = layersParam.addChild('VisualizationOverlay');
        iso  = layersParam.addChild('OverlayIsolines');
        wg   = layersParam.addChild('OverlayWorldGrid');
        sg   = layersParam.addChild('OverlayScreenGrid');
    } finally { console.log = origLog; }

    assert.equal(ct1.getId(), 'colorTiles');
    assert.equal(ct2.getId(), 'colorTiles2');
    assert.equal(ci1.getId(), 'colorImages');
    assert.equal(ci2.getId(), 'colorImages2');
    assert.equal(img2.getId(), 'image2');
    assert.equal(ov2.getId(), 'overlay2');
    assert.equal(iso.getId(), 'isolines');
    assert.equal(wg.getId(), 'worldGrid');
    assert.equal(sg.getId(), 'screenGrid');

    for (const added of [ct1, ct2, ci1, ci2, img2, ov2, iso, wg, sg]) {
        assert.equal(added.enabled, true, `newly added ${added.getClassName()} should start enabled`);
    }
    assert.equal(ci1.getParams().useCrown.getValue(), false, 'Color Images in SymChaos defaults useCrown to false');
    assert.ok(changes >= 1, 'adding layers triggers onChange');

    // Verify no layer-name anomalies
    console.log = () => {};
    let issues;
    try { issues = vm.checkLayerNames('added'); } finally { console.log = origLog; }
    assert.deepEqual(issues, [], 'layer names must be clean after adding layers');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Live GroupTables Wiring for Dynamically Added Color Layers
// ═════════════════════════════════════════════════════════════════════════════
{
    const vm = createAttractorVisualizationManager();
    const glCtx = makeStubGLCtx();
    let pres = new Group_WP({ type: '*442' }).getPresentation();
    const groupTables = makeGroupTables({
        getPresentation: () => pres,
        onChanged: (info) => vm.onPresentationChanged(info),
    });

    vm.init({ glCtx, onChange: () => {}, groupTables });
    groupTables.update();
    vm.onGroupChanged(null);

    // Add Color Tiles and Color Images while table is initializing
    const layersParam = vm.getParams().layers;
    const origLog = console.log;
    console.log = () => {};
    let ct, ci;
    try {
        ct = layersParam.addChild('VisualizationColorTiles', 0);
        ci = layersParam.addChild('VisualizationColorSym');
    } finally { console.log = origLog; }

    // Wait for async table computation to complete and fire onPresentationChanged
    for (let i = 0; i < 10 && groupTables.current().state !== 'ready'; i++) await tick();
    assert.equal(groupTables.current().state, 'ready', '*442 subgroup table becomes ready');

    const ctSub = ct.getParams().subgroups.getObj();
    const ciSub = ci.getParams().subgroups.getObj();
    const ctChoices = ctSub.getChoices();
    const ciChoices = ciSub.getChoices();

    assert.ok(ctChoices.indices.length > 2, 'Color Tiles receives *442 subgroup index choices');
    assert.ok(ciChoices.indices.length > 2, 'Color Images receives *442 subgroup index choices');

    // Adding another layer AFTER table is already ready picks it up immediately on init
    let ctLate;
    console.log = () => {};
    try { ctLate = layersParam.addChild('VisualizationColorTiles'); } finally { console.log = origLog; }
    assert.ok(ctLate.getParams().subgroups.getObj().getChoices().indices.length > 2, 'late-added Color Tiles immediately sees ready subgroup table');

    // Select an index (e.g. index 2) and pick a subgroup -> cosets + palette count update
    const idx2 = ctChoices.indices.find(s => /^2\(/.test(s));
    assert.ok(idx2, 'expected index-2 choice for *442');
    ctSub.setIndex(idx2);
    const subChoices = ctSub.getChoices().subgroups;
    assert.ok(subChoices.length > 1, 'selecting index 2 populates Color Tiles subgroup list');
    const pick = subChoices.find(c => typeof c === 'string' && c !== '[select]');
    assert.ok(pick, 'expected at least one selectable subgroup choice');
    ctSub.setSubgroup(pick);
    assert.ok(ct.getParams().cosets.getValue().trim().length > 0, 'picking subgroup populates Color Tiles cosets');
    assert.equal(ct.getParams().colorTiles.getObj().getCount(), 2, 'picking index-2 subgroup sets Color Tiles palette count to 2');

    // Change group to *632 and verify onGroupChanged/onPresentationChanged propagate to added layers
    pres = new Group_WP({ type: '*632' }).getPresentation();
    groupTables.update();
    vm.onGroupChanged(null);
    for (let i = 0; i < 10 && groupTables.current().state !== 'ready'; i++) await tick();
    assert.equal(groupTables.current().state, 'ready', '*632 subgroup table becomes ready');
    const ciChoices632 = ciSub.getChoices();
    assert.ok(ciChoices632.indices.length > 2, 'Color Images updates subgroup table on group change');
    assert.notDeepEqual(ciChoices632.indices, ciChoices.indices, 'Color Images subgroup index list changes when renderer group changes');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. Serialization Round-Trip, Legacy Flat-Key & Legacy `permutations` Upgrade
// ═════════════════════════════════════════════════════════════════════════════
{
    const vm1 = createAttractorVisualizationManager();
    vm1.init({ glCtx: makeStubGLCtx(), onChange: () => {} });

    const lp = vm1.getParams().layers;
    const origLog = console.log;
    console.log = () => {};
    let ct, ci;
    try {
        ct = lp.addChild('VisualizationColorTiles', 0);
        ci = lp.addChild('VisualizationColorSym', 2);
    } finally { console.log = origLog; }
    ct.getParams().cosets.setValue('ba ba ab');
    ct.getParams().mask.setValue('10');
    ct.getParams().opacity.setValue(0.6);

    ci.getParams().cosets.setValue('bac acb cba');
    ci.getParams().coloringType.setValue('hueShift');
    ci.getParams().interpolation.setValue('biquadratic');

    const saved = JSON.parse(JSON.stringify(getParamValues(vm1.getParams())));

    // Restore into a brand-new SymChaos VisualizationManager
    const vm2 = createAttractorVisualizationManager();
    vm2.init({ glCtx: makeStubGLCtx(), onChange: () => {} });
    console.log = () => {};
    try { vm2.setParamsMap(saved, true); } finally { console.log = origLog; }

    assert.deepEqual(
        vm2.getLayers().map(l => ({ id: l.getId(), cls: l.getClassName() })),
        [
            { id: 'colorTiles',  cls: 'VisualizationColorTiles' },
            { id: 'image',       cls: 'VisualizationImage'      },
            { id: 'colorImages', cls: 'VisualizationColorSym'   },
            { id: 'overlay',     cls: 'VisualizationOverlay'    },
        ],
        'round-trip preserves layer stack order, ids, and classes',
    );
    assert.equal(vm2.getLayer('colorTiles').getParams().cosets.getValue(), 'ba ba ab');
    assert.equal(vm2.getLayer('colorTiles').getParams().mask.getValue(), '10');
    assert.equal(vm2.getLayer('colorTiles').getParams().opacity.getValue(), 0.6);
    assert.equal(vm2.getLayer('colorImages').getParams().cosets.getValue(), 'bac acb cba');
    assert.equal(vm2.getLayer('colorImages').getParams().coloringType.getValue(), 'hueShift');
    assert.equal(vm2.getLayer('colorImages').interpolation, 'biquadratic');

    // Legacy flat-key SymChaos document upgrades cleanly via ImageLayerUpgradeMapping
    const vmLegacy = createAttractorVisualizationManager();
    vmLegacy.init({ glCtx: makeStubGLCtx(), onChange: () => {} });
    console.log = () => {};
    try {
        vmLegacy.setParamsMap({
            image:   { enabled: true, opacity: 0.85, interpolation: 'linear' },
            overlay: { enabled: false },
        }, true);
    } finally { console.log = origLog; }
    assert.deepEqual(
        vmLegacy.getLayers().map(l => ({ id: l.getId(), cls: l.getClassName(), enabled: l.enabled })),
        [
            { id: 'image',   cls: 'VisualizationImage',   enabled: true  },
            { id: 'overlay', cls: 'VisualizationOverlay', enabled: false },
        ],
    );
    assert.equal(vmLegacy.getLayer('image').getParams().opacity.getValue(), 0.85);

    // Legacy `permutations` key in Color Tiles / Color Images inside SymChaos auto-upgrades to canonical `cosets`
    const vmLegacyPerm = createAttractorVisualizationManager();
    vmLegacyPerm.init({ glCtx: makeStubGLCtx(), onChange: () => {} });
    console.log = () => {};
    try {
        vmLegacyPerm.setParamsMap({
            layers: {
                className: 'ObjArray',
                params: {
                    id: 'layers',
                    children: [
                        {
                            className: 'VisualizationColorTiles',
                            params: { id: 'colorTiles', enabled: true, useOrbit: false, permutations: 'bca cab' },
                        },
                        {
                            className: 'VisualizationColorSym',
                            params: { id: 'colorImages', enabled: true, useOrbit: true, permutations: 'bca cab' },
                        },
                    ],
                },
            },
        }, true);
    } finally { console.log = origLog; }
    // useOrbit: false keeps cosets direct; useOrbit: true inverts legacy fold permutations back to canonical cosets
    assert.equal(vmLegacyPerm.getLayer('colorTiles').getParams().cosets.getValue(), 'bca cab', 'legacy permutations (useOrbit=false) auto-upgrade to canonical cosets');
    assert.equal(vmLegacyPerm.getLayer('colorImages').getParams().cosets.getValue(), 'cab bca', 'legacy permutations (useOrbit=true) invert to canonical cosets');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. SymChaos Integration Contracts (usesPatternBuffer, crownFilterReach, Programs)
// ═════════════════════════════════════════════════════════════════════════════
{
    const vm = createAttractorVisualizationManager();
    vm.init({ glCtx: makeStubGLCtx(), onChange: () => {} });

    // Default stack: only VisualizationImage is enabled -> plain fold program, no colorTiles/colorImageArray
    const defaultProgs = vm.getRequiredPrograms({ useFoldGBuffer: true, foldModeGroup: '442' });
    assert.ok(!defaultProgs.some(p => p.name === 'colorTiles'), 'default SymChaos stack does not preload colorTiles');
    assert.ok(!defaultProgs.some(p => p.name === 'colorImageArray'), 'default SymChaos stack does not preload colorImageArray');

    // Add Color Tiles + Color Images
    const lp = vm.getParams().layers;
    const origLog = console.log;
    console.log = () => {};
    let ct, ci;
    try {
        ct = lp.addChild('VisualizationColorTiles', 0);
        ci = lp.addChild('VisualizationColorSym');
    } finally { console.log = origLog; }

    assert.equal(ct.usesPatternBuffer(), false, 'Color Tiles does not require the pattern buffer');
    assert.equal(ci.usesPatternBuffer(), true, 'Color Images samples the attractor main buffer');

    // Crown filter reach: disable Image, test Color Images interpolation propagation
    vm.getLayer('image').getParams().enabled.setValue(false);
    ci.getParams().interpolation.setValue('box');
    assert.equal(crownFilterReach(vm.getLayers()), CROWN_FILTER_REACH.box, 'crownFilterReach reads Color Images box interpolation');
    ci.getParams().interpolation.setValue('biquadratic');
    assert.equal(crownFilterReach(vm.getLayers()), CROWN_FILTER_REACH.biquadratic, 'crownFilterReach reads Color Images biquadratic interpolation');

    // getRequiredPrograms automatically includes Color Tiles, Color Images, and perm24 fold shader
    const withColorProgs = vm.getRequiredPrograms({ useFoldGBuffer: true, foldModeGroup: '442' });
    assert.ok(withColorProgs.some(p => p.name === 'colorTiles'), 'getRequiredPrograms includes colorTiles when enabled');
    assert.ok(withColorProgs.some(p => p.name === 'colorImageArray'), 'getRequiredPrograms includes colorImageArray when enabled');
    assert.ok(withColorProgs.some(p => typeof p.name === 'string' && p.name.startsWith('foldPassPerm24_')), 'getRequiredPrograms includes perm24 fold program');
}

console.log('tests/attractors/layer_factory.mjs: PASS');
