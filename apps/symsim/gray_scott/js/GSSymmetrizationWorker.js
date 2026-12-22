/**
 * GSSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact orbifold symmetry for Gray-Scott —
 *   - Plain scalar mode (`colorMode === 'off'`): delegates to the existing
 *     `symSampler` shader on the primary RG32F buffer (zero extra VRAM,
 *     100% compatible with legacy Gray-Scott presets).
 *   - Subgroup color-symmetry mode (`colorMode === 'subgroup'`): folds the
 *     shared substrate `U` and N separated activator fields `V_0..V_{N-1}`
 *     (packed 4-per-slice in GrayScottContext's TEXTURE_2D_ARRAY, cosets-only,
 *     2 <= N <= 24) via the cached MRT Fold LUT (`gsSymULayers` + `gsSymVLayers`,
 *     with direct-fold fallback when MRT is unavailable), and renders via
 *     FluidColorLayers (`light` / `mix` / `print` + `valueGain`).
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
    COMPLEX_WAVE_AMPLITUDE,
    MAX_COLORS_COUNT,
    initFragments,
    GS_programs,
    gsFragments,
    isCyclicShiftGroup,
    resolveDihedralCharacter,
    ParamBool,
    ParamChoice,
    ParamColor,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'GSSymmetrizationWorker';
let sNextGroupVersion = 1;

export const GS_COLOR_MODES = ['off', 'subgroup', 'phase-twist'];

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

function conjugatePermsByPlacement(perms, n, s) {
    if (!Array.isArray(perms) || !(s > 0) || s >= n) return perms;
    const swap = (k) => (k === 0 ? s : (k === s ? 0 : k));
    return perms.map(p => p.map((_, k) => swap(p[swap(k)])));
}

function formatPermWords(perms) {
    return perms.map(p => String.fromCharCode(...p.map(k => 97 + k))).join(' ');
}

function GSSymmetrizationWorker(options = {}) {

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
    const mIdRef          = { id: options.id ?? 'GS symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symIterations: options.symIterations ?? 12,
        symMix:        options.symMix        ?? 1.0,

        // Color symmetry (Family 1: subgroup, Family 4: phase-twist Z_N / D_N)
        colorMode:     options.colorMode     ?? 'off',
        maxIndex:      options.maxIndex      ?? 12,
        cosets:        options.cosets        ?? '',
        placement:     options.placement     ?? 0,
        waveMode:      options.waveMode      ?? COMPLEX_WAVE_AMPLITUDE,
        waveFreq:      options.waveFreq      ?? 1.0,
        phaseOffset:   options.phaseOffset   ?? 0.0,
        inks:          options.inks          ?? FLUID_INK_LIGHT,
        valueGain:     options.valueGain     ?? 2.8,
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
                syncColorContext(false);
                notifyChange();
            },
        },
        onChange: () => {
            syncColorContext(false);
            notifyChange();
        },
    });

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
            const charInfo = resolveDihedralCharacter(rawSidePerms, n);
            if (!charInfo) {
                mStatusRef.status = `needs cyclic Z_N or dihedral D_N (${n}-color unsupported)`;
                return null;
            }
            const canonGenPerms = charInfo.canonicalize(rawGenPerms);
            const canonSidePerms = mGroup ? sidePermutations(mGroup, canonGenPerms, false) : charInfo.canonicalize(rawSidePerms);
            const canonicalCosets = formatPermWords(canonGenPerms);

            mColorTiles.setCount(n);
            const raw = mColorTiles.getColors();
            const colors = Array.from({ length: n }, (_, c) => [raw[4 * c], raw[4 * c + 1], raw[4 * c + 2]]);
            const paletteHex = colors.map(([r, g, b]) => rgbFloatToHex(r, g, b));
            const alphas = mColorTiles.getAlphas ? mColorTiles.getAlphas(n) : new Array(n).fill(1);

            const grpLabel = charInfo.isDihedral ? `D_${n}` : `Z_${n}`;
            mStatusRef.status = `${grpLabel} twist (1-buf \u00B7 ${n} colors)`;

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
                isCyclic:        !charInfo.isDihedral,
                isDihedral:      charInfo.isDihedral,
                placement:       0,
                inks:            FLUID_INK_MODES.includes(mConfig.inks) ? mConfig.inks : FLUID_INK_LIGHT,
                waveMode:        COMPLEX_WAVE_MODES.includes(mConfig.waveMode) ? mConfig.waveMode : COMPLEX_WAVE_AMPLITUDE,
                waveFreq:        Math.max(0.5, Number(mConfig.waveFreq) || 1.0),
                phaseOffset:     charInfo.isDihedral ? 0.0 : (Number(mConfig.phaseOffset) || 0.0),
                valueGain:       Math.max(0.1, Number(mConfig.valueGain) || 2.8),
                colors,
                paletteHex,
                alphas,
                mask:            String(mConfig.colorMask || ''),
                paper:           parsePaperColor(mConfig.paperColor, mConfig.inks),
            };
        }

        const placement = ((mConfig.placement | 0) % n + n) % n;
        const genPerms = conjugatePermsByPlacement(rawGenPerms, n, placement);
        const placedCosets = (placement > 0) ? formatPermWords(genPerms) : norm;
        const sidePerms = mGroup ? sidePermutations(mGroup, genPerms, false) : genPerms;
        const cyclic = isCyclicShiftGroup(sidePerms, n);

        mColorTiles.setCount(n);
        const raw = mColorTiles.getColors();
        const colors = Array.from({ length: n }, (_, c) => [raw[4 * c], raw[4 * c + 1], raw[4 * c + 2]]);
        const paletteHex = colors.map(([r, g, b]) => rgbFloatToHex(r, g, b));
        const alphas = mColorTiles.getAlphas ? mColorTiles.getAlphas(n) : new Array(n).fill(1);

        const tags = ['cosets'];
        if (cyclic) tags.push('cyclic');
        if (placement > 0) tags.push(`p${placement}`);
        mStatusRef.status = `${n} colors (${tags.join(' \u00B7 ')})`;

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
            isDihedral:     false,
            placement,
            inks:           FLUID_INK_MODES.includes(mConfig.inks) ? mConfig.inks : FLUID_INK_LIGHT,
            valueGain:      Math.max(0.1, Number(mConfig.valueGain) || 2.8),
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
            if (reinitOnLayoutChange && !loading && diff && (diff.activeChanged || diff.modeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                if (typeof options.onColorLayoutChanged === 'function' && (diff.activeChanged || diff.modeChanged || diff.layerCountChanged)) {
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
            const entries = info?.data && Array.isArray(info.data.subgroups)
                ? info.data.subgroups : [];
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
        initFragments(gsFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        const list = [
            { builder: GS_programs, name: 'symSampler', label: 'Gray-Scott Symmetrization', weight: 1, expectedMs: 120 },
        ];
        if (isMultiLayerOn()) {
            list.push(
                { builder: GS_programs, name: 'gsFoldLut',          label: 'GS Fold LUT',                 weight: 1, expectedMs: 180 },
                { builder: GS_programs, name: 'gsSymULayers',       label: 'GS Substrate Symmetrization', weight: 1, expectedMs: 60 },
                { builder: GS_programs, name: 'gsSymVLayers',       label: 'GS Color Symmetrization',     weight: 1, expectedMs: 120 },
                { builder: GS_programs, name: 'gsPreviewComposite', label: 'GS Color Preview',            weight: 1, expectedMs: 60 },
                { builder: GS_programs, name: 'gsDiagnostics',      label: 'GS Color Diagnostics',        weight: 1, expectedMs: 60 },
            );
        } else if (isPhaseTwistOn()) {
            list.push(
                { builder: GS_programs, name: 'gsFoldLut',               label: 'GS Fold LUT',                  weight: 1, expectedMs: 180 },
                { builder: GS_programs, name: 'gsSymPhaseTwist',         label: 'GS Phase-Twist Sym',           weight: 1, expectedMs: 90 },
                { builder: GS_programs, name: 'gsPreviewPhaseTwist',     label: 'GS Phase Preview',             weight: 1, expectedMs: 50 },
                { builder: GS_programs, name: 'gsDiagnosticsPhaseTwist', label: 'GS Phase Diagnostics',         weight: 1, expectedMs: 50 },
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
        if (isColorOn()) pickDefaultSubgroupIfEmpty();
        syncColorContext(false);
    }

    function setGroupTables(tables) {
        mGroupTables = tables;
        mChooser?.syncTable?.();
        if (isColorOn()) {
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
        const prog = GS_programs.getProgram(gl, 'symSampler');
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

    function symColorLayers(ctx, manualFilter) {
        const uBuf = ctx.getSubstrateBuffer ? ctx.getSubstrateBuffer() : null;
        const vLayers = ctx.getLayersBuffer ? ctx.getLayersBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!uBuf || !vLayers || !cs || !cs.active) return;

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

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, vLayers.width, vLayers.height);

        if (lut) {
            const progU = GS_programs.getProgram(gl, 'gsSymULayers');
            const progV = GS_programs.getProgram(gl, 'gsSymVLayers');
            if (!progU || !progV) return;

            progU.bind();
            progU.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:      uBuf.height / uBuf.width,
                uSubstrate:    uBuf.read,
                uFoldGeom:     lut.geomTex,
                uSymMix:       mixVal,
                uManualFilter: manualFilter,
            });
            progU.blit(uBuf.write);

            progV.bind();
            progV.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: vLayers.height / vLayers.width,
            });
            for (let s = 0; s < vLayers.sliceCount; s++) {
                progV.setUniforms({
                    uVLayers:      vLayers.readTex,
                    uFoldGeom:     lut.geomTex,
                    uFoldPerm:     lut.permTex,
                    uSliceIndex:   s,
                    uLayerCount:   vLayers.layerCount,
                    uSymMix:       mixVal,
                    uManualFilter: manualFilter,
                });
                progV.blit(vLayers.writeFBOs[s]);
            }
            uBuf.swap();
            vLayers.swap();
        } else {
            const progU = GS_programs.getProgram(gl, 'gsSymULayersDirect');
            const progV = GS_programs.getProgram(gl, 'gsSymVLayersDirect');
            if (!progU || !progV) return;

            progU.bind();
            progU.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:      uBuf.height / uBuf.width,
                uSubstrate:    uBuf.read,
                uGroupData:    mGroupDataSampler,
                uIterations:   lutIters,
                uSymMix:       mixVal,
                uManualFilter: manualFilter,
            });
            progU.blit(uBuf.write);

            progV.bind();
            progV.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect: vLayers.height / vLayers.width,
            });
            const dummyUint = ctx.getDummyUintTex ? ctx.getDummyUintTex() : null;
            for (let s = 0; s < vLayers.sliceCount; s++) {
                progV.setUniforms({
                    uVLayers:         vLayers.readTex,
                    uGroupData:       mGroupDataSampler,
                    uPermData:        permUni.uPermData,
                    uPermSize:        permUni.uPermSize,
                    uAnchorPerm:      permUni.uAnchorPerm,
                    uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
                    uFastPermData:    permUni.uFastPermData || dummyUint,
                    uSliceIndex:      s,
                    uLayerCount:      vLayers.layerCount,
                    uIterations:      lutIters,
                    uSymMix:          mixVal,
                    uManualFilter:    manualFilter,
                    uNoFastFold:      false,
                });
                progV.blit(vLayers.writeFBOs[s]);
            }
            uBuf.swap();
            vLayers.swap();
        }
    }

    function symPhaseTwist(ctx, manualFilter) {
        const pb = ctx.getPhaseBuffer ? ctx.getPhaseBuffer() : null;
        const cs = ctx.getColorSymState ? ctx.getColorSymState() : null;
        if (!pb || !cs || !cs.active) return;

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
                permKey:          `twist${cs.isDihedral ? 'D' : 'Z'}${cs.n}:${cs.canonicalCosets || cs.cosets}`,
            })
            : null;
        const mixVal = Number.isFinite(Number(mConfig.symMix)) ? Math.min(1, Math.max(0, Number(mConfig.symMix))) : 1.0;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, pb.width, pb.height);

        if (lut) {
            const prog = GS_programs.getProgram(gl, 'gsSymPhaseTwist');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:       pb.height / pb.width,
                uPhaseBuffer:   pb.read,
                uFoldGeom:      lut.geomTex,
                uFoldPerm:      lut.permTex,
                uTwistOrder:    cs.n,
                uAllowDihedral: !!cs.isDihedral,
                uSymMix:        mixVal,
                uManualFilter:  manualFilter,
            });
            prog.blit(pb.write);
        } else {
            const prog = GS_programs.getProgram(gl, 'gsSymPhaseTwistDirect');
            if (!prog) return;
            const dummyUint = ctx.getDummyUintTex ? ctx.getDummyUintTex() : null;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:         pb.height / pb.width,
                uPhaseBuffer:     pb.read,
                uGroupData:       mGroupDataSampler,
                uPermData:        permUni.uPermData,
                uPermSize:        permUni.uPermSize,
                uAnchorPerm:      permUni.uAnchorPerm,
                uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
                uFastPermData:    permUni.uFastPermData || dummyUint,
                uAllowDihedral:   !!cs.isDihedral,
                uIterations:      lutIters,
                uSymMix:          mixVal,
                uManualFilter:    manualFilter,
                uNoFastFold:      false,
            });
            prog.blit(pb.write);
        }
        pb.swap();
    }

    function process(buffer, time, simCtx, which = 'all') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const manualFilter = !!(ctx && ctx.usesManualFilter && ctx.usesManualFilter());

        if (ctx && typeof ctx.isPhaseTwistActive === 'function' && ctx.isPhaseTwistActive()) {
            symPhaseTwist(ctx, manualFilter);
            if (which !== 'substep') ctx.syncPreviewBuffer?.();
        } else if (ctx && typeof ctx.isColorSymActive === 'function' && ctx.isColorSymActive()) {
            symColorLayers(ctx, manualFilter);
            if (which !== 'substep') ctx.syncPreviewBuffer?.();
        } else if (buffer) {
            symScalarBuffer(buffer);
        }
    }

    // ── Params ────────────────────────────────────────────────────────────────

    function onColorModeChanged() {
        if (isColorOn()) {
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
            onCosetsChanged:   (differs) => { if (differs) onColorLayoutParam(); },
            onMaxIndexChanged: oc,
            onChange:          oc,
            maxMaxIndex:       MAX_COLORS_COUNT,
            names: { maxIndex: 'max index', index: 'index', subgroup: 'subgroup', cosets: 'cosets' },
        });
        const ch = mChooser.params;

        return {
            id:            ParamString({ obj: mIdRef,  key: 'id',            name: 'id',          tooltip: 'Worker identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); oc(); } }),
            enabled:       ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled',     tooltip: 'Toggle orbifold symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig, key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            symMix:        ParamFloat({  obj: mConfig, key: 'symMix',        min: 0, max: 1, step: 0.01, name: 'mix', tooltip: 'Symmetrization blend factor', onChange: oc }),

            // Color symmetry parameters (Family 1: shared substrate U + N activators V_k)
            colorMode:     ParamChoice({ obj: mConfig, key: 'colorMode',   choice: GS_COLOR_MODES,     name: 'color sym',   tooltip: 'off (classic U/V), subgroup (shared U + N V_k layers), or phase-twist (1-buffer Z_N / dihedral D_N complex activator)', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            placement:     ParamInt({    obj: mConfig, key: 'placement',   min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F (p\' = τ p τ)', onChange: onColorLayoutParam }),
            waveMode:      ParamChoice({ obj: mConfig, key: 'waveMode',    choice: COMPLEX_WAVE_MODES, name: 'wave render', tooltip: 'Phase-twist wave extractor (amplitude recommended for Gray-Scott)', onChange: onColorVisualParam }),
            waveFreq:      ParamFloat({  obj: mConfig, key: 'waveFreq',    min: 1.0, max: 8.0, step: 1.0, name: 'wave bands', tooltip: 'Harmonic multiplier for wave bands (phase-twist mode)', onChange: onColorVisualParam }),
            phaseOffset:   ParamFloat({  obj: mConfig, key: 'phaseOffset', min: -180, max: 180, step: 1, name: 'phase shift', tooltip: 'Global phase rotation in degrees (cyclic Z_N only)', onChange: onColorVisualParam }),
            inks:          ParamChoice({ obj: mConfig, key: 'inks',        choice: FLUID_INK_MODES,    name: 'ink blend',   tooltip: 'Commutative multi-layer ink blending mode', onChange: onColorVisualParam }),
            valueGain:     ParamFloat({  obj: mConfig, key: 'valueGain',   min: 0.2, max: 8.0, step: 0.05, name: 'intensity', tooltip: 'Activator display gain (Gray-Scott V peaks ~0.25-0.45)', onChange: onColorVisualParam }),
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
        const inkFolder     = ParamUiFolder({ name: 'ink rendering',  open: isColorOn() });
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
            _inkFolder:     inkFolder,
            inks:           inkFolder.contain(p.inks),
            valueGain:      inkFolder.contain(p.valueGain),
            waveMode:       inkFolder.contain(p.waveMode),
            waveFreq:       inkFolder.contain(p.waveFreq),
            phaseOffset:    inkFolder.contain(p.phaseOffset),
            paperColor:     inkFolder.contain(p.paperColor),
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
        getName:       () => mIdRef.id || 'GS symmetrization',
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

} // GSSymmetrizationWorker

export { GSSymmetrizationWorker };
