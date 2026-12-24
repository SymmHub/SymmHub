/**
 * tests/symhublib/field_spec.mjs
 *
 * Unit tests for FieldSpec normalization, legacy conversion, PatternData.getFields(),
 * computeFieldRange() across all 0..14 feature extraction modes, VisualizationField
 * contract, and SymFieldPrograms shader assembly.
 */

import assert from 'node:assert/strict';
import {
    FIELD_SOURCE_NAMES,
    FIELD_SOURCE_VALUES,
    fieldSourceId,
    fieldSourceOptionsForKind,
    normalizeFieldSpec,
    fieldSpecFromDensityLayers,
    fieldSpecFromFluidLayers,
    fieldSpecFromComplexLayers,
    fieldSpecFromBufferComponent,
    resolveFieldSpecsFromPatternData,
    computeFieldRange,
    makePatternData,
    makeMultiComponentPatternData,
    VisualizationField,
    VisualizationBumpmap,
    VisualizationTexmap,
    VisualizationColormap,
    SymFieldPrograms,
    createSymFieldRenderer,
} from '../../lib/symhublib/symhublib.js';
import { ShaderFragments } from '../../lib/shaders/shaders.js';

// 1. Source enum preserves legacy 0..5 indices and extends 6..14
assert.equal(FIELD_SOURCE_VALUES['u'], 0);
assert.equal(FIELD_SOURCE_VALUES['v'], 1);
assert.equal(FIELD_SOURCE_VALUES['mod(uv)'], 2);
assert.equal(FIELD_SOURCE_VALUES['arg(uv)'], 3);
assert.equal(FIELD_SOURCE_VALUES['abs(u)'], 4);
assert.equal(FIELD_SOURCE_VALUES['abs(v)'], 5);
assert.equal(FIELD_SOURCE_VALUES['mod(yz)'], 9);
assert.equal(FIELD_SOURCE_VALUES['arg(yz)'], 10);
assert.equal(FIELD_SOURCE_VALUES['mod(xyz)'], 11);
assert.equal(FIELD_SOURCE_VALUES['luma'], 12);
assert.equal(FIELD_SOURCE_VALUES['angle(world)'], 13);
assert.equal(FIELD_SOURCE_VALUES['u+v'], 14);
assert.equal(FIELD_SOURCE_NAMES.length, 15);
assert.equal(fieldSourceId('angle(world)'), 13);
assert.ok(fieldSourceOptionsForKind('vec2').includes('angle(world)'));
assert.ok(fieldSourceOptionsForKind('complex', [1, 2]).includes('mod(yz)'));
assert.ok(fieldSourceOptionsForKind('vec3').includes('mod(xyz)'));

// 2. computeFieldRange across all extended modes
{
    const fa = new Float32Array([
        1, 2, 3, 4,
        -2, 0, -4, 1,
        0, 3, 4, 0,
    ]);
    assert.deepEqual(computeFieldRange(fa, 'u', 4), { min: -2, max: 1 });
    assert.deepEqual(computeFieldRange(fa, 'z', 4), { min: -4, max: 4 });
    assert.deepEqual(computeFieldRange(fa, 'w', 4), { min: 0, max: 4 });
    assert.deepEqual(computeFieldRange(fa, 'abs(z)', 4), { min: 3, max: 4 });
    assert.deepEqual(computeFieldRange(fa, 'mod(yz)', 4), { min: Number(Math.hypot(2, 3).toFixed(5)), max: 5 });
    assert.deepEqual(computeFieldRange(fa, 'mod(xyz)', 4), { min: Number(Math.hypot(1, 2, 3).toFixed(5)), max: 5 });
    assert.deepEqual(computeFieldRange(fa, 'u+v', 4), { min: -2, max: 3 });
    const luma = computeFieldRange(fa, 'luma', 4);
    assert.ok(luma.min < luma.max);
}

// 3. Legacy descriptor conversions -> unified FieldSpec
{
    const fakeTex = { id: 'tex' };
    const densSpec = fieldSpecFromDensityLayers({
        texture: fakeTex, n: 3, cols: 3, rows: 3, cell: 128, pitch: 152,
        next: [[1, 2], [2, 0], [0, 1]], orbits: true, inks: 'off', tone: { gamma: 2.2 },
    });
    assert.equal(densSpec.kind, 'density');
    assert.equal(densSpec.packing, 'atlas_grid');
    assert.equal(densSpec.count, 9);
    assert.equal(densSpec.groupAction.permDir, 'orbits');
    assert.equal(densSpec.styleHint.inks, 'tone');
    assert.equal(densSpec.styleHint.colorSpace, 'gamma');

    const fluidSpec = fieldSpecFromFluidLayers({
        texture: fakeTex, n: 4, generatorPerms: [[1, 0, 3, 2]], inks: 'mix', valueGain: 2.5,
    });
    assert.equal(fluidSpec.kind, 'scalar');
    assert.equal(fluidSpec.packing, 'array_4scalar');
    assert.equal(fluidSpec.groupAction.permDir, 'forward');
    assert.equal(fluidSpec.styleHint.gain, 2.5);
    assert.equal(fluidSpec.styleHint.colorSpace, 'srgb');

    const ptSpec = fieldSpecFromComplexLayers({
        mode: 'phase-twist', texture: fakeTex, channelOffset: 1, allowDihedral: true, n: 3,
    });
    assert.equal(ptSpec.kind, 'complex');
    assert.equal(ptSpec.packing, 'tex2d');
    assert.deepEqual(ptSpec.channels, [1, 2]);
    assert.equal(ptSpec.groupAction.type, 'phase_twist');
    assert.equal(ptSpec.groupAction.allowDihedral, true);
}

// 4. PatternData auto-synthesizes getFields() and getField(id)
{
    const mainBuf = { read: { texture: {} }, width: 64, height: 64 };
    const velBuf  = { read: { texture: {} }, width: 32, height: 32 };
    const pd = makeMultiComponentPatternData({
        components: [{ name: 'dye', buffer: mainBuf }, { name: 'velocity', buffer: velBuf }],
        getFluidColorLayers: () => ({ texture: {}, n: 2, generatorPerms: [[1, 0]] }),
    });
    const fields = pd.getFields();
    assert.ok(fields.length >= 3);
    assert.ok(pd.getField('fluid_layers'));
    assert.ok(pd.getField('velocity'));

    const simplePd = makePatternData({ mainBuffer: mainBuf });
    assert.equal(simplePd.getFields().length, 1);
    assert.equal(simplePd.getField('main').buffer, mainBuf);

    // Explicit getFields() overrides synthesis
    const customPd = makePatternData({
        mainBuffer: mainBuf,
        getFields: () => [fieldSpecFromBufferComponent('vel', velBuf, { kind: 'vec2', groupAction: { type: 'tangent' } })],
    });
    assert.equal(customPd.getField('vel').kind, 'vec2');
    assert.equal(customPd.getField('vel').groupAction.type, 'tangent');
}

// 5. VisualizationField + updated Colormap/Bumpmap/Texmap contracts
{
    const vf = VisualizationField({ id: 'field', config: { enabled: true, mapper: 'flow' } });
    assert.equal(vf.getClassName(), 'VisualizationField');
    assert.equal(vf.getId(), 'field');
    assert.equal(vf.enabled, true);
    const flowProgs = vf.getRequiredPrograms({ useFoldGBuffer: true, foldModeGroup: 'euc' });
    assert.ok(flowProgs.some(p => p.name === 'fieldVec2Flow'));

    const cm = VisualizationColormap({ id: 'cm', config: { dataSource: 'angle(world)' } });
    assert.ok(cm.getParams().dataSource);
    const bm = VisualizationBumpmap({ id: 'bm', config: { bumpStyle: 'clamp sqrt' } });
    assert.ok(bm.getParams().bumpStyle);
    const tm = VisualizationTexmap({ id: 'tm', config: { bufferSource: 'velocity' } });
    assert.equal(tm.getParams().bufferSource.getValue(), 'velocity');

    // SymFieldPrograms exposes both specialized shaders
    const sfp = SymFieldPrograms();
    assert.ok(sfp.getProgramNames().includes('fieldVec2Flow'));
    assert.ok(sfp.getProgramNames().includes('fieldScalarMap'));
    assert.ok(ShaderFragments.bufferToScreenTextured.includes('getTexData(uSimBuffer, tpnt, uInterpolation)'));
    assert.ok(!ShaderFragments.bufferToScreenTextured.includes('uVisualComponent'));

    const renderer = createSymFieldRenderer();
    assert.ok(renderer.getRequiredProgramsForKind('vec2_flow', { useFoldGBuffer: true }).some(p => p.name === 'fieldVec2Flow'));
    assert.ok(renderer.getRequiredProgramsForKind('scalar_map', { useFoldGBuffer: true }).some(p => p.name === 'fieldScalarMap'));
}

console.log('PASS: field_spec (source enums, range, conversions, PatternData.getFields, VisualizationField, upgraded layers)');
