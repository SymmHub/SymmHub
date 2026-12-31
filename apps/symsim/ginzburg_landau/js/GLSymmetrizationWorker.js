/**
 * GLSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry on the Ginzburg-Landau
 * simulation — supporting BOTH:
 *   - Plain scalar mode (`colorMode === 'off'`): single RG32F complex field
 *     with zero interior resampling blur (using Fold LUT when available, or
 *     direct folding fallback).
 *   - Subgroup color-symmetry mode (`colorMode === 'subgroup'`): N separated
 *     complex wavefields packed 2-per-slice in GinzburgLandauContext's
 *     TEXTURE_2D_ARRAY (cosets, 2 <= N <= 24), folded via the cached Fold LUT
 *     (`glSymLayers`) for blazing-fast every-substep exact symmetrization, and
 *     rendered on the infinite orbifold plane via ComplexColorLayers
 *     (`wave crest` / `wave bands` / `amplitude` / `phase-shaded` + `light` / `mix` / `print`).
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
    GL_programs,
    gsFragments,
    isCyclicShiftGroup,
    resolveCyclicCharacter,
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'GLSymmetrizationWorker';
let sNextGroupVersion = 1;

export const GL_COLOR_MODES = ['off', 'subgroup', 'phase-twist'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function GLSymmetrizationWorker(options = {}) {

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
    const mIdRef          = { id: options.id ?? 'GL symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symIterations: options.symIterations ?? 8,
        symMix:        options.symMix        ?? 1.0,

        // Subgroup color symmetry algebra (visual styling lives in VisualizationField)
        colorMode:     options.colorMode     ?? 'off',
        maxIndex:      options.maxIndex      ?? 12,
        cosets:        options.cosets        ?? '',
        placement:     options.placement     ?? 0,
    };

    function notifyChange() {
        if (mOnChange) mOnChange();
    }

    function isMultiLayerOn() {
        return mConfig.colorMode === 'subgroup';
    }

    function isPhaseTwistOn() {
        return mConfig.colorMode === 'phase-twist';
    }

    function isColorOn() {
        return isMultiLayerOn() || isPhaseTwistOn();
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

        if (isPhaseTwistOn()) {
            const rawSidePerms = mGroup ? sidePermutations(mGroup, rawGenPerms, false) : rawGenPerms;
            const charInfo = resolveCyclicCharacter(rawSidePerms, n);
            if (!charInfo) {
                mStatusRef.status = `needs cyclic Z_N quotient (${n}-color is non-cyclic)`;
                return null;
            }
            const canonGenPerms = charInfo.canonicalize(rawGenPerms);
            const canonSidePerms = mGroup ? sidePermutations(mGroup, canonGenPerms, false) : charInfo.canonicalize(rawSidePerms);
            const canonicalCosets = formatPermWords(canonGenPerms);

            mStatusRef.status = `Z_${n} twist (1-field \u00B7 ${n} colors)`;

            return {
                active:          true,
                mode:            'phase-twist',
                n,
                sliceCount:      1,
                cosets:          norm,
                placedCosets:    canonicalCosets,
                canonicalCosets,
                generatorPerms:  canonGenPerms,
                sidePerms:       canonSidePerms,
                isCyclic:        true,
                placement:       0,
            };
        }

        const placement = ((mConfig.placement | 0) % n + n) % n;
        const genPerms = conjugatePermsByPlacement(rawGenPerms, n, placement);
        const placedCosets = (placement > 0) ? formatPermWords(genPerms) : norm;
        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
        const cyclic = isCyclicShiftGroup(sidePerms, n);

        const tags = ['cosets'];
        if (cyclic) tags.push('cyclic');
        if (placement > 0) tags.push(`p${placement}`);
        mStatusRef.status = `${n} colors (${tags.join(' \u00B7 ')})`;

        return {
            active:         true,
            mode:           'subgroup',
            n,
            sliceCount:     Math.ceil(n / 2),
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
        if (mParams?.colorStatus?.updateDisplay) mParams.colorStatus.updateDisplay();
        if (mParams?.placement && state && state.n >= 2) {
            if (typeof mParams.placement.setMax === 'function') mParams.placement.setMax(state.n - 1);
        }
        if (mSimCtx && typeof mSimCtx.setColorSymState === 'function') {
            const diff = mSimCtx.setColorSymState(state);
            if (typeof options.onColorStateChanged === 'function' && state && state.active) {
                options.onColorStateChanged(state);
            }
            const loading = !!(mSimCtx.isLoading && mSimCtx.isLoading());
            if (!loading && diff && (diff.activeChanged || diff.modeChanged || diff.layerCountChanged) && typeof options.onColorModeChanged === 'function') {
                options.onColorModeChanged(!!(state && state.active), state);
            }
            if (reinitOnLayoutChange && !loading && diff && (diff.activeChanged || diff.modeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                if (typeof options.onColorLayoutChanged === 'function' && (diff.multiActiveChanged || diff.layerCountChanged)) {
                    options.onColorLayoutChanged(state);
                } else if (state && state.active && state.mode !== 'phase-twist') {
                    // Preserve existing wavefields (new layers start empty) and re-fold under the new subgroup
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
            const entries = info && info.data && Array.isArray(info.data.subgroups)
                ? info.data.subgroups : [];
            const maxIdx = Math.max(2, mConfig.maxIndex || 12);
            const first = entries.find(e => (e.index | 0) >= 2 && (e.index | 0) <= maxIdx && e.cosets);
            if (first && first.cosets) {
                mConfig.cosets = normalizeCosets(first.cosets);
                if (mChooser && mChooser.params?.cosets?.updateDisplay) {
                    mChooser.params.cosets.updateDisplay();
                }
            }
        } catch (_) { /* ignore */ }
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(gsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: GL_programs, name: 'glFoldLut',   label: 'GL Fold LUT',        weight: 1, expectedMs: 180 },
            { builder: GL_programs, name: 'glSymScalar', label: 'GL Symmetrization',  weight: 1, expectedMs: 140 },
        ];
        if (isMultiLayerOn()) {
            list.push(
                { builder: GL_programs, name: 'glSymLayers',        label: 'GL Color Symmetrization', weight: 1, expectedMs: 120 },
                { builder: GL_programs, name: 'glPreviewComposite', label: 'GL Color Preview',        weight: 1, expectedMs: 60 },
                { builder: GL_programs, name: 'glDiagnostics',      label: 'GL Color Diagnostics',    weight: 1, expectedMs: 60 },
            );
        }
        return list;
    }

    // ── Group & Subgroup tables ───────────────────────────────────────────────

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
        if (mGLCtx && mGroupDataSampler && mGroup) {
            uploadGroupData();
        }
        if (mChooser && typeof mChooser.syncTable === 'function') {
            mChooser.syncTable();
        }
        if (isColorOn()) {
            pickDefaultSubgroupIfEmpty();
        }
        syncColorContext(false);
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
        if (mChooser && typeof mChooser.syncTable === 'function') {
            mChooser.syncTable();
        }
        if (isColorOn()) {
            pickDefaultSubgroupIfEmpty();
            syncColorContext(false);
        }
    }

    function onPresentationChanged() {
        if (mChooser && typeof mChooser.syncTable === 'function') {
            mChooser.syncTable();
        }
        syncColorContext(false);
    }

    // ── GPU Symmetrization Passes ─────────────────────────────────────────────

    function symScalarBuffer(buffer, ctx, manualFilter, substepHalo = 0) {
        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glSymScalar');
        if (!prog) return;

        const twistState = (ctx && typeof ctx.isPhaseTwistActive === 'function' && ctx.isPhaseTwistActive())
            ? ctx.getColorSymState()
            : null;
        let lut = null;
        if (ctx && typeof ctx.ensureFoldLut === 'function') {
            const permUni = mPermFoldState.prepare({
                gl,
                group:          mGroup,
                fastFoldPlan:   mFastFoldPlan,
                generatorPerms: twistState ? twistState.generatorPerms : [],
                permSize:       twistState ? twistState.n : 0,
                useOrbit:       false,
            });
            const lutIters = (mConfig.symIterations > 0) ? Math.max(48, mConfig.symIterations | 0) : 0;
            lut = ctx.ensureFoldLut({
                groupDataSampler: mGroupDataSampler,
                permUni,
                iterations:       lutIters,
                groupKey:         `g${mGroupVersion}`,
                permKey:          twistState
                    ? `twist${twistState.n}:${twistState.canonicalCosets || twistState.cosets}`
                    : 'scalar',
            });
        }

        const dummyUint = (ctx && typeof ctx.getDummyUintTex === 'function') ? ctx.getDummyUintTex() : null;
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, buffer.width, buffer.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: buffer.height / buffer.width,
        });
        prog.setUniforms({
            uSource:       buffer.read,
            uGroupData:    mGroupDataSampler,
            uFoldGeom:     lut ? lut.geomTex : buffer.read,
            ...(lut || dummyUint ? { uFoldPerm: lut ? lut.permTex : dummyUint } : {}),
            uUseFoldLut:   !!lut,
            uPhaseTwist:   !!(lut && twistState),
            uTwistOrder:   twistState ? twistState.n : 0,
            uIterations:   mConfig.symIterations,
            uSymMix:       Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0,
            uSubstepHalo:  substepHalo | 0,
            uManualFilter: manualFilter,
        });
        prog.blit(buffer.write);
        buffer.swap();
    }

    function symColorLayers(ctx, manualFilter, substepHalo = 0) {
        const layers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!layers || !cs || !cs.active) return;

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

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, layers.width, layers.height);

        if (lut) {
            const prog = GL_programs.getProgram(gl, 'glSymLayers');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: layers.height / layers.width,
            });
            // Re-bind TEXTURE_2D samplers inside the slice loop because Program.blit()
            // ends with gl.bindTexture(gl.TEXTURE_2D, null) on the last active unit.
            for (let s = 0; s < layers.sliceCount; s++) {
                prog.setUniforms({
                    uGLLayers:     layers.readTex,
                    uFoldGeom:     lut.geomTex,
                    uFoldPerm:     lut.permTex,
                    uSliceIndex:   s,
                    uLayerCount:   layers.layerCount,
                    uSymMix:       Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0,
                    uSubstepHalo:  substepHalo | 0,
                    uManualFilter: manualFilter,
                });
                prog.blit(layers.writeFBOs[s]);
            }
            layers.swap();
        } else {
            // Direct fallback when MRT Fold LUT is unsupported
            const prog = GL_programs.getProgram(gl, 'glSymLayersDirect');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: layers.height / layers.width,
            });
            for (let s = 0; s < layers.sliceCount; s++) {
                prog.setUniforms({
                    uGLLayers:        layers.readTex,
                    uGroupData:       mGroupDataSampler,
                    uPermData:        permUni.uPermData,
                    uPermSize:        permUni.uPermSize,
                    uAnchorPerm:      permUni.uAnchorPerm,
                    uFastPermEnabled: permUni.uFastPermEnabled && !!permUni.uFastPermData,
                    uFastPermData:    permUni.uFastPermData || (ctx.getDummyUintTex ? ctx.getDummyUintTex() : null),
                    uSliceIndex:      s,
                    uLayerCount:      layers.layerCount,
                    uIterations:      lutIters,
                    uSymMix:          Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0,
                    uManualFilter:    manualFilter,
                    uNoFastFold:      false,
                });
                prog.blit(layers.writeFBOs[s]);
            }
            layers.swap();
        }
    }

    function process(buffer, time, simCtx, which = 'all', opt = {}) {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());
        const substepHalo = (which === 'substep' && Number.isFinite(Number(opt?.haloRadius)) && Number(opt.haloRadius) > 0)
            ? (Number(opt.haloRadius) | 0)
            : 0;

        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            symColorLayers(ctx, manualFilter, substepHalo);
            if (which !== 'substep') {
                ctx.syncPreviewBuffer?.();
            }
        } else if (buffer) {
            symScalarBuffer(buffer, ctx, manualFilter, substepHalo);
        }
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function onColorModeChanged() {
        if (isColorOn()) {
            if (mChooser && typeof mChooser.syncTable === 'function') mChooser.syncTable();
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
            onCosetsChanged:   (differs) => {
                if (!differs) return;
                onColorLayoutParam();
            },
            onMaxIndexChanged: oc,
            onChange:          oc,
            maxMaxIndex:       MAX_COLORS_COUNT,
            names: { maxIndex: 'max index', index: 'index', subgroup: 'subgroup', cosets: 'cosets' },
        });
        const ch = mChooser.params;

        return {
            id:            ParamString({ obj: mIdRef,  key: 'id',            name: 'id',         tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled',    tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig, key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:        ParamFloat({  obj: mConfig, key: 'symMix',        name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),

            // Subgroup color symmetry algebra (visual styling lives in VisualizationField)
            colorMode:     ParamChoice({ obj: mConfig, key: 'colorMode',   choice: GL_COLOR_MODES,     name: 'color sym',   tooltip: 'off, coupled multi-component S_N layers (subgroup), or 1-field Z_N phase-twist + resonant forcing', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            placement:     ParamInt({    obj: mConfig, key: 'placement',   min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F (matches SymChaos: p\' = τ p τ)', onChange: onColorLayoutParam }),
            colorStatus:   ParamString({ obj: mStatusRef, key: 'status',   name: 'status',      tooltip: 'Active color symmetry status', readOnly: true, serializable: false }),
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

    // ── Public API ────────────────────────────────────────────────────────────

    return {
        init,
        getRequiredPrograms,
        getId:         () => mIdRef.id,
        setId:         (id) => { mIdRef.id = id; },
        setOnIdChange: (fn) => { mOnIdChange = fn; },
        setOnChange:   (fn) => { mOnChange = fn; },
        getName:       () => mIdRef.id || 'GL symmetrization',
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

} // GLSymmetrizationWorker

export { GLSymmetrizationWorker };
