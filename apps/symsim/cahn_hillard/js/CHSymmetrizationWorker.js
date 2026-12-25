/**
 * CHSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry for Multi-Phase &
 * Non-Reciprocal Cahn-Hilliard:
 *   - Plain binary mode (`colorMode === 'off'`): folds the primary RG32F
 *     buffer holding (c, mu) via `symSampler` (zero TEXTURE_2D_ARRAY VRAM).
 *   - Subgroup color-symmetry mode (`colorMode === 'subgroup'`): folds N
 *     phase concentrations c_0..c_{N-1} AND the intermediate chemical
 *     potential mu_0..mu_{N-1} (when called with `which === 'mu'`) via the
 *     cached MRT Fold LUT (`chSymLayers`, with direct-fold fallback
 *     `chSymLayersDirect` when MRT is unavailable).
 *     Visual styling (inks, valueGain, paperColor, colorMask, palette) lives
 *     on VisualizationField, matching Lotka-Volterra and Gray-Scott.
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
    CH_programs,
    chFragments,
    isCyclicShiftGroup,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'CHSymmetrizationWorker';
let sNextGroupVersion = 1;

export const CH_COLOR_MODES = ['off', 'subgroup'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function CHSymmetrizationWorker(options = {}) {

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
    const mIdRef          = { id: options.id ?? 'CH symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symIterations: options.symIterations ?? 16,
        symMix:        options.symMix        ?? 1.0,

        // Color symmetry algebra (defaults to subgroup NRCH on 632 idx-3)
        colorMode:     options.colorMode     ?? 'subgroup',
        maxIndex:      options.maxIndex      ?? 12,
        cosets:        options.cosets        ?? 'abc bca cab',
        placement:     options.placement     ?? 0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function isColorOn() {
        return mConfig.colorMode === 'subgroup';
    }

    function resolveSubgroupState() {
        if (!isColorOn()) {
            mStatusRef.status = 'off';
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

        const tags = ['cosets'];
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
            if (typeof options.onColorStateChanged === 'function' && state && state.active) {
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
            if (first && first.cosets) {
                mConfig.cosets = normalizeCosets(first.cosets);
                mChooser?.params?.cosets?.updateDisplay?.();
            }
        } catch (_) { /* ignore */ }
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(chFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: CH_programs, name: 'symSampler', label: 'CH Binary Symmetrization', weight: 1, expectedMs: 100 },
        ];
        if (isColorOn()) {
            list.push(
                { builder: CH_programs, name: 'chFoldLut',          label: 'CH Fold LUT',              weight: 1, expectedMs: 160 },
                { builder: CH_programs, name: 'chSymLayers',        label: 'CH Color Symmetrization',  weight: 1, expectedMs: 120 },
                { builder: CH_programs, name: 'chPreviewComposite', label: 'CH Color Preview',         weight: 1, expectedMs: 60 },
                { builder: CH_programs, name: 'chDiagnostics',      label: 'CH Color Diagnostics',     weight: 1, expectedMs: 60 },
            );
        }
        return list;
    }

    // ── Group & Subgroup Tables ──────────────────────────────────────────────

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

    function symScalarBuffer(buffer) {
        const gl = mGLCtx.gl;
        const prog = CH_programs.getProgram(gl, 'symSampler');
        if (!prog) return;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: buffer.height / buffer.width,
        });
        prog.setUniforms({
            uSource:     buffer.read,
            uGroupData:  mGroupDataSampler,
            uIterations: mConfig.symIterations,
            uSymMix:     mixVal,
        });
        prog.blit(buffer.write);
        buffer.swap();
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
            const prog = CH_programs.getProgram(gl, 'chSymLayers');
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
            const prog = CH_programs.getProgram(gl, 'chSymLayersDirect');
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

    function process(buffer, _time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());

        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
            if (which === 'mu') {
                const muBuf = ctx.getMuLayersBuffer ? ctx.getMuLayersBuffer() : null;
                symLayerArray(ctx, muBuf, cs, manualFilter);
                return;
            }
            const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
            symLayerArray(ctx, layers, cs, manualFilter);
            if (which !== 'substep' && which !== 'layers') ctx.syncPreviewBuffer?.();
        } else if (buffer) {
            symScalarBuffer(buffer);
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
            id:            ParamString({ obj: mIdRef,     key: 'id',            name: 'id',         tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig,    key: 'enabled',       name: 'enabled',    tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig,    key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:        ParamFloat({  obj: mConfig,    key: 'symMix',        min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),

            colorMode:     ParamChoice({ obj: mConfig,    key: 'colorMode',     choice: CH_COLOR_MODES, name: 'color sym', tooltip: 'off (binary RG32F Cahn-Hilliard) or subgroup (N phases packed 4/slice)', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            placement:     ParamInt({    obj: mConfig,    key: 'placement',     min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F', onChange: onColorLayoutParam }),
            colorStatus:   ParamString({ obj: mStatusRef, key: 'status',        name: 'status', tooltip: 'Active phase symmetry status', readOnly: true, serializable: false }),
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
        getName:       () => mIdRef.id || 'CH symmetrization',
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

export { CHSymmetrizationWorker };
