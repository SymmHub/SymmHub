/**
 * tests/symhublib/composer_priority_b.mjs
 *
 * Headless tests for Priority B Composer improvements:
 *   - BLEND_MODES / normalizeBlendMode / applyBlendMode / withBlendMode
 *   - blendMode param + getter on all 8 visualization layers
 *   - VisualizationField getStyle() / applyStyle()
 *   - PatternManager pose helpers (copySharedToOwn, applyOwnToShared, matchSlotPose, resetSlotPose)
 *   - PatternManager.setEnabledStates (Solo) atomic Undo/Redo
 */

import assert from 'node:assert/strict';

import {
    BLEND_MODES,
    normalizeBlendMode,
    getActiveBlendMode,
    applyBlendMode,
    withBlendMode,
    enableBlending,
    VisualizationManager,
    UnifiedLayerFactory,
    UNIFIED_UPGRADE_MAPPING,
    createPatternProducerRegistry,
    createPatternManager,
    EventDispatcher,
} from '../../lib/symhublib/symhublib.js';

function makeMockGL() {
    const calls = [];
    const gl = {
        BLEND: 0x0BE2,
        FUNC_ADD: 0x8006,
        FUNC_REVERSE_SUBTRACT: 0x800B,
        MAX: 0x8008,
        ONE: 1,
        ZERO: 0,
        ONE_MINUS_SRC_ALPHA: 0x0303,
        ONE_MINUS_SRC_COLOR: 0x0301,
        DST_COLOR: 0x0306,
        calls,
        blendEquation: (m) => calls.push(['eq', m]),
        blendEquationSeparate: (c, a) => calls.push(['eqSep', c, a]),
        blendFunc: (s, d) => calls.push(['fn', s, d]),
        blendFuncSeparate: (sc, dc, sa, da) => calls.push(['fnSep', sc, dc, sa, da]),
        enable: (cap) => calls.push(['enable', cap]),
    };
    return gl;
}

function testBlendModes() {
    assert.deepEqual(BLEND_MODES, ['normal', 'add', 'screen', 'multiply', 'lighten', 'subtract']);
    assert.equal(normalizeBlendMode('screen'), 'screen');
    assert.equal(normalizeBlendMode('bogus'), 'normal');
    assert.equal(getActiveBlendMode(), 'normal');

    const gl = makeMockGL();
    applyBlendMode(gl, 'screen');
    assert.deepEqual(gl.calls, [
        ['eq', gl.FUNC_ADD],
        ['fnSep', gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
        ['enable', gl.BLEND],
    ]);

    gl.calls.length = 0;
    applyBlendMode(gl, 'multiply');
    assert.deepEqual(gl.calls, [
        ['eq', gl.FUNC_ADD],
        ['fnSep', gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
        ['enable', gl.BLEND],
    ]);

    gl.calls.length = 0;
    applyBlendMode(gl, 'subtract');
    assert.deepEqual(gl.calls, [
        ['eqSep', gl.FUNC_REVERSE_SUBTRACT, gl.FUNC_ADD],
        ['fnSep', gl.ONE, gl.ONE, gl.ZERO, gl.ONE],
        ['enable', gl.BLEND],
    ]);

    // withBlendMode scopes enableBlending(gl) and restores on throw
    gl.calls.length = 0;
    assert.throws(() => withBlendMode(gl, 'lighten', () => {
        assert.equal(getActiveBlendMode(), 'lighten');
        enableBlending(gl);
        throw new Error('render boom');
    }), /render boom/);
    assert.equal(getActiveBlendMode(), 'normal');
    assert.deepEqual(gl.calls, [
        ['eqSep', gl.MAX, gl.FUNC_ADD],
        ['fnSep', gl.ONE, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
        ['enable', gl.BLEND],
        ['eq', gl.FUNC_ADD],
        ['fn', gl.ONE, gl.ONE_MINUS_SRC_ALPHA],
        ['enable', gl.BLEND],
    ]);

    // Safe no-op when gl is null/undefined
    enableBlending();
    console.log('  blend modes & withBlendMode: OK');
}

function testLayersBlendModeAndFieldStyle() {
    const vis = VisualizationManager({
        layerFactory:   UnifiedLayerFactory,
        upgradeMapping: UNIFIED_UPGRADE_MAPPING,
        visLayers:      [],
    });
    vis.init({ glCtx: null, onChange: () => {} });

    const classes = [
        'VisualizationField',
        'VisualizationColormap',
        'VisualizationImage',
        'VisualizationColorSym',
        'VisualizationColorTiles',
        'VisualizationTexmap',
        'VisualizationBumpmap',
        'VisualizationOverlay',
    ];

    for (const cls of classes) {
        const layers = vis.importLayers([{
            className: cls,
            params: { id: `test_${cls}`, enabled: true, blendMode: 'screen' },
        }]);
        assert.equal(layers.length, 1, `failed creating ${cls}`);
        assert.equal(layers[0].blendMode, 'screen', `${cls}.blendMode getter`);
        assert.equal(layers[0].getParams().blendMode.getValue(), 'screen', `${cls} param`);
        layers[0].getParams().blendMode.setValue('multiply');
        assert.equal(layers[0].blendMode, 'multiply', `${cls}.blendMode updated`);
        layers[0].getParams().blendMode.setValue('invalid_mode');
        assert.equal(layers[0].blendMode, 'normal', `${cls}.blendMode fallback`);
    }

    // VisualizationField Copy/Paste Style
    const [srcField, dstField] = vis.importLayers([
        {
            className: 'VisualizationField',
            params: {
                id: 'field_src',
                sourceProducer: 'gl',
                fieldId: 'gl:u',
                dataSource: 'v',
                opacity: 0.42,
                blendMode: 'add',
                inks: 'print',
                valueGain: 3.3,
                waveMode: 'wave crest',
                waveFreq: 3,
                paperColor: '#123456',
                colormap: 'red blue',
                minValue: -2,
                maxValue: 2,
            },
        },
        {
            className: 'VisualizationField',
            params: {
                id: 'field_dst',
                sourceProducer: 'gs',
                fieldId: 'gs:v',
                dataSource: 'u',
                opacity: 0.85,
                blendMode: 'screen',
                inks: 'light',
                valueGain: 1.0,
                paperColor: '#abcdef',
            },
        },
    ]);

    const style = srcField.getStyle();
    assert.ok(!('id' in style) && !('sourceProducer' in style) && !('fieldId' in style) && !('blendMode' in style) && !('opacity' in style));
    assert.equal(dstField.applyStyle(style), true);

    // Style fields copied
    assert.equal(dstField.getParams().inks.getValue(), 'print');
    assert.equal(dstField.getParams().valueGain.getValue(), 3.3);
    assert.equal(dstField.getParams().waveMode.getValue(), 'wave crest');
    assert.equal(dstField.getParams().waveFreq.getValue(), 3);
    assert.equal(dstField.getParams().paperColor.getValue().toLowerCase(), '#123456');
    assert.equal(dstField.getParams().colormap.getValue(), 'red blue');
    assert.equal(dstField.getParams().minValue.getValue(), -2);
    assert.equal(dstField.getParams().maxValue.getValue(), 2);

    // Identity / routing / blend fields preserved
    assert.equal(dstField.getId(), 'field_dst');
    assert.equal(dstField.getSourceProducerId(), 'gs');
    assert.equal(dstField.getParams().fieldId.getValue(), 'gs:v');
    assert.equal(dstField.getParams().dataSource.getValue(), 'u');
    assert.equal(dstField.getParams().opacity.getValue(), 0.85);
    assert.equal(dstField.blendMode, 'screen');

    console.log('  8-layer blendMode & Field Copy/Paste Style: OK');
}

function makeSimpleAdapter(typeId, shortId) {
    return {
        typeId,
        label: typeId,
        shortId,
        create: () => {
            const bus = new EventDispatcher();
            return {
                typeId,
                getClassName: () => typeId,
                getName: () => typeId,
                getLabel: () => typeId,
                init: () => {},
                dispose: () => {},
                setGroup: () => {},
                getParams: () => ({}),
                setParamsMap: () => {},
                getPatternData: () => null,
                canAnimate: false,
                addEventListener: (t, fn) => bus.addEventListener(t, fn),
                removeEventListener: (t, fn) => bus.removeEventListener(t, fn),
            };
        },
    };
}

async function testPoseHelpersAndSolo() {
    const reg = createPatternProducerRegistry();
    reg.registerLoaded('a', makeSimpleAdapter('a', 'a'));
    reg.registerLoaded('b', makeSimpleAdapter('b', 'b'));

    let sharedPose = { centerX: 0.1, centerY: -0.2, scale: 0.75, angle: 30, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: true };
    const pm = createPatternManager({
        registry: reg,
        alwaysSerializeMulti: true,
        getSharedPose: () => sharedPose,
        setSharedPose: (next) => { sharedPose = { ...next }; },
    });

    await pm.addProducer('a', { id: 'p1', recordUndo: false });
    await pm.addProducer('b', { id: 'p2', recordUndo: false });

    // Shared -> Own
    assert.equal(pm.copySharedToOwn('p1'), true);
    assert.equal(pm.getSlot('p1').transformMode, 'own');
    assert.equal(pm.getEffectivePose(pm.getSlot('p1')).angle, 30);

    // Edit own pose and apply Own -> Shared
    pm.updateSlotPose('p1', { centerX: 0.5, scale: 0.3, angle: 45 });
    assert.equal(pm.applyOwnToShared('p1'), true);
    assert.equal(sharedPose.centerX, 0.5);
    assert.equal(sharedPose.angle, 45);
    pm.undo();
    assert.equal(sharedPose.angle, 30);
    pm.redo();
    assert.equal(sharedPose.angle, 45);

    // Match pose of p1 -> p2
    assert.equal(pm.matchSlotPose('p2', 'p1'), true);
    assert.equal(pm.getSlot('p2').transformMode, 'own');
    assert.equal(pm.getEffectivePose(pm.getSlot('p2')).centerX, 0.5);

    // Reset p2
    assert.equal(pm.resetSlotPose('p2'), true);
    assert.equal(pm.getEffectivePose(pm.getSlot('p2')).centerX, 0);
    assert.equal(pm.getEffectivePose(pm.getSlot('p2')).scale, 0.5);

    // Solo batch enabled states + Undo/Redo
    pm.setEnabledStates(new Map([['p1', false], ['p2', true]]), 'solo p2');
    assert.equal(pm.getSlot('p1').enabled, false);
    assert.equal(pm.getSlot('p2').enabled, true);
    pm.undo();
    assert.equal(pm.getSlot('p1').enabled, true);
    assert.equal(pm.getSlot('p2').enabled, true);
    pm.redo();
    assert.equal(pm.getSlot('p1').enabled, false);
    assert.equal(pm.getSlot('p2').enabled, true);

    console.log('  PatternManager pose helpers & Solo undo/redo: OK');
}

async function main() {
    console.log('Testing Priority B Composer improvements...');
    testBlendModes();
    testLayersBlendModeAndFieldStyle();
    await testPoseHelpersAndSolo();
    console.log('ALL Priority B tests PASSED');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
