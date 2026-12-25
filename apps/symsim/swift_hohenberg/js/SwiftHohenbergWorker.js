/**
 * SwiftHohenbergWorker.js
 *
 * ProcessingWorker: multi-pass operator splitting for Swift-Hohenberg,
 * conserved Phase-Field Crystal (PFC), Lifshitz-Petrich dual-scale
 * quasicrystals, and G-invariant spatial modulation r(p):
 *
 *   Standard SH (2-pass):
 *     w_k = (k_0^2 + Delta_g) u_k -> halo sym -> du_k/dt = r(p)*u_k - (k_0^2 + Delta_g) w_k + b*u_k^2 - u_k^3 - kappa*u_k*(Q - u_k^2)
 *
 *   Conserved PFC (3-pass, independent mass conservation per color):
 *     w_k = (k_0^2 + Delta_g) u_k -> halo sym -> mu_k = -r(p)*u_k + (k_0^2 + Delta_g) w_k - b*u_k^2 + u_k^3 + kappa*u_k*(Q - u_k^2) -> halo sym -> du_k/dt = Delta_g mu_k
 *
 *   Lifshitz-Petrich Quasicrystal (4-pass, 5-pass with PFC):
 *     -(k_1^2 + Delta_g)^2 (k_2^2 + Delta_g)^2 u_k,   k_2 / k_1 = 2 cos(pi/12)
 *
 *   Signed Z_2 mode:
 *     b is strictly gated to 0 so u -> -u commutes across odd walls.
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
    SH_programs,
    shFragments,
    SH_LP_RATIO,
    METRIC_MODES,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    buildKulkarniPinkallMetricField,
} from './modules.js';

const MYNAME = 'SwiftHohenbergWorker';

export const SH_RMOD_MODES = ['off', 'center bump', 'center dip', 'ring', 'metric'];
const SH_RMOD_ID = {
    'off':         0,
    'center bump': 1,
    'center dip':  2,
    'ring':        3,
    'metric':      4,
};

export const SH_REGIME_PRESETS = {
    'Fingerprint Labyrinths (S_N)':  { r: 0.28, k0: 0.65, b:  0.00, kappa: 1.40, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.025, stepsCount: 18 },
    'Hexagonal Dots (S_N)':          { r: 0.22, k0: 0.65, b:  0.85, kappa: 1.50, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.022, stepsCount: 18 },
    'Honeycomb Lattice (S_N)':       { r: 0.24, k0: 0.65, b: -0.75, kappa: 1.40, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.022, stepsCount: 18 },
    'Multi-Color S_N Patches':       { r: 0.34, k0: 0.68, b:  0.20, kappa: 2.20, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.020, stepsCount: 18 },
    'Signed Z_2 Stripes (b=0)':      { r: 0.30, k0: 0.62, b:  0.00, kappa: 0.00, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.025, stepsCount: 20 },
    'PFC Crystalline Grains':        { r: 0.32, k0: 0.72, b:  0.00, kappa: 1.40, conservedPFC: true,  lifshitzPetrich: false, lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.007, stepsCount: 30 },
    'Lifshitz-Petrich Quasicrystal': { r: 0.22, k0: 0.85, b:  0.65, kappa: 1.60, conservedPFC: false, lifshitzPetrich: true,  lpC: 1.0, rModMode: 'off',         rModAmp: 0.00, deltaT: 0.0038, stepsCount: 32 },
    'Modulated Cone-Locking r(p)':   { r: 0.05, k0: 0.66, b:  0.55, kappa: 1.50, conservedPFC: false, lifshitzPetrich: false, lpC: 1.0, rModMode: 'center bump', rModAmp: 0.45, deltaT: 0.022, stepsCount: 20 },
};

export const SH_PRESET_NAMES = Object.keys(SH_REGIME_PRESETS);

function SwiftHohenbergWorker(options = {}) {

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
    const mIdRef        = { id: options.id ?? 'SH simulation' };
    const mRegimeRef    = { info: '' };

    const mConfig = {
        enabled:         options.enabled         ?? true,
        preset:          options.preset          ?? SH_PRESET_NAMES[0],
        r:               options.r               ?? 0.28,
        k0:              options.k0              ?? 0.65,
        b:               options.b               ?? 0.00,
        kappa:           options.kappa           ?? 1.40,
        conservedPFC:    options.conservedPFC    ?? false,
        lifshitzPetrich: options.lifshitzPetrich ?? false,
        lpC:             options.lpC             ?? 1.00,
        rModMode:        options.rModMode        ?? 'off',
        rModAmp:         options.rModAmp         ?? 0.00,
        deltaT:          options.deltaT          ?? 0.025,
        stepsCount:      options.stepsCount      ?? 18,
        symInterval:     options.symInterval     ?? 1,
        useLaplas9:      options.useLaplas9      ?? true,
        metric:          options.metric          ?? 'auto',
        metricScale:     options.metricScale     ?? 1.0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function updateRegimeInfo(cs = null) {
        const state = cs || mSimCtx?.getColorSymState?.() || null;
        const rawB = Number(mConfig.b) || 0;
        const isZ2 = !!(state && state.active && state.mode === 'signed-z2');
        const effB = isZ2 ? 0.0 : rawB;
        const opTag = mConfig.lifshitzPetrich ? 'LP-12' : 'SH';
        const pfcTag = mConfig.conservedPFC ? ' PFC' : '';
        const modTag = (mConfig.rModMode !== 'off' && Math.abs(Number(mConfig.rModAmp) || 0) > 1e-6) ? ' r(p)' : '';

        if (!state || !state.active) {
            mRegimeRef.info = `N=1 ${opTag}${pfcTag}${modTag} \u00B7 r=${Number(mConfig.r).toFixed(2)}, k0=${Number(mConfig.k0).toFixed(2)}, b=${effB.toFixed(2)}`;
        } else if (isZ2) {
            const gateNote = Math.abs(rawB) > 1e-6 ? ' (b gated to 0: signed Z_2)' : '';
            mRegimeRef.info = `signed Z_2 ${opTag}${pfcTag}${modTag} \u00B7 r=${Number(mConfig.r).toFixed(2)}, b=0.00${gateNote}`;
        } else {
            mRegimeRef.info = `S_${state.n} ${opTag}${pfcTag}${modTag} \u00B7 r=${Number(mConfig.r).toFixed(2)}, b=${effB.toFixed(2)}, \u03BA=${Number(mConfig.kappa).toFixed(2)}`;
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
        const p = SH_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            params.r.setValue(p.r);
            params.k0.setValue(p.k0);
            params.b.setValue(p.b);
            params.kappa.setValue(p.kappa);
            params.conservedPFC.setValue(!!p.conservedPFC);
            params.lifshitzPetrich.setValue(!!p.lifshitzPetrich);
            params.lpC.setValue(p.lpC ?? 1.0);
            params.rModMode.setValue(p.rModMode || 'off');
            params.rModAmp.setValue(p.rModAmp ?? 0.0);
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
        initFragments(shFragments);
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
        const pfc = !!mConfig.conservedPFC;
        if (mSimCtx?.isSignedZ2Active?.()) {
            const list = [
                { builder: SH_programs, name: 'shOpSignedZ2',   label: 'Signed Z_2 SH Operator', weight: 1, expectedMs: 110 },
                { builder: SH_programs, name: pfc ? 'shPfcMuSignedZ2' : 'shStepSignedZ2', label: pfc ? 'Signed Z_2 PFC Potential' : 'Signed Z_2 SH Step', weight: 1, expectedMs: 110 },
            ];
            if (pfc) list.push({ builder: SH_programs, name: 'shPfcStepSignedZ2', label: 'Signed Z_2 PFC Step', weight: 1, expectedMs: 110 });
            return list;
        }
        if (mSimCtx?.isColorSymActive?.()) {
            const list = [
                { builder: SH_programs, name: 'shOpLayers', label: 'Multi-Phase SH Operator', weight: 1, expectedMs: 150 },
                { builder: SH_programs, name: pfc ? 'shPfcMuLayers' : 'shStepLayers', label: pfc ? 'Multi-Phase PFC Potential' : 'Multi-Phase SH Step', weight: 1, expectedMs: 150 },
            ];
            if (pfc) list.push({ builder: SH_programs, name: 'shPfcStepLayers', label: 'Multi-Phase PFC Step', weight: 1, expectedMs: 150 });
            return list;
        }
        const list = [
            { builder: SH_programs, name: 'shOpScalar', label: 'Scalar SH Operator', weight: 1, expectedMs: 90 },
            { builder: SH_programs, name: pfc ? 'shPfcMuScalar' : 'shStepScalar', label: pfc ? 'Scalar PFC Potential' : 'Scalar SH Step', weight: 1, expectedMs: 90 },
        ];
        if (pfc) list.push({ builder: SH_programs, name: 'shPfcStepScalar', label: 'Scalar PFC Step', weight: 1, expectedMs: 90 });
        return list;
    }

    function commonParams() {
        const c = mConfig;
        const k0 = Number.isFinite(Number(c.k0)) ? Math.max(0.15, Math.min(1.5, Number(c.k0))) : 0.65;
        const k1Sq = k0 * k0;
        const k2Sq = k1Sq * SH_LP_RATIO * SH_LP_RATIO;
        const useLP = !!c.lifshitzPetrich;
        const lpC = Number.isFinite(Number(c.lpC)) ? Math.max(0.05, Number(c.lpC)) : 1.0;
        return {
            r:         Number.isFinite(Number(c.r)) ? Number(c.r) : 0.28,
            k0,
            k1Sq,
            k2Sq,
            finalK2:   useLP ? k2Sq : k1Sq,
            opScale:   useLP ? lpC : 1.0,
            b:         Number.isFinite(Number(c.b)) ? Number(c.b) : 0.0,
            kappa:     Number.isFinite(Number(c.kappa)) ? Math.max(0.0, Number(c.kappa)) : 1.4,
            usePFC:    !!c.conservedPFC,
            useLP,
            lpC,
            rModMode:  SH_RMOD_ID[c.rModMode] ?? 0,
            rModAmp:   Number.isFinite(Number(c.rModAmp)) ? Number(c.rModAmp) : 0.0,
            dt:        Number.isFinite(Number(c.deltaT)) ? Math.max(0.0005, Number(c.deltaT)) : 0.025,
            steps:     Math.max(1, Math.round(c.stepsCount)),
            symEvery:  Math.max(0, Math.round(c.symInterval)),
            useLap9:   !!c.useLaplas9,
        };
    }

    // ── Multi-component S_N path ──────────────────────────────────────────────

    function processLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const aux    = ctx.getAuxLayersBuffer ? ctx.getAuxLayersBuffer() : null;
        const cs     = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!layers || !aux || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const p = commonParams();
        const opProg      = SH_programs.getProgram(gl, 'shOpLayers');
        const stepProg    = p.usePFC ? null : SH_programs.getProgram(gl, 'shStepLayers');
        const pfcMuProg   = p.usePFC ? SH_programs.getProgram(gl, 'shPfcMuLayers') : null;
        const pfcStepProg = p.usePFC ? SH_programs.getProgram(gl, 'shPfcStepLayers') : null;
        if (!opProg || (!p.usePFC && !stepProg) || (p.usePFC && (!pfcMuProg || !pfcStepProg))) return;

        const { mp, useOrb } = resolveMetric();
        if (typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());

        const baseUni = {
            u_aspect:           layers.height / layers.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uLayerCount:        layers.layerCount,
            uSliceCount:        layers.sliceCount,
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

        const runOpPass = (srcTex, k2) => {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, aux.width, aux.height);
            opProg.bind();
            opProg.setUniforms({ ...baseUni, uK2: k2 });
            for (let s = 0; s < layers.sliceCount; s++) {
                opProg.setUniforms({
                    uSrcLayers:  srcTex,
                    uSliceIndex: s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                opProg.blit(aux.writeFBOs[s]);
            }
            aux.swap();
            if (activeSym) ctx.applySymmetry('aux', { silent: true });
        };

        const reactUni = {
            ...baseUni,
            uR:            p.r,
            uK0:           p.k0,
            uK2:           p.finalK2,
            uOpScale:      p.opScale,
            uB:            p.b,
            uKappa:        p.kappa,
            uUseLP:        p.useLP,
            uLpC:          p.lpC,
            uRModMode:     p.rModMode,
            uRModAmp:      p.rModAmp,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uDeltaT:       p.dt,
        };

        for (let i = 0; i < p.steps; i++) {
            // Operator splitting: 1 pass for SH/PFC, 3 passes for Lifshitz-Petrich
            runOpPass(layers.readTex, p.k1Sq);
            if (p.useLP) {
                runOpPass(aux.readTex, p.k2Sq);
                runOpPass(aux.readTex, p.k1Sq);
            }

            if (p.usePFC) {
                // Compute mu_k into aux (reusing ping-pong array), halo sym, then Delta_g mu_k
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, aux.width, aux.height);
                pfcMuProg.bind();
                pfcMuProg.setUniforms(reactUni);
                for (let s = 0; s < layers.sliceCount; s++) {
                    pfcMuProg.setUniforms({
                        uPhaseLayers: layers.readTex,
                        uAuxLayers:   aux.readTex,
                        uSliceIndex:  s,
                        ...(metricTex ? { uMetricTex: metricTex } : {}),
                    });
                    pfcMuProg.blit(aux.writeFBOs[s]);
                }
                aux.swap();
                if (activeSym) ctx.applySymmetry('aux', { silent: true });

                gl.disable(gl.BLEND);
                gl.viewport(0, 0, layers.width, layers.height);
                pfcStepProg.bind();
                pfcStepProg.setUniforms(reactUni);
                for (let s = 0; s < layers.sliceCount; s++) {
                    pfcStepProg.setUniforms({
                        uPhaseLayers: layers.readTex,
                        uAuxLayers:   aux.readTex,
                        uSliceIndex:  s,
                        ...(metricTex ? { uMetricTex: metricTex } : {}),
                    });
                    pfcStepProg.blit(layers.writeFBOs[s]);
                }
                layers.swap();
            } else {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, layers.width, layers.height);
                stepProg.bind();
                stepProg.setUniforms(reactUni);
                for (let s = 0; s < layers.sliceCount; s++) {
                    stepProg.setUniforms({
                        uPhaseLayers: layers.readTex,
                        uAuxLayers:   aux.readTex,
                        uSliceIndex:  s,
                        ...(metricTex ? { uMetricTex: metricTex } : {}),
                    });
                    stepProg.blit(layers.writeFBOs[s]);
                }
                layers.swap();
            }

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('substep', { silent: true });
            }
        }

        ctx.syncPreviewBuffer?.();
    }

    // ── Compact 1-buffer signed Z_2 path ──────────────────────────────────────

    function processSignedZ2(ctx) {
        const sb = ctx.getSignedBuffer ? ctx.getSignedBuffer() : null;
        if (!sb) return;
        const gl = mGLCtx.gl;
        const p = commonParams();
        const opProg      = SH_programs.getProgram(gl, 'shOpSignedZ2');
        const stepProg    = p.usePFC ? null : SH_programs.getProgram(gl, 'shStepSignedZ2');
        const pfcMuProg   = p.usePFC ? SH_programs.getProgram(gl, 'shPfcMuSignedZ2') : null;
        const pfcStepProg = p.usePFC ? SH_programs.getProgram(gl, 'shPfcStepSignedZ2') : null;
        if (!opProg || (!p.usePFC && !stepProg) || (p.usePFC && (!pfcMuProg || !pfcStepProg))) return;

        const { mp, useOrb } = resolveMetric();
        if (typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());

        const baseUni = {
            u_aspect:           sb.height / sb.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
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

        const runOpPass = (fromR, k2) => {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, sb.width, sb.height);
            opProg.bind();
            opProg.setUniforms({
                ...baseUni,
                uSignedBuffer: sb.read,
                uK2:           k2,
                uFromR:        fromR,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            opProg.blit(sb.write);
            sb.swap();
            if (activeSym) ctx.applySymmetry('signed', { silent: true });
        };

        const reactUni = {
            ...baseUni,
            uR:            p.r,
            uK0:           p.k0,
            uK2:           p.finalK2,
            uOpScale:      p.opScale,
            uUseLP:        p.useLP,
            uLpC:          p.lpC,
            uRModMode:     p.rModMode,
            uRModAmp:      p.rModAmp,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uDeltaT:       p.dt,
        };

        for (let i = 0; i < p.steps; i++) {
            runOpPass(true, p.k1Sq);
            if (p.useLP) {
                runOpPass(false, p.k2Sq);
                runOpPass(false, p.k1Sq);
            }

            if (p.usePFC) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, sb.width, sb.height);
                pfcMuProg.bind();
                pfcMuProg.setUniforms({ ...reactUni, uSignedBuffer: sb.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                pfcMuProg.blit(sb.write);
                sb.swap();
                if (activeSym) ctx.applySymmetry('signed', { silent: true });

                gl.disable(gl.BLEND);
                gl.viewport(0, 0, sb.width, sb.height);
                pfcStepProg.bind();
                pfcStepProg.setUniforms({ ...reactUni, uSignedBuffer: sb.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                pfcStepProg.blit(sb.write);
                sb.swap();
            } else {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, sb.width, sb.height);
                stepProg.bind();
                stepProg.setUniforms({ ...reactUni, uSignedBuffer: sb.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                stepProg.blit(sb.write);
                sb.swap();
            }

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('signed', { silent: true });
            }
        }

        ctx.syncPreviewBuffer?.();
    }

    // ── Plain RG32F single-field path (zero extra VRAM) ───────────────────────

    function processScalar(buffer, ctx) {
        if (!buffer) return;
        const gl = mGLCtx.gl;
        const p = commonParams();
        const opProg      = SH_programs.getProgram(gl, 'shOpScalar');
        const stepProg    = p.usePFC ? null : SH_programs.getProgram(gl, 'shStepScalar');
        const pfcMuProg   = p.usePFC ? SH_programs.getProgram(gl, 'shPfcMuScalar') : null;
        const pfcStepProg = p.usePFC ? SH_programs.getProgram(gl, 'shPfcStepScalar') : null;
        if (!opProg || (!p.usePFC && !stepProg) || (p.usePFC && (!pfcMuProg || !pfcStepProg))) return;

        const { mp, useOrb } = resolveMetric();
        if (ctx && typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const bounds = (ctx && ctx.getDomainBounds) ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const activeSym = !!(ctx && ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());

        const baseUni = {
            u_aspect:           buffer.height / buffer.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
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

        const runOpPass = (fromR, k2) => {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            opProg.bind();
            opProg.setUniforms({
                ...baseUni,
                uSource: buffer.read,
                uK2:     k2,
                uFromR:  fromR,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            opProg.blit(buffer.write);
            buffer.swap();
            if (activeSym) ctx.applySymmetry('scalar', { silent: true });
        };

        const reactUni = {
            ...baseUni,
            uR:            p.r,
            uK0:           p.k0,
            uK2:           p.finalK2,
            uOpScale:      p.opScale,
            uB:            p.b,
            uUseLP:        p.useLP,
            uLpC:          p.lpC,
            uRModMode:     p.rModMode,
            uRModAmp:      p.rModAmp,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uDeltaT:       p.dt,
        };

        for (let i = 0; i < p.steps; i++) {
            runOpPass(true, p.k1Sq);
            if (p.useLP) {
                runOpPass(false, p.k2Sq);
                runOpPass(false, p.k1Sq);
            }

            if (p.usePFC) {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, buffer.width, buffer.height);
                pfcMuProg.bind();
                pfcMuProg.setUniforms({ ...reactUni, uSource: buffer.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                pfcMuProg.blit(buffer.write);
                buffer.swap();
                if (activeSym) ctx.applySymmetry('scalar', { silent: true });

                gl.disable(gl.BLEND);
                gl.viewport(0, 0, buffer.width, buffer.height);
                pfcStepProg.bind();
                pfcStepProg.setUniforms({ ...reactUni, uSource: buffer.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                pfcStepProg.blit(buffer.write);
                buffer.swap();
            } else {
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, buffer.width, buffer.height);
                stepProg.bind();
                stepProg.setUniforms({ ...reactUni, uSource: buffer.read, ...(metricTex ? { uMetricTex: metricTex } : {}) });
                stepProg.blit(buffer.write);
                buffer.swap();
            }

            if (activeSym && p.symEvery > 0 && ((i + 1) % p.symEvery === 0) && (i + 1) < p.steps) {
                ctx.applySymmetry('scalar', { silent: true });
            }
        }
    }

    function process(buffer, _time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simContext || mSimCtx;
        if (ctx && typeof ctx.isSignedZ2Active === 'function' && ctx.isSignedZ2Active()) {
            processSignedZ2(ctx);
        } else if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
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
            id:              ParamString({ obj: mIdRef,     key: 'id',              name: 'id',             tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:         ParamBool({   obj: c,          key: 'enabled',         name: 'enabled',        tooltip: 'Toggle PDE step', onChange: notifyChange }),
            preset:          ParamChoice({ obj: c,          key: 'preset',          choice: SH_PRESET_NAMES, name: 'regime', tooltip: 'Curated Swift-Hohenberg / PFC / Quasicrystal parameter regime', onChange: onPresetChanged }),
            regimeInfo:      ParamString({ obj: mRegimeRef, key: 'info',            name: 'symmetry',       tooltip: 'Active symmetry, operator order, and b=0 gating status', readOnly: true, serializable: false }),
            r:               ParamFloat({  obj: c,          key: 'r',               min: -0.6, max: 1.2, step: 0.02, name: 'control (r)', tooltip: 'Control parameter r (bifurcation threshold at r = 0)', onChange: onCouple }),
            k0:              ParamFloat({  obj: c,          key: 'k0',              min: 0.25, max: 1.25, step: 0.01, name: 'wavenumber (k0)', tooltip: 'Preferred pattern wavenumber k_0 (controls stripe/dot spacing)', onChange: onCouple }),
            b:               ParamFloat({  obj: c,          key: 'b',               min: -1.5, max: 1.5, step: 0.05, name: 'asymmetry (b)', tooltip: 'Quadratic b*u_k^2 term: 0 = stripes, >0 = hexagons, <0 = honeycomb (gated to 0 in signed Z_2)', onChange: onCouple }),
            kappa:           ParamFloat({  obj: c,          key: 'kappa',           min: 0.0, max: 4.0, step: 0.05, name: 'competition (\u03BA)', tooltip: 'Cross-color repulsion \u03BA*u_k*(Q - u_k^2)', onChange: onCouple }),
            conservedPFC:    ParamBool({   obj: c,          key: 'conservedPFC',    name: 'conserved PFC',  tooltip: '3-pass Phase-Field Crystal: conserves each color mean density', onChange: onCouple }),
            lifshitzPetrich: ParamBool({   obj: c,          key: 'lifshitzPetrich', name: 'quasicrystal (LP)', tooltip: 'Lifshitz-Petrich dual-scale operator with k_2/k_1 = 2 cos(pi/12)', onChange: onCouple }),
            lpC:             ParamFloat({  obj: c,          key: 'lpC',             min: 0.1, max: 4.0, step: 0.05, name: 'LP stiffness (c)', tooltip: 'Scale factor c on -(k_1^2+Delta)^2 (k_2^2+Delta)^2', onChange: onCouple }),
            rModMode:        ParamChoice({ obj: c,          key: 'rModMode',        choice: SH_RMOD_MODES, name: 'r(p) mod', tooltip: 'G-invariant spatial modulation of r(p) inside F', onChange: onCouple }),
            rModAmp:         ParamFloat({  obj: c,          key: 'rModAmp',         min: -1.0, max: 1.0, step: 0.05, name: 'r(p) amp', tooltip: 'Amplitude of G-invariant spatial modulation', onChange: onCouple }),
            deltaT:          ParamFloat({  obj: c,          key: 'deltaT',          min: 0.0005, max: 0.06, step: 0.001, name: 'time step', tooltip: 'Explicit integration time step (guarded by 4th/6th/8th-order CFL)', onChange: notifyChange }),
            stepsCount:      ParamInt({    obj: c,          key: 'stepsCount',      min: 1, max: 200, step: 1, name: 'steps/pass', tooltip: 'PDE substeps per animation frame', onChange: notifyChange }),
            symInterval:     ParamInt({    obj: c,          key: 'symInterval',     min: 0, max: 32, step: 1, name: 'sym interval', tooltip: 'Substeps between field-halo symmetrization (aux/mu halo is always symmetrized)', onChange: notifyChange }),
            useLaplas9:      ParamBool({   obj: c,          key: 'useLaplas9',      name: '9-pt', tooltip: 'Isotropic 9-point Mehrstellen Laplacian', onChange: notifyChange }),
            metric:          ParamChoice({ obj: c,          key: 'metric',          choice: ['auto', ...METRIC_MODES.filter(m => m !== 'auto')], name: 'metric', tooltip: 'Conformal orbifold metric (Delta_g = mu^2 Delta_Euc)', onChange: notifyChange }),
            metricScale:     ParamFloat({  obj: c,          key: 'metricScale',     min: 0.01, max: 10.0, step: 0.01, name: 'metric scale', tooltip: 'Conformal metric scale factor', onChange: notifyChange }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const variantsFolder = ParamUiFolder({ name: 'PFC / quasicrystal / r(p)', open: false });
        const advFolder      = ParamUiFolder({ name: 'numerics & metric', open: false });
        const stepRow        = ParamUiRow({ name: 'dt / steps', tooltip: 'Time step and substeps per frame' });
        return {
            preset:          p.preset,
            regimeInfo:      p.regimeInfo,
            r:               p.r,
            k0:              p.k0,
            b:               p.b,
            kappa:           p.kappa,
            stepsCount:      p.stepsCount,
            _variantsFolder: variantsFolder,
            conservedPFC:    variantsFolder.contain(p.conservedPFC),
            lifshitzPetrich: variantsFolder.contain(p.lifshitzPetrich),
            lpC:             variantsFolder.contain(p.lpC),
            rModMode:        variantsFolder.contain(p.rModMode),
            rModAmp:         variantsFolder.contain(p.rModAmp),
            _advFolder:      advFolder,
            _stepRow:        advFolder.contain(stepRow),
            deltaT:          advFolder.contain(stepRow.contain(p.deltaT, { tooltip: 'Integration time step' })),
            symInterval:     advFolder.contain(stepRow.contain(p.symInterval, { tooltip: 'Field halo sym interval' })),
            useLaplas9:      advFolder.contain(p.useLaplas9),
            metric:          advFolder.contain(p.metric),
            metricScale:     advFolder.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      1,
            labels:        ['u'],
            strengthLabel: 'Strength',
            drawToolName:  'pattern.shBrush',
            drawToolLabel: 'Use in Field Brush (D)',
            onPick: (sample) => {
                if (!mSimCtx?.isAnyColorSymActive?.() || !sample?.pnt) return;
                const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                if (!res || !Array.isArray(res.classes) || res.classes.length === 0) return;
                let bestIdx = 0;
                for (let i = 1; i < res.classes.length; i++) {
                    if (res.classes[i] > res.classes[bestIdx]) bestIdx = i;
                }
                if (res.classes[bestIdx] > 0.01) mSimCtx.setActiveClass?.(bestIdx);
            },
            formatSample: (_vals, sample) => {
                if (mSimCtx?.isAnyColorSymActive?.() && sample?.pnt) {
                    const res = mSimCtx.sampleColorLayersAt?.(sample.pnt);
                    if (res && res.mode === 'signed-z2') {
                        const cls = res.u >= 0 ? '+1' : '-1';
                        return `u:${res.u.toFixed(3)}  \u00B7  Sign ${cls}`;
                    }
                    if (res && Array.isArray(res.classes) && res.classes.length > 0) {
                        let bestIdx = 0;
                        for (let i = 1; i < res.classes.length; i++) {
                            if (res.classes[i] > res.classes[bestIdx]) bestIdx = i;
                        }
                        const ranked = res.classes
                            .map((v, i) => ({ i, v }))
                            .sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
                            .slice(0, 3)
                            .map(x => `u${x.i + 1}:${x.v.toFixed(2)}`)
                            .join(' ');
                        return `\u03A3u:${res.sumU.toFixed(3)}  \u00B7  Layer ${bestIdx + 1} [${ranked || '0.00'}]`;
                    }
                }
                return null;
            },
            presets: [
                { label: 'Crest (+0.8)', values: [0.8, 0, 0, 1] },
                { label: 'Trough (-0.8)', values: [-0.8, 0, 0, 1] },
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
        getName:         () => mIdRef.id || 'SH simulation',
        getClassName:    () => MYNAME,
        getParams,
        getPanelParams,
        updateRegimeInfo,
        getBrushInfo,
        getK0:           () => Number(mConfig.k0) || 0.65,
        getStepsCount:   () => mConfig.stepsCount,
        get enabled()    { return !!mConfig.enabled; },
        process,
    };
}

export { SwiftHohenbergWorker };
