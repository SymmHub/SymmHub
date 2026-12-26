/**
 * SPHInitializer.js
 *
 * ProcessingWorker: seeds pure-species SPH particle configurations inside the
 * fundamental domain F (droplets, jets, emulsion, wedges, clear) and immediately
 * symmetrizes the exterior halo and refreshes the 5x5 smoothstep splat buffers.
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    initFragments,
    SPH_programs,
    sphFragments,
} from './modules.js';

const MYNAME = 'SPHInitializer';

export const SPH_INIT_DROPLETS = 'droplets';
export const SPH_INIT_JETS     = 'jets';
export const SPH_INIT_EMULSION = 'emulsion';
export const SPH_INIT_WEDGES   = 'wedges';
export const SPH_INIT_CLEAR    = 'clear';

export const SPH_INIT_TYPES = [
    SPH_INIT_DROPLETS,
    SPH_INIT_JETS,
    SPH_INIT_EMULSION,
    SPH_INIT_WEDGES,
    SPH_INIT_CLEAR,
];

const SPH_INIT_ID = {
    [SPH_INIT_DROPLETS]: 0,
    [SPH_INIT_JETS]:     1,
    [SPH_INIT_EMULSION]: 2,
    [SPH_INIT_WEDGES]:   3,
    [SPH_INIT_CLEAR]:    4,
};

function SPHInitializer(options = {}) {
    let mGLCtx      = null;
    let mSimCtx     = options.simCtx || null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    const mIdRef    = { id: options.id ?? 'SPH initialization' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        initType:    options.initType    ?? SPH_INIT_DROPLETS,
        restDensity: options.restDensity ?? 0.62,
        jetSpeed:    options.jetSpeed    ?? 0.65,
        blobScale:   options.blobScale   ?? 1.0,
        seed:        options.seed        ?? 7,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(sphFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        return [
            { builder: SPH_programs, name: 'sphInitParticles', label: 'SPH Particle Init', weight: 1, expectedMs: 90 },
        ];
    }

    function initialize(_buffer, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        const particles = ctx?.getParticlesBuffer?.();
        if (!particles) return;

        const gl = mGLCtx.gl;
        const prog = SPH_programs.getProgram(gl, 'sphInitParticles');
        if (!prog) return;

        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const w = particles.width;
        const h = particles.height;
        const fdCenterTex = [(bounds.center[0] * 0.5 + 0.5) * w, (bounds.center[1] * 0.5 + 0.5) * h];
        const fdRadiusTex = bounds.radius * 0.5 * Math.min(w, h);
        const speciesCount = ctx.isColorSymActive?.() ? ctx.getLayerCount() : 1;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, w, h);
        prog.bind();
        prog.setUniforms({
            u_aspect:      1.0,
            u_scale:       0.5,
            u_rotation:    0.0,
            u_center:      [0.5, 0.5],
            uInitType:     SPH_INIT_ID[mConfig.initType] ?? 0,
            uSpeciesCount: speciesCount,
            uRestDensity:  Number(mConfig.restDensity) || 0.62,
            uJetSpeed:     Number(mConfig.jetSpeed) || 0.0,
            uBlobScale:    Number(mConfig.blobScale) || 1.0,
            uFdCenterTex:  fdCenterTex,
            uFdRadiusTex:  fdRadiusTex,
            uSeed:         (mConfig.seed | 0) >>> 0,
            uGridSize:     [w, h],
        });
        prog.blit(particles.write);
        particles.swap();

        if (ctx.hasActiveSymmetrization?.() && ctx.applySymmetry) {
            ctx.applySymmetry('particles', { silent: true });
        }
        ctx.syncPreviewBuffer?.();
    }

    function makeParams() {
        const oc = notifyChange;
        return {
            id:          ParamString({ obj: mIdRef,  key: 'id',          name: 'id',           tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: mConfig, key: 'enabled',     name: 'enabled',      tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:    ParamChoice({ obj: mConfig, key: 'initType',    choice: SPH_INIT_TYPES, name: 'pattern', tooltip: 'Initial pure-species particle layout inside F', onChange: oc }),
            restDensity: ParamFloat({  obj: mConfig, key: 'restDensity', min: 0.2, max: 1.8, step: 0.02, name: 'density', tooltip: 'Initial particle density seed', onChange: oc }),
            jetSpeed:    ParamFloat({  obj: mConfig, key: 'jetSpeed',    min: 0.0, max: 2.0, step: 0.05, name: 'init speed', tooltip: 'Initial droplet/jet speed (texels/step)', onChange: oc }),
            blobScale:   ParamFloat({  obj: mConfig, key: 'blobScale',   min: 0.35, max: 1.6, step: 0.05, name: 'size', tooltip: 'Relative droplet / jet radius scale', onChange: oc }),
            seed:        ParamInt({    obj: mConfig, key: 'seed',        min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Deterministic PCG3D seed', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        return {
            initType:    p.initType,
            restDensity: p.restDensity,
            jetSpeed:    p.jetSpeed,
            blobScale:   p.blobScale,
            seed:        p.seed,
        };
    }

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'SPH initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        initialize,
        get enabled()  { return !!mConfig.enabled; },
        process() {},
    };
}

export { SPHInitializer };
