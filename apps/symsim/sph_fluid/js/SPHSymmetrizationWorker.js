/**
 * SPHSymmetrizationWorker.js
 *
 * ProcessingWorker: enforces exact Euclidean wallpaper (E^2, scale = 1) orbifold
 * symmetry on the RGBA32UI particle buffer via cached 3-attachment MRT Fold LUT
 * (`sphSymParticles`, with direct-fold fallback `sphSymParticlesDirect`):
 *   - Strictly inside F: untouched.
 *   - Exterior halo: folds p -> p0 = g(p) in F with Q in O(2) and forward coset
 *     permutation perm:
 *       p_sym.pos     = p_tex + Q^T * (q.pos - p0_tex)
 *       p_sym.vel     = Q^T * q.vel
 *       p_sym.species = perm[q.species]
 *       p_sym.mass    = q.mass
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
    SPH_programs,
    sphFragments,
    ParamBool,
    ParamChoice,
    ParamInt,
    ParamString,
    ParamUiFolder,
} from './modules.js';

const MYNAME = 'SPHSymmetrizationWorker';
let sNextGroupVersion = 1;

export const SPH_COLOR_MODES = ['off', 'subgroup'];

const WORLD_QUAD_UNI = {
    u_aspect:   1.0,
    u_scale:    1.0,
    u_rotation: 0.0,
    u_center:   [0.0, 0.0],
};

function SPHSymmetrizationWorker(options = {}) {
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
    const mIdRef          = { id: options.id ?? 'SPH symmetrization' };

    const mPermFoldState  = createPerm24FoldState();
    const mStatusRef      = { status: 'off' };

    const mConfig = {
        enabled:       options.enabled       ?? true,
        symIterations: options.symIterations ?? 24,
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
            mStatusRef.status = 'off (single species + Q^T)';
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

        const tags = ['S_N pure IDs', 'Q^T', 'E^2'];
        if (placement > 0) tags.push(`p${placement}`);
        mStatusRef.status = `${n} species (${tags.join(' \u00B7 ')})`;

        return {
            active:         true,
            mode:           'subgroup',
            n,
            sliceCount:     Math.ceil(n / 4),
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
                options.onColorModeChanged(!!(state?.active), state);
            }
            if (reinitOnLayoutChange && !loading && diff && (diff.activeChanged || diff.layerCountChanged || diff.cosetsChanged)) {
                mSimCtx.requestReinit?.();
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

    function init(glCtx, simCtx) {
        mGLCtx = glCtx;
        if (simCtx) mSimCtx = simCtx;
        initFragments(sphFragments);
        mGroupDataSampler = DataPacking.createGroupDataSampler(glCtx.gl);
        mPermFoldState.init(glCtx.gl);
        if (mGroup) uploadGroupData();
        syncColorContext(false);
    }

    function getRequiredPrograms() {
        if (!mConfig.enabled) return [];
        return [
            { builder: SPH_programs, name: 'sphFoldLut',            label: 'SPH Fold LUT',       weight: 1, expectedMs: 170 },
            { builder: SPH_programs, name: 'sphSymParticles',       label: 'SPH Particle Sym',   weight: 1, expectedMs: 120 },
            { builder: SPH_programs, name: 'sphSymParticlesDirect', label: 'SPH Direct Fold',    weight: 1, expectedMs: 150 },
        ];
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

    function process(_buffer, _time, simCtx, _which = 'particles') {
        if (!mConfig.enabled) return;
        if (!mGLCtx || !mGroup || !mGroupDataSampler) return;
        if (mGroupDirty) uploadGroupData();

        const ctx = simCtx || mSimCtx;
        const particles = ctx?.getParticlesBuffer?.();
        if (!particles) return;

        const gl = mGLCtx.gl;
        const cs = ctx?.getColorSymState?.() || null;
        const permSize = cs?.active ? cs.n : 1;
        const permUni = mPermFoldState.prepare({
            gl,
            group:          mGroup,
            fastFoldPlan:   mFastFoldPlan,
            generatorPerms: cs?.active ? cs.generatorPerms : [],
            permSize,
            useOrbit:       false,
        });

        const lutIters = (mConfig.symIterations > 0) ? Math.max(48, mConfig.symIterations | 0) : 0;
        const permKey = cs?.active ? `p${cs.n}:${cs.placedCosets || cs.cosets}` : 'single';
        const lut = (typeof ctx.ensureFoldLut === 'function')
            ? ctx.ensureFoldLut({
                groupDataSampler: mGroupDataSampler,
                permUni,
                iterations:       lutIters,
                groupKey:         `g${mGroupVersion}`,
                permKey,
            })
            : null;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, particles.width, particles.height);

        if (lut) {
            const prog = SPH_programs.getProgram(gl, 'sphSymParticles');
            if (!prog) return;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:   particles.height / particles.width,
                uParticles: particles.read.texture,
                uFoldGeom:  lut.geomTex,
                uFoldFrame: lut.frameTex,
                uFoldPerm:  lut.permTex,
                uPermSize:  permSize,
            });
            prog.blit(particles.write);
            particles.swap();
        } else {
            const prog = SPH_programs.getProgram(gl, 'sphSymParticlesDirect');
            if (!prog) return;
            const dummyUint = ctx.getDummyUintTex ? ctx.getDummyUintTex() : null;
            prog.bind();
            prog.setUniforms({
                ...WORLD_QUAD_UNI,
                u_aspect:         particles.height / particles.width,
                uParticles:       particles.read.texture,
                uGroupData:       mGroupDataSampler,
                uPermData:        permUni.uPermData,
                uPermSize:        permSize,
                uAnchorPerm:      permUni.uAnchorPerm,
                uFastPermEnabled: !!(permUni.uFastPermEnabled && permUni.uFastPermData),
                uFastPermData:    permUni.uFastPermData || dummyUint,
                uIterations:      lutIters,
                uNoFastFold:      false,
            });
            prog.blit(particles.write);
            particles.swap();
        }
    }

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
            enabled:       ParamBool({   obj: mConfig,    key: 'enabled',       name: 'enabled',    tooltip: 'Toggle orbifold particle symmetrization', onChange: oc }),
            symIterations: ParamInt({    obj: mConfig,    key: 'symIterations', min: 0, max: 100, step: 1, name: 'iterations', tooltip: 'Orbifold folding iterations (E^2 wallpaper)', onChange: () => { mSimCtx?.invalidateFoldLut?.(); oc(); } }),
            colorMode:     ParamChoice({ obj: mConfig,    key: 'colorMode',     choice: SPH_COLOR_MODES, name: 'color sym', tooltip: 'off (single species + Q^T) or subgroup (N pure-species IDs, O(1))', onChange: onColorModeChanged }),
            maxIndex:      ch.maxIndex,
            index:         ch.index,
            subgroup:      ch.subgroup,
            cosets:        ch.cosets,
            placement:     ParamInt({    obj: mConfig,    key: 'placement',     min: 0, max: MAX_COLORS_COUNT - 1, step: 1, name: 'placement', tooltip: 'Conjugate subgroup placement on F', onChange: onColorLayoutParam }),
            colorStatus:   ParamString({ obj: mStatusRef, key: 'status',        name: 'status', tooltip: 'Active particle species & tangent-frame symmetry status', readOnly: true, serializable: false }),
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
        getName:       () => mIdRef.id || 'SPH symmetrization',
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

export { SPHSymmetrizationWorker };
