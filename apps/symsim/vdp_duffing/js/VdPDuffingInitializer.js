/**
 * VdPDuffingInitializer.js
 *
 * ProcessingWorker: seeds initial oscillator states (u_k, v_k) and resets
 * deterministic simulation time t = 0 across all three symmetry modes
 * ('subgroup', 'signed-z2', 'off').
 */

import {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiRow,
    initFragments,
    VDP_programs,
    vdpFragments,
} from './modules.js';

const MYNAME = 'VdPDuffingInitializer';

export const VDP_INIT_NOISE   = 'noise';
export const VDP_INIT_SPIRAL  = 'spiral';
export const VDP_INIT_KINKS   = 'kinks';
export const VDP_INIT_RINGS   = 'ring waves';
export const VDP_INIT_PATCHES = 'patches';
export const VDP_INIT_CLEAR   = 'clear';

export const VDP_INIT_TYPES = [
    VDP_INIT_NOISE,
    VDP_INIT_SPIRAL,
    VDP_INIT_KINKS,
    VDP_INIT_RINGS,
    VDP_INIT_PATCHES,
    VDP_INIT_CLEAR,
];

const VDP_INIT_ID = {
    [VDP_INIT_NOISE]:   0,
    [VDP_INIT_SPIRAL]:  1,
    [VDP_INIT_KINKS]:   2,
    [VDP_INIT_RINGS]:   3,
    [VDP_INIT_PATCHES]: 4,
    [VDP_INIT_CLEAR]:   5,
};

const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

function VdPDuffingInitializer(options = {}) {

    let mGLCtx           = null;
    let mSimCtx          = options.simCtx || null;
    let mGroup           = null;
    let mParams          = null;
    let mOnChange        = options.onChange || null;
    let mOnIdChange      = null;
    let mOnInitializeNow = null;
    const mIdRef         = { id: options.id ?? 'Oscillator init' };

    const mConfig = {
        enabled:   options.enabled   ?? true,
        initType:  options.initType  ?? VDP_INIT_PATCHES,
        seed:      options.seed      ?? 7,
        noiseCell: options.noiseCell ?? 0.22,
        amplitude: options.amplitude ?? 1.25,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(vdpFragments);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        if (mSimCtx?.isColorSymActive?.()) {
            return [{ builder: VDP_programs, name: 'vdpInitLayers', label: 'Oscillator Layer Init', weight: 1, expectedMs: 120 }];
        }
        return [{ builder: VDP_programs, name: 'vdpInitScalar', label: 'Oscillator Scalar Init', weight: 1, expectedMs: 90 }];
    }

    function setGroup(group) {
        mGroup = group;
    }

    function initLayers(ctx) {
        const layers = ctx.getLayersBuffer?.();
        if (!layers) return;
        const gl = mGLCtx.gl;
        const prog = VDP_programs.getProgram(gl, 'vdpInitLayers');
        if (!prog) return;

        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = VDP_INIT_ID[mConfig.initType] ?? 0;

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
            uAmplitude:    mConfig.amplitude,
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
        const sb = ctx.getSignedBuffer?.();
        if (!sb) return;
        const gl = mGLCtx.gl;
        if (mConfig.initType === VDP_INIT_CLEAR) {
            gl.clearColor(0, 0, 0, 1);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sb.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sb.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            ctx.syncPreviewBuffer?.();
            return;
        }
        const prog = VDP_programs.getProgram(gl, 'vdpInitScalar');
        if (!prog) return;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = VDP_INIT_ID[mConfig.initType] ?? 0;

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
            uAmplitude:    mConfig.amplitude,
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
        if (mConfig.initType === VDP_INIT_CLEAR) {
            gl.clearColor(0, 0, 0, 1);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.write.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.read.fbo);
            gl.clear(gl.COLOR_BUFFER_BIT);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            return;
        }
        const prog = VDP_programs.getProgram(gl, 'vdpInitScalar');
        if (!prog) return;
        const bounds = ctx?.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = VDP_INIT_ID[mConfig.initType] ?? 0;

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
            uAmplitude:    mConfig.amplitude,
            uSeed:         mConfig.seed | 0,
        });
        prog.blit(buffer.write);
        buffer.swap();
        ctx?.applySymmetry?.('scalar', { silent: true });
    }

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        ctx?.resetSimTime?.();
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
            id:        ParamString({ obj: mIdRef, key: 'id',        name: 'id',         tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:   ParamBool({   obj: c,      key: 'enabled',   name: 'enabled',    tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:  ParamChoice({ obj: c,      key: 'initType',  choice: VDP_INIT_TYPES, name: 'init type', tooltip: 'Initial oscillator pattern (u_k, v_k) inside F', onChange: oc }),
            seed:      ParamInt({    obj: c,      key: 'seed',      min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Random seed', onChange: oc }),
            noiseCell: ParamFloat({  obj: c,      key: 'noiseCell', min: 0.05, max: 1.2, step: 0.01, name: 'noise cell', tooltip: 'Spatial scale of initial phase perturbation', onChange: oc }),
            amplitude: ParamFloat({  obj: c,      key: 'amplitude', min: 0.05, max: 3.0, step: 0.05, name: 'amplitude', tooltip: 'Initial oscillation amplitude', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const initRow = ParamUiRow({
            name:    'init type',
            tooltip: 'Choose initial pattern and click to re-initialize (resets t = 0)',
            actions: [{
                icon:    RESTART_ICON,
                title:   'Initialize now (resets t = 0)',
                onClick: () => { if (mOnInitializeNow) mOnInitializeNow(); else mSimCtx?.requestReinit?.(); },
            }],
        });
        return {
            _initRow:  initRow,
            initType:  initRow.contain(p.initType),
            seed:      p.seed,
            noiseCell: p.noiseCell,
            amplitude: p.amplitude,
        };
    }

    return {
        init,
        setGroup,
        getRequiredPrograms,
        getId:              () => mIdRef.id,
        setId:              (id) => { mIdRef.id = id; },
        setOnIdChange:      (fn) => { mOnIdChange = fn; },
        setOnChange:        (fn) => { mOnChange = fn; },
        setOnInitializeNow: (fn) => { mOnInitializeNow = fn; },
        getName:            () => mIdRef.id || 'Oscillator init',
        getClassName:       () => MYNAME,
        getParams,
        getPanelParams,
        get enabled()       { return !!mConfig.enabled; },
        initialize,
        process,
    };
}

export { VdPDuffingInitializer };
