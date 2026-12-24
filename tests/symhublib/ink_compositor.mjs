/**
 * tests/symhublib/ink_compositor.mjs
 *
 * Parity and contract test for the unified InkCompositor (CPU + GLSL)
 * and ColorSymHelpers across SymChaos, Gray-Scott, Ginzburg-Landau, and
 * Navier-Stokes ink modes.
 */

import assert from 'node:assert/strict';
import {
    inkCompositeCPU,
    inkModeId,
    densityToUnifiedInkId,
    inkCommonUniforms,
    INK_LIGHT,
    INK_MIX,
    INK_PRINT,
    INK_TONE,
    INK_SPACE_GAMMA,
    fluidColorCompositeCPU,
    complexColorCompositeCPU,
    COMPLEX_WAVE_MODES,
    densityInkColor,
    densityToneColor,
    defaultLayerColors,
    swapHome,
    conjugatePermsByPlacement,
    formatPermWords,
    parsePaperColor,
    rgbFloatToHex,
    normalizeColorMask,
    placementOfIndex,
} from '../../lib/symhublib/symhublib.js';
import { ShaderFragments } from '../../lib/shaders/shaders.js';

function assertVecClose(a, b, eps = 1e-12, msg = '') {
    assert.equal(a.length, b.length, `${msg} length mismatch`);
    for (let i = 0; i < a.length; i++) {
        assert.ok(Math.abs(a[i] - b[i]) <= eps, `${msg}[${i}]: ${a[i]} !== ${b[i]}`);
    }
}

// 1. ColorSymHelpers contracts
assert.equal(placementOfIndex(-1, 3), 2);
assert.equal(placementOfIndex(5, 3), 2);
assert.equal(placementOfIndex(3, 0), 0);
assert.equal(swapHome(0, 2), 2);
assert.equal(swapHome(2, 2), 0);
assert.equal(swapHome(1, 2), 1);
assert.deepEqual(conjugatePermsByPlacement([[1, 2, 0]], 3, 1), [[2, 0, 1]]);
assert.equal(formatPermWords([[1, 2, 0], [0, 2, 1]]), 'bca acb');
assert.equal(rgbFloatToHex(1, 0, 0.5), '#ff0080');
assertVecClose(parsePaperColor('#ff8000', 'mix'), [1, 128 / 255, 0, 1]);
assertVecClose(parsePaperColor('#ff8000', 'light'), [0, 0, 0, 0]);
assert.equal(normalizeColorMask('11011'), '110');
assert.equal(normalizeColorMask('1111'), '');

// 2. Ink ID mappings
assert.equal(inkModeId(INK_LIGHT), 0);
assert.equal(inkModeId(INK_MIX), 1);
assert.equal(inkModeId(INK_PRINT), 2);
assert.equal(inkModeId(INK_TONE), 3);
assert.equal(inkModeId('off'), 3);
assert.equal(densityToUnifiedInkId('off'), 3);
assert.equal(densityToUnifiedInkId('mix'), 1);
assert.equal(densityToUnifiedInkId('print'), 2);
assert.equal(densityToUnifiedInkId('light'), 0);

// 3. Exact parity with FluidColorLayers CPU mirror
{
    const colors = defaultLayerColors(4);
    const vals = [0.25, 0.4, 0.1, 0.6];
    const perm = [2, 0, 3, 1];
    for (const inks of [INK_LIGHT, INK_MIX, INK_PRINT]) {
        for (const paper of [[0, 0, 0, 0], [0.95, 0.93, 0.9, 1]]) {
            const legacy = fluidColorCompositeCPU(vals, perm, {
                inks, paper, colors, placement: 2, mask: '1011', alphas: [1, 0.5, 0.8, 1], valueGain: 1.7,
            });
            const unified = inkCompositeCPU(vals, perm, {
                kind: 'scalar', inks, paper, colors, placement: 2, mask: '1011', alphas: [1, 0.5, 0.8, 1], gain: 1.7,
            });
            assertVecClose(unified, legacy, 1e-12, `fluid parity ${inks}`);
        }
    }
}

// 4. Exact parity with ComplexColorLayers CPU mirror (all 4 wave modes x 3 ink modes)
{
    const colors = defaultLayerColors(3);
    const zs = [[0.7, -0.3], [-0.4, 0.8], [0.2, 0.1]];
    const perm = [1, 2, 0];
    for (const waveMode of COMPLEX_WAVE_MODES) {
        for (const inks of [INK_LIGHT, INK_MIX, INK_PRINT]) {
            const legacy = complexColorCompositeCPU(zs, perm, {
                waveMode, inks, colors, placement: 1, waveFreq: 2, phaseOffset: 37, waveGain: 1.25,
                mask: '110', alphas: [0.9, 1, 0.7], paper: [0.92, 0.94, 0.96, 1],
            });
            const waveModeId = COMPLEX_WAVE_MODES.indexOf(waveMode);
            const unified = inkCompositeCPU(zs, perm, {
                kind: 'complex', waveModeId, inks, colors, placement: 1, waveFreq: 2, phaseOffset: 37, gain: 1.25,
                mask: '110', alphas: [0.9, 1, 0.7], paper: [0.92, 0.94, 0.96, 1],
            });
            assertVecClose(unified, legacy, 1e-12, `complex parity ${waveMode}/${inks}`);
        }
    }
}

// 5. Exact parity with DensityLayers CPU mirror (tone + mix + print + light)
{
    const tone = { scale: 10, contrast: 1.1, brightness: 0.3, gamma: 2.2, saturation: 0.8, dynamicRange: 0.1, invert: false };
    const inks = [[0.9, 0.1, 0.2], [0.1, 0.7, 0.9], [0.2, 0.8, 0.2]];
    const hits = [12, 4, 0];
    const paper = [0.96, 0.95, 0.92, 1];
    for (const rule of ['mix', 'print', 'light']) {
        const legacy = densityInkColor(hits, inks, rule, paper, tone, [1, 0.6, 1]);
        const unified = inkCompositeCPU(hits, null, {
            kind: 'density', inks: rule, colors: inks, paper, tone, alphas: [1, 0.6, 1],
        });
        assertVecClose(unified, legacy, 1e-12, `density ink parity ${rule}`);
    }
    const toneLegacy = densityToneColor(16, [12 * 0.9 + 4 * 0.1, 12 * 0.1 + 4 * 0.7, 12 * 0.2 + 4 * 0.9], tone);
    const toneUnified = inkCompositeCPU(hits, null, { kind: 'density', inks: INK_TONE, colors: inks, tone });
    assertVecClose(toneUnified, toneLegacy, 1e-12, 'density tone parity');
}

// 6. Uniform builder includes linear inks only in gamma space
{
    const uSrgb = inkCommonUniforms({ n: 3, inks: 'mix', paper: [1, 1, 1, 1] });
    assert.equal(uSrgb.uLayerInkLin, undefined);
    assert.equal(uSrgb.uInkMode, 1);
    const uGamma = inkCommonUniforms({ n: 3, inks: 'print', colorSpace: INK_SPACE_GAMMA, tone: { gamma: 2.2 } });
    assert.ok(uGamma.uLayerInkLin instanceof Float32Array);
    assert.equal(uGamma.uInkMode, 2);
}

// 7. Unified GLSL fragments exist and are used by all refactored compositors
assert.ok(ShaderFragments.fieldFrame.includes('fieldWorldToUV'));
assert.ok(ShaderFragments.fieldSample.includes('fieldEstimateJacobianQ'));
assert.ok(ShaderFragments.fieldExtract.includes('fieldEvalComplexWave'));
assert.ok(ShaderFragments.inkComposite.includes('inkResolveStandard'));
assert.ok(ShaderFragments.fluidColorLayers.includes('inkResolveStandard'));
assert.ok(ShaderFragments.complexColorLayers.includes('fieldEvalComplexWave'));
assert.ok(ShaderFragments.complexPhaseTwist.includes('fieldApplyPhaseTwist'));
assert.ok(ShaderFragments.densityLayers.includes('inkResolveDensity'));

console.log('PASS: ink_compositor (helpers, scalar/complex/density parity, uniforms, GLSL fragments)');
