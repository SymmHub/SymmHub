/**
 * SwiftHohenbergInitializer.js
 *
 * ProcessingWorker: seeds initial fields for Swift-Hohenberg, conserved PFC,
 * Lifshitz-Petrich quasicrystals, signed Z_2 mode, and plain RG32F mode.
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiRow,
    initFragments,
    SH_programs,
    shFragments,
} from './modules.js';

const MYNAME = 'SwiftHohenbergInitializer';

export const SH_INIT_NOISE    = 'noise';
export const SH_INIT_STRIPES  = 'stripes';
export const SH_INIT_HEX      = 'hex seed';
export const SH_INIT_DOMAINS  = 'domains';
export const SH_INIT_PINWHEEL = 'pinwheel';
export const SH_INIT_CLEAR    = 'clear';

export const SH_INIT_TYPES = [
    SH_INIT_NOISE,
    SH_INIT_STRIPES,
    SH_INIT_HEX,
    SH_INIT_DOMAINS,
    SH_INIT_PINWHEEL,
    SH_INIT_CLEAR,
];

const SH_INIT_ID = {
    [SH_INIT_NOISE]:    0,
    [SH_INIT_STRIPES]:  1,
    [SH_INIT_HEX]:      2,
    [SH_INIT_DOMAINS]:  3,
    [SH_INIT_PINWHEEL]: 4,
    [SH_INIT_CLEAR]:    5,
};

const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

function SwiftHohenbergInitializer(options = {}) {

    let mGLCtx           = null;
    let mSimCtx          = options.simCtx || null;
    let mGetChildren     = options.getChildren || null;
    let mGroup           = null;
    let mParams          = null;
    let mOnChange        = options.onChange || null;
    let mOnIdChange      = null;
    let mOnInitializeNow = null;
    const mIdRef         = { id: options.id ?? 'SH initialization' };

    const mConfig = {
        enabled:     options.enabled     ?? true,
        initType:    options.initType    ?? SH_INIT_NOISE,
        seed:        options.seed        ?? 7,
        noiseCell:   options.noiseCell   ?? 0.14,
        noiseFactor: options.noiseFactor ?? 0.55,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function currentK0() {
        const workers = (typeof mGetChildren === 'function') ? (mGetChildren() || []) : [];
        const simW = workers.find(w => w && typeof w.getK0 === 'function');
        return simW ? simW.getK0() : 0.65;
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(shFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        if (mSimCtx?.isColorSymActive?.()) {
            return [{ builder: SH_programs, name: 'shInitLayers', label: 'Swift-Hohenberg Layer Init', weight: 1, expectedMs: 130 }];
        }
        return [{ builder: SH_programs, name: 'shInitScalar', label: 'Swift-Hohenberg Scalar Init', weight: 1, expectedMs: 90 }];
    }

    function setGroup(group) {
        mGroup = group;
    }

    function initLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        if (!layers) return;
        const gl = mGLCtx.gl;
        const prog = SH_programs.getProgram(gl, 'shInitLayers');
        if (!prog) return;

        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = SH_INIT_ID[mConfig.initType] ?? 0;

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
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    mConfig.noiseCell,
            uNoiseFactor:  mConfig.noiseFactor,
            uK0:           currentK0(),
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

    function initSignedZ2(ctx) {
        const sb = ctx.getSignedBuffer ? ctx.getSignedBuffer() : null;
        if (!sb) return;
        const gl = mGLCtx.gl;
        if (mConfig.initType === SH_INIT_CLEAR) {
            gl.clearColor(0, 0, 0, 1);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sb.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sb.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            ctx.syncPreviewBuffer?.();
            return;
        }
        const prog = SH_programs.getProgram(gl, 'shInitScalar');
        if (!prog) return;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = SH_INIT_ID[mConfig.initType] ?? 0;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, sb.width, sb.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      sb.height / sb.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uInitMode:     modeId,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    mConfig.noiseCell,
            uNoiseFactor:  mConfig.noiseFactor,
            uK0:           currentK0(),
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(sb.write);
        sb.swap();
        ctx.applySymmetry?.('signed', { silent: true });
        ctx.syncPreviewBuffer?.();
    }

    function initScalar(buffer, ctx) {
        if (!buffer) return;
        const gl = mGLCtx.gl;
        if (mConfig.initType === SH_INIT_CLEAR) {
            gl.clearColor(0, 0, 0, 1);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return;
        }
        const prog = SH_programs.getProgram(gl, 'shInitScalar');
        if (!prog) return;
        const bounds = (ctx && ctx.getDomainBounds) ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = SH_INIT_ID[mConfig.initType] ?? 0;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        prog.bind();
        prog.setUniforms({
            u_aspect:      buffer.height / buffer.width,
            u_scale:       0.5,
            u_rotation:    0,
            u_center:      [0.5, 0.5],
            uInitMode:     modeId,
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
            uNoiseCell:    mConfig.noiseCell,
            uNoiseFactor:  mConfig.noiseFactor,
            uK0:           currentK0(),
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(buffer.write);
        buffer.swap();
        ctx?.applySymmetry?.('scalar', { silent: true });
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (ctx?.isSignedZ2Active?.()) {
            initSignedZ2(ctx);
        } else if (ctx?.isColorSymActive?.()) {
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
            initType:    ParamChoice({ obj: c, key: 'initType',    choice: SH_INIT_TYPES, name: 'init type', tooltip: 'Initial Swift-Hohenberg / PFC pattern inside F', onChange: oc }),
            seed:        ParamInt({    obj: c, key: 'seed',        min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Random seed', onChange: oc }),
            noiseCell:   ParamFloat({  obj: c, key: 'noiseCell',   min: 0.04, max: 1.0, step: 0.01, name: 'noise cell', tooltip: 'Spatial feature scale for initial perturbation', onChange: oc }),
            noiseFactor: ParamFloat({  obj: c, key: 'noiseFactor', min: -0.5, max: 1.0, step: 0.05, name: 'amplitude', tooltip: 'Initial field amplitude / perturbation strength', onChange: oc }),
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
            tooltip: 'Initial field distribution inside F',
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
        getName:       () => mIdRef.id || 'SH initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()  { return !!mConfig.enabled; },
    };
}

export { SwiftHohenbergInitializer };
