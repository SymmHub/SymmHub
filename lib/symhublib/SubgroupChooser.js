/*
  SubgroupChooser.js — the choice of a finite index subgroup H of the group drawn G, kept
  as the string of its coset permutations (the sublib string 'acb bca cab', one permutation
  of the cosets for each generator of G), from the table of subgroups of the group
  (SubgroupTables.js). Shared by whoever keeps a subgroup: the symmetry of an overlay item
  (overlays/OverlaySymmetry.js, where it was made first) and SymChaos's colour symmetry
  (apps/attractors, docs/symchaos_color_symmetry_plan.md 5.6, decision D5).

  The owner keeps the saved values in its config, { maxIndex, cosets }. The chooser gives
  four params, which the owner puts where its panel wants them:

    maxIndex   how far the table is listed (saved)
    index      the index and the count of its subgroups, '3(2)' (not saved)
    subgroup   one of the subgroups of the index, under the names of the colour group
               catalogue (SubgroupNames.js: G/H[n]#k for a wallpaper group, the sublib ids
               otherwise) (not saved)
    cosets     the permutations, typed, or set by a choice of the two above (saved)

  The table is the renderer's (makeGroupTables: one table for everybody, calculated in a
  worker when the presentation changes), cut here at maxIndex. It is asked for only while
  the owner uses a subgroup (isActive), so that a page without one never starts a worker.
  While the table is calculated, and for a group without a presentation, nothing is listed
  and the cosets are typed by hand. The names of an index come when it is first listed (a
  worker); the sublib ids stand in for them until then.

    makeSubgroupChooser({ config, getGroupTables, isActive, onCosetsChanged,
                          onMaxIndexChanged, maxMaxIndex, names })
      config             the owner's { maxIndex, cosets }
      getGroupTables     () => the renderer's tables (makeGroupTables()), or null
      isActive           () => is a subgroup in use now (default: always)
      onCosetsChanged    (differs) => void: the cosets were set (a choice, typed, a
                         document); differs: they are not those set the time before
      onMaxIndexChanged  () => void, after the lists followed the max index
      maxMaxIndex        the largest max index (MAX_MAX_INDEX = 24)
      names              the names of the params in a panel, { maxIndex, index, subgroup,
                         cosets }; a param without one shows its key
    ->
      params             { maxIndex, index, subgroup, cosets }
      syncTable()        the lists follow the table of the group drawn and the max index
      onGroupChanged(), onPresentationChanged()
                         the renderer's messages: syncTable() while a subgroup is in use
      setCosets(str)     as a choice does
      getTable(), getNamer(), getEntry() (the table's entry of the cosets, or null),
      nameOf(entry), getChoices(), setIndex(choice), setSubgroup(choice)
*/

import {
    ParamChoice,
    ParamString,
    ParamInt,
    compareSubgroupNames,
    tableUpTo,
    NO_TABLE,
} from './modules.js';

/** the choice of nothing, in both lists */
export const SUBGROUP_SELECT = '[select]';
/** the largest index the table is calculated to (SubgroupTables.js) and listed to */
export const SUBGROUP_MAX_MAX_INDEX = 24;

const SELECT = SUBGROUP_SELECT;

/** the coset string with single spaces between the permutations, '' for none */
export function normalizeCosets(str) {
    return String(str || '').trim().split(/[\s,]+/).filter(Boolean).join(' ');
}

/**
 * @param {object}   arg
 * @param {object}   arg.config               the owner's { maxIndex, cosets }
 * @param {Function} arg.getGroupTables       () => makeGroupTables() of the renderer, or null
 * @param {Function} [arg.isActive]           () => boolean, is a subgroup in use now
 * @param {Function} [arg.onCosetsChanged]    (differs) => void
 * @param {Function} [arg.onMaxIndexChanged]  () => void
 * @param {number}   [arg.maxMaxIndex]
 * @param {object}   [arg.names]              { maxIndex, index, subgroup, cosets }
 */
export function makeSubgroupChooser(arg) {

    const config = arg.config;
    const getGroupTables = arg.getGroupTables || (() => null);
    const isActive = arg.isActive || (() => true);
    const onCosetsChanged = arg.onCosetsChanged || (() => {});
    const onMaxIndexChanged = arg.onMaxIndexChanged || null;
    const maxMaxIndex = Number.isFinite(arg.maxMaxIndex) ? arg.maxMaxIndex : SUBGROUP_MAX_MAX_INDEX;
    const names = arg.names || {};

    let mTable   = null;    // the group's table cut at the max index, null when there is none
    let mNamer   = null;    // the names of the table's subgroups (SubgroupNames.js)
    let mTableOf = null;    // the {info, data, maxIndex} mTable was made from
    const mAwaited = new WeakSet();   // the promises of names the chooser waits for
    let mIndexChoices    = [SELECT];
    let mSubgroupChoices = [SELECT];
    const mUI = { index: SELECT, subgroup: SELECT };   // the choices, not saved
    // the cosets set last: a value typed into the field is in config already
    let mLast = normalizeCosets(config.cosets);

    // ── the table of subgroups ────────────────────────────────────────────────

    function tableInfo() {
        const tables = getGroupTables();
        return tables ? tables.current() : NO_TABLE;
    }

    function tableMaxIndex() {
        return Math.min(Math.max(1, config.maxIndex | 0), maxMaxIndex);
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
    function nameOf(s) {
        return mNamer ? mNamer.nameOf(s) : (s && s.subgroup) || '';
    }

    function subgroupChoicesFor(indexChoice) {
        if (!mTable || indexChoice === SELECT) return [SELECT];
        const index = parseInt(indexChoice, 10);
        const named = mNamer.hasNames(index);
        if (!named) askNames(index);
        const list = mTable.subgroups.filter(s => s.index === index).map(s => nameOf(s));
        // catalogue names in their order: by type, then by ordinal
        if (named && mNamer.isCatalogue) list.sort(compareSubgroupNames);
        return [SELECT, ...list];
    }

    /** the table's entry of the current cosets, null when they are none of its */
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
        mUI.subgroup = entry ? nameOf(entry) : SELECT;
        params.index.updateChoices(mIndexChoices);
        params.subgroup.updateChoices(mSubgroupChoices);
        params.index.updateDisplay();
        params.subgroup.updateDisplay();
    }

    // ── param handlers ────────────────────────────────────────────────────────

    function onMaxIndexParam() {
        if (isActive()) syncTable();
        if (onMaxIndexChanged) onMaxIndexChanged();
    }

    function onIndexChanged() {
        mSubgroupChoices = subgroupChoicesFor(mUI.index);
        params.subgroup.updateChoices(mSubgroupChoices);
        mUI.subgroup = mSubgroupChoices.find(c => c !== SELECT) || SELECT;
        params.subgroup.updateDisplay();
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

    function onCosetsParam() {
        setCosets(config.cosets);
    }

    function setCosets(cosets) {
        const norm = normalizeCosets(cosets);
        const differs = norm !== mLast;
        mLast = norm;
        config.cosets = norm;
        params.cosets.updateDisplay();
        if (mTable) {
            const entry = findEntryByCosets();
            mUI.index    = entry ? indexChoiceOf(entry.index) : SELECT;
            mSubgroupChoices = subgroupChoicesFor(mUI.index);
            mUI.subgroup = entry ? nameOf(entry) : SELECT;
            params.subgroup.updateChoices(mSubgroupChoices);
            params.index.updateDisplay();
            params.subgroup.updateDisplay();
        }
        onCosetsChanged(differs);
    }

    // ── params ────────────────────────────────────────────────────────────────

    const params = {
        maxIndex: ParamInt({    obj: config, key: 'maxIndex', name: names.maxIndex, min: 1, max: maxMaxIndex, onChange: onMaxIndexParam }),
        index:    ParamChoice({ obj: mUI, key: 'index',    name: names.index,    choice: mIndexChoices,    serializable: false, onChange: onIndexChanged }),
        subgroup: ParamChoice({ obj: mUI, key: 'subgroup', name: names.subgroup, choice: mSubgroupChoices, serializable: false, onChange: onSubgroupChanged }),
        cosets:   ParamString({ obj: config, key: 'cosets', name: names.cosets, onChange: onCosetsParam }),
    };

    return {
        params,
        syncTable,
        onGroupChanged:        () => { if (isActive()) syncTable(); },
        onPresentationChanged: () => { if (isActive()) syncTable(); },
        setCosets,
        getTable:    () => mTable,
        getNamer:    () => mNamer,
        getEntry:    () => findEntryByCosets(),
        nameOf,
        getChoices:  () => ({ index: mUI.index, subgroup: mUI.subgroup, indices: mIndexChoices.slice(), subgroups: mSubgroupChoices.slice() }),
        setIndex:    (choice) => { mUI.index = choice; onIndexChanged(); },
        setSubgroup: (choice) => { mUI.subgroup = choice; onSubgroupChanged(); },
    };
}
