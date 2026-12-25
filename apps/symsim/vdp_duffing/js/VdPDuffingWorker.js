/**
 * VdPDuffingWorker.js
 *
 * ProcessingWorker: diffusively coupled second-order Van der Pol & Duffing
 * oscillators across all three symmetry modes ('subgroup', 'signed-z2', 'off'):
 *
 *   Van der Pol:
 *     du_k/dt = v_k
 *     dv_k/dt = D * Delta_g u_k + nu_v * Delta_g v_k
 *             + mu_vdp * (1 - u_k^2) * v_k - u_k + kappa * (mean(u) - u_k)
 *
 *   Duffing:
 *     du_k/dt = v_k
 *     dv_k/dt = D * Delta_g u_k + nu_v * Delta_g v_k
 *             - delta * v_k + alpha * u_k - beta * u_k^3
 *             + kappa * (mean(u) - u_k) + gamma_eff * cos(omega * t)
 *
 * Exact symmetries:
 *   - 'subgroup' (2 <= N <= 24): strictly S_N-equivariant for BOTH Van der Pol
 *     and forced Duffing (gamma != 0).
 *   - 'signed-z2' (compact 1-buffer): strictly odd under (u, v) -> (-u, -v);
 *     gamma_eff is STRICTLY gated to 0.0 (both here and in GLSL shaders).
 *   - 'off': plain single-field oscillator on primary RG32F buffer (u, v).
 *
 * Time integrators:
 *   - 'rk2'    : explicit 2nd-order midpoint Runge-Kutta with midpoint halo sym
 *   - 'verlet' : symmetric Strang-split Velocity-Verlet (exact exp damping)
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
    VDP_programs,
    vdpFragments,
    METRIC_MODES,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    buildKulkarniPinkallMetricField,
} from './modules.js';

const MYNAME = 'VdPDuffingWorker';

export const VDP_MODELS      = ['vdp', 'duffing'];
export const VDP_INTEGRATORS = ['rk2', 'verlet'];

export const VDP_REGIME_PRESETS = {
    'Van der Pol Spiral Waves (S_N)':     { model: 'vdp',     integrator: 'rk2',    D: 0.45, vDiff: 0.10, muVdp: 1.0, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa: -0.35, deltaT: 0.035, stepsCount: 16 },
    'VdP Stiff Relaxation Shocks (S_N)':  { model: 'vdp',     integrator: 'verlet', D: 0.58, vDiff: 0.14, muVdp: 3.2, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa:  0.15, deltaT: 0.020, stepsCount: 24 },
    'Signed Z_2 VdP Counter-Phase':       { model: 'vdp',     integrator: 'rk2',    D: 0.44, vDiff: 0.10, muVdp: 1.4, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa:  0.00, deltaT: 0.030, stepsCount: 16 },
    'VdP Anti-Phase Coupled (kappa<0)':   { model: 'vdp',     integrator: 'rk2',    D: 0.42, vDiff: 0.12, muVdp: 1.2, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa: -0.95, deltaT: 0.030, stepsCount: 16 },
    'Duffing Double-Well Kinks (S_N)':    { model: 'duffing', integrator: 'rk2',    D: 0.40, vDiff: 0.04, muVdp: 1.0, delta: 0.25, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa:  0.25, deltaT: 0.030, stepsCount: 18 },
    'Forced Duffing Chaotic Flips (S_N)': { model: 'duffing', integrator: 'rk2',    D: 0.34, vDiff: 0.05, muVdp: 1.0, delta: 0.22, alpha: 1.0, beta: 1.0, gamma: 0.42, omega: 1.2, kappa: -0.30, deltaT: 0.028, stepsCount: 20 },
    'Signed Z_2 Duffing Kinks (gamma=0)': { model: 'duffing', integrator: 'rk2',    D: 0.38, vDiff: 0.04, muVdp: 1.0, delta: 0.20, alpha: 1.0, beta: 1.0, gamma: 0.00, omega: 1.2, kappa:  0.00, deltaT: 0.030, stepsCount: 18 },
    'Single-Field Forced Duffing (N=1)':  { model: 'duffing', integrator: 'rk2',    D: 0.35, vDiff: 0.04, muVdp: 1.0, delta: 0.24, alpha: 1.0, beta: 1.0, gamma: 0.38, omega: 1.2, kappa:  0.00, deltaT: 0.028, stepsCount: 20 },
};

export const VDP_PRESET_NAMES = Object.keys(VDP_REGIME_PRESETS);

function VdPDuffingWorker(options = {}) {

    let mGLCtx          = null;
    let mSimCtx         = options.simCtx || null;
    let mGroup          = null;
    let mGroupVersion   = 0;
    let mParams         = null;
    let mOnChange       = options.onChange || null;
    let mOnIdChange     = null;
    let mKleinianTex    = null;
    let mKleinianKey    = '';
    let mDummyMetricTex = null;
    let mUseHalf        = false;
    let mManualFilter   = false;
    const mIdRef        = { id: options.id ?? 'Oscillator step' };
    const mRegimeRef    = { info: '' };
    const mTimeRef      = { text: '0.000' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        preset:      options.preset      ?? VDP_PRESET_NAMES[0],
        model:       options.model       ?? 'vdp',
        integrator:  options.integrator  ?? 'rk2',
        D:           options.D           ?? 0.45,
        vDiff:       options.vDiff       ?? 0.04,
        muVdp:       options.muVdp       ?? 1.0,
        delta:       options.delta       ?? 0.25,
        alpha:       options.alpha       ?? 1.0,
        beta:        options.beta        ?? 1.0,
        gamma:       options.gamma       ?? 0.0,
        omega:       options.omega       ?? 1.2,
        kappa:       options.kappa       ?? -0.35,
        deltaT:      options.deltaT      ?? 0.035,
        stepsCount:  options.stepsCount  ?? 16,
        symInterval: options.symInterval ?? 1,
        useLaplas9:  options.useLaplas9  ?? true,
        metric:      options.metric      ?? 'auto',
        metricScale: options.metricScale ?? 1.0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function effectiveGamma(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        const isZ2 = !!(state && state.active && state.mode === 'signed-z2');
        if (mConfig.model !== 'duffing') return 0.0;
        return isZ2 ? 0.0 : (Number(mConfig.gamma) || 0.0);
    }

    function refreshTimeDisplay() {
        const t = mSimCtx?.getSimTime?.() ?? 0.0;
        mTimeRef.text = Number(t).toFixed(3);
        mParams?.simTime?.updateDisplay?.();
    }

    function updateRegimeInfo(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        const isZ2 = !!(state && state.active && state.mode === 'signed-z2');
        const isDuff = mConfig.model === 'duffing';
        const rawG = Number(mConfig.gamma) || 0;
        const effG = effectiveGamma(state);
        const mdl = isDuff ? 'Duffing' : 'VdP';
        const intTag = mConfig.integrator === 'verlet' ? 'Verlet' : 'RK2';

        if (!state || !state.active) {
            mRegimeRef.info = isDuff
                ? `N=1 ${mdl} ${intTag} \u00B7 \u03B4=${Number(mConfig.delta).toFixed(2)}, \u03B3=${effG.toFixed(2)}`
                : `N=1 ${mdl} ${intTag} \u00B7 \u03BC=${Number(mConfig.muVdp).toFixed(2)}`;
        } else if (isZ2) {
            const gateNote = (isDuff && Math.abs(rawG) > 1e-6) ? ' (\u03B3 gated to 0: signed Z_2)' : '';
            mRegimeRef.info = isDuff
                ? `signed Z_2 ${mdl} ${intTag} \u00B7 \u03B4=${Number(mConfig.delta).toFixed(2)}, \u03B3=0.00${gateNote}`
                : `signed Z_2 ${mdl} ${intTag} \u00B7 \u03BC=${Number(mConfig.muVdp).toFixed(2)}`;
        } else {
            mRegimeRef.info = isDuff
                ? `S_${state.n} ${mdl} ${intTag} \u00B7 \u03B3=${effG.toFixed(2)}, \u03BA=${Number(mConfig.kappa).toFixed(2)}`
                : `S_${state.n} ${mdl} ${intTag} \u00B7 \u03BC=${Number(mConfig.muVdp).toFixed(2)}, \u03BA=${Number(mConfig.kappa).toFixed(2)}`;
        }
        mParams?.regimeInfo?.updateDisplay?.();
        refreshTimeDisplay();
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

    function float32ToHalfArray(src) {
        const out = new Uint16Array(src.length);
        const f32 = new Float32Array(1);
        const u32 = new Uint32Array(f32.buffer);
        for (let i = 0; i < src.length; i++) {
            f32[0] = src[i];
            const x = u32[0];
            const sign = (x >> 16) & 0x8000;
            const exp  = ((x >> 23) & 0xff) - 112;
            const mant = x & 0x7fffff;
            if (exp <= 0) out[i] = sign;
            else if (exp >= 31) out[i] = sign | 0x7c00;
            else out[i] = sign | (exp << 10) | (mant >> 13);
        }
        return out;
    }

    function getMetricFormat(gl) {
        const noFloatLinear = !!(mGLCtx?.ext && mGLCtx.ext.supportLinearFiltering === false);
        const hasHalf = !!(gl.RGBA16F && gl.HALF_FLOAT);
        mUseHalf = noFloatLinear && hasHalf;
        mManualFilter = noFloatLinear && !hasHalf;
        return {
            rgbaInt: mUseHalf ? gl.RGBA16F : gl.RGBA32F,
            type:    mUseHalf ? gl.HALF_FLOAT : gl.FLOAT,
            filter:  mManualFilter ? gl.NEAREST : gl.LINEAR,
        };
    }

    function getDummyMetricTex() {
        if (!mGLCtx?.gl) return null;
        if (!mDummyMetricTex) {
            const gl = mGLCtx.gl;
            const { rgbaInt, type, filter } = getMetricFormat(gl);
            const data = mUseHalf
                ? float32ToHalfArray(new Float32Array([1, 1, 0, 1]))
                : new Float32Array([1, 1, 0, 1]);
            const t = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, rgbaInt, 1, 1, 0, gl.RGBA, type, data);
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyMetricTex = t;
        }
        return mDummyMetricTex;
    }

    function disposeKleinianTex(gl) {
        if (!gl || !mKleinianTex) return;
        try { gl.deleteTexture?.(mKleinianTex); } catch (_) { /* ignore */ }
        mKleinianTex = null;
        mKleinianKey = '';
    }

    function getMetricTexture(mp) {
        if (!mGLCtx?.gl) return null;
        if (!mp || mp.kind !== METRIC_KIND_KLEINIAN || !mGroup) return getDummyMetricTex();
        const safeScale = (Number.isFinite(mp.gain) && mp.gain > 1e-4)
            ? mp.gain
            : (1.0 / Math.max(mp.radius || 1.0, 1e-4));
        const minMu = mp.minMu ?? 0.05;
        const kpSize = Math.max(64, Math.min(256, (mp.kpSize | 0) || 128));
        const key = `g${mGroupVersion}|${kpSize}|${safeScale.toFixed(4)}|${minMu.toFixed(4)}`;
        if (mKleinianTex && mKleinianKey === key) return mKleinianTex;

        const field = buildKulkarniPinkallMetricField(mGroup, {
            size:        kpSize,
            metricScale: safeScale,
            minMu,
        });
        if (!field) {
            disposeKleinianTex(mGLCtx.gl);
            return getDummyMetricTex();
        }
        const gl = mGLCtx.gl;
        const { rgbaInt, type, filter } = getMetricFormat(gl);
        if (!mKleinianTex) mKleinianTex = gl.createTexture();
        const prevFlip = gl.getParameter ? gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL) : false;
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, mKleinianTex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        const payload = mUseHalf ? float32ToHalfArray(field.data) : field.data;
        gl.texImage2D(gl.TEXTURE_2D, 0, rgbaInt, field.width, field.height, 0, gl.RGBA, type, payload);
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !!prevFlip);
        mKleinianKey = key;
        return mKleinianTex;
    }

    function onPresetChanged() {
        const p = VDP_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            params.model.setValue(p.model);
            params.integrator.setValue(p.integrator);
            params.D.setValue(p.D);
            params.vDiff.setValue(p.vDiff);
            params.muVdp.setValue(p.muVdp);
            params.delta.setValue(p.delta);
            params.alpha.setValue(p.alpha);
            params.beta.setValue(p.beta);
            params.gamma.setValue(p.gamma);
            params.omega.setValue(p.omega);
            params.kappa.setValue(p.kappa);
            params.deltaT.setValue(p.deltaT);
            params.stepsCount.setValue(p.stepsCount);
        }
        updateRegimeInfo();
        notifyChange();
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        if (glCtx?.gl) getMetricFormat(glCtx.gl);
        initFragments(vdpFragments);
        updateRegimeInfo();
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
        mSimCtx?.setMetricParams?.(resolveMetric().mp);
        updateRegimeInfo();
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const isVerlet = mConfig.integrator === 'verlet';
        if (mSimCtx?.isSignedZ2Active?.()) {
            return isVerlet
                ? [
                    { builder: VDP_programs, name: 'vdpVerletKickDriftSignedZ2', label: 'Signed Z_2 Verlet KD', weight: 1, expectedMs: 100 },
                    { builder: VDP_programs, name: 'vdpVerletKickSignedZ2',      label: 'Signed Z_2 Verlet K',  weight: 1, expectedMs: 100 },
                ]
                : [
                    { builder: VDP_programs, name: 'vdpRk2Stage1SignedZ2', label: 'Signed Z_2 RK2 Stage 1', weight: 1, expectedMs: 100 },
                    { builder: VDP_programs, name: 'vdpRk2Stage2SignedZ2', label: 'Signed Z_2 RK2 Stage 2', weight: 1, expectedMs: 100 },
                ];
        }
        if (mSimCtx?.isColorSymActive?.()) {
            return isVerlet
                ? [
                    { builder: VDP_programs, name: 'vdpVerletKickDriftLayers', label: 'Multi-Layer Verlet KD', weight: 1, expectedMs: 140 },
                    { builder: VDP_programs, name: 'vdpVerletKickLayers',      label: 'Multi-Layer Verlet K',  weight: 1, expectedMs: 140 },
                ]
                : [
                    { builder: VDP_programs, name: 'vdpRk2Stage1Layers', label: 'Multi-Layer RK2 Stage 1', weight: 1, expectedMs: 140 },
                    { builder: VDP_programs, name: 'vdpRk2Stage2Layers', label: 'Multi-Layer RK2 Stage 2', weight: 1, expectedMs: 140 },
                ];
        }
        return isVerlet
            ? [
                { builder: VDP_programs, name: 'vdpVerletKickDriftScalar', label: 'Scalar Verlet KD', weight: 1, expectedMs: 80 },
                { builder: VDP_programs, name: 'vdpVerletKickScalar',      label: 'Scalar Verlet K',  weight: 1, expectedMs: 80 },
            ]
            : [
                { builder: VDP_programs, name: 'vdpRk2Stage1Scalar', label: 'Scalar RK2 Stage 1', weight: 1, expectedMs: 80 },
                { builder: VDP_programs, name: 'vdpRk2Stage2Scalar', label: 'Scalar RK2 Stage 2', weight: 1, expectedMs: 80 },
            ];
    }

    function commonParams(cs) {
        const c = mConfig;
        return {
            model:    c.model === 'duffing' ? 1 : 0,
            isVerlet: c.integrator === 'verlet',
            D:        Math.max(0.0, Number.isFinite(Number(c.D)) ? Number(c.D) : 0.45),
            vDiff:    Math.max(0.0, Number.isFinite(Number(c.vDiff)) ? Number(c.vDiff) : 0.04),
            muVdp:    Number.isFinite(Number(c.muVdp)) ? Number(c.muVdp) : 1.0,
            delta:    Math.max(0.0, Number.isFinite(Number(c.delta)) ? Number(c.delta) : 0.25),
            alpha:    Number.isFinite(Number(c.alpha)) ? Number(c.alpha) : 1.0,
            beta:     Math.max(0.0, Number.isFinite(Number(c.beta)) ? Number(c.beta) : 1.0),
            gammaEff: effectiveGamma(cs),
            omega:    Number.isFinite(Number(c.omega)) ? Number(c.omega) : 1.2,
            kappa:    Number.isFinite(Number(c.kappa)) ? Number(c.kappa) : 0.0,
            dt:       Math.max(0.001, Math.min(0.12, Number.isFinite(Number(c.deltaT)) ? Number(c.deltaT) : 0.03)),
            steps:    Math.max(1, Math.round(c.stepsCount)),
            symEvery: Math.max(0, Math.round(c.symInterval)),
            useLap9:  !!c.useLaplas9,
        };
    }

    // ── Multi-component S_N path (2 pairs per RGBA slice) ────────────────────

    function processLayers(ctx) {
        const layers = ctx.getLayersBuffer?.();
        const cs     = ctx.getColorSymState?.();
        if (!layers || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const p = commonParams(cs);
        const aux = p.isVerlet ? null : ctx.getAuxLayersBuffer?.();
        if (!p.isVerlet && !aux) return;

        const p1 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickDriftLayers' : 'vdpRk2Stage1Layers');
        const p2 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickLayers'      : 'vdpRk2Stage2Layers');
        if (!p1 || !p2) return;

        const { mp, useOrb } = resolveMetric();
        ctx.setMetricParams?.(mp);
        const metricTex = getMetricTexture(mp);
        const activeSym = !!ctx.hasActiveSymmetrization?.();

        const baseUni = {
            u_aspect:           layers.height / layers.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uLayerCount:        layers.layerCount,
            uSliceCount:        layers.sliceCount,
            uModel:             p.model,
            uD:                 p.D,
            uVDiff:             p.vDiff,
            uMuVdp:             p.muVdp,
            uDelta:             p.delta,
            uAlpha:             p.alpha,
            uBeta:              p.beta,
            uKappa:             p.kappa,
            uGammaEff:          p.gammaEff,
            uOmega:             p.omega,
            uDeltaT:            p.dt,
            uUseLaplas9:        p.useLap9,
            uUseOrbifoldMetric: useOrb,
            uMetricKind:        mp.kind,
            uMetricCenter:      mp.center,
            uMetricNormal:      mp.normal || [0, 1],
            uMetricOffset:      mp.offset || 0,
            uMetricRadius:      mp.radius,
            uMetricGain:        mp.gain ?? 1.0,
            uMetricMinMu:       mp.minMu,
            uManualFilter:      mManualFilter,
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        };

        for (let i = 0; i < p.steps; i++) {
            const tSim = ctx.getSimTime?.() ?? 0.0;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, layers.width, layers.height);

            if (p.isVerlet) {
                p1.bind();
                p1.setUniforms({ ...baseUni, uSimTime: tSim });
                for (let s = 0; s < layers.sliceCount; s++) {
                    p1.setUniforms({ uOscLayers: layers.readTex, uSliceIndex: s });
                    p1.blit(layers.writeFBOs[s]);
                }
                layers.swap();
                if (activeSym) ctx.applySymmetry('layers', { silent: true });

                p2.bind();
                p2.setUniforms({ ...baseUni, uSimTime: tSim });
                for (let s = 0; s < layers.sliceCount; s++) {
                    p2.setUniforms({ uOscLayers: layers.readTex, uSliceIndex: s });
                    p2.blit(layers.writeFBOs[s]);
                }
                layers.swap();
            } else {
                p1.bind();
                p1.setUniforms({ ...baseUni, uSimTime: tSim });
                for (let s = 0; s < layers.sliceCount; s++) {
                    p1.setUniforms({ uOscLayers: layers.readTex, uSliceIndex: s });
                    p1.blit(aux.writeFBOs[s]);
                }
                aux.swap();
                if (activeSym) ctx.applySymmetry('aux', { silent: true });

                p2.bind();
                p2.setUniforms({ ...baseUni, uSimTime: tSim });
                for (let s = 0; s < layers.sliceCount; s++) {
                    p2.setUniforms({ uOscLayers: layers.readTex, uAuxLayers: aux.readTex, uSliceIndex: s });
                    p2.blit(layers.writeFBOs[s]);
                }
                layers.swap();
            }

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('substep', { silent: true });
            }
            ctx.advanceSimTime?.(p.dt);
        }

        ctx.syncPreviewBuffer?.();
        refreshTimeDisplay();
    }

    // ── Compact 1-buffer signed Z_2 path (zero TEXTURE_2D_ARRAY) ─────────────

    function processSignedZ2(ctx) {
        const sb = ctx.getSignedBuffer?.();
        const cs = ctx.getColorSymState?.();
        if (!sb) return;
        const gl = mGLCtx.gl;
        const p = commonParams(cs);

        const p1 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickDriftSignedZ2' : 'vdpRk2Stage1SignedZ2');
        const p2 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickSignedZ2'      : 'vdpRk2Stage2SignedZ2');
        if (!p1 || !p2) return;

        const { mp, useOrb } = resolveMetric();
        ctx.setMetricParams?.(mp);
        const metricTex = getMetricTexture(mp);
        const activeSym = !!ctx.hasActiveSymmetrization?.();

        const baseUni = {
            u_aspect:           sb.height / sb.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uModel:             p.model,
            uD:                 p.D,
            uVDiff:             p.vDiff,
            uMuVdp:             p.muVdp,
            uDelta:             p.delta,
            uAlpha:             p.alpha,
            uBeta:              p.beta,
            uDeltaT:            p.dt,
            uUseLaplas9:        p.useLap9,
            uUseOrbifoldMetric: useOrb,
            uMetricKind:        mp.kind,
            uMetricCenter:      mp.center,
            uMetricNormal:      mp.normal || [0, 1],
            uMetricOffset:      mp.offset || 0,
            uMetricRadius:      mp.radius,
            uMetricGain:        mp.gain ?? 1.0,
            uMetricMinMu:       mp.minMu,
            uManualFilter:      mManualFilter,
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        };

        for (let i = 0; i < p.steps; i++) {
            const tSim = ctx.getSimTime?.() ?? 0.0;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, sb.width, sb.height);

            p1.bind();
            p1.setUniforms({ ...baseUni, uSignedBuffer: sb.read, uSimTime: tSim });
            p1.blit(sb.write);
            sb.swap();
            if (activeSym) ctx.applySymmetry(p.isVerlet ? 'signed' : 'signed_mid', { silent: true });

            p2.bind();
            p2.setUniforms({ ...baseUni, uSignedBuffer: sb.read, uSimTime: tSim });
            p2.blit(sb.write);
            sb.swap();

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('signed', { silent: true });
            }
            ctx.advanceSimTime?.(p.dt);
        }

        ctx.syncPreviewBuffer?.();
        refreshTimeDisplay();
    }

    // ── Plain RG32F single-field path (zero TEXTURE_2D_ARRAY) ────────────────

    function processScalar(buffer, ctx) {
        if (!buffer) return;
        const gl = mGLCtx.gl;
        const p = commonParams(null);
        const midBuf = p.isVerlet ? null : ctx?.getScalarMidBuffer?.();
        if (!p.isVerlet && !midBuf) return;

        const p1 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickDriftScalar' : 'vdpRk2Stage1Scalar');
        const p2 = VDP_programs.getProgram(gl, p.isVerlet ? 'vdpVerletKickScalar'      : 'vdpRk2Stage2Scalar');
        if (!p1 || !p2) return;

        const { mp, useOrb } = resolveMetric();
        ctx?.setMetricParams?.(mp);
        const metricTex = getMetricTexture(mp);
        const activeSym = !!ctx?.hasActiveSymmetrization?.();

        const baseUni = {
            u_aspect:           buffer.height / buffer.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uModel:             p.model,
            uD:                 p.D,
            uVDiff:             p.vDiff,
            uMuVdp:             p.muVdp,
            uDelta:             p.delta,
            uAlpha:             p.alpha,
            uBeta:              p.beta,
            uGammaEff:          p.gammaEff,
            uOmega:             p.omega,
            uDeltaT:            p.dt,
            uUseLaplas9:        p.useLap9,
            uUseOrbifoldMetric: useOrb,
            uMetricKind:        mp.kind,
            uMetricCenter:      mp.center,
            uMetricNormal:      mp.normal || [0, 1],
            uMetricOffset:      mp.offset || 0,
            uMetricRadius:      mp.radius,
            uMetricGain:        mp.gain ?? 1.0,
            uMetricMinMu:       mp.minMu,
            uManualFilter:      mManualFilter,
            ...(metricTex ? { uMetricTex: metricTex } : {}),
        };

        for (let i = 0; i < p.steps; i++) {
            const tSim = ctx?.getSimTime?.() ?? 0.0;
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);

            if (p.isVerlet) {
                p1.bind();
                p1.setUniforms({ ...baseUni, uSource: buffer.read, uSimTime: tSim });
                p1.blit(buffer.write);
                buffer.swap();
                if (activeSym) ctx.applySymmetry('scalar', { silent: true });

                p2.bind();
                p2.setUniforms({ ...baseUni, uSource: buffer.read, uSimTime: tSim });
                p2.blit(buffer.write);
                buffer.swap();
            } else {
                p1.bind();
                p1.setUniforms({ ...baseUni, uSource: buffer.read, uSimTime: tSim });
                p1.blit(midBuf);

                p2.bind();
                p2.setUniforms({ ...baseUni, uSource: buffer.read, uMidBuffer: midBuf, uSimTime: tSim });
                p2.blit(buffer.write);
                buffer.swap();
            }

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('scalar', { silent: true });
            }
            ctx?.advanceSimTime?.(p.dt);
        }

        refreshTimeDisplay();
    }

    function process(buffer, _time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        if (ctx?.isSignedZ2Active?.()) {
            processSignedZ2(ctx);
        } else if (ctx?.isColorSymActive?.()) {
            processLayers(ctx);
        } else {
            processScalar(buffer, ctx);
        }
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const onCouple = () => { updateRegimeInfo(); notifyChange(); };
        updateRegimeInfo();
        return {
            id:          ParamString({ obj: mIdRef,     key: 'id',          name: 'id',            tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:     ParamBool({   obj: c,          key: 'enabled',     name: 'enabled',       tooltip: 'Toggle PDE step', onChange: notifyChange }),
            preset:      ParamChoice({ obj: c,          key: 'preset',      choice: VDP_PRESET_NAMES, name: 'regime', tooltip: 'Curated Van der Pol / Duffing parameter regime', onChange: onPresetChanged }),
            regimeInfo:  ParamString({ obj: mRegimeRef, key: 'info',        name: 'symmetry',      tooltip: 'Active oscillator model, symmetry, integrator, and gamma gating status', readOnly: true, serializable: false }),
            simTime:     ParamString({ obj: mTimeRef,   key: 'text',        name: 'sim time (t)',  tooltip: 'Deterministic simulation clock used by periodic forcing gamma*cos(omega*t)', readOnly: true, serializable: false }),
            model:       ParamChoice({ obj: c,          key: 'model',       choice: VDP_MODELS,    name: 'model',      tooltip: 'vdp (Van der Pol relaxation oscillator) or duffing (double-well & forced chaos)', onChange: onCouple }),
            integrator:  ParamChoice({ obj: c,          key: 'integrator',  choice: VDP_INTEGRATORS, name: 'integrator', tooltip: 'rk2 (explicit midpoint) or verlet (semi-implicit Velocity-Verlet for stiff VdP)', onChange: onCouple }),
            D:           ParamFloat({  obj: c,          key: 'D',           min: 0.0, max: 2.0, step: 0.01, name: 'diffusion (D)', tooltip: 'Spatial wave coupling D * Delta_g u_k', onChange: onCouple }),
            vDiff:       ParamFloat({  obj: c,          key: 'vDiff',       min: 0.0, max: 0.5, step: 0.005, name: 'v-damp (\u03BD_v)', tooltip: 'Weak velocity diffusion guard nu_v * Delta_g v_k for stiff relaxation shocks', onChange: onCouple }),
            kappa:       ParamFloat({  obj: c,          key: 'kappa',       min: -2.0, max: 2.0, step: 0.05, name: 'coupling (\u03BA)', tooltip: 'All-to-all mean-field coupling kappa*(mean(u) - u_k): >0 sync, <0 anti-phase', onChange: onCouple }),
            muVdp:       ParamFloat({  obj: c,          key: 'muVdp',       min: 0.0, max: 6.0, step: 0.05, name: 'VdP \u03BC', tooltip: 'Van der Pol nonlinearity strength mu*(1 - u^2)*v', onChange: onCouple }),
            delta:       ParamFloat({  obj: c,          key: 'delta',       min: 0.0, max: 2.0, step: 0.01, name: 'Duffing \u03B4', tooltip: 'Duffing linear damping -delta*v', onChange: onCouple }),
            alpha:       ParamFloat({  obj: c,          key: 'alpha',       min: -2.0, max: 3.0, step: 0.05, name: 'Duffing \u03B1', tooltip: 'Duffing linear stiffness +alpha*u (>0 gives double well)', onChange: onCouple }),
            beta:        ParamFloat({  obj: c,          key: 'beta',        min: 0.0, max: 3.0, step: 0.05, name: 'Duffing \u03B2', tooltip: 'Duffing cubic restoring term -beta*u^3', onChange: onCouple }),
            gamma:       ParamFloat({  obj: c,          key: 'gamma',       min: 0.0, max: 2.0, step: 0.01, name: 'forcing (\u03B3)', tooltip: 'Periodic kick gamma*cos(omega*t) (strictly gated to 0 in signed-z2 mode)', onChange: onCouple }),
            omega:       ParamFloat({  obj: c,          key: 'omega',       min: 0.1, max: 4.0, step: 0.02, name: 'freq (\u03C9)', tooltip: 'Forcing angular frequency omega', onChange: onCouple }),
            deltaT:      ParamFloat({  obj: c,          key: 'deltaT',      min: 0.001, max: 0.10, step: 0.001, name: 'time step', tooltip: 'Deterministic integration step dt (guarded by wave/viscosity CFL)', onChange: notifyChange }),
            stepsCount:  ParamInt({    obj: c,          key: 'stepsCount',  min: 1, max: 120, step: 1, name: 'steps/pass', tooltip: 'Substeps per animation frame', onChange: notifyChange }),
            symInterval: ParamInt({    obj: c,          key: 'symInterval', min: 0, max: 32, step: 1, name: 'sym interval', tooltip: 'Substeps between halo symmetrization passes', onChange: notifyChange }),
            useLaplas9:  ParamBool({   obj: c,          key: 'useLaplas9',  name: '9-pt', tooltip: 'Isotropic 9-point Mehrstellen Laplacian', onChange: notifyChange }),
            metric:      ParamChoice({ obj: c,          key: 'metric',      choice: ['auto', ...METRIC_MODES.filter(m => m !== 'auto')], name: 'metric', tooltip: 'Conformal orbifold metric (Delta_g = mu^2 Delta_Euc)', onChange: notifyChange }),
            metricScale: ParamFloat({  obj: c,          key: 'metricScale', min: 0.01, max: 10.0, step: 0.01, name: 'metric scale', tooltip: 'Conformal metric scale factor', onChange: notifyChange }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const vdpFolder  = ParamUiFolder({ name: 'Van der Pol params', open: mConfig.model === 'vdp' });
        const duffFolder = ParamUiFolder({ name: 'Duffing params', open: mConfig.model === 'duffing' });
        const advFolder  = ParamUiFolder({ name: 'numerics & metric', open: false });
        const stepRow    = ParamUiRow({ name: 'dt / steps', tooltip: 'Time step and substeps per frame' });
        return {
            preset:     p.preset,
            regimeInfo: p.regimeInfo,
            simTime:    p.simTime,
            model:      p.model,
            integrator: p.integrator,
            D:          p.D,
            kappa:      p.kappa,
            stepsCount: p.stepsCount,
            _vdpFolder: vdpFolder,
            muVdp:      vdpFolder.contain(p.muVdp),
            _duffFolder: duffFolder,
            delta:      duffFolder.contain(p.delta),
            alpha:      duffFolder.contain(p.alpha),
            beta:       duffFolder.contain(p.beta),
            gamma:      duffFolder.contain(p.gamma),
            omega:      duffFolder.contain(p.omega),
            _advFolder: advFolder,
            vDiff:      advFolder.contain(p.vDiff),
            _stepRow:   advFolder.contain(stepRow),
            deltaT:     advFolder.contain(stepRow.contain(p.deltaT, { tooltip: 'Integration time step dt' })),
            symInterval: advFolder.contain(stepRow.contain(p.symInterval, { tooltip: 'Halo sym interval' })),
            useLaplas9: advFolder.contain(p.useLaplas9),
            metric:     advFolder.contain(p.metric),
            metricScale: advFolder.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      2,
            labels:        ['u', 'v'],
            strengthLabel: 'Strength',
            drawToolName:  'pattern.vdpBrush',
            drawToolLabel: 'Use in Oscillator Brush (D)',
            onPick: (sample) => {
                if (!mSimCtx?.isAnyColorSymActive?.() || !sample?.pnt) return;
                const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                if (!res || !Array.isArray(res.classes) || res.classes.length === 0) return;
                let bestIdx = 0;
                for (let i = 1; i < res.classes.length; i++) {
                    if (res.classes[i].amp > res.classes[bestIdx].amp) bestIdx = i;
                }
                if (res.classes[bestIdx].amp > 0.01) mSimCtx.setActiveClass?.(bestIdx);
            },
            formatSample: (vals, sample) => {
                const tStr = (mSimCtx?.getSimTime?.() ?? 0).toFixed(2);
                if (mSimCtx?.isAnyColorSymActive?.() && sample?.pnt) {
                    const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                    if (res?.mode === 'signed-z2') {
                        const sgn = res.u >= 0 ? '+1' : '-1';
                        return `u:${res.u.toFixed(3)} v:${res.v.toFixed(3)} \u00B7 ${sgn} \u00B7 t=${tStr}`;
                    }
                    if (res && Array.isArray(res.classes) && res.classes.length > 0) {
                        let bestIdx = 0;
                        for (let i = 1; i < res.classes.length; i++) {
                            if (res.classes[i].amp > res.classes[bestIdx].amp) bestIdx = i;
                        }
                        const b = res.classes[bestIdx];
                        return `L${bestIdx + 1}: (u:${b.u.toFixed(2)}, v:${b.v.toFixed(2)}) \u00B7 t=${tStr}`;
                    }
                }
                if (Array.isArray(vals) && vals.length >= 2) {
                    return `u:${Number(vals[0]).toFixed(3)} v:${Number(vals[1]).toFixed(3)} \u00B7 t=${tStr}`;
                }
                return null;
            },
            presets: [
                { label: 'Positive Kick (+u, +v)', values: [1.4, 0.8, 0, 1] },
                { label: 'Negative Kick (-u, -v)', values: [-1.4, -0.8, 0, 1] },
                { label: 'Velocity Pulse (+v)',    values: [0.0, 2.0, 0, 1] },
            ],
        };
    }

    return {
        init,
        setGroup,
        getMetricParams:    () => resolveMetric().mp,
        getRequiredPrograms,
        getId:              () => mIdRef.id,
        setId:              (id) => { mIdRef.id = id; },
        setOnIdChange:      (fn) => { mOnIdChange = fn; },
        setOnChange:        (fn) => { mOnChange = fn; },
        getName:            () => mIdRef.id || 'Oscillator step',
        getClassName:       () => MYNAME,
        getParams,
        getPanelParams,
        updateRegimeInfo,
        getEffectiveGamma:  () => effectiveGamma(),
        getBrushInfo,
        getStepsCount:      () => mConfig.stepsCount,
        get enabled()       { return !!mConfig.enabled; },
        process,
    };
}

export { VdPDuffingWorker };
