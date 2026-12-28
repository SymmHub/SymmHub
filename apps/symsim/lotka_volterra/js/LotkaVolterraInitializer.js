/**
 * LotkaVolterraInitializer.js
 *
 * ProcessingWorker: seeds initial species densities for Cyclic Competition /
 * Generalized Lotka-Volterra (both multi-species color-symmetry mode and
 * plain N = 1 Fisher-KPP reduction).
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiRow,
    initFragments,
    LV_programs,
    lvFragments,
} from './modules.js';

const MYNAME = 'LotkaVolterraInitializer';

export const LV_INIT_PATCHES  = 'color patches';
export const LV_INIT_PINWHEEL = 'rps pinwheel';
export const LV_INIT_SEEDS    = 'color seeds';
export const LV_INIT_NOISE    = 'per-class noise';
export const LV_INIT_CLEAR    = 'clear';

export const LV_INIT_TYPES = [
    LV_INIT_PATCHES,
    LV_INIT_PINWHEEL,
    LV_INIT_SEEDS,
    LV_INIT_NOISE,
    LV_INIT_CLEAR,
];

const LV_INIT_ID = {
    [LV_INIT_PATCHES]:  0,
    [LV_INIT_PINWHEEL]: 1,
    [LV_INIT_SEEDS]:    2,
    [LV_INIT_NOISE]:    3,
    [LV_INIT_CLEAR]:    4,
};

const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

function LotkaVolterraInitializer(options = {}) {

    let mGLCtx           = null;
    let mSimCtx          = options.simCtx || null;
    let mGroup           = null;
    let mParams          = null;
    let mOnChange        = options.onChange || null;
    let mOnIdChange      = null;
    let mOnInitializeNow = null;
    const mIdRef         = { id: options.id ?? 'LV initialization' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        initType:    options.initType    ?? LV_INIT_PINWHEEL,
        seed:        options.seed        ?? 7,
        noiseCell:   options.noiseCell   ?? 0.16,
        noiseFactor: options.noiseFactor ?? 0.45,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(lvFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            return [{ builder: LV_programs, name: 'lvInitLayers', label: 'Lotka-Volterra Species Init', weight: 1, expectedMs: 140 }];
        }
        return [{ builder: LV_programs, name: 'lvInitScalar', label: 'Fisher-KPP Init', weight: 1, expectedMs: 100 }];
    }

    function setGroup(group) {
        mGroup = group;
    }

    function initLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        if (!layers) return;
        const gl = mGLCtx.gl;
        const prog = LV_programs.getProgram(gl, 'lvInitLayers');
        if (!prog) return;

        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = LV_INIT_ID[mConfig.initType] ?? 0;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        const cyclePos = new Int32Array(24);
        for (let k = 0; k < 24; k++) cyclePos[k] = k;
        if (cs?.isCyclic && Array.isArray(cs.cycleOrder) && cs.cycleOrder.length === layers.layerCount) {
            for (let r = 0; r < cs.cycleOrder.length; r++) {
                cyclePos[cs.cycleOrder[r] | 0] = r;
            }
        }

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, layers.width, layers.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      layers.height / layers.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uInitMode:     modeId,
            uLayerCount:   layers.layerCount,
            uCyclePos:     cyclePos,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    mConfig.noiseCell,
            uNoiseFactor:  mConfig.noiseFactor,
            uSeed:         mConfig.seed | 0,
        });
        for (let s = 0; s < layers.sliceCount; s++) {
            prog.setUniforms({ uSliceIndex: s });
            prog.blit(layers.writeFBOs[s]);
        }
        layers.swap();

        ctx.applySymmetry?.('layers', { silent: true });
        ctx.syncPreviewBuffer?.();
    }

    function initScalar(buffer, ctx) {
        if (!buffer) return;
        const gl = mGLCtx.gl;
        if (mConfig.initType === LV_INIT_CLEAR) {
            gl.clearColor(0, 0, 0, 1);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return;
        }
        const prog = LV_programs.getProgram(gl, 'lvInitScalar');
        if (!prog) return;
        const bounds = (ctx && ctx.getDomainBounds) ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      buffer.height / buffer.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    mConfig.noiseCell,
            uNoiseFactor:  mConfig.noiseFactor,
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(buffer.write);
        buffer.swap();
        ctx?.applySymmetry?.('scalar', { silent: true });
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            initLayers(ctx);
        } else {
            initScalar(buffer, ctx);
        }
    }

    function process() { /* no-op: only runs via initialize() */ }

    function makeParams() {
        const c = mConfig;
        const oc = notifyChange;
        return {
            id:          ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: c, key: 'enabled',     name: 'enabled',     tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:    ParamChoice({ obj: c, key: 'initType',    choice: LV_INIT_TYPES, name: 'init type', tooltip: 'Symmetry-breaking initial species pattern inside F', onChange: oc }),
            seed:        ParamInt({    obj: c, key: 'seed',        min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Random seed for patches/pinwheel/noise', onChange: oc }),
            noiseCell:   ParamFloat({  obj: c, key: 'noiseCell',   min: 0.04, max: 1.0, step: 0.01, name: 'noise cell', tooltip: 'Spatial feature scale for noise/patches', onChange: oc }),
            noiseFactor: ParamFloat({  obj: c, key: 'noiseFactor', min: -0.5, max: 1.0, step: 0.05, name: 'perturbation', tooltip: 'Amplitude of initial twist / noise perturbation', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const initRow = ParamUiRow({
            name: 'init type',
            labelWidth: '40%',
            tooltip: 'Initial species distribution inside F',
            action: {
                icon: RESTART_ICON,
                title: 'Run Initialize Now',
                onClick: () => { if (typeof mOnInitializeNow === 'function') mOnInitializeNow(); },
            },
        });
        return {
            _initRow:    initRow,
            initType:    initRow.contain(p.initType),
            seed:        p.seed,
            noiseCell:   p.noiseCell,
            noiseFactor: p.noiseFactor,
        };
    }

    return {
        init,
        getRequiredPrograms,
        process,
        initialize,
        hasInlineInitButton: true,
        setOnInitializeNow:  (fn) => { mOnInitializeNow = fn; },
        setGroup,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'LV initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()  { return !!mConfig.enabled; },
    };
}

export { LotkaVolterraInitializer };
