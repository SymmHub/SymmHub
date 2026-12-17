/**
 * FluidEmitterWorker.js
 *
 * Optional ProcessingWorker: continuously injects variable dye and/or velocity
 * sources during Navier-Stokes simulation. Multiple FluidEmitterWorker instances
 * can be stacked in the pipeline for independent nozzles, stirrers, and field sources.
 *
 * Modes:
 *   'orbiting jets'    — 1..6 jets orbiting (originX, originY) with tangential+inward thrust
 *   'oscillating jet'  — Lissajous sweeping nozzle centered at (originX, originY)
 *   'periodic splats'  — seeded bursts fired every N pipeline passes
 *   'custom nozzle'    — positioned & aimed nozzle(s) with optional sweep and draggable canvas handle
 *   'wandering plumes' — organic tangent-steered meandering plumes
 *   'noise field'      — continuous GPU drifting curl-noise velocity & simplex dye clouds
 *
 * Modulation & per-source controls:
 *   - Pulse envelopes: 'steady' | 'sine' | 'square' | 'burst' targeting both/dye/velocity/radius
 *   - Emit target: 'both' | 'dye' | 'velocity' (pure stirrers or passive dye injectors)
 *   - Color symmetry: 'cycle' across all classes or lock to a specific class 1..8, plus Carve toggle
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
    ParamUiRow,
    HSVtoRGB,
    hexToColor,
    initFragments,
    NS_programs,
    nsFragments,
    SPLAT_SHAPES,
} from './modules.js';

const MYNAME = 'FluidEmitterWorker';

const MODE_ORBITING_JETS    = 'orbiting jets';
const MODE_OSCILLATING_JET  = 'oscillating jet';
const MODE_PERIODIC_SPLATS  = 'periodic splats';
const MODE_CUSTOM_NOZZLE    = 'custom nozzle';
const MODE_WANDERING_PLUMES = 'wandering plumes';
const MODE_NOISE_FIELD      = 'noise field';

export const FLUID_EMITTER_MODES = [
    MODE_ORBITING_JETS,
    MODE_OSCILLATING_JET,
    MODE_PERIODIC_SPLATS,
    MODE_CUSTOM_NOZZLE,
    MODE_WANDERING_PLUMES,
    MODE_NOISE_FIELD,
];

export const FLUID_EMIT_TARGETS  = ['both', 'dye', 'velocity'];
export const FLUID_PULSE_MODES   = ['steady', 'sine', 'square', 'burst'];
export const FLUID_PULSE_TARGETS = ['both', 'dye', 'velocity', 'radius'];
export const FLUID_COLOR_CLASSES = ['cycle', '1', '2', '3', '4', '5', '6', '7', '8'];

function hash01(n) {
    let x = (n | 0) ^ 0x9E3779B9;
    x = Math.imul(x ^ (x >>> 16), 0x85EBCA6B);
    x = Math.imul(x ^ (x >>> 13), 0xC2B2AE35);
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

/**
 * Evaluate deterministic pulse modulation envelope in [1 - depth, 1].
 * Peaks at 1.0 on step 1 so Single Step always produces immediate output.
 */
export function evalPulseEnvelope(mode, step, period = 60, duty = 0.35, depth = 1.0) {
    const dep = Math.max(0, Math.min(1, Number.isFinite(depth) ? depth : 1.0));
    if (!mode || mode === 'steady' || dep <= 0) return 1.0;

    const p = Math.max(1, Math.round(Number(period) || 60));
    const idx = Math.max(0, (Math.round(step) - 1));
    const frac = (idx % p) / p;
    const d = Math.max(0.05, Math.min(0.95, Number(duty) || 0.35));

    let wave = 1.0;
    if (mode === 'sine') {
        wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * frac);
    } else if (mode === 'square') {
        wave = (frac < d) ? 1.0 : 0.0;
    } else if (mode === 'burst') {
        wave = (frac < d) ? (0.5 + 0.5 * Math.cos(Math.PI * frac / d)) : 0.0;
    }
    return (1.0 - dep) + dep * wave;
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function normalizeDeg(deg) {
    let a = ((Number(deg) || 0) + 180) % 360;
    if (a < 0) a += 360;
    return Math.round((a - 180) * 10) / 10;
}

function FluidEmitterWorker(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    let mPhase      = 0;
    let mStep       = 0;
    const mIdRef    = { id: options.id ?? 'Fluid emitter' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        mode:        options.mode        ?? MODE_ORBITING_JETS,
        emitMode:    options.emitMode    ?? 'both',
        jetCount:    options.jetCount    ?? 2,
        originX:     options.originX     ?? 0.0,
        originY:     options.originY     ?? 0.0,
        aimAngle:    options.aimAngle    ?? 0.0,
        aimSweep:    options.aimSweep    ?? 35.0,
        orbitRadius: options.orbitRadius ?? 0.28,
        orbitSpeed:  options.orbitSpeed  ?? 0.8,
        noiseScale:  options.noiseScale  ?? 3.0,
        radius:      options.radius      ?? 0.05,
        force:       options.force       ?? 2.0,
        alpha:       options.alpha       ?? 0.65,
        shape:       options.shape       ?? 'gauss',
        colorful:    options.colorful    ?? true,
        color:       options.color       ?? '#ff3366',
        colorClass:  options.colorClass  ?? 'cycle',
        exclusive:   options.exclusive   ?? false,
        periodSteps: options.periodSteps ?? 20,
        pulseMode:   options.pulseMode   ?? 'steady',
        pulsePeriod: options.pulsePeriod ?? 60,
        pulseDuty:   options.pulseDuty   ?? 0.35,
        pulseDepth:  options.pulseDepth  ?? 1.0,
        pulseTarget: options.pulseTarget ?? 'both',
        showHandles: options.showHandles ?? true,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function resolveColor(hueOffset = 0, alphaOverride = null) {
        const a = clamp(alphaOverride ?? mConfig.alpha, 0, 1);
        if (mConfig.colorful) {
            const h = (((mPhase * 0.12 + hueOffset) % 1) + 1) % 1;
            const rgb = HSVtoRGB(h, 0.9, 0.96);
            return [rgb.r * a, rgb.g * a, rgb.b * a, a];
        }
        const rgb = hexToColor(mConfig.color || '#ff3366');
        return [rgb.r * a, rgb.g * a, rgb.b * a, a];
    }

    function resolveTargetClass(fallbackIdx, layerCount) {
        const n = Math.max(1, layerCount | 0);
        if (!mConfig.colorClass || mConfig.colorClass === 'cycle') {
            return ((fallbackIdx % n) + n) % n;
        }
        const parsed = parseInt(mConfig.colorClass, 10);
        if (Number.isFinite(parsed) && parsed >= 1) {
            return (((parsed - 1) % n) + n) % n;
        }
        return ((fallbackIdx % n) + n) % n;
    }

    function fixedColorClassOrNeg1() {
        if (!mConfig.colorClass || mConfig.colorClass === 'cycle') return -1;
        const parsed = parseInt(mConfig.colorClass, 10);
        return (Number.isFinite(parsed) && parsed >= 1) ? (parsed - 1) : -1;
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx  = glCtx;
        mSimCtx = simCtx || null;
        initFragments(nsFragments);
    }

    function initialize() {
        mPhase = 0;
        mStep  = 0;
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const colorOn = !!(mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive());
        const velOn   = !!(mSimCtx && typeof mSimCtx.isVelLayersActive === 'function' && mSimCtx.isVelLayersActive());

        if (mConfig.mode === MODE_NOISE_FIELD) {
            const specs = [
                { builder: NS_programs, name: 'nsEmitNoise', label: 'Fluid Noise Emitter', weight: 1, expectedMs: 80 },
            ];
            if (colorOn) {
                specs.push({ builder: NS_programs, name: 'nsEmitNoiseLayers', label: 'Fluid Layer Noise Emitter', weight: 1, expectedMs: 80 });
            }
            if (velOn) {
                specs.push({ builder: NS_programs, name: 'nsEmitNoiseVelLayer', label: 'Fluid H-Vel Noise Emitter', weight: 1, expectedMs: 80 });
            }
            return specs;
        }

        const specs = [
            { builder: NS_programs, name: 'nsSplat', label: 'Fluid Emitter Splat', weight: 1, expectedMs: 60 },
        ];
        if (colorOn) {
            specs.push({ builder: NS_programs, name: 'nsSplatLayer', label: 'Fluid Emitter Layer Splat', weight: 1, expectedMs: 60 });
        }
        if (velOn) {
            specs.push({ builder: NS_programs, name: 'nsSplatVelLayer', label: 'Fluid Emitter Vel Layer Splat', weight: 1, expectedMs: 60 });
        }
        return specs;
    }

    // ── interactive nozzle handle hooks (consumed by FluidSplatTool) ──────────

    function getHandleInfo() {
        const mode = mConfig.mode;
        return {
            id:          mIdRef.id,
            enabled:     !!mConfig.enabled,
            showHandles: !!mConfig.showHandles,
            mode,
            x:           Number(mConfig.originX) || 0,
            y:           Number(mConfig.originY) || 0,
            aimAngle:    Number(mConfig.aimAngle) || 0,
            aimSweep:    Number(mConfig.aimSweep) || 0,
            orbitRadius: Number(mConfig.orbitRadius) || 0.28,
            isAimable:   mode === MODE_CUSTOM_NOZZLE,
            hasOrigin:   mode !== MODE_NOISE_FIELD && mode !== MODE_PERIODIC_SPLATS,
            color:       mConfig.color || '#ff3366',
            colorClass:  mConfig.colorClass || 'cycle',
        };
    }

    function setOrigin(x, y) {
        mConfig.originX = Math.round(clamp(Number(x) || 0, -0.95, 0.95) * 1000) / 1000;
        mConfig.originY = Math.round(clamp(Number(y) || 0, -0.95, 0.95) * 1000) / 1000;
        mParams?.originX?.updateDisplay?.();
        mParams?.originY?.updateDisplay?.();
        notifyChange();
    }

    function setAimAngle(deg) {
        mConfig.aimAngle = normalizeDeg(deg);
        mParams?.aimAngle?.updateDisplay?.();
        notifyChange();
    }

    // ── processing ────────────────────────────────────────────────────────────

    function process(buffer, time, simCtx) {
        const ctx = simCtx || mSimCtx;
        if (!mConfig.enabled || !mGLCtx || !ctx) return;

        const c = mConfig;
        const layerCount = (typeof ctx.getDyeLayerCount === 'function') ? Math.max(1, ctx.getDyeLayerCount()) : 1;
        mStep++;
        mPhase += 0.016 * c.orbitSpeed;

        // Evaluate time-varying pulse envelope
        const env = evalPulseEnvelope(c.pulseMode, mStep, c.pulsePeriod, c.pulseDuty, c.pulseDepth);
        const effAlpha  = (c.pulseTarget === 'both' || c.pulseTarget === 'dye')      ? clamp(c.alpha * env, 0, 1) : c.alpha;
        const effForce  = (c.pulseTarget === 'both' || c.pulseTarget === 'velocity') ? c.force * env : c.force;
        const effRadius = (c.pulseTarget === 'radius')
            ? Math.max(0.005, c.radius * (0.25 + 0.75 * env))
            : c.radius;

        const emitMode = FLUID_EMIT_TARGETS.includes(c.emitMode) ? c.emitMode : 'both';
        const doDye = (emitMode === 'both' || emitMode === 'dye') && effAlpha > 1e-4;
        const doVel = (emitMode === 'both' || emitMode === 'velocity') && Math.abs(effForce) > 1e-4;
        if (!doDye && !doVel) return;
        const activeMode = (doDye && doVel) ? 'both' : (doDye ? 'dye' : 'velocity');

        // 1. Continuous GPU noise-field source
        if (c.mode === MODE_NOISE_FIELD) {
            if (typeof ctx.emitNoiseField !== 'function') return;
            const rgb = hexToColor(c.color || '#ff3366');
            const driftX = (Number(c.originX) || 0) * 3.0 + mPhase * 0.45;
            const driftY = (Number(c.originY) || 0) * 3.0 - mPhase * 0.31;
            ctx.emitNoiseField({
                mode:        activeMode,
                scale:       c.noiseScale,
                offset:      [driftX, driftY],
                strength:    doVel ? effForce : 0,
                alpha:       doDye ? effAlpha : 0,
                colorful:    !!c.colorful,
                color:       [rgb.r, rgb.g, rgb.b],
                hueOffset:   mPhase * 0.08,
                targetClass: fixedColorClassOrNeg1(),
                exclusive:   !!c.exclusive,
                applySym:    false,
            });
            return;
        }

        if (typeof ctx.splat !== 'function') return;

        const ox = Number(c.originX) || 0;
        const oy = Number(c.originY) || 0;
        const isCycle = (!c.colorClass || c.colorClass === 'cycle');

        // 2. Orbiting jets
        if (c.mode === MODE_ORBITING_JETS) {
            const count = Math.max(1, Math.round(c.jetCount));
            for (let i = 0; i < count; i++) {
                const ang = mPhase + (i * 2 * Math.PI) / count;
                const px = ox + Math.cos(ang) * c.orbitRadius;
                const py = oy + Math.sin(ang) * c.orbitRadius;
                // Tangential + slight inward swirl
                const tx = -Math.sin(ang);
                const ty =  Math.cos(ang);
                const vx = (tx * 0.88 - Math.cos(ang) * 0.35) * effForce;
                const vy = (ty * 0.88 - Math.sin(ang) * 0.35) * effForce;
                const cls = resolveTargetClass(i, layerCount);
                ctx.splat({
                    pointA:         [px, py],
                    vx,
                    vy,
                    color:          resolveColor(i / count, effAlpha),
                    alpha:          effAlpha,
                    radius:         effRadius,
                    shape:          c.shape,
                    mode:           activeMode,
                    symmetry:       true,
                    applySym:       false,
                    layerIndex:     cls,
                    orbitTileClass: isCycle ? cls : undefined,
                    exclusive:      !!c.exclusive,
                });
            }
            return;
        }

        // 3. Oscillating figure-8 jet
        if (c.mode === MODE_OSCILLATING_JET) {
            const px = ox + Math.sin(mPhase) * c.orbitRadius;
            const py = oy + Math.sin(mPhase * 2.0) * (c.orbitRadius * 0.45);
            const aim = mPhase * 1.5;
            const vx = Math.cos(aim) * effForce;
            const vy = Math.sin(aim) * effForce;
            const cls = resolveTargetClass(Math.floor((mStep - 1) / 45), layerCount);
            ctx.splat({
                pointA:         [px, py],
                vx,
                vy,
                color:          resolveColor(0, effAlpha),
                alpha:          effAlpha,
                radius:         effRadius,
                shape:          c.shape,
                mode:           activeMode,
                symmetry:       true,
                applySym:       false,
                layerIndex:     cls,
                orbitTileClass: isCycle ? cls : undefined,
                exclusive:      !!c.exclusive,
            });
            return;
        }

        // 4. Periodic seeded splats
        if (c.mode === MODE_PERIODIC_SPLATS) {
            const period = Math.max(1, Math.round(c.periodSteps));
            if ((mStep - 1) % period !== 0) return;
            const idx = Math.floor((mStep - 1) / period) + 1;
            const r = (0.1 + 0.55 * hash01(idx * 17 + 1)) * Math.max(0.2, c.orbitRadius * 2.5);
            const ang = hash01(idx * 31 + 3) * 2 * Math.PI;
            const dir = hash01(idx * 53 + 7) * 2 * Math.PI;
            const cls = resolveTargetClass(idx - 1, layerCount);
            ctx.splat({
                pointA:         [ox + Math.cos(ang) * r, oy + Math.sin(ang) * r],
                vx:             Math.cos(dir) * effForce,
                vy:             Math.sin(dir) * effForce,
                color:          resolveColor(hash01(idx * 71 + 11), effAlpha),
                alpha:          effAlpha,
                radius:         effRadius,
                shape:          c.shape,
                mode:           activeMode,
                symmetry:       true,
                applySym:       false,
                layerIndex:     cls,
                orbitTileClass: isCycle ? cls : undefined,
                exclusive:      !!c.exclusive,
            });
            return;
        }

        // 5. Custom positioned & aimed nozzle(s) with optional sinusoidal aim sweep
        if (c.mode === MODE_CUSTOM_NOZZLE) {
            const count = Math.max(1, Math.round(c.jetCount));
            const baseRad = ((Number(c.aimAngle) || 0) * Math.PI) / 180;
            const sweepRad = ((Number(c.aimSweep) || 0) * Math.PI) / 180;
            const sweepOffset = sweepRad * Math.sin(mPhase * 1.4);
            // Slight nozzle offset along aim when multi-nozzle so opposing jets separate cleanly
            const nozzleStandOff = (count > 1) ? Math.min(effRadius * 0.75, 0.04) : 0;

            for (let i = 0; i < count; i++) {
                const ang = baseRad + sweepOffset + (i * 2 * Math.PI) / count;
                const dx = Math.cos(ang);
                const dy = Math.sin(ang);
                const px = ox + dx * nozzleStandOff;
                const py = oy + dy * nozzleStandOff;
                const cls = resolveTargetClass(i, layerCount);
                // Omit orbitTileClass so custom nozzle always emits right at its dragged handle (ox, oy)
                ctx.splat({
                    pointA:     [px, py],
                    vx:         dx * effForce,
                    vy:         dy * effForce,
                    color:      resolveColor(i / count, effAlpha),
                    alpha:      effAlpha,
                    radius:     effRadius,
                    shape:      c.shape,
                    mode:       activeMode,
                    symmetry:   true,
                    applySym:   false,
                    layerIndex: cls,
                    exclusive:  !!c.exclusive,
                });
            }
            return;
        }

        // 6. Wandering organic plumes (smooth incommensurate multi-harmonic paths)
        if (c.mode === MODE_WANDERING_PLUMES) {
            const count = Math.max(1, Math.round(c.jetCount));
            const t = mPhase;
            const rad = Math.max(0.02, c.orbitRadius);
            for (let i = 0; i < count; i++) {
                const f1 = 0.73 + 0.19 * i;
                const f2 = 1.17 + 0.23 * i;
                const f3 = 0.51 + 0.17 * i;
                const ph = i * 2.0943951;

                const px = ox + rad * (0.62 * Math.sin(f1 * t + ph) + 0.38 * Math.cos(f2 * t - 0.7 * ph));
                const py = oy + rad * (0.62 * Math.cos(f3 * t + 0.5 * ph) + 0.38 * Math.sin(f2 * t + 1.3 * ph));

                // Analytic tangent direction dp/dt for natural ribbon advection
                const dxdt = 0.62 * f1 * Math.cos(f1 * t + ph) - 0.38 * f2 * Math.sin(f2 * t - 0.7 * ph);
                const dydt = -0.62 * f3 * Math.sin(f3 * t + 0.5 * ph) + 0.38 * f2 * Math.cos(f2 * t + 1.3 * ph);
                const len = Math.hypot(dxdt, dydt);
                const dirX = len > 1e-5 ? (dxdt / len) : Math.cos(ph);
                const dirY = len > 1e-5 ? (dydt / len) : Math.sin(ph);

                const cls = resolveTargetClass(i, layerCount);
                ctx.splat({
                    pointA:         [px, py],
                    vx:             dirX * effForce,
                    vy:             dirY * effForce,
                    color:          resolveColor(i / count, effAlpha),
                    alpha:          effAlpha,
                    radius:         effRadius,
                    shape:          c.shape,
                    mode:           activeMode,
                    symmetry:       true,
                    applySym:       false,
                    layerIndex:     cls,
                    orbitTileClass: isCycle ? cls : undefined,
                    exclusive:      !!c.exclusive,
                });
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:          ParamString({ obj: mIdRef, key: 'id',          name: 'id',           tooltip: 'Worker identifier name',         onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: c,      key: 'enabled',     name: 'enabled',      tooltip: 'Toggle continuous emitter',      onChange: oc }),
            mode:        ParamChoice({ obj: c,      key: 'mode',        choice: FLUID_EMITTER_MODES, name: 'mode', tooltip: 'Emitter pattern or continuous field source', onChange: oc }),
            emitMode:    ParamChoice({ obj: c,      key: 'emitMode',    choice: FLUID_EMIT_TARGETS,  name: 'emit', tooltip: 'Emit dye + velocity, dye only, or velocity stirrer only', onChange: oc }),
            jetCount:    ParamInt({    obj: c,      key: 'jetCount',    min: 1,     max: 6,    step: 1,     name: 'jet count',    tooltip: 'Number of nozzles or plumes',            onChange: oc }),
            originX:     ParamFloat({  obj: c,      key: 'originX',     min: -0.95, max: 0.95, step: 0.01,  name: 'origin X',     tooltip: 'Nozzle / orbit center X in [-1, 1]',     onChange: oc }),
            originY:     ParamFloat({  obj: c,      key: 'originY',     min: -0.95, max: 0.95, step: 0.01,  name: 'origin Y',     tooltip: 'Nozzle / orbit center Y in [-1, 1]',     onChange: oc }),
            aimAngle:    ParamFloat({  obj: c,      key: 'aimAngle',    min: -180,  max: 180,  step: 1,     name: 'aim angle',    tooltip: 'Custom nozzle aim direction (degrees)',  onChange: oc }),
            aimSweep:    ParamFloat({  obj: c,      key: 'aimSweep',    min: 0,     max: 180,  step: 1,     name: 'aim sweep',    tooltip: 'Sinusoidal aim sweep half-angle (deg)',  onChange: oc }),
            orbitRadius: ParamFloat({  obj: c,      key: 'orbitRadius', min: 0.0,   max: 0.9,  step: 0.01,  name: 'orbit radius', tooltip: 'Orbit / wander radial extent',           onChange: oc }),
            orbitSpeed:  ParamFloat({  obj: c,      key: 'orbitSpeed',  min: -5.0,  max: 5.0,  step: 0.05,  name: 'speed',        tooltip: 'Orbit, sweep, wander, or noise drift speed', onChange: oc }),
            noiseScale:  ParamFloat({  obj: c,      key: 'noiseScale',  min: 0.2,   max: 16.0, step: 0.1,   name: 'noise scale',  tooltip: 'Spatial frequency for noise field mode', onChange: oc }),
            radius:      ParamFloat({  obj: c,      key: 'radius',      min: 0.01,  max: 0.35, step: 0.005, name: 'splat radius', tooltip: 'Emitted splat world radius',             onChange: oc }),
            force:       ParamFloat({  obj: c,      key: 'force',       min: 0.0,   max: 15.0, step: 0.1,   name: 'force',        tooltip: 'Emitted velocity jet / curl strength',   onChange: oc }),
            alpha:       ParamFloat({  obj: c,      key: 'alpha',       min: 0.0,   max: 1.0,  step: 0.01,  name: 'dye alpha',    tooltip: 'Emitted dye opacity / rate',             onChange: oc }),
            shape:       ParamChoice({ obj: c,      key: 'shape',       choice: SPLAT_SHAPES,        name: 'shape',       tooltip: 'Emitted splat radial profile',           onChange: oc }),
            colorful:    ParamBool({   obj: c,      key: 'colorful',    name: 'rainbow',      tooltip: 'Cycle rainbow hues (plain mode)',        onChange: oc }),
            color:       ParamColor({  obj: c,      key: 'color',       name: 'color',        tooltip: 'Fixed emitter dye color (plain mode)',   onChange: oc }),
            colorClass:  ParamChoice({ obj: c,      key: 'colorClass',  choice: FLUID_COLOR_CLASSES, name: 'color class', tooltip: 'Subgroup color class (cycle or fixed 1..8)', onChange: oc }),
            exclusive:   ParamBool({   obj: c,      key: 'exclusive',   name: 'carve',        tooltip: 'Carve competing color classes under source', onChange: oc }),
            periodSteps: ParamInt({    obj: c,      key: 'periodSteps', min: 1,     max: 200,  step: 1,     name: 'period steps', tooltip: 'Passes between periodic splats',         onChange: oc }),
            pulseMode:   ParamChoice({ obj: c,      key: 'pulseMode',   choice: FLUID_PULSE_MODES,   name: 'pulse',       tooltip: 'Time-varying strength modulation wave',  onChange: oc }),
            pulseTarget: ParamChoice({ obj: c,      key: 'pulseTarget', choice: FLUID_PULSE_TARGETS, name: 'pulse target', tooltip: 'Property modulated by pulse wave',      onChange: oc }),
            pulsePeriod: ParamInt({    obj: c,      key: 'pulsePeriod', min: 4,     max: 300,  step: 1,     name: 'pulse period', tooltip: 'Modulation cycle length in steps',      onChange: oc }),
            pulseDuty:   ParamFloat({  obj: c,      key: 'pulseDuty',   min: 0.05,  max: 0.95, step: 0.05,  name: 'pulse duty',   tooltip: 'Active fraction for square / burst',    onChange: oc }),
            pulseDepth:  ParamFloat({  obj: c,      key: 'pulseDepth',  min: 0.0,   max: 1.0,  step: 0.05,  name: 'pulse depth',  tooltip: 'Modulation depth (0=steady, 1=full off)', onChange: oc }),
            showHandles: ParamBool({   obj: c,      key: 'showHandles', name: 'show handles', tooltip: 'Show draggable nozzle handle on canvas (Fluid Splat tool)', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const originRow   = ParamUiRow({ name: 'origin', tooltip: 'Nozzle / orbit origin (drag handle on canvas)' });
        const aimRow      = ParamUiRow({ name: 'aim',    tooltip: 'Custom nozzle angle & sweep (degrees)' });
        const motionFold  = ParamUiFolder({ name: 'position & motion',   open: true  });
        const pulseFold   = ParamUiFolder({ name: 'pulsing / modulation', open: false });
        const styleFold   = ParamUiFolder({ name: 'color & shape',       open: false });
        return {
            mode:         p.mode,
            emitMode:     p.emitMode,
            jetCount:     p.jetCount,
            force:        p.force,
            alpha:        p.alpha,
            radius:       p.radius,
            _motionFold:  motionFold,
            _originRow:   motionFold.contain(originRow),
            originX:      motionFold.contain(originRow.contain(p.originX,  { label: 'x',     tooltip: 'Origin X in [-1, 1]' })),
            originY:      motionFold.contain(originRow.contain(p.originY,  { label: 'y',     tooltip: 'Origin Y in [-1, 1]' })),
            _aimRow:      motionFold.contain(aimRow),
            aimAngle:     motionFold.contain(aimRow.contain(p.aimAngle,    { label: 'deg',   tooltip: 'Nozzle aim angle (degrees)' })),
            aimSweep:     motionFold.contain(aimRow.contain(p.aimSweep,    { label: 'sweep', tooltip: 'Sinusoidal aim sweep half-angle (deg)' })),
            orbitRadius:  motionFold.contain(p.orbitRadius),
            orbitSpeed:   motionFold.contain(p.orbitSpeed),
            noiseScale:   motionFold.contain(p.noiseScale),
            periodSteps:  motionFold.contain(p.periodSteps),
            showHandles:  motionFold.contain(p.showHandles),
            _pulseFold:   pulseFold,
            pulseMode:    pulseFold.contain(p.pulseMode),
            pulseTarget:  pulseFold.contain(p.pulseTarget),
            pulsePeriod:  pulseFold.contain(p.pulsePeriod),
            pulseDuty:    pulseFold.contain(p.pulseDuty),
            pulseDepth:   pulseFold.contain(p.pulseDepth),
            _styleFold:   styleFold,
            colorClass:   styleFold.contain(p.colorClass),
            exclusive:    styleFold.contain(p.exclusive),
            shape:        styleFold.contain(p.shape),
            colorful:     styleFold.contain(p.colorful),
            color:        styleFold.contain(p.color),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        initialize,
        getRequiredPrograms,
        getHandleInfo,
        setOrigin,
        setAimAngle,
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
