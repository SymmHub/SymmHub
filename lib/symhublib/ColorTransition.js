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
    getGroupGeometry,
    getDomainBounds,
    evaluateSweepSplane,
} from './modules.js';

//
//  ColorTransition — shared animatable transition sub-object for color layers
//  (VisualizationColorSym and VisualizationColorTiles).
//
//  Provides two geometric transition families driven by one animated iSPlane:
//    - World Curtain Split ('curtain' within one layer, or 'clip' across two layers)
//    - Solution 1 Placement SPlane Mix ('domain' inside D_0, or 'shape' inside each
//      motif/sprite box), splitting points between the layer's primary placement
//      (outside) and placement2 (inside).
//
//  The 'splane params' subfolder holds explicit endpoints for the animated splane:
//    - line:   initial point on line, final point on line, line normal
//    - circle: initial center, final center, initial radius, final radius
//  Editing any splane param automatically switches to custom splane evaluation;
//  "fit to bounds" initializes them from the current viewport / domain / shape.
//

const SPLANE_IDENTITY = 0;
const TORADIANS = Math.PI / 180;

const MODES_FULL  = ['none', 'curtain', 'domain', 'shape', 'clip'];
const MODES_TILES = ['none', 'curtain', 'domain', 'clip'];
const SPLANES     = ['line', 'circle', 'geodesic'];

const ZERO_SPLANE = new Float32Array([0, 0, 0, 0]);
const DEFAULT_LINE_COLOR = new Float32Array([0.98 * 0.85, 0.84 * 0.85, 0.48 * 0.85, 0.85]);

const INACTIVE_UNIFORMS = {
    uClipEnabled:    false,
    uClipSpace:      0,
    uClipSplaneType: SPLANE_IDENTITY,
    uClipSplaneData: ZERO_SPLANE,
    uClipBlur:       0,
    uClipInvert:     false,
    uMixEnabled:     false,
    uMixPlacement2:  0,
    uMixSpace:       0,
    uMixSplaneType:  SPLANE_IDENTITY,
    uMixSplaneData:  ZERO_SPLANE,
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

/**
 * @param {object} [options]
 * @param {boolean} [options.allowShape=true]  include 'shape' mode (Color Images / Sprites)
 * @param {() => void} [options.onChange]
 */
export function ColorTransition(options = {}) {
    const allowShape = options.allowShape !== false;
    const modeChoices = allowShape ? MODES_FULL : MODES_TILES;
    let mOnChange = options.onChange || null;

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

    // Explicit splane parameters (stored under the 'splane params' subfolder)
    const mSplaneCfg = {
        custom:    false,
        // Line: initial point, final point, normal vector
        lineP0X:   -1,
        lineP0Y:    0,
        lineP1X:    1,
        lineP1Y:    0,
        lineNx:     1,
        lineNy:     0,
        // Circle: initial center, final center, initial radius, final radius
        circleC0X:  0,
        circleC0Y:  0,
        circleC1X:  0,
        circleC1Y:  0,
        circleR0:   0,
        circleR1:   1,
    };

    let mParams = null;
    let mLineRows = [];
    let mCircleRows = [];
    // Guard so bulk document restore (setValue) preserves saved `custom` flag
    let mRestoring = 0;

    // Cached per-group geometry & fundamental domain bounds, plus latest render context for "fit to bounds"
    let mGroupCache = { group: null, geom: null, bounds: null };
    let mLastWorldBounds = { box: [-1.5, -1.5, 1.5, 1.5], incenter: [0, 0], radius: 2.12 };
    let mLastShapeHalf = 0.5;
    const mSplaneVec = new Float32Array(4);

    function notify(p) {
        if (mOnChange) mOnChange(p);
    }

    function updateSplaneRowVisibility() {
        const isLine   = mConfig.splane === 'line';
        const isCircle = mConfig.splane === 'circle';
        for (const row of mLineRows)   row.setVisible(isLine);
        for (const row of mCircleRows) row.setVisible(isCircle);
    }

    function onSplaneKindChanged(p) {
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
            mSplaneCfg.custom    = true;
        } finally {
            mRestoring--;
        }
        mParams?.splaneParams?.updateDisplay?.();
        notify(null);
    }

    function makeSplaneParamsGroup() {
        const isLine   = mConfig.splane === 'line';
        const isCircle = mConfig.splane === 'circle';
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

        mLineRows   = [rowLineP0, rowLineP1, rowLineN];
        mCircleRows = [rowCirC0, rowCirC1, rowCirR0, rowCirR1];

        const grp = ParamGroup({
            name: 'splane params',
            params: {
                custom: ParamBool({ obj: mSplaneCfg, key: 'custom', name: 'use custom', onChange: notify,
                                    tooltip: 'Use the explicit splane parameters below instead of auto-fitting bounds' }),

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

                fit: ParamFunc({ name: 'fit to bounds', func: () => fitToBounds(),
                                 tooltip: 'Fill line/circle endpoints from the current viewport, domain, or shape bounds' }),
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
            const splaneParam = ParamChoice({ obj: mConfig, key: 'splane', name: 'splane', choice: SPLANES, onChange: onSplaneKindChanged,
                                              tooltip: 'line (plane), expanding circle (sphere), or Poincare hyperbolic geodesic' });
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
                angle:      ParamFloat({  obj: mConfig, key: 'angle',      name: 'angle°',      min: -180, max: 180, step: 1, onChange: notify }),
                blur:       ParamFloat({  obj: mConfig, key: 'blur',       name: 'softness',    min: 0, max: 0.5, step: 0.002, onChange: notify }),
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

        const mode = mConfig.mode;
        if (!mode || mode === 'none') {
            return INACTIVE_UNIFORMS;
        }

        const t = Math.max(0, Math.min(1, mConfig.progress));
        const angleRad = mConfig.angle * TORADIANS;
        const splaneKind = mConfig.splane;
        const permSize = opts.permSize || 0;
        const p2 = permSize > 0 ? ((mConfig.placement2 % permSize) + permSize) % permSize : (mConfig.placement2 | 0);
        const { geom, bounds } = ensureGroupCache(par?.group || null);

        let sp;
        let space = 0; // 0=screen-world vUv, 1=projected pp, 2=domain FD, 3=shape-local
        let blurScaled = mConfig.blur;
        const useCustom = mSplaneCfg.custom && (splaneKind === 'line' || splaneKind === 'circle');

        if (mode === 'clip' || mode === 'curtain') {
            if (splaneKind === 'geodesic' && geom.kind === 'hyperbolic') {
                sp = hyperbolicGeodesicSplane(t, geom, angleRad);
                space = 1;
                blurScaled = mConfig.blur * geom.r;
            } else if (useCustom) {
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
            sp = useCustom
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
            sp = useCustom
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

        if (mode === 'clip') {
            return {
                uClipEnabled:    true,
                uClipSpace:      space,
                uClipSplaneType: sp.type,
                uClipSplaneData: mSplaneVec,
                uClipBlur:       blurScaled,
                uClipInvert:     !!mConfig.invert,
                uMixEnabled:     false,
                uMixPlacement2:  p2,
                uMixSpace:       0,
                uMixSplaneType:  SPLANE_IDENTITY,
                uMixSplaneData:  ZERO_SPLANE,
                uMixBlur:        0,
                uMixInvert:      false,
                uMixShowLine:    !!mConfig.showLine,
                uMixLineColor:   DEFAULT_LINE_COLOR,
            };
        }

        return {
            uClipEnabled:    false,
            uClipSpace:      0,
            uClipSplaneType: SPLANE_IDENTITY,
            uClipSplaneData: ZERO_SPLANE,
            uClipBlur:       0,
            uClipInvert:     false,
            uMixEnabled:     true,
            uMixPlacement2:  p2,
            uMixSpace:       space,
            uMixSplaneType:  sp.type,
            uMixSplaneData:  mSplaneVec,
            uMixBlur:        blurScaled,
            uMixInvert:      !!mConfig.invert,
            uMixShowLine:    !!mConfig.showLine,
            uMixLineColor:   DEFAULT_LINE_COLOR,
        };
    }

    return {
        getParams,
        setOnChange,
        setMaxPlacement,
        getUniforms,
        fitToBounds,
        getPlacement2: () => mConfig.placement2,
        getMode:       () => mConfig.mode,
    };
}
