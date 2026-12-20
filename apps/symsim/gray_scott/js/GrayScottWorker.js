/**
 * GrayScottWorker.js
 *
 * ProcessingWorker: runs the Gray-Scott reaction-diffusion PDE step shader
 * on a shared DoubleFBO.
 *
 * The PDE step is spatially local — it reads/writes the shared RG32F buffer.
 * No setGroup() is required for the step shader itself.
 *
 * Includes a 2D preset parameter plot (feed vs kill) for interactive
 * parameter selection.  The plot is UI-only — serializable: false.
 *
 * Interface:
 *   init(glCtx)
 *   getRequiredPrograms()  — async shader compilation specs
 *   process(buffer, time)  — runs gsSimulation shader stepsCount times
 *   getParams() / getPanelParams()
 *   getId() / setId() / setOnIdChange() / setOnChange()
 *   getName() / getClassName()
 */

import {
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamChoice,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    createDataPlot,
    initFragments,
    GS_programs,
    gsFragments,
    GrayScottPresets,
    gs_uniformUV,
    METRIC_MODES,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    buildKulkarniPinkallMetricField,
} from './modules.js';

const MYNAME          = 'GrayScottWorker';
const DEBUG           = false;
const Presets         = GrayScottPresets;
const MAX_UNSYM_STEPS = 24;

// ── Worker ───────────────────────────────────────────────────────────────────

function GrayScottWorker(options = {}) {

    let mGLCtx          = null;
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
    const mIdRef        = { id: options.id ?? 'GS simulation' };

    const mConfig = {
        enabled:      options.enabled      ?? true,
        preset:       options.preset       ?? Presets.names[0],
        feedCoeff:    options.feedCoeff    ?? 0.062,
        killCoeff:    options.killCoeff    ?? 0.0609,
        feedGradient: options.feedGradient ?? 0,
        killGradient: options.killGradient ?? 0,
        deltaT:       options.deltaT       ?? 0.8,
        DiffR:        options.DiffR        ?? 0.2097,
        DiffG:        options.DiffG        ?? 0.105,
        useHMetric:   options.useHMetric   ?? false,
        HMetricScale: options.HMetricScale ?? 1,
        metric:       options.metric       ?? 'auto',
        metricScale:  options.metricScale  ?? 1.0,
        useLaplas9:   options.useLaplas9   ?? true,
        stepsCount:   options.stepsCount   ?? 8,
        boundary: {
            useBoundary: false,
            boundaryR:   0,
            boundaryG:   0,
            useDisk:     false,
            diskR:       0.01,
            diskX:       0.5,
            diskY:       0.5,
        },
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function resolveMetric() {
        const c = mConfig;
        if (c.metric === 'legacy') {
            return { mp: resolveMetricParams(mGroup, 'euclidean', 1.0), useOrb: false };
        }
        if (c.metric && c.metric !== 'auto') {
            return { mp: resolveMetricParams(mGroup, c.metric, c.metricScale), useOrb: true };
        }
        if (c.useHMetric) {
            const autoMp = resolveMetricParams(mGroup, 'auto', c.HMetricScale);
            const mp = (autoMp.kind === METRIC_KIND_EUCLIDEAN)
                ? resolveMetricParams(mGroup, 'hyperbolic', c.HMetricScale)
                : autoMp;
            return { mp, useOrb: true };
        }
        return { mp: resolveMetricParams(mGroup, 'euclidean', 1.0), useOrb: false };
    }

    function getMetricParams() {
        return resolveMetric().mp;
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
        if (!mGLCtx || !mGLCtx.gl) return null;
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
        if (!mGLCtx || !mGLCtx.gl) return null;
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

    // ── presets plot (UI only — not serialised) ───────────────────────────────
    // Note: the plot axes are (x=kill, y=feed) matching the old simulation.
    // wpnt[0] = x (kill), wpnt[1] = y (feed) → setParamsFromPlot([feed, kill]).

    const mPresetsPlot = (typeof document !== 'undefined') ? makePresetsPlot() : null;

    function makePresetsPlot() {
        return createDataPlot({
            left:                5,
            top:                 10,
            width:               32,
            height:              44,
            bounds:              Presets.getBounds(),
            plotType:            1,
            pickMode:            true,
            axisLabels:          { x: 'k', y: 'F', xDigits: 5, yDigits: 5, order: 'yx' },
            getPresets:          () => Presets.sets.map(s => ({ x: s.kill, y: s.feed, name: s.name })),
            getActiveLabel:      () => mConfig.preset,
            onPick:              (wpnt, snappedPreset) => {
                if (snappedPreset && Presets[snappedPreset.name]) {
                    getParams().preset.setValue(snappedPreset.name);
                } else {
                    const feed = Math.max(0, Math.min(0.2, wpnt[1]));
                    const kill = Math.max(0, Math.min(0.1, wpnt[0]));
                    setParamsFromPlot([feed, kill]);
                }
            },
            backgroundImagePath: 'images/gs_map_2048_trans.png',
            plotName:            'Gray-Scott parameters',
            floating:            true,
            storageId:           'presetParamsPlot',
        });
    }

    function syncPlotMarker() {
        if (mPresetsPlot) mPresetsPlot.setPlotData([mConfig.killCoeff, mConfig.feedCoeff], 1);
    }

    /** Set feed/kill from a [feed, kill] point; update the plot marker. */
    function setParamsFromPlot(pnt) {
        const params = getParams();
        params.feedCoeff.setValue(pnt[0]);
        params.killCoeff.setValue(pnt[1]);
        syncPlotMarker();
        notifyChange();
    }

    /** Keep plot marker in sync when feed/kill are changed via sliders. */
    function onFeedKillChanged() {
        syncPlotMarker();
        notifyChange();
    }

    /** Apply feed/kill values from the selected named preset. */
    function onPresetChanged() {
        const set = Presets[mConfig.preset];
        if (set?.feed != null && set?.kill != null) {
            setParamsFromPlot([set.feed, set.kill]);
        } else {
            notifyChange();
        }
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;
        if (glCtx?.gl) getMetricFormat(glCtx.gl);
        initFragments(gsFragments);

        if (mPresetsPlot) {
            mPresetsPlot.setPlotData(Presets.getPlotData(), 0);
            syncPlotMarker();
        }
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion++;
        mKleinianKey = '';
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [{
            builder:    GS_programs,
            name:       'gsSimulation',
            label:      'Gray-Scott PDE',
            weight:     1,
            expectedMs: 180,
        }];
    }

    // ── processing ────────────────────────────────────────────────────────────

    /**
     * Run `stepsCount` Gray-Scott PDE steps on the shared buffer.
     * @param {DoubleFBO} buffer
     * @param {number}    time   — unused (kept for interface conformance)
     */
    function process(buffer, time, simContext) {
        if (!mConfig.enabled || !mGLCtx) return;

        const gl      = mGLCtx.gl;
        const program = GS_programs.getProgram(gl, 'gsSimulation');
        const c       = mConfig;
        const b       = c.boundary;
        const { mp, useOrb } = resolveMetric();
        const metricTex = getMetricTexture(mp);

        const bindGS = () => {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            program.bind();

            program.setUniforms({
                u_aspect: buffer.height / buffer.width,
                u_scale:  0.5,
                u_rotation: 0, u_center: [0.5, 0.5],
            });

            program.setUniforms({
                killCoeff:          c.killCoeff,
                feedCoeff:          c.feedCoeff,
                killGradient:       c.killGradient,
                feedGradient:       c.feedGradient,
                deltaT:             c.deltaT,
                DiffR:              c.DiffR,
                DiffG:              c.DiffG,
                useLaplas9:         c.useLaplas9,
                useHMetric:         c.useHMetric,
                HMetricScale:       c.HMetricScale,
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
                useBoundary:        b.useBoundary,
                boundaryR:          b.boundaryR,
                boundaryG:          b.boundaryG,
                useDisk:            b.useDisk,
                diskX:              b.diskX,
                diskY:              b.diskY,
                diskR:              b.diskR,
            });
        };

        // Interleave silent symmetrization during long PDE bursts so paired
        // fundamental-domain walls cannot drift apart or reflect off box edges.
        const workers = simContext?.getWorkers?.();
        const canInterleave = (c.stepsCount > MAX_UNSYM_STEPS)
            && typeof simContext?.applySymmetry === 'function'
            && Array.isArray(workers)
            && workers.some((w) => {
                if (!w || !w.enabled) return false;
                const cls = typeof w.getClassName === 'function' ? w.getClassName() : '';
                if (!/Symmetrization/i.test(String(cls))) return false;
                const mix = w.getParams?.()?.symMix?.getValue?.();
                return mix === undefined || mix >= 0.99;
            });

        bindGS();
        for (let i = 0; i < c.stepsCount; i++) {
            program.setUniforms({ tSource: buffer.read });
            program.blit(buffer.write);
            buffer.swap();
            if (canInterleave && ((i + 1) % MAX_UNSYM_STEPS === 0) && (i + 1 < c.stepsCount)) {
                simContext.applySymmetry(undefined, { silent: true });
                bindGS();
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const c = mConfig;
        const params = {
            id:           ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); notifyChange(); } }),
            enabled:      ParamBool({   obj: c, key: 'enabled', name: 'enabled', tooltip: 'Toggle PDE step', onChange: notifyChange }),
            preset:       ParamChoice({ obj: c, key: 'preset', choice: Presets.names, name: 'preset', tooltip: 'Gray-Scott F/k preset', onChange: onPresetChanged }),
            feedCoeff:    ParamFloat({  obj: c, key: 'feedCoeff',    min: -0.1, max: 1.0, step: 0.0000001, name: 'Feed (F)',    tooltip: 'Chemical U feed rate', onChange: onFeedKillChanged }),
            killCoeff:    ParamFloat({  obj: c, key: 'killCoeff',    min: -0.1, max: 1.0, step: 0.0000001, name: 'Kill (k)',    tooltip: 'Chemical V kill rate', onChange: onFeedKillChanged }),
            feedGradient: ParamFloat({  obj: c, key: 'feedGradient', step: 0.0000001,                      name: 'feed grad',   tooltip: 'Vertical F gradient', onChange: notifyChange }),
            killGradient: ParamFloat({  obj: c, key: 'killGradient', step: 0.0000001,                      name: 'kill grad',   tooltip: 'Horizontal k gradient', onChange: notifyChange }),
            stepsCount:   ParamInt({    obj: c, key: 'stepsCount',   min: 1, max: 10000,                   name: 'steps/pass',  tooltip: 'PDE substeps per pass', onChange: notifyChange }),
            deltaT:       ParamFloat({  obj: c, key: 'deltaT',       min: 0.001, max: 4.0, step: 0.01,     name: 'time step',   tooltip: 'Integration time step', onChange: notifyChange }),
            DiffR:        ParamFloat({  obj: c, key: 'DiffR',        min: 0, max: 2, step: 0.001,          name: 'Diff U',      tooltip: 'U diffusion coefficient', onChange: notifyChange }),
            DiffG:        ParamFloat({  obj: c, key: 'DiffG',        min: 0, max: 2, step: 0.001,          name: 'Diff V',      tooltip: 'V diffusion coefficient', onChange: notifyChange }),
            useHMetric:   ParamBool({   obj: c, key: 'useHMetric',                                         name: 'use H-metric', tooltip: 'Orbifold/hyperbolic diffusion metric (follows pattern box bend)', onChange: notifyChange }),
            HMetricScale: ParamFloat({  obj: c, key: 'HMetricScale', min: 0.01, max: 10, step: 0.01,       name: 'H-scale',      tooltip: 'Hyperbolic metric scale when metric is auto', onChange: notifyChange }),
            metric:       ParamChoice({ obj: c, key: 'metric',       choice: ['auto', 'legacy', ...METRIC_MODES.filter(m => m !== 'auto')], name: 'metric', tooltip: 'Conformal orbifold metric (follows pattern box bend; legacy preserves pre-2026 unbent H-metric presets)', onChange: notifyChange }),
            metricScale:  ParamFloat({  obj: c, key: 'metricScale',  min: 0.01, max: 10, step: 0.01,       name: 'metric scale', tooltip: 'Conformal metric diffusion scale', onChange: notifyChange }),
            useLaplas9:   ParamBool({   obj: c, key: 'useLaplas9',                                         name: '9-pt Laplacian', tooltip: 'Isotropic 9-point stencil', onChange: notifyChange }),
        };
        if (mPresetsPlot) {
            params.presetsPlot = ParamObj({ name: 'presets', obj: mPresetsPlot, serializable: false });
        }
        return params;
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const advFolder = ParamUiFolder({ name: 'diffusion & metric', open: false });
        const gradRow   = ParamUiRow({ name: 'grad', tooltip: 'Spatial Feed / Kill gradient' });
        const diffRow   = ParamUiRow({ name: 'diff', tooltip: 'Diffusion rates (Diff U, Diff V)' });
        const metricRow = ParamUiRow({ name: 'metric', tooltip: 'Hyperbolic metric & Laplacian stencil' });
        return {
            preset:     p.preset,
            feedCoeff:  p.feedCoeff,
            killCoeff:  p.killCoeff,
            stepsCount: p.stepsCount,
            _advFolder: advFolder,
            deltaT:     advFolder.contain(p.deltaT),
            _diffRow:   advFolder.contain(diffRow),
            DiffR:      advFolder.contain(diffRow.contain(p.DiffR, { tooltip: 'Diffusion U (DiffR)' })),
            DiffG:      advFolder.contain(diffRow.contain(p.DiffG, { tooltip: 'Diffusion V (DiffG)' })),
            _gradRow:   advFolder.contain(gradRow),
            feedGradient: advFolder.contain(gradRow.contain(p.feedGradient, { tooltip: 'Feed gradient' })),
            killGradient: advFolder.contain(gradRow.contain(p.killGradient, { tooltip: 'Kill gradient' })),
            _metricRow: advFolder.contain(metricRow),
            useHMetric: advFolder.contain(metricRow.contain(p.useHMetric, { label: 'H-metric' })),
            useLaplas9: advFolder.contain(metricRow.contain(p.useLaplas9, { label: '9-pt' })),
            HMetricScale: advFolder.contain(p.HMetricScale),
            metric:       advFolder.contain(p.metric),
            metricScale:  advFolder.contain(p.metricScale),
        };
    }

    function getBrushInfo() {
        return {
            channels: 2,
            labels:   ['U', 'V'],
            strengthLabel: 'Strength',
            presets: [
                { label: 'Seed (0.5, 0.25)',  values: [0.5, 0.25, 0, 1] },
                { label: 'Clear (1, 0)',      values: [1.0, 0.0,  0, 1] },
                { label: 'Active V (0, 0.5)', values: [0.0, 0.5,  0, 1] },
                {
                    label:  'Equilibrium (U*, V*)',
                    values: () => {
                        const [u, v] = gs_uniformUV(mConfig.feedCoeff, mConfig.killCoeff);
                        return [Number(u.toFixed(4)), Number(v.toFixed(4)), 0, 1];
                    },
                },
            ],
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        setGroup,
        getMetricParams,
        getRequiredPrograms,
        getId:          () => mIdRef.id,
        setId:          (id) => { mIdRef.id = id; },
        setOnIdChange:  (fn) => { mOnIdChange = fn; },
        setOnChange:    (fn) => { mOnChange = fn; },
        getName:        () => mIdRef.id || 'GS simulation',
        getClassName:   () => MYNAME,
        getParams,
        getPanelParams,
        getPresetsPlot: () => mPresetsPlot,
        getFeedKill:    () => [mConfig.feedCoeff, mConfig.killCoeff],
        getBrushInfo,
        getStepsCount:  () => mConfig.stepsCount,
        get enabled()   { return !!mConfig.enabled; },
        process,
    };

} // GrayScottWorker

export { GrayScottWorker };
