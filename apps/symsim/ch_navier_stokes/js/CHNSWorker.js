/**
 * CHNSWorker.js
 *
 * ProcessingWorker: runs the operator-split Cahn-Hilliard–Navier-Stokes solver
 * (Proposal #8) with a shared G-symmetric incompressible velocity field and N
 * mass-conserving phase concentrations c_0..c_{N-1} (or binary (c, mu) when
 * colorMode === 'off').
 *
 * Per fluid step (stepsCount times per pass):
 *   1. CH Pass 1 (chnsMuLayers / chnsMuScalar): compute chemical potential mu_k
 *   2. Single mu-halo symmetrization (reused by BOTH Korteweg & CH Pass 2)
 *   3. Form A Korteweg capillary force (chnsKortewegLayers / chnsKortewegScalar):
 *        f_cap = -sigma * mu(p) * sum_k c_k * grad_Euc_px(mu_k)  -> velocity
 *   4. Incompressible projection:
 *        curl -> vorticity confinement -> implicit viscosity -> sym(velocity)
 *        -> divergence -> Jacobi pressure (periodic sym) -> gradient subtract
 *   5. Semi-Lagrangian velocity advection (with geodesic rotation on H^2/S^2)
 *   6. Semi-Lagrangian phase advection (NO zero-clamp, [-1.5, 2.5] clamp) -> sym
 *   7. chSubsteps Cahn-Hilliard diffusion substeps:
 *        mu -> sym(mu) -> dc_k/dt = M * Delta_g (mu_k - mean(mu)) -> sym
 *   8. Update curl & composite preview buffer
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
    CHNS_programs,
    chnsFragments,
    CHNS_SIM_RESOLUTIONS,
    METRIC_MODES,
    resolveMetricParams,
} from './modules.js';

const MYNAME = 'CHNSWorker';
const VISCOSITY_ITERATIONS = 6;

const UV_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    0.5,
    u_rotation: 0.0,
    u_center:   [0.5, 0.5],
};

export const CHNS_REGIME_PRESETS = {
    'NRCH Self-Stirring Droplets (Z_N)': { sigma: 6.0, chi: 0.68, alphaNr: 0.55, epsilon: 1.05, mobility: 1.0, chDeltaT: 0.012, chSubsteps: 4, deltaT: 0.016, vorticity: 0.5, viscosity: 0.025, velocityDissipation: 0.12 },
    'Rayleigh-Plateau Pinch-Off (S_N)':  { sigma: 8.5, chi: 0.80, alphaNr: 0.00, epsilon: 1.00, mobility: 1.0, chDeltaT: 0.012, chSubsteps: 4, deltaT: 0.016, vorticity: 0.0, viscosity: 0.020, velocityDissipation: 0.08 },
    'Capillary Droplet Coalescence (S_N)':{ sigma: 7.5, chi: 0.78, alphaNr: 0.00, epsilon: 1.05, mobility: 1.0, chDeltaT: 0.012, chSubsteps: 4, deltaT: 0.016, vorticity: 0.2, viscosity: 0.025, velocityDissipation: 0.08 },
    'Spinodal Emulsion Under Shear (S_N)':{ sigma: 4.5, chi: 0.60, alphaNr: 0.00, epsilon: 1.05, mobility: 1.0, chDeltaT: 0.012, chSubsteps: 4, deltaT: 0.016, vorticity: 2.0, viscosity: 0.015, velocityDissipation: 0.04 },
    'Triple-Junction Foam Stirring (S_N)':{ sigma: 6.5, chi: 0.90, alphaNr: 0.00, epsilon: 0.95, mobility: 1.0, chDeltaT: 0.011, chSubsteps: 4, deltaT: 0.016, vorticity: 1.5, viscosity: 0.020, velocityDissipation: 0.08 },
    'Binary Surface-Tension Fluid (N=1/2)':{ sigma: 7.0, chi: 0.00, alphaNr: 0.00, epsilon: 1.00, mobility: 1.0, chDeltaT: 0.018, chSubsteps: 4, deltaT: 0.016, vorticity: 0.4, viscosity: 0.020, velocityDissipation: 0.08 },
};

export const CHNS_PRESET_NAMES = Object.keys(CHNS_REGIME_PRESETS);

function CHNSWorker(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = options.simCtx || null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    const mIdRef    = { id: options.id ?? 'CH-NS simulation' };
    const mRegimeRef = { info: '' };

    const mConfig = {
        enabled:             options.enabled             ?? true,
        preset:              options.preset              ?? CHNS_PRESET_NAMES[0],
        simResolution:       String(options.simResolution ?? '256'),
        stepsCount:          options.stepsCount          ?? 2,
        deltaT:              options.deltaT              ?? 0.016,
        sigma:               options.sigma               ?? 6.0,
        maxCapillaryDV:      options.maxCapillaryDV      ?? 1.5,
        chi:                 options.chi                 ?? 0.68,
        alphaNr:             options.alphaNr             ?? 0.55,
        epsilon:             options.epsilon             ?? 1.05,
        mobility:            options.mobility            ?? 1.0,
        chDeltaT:            options.chDeltaT            ?? 0.012,
        chSubsteps:          options.chSubsteps          ?? 4,
        symInterval:         options.symInterval         ?? 1,
        useLaplas9:          options.useLaplas9          ?? true,
        velocityDissipation: options.velocityDissipation ?? 0.12,
        vorticity:           options.vorticity           ?? 0.5,
        viscosity:           options.viscosity           ?? 0.025,
        pressure:            options.pressure            ?? 0.8,
        pressureIterations:  options.pressureIterations  ?? 20,
        pressureSymInterval: options.pressureSymInterval ?? 4,
        metric:              options.metric              ?? 'auto',
        metricScale:         options.metricScale         ?? 1.0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function updateRegimeInfo(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        const sig = Number(mConfig.sigma) || 0;
        if (!state || !state.active) {
            mRegimeRef.info = `N=1 binary CH-NS \u00B7 \u03C3=${sig.toFixed(1)}, \u03B5=${Number(mConfig.epsilon).toFixed(2)}`;
        } else {
            const chi = Number(mConfig.chi) || 0;
            const rawA = Number(mConfig.alphaNr) || 0;
            const effA = (state.isCyclic && state.n >= 3) ? rawA : 0;
            const symTag = (Math.abs(effA) > 1e-6) ? `Z_${state.n} NRCH` : `S_${state.n}`;
            let gateNote = '';
            if (Math.abs(rawA) > 1e-6 && state.n < 3) gateNote = ' (\u03B1_nr=0 for N=2)';
            else if (Math.abs(rawA) > 1e-6 && !state.isCyclic) gateNote = ' (\u03B1_nr gated: non-cyclic)';
            mRegimeRef.info = `${symTag} + G-vel \u00B7 \u03C3=${sig.toFixed(1)}, \u03C7=${chi.toFixed(2)}, \u03B1=${effA.toFixed(2)}${gateNote}`;
        }
        mParams?.regimeInfo?.updateDisplay?.();
    }

    function resolveMetric() {
        const c = mConfig;
        if (c.metric && c.metric !== 'auto') {
            return { mp: resolveMetricParams(mGroup, c.metric, c.metricScale), useOrb: true };
        }
        const gScale = Number.isFinite(Number(c.metricScale)) ? Number(c.metricScale) : 1.0;
        const useScaledEuc = Math.abs(gScale - 1.0) > 1e-6;
        return { mp: resolveMetricParams(mGroup, 'euclidean', useScaledEuc ? gScale : 1.0), useOrb: useScaledEuc };
    }

    function onSimResolutionChanged() {
        const normalized = CHNS_SIM_RESOLUTIONS.includes(String(mConfig.simResolution))
            ? String(mConfig.simResolution)
            : '256';
        mConfig.simResolution = normalized;
        mSimCtx?.setSimResolution?.(normalized);
        notifyChange();
    }

    function onPresetChanged() {
        const p = CHNS_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            params.sigma.setValue(p.sigma);
            params.chi.setValue(p.chi);
            params.alphaNr.setValue(p.alphaNr);
            params.epsilon.setValue(p.epsilon);
            params.mobility.setValue(p.mobility);
            params.chDeltaT.setValue(p.chDeltaT);
            params.chSubsteps.setValue(p.chSubsteps);
            params.deltaT.setValue(p.deltaT);
            params.vorticity.setValue(p.vorticity);
            params.viscosity.setValue(p.viscosity);
            params.velocityDissipation.setValue(p.velocityDissipation);
        }
        updateRegimeInfo();
        notifyChange();
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(chnsFragments);
        mSimCtx?.setSimResolution?.(mConfig.simResolution);
        updateRegimeInfo();
    }

    function setGroup(group) {
        mGroup = group;
        mSimCtx?.setMetricParams?.(resolveMetric().mp);
        updateRegimeInfo();
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const specs = [
            { builder: CHNS_programs, name: 'chnsCurl',             label: 'CH-NS Curl',             weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsVorticity',        label: 'CH-NS Vorticity',        weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsDivergence',       label: 'CH-NS Divergence',       weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsPressureClear',    label: 'CH-NS Pressure Init',    weight: 1, expectedMs: 40 },
            { builder: CHNS_programs, name: 'chnsPressureJacobi',   label: 'CH-NS Pressure',         weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsGradientSubtract', label: 'CH-NS Projection',       weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsViscosity',        label: 'CH-NS Viscosity',        weight: 1, expectedMs: 60 },
            { builder: CHNS_programs, name: 'chnsAdvection',        label: 'CH-NS Vel Advect',       weight: 1, expectedMs: 80 },
            { builder: CHNS_programs, name: 'chnsMuScalar',         label: 'CH-NS Binary Potential', weight: 1, expectedMs: 90 },
            { builder: CHNS_programs, name: 'chnsStepScalar',       label: 'CH-NS Binary Step',      weight: 1, expectedMs: 90 },
            { builder: CHNS_programs, name: 'chnsKortewegScalar',   label: 'CH-NS Binary Korteweg',  weight: 1, expectedMs: 80 },
            { builder: CHNS_programs, name: 'chnsAdvectScalar',     label: 'CH-NS Binary Advect',    weight: 1, expectedMs: 70 },
        ];
        if (mSimCtx?.isColorSymActive?.()) {
            specs.push(
                { builder: CHNS_programs, name: 'chnsMuLayers',       label: 'CH-NS Phase Potential', weight: 1, expectedMs: 140 },
                { builder: CHNS_programs, name: 'chnsStepLayers',     label: 'CH-NS Phase Step',      weight: 1, expectedMs: 140 },
                { builder: CHNS_programs, name: 'chnsKortewegLayers', label: 'CH-NS Korteweg Force',  weight: 1, expectedMs: 100 },
                { builder: CHNS_programs, name: 'chnsAdvectLayers',   label: 'CH-NS Phase Advect',    weight: 1, expectedMs: 80 },
            );
        }
        return specs;
    }

    // ── Shared helpers for mu pass ────────────────────────────────────────────

    function computeMuPass(ctx, gl, colorOn, buffer, baseChUni, metricUni, metricTex) {
        if (colorOn) {
            const layers = ctx.getLayersBuffer();
            const muBuf  = ctx.getMuLayersBuffer();
            const muProg = CHNS_programs.getProgram(gl, 'chnsMuLayers');
            if (!layers || !muBuf || !muProg) return;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, muBuf.width, muBuf.height);
            muProg.bind();
            muProg.setUniforms(baseChUni);
            muProg.setUniforms(metricUni);
            for (let s = 0; s < layers.sliceCount; s++) {
                muProg.setUniforms({
                    uPhaseLayers: layers.readTex,
                    uSliceIndex:  s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                muProg.blit(muBuf.writeFBOs[s]);
            }
            muBuf.swap();
        } else if (buffer) {
            const muProg = CHNS_programs.getProgram(gl, 'chnsMuScalar');
            if (!muProg) return;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            muProg.bind();
            muProg.setUniforms(baseChUni);
            muProg.setUniforms(metricUni);
            muProg.setUniforms({
                uSource: buffer.read,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            muProg.blit(buffer.write);
            buffer.swap();
        }
    }

    // ── Operator-Split CH–NS Step ─────────────────────────────────────────────

    function process(buffer, _time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        if (!ctx) return;

        const gl       = mGLCtx.gl;
        const vel      = ctx.getVelocityBuffer?.();
        const curl     = ctx.getCurlBuffer?.();
        const div      = ctx.getDivergenceBuffer?.();
        const pressure = ctx.getPressureBuffer?.();
        if (!vel || !curl || !div || !pressure) return;

        const c = mConfig;
        const { mp, useOrb } = resolveMetric();
        ctx.setMetricParams?.(mp);
        const metricTex = ctx.getMetricTexture?.() || null;
        const metricUni = ctx.metricUniforms ? ctx.metricUniforms(mp) : {
            uMetricKind:   mp.kind,
            uMetricCenter: mp.center,
            uMetricNormal: mp.normal || [0, 1],
            uMetricOffset: mp.offset || 0,
            uMetricRadius: mp.radius,
            uMetricGain:   mp.gain ?? 1.0,
            uMetricMinMu:  mp.minMu,
            uManualFilter: !!(ctx.usesManualFilter?.()),
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        };

        const colorOn    = !!(ctx.isColorSymActive?.());
        const layers     = colorOn ? ctx.getLayersBuffer?.() : null;
        const muBuf      = colorOn ? ctx.getMuLayersBuffer?.() : null;
        const cs         = colorOn ? ctx.getColorSymState?.() : null;
        if (colorOn && (!layers || !muBuf || !cs)) return;

        const activeSym  = !!(ctx.hasActiveSymmetrization?.());
        const steps      = Math.max(1, Math.round(c.stepsCount));
        const chSubsteps = Math.max(0, Math.round(c.chSubsteps));
        const pIters     = Math.max(1, Math.round(c.pressureIterations));
        const pSymEvery  = Math.max(0, Math.round(c.pressureSymInterval));
        const symEvery   = Math.max(0, Math.round(c.symInterval));

        const effAlpha = (colorOn && cs.isCyclic && layers.layerCount >= 3) ? (Number(c.alphaNr) || 0.0) : 0.0;
        const effChi   = Number.isFinite(Number(c.chi)) ? Math.max(0.0, Number(c.chi)) : 0.68;
        const effEps   = Number.isFinite(Number(c.epsilon)) ? Math.max(0.1, Number(c.epsilon)) : 1.05;
        const effMob   = Number.isFinite(Number(c.mobility)) ? Math.max(0.0, Number(c.mobility)) : 1.0;
        const effChDt  = Number.isFinite(Number(c.chDeltaT)) ? Math.max(0.0005, Number(c.chDeltaT)) : 0.012;
        const effSig   = Number.isFinite(Number(c.sigma)) ? Number(c.sigma) : 6.0;
        const effDt    = Number.isFinite(Number(c.deltaT)) ? Math.max(0.0005, Number(c.deltaT)) : 0.016;
        const maxDv    = Number.isFinite(Number(c.maxCapillaryDV)) ? Math.max(0.05, Number(c.maxCapillaryDV)) : 1.5;

        const chW = colorOn ? layers.width : (buffer?.width || 256);
        const chH = colorOn ? layers.height : (buffer?.height || 256);
        const baseChUni = {
            ...UV_QUAD_UNI,
            u_aspect:           chH / chW,
            uEpsilon:           effEps,
            uChi:               effChi,
            uAlphaNr:           effAlpha,
            uUseLaplas9:        !!c.useLaplas9,
            uUseOrbifoldMetric: useOrb,
            ...(colorOn ? { uLayerCount: layers.layerCount, uSliceCount: layers.sliceCount } : {}),
        };

        const progKort     = CHNS_programs.getProgram(gl, colorOn ? 'chnsKortewegLayers' : 'chnsKortewegScalar');
        const progCurl     = CHNS_programs.getProgram(gl, 'chnsCurl');
        const progVort     = CHNS_programs.getProgram(gl, 'chnsVorticity');
        const progDiv      = CHNS_programs.getProgram(gl, 'chnsDivergence');
        const progClear    = CHNS_programs.getProgram(gl, 'chnsPressureClear');
        const progJacobi   = CHNS_programs.getProgram(gl, 'chnsPressureJacobi');
        const progGradSub  = CHNS_programs.getProgram(gl, 'chnsGradientSubtract');
        const progAdvect   = CHNS_programs.getProgram(gl, 'chnsAdvection');
        const progAdvPhase = CHNS_programs.getProgram(gl, colorOn ? 'chnsAdvectLayers' : 'chnsAdvectScalar');
        const progStep     = CHNS_programs.getProgram(gl, colorOn ? 'chnsStepLayers' : 'chnsStepScalar');
        const progVisc     = (c.viscosity > 0) ? CHNS_programs.getProgram(gl, 'chnsViscosity') : null;

        gl.disable(gl.BLEND);

        for (let step = 0; step < steps; step++) {
            // 1. CH Pass 1: chemical potential mu_k from current c_k
            computeMuPass(ctx, gl, colorOn, buffer, baseChUni, metricUni, metricTex);

            // 2. Single mu-halo symmetrization (reused by Korteweg & CH Pass 2)
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry(colorOn ? 'mu' : 'scalar', { silent: true });
            }

            // 3. Strictly S_N-invariant Korteweg capillary force -> shared G velocity
            if (Math.abs(effSig) > 1e-8 && progKort) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, vel.width, vel.height);
                progKort.bind();
                progKort.setUniforms(UV_QUAD_UNI);
                progKort.setUniforms(metricUni);
                progKort.setUniforms({
                    uVelocity:          vel.read,
                    uSigma:             effSig,
                    uDt:                effDt,
                    uEpsilon:           effEps,
                    uMaxDeltaV:         maxDv,
                    uUseOrbifoldMetric: useOrb,
                    ...(colorOn ? {
                        uPhaseLayers: layers.readTex,
                        uMuLayers:    muBuf.readTex,
                        uLayerCount:  layers.layerCount,
                        uSliceCount:  layers.sliceCount,
                        uChi:         effChi,
                    } : {
                        uSource: buffer.read,
                    }),
                });
                progKort.blit(vel.write);
                vel.swap();
            }

            // 4a. Vorticity & confinement
            gl.viewport(0, 0, vel.width, vel.height);
            progCurl.bind();
            progCurl.setUniforms(UV_QUAD_UNI);
            progCurl.setUniforms(metricUni);
            progCurl.setUniforms({ uVelocity: vel.read });
            progCurl.blit(curl);

            if (c.vorticity > 0) {
                progVort.bind();
                progVort.setUniforms(UV_QUAD_UNI);
                progVort.setUniforms({
                    uVelocity:     vel.read,
                    uCurl:         curl,
                    uCurlStrength: c.vorticity,
                    uDt:           effDt,
                });
                progVort.blit(vel.write);
                vel.swap();
            }

            // 4b. Implicit Jacobi viscosity (damps high-k capillary ringing)
            if (c.viscosity > 0 && progVisc) {
                const velInit = ctx.ensureVelocityInitBuffer?.();
                if (velInit) {
                    progClear.bind();
                    progClear.setUniforms(UV_QUAD_UNI);
                    progClear.setUniforms({ uTexture: vel.read, uValue: 1.0 });
                    progClear.blit(velInit);

                    const h = 2.0 / vel.width;
                    const alpha = (h * h) / Math.max(c.viscosity * effDt, 1e-8);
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

            // 4c. Pre-projection G-symmetric velocity fold
            if (activeSym && ctx.applySymmetry) {
                ctx.applySymmetry('velocity', { silent: true });
            }

            // 4d. Conservative divergence & Jacobi pressure projection
            gl.viewport(0, 0, vel.width, vel.height);
            progDiv.bind();
            progDiv.setUniforms(UV_QUAD_UNI);
            progDiv.setUniforms(metricUni);
            progDiv.setUniforms({
                uVelocity:           vel.read,
                uReflectiveBoundary: !activeSym,
            });
            progDiv.blit(div);

            progClear.bind();
            progClear.setUniforms(UV_QUAD_UNI);
            progClear.setUniforms({ uTexture: pressure.read, uValue: c.pressure });
            progClear.blit(pressure.write);
            pressure.swap();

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

            // 5. Semi-Lagrangian velocity advection (with geodesic rotation on H^2/S^2)
            progAdvect.bind();
            progAdvect.setUniforms(UV_QUAD_UNI);
            progAdvect.setUniforms(metricUni);
            progAdvect.setUniforms({
                uVelocity:    vel.read,
                uSource:      vel.read,
                uDt:          effDt,
                uDissipation: c.velocityDissipation,
                uIsVelocity:  true,
            });
            progAdvect.blit(vel.write);
            vel.swap();

            // 6. Semi-Lagrangian phase advection (NO zero-clamp -> preserves mass!)
            if (colorOn && progAdvPhase) {
                gl.viewport(0, 0, layers.width, layers.height);
                progAdvPhase.bind();
                progAdvPhase.setUniforms(UV_QUAD_UNI);
                progAdvPhase.setUniforms(metricUni);
                progAdvPhase.setUniforms({
                    uVelocity:    vel.read,
                    uPhaseLayers: layers.readTex,
                    uLayerCount:  layers.layerCount,
                    uDt:          effDt,
                });
                for (let s = 0; s < layers.sliceCount; s++) {
                    progAdvPhase.setUniforms({ uSliceIndex: s });
                    progAdvPhase.blit(layers.writeFBOs[s]);
                }
                layers.swap();
                if (activeSym && ctx.applySymmetry) {
                    ctx.applySymmetry('layers', { silent: true });
                }
            } else if (!colorOn && buffer && progAdvPhase) {
                gl.viewport(0, 0, buffer.width, buffer.height);
                progAdvPhase.bind();
                progAdvPhase.setUniforms(UV_QUAD_UNI);
                progAdvPhase.setUniforms(metricUni);
                progAdvPhase.setUniforms({
                    uVelocity: vel.read,
                    uSource:   buffer.read,
                    uDt:       effDt,
                });
                progAdvPhase.blit(buffer.write);
                buffer.swap();
                if (activeSym && ctx.applySymmetry) {
                    ctx.applySymmetry('scalar', { silent: true });
                }
            }

            // 7. Substepped 2-pass zero-sum Cahn-Hilliard diffusion
            if (effMob > 0 && chSubsteps > 0 && progStep) {
                for (let sub = 0; sub < chSubsteps; sub++) {
                    computeMuPass(ctx, gl, colorOn, buffer, baseChUni, metricUni, metricTex);
                    if (activeSym && ctx.applySymmetry) {
                        ctx.applySymmetry(colorOn ? 'mu' : 'scalar', { silent: true });
                    }
                    if (colorOn) {
                        gl.disable(gl.BLEND);
                        gl.viewport(0, 0, layers.width, layers.height);
                        progStep.bind();
                        progStep.setUniforms({
                            ...baseChUni,
                            ...metricUni,
                            uDeltaT:   effChDt,
                            uMobility: effMob,
                        });
                        for (let s = 0; s < layers.sliceCount; s++) {
                            progStep.setUniforms({
                                uPhaseLayers: layers.readTex,
                                uMuLayers:    muBuf.readTex,
                                uSliceIndex:  s,
                                ...(metricTex ? { uMetricTex: metricTex } : {}),
                            });
                            progStep.blit(layers.writeFBOs[s]);
                        }
                        layers.swap();
                        if (activeSym && symEvery > 0 && ((sub + 1) % symEvery === 0)) {
                            ctx.applySymmetry('layers', { silent: true });
                        }
                    } else if (buffer) {
                        gl.disable(gl.BLEND);
                        gl.viewport(0, 0, buffer.width, buffer.height);
                        progStep.bind();
                        progStep.setUniforms({
                            ...baseChUni,
                            ...metricUni,
                            uDeltaT:   effChDt,
                            uMobility: effMob,
                            uSource:   buffer.read,
                            ...(metricTex ? { uMetricTex: metricTex } : {}),
                        });
                        progStep.blit(buffer.write);
                        buffer.swap();
                        if (activeSym && symEvery > 0 && ((sub + 1) % symEvery === 0)) {
                            ctx.applySymmetry('scalar', { silent: true });
                        }
                    }
                }
            }
        }

        // 8. Refresh vorticity & preview composite for Colormap / Bumpmap / Slice Plot
        ctx.computeCurl?.(mp);
        if (colorOn) ctx.syncPreviewBuffer?.();
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const onCouple = () => { updateRegimeInfo(); notifyChange(); };
        updateRegimeInfo();
        return {
            id:                  ParamString({ obj: mIdRef,     key: 'id',                  name: 'id',              tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:             ParamBool({   obj: c,          key: 'enabled',             name: 'enabled',         tooltip: 'Toggle CH-NS solver', onChange: notifyChange }),
            preset:              ParamChoice({ obj: c,          key: 'preset',              choice: CHNS_PRESET_NAMES, name: 'regime', tooltip: 'Curated CH-NS parameter regime', onChange: onPresetChanged }),
            regimeInfo:          ParamString({ obj: mRegimeRef, key: 'info',                name: 'symmetry',        tooltip: 'Active symmetry, tension & NRCH gating status', readOnly: true, serializable: false }),
            sigma:               ParamFloat({  obj: c,          key: 'sigma',               min: 0.0, max: 30.0, step: 0.5, name: 'tension (\u03C3)', tooltip: 'Korteweg surface-tension force coefficient -sigma * sum c_k grad(mu_k)', onChange: onCouple }),
            chi:                 ParamFloat({  obj: c,          key: 'chi',                 min: 0.0, max: 2.0, step: 0.05, name: 'interaction (\u03C7)', tooltip: 'Flory-Huggins repulsion driving phase separation and triple junctions', onChange: onCouple }),
            alphaNr:             ParamFloat({  obj: c,          key: 'alphaNr',             min: -1.5, max: 1.5, step: 0.05, name: 'NRCH (\u03B1_nr)', tooltip: 'Active-interface cyclic coupling; strictly gated to Z_N (N >= 3)', onChange: onCouple }),
            epsilon:             ParamFloat({  obj: c,          key: 'epsilon',             min: 0.25, max: 2.5, step: 0.05, name: 'interface (\u03B5)', tooltip: 'Gradient-energy interface width in phase-grid units', onChange: onCouple }),
            mobility:            ParamFloat({  obj: c,          key: 'mobility',            min: 0.0, max: 3.0, step: 0.05, name: 'mobility (M)', tooltip: 'Equal phase mobility M (0 freezes CH diffusion)', onChange: onCouple }),
            chDeltaT:            ParamFloat({  obj: c,          key: 'chDeltaT',            min: 0.0005, max: 0.08, step: 0.001, name: 'CH dt', tooltip: 'Cahn-Hilliard substep dt (guarded by 4th-order biharmonic CFL)', onChange: notifyChange }),
            chSubsteps:          ParamInt({    obj: c,          key: 'chSubsteps',          min: 0, max: 16, step: 1, name: 'CH substeps', tooltip: 'CH diffusion substeps per fluid step', onChange: notifyChange }),
            symInterval:         ParamInt({    obj: c,          key: 'symInterval',         min: 0, max: 16, step: 1, name: 'CH sym int', tooltip: 'Substeps between phase-halo folds (mu halo always folded)', onChange: notifyChange }),
            useLaplas9:          ParamBool({   obj: c,          key: 'useLaplas9',          name: '9-pt', tooltip: 'Isotropic 9-point Mehrstellen Laplacian', onChange: notifyChange }),
            simResolution:       ParamChoice({ obj: c,          key: 'simResolution',       choice: CHNS_SIM_RESOLUTIONS, name: 'velocity grid', tooltip: 'Velocity & pressure grid resolution', onChange: onSimResolutionChanged }),
            stepsCount:          ParamInt({    obj: c,          key: 'stepsCount',          min: 1, max: 10, step: 1, name: 'steps/pass', tooltip: 'Fluid steps per frame', onChange: notifyChange }),
            deltaT:              ParamFloat({  obj: c,          key: 'deltaT',              min: 0.001, max: 0.05, step: 0.001, name: 'fluid dt', tooltip: 'Navier-Stokes time step (with capillary CFL guard)', onChange: notifyChange }),
            vorticity:           ParamFloat({  obj: c,          key: 'vorticity',           min: 0.0, max: 30.0, step: 0.1, name: 'vorticity', tooltip: 'Vorticity confinement swirl', onChange: notifyChange }),
            viscosity:           ParamFloat({  obj: c,          key: 'viscosity',           min: 0.0, max: 1.0, step: 0.005, name: 'viscosity', tooltip: 'Implicit Jacobi viscosity (smooths capillary waves)', onChange: notifyChange }),
            velocityDissipation: ParamFloat({  obj: c,          key: 'velocityDissipation', min: 0.0, max: 2.0, step: 0.01, name: 'vel damping', tooltip: 'Velocity drag decay rate', onChange: notifyChange }),
            maxCapillaryDV:      ParamFloat({  obj: c,          key: 'maxCapillaryDV',      min: 0.05, max: 10.0, step: 0.05, name: 'cap max dv', tooltip: 'Per-step Korteweg impulse clamp for stability', onChange: notifyChange }),
            pressure:            ParamFloat({  obj: c,          key: 'pressure',            min: 0.0, max: 1.0, step: 0.05, name: 'pressure keep', tooltip: 'Warm-start pressure retention', onChange: notifyChange }),
            pressureIterations:  ParamInt({    obj: c,          key: 'pressureIterations',  min: 1, max: 60, step: 1, name: 'pressure iters', tooltip: 'Jacobi pressure solver iterations', onChange: notifyChange }),
            pressureSymInterval: ParamInt({    obj: c,          key: 'pressureSymInterval', min: 0, max: 60, step: 1, name: 'p sym int', tooltip: 'Pressure symmetrization cadence', onChange: notifyChange }),
            metric:              ParamChoice({ obj: c,          key: 'metric',              choice: ['auto', ...METRIC_MODES.filter(m => m !== 'auto')], name: 'metric', tooltip: 'Conformal metric (E^2 / H^2 / S^2 / half-plane / Kleinian)', onChange: notifyChange }),
            metricScale:         ParamFloat({  obj: c,          key: 'metricScale',         min: 0.01, max: 10.0, step: 0.01, name: 'metric scale', tooltip: 'Conformal metric scale factor', onChange: notifyChange }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const chFold    = ParamUiFolder({ name: 'phase-field (CH)',  open: false });
        const fluidFold = ParamUiFolder({ name: 'fluid & pressure',  open: false });
        const metFold   = ParamUiFolder({ name: 'conformal metric',  open: false });
        const chRow     = ParamUiRow({ name: 'M / dt', tooltip: 'CH mobility and substep time step' });
        const velRow    = ParamUiRow({ name: 'visc / damp', tooltip: 'Viscosity and velocity drag damping' });
        return {
            preset:              p.preset,
            regimeInfo:          p.regimeInfo,
            sigma:               p.sigma,
            chi:                 p.chi,
            alphaNr:             p.alphaNr,
            epsilon:             p.epsilon,
            stepsCount:          p.stepsCount,
            _chFold:             chFold,
            _chRow:              chFold.contain(chRow),
            mobility:            chFold.contain(chRow.contain(p.mobility, { tooltip: 'Equal phase mobility M' })),
            chDeltaT:            chFold.contain(chRow.contain(p.chDeltaT, { tooltip: 'CH substep dt' })),
            chSubsteps:          chFold.contain(p.chSubsteps),
            symInterval:         chFold.contain(p.symInterval),
            useLaplas9:          chFold.contain(p.useLaplas9),
            _fluidFold:          fluidFold,
            simResolution:       fluidFold.contain(p.simResolution),
            deltaT:              fluidFold.contain(p.deltaT),
            vorticity:           fluidFold.contain(p.vorticity),
            _velRow:             fluidFold.contain(velRow),
            viscosity:           fluidFold.contain(velRow.contain(p.viscosity, { label: 'visc' })),
            velocityDissipation: fluidFold.contain(velRow.contain(p.velocityDissipation, { label: 'damp' })),
            maxCapillaryDV:      fluidFold.contain(p.maxCapillaryDV),
            pressure:            fluidFold.contain(p.pressure),
            pressureIterations:  fluidFold.contain(p.pressureIterations),
            pressureSymInterval: fluidFold.contain(p.pressureSymInterval),
            _metFold:            metFold,
            metric:              metFold.contain(p.metric),
            metricScale:         metFold.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      1,
            labels:        ['c'],
            strengthLabel: 'Strength',
            drawToolName:  'pattern.chnsSplat',
            drawToolLabel: 'Use in Fluid+Phase Tool (D)',
            onPick: (sample) => {
                if (!mSimCtx?.isColorSymActive?.() || !sample?.pnt) return;
                const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                if (!res || !Array.isArray(res.classes) || res.classes.length === 0) return;
                let bestIdx = 0;
                for (let i = 1; i < res.classes.length; i++) {
                    if (res.classes[i] > res.classes[bestIdx]) bestIdx = i;
                }
                if (res.classes[bestIdx] > 0.01) mSimCtx.setActiveClass?.(bestIdx);
            },
            formatSample: (_vals, sample) => {
                const vel = sample?.pnt ? mSimCtx?.sampleVelocityAt?.(sample.pnt) : null;
                const velStr = vel
                    ? `  \u00B7  Vel(${vel[0].toFixed(2)}, ${vel[1].toFixed(2)}, |v|=${Math.hypot(vel[0], vel[1]).toFixed(2)})`
                    : '';
                if (mSimCtx?.isColorSymActive?.() && sample?.pnt) {
                    const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                    if (res && Array.isArray(res.classes) && res.classes.length > 0) {
                        let bestIdx = 0;
                        for (let i = 1; i < res.classes.length; i++) {
                            if (res.classes[i] > res.classes[bestIdx]) bestIdx = i;
                        }
                        const ranked = res.classes
                            .map((v, i) => ({ i, v }))
                            .filter(x => x.v > 0.005)
                            .sort((a, b) => b.v - a.v)
                            .slice(0, 3)
                            .map(x => `c${x.i + 1}:${x.v.toFixed(2)}`)
                            .join(' ');
                        return `S:${res.sumC.toFixed(3)}  \u00B7  Phase ${bestIdx + 1} [${ranked || '0.00'}]${velStr}`;
                    }
                }
                return velStr ? velStr.slice(5) : null;
            },
        };
    }

    return {
        init,
        setGroup,
        getMetricParams: () => resolveMetric().mp,
        getRequiredPrograms,
        getId:           () => mIdRef.id,
        setId:           (id) => { mIdRef.id = id; },
        setOnIdChange:   (fn) => { mOnIdChange = fn; },
        setOnChange:     (fn) => { mOnChange = fn; },
        getName:         () => mIdRef.id || 'CH-NS simulation',
        getClassName:    () => MYNAME,
        getParams,
        getPanelParams,
        updateRegimeInfo,
        getBrushInfo,
        getStepsCount:   () => mConfig.stepsCount,
        get enabled()    { return !!mConfig.enabled; },
        process,
    };
}

export { CHNSWorker };
