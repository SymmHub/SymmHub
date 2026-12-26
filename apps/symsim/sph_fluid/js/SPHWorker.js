/**
 * SPHWorker.js
 *
 * ProcessingWorker: runs the 3-pass Grid-Clustered Multi-Species SPH Fluid
 * (Proposal #17) with exact orbifold pass order:
 *   1. Pass 1 (`sphAdvectCluster`): 5x5 gather, advect, pure-species 2-slot
 *      clustering, unbiased scalar split.
 *   2. Symmetrize particles (`ctx.applySymmetry('particles')`) — do NOT
 *      symmetrize Pass 2 density separately!
 *   3. Pass 2 (`sphDensity`): i^2 + j^2 <= 12 Gaussian density (KERNEL_RADIUS = 1.75)
 *      over BOTH F and the ghost halo.
 *   4. Pass 3 (`sphForce`): i^2 + j^2 <= 12 pairwise SPH forces (same-species
 *      pressure w/ MAX_ADHESION, same-species linear+quadratic viscosity, all-species
 *      f_SPIK, cross-species f_SPEC, optional G-invariant orbifold radial force),
 *      velocity cap max_velocity = 2.0 / dt.
 *   5. Symmetrize particles again so updated Pass-3 velocities populate the halo
 *      before next step's Pass 1 advection and 5x5 smoothstep splat render.
 *   6. Reconstruct 5x5 smoothstep splat layers (`syncPreviewBuffer`).
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
    initFragments,
    SPH_programs,
    sphFragments,
} from './modules.js';

const MYNAME = 'SPHWorker';

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

export const SPH_GRAVITY_MODES = ['off', 'fd-attract', 'fd-repel', 'ring-well'];
const SPH_GRAVITY_ID = {
    'off':        0,
    'fd-attract': 1,
    'fd-repel':   2,
    'ring-well':  3,
};

export const SPH_REGIME_PRESETS = {
    'Immiscible Emulsion Droplets (S_N)': {
        dt: 1.0, restDensity: 0.60, kernelRadius: 1.75, pressure: 6.0, maxAdhesion: 0.10,
        viscosity: 0.35, viscosity2: 0.90, spikeKernel: 0.50, spikeRad: 0.60,
        speciesRepulsion: 4.0, speciesRad: 1.40, damping: 0.005, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.0,
    },
    'Surface-Tension Cohesion Beads (S_N)': {
        dt: 1.0, restDensity: 0.72, kernelRadius: 1.75, pressure: 4.8, maxAdhesion: 0.28,
        viscosity: 0.48, viscosity2: 1.05, spikeKernel: 0.55, spikeRad: 0.60,
        speciesRepulsion: 3.8, speciesRad: 1.45, damping: 0.008, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.0,
    },
    'Splashing Compressible Jets (S_N)': {
        dt: 1.0, restDensity: 0.56, kernelRadius: 1.75, pressure: 7.5, maxAdhesion: 0.05,
        viscosity: 0.16, viscosity2: 0.45, spikeKernel: 0.55, spikeRad: 0.60,
        speciesRepulsion: 3.2, speciesRad: 1.35, damping: 0.002, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.0,
    },
    'Viscous Marbling Blobs (S_N)': {
        dt: 1.0, restDensity: 0.66, kernelRadius: 1.85, pressure: 4.0, maxAdhesion: 0.18,
        viscosity: 0.95, viscosity2: 2.00, spikeKernel: 0.45, spikeRad: 0.60,
        speciesRepulsion: 2.4, speciesRad: 1.35, damping: 0.012, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.15,
    },
    'High-N 6-Color Emulsion (S_N)': {
        dt: 1.0, restDensity: 0.58, kernelRadius: 1.75, pressure: 5.5, maxAdhesion: 0.10,
        viscosity: 0.40, viscosity2: 1.00, spikeKernel: 0.50, spikeRad: 0.60,
        speciesRepulsion: 4.5, speciesRad: 1.45, damping: 0.006, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.0,
    },
    'Single-Species Compressible Splash': {
        dt: 1.0, restDensity: 0.62, kernelRadius: 1.75, pressure: 6.5, maxAdhesion: 0.16,
        viscosity: 0.28, viscosity2: 0.75, spikeKernel: 0.55, spikeRad: 0.60,
        speciesRepulsion: 0.0, speciesRad: 1.40, damping: 0.004, gravityMode: 'off', gravityStrength: 0.0, splatRadius: 2.0,
    },
};

export const SPH_PRESET_NAMES = Object.keys(SPH_REGIME_PRESETS);

function SPHWorker(options = {}) {
    let mGLCtx       = null;
    let mSimCtx      = options.simCtx || null;
    let mParams      = null;
    let mOnChange    = options.onChange || null;
    let mOnIdChange  = null;
    let mFrameCount  = 1;
    const mIdRef     = { id: options.id ?? 'SPH simulation' };
    const mRegimeRef = { info: '' };

    const mConfig = {
        enabled:          options.enabled          ?? true,
        preset:           options.preset           ?? SPH_PRESET_NAMES[0],
        stepsCount:       options.stepsCount       ?? 1,
        dt:               options.dt               ?? 1.0,
        restDensity:      options.restDensity      ?? 0.60,
        kernelRadius:     options.kernelRadius     ?? 1.75,
        pressure:         options.pressure         ?? 6.0,
        maxAdhesion:      options.maxAdhesion      ?? 0.10,
        viscosity:        options.viscosity        ?? 0.35,
        viscosity2:       options.viscosity2       ?? 0.90,
        spikeKernel:      options.spikeKernel      ?? 0.50,
        spikeRad:         options.spikeRad         ?? 0.60,
        speciesRepulsion: options.speciesRepulsion ?? 4.0,
        speciesRad:       options.speciesRad       ?? 1.40,
        cooling:          options.cooling          ?? 0.0,
        forceClamp:       options.forceClamp       ?? 0.70,
        damping:          options.damping          ?? 0.005,
        gravityMode:      options.gravityMode      ?? 'off',
        gravityStrength:  options.gravityStrength  ?? 0.0,
        boundaryForce:    options.boundaryForce    ?? 5.0,
        boundaryH:        options.boundaryH        ?? 5.0,
        splatRadius:      options.splatRadius      ?? 2.0,
        splatGain:        options.splatGain        ?? 1.0,
    };

    function notifyChange() {
        mSimCtx?.setSplatParams?.({
            splatRadius: mConfig.splatRadius,
            restDensity: mConfig.restDensity,
            splatGain:   mConfig.splatGain,
        });
        if (mOnChange) mOnChange();
    }

    function updateRegimeInfo(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        const gravTag = (mConfig.gravityMode !== 'off' && Math.abs(mConfig.gravityStrength) > 1e-5)
            ? ` \u00B7 \u2207\u03A6:${mConfig.gravityMode}`
            : '';
        if (!state || !state.active) {
            mRegimeRef.info = `single species (O(1)) \u00B7 m=1.0${gravTag}`;
        } else {
            mRegimeRef.info = `S_${state.n} pure IDs (O(1)) \u00B7 m=1.0${gravTag}`;
        }
        mParams?.regimeInfo?.updateDisplay?.();
    }

    function onPresetChanged() {
        const p = SPH_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            for (const [k, v] of Object.entries(p)) {
                if (params[k]) params[k].setValue(v);
            }
        }
        updateRegimeInfo();
        notifyChange();
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(sphFragments);
        mSimCtx?.setSplatParams?.({
            splatRadius: mConfig.splatRadius,
            restDensity: mConfig.restDensity,
            splatGain:   mConfig.splatGain,
        });
        updateRegimeInfo();
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [
            { builder: SPH_programs, name: 'sphAdvectCluster',    label: 'SPH Advect/Cluster',  weight: 1, expectedMs: 110 },
            { builder: SPH_programs, name: 'sphDensity',          label: 'SPH Density',         weight: 1, expectedMs: 120 },
            { builder: SPH_programs, name: 'sphForce',            label: 'SPH Pair Forces',     weight: 1, expectedMs: 180 },
            { builder: SPH_programs, name: 'sphSplatLayers',      label: 'SPH Splat Layers',    weight: 1, expectedMs: 100 },
            { builder: SPH_programs, name: 'sphPreviewComposite', label: 'SPH Preview',         weight: 1, expectedMs: 70 },
            { builder: SPH_programs, name: 'sphVelocityPreview',  label: 'SPH Velocity Field',  weight: 1, expectedMs: 70 },
        ];
    }

    function process(_buffer, _time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        ctx?.flushPendingParticles?.();
        const particles = ctx?.getParticlesBuffer?.();
        const density   = ctx?.getDensityBuffer?.();
        if (!particles || !density) return;

        const gl = mGLCtx.gl;
        const progAdvect  = SPH_programs.getProgram(gl, 'sphAdvectCluster');
        const progDensity = SPH_programs.getProgram(gl, 'sphDensity');
        const progForce   = SPH_programs.getProgram(gl, 'sphForce');
        if (!progAdvect || !progDensity || !progForce) return;

        const c = mConfig;
        const dt = Math.max(0.05, Math.min(2.0, Number(c.dt) || 1.0));
        const maxVelocity = 2.0 / dt;
        const steps = Math.max(1, Math.round(c.stepsCount));
        const activeSym = !!(ctx.hasActiveSymmetrization?.());
        const w = particles.width;
        const h = particles.height;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const fdCenterTex = [(bounds.center[0] * 0.5 + 0.5) * w, (bounds.center[1] * 0.5 + 0.5) * h];
        const fdRadiusTex = bounds.radius * 0.5 * Math.min(w, h);

        ctx.setSplatParams?.({
            splatRadius: c.splatRadius,
            restDensity: c.restDensity,
            splatGain:   c.splatGain,
        });

        gl.disable(gl.BLEND);

        for (let s = 0; s < steps; s++) {
            const frameSeed = (mFrameCount = (mFrameCount + 1) >>> 0);

            // 1. Pass 1: Advect / Cluster / Split
            gl.viewport(0, 0, w, h);
            progAdvect.bind();
            progAdvect.setUniforms({
                ...UV_QUAD_UNI,
                uParticles: particles.read.texture,
                uDt:        dt,
                uFrameSeed: frameSeed,
            });
            progAdvect.blit(particles.write);
            particles.swap();

            // 2. Symmetrize particles AFTER Pass 1 only (never symmetrize density separately)
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry('particles', { silent: true });
            }

            // 3. Pass 2: Species-overlap Gaussian density over F + ghost halo
            gl.viewport(0, 0, w, h);
            progDensity.bind();
            progDensity.setUniforms({
                ...UV_QUAD_UNI,
                uParticles:    particles.read.texture,
                uKernelRadius: Number(c.kernelRadius) || 1.75,
            });
            progDensity.blit(density);

            // 4. Pass 3: Pairwise SPH forces & integration over F + ghost halo
            const lut = activeSym ? (ctx.getFoldLut?.() || null) : null;
            gl.viewport(0, 0, w, h);
            progForce.bind();
            progForce.setUniforms({
                ...UV_QUAD_UNI,
                uParticles:       particles.read.texture,
                uDensity:         density.texture,
                uUseFoldLut:      !!lut,
                uFoldGeom:        lut ? lut.geomTex  : density.texture,
                uFoldFrame:       lut ? lut.frameTex : density.texture,
                uDt:              dt,
                uRestDensity:     Number(c.restDensity) || 0.6,
                uPressure:        Number(c.pressure) || 6.0,
                uPressureRad:     Number(c.kernelRadius) || 1.75,
                uMaxAdhesion:     Math.max(0, Number(c.maxAdhesion) || 0),
                uViscosity:       Math.max(0, Number(c.viscosity) || 0),
                uViscosity2:      Math.max(0, Number(c.viscosity2) || 0),
                uSpikeKernel:     Math.max(0, Number(c.spikeKernel) || 0),
                uSpikeRad:        Math.max(0.15, Number(c.spikeRad) || 0.6),
                uSpeciesRepulsion:Math.max(0, Number(c.speciesRepulsion) || 0),
                uSpeciesRad:      Math.max(0.25, Number(c.speciesRad) || 1.4),
                uMaxVelocity:     maxVelocity,
                uCooling:         Number(c.cooling) || 0,
                uForceClamp:      Math.max(0.05, Number(c.forceClamp) || 0.7),
                uDamping:         Math.max(0, Number(c.damping) || 0),
                uGravityMode:     SPH_GRAVITY_ID[c.gravityMode] ?? 0,
                uGravityStrength: Number(c.gravityStrength) || 0,
                uFdCenterTex:     fdCenterTex,
                uFdRadiusTex:     fdRadiusTex,
                uSymActive:       activeSym,
                uBoundaryForce:   Math.max(0, Number(c.boundaryForce) || 5.0),
                uBoundaryH:       Math.max(1.0, Number(c.boundaryH) || 5.0),
            });
            progForce.blit(particles.write);
            particles.swap();

            // 5. Sync updated Pass-3 velocities back into exterior halo before next Pass 1 & render
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry('particles', { silent: true });
            }
        }

        // 6. 5x5 smoothstep splat reconstruction into species layers + preview buffers
        ctx.syncPreviewBuffer?.();
    }

    function makeParams() {
        const c = mConfig;
        const onInfo = () => { updateRegimeInfo(); notifyChange(); };
        updateRegimeInfo();
        return {
            id:               ParamString({ obj: mIdRef,     key: 'id',               name: 'id',              tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:          ParamBool({   obj: c,          key: 'enabled',          name: 'enabled',         tooltip: 'Toggle SPH fluid solver', onChange: notifyChange }),
            preset:           ParamChoice({ obj: c,          key: 'preset',           choice: SPH_PRESET_NAMES, name: 'regime', tooltip: 'Curated SPH parameter regime', onChange: onPresetChanged }),
            regimeInfo:       ParamString({ obj: mRegimeRef, key: 'info',             name: 'symmetry',        tooltip: 'Active species symmetry & force mode', readOnly: true, serializable: false }),
            stepsCount:       ParamInt({    obj: c,          key: 'stepsCount',       min: 1, max: 6, step: 1, name: 'steps/pass', tooltip: 'SPH steps per frame', onChange: notifyChange }),
            dt:               ParamFloat({  obj: c,          key: 'dt',               min: 0.25, max: 1.5, step: 0.05, name: 'dt', tooltip: 'Time step (max_velocity = 2.0 / dt)', onChange: notifyChange }),
            restDensity:      ParamFloat({  obj: c,          key: 'restDensity',      min: 0.2, max: 1.6, step: 0.02, name: 'rest density', tooltip: 'Target equilibrium SPH density', onChange: notifyChange }),
            kernelRadius:     ParamFloat({  obj: c,          key: 'kernelRadius',     min: 0.8, max: 2.5, step: 0.05, name: 'kernel radius', tooltip: 'Gaussian density/pressure radius (default 1.75)', onChange: notifyChange }),
            pressure:         ParamFloat({  obj: c,          key: 'pressure',         min: 0.5, max: 15.0, step: 0.25, name: 'pressure', tooltip: 'Same-species EOS pressure stiffness', onChange: notifyChange }),
            maxAdhesion:      ParamFloat({  obj: c,          key: 'maxAdhesion',      min: 0.0, max: 0.6, step: 0.01, name: 'cohesion', tooltip: 'MAX_ADHESION negative pressure cohesion cap', onChange: notifyChange }),
            speciesRepulsion: ParamFloat({  obj: c,          key: 'speciesRepulsion', min: 0.0, max: 10.0, step: 0.1, name: 'immiscibility', tooltip: 'Cross-species repulsion strength f_SPEC', onChange: notifyChange }),
            speciesRad:       ParamFloat({  obj: c,          key: 'speciesRad',       min: 0.5, max: 2.5, step: 0.05, name: 'repel radius', tooltip: 'Cross-species repulsion kernel radius', onChange: notifyChange }),
            viscosity:        ParamFloat({  obj: c,          key: 'viscosity',        min: 0.0, max: 2.0, step: 0.02, name: 'viscosity', tooltip: 'Same-species linear viscosity', onChange: notifyChange }),
            viscosity2:       ParamFloat({  obj: c,          key: 'viscosity2',       min: 0.0, max: 4.0, step: 0.05, name: 'viscosity 2', tooltip: 'Same-species quadratic viscosity', onChange: notifyChange }),
            spikeKernel:      ParamFloat({  obj: c,          key: 'spikeKernel',      min: 0.0, max: 2.0, step: 0.05, name: 'core repel', tooltip: 'All-species short-range spike repulsion f_SPIK', onChange: notifyChange }),
            spikeRad:         ParamFloat({  obj: c,          key: 'spikeRad',         min: 0.25, max: 1.5, step: 0.05, name: 'core radius', tooltip: 'Core spike repulsion radius', onChange: notifyChange }),
            damping:          ParamFloat({  obj: c,          key: 'damping',          min: 0.0, max: 0.1, step: 0.002, name: 'damping', tooltip: 'Gentle linear velocity drag', onChange: notifyChange }),
            forceClamp:       ParamFloat({  obj: c,          key: 'forceClamp',       min: 0.1, max: 2.0, step: 0.05, name: 'force clamp', tooltip: 'Maximum acceleration magnitude per step', onChange: notifyChange }),
            cooling:          ParamFloat({  obj: c,          key: 'cooling',          min: 0.0, max: 0.5, step: 0.01, name: 'cooling', tooltip: 'Optional positional relaxation along force', onChange: notifyChange }),
            gravityMode:      ParamChoice({ obj: c,          key: 'gravityMode',      choice: SPH_GRAVITY_MODES, name: 'orbifold force', tooltip: 'Default off; optional G-invariant radial potential -grad(Phi(p))', onChange: onInfo }),
            gravityStrength:  ParamFloat({  obj: c,          key: 'gravityStrength',  min: 0.0, max: 0.08, step: 0.001, name: 'force strength', tooltip: 'Strength of G-invariant radial orbifold potential', onChange: onInfo }),
            splatRadius:      ParamFloat({  obj: c,          key: 'splatRadius',      min: 0.65, max: 2.8, step: 0.05, name: 'splat radius', tooltip: '5x5 smoothstep splat reconstruction radius', onChange: () => { notifyChange(); mSimCtx?.syncPreviewBuffer?.(); } }),
            splatGain:        ParamFloat({  obj: c,          key: 'splatGain',        min: 0.2, max: 3.0, step: 0.05, name: 'splat gain', tooltip: 'Density gain in reconstructed layers', onChange: () => { notifyChange(); mSimCtx?.syncPreviewBuffer?.(); } }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const sphFold  = ParamUiFolder({ name: 'SPH forces',      open: false });
        const gravFold = ParamUiFolder({ name: 'orbifold force',  open: false });
        const rndFold  = ParamUiFolder({ name: 'reconstruction',  open: false });
        return {
            preset:           p.preset,
            regimeInfo:       p.regimeInfo,
            restDensity:      p.restDensity,
            pressure:         p.pressure,
            maxAdhesion:      p.maxAdhesion,
            speciesRepulsion: p.speciesRepulsion,
            stepsCount:       p.stepsCount,
            _sphFold:         sphFold,
            dt:               sphFold.contain(p.dt),
            kernelRadius:     sphFold.contain(p.kernelRadius),
            speciesRad:       sphFold.contain(p.speciesRad),
            viscosity:        sphFold.contain(p.viscosity),
            viscosity2:       sphFold.contain(p.viscosity2),
            spikeKernel:      sphFold.contain(p.spikeKernel),
            spikeRad:         sphFold.contain(p.spikeRad),
            damping:          sphFold.contain(p.damping),
            forceClamp:       sphFold.contain(p.forceClamp),
            cooling:          sphFold.contain(p.cooling),
            _gravFold:        gravFold,
            gravityMode:      gravFold.contain(p.gravityMode),
            gravityStrength:  gravFold.contain(p.gravityStrength),
            _rndFold:         rndFold,
            splatRadius:      rndFold.contain(p.splatRadius),
            splatGain:        rndFold.contain(p.splatGain),
        };
    }

    function getBrushInfo() {
        return {
            channels:      1,
            labels:        ['rho'],
            strengthLabel: 'Mass',
            drawToolName:  'pattern.sphBrush',
            drawToolLabel: 'Use in SPH Brush (D)',
            onPick: (sample) => {
                if (!mSimCtx?.isColorSymActive?.() || !sample?.pnt) return;
                const info = mSimCtx.sampleParticleAt?.(sample.pnt);
                if (!info || !info.slots?.length) return;
                const best = info.slots.reduce((a, b) => (b.mass > a.mass ? b : a));
                mSimCtx.setActiveClass?.(best.species);
            },
            formatSample: (_vals, sample) => {
                if (!sample?.pnt) return null;
                const info = mSimCtx?.sampleParticleAt?.(sample.pnt);
                if (!info) return null;
                if (!info.slots.length) return 'empty cell';
                const parts = info.slots.map(s => {
                    const spd = Math.hypot(s.vel[0], s.vel[1]).toFixed(2);
                    return `sp${s.species + 1}:m=${s.mass}(|v|=${spd})`;
                });
                return `mass=${info.totalMass} \u00B7 ${parts.join('  ')}`;
            },
        };
    }

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'SPH simulation',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        updateRegimeInfo,
        getBrushInfo,
        getStepsCount: () => mConfig.stepsCount,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };
}

export { SPHWorker };
