/**
 * GinzburgLandauInitializer.js
 *
 * ProcessingWorker: fills the shared DoubleFBO with initial Ginzburg-Landau data.
 *
 * Supports three init types:
 *   'clear'     — clears both FBO sides to a constant (value0, value1)
 *   'noise'     — fills with simplex noise via the glReset shader
 *   'sym noise' — fills with symmetrised noise via the symNoise shader (requires setGroup())
 */

import {
    DataPacking,
    GroupUtils,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamGroup,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    initFragments,
    GL_programs,
    gsFragments,
} from './modules.js';

const MYNAME = 'GinzburgLandauInitializer';

const INIT_TYPE_CLEAR     = 'clear';
const INIT_TYPE_NOISE     = 'noise';
const INIT_TYPE_SYM_NOISE = 'sym noise';
const initTypeNames       = [INIT_TYPE_CLEAR, INIT_TYPE_NOISE, INIT_TYPE_SYM_NOISE];

// ── Worker ───────────────────────────────────────────────────────────────────

function GinzburgLandauInitializer(options = {}) {

    let mGLCtx            = null;
    let mGroup            = null;
    let mGroupDataSampler = null;
    let mParams           = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    const mIdRef          = { id: options.id ?? 'GL initialization' };

    const mConfig = {
        enabled:  options.enabled  ?? true,
        initType: options.initType ?? INIT_TYPE_NOISE,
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

    function init(glCtx) {
        mGLCtx = glCtx;
        initFragments(gsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
    }

    function getRequiredPrograms(ctx = {}) {
        if (!mConfig.enabled || !ctx.needsInit) return [];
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

    function initialize(buffer) {
        if (!mConfig.enabled || !mGLCtx) return;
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
        program.setUniforms({
            uNoiseForce:  par.noiseForce,
            uNoiseOffset: par.noiseOffset,
            uNoiseCell:   par.noiseCell,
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
            id:          ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:     ParamBool({   obj: cfg, key: 'enabled', name: 'enabled', tooltip: 'Toggle initialization pass', onChange: oc }),
            initType:    ParamChoice({ obj: cfg, key: 'initType', choice: initTypeNames, name: 'init type', tooltip: 'Initial state generator', onChange: oc }),
            noiseForce:  ParamFloat({  obj: cfg.noiseParams, key: 'noiseForce',  min: 0, max: 4, step: 0.01, name: 'force',  tooltip: 'Noise perturbation strength', onChange: oc }),
            noiseOffset: ParamFloat({  obj: cfg.noiseParams, key: 'noiseOffset', min: -2, max: 2, step: 0.01, name: 'offset', tooltip: 'Noise baseline offset', onChange: oc }),
            noiseCell:   ParamFloat({  obj: cfg.noiseParams, key: 'noiseCell',   min: 0.1, max: 32, step: 0.1, name: 'cell', tooltip: 'Noise frequency scale', onChange: oc }),
            clearValue:  ParamGroup({
                name: 'clear value',
                params: {
                    value0: ParamFloat({ obj: cfg.clearValue, key: 'value0', min: -2, max: 2, step: 0.01, name: 'Re (u)', tooltip: 'Constant real part', onChange: oc }),
                    value1: ParamFloat({ obj: cfg.clearValue, key: 'value1', min: -2, max: 2, step: 0.01, name: 'Im (v)', tooltip: 'Constant imaginary part', onChange: oc }),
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
        const noiseFolder = ParamUiFolder({ name: 'noise params', open: true });
        const clearFolder = ParamUiFolder({ name: 'clear value', open: false });
        const clearRow    = ParamUiRow({ name: 'Re / Im', tooltip: 'Constant complex value for clear init' });
        return {
            initType:     p.initType,
            _noiseFolder: noiseFolder,
            noiseForce:   noiseFolder.contain(p.noiseForce),
            noiseOffset:  noiseFolder.contain(p.noiseOffset),
            noiseCell:    noiseFolder.contain(p.noiseCell),
            _clearFolder: clearFolder,
            _clearRow:    clearFolder.contain(clearRow),
            value0:       clearFolder.contain(clearRow.contain(p.clearValue.value0, { tooltip: 'Real part (u)' })),
            value1:       clearFolder.contain(clearRow.contain(p.clearValue.value1, { tooltip: 'Imaginary part (v)' })),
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
        get enabled()  { return !!mConfig.enabled; },
    };

} // GinzburgLandauInitializer

export { GinzburgLandauInitializer };
