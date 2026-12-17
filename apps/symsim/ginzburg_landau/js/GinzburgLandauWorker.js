/**
 * GinzburgLandauWorker.js
 *
 * ProcessingWorker: runs the Ginzburg-Landau PDE step shader on a shared DoubleFBO.
 *
 * The PDE step is spatially local — it does NOT use symmetry group data.
 * No setGroup() method.  All group-related initialisation lives in
 * GinzburgLandauInitializer.
 *
 * Interface:
 *   init(glCtx)
 *   getRequiredPrograms()   — async shader compilation specs
 *   process(buffer, time)   — runs glStep shader N times (stepsCount) on the shared buffer
 *   getParams() / getPanelParams()
 *   getId() / setId() / setOnIdChange() / setOnChange()
 *   getName() / getClassName()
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
} from './modules.js';

const MYNAME  = 'GinzburgLandauWorker';
const DEBUG   = false;
const Presets = GinzburgLandauPresets;

// ── Worker ───────────────────────────────────────────────────────────────────

function GinzburgLandauWorker(options = {}) {

    let mGLCtx      = null;
    let mParams     = null;
    let mOnChange   = options.onChange || null;
    let mOnIdChange = null;
    const mIdRef    = { id: options.id ?? 'GL simulation' };

    const mConfig = {
        enabled: options.enabled ?? true,
        preset:  options.preset  ?? Presets.names[4] ?? Presets.names[0],
        simParams: {
            stepsCount:    options.stepsCount    ?? 4,
            alpha:         options.alpha         ?? 0.84,
            beta:          options.beta          ?? 0.84,
            alphaGradient: options.alphaGradient ?? 0,
            betaGradient:  options.betaGradient  ?? 0,
            Da:            options.Da            ?? 2.0,
            Db:            options.Db            ?? 2.0,
            timestep:      options.timestep      ?? 0.06,
            useHMetric:    options.useHMetric    ?? false,
        },
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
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
            backgroundImagePath: 'images/gl_map_2048_trans.png',
            plotName:            'Ginzburg-Landau parameters',
            floating:            true,
            storageId:           `${MYNAME}.paramsPlot`,
        });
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
            if (sp.stepsCount !== undefined) params.stepsCount.setValue(sp.stepsCount);
            if (sp.useHMetric !== undefined) params.useHMetric.setValue(sp.useHMetric);
            syncPlotMarker();
        }
        notifyChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;
        initFragments(gsFragments);

        if (mPresetsPlot) {
            mPresetsPlot.setPlotData(Presets.getPlotData(), 0);
            syncPlotMarker();
        }
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [{
            builder:    GL_programs,
            name:       'glStep',
            label:      'Ginzburg-Landau PDE',
            weight:     1,
            expectedMs: 180,
        }];
    }

    // ── processing ────────────────────────────────────────────────────────────

    /**
     * Run `stepsCount` PDE steps on the shared buffer.
     * @param {DoubleFBO} buffer
     * @param {number}    time   — unused (kept for interface conformance)
     */
    function process(buffer, time) {
        if (!mConfig.enabled || !mGLCtx) return;
        const gl      = mGLCtx.gl;
        const program = GL_programs.getProgram(gl, 'glStep');

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        // Map [-1,1] quad range into [0,1] sampler input
        program.setUniforms({
            u_aspect: buffer.height / buffer.width,
            u_scale:  0.5,
            u_rotation: 0, u_center: [0.5, 0.5],
        });

        const par = mConfig.simParams;
        program.setUniforms({
            alpha:         par.alpha,
            beta:          par.beta,
            alphaGradient: par.alphaGradient,
            betaGradient:  par.betaGradient,
            useHMetric:    par.useHMetric,
            Da:            par.Da,
            Db:            par.Db,
            timestep:      par.timestep,
        });

        const stepsCount = par.stepsCount;
        for (let i = 0; i < stepsCount; i++) {
            program.setUniforms({ tSource: buffer.read });
            program.blit(buffer.write);
            buffer.swap();
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const cfg = mConfig.simParams;
        const oc = notifyChange;
        const params = {
            id:            ParamString({ obj: mIdRef,  key: 'id',            name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled', tooltip: 'Toggle PDE step', onChange: oc }),
            preset:        ParamChoice({ obj: mConfig, key: 'preset',        choice: Presets.names, name: 'preset', tooltip: 'Ginzburg-Landau α/β preset', onChange: onPresetChanged }),
            alpha:         ParamFloat({  obj: cfg,     key: 'alpha',         min: -0.5, max: 3.0, step: 0.0000001, name: 'alpha (\u03B1)', tooltip: 'Linear dispersion parameter', onChange: onAlphaBetaChanged }),
            beta:          ParamFloat({  obj: cfg,     key: 'beta',          min: -0.5, max: 3.0, step: 0.0000001, name: 'beta (\u03B2)',  tooltip: 'Nonlinear dispersion parameter', onChange: onAlphaBetaChanged }),
            alphaGradient: ParamFloat({  obj: cfg,     key: 'alphaGradient', step: 0.0000001, name: 'a-grad', tooltip: 'Horizontal α gradient', onChange: oc }),
            betaGradient:  ParamFloat({  obj: cfg,     key: 'betaGradient',  step: 0.0000001, name: 'b-grad', tooltip: 'Vertical β gradient', onChange: oc }),
            stepsCount:    ParamInt({    obj: cfg,     key: 'stepsCount',    min: 1, max: 10000, name: 'steps/pass', tooltip: 'PDE substeps per pass', onChange: oc }),
            timestep:      ParamFloat({  obj: cfg,     key: 'timestep',      min: 0.0001, max: 1.0, step: 0.001, name: 'time step', tooltip: 'Integration time step', onChange: oc }),
            Da:            ParamFloat({  obj: cfg,     key: 'Da',            min: 0, max: 20, step: 0.1, name: 'Da', tooltip: 'Real part diffusion', onChange: oc }),
            Db:            ParamFloat({  obj: cfg,     key: 'Db',            min: 0, max: 20, step: 0.1, name: 'Db', tooltip: 'Imaginary part diffusion', onChange: oc }),
            useHMetric:    ParamBool({   obj: cfg,     key: 'useHMetric',    name: 'H-metric', tooltip: 'Hyperbolic disk diffusion metric', onChange: oc }),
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
        const diffRow   = ParamUiRow({ name: 'diff', tooltip: 'Diffusion coefficients (Da, Db)' });
        const gradRow   = ParamUiRow({ name: 'grad', tooltip: 'Spatial alpha / beta gradient' });
        return {
            preset:     p.preset,
            alpha:      p.alpha,
            beta:       p.beta,
            stepsCount: p.stepsCount,
            _advFolder: advFolder,
            timestep:   advFolder.contain(p.timestep),
            _diffRow:   advFolder.contain(diffRow),
            Da:         advFolder.contain(diffRow.contain(p.Da, { tooltip: 'Diffusion Da' })),
            Db:         advFolder.contain(diffRow.contain(p.Db, { tooltip: 'Diffusion Db' })),
            _gradRow:   advFolder.contain(gradRow),
            alphaGradient: advFolder.contain(gradRow.contain(p.alphaGradient, { tooltip: 'Alpha gradient' })),
            betaGradient:  advFolder.contain(gradRow.contain(p.betaGradient,  { tooltip: 'Beta gradient'  })),
            useHMetric: advFolder.contain(p.useHMetric),
        };
    }

    function getBrushInfo() {
        return {
            channels: 2,
            labels:   ['Re', 'Im'],
            strengthLabel: 'Strength',
            presets: [
                { label: 'Zero (0, 0)',    values: [0.0,  0.0, 0, 1] },
                { label: 'Unit +1 (1, 0)', values: [1.0,  0.0, 0, 1] },
                { label: 'Unit +i (0, 1)', values: [0.0,  1.0, 0, 1] },
                { label: 'Unit \u22121 (\u22121, 0)', values: [-1.0, 0.0, 0, 1] },
            ],
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        getId:          () => mIdRef.id,
        setId:          (id) => { mIdRef.id = id; },
        setOnIdChange:  (fn) => { mOnIdChange = fn; },
        setOnChange:    (fn) => { mOnChange = fn; },
        getName:        () => mIdRef.id || 'GL simulation',
        getClassName:   () => MYNAME,
        getParams,
        getPanelParams,
        getPresetsPlot: () => mPresetsPlot,
        getBrushInfo,
        getStepsCount:  () => mConfig.simParams.stepsCount,
        get enabled()   { return !!mConfig.enabled; },
        process,
    };

} // GinzburgLandauWorker

export { GinzburgLandauWorker };
