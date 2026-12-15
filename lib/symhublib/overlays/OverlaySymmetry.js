/*
  OverlaySymmetry.js — the symmetry an overlay item is drawn with: the
  renderer's group, or a finite index subgroup of it.

  The items drawn from group data (fundamental domain, tiling, generators, the
  folding of isolines and limit set) may use, instead of the renderer's group
  G, a subgroup H given by its coset table: the sublib string 'acb bca cab',
  one permutation per generator of G.  The fundamental domain of H is built
  with buildSubgroupDomain() from the renderer's transformed group (the group
  render() receives) as a union of cells of G's domain, which is frequently
  not convex.  The shaders keep working with G (uGroupData) and get the cells
  and the class table of the union in the item's own sampler (uSubData, see
  packSubgroupDomain() and lib/shaders/overlay_subgroup.glsl.mjs): a point is
  folded into G's domain and mapped into the cell of H's domain it belongs to,
  and the domain of H is drawn as the union of its cells.  A table which does
  not give a usable domain leaves the item on the renderer's group, with a
  warning.

  Serialized under the item's `symmetry` key:

     { type: 'renderer' | 'subgroup' | 'none', maxIndex: 8, cosets: '', iterations: 0 }

  Since 2026-11-09 (docs/per_layer_symmetry_plan.md) the symmetry is switched per
  layer; an overlay's items decide for themselves, as the overlay layer has no
  switch: 'none' draws the item once, unfolded. iterations: the steps of the
  folding of the item (the tiling's reach), 0 for the renderer's count.

  The index and subgroup choices of the folder are a convenience over the
  table of subgroups of the current group (init par.groupTables, see
  SubgroupTables.js: one table for everybody, calculated in a worker when the
  presentation changes, cut here at maxIndex); they are not serialized,
  `cosets` is.  Without a presentation the table stays empty and `cosets` is
  typed by hand, and so it is while the table is being calculated.  The
  subgroups are listed under the names of the colour group catalogue
  (SubgroupNames.js: G/H[n]#k for a wallpaper group, the sublib ids otherwise).
  Those of an index come when it is first listed, from a worker, and the
  sublib ids stand in for them until then.  The chooser is the shared part
  SubgroupChooser.js (SymChaos's colour symmetry chooses its subgroup with it).
*/

import {
    ParamGroup,
    ParamChoice,
    ParamInt,
    DataPacking,
    buildSubgroupDomain,
    subgroupDomainTable,
    packSubgroupDomainToSampler,
    makeSubgroupChooser,
    normalizeCosets,
    SUBGROUP_MAX_MAX_INDEX,
    buildFastFoldPlan,
    packSubgroupFastPerms,
    createFastPermTexture,
    uploadFastPermTexture,
} from '../modules.js';

const MYNAME = 'OverlaySymmetry';
const DEBUG = false;

export const SYMMETRY_RENDERER = 'renderer';
export const SYMMETRY_SUBGROUP = 'subgroup';
export const SYMMETRY_NONE = 'none';
export const SYMMETRY_TYPES = [SYMMETRY_RENDERER, SYMMETRY_SUBGROUP, SYMMETRY_NONE];

const DEFAULT_MAX_INDEX = 8;

/** the uniforms of an item drawn with the renderer's group */
const NO_SUBGROUP_UNIFORMS = { uSubEnabled: false };
/** the uniforms of an item drawn without folding */
const NO_SYMMETRY_UNIFORMS = { uSubEnabled: false, uSymmetry: false };

/** defaults of the serialized config */
export function makeSymmetryConfig() {
    return { type: SYMMETRY_RENDERER, maxIndex: DEFAULT_MAX_INDEX, cosets: '', iterations: 0 };
}

/**
 * @param {object}   arg
 * @param {object}   arg.config      the item's config.symmetry object
 * @param {Function} arg.onChange    repaint request
 * @param {Function} arg.getInitPar  () => the init arguments of the item (null before init)
 * @param {Function} arg.getGLCtx    () => the GL context (null before init)
 */
export function makeOverlaySymmetry({ config, onChange, getInitPar, getGLCtx }) {

    let mParams   = null;
    let mSampler  = null;    // the item's sampler: the packed subgroup domain
    let mFastSubTex   = null;
    let mFastSubValid = false;
    let mFastSubOf    = null;
    let mDomain   = null;    // the subgroup domain (SubgroupDomain.js), null when the renderer's group is used
    let mNext     = null;    // its class table, next[class][side], for the view anchor's class
    const mAnchorCache = {};
    let mLastG    = null;    // the renderer's group the domain was built from
    let mDirty    = true;    // the domain has to be rebuilt

    // ── the table of subgroups: the shared chooser ────────────────────────────

    const mChooser = makeSubgroupChooser({
        config,
        getGroupTables: () => { const ip = getInitPar(); return (ip && ip.groupTables) || null; },
        isActive: () => config.type === SYMMETRY_SUBGROUP,
        // new cosets: the domain is rebuilt on the next frame, which is asked for when
        // they differ or the domain of the old ones was built already
        onCosetsChanged: (differs) => {
            const changed = differs || mDirty === false;
            mDirty = true;
            if (changed) onChange();
        },
        maxMaxIndex: SUBGROUP_MAX_MAX_INDEX,
    });

    // ── param handlers ────────────────────────────────────────────────────────

    function onTypeChanged() {
        if (config.type === SYMMETRY_SUBGROUP) mChooser.syncTable();
        mDirty = true;
        onChange();
    }

    // ── the domain of the subgroup ────────────────────────────────────────────

    /**
     * Build the domain of H from the renderer's (transformed) group and pack it into the sampler.
     * @param {object} group  the renderer's group
     */
    function rebuild(group) {
        mLastG = group;
        mDirty = false;
        mDomain = null;
        mNext = null;
        const cosets = normalizeCosets(config.cosets);
        if (!group || !cosets) return;
        try {
            mDomain = buildSubgroupDomain({ group, cosets });
            if (DEBUG) console.log(`${MYNAME}: subgroup of index ${mDomain.n}, ${mDomain.simplyConnected ? 'simply connected' : 'with holes'}`);
        } catch (e) {
            console.warn(`${MYNAME}: no subgroup for cosets '${cosets}': ${e.message}`);
            mDomain = null;
        }
        if (mDomain) mNext = subgroupDomainTable(mDomain).next;
        mFastSubOf = null;
        mFastSubValid = false;
        const ctx = getGLCtx();
        if (mDomain && mSampler && ctx) packSubgroupDomainToSampler(ctx.gl, mSampler, mDomain);
    }

    function updateFastSubData(gl, group, plan) {
        const p = plan || (group ? buildFastFoldPlan(group) : null);
        if (mFastSubOf && mFastSubOf.plan === p && mFastSubOf.next === mNext) return;
        mFastSubOf = { plan: p, next: mNext };
        if (!mFastSubTex) mFastSubTex = createFastPermTexture(gl);
        const packed = packSubgroupFastPerms(p, mNext);
        mFastSubValid = packed.valid;
        if (packed.valid) uploadFastPermTexture(gl, mFastSubTex, packed);
    }

    /**
     * Uniforms of the item's symmetry, set after renderUni: the subgroup domain
     * in the item's own sampler when a subgroup is in use, the flag alone otherwise.
     * @param {object} par  the render arguments (par.group is the renderer's group)
     */
    function getUniforms(par) {
        if (config.type === SYMMETRY_NONE) return NO_SYMMETRY_UNIFORMS;
        // its own count of folding steps over the renderer's: a patch of tiles around
        // the fundamental domain, so the folding starts there and not at the view anchor
        const iter = config.iterations > 0 ? { uIterations: config.iterations, uAnchorEnabled: false, uNoFastFold: true } : null;
        if (config.type !== SYMMETRY_SUBGROUP) return iter ? { ...NO_SUBGROUP_UNIFORMS, ...iter } : NO_SUBGROUP_UNIFORMS;
        const ctx = getGLCtx();
        if (!mSampler && ctx) mSampler = DataPacking.createGroupDataSampler(ctx.gl);
        if (mDirty || par.group !== mLastG) rebuild(par.group);
        if (mDomain && mSampler && ctx) updateFastSubData(ctx.gl, par.group, par.fastFoldPlan);
        // the class of the view anchor's cell: subFold starts there
        const cls = (!iter && par.anchor && mNext) ? par.anchor.foldClass(mAnchorCache, mNext) : 0;
        const sub = (mDomain && mSampler)
            ? { uSubEnabled: true, uSubData: mSampler, uAnchorClass: cls, uFastSubEnabled: mFastSubValid, ...(mFastSubTex ? { uFastSubPermData: mFastSubTex } : {}) }
            : NO_SUBGROUP_UNIFORMS;
        return iter ? { ...sub, ...iter } : sub;
    }

    /** the renderer's group changed: the domain is rebuilt on the next frame */
    function onGroupChanged() {
        mDirty = true;
        mChooser.onGroupChanged();
    }

    /** the message of SubgroupTables.js: the table of the group is ready, or there is none */
    function onPresentationChanged() {
        mChooser.onPresentationChanged();
    }

    function init(par) {
        const ctx = getGLCtx();
        if (ctx && !mSampler) mSampler = DataPacking.createGroupDataSampler(ctx.gl);
        mDirty = true;
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        if (!mParams) {
            const cp = mChooser.params;
            mParams = {
                type:     ParamChoice({ obj: config, key: 'type', choice: SYMMETRY_TYPES, onChange: onTypeChanged }),
                maxIndex: cp.maxIndex,
                index:    cp.index,
                subgroup: cp.subgroup,
                cosets:   cp.cosets,
                iterations: ParamInt({ obj: config, key: 'iterations', min: 0, max: 1000, step: 1, onChange: onChange }),
            };
        }
        return ParamGroup({ name: 'symmetry', params: mParams });
    }

    return {
        makeParams,
        init,
        getUniforms,
        onGroupChanged,
        onPresentationChanged,
        rebuild,
        getDomain:   () => mDomain,
        getTable:    mChooser.getTable,
        getNamer:    mChooser.getNamer,
        getStatus:   mChooser.getStatus,
        statusMenu:  mChooser.statusMenu,
        recalculate: mChooser.recalculate,
        getChoices:  mChooser.getChoices,
        setIndex:    mChooser.setIndex,
        setSubgroup: mChooser.setSubgroup,
        get usesSubgroup() { return config.type === SYMMETRY_SUBGROUP; },
    };
}
