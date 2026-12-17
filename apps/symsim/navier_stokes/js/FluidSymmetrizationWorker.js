/**
 * FluidSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry on the Navier-Stokes
 * velocity, dye, and pressure buffers.
 *
 * - Velocity (`nsSymVelocity`): folds via `iToFundamentalDomainFrame` and
 *   pulls back the orthonormal physical velocity with the exact orthogonal
 *   tangent frame `transpose(Q) * v0`.
 * - Dye & pressure (`nsSymScalar`): folds via `iToFundamentalDomainSampler`.
 * - Both shaders preserve interior fundamental-domain texels untouched
 *   (zero repeated bilinear blur inside F).
 *
 * Supports targeted sub-step invocations from NavierStokesWorker via the 4th
 * argument `which`: `'all' | 'velocity' | 'pressure' | 'dye'`.
 */

import {
    DataPacking,
    buildFastFoldPlan,
    packFastFoldFloatData,
    initFragments,
    NS_programs,
    nsFragments,
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'FluidSymmetrizationWorker';

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function FluidSymmetrizationWorker(options = {}) {

    let mGLCtx            = null;
    let mGroup            = null;
    let mGroupDataSampler = null;
    let mGroupDirty       = false;
    let mParams           = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    const mIdRef          = { id: options.id ?? 'Fluid symmetrization' };

    const mConfig = {
        enabled:        options.enabled        ?? true,
        symIterations:  options.symIterations  ?? 8,
        symMix:         options.symMix         ?? 1.0,
        conformalScale: options.conformalScale ?? false,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function uploadGroupData() {
        if (!mGLCtx || !mGLCtx.gl || !mGroupDataSampler || !mGroup) return;
        let fastData = null;
        try {
            if (typeof buildFastFoldPlan === 'function' && typeof packFastFoldFloatData === 'function') {
                const plan = buildFastFoldPlan(mGroup);
                if (plan) fastData = packFastFoldFloatData(plan);
            }
        } catch (_) {
            fastData = null;
        }
        DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup, fastData);
        mGroupDirty = false;
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        mGLCtx = glCtx;
        initFragments(nsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        if (mGroup) uploadGroupData();
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [
            {
                builder:    NS_programs,
                name:       'nsSymVelocity',
                label:      'Fluid Velocity Symmetry',
                weight:     1,
                expectedMs: 160,
            },
            {
                builder:    NS_programs,
                name:       'nsSymScalar',
                label:      'Fluid Scalar Symmetry',
                weight:     1,
                expectedMs: 150,
            },
        ];
    }

    // ── group ─────────────────────────────────────────────────────────────────

    function setGroup(group) {
        mGroup = group;
        mGroupDirty = true;
        if (mGLCtx && mGroupDataSampler && mGroup) {
            uploadGroupData();
        }
    }

    // ── processing ────────────────────────────────────────────────────────────

    function symVelocityBuffer(velBuf, manualFilter) {
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSymVelocity');
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, velBuf.width, velBuf.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: velBuf.height / velBuf.width,
        });
        prog.setUniforms({
            uSource:            velBuf.read,
            uGroupData:         mGroupDataSampler,
            uIterations:        mConfig.symIterations,
            uSymMix:            mConfig.symMix,
            uUseConformalScale: mConfig.conformalScale,
            uManualFilter:      manualFilter,
            uNoFastFold:        false,
        });
        prog.blit(velBuf.write);
        velBuf.swap();
    }

    function symScalarBuffer(scalarBuf, manualFilter) {
        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSymScalar');
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, scalarBuf.width, scalarBuf.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: scalarBuf.height / scalarBuf.width,
        });
        prog.setUniforms({
            uSource:       scalarBuf.read,
            uGroupData:    mGroupDataSampler,
            uIterations:   mConfig.symIterations,
            uSymMix:       mConfig.symMix,
            uManualFilter: manualFilter,
            uNoFastFold:   false,
        });
        prog.blit(scalarBuf.write);
        scalarBuf.swap();
    }

    /**
     * Symmetrize fluid fields according to `which`:
     *   'all'      — velocity + all dye layers
     *   'velocity' — velocity only
     *   'pressure' — pressure only
     *   'dye'      — all dye layers only
     */
    function process(buffer, time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const target = which || 'all';
        const manualFilter = !!(simCtx && simCtx.usesManualFilter && simCtx.usesManualFilter());

        if (target === 'all' || target === 'velocity') {
            const velBuf = simCtx && simCtx.getVelocityBuffer ? simCtx.getVelocityBuffer() : null;
            if (velBuf) symVelocityBuffer(velBuf, manualFilter);
        }

        if (target === 'pressure') {
            const pBuf = simCtx && simCtx.getPressureBuffer ? simCtx.getPressureBuffer() : null;
            if (pBuf) symScalarBuffer(pBuf, manualFilter);
        }

        if (target === 'all' || target === 'dye') {
            if (simCtx && typeof simCtx.forEachDyeLayer === 'function') {
                simCtx.forEachDyeLayer((dyeBuf) => symScalarBuffer(dyeBuf, manualFilter));
            } else if (buffer) {
                symScalarBuffer(buffer, manualFilter);
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        const oc = notifyChange;
        return {
            id:             ParamString({ obj: mIdRef,  key: 'id',             name: 'id',              tooltip: 'Worker identifier name',       onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:        ParamBool({   obj: mConfig, key: 'enabled',        name: 'enabled',         tooltip: 'Toggle fluid symmetrization',  onChange: oc }),
            symIterations:  ParamInt({    obj: mConfig, key: 'symIterations',  min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: oc }),
            symMix:         ParamFloat({  obj: mConfig, key: 'symMix',         min: 0, max: 1, step: 0.01, name: 'mix',       tooltip: 'Symmetrization blend factor', onChange: oc }),
            conformalScale: ParamBool({   obj: mConfig, key: 'conformalScale', name: 'conformal scale', tooltip: 'Divide by Jacobian scale',     onChange: oc }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const advFolder = ParamUiFolder({ name: 'advanced', open: false });
        return {
            symIterations:  p.symIterations,
            symMix:         p.symMix,
            _advFolder:     advFolder,
            conformalScale: advFolder.contain(p.conformalScale),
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
        getName:       () => mIdRef.id || 'Fluid symmetrization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        setGroup,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // FluidSymmetrizationWorker

export { FluidSymmetrizationWorker };
