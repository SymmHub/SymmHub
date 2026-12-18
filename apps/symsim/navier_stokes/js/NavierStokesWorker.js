/**
 * NavierStokesWorker.js
 *
 * ProcessingWorker: runs the 2D incompressible Navier-Stokes fractional-step
 * solver (Stam projection) in conformal orbifold coordinates on FluidContext:
 *
 *   1. Curl (vorticity)                 -> curl
 *   2. Vorticity confinement            -> velocity  (if vorticity > 0)
 *   3. Implicit Jacobi viscosity        -> velocity  (if viscosity > 0)
 *   4. Pre-projection velocity symmetry -> velocity  (when sym worker active)
 *   5. Conservative flux divergence     -> divergence
 *   6. Pressure warm-start decay        -> pressure
 *   7. Pressure Poisson Jacobi loop     -> pressure  (periodic pressure sym)
 *   8. Pressure gradient subtraction    -> velocity
 *   9. Semi-Lagrangian velocity advect  -> velocity  (with geodesic rotation)
 *  10. Semi-Lagrangian dye advect       -> all dye layers
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    initFragments,
    NS_programs,
    nsFragments,
    SIM_RESOLUTIONS,
    METRIC_MODES,
    resolveMetricParams,
} from './modules.js';

const MYNAME = 'NavierStokesWorker';
const VISCOSITY_ITERATIONS = 6;

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

function NavierStokesWorker(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    const mIdRef    = { id: options.id ?? 'NS simulation' };

    const mConfig = {
        enabled:             options.enabled             ?? true,
        simResolution:       String(options.simResolution ?? '256'),
        stepsCount:          options.stepsCount          ?? 1,
        deltaT:              options.deltaT              ?? 0.016,
        densityDissipation:  options.densityDissipation  ?? 0.15,
        velocityDissipation: options.velocityDissipation ?? 0.05,
        vorticity:           options.vorticity           ?? 8.0,
        pressure:            options.pressure            ?? 0.8,
        pressureIterations:  options.pressureIterations  ?? 20,
        pressureSymInterval: options.pressureSymInterval ?? 4,
        viscosity:           options.viscosity           ?? 0.0,
        metric:              options.metric              ?? 'auto',
        metricScale:         options.metricScale         ?? 1.0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function onSimResolutionChanged() {
        const normalized = SIM_RESOLUTIONS.includes(String(mConfig.simResolution))
            ? String(mConfig.simResolution)
            : '256';
        mConfig.simResolution = normalized;
        if (mSimCtx && typeof mSimCtx.setSimResolution === 'function') {
            mSimCtx.setSimResolution(normalized);
        }
        notifyChange();
    }

    function getMetricParams() {
        return resolveMetricParams(mGroup, mConfig.metric, mConfig.metricScale);
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx  = glCtx;
        mSimCtx = simCtx || null;
        initFragments(nsFragments);
        if (mSimCtx && typeof mSimCtx.setSimResolution === 'function') {
            mSimCtx.setSimResolution(mConfig.simResolution);
        }
    }

    function setGroup(group) {
        mGroup = group;
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const specs = [
            { builder: NS_programs, name: 'nsCurl',             label: 'Fluid Curl',          weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsVorticity',        label: 'Fluid Vorticity',     weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsDivergence',       label: 'Fluid Divergence',    weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsPressureClear',    label: 'Fluid Pressure Init', weight: 1, expectedMs: 40 },
            { builder: NS_programs, name: 'nsPressureJacobi',   label: 'Fluid Pressure',      weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsGradientSubtract', label: 'Fluid Projection',    weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsViscosity',        label: 'Fluid Viscosity',     weight: 1, expectedMs: 60 },
            { builder: NS_programs, name: 'nsAdvection',        label: 'Fluid Advection',     weight: 1, expectedMs: 80 },
        ];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            specs.push({ builder: NS_programs, name: 'nsAdvectLayers', label: 'Fluid Layer Advect', weight: 1, expectedMs: 80 });
        }
        if (mSimCtx && typeof mSimCtx.isVelLayersActive === 'function' && mSimCtx.isVelLayersActive()) {
            specs.push(
                { builder: NS_programs, name: 'nsCurlLayer',             label: 'Fluid Layer Curl',       weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsVorticityLayer',        label: 'Fluid Layer Vorticity',  weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsDivergenceLayer',       label: 'Fluid Layer Divergence', weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsPressureClearLayer',    label: 'Fluid Layer P-Init',     weight: 1, expectedMs: 40 },
                { builder: NS_programs, name: 'nsPressureJacobiLayer',   label: 'Fluid Layer Pressure',   weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsGradientSubtractLayer', label: 'Fluid Layer Projection', weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsViscosityLayer',        label: 'Fluid Layer Viscosity',  weight: 1, expectedMs: 60 },
                { builder: NS_programs, name: 'nsAdvectionLayer',        label: 'Fluid Layer Vel Advect', weight: 1, expectedMs: 80 },
            );
        }
        return specs;
    }

    // ── Phase 6B: Per-class H-symmetric velocity Stam step ───────────────────

    function processPerClassVelocity(ctx, gl, metricUni, mp, activeSym, steps, pIters, pSymEvery) {
        const c = mConfig;
        const velLayers = ctx.getVelocityLayersBuffer();
        const pLayers   = ctx.getPressureLayersBuffer();
        const divLayers = ctx.getDivergenceLayersBuffer();
        const dyeLayers = ctx.getDyeLayersBuffer();
        const vel2D     = ctx.getVelocityBuffer();
        const curl      = ctx.getCurlBuffer();
        if (!velLayers || !pLayers || !divLayers || !dyeLayers || !curl) return;

        const n = velLayers.layerCount;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        const coupling = Math.max(0, Number(cs?.velocityCoupling) || 0);

        const progCurl     = NS_programs.getProgram(gl, 'nsCurlLayer');
        const progVort     = NS_programs.getProgram(gl, 'nsVorticityLayer');
        const progDiv      = NS_programs.getProgram(gl, 'nsDivergenceLayer');
        const progClear    = NS_programs.getProgram(gl, 'nsPressureClearLayer');
        const progJacobi   = NS_programs.getProgram(gl, 'nsPressureJacobiLayer');
        const progGradSub  = NS_programs.getProgram(gl, 'nsGradientSubtractLayer');
        const progAdvect   = NS_programs.getProgram(gl, 'nsAdvectionLayer');
        const progVisc     = (c.viscosity > 0) ? NS_programs.getProgram(gl, 'nsViscosityLayer') : null;
        const progCoupling = (coupling > 0) ? NS_programs.getProgram(gl, 'nsVelocityCoupling') : null;
        const progAdvDye   = NS_programs.getProgram(gl, 'nsAdvectLayers');

        gl.disable(gl.BLEND);

        for (let step = 0; step < steps; step++) {
            // 1 & 2. Per-layer curl + vorticity confinement (reusing single scratch mCurl)
            if (c.vorticity > 0) {
                gl.viewport(0, 0, velLayers.width, velLayers.height);
                for (let k = 0; k < n; k++) {
                    progCurl.bind();
                    progCurl.setUniforms(UV_QUAD_UNI);
                    progCurl.setUniforms(metricUni);
                    progCurl.setUniforms({ uVelocity: velLayers.readTex, uLayerIndex: k });
                    progCurl.blit(curl);

                    progVort.bind();
                    progVort.setUniforms(UV_QUAD_UNI);
                    progVort.setUniforms({
                        uVelocity:     velLayers.readTex,
                        uLayerIndex:   k,
                        uCurl:         curl,
                        uCurlStrength: c.vorticity,
                        uDt:           c.deltaT,
                    });
                    progVort.blit(velLayers.writeFBOs[k]);
                }
                velLayers.swap();
            }

            // 3. Implicit Jacobi viscosity per layer
            if (c.viscosity > 0 && progVisc) {
                const velInit = ctx.ensureVelocityInitLayersBuffer ? ctx.ensureVelocityInitLayersBuffer() : null;
                if (velInit) {
                    gl.viewport(0, 0, velLayers.width, velLayers.height);
                    progClear.bind();
                    progClear.setUniforms(UV_QUAD_UNI);
                    progClear.setUniforms({ uTexture: velLayers.readTex, uValue: 1.0 });
                    for (let k = 0; k < n; k++) {
                        progClear.setUniforms({ uLayerIndex: k });
                        progClear.blit(velInit.fbos[k]);
                    }

                    const h = 2.0 / velLayers.width;
                    const alpha = (h * h) / Math.max(c.viscosity * c.deltaT, 1e-8);
                    progVisc.bind();
                    progVisc.setUniforms(UV_QUAD_UNI);
                    progVisc.setUniforms(metricUni);
                    progVisc.setUniforms({ uVelocityInit: velInit.tex, uAlpha: alpha });
                    for (let it = 0; it < VISCOSITY_ITERATIONS; it++) {
                        progVisc.setUniforms({ uVelocity: velLayers.readTex });
                        for (let k = 0; k < n; k++) {
                            progVisc.setUniforms({ uLayerIndex: k });
                            progVisc.blit(velLayers.writeFBOs[k]);
                        }
                        velLayers.swap();
                    }
                }
            }

            // 3b. Optional G-symmetric inter-layer drag coupling
            if (coupling > 0 && progCoupling) {
                const decay = Math.exp(-coupling * c.deltaT);
                gl.viewport(0, 0, velLayers.width, velLayers.height);
                progCoupling.bind();
                progCoupling.setUniforms(UV_QUAD_UNI);
                progCoupling.setUniforms({
                    uVelocityLayers: velLayers.readTex,
                    uLayerCount:     n,
                    uDecay:          decay,
                    uOutputMean:     false,
                });
                for (let k = 0; k < n; k++) {
                    progCoupling.setUniforms({ uLayerIndex: k });
                    progCoupling.blit(velLayers.writeFBOs[k]);
                }
                velLayers.swap();
            }

            // 4. Pre-projection H-symmetric velocity symmetrization (allows mirror crossing!)
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry('velocity', { silent: true });
            }

            // 5. Divergence per layer
            gl.viewport(0, 0, velLayers.width, velLayers.height);
            progDiv.bind();
            progDiv.setUniforms(UV_QUAD_UNI);
            progDiv.setUniforms(metricUni);
            progDiv.setUniforms({
                uVelocity:           velLayers.readTex,
                uReflectiveBoundary: !activeSym,
            });
            for (let k = 0; k < n; k++) {
                progDiv.setUniforms({ uLayerIndex: k });
                progDiv.blit(divLayers.fbos[k]);
            }

            // 6. Pressure warm-start decay per layer
            progClear.bind();
            progClear.setUniforms(UV_QUAD_UNI);
            progClear.setUniforms({ uTexture: pLayers.readTex, uValue: c.pressure });
            for (let k = 0; k < n; k++) {
                progClear.setUniforms({ uLayerIndex: k });
                progClear.blit(pLayers.writeFBOs[k]);
            }
            pLayers.swap();

            // 7. Pressure Poisson Jacobi solve with periodic H-symmetric pressure folding
            progJacobi.bind();
            progJacobi.setUniforms(UV_QUAD_UNI);
            progJacobi.setUniforms({ uDivergence: divLayers.tex });

            for (let i = 0; i < pIters; i++) {
                progJacobi.setUniforms({ uPressure: pLayers.readTex });
                for (let k = 0; k < n; k++) {
                    progJacobi.setUniforms({ uLayerIndex: k });
                    progJacobi.blit(pLayers.writeFBOs[k]);
                }
                pLayers.swap();

                if (activeSym && pSymEvery > 0 && ((i + 1) % pSymEvery === 0) && ctx.applySymmetry) {
                    ctx.applySymmetry('pressure', { silent: true });
                    if (i + 1 < pIters) {
                        gl.viewport(0, 0, pLayers.width, pLayers.height);
                        progJacobi.bind();
                        progJacobi.setUniforms(UV_QUAD_UNI);
                        progJacobi.setUniforms({ uDivergence: divLayers.tex });
                    }
                }
            }
            if (activeSym && ctx.applySymmetry && (pSymEvery === 0 || (pIters % pSymEvery !== 0))) {
                ctx.applySymmetry('pressure', { silent: true });
            }

            // 8. Pressure gradient subtraction per layer
            gl.viewport(0, 0, velLayers.width, velLayers.height);
            progGradSub.bind();
            progGradSub.setUniforms(UV_QUAD_UNI);
            progGradSub.setUniforms(metricUni);
            progGradSub.setUniforms({
                uPressure: pLayers.readTex,
                uVelocity: velLayers.readTex,
            });
            for (let k = 0; k < n; k++) {
                progGradSub.setUniforms({ uLayerIndex: k });
                progGradSub.blit(velLayers.writeFBOs[k]);
            }
            velLayers.swap();

            // 9. Semi-Lagrangian self-advection of each velocity layer v_k
            progAdvect.bind();
            progAdvect.setUniforms(UV_QUAD_UNI);
            progAdvect.setUniforms(metricUni);
            progAdvect.setUniforms({
                uVelocity:    velLayers.readTex,
                uSource:      velLayers.readTex,
                uDt:          c.deltaT,
                uDissipation: c.velocityDissipation,
                uIsVelocity:  true,
            });
            for (let k = 0; k < n; k++) {
                progAdvect.setUniforms({ uLayerIndex: k });
                progAdvect.blit(velLayers.writeFBOs[k]);
            }
            velLayers.swap();

            // 10. Advect each dye channel j along its own velocity layer v_j!
            gl.viewport(0, 0, dyeLayers.width, dyeLayers.height);
            progAdvDye.bind();
            progAdvDye.setUniforms(UV_QUAD_UNI);
            progAdvDye.setUniforms(metricUni);
            progAdvDye.setUniforms({
                uVelocity:       vel2D.read,
                uVelocityLayers: velLayers.readTex,
                uDyeLayers:      dyeLayers.readTex,
                uLayerCount:     dyeLayers.layerCount,
                uColorCount:     dyeLayers.colorCount || dyeLayers.layerCount,
                uUseVelLayers:   true,
                uOrbitGrid:      !!dyeLayers.orbitGrid,
                uDt:             c.deltaT,
                uDissipation:    c.densityDissipation,
            });
            for (let s = 0; s < dyeLayers.sliceCount; s++) {
                progAdvDye.setUniforms({ uSliceIndex: s });
                progAdvDye.blit(dyeLayers.writeFBOs[s]);
            }
            dyeLayers.swap();
            if (!activeSym) ctx.syncPreviewComposite?.();
        }

        // Update 2D mean velocity & curl preview so Colormap / Bumpmap / Slice Plot stay live
        ctx.syncVelocityPreview?.(mp);
    }

    // ── processing ────────────────────────────────────────────────────────────

    function process(buffer, time, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (!ctx) return;

        const gl       = mGLCtx.gl;
        const vel      = ctx.getVelocityBuffer ? ctx.getVelocityBuffer() : null;
        const curl     = ctx.getCurlBuffer ? ctx.getCurlBuffer() : null;
        const div      = ctx.getDivergenceBuffer ? ctx.getDivergenceBuffer() : null;
        const pressure = ctx.getPressureBuffer ? ctx.getPressureBuffer() : null;
        if (!vel || !curl || !div || !pressure) return;

        const c = mConfig;
        const mp = getMetricParams();
        const manualFilter = !!(ctx.usesManualFilter && ctx.usesManualFilter());
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());

        const metricUni = {
            uMetricKind:   mp.kind,
            uMetricCenter: mp.center,
            uMetricNormal: mp.normal || [0, 1],
            uMetricOffset: mp.offset || 0,
            uMetricRadius: mp.radius,
            uMetricMinMu:  mp.minMu,
            uManualFilter: manualFilter,
        };

        const steps = Math.max(1, Math.round(c.stepsCount));
        const pIters = Math.max(1, Math.round(c.pressureIterations));
        const pSymEvery = Math.max(0, Math.round(c.pressureSymInterval));

        // Phase 6B: Per-class H-symmetric velocity solver path
        if (typeof ctx.isVelLayersActive === 'function' && ctx.isVelLayersActive()) {
            processPerClassVelocity(ctx, gl, metricUni, mp, activeSym, steps, pIters, pSymEvery);
            return;
        }

        const progCurl     = NS_programs.getProgram(gl, 'nsCurl');
        const progVort     = NS_programs.getProgram(gl, 'nsVorticity');
        const progDiv      = NS_programs.getProgram(gl, 'nsDivergence');
        const progClear    = NS_programs.getProgram(gl, 'nsPressureClear');
        const progJacobi   = NS_programs.getProgram(gl, 'nsPressureJacobi');
        const progGradSub  = NS_programs.getProgram(gl, 'nsGradientSubtract');
        const progAdvect   = NS_programs.getProgram(gl, 'nsAdvection');
        const progVisc     = (c.viscosity > 0) ? NS_programs.getProgram(gl, 'nsViscosity') : null;

        gl.disable(gl.BLEND);

        for (let step = 0; step < steps; step++) {
            // 1. Curl (vorticity)
            gl.viewport(0, 0, vel.width, vel.height);
            progCurl.bind();
            progCurl.setUniforms(UV_QUAD_UNI);
            progCurl.setUniforms(metricUni);
            progCurl.setUniforms({ uVelocity: vel.read });
            progCurl.blit(curl);

            // 2. Vorticity confinement
            if (c.vorticity > 0) {
                progVort.bind();
                progVort.setUniforms(UV_QUAD_UNI);
                progVort.setUniforms({
                    uVelocity:     vel.read,
                    uCurl:         curl,
                    uCurlStrength: c.vorticity,
                    uDt:           c.deltaT,
                });
                progVort.blit(vel.write);
                vel.swap();
            }

            // 3. Implicit Jacobi viscosity (unconditionally stable)
            if (c.viscosity > 0 && progVisc) {
                const velInit = ctx.ensureVelocityInitBuffer ? ctx.ensureVelocityInitBuffer() : null;
                if (velInit) {
                    // Copy velocity.read into velocityInit
                    progClear.bind();
                    progClear.setUniforms(UV_QUAD_UNI);
                    progClear.setUniforms({ uTexture: vel.read, uValue: 1.0 });
                    progClear.blit(velInit);

                    const h = 2.0 / vel.width;
                    const alpha = (h * h) / Math.max(c.viscosity * c.deltaT, 1e-8);
                    progVisc.bind();
                    progVisc.setUniforms(UV_QUAD_UNI);
                    progVisc.setUniforms(metricUni);
                    progVisc.setUniforms({ uVelocityInit: velInit, uAlpha: alpha });
                    for (let k = 0; k < VISCOSITY_ITERATIONS; k++) {
                        progVisc.setUniforms({ uVelocity: vel.read });
                        progVisc.blit(vel.write);
                        vel.swap();
                    }
                }
            }

            // 4. Pre-projection velocity symmetrization
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry('velocity', { silent: true });
            }

            // 5. Divergence (reflective box walls only when symmetry is off)
            gl.viewport(0, 0, vel.width, vel.height);
            progDiv.bind();
            progDiv.setUniforms(UV_QUAD_UNI);
            progDiv.setUniforms(metricUni);
            progDiv.setUniforms({
                uVelocity:           vel.read,
                uReflectiveBoundary: !activeSym,
            });
            progDiv.blit(div);

            // 6. Pressure warm-start decay
            progClear.bind();
            progClear.setUniforms(UV_QUAD_UNI);
            progClear.setUniforms({
                uTexture: pressure.read,
                uValue:   c.pressure,
            });
            progClear.blit(pressure.write);
            pressure.swap();

            // 7. Pressure Poisson Jacobi solve with periodic orbifold symmetry
            progJacobi.bind();
            progJacobi.setUniforms(UV_QUAD_UNI);
            progJacobi.setUniforms({ uDivergence: div });

            for (let i = 0; i < pIters; i++) {
                progJacobi.setUniforms({ uPressure: pressure.read });
                progJacobi.blit(pressure.write);
                pressure.swap();

                if (activeSym && pSymEvery > 0 && ((i + 1) % pSymEvery === 0) && ctx.applySymmetry) {
                    ctx.applySymmetry('pressure', { silent: true });
                    if (i + 1 < pIters) {
                        gl.viewport(0, 0, pressure.width, pressure.height);
                        progJacobi.bind();
                        progJacobi.setUniforms(UV_QUAD_UNI);
                        progJacobi.setUniforms({ uDivergence: div });
                    }
                }
            }
            if (activeSym && ctx.applySymmetry && (pSymEvery === 0 || (pIters % pSymEvery !== 0))) {
                ctx.applySymmetry('pressure', { silent: true });
            }

            // 8. Pressure gradient subtraction
            gl.viewport(0, 0, vel.width, vel.height);
            progGradSub.bind();
            progGradSub.setUniforms(UV_QUAD_UNI);
            progGradSub.setUniforms(metricUni);
            progGradSub.setUniforms({
                uPressure: pressure.read,
                uVelocity: vel.read,
            });
            progGradSub.blit(vel.write);
            vel.swap();

            // 9. Semi-Lagrangian velocity advection (with geodesic rotation on curved metrics)
            progAdvect.bind();
            progAdvect.setUniforms(UV_QUAD_UNI);
            progAdvect.setUniforms(metricUni);
            progAdvect.setUniforms({
                uVelocity:    vel.read,
                uSource:      vel.read,
                uDt:          c.deltaT,
                uDissipation: c.velocityDissipation,
                uIsVelocity:  true,
            });
            progAdvect.blit(vel.write);
            vel.swap();

            // 10. Semi-Lagrangian dye advection (packed color-symmetry layers or plain RGBA)
            if (typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
                const dyeLayers = ctx.getDyeLayersBuffer();
                const progAdvectLayers = NS_programs.getProgram(gl, 'nsAdvectLayers');
                gl.viewport(0, 0, dyeLayers.width, dyeLayers.height);
                progAdvectLayers.bind();
                progAdvectLayers.setUniforms(UV_QUAD_UNI);
                progAdvectLayers.setUniforms(metricUni);
                progAdvectLayers.setUniforms({
                    uVelocity:       vel.read,
                    uVelocityLayers: ctx.ensureDummyArrayTex ? ctx.ensureDummyArrayTex() : dyeLayers.readTex,
                    uDyeLayers:      dyeLayers.readTex,
                    uLayerCount:     dyeLayers.layerCount,
                    uColorCount:     dyeLayers.colorCount || dyeLayers.layerCount,
                    uUseVelLayers:   false,
                    uOrbitGrid:      !!dyeLayers.orbitGrid,
                    uDt:             c.deltaT,
                    uDissipation:    c.densityDissipation,
                });
                for (let s = 0; s < dyeLayers.sliceCount; s++) {
                    progAdvectLayers.setUniforms({ uSliceIndex: s });
                    progAdvectLayers.blit(dyeLayers.writeFBOs[s]);
                }
                dyeLayers.swap();
                if (!activeSym) ctx.syncPreviewComposite?.();
            } else if (typeof ctx.forEachDyeLayer === 'function') {
                ctx.forEachDyeLayer((dyeBuf) => {
                    gl.viewport(0, 0, dyeBuf.width, dyeBuf.height);
                    progAdvect.bind();
                    progAdvect.setUniforms(UV_QUAD_UNI);
                    progAdvect.setUniforms(metricUni);
                    progAdvect.setUniforms({
                        uVelocity:    vel.read,
                        uSource:      dyeBuf.read,
                        uDt:          c.deltaT,
                        uDissipation: c.densityDissipation,
                        uIsVelocity:  false,
                    });
                    progAdvect.blit(dyeBuf.write);
                    dyeBuf.swap();
                });
            } else if (buffer) {
                gl.viewport(0, 0, buffer.width, buffer.height);
                progAdvect.bind();
                progAdvect.setUniforms(UV_QUAD_UNI);
                progAdvect.setUniforms(metricUni);
                progAdvect.setUniforms({
                    uVelocity:    vel.read,
                    uSource:      buffer.read,
                    uDt:          c.deltaT,
                    uDissipation: c.densityDissipation,
                    uIsVelocity:  false,
                });
                progAdvect.blit(buffer.write);
                buffer.swap();
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:                  ParamString({ obj: mIdRef, key: 'id',                  name: 'id',             tooltip: 'Worker identifier name',         onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:             ParamBool({   obj: c,      key: 'enabled',             name: 'enabled',        tooltip: 'Toggle Navier-Stokes solver',    onChange: oc }),
            simResolution:       ParamChoice({ obj: c,      key: 'simResolution',       choice: SIM_RESOLUTIONS, name: 'velocity grid', tooltip: 'Velocity and pressure size', onChange: onSimResolutionChanged }),
            stepsCount:          ParamInt({    obj: c,      key: 'stepsCount',          min: 1,     max: 20,    step: 1,     name: 'steps/pass',     tooltip: 'Solver substeps per pass',       onChange: oc }),
            deltaT:              ParamFloat({  obj: c,      key: 'deltaT',              min: 0.001, max: 0.1,   step: 0.001, name: 'time step',      tooltip: 'Simulation time step dt',        onChange: oc }),
            densityDissipation:  ParamFloat({  obj: c,      key: 'densityDissipation',  min: 0.0,   max: 4.0,   step: 0.01,  name: 'dye fade',       tooltip: 'Dye density decay rate',         onChange: oc }),
            velocityDissipation: ParamFloat({  obj: c,      key: 'velocityDissipation', min: 0.0,   max: 4.0,   step: 0.01,  name: 'vel damping',    tooltip: 'Velocity drag decay rate',       onChange: oc }),
            vorticity:           ParamFloat({  obj: c,      key: 'vorticity',           min: 0.0,   max: 50.0,  step: 0.1,   name: 'vorticity',      tooltip: 'Vorticity confinement swirl',    onChange: oc }),
            viscosity:           ParamFloat({  obj: c,      key: 'viscosity',           min: 0.0,   max: 2.0,   step: 0.001, name: 'viscosity',      tooltip: 'Implicit velocity diffusion',    onChange: oc }),
            pressure:            ParamFloat({  obj: c,      key: 'pressure',            min: 0.0,   max: 1.0,   step: 0.01,  name: 'pressure keep',  tooltip: 'Warm-start pressure retention',  onChange: oc }),
            pressureIterations:  ParamInt({    obj: c,      key: 'pressureIterations',  min: 1,     max: 60,    step: 1,     name: 'pressure iters', tooltip: 'Jacobi solver iterations',       onChange: oc }),
            pressureSymInterval: ParamInt({    obj: c,      key: 'pressureSymInterval', min: 0,     max: 60,    step: 1,     name: 'sym interval',   tooltip: 'Pressure symmetrize cadence',    onChange: oc }),
            metric:              ParamChoice({ obj: c,      key: 'metric',              choice: METRIC_MODES,   name: 'metric', tooltip: 'Conformal surface geometry', onChange: oc }),
            metricScale:         ParamFloat({  obj: c,      key: 'metricScale',         min: 0.05,  max: 10.0,  step: 0.01,  name: 'metric scale',   tooltip: 'Curved metric radius scale',     onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const dissRow    = ParamUiRow({ name: 'fade', tooltip: 'Dye fade & velocity damping' });
        const solverFold = ParamUiFolder({ name: 'solver & pressure', open: false });
        const metricFold = ParamUiFolder({ name: 'conformal metric',  open: false });
        return {
            simResolution:       p.simResolution,
            vorticity:           p.vorticity,
            _dissRow:            dissRow,
            densityDissipation:  dissRow.contain(p.densityDissipation,  { label: 'dye', tooltip: 'Dye density fade rate' }),
            velocityDissipation: dissRow.contain(p.velocityDissipation, { label: 'vel', tooltip: 'Velocity drag damping rate' }),
            viscosity:           p.viscosity,
            stepsCount:          p.stepsCount,
            _solverFold:         solverFold,
            deltaT:              solverFold.contain(p.deltaT),
            pressure:            solverFold.contain(p.pressure),
            pressureIterations:  solverFold.contain(p.pressureIterations),
            pressureSymInterval: solverFold.contain(p.pressureSymInterval),
            _metricFold:         metricFold,
            metric:              metricFold.contain(p.metric),
            metricScale:         metricFold.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      4,
            labels:        ['R', 'G', 'B', 'A'],
            drawToolName:  'pattern.splat',
            drawToolLabel: 'Use in Splat (D)',
            onPick: (sample) => {
                if (!mSimCtx || !mSimCtx.isColorSymActive || !mSimCtx.isColorSymActive() || !sample?.pnt) return;
                const classes = mSimCtx.sampleDyeLayersAt?.(sample.pnt);
                if (!Array.isArray(classes) || classes.length === 0) return;
                let bestIdx = 0;
                for (let i = 1; i < classes.length; i++) {
                    if (classes[i] > classes[bestIdx]) bestIdx = i;
                }
                if (classes[bestIdx] > 0.005) {
                    mSimCtx.setActivePaintClass?.(bestIdx);
                }
            },
            formatSample:  (vals, sample) => {
                const vel = (mSimCtx && sample && sample.pnt && typeof mSimCtx.sampleVelocityAt === 'function')
                    ? mSimCtx.sampleVelocityAt(sample.pnt)
                    : null;
                const velStr = vel
                    ? `  \u00B7  Vel(${vel[0].toFixed(2)}, ${vel[1].toFixed(2)}, |v|=${Math.hypot(vel[0], vel[1]).toFixed(2)})`
                    : '';

                if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive() && sample?.pnt) {
                    const classes = mSimCtx.sampleDyeLayersAt?.(sample.pnt);
                    if (Array.isArray(classes) && classes.length > 0) {
                        let bestIdx = 0;
                        for (let i = 1; i < classes.length; i++) {
                            if (classes[i] > classes[bestIdx]) bestIdx = i;
                        }
                        const ranked = classes
                            .map((v, i) => ({ i, v }))
                            .filter(x => x.v > 0.01)
                            .sort((a, b) => b.v - a.v)
                            .slice(0, 3)
                            .map(x => `c${x.i}:${x.v.toFixed(2)}`)
                            .join(' ');
                        const clsStr = ranked
                            ? `Class ${bestIdx} [${ranked}]`
                            : `Class ${bestIdx} [0.00]`;
                        return clsStr + velStr;
                    }
                }

                const r = vals?.[0] ?? 0;
                const g = vals?.[1] ?? 0;
                const b = vals?.[2] ?? 0;
                const a = vals?.[3] ?? 0;
                return `Dye(${r.toFixed(2)}, ${g.toFixed(2)}, ${b.toFixed(2)}, a=${a.toFixed(2)})${velStr}`;
            },
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        setGroup,
        getRequiredPrograms,
        getMetricParams,
        getBrushInfo,
        getId:          () => mIdRef.id,
        setId:          (id) => { mIdRef.id = id; },
        setOnIdChange:  (fn) => { mOnIdChange = fn; },
        setOnChange:    (fn) => { mOnChange = fn; },
        getName:        () => mIdRef.id || 'NS simulation',
        getClassName:   () => MYNAME,
        getParams,
        getPanelParams,
        getStepsCount:  () => mConfig.stepsCount,
        get enabled()   { return !!mConfig.enabled; },
        process,
    };

} // NavierStokesWorker

export { NavierStokesWorker };
