import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamFunc,
    ParamGroup,
    ParamInt,
    ParamUiRow,
    MAX_COLORS_COUNT,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    iPoint,
    iDistanceU4,
    getGroupGeometry,
    getDomainBounds,
    evaluateSweepSplane,
    createDummySdfTexture,
} from './modules.js';

//
//  ColorTransition — shared animatable transition sub-object for color layers
//  (VisualizationColorSym and VisualizationColorTiles).
//
//  Provides two geometric transition families driven by one animated signed
//  distance field (explicit iSPlane, analytical 2D SDF, or exact EDT mask):
//    - World Curtain Split ('curtain' within one layer, or 'clip' across two layers)
//    - Solution 1 Placement Region Mixing ('domain' inside D_0, or 'shape' inside
//      each motif/sprite box), splitting points between the layer's primary
//      placement (outside, d > threshold) and placement2 (inside, d < threshold).
//
//  Mask kinds ('splane' key, kept backward-compatible):
//    - splanes:          'line', 'circle', 'geodesic'
//    - analytical SDFs:  'box' (rounded rect), 'ellipse', 'polygon' (regular n-gon),
//                        'domain' (exact interior SDF of the fundamental domain D_0)
//    - exact 2D EDTs:    'self' (each sprite's own interior SDF),
//                        'doc shape' (any shape, group, or layer in the document)
//
//  For SDF shapes, progress t in [0, 1] sweeps a threshold tau(t) across
//  [minValue, 0] ('interior', default) or [minValue, maxValue] ('full').
//  The 'splane params' subfolder dynamically shows only the active mask's controls.
//

export const TRANS_FIELD_IDENTITY    = 0;
export const TRANS_FIELD_SPHERE      = SPLANE_SPHERE;  // 1
export const TRANS_FIELD_PLANE       = SPLANE_PLANE;   // 2
export const TRANS_FIELD_BOX         = 3;
export const TRANS_FIELD_ELLIPSE     = 4;
export const TRANS_FIELD_POLYGON     = 5;
export const TRANS_FIELD_DOMAIN      = 6;
export const TRANS_FIELD_TEX_2D      = 7;
export const TRANS_FIELD_SPRITE_SELF = 8;

const SPLANE_IDENTITY = TRANS_FIELD_IDENTITY;
const TORADIANS = Math.PI / 180;

const MODES_FULL    = ['none', 'curtain', 'domain', 'shape', 'clip'];
const MODES_TILES   = ['none', 'curtain', 'domain', 'clip'];
const SPLANES_FULL  = ['line', 'circle', 'geodesic', 'box', 'ellipse', 'polygon', 'domain', 'self', 'doc shape'];
const SPLANES_TILES = ['line', 'circle', 'geodesic', 'box', 'ellipse', 'polygon', 'domain', 'doc shape'];
const SDF_RANGES    = ['interior', 'full'];
const SDF_SIZES     = ['128', '256', '512'];
const NO_DOC_SHAPE  = '[none]';
const ANALYTICAL_SDFS = new Set(['box', 'ellipse', 'polygon', 'domain']);

const ZERO_SPLANE = new Float32Array([0, 0, 0, 0]);
const DEFAULT_LINE_COLOR = new Float32Array([0.98 * 0.85, 0.84 * 0.85, 0.48 * 0.85, 0.85]);

const INACTIVE_UNIFORMS = {
    uClipEnabled:    false,
    uClipSpace:      0,
    uClipSplaneType: SPLANE_IDENTITY,
    uClipSplaneData: ZERO_SPLANE,
    uClipFieldB:     ZERO_SPLANE,
    uClipBlur:       0,
    uClipInvert:     false,
    uMixEnabled:     false,
    uMixPlacement2:  0,
    uMixSpace:       0,
    uMixSplaneType:  SPLANE_IDENTITY,
    uMixSplaneData:  ZERO_SPLANE,
    uMixFieldB:      ZERO_SPLANE,
    uMixBlur:        0,
    uMixInvert:      false,
    uMixShowLine:    false,
    uMixLineColor:   DEFAULT_LINE_COLOR,
};

/**
 * Compute an exact Poincare-disk orthogonal geodesic iSPlane sweeping across
 * the disk `|z - c| = R` as `t` goes from 0 to 1 along normal angle `angleRad`.
 */
function hyperbolicGeodesicSplane(t, geom, angleRad) {
    const tc = Math.max(0, Math.min(1, t));
    if (tc <= 0.0005) return { type: SPLANE_IDENTITY, data: [0, 0, 0, 0] };
    if (tc >= 0.9995) return { type: SPLANE_PLANE, data: [1, 0, 0, 1e4] };
    const c = geom.c;
    const R = geom.r;
    const a = (tc * 2 - 1) * 0.992;
    const nx = Math.cos(angleRad);
    const ny = Math.sin(angleRad);
    if (Math.abs(a) < 1e-3) {
        return { type: SPLANE_PLANE, data: [nx, ny, 0, nx * c[0] + ny * c[1]] };
    }
    const sc = ((1 + a * a) / (2 * a)) * R;
    const sr = ((1 - a * a) / (2 * Math.abs(a))) * R * (a < 0 ? 1 : -1);
    return {
        type: SPLANE_SPHERE,
        data: [c[0] + sc * nx, c[1] + sc * ny, 0, sr],
    };
}

/**
 * Interpolate an explicit line or circle splane at progress t in [0, 1].
 *
 *   line:   point(t) = lerp(P0, P1, t), normal = normalize(nx, ny), dist = dot(normal, point(t))
 *   circle: center(t) = lerp(C0, C1, t), radius(t) = lerp(r0, r1, t)
 *           (|radius| <= 1e-5 emits SPLANE_IDENTITY = strictly outside everywhere)
 */
export function evaluateCustomSplane(t, splaneKind, spCfg) {
    const tc = Math.max(0, Math.min(1, t));
    if (splaneKind === 'circle') {
        const cx = (1 - tc) * spCfg.circleC0X + tc * spCfg.circleC1X;
        const cy = (1 - tc) * spCfg.circleC0Y + tc * spCfg.circleC1Y;
        const r  = (1 - tc) * spCfg.circleR0  + tc * spCfg.circleR1;
        if (Math.abs(r) <= 1e-5) {
            return {
                type:   SPLANE_IDENTITY,
                data:   [cx, cy, 0, 0],
                center: [cx, cy],
                radius: 0,
            };
        }
        return {
            type:   SPLANE_SPHERE,
            data:   [cx, cy, 0, r],
            center: [cx, cy],
            radius: r,
        };
    }

    // Line (SPLANE_PLANE)
    const rawNx = spCfg.lineNx;
    const rawNy = spCfg.lineNy;
    const nLen = Math.hypot(rawNx, rawNy);
    const nx = nLen > 1e-12 ? rawNx / nLen : 1;
    const ny = nLen > 1e-12 ? rawNy / nLen : 0;
    const px = (1 - tc) * spCfg.lineP0X + tc * spCfg.lineP1X;
    const py = (1 - tc) * spCfg.lineP0Y + tc * spCfg.lineP1Y;
    const dist = nx * px + ny * py;
    return {
        type:   SPLANE_PLANE,
        data:   [nx, ny, 0, dist],
        point:  [px, py],
        normal: [nx, ny],
        offset: dist,
    };
}

function round4(v) {
    return Math.round(v * 1e4) / 1e4;
}

// ---------------------------------------------------------------------------
//  Exact 2D analytical SDF evaluators (mirror lib/shaders/sdf2d.glsl.mjs)
// ---------------------------------------------------------------------------

export function sdRoundedBox2D(px, py, rx, ry, r = 0) {
    const bx = Math.max(1e-5, Math.abs(rx));
    const by = Math.max(1e-5, Math.abs(ry));
    const rr = Math.max(0, Math.min(r, Math.min(bx, by)));
    const qx = Math.abs(px) - bx + rr;
    const qy = Math.abs(py) - by + rr;
    return Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - rr;
}

export function sdEllipse2D(px, py, rx, ry) {
    let ax = Math.max(1e-5, Math.abs(rx));
    let ay = Math.max(1e-5, Math.abs(ry));
    if (Math.abs(ax - ay) <= 1e-4 * Math.max(ax, ay)) {
        return Math.hypot(px, py) - 0.5 * (ax + ay);
    }
    let x = Math.abs(px);
    let y = Math.abs(py);
    const insideSign = ((x / ax) * (x / ax) + (y / ay) * (y / ay) < 1) ? -1 : 1;
    if (x > y) { [x, y] = [y, x]; [ax, ay] = [ay, ax]; }
    const l = ay * ay - ax * ax;
    const m = ax * x / l, m2 = m * m;
    const n = ay * y / l, n2 = n * n;
    const c = (m2 + n2 - 1) / 3, c3 = c * c * c;
    const q = c3 + m2 * n2 * 2;
    const d = c3 + m2 * n2;
    const g = m + m * n2;
    let co;
    if (d < 0) {
        const h = Math.acos(Math.max(-1, Math.min(1, q / c3))) / 3;
        const s = Math.cos(h);
        const t = Math.sin(h) * Math.sqrt(3);
        const rrx = Math.sqrt(Math.max(0, -c * (s + t + 2) + m2));
        const rry = Math.sqrt(Math.max(0, -c * (s - t + 2) + m2));
        co = (rry + Math.sign(l) * rrx + Math.abs(g) / Math.max(rrx * rry, 1e-12) - m) / 2;
    } else {
        const h = 2 * m * n * Math.sqrt(Math.max(0, d));
        const s = Math.sign(q + h) * Math.cbrt(Math.abs(q + h));
        const u = Math.sign(q - h) * Math.cbrt(Math.abs(q - h));
        const rrx = -s - u - c * 4 + 2 * m2;
        const rry = (s - u) * Math.sqrt(3);
        const rm = Math.sqrt(Math.max(1e-12, rrx * rrx + rry * rry));
        co = (rry / Math.sqrt(Math.max(1e-12, rm - rrx)) + 2 * g / rm - m) / 2;
    }
    const rxPt = ax * co;
    const ryPt = ay * Math.sqrt(Math.max(0, 1 - co * co));
    return Math.hypot(rxPt - x, ryPt - y) * insideSign;
}

export function sdRegularPolygon2D(px, py, r, n) {
    const rr = Math.max(1e-5, Math.abs(r));
    const nn = Math.max(3, Math.round(n || 6));
    const an = Math.PI / nn;
    const apothem = rr * Math.cos(an);
    const lenSq = px * px + py * py;
    if (lenSq < 1e-12) return -apothem;
    const en = 2 * an;
    const a = Math.atan2(py, px);
    const bn = (((a + an) % en) + en) % en - an;
    const len = Math.sqrt(lenSq);
    const qx = len * Math.cos(bn);
    const qy = len * Math.abs(Math.sin(bn));
    const halfSide = rr * Math.sin(an);
    const dx = qx - apothem;
    const dy = Math.max(qy - halfSide, 0);
    return dx < 0 ? dx : Math.hypot(dx, dy);
}

function maxCornerSdf(spaceBounds, cx, cy, cosA, sinA, evalLocal) {
    const [x0, y0, x1, y1] = spaceBounds?.box || [-1.5, -1.5, 1.5, 1.5];
    const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
    let maxD = 0;
    for (const [px, py] of corners) {
        const qx = px - cx;
        const qy = py - cy;
        const lx =  cosA * qx + sinA * qy;
        const ly = -sinA * qx + cosA * qy;
        const d = evalLocal(lx, ly);
        if (d > maxD) maxD = d;
    }
    return maxD;
}

function maxDomainCornerDist(group, geom, spaceBounds) {
    const fd = group && typeof group.getFundDomain === 'function' ? group.getFundDomain() : [];
    const sides = (fd || []).filter(sp => sp && (sp.type === SPLANE_PLANE || sp.type === SPLANE_SPHERE));
    if (!sides.length) return Math.max(0.1, spaceBounds?.radius || 1.5);
    const [x0, y0, x1, y1] = spaceBounds?.box || [-1.5, -1.5, 1.5, 1.5];
    const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
    if (geom?.kind === 'hyperbolic' && geom.c && geom.r) {
        const [gcx, gcy] = geom.c;
        const R = geom.r * 0.99;
        pts.push([gcx - R, gcy], [gcx + R, gcy], [gcx, gcy - R], [gcx, gcy + R]);
    }
    let maxD = 0;
    for (const [px, py] of pts) {
        const ip = iPoint([px, py, 0, 0]);
        let fdD = -Infinity;
        for (let i = 0; i < sides.length; i++) {
            const d = iDistanceU4(sides[i], ip);
            if (d > fdD) fdD = d;
        }
        if (Number.isFinite(fdD) && fdD > maxD) maxD = fdD;
    }
    return Math.max(0.05, maxD) * 1.03;
}

/**
 * Evaluate an analytical 2D SDF transition field ('box', 'ellipse', 'polygon', or 'domain')
 * at normalized progress t in [0, 1].
 *
 * Polarity (Option A):
 *   d(p) < threshold => inside (placement 2), d(p) > threshold => outside (placement 1).
 *   As t goes 0 -> 1, threshold sweeps from dMin to 0 ('interior') or dMin to dMax ('full').
 */
export function evaluateAnalyticalSdf(t, splaneKind, opts = {}) {
    const tc = Math.max(0, Math.min(1, t));
    const range = opts.range === 'full' ? 'full' : 'interior';
    const angleRad = opts.angleRad || 0;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const cx = opts.center ? opts.center[0] : (opts.cx || 0);
    const cy = opts.center ? opts.center[1] : (opts.cy || 0);
    const spaceBounds = opts.spaceBounds || { box: [-1.5, -1.5, 1.5, 1.5], radius: 2.12 };

    let type = TRANS_FIELD_IDENTITY;
    let fieldA = [0, 0, 0, 0];
    let extra = 0;
    let dMin = -0.5;
    let dMax = 1.0;

    if (splaneKind === 'box') {
        const rx = Math.max(1e-5, Math.abs(opts.rx ?? 0.8));
        const ry = Math.max(1e-5, Math.abs(opts.ry ?? 0.6));
        const roundFrac = Math.max(0, Math.min(1, opts.round ?? 0));
        const roundR = roundFrac * Math.min(rx, ry);
        type = TRANS_FIELD_BOX;
        fieldA = [cx, cy, rx, ry];
        extra = roundR;
        dMin = -Math.min(rx, ry);
        dMax = range === 'full'
            ? maxCornerSdf(spaceBounds, cx, cy, cosA, sinA, (lx, ly) => sdRoundedBox2D(lx, ly, rx, ry, roundR)) + Math.max(rx, ry) * 0.03
            : 0;
    } else if (splaneKind === 'ellipse') {
        const rx = Math.max(1e-5, Math.abs(opts.rx ?? 0.8));
        const ry = Math.max(1e-5, Math.abs(opts.ry ?? 0.6));
        type = TRANS_FIELD_ELLIPSE;
        fieldA = [cx, cy, rx, ry];
        dMin = -Math.min(rx, ry);
        dMax = range === 'full'
            ? maxCornerSdf(spaceBounds, cx, cy, cosA, sinA, (lx, ly) => sdEllipse2D(lx, ly, rx, ry)) + Math.max(rx, ry) * 0.03
            : 0;
    } else if (splaneKind === 'polygon') {
        const r = Math.max(1e-5, Math.abs(opts.radius ?? 0.8));
        const n = Math.max(3, Math.min(16, Math.round(opts.sides ?? 6)));
        type = TRANS_FIELD_POLYGON;
        fieldA = [cx, cy, r, n];
        dMin = -r * Math.cos(Math.PI / n);
        dMax = range === 'full'
            ? maxCornerSdf(spaceBounds, cx, cy, cosA, sinA, (lx, ly) => sdRegularPolygon2D(lx, ly, r, n)) + r * 0.03
            : 0;
    } else if (splaneKind === 'domain') {
        const inradius = Math.max(1e-4, opts.domainBounds?.inradius ?? 0.25);
        type = TRANS_FIELD_DOMAIN;
        fieldA = [0, 0, 0, 0];
        dMin = -inradius;
        dMax = (range === 'full' && !opts.isDomainMode)
            ? maxDomainCornerDist(opts.group, opts.geom, spaceBounds)
            : 0;
    }

    if (tc <= 1e-5) {
        return {
            type: TRANS_FIELD_IDENTITY,
            data: [0, 0, 0, 0],
            fieldB: [0, 0, 0, 0],
            dMin,
            dMax,
            threshold: dMin,
        };
    }

    const fillsEntireSpace = (range === 'full') || (splaneKind === 'domain' && !!opts.isDomainMode);
    if (tc >= 0.9995 && fillsEntireSpace) {
        return {
            type: TRANS_FIELD_PLANE,
            data: [1, 0, 0, 1e4],
            fieldB: [0, 0, 0, 0],
            dMin,
            dMax,
            threshold: dMax,
        };
    }

    const dHi = (range === 'full') ? dMax : 0;
    const threshold = (1 - tc) * dMin + tc * dHi;
    return {
        type,
        data: fieldA,
        fieldB: [cosA, sinA, extra, threshold],
        dMin,
        dMax,
        threshold,
    };
}

function autoFitAnalyticalShape(spaceBounds, mode, opts = {}) {
    const [x0, y0, x1, y1] = spaceBounds?.box || [-1.5, -1.5, 1.5, 1.5];
    const hw = Math.max(1e-3, 0.5 * (x1 - x0));
    const hh = Math.max(1e-3, 0.5 * (y1 - y0));
    if (mode === 'domain') {
        const c = spaceBounds?.incenter || [0.5 * (x0 + x1), 0.5 * (y0 + y1)];
        const r = Math.max(1e-3, (spaceBounds?.inradius || Math.min(hw, hh)) * 0.95);
        return { cx: c[0], cy: c[1], rx: r, ry: r * 0.82, radius: r };
    }
    if (mode === 'shape') {
        const fitFrac = Math.max(1e-4, 1 - (opts.shapeMarginFrac || 0));
        return { cx: 0, cy: 0, rx: hw * fitFrac, ry: hh * fitFrac, radius: Math.min(hw, hh) * fitFrac };
    }
    return {
        cx: 0.5 * (x0 + x1),
        cy: 0.5 * (y0 + y1),
        rx: hw * 0.72,
        ry: hh * 0.62,
        radius: Math.min(hw, hh) * 0.75,
    };
}

/**
 * Evaluate uniform parameters for a sampled 2D document-shape SDF texture
 * (TRANS_FIELD_TEX_2D) at progress t in [0, 1].
 */
export function evaluateDocSdf(t, sdfEntry, opts = {}) {
    if (!sdfEntry || sdfEntry.empty || !(sdfEntry.minVal < 0)) {
        return {
            type: TRANS_FIELD_IDENTITY,
            data: [0, 0, 0, 0],
            fieldB: [0, 0, 0, 0],
            dMin: 0,
            dMax: 0,
            threshold: 0,
        };
    }

    const tc = Math.max(0, Math.min(1, t));
    const range = opts.range === 'full' ? 'full' : 'interior';
    const angleRad = opts.angleRad || 0;
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    const spaceBounds = opts.spaceBounds || { box: [-1.5, -1.5, 1.5, 1.5], radius: 2.12 };
    const mode = opts.mode || 'curtain';
    const fitToSpace = !!opts.fitToSpace || mode === 'shape';

    let targetCx = sdfEntry.cx;
    let targetCy = sdfEntry.cy;
    let targetHalf = Math.max(sdfEntry.half, 1e-5);
    let distScale = 1.0;

    if (fitToSpace) {
        const [x0, y0, x1, y1] = spaceBounds.box || [-1.5, -1.5, 1.5, 1.5];
        const b = sdfEntry.box;
        const rawHalf = (b && b.length >= 4)
            ? Math.max(0.5 * Math.max(b[2] - b[0], b[3] - b[1]), 1e-5)
            : Math.max(sdfEntry.half, 1e-5);
        let contentHalf;
        if (mode === 'domain' && spaceBounds.incenter && spaceBounds.inradius) {
            targetCx = spaceBounds.incenter[0];
            targetCy = spaceBounds.incenter[1];
            contentHalf = Math.max(1e-4, spaceBounds.inradius * 0.95);
        } else {
            targetCx = 0.5 * (x0 + x1);
            targetCy = 0.5 * (y0 + y1);
            const minHalf = 0.5 * Math.min(x1 - x0, y1 - y0);
            if (mode === 'shape') {
                const fitFrac = Math.max(1e-4, 1 - (opts.shapeMarginFrac || 0));
                contentHalf = Math.max(1e-4, minHalf * fitFrac);
            } else {
                contentHalf = Math.max(1e-4, minHalf * 0.78);
            }
        }
        // Map the unpadded shape half-extent onto contentHalf so the d = 0 contour
        // aligns 1:1 with the target shape boundary despite getShapeSdf()'s padFrac margin.
        distScale = contentHalf / rawHalf;
        targetHalf = Math.max(sdfEntry.half, 1e-5) * distScale;
    }

    const dMin = sdfEntry.minVal * distScale;
    let dMax = 0;
    if (range === 'full') {
        const [x0, y0, x1, y1] = spaceBounds.box || [-1.5, -1.5, 1.5, 1.5];
        const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
        const baseMax = Math.max(0, sdfEntry.maxVal * distScale);
        let maxOut = 0;
        for (const [px, py] of corners) {
            const qx = px - targetCx;
            const qy = py - targetCy;
            const lx =  cosA * qx + sinA * qy;
            const ly = -sinA * qx + cosA * qy;
            const cxL = Math.max(-targetHalf, Math.min(targetHalf, lx));
            const cyL = Math.max(-targetHalf, Math.min(targetHalf, ly));
            const outD = Math.hypot(lx - cxL, ly - cyL);
            if (outD > maxOut) maxOut = outD;
        }
        dMax = Math.max(0.02, baseMax + maxOut) * 1.03;
    }

    if (tc <= 1e-5) {
        return {
            type: TRANS_FIELD_IDENTITY,
            data: [0, 0, 0, 0],
            fieldB: [0, 0, 0, 0],
            dMin,
            dMax,
            threshold: dMin,
        };
    }
    if (tc >= 0.9995 && range === 'full') {
        return {
            type: TRANS_FIELD_PLANE,
            data: [1, 0, 0, 1e4],
            fieldB: [0, 0, 0, 0],
            dMin,
            dMax,
            threshold: dMax,
        };
    }

    const dHi = (range === 'full') ? dMax : 0;
    const threshold = (1 - tc) * dMin + tc * dHi;
    return {
        type: TRANS_FIELD_TEX_2D,
        data: [targetCx, targetCy, targetHalf, distScale],
        fieldB: [cosA, sinA, 0, threshold],
        dMin,
        dMax,
        threshold,
    };
}

function collectComponentIds(tree) {
    const items = [];
    const layers = [];
    const seen = new Set();
    const walkItem = (node) => {
        if (!node || !node.id || seen.has(node.id)) return;
        seen.add(node.id);
        items.push(node.id);
        for (const ch of node.children || []) walkItem(ch);
    };
    for (const layer of tree || []) {
        for (const ch of layer.children || []) walkItem(ch);
        if (layer && layer.id && !seen.has(layer.id)) {
            seen.add(layer.id);
            layers.push(layer.id);
        }
    }
    return { items, layers };
}

/**
 * @param {object} [options]
 * @param {boolean} [options.allowShape=true]  include 'shape' mode (Color Images / Sprites)
 * @param {() => void} [options.onChange]
 */
export function ColorTransition(options = {}) {
    const allowShape = options.allowShape !== false;
    const modeChoices = allowShape ? MODES_FULL : MODES_TILES;
    const splaneChoices = allowShape ? SPLANES_FULL : SPLANES_TILES;
    let mOnChange = options.onChange || null;
    let mComponents = null;
    let mDocShapeChoices = [NO_DOC_SHAPE];

    const mConfig = {
        mode:       'none',
        placement2: 1,
        splane:     'line',
        progress:   0.5,
        angle:      0,
        blur:       0,
        invert:     false,
        showLine:   false,
    };

    // Explicit splane, analytical SDF & document/self SDF parameters (stored under 'splane params')
    const mSplaneCfg = {
        custom:       false,
        // Line: initial point, final point, normal vector
        lineP0X:     -1,
        lineP0Y:      0,
        lineP1X:      1,
        lineP1Y:      0,
        lineNx:       1,
        lineNy:       0,
        // Circle: initial center, final center, initial radius, final radius
        circleC0X:    0,
        circleC0Y:    0,
        circleC1X:    0,
        circleC1Y:    0,
        circleR0:     0,
        circleR1:     1,
        // Analytical SDF parameters (box, ellipse, polygon, domain)
        sdfRange:     'interior',
        sdfCx:        0,
        sdfCy:        0,
        sdfRx:        0.8,
        sdfRy:        0.6,
        sdfRadius:    0.8,
        sdfRound:     0.0,
        sdfSides:     6,
        // Document shape & per-sprite self-SDF parameters
        docShape:     NO_DOC_SHAPE,
        fillClosed:   true,
        fitToSpace:   false,
        sdfNormalize: true,
        sdfSize:      '256',
    };

    let mParams = null;
    let mLineRows = [];
    let mCircleRows = [];
    let mSdfRows = {};
    let mDocShapeParam = null;
    let mFitParam = null;
    // Guard so bulk document restore (setValue) preserves saved `custom` flag
    let mRestoring = 0;

    // Cached per-group geometry & fundamental domain bounds, plus latest render context for "fit to bounds"
    let mGroupCache = { group: null, geom: null, bounds: null };
    let mLastWorldBounds = { box: [-1.5, -1.5, 1.5, 1.5], incenter: [0, 0], radius: 2.12 };
    let mLastShapeHalf = 0.5;
    let mLastShapeMarginFrac = 0;
    let mDummyGL = null;
    let mDummySdfTex = null;
    const mSplaneVec = new Float32Array(4);
    const mFieldBVec = new Float32Array(4);

    function notify(p) {
        if (mOnChange) mOnChange(p);
    }

    function ensureDummySdfTex(gl) {
        if (!gl) return null;
        if (mDummyGL !== gl || !mDummySdfTex) {
            mDummyGL = gl;
            mDummySdfTex = createDummySdfTexture(gl);
        }
        return mDummySdfTex;
    }

    function refreshDocShapeChoices() {
        const tree = mComponents?.getTree ? mComponents.getTree() : [];
        const { items, layers } = collectComponentIds(tree);
        const next = [NO_DOC_SHAPE, ...items, ...layers];
        if (mSplaneCfg.docShape && mSplaneCfg.docShape !== NO_DOC_SHAPE && !next.includes(mSplaneCfg.docShape)) {
            next.push(mSplaneCfg.docShape);
        }
        mDocShapeChoices = next;
        mDocShapeParam?.updateChoices?.(mDocShapeChoices);
        return { items, layers };
    }

    function autoPickDocShapeIfEmpty() {
        const { items, layers } = refreshDocShapeChoices();
        if (mSplaneCfg.docShape && mSplaneCfg.docShape !== NO_DOC_SHAPE) return;
        const selected = mComponents?.getSelectedIds ? mComponents.getSelectedIds() : [];
        const pick = selected.find(id => items.includes(id)) || items[0] || layers[0];
        if (pick) {
            mSplaneCfg.docShape = pick;
            mDocShapeParam?.updateDisplay?.();
        }
    }

    function updateSplaneRowVisibility() {
        const k          = mConfig.splane;
        const isLine     = k === 'line';
        const isCircle   = k === 'circle';
        const isBox      = k === 'box';
        const isEllipse  = k === 'ellipse';
        const isPoly     = k === 'polygon';
        const isDomain   = k === 'domain';
        const isSelf     = k === 'self';
        const isDocShape = k === 'doc shape';
        const isSdf      = isBox || isEllipse || isPoly || isDomain || isDocShape;
        const hasGeom    = isBox || isEllipse || isPoly;
        for (const row of mLineRows)   row.setVisible(isLine);
        for (const row of mCircleRows) row.setVisible(isCircle);
        mSdfRows.range?.setVisible(isSdf);
        mSdfRows.center?.setVisible(hasGeom);
        mSdfRows.size?.setVisible(isBox || isEllipse);
        mSdfRows.radius?.setVisible(isPoly);
        mSdfRows.round?.setVisible(isBox);
        mSdfRows.sides?.setVisible(isPoly);
        mSdfRows.docShape?.setVisible(isDocShape);
        mSdfRows.docOpts?.setVisible(isDocShape);
        mSdfRows.selfNorm?.setVisible(isSelf);
        mSdfRows.sdfSize?.setVisible(isSelf || isDocShape);
        mFitParam?.setVisible(isLine || isCircle || hasGeom);
    }

    function onSplaneKindChanged(p) {
        if (mConfig.splane === 'doc shape') {
            autoPickDocShapeIfEmpty();
        }
        updateSplaneRowVisibility();
        notify(p);
    }

    function onSplaneParamEdit(p) {
        if (mRestoring === 0 && !mSplaneCfg.custom) {
            mSplaneCfg.custom = true;
            mParams?.splaneParams?.custom?.updateDisplay?.();
        }
        notify(p);
    }

    function currentSpaceBounds() {
        if (mConfig.mode === 'domain') {
            return mGroupCache.bounds || { box: [-0.5, -0.5, 0.5, 0.5], incenter: [0, 0], radius: 0.75 };
        }
        if (mConfig.mode === 'shape') {
            const h = mLastShapeHalf;
            return { box: [-h, -h, h, h], incenter: [0, 0], radius: h * 1.42 };
        }
        return mLastWorldBounds;
    }

    /**
     * Populate explicit line & circle endpoints from the active space bounds
     * (viewport for curtain/clip, fundamental domain for domain, motif box for shape).
     */
    function fitToBounds(explicitBounds) {
        const b = explicitBounds || currentSpaceBounds();
        const [x0, y0, x1, y1] = b.box;
        const cx = 0.5 * (x0 + x1);
        const cy = 0.5 * (y0 + y1);
        const c  = b.incenter || [cx, cy];
        const angleRad = mConfig.angle * TORADIANS;
        const nx = Math.cos(angleRad);
        const ny = Math.sin(angleRad);

        const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
        let minP = Infinity, maxP = -Infinity, maxR = 0;
        for (const [px, py] of corners) {
            const proj = nx * (px - cx) + ny * (py - cy);
            if (proj < minP) minP = proj;
            if (proj > maxP) maxP = proj;
            maxR = Math.max(maxR, Math.hypot(px - c[0], py - c[1]));
        }
        const padL = Math.max(1e-3, (maxP - minP) * 0.05);
        const padR = Math.max(1e-3, maxR * 0.05);

        const fitted = autoFitAnalyticalShape(b, mConfig.mode, { shapeMarginFrac: mLastShapeMarginFrac });

        mRestoring++;
        try {
            mSplaneCfg.lineNx    = round4(nx);
            mSplaneCfg.lineNy    = round4(ny);
            mSplaneCfg.lineP0X   = round4(cx + nx * (minP - padL));
            mSplaneCfg.lineP0Y   = round4(cy + ny * (minP - padL));
            mSplaneCfg.lineP1X   = round4(cx + nx * (maxP + padL));
            mSplaneCfg.lineP1Y   = round4(cy + ny * (maxP + padL));
            mSplaneCfg.circleC0X = round4(c[0]);
            mSplaneCfg.circleC0Y = round4(c[1]);
            mSplaneCfg.circleC1X = round4(c[0]);
            mSplaneCfg.circleC1Y = round4(c[1]);
            mSplaneCfg.circleR0  = 0;
            mSplaneCfg.circleR1  = round4(maxR + padR);
            mSplaneCfg.sdfCx     = round4(fitted.cx);
            mSplaneCfg.sdfCy     = round4(fitted.cy);
            mSplaneCfg.sdfRx     = round4(fitted.rx);
            mSplaneCfg.sdfRy     = round4(fitted.ry);
            mSplaneCfg.sdfRadius = round4(fitted.radius);
            mSplaneCfg.custom    = true;
        } finally {
            mRestoring--;
        }
        mParams?.splaneParams?.updateDisplay?.();
        notify(null);
    }

    function makeSplaneParamsGroup() {
        const k          = mConfig.splane;
        const isLine     = k === 'line';
        const isCircle   = k === 'circle';
        const isBox      = k === 'box';
        const isEllipse  = k === 'ellipse';
        const isPoly     = k === 'polygon';
        const isDomain   = k === 'domain';
        const isSelf     = k === 'self';
        const isDocShape = k === 'doc shape';
        const isSdf      = isBox || isEllipse || isPoly || isDomain || isDocShape;
        const hasGeom    = isBox || isEllipse || isPoly;
        const LW = '6.2em';

        // Line rows
        const rowLineP0 = ParamUiRow({ name: 'init point',  labelWidth: LW, visible: isLine,   tooltip: 'Initial point (x, y) on the line at progress = 0' });
        const rowLineP1 = ParamUiRow({ name: 'final point', labelWidth: LW, visible: isLine,   tooltip: 'Final point (x, y) on the line at progress = 1' });
        const rowLineN  = ParamUiRow({ name: 'normal',      labelWidth: LW, visible: isLine,   tooltip: 'Line normal vector (nx, ny)' });

        // Circle rows
        const rowCirC0  = ParamUiRow({ name: 'init center',  labelWidth: LW, visible: isCircle, tooltip: 'Initial circle center (x, y) at progress = 0' });
        const rowCirC1  = ParamUiRow({ name: 'final center', labelWidth: LW, visible: isCircle, tooltip: 'Final circle center (x, y) at progress = 1' });
        const rowCirR0  = ParamUiRow({ name: 'init radius',  labelWidth: LW, visible: isCircle, tooltip: 'Initial circle radius at progress = 0' });
        const rowCirR1  = ParamUiRow({ name: 'final radius', labelWidth: LW, visible: isCircle, tooltip: 'Final circle radius at progress = 1' });

        // Analytical & sampled SDF rows
        const rowSdfRange  = ParamUiRow({ name: 'range',    labelWidth: LW, visible: isSdf,               tooltip: 'interior: sweep [minValue, 0] inside shape; full: continue past 0 across space' });
        const rowSdfCenter = ParamUiRow({ name: 'center',   labelWidth: LW, visible: hasGeom,             tooltip: 'SDF shape center (x, y)' });
        const rowSdfSize   = ParamUiRow({ name: 'size',     labelWidth: LW, visible: isBox || isEllipse,  tooltip: 'Half-widths (rx, ry)' });
        const rowSdfRadius = ParamUiRow({ name: 'radius',   labelWidth: LW, visible: isPoly,              tooltip: 'Polygon circumradius' });
        const rowSdfRound  = ParamUiRow({ name: 'round',    labelWidth: LW, visible: isBox,               tooltip: 'Corner rounding fraction (0 = sharp, 1 = pill/circle)' });
        const rowSdfSides  = ParamUiRow({ name: 'sides',    labelWidth: LW, visible: isPoly,              tooltip: 'Number of regular polygon sides (3..16)' });
        const rowDocShape  = ParamUiRow({ name: 'shape',    labelWidth: LW, visible: isDocShape,          tooltip: 'Document item, group, or layer (even hidden) used as the SDF mask' });
        const rowDocOpts   = ParamUiRow({ visible: isDocShape, tooltip: 'fill closed: treat stroke-only closed outlines as solid interiors; fit space: normalize shape into active space' });
        const rowSdfNorm   = ParamUiRow({ visible: isSelf,     tooltip: 'Normalize each shape over its own [minValue, 0] (off = uniform physical erosion width)' });
        const rowSdfRes    = ParamUiRow({ name: 'sdf size', labelWidth: LW, visible: isSelf || isDocShape, tooltip: 'Distance field grid resolution in texels' });

        mLineRows   = [rowLineP0, rowLineP1, rowLineN];
        mCircleRows = [rowCirC0, rowCirC1, rowCirR0, rowCirR1];
        mSdfRows    = {
            range: rowSdfRange,
            center: rowSdfCenter,
            size: rowSdfSize,
            radius: rowSdfRadius,
            round: rowSdfRound,
            sides: rowSdfSides,
            docShape: rowDocShape,
            docOpts: rowDocOpts,
            selfNorm: rowSdfNorm,
            sdfSize: rowSdfRes,
        };

        mFitParam = ParamFunc({ name: 'fit to bounds', func: () => fitToBounds(),
                                tooltip: 'Fill line/circle/SDF geometry from the current viewport, domain, or shape bounds' });

        const rawDocShape = ParamChoice({ obj: mSplaneCfg, key: 'docShape', choice: mDocShapeChoices, onChange: notify });
        mDocShapeParam = rawDocShape;

        const grp = ParamGroup({
            name: 'splane params',
            params: {
                custom: ParamBool({ obj: mSplaneCfg, key: 'custom', name: 'use custom', onChange: notify,
                                    tooltip: 'Use the explicit geometry below instead of auto-fitting bounds' }),

                // Line parameters
                rowLineP0,
                lineP0X: rowLineP0.contain(ParamFloat({ obj: mSplaneCfg, key: 'lineP0X', onChange: onSplaneParamEdit }), { tooltip: 'initial point X' }),
                lineP0Y: rowLineP0.contain(ParamFloat({ obj: mSplaneCfg, key: 'lineP0Y', onChange: onSplaneParamEdit }), { tooltip: 'initial point Y' }),
                rowLineP1,
                lineP1X: rowLineP1.contain(ParamFloat({ obj: mSplaneCfg, key: 'lineP1X', onChange: onSplaneParamEdit }), { tooltip: 'final point X' }),
                lineP1Y: rowLineP1.contain(ParamFloat({ obj: mSplaneCfg, key: 'lineP1Y', onChange: onSplaneParamEdit }), { tooltip: 'final point Y' }),
                rowLineN,
                lineNx:  rowLineN.contain(ParamFloat({  obj: mSplaneCfg, key: 'lineNx',  onChange: onSplaneParamEdit }), { tooltip: 'normal X' }),
                lineNy:  rowLineN.contain(ParamFloat({  obj: mSplaneCfg, key: 'lineNy',  onChange: onSplaneParamEdit }), { tooltip: 'normal Y' }),

                // Circle parameters
                rowCirC0,
                circleC0X: rowCirC0.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleC0X', onChange: onSplaneParamEdit }), { tooltip: 'initial center X' }),
                circleC0Y: rowCirC0.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleC0Y', onChange: onSplaneParamEdit }), { tooltip: 'initial center Y' }),
                rowCirC1,
                circleC1X: rowCirC1.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleC1X', onChange: onSplaneParamEdit }), { tooltip: 'final center X' }),
                circleC1Y: rowCirC1.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleC1Y', onChange: onSplaneParamEdit }), { tooltip: 'final center Y' }),
                rowCirR0,
                circleR0:  rowCirR0.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleR0',  onChange: onSplaneParamEdit }), { tooltip: 'initial radius' }),
                rowCirR1,
                circleR1:  rowCirR1.contain(ParamFloat({ obj: mSplaneCfg, key: 'circleR1',  onChange: onSplaneParamEdit }), { tooltip: 'final radius' }),

                // Analytical & sampled SDF parameters
                rowDocShape,
                docShape:     rowDocShape.contain(rawDocShape, { tooltip: 'document shape / layer id' }),
                rowSdfRange,
                sdfRange:     rowSdfRange.contain(ParamChoice({ obj: mSplaneCfg, key: 'sdfRange', choice: SDF_RANGES, onChange: notify }), { tooltip: 'threshold sweep range' }),
                rowSdfCenter,
                sdfCx:        rowSdfCenter.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfCx', onChange: onSplaneParamEdit }), { tooltip: 'shape center X' }),
                sdfCy:        rowSdfCenter.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfCy', onChange: onSplaneParamEdit }), { tooltip: 'shape center Y' }),
                rowSdfSize,
                sdfRx:        rowSdfSize.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfRx', onChange: onSplaneParamEdit }), { tooltip: 'half-width X' }),
                sdfRy:        rowSdfSize.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfRy', onChange: onSplaneParamEdit }), { tooltip: 'half-height Y' }),
                rowSdfRadius,
                sdfRadius:    rowSdfRadius.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfRadius', onChange: onSplaneParamEdit }), { tooltip: 'polygon circumradius' }),
                rowSdfRound,
                sdfRound:     rowSdfRound.contain(ParamFloat({ obj: mSplaneCfg, key: 'sdfRound', min: 0, max: 1, step: 0.01, onChange: notify }), { tooltip: 'corner rounding fraction' }),
                rowSdfSides,
                sdfSides:     rowSdfSides.contain(ParamInt({ obj: mSplaneCfg, key: 'sdfSides', min: 3, max: 16, step: 1, onChange: notify }), { tooltip: 'number of sides' }),
                rowDocOpts,
                fillClosed:   rowDocOpts.contain(ParamBool({ obj: mSplaneCfg, key: 'fillClosed', onChange: notify }), { label: 'fill closed' }),
                fitToSpace:   rowDocOpts.contain(ParamBool({ obj: mSplaneCfg, key: 'fitToSpace', onChange: notify }), { label: 'fit space' }),
                rowSdfNorm,
                sdfNormalize: rowSdfNorm.contain(ParamBool({ obj: mSplaneCfg, key: 'sdfNormalize', onChange: notify }), { label: 'normalize per shape' }),
                rowSdfRes,
                sdfSize:      rowSdfRes.contain(ParamChoice({ obj: mSplaneCfg, key: 'sdfSize', choice: SDF_SIZES, onChange: notify }), { tooltip: 'SDF grid size' }),

                fit: mFitParam,
            },
        });

        // Preserve saved `custom` flag when restoring a document via setParamValues()
        const origSetValue = grp.setValue;
        grp.setValue = (value, initialize = false) => {
            mRestoring++;
            try {
                origSetValue(value, initialize);
            } finally {
                mRestoring--;
            }
            updateSplaneRowVisibility();
        };
        const origInit = grp.init;
        grp.init = (...args) => {
            mRestoring++;
            try {
                origInit(...args);
            } finally {
                mRestoring--;
            }
            updateSplaneRowVisibility();
        };

        return grp;
    }

    function getParams() {
        if (!mParams) {
            const splaneParam = ParamChoice({ obj: mConfig, key: 'splane', name: 'splane', choice: splaneChoices, onChange: onSplaneKindChanged,
                                              tooltip: 'splane (line, circle, geodesic), analytical SDF (box, ellipse, polygon, domain), or shape SDF (self, doc shape)' });
            const origSplaneInit = splaneParam.init;
            splaneParam.init = () => {
                origSplaneInit();
                updateSplaneRowVisibility();
            };
            mParams = {
                mode:       ParamChoice({ obj: mConfig, key: 'mode',       name: 'mode',        choice: modeChoices, onChange: notify,
                                          tooltip: 'curtain: split placement 1/2 in world; domain/shape: Solution 1 splane mix; clip: 2-layer curtain split' }),
                placement2: ParamInt({    obj: mConfig, key: 'placement2', name: 'placement 2', min: 0, max: MAX_COLORS_COUNT - 1, step: 1, onChange: notify,
                                          tooltip: 'target placement mixed inside the splane (for curtain, domain, and shape modes)' }),
                splane:     splaneParam,
                progress:   ParamFloat({  obj: mConfig, key: 'progress',   name: 'progress',    min: 0, max: 1, step: 0.001, onChange: notify,
                                          tooltip: 'normalized sweep position (0 = initial splane, 1 = final splane)' }),
                angle:      ParamFloat({  obj: mConfig, key: 'angle',      name: 'angle°',      min: -180, max: 180, step: 1, tooltip: 'Transition sweep angle', onChange: notify }),
                blur:       ParamFloat({  obj: mConfig, key: 'blur',       name: 'softness',    min: 0, max: 0.5, step: 0.002, tooltip: 'Transition edge softness', onChange: notify }),
                invert:     ParamBool({   obj: mConfig, key: 'invert',     name: 'invert',      onChange: notify,
                                          tooltip: 'swap inside and outside (use opposite invert on two layers for 2-layer curtain split)' }),
                showLine:   ParamBool({   obj: mConfig, key: 'showLine',   name: 'divider',     onChange: notify,
                                          tooltip: 'draw a subtle hairline along the splane boundary' }),
                splaneParams: makeSplaneParamsGroup(),
            };
        }
        return mParams;
    }

    function setOnChange(fn) {
        mOnChange = fn;
    }

    function setMaxPlacement(maxVal) {
        const m = Math.max(0, Math.min(MAX_COLORS_COUNT - 1, maxVal | 0));
        if (mParams && mParams.placement2) {
            mParams.placement2.setMax(m);
        }
        if (mConfig.placement2 > m) {
            mConfig.placement2 = m;
        }
    }

    function ensureGroupCache(group) {
        if (mGroupCache.group === group && mGroupCache.bounds) return mGroupCache;
        const geom = group ? getGroupGeometry(group) : { kind: 'euclidean' };
        const bounds = group ? getDomainBounds(group) : { box: [-0.5, -0.5, 0.5, 0.5], incenter: [0, 0], radius: 0.75, inradius: 0.25 };
        mGroupCache = { group, geom, bounds };
        return mGroupCache;
    }

    /**
     * Compute the shader uniforms for placementTransition.glsl.mjs.
     *
     * @param {object} par            render() argument ({ group, navigatorUni })
     * @param {object} [opts]
     * @param {number} [opts.shapeHalf=0.5]  half-width of shape-local coords (0.5 for colorImageArray, 1.0 for colorImageSprites)
     * @param {number} [opts.permSize=0]     active permutation size for clamping placement2
     */
    function getUniforms(par, opts = {}) {
        // Track latest viewport, shape box, and group bounds even when inactive so "fit to bounds" is always accurate
        if (par?.group) ensureGroupCache(par.group);
        if (opts.shapeHalf !== undefined) mLastShapeHalf = opts.shapeHalf;
        if (opts.shapeMarginFrac !== undefined) mLastShapeMarginFrac = opts.shapeMarginFrac;
        const shapeMarginFrac = opts.shapeMarginFrac ?? 0;
        const nav = par?.navigatorUni || {};
        const cx = Array.isArray(nav.u_center) ? nav.u_center[0] : 0;
        const cy = Array.isArray(nav.u_center) ? nav.u_center[1] : 0;
        const scX = typeof nav.u_scale === 'number' && nav.u_scale > 0 ? nav.u_scale : 1.5;
        const aspect = typeof nav.u_aspect === 'number' && nav.u_aspect > 0 ? nav.u_aspect : 1.0;
        const scY = scX * aspect;
        const worldBounds = {
            box: [cx - scX, cy - scY, cx + scX, cy + scY],
            incenter: [cx, cy],
            radius: Math.hypot(scX, scY),
        };
        mLastWorldBounds = worldBounds;

        const dummySdfTex = ensureDummySdfTex(opts.gl);
        const mode = mConfig.mode;
        if (!mode || mode === 'none') {
            return dummySdfTex ? { ...INACTIVE_UNIFORMS, uTransSdfTex: dummySdfTex } : INACTIVE_UNIFORMS;
        }

        const t = Math.max(0, Math.min(1, mConfig.progress));
        const angleRad = mConfig.angle * TORADIANS;
        const splaneKind = mConfig.splane;
        const permSize = opts.permSize || 0;
        const p2 = permSize > 0 ? ((mConfig.placement2 % permSize) + permSize) % permSize : (mConfig.placement2 | 0);
        const { geom, bounds } = ensureGroupCache(par?.group || null);

        let sp;
        let activeSdfTex = dummySdfTex;
        let space = 0; // 0=screen-world vUv, 1=projected pp, 2=domain FD, 3=shape-local
        let blurScaled = mConfig.blur;
        const isAnalyticalSdf = ANALYTICAL_SDFS.has(splaneKind);
        const useCustomSplane = mSplaneCfg.custom && (splaneKind === 'line' || splaneKind === 'circle');

        if (splaneKind === 'self') {
            space = 3;
            if (mode === 'clip' || !opts.hasSpriteSdf) {
                sp = { type: TRANS_FIELD_IDENTITY, data: [0, 0, 0, 0], fieldB: [0, 0, 0, 0] };
            } else if (t <= 1e-5) {
                sp = { type: TRANS_FIELD_IDENTITY, data: [0, 0, 0, 0], fieldB: [0, 0, 0, 0] };
            } else if (t >= 0.9995) {
                sp = { type: TRANS_FIELD_PLANE, data: [1, 0, 0, 1e4], fieldB: [0, 0, 0, 0] };
            } else {
                const norm = mSplaneCfg.sdfNormalize !== false;
                const globalMin = Math.min(opts.spriteSdfGlobalMin ?? -0.1, -1e-4);
                const endPad = Math.max(mConfig.blur * Math.abs(globalMin), 1e-3);
                const globalThr = (1 - t) * globalMin + t * endPad;
                blurScaled = norm ? (mConfig.blur * 0.5) : (mConfig.blur * Math.abs(globalMin));
                sp = {
                    type: TRANS_FIELD_SPRITE_SELF,
                    data: [0, 0, 0, 0],
                    fieldB: [norm ? 1 : 0, t, globalThr, 0],
                };
            }
        } else if (splaneKind === 'doc shape') {
            let spaceBounds;
            if (mode === 'domain') {
                space = 2;
                spaceBounds = bounds;
                blurScaled = mConfig.blur * Math.max(bounds.inradius || bounds.radius, 0.1);
            } else if (mode === 'shape') {
                const h = opts.shapeHalf ?? 0.5;
                space = 3;
                spaceBounds = { box: [-h, -h, h, h], incenter: [0, 0], radius: h * 1.42 };
                blurScaled = mConfig.blur * h;
            } else {
                space = 0;
                spaceBounds = worldBounds;
                blurScaled = mConfig.blur * Math.max(scX, scY);
            }
            const shapeId = mSplaneCfg.docShape && mSplaneCfg.docShape !== NO_DOC_SHAPE ? mSplaneCfg.docShape : '';
            const sdfSize = parseInt(mSplaneCfg.sdfSize, 10) || 256;
            const sdfEntry = (shapeId && par?.patternData?.getShapeSdf)
                ? par.patternData.getShapeSdf(shapeId, { size: sdfSize, fillClosed: mSplaneCfg.fillClosed !== false })
                : null;
            sp = evaluateDocSdf(t, sdfEntry, {
                range: mSplaneCfg.sdfRange,
                angleRad,
                spaceBounds,
                mode,
                fitToSpace: !!mSplaneCfg.fitToSpace,
                shapeMarginFrac,
            });
            if (sdfEntry?.texture) activeSdfTex = sdfEntry.texture;
        } else if (isAnalyticalSdf) {
            const isDomainMode = mode === 'domain' || (mode === 'shape' && splaneKind === 'domain');
            let spaceBounds;
            if (isDomainMode) {
                space = 2;
                spaceBounds = bounds;
                blurScaled = mConfig.blur * Math.max(bounds.inradius || bounds.radius, 0.1);
            } else if (mode === 'shape') {
                const h = opts.shapeHalf ?? 0.5;
                space = 3;
                spaceBounds = { box: [-h, -h, h, h], incenter: [0, 0], radius: h * 1.42 };
                blurScaled = mConfig.blur * h;
            } else {
                space = (splaneKind === 'domain') ? 1 : 0;
                spaceBounds = worldBounds;
                blurScaled = mConfig.blur * Math.max(scX, scY);
            }
            const auto = autoFitAnalyticalShape(spaceBounds, isDomainMode ? 'domain' : mode, { shapeMarginFrac });
            const useCustomGeom = mSplaneCfg.custom && splaneKind !== 'domain';
            sp = evaluateAnalyticalSdf(t, splaneKind, {
                center:       useCustomGeom ? [mSplaneCfg.sdfCx, mSplaneCfg.sdfCy] : [auto.cx, auto.cy],
                rx:           useCustomGeom ? mSplaneCfg.sdfRx     : auto.rx,
                ry:           useCustomGeom ? mSplaneCfg.sdfRy     : auto.ry,
                radius:       useCustomGeom ? mSplaneCfg.sdfRadius : auto.radius,
                round:        mSplaneCfg.sdfRound,
                sides:        mSplaneCfg.sdfSides,
                angleRad,
                range:        mSplaneCfg.sdfRange,
                spaceBounds,
                domainBounds: bounds,
                group:        par?.group || null,
                geom,
                isDomainMode,
            });
        } else if (mode === 'clip' || mode === 'curtain') {
            if (splaneKind === 'geodesic' && geom.kind === 'hyperbolic') {
                sp = hyperbolicGeodesicSplane(t, geom, angleRad);
                space = 1;
                blurScaled = mConfig.blur * geom.r;
            } else if (useCustomSplane) {
                sp = evaluateCustomSplane(t, splaneKind, mSplaneCfg);
                space = 0;
                blurScaled = mConfig.blur * Math.max(scX, scY);
            } else {
                sp = evaluateSweepSplane(t, {
                    splaneKind: splaneKind === 'circle' ? 'circle' : 'line',
                    angleRad,
                    bounds: worldBounds,
                    margin: Math.max(scX, scY) * 0.03,
                });
                space = 0;
                blurScaled = mConfig.blur * Math.max(scX, scY);
            }
        } else if (mode === 'domain') {
            sp = useCustomSplane
                ? evaluateCustomSplane(t, splaneKind, mSplaneCfg)
                : evaluateSweepSplane(t, {
                    splaneKind: splaneKind === 'circle' ? 'circle' : 'line',
                    angleRad,
                    bounds,
                    margin: Math.max(0.005, bounds.inradius * 0.08),
                });
            space = 2;
            blurScaled = mConfig.blur * Math.max(bounds.radius, 0.1);
        } else {
            // 'shape' — normalized motif / sprite box [-shapeHalf, shapeHalf]^2
            const h = opts.shapeHalf ?? 0.5;
            const shapeBounds = { box: [-h, -h, h, h], incenter: [0, 0], radius: h * 1.42 };
            sp = useCustomSplane
                ? evaluateCustomSplane(t, splaneKind, mSplaneCfg)
                : evaluateSweepSplane(t, {
                    splaneKind: splaneKind === 'circle' ? 'circle' : 'line',
                    angleRad,
                    bounds: shapeBounds,
                    margin: h * 0.05,
                });
            space = 3;
            blurScaled = mConfig.blur * h;
        }

        mSplaneVec[0] = sp.data[0];
        mSplaneVec[1] = sp.data[1];
        mSplaneVec[2] = sp.data[2];
        mSplaneVec[3] = sp.data[3];
        if (sp.fieldB) {
            mFieldBVec[0] = sp.fieldB[0];
            mFieldBVec[1] = sp.fieldB[1];
            mFieldBVec[2] = sp.fieldB[2];
            mFieldBVec[3] = sp.fieldB[3];
        } else {
            mFieldBVec[0] = 0;
            mFieldBVec[1] = 0;
            mFieldBVec[2] = 0;
            mFieldBVec[3] = 0;
        }

        const texUni = activeSdfTex ? { uTransSdfTex: activeSdfTex } : {};

        if (mode === 'clip') {
            return {
                uClipEnabled:    true,
                uClipSpace:      space,
                uClipSplaneType: sp.type,
                uClipSplaneData: mSplaneVec,
                uClipFieldB:     mFieldBVec,
                uClipBlur:       blurScaled,
                uClipInvert:     !!mConfig.invert,
                uMixEnabled:     false,
                uMixPlacement2:  p2,
                uMixSpace:       0,
                uMixSplaneType:  SPLANE_IDENTITY,
                uMixSplaneData:  ZERO_SPLANE,
                uMixFieldB:      ZERO_SPLANE,
                uMixBlur:        0,
                uMixInvert:      false,
                uMixShowLine:    !!mConfig.showLine,
                uMixLineColor:   DEFAULT_LINE_COLOR,
                ...texUni,
            };
        }

        return {
            uClipEnabled:    false,
            uClipSpace:      0,
            uClipSplaneType: SPLANE_IDENTITY,
            uClipSplaneData: ZERO_SPLANE,
            uClipFieldB:     ZERO_SPLANE,
            uClipBlur:       0,
            uClipInvert:     false,
            uMixEnabled:     true,
            uMixPlacement2:  p2,
            uMixSpace:       space,
            uMixSplaneType:  sp.type,
            uMixSplaneData:  mSplaneVec,
            uMixFieldB:      mFieldBVec,
            uMixBlur:        blurScaled,
            uMixInvert:      !!mConfig.invert,
            uMixShowLine:    !!mConfig.showLine,
            uMixLineColor:   DEFAULT_LINE_COLOR,
            ...texUni,
        };
    }

    function setComponents(comp) {
        mComponents = comp || null;
        refreshDocShapeChoices();
    }

    function onComponentsChanged() {
        refreshDocShapeChoices();
    }

    function onComponentRenamed(from, to) {
        if (mSplaneCfg.docShape === from) {
            mSplaneCfg.docShape = to;
            refreshDocShapeChoices();
            mDocShapeParam?.updateDisplay?.();
        } else {
            refreshDocShapeChoices();
        }
    }

    return {
        getParams,
        setOnChange,
        setMaxPlacement,
        setComponents,
        onComponentsChanged,
        onComponentRenamed,
        getUniforms,
        fitToBounds,
        usesSpriteSelfSdf: () => mConfig.mode !== 'none' && mConfig.mode !== 'clip' && mConfig.splane === 'self',
        usesShapeShader:   () => {
            const mode = mConfig.mode;
            if (!mode || mode === 'none' || mode === 'clip') return false;
            if (mConfig.splane === 'self') return true;
            if (mode === 'shape') return mConfig.splane !== 'domain';
            if (allowShape && mode === 'domain') return mConfig.splane !== 'domain';
            return false;
        },
        getSdfResolution:  () => parseInt(mSplaneCfg.sdfSize, 10) || 256,
        getPlacement2:     () => mConfig.placement2,
        getMode:           () => mConfig.mode,
    };
}
