/**
 * CahnHillardWorker.js
 *
 * ProcessingWorker: runs the 2-pass split for Multi-Phase & Non-Reciprocal
 * Cahn-Hilliard:
 *
 *   Pass 1 (chMuLayers):
 *     mu_k = 2*c_k*(1 - c_k)*(1 - 2*c_k)
 *          + 2*chi*(S - c_k)
 *          - eps^2 * Delta_g c_k
 *          + alpha_nr * (c_{k+1 mod N} - c_{k-1 mod N})
 *
 *   Halo symmetrization ('mu'):
 *     mu_k(p) = mu_{invPerm[k]}(g(p)) outside F
 *
 *   Pass 2 (chStepLayers):
 *     dc_k/dt = M * Delta_g (mu_k - mean(mu))
 *
 * where S = sum_j c_j and mean(mu) = (1/N) * sum_j mu_j.
 *   - alpha_nr = 0 gives full S_N symmetry for any subgroup H <= G (2 <= N <= 24).
 *   - alpha_nr != 0 is strictly gated via isCyclicShiftGroup(sidePerms, N)
 *     for N >= 3 (for N = 2, c_{k+1} - c_{k-1} == 0 identically).
 *   - Plain mode (colorMode === 'off') runs the exact single-field binary
 *     Cahn-Hilliard 2-pass split using (.r = c, .g = mu) in the primary
 *     RG32F buffer with zero extra TEXTURE_2D_ARRAY VRAM.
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
    CH_programs,
    chFragments,
    METRIC_MODES,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    buildKulkarniPinkallMetricField,
} from './modules.js';

const MYNAME = 'CahnHillardWorker';

export const CH_REGIME_PRESETS = {
    'NRCH Chasing Pinwheels (Z_N)':  { chi: 0.65, epsilon: 1.00, mobility: 1.0, alphaNr: 0.55, deltaT: 0.012 },
    'NRCH Traveling Bands (Z_N)':    { chi: 0.60, epsilon: 1.05, mobility: 1.0, alphaNr: 0.35, deltaT: 0.014 },
    'Spinodal Labyrinths (S_N)':     { chi: 0.45, epsilon: 1.10, mobility: 1.0, alphaNr: 0.00, deltaT: 0.015 },
    'Stained-Glass Coarsening (S_N)':{ chi: 0.75, epsilon: 1.05, mobility: 1.0, alphaNr: 0.00, deltaT: 0.014 },
    'Sharp Triple Junctions (S_N)':  { chi: 0.95, epsilon: 0.95, mobility: 1.0, alphaNr: 0.00, deltaT: 0.012 },
    'Binary Coarsening (N=1/2)':     { chi: 0.00, epsilon: 1.00, mobility: 1.0, alphaNr: 0.00, deltaT: 0.020 },
};

export const CH_PRESET_NAMES = Object.keys(CH_REGIME_PRESETS);

function CahnHillardWorker(options = {}) {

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
    const mIdRef        = { id: options.id ?? 'CH simulation' };
    const mRegimeRef    = { info: '' };

    const mConfig = {
        enabled:      options.enabled      ?? true,
        preset:       options.preset       ?? CH_PRESET_NAMES[0],
        chi:          options.chi          ?? 0.65,
        epsilon:      options.epsilon      ?? 1.00,
        mobility:     options.mobility     ?? 1.00,
        alphaNr:      options.alphaNr      ?? 0.55,
        deltaT:       options.deltaT       ?? 0.012,
        stepsCount:   options.stepsCount   ?? 16,
        symInterval:  options.symInterval  ?? 1,
        useLaplas9:   options.useLaplas9   ?? true,
        metric:       options.metric       ?? 'auto',
        metricScale:  options.metricScale  ?? 1.0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function updateRegimeInfo(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        if (!state || !state.active) {
            mRegimeRef.info = `N=1 binary CH · \u03B5=${Number(mConfig.epsilon).toFixed(2)}, M=${Number(mConfig.mobility).toFixed(2)}`;
        } else {
            const chi = Number(mConfig.chi) || 0;
            const rawA = Number(mConfig.alphaNr) || 0;
            const effA = (state.isCyclic && state.n >= 3) ? rawA : 0;
            const symTag = (Math.abs(effA) > 1e-6) ? `Z_${state.n} NRCH` : `S_${state.n}`;
            let gateNote = '';
            if (Math.abs(rawA) > 1e-6 && state.n < 3) {
                gateNote = ' (\u03B1_nr=0 for N=2)';
            } else if (Math.abs(rawA) > 1e-6 && !state.isCyclic) {
                gateNote = ' (\u03B1_nr gated to 0: non-cyclic)';
            }
            mRegimeRef.info = `${symTag} · \u03C7=${chi.toFixed(2)}, \u03B1=${effA.toFixed(2)}${gateNote}`;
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
        if (!mp || mp.kind !== METRIC_KIND_KLEINIAN || !mGroup) {
            return getDummyMetricTex();
        }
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
        const p = CH_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            params.chi.setValue(p.chi);
            params.epsilon.setValue(p.epsilon);
            params.mobility.setValue(p.mobility);
            params.alphaNr.setValue(p.alphaNr);
            params.deltaT.setValue(p.deltaT);
        }
        updateRegimeInfo();
        notifyChange();
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        if (glCtx?.gl) getMetricFormat(glCtx.gl);
        initFragments(chFragments);
        updateRegimeInfo();
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
        if (mSimCtx && typeof mSimCtx.setMetricParams === 'function') {
            mSimCtx.setMetricParams(resolveMetric().mp);
        }
        updateRegimeInfo();
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: CH_programs, name: 'chMuScalar',   label: 'Binary CH Potential', weight: 1, expectedMs: 100 },
            { builder: CH_programs, name: 'chStepScalar', label: 'Binary CH Step',      weight: 1, expectedMs: 100 },
        ];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            list.push(
                { builder: CH_programs, name: 'chMuLayers',   label: 'Multi-Phase CH Potential', weight: 1, expectedMs: 160 },
                { builder: CH_programs, name: 'chStepLayers', label: 'Multi-Phase CH Step',      weight: 1, expectedMs: 160 },
            );
        }
        return list;
    }

    // ── Processing ────────────────────────────────────────────────────────────

    function processLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const muBuf  = ctx.getMuLayersBuffer ? ctx.getMuLayersBuffer() : null;
        const cs     = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!layers || !muBuf || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const muProg   = CH_programs.getProgram(gl, 'chMuLayers');
        const stepProg = CH_programs.getProgram(gl, 'chStepLayers');
        if (!muProg || !stepProg) return;

        const c = mConfig;
        const { mp, useOrb } = resolveMetric();
        if (typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const stepsCount = Math.max(1, Math.round(c.stepsCount));
        const symEvery = Math.max(0, Math.round(c.symInterval));
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());

        // NRCH term is strictly gated to cyclic shift groups (pi(G) <= Z_N, N >= 3)
        const effAlpha = (cs.isCyclic && layers.layerCount >= 3) ? (Number(c.alphaNr) || 0.0) : 0.0;
        const effChi   = Number.isFinite(Number(c.chi)) ? Math.max(0.0, Number(c.chi)) : 0.65;
        const effEps   = Number.isFinite(Number(c.epsilon)) ? Math.max(0.1, Number(c.epsilon)) : 1.0;
        const effMob   = Number.isFinite(Number(c.mobility)) ? Math.max(0.0, Number(c.mobility)) : 1.0;
        const effDt    = Number.isFinite(Number(c.deltaT)) ? Math.max(0.0005, Number(c.deltaT)) : 0.012;

        const baseUni = {
            u_aspect:           layers.height / layers.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uLayerCount:        layers.layerCount,
            uSliceCount:        layers.sliceCount,
            uChi:               effChi,
            uEpsilon:           effEps,
            uAlphaNr:           effAlpha,
            uUseLaplas9:        !!c.useLaplas9,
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

        for (let i = 0; i < stepsCount; i++) {
            // Pass 1: compute mu_k into mMuLayers
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, muBuf.width, muBuf.height);
            muProg.bind();
            muProg.setUniforms(baseUni);
            for (let s = 0; s < layers.sliceCount; s++) {
                muProg.setUniforms({
                    uPhaseLayers: layers.readTex,
                    uSliceIndex:  s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                muProg.blit(muBuf.writeFBOs[s]);
            }
            muBuf.swap();

            // Halo symmetrization of mu before Pass 2 Laplacian
            if (activeSym) {
                ctx.applySymmetry('mu', { silent: true });
            }

            // Pass 2: dc_k/dt = M * Delta_g (mu_k - mean(mu))
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, layers.width, layers.height);
            stepProg.bind();
            stepProg.setUniforms({
                ...baseUni,
                uDeltaT:   effDt,
                uMobility: effMob,
            });
            for (let s = 0; s < layers.sliceCount; s++) {
                stepProg.setUniforms({
                    uPhaseLayers: layers.readTex,
                    uMuLayers:    muBuf.readTex,
                    uSliceIndex:  s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                stepProg.blit(layers.writeFBOs[s]);
            }
            layers.swap();

            if (activeSym && symEvery > 0 && ((i + 1) % symEvery === 0) && (i + 1) < stepsCount) {
                ctx.applySymmetry('substep', { silent: true });
            }
        }

        ctx.syncPreviewBuffer?.();
    }

    function processScalar(buffer, ctx) {
        if (!buffer) return;
        const gl = mGLCtx.gl;
        const muProg   = CH_programs.getProgram(gl, 'chMuScalar');
        const stepProg = CH_programs.getProgram(gl, 'chStepScalar');
        if (!muProg || !stepProg) return;

        const c = mConfig;
        const { mp, useOrb } = resolveMetric();
        if (ctx && typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const stepsCount = Math.max(1, Math.round(c.stepsCount));
        const symEvery = Math.max(0, Math.round(c.symInterval));
        const activeSym = !!(ctx && ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());
        const effEps = Number.isFinite(Number(c.epsilon)) ? Math.max(0.1, Number(c.epsilon)) : 1.0;
        const effMob = Number.isFinite(Number(c.mobility)) ? Math.max(0.0, Number(c.mobility)) : 1.0;
        const effDt  = Number.isFinite(Number(c.deltaT)) ? Math.max(0.0005, Number(c.deltaT)) : 0.02;

        const baseUni = {
            u_aspect:           buffer.height / buffer.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uEpsilon:           effEps,
            uUseLaplas9:        !!c.useLaplas9,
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

        for (let i = 0; i < stepsCount; i++) {
            // Pass 1: store (c, mu) into primary RG32F buffer
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            muProg.bind();
            muProg.setUniforms(baseUni);
            muProg.setUniforms({
                uSource: buffer.read,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            muProg.blit(buffer.write);
            buffer.swap();

            // Halo symmetrization of (c, mu) before Pass 2 Laplacian
            if (activeSym) {
                ctx.applySymmetry('scalar', { silent: true });
            }

            // Pass 2: dc/dt = M * Delta_g mu
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            stepProg.bind();
            stepProg.setUniforms({
                ...baseUni,
                uDeltaT:   effDt,
                uMobility: effMob,
            });
            stepProg.setUniforms({
                uSource: buffer.read,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            stepProg.blit(buffer.write);
            buffer.swap();

            if (activeSym && symEvery > 0 && ((i + 1) % symEvery === 0) && (i + 1) < stepsCount) {
                ctx.applySymmetry('scalar', { silent: true });
            }
        }
    }

    function process(buffer, _time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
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
            id:          ParamString({ obj: mIdRef,     key: 'id',          name: 'id',               tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:     ParamBool({   obj: c,          key: 'enabled',     name: 'enabled',          tooltip: 'Toggle PDE step', onChange: notifyChange }),
            preset:      ParamChoice({ obj: c,          key: 'preset',      choice: CH_PRESET_NAMES,  name: 'regime', tooltip: 'Curated Cahn-Hilliard / NRCH parameter regime', onChange: onPresetChanged }),
            regimeInfo:  ParamString({ obj: mRegimeRef, key: 'info',        name: 'symmetry',         tooltip: 'Active symmetry and non-reciprocal gating status', readOnly: true, serializable: false }),
            chi:         ParamFloat({  obj: c,          key: 'chi',         min: 0.0, max: 2.0, step: 0.05, name: 'interaction (\u03C7)', tooltip: 'Flory-Huggins repulsion 2\u03C7(S - c_k) driving phase separation and triple junctions', onChange: onCouple }),
            alphaNr:     ParamFloat({  obj: c,          key: 'alphaNr',     min: -1.5, max: 1.5, step: 0.05, name: 'NRCH (\u03B1_nr)', tooltip: 'Cyclic non-reciprocal chasing \u03B1_nr(c_{k+1} - c_{k-1}); strictly gated to Z_N (N >= 3)', onChange: onCouple }),
            epsilon:     ParamFloat({  obj: c,          key: 'epsilon',     min: 0.25, max: 2.5, step: 0.05, name: 'interface (\u03B5)', tooltip: 'Gradient-energy interface width \u03B5 in grid units', onChange: onCouple }),
            mobility:    ParamFloat({  obj: c,          key: 'mobility',    min: 0.0, max: 3.0, step: 0.05, name: 'mobility (M)', tooltip: 'Equal phase mobility M (equal M preserves exact color symmetry)', onChange: onCouple }),
            deltaT:      ParamFloat({  obj: c,          key: 'deltaT',      min: 0.0005, max: 0.1, step: 0.001, name: 'time step', tooltip: 'Explicit 2-pass time step (with analytical 4th-order CFL guard)', onChange: notifyChange }),
            stepsCount:  ParamInt({    obj: c,          key: 'stepsCount',  min: 1, max: 200, step: 1, name: 'steps/pass', tooltip: 'PDE substeps per animation frame', onChange: notifyChange }),
            symInterval: ParamInt({    obj: c,          key: 'symInterval', min: 0, max: 32, step: 1, name: 'sym interval', tooltip: 'Substeps between phase-halo symmetrization (mu halo is always symmetrized)', onChange: notifyChange }),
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
        const advFolder = ParamUiFolder({ name: 'interface & metric', open: false });
        const mobRow    = ParamUiRow({ name: 'M / dt', tooltip: 'Mobility and 2-pass integration time step' });
        return {
            preset:      p.preset,
            regimeInfo:  p.regimeInfo,
            chi:         p.chi,
            alphaNr:     p.alphaNr,
            epsilon:     p.epsilon,
            stepsCount:  p.stepsCount,
            symInterval: p.symInterval,
            _advFolder:  advFolder,
            _mobRow:     advFolder.contain(mobRow),
            mobility:    advFolder.contain(mobRow.contain(p.mobility, { tooltip: 'Equal phase mobility M' })),
            deltaT:      advFolder.contain(mobRow.contain(p.deltaT, { tooltip: 'Integration time step' })),
            useLaplas9:  advFolder.contain(p.useLaplas9),
            metric:      advFolder.contain(p.metric),
            metricScale: advFolder.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      1,
            labels:        ['c'],
            strengthLabel: 'Strength',
            drawToolName:  'pattern.chBrush',
            drawToolLabel: 'Use in Phase Brush (D)',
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
                        return `S:${res.sumC.toFixed(3)}  \u00B7  Phase ${bestIdx + 1} [${ranked || '0.00'}]`;
                    }
                }
                return null;
            },
            presets: [
                { label: 'Phase A (1)', values: [1.0, 0, 0, 1] },
                { label: 'Phase B (0)', values: [0.0, 0, 0, 1] },
            ],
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
        getName:         () => mIdRef.id || 'CH simulation',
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

export { CahnHillardWorker };
