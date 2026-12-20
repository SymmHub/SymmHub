/**
 * GinzburgLandauInitializer.js
 *
 * ProcessingWorker: fills the shared simulation state with initial
 * Ginzburg-Landau data.
 *
 * Plain scalar mode (`colorMode === 'off'`):
 *   'clear'     — clears both FBO sides to a constant (value0, value1)
 *   'noise'     — fills with hash noise via the glReset shader
 *   'sym noise' — fills with symmetrised noise via the symNoise shader
 *
 * Coupled color-symmetry mode (`colorMode === 'subgroup'`):
 *   'color patches'   — smooth Voronoi/simplex color territories w/ swirling phase
 *   'per-class noise' — independent hash noise per class (avoids gray collapse)
 *   'color vortices'  — N quantized spiral vortex seeds (one per color class) in F
 *   'clear'           — constant complex value across all layers
 */

import {
    DataPacking,
    GroupUtils,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamGroup,
    ParamInt,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    initFragments,
    GL_programs,
    gsFragments,
} from './modules.js';

const MYNAME = 'GinzburgLandauInitializer';

// Matches lib/symhublib/ui/res/btn_restart.svg using currentColor for light/dark themes
const RESTART_ICON =
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<rect x="4.5" y="4.5" width="2.5" height="15" rx="0.5"/>' +
    '<polygon points="7.5,12 13.5,6 13.5,18"/>' +
    '<polygon points="13.5,12 19.5,6 19.5,18"/>' +
    '</svg>';

const INIT_TYPE_CLEAR     = 'clear';
const INIT_TYPE_NOISE     = 'noise';
const INIT_TYPE_SYM_NOISE = 'sym noise';
const initTypeNames       = [INIT_TYPE_CLEAR, INIT_TYPE_NOISE, INIT_TYPE_SYM_NOISE];

export const COLOR_INIT_PATCHES  = 'color patches';
export const COLOR_INIT_NOISE    = 'per-class noise';
export const COLOR_INIT_VORTICES = 'color vortices';
export const COLOR_INIT_CLEAR    = 'clear';
export const COLOR_INIT_TYPES    = [COLOR_INIT_PATCHES, COLOR_INIT_NOISE, COLOR_INIT_VORTICES, COLOR_INIT_CLEAR];

const COLOR_INIT_ID = {
    [COLOR_INIT_PATCHES]:  0,
    [COLOR_INIT_NOISE]:    1,
    [COLOR_INIT_VORTICES]: 2,
    [COLOR_INIT_CLEAR]:    3,
};

// ── Worker ───────────────────────────────────────────────────────────────────

function GinzburgLandauInitializer(options = {}) {

    let mGLCtx            = null;
    let mSimCtx           = options.simCtx || null;
    let mGroup            = null;
    let mGroupDataSampler = null;
    let mParams           = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    let mOnInitializeNow  = null;
    const mIdRef          = { id: options.id ?? 'GL initialization' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        initType:      options.initType      ?? INIT_TYPE_NOISE,
        colorInitType: options.colorInitType ?? COLOR_INIT_PATCHES,
        seed:          options.seed          ?? 1,
        clearValue: {
            value0: options.clearValue0 ?? 0,
            value1: options.clearValue1 ?? 0,
        },
        noiseParams: {
            noiseForce:  options.noiseForce  ?? 0.5,
            noiseOffset: options.noiseOffset ?? -0.5,
            noiseCell:   options.noiseCell   ?? 4,
        },
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(gsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
        const list = [];
        if (mSimCtx && typeof mSimCtx.isColorSymActive === 'function' && mSimCtx.isColorSymActive()) {
            list.push({ builder: GL_programs, name: 'glInitLayers', label: 'Color GL Initializer', weight: 1, expectedMs: 140 });
            return list;
        }
        if (mConfig.initType === INIT_TYPE_SYM_NOISE && mGroup) {
            return [{ builder: GL_programs, name: 'symNoise', label: 'Symmetrized Noise', weight: 1, expectedMs: 140 }];
        }
        if (mConfig.initType === INIT_TYPE_NOISE || mConfig.initType === INIT_TYPE_SYM_NOISE) {
            return [{ builder: GL_programs, name: 'glReset', label: 'Ginzburg-Landau Noise', weight: 1, expectedMs: 120 }];
        }
        return [];
    }

    // ── group ─────────────────────────────────────────────────────────────────

    function setGroup(group) {
        mGroup = group;
        if (mGLCtx && mGroupDataSampler && mGroup) {
            DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup);
        }
    }

    // ── initialisation ────────────────────────────────────────────────────────

    function _initColorLayers(ctx) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        if (!layers) return;

        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glInitLayers');
        if (!prog) return;

        const par = mConfig.noiseParams;
        const cv  = mConfig.clearValue;
        const bounds = ctx.getDomainBounds ? ctx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        const modeId = COLOR_INIT_ID[mConfig.colorInitType] ?? 0;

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
            uNoiseForce:   par.noiseForce,
            uNoiseOffset:  par.noiseOffset,
            uNoiseCell:    par.noiseCell,
            uClearValue:   [cv.value0, cv.value1],
            uDomainCenter: bounds.center,
            uDomainRadius: bounds.radius,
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

    function initialize(buffer, simCtx) {
        if (!mConfig.enabled || !mGLCtx) return;
        const ctx = simCtx || mSimCtx;
        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            _initColorLayers(ctx);
            return;
        }
        switch (mConfig.initType) {
            case INIT_TYPE_CLEAR:
                _clear(buffer);
                break;
            case INIT_TYPE_SYM_NOISE:
                if (mGroup) { _symNoise(buffer); break; }
                // Fall through to plain noise if no group is set
            default:
            case INIT_TYPE_NOISE:
                _noise(buffer);
                break;
        }
    }

    function process(buffer, time) { /* intentional no-op */ }

    // ── private helpers ───────────────────────────────────────────────────────

    function _clear(buffer) {
        const gl = mGLCtx.gl;
        const v  = mConfig.clearValue;

        gl.clearColor(v.value0, v.value1, 0, 0);

        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.write.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);

        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, buffer.read.fbo);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    function _noise(buffer) {
        const gl      = mGLCtx.gl;
        const program = GL_programs.getProgram(gl, 'glReset');

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        const par = mConfig.noiseParams;
        const safeCell = Math.max(1, Math.round(Number(par.noiseCell) || 1));
        program.setUniforms({
            uNoiseForce:  Number.isFinite(Number(par.noiseForce)) ? Number(par.noiseForce) : 0,
            uNoiseOffset: Number.isFinite(Number(par.noiseOffset)) ? Number(par.noiseOffset) : 0,
            uNoiseCell:   safeCell,
        });

        program.blit(buffer.write);
        buffer.swap();
    }

    function _symNoise(buffer) {
        const gl      = mGLCtx.gl;
        const program = GL_programs.getProgram(gl, 'symNoise');
        const par     = mConfig.noiseParams;
        const v       = mConfig.clearValue;
        const group   = mGroup;

        const gens  = group.getReverseITransforms();
        const trans = GroupUtils.makeTransforms(gens, { maxWordLength: 1 });

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        program.setUniforms({
            u_aspect: buffer.height / buffer.width,
            u_scale:  1,
            u_rotation: 0, u_center: [0, 0],
        });

        const fd               = group.getFundDomain();
        const crownDataSampler = DataPacking.createGroupDataSampler(gl);
        DataPacking.packGroupToSampler(gl, crownDataSampler, { s: fd, t: trans });

        program.setUniforms({
            GroupData:      crownDataSampler,
            NoiseCell:      Math.max(0.01, 1.0 / Math.max(0.1, par.noiseCell)),
            NoiseFactor:    par.noiseForce,
            NoiseCenter:    [par.noiseOffset, par.noiseOffset],
            uLineThickness: 0.005,
            CapRadius:      [0.2, 0.2],
            CapCenter:      [0.2, 0.0],
            uBaseColor:     [v.value0, v.value1, 0, 0],
        });

        program.blit(buffer.write);
        buffer.swap();
        program.blit(buffer.write);
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const cfg = mConfig;
        const oc = notifyChange;
        return {
            id:            ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: cfg, key: 'enabled', name: 'enabled', tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:      ParamChoice({ obj: cfg, key: 'initType', choice: initTypeNames, name: 'scalar init', tooltip: 'Initial state generator (scalar mode)', onChange: oc }),
            colorInitType: ParamChoice({ obj: cfg, key: 'colorInitType', choice: COLOR_INIT_TYPES, name: 'color init', tooltip: 'Symmetry-breaking multi-class initializer (color sym mode)', onChange: oc }),
            seed:          ParamInt({    obj: cfg, key: 'seed', min: 0, max: 9999, step: 1, name: 'seed', tooltip: 'Random seed for color patches/vortices', onChange: oc }),
            noiseForce:    ParamFloat({  obj: cfg.noiseParams, key: 'noiseForce',  name: 'force',  tooltip: 'Noise perturbation strength', onChange: oc }),
            noiseOffset:   ParamFloat({  obj: cfg.noiseParams, key: 'noiseOffset', name: 'offset', tooltip: 'Noise baseline offset', onChange: oc }),
            noiseCell:     ParamFloat({  obj: cfg.noiseParams, key: 'noiseCell',   name: 'cell', tooltip: 'Noise frequency scale', onChange: oc }),
            clearValue:    ParamGroup({
                name: 'clear value',
                params: {
                    value0: ParamFloat({ obj: cfg.clearValue, key: 'value0', name: 'Re (u)', tooltip: 'Constant real part', onChange: oc }),
                    value1: ParamFloat({ obj: cfg.clearValue, key: 'value1', name: 'Im (v)', tooltip: 'Constant imaginary part', onChange: oc }),
                },
            }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const initRow = ParamUiRow({
            name: 'scalar init',
            labelWidth: '40%',
            tooltip: 'Initial state generator (scalar mode)',
            action: {
                icon: RESTART_ICON,
                title: 'Run Initialize Now',
                onClick: () => { if (typeof mOnInitializeNow === 'function') mOnInitializeNow(); },
            },
        });
        const noiseFolder = ParamUiFolder({ name: 'noise params', open: true });
        const clearFolder = ParamUiFolder({ name: 'clear value', open: false });
        const clearRow    = ParamUiRow({ name: 'Re / Im', tooltip: 'Constant complex value for clear init' });
        return {
            _initRow:      initRow,
            initType:      initRow.contain(p.initType),
            colorInitType: p.colorInitType,
            seed:          p.seed,
            _noiseFolder:  noiseFolder,
            noiseForce:    noiseFolder.contain(p.noiseForce),
            noiseOffset:   noiseFolder.contain(p.noiseOffset),
            noiseCell:     noiseFolder.contain(p.noiseCell),
            _clearFolder:  clearFolder,
            _clearRow:     clearFolder.contain(clearRow),
            value0:        clearFolder.contain(clearRow.contain(p.clearValue.value0, { tooltip: 'Real part (u)' })),
            value1:        clearFolder.contain(clearRow.contain(p.clearValue.value1, { tooltip: 'Imaginary part (v)' })),
        };
    }

    // ── public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'GL initialization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        setGroup,
        process,
        initialize,
        hasInlineInitButton: true,
        setOnInitializeNow:  (fn) => { mOnInitializeNow = fn; },
        get enabled()  { return !!mConfig.enabled; },
    };

} // GinzburgLandauInitializer

export { GinzburgLandauInitializer };
