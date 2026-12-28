/**
 * LotkaVolterraWorker.js
 *
 * ProcessingWorker: runs the single-pass explicit Euler PDE step for
 * Cyclic Competition / Generalized Lotka-Volterra:
 *
 *   du_k/dt = D * Delta_g u_k
 *           + u_k * [ 1 - u_k - c * (S - u_k) - alpha * (u_{k+1} - u_{k-1}) ]
 *
 * where S = sum_j u_j.
 *   - Equal diffusivity D preserves exact permutation symmetry.
 *   - alpha = 0 gives full S_N symmetry for any subgroup H <= G (2 <= N <= 24).
 *   - alpha != 0 is strictly gated to cyclic shift groups (pi(G) <= Z_N, N >= 3).
 *   - N = 1 (colorMode === 'off') reduces identically to Fisher-KPP.
 *
 * Includes named regime presets matching VisualPDE's (a, b) parameterization
 * via c = (a + b) / 2, alpha = (a - b) / 2 for N = 3.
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
    LV_programs,
    lvFragments,
    METRIC_MODES,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    buildKulkarniPinkallMetricField,
} from './modules.js';

const MYNAME = 'LotkaVolterraWorker';

export const LV_REGIME_PRESETS = {
    'RPS Spirals (a=2, b=0.5)':      { competition: 1.25, cyclicAsym:  0.75, diffusivity: 0.20, deltaT: 0.08 },
    'RPS Chaos (a=1.8, b=0.8)':      { competition: 1.30, cyclicAsym:  0.50, diffusivity: 0.16, deltaT: 0.08 },
    'Fast Chasing (a=2.4, b=0.2)':   { competition: 1.30, cyclicAsym:  1.10, diffusivity: 0.22, deltaT: 0.06 },
    'Winner-Take-All (S_N, c=1.5)':  { competition: 1.50, cyclicAsym:  0.00, diffusivity: 0.20, deltaT: 0.08 },
    'Soft Mosaic (S_N, c=1.15)':     { competition: 1.15, cyclicAsym:  0.00, diffusivity: 0.18, deltaT: 0.08 },
    'Coexistence (S_N, c=0.6)':      { competition: 0.60, cyclicAsym:  0.00, diffusivity: 0.20, deltaT: 0.08 },
};

export const LV_PRESET_NAMES = Object.keys(LV_REGIME_PRESETS);

function LotkaVolterraWorker(options = {}) {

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
    const mIdRef        = { id: options.id ?? 'LV simulation' };
    const mRegimeRef    = { info: '' };

    const mConfig = {
        enabled:      options.enabled      ?? true,
        preset:       options.preset       ?? LV_PRESET_NAMES[0],
        competition:  options.competition  ?? 1.25,
        cyclicAsym:   options.cyclicAsym   ?? 0.75,
        diffusivity:  options.diffusivity  ?? 0.20,
        deltaT:       options.deltaT       ?? 0.08,
        stepsCount:   options.stepsCount   ?? 8,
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
            mRegimeRef.info = 'N=1 Fisher-KPP (enable color sym for competition)';
        } else {
            const c = Number(mConfig.competition) || 0;
            const rawA = Number(mConfig.cyclicAsym) || 0;
            const effA = (state.isCyclic && state.n >= 3) ? rawA : 0;
            const a = c + effA;
            const b = c - effA;
            const symTag = (Math.abs(effA) > 1e-6) ? `Z_${state.n} RPS` : `S_${state.n}`;
            const gateNote = (!state.isCyclic && Math.abs(rawA) > 1e-6) ? ' (α gated to 0: non-cyclic)' : '';
            mRegimeRef.info = `${symTag} · a=${a.toFixed(2)}, b=${b.toFixed(2)}${gateNote}`;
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
        const p = LV_REGIME_PRESETS[mConfig.preset];
        if (p) {
            const params = getParams();
            params.competition.setValue(p.competition);
            params.cyclicAsym.setValue(p.cyclicAsym);
            params.diffusivity.setValue(p.diffusivity);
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
        initFragments(lvFragments);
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
        const list = [{
            builder:    LV_programs,
            name:       'lvStepScalar',
            label:      'Fisher-KPP Step',
            weight:     1,
            expectedMs: 120,
        }];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            list.push({
                builder:    LV_programs,
                name:       'lvStepLayers',
                label:      'Lotka-Volterra Cyclic Step',
                weight:     1,
                expectedMs: 180,
            });
        }
        return list;
    }

    // ── Processing ────────────────────────────────────────────────────────────

    function processLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!layers || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const prog = LV_programs.getProgram(gl, 'lvStepLayers');
        if (!prog) return;

        const c = mConfig;
        const { mp, useOrb } = resolveMetric();
        if (typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const stepsCount = Math.max(1, Math.round(c.stepsCount));
        const symEvery = Math.max(0, Math.round(c.symInterval));
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());
        // Cyclic RPS term is strictly gated to cyclic Z_N groups (N >= 3), supporting any coset labeling
        const nLayers = layers.layerCount;
        const effAlpha = (cs.isCyclic && nLayers >= 3) ? (Number(c.cyclicAsym) || 0.0) : 0.0;
        const cycleNext = new Int32Array(24);
        const cyclePrev = new Int32Array(24);
        for (let k = 0; k < 24; k++) {
            cycleNext[k] = (k < nLayers) ? (k + 1) % nLayers : 0;
            cyclePrev[k] = (k < nLayers) ? (k + nLayers - 1) % nLayers : 0;
        }
        if (cs.isCyclic && Array.isArray(cs.cycleNext) && Array.isArray(cs.cyclePrev)
            && cs.cycleNext.length === nLayers && cs.cyclePrev.length === nLayers) {
            for (let k = 0; k < nLayers; k++) {
                cycleNext[k] = cs.cycleNext[k] | 0;
                cyclePrev[k] = cs.cyclePrev[k] | 0;
            }
        }
        const effComp = Math.max(0.0, Number.isFinite(Number(c.competition)) ? Number(c.competition) : 0.0);
        const effDiff = Math.max(0.0, Number.isFinite(Number(c.diffusivity)) ? Number(c.diffusivity) : 0.0);
        const effDt = Math.max(0.001, Number.isFinite(Number(c.deltaT)) ? Number(c.deltaT) : 0.08);

        const sharedUni = {
            u_aspect:           layers.height / layers.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uLayerCount:        nLayers,
            uSliceCount:        layers.sliceCount,
            uCycleNext:         cycleNext,
            uCyclePrev:         cyclePrev,
            uDeltaT:            effDt,
            uDiffusivity:       effDiff,
            uCompetition:       effComp,
            uCyclicAsym:        effAlpha,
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
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, layers.width, layers.height);
            prog.bind();
            prog.setUniforms(sharedUni);
            for (let s = 0; s < layers.sliceCount; s++) {
                prog.setUniforms({
                    uSpeciesLayers: layers.readTex,
                    uSliceIndex:    s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                prog.blit(layers.writeFBOs[s]);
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
        const prog = LV_programs.getProgram(gl, 'lvStepScalar');
        if (!prog) return;

        const c = mConfig;
        const { mp, useOrb } = resolveMetric();
        if (ctx && typeof ctx.setMetricParams === 'function') ctx.setMetricParams(mp);
        const metricTex = getMetricTexture(mp);
        const stepsCount = Math.max(1, Math.round(c.stepsCount));
        const symEvery = Math.max(0, Math.round(c.symInterval));
        const activeSym = !!(ctx && ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());
        const effDiff = Math.max(0.0, Number.isFinite(Number(c.diffusivity)) ? Number(c.diffusivity) : 0.0);
        const effDt = Math.max(0.001, Number.isFinite(Number(c.deltaT)) ? Number(c.deltaT) : 0.08);

        const sharedUni = {
            u_aspect:           buffer.height / buffer.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            uDeltaT:            effDt,
            uDiffusivity:       effDiff,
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
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            prog.bind();
            prog.setUniforms(sharedUni);
            prog.setUniforms({
                uSource: buffer.read,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            prog.blit(buffer.write);
            buffer.swap();

            if (activeSym && symEvery > 0 && ((i + 1) % symEvery === 0) && (i + 1) < stepsCount) {
                ctx.applySymmetry('substep', { silent: true });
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
            id:           ParamString({ obj: mIdRef,     key: 'id',           name: 'id',             tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:      ParamBool({   obj: c,          key: 'enabled',      name: 'enabled',        tooltip: 'Toggle PDE step', onChange: notifyChange }),
            preset:       ParamChoice({ obj: c,          key: 'preset',       choice: LV_PRESET_NAMES, name: 'regime', tooltip: 'Curated competition / RPS parameter regime', onChange: onPresetChanged }),
            regimeInfo:   ParamString({ obj: mRegimeRef, key: 'info',         name: 'symmetry',       tooltip: 'Active symmetry and VisualPDE (a, b) = (c + α, c - α) mapping', readOnly: true, serializable: false }),
            competition:  ParamFloat({  obj: c,          key: 'competition',  min: 0.0, max: 3.0, step: 0.05, name: 'competition (c)', tooltip: 'Symmetric inter-species competition (c > 1: winner-take-all; c < 1: coexistence)', onChange: onCouple }),
            cyclicAsym:   ParamFloat({  obj: c,          key: 'cyclicAsym',   min: -2.0, max: 2.0, step: 0.05, name: 'RPS asym (α)', tooltip: 'Cyclic chasing -α(u_{k+1} - u_{k-1}); gated to 0 unless quotient is cyclic Z_N (N >= 3)', onChange: onCouple }),
            diffusivity:  ParamFloat({  obj: c,          key: 'diffusivity',  min: 0.0, max: 2.0, step: 0.01, name: 'diffusion (D)', tooltip: 'Equal species diffusivity D (equal D preserves exact color symmetry)', onChange: notifyChange }),
            deltaT:       ParamFloat({  obj: c,          key: 'deltaT',       min: 0.001, max: 0.5, step: 0.005, name: 'time step', tooltip: 'Explicit Euler time step (clamped to [0, 1]^N with CFL guard)', onChange: notifyChange }),
            stepsCount:   ParamInt({    obj: c,          key: 'stepsCount',   min: 1, max: 200, step: 1, name: 'steps/pass', tooltip: 'PDE substeps per animation frame', onChange: notifyChange }),
            symInterval:  ParamInt({    obj: c,          key: 'symInterval',  min: 0, max: 32, step: 1, name: 'sym interval', tooltip: 'Substeps between Fold-LUT halo symmetrization (0 = end only)', onChange: notifyChange }),
            useLaplas9:   ParamBool({   obj: c,          key: 'useLaplas9',   name: '9-pt', tooltip: 'Isotropic 9-point Mehrstellen Laplacian', onChange: notifyChange }),
            metric:       ParamChoice({ obj: c,          key: 'metric',       choice: ['auto', ...METRIC_MODES.filter(m => m !== 'auto')], name: 'metric', tooltip: 'Conformal orbifold metric (Delta_g = mu^2 Delta_Euc)', onChange: notifyChange }),
            metricScale:  ParamFloat({  obj: c,          key: 'metricScale',  min: 0.01, max: 10.0, step: 0.01, name: 'metric scale', tooltip: 'Conformal metric diffusion scale', onChange: notifyChange }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const advFolder = ParamUiFolder({ name: 'diffusion & metric', open: false });
        const diffRow   = ParamUiRow({ name: 'diff / dt', tooltip: 'Diffusion rate and explicit Euler step size' });
        return {
            preset:      p.preset,
            regimeInfo:  p.regimeInfo,
            competition: p.competition,
            cyclicAsym:  p.cyclicAsym,
            stepsCount:  p.stepsCount,
            symInterval: p.symInterval,
            _advFolder:  advFolder,
            _diffRow:    advFolder.contain(diffRow),
            diffusivity: advFolder.contain(diffRow.contain(p.diffusivity, { tooltip: 'Equal species diffusivity D' })),
            deltaT:      advFolder.contain(diffRow.contain(p.deltaT, { tooltip: 'Integration time step' })),
            useLaplas9:  advFolder.contain(p.useLaplas9),
            metric:      advFolder.contain(p.metric),
            metricScale: advFolder.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels:      1,
            labels:        ['u'],
            strengthLabel: 'Strength',
            drawToolName:  'pattern.lvBrush',
            drawToolLabel: 'Use in Species Brush (D)',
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
                        return `S:${res.sumU.toFixed(3)}  \u00B7  Class ${bestIdx + 1} [${ranked || '0.00'}]`;
                    }
                }
                return null;
            },
            presets: [
                { label: 'Full (1)',  values: [1.0, 0, 0, 1] },
                { label: 'Empty (0)', values: [0.0, 0, 0, 1] },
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
        getName:         () => mIdRef.id || 'LV simulation',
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

export { LotkaVolterraWorker };
