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
  sublib ids stand in for them until then.
*/

import {
    ParamGroup,
    ParamChoice,
    ParamString,
    ParamInt,
    DataPacking,
    buildSubgroupDomain,
    subgroupDomainTable,
    packSubgroupDomainToSampler,
    compareSubgroupNames,
    tableUpTo,
    NO_TABLE,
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

const SELECT = '[select]';
const DEFAULT_MAX_INDEX = 8;
const MAX_MAX_INDEX = 24;

/** the uniforms of an item drawn with the renderer's group */
const NO_SUBGROUP_UNIFORMS = { uSubEnabled: false };
/** the uniforms of an item drawn without folding */
const NO_SYMMETRY_UNIFORMS = { uSubEnabled: false, uSymmetry: false };

/** defaults of the serialized config */
export function makeSymmetryConfig() {
    return { type: SYMMETRY_RENDERER, maxIndex: DEFAULT_MAX_INDEX, cosets: '', iterations: 0 };
}

function normalizeCosets(str) {
    return (str || '').trim().split(/\s+/).filter(Boolean).join(' ');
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
    let mTable    = null;    // the group's table cut at the max index, null when there is none
    let mNamer    = null;    // the names of the table's subgroups (SubgroupNames.js)
    let mTableOf  = null;    // the {info, data, maxIndex} mTable was made from
    const mAwaited = new WeakSet();   // the promises of names this item waits for
    let mIndexChoices    = [SELECT];
    let mSubgroupChoices = [SELECT];
    const mUI = { index: SELECT, subgroup: SELECT };   // transient choices

    // ── the table of subgroups ────────────────────────────────────────────────

    function tableInfo() {
        const ip = getInitPar();
        return (ip && ip.groupTables) ? ip.groupTables.current() : NO_TABLE;
    }

    function tableMaxIndex() {
        return Math.min(Math.max(1, config.maxIndex | 0), MAX_MAX_INDEX);
    }

    /** the table follows the group's and the max index; returns the table or null */
    function syncTable() {
        const info = tableInfo();
        const { data, namer } = info;
        const maxIndex = tableMaxIndex();
        if (mTableOf && mTableOf.data === data && mTableOf.maxIndex === maxIndex) return mTable;
        mTableOf = { info, data, maxIndex };
        mTable   = data ? tableUpTo(data, maxIndex) : null;
        mNamer   = namer;
        refreshChoices();
        return mTable;
    }

    /** the names of the index are on their way: the choices follow when they are here */
    function askNames(index) {
        const names = mTableOf.info.ensureNames(index);
        if (mAwaited.has(names)) return;
        mAwaited.add(names);
        names.then(refreshChoices);
    }

    function indexChoiceOf(index) {
        return mIndexChoices.find(c => c !== SELECT && parseInt(c, 10) === index) || SELECT;
    }

    /** the name a subgroup of the table is listed under */
    function subgroupName(s) {
        return mNamer.nameOf(s);
    }

    function subgroupChoicesFor(indexChoice) {
        if (!mTable || indexChoice === SELECT) return [SELECT];
        const index = parseInt(indexChoice, 10);
        const named = mNamer.hasNames(index);
        if (!named) askNames(index);
        const names = mTable.subgroups.filter(s => s.index === index).map(s => subgroupName(s));
        // catalogue names in their order: by type, then by ordinal
        if (named && mNamer.isCatalogue) names.sort(compareSubgroupNames);
        return [SELECT, ...names];
    }

    function findEntryByCosets() {
        if (!mTable) return null;
        const cosets = normalizeCosets(config.cosets);
        return cosets ? mTable.subgroups.find(s => normalizeCosets(s.cosets) === cosets) || null : null;
    }

    /** the choices follow the table and the current cosets */
    function refreshChoices() {
        mIndexChoices = [SELECT, ...(mTable ? mTable.countPerIndex.map(c => `${c.index}(${c.count})`) : [])];
        const entry = findEntryByCosets();
        mUI.index = entry ? indexChoiceOf(entry.index) : SELECT;
        mSubgroupChoices = subgroupChoicesFor(mUI.index);
        mUI.subgroup = entry ? subgroupName(entry) : SELECT;
        if (mParams) {
            mParams.index.updateChoices(mIndexChoices);
            mParams.subgroup.updateChoices(mSubgroupChoices);
            mParams.index.updateDisplay();
            mParams.subgroup.updateDisplay();
        }
    }

    // ── param handlers ────────────────────────────────────────────────────────

    function onTypeChanged() {
        if (config.type === SYMMETRY_SUBGROUP) syncTable();
        mDirty = true;
        onChange();
    }

    function onMaxIndexChanged() {
        if (config.type === SYMMETRY_SUBGROUP) syncTable();
    }

    function onIndexChanged() {
        mSubgroupChoices = subgroupChoicesFor(mUI.index);
        if (mParams) mParams.subgroup.updateChoices(mSubgroupChoices);
        mUI.subgroup = mSubgroupChoices.find(c => c !== SELECT) || SELECT;
        if (mParams) mParams.subgroup.updateDisplay();
        applySubgroupChoice();
    }

    function onSubgroupChanged() {
        applySubgroupChoice();
    }

    /** the chosen subgroup of the table becomes the cosets */
    function applySubgroupChoice() {
        if (!mTable || mUI.subgroup === SELECT) return;
        const entry = mNamer.entryByName(mUI.subgroup);
        if (!entry) return;
        setCosets(entry.cosets);
    }

    function onCosetsChanged() {
        setCosets(config.cosets);
    }

    function setCosets(cosets) {
        const norm = normalizeCosets(cosets);
        const changed = (norm !== normalizeCosets(config.cosets)) || mDirty === false;
        config.cosets = norm;
        if (mParams) mParams.cosets.updateDisplay();
        if (mTable) {
            const entry = findEntryByCosets();
            mUI.index    = entry ? indexChoiceOf(entry.index) : SELECT;
            mSubgroupChoices = subgroupChoicesFor(mUI.index);
            mUI.subgroup = entry ? subgroupName(entry) : SELECT;
            if (mParams) {
                mParams.subgroup.updateChoices(mSubgroupChoices);
                mParams.index.updateDisplay();
                mParams.subgroup.updateDisplay();
            }
        }
        mDirty = true;
        if (changed) onChange();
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
        if (config.type === SYMMETRY_SUBGROUP) syncTable();
    }

    /** the message of SubgroupTables.js: the table of the group is ready, or there is none */
    function onPresentationChanged() {
        if (config.type === SYMMETRY_SUBGROUP) syncTable();
    }

    function init(par) {
        const ctx = getGLCtx();
        if (ctx && !mSampler) mSampler = DataPacking.createGroupDataSampler(ctx.gl);
        mDirty = true;
    }

    // ── params ────────────────────────────────────────────────────────────────

    function makeParams() {
        if (!mParams) {
            mParams = {
                type:     ParamChoice({ obj: config, key: 'type', choice: SYMMETRY_TYPES, onChange: onTypeChanged }),
                maxIndex: ParamInt({ obj: config, key: 'maxIndex', min: 1, max: MAX_MAX_INDEX, onChange: onMaxIndexChanged }),
                index:    ParamChoice({ obj: mUI, key: 'index', choice: mIndexChoices, serializable: false, onChange: onIndexChanged }),
                subgroup: ParamChoice({ obj: mUI, key: 'subgroup', choice: mSubgroupChoices, serializable: false, onChange: onSubgroupChanged }),
                cosets:   ParamString({ obj: config, key: 'cosets', onChange: onCosetsChanged }),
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
        getTable:    () => mTable,
        getNamer:    () => mNamer,
        getChoices:  () => ({ index: mUI.index, subgroup: mUI.subgroup, indices: mIndexChoices.slice(), subgroups: mSubgroupChoices.slice() }),
        setIndex:    (choice) => { mUI.index = choice; onIndexChanged(); },
        setSubgroup: (choice) => { mUI.subgroup = choice; onSubgroupChanged(); },
        get usesSubgroup() { return config.type === SYMMETRY_SUBGROUP; },
    };
}
