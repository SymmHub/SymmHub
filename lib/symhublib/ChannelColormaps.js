/**
 * ChannelColormaps.js
 *
 * Pure color-rotation and packed N-row RGBA32F colormap texture helpers used by
 * VisualizationField, FluidColorLayers, ComplexColorLayers, and DensityLayers
 * to render each color-symmetry channel with its own sharp AA colormap derived
 * from a single base colormap via hue rotation (OKLCH / RGB grey-axis / HSL).
 *
 * Packed GPU texture layout (height = N, width = 3 * stopCount, RGBA32F):
 *   Row c in [0, N - 1] stores channel c's rotated colormap as triples:
 *     texel (3*i + 0, c) = vec4(stopX, 0, 0, 0)
 *     texel (3*i + 1, c) = vec4(rL, gL, bL, aL)   // left color at stopX
 *     texel (3*i + 2, c) = vec4(rR, gR, bR, aR)   // right color at stopX
 *   All rows share the same stopCount after filtering zero-length intervals once.
 */

import {
    Colormaps,
    adjustColorRGB,
    adjustColorRGB_OKLCH,
    MAX_COLORS_COUNT,
    inkModeId,
    inkDensityCoverage,
    placementOfIndex,
    swapHome,
    computeLayerAlphas,
    normalizePaperRGBA,
} from './modules.js';

export const CM_HUE_OKLCH = 'oklch';
export const CM_HUE_RGB   = 'rgb';
export const CM_HUE_HSL   = 'hsl';
export const CM_HUE_SPACES = [CM_HUE_OKLCH, CM_HUE_RGB, CM_HUE_HSL];

export const LAYER_COLORING_PALETTE  = 'palette';
export const LAYER_COLORING_COLORMAP = 'colormap';
export const LAYER_COLORINGS         = [LAYER_COLORING_PALETTE, LAYER_COLORING_COLORMAP];
export const DENSITY_LAYER_COLORINGS = [LAYER_COLORING_PALETTE, 'hue shift', LAYER_COLORING_COLORMAP];

const INV_SQRT3 = 1 / Math.sqrt(3);
const DEG_TO_RAD = Math.PI / 180;

function clamp01(v) {
    return v <= 0 ? 0 : (v >= 1 ? 1 : v);
}

function normalizeDeg(deg) {
    const raw = Number(deg);
    if (!Number.isFinite(raw)) return 0;
    const m = raw % 360;
    return m === 0 ? 0 : m;
}

/**
 * Rotate RGB around the neutral grey axis (1, 1, 1) / sqrt(3) (Rodrigues formula).
 * Exact CPU mirror of fieldHueTurn() in lib/shaders/fieldExtract.glsl.mjs.
 */
export function rotateColorRGB(r, g, b, angleRad) {
    const cs = Math.cos(angleRad);
    const sn = Math.sin(angleRad);
    const k = INV_SQRT3;
    const dot = k * (r + g + b);
    const cx = k * (b - g);
    const cy = k * (r - b);
    const cz = k * (g - r);
    const t = dot * (1 - cs);
    return [
        clamp01(r * cs + cx * sn + k * t),
        clamp01(g * cs + cy * sn + k * t),
        clamp01(b * cs + cz * sn + k * t),
    ];
}

/**
 * Rotate an sRGB color [r, g, b] in [0, 1] by angleDeg in the requested space:
 *   - 'oklch': perceptual hue rotation (preserves lightness and chroma; default)
 *   - 'rgb':   Rodrigues rotation around neutral grey axis (matches SymChaos hueShift)
 *   - 'hsl':   cylindrical HSL hue rotation
 */
export function rotateColor(rgb, angleDeg, space = CM_HUE_OKLCH) {
    const r = clamp01(+(rgb?.[0]) || 0);
    const g = clamp01(+(rgb?.[1]) || 0);
    const b = clamp01(+(rgb?.[2]) || 0);
    const deg = normalizeDeg(angleDeg);
    if (Math.abs(deg) < 1e-9) return [r, g, b];

    if (space === CM_HUE_RGB) {
        return rotateColorRGB(r, g, b, deg * DEG_TO_RAD);
    }
    const adj = {
        hueShift:     deg / 360,
        satMult:      1.0,
        lightOffset:  0.0,
        contrastMult: 1.0,
    };
    const out = (space === CM_HUE_HSL)
        ? adjustColorRGB(r, g, b, adj)
        : adjustColorRGB_OKLCH(r, g, b, adj);
    return [clamp01(out.r), clamp01(out.g), clamp01(out.b)];
}

/** Compute hue rotation angle in degrees for channel c of count. */
export function channelHueAngle(c, count, opt = {}) {
    const n = Math.max(1, count | 0);
    const offset = Number.isFinite(Number(opt.hueOffsetDeg)) ? Number(opt.hueOffsetDeg) : 0;
    const span = Number.isFinite(Number(opt.hueSpanDeg)) ? Number(opt.hueSpanDeg) : 360;
    return offset + (c / n) * span;
}

/**
 * Generate N rotated colormaps from a single base colormap and pack them into
 * a contiguous Float32Array of shape [count, stopCount * 3, 4] for RGBA32F upload.
 *
 * Stop positions and alphas are never rotated; zero-length intervals are filtered
 * once on the base colormap so every row shares an identical stopCount.
 */
export function buildRotatedColormaps(baseCm, count, opt = {}) {
    const n = Math.max(1, Math.min(MAX_COLORS_COUNT, (count | 0) || 1));
    const hueSpace = CM_HUE_SPACES.includes(opt.hueSpace) ? opt.hueSpace : CM_HUE_OKLCH;
    const rawData = (baseCm && Array.isArray(baseCm.data) && baseCm.data.length >= 3)
        ? baseCm.data
        : [[0, 0, 0, 0], [0, 0, 0, 1], [0, 0, 0, 1], [1, 0, 0, 0], [1, 1, 1, 1], [1, 1, 1, 1]];
    const filtered = Colormaps.filterZeroLengthIntervals
        ? Colormaps.filterZeroLengthIntervals(rawData)
        : rawData;
    const stopCount = Math.max(1, Math.floor(filtered.length / 3));
    const texWidth = stopCount * 3;
    const packed = new Float32Array(n * texWidth * 4);
    const colormaps = new Array(n);

    for (let c = 0; c < n; c++) {
        const angleDeg = channelHueAngle(c, n, opt);
        const rowData = new Array(texWidth);
        const rowBase = c * texWidth * 4;
        for (let i = 0; i < stopCount; i++) {
            const srcPos = filtered[i * 3];
            const srcL   = filtered[i * 3 + 1];
            const srcR   = filtered[i * 3 + 2];

            const rotL = rotateColor(srcL, angleDeg, hueSpace);
            const rotR = rotateColor(srcR, angleDeg, hueSpace);
            const aL = srcL[3] ?? 1;
            const aR = srcR[3] ?? 1;

            const pVec = [srcPos[0], 0, 0, 0];
            const lVec = [rotL[0], rotL[1], rotL[2], aL];
            const rVec = [rotR[0], rotR[1], rotR[2], aR];
            rowData[i * 3]     = pVec;
            rowData[i * 3 + 1] = lVec;
            rowData[i * 3 + 2] = rVec;

            const off = rowBase + i * 12;
            packed[off + 0]  = pVec[0]; packed[off + 1]  = 0;       packed[off + 2]  = 0;       packed[off + 3]  = 0;
            packed[off + 4]  = lVec[0]; packed[off + 5]  = lVec[1]; packed[off + 6]  = lVec[2]; packed[off + 7]  = lVec[3];
            packed[off + 8]  = rVec[0]; packed[off + 9]  = rVec[1]; packed[off + 10] = rVec[2]; packed[off + 11] = rVec[3];
        }
        colormaps[c] = {
            name:      `${baseCm?.name || 'colormap'}[${c}]`,
            angleDeg,
            data:      rowData,
            intervals: Colormaps.convertPointsToIntervals(rowData),
        };
    }

    return {
        count: n,
        stopCount,
        width: texWidth,
        height: n,
        hueSpace,
        colormaps,
        data: packed,
    };
}

/** Build a CSS linear-gradient string from a colormap's intervals (preserving gaps as transparent). */
export function colormapCssGradient(cm) {
    if (!cm) return 'linear-gradient(to right, #000, #fff)';
    const ivs = cm.intervals;
    if (Array.isArray(ivs) && ivs.length > 0) {
        const EPS = 1e-5;
        const stops = [];
        const sorted = [...ivs].sort((a, b) => a.x0 - b.x0);
        const pct = (x) => `${(clamp01(x) * 100).toFixed(3)}%`;
        const toCss = (c) => {
            const r = Math.round(clamp01(c?.[0] ?? 0) * 255);
            const g = Math.round(clamp01(c?.[1] ?? 0) * 255);
            const b = Math.round(clamp01(c?.[2] ?? 0) * 255);
            const a = clamp01(c?.[3] ?? 1);
            return `rgba(${r},${g},${b},${a.toFixed(3)})`;
        };
        let curX = 0;
        for (const iv of sorted) {
            const x0 = clamp01(iv.x0);
            const x1 = clamp01(iv.x1);
            if (x1 <= x0 + EPS) continue;
            if (x0 > curX + EPS) {
                stops.push(`rgba(0,0,0,0) ${pct(curX)}`);
                stops.push(`rgba(0,0,0,0) ${pct(x0)}`);
            }
            stops.push(`${toCss(iv.color0)} ${pct(x0)}`);
            stops.push(`${toCss(iv.color1)} ${pct(x1)}`);
            if (x1 > curX) curX = x1;
        }
        if (curX < 1 - EPS) {
            stops.push(`rgba(0,0,0,0) ${pct(curX)}`);
            stops.push('rgba(0,0,0,0) 100%');
        }
        if (!stops.length) {
            return 'linear-gradient(to right, rgba(0,0,0,0) 0%, rgba(0,0,0,0) 100%)';
        }
        return `linear-gradient(to right, ${stops.join(', ')})`;
    }
    return 'linear-gradient(to right, #000, #fff)';
}

/** Build shared uniform object for #ifdef USE_CHANNEL_COLORMAP shaders. */
export function channelColormapUniforms(layers = {}) {
    const minVal = Number.isFinite(Number(layers.cmMinValue)) ? Number(layers.cmMinValue) : 0.0;
    const maxVal = Number.isFinite(Number(layers.cmMaxValue)) ? Number(layers.cmMaxValue) : 1.0;
    const banding = Number.isFinite(Number(layers.cmBanding)) ? Number(layers.cmBanding) : 0.5;
    const wrap = (typeof layers.cmWrap === 'number')
        ? (layers.cmWrap === 0 ? 0 : 1)
        : Colormaps.getWrapValue(layers.cmWrap);
    return {
        uChannelColormaps: layers.channelColormaps,
        uMinValue:         minVal,
        uMaxValue:         maxVal,
        uCmBanding:        banding,
        uCmWrap:           wrap,
        uCmMaskBelowMin:   layers.cmMaskBelowMin !== false,
    };
}

// ── CPU reference mirror of getColormapColorRow() & channel composition ──────

function sstepCPU(x0, x1, x) {
    const denom = x1 - x0;
    if (denom <= 1e-12) return x >= x0 ? 1 : 0;
    return clamp01((x - x0) / denom);
}

function cmToLinear(c) {
    return [
        Math.pow(Math.max(0, c[0]), 2.2),
        Math.pow(Math.max(0, c[1]), 2.2),
        Math.pow(Math.max(0, c[2]), 2.2),
        c[3] ?? 1,
    ];
}

function cmToGamma(c) {
    return [
        Math.pow(Math.max(0, c[0]), 0.4545),
        Math.pow(Math.max(0, c[1]), 0.4545),
        Math.pow(Math.max(0, c[2]), 0.4545),
        c[3] ?? 1,
    ];
}

function cmPremult(c) {
    return [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
}

function cmInterp2(cmData, index, value, colorFactor) {
    const c0 = cmToLinear(cmData[index * 3 + 2]);
    const c1 = cmToLinear(cmData[(index + 1) * 3 + 1]);
    const v0 = cmData[index * 3][0];
    const v1 = cmData[(index + 1) * 3][0];
    const f = Math.abs(v1 - v0) > 1e-12 ? (value - v0) / (v1 - v0) : 0;
    if (colorFactor !== 1) {
        c0[0] *= colorFactor;
        c0[1] *= colorFactor;
        c0[2] *= colorFactor;
    }
    return [
        c0[0] + (c1[0] - c0[0]) * f,
        c0[1] + (c1[1] - c0[1]) * f,
        c0[2] + (c1[2] - c0[2]) * f,
        c0[3] + (c1[3] - c0[3]) * f,
    ];
}

/**
 * Pure CPU reference mirror of getColormapColorRow() (returns premultiplied sRGB [r, g, b, a]).
 * opt: { wrap: 'clamp'|'repeat'|0|1, banding: 0.5, px: 1e-6, maskBelowMin: true }
 */
export function evalColormapCPU(cmData, rawValue, opt = {}) {
    const size = Math.floor((cmData?.length || 0) / 3);
    if (size <= 0) return [0, 0, 0, 0];
    const wrap = (typeof opt.wrap === 'number')
        ? (opt.wrap === 0 ? 0 : 1)
        : (opt.wrap === 'repeat' ? 0 : 1);
    const colorFactor = Number.isFinite(Number(opt.banding)) ? Number(opt.banding) : 0.5;
    const px = Math.max(1e-6, Number.isFinite(Number(opt.px)) ? Number(opt.px) : 1e-6);
    const maskBelowMin = opt.maskBelowMin !== false;

    let value = rawValue;
    let c0, c1, vv;
    if (size === 1) {
        if (wrap === 0) {
            const cl = cmData[1], cr = cmData[2];
            const mix = [0.5 * (cl[0] + cr[0]), 0.5 * (cl[1] + cr[1]), 0.5 * (cl[2] + cr[2]), 0.5 * (cl[3] + cr[3])];
            return cmPremult(cmToGamma(mix));
        }
        c0 = cmToLinear(cmData[1]);
        c1 = cmToLinear(cmData[2]);
        vv = cmData[0][0];
    } else if (wrap === 0) {
        const vstart = cmData[0][0];
        const range = Math.max(1e-12, cmData[(size - 1) * 3][0] - vstart);
        const u = (value - vstart) / range;
        value = vstart + range * (u - Math.floor(u));
        let minIdx = 0, minDist = Infinity;
        for (let i = 0; i < size; i++) {
            const d = Math.abs(value - cmData[i * 3][0]);
            if (d < minDist) { minDist = d; minIdx = i; }
        }
        vv = cmData[minIdx * 3][0];
        if (minIdx === 0) {
            c0 = cmInterp2(cmData, size - 2, value + range, colorFactor);
            c1 = cmInterp2(cmData, 0, value, colorFactor);
        } else if (minIdx === size - 1) {
            c0 = cmInterp2(cmData, size - 2, value, colorFactor);
            c1 = cmInterp2(cmData, 0, value - range, colorFactor);
        } else {
            c0 = cmInterp2(cmData, minIdx - 1, value, colorFactor);
            c1 = cmInterp2(cmData, minIdx, value, colorFactor);
        }
    } else {
        let minIdx = 0, minDist = Infinity;
        for (let i = 0; i < size; i++) {
            const d = Math.abs(value - cmData[i * 3][0]);
            if (d < minDist) { minDist = d; minIdx = i; }
        }
        vv = cmData[minIdx * 3][0];
        if (minIdx === 0) {
            c0 = cmToLinear(cmData[1]);
            c1 = cmInterp2(cmData, 0, value, colorFactor);
        } else if (minIdx === size - 1) {
            c0 = cmInterp2(cmData, size - 2, value, colorFactor);
            c1 = cmToLinear(cmData[(size - 1) * 3 + 2]);
        } else {
            c0 = cmInterp2(cmData, minIdx - 1, value, colorFactor);
            c1 = cmInterp2(cmData, minIdx, value, colorFactor);
        }
    }

    const s = sstepCPU(vv - px, vv + px, value);
    const out = cmPremult(cmToGamma([
        c0[0] + (c1[0] - c0[0]) * s,
        c0[1] + (c1[1] - c0[1]) * s,
        c0[2] + (c1[2] - c0[2]) * s,
        c0[3] + (c1[3] - c0[3]) * s,
    ]));
    if (wrap === 1 && maskBelowMin) {
        const vis = sstepCPU(0, 2 * px, rawValue);
        out[0] *= vis; out[1] *= vis; out[2] *= vis; out[3] *= vis;
    }
    return out;
}

/**
 * Pure CPU reference mirror of channel-colormap composition for scalar, complex,
 * and density layers (used to verify symmetry/equivariance & ink blending rules).
 */
export function channelColormapCompositeCPU(values, perm, cmRows, opt = {}) {
    const kind = opt.kind || 'scalar';
    const n = values.length;
    const placement = placementOfIndex(opt.placement, n);
    const alphas = computeLayerAlphas({ n, mask: opt.mask, alphas: opt.alphas });
    const inkId = inkModeId(opt.inks);
    const minVal = Number.isFinite(Number(opt.minValue)) ? Number(opt.minValue) : 0;
    const maxVal = Number.isFinite(Number(opt.maxValue)) ? Number(opt.maxValue) : 1;
    const denom = Math.max(1e-7, maxVal - minVal);
    const cmOpt = {
        wrap:         opt.wrap ?? 'clamp',
        banding:      opt.banding ?? 0.5,
        px:           opt.px ?? 1e-6,
        maskBelowMin: opt.maskBelowMin !== false,
    };

    if (kind === 'density') {
        const tone = opt.tone;
        const g = tone.gamma;
        const lin = (rgb) => [0, 1, 2].map(i => Math.pow(Math.max(0, rgb[i]), g));
        const enc = (rgb) => [0, 1, 2].map(i => Math.pow(clamp01(rgb[i]), 1 / g));
        const basePaper = normalizePaperRGBA(opt.paper, [1, 1, 1, 0]);
        const effPaper = inkId === 3 ? (tone.invert ? [0, 0, 0, 1] : [1, 1, 1, 1]) : basePaper;
        const effInk = inkId === 3 ? 1 : inkId;
        const P = lin(effPaper);
        let oneMinusA = 1, weightSum = 0;
        const mixSum = [0, 0, 0], lightSum = [0, 0, 0], printFilt = [1, 1, 1];
        for (let c = 0; c < n; c++) {
            const alphaC = alphas[c];
            if (!(alphaC > 0)) continue;
            const hits = Math.max(0, +values[c] || 0);
            const covD = inkDensityCoverage(hits, tone);
            const t = (covD - minVal) / denom;
            const cm = evalColormapCPU(cmRows[c].data, t, cmOpt);
            const a = clamp01(cm[3]) * alphaC;
            if (a <= 1e-5) continue;
            const cmRgb = cm[3] > 1e-5 ? [cm[0] / cm[3], cm[1] / cm[3], cm[2] / cm[3]] : [0, 0, 0];
            const inkL = lin(cmRgb);
            oneMinusA *= (1 - a);
            if (effInk === 1) {
                for (let k = 0; k < 3; k++) mixSum[k] += a * inkL[k];
                weightSum += a;
            } else if (effInk === 2) {
                for (let k = 0; k < 3; k++) printFilt[k] *= 1 - a * (1 - inkL[k]);
            } else {
                for (let k = 0; k < 3; k++) lightSum[k] += a * inkL[k];
            }
        }
        const cov = clamp01(1 - oneMinusA);
        let col = P;
        if (effInk === 1) {
            col = weightSum > 1e-6 ? P.map((p, k) => p * (1 - cov) + (mixSum[k] / weightSum) * cov) : P;
        } else if (effInk === 2) {
            col = P.map((p, k) => p * printFilt[k]);
        } else {
            col = P.map((p, k) => p + lightSum[k]);
        }
        const rgb = enc(col);
        if (effPaper[3] >= 1) return [...rgb, 1];
        return [rgb[0] * cov + effPaper[0] * effPaper[3] * (1 - cov),
                rgb[1] * cov + effPaper[1] * effPaper[3] * (1 - cov),
                rgb[2] * cov + effPaper[2] * effPaper[3] * (1 - cov),
                cov + effPaper[3] * (1 - cov)];
    }

    const paper = normalizePaperRGBA(opt.paper, [0, 0, 0, 0]);
    const effInk = inkId === 3 ? 0 : inkId;
    let oneMinusA = 1, weightSum = 0;
    const lightSum = [0, 0, 0], mixSum = [0, 0, 0], printFilt = [1, 1, 1];
    for (let j = 0; j < n; j++) {
        const pj = (Array.isArray(perm) && j < perm.length) ? perm[j] : j;
        const c = swapHome(pj, placement);
        const alphaC = alphas[c] || 0;
        if (alphaC <= 1e-5) continue;
        const val = +values[j] || 0;
        const t = (val - minVal) / denom;
        const cm = evalColormapCPU(cmRows[c].data, t, cmOpt);
        const a = clamp01(cm[3]) * alphaC;
        if (a <= 1e-5) continue;
        const cmRgb = cm[3] > 1e-5 ? [cm[0] / cm[3], cm[1] / cm[3], cm[2] / cm[3]] : [0, 0, 0];
        oneMinusA *= (1 - a);
        if (effInk === 0) {
            for (let k = 0; k < 3; k++) lightSum[k] += a * cmRgb[k];
        } else if (effInk === 1) {
            for (let k = 0; k < 3; k++) mixSum[k] += a * cmRgb[k];
            weightSum += a;
        } else {
            for (let k = 0; k < 3; k++) printFilt[k] *= 1 - a * (1 - cmRgb[k]);
        }
    }
    const cov = clamp01(1 - oneMinusA);
    if (effInk === 0) {
        return [
            clamp01(lightSum[0] / (1 + 0.25 * lightSum[0])),
            clamp01(lightSum[1] / (1 + 0.25 * lightSum[1])),
            clamp01(lightSum[2] / (1 + 0.25 * lightSum[2])),
            cov,
        ];
    }
    if (effInk === 1) {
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

// ── GPU texture cache for N-row rotated colormaps ────────────────────────────

export function createChannelColormapCache() {
    let mGL = null;
    let mTex = null;
    let mKey = '';
    let mEntry = null;
    let mCpuKey = '';
    let mCpuEntry = null;

    function makeKey(baseCm, count, opt) {
        const space = CM_HUE_SPACES.includes(opt.hueSpace) ? opt.hueSpace : CM_HUE_OKLCH;
        const off = Number.isFinite(Number(opt.hueOffsetDeg)) ? Number(opt.hueOffsetDeg) : 0;
        const span = Number.isFinite(Number(opt.hueSpanDeg)) ? Number(opt.hueSpanDeg) : 360;
        const ver = baseCm?.version ?? 0;
        const name = baseCm?.name ?? '';
        const len = baseCm?.data?.length ?? 0;
        return `${name}\0${ver}\0${len}\0${count}\0${space}\0${off}\0${span}`;
    }

    function getRotated(baseCm, count, opt = {}) {
        const n = Math.max(1, Math.min(MAX_COLORS_COUNT, (count | 0) || 1));
        const key = makeKey(baseCm, n, opt);
        if (mCpuEntry && mCpuKey === key && mCpuEntry._srcData === baseCm?.data) {
            return mCpuEntry;
        }
        const built = buildRotatedColormaps(baseCm, n, opt);
        built._srcData = baseCm?.data || null;
        mCpuKey = key;
        mCpuEntry = built;
        return built;
    }

    function getEntry(gl, baseCm, count, opt = {}) {
        const built = getRotated(baseCm, count, opt);
        if (!gl) return { ...built, tex: null };
        if (mGL !== gl) {
            mGL = gl;
            mTex = null;
            mKey = '';
        }
        if (mTex && mKey === mCpuKey && mEntry?._srcData === built._srcData) {
            return mEntry;
        }
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        if (!mTex) {
            mTex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, mTex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        } else {
            gl.bindTexture(gl.TEXTURE_2D, mTex);
        }
        gl.texImage2D(
            gl.TEXTURE_2D, 0, gl.RGBA32F,
            built.width, built.height, 0,
            gl.RGBA, gl.FLOAT, built.data,
        );
        gl.bindTexture(gl.TEXTURE_2D, null);
        mKey = mCpuKey;
        mEntry = { ...built, tex: mTex };
        return mEntry;
    }

    function getTexture(gl, baseCm, count, opt = {}) {
        return getEntry(gl, baseCm, count, opt).tex;
    }

    function invalidate() {
        mKey = '';
        mCpuKey = '';
    }

    function dispose(gl = null) {
        const target = gl || mGL;
        if (target && mTex && target.deleteTexture) {
            try { target.deleteTexture(mTex); } catch (_) { /* ignore */ }
        }
        mTex = null;
        mGL = null;
        mKey = '';
        mEntry = null;
    }

    return {
        getRotated,
        getEntry,
        getTexture,
        invalidate,
        dispose,
    };
}
