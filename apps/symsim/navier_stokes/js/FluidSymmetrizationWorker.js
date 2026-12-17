/**
 * FluidSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry on the Navier-Stokes
 * velocity, pressure, and dye buffers — supporting BOTH:
 *   - Plain mode (`colorMode === 'off'`): single RGBA dye buffer via `nsSymScalar`
 *   - Subgroup color-symmetry mode (`colorMode === 'subgroup'`): N separated dye
 *     concentration layers packed 4-per-slice in `FluidContext`'s TEXTURE_2D_ARRAY,
 *     folded via `nsSymDyeLayers` (`iToFundamentalDomainSamplerPerm24` + fast-fold
 *     cycle acceleration), styled live via `ColorTiles` palettes, per-class masking,
 *     placement swap, and commutative ink modes (`light` / `mix` / `print`).
 *
 * Velocity (`nsSymVelocity`) uses Phase 6A shared G-symmetric tangent-frame
 * pullback `transpose(Q) * v0`.
 */

import {
    DataPacking,
    buildFastFoldPlan,
    packFastFoldFloatData,
    createPerm24FoldState,
    makeSubgroupChooser,
    ColorTiles,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
    normalizeCosets,
    hexToColor,
    FLUID_INK_MODES,
    FLUID_INK_LIGHT,
    MAX_COLORS_COUNT,
    initFragments,
    NS_programs,
    nsFragments,
    ParamBool,
    ParamChoice,
    ParamColor,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'FluidSymmetrizationWorker';

export const FLUID_COLOR_MODES = ['off', 'subgroup'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function parsePaperColor(hex, inkMode) {
    if (inkMode === FLUID_INK_LIGHT) return [0, 0, 0, 0];
    const c = hexToColor(hex || '#f7f5ef');
    return [c.r, c.g, c.b, c.a];
}

function rgbFloatToHex(r, g, b) {
    const ch = (v) => Math.max(0, Math.min(255, Math.round((+v || 0) * 255))).toString(16).padStart(2, '0');
    return `#${ch(r)}${ch(g)}${ch(b)}`;
}

function FluidSymmetrizationWorker(options = {}) {

    let mGLCtx            = null;
    let mSimCtx           = null;
    let mGroup            = null;
    let mGroupTables      = null;
    let mFastFoldPlan     = null;
    let mGroupDataSampler = null;
    let mGroupDirty       = false;
    let mParams           = null;
    let mChooser          = null;
    let mOnChange         = options.onChange || null;
    let mOnIdChange       = null;
    const mIdRef          = { id: options.id ?? 'Fluid symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:        options.enabled        ?? true,
        symIterations:  options.symIterations  ?? 8,
        symMix:         options.symMix         ?? 1.0,
        conformalScale: options.conformalScale ?? false,

        // Phase 6A subgroup color symmetry settings
        colorMode:      options.colorMode      ?? 'off',
        maxIndex:       options.maxIndex       ?? 12,
        cosets:         options.cosets         ?? '',
        useOrbit:       options.useOrbit       ?? false,
        placement:      options.placement      ?? 0,
        inks:           options.inks           ?? FLUID_INK_LIGHT,
        paperColor:     options.paperColor     ?? '#f7f5ef',
        colorMask:      options.colorMask      ?? '',
    };

    const mColorTiles = ColorTiles({
        saveCount: false,
        mask: {
            get: () => mConfig.colorMask,
            set: (v) => {
                mConfig.colorMask = String(v || '');
                syncColorContext(/* reinitIfChanged = */ false);
                notifyChange();
            },
        },
        onChange: () => {
            syncColorContext(/* reinitIfChanged = */ false);
            notifyChange();
        },
    });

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
        const genPerms = cosetsToFoldPerms(norm, !!mConfig.useOrbit);
        const n = (genPerms.length > 0 && Array.isArray(genPerms[0])) ? genPerms[0].length : 0;
        if (n < 2 || n > MAX_COLORS_COUNT) {
            mStatusRef.status = (n < 2) ? 'index must be >= 2' : `index ${n} > ${MAX_COLORS_COUNT}`;
            return null;
        }

        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, !!mConfig.useOrbit) : genPerms;
        mColorTiles.setCount(n);
        const raw = mColorTiles.getColors();
        const colors = Array.from({ length: n }, (_, c) => [raw[4 * c], raw[4 * c + 1], raw[4 * c + 2]]);
        const paletteHex = colors.map(([r, g, b]) => rgbFloatToHex(r, g, b));
        const alphas = mColorTiles.getAlphas ? mColorTiles.getAlphas(n) : new Array(n).fill(1);
        const placement = ((mConfig.placement | 0) % n + n) % n;

        mStatusRef.status = `${n} colors (${mConfig.useOrbit ? 'orbits' : 'cosets'})`;

        return {
            active:         true,
            n,
            sliceCount:     Math.ceil(n / 4),
            cosets:         norm,
            generatorPerms: genPerms,
            sidePerms,
            useOrbit:       !!mConfig.useOrbit,
            placement,
            inks:           FLUID_INK_MODES.includes(mConfig.inks) ? mConfig.inks : FLUID_INK_LIGHT,
            colors,
            paletteHex,
            alphas,
            mask:           String(mConfig.colorMask || ''),
            paper:          parsePaperColor(mConfig.paperColor, mConfig.inks),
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
            if (reinitOnLayoutChange && diff) {
                if (diff.activeChanged || diff.layerCountChanged) {
                    // Trigger clean multi-class re-init when user turns color sym on/off or changes index N
                    if (typeof options.onColorLayoutChanged === 'function') {
                        options.onColorLayoutChanged(state);
                    } else if (typeof mSimCtx.requestReinit === 'function') {
                        mSimCtx.requestReinit();
                    }
                } else if (diff.cosetsChanged && state && state.active) {
                    // Same index N, different subgroup / orbit mode: re-symmetrize dye live
                    mSimCtx.applySymmetry?.('dye', { silent: true });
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
                if (mChooser && typeof mChooser.syncTable === 'function') {
                    mChooser.syncTable();
                }
            }
        } catch (_) { /* ignore if table not ready yet */ }
    }

    function uploadGroupData() {
        if (!mGLCtx || !mGLCtx.gl || !mGroupDataSampler || !mGroup) return;
        let fastData = null;
        mFastFoldPlan = null;
        try {
            if (typeof buildFastFoldPlan === 'function' && typeof packFastFoldFloatData === 'function') {
                const plan = buildFastFoldPlan(mGroup);
                if (plan) {
                    mFastFoldPlan = plan;
                    fastData = packFastFoldFloatData(plan);
                }
            }
        } catch (_) {
            fastData = null;
        }
        DataPacking.packGroupToSampler(mGLCtx.gl, mGroupDataSampler, mGroup, fastData);
        mGroupDirty = false;
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx, simCtx) {
        mGLCtx  = glCtx;
        mSimCtx = simCtx || null;
        initFragments(nsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const specs = [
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
        if (isColorOn()) {
            specs.push(
                {
                    builder:    NS_programs,
                    name:       'nsSymDyeLayers',
                    label:      'Fluid Color Symmetry',
                    weight:     1,
                    expectedMs: 180,
                },
                {
                    builder:    NS_programs,
                    name:       'nsPreviewComposite',
                    label:      'Fluid Color Composite',
                    weight:     1,
                    expectedMs: 60,
                },
            );
        }
        return specs;
    }

    // ── group & subgroup tables ───────────────────────────────────────────────

    function setGroupTables(tables) {
        mGroupTables = tables || null;
        if (mChooser && typeof mChooser.syncTable === 'function') {
            mChooser.syncTable();
        }
        if (isColorOn()) {
            pickDefaultSubgroupIfEmpty();
            syncColorContext(false);
        }
    }

    function onPresentationChanged(_info) {
        if (mChooser && typeof mChooser.onPresentationChanged === 'function') {
            mChooser.onPresentationChanged();
        }
        if (isColorOn()) {
            const hadCosets = !!normalizeCosets(mConfig.cosets);
            pickDefaultSubgroupIfEmpty();
            syncColorContext(!hadCosets && !!normalizeCosets(mConfig.cosets));
        }
    }

    function setGroup(group) {
        mGroup = group;
        mGroupDirty = true;
        mPermFoldState.invalidate();
        if (mGLCtx && mGroupDataSampler && mGroup) {
            uploadGroupData();
        }
        if (mChooser && typeof mChooser.onGroupChanged === 'function') {
            mChooser.onGroupChanged();
        } else if (mChooser && typeof mChooser.syncTable === 'function') {
            mChooser.syncTable();
        }
        syncColorContext(false);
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

    function symDyeLayersBuffer(ctx, manualFilter) {
        const dyeLayers = ctx.getDyeLayersBuffer ? ctx.getDyeLayersBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!dyeLayers || !cs || !cs.active) return;

        const gl = mGLCtx.gl;
        const prog = NS_programs.getProgram(gl, 'nsSymDyeLayers');
        if (!prog) return;
        const permUni = mPermFoldState.prepare({
            gl,
            group:          mGroup,
            fastFoldPlan:   mFastFoldPlan,
            generatorPerms: cs.generatorPerms,
            permSize:       cs.n,
            useOrbit:       !!cs.useOrbit,
        });

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, dyeLayers.width, dyeLayers.height);
        prog.bind();
        prog.setUniforms({
            ...WORLD_QUAD_UNI,
            u_aspect: dyeLayers.height / dyeLayers.width,
        });
        prog.setUniforms({
            uDyeLayers:       dyeLayers.readTex,
            uGroupData:       mGroupDataSampler,
            uLayerCount:      dyeLayers.layerCount,
            uPermData:        permUni.uPermData,
            uPermSize:        permUni.uPermSize,
            uUseOrbit:        permUni.uUseOrbit,
            uAnchorPerm:      permUni.uAnchorPerm,
            uFastPermEnabled: permUni.uFastPermEnabled,
            uFastPermData:    permUni.uFastPermData,
            uIterations:      mConfig.symIterations,
            uSymMix:          mConfig.symMix,
            uManualFilter:    manualFilter,
            uNoFastFold:      false,
        });

        for (let s = 0; s < dyeLayers.sliceCount; s++) {
            prog.setUniforms({ uSliceIndex: s });
            prog.blit(dyeLayers.writeFBOs[s]);
        }
        dyeLayers.swap();
        ctx.syncPreviewComposite?.();
    }

    /**
     * Symmetrize fluid fields according to `which`:
     *   'all'      — velocity + dye (plain RGBA or packed color-symmetry layers)
     *   'velocity' — velocity only
     *   'pressure' — pressure only
     *   'dye'      — dye only
     */
    function process(buffer, time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const target = which || 'all';
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());

        if (target === 'all' || target === 'velocity') {
            const velBuf = ctx && ctx.getVelocityBuffer ? ctx.getVelocityBuffer() : null;
            if (velBuf) symVelocityBuffer(velBuf, manualFilter);
        }

        if (target === 'pressure') {
            const pBuf = ctx && ctx.getPressureBuffer ? ctx.getPressureBuffer() : null;
            if (pBuf) symScalarBuffer(pBuf, manualFilter);
        }

        if (target === 'all' || target === 'dye') {
            if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
                symDyeLayersBuffer(ctx, manualFilter);
            } else if (ctx && typeof ctx.forEachDyeLayer === 'function') {
                ctx.forEachDyeLayer((dyeBuf) => symScalarBuffer(dyeBuf, manualFilter));
            } else if (buffer) {
                symScalarBuffer(buffer, manualFilter);
            }
        }
    }

    // ── params ────────────────────────────────────────────────────────────────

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

    function onColorVisualParam() {
        syncColorContext(false);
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
            id:             ParamString({ obj: mIdRef,  key: 'id',             name: 'id',              tooltip: 'Worker identifier name',       onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:        ParamBool({   obj: mConfig, key: 'enabled',        name: 'enabled',         tooltip: 'Toggle fluid symmetrization',  onChange: oc }),
            symIterations:  ParamInt({    obj: mConfig, key: 'symIterations',  min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: oc }),
            symMix:         ParamFloat({  obj: mConfig, key: 'symMix',         min: 0, max: 1, step: 0.01, name: 'mix',       tooltip: 'Symmetrization blend factor', onChange: oc }),
            conformalScale: ParamBool({   obj: mConfig, key: 'conformalScale', name: 'conformal scale', tooltip: 'Divide by Jacobian scale',     onChange: oc }),

            // Phase 6A subgroup color symmetry parameters
            colorMode:      ParamChoice({ obj: mConfig, key: 'colorMode',      choice: FLUID_COLOR_MODES, name: 'color sym',  tooltip: 'Subgroup color symmetry mode', onChange: onColorModeChanged }),
            maxIndex:       ch.maxIndex,
            index:          ch.index,
            subgroup:       ch.subgroup,
            cosets:         ch.cosets,
            useOrbit:       ParamBool({   obj: mConfig, key: 'useOrbit',       name: 'orbits',          tooltip: 'Color by orbits instead of cosets', onChange: onColorLayoutParam }),
            placement:      ParamInt({    obj: mConfig, key: 'placement',      min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Swap home domain color class', onChange: onColorVisualParam }),
            inks:           ParamChoice({ obj: mConfig, key: 'inks',           choice: FLUID_INK_MODES, name: 'ink blend',    tooltip: 'Multi-layer ink blending mode', onChange: onColorVisualParam }),
            paperColor:     ParamColor({  obj: mConfig, key: 'paperColor',     name: 'paper color',     tooltip: 'Paper backdrop for print/mix inks', onChange: onColorVisualParam }),
            colorMask:      ParamString({ obj: mConfig, key: 'colorMask',      name: 'color mask',      tooltip: 'Per-class visibility mask string', onChange: onColorVisualParam }),
            colorStatus:    ParamString({ obj: mStatusRef, key: 'status',      name: 'status',          tooltip: 'Active color symmetry status', readOnly: true, serializable: false }),
            palette:        ParamObj({    name: 'palette', obj: mColorTiles }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const colorFolder   = ParamUiFolder({ name: 'color symmetry', open: isColorOn() });
        const paletteFolder = ParamUiFolder({ name: 'color palette',  open: false });
        const advFolder     = ParamUiFolder({ name: 'advanced',       open: false });
        return {
            symIterations:  p.symIterations,
            symMix:         p.symMix,
            _colorFolder:   colorFolder,
            colorMode:      colorFolder.contain(p.colorMode),
            colorStatus:    colorFolder.contain(p.colorStatus),
            index:          colorFolder.contain(p.index),
            subgroup:       colorFolder.contain(p.subgroup),
            cosets:         colorFolder.contain(p.cosets),
            inks:           colorFolder.contain(p.inks),
            placement:      colorFolder.contain(p.placement),
            useOrbit:       colorFolder.contain(p.useOrbit),
            paperColor:     colorFolder.contain(p.paperColor),
            maxIndex:       colorFolder.contain(p.maxIndex),
            _paletteFolder: paletteFolder,
            palette:        paletteFolder.contain(p.palette),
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
        setGroupTables,
        onPresentationChanged,
        syncColorContext,
        getColorTiles: () => mColorTiles,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // FluidSymmetrizationWorker

export { FluidSymmetrizationWorker };
