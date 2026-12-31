/**
 * GinzburgLandauWorker.js
 *
 * ProcessingWorker: runs the Complex Ginzburg-Landau PDE step shader on either:
 *   - Plain scalar mode (`RG32F` DoubleFBO) via `glStep`, OR
 *   - Coupled Multi-Component S_N color-symmetry mode (`RGBA` TEXTURE_2D_ARRAY,
 *     2 complex fields per slice) via `glStepLayers`.
 *
 * Supports exact 2D conformal Laplace-Beltrami metrics (Euclidean, Poincaré disk,
 * Poincaré Upper Half Plane / halfplane, and stereographic sphere) auto-detected
 * from the active group via `resolveMetricParams`, CFL diffusion safety clamping,
 * exponential split-step nonlinear reaction, and in-loop Fold-LUT symmetrization.
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    createDataPlot,
    initFragments,
    GL_programs,
    gsFragments,
    GinzburgLandauPresets,
    METRIC_MODES,
    METRIC_KIND_EUCLIDEAN,
    resolveMetricParams,
} from './modules.js';

const MYNAME  = 'GinzburgLandauWorker';
const DEBUG   = false;
const Presets = GinzburgLandauPresets;

// ── Worker ───────────────────────────────────────────────────────────────────

function GinzburgLandauWorker(options = {}) {

    let mGLCtx      = null;
    let mSimCtx     = options.simCtx || null;
    let mGroup      = null;
    let mParams     = null;
    let mOnChange        = options.onChange || null;
    let mOnIdChange      = null;
    let mOnDiagramToggle = null;
    const mIdRef    = { id: options.id ?? 'GL simulation' };

    const mConfig = {
        enabled: options.enabled ?? true,
        preset:  options.preset  ?? Presets.names[4] ?? Presets.names[0],
        simParams: {
            stepsCount:      options.stepsCount      ?? 4,
            alpha:           options.alpha           ?? 0.84,
            beta:            options.beta            ?? 0.84,
            alphaGradient:   options.alphaGradient   ?? 0,
            betaGradient:    options.betaGradient    ?? 0,
            Da:              options.Da              ?? 2.0,
            Db:              options.Db              ?? 2.0,
            timestep:        options.timestep        ?? 0.06,
            useHMetric:      options.useHMetric      ?? false,
            // Orbifold metric & numerical stability
            metric:          options.metric          ?? 'auto',
            metricScale:     options.metricScale     ?? 1.0,
            cflClamp:        options.cflClamp        ?? true,
            splitStep:       options.splitStep       ?? true,
            symInterval:     options.symInterval     ?? 1,
            // Coupled Multi-Component S_N color-symmetry couplings
            crossCoupling:   options.crossCoupling   ?? 1.5,
            crossDispersion: options.crossDispersion ?? 0.84,
            meanCoupling:    options.meanCoupling    ?? 0.0,
            meanDispersion:  options.meanDispersion  ?? 0.0,
            cyclicAsym:      options.cyclicAsym      ?? 0.0,
            // Phase D: 1-field Z_N phase-twisted + regularized N:1 resonant forcing
            resonanceAmp:    options.resonanceAmp    ?? 0.0,
            resonanceEps:    options.resonanceEps    ?? 0.15,
            detuning:        options.detuning        ?? 0.0,
        },
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function getMetricParams() {
        const sp = mConfig.simParams;
        if (sp.metric === 'auto' && sp.useHMetric) {
            const autoMp = resolveMetricParams(mGroup, 'auto', sp.metricScale);
            if (autoMp.kind === METRIC_KIND_EUCLIDEAN) {
                return resolveMetricParams(mGroup, 'hyperbolic', sp.metricScale);
            }
            return autoMp;
        }
        return resolveMetricParams(mGroup, sp.metric, sp.metricScale);
    }

    // ── presets plot (created at construction; not serialised) ─────────────────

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
            axisLabels:          { x: '\u03B1', y: '\u03B2', xDigits: 4, yDigits: 4 },
            getPresets:          () => Presets.sets.map(s => ({ x: s.params.alpha, y: s.params.beta, name: s.name })),
            getActiveLabel:      () => mConfig.preset,
            onPick:              (wpnt, snappedPreset) => {
                if (snappedPreset && Presets[snappedPreset.name]) {
                    getParams().preset.setValue(snappedPreset.name);
                } else {
                    const alpha = Math.max(-0.5, Math.min(3.0, wpnt[0]));
                    const beta  = Math.max(-0.5, Math.min(3.0, wpnt[1]));
                    setParamsFromPlot([alpha, beta]);
                }
            },
            backgroundImagePath: new URL('../images/gl_map_2048_trans.png', import.meta.url).href,
            plotName:            'Ginzburg-Landau parameters',
            floating:            true,
            storageId:           `${MYNAME}.paramsPlot`,
        });
    }

    function dispose() {
        if (mPresetsPlot) {
            try { mPresetsPlot.dispose?.(); } catch (_) { /* ignore */ }
        }
    }

    function syncPlotMarker() {
        if (mPresetsPlot) {
            mPresetsPlot.setPlotData([mConfig.simParams.alpha, mConfig.simParams.beta], 1);
        }
    }

    /** Set alpha/beta from a 2-element [alpha, beta] point on the plot. */
    function setParamsFromPlot(p) {
        const params = getParams();
        params.alpha.setValue(p[0]);
        params.beta.setValue(p[1]);
        syncPlotMarker();
        notifyChange();
    }

    function onAlphaBetaChanged() {
        syncPlotMarker();
        notifyChange();
    }

    function onPresetChanged() {
        const set = Presets[mConfig.preset];
        const sp = set && set.params;
        if (sp) {
            const params = getParams();
            if (sp.alpha !== undefined)      params.alpha.setValue(sp.alpha);
            if (sp.beta !== undefined)       params.beta.setValue(sp.beta);
            if (sp.Da !== undefined)         params.Da.setValue(sp.Da);
            if (sp.Db !== undefined)         params.Db.setValue(sp.Db);
            if (sp.timestep !== undefined)   params.timestep.setValue(sp.timestep);
            if (sp.useHMetric !== undefined) params.useHMetric.setValue(sp.useHMetric);
            syncPlotMarker();
        }
        notifyChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(gsFragments);

        if (mPresetsPlot) {
            mPresetsPlot.setPlotData(Presets.getPlotData(), 0);
            syncPlotMarker();
        }
    }

    function setGroup(group) {
        mGroup = group;
        if (mSimCtx && typeof mSimCtx.setMetricParams === 'function') {
            mSimCtx.setMetricParams(getMetricParams());
        }
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [{
            builder:    GL_programs,
            name:       'glStep',
            label:      'Ginzburg-Landau PDE',
            weight:     1,
            expectedMs: 180,
        }];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            list.push({
                builder:    GL_programs,
                name:       'glStepLayers',
                label:      'Coupled Color Ginzburg-Landau PDE',
                weight:     1,
                expectedMs: 220,
            });
        }
        return list;
    }

    // ── processing ────────────────────────────────────────────────────────────

    function processLayers(ctx, mp) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!layers || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const program = GL_programs.getProgram(gl, 'glStepLayers');
        if (!program) return;

        const par = mConfig.simParams;
        const stepsCount = Math.max(1, Math.round(par.stepsCount));
        const symEvery = Math.max(0, Math.round(par.symInterval));
        const safeDt = Math.max(0.0, Number.isFinite(Number(par.timestep)) ? Number(par.timestep) : 0.06);
        const safeDa = Math.max(0.0, Number.isFinite(Number(par.Da)) ? Number(par.Da) : 2.0);
        const safeDb = Math.max(0.0, Number.isFinite(Number(par.Db)) ? Number(par.Db) : 2.0);
        const activeSym = !!(ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());
        const manualFilter = !!(ctx.usesManualFilter && ctx.usesManualFilter());
        // Cyclic RPS asymmetry is strictly gated on cyclic shift groups (pi(G) <= Z_N)
        const effAsym = (cs.isCyclic && layers.layerCount >= 3) ? par.cyclicAsym : 0.0;

        const stepUni = {
            u_aspect:         layers.height / layers.width,
            u_scale:          0.5,
            u_rotation:       0,
            u_center:         [0.5, 0.5],
            uLayerCount:      layers.layerCount,
            uSliceCount:      layers.sliceCount,
            alpha:            par.alpha,
            beta:             par.beta,
            Da:               safeDa,
            Db:               safeDb,
            timestep:         safeDt,
            uCrossCoupling:   par.crossCoupling,
            uCrossDispersion: par.crossDispersion,
            uMeanCoupling:    par.meanCoupling,
            uMeanDispersion:  par.meanDispersion,
            uCyclicAsym:      effAsym,
            uCflClamp:        !!par.cflClamp,
            uSplitStep:       !!par.splitStep,
            uMetricKind:      mp.kind,
            uMetricCenter:    mp.center,
            uMetricNormal:    mp.normal || [0, 1],
            uMetricOffset:    mp.offset || 0,
            uMetricRadius:    mp.radius,
            uMetricGain:      mp.gain ?? 1.0,
            uMetricMinMu:     mp.minMu,
            uManualFilter:    manualFilter,
        };

        const metricTex = ctx.getMetricTexture ? ctx.getMetricTexture() : null;
        for (let i = 0; i < stepsCount; i++) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, layers.width, layers.height);
            program.bind();
            program.setUniforms(stepUni);
            for (let s = 0; s < layers.sliceCount; s++) {
                program.setUniforms({
                    uGLLayers:   layers.readTex,
                    uSliceIndex: s,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                program.blit(layers.writeFBOs[s]);
            }
            layers.swap();

            // Re-symmetrize ghost halo inside the substep loop (skip last step since
            // GLSymmetrizationWorker runs right after GinzburgLandauWorker in the pipeline)
            if (activeSym && symEvery > 0 && ((i + 1) % symEvery === 0) && (i + 1) < stepsCount) {
                const haloRadius = Math.min(16, Math.max(3, symEvery + 2));
                ctx.applySymmetry('substep', { silent: true, haloRadius });
            }
        }

        ctx.syncPreviewBuffer?.();
    }

    /**
     * Run `stepsCount` PDE steps on either the coupled color layers or the scalar buffer.
     */
    function process(buffer, time, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        const mp = getMetricParams();
        if (ctx && typeof ctx.setMetricParams === 'function') {
            ctx.setMetricParams(mp);
        }

        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            processLayers(ctx, mp);
            return;
        }

        const gl      = mGLCtx.gl;
        const program = GL_programs.getProgram(gl, 'glStep');
        if (!program) return;

        const par = mConfig.simParams;
        const stepsCount = Math.max(1, Math.round(par.stepsCount));
        const symEvery = Math.max(0, Math.round(par.symInterval));
        const safeDt = Math.max(0.0, Number.isFinite(Number(par.timestep)) ? Number(par.timestep) : 0.06);
        const safeDa = Math.max(0.0, Number.isFinite(Number(par.Da)) ? Number(par.Da) : 2.0);
        const safeDb = Math.max(0.0, Number.isFinite(Number(par.Db)) ? Number(par.Db) : 2.0);
        const activeSym = !!(ctx && ctx.hasActiveSymmetrization && ctx.hasActiveSymmetrization());
        const useOrbMetric = (mp.kind !== METRIC_KIND_EUCLIDEAN) || (par.metric !== 'auto') || (Math.abs((mp.gain ?? 1.0) - 1.0) > 1e-6);
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());
        const twistState = (ctx && typeof ctx.isPhaseTwistActive === 'function' && ctx.isPhaseTwistActive())
            ? ctx.getColorSymState()
            : null;
        const safeResAmp = (twistState && Number.isFinite(Number(par.resonanceAmp))) ? Number(par.resonanceAmp) : 0.0;
        const safeResEps = Math.max(1e-4, Number.isFinite(Number(par.resonanceEps)) ? Number(par.resonanceEps) : 0.15);
        const safeDetune = (twistState && Number.isFinite(Number(par.detuning))) ? Number(par.detuning) : 0.0;

        const stepUni = {
            u_aspect:           buffer.height / buffer.width,
            u_scale:            0.5,
            u_rotation:         0,
            u_center:           [0.5, 0.5],
            alpha:              par.alpha,
            beta:               par.beta,
            alphaGradient:      par.alphaGradient,
            betaGradient:       par.betaGradient,
            useHMetric:         !!par.useHMetric,
            uUseOrbifoldMetric: useOrbMetric,
            uCflClamp:          !!par.cflClamp,
            uSplitStep:         !!par.splitStep,
            uResonanceOrder:    twistState ? twistState.n : 0,
            uResonanceAmp:      safeResAmp,
            uResonanceEps:      safeResEps,
            uDetuning:          safeDetune,
            uMetricKind:        mp.kind,
            uMetricCenter:      mp.center,
            uMetricNormal:      mp.normal || [0, 1],
            uMetricOffset:      mp.offset || 0,
            uMetricRadius:      mp.radius,
            uMetricGain:        mp.gain ?? 1.0,
            uMetricMinMu:       mp.minMu,
            uManualFilter:      manualFilter,
            Da:                 safeDa,
            Db:                 safeDb,
            timestep:           safeDt,
        };

        const metricTex = (ctx && ctx.getMetricTexture) ? ctx.getMetricTexture() : null;
        for (let i = 0; i < stepsCount; i++) {
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, buffer.width, buffer.height);
            program.bind();
            program.setUniforms(stepUni);
            program.setUniforms({
                tSource: buffer.read,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            program.blit(buffer.write);
            buffer.swap();

            if (activeSym && symEvery > 0 && ((i + 1) % symEvery === 0) && (i + 1) < stepsCount) {
                const haloRadius = Math.min(16, Math.max(3, symEvery + 2));
                ctx.applySymmetry('substep', { silent: true, haloRadius });
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function onMetricChanged() {
        if (mSimCtx && typeof mSimCtx.setMetricParams === 'function') {
            mSimCtx.setMetricParams(getMetricParams());
        }
        notifyChange();
    }

    function makeParams() {
        const cfg = mConfig.simParams;
        const oc = notifyChange;
        const params = {
            id:              ParamString({ obj: mIdRef,  key: 'id',              name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:         ParamBool({   obj: mConfig, key: 'enabled',         name: 'enabled', tooltip: 'Toggle PDE step', onChange: oc }),
            preset:          ParamChoice({ obj: mConfig, key: 'preset',          choice: Presets.names, name: 'preset', tooltip: 'Ginzburg-Landau \u03B1/\u03B2 preset', onChange: onPresetChanged }),
            alpha:           ParamFloat({  obj: cfg,     key: 'alpha',           name: 'alpha (\u03B1)', tooltip: 'Linear dispersion parameter', onChange: onAlphaBetaChanged }),
            beta:            ParamFloat({  obj: cfg,     key: 'beta',            name: 'beta (\u03B2)',  tooltip: 'Nonlinear dispersion parameter', onChange: onAlphaBetaChanged }),
            alphaGradient:   ParamFloat({  obj: cfg,     key: 'alphaGradient',   name: 'a-grad', tooltip: 'Horizontal \u03B1 gradient', onChange: oc }),
            betaGradient:    ParamFloat({  obj: cfg,     key: 'betaGradient',    name: 'b-grad', tooltip: 'Vertical \u03B2 gradient', onChange: oc }),
            stepsCount:      ParamInt({    obj: cfg,     key: 'stepsCount',      min: 1, max: 10000, name: 'steps/pass', tooltip: 'PDE substeps per pass', onChange: oc }),
            timestep:        ParamFloat({  obj: cfg,     key: 'timestep',        name: 'time step', tooltip: 'Integration time step', onChange: oc }),
            Da:              ParamFloat({  obj: cfg,     key: 'Da',              name: 'Da', tooltip: 'Real part diffusion', onChange: oc }),
            Db:              ParamFloat({  obj: cfg,     key: 'Db',              name: 'Db', tooltip: 'Imaginary part diffusion', onChange: oc }),
            useHMetric:      ParamBool({   obj: cfg,     key: 'useHMetric',      name: 'H-metric', tooltip: 'Legacy unit-disk hyperbolic metric override', onChange: onMetricChanged }),
            metric:          ParamChoice({ obj: cfg,     key: 'metric',          choice: [...METRIC_MODES, 'kleinian'], name: 'metric', tooltip: 'Conformal orbifold metric (auto detects E\u00B2, H\u00B2 disk, H\u00B2 UHP, S\u00B2; kleinian uses Kulkarni-Pinkall texture)', onChange: onMetricChanged }),
            metricScale:     ParamFloat({  obj: cfg,     key: 'metricScale',     name: 'metric scale', tooltip: 'Conformal metric radius/height scale', onChange: onMetricChanged }),
            cflClamp:        ParamBool({   obj: cfg,     key: 'cflClamp',        name: 'CFL clamp', tooltip: 'Clamp diffusion for S\u00B2/UHP numerical stability', onChange: oc }),
            splitStep:       ParamBool({   obj: cfg,     key: 'splitStep',       name: 'exp split-step', tooltip: 'Exact exponential local reaction step', onChange: oc }),
            symInterval:     ParamInt({    obj: cfg,     key: 'symInterval',     min: 0, max: 32, step: 1, name: 'sym interval', tooltip: 'Substeps between ghost-halo symmetrization (0 = end only)', onChange: oc }),
            // Coupled Multi-Component S_N color-symmetry coupling parameters
            crossCoupling:   ParamFloat({  obj: cfg,     key: 'crossCoupling',   name: 'cross (\u03BA)', tooltip: 'Inter-color amplitude competition (0=overlap, 1=Manakov, >1=territories)', onChange: oc }),
            crossDispersion: ParamFloat({  obj: cfg,     key: 'crossDispersion', name: 'cross \u03B2c', tooltip: 'Cross-phase dispersion between colors', onChange: oc }),
            meanCoupling:    ParamFloat({  obj: cfg,     key: 'meanCoupling',    name: 'mean (\u03B7)', tooltip: 'Linear mean-field coupling (>0 sync, <0 anti-phase)', onChange: oc }),
            meanDispersion:  ParamFloat({  obj: cfg,     key: 'meanDispersion',  name: 'mean \u03B1c', tooltip: 'Dispersive part of mean-field coupling', onChange: oc }),
            cyclicAsym:      ParamFloat({  obj: cfg,     key: 'cyclicAsym',      name: 'RPS asym', tooltip: 'Rock-Paper-Scissors chasing asymmetry (cyclic Z_N subgroups only)', onChange: oc }),
            // Phase D: 1-field Z_N phase-twist + regularized N:1 resonant forcing
            resonanceAmp:    ParamFloat({  obj: cfg,     key: 'resonanceAmp',    name: 'forcing (\u03B3)', tooltip: 'Regularized N:1 resonant forcing strength (breaks U(1) -> Z_N)', onChange: oc }),
            resonanceEps:    ParamFloat({  obj: cfg,     key: 'resonanceEps',    name: 'forcing \u03B5', tooltip: 'Regularization floor preventing blow-up for N >= 4', onChange: oc }),
            detuning:        ParamFloat({  obj: cfg,     key: 'detuning',        name: 'detuning (\u03BD)', tooltip: 'Linear frequency detuning (counter-rotates bulk phase)', onChange: oc }),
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
        const colorActive = !!(mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive());
        const twistActive = !!(mSimCtx && typeof mSimCtx.isPhaseTwistActive === 'function' && mSimCtx.isPhaseTwistActive());
        const coupleFolder = ParamUiFolder({ name: 'color coupling', open: colorActive });
        const twistFolder  = ParamUiFolder({ name: 'phase-twist (Z_N)', open: twistActive });
        const advFolder    = ParamUiFolder({ name: 'diffusion & metric', open: false });
        const presetRow = ParamUiRow({
            name: 'preset',
            labelWidth: '3.6em',
            tooltip: 'Ginzburg-Landau \u03B1/\u03B2 preset',
            ...(mPresetsPlot ? {
                action: {
                    label: '\u03B1\u2013\u03B2',
                    title: 'Show or hide the \u03B1\u2013\u03B2 phase diagram',
                    isPressed: () => !!mPresetsPlot.isVisible(),
                    onClick: () => {
                        mPresetsPlot.setVisible(!mPresetsPlot.isVisible());
                        if (typeof mOnDiagramToggle === 'function') mOnDiagramToggle();
                    },
                },
            } : {}),
        });
        const diffRow      = ParamUiRow({ name: 'diff', tooltip: 'Diffusion coefficients (Da, Db)' });
        const gradRow      = ParamUiRow({ name: 'grad', tooltip: 'Spatial alpha / beta gradient' });
        return {
            _presetRow:      presetRow,
            preset:          presetRow.contain(p.preset),
            alpha:           p.alpha,
            beta:            p.beta,
            stepsCount:      p.stepsCount,
            _coupleFolder:   coupleFolder,
            crossCoupling:   coupleFolder.contain(p.crossCoupling),
            crossDispersion: coupleFolder.contain(p.crossDispersion),
            meanCoupling:    coupleFolder.contain(p.meanCoupling),
            meanDispersion:  coupleFolder.contain(p.meanDispersion),
            cyclicAsym:      coupleFolder.contain(p.cyclicAsym),
            _twistFolder:    twistFolder,
            resonanceAmp:    twistFolder.contain(p.resonanceAmp),
            resonanceEps:    twistFolder.contain(p.resonanceEps),
            detuning:        twistFolder.contain(p.detuning),
            _advFolder:      advFolder,
            timestep:        advFolder.contain(p.timestep),
            symInterval:     advFolder.contain(p.symInterval),
            metric:          advFolder.contain(p.metric),
            metricScale:     advFolder.contain(p.metricScale),
            cflClamp:        advFolder.contain(p.cflClamp),
            splitStep:       advFolder.contain(p.splitStep),
            _diffRow:        advFolder.contain(diffRow),
            Da:              advFolder.contain(diffRow.contain(p.Da, { tooltip: 'Diffusion Da' })),
            Db:              advFolder.contain(diffRow.contain(p.Db, { tooltip: 'Diffusion Db' })),
            _gradRow:        advFolder.contain(gradRow),
            alphaGradient:   advFolder.contain(gradRow.contain(p.alphaGradient, { tooltip: 'Alpha gradient' })),
            betaGradient:    advFolder.contain(gradRow.contain(p.betaGradient,  { tooltip: 'Beta gradient'  })),
            useHMetric:      advFolder.contain(p.useHMetric),
        };
    }

    function getBrushInfo() {
        return {
            channels: 2,
            labels:   ['Re', 'Im'],
            strengthLabel: 'Strength',
            presets: [
                { label: 'Zero (0, 0)',          values: [0.0,  0.0, 0, 1] },
                { label: 'Unit +1 (1, 0)',       values: [1.0,  0.0, 0, 1] },
                { label: 'Unit +i (0, 1)',       values: [0.0,  1.0, 0, 1] },
                { label: 'Unit \u22121 (\u22121, 0)', values: [-1.0, 0.0, 0, 1] },
            ],
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        dispose,
        getRequiredPrograms,
        setGroup,
        getMetricParams,
        getId:          () => mIdRef.id,
        setId:          (id) => { mIdRef.id = id; },
        setOnIdChange:  (fn) => { mOnIdChange = fn; },
        setOnChange:    (fn) => { mOnChange = fn; },
        getName:        () => mIdRef.id || 'GL simulation',
        getClassName:   () => MYNAME,
        getParams,
        getPanelParams,
        getPresetsPlot:         () => mPresetsPlot,
        hasInlineDiagramButton: !!mPresetsPlot,
        setOnDiagramToggle:     (fn) => { mOnDiagramToggle = fn; },
        getBrushInfo,
        getStepsCount:  () => mConfig.simParams.stepsCount,
        get enabled()   { return !!mConfig.enabled; },
        process,
    };

} // GinzburgLandauWorker

export { GinzburgLandauWorker };
