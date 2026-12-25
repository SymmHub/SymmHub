/**
 * CHNSSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry for
 * Cahn-Hilliard–Navier-Stokes:
 *   - Shared G-symmetric velocity (`chnsSymVelocity`): exact tangent-frame
 *     pullback v(p) = transpose(Q) * v(g(p)) via inversiveFrame.glsl.mjs.
 *   - Shared G-symmetric pressure (`chnsSymScalar`).
 *   - Binary mode (`colorMode === 'off'`): folds primary RG32F (c, mu) buffer
 *     via `chnsSymScalar` (zero TEXTURE_2D_ARRAY VRAM).
 *   - Subgroup mode (`colorMode === 'subgroup'`): folds N phase concentrations
 *     c_0..c_{N-1} and chemical potential mu_0..mu_{N-1} via cached MRT Fold
 *     LUT (`chnsSymLayers`, with direct-fold fallback `chnsSymLayersDirect`).
 */

import {
    DataPacking,
    buildFastFoldPlan,
    packFastFoldFloatData,
    createPerm24FoldState,
    makeSubgroupChooser,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
    normalizeCosets,
    conjugatePermsByPlacement,
    formatPermWords,
    MAX_COLORS_COUNT,
    initFragments,
    CHNS_programs,
    chnsFragments,
    isCyclicShiftGroup,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'CHNSSymmetrizationWorker';
let sNextGroupVersion = 1;

export const CHNS_COLOR_MODES = ['off', 'subgroup'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function CHNSSymmetrizationWorker(options = {}) {

    let mGLCtx            = null;
    let mSimCtx           = options.simCtx || null;
    let mGroup            = null;
    let mGroupTables      = null;
    let mFastFoldPlan     = null;
    let mGroupDataSampler = null;
    let mGroupDirty       = false;
    let mGroupVersion     = 0;
    let mParams           = null;
    let mChooser          = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    const mIdRef          = { id: options.id ?? 'CH-NS symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:        options.enabled        ?? true,
        symIterations:  options.symIterations  ?? 16,
        symMix:         options.symMix         ?? 1.0,
        conformalScale: options.conformalScale ?? false,

        colorMode:      options.colorMode      ?? 'subgroup',
        maxIndex:       options.maxIndex       ?? 12,
        cosets:         options.cosets         ?? 'abc bca cab',
        placement:      options.placement      ?? 0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function isColorOn() {
        return mConfig.colorMode === 'subgroup';
    }

    function resolveSubgroupState() {
        if (!isColorOn()) {
            mStatusRef.status = 'off (binary + G-vel)';
            return null;
        }
        const norm = normalizeCosets(mConfig.cosets);
        if (!norm) {
            mStatusRef.status = 'select a subgroup';
            return null;
        }
        if (mGroup) {
            const problems = cosetTableProblems({ group: mGroup, cosets: norm });
            if (Array.isArray(problems) && problems.length > 0) {
                mStatusRef.status = problems[0];
                return null;
            }
        }
        const rawGenPerms = cosetsToFoldPerms(norm, false);
        const n = (rawGenPerms.length > 0 && Array.isArray(rawGenPerms[0])) ? rawGenPerms[0].length : 0;
        if (n < 2 || n > MAX_COLORS_COUNT) {
            mStatusRef.status = (n < 2) ? 'index must be >= 2' : `index ${n} > ${MAX_COLORS_COUNT}`;
            return null;
        }

        const placement = ((mConfig.placement | 0) % n + n) % n;
        const genPerms = conjugatePermsByPlacement(rawGenPerms, n, placement);
        const placedCosets = (placement > 0) ? formatPermWords(genPerms) : norm;
        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
        const cyclic = isCyclicShiftGroup(sidePerms, n);

        const tags = ['cosets', 'G-vel'];
        tags.push(cyclic ? 'cyclic Z_N' : (n === 2 ? 'S_2 only' : 'S_N only'));
        if (placement > 0) tags.push(`p${placement}`);
        mStatusRef.status = `${n} phases (${tags.join(' \u00B7 ')})`;

        return {
            active:         true,
            mode:           'subgroup',
            n,
            sliceCount:     Math.ceil(n / 4),
            cosets:         norm,
            placedCosets,
            generatorPerms: genPerms,
            sidePerms,
            isCyclic:       cyclic,
            placement,
        };
    }

    function syncColorContext(reinitOnLayoutChange = false) {
        const state = resolveSubgroupState();
        mParams?.colorStatus?.updateDisplay?.();
        if (mParams?.placement && state && state.n >= 2) {
            mParams.placement.setMax?.(state.n - 1);
        }
        if (mSimCtx && typeof mSimCtx.setColorSymState === 'function') {
            const diff = mSimCtx.setColorSymState(state);
            if (typeof options.onColorStateChanged === 'function' && state?.active) {
                options.onColorStateChanged(state);
            }
            const loading = !!(mSimCtx.isLoading && mSimCtx.isLoading());
            if (!loading && diff && (diff.activeChanged || diff.layerCountChanged) && typeof options.onColorModeChanged === 'function') {
                options.onColorModeChanged(!!(state?.active), state);
            }
            if (reinitOnLayoutChange && !loading && diff && (diff.activeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                if (typeof options.onColorLayoutChanged === 'function' && (diff.activeChanged || diff.layerCountChanged)) {
                    options.onColorLayoutChanged(state);
                } else if (state?.active) {
                    mSimCtx.applySymmetry?.('layers', { silent: true });
                    mSimCtx.syncPreviewBuffer?.();
                } else {
                    mSimCtx.applySymmetry?.('scalar', { silent: true });
                }
            }
        }
        return state;
    }

    function pickDefaultSubgroupIfEmpty() {
        if (normalizeCosets(mConfig.cosets)) return;
        if (!mGroupTables || typeof mGroupTables.current !== 'function') return;
        try {
            const info = mGroupTables.current();
            const entries = info?.data && Array.isArray(info.data.subgroups) ? info.data.subgroups : [];
            const maxIdx = Math.max(2, mConfig.maxIndex || 12);
            const first = entries.find(e => (e.index | 0) >= 2 && (e.index | 0) <= maxIdx && e.cosets);
            if (first?.cosets) {
                mConfig.cosets = normalizeCosets(first.cosets);
                mChooser?.params?.cosets?.updateDisplay?.();
            }
        } catch (_) { /* ignore */ }
    }

    function uploadGroupData() {
        if (!mGLCtx || !mGroupDataSampler || !mGroup) return;
        mFastFoldPlan = null;
        let fastData = null;
        try {
            const plan = buildFastFoldPlan(mGroup);
            if (plan) {
                mFastFoldPlan = plan;
                fastData = packFastFoldFloatData(plan);
            }
        } catch (_) {
            fastData = null;
        }
        DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup, fastData);
        mGroupDirty = false;
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(chnsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: CHNS_programs, name: 'chnsSymVelocity', label: 'CH-NS Velocity Symmetry', weight: 1, expectedMs: 140 },
            { builder: CHNS_programs, name: 'chnsSymScalar',   label: 'CH-NS Scalar Symmetry',   weight: 1, expectedMs: 120 },
        ];
        if (isColorOn()) {
            list.push(
                { builder: CHNS_programs, name: 'chnsFoldLut',          label: 'CH-NS Fold LUT',             weight: 1, expectedMs: 160 },
                { builder: CHNS_programs, name: 'chnsSymLayers',        label: 'CH-NS Phase Symmetry',       weight: 1, expectedMs: 120 },
                { builder: CHNS_programs, name: 'chnsPreviewComposite', label: 'CH-NS Phase Preview',        weight: 1, expectedMs: 60 },
                { builder: CHNS_programs, name: 'chnsDiagnostics',      label: 'CH-NS Phase Diagnostics',    weight: 1, expectedMs: 60 },
            );
        }
        return list;
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion = sNextGroupVersion++;
        mGroupDirty = true;
        mPermFoldState.invalidate();
        if (mGLCtx && mGroupDataSampler && mGroup) uploadGroupData();
        mChooser?.syncTable?.();
        if (isColorOn() && !mSimCtx?.isLoading?.()) pickDefaultSubgroupIfEmpty();
        syncColorContext(false);
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
        mChooser?.syncTable?.();
        if (isColorOn() && !mSimCtx?.isLoading?.()) {
            pickDefaultSubgroupIfEmpty();
            syncColorContext(false);
        }
    }

    function onPresentationChanged() {
        mChooser?.syncTable?.();
        syncColorContext(false);
    }

    // ── GPU Symmetrization Passes ─────────────────────────────────────────────

    function symVelocityBuffer(velBuf, manualFilter) {
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsSymVelocity');
        if (!prog) return;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;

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
            uSymMix:            mixVal,
            uUseConformalScale: mConfig.conformalScale,
            uManualFilter:      manualFilter,
            uNoFastFold:        false,
        });
        prog.blit(velBuf.write);
        velBuf.swap();
    }

    function symScalarBuffer(scalarBuf, manualFilter) {
        const gl = mGLCtx.gl;
        const prog = CHNS_programs.getProgram(gl, 'chnsSymScalar');
        if (!prog) return;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;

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
            uSymMix:       mixVal,
            uManualFilter: manualFilter,
            uNoFastFold:   false,
        });
        prog.blit(scalarBuf.write);
        scalarBuf.swap();
    }

    function symLayerArray(ctx, target, cs, manualFilter) {
        if (!target || !cs || !cs.active) return;
        const gl = mGLCtx.gl;
        const permUni = mPermFoldState.prepare({
            gl,
            group:          mGroup,
            fastFoldPlan:   mFastFoldPlan,
            generatorPerms: cs.generatorPerms,
            permSize:       cs.n,
            useOrbit:       false,
        });

        const lutIters = (mConfig.symIterations > 0) ? Math.max(48, mConfig.symIterations | 0) : 0;
        const lut = (typeof ctx.ensureFoldLut === 'function')
            ? ctx.ensureFoldLut({
                groupDataSampler: mGroupDataSampler,
                permUni,
                iterations:       lutIters,
                groupKey:         `g${mGroupVersion}`,
                permKey:          `p${cs.n}:${cs.placedCosets || cs.cosets}`,
            })
            : null;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;
        const metricTex = ctx.getMetricTexture ? ctx.getMetricTexture() : null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, target.width, target.height);

        if (lut) {
            const prog = CHNS_programs.getProgram(gl, 'chnsSymLayers');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: target.height / target.width,
            });
            for (let s = 0; s < target.sliceCount; s++) {
                prog.setUniforms({
                    uPhaseLayers:  target.readTex,
                    uFoldGeom:     lut.geomTex,
                    uFoldPerm:     lut.permTex,
                    uSliceIndex:   s,
                    uLayerCount:   target.layerCount,
                    uSymMix:       mixVal,
                    uManualFilter: manualFilter,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                prog.blit(target.writeFBOs[s]);
            }
            target.swap();
        } else {
            const prog = CHNS_programs.getProgram(gl, 'chnsSymLayersDirect');
            if (!prog) return;
            const dummyUint = ctx.getDummyUintTex ? ctx.getDummyUintTex() : null;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: target.height / target.width,
            });
            for (let s = 0; s < target.sliceCount; s++) {
                prog.setUniforms({
                    uPhaseLayers:     target.readTex,
                    uGroupData:       mGroupDataSampler,
                    uPermData:        permUni.uPermData,
                    uPermSize:        permUni.uPermSize,
                    uAnchorPerm:      permUni.uAnchorPerm,
                    uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
                    uFastPermData:    permUni.uFastPermData || dummyUint,
                    uSliceIndex:      s,
                    uLayerCount:      target.layerCount,
                    uIterations:      lutIters,
                    uSymMix:          mixVal,
                    uManualFilter:    manualFilter,
                    uNoFastFold:      false,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                prog.blit(target.writeFBOs[s]);
            }
            target.swap();
        }
    }

    /**
     * Symmetrize fields according to `which`:
     *   'all'      — shared velocity + phase layers (or binary scalar)
     *   'velocity' — velocity only
     *   'pressure' — pressure only
     *   'mu'       — chemical potential halo only (shared by Korteweg & CH step)
     *   'layers'   — phase concentration array only
     *   'scalar'   — primary RG32F (c, mu) buffer
     */
    function process(buffer, _time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const target = which || 'all';
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());

        if (target === 'all' || target === 'velocity') {
            const velBuf = ctx?.getVelocityBuffer?.();
            if (velBuf) symVelocityBuffer(velBuf, manualFilter);
        }
        if (target === 'pressure') {
            const pBuf = ctx?.getPressureBuffer?.();
            if (pBuf) symScalarBuffer(pBuf, manualFilter);
        }
        if (target === 'mu') {
            if (ctx?.isColorSymActive?.()) {
                symLayerArray(ctx, ctx.getMuLayersBuffer?.(), ctx.getColorSymState?.(), manualFilter);
            } else if (buffer) {
                symScalarBuffer(buffer, manualFilter);
            }
            return;
        }
        if (target === 'scalar') {
            if (buffer) symScalarBuffer(buffer, manualFilter);
            return;
        }
        if (target === 'all' || target === 'layers') {
            if (ctx?.isColorSymActive?.()) {
                symLayerArray(ctx, ctx.getLayersBuffer?.(), ctx.getColorSymState?.(), manualFilter);
                if (target === 'all') ctx.syncPreviewBuffer?.();
            } else if (buffer) {
                symScalarBuffer(buffer, manualFilter);
            }
        }
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function onColorModeChanged() {
        if (isColorOn() && !mSimCtx?.isLoading?.()) {
            mChooser?.syncTable?.();
            pickDefaultSubgroupIfEmpty();
        }
        syncColorContext(true);
        notifyChange();
    }

    function onColorLayoutParam() {
        syncColorContext(true);
        notifyChange();
    }

    function makeParams() {
        const oc = notifyChange;
        mChooser = makeSubgroupChooser({
            config:            mConfig,
            getGroupTables:    () => mGroupTables,
            isActive:          isColorOn,
            onCosetsChanged:   (differs) => { if (differs) onColorLayoutParam(); },
            onMaxIndexChanged: oc,
            onChange:          oc,
            maxMaxIndex:       MAX_COLORS_COUNT,
            names: { maxIndex: 'max index', index: 'index', subgroup: 'subgroup', cosets: 'cosets' },
        });
        const ch = mChooser.params;

        return {
            id:             ParamString({ obj: mIdRef,     key: 'id',             name: 'id',              tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:        ParamBool({   obj: mConfig,    key: 'enabled',        name: 'enabled',         tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations:  ParamInt({    obj: mConfig,    key: 'symIterations',  min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:         ParamFloat({  obj: mConfig,    key: 'symMix',         min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),
            conformalScale: ParamBool({   obj: mConfig,    key: 'conformalScale', name: 'conformal scale', tooltip: 'Divide velocity by Jacobian scale', onChange: oc }),

            colorMode:      ParamChoice({ obj: mConfig,    key: 'colorMode',      choice: CHNS_COLOR_MODES, name: 'color sym', tooltip: 'off (binary RG32F + shared G-vel) or subgroup (N phases packed 4/slice + shared G-vel)', onChange: onColorModeChanged }),
            maxIndex:       ch.maxIndex,
            index:          ch.index,
            subgroup:       ch.subgroup,
            cosets:         ch.cosets,
            placement:      ParamInt({    obj: mConfig,    key: 'placement',      min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F', onChange: onColorLayoutParam }),
            colorStatus:    ParamString({ obj: mStatusRef, key: 'status',         name: 'status', tooltip: 'Active phase & velocity symmetry status', readOnly: true, serializable: false }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const colorFolder = ParamUiFolder({ name: 'color symmetry', open: isColorOn() });
        const advFolder   = ParamUiFolder({ name: 'advanced',       open: false });
        return {
            symIterations:  p.symIterations,
            symMix:         p.symMix,
            _colorFolder:   colorFolder,
            colorMode:      colorFolder.contain(p.colorMode),
            colorStatus:    colorFolder.contain(p.colorStatus),
            index:          colorFolder.contain(p.index),
            subgroup:       colorFolder.contain(p.subgroup),
            cosets:         colorFolder.contain(p.cosets),
            placement:      colorFolder.contain(p.placement),
            maxIndex:       colorFolder.contain(p.maxIndex),
            _advFolder:     advFolder,
            conformalScale: advFolder.contain(p.conformalScale),
        };
    }

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'CH-NS symmetrization',
        getClassName:  () => MYNAME,
        getParams,
        getPanelParams,
        setGroup,
        setGroupTables,
        onPresentationChanged,
        syncColorContext,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };
}

export { CHNSSymmetrizationWorker };
