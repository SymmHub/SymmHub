/**
 * ColorSymHelpers.js
 *
 * Shared pure helpers for color-group permutations, placement swapping,
 * palette color packing, per-class visibility masks/alphas, and paper RGBA
 * parsing across SymChaos, SymSim (Gray-Scott, Ginzburg-Landau, Navier-Stokes),
 * and shared visualization layers.
 */

import { MAX_COLORS_COUNT } from './modules.js';

const TWO_PI = 2 * Math.PI;
const HEX6_RE = /^#([0-9a-f]{6})$/i;
const HEX8_RE = /^#([0-9a-f]{8})$/i;
const HEX_PAPER_RE = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/**
 * Default palette of n equally-spaced hues on the cosine spectrum
 * (class 0 at hue 0). Returns [[r, g, b], ...] with components in [0, 1].
 */
export function defaultLayerColors(n) {
    const count = Math.max(0, n | 0);
    const out = [];
    for (let c = 0; c < count; c++) {
        const t = c / Math.max(1, count);
        out.push([
            0.5 + 0.5 * Math.cos(TWO_PI * t),
            0.5 + 0.5 * Math.cos(TWO_PI * (t - 1 / 3)),
            0.5 + 0.5 * Math.cos(TWO_PI * (t - 2 / 3)),
        ]);
    }
    return out;
}

/** Normalize a placement index modulo n into [0, n - 1] (0 when n <= 1). */
export function placementOfIndex(raw, n) {
    const count = n | 0;
    if (count <= 1) return 0;
    const val = Number.isFinite(raw) ? (raw | 0) : 0;
    return ((val % count) + count) % count;
}

/** Involution τ swapping classes 0 and placement (identity when placement == 0). */
export function swapHome(c, placement) {
    return (c === 0) ? placement : ((c === placement) ? 0 : c);
}

/**
 * Conjugate generator permutations by τ = (0 <-> s): p'[k] = τ(p[τ(k)]).
 * Matches SymChaos's placedCosets(cosets, s) so class 0 in the home domain F
 * is stabilized by H_s = T_s^-1 H T_s.
 */
export function conjugatePermsByPlacement(perms, n, s) {
    if (!Array.isArray(perms) || !(s > 0) || s >= n) return perms;
    const swap = (k) => swapHome(k, s);
    return perms.map(p => p.map((_, k) => swap(p[swap(k)])));
}

/** Format an array of integer permutations as space-separated 'a'.. words. */
export function formatPermWords(perms) {
    if (!Array.isArray(perms)) return '';
    return perms.map(p => String.fromCharCode(...p.map(k => 97 + k))).join(' ');
}

/** Convert floating-point [r, g, b] in [0, 1] to lowercase '#rrggbb'. */
export function rgbFloatToHex(r, g, b) {
    const ch = (v) => Math.max(0, Math.min(255, Math.round((+v || 0) * 255))).toString(16).padStart(2, '0');
    return `#${ch(r)}${ch(g)}${ch(b)}`;
}

/** Parse '#rrggbb' or '#rrggbbaa' into [r, g, b, a] in [0, 1]. Returns fallback on invalid input. */
export function parseHexRGBA(hex, fallback = [0, 0, 0, 0]) {
    const s = (typeof hex === 'string') ? hex.trim() : '';
    if (HEX8_RE.test(s)) {
        return [
            parseInt(s.slice(1, 3), 16) / 255,
            parseInt(s.slice(3, 5), 16) / 255,
            parseInt(s.slice(5, 7), 16) / 255,
            parseInt(s.slice(7, 9), 16) / 255,
        ];
    }
    if (HEX6_RE.test(s)) {
        return [
            parseInt(s.slice(1, 3), 16) / 255,
            parseInt(s.slice(3, 5), 16) / 255,
            parseInt(s.slice(5, 7), 16) / 255,
            1.0,
        ];
    }
    return fallback.slice();
}

/**
 * Parse a worker's paperColor hex string for the given ink mode.
 * Returns transparent black [0,0,0,0] for 'light' mode (matching SymSim default).
 */
export function parsePaperColor(hex, inkMode, fallbackHex = '#f7f5ef') {
    if (inkMode === 'light') return [0, 0, 0, 0];
    const fb = parseHexRGBA(fallbackHex, [0.969, 0.961, 0.937, 1.0]);
    return parseHexRGBA(hex || fallbackHex, fb);
}

/** Normalize a paper color [r, g, b, a] array (clamped to [0, 1]). */
export function normalizePaperRGBA(paper, defaultPaper = [0, 0, 0, 0]) {
    if (typeof paper === 'string' && HEX_PAPER_RE.test(paper.trim())) {
        return parseHexRGBA(paper, defaultPaper);
    }
    if (!Array.isArray(paper) || paper.length < 3) return defaultPaper.slice();
    const clamp01 = (x, d) => {
        const f = Number(x);
        return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : d;
    };
    return [
        clamp01(paper[0], defaultPaper[0] ?? 1),
        clamp01(paper[1], defaultPaper[1] ?? 1),
        clamp01(paper[2], defaultPaper[2] ?? 1),
        paper.length > 3 ? clamp01(paper[3], defaultPaper[3] ?? 1) : 1,
    ];
}

/** Normalize a per-colour visibility mask ('0' hides class c, '' shows all). */
export function normalizeColorMask(mask, maxLen = MAX_COLORS_COUNT) {
    const s = (typeof mask === 'string') ? mask.trim().slice(0, maxLen) : '';
    return s.includes('0') ? s.replace(/[^0]+$/, '') : '';
}

/**
 * Compute per-colour weights Float32Array(MAX_COLORS_COUNT) combining mask
 * ('0' -> 0, else 1) and optional per-colour alpha values in [0, 1].
 * Slots >= n are zeroed.
 */
export function computeLayerAlphas(spec) {
    const n = Math.min(Math.max(0, (spec && spec.n) | 0), MAX_COLORS_COUNT);
    const mask = (spec && typeof spec.mask === 'string') ? spec.mask : '';
    const alphas = (spec && spec.alphas && (Array.isArray(spec.alphas) || ArrayBuffer.isView(spec.alphas)))
        ? spec.alphas : null;
    const out = new Float32Array(MAX_COLORS_COUNT);
    for (let c = 0; c < n; c++) {
        if (c < mask.length && mask[c] === '0') { out[c] = 0; continue; }
        const a = (alphas && Number.isFinite(alphas[c])) ? Math.min(1, Math.max(0, alphas[c])) : 1;
        out[c] = a;
    }
    return out;
}

/**
 * Pack up to MAX_COLORS_COUNT RGB colors into Float32Array(3 * MAX_COLORS_COUNT),
 * falling back to defaultLayerColors(n) for any missing slot.
 */
export function packLayerColorsFlat(n, colors) {
    const count = Math.min(Math.max(0, n | 0), MAX_COLORS_COUNT);
    const out = new Float32Array(3 * MAX_COLORS_COUNT);
    const def = defaultLayerColors(Math.max(1, count));
    for (let c = 0; c < count; c++) {
        const col = (Array.isArray(colors) && colors[c]) || def[c];
        out[3 * c]     = +col[0] || 0;
        out[3 * c + 1] = +col[1] || 0;
        out[3 * c + 2] = +col[2] || 0;
    }
    return out;
}
