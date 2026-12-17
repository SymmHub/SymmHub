/**
 * FluidInitializer.js
 *
 * ProcessingWorker: initializes the Navier-Stokes dye, velocity, pressure,
 * and vorticity buffers.
 *
 * Init modes:
 *   'symmetric splats' — seeded colorful directional splats folded into F + tiled (default)
 *   'vortex pairs'     — counter-rotating dipole splat pairs folded into F + tiled
 *   'curl noise'       — divergence-free simplex curl velocity + colorful dye
 *   'clear'            — clears dye, velocity, curl, divergence, and pressure to zero
 *
 * Also supplies PipelinePanel quick-action buttons:
 *   Random Splats | Clear Dye | Clear Vel  (all wrapped in atomic undo snapshots)
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
    HSVtoRGB,
    initFragments,
    NS_programs,
    nsFragments,
    SPLAT_SHAPES,
} from './modules.js';

const MYNAME = 'FluidInitializer';

const INIT_SYMMETRIC_SPLATS = 'symmetric splats';
const INIT_VORTEX_PAIRS     = 'vortex pairs';
const INIT_CURL_NOISE       = 'curl noise';
const INIT_CLEAR            = 'clear';

export const FLUID_INIT_TYPES = [
    INIT_SYMMETRIC_SPLATS,
    INIT_VORTEX_PAIRS,
    INIT_CURL_NOISE,
    INIT_CLEAR,
];

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

/** Deterministic 32-bit PRNG (Mulberry32) for reproducible Init / Restart. */
function makeRng(seed) {
    let a = (Number(seed) >>> 0) || 1;
    return function next() {
        a |= 0;
        a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function makePremultHueColor(hue, alpha, sat = 0.88, val = 0.96) {
    const h = ((hue % 1) + 1) % 1;
    const rgb = HSVtoRGB(h, sat, val);
    const a = Math.max(0, Math.min(1, alpha));
    return [rgb.r * a, rgb.g * a, rgb.b * a, a];
}

function FluidInitializer(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    let mActionSalt = 0;
    const mIdRef    = { id: options.id ?? 'Fluid initialization' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        initType:      options.initType      ?? INIT_SYMMETRIC_SPLATS,
        splatCount:    options.splatCount    ?? 6,
        splatRadius:   options.splatRadius   ?? 0.08,
        splatForce:    options.splatForce    ?? 2.5,
        splatAlpha:    options.splatAlpha    ?? 0.9,
        splatShape:    options.splatShape    ?? 'gauss',
        ringAspect:    options.ringAspect    ?? 0.5,
        noiseScale:    options.noiseScale    ?? 3.0,
        noiseStrength: options.noiseStrength ?? 2.5,
        seed:          options.seed          ?? 1,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx  = glCtx;
        mSimCtx = simCtx || null;
        initFragments(nsFragments);
    }

    function setGroup(group) {
        mGroup = group;
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled) return [];
        const colorOn = !!(mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive());
        const velLayersOn = !!(mSimCtx && typeof mSimCtx.isVelLayersActive === 'function' && mSimCtx.isVelLayersActive());
        const specs = [
            { builder: NS_programs, name: 'nsSplat', label: 'Fluid Splat', weight: 1, expectedMs: 60 },
        ];
        if (colorOn) {
            specs.push({ builder: NS_programs, name: 'nsSplatLayer', label: 'Fluid Layer Splat', weight: 1, expectedMs: 60 });
        }
        if (velLayersOn) {
            specs.push({ builder: NS_programs, name: 'nsSplatVelLayer', label: 'Fluid Velocity Layer Splat', weight: 1, expectedMs: 60 });
        }
        if (ctx.needsInit && mConfig.initType === INIT_CURL_NOISE) {
            specs.push({ builder: NS_programs, name: 'nsInitNoise', label: 'Fluid Curl Noise', weight: 1, expectedMs: 90 });
            if (colorOn) {
                specs.push({ builder: NS_programs, name: 'nsInitNoiseLayers', label: 'Fluid Layer Noise', weight: 1, expectedMs: 90 });
            }
        }
        return specs;
    }

    // ── generators ────────────────────────────────────────────────────────────

    function stampSymmetricSplats(ctx, seedValue, countOverride = null) {
        const c = mConfig;
        const rng = makeRng(seedValue);
        const count = Math.max(1, Math.round(countOverride ?? c.splatCount));
        const layerCount = (typeof ctx.getDyeLayerCount === 'function') ? Math.max(1, ctx.getDyeLayerCount()) : 1;
        const baseHue = rng();
        const golden = 0.61803398875;

        for (let i = 0; i < count; i++) {
            // Stratified distribution across [-0.65, 0.65]^2; splat() folds into F + crown
            const angle = (i + 0.35 + 0.5 * rng()) * (2 * Math.PI / count);
            const r = 0.12 + 0.52 * Math.sqrt((i + 0.5) / count) * (0.75 + 0.45 * rng());
            const px = Math.cos(angle) * r;
            const py = Math.sin(angle) * r;

            const dirAngle = angle + (0.6 + 1.8 * rng()) * (i % 2 === 0 ? 1 : -1);
            const speed = c.splatForce * (0.65 + 0.7 * rng());
            const vx = Math.cos(dirAngle) * speed;
            const vy = Math.sin(dirAngle) * speed;

            const hue = (baseHue + i * golden) % 1;
            const color = makePremultHueColor(hue, c.splatAlpha);
            const rad = c.splatRadius * (0.75 + 0.5 * rng());

            ctx.splat({
                pointA:         [px, py],
                vx,
                vy,
                color,
                alpha:          c.splatAlpha,
                radius:         rad,
                shape:          c.splatShape,
                ringAspect:     c.ringAspect,
                mode:           'both',
                symmetry:       true,
                applySym:       false,
                layerIndex:     i % layerCount,
                orbitTileClass: i % layerCount,
            });
        }
    }

    function stampVortexPairs(ctx, seedValue) {
        const c = mConfig;
        const rng = makeRng(seedValue);
        const pairCount = Math.max(1, Math.round(c.splatCount / 2));
        const layerCount = (typeof ctx.getDyeLayerCount === 'function') ? Math.max(1, ctx.getDyeLayerCount()) : 1;
        const baseHue = rng();
        const golden = 0.61803398875;
        const sep = Math.max(0.03, c.splatRadius * 1.25);

        for (let i = 0; i < pairCount; i++) {
            const ang = (i + 0.4 * rng()) * (2 * Math.PI / pairCount);
            const dist = 0.14 + 0.42 * rng();
            const cx = Math.cos(ang) * dist;
            const cy = Math.sin(ang) * dist;

            const flowAng = rng() * 2 * Math.PI;
            const dx = Math.cos(flowAng);
            const dy = Math.sin(flowAng);
            const nx = -dy;
            const ny = dx;

            const speed = c.splatForce * (0.8 + 0.4 * rng());
            const hueA = (baseHue + (2 * i) * golden) % 1;
            const hueB = (hueA + 0.45) % 1;

            ctx.splat({
                pointA:         [cx + nx * sep, cy + ny * sep],
                vx:             dx * speed,
                vy:             dy * speed,
                color:          makePremultHueColor(hueA, c.splatAlpha),
                alpha:          c.splatAlpha,
                radius:         c.splatRadius,
                shape:          c.splatShape,
                ringAspect:     c.ringAspect,
                mode:           'both',
                symmetry:       true,
                applySym:       false,
                layerIndex:     (2 * i) % layerCount,
                orbitTileClass: (2 * i) % layerCount,
            });
            ctx.splat({
                pointA:         [cx - nx * sep, cy - ny * sep],
                vx:             -dx * speed,
                vy:             -dy * speed,
                color:          makePremultHueColor(hueB, c.splatAlpha),
                alpha:          c.splatAlpha,
                radius:         c.splatRadius,
                shape:          c.splatShape,
                ringAspect:     c.ringAspect,
                mode:           'both',
                symmetry:       true,
                applySym:       false,
                layerIndex:     (2 * i + 1) % layerCount,
                orbitTileClass: (2 * i + 1) % layerCount,
            });
        }
    }

    function applyCurlNoise(ctx, buffer, seedValue) {
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsInitNoise');
        const c = mConfig;
        const rng = makeRng(seedValue);
        const offset = [(rng() - 0.5) * 20.0, (rng() - 0.5) * 20.0];

        gl.disable(gl.BLEND);
        prog.bind();
        prog.setUniforms(UV_QUAD_UNI);

        if (typeof ctx.isVelLayersActive === 'function' && ctx.isVelLayersActive()) {
            const velLayers = ctx.getVelocityLayersBuffer();
            gl.viewport(0, 0, velLayers.width, velLayers.height);
            for (let k = 0; k < velLayers.layerCount; k++) {
                prog.setUniforms({
                    uMode:     0,
                    uScale:    c.noiseScale,
                    uStrength: c.noiseStrength,
                    uOffset:   [offset[0] + k * 7.13, offset[1] - k * 5.47],
                    uAlpha:    c.splatAlpha,
                });
                prog.blit(velLayers.writeFBOs[k]);
            }
            velLayers.swap();
        } else {
            const vel = ctx.getVelocityBuffer ? ctx.getVelocityBuffer() : null;
            if (vel) {
                gl.viewport(0, 0, vel.width, vel.height);
                prog.setUniforms({
                    uMode:     0,
                    uScale:    c.noiseScale,
                    uStrength: c.noiseStrength,
                    uOffset:   offset,
                    uAlpha:    c.splatAlpha,
                });
                prog.blit(vel.write);
                vel.swap();
            }
        }

        const stampDye = (dyeBuf) => {
            gl.viewport(0, 0, dyeBuf.width, dyeBuf.height);
            prog.setUniforms({
                uMode:     1,
                uScale:    c.noiseScale,
                uStrength: c.noiseStrength,
                uOffset:   offset,
                uAlpha:    c.splatAlpha,
            });
            prog.blit(dyeBuf.write);
            dyeBuf.swap();
        };

        if (typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            const dyeLayers = ctx.getDyeLayersBuffer();
            const progLayers = NS_programs.getProgram(gl, 'nsInitNoiseLayers');
            gl.viewport(0, 0, dyeLayers.width, dyeLayers.height);
            progLayers.bind();
            progLayers.setUniforms(UV_QUAD_UNI);
            progLayers.setUniforms({
                uLayerCount: dyeLayers.layerCount,
                uColorCount: dyeLayers.colorCount || dyeLayers.layerCount,
                uOrbitGrid:  !!dyeLayers.orbitGrid,
                uScale:      c.noiseScale,
                uOffset:     offset,
                uAlpha:      c.splatAlpha,
            });
            for (let s = 0; s < dyeLayers.sliceCount; s++) {
                progLayers.setUniforms({ uSliceIndex: s });
                progLayers.blit(dyeLayers.writeFBOs[s]);
            }
            dyeLayers.swap();
        } else if (typeof ctx.forEachDyeLayer === 'function') {
            ctx.forEachDyeLayer(stampDye);
        } else if (buffer) {
            stampDye(buffer);
        }
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (!ctx) return;

        ctx.clearAll();

        switch (mConfig.initType) {
        case INIT_CLEAR:
            return;
        case INIT_VORTEX_PAIRS:
            stampVortexPairs(ctx, mConfig.seed);
            break;
        case INIT_CURL_NOISE:
            applyCurlNoise(ctx, buffer, mConfig.seed);
            break;
        case INIT_SYMMETRIC_SPLATS:
        default:
            stampSymmetricSplats(ctx, mConfig.seed);
            break;
        }

        if (ctx.applySymmetry) {
            ctx.applySymmetry('all', { silent: true });
        }
        if (ctx.computeCurl) {
            ctx.computeCurl();
        }
    }

    // ── PipelinePanel quick actions ───────────────────────────────────────────

    function runUndoableAction(label, fn) {
        const ctx = mSimCtx;
        if (!ctx) return;
        ctx.beginBufferEdit?.(label);
        fn(ctx);
        ctx.markBufferDirty?.();
        ctx.endBufferEdit?.();
        ctx.notifyImageChanged?.();
    }

    function getQuickActions() {
        return [
            {
                id:     'randomSplats',
                label:  'Random Splats',
                title:  'Inject fresh symmetric colorful fluid splats',
                action: () => runUndoableAction('random splats', (ctx) => {
                    mActionSalt = (mActionSalt + 1) | 0;
                    const s = ((Number(mConfig.seed) || 1) + mActionSalt * 9973) >>> 0;
                    stampSymmetricSplats(ctx, s, Math.max(2, Math.min(8, mConfig.splatCount)));
                    ctx.applySymmetry?.('all', { silent: true });
                    ctx.computeCurl?.();
                }),
            },
            {
                id:     'clearDye',
                label:  'Clear Dye',
                title:  'Clear dye buffer while keeping velocity field',
                action: () => runUndoableAction('clear dye', (ctx) => {
                    ctx.clearDye();
                }),
            },
            {
                id:     'clearVelocity',
                label:  'Clear Vel',
                title:  'Zero velocity and pressure fields while keeping dye',
                action: () => runUndoableAction('clear velocity', (ctx) => {
                    ctx.clearVelocity();
                    ctx.clearPressure();
                }),
            },
        ];
    }

    // ── process (no-op) ───────────────────────────────────────────────────────

    function process() { /* no-op: only runs via initialize() */ }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:            ParamString({ obj: mIdRef, key: 'id',            name: 'id',             tooltip: 'Worker identifier name',         onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: c,      key: 'enabled',       name: 'enabled',        tooltip: 'Toggle initialization pass',     onChange: oc }),
            initType:      ParamChoice({ obj: c,      key: 'initType',      choice: FLUID_INIT_TYPES, name: 'init type', tooltip: 'Initial fluid state generator', onChange: oc }),
            splatCount:    ParamInt({    obj: c,      key: 'splatCount',    min: 1,     max: 40,    step: 1,     name: 'splat count',  tooltip: 'Number of initial splats',       onChange: oc }),
            splatRadius:   ParamFloat({  obj: c,      key: 'splatRadius',   min: 0.01,  max: 0.5,   step: 0.005, name: 'splat radius', tooltip: 'Initial splat world radius',     onChange: oc }),
            splatForce:    ParamFloat({  obj: c,      key: 'splatForce',    min: 0.0,   max: 15.0,  step: 0.1,   name: 'splat force',  tooltip: 'Initial velocity impulse speed', onChange: oc }),
            splatAlpha:    ParamFloat({  obj: c,      key: 'splatAlpha',    min: 0.0,   max: 1.0,   step: 0.01,  name: 'splat alpha',  tooltip: 'Initial dye splat opacity',      onChange: oc }),
            splatShape:    ParamChoice({ obj: c,      key: 'splatShape',    choice: SPLAT_SHAPES,   name: 'shape',       tooltip: 'Splat radial falloff profile', onChange: oc }),
            ringAspect:    ParamFloat({  obj: c,      key: 'ringAspect',    min: 0.1,   max: 0.95,  step: 0.05,  name: 'ring width',   tooltip: 'Ring profile thickness ratio',   onChange: oc }),
            noiseScale:    ParamFloat({  obj: c,      key: 'noiseScale',    min: 0.2,   max: 20.0,  step: 0.1,   name: 'noise scale',  tooltip: 'Curl noise spatial frequency',   onChange: oc }),
            noiseStrength: ParamFloat({  obj: c,      key: 'noiseStrength', min: 0.0,   max: 15.0,  step: 0.1,   name: 'noise force',  tooltip: 'Curl noise velocity strength',   onChange: oc }),
            seed:          ParamInt({    obj: c,      key: 'seed',          min: 0,     max: 99999, step: 1,     name: 'seed',         tooltip: 'Deterministic RNG seed',         onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const noiseFolder = ParamUiFolder({ name: 'curl noise & ring', open: false });
        return {
            initType:      p.initType,
            splatCount:    p.splatCount,
            splatRadius:   p.splatRadius,
            splatForce:    p.splatForce,
            splatAlpha:    p.splatAlpha,
            splatShape:    p.splatShape,
            seed:          p.seed,
            _noiseFolder:  noiseFolder,
            ringAspect:    noiseFolder.contain(p.ringAspect),
            noiseScale:    noiseFolder.contain(p.noiseScale),
            noiseStrength: noiseFolder.contain(p.noiseStrength),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        setGroup,
        getRequiredPrograms,
        initialize,
        process,
        getQuickActions,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'Fluid initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()  { return !!mConfig.enabled; },
    };

} // FluidInitializer

export { FluidInitializer };
