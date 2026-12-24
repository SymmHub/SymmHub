/**
 * InkCompositor.js
 *
 * Canonical ink compositing constants, uniform builders, and pure CPU reference
 * mirror shared across DensityLayers, FluidColorLayers, ComplexColorLayers,
 * SymFieldRenderer, and VisualizationField.
 *
 * Mode IDs match lib/shaders/inkComposite.glsl.mjs:
 *   0 = 'light' (additive glow)
 *   1 = 'mix'   (weighted smooth blend over paper)
 *   2 = 'print' (subtractive multiplicative pigment over paper)
 *   3 = 'tone'  (density-driven YUV lightness + color tint; SymChaos default)
 */

import {
    defaultLayerColors,
    placementOfIndex,
    swapHome,
    normalizePaperRGBA,
    computeLayerAlphas,
    packLayerColorsFlat,
    MAX_COLORS_COUNT,
} from './modules.js';

export const INK_LIGHT = 'light';
export const INK_MIX   = 'mix';
export const INK_PRINT = 'print';
export const INK_TONE  = 'tone';

export const INK_MODES = [INK_LIGHT, INK_MIX, INK_PRINT];
export const INK_ALL_MODES = [INK_LIGHT, INK_MIX, INK_PRINT, INK_TONE];

export const INK_SPACE_SRGB  = 'srgb';
export const INK_SPACE_GAMMA = 'gamma';

export const INK_COV_UNION   = 'union';
export const INK_COV_DENSITY = 'log_density';

export const INK_LIGHT_SHOULDER = 'shoulder';
export const INK_LIGHT_LINEAR   = 'linear';

/**
 * Convert an ink mode string to the unified shader integer ID (0..3).
 * Accepts legacy 'off' as alias for INK_TONE (3).
 */
export function inkModeId(mode) {
    if (mode === 'off' || mode === INK_TONE) return 3;
    const idx = INK_MODES.indexOf(mode);
    return idx < 0 ? 0 : idx;
}

/**
 * Convert a SymChaos DensityLayers ink string ('off' | 'mix' | 'print' | 'light')
 * into the unified shader integer ID (3 | 1 | 2 | 0).
 */
export function densityToUnifiedInkId(mode) {
    if (mode === 'off' || mode === INK_TONE) return 3;
    if (mode === INK_MIX) return 1;
    if (mode === INK_PRINT) return 2;
    if (mode === INK_LIGHT) return 0;
    return 3;
}

// ── Density tone math helpers (exact parity with densityTone.glsl.mjs) ────────

const OVERLAY_BRIGHTER = 0;
const OVERLAY_DARKER = 1;
const OVERLAY_ANY = 2;
const MAXG = 1e5;

function smoothLimit(x, k) {
    x = 2 * x - 1;
    const a = Math.pow(Math.abs(x), 1 / k);
    return Math.sign(x) * Math.pow(a / (a + 1), k) * 0.5 + 0.5;
}

function bestG(c0, c2, type) {
    const c20 = c2 - c0;
    if (c20 === 0) return MAXG;
    if (type === OVERLAY_DARKER)   return c20 < 0 ? -c0 / c20 : MAXG;
    if (type === OVERLAY_BRIGHTER) return c20 < 0 ? MAXG : (1 - c0) / c20;
    return c20 < 0 ? -c0 / c20 : (1 - c0) / c20;
}

function extractOverlay(back, incolor, type) {
    let ming = MAXG;
    for (let i = 0; i < 3; i++) ming = Math.min(ming, bestG(back[i], incolor[i], type));
    const a = ming < MAXG ? 1 / ming : 0;
    if (a === 0) return [0, 0, 0, 0];
    const g = 1 / a;
    return [0, 1, 2].map(i => (back[i] + g * (incolor[i] - back[i])) / g).concat(a);
}

export function inkDensityCoverage(count, tone) {
    const density = count / tone.scale;
    const v = density === 0 ? -20 : Math.log(density) / Math.log(1000);
    return smoothLimit(tone.contrast * v + tone.brightness, tone.dynamicRange);
}

function toneLin(rgb, gamma) {
    return rgb.slice(0, 3).map(v => Math.pow(Math.max(v, 0), gamma));
}

function toneEnc(rgb, gamma) {
    return rgb.slice(0, 3).map(v => Math.pow(Math.min(1, Math.max(0, v)), 1 / gamma));
}

function inkOnPaper(c, paper, gamma) {
    const rgb = toneEnc(c, gamma);
    if (paper[3] >= 1) return [...rgb, 1];
    const ink = extractOverlay(paper, rgb, OVERLAY_ANY);
    return [0, 1, 2].map(i => ink[i] + (1 - ink[3]) * paper[i] * paper[3]).concat(ink[3] + (1 - ink[3]) * paper[3]);
}

function evalComplexWaveCPU(z, waveModeId, waveFreq, phaseRad, waveGain) {
    const zx = +z[0] || 0;
    const zy = +z[1] || 0;
    const amp2 = zx * zx + zy * zy;
    const r = Math.sqrt(amp2);
    if (r <= 1e-6) return { dens: 0, r: 0, amp2: 0, shade: 0.5 };
    const phi = Math.atan2(zy, zx);
    const cPhase = Math.cos(waveFreq * phi + phaseRad);
    const shade = 0.55 + 0.45 * cPhase;
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    let dens;
    if (waveModeId === 2) {
        dens = clamp01(r * waveGain);
    } else if (waveModeId === 1) {
        dens = clamp01(r * (0.5 + 0.5 * cPhase) * waveGain);
    } else {
        const cs = Math.cos(phaseRad);
        const sn = Math.sin(phaseRad);
        dens = clamp01(0.5 * (r + (zx * cs - zy * sn)) * waveGain);
    }
    return { dens, r, amp2, shade };
}

/**
 * Shared uniform fragment for unified ink shaders.
 */
export function inkCommonUniforms(spec = {}) {
    const n = Math.min(Math.max(0, (spec.n ?? spec.count ?? 0) | 0), MAX_COLORS_COUNT);
    const colors = packLayerColorsFlat(n, spec.colors);
    const alphas = computeLayerAlphas({ n, mask: spec.mask, alphas: spec.alphas });
    const paper = normalizePaperRGBA(spec.paper, spec.defaultPaper || [0, 0, 0, 0]);
    const out = {
        uLayerCount:  n,
        uPlacement:   placementOfIndex(spec.placement, n),
        uInkMode:     inkModeId(spec.inks),
        uPaperColor:  new Float32Array(paper),
        uLayerColors: colors,
        uLayerAlpha:  alphas,
    };
    if (spec.colorSpace === INK_SPACE_GAMMA && spec.tone) {
        const gamma = spec.tone.gamma;
        const inkLin = new Float32Array(3 * MAX_COLORS_COUNT);
        for (let c = 0; c < n; c++) {
            const lin = toneLin([colors[3 * c], colors[3 * c + 1], colors[3 * c + 2]], gamma);
            inkLin.set(lin, 3 * c);
        }
        out.uLayerInkLin = inkLin;
    }
    return out;
}

/**
 * Unified pure CPU reference mirror for inkComposite.glsl.mjs.
 * Supports:
 *   - opt.kind = 'scalar'  (Fluid / Gray-Scott)
 *   - opt.kind = 'complex' (Ginzburg-Landau / waveMode 0..3)
 *   - opt.kind = 'density' (SymChaos gamma-space density + tone curve)
 *
 * Returns premultiplied [r, g, b, a].
 */
export function inkCompositeCPU(values, perm, opt = {}) {
    const kind = opt.kind || 'scalar';
    const n = values.length;
    const placement = placementOfIndex(opt.placement, n);
    const colors = opt.colors || defaultLayerColors(Math.max(1, n));
    const alphas = computeLayerAlphas({ n, mask: opt.mask, alphas: opt.alphas });
    const inkId = inkModeId(opt.inks);
    const clamp01 = (v) => Math.max(0, Math.min(1, v));

    if (kind === 'density') {
        const tone = opt.tone;
        const g = tone.gamma;
        const paper = normalizePaperRGBA(opt.paper, [1, 1, 1, 0]);
        if (inkId === 3) {
            let total = 0;
            const colorSum = [0, 0, 0];
            for (let c = 0; c < n; c++) {
                const alpha = alphas[c];
                if (!(alpha > 0)) continue;
                const entry = values[c];
                const hits = Array.isArray(entry) ? entry[0] : (entry?.count ?? (+entry || 0));
                const rgb = Array.isArray(entry) && entry.length >= 4
                    ? [entry[1], entry[2], entry[3]]
                    : (entry?.colorSum || (colors[c] || [1, 1, 1]).map(v => v * hits));
                total += hits * alpha;
                for (let i = 0; i < 3; i++) colorSum[i] += rgb[i] * alpha;
            }
            let value = inkDensityCoverage(total, tone);
            if (!tone.invert) value = 1 - value;
            const rgb = colorSum.map(v => v / Math.max(total, 1));
            const y = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
            const fade = tone.saturation * value * (1 - value) * 4;
            const u = 0.493 * (rgb[2] - y) * fade, w = 0.877 * (rgb[0] - y) * fade;
            const out = [value + (1 / 0.877) * w, value - 0.39393 * u - 0.58081 * w, value + (1 / 0.493) * u]
                .map(v => Math.pow(clamp01(v), 1 / g));
            return tone.invert
                ? extractOverlay([0, 0, 0, 1], out, OVERLAY_BRIGHTER)
                : extractOverlay([1, 1, 1, 1], out, OVERLAY_DARKER);
        }
        const P = toneLin(paper, g);
        let total = 0;
        const sum = [0, 0, 0];
        const filt = [1, 1, 1];
        for (let c = 0; c < n; c++) {
            const alpha = alphas[c];
            if (!(alpha > 0)) continue;
            const hits = Array.isArray(values[c]) ? values[c][0] : (+values[c] || 0);
            const w = hits * alpha;
            total += w;
            if (!(w > 0)) continue;
            const ink = toneLin(colors[c] || [1, 1, 1], g);
            if (inkId === 1) {
                for (let i = 0; i < 3; i++) sum[i] += w * ink[i];
            } else {
                const a = inkDensityCoverage(hits, tone) * alpha;
                for (let i = 0; i < 3; i++) {
                    if (inkId === 2) filt[i] *= 1 - a * (1 - ink[i]);
                    else             sum[i] += a * ink[i];
                }
            }
        }
        let color = P;
        if (total > 0) {
            if (inkId === 1) {
                const A = inkDensityCoverage(total, tone);
                color = P.map((p, i) => p * (1 - A) + (sum[i] / total) * A);
            } else if (inkId === 2) {
                color = P.map((p, i) => p * filt[i]);
            } else {
                color = P.map((p, i) => p + sum[i]);
            }
        }
        return inkOnPaper(color, paper, g);
    }

    // Standard sRGB union-coverage composition (scalar & complex)
    const paper = normalizePaperRGBA(opt.paper, [0, 0, 0, 0]);
    const gain = (Number.isFinite(Number(opt.gain)) && Number(opt.gain) > 0) ? Number(opt.gain) : 1.0;
    const waveId = Number.isInteger(opt.waveModeId) ? opt.waveModeId : 0;
    const waveFreq = Number.isFinite(opt.waveFreq) ? Math.max(0.5, opt.waveFreq) : 1.0;
    const phaseRad = (Number.isFinite(opt.phaseOffset) ? opt.phaseOffset : 0) * (Math.PI / 180);
    const linearLight = opt.lightToneMap === INK_LIGHT_LINEAR;

    const lightSum = [0, 0, 0];
    const mixSum = [0, 0, 0];
    const printFilt = [1, 1, 1];
    let weightSum = 0;
    let oneMinusA = 1;

    for (let j = 0; j < n; j++) {
        const pj = (Array.isArray(perm) && j < perm.length) ? perm[j] : j;
        const c = swapHome(pj, placement);
        const alphaC = alphas[c] || 0;
        if (alphaC <= 1e-5) continue;
        const ink = colors[c] || [1, 1, 1];

        if (kind === 'complex') {
            const z = values[j] || [0, 0];
            const wv = evalComplexWaveCPU(z, waveId, waveFreq, phaseRad, gain);
            if (wv.r <= 1e-6) continue;
            if (waveId === 3) {
                const a = clamp01(wv.r * gain) * alphaC;
                if (a <= 1e-5) continue;
                oneMinusA *= (1 - a);
                if (inkId === 0) {
                    for (let k = 0; k < 3; k++) lightSum[k] += a * ink[k] * wv.shade;
                } else if (inkId === 1) {
                    const w = wv.amp2 * alphaC;
                    for (let k = 0; k < 3; k++) mixSum[k] += w * ink[k] * wv.shade;
                    weightSum += w;
                } else {
                    const pStrength = clamp01(a * (0.35 + 0.65 * wv.shade));
                    for (let k = 0; k < 3; k++) printFilt[k] *= (1 - pStrength * (1 - ink[k]));
                }
            } else {
                const a = wv.dens * alphaC;
                if (a <= 1e-5) continue;
                oneMinusA *= (1 - a);
                if (inkId === 0) {
                    for (let k = 0; k < 3; k++) lightSum[k] += a * ink[k];
                } else if (inkId === 1) {
                    for (let k = 0; k < 3; k++) mixSum[k] += a * ink[k];
                    weightSum += a;
                } else {
                    for (let k = 0; k < 3; k++) printFilt[k] *= (1 - a * (1 - ink[k]));
                }
            }
        } else {
            const a = clamp01((values[j] || 0) * gain) * alphaC;
            if (a <= 1e-5) continue;
            oneMinusA *= (1 - a);
            if (inkId === 0) {
                for (let k = 0; k < 3; k++) lightSum[k] += a * ink[k];
            } else if (inkId === 1) {
                for (let k = 0; k < 3; k++) mixSum[k] += a * ink[k];
                weightSum += a;
            } else {
                for (let k = 0; k < 3; k++) printFilt[k] *= (1 - a * (1 - ink[k]));
            }
        }
    }

    const cov = clamp01(1 - oneMinusA);
    if (inkId === 0) {
        return [
            clamp01(linearLight ? lightSum[0] : lightSum[0] / (1 + 0.25 * lightSum[0])),
            clamp01(linearLight ? lightSum[1] : lightSum[1] / (1 + 0.25 * lightSum[1])),
            clamp01(linearLight ? lightSum[2] : lightSum[2] / (1 + 0.25 * lightSum[2])),
            cov,
        ];
    }
    if (inkId === 1) {
        const avg = weightSum > 1e-6 ? mixSum.map(v => v / weightSum) : [0, 0, 0];
        if (paper[3] > 0.001) {
            return [
                (paper[0] * (1 - cov) + avg[0] * cov) * paper[3],
                (paper[1] * (1 - cov) + avg[1] * cov) * paper[3],
                (paper[2] * (1 - cov) + avg[2] * cov) * paper[3],
                paper[3],
            ];
        }
        return [avg[0] * cov, avg[1] * cov, avg[2] * cov, cov];
    }
    const pRgb = paper[3] > 0.001 ? [paper[0], paper[1], paper[2]] : [1, 1, 1];
    const printed = [pRgb[0] * printFilt[0], pRgb[1] * printFilt[1], pRgb[2] * printFilt[2]];
    if (paper[3] > 0.001) {
        return [printed[0] * paper[3], printed[1] * paper[3], printed[2] * paper[3], paper[3]];
    }
    return [printed[0] * cov, printed[1] * cov, printed[2] * cov, cov];
}
