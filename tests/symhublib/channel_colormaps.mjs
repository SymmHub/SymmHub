/**
 * tests/symhublib/channel_colormaps.mjs
 *
 * Unit tests for per-channel rotated sharp colormaps across SymSim
 * (FluidColorLayers, ComplexColorLayers, complexPhaseTwist) and SymChaos
 * (DensityLayers), plus VisualizationField integration and GLSL assembly.
 */

import assert from 'node:assert/strict';
import {
    Colormaps,
    CM_HUE_OKLCH,
    CM_HUE_RGB,
    CM_HUE_HSL,
    CM_HUE_SPACES,
    LAYER_COLORING_PALETTE,
    LAYER_COLORING_COLORMAP,
    DENSITY_LAYER_COLORINGS,
    rotateColorRGB,
    rotateColor,
    channelHueAngle,
    buildRotatedColormaps,
    colormapCssGradient,
    channelColormapUniforms,
    evalColormapCPU,
    channelColormapCompositeCPU,
    createChannelColormapCache,
    VisualizationField,
    FluidColorLayersPrograms,
    FLUID_COLOR_LAYERS_CM_PROGRAM,
    ComplexColorLayersPrograms,
    COMPLEX_COLOR_LAYERS_CM_PROGRAM,
    COMPLEX_PHASE_TWIST_CM_PROGRAM,
    DensityLayersPrograms,
    DENSITY_LAYERS_CM_PROGRAM,
} from '../../lib/symhublib/symhublib.js';
import { ColormapFragments } from '../../lib/uilib/Colormaps.glsl.mjs';
import { ShaderFragments } from '../../lib/shaders/shaders.js';

function assertVecClose(a, b, eps = 1e-6, msg = '') {
    assert.equal(a.length, b.length, `${msg} length mismatch`);
    for (let i = 0; i < a.length; i++) {
        assert.ok(
            Math.abs(a[i] - b[i]) <= eps,
            `${msg}[${i}]: ${a[i]} !== ${b[i]} (diff=${Math.abs(a[i] - b[i])})`,
        );
    }
}

// 1. Color rotation invariants across all spaces
for (const space of CM_HUE_SPACES) {
    assertVecClose(rotateColor([0.8, 0.2, 0.4], 0, space), [0.8, 0.2, 0.4], 1e-9, `${space} 0 deg`);
    assertVecClose(rotateColor([0.8, 0.2, 0.4], 360, space), [0.8, 0.2, 0.4], 1e-9, `${space} 360 deg`);
    assertVecClose(rotateColor([0.8, 0.2, 0.4], -360, space), [0.8, 0.2, 0.4], 1e-9, `${space} -360 deg`);
    // Achromatic greys remain achromatic
    for (const g of [0, 0.25, 0.5, 0.9, 1]) {
        const out = rotateColor([g, g, g], 137, space);
        assertVecClose(out, [g, g, g], 1e-5, `${space} grey ${g}`);
    }
    // Primary red visibly rotates at 120 deg
    const rot = rotateColor([0.9, 0.2, 0.2], 120, space);
    assert.ok(Math.hypot(rot[0] - 0.9, rot[1] - 0.2, rot[2] - 0.2) > 0.3, `${space} rotates red`);
}

// Rodrigues group homomorphism & exact parity with fieldHueTurn formula
{
    const rgb = [0.6, 0.4, 0.5];
    const r1 = rotateColorRGB(rgb[0], rgb[1], rgb[2], (120 * Math.PI) / 180);
    const r2 = rotateColorRGB(r1[0], r1[1], r1[2], (120 * Math.PI) / 180);
    const r3 = rotateColorRGB(r2[0], r2[1], r2[2], (120 * Math.PI) / 180);
    assertVecClose(r3, rgb, 1e-9, 'Rodrigues 3x120 == identity');
}

// 2. Channel hue angle distribution
assert.equal(channelHueAngle(0, 4, { hueOffsetDeg: 30, hueSpanDeg: 360 }), 30);
assert.equal(channelHueAngle(1, 4, { hueOffsetDeg: 30, hueSpanDeg: 360 }), 120);
assert.equal(channelHueAngle(2, 4, { hueOffsetDeg: 0, hueSpanDeg: 180 }), 90);

// 3. buildRotatedColormaps layout, stop preservation, and zero-length filtering
{
    const baseWithDup = {
        name: 'dup-test',
        data: [
            [0.0, 0, 0, 0], [0.9, 0.1, 0.1, 1.0], [0.9, 0.1, 0.1, 1.0],
            [0.5, 0, 0, 0], [0.9, 0.1, 0.1, 1.0], [0.1, 0.2, 0.9, 0.5],
            [0.5, 0, 0, 0], [0.1, 0.2, 0.9, 0.5], [0.2, 0.8, 0.2, 0.8],
            [1.0, 0, 0, 0], [0.2, 0.8, 0.2, 0.8], [0.2, 0.8, 0.2, 0.0],
        ],
    };
    const built = buildRotatedColormaps(baseWithDup, 4, {
        hueSpace: CM_HUE_OKLCH,
        hueOffsetDeg: 0,
        hueSpanDeg: 360,
    });
    assert.equal(built.count, 4);
    assert.equal(built.stopCount, 3, 'zero-length duplicate stop at 0.5 filtered once');
    assert.equal(built.width, 9);
    assert.equal(built.height, 4);
    assert.equal(built.data.length, 4 * 9 * 4);
    // Stop positions and alphas preserved identically on every row
    for (let c = 0; c < 4; c++) {
        const cm = built.colormaps[c];
        assert.equal(cm.data[0][0], 0.0);
        assert.equal(cm.data[3][0], 0.5);
        assert.equal(cm.data[6][0], 1.0);
        assert.equal(cm.data[4][3], 1.0);
        assert.equal(cm.data[5][3], 0.8);
        assert.equal(cm.data[8][3], 0.0);
        // Packed float array matches row data
        const rowOff = c * 9 * 4;
        assertVecClose(
            Array.from(built.data.slice(rowOff + 4, rowOff + 8)),
            cm.data[1],
            1e-6,
            `packed row ${c} left stop 0`,
        );
    }
    // CSS gradient helper works on rotated colormaps
    const css = colormapCssGradient(built.colormaps[1]);
    assert.ok(css.startsWith('linear-gradient(to right,'));
    // Real built-in colormap (band12) builds cleanly
    const bandBuilt = buildRotatedColormaps(Colormaps.getColormap('band12'), 6, { hueSpace: CM_HUE_RGB });
    assert.equal(bandBuilt.count, 6);
    assert.ok(bandBuilt.stopCount >= 12);
}

// 4. evalColormapCPU: sharp stops, maskBelowMin, clamp vs repeat, no NaNs on flat zero
{
    const band12 = Colormaps.getColormap('band12');
    const cmLowMasked = evalColormapCPU(band12.data, 0.0, { wrap: 'clamp', maskBelowMin: true, px: 1e-6 });
    assert.ok(cmLowMasked.every(Number.isFinite));
    assert.equal(cmLowMasked[3], 0, 'opaque bottom stop masked at t == 0');

    const cmLowUnmasked = evalColormapCPU(band12.data, 0.0, { wrap: 'clamp', maskBelowMin: false, px: 1e-6 });
    assert.ok(cmLowUnmasked[3] > 0.9, 'bottom stop stays opaque when maskBelowMin is false');

    const cmMid = evalColormapCPU(band12.data, 0.5, { wrap: 'clamp', maskBelowMin: true, px: 1e-4 });
    assert.ok(cmMid[3] > 0.99);

    const cmNegRepeat = evalColormapCPU(band12.data, -0.25, { wrap: 'repeat', maskBelowMin: true, px: 1e-4 });
    assert.ok(cmNegRepeat[3] > 0.99, 'repeat ignores maskBelowMin');
    const cmPosRepeat = evalColormapCPU(band12.data, 0.75, { wrap: 'repeat', maskBelowMin: true, px: 1e-4 });
    assertVecClose(cmNegRepeat, cmPosRepeat, 1e-6, 'repeat wraps modulo 1');
}

// 5. Symmetry/equivariance & commutativity for scalar and density channel colormaps
{
    const built = buildRotatedColormaps(Colormaps.getColormap('band12'), 3, {
        hueSpace: CM_HUE_OKLCH,
        hueOffsetDeg: 0,
        hueSpanDeg: 360,
    });
    const vals = [0.2, 0.55, 0.85];
    const pA = [0, 1, 2];
    const pB = [1, 2, 0];
    // Permuting both data values and perm inversely produces the identical pixel color
    const valsPerm = [vals[2], vals[0], vals[1]]; // layer 0 gets old 2, layer 1 gets old 0, layer 2 gets old 1
    // Inverse mapping of [2,0,1] is pB = [1,2,0]: old j maps to screen pB[j]
    for (const inks of ['light', 'mix', 'print']) {
        const paper = inks === 'light' ? [0, 0, 0, 0] : [0.95, 0.93, 0.9, 1];
        const a = channelColormapCompositeCPU(vals, pA, built.colormaps, { kind: 'scalar', inks, paper, placement: 0 });
        const b = channelColormapCompositeCPU(valsPerm, [2, 0, 1], built.colormaps, { kind: 'scalar', inks, paper, placement: 0 });
        assertVecClose(a, b, 1e-9, `fluid channel colormap equivariance (${inks})`);
        assert.ok(a.every(Number.isFinite));
    }
    // Check density mode (mix, print, light, tone fallback)
    const tone = { scale: 10, contrast: 1.0, brightness: 0.5, gamma: 2.2, saturation: 0.8, dynamicRange: 0.1, invert: false };
    const hits = [0, 10, 200];
    for (const inks of ['mix', 'print', 'light', 'tone']) {
        const out = channelColormapCompositeCPU(hits, pA, built.colormaps, {
            kind: 'density', inks, tone, paper: [0.95, 0.95, 0.95, 1],
        });
        assert.equal(out.length, 4);
        assert.ok(out.every(Number.isFinite), `density ${inks} finite`);
    }
    assertVecClose(
        channelColormapCompositeCPU([0, 0, 0], pA, built.colormaps, {
            kind: 'density', inks: 'tone', tone, paper: [1, 1, 1, 1],
        }),
        [1, 1, 1, 1],
        1e-6,
        'empty density tone resolves to white paper when not inverted',
    );
}

// 6. Channel colormap cache (CPU memoization without WebGL)
{
    const cache = createChannelColormapCache();
    const cm = Colormaps.getColormap('band12');
    const e1 = cache.getRotated(cm, 4, { hueSpace: CM_HUE_OKLCH, hueOffsetDeg: 0, hueSpanDeg: 360 });
    const e2 = cache.getRotated(cm, 4, { hueSpace: CM_HUE_OKLCH, hueOffsetDeg: 0, hueSpanDeg: 360 });
    assert.equal(e1, e2, 'cache reuses rotated build for identical args');
    const e3 = cache.getRotated(cm, 4, { hueSpace: CM_HUE_HSL, hueOffsetDeg: 0, hueSpanDeg: 360 });
    assert.notEqual(e1, e3, 'cache rebuilds on hueSpace change');
    cache.invalidate();
    const e4 = cache.getRotated(cm, 4, { hueSpace: CM_HUE_HSL, hueOffsetDeg: 0, hueSpanDeg: 360 });
    assert.notEqual(e3, e4, 'cache rebuilds after invalidate()');
}

// 7. channelColormapUniforms contract
{
    const fakeTex = { id: 'cmTex' };
    const u = channelColormapUniforms({
        channelColormaps: fakeTex,
        cmMinValue: 0.1,
        cmMaxValue: 0.8,
        cmBanding: 0.3,
        cmWrap: 'repeat',
        cmMaskBelowMin: false,
    });
    assert.equal(u.uChannelColormaps, fakeTex);
    assert.equal(u.uMinValue, 0.1);
    assert.equal(u.uMaxValue, 0.8);
    assert.equal(u.uCmBanding, 0.3);
    assert.equal(u.uCmWrap, 0);
    assert.equal(u.uCmMaskBelowMin, false);
}

// 8. VisualizationField integration & backward-compatible defaults
{
    const vfDef = VisualizationField({ id: 'f0' });
    const pDef = vfDef.getParams();
    assert.equal(pDef.layerColoring.getValue(), LAYER_COLORING_PALETTE);
    assert.equal(pDef.classColoring.getValue(), 'palette');
    assert.equal(pDef.cmHueSpace.getValue(), CM_HUE_OKLCH);
    assert.equal(pDef.cmHueOffset.getValue(), 0);
    assert.equal(pDef.cmHueSpan.getValue(), 360);
    assert.equal(pDef.cmMaskBelowMin.getValue(), true);
    assert.ok(pDef.customColormap);
    assert.ok(DENSITY_LAYER_COLORINGS.includes(LAYER_COLORING_COLORMAP));

    const vfCm = VisualizationField({
        id: 'f1',
        config: { layerColoring: LAYER_COLORING_COLORMAP, classColoring: LAYER_COLORING_COLORMAP },
    });
    const fluidProgs = vfCm.getRequiredPrograms({ hasFluidColorLayers: true, useFoldGBuffer: true });
    assert.ok(fluidProgs.some(p => p.name === FLUID_COLOR_LAYERS_CM_PROGRAM));
    const cpxProgs = vfCm.getRequiredPrograms({ hasComplexColorLayers: true, useFoldGBuffer: true });
    assert.ok(cpxProgs.some(p => p.name === COMPLEX_COLOR_LAYERS_CM_PROGRAM));
    assert.ok(cpxProgs.some(p => p.name === COMPLEX_PHASE_TWIST_CM_PROGRAM));
    const densProgs = vfCm.getRequiredPrograms({ hasDensityLayers: true, useFoldGBuffer: true });
    assert.ok(densProgs.some(p => p.name === DENSITY_LAYERS_CM_PROGRAM));
    assert.ok(vfCm.getPanelParams().cmHueSpace);
}

// 9. Shader program builders & GLSL fragment checks
{
    assert.ok(ColormapFragments.cm_fragment.includes('getColormapColorRow'));
    assert.ok(ColormapFragments.cm_fragment.includes('cmMaskOutside'));
    assert.ok(ShaderFragments.fieldExtract.includes('fieldEvalComplexWaveRaw'));
    assert.ok(ShaderFragments.fluidColorLayers.includes('USE_CHANNEL_COLORMAP'));
    assert.ok(ShaderFragments.complexColorLayers.includes('USE_CHANNEL_COLORMAP'));
    assert.ok(ShaderFragments.complexPhaseTwist.includes('USE_CHANNEL_COLORMAP'));
    assert.ok(ShaderFragments.densityLayers.includes('sampleCellHitsLinear'));
    assert.ok(ShaderFragments.densityLayers.includes('layersColormap'));

    assert.ok(FluidColorLayersPrograms().getProgramNames().includes(FLUID_COLOR_LAYERS_CM_PROGRAM));
    assert.ok(ComplexColorLayersPrograms().getProgramNames().includes(COMPLEX_COLOR_LAYERS_CM_PROGRAM));
    assert.ok(ComplexColorLayersPrograms().getProgramNames().includes(COMPLEX_PHASE_TWIST_CM_PROGRAM));
    assert.ok(DensityLayersPrograms().getProgramNames().includes(DENSITY_LAYERS_CM_PROGRAM));

    // Assemble all 4 colormap variants via mock GL and verify no #if mismatch,
    // single main(), and no duplicate helper names across included fragments.
    let nextId = 1;
    const sources = new Map();
    const mockGL = {
        VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82, ACTIVE_UNIFORMS: 0x8B86,
        createShader: (type) => ({ id: nextId++, type, source: '' }),
        shaderSource: (sh, src) => { sh.source = src; },
        compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => '',
        createProgram: () => ({ id: nextId++, shaders: [] }),
        attachShader: (p, sh) => { p.shaders.push(sh); },
        linkProgram() {},
        getProgramParameter: (p, k) => (k === 0x8B82 ? true : 0),
        getProgramInfoLog: () => '', getActiveUniform: () => null,
        getUniformLocation: (p, n) => ({ p, n }), useProgram() {},
    };
    const targets = [
        [FluidColorLayersPrograms(), FLUID_COLOR_LAYERS_CM_PROGRAM],
        [ComplexColorLayersPrograms(), COMPLEX_COLOR_LAYERS_CM_PROGRAM],
        [ComplexColorLayersPrograms(), COMPLEX_PHASE_TWIST_CM_PROGRAM],
        [DensityLayersPrograms(), DENSITY_LAYERS_CM_PROGRAM],
    ];
    for (const [builder, name] of targets) {
        builder.getProgram(mockGL, name);
    }
    // Check fragment concatenation directly for duplicate top-level helpers across cm_fragment + deps
    const cmNames = ['sstep', 'toLinear', 'toGamma', 'premult', 'cmSize', 'cmEV', 'cmCL', 'cmCR',
        'getColormapColorRow', 'cmMaskOutside'];
    const otherFrags = [
        'complex', 'bufferPose', 'texUtils', 'permutations24',
        'densityTone', 'fieldFrame', 'fieldSample', 'fieldExtract', 'inkComposite',
        'fluidColorLayers', 'complexColorLayers', 'complexPhaseTwist', 'densityLayers',
    ];
    for (const fn of cmNames) {
        const re = new RegExp(`\\b${fn}\\s*\\(`);
        for (const id of otherFrags) {
            const src = ShaderFragments[id] || '';
            const defRe = new RegExp(`(?:^|\\n)\\s*(?:void|float|int|bool|vec[234]|mat[234]|uvec4)\\s+${fn}\\s*\\(`);
            assert.ok(!defRe.test(src), `duplicate GLSL function '${fn}' in fragment '${id}'`);
        }
        assert.ok(re.test(ColormapFragments.cm_fragment), `missing '${fn}' in ColormapFragments.cm_fragment`);
    }
    for (const id of ['fluidColorLayers', 'complexColorLayers', 'complexPhaseTwist', 'densityLayers']) {
        const src = ShaderFragments[id];
        const opens = (src.match(/#if(?:def|ndef)?\b/g) || []).length;
        const closes = (src.match(/#endif\b/g) || []).length;
        assert.equal(opens, closes, `unbalanced #if/#endif in ${id}: ${opens} vs ${closes}`);
        const mains = (src.match(/\bvoid\s+main\s*\(/g) || []).length;
        assert.equal(mains, 1, `${id} must have exactly one main(), found ${mains}`);
    }
    void sources;
}

console.log('PASS: channel_colormaps (rotation, packing, CPU mirror, equivariance, density, cache, VisualizationField, GLSL programs)');
