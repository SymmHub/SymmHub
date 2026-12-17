/**
 * FluidEmitterWorker.js
 *
 * Optional ProcessingWorker: continuously injects symmetric velocity jets
 * and/or colorful dye splats during simulation so flows stay lively without
 * manual dragging (great for animated showcases & video recording).
 *
 * Modes:
 *   'orbiting jets'   — N jets orbiting a ring with tangential+radial velocity
 *   'oscillating jet' — sweeping nozzle oscillating back and forth
 *   'periodic splats' — fires a fresh seeded splat every N pipeline passes
 *
 * Uses deterministic internal phase/step counters reset on initialize() so
 * Single Step and Video Recording remain reproducible.
 */

import {
    ParamBool,
    ParamChoice,
    ParamColor,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
    HSVtoRGB,
    hexToColor,
    initFragments,
    NS_programs,
    nsFragments,
    SPLAT_SHAPES,
} from './modules.js';

const MYNAME = 'FluidEmitterWorker';

const MODE_ORBITING_JETS   = 'orbiting jets';
const MODE_OSCILLATING_JET = 'oscillating jet';
const MODE_PERIODIC_SPLATS = 'periodic splats';

export const FLUID_EMITTER_MODES = [
    MODE_ORBITING_JETS,
    MODE_OSCILLATING_JET,
    MODE_PERIODIC_SPLATS,
];

function hash01(n) {
    let x = (n | 0) ^ 0x9E3779B9;
    x = Math.imul(x ^ (x >>> 16), 0x85EBCA6B);
    x = Math.imul(x ^ (x >>> 13), 0xC2B2AE35);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function FluidEmitterWorker(options = {}) {

    let mGLCtx      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    let mPhase      = 0;
    let mStep       = 0;
    const mIdRef    = { id: options.id ?? 'Fluid emitter' };

    const mConfig = {
        enabled:     options.enabled     ?? false,
        mode:        options.mode        ?? MODE_ORBITING_JETS,
        jetCount:    options.jetCount    ?? 2,
        orbitRadius: options.orbitRadius ?? 0.28,
        orbitSpeed:  options.orbitSpeed  ?? 0.8,
        radius:      options.radius      ?? 0.05,
        force:       options.force       ?? 2.0,
        alpha:       options.alpha       ?? 0.65,
        shape:       options.shape       ?? 'gauss',
        colorful:    options.colorful    ?? true,
        color:       options.color       ?? '#ff3366',
        periodSteps: options.periodSteps ?? 20,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function resolveColor(hueOffset = 0) {
        const a = Math.max(0, Math.min(1, mConfig.alpha));
        if (mConfig.colorful) {
            const h = (((mPhase * 0.12 + hueOffset) % 1) + 1) % 1;
            const rgb = HSVtoRGB(h, 0.9, 0.96);
            return [rgb.r * a, rgb.g * a, rgb.b * a, a];
        }
        const rgb = hexToColor(mConfig.color || '#ff3366');
        return [rgb.r * a, rgb.g * a, rgb.b * a, a];
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        mGLCtx = glCtx;
        initFragments(nsFragments);
    }

    function initialize() {
        mPhase = 0;
        mStep  = 0;
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [
            { builder: NS_programs, name: 'nsSplat', label: 'Fluid Emitter Splat', weight: 1, expectedMs: 60 },
        ];
    }

    // ── processing ────────────────────────────────────────────────────────────

    function process(buffer, time, simCtx) {
        if (!mConfig.enabled || !mGLCtx || !simCtx || typeof simCtx.splat !== 'function') return;

        const c = mConfig;
        const layerCount = (typeof simCtx.getDyeLayerCount === 'function') ? Math.max(1, simCtx.getDyeLayerCount()) : 1;
        mStep++;
        mPhase += 0.016 * c.orbitSpeed;

        if (c.mode === MODE_ORBITING_JETS) {
            const count = Math.max(1, Math.round(c.jetCount));
            for (let i = 0; i < count; i++) {
                const ang = mPhase + (i * 2 * Math.PI) / count;
                const px = Math.cos(ang) * c.orbitRadius;
                const py = Math.sin(ang) * c.orbitRadius;
                // Tangential + slight inward swirl
                const tx = -Math.sin(ang);
                const ty =  Math.cos(ang);
                const vx = (tx * 0.88 - Math.cos(ang) * 0.35) * c.force;
                const vy = (ty * 0.88 - Math.sin(ang) * 0.35) * c.force;
                simCtx.splat({
                    pointA:         [px, py],
                    vx,
                    vy,
                    color:          resolveColor(i / count),
                    alpha:          c.alpha,
                    radius:         c.radius,
                    shape:          c.shape,
                    mode:           'both',
                    symmetry:       true,
                    applySym:       false,
                    layerIndex:     i % layerCount,
                    orbitTileClass: i % layerCount,
                });
            }
            return;
        }

        if (c.mode === MODE_OSCILLATING_JET) {
            const px = Math.sin(mPhase) * c.orbitRadius;
            const py = Math.sin(mPhase * 2.0) * (c.orbitRadius * 0.45);
            const aim = mPhase * 1.5;
            const vx = Math.cos(aim) * c.force;
            const vy = Math.sin(aim) * c.force;
            const oscLayer = Math.floor((mStep - 1) / 45) % layerCount;
            simCtx.splat({
                pointA:         [px, py],
                vx,
                vy,
                color:          resolveColor(0),
                alpha:          c.alpha,
                radius:         c.radius,
                shape:          c.shape,
                mode:           'both',
                symmetry:       true,
                applySym:       false,
                layerIndex:     oscLayer,
                orbitTileClass: oscLayer,
            });
            return;
        }

        if (c.mode === MODE_PERIODIC_SPLATS) {
            const period = Math.max(1, Math.round(c.periodSteps));
            if ((mStep - 1) % period !== 0) return;
            const idx = Math.floor((mStep - 1) / period) + 1;
            const r = (0.1 + 0.55 * hash01(idx * 17 + 1)) * Math.max(0.2, c.orbitRadius * 2.5);
            const ang = hash01(idx * 31 + 3) * 2 * Math.PI;
            const dir = hash01(idx * 53 + 7) * 2 * Math.PI;
            const perLayer = (idx - 1) % layerCount;
            simCtx.splat({
                pointA:         [Math.cos(ang) * r, Math.sin(ang) * r],
                vx:             Math.cos(dir) * c.force,
                vy:             Math.sin(dir) * c.force,
                color:          resolveColor(hash01(idx * 71 + 11)),
                alpha:          c.alpha,
                radius:         c.radius,
                shape:          c.shape,
                mode:           'both',
                symmetry:       true,
                applySym:       false,
                layerIndex:     perLayer,
                orbitTileClass: perLayer,
            });
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:          ParamString({ obj: mIdRef, key: 'id',          name: 'id',           tooltip: 'Worker identifier name',       onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: c,      key: 'enabled',     name: 'enabled',      tooltip: 'Toggle continuous emitter',    onChange: oc }),
            mode:        ParamChoice({ obj: c,      key: 'mode',        choice: FLUID_EMITTER_MODES, name: 'mode', tooltip: 'Jet emitter motion pattern', onChange: oc }),
            jetCount:    ParamInt({    obj: c,      key: 'jetCount',    min: 1,    max: 6,    step: 1,     name: 'jet count',    tooltip: 'Number of orbiting jets',      onChange: oc }),
            orbitRadius: ParamFloat({  obj: c,      key: 'orbitRadius', min: 0.0,  max: 0.9,  step: 0.01,  name: 'orbit radius', tooltip: 'Emitter orbit radial distance', onChange: oc }),
            orbitSpeed:  ParamFloat({  obj: c,      key: 'orbitSpeed',  min: -5.0, max: 5.0,  step: 0.05,  name: 'orbit speed',  tooltip: 'Emitter angular motion speed', onChange: oc }),
            radius:      ParamFloat({  obj: c,      key: 'radius',      min: 0.01, max: 0.35, step: 0.005, name: 'splat radius', tooltip: 'Emitted splat world radius',   onChange: oc }),
            force:       ParamFloat({  obj: c,      key: 'force',       min: 0.0,  max: 15.0, step: 0.1,   name: 'force',        tooltip: 'Emitted velocity jet force',   onChange: oc }),
            alpha:       ParamFloat({  obj: c,      key: 'alpha',       min: 0.0,  max: 1.0,  step: 0.01,  name: 'dye alpha',    tooltip: 'Emitted dye opacity level',    onChange: oc }),
            shape:       ParamChoice({ obj: c,      key: 'shape',       choice: SPLAT_SHAPES, name: 'shape', tooltip: 'Emitted splat radial profile', onChange: oc }),
            colorful:    ParamBool({   obj: c,      key: 'colorful',    name: 'rainbow',      tooltip: 'Cycle rainbow emitter hues',   onChange: oc }),
            color:       ParamColor({  obj: c,      key: 'color',       name: 'color',        tooltip: 'Fixed emitter dye color',      onChange: oc }),
            periodSteps: ParamInt({    obj: c,      key: 'periodSteps', min: 1,    max: 200,  step: 1,     name: 'period steps', tooltip: 'Passes between periodic splats', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const styleFolder = ParamUiFolder({ name: 'color & shape', open: false });
        return {
            mode:         p.mode,
            jetCount:     p.jetCount,
            orbitRadius:  p.orbitRadius,
            orbitSpeed:   p.orbitSpeed,
            force:        p.force,
            radius:       p.radius,
            periodSteps:  p.periodSteps,
            _styleFolder: styleFolder,
            alpha:        styleFolder.contain(p.alpha),
            shape:        styleFolder.contain(p.shape),
            colorful:     styleFolder.contain(p.colorful),
            color:        styleFolder.contain(p.color),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        initialize,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'Fluid emitter',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        getPhase:      () => mPhase,
        getStep:       () => mStep,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // FluidEmitterWorker

export { FluidEmitterWorker };
