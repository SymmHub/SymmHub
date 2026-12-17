/**
 * SymmetrizationWorker.js
 *
 * ProcessingWorker: applies the symSampler shader to a shared DoubleFBO.
 *
 * Blends the original buffer data with its symmetrised version according to
 * the current symmetry group.  The blend factor is controlled by `symMix`:
 *   0 = original unchanged, 1 = fully symmetrised.
 */

import {
    DataPacking,
    ShaderFragments as SF,
    initFragments,
    programBuilder,
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamString,
} from './modules.js';

const MYNAME = 'SymmetrizationWorker';

// ── Shader programs ──────────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

const symmFragments = [
    fragBaseVertex,
    fragIsplane,
    fragInversiveSampler,
    fragSymSampler,
];

const baseVertexShader = { frags: [fragBaseVertex] };

const Symm_programs = programBuilder({
    symSampler: {
        name: 'SymSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
}, /* compileAll = */ false);

// ── Worker ───────────────────────────────────────────────────────────────────

function SymmetrizationWorker(options = {}) {

    let mGLCtx            = null;
    let mGroup            = null;
    let mGroupDataSampler = null;
    let mParams           = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    const mIdRef          = { id: options.id ?? 'Symmetrization' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symMix:        options.symMix        ?? 1.0,
        symIterations: options.symIterations ?? 2,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        mGLCtx = glCtx;
        initFragments(symmFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [{
            builder:    Symm_programs,
            name:       'symSampler',
            label:      'Symmetrization',
            weight:     1,
            expectedMs: 140,
        }];
    }

    // ── group ─────────────────────────────────────────────────────────────────

    function setGroup(group) {
        mGroup = group;
        if (mGLCtx && mGroupDataSampler && mGroup) {
            DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup);
        }
    }

    // ── processing ────────────────────────────────────────────────────────────

    function process(buffer, time) {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup) return;

        const gl      = mGLCtx.gl;
        const program = Symm_programs.getProgram(gl, 'symSampler');

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        program.bind();

        program.setUniforms({
            u_aspect: buffer.height / buffer.width,
            u_scale:  1,
            u_rotation: 0, u_center: [0., 0.],
        });

        program.setUniforms({
            uSource:     buffer.read,
            uGroupData:  mGroupDataSampler,
            uSymMix:     mConfig.symMix,
            uIterations: mConfig.symIterations,
        });

        program.blit(buffer.write);
        buffer.swap();
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const oc = notifyChange;
        return {
            id:            ParamString({ obj: mIdRef,  key: 'id',            name: 'id', tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled', tooltip: 'Toggle symmetrization pass', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig, key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: oc }),
            symMix:        ParamFloat({  obj: mConfig, key: 'symMix',        min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        return {
            symIterations: p.symIterations,
            symMix:        p.symMix,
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
        getName:       () => mIdRef.id || 'Symmetrization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        setGroup,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // SymmetrizationWorker

export { SymmetrizationWorker };
