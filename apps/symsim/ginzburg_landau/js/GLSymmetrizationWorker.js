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
    ColorTiles,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
    normalizeCosets,
    hexToColor,
    FLUID_INK_MODES,
    FLUID_INK_LIGHT,
    COMPLEX_WAVE_MODES,
    COMPLEX_WAVE_CREST,
    MAX_COLORS_COUNT,
    initFragments,
    GL_programs,
    gsFragments,
    isCyclicShiftGroup,
    ParamBool,
    ParamChoice,
    ParamColor,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'GLSymmetrizationWorker';
let sNextGroupVersion = 1;

export const GL_COLOR_MODES = ['off', 'subgroup'];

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

        // Subgroup color symmetry (Coupled Multi-Component S_N CGLE, cosets-only)
        colorMode:     options.colorMode     ?? 'off',
        maxIndex:      options.maxIndex      ?? 12,
        cosets:        options.cosets        ?? '',
        placement:     options.placement     ?? 0,
        waveMode:      options.waveMode      ?? COMPLEX_WAVE_CREST,
        inks:          options.inks          ?? FLUID_INK_LIGHT,
        waveFreq:      options.waveFreq      ?? 1.0,
        phaseOffset:   options.phaseOffset   ?? 0.0,
        waveGain:      options.waveGain      ?? 1.15,
        paperColor:    options.paperColor    ?? '#f7f5ef',
        colorMask:     options.colorMask     ?? '',
    };

    const mColorTiles = ColorTiles({
        saveCount: false,
        mask: {
            get: () => mConfig.colorMask,
            set: (v) => {
                mConfig.colorMask = String(v || '');
                mParams?.colorMask?.updateDisplay?.();
                mColorTiles.updateStrip();
                syncColorContext(/* reinitOnLayoutChange = */ false);
                notifyChange();
            },
        },
        onChange: () => {
            syncColorContext(/* reinitOnLayoutChange = */ false);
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
        const genPerms = cosetsToFoldPerms(norm, false);
        const n = (genPerms.length > 0 && Array.isArray(genPerms[0])) ? genPerms[0].length : 0;
        if (n < 2 || n > MAX_COLORS_COUNT) {
            mStatusRef.status = (n < 2) ? 'index must be >= 2' : `index ${n} > ${MAX_COLORS_COUNT}`;
            return null;
        }

        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
        const cyclic = isCyclicShiftGroup(sidePerms, n);

        mColorTiles.setCount(n);
        const raw = mColorTiles.getColors();
        const colors = Array.from({ length: n }, (_, c) => [raw[4 * c], raw[4 * c + 1], raw[4 * c + 2]]);
        const paletteHex = colors.map(([r, g, b]) => rgbFloatToHex(r, g, b));
        const alphas = mColorTiles.getAlphas ? mColorTiles.getAlphas(n) : new Array(n).fill(1);
        const placement = ((mConfig.placement | 0) % n + n) % n;

        const tags = ['cosets'];
        if (cyclic) tags.push('cyclic');
        mStatusRef.status = `${n} colors (${tags.join(' \u00B7 ')})`;

        return {
            active:         true,
            n,
            sliceCount:     Math.ceil(n / 2),
            cosets:         norm,
            generatorPerms: genPerms,
            sidePerms,
            isCyclic:       cyclic,
            placement,
            inks:           FLUID_INK_MODES.includes(mConfig.inks) ? mConfig.inks : FLUID_INK_LIGHT,
            waveMode:       COMPLEX_WAVE_MODES.includes(mConfig.waveMode) ? mConfig.waveMode : COMPLEX_WAVE_CREST,
            waveFreq:       Math.max(0.5, Number(mConfig.waveFreq) || 1.0),
            phaseOffset:    Number(mConfig.phaseOffset) || 0.0,
            waveGain:       Math.max(0.05, Number(mConfig.waveGain) || 1.15),
            colors,
            paletteHex,
            alphas,
            mask:           String(mConfig.colorMask || ''),
            paper:          parsePaperColor(mConfig.paperColor, mConfig.inks),
        };
    }

    function syncColorContext(reinitOnLayoutChange = false) {
        const state = resolveSubgroupState();
        mColorTiles.updateStrip();
        if (mParams?.colorStatus?.updateDisplay) mParams.colorStatus.updateDisplay();
        if (mParams?.placement && state && state.n >= 2) {
            if (typeof mParams.placement.setMax === 'function') mParams.placement.setMax(state.n - 1);
        }
        if (mSimCtx && typeof mSimCtx.setColorSymState === 'function') {
            const diff = mSimCtx.setColorSymState(state);
            const loading = !!(mSimCtx.isLoading && mSimCtx.isLoading());
            if (!loading && diff && diff.activeChanged && typeof options.onColorModeChanged === 'function') {
                options.onColorModeChanged(!!(state && state.active), state);
            }
            if (reinitOnLayoutChange && diff && (diff.activeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                if (state && state.active && (diff.activeChanged || diff.layerCountChanged)) {
                    if (typeof options.onColorLayoutChanged === 'function') {
                        options.onColorLayoutChanged(state);
                    } else {
                        mSimCtx.requestReinit?.();
                    }
                } else if (state && state.active) {
                    mSimCtx.applySymmetry?.('layers', { silent: true });
                    mSimCtx.syncPreviewBuffer?.();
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
        if (isColorOn()) {
            list.push(
                { builder: GL_programs, name: 'glSymLayers',        label: 'GL Color Symmetrization', weight: 1, expectedMs: 120 },
                { builder: GL_programs, name: 'glPreviewComposite', label: 'GL Color Preview',        weight: 1, expectedMs: 60 },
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

    function symScalarBuffer(buffer, ctx, manualFilter) {
        const gl = mGLCtx.gl;
        const prog = GL_programs.getProgram(gl, 'glSymScalar');
        if (!prog) return;

        let lut = null;
        if (ctx && typeof ctx.ensureFoldLut === 'function') {
            const permUni = mPermFoldState.prepare({
                gl,
                group:          mGroup,
                fastFoldPlan:   mFastFoldPlan,
                generatorPerms: [],
                permSize:       0,
                useOrbit:       false,
            });
            const lutIters = (mConfig.symIterations > 0) ? Math.max(48, mConfig.symIterations | 0) : 0;
            lut = ctx.ensureFoldLut({
                groupDataSampler: mGroupDataSampler,
                permUni,
                iterations:       lutIters,
                groupKey:         `g${mGroupVersion}`,
                permKey:          'scalar',
            });
        }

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
            uUseFoldLut:   !!lut,
            uIterations:   mConfig.symIterations,
            uSymMix:       mConfig.symMix,
            uManualFilter: manualFilter,
        });
        prog.blit(buffer.write);
        buffer.swap();
    }

    function symColorLayers(ctx, manualFilter) {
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
                permKey:          `p${cs.n}:${cs.cosets}`,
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
                    uSymMix:       mConfig.symMix,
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
                    uSymMix:          mConfig.symMix,
                    uManualFilter:    manualFilter,
                    uNoFastFold:      false,
                });
                prog.blit(layers.writeFBOs[s]);
            }
            layers.swap();
        }
    }

    function process(buffer, time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());

        if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            symColorLayers(ctx, manualFilter);
            if (which !== 'substep') {
                ctx.syncPreviewBuffer?.();
            }
        } else if (buffer) {
            symScalarBuffer(buffer, ctx, manualFilter);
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
            id:            ParamString({ obj: mIdRef,  key: 'id',            name: 'id',         tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled',    tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig, key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:        ParamFloat({  obj: mConfig, key: 'symMix',        min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),

            // Subgroup color symmetry parameters (cosets-only)
            colorMode:     ParamChoice({ obj: mConfig, key: 'colorMode',   choice: GL_COLOR_MODES,     name: 'color sym',   tooltip: 'Coupled multi-component subgroup color symmetry', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            waveMode:      ParamChoice({ obj: mConfig, key: 'waveMode',    choice: COMPLEX_WAVE_MODES, name: 'wave render', tooltip: 'Complex wave-to-ink extractor', onChange: onColorVisualParam }),
            inks:          ParamChoice({ obj: mConfig, key: 'inks',        choice: FLUID_INK_MODES,    name: 'ink blend',   tooltip: 'Multi-layer ink blending mode', onChange: onColorVisualParam }),
            waveFreq:      ParamFloat({  obj: mConfig, key: 'waveFreq',    min: 1, max: 6, step: 0.5,  name: 'wave bands',  tooltip: 'Phase harmonic multiplier for wave bands', onChange: onColorVisualParam }),
            phaseOffset:   ParamFloat({  obj: mConfig, key: 'phaseOffset', min: 0, max: 360, step: 5,  name: 'phase shift', tooltip: 'Global visual phase angle (degrees)', onChange: onColorVisualParam }),
            waveGain:      ParamFloat({  obj: mConfig, key: 'waveGain',    min: 0.2, max: 3.0, step: 0.05, name: 'intensity', tooltip: 'Ink intensity multiplier', onChange: onColorVisualParam }),
            placement:     ParamInt({    obj: mConfig, key: 'placement',   min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Swap home domain color class', onChange: onColorVisualParam }),
            paperColor:    ParamColor({  obj: mConfig, key: 'paperColor',  name: 'paper color', tooltip: 'Paper backdrop for print/mix inks', onChange: onColorVisualParam }),
            colorMask:     ParamString({ obj: mConfig, key: 'colorMask',   name: 'color mask',  tooltip: 'Per-class visibility mask string', onChange: onColorVisualParam }),
            colorStatus:   ParamString({ obj: mStatusRef, key: 'status',   name: 'status',      tooltip: 'Active color symmetry status', readOnly: true, serializable: false }),
            palette:       ParamObj({    name: 'palette', obj: mColorTiles }),
        };
    }

    function getParams() {
        if (!mParams) mParams = makeParams();
        return mParams;
    }

    function getPanelParams() {
        const p = getParams();
        const colorFolder   = ParamUiFolder({ name: 'color symmetry', open: isColorOn() });
        const waveFolder    = ParamUiFolder({ name: 'wave & ink rendering', open: isColorOn() });
        const paletteFolder = ParamUiFolder({ name: 'color palette',  open: false });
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
            _waveFolder:    waveFolder,
            waveMode:       waveFolder.contain(p.waveMode),
            inks:           waveFolder.contain(p.inks),
            waveGain:       waveFolder.contain(p.waveGain),
            waveFreq:       waveFolder.contain(p.waveFreq),
            phaseOffset:    waveFolder.contain(p.phaseOffset),
            paperColor:     waveFolder.contain(p.paperColor),
            _paletteFolder: paletteFolder,
            palette:        paletteFolder.contain(p.palette),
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
        getColorTiles: () => mColorTiles,
        get enabled()  { return !!mConfig.enabled; },
        process,
    };

} // GLSymmetrizationWorker

export { GLSymmetrizationWorker };
