/**
 * VdPSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry for diffusively coupled
 * Van der Pol & Duffing oscillators across all 3 modes:
 *   - `'off'`       : folds primary RG32F buffer (u, v) via `symSampler`
 *                     (zero TEXTURE_2D_ARRAY VRAM).
 *   - `'subgroup'`  : folds N oscillator pairs (u_k, v_k) packed 2 pairs per
 *                     RGBA slice (`sliceCount = ceil(N / 2)`, 2 <= N <= 24)
 *                     and RK2 midpoint scratch (`which === 'aux'`) via MRT
 *                     Fold LUT (`vdpSymLayers`, fallback `vdpSymLayersDirect`).
 *   - `'signed-z2'` : folds compact 1-buffer RGBA (u, v, uMid, vMid) with sign
 *                     inversion across index-2 walls (`vdpSymSignedZ2`,
 *                     fallback `vdpSymSignedZ2Direct`).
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
    VDP_programs,
    vdpFragments,
    isIndex2Group,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'VdPSymmetrizationWorker';
let sNextGroupVersion = 1;

export const VDP_COLOR_MODES = ['off', 'subgroup', 'signed-z2'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function VdPSymmetrizationWorker(options = {}) {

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
    const mIdRef          = { id: options.id ?? 'Oscillator sym' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };
    let mPickingDefault   = false;

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symIterations: options.symIterations ?? 16,
        symMix:        options.symMix        ?? 1.0,

        // Default: Wallpaper 632 index-3 S_3 multi-color oscillator
        colorMode:     options.colorMode     ?? 'subgroup',
        maxIndex:      options.maxIndex      ?? 12,
        cosets:        options.cosets        ?? 'abc bca cab',
        placement:     options.placement     ?? 0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function isColorOn() {
        return mConfig.colorMode === 'subgroup' || mConfig.colorMode === 'signed-z2';
    }

    function isSignedZ2Mode() {
        return mConfig.colorMode === 'signed-z2';
    }

    function resolveSubgroupState() {
        if (!isColorOn()) {
            mStatusRef.status = 'off';
            return null;
        }
        const norm = normalizeCosets(mConfig.cosets);
        if (!norm) {
            mStatusRef.status = isSignedZ2Mode() ? 'select an index-2 subgroup' : 'select a subgroup';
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

        if (isSignedZ2Mode()) {
            if (n !== 2) {
                mStatusRef.status = `signed Z_2 requires index 2 (got ${n})`;
                return null;
            }
            const placement = ((mConfig.placement | 0) % 2 + 2) % 2;
            const genPerms = conjugatePermsByPlacement(rawGenPerms, 2, placement);
            const placedCosets = (placement > 0) ? formatPermWords(genPerms) : norm;
            const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
            if (!isIndex2Group(sidePerms, 2)) {
                mStatusRef.status = 'invalid index-2 quotient';
                return null;
            }
            mStatusRef.status = 'signed Z_2 (1-buffer, \u03B3=0)';
            return {
                active:         true,
                mode:           'signed-z2',
                n:              2,
                sliceCount:     1,
                cosets:         norm,
                placedCosets,
                generatorPerms: genPerms,
                sidePerms,
                placement,
            };
        }

        const placement = ((mConfig.placement | 0) % n + n) % n;
        const genPerms = conjugatePermsByPlacement(rawGenPerms, n, placement);
        const placedCosets = (placement > 0) ? formatPermWords(genPerms) : norm;
        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
        const sliceCount = Math.ceil(n / 2);
        mStatusRef.status = `${n} pairs (${sliceCount} sl \u00B7 S_${n}${placement > 0 ? ` \u00B7 p${placement}` : ''})`;

        return {
            active:         true,
            mode:           'subgroup',
            n,
            sliceCount,
            cosets:         norm,
            placedCosets,
            generatorPerms: genPerms,
            sidePerms,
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
            if (typeof options.onColorStateChanged === 'function') {
                options.onColorStateChanged(state);
            }
            const loading = !!(mSimCtx.isLoading && mSimCtx.isLoading());
            if (!loading && diff && (diff.activeChanged || diff.layerCountChanged) && typeof options.onColorModeChanged === 'function') {
                options.onColorModeChanged(!!(state && state.active), state);
            }
            if (reinitOnLayoutChange && !loading && diff && (diff.activeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                if (typeof options.onColorLayoutChanged === 'function' && (diff.activeChanged || diff.layerCountChanged)) {
                    options.onColorLayoutChanged(state);
                } else if (state && state.active) {
                    mSimCtx.applySymmetry?.(state.mode === 'signed-z2' ? 'signed' : 'layers', { silent: true });
                    mSimCtx.syncPreviewBuffer?.();
                } else {
                    mSimCtx.applySymmetry?.('scalar', { silent: true });
                }
            }
        }
        return state;
    }

    function pickDefaultSubgroupIfNeeded() {
        const curNorm = normalizeCosets(mConfig.cosets);
        const needIdx2 = isSignedZ2Mode();
        if (curNorm) {
            if (!needIdx2) return;
            const raw = cosetsToFoldPerms(curNorm, false);
            const curN = (raw.length > 0 && Array.isArray(raw[0])) ? raw[0].length : 0;
            if (curN === 2) return;
        }
        if (!mGroupTables || typeof mGroupTables.current !== 'function') return;
        try {
            const info = mGroupTables.current();
            const entries = info?.data && Array.isArray(info.data.subgroups) ? info.data.subgroups : [];
            const maxIdx = Math.max(2, mConfig.maxIndex || 12);
            const first = entries.find(e => {
                const idx = e.index | 0;
                return e.cosets && (needIdx2 ? idx === 2 : (idx >= 2 && idx <= maxIdx));
            });
            if (first && first.cosets) {
                const normFirst = normalizeCosets(first.cosets);
                if (mChooser && typeof mChooser.setCosets === 'function') {
                    mPickingDefault = true;
                    try {
                        mChooser.setCosets(normFirst);
                    } finally {
                        mPickingDefault = false;
                    }
                } else {
                    mConfig.cosets = normFirst;
                    mChooser?.params?.cosets?.updateDisplay?.();
                }
            }
        } catch (_) { /* ignore */ }
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(vdpFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: VDP_programs, name: 'symSampler', label: 'Oscillator Scalar Sym', weight: 1, expectedMs: 90 },
        ];
        if (isSignedZ2Mode()) {
            list.push(
                { builder: VDP_programs, name: 'vdpFoldLut',         label: 'Oscillator Fold LUT',     weight: 1, expectedMs: 140 },
                { builder: VDP_programs, name: 'vdpSymSignedZ2',     label: 'Oscillator Signed Z_2 Sym', weight: 1, expectedMs: 100 },
                { builder: VDP_programs, name: 'vdpPreviewSignedZ2', label: 'Oscillator Z_2 Preview',  weight: 1, expectedMs: 50 },
            );
        } else if (mConfig.colorMode === 'subgroup') {
            list.push(
                { builder: VDP_programs, name: 'vdpFoldLut',          label: 'Oscillator Fold LUT',     weight: 1, expectedMs: 140 },
                { builder: VDP_programs, name: 'vdpSymLayers',        label: 'Oscillator Color Sym',    weight: 1, expectedMs: 110 },
                { builder: VDP_programs, name: 'vdpPreviewComposite', label: 'Oscillator Preview',      weight: 1, expectedMs: 50 },
                { builder: VDP_programs, name: 'vdpDiagnostics',      label: 'Oscillator Diagnostics',  weight: 1, expectedMs: 50 },
            );
        }
        return list;
    }

    function uploadGroupData() {
        if (!mGLCtx || !mGroupDataSampler || !mGroup) return;
        mFastFoldPlan = buildFastFoldPlan(mGroup);
        const fastData = packFastFoldFloatData(mFastFoldPlan);
        DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup, fastData);
        mGroupDirty = false;
    }

    function setGroup(group) {
        mGroup = group;
        mGroupVersion = sNextGroupVersion++;
        mGroupDirty = true;
        mPermFoldState.invalidate();
        if (mGLCtx && mGroupDataSampler && mGroup) uploadGroupData();
        mChooser?.syncTable?.();
        if (isColorOn() && !mSimCtx?.isLoading?.()) pickDefaultSubgroupIfNeeded();
        syncColorContext(false);
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
        mChooser?.syncTable?.();
        if (isColorOn() && !mSimCtx?.isLoading?.()) {
            pickDefaultSubgroupIfNeeded();
            syncColorContext(false);
        }
    }

    function onPresentationChanged() {
        mChooser?.syncTable?.();
        syncColorContext(false);
    }

    // ── GPU Symmetrization Passes ─────────────────────────────────────────────

    function symScalarBuffer(buffer) {
        const gl = mGLCtx.gl;
        const prog = VDP_programs.getProgram(gl, 'symSampler');
        if (!prog) return;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect:    buffer.height / buffer.width,
            uSource:     buffer.read,
            uGroupData:  mGroupDataSampler,
            uIterations: mConfig.symIterations,
            uSymMix:     mixVal,
        });
        prog.blit(buffer.write);
        buffer.swap();
    }

    function symSignedBuffer(ctx, sb, cs, manualFilter, foldMid) {
        if (!sb || !cs || !cs.active) return;
        const gl = mGLCtx.gl;
        const permUni = mPermFoldState.prepare({
            gl,
            group:          mGroup,
            fastFoldPlan:   mFastFoldPlan,
            generatorPerms: cs.generatorPerms,
            permSize:       2,
            useOrbit:       false,
        });
        const lutIters = (mConfig.symIterations > 0) ? Math.max(48, mConfig.symIterations | 0) : 0;
        const lut = ctx.ensureFoldLut?.({
            groupDataSampler: mGroupDataSampler,
            permUni,
            iterations:       lutIters,
            groupKey:         `g${mGroupVersion}`,
            permKey:          `z2:${cs.placedCosets || cs.cosets}`,
        });
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;
        const metricTex = ctx.getMetricTexture?.();

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, sb.width, sb.height);

        const passes = lut ? 2 : 1;
        if (lut) {
            const prog = VDP_programs.getProgram(gl, 'vdpSymSignedZ2');
            if (!prog) return;
            prog.bind();
            for (let pass = 0; pass < passes; pass++) {
                prog.setUniforms({
                    ...WORLD_QUAD_UNI,
                    u_aspect:      sb.height / sb.width,
                    uSignedBuffer: sb.read,
                    uFoldGeom:     lut.geomTex,
                    uFoldPerm:     lut.permTex,
                    uSymMix:       mixVal,
                    uFoldMid:      !!foldMid,
                    uManualFilter: manualFilter,
                    ...(metricTex ? { uMetricTex: metricTex } : {}),
                });
                prog.blit(sb.write);
                sb.swap();
            }
        } else {
            const prog = VDP_programs.getProgram(gl, 'vdpSymSignedZ2Direct');
            if (!prog) return;
            const dummyUint = ctx.getDummyUintTex?.();
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:         sb.height / sb.width,
                uSignedBuffer:    sb.read,
                uGroupData:       mGroupDataSampler,
                uPermData:        permUni.uPermData,
                uPermSize:        permUni.uPermSize,
                uAnchorPerm:      permUni.uAnchorPerm,
                uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
                uFastPermData:    permUni.uFastPermData || dummyUint,
                uIterations:      lutIters,
                uSymMix:          mixVal,
                uFoldMid:         !!foldMid,
                uManualFilter:    manualFilter,
                uNoFastFold:      false,
                ...(metricTex ? { uMetricTex: metricTex } : {}),
            });
            prog.blit(sb.write);
            sb.swap();
        }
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
        const lut = ctx.ensureFoldLut?.({
            groupDataSampler: mGroupDataSampler,
            permUni,
            iterations:       lutIters,
            groupKey:         `g${mGroupVersion}`,
            permKey:          `p${cs.n}:${cs.placedCosets || cs.cosets}`,
        });
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;
        const metricTex = ctx.getMetricTexture?.();

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, target.width, target.height);

        if (lut) {
            const prog = VDP_programs.getProgram(gl, 'vdpSymLayers');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({ ...WORLD_QUAD_UNI, u_aspect: target.height / target.width });
            for (let pass = 0; pass < 2; pass++) {
                for (let s = 0; s < target.sliceCount; s++) {
                    prog.setUniforms({
                        uOscLayers:    target.readTex,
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
            }
        } else {
            const prog = VDP_programs.getProgram(gl, 'vdpSymLayersDirect');
            if (!prog) return;
            const dummyUint = ctx.getDummyUintTex?.();
            prog.bind();
            prog.setUniforms({ ...WORLD_QUAD_UNI, u_aspect: target.height / target.width });
            for (let s = 0; s < target.sliceCount; s++) {
                prog.setUniforms({
                    uOscLayers:       target.readTex,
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

    function process(buffer, _time, simCtx, which = 'all') {
        if (!mConfig.enabled || !mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const manualFilter = !!(ctx?.usesManualFilter?.());

        if (ctx?.isSignedZ2Active?.()) {
            const cs = ctx.getColorSymState?.();
            const sb = ctx.getSignedBuffer?.();
            symSignedBuffer(ctx, sb, cs, manualFilter, which === 'signed_mid');
            if (which !== 'signed' && which !== 'signed_mid' && which !== 'substep') {
                ctx.syncPreviewBuffer?.();
            }
        } else if (ctx?.isColorSymActive?.()) {
            const cs = ctx.getColorSymState?.();
            if (which === 'aux') {
                const aux = ctx.getAuxLayersBuffer?.();
                symLayerArray(ctx, aux, cs, manualFilter);
                return;
            }
            const layers = ctx.getLayersBuffer?.();
            symLayerArray(ctx, layers, cs, manualFilter);
            if (which !== 'substep' && which !== 'layers') {
                ctx.syncPreviewBuffer?.();
            }
        } else if (buffer) {
            symScalarBuffer(buffer);
        }
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function onColorModeChanged() {
        if (isColorOn() && !mSimCtx?.isLoading?.()) {
            mChooser?.syncTable?.();
            pickDefaultSubgroupIfNeeded();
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
            onCosetsChanged:   (differs) => {
                if (mPickingDefault) return;
                const state = mSimCtx?.getColorSymState?.();
                const activeCosets = state?.cosets || '';
                if (differs || normalizeCosets(mConfig.cosets) !== activeCosets) {
                    onColorLayoutParam();
                }
            },
            onMaxIndexChanged: oc,
            onChange:          oc,
            maxMaxIndex:       MAX_COLORS_COUNT,
            names: { maxIndex: 'max index', index: 'index', subgroup: 'subgroup', cosets: 'cosets' },
        });
        const ch = mChooser.params;

        return {
            id:            ParamString({ obj: mIdRef,     key: 'id',            name: 'id',         tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig,    key: 'enabled',       name: 'enabled',    tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig,    key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:        ParamFloat({  obj: mConfig,    key: 'symMix',        min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),

            colorMode:     ParamChoice({ obj: mConfig,    key: 'colorMode',     choice: VDP_COLOR_MODES, name: 'color sym', tooltip: 'off (RG32F), subgroup (N pairs, 2/slice), or signed-z2 (1-buffer odd parity, gamma=0)', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            placement:     ParamInt({    obj: mConfig,    key: 'placement',     min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F', onChange: onColorLayoutParam }),
            colorStatus:   ParamString({ obj: mStatusRef, key: 'status',        name: 'status', tooltip: 'Active color symmetry status', readOnly: true, serializable: false }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const colorFolder = ParamUiFolder({ name: 'color symmetry', open: isColorOn() });
        return {
            symIterations: p.symIterations,
            symMix:        p.symMix,
            _colorFolder:  colorFolder,
            colorMode:     colorFolder.contain(p.colorMode),
            colorStatus:   colorFolder.contain(p.colorStatus),
            index:         colorFolder.contain(p.index),
            subgroup:      colorFolder.contain(p.subgroup),
            cosets:        colorFolder.contain(p.cosets),
            placement:     colorFolder.contain(p.placement),
            maxIndex:      colorFolder.contain(p.maxIndex),
        };
    }

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'Oscillator sym',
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

export { VdPSymmetrizationWorker };
