/*
  SubgroupChooser.js — unified subgroup chooser over the renderer's shared table of
  subgroups (SubgroupTables.js), shared by all four subgroup consumers:
    - Color Images (VisualizationColorSym via Subgroups.js)
    - Color Tiles  (VisualizationColorTiles via Subgroups.js)
    - Overlay items (OverlaySymmetry.js)
    - SymChaos colour symmetry (IteratedAttractors.js / AttractorPanel.js)

  A finite index subgroup H of the group drawn G is stored in canonical sublib `cosets`
  form ('acb bca cab', one permutation per generator of G, words acting left to right).

  Two ownership modes, one engine:
    1. Owner-config mode (OverlaySymmetry, IteratedAttractors):
       `config` holds `{ maxIndex, cosets }`. The chooser creates `{ status, maxIndex,
       index, subgroup, cosets }`; only `maxIndex` and `cosets` are serializable.
       `isActive()` guards table lookup so inactive owners never wake a worker.
    2. External-cosets / colour-layer mode (Subgroups.js):
       The layer owns its own `cosets` param (`getCosetsParam`), while `config` holds
       `{ maxIndex, subgroup }` (`saveSubgroup: true`, `followGroup: true`). On a group
       change (e.g. another fundamental domain of the same wallpaper group), a subgroup
       picked by its catalogue name (G/H[n]#k) follows the group to its new generators.

  All consumers share:
    - conjugacy-aware `cosetsOnly` lookup (recognizes relabeled cosets while telling
      chiral pairs H vs H* apart),
    - `checkCosets` fit marks on the cosets input,
    - async catalogue-name resolution (SubgroupNameJobs.js),
    - status summary and menu commands: Load table… (JSON), Use the group's table,
      Copy presentation, and Recalculate.
*/

import {
    ParamChoice,
    ParamInt,
    ParamString,
    ParamMenu,
    openFile,
    createPromptDialog,
    writeClipboardText,
    findByPermutations,
    makeSubgroupNamer,
    compareSubgroupNames,
    DEFAULT_MAX_INDEX,
    MAX_MAX_INDEX,
    clampMaxIndex,
    presentationText,
    tableUpTo,
    checkCosets,
    NO_TABLE,
} from './modules.js';

const MYNAME = 'SubgroupChooser';

/** the choice of nothing, in both lists */
export const SUBGROUP_SELECT = '[select]';
/** the largest index the table is calculated to (SubgroupTables.js) and listed to */
export const SUBGROUP_MAX_MAX_INDEX = MAX_MAX_INDEX;

const SELECT = SUBGROUP_SELECT;

// one dialog shared by all choosers
let sPrompt = null;
function getPrompt() {
    if (!sPrompt) sPrompt = createPromptDialog();
    return sPrompt;
}

const wordsOf = (str) => String(str).trim().split(/\s+/).length;

/** the coset string with single spaces between the permutations, '' for none */
export function normalizeCosets(str) {
    return String(str || '').trim().split(/[\s,]+/).filter(Boolean).join(' ');
}

/**
 * @param {object}   arg
 * @param {object}   arg.config               owner config: `{ maxIndex, cosets }` (or `{ maxIndex, subgroup }` with `getCosetsParam`)
 * @param {Function} [arg.getGroupTables]     () => makeGroupTables() of the renderer, or null
 * @param {Function} [arg.isActive]           () => boolean, is a subgroup in use now (default: always)
 * @param {Function} [arg.getCosetsParam]     () => external ParamString for cosets (colour layers)
 * @param {Function} [arg.onCosetsChanged]    (differs) => void (owner-config mode)
 * @param {Function} [arg.onApplyEntry]       (entry) => void, after applying a subgroup entry to cosets
 * @param {Function} [arg.onMaxIndexChanged]  () => void, after the lists followed maxIndex
 * @param {Function} [arg.onChange]           () => void, repaint/change notification
 * @param {number}   [arg.maxMaxIndex]        largest max index (default MAX_MAX_INDEX = 24)
 * @param {object}   [arg.names]              display names `{ maxIndex, index, subgroup, cosets }`
 * @param {boolean}  [arg.followGroup=false]  follow catalogue name across domain/group changes
 * @param {boolean}  [arg.saveSubgroup=false] serialize `subgroup` on `config.subgroup`
 */
export function makeSubgroupChooser(arg = {}) {

    const config = arg.config;
    const getGroupTables = arg.getGroupTables || (() => null);
    const isActive = arg.isActive || (() => true);
    const getCosetsParam = arg.getCosetsParam || null;
    const onCosetsChanged = arg.onCosetsChanged || (() => {});
    const onApplyEntry = arg.onApplyEntry || null;
    const onMaxIndexChanged = arg.onMaxIndexChanged || null;
    const onChange = arg.onChange || null;
    const maxMaxIndex = Number.isFinite(arg.maxMaxIndex) ? arg.maxMaxIndex : SUBGROUP_MAX_MAX_INDEX;
    const names = arg.names || {};
    const followGroup = !!arg.followGroup;
    const saveSubgroup = !!arg.saveSubgroup;

    if (saveSubgroup && config.subgroup === undefined) config.subgroup = SELECT;
    const mSubgroupStore = saveSubgroup ? config : { subgroup: SELECT };
    const mUI = { index: SELECT };

    let mIndexChoices = [SELECT];
    let mSubgroupChoices = [SELECT];
    // a table read from a JSON file, independent of the group drawn:
    // { data, namer, pres: null, file, info: null, key: null }
    let mFile = null;
    // the active table cut at maxIndex: { info, maxIndex, data, namer, pres, key }
    let mOffer = null;
    // the last SubgroupTables info shown
    let mShown = null;
    // key of the group the current cosets go with (used by followGroup); undefined until
    // a table of the group has arrived for externally-typed or document-loaded cosets
    let mPermsKey;
    // a document is loading: its group arrives after its layers
    let mWaiting = false;
    // guard while writing an entry's cosets to an external cosets param
    let mApplying = false;
    // subgroup picked before its index's catalogue names arrived: { info, entry }
    let mUnnamed = null;
    // takeTable() is waiting for names to arrive
    let mTakeWaits = false;
    // promises of ensureNames() already subscribed
    const mAwaited = new WeakSet();
    // last normalized cosets seen (owner-config mode `differs` check)
    let mLast = getCosetsParam ? '' : normalizeCosets(config.cosets);

    // ── helpers ───────────────────────────────────────────────────────────────

    function groupTable() {
        const tables = getGroupTables();
        return tables ? tables.current() : NO_TABLE;
    }

    function cosetsParam() {
        return getCosetsParam ? getCosetsParam() : params.cosets;
    }

    function currentCosets() {
        if (getCosetsParam) {
            const p = getCosetsParam();
            return p ? p.getValue() : '';
        }
        return config.cosets || '';
    }

    function tableMaxIndex() {
        const clamped = clampMaxIndex(config.maxIndex);
        return Math.min(clamped, maxMaxIndex);
    }

    /** compute the active cut table for `info` without mutating unrelated state */
    function computeOffer(info) {
        if (mFile) return mFile;
        if (mWaiting) return null;
        if (!info || info.state !== 'ready') return null;
        const maxIdx = tableMaxIndex();
        if (mOffer && mOffer.info === info && mOffer.maxIndex === maxIdx) return mOffer;
        return {
            info,
            maxIndex: maxIdx,
            data:     tableUpTo(info.data, maxIdx),
            namer:    info.namer,
            pres:     info.pres,
            key:      info.key,
        };
    }

    /** what the status row says: { state, text } */
    function tableStatus(info) {
        if (mFile) return { state: 'file', text: mFile.file };
        if (!info || info.state === 'none') return { state: 'none', text: 'no presentation' };
        if (info.state === 'failed') return { state: 'failed', text: 'no table' };
        const table = computeOffer(info);
        if (!table) return { state: 'calculating', text: 'calculating…' };
        const data = table.data;
        const count = data.subgroups.length;
        const name = table.pres && table.pres.name ? `${table.pres.name} · ` : '';
        let text = `${name}${count} to index ${data.maxIndex}`;
        if (data.stats && data.stats.aborted) text += ', stopped, may be incomplete';
        else if (data.nextIndex) text += `, more at ${data.nextIndex}`;
        if (mUI.index !== SELECT && !table.namer.hasNames(parseInt(mUI.index, 10))) text += ', naming…';
        return { state: 'ready', text };
    }

    function showStatus(info) {
        const { state, text } = tableStatus(info);
        const row = params.status;
        const pres = info ? info.pres : null;
        row.setName(text);
        row.setTitle([pres ? (pres.label || pres.name) : '', presentationText(pres), text, info && info.error]
            .filter(Boolean).join('\n'));
        row.setAttention(state === 'failed');
    }

    /** update the checkCosets fit mark on the cosets param row */
    function showCheck(pres) {
        const p = cosetsParam();
        if (!p || !p.setMark) return;
        const result = checkCosets(pres, p.getValue());
        p.setMark(result.ok ? null : result.reason);
    }

    // ── choices & async naming ────────────────────────────────────────────────

    function nameOf(entry) {
        if (!entry) return '';
        if (mOffer && mOffer.namer) return mOffer.namer.nameOf(entry);
        return String(entry.subgroup || '');
    }

    function askNames(info, index) {
        if (!info || !info.ensureNames) return;
        const promise = info.ensureNames(index);
        if (mAwaited.has(promise)) return;
        mAwaited.add(promise);
        promise.then(onNames);
    }

    /** record the selected entry (under its sublib id until its index's names arrive) */
    function select(table, entry) {
        mSubgroupStore.subgroup = (table && entry) ? table.namer.nameOf(entry) : SELECT;
        mUnnamed = null;
        if (table && entry && !table.namer.hasNames(entry.index)) {
            mUnnamed = { info: table.info, entry };
            askNames(table.info, entry.index);
        }
    }

    /**
     * whether the selected subgroup still waits for catalogue names — from the table
     * it was picked in (mUnnamed) or in `table` whose index is not yet named
     */
    function nameComing(table) {
        if (mUnnamed) {
            const { info, entry } = mUnnamed;
            if (info && !info.namer.hasNames(entry.index)) {
                askNames(info, entry.index);
                return true;
            }
            mUnnamed = null;
            if (info) mSubgroupStore.subgroup = info.namer.nameOf(entry);
        }
        if (!table) return false;
        const index = table.namer.indexOfName(mSubgroupStore.subgroup);
        if (index === null || index > table.data.maxIndex || table.namer.hasNames(index)) return false;
        askNames(table.info, index);
        return true;
    }

    /** entry listed under `name` (catalogue name or sublib id) within `table` */
    function findSubgroup(table, name) {
        if (!table || !name || name === SELECT) return null;
        if (mUnnamed && mUnnamed.info !== table.info) return null;
        const entry = table.namer.entryByName(name);
        return (entry && !(Number(entry.index) > table.data.maxIndex)) ? entry : null;
    }

    /** entry matching `cosets` in `table`: exact canonical cosets, then up to conjugacy */
    function entryOfCosets(table, cosets) {
        if (!table) return null;
        const norm = normalizeCosets(cosets);
        if (!norm || !checkCosets(null, norm).ok) return null;
        const first = table.data.subgroups[0];
        if (!first || wordsOf(norm) !== wordsOf(first.cosets)) return null;
        try {
            return findByPermutations(table.data, norm, { cosetsOnly: true }) ||
                   findByPermutations(table.data, norm, { upToConjugacy: true, cosetsOnly: true });
        } catch (e) {
            return null;
        }
    }

    function indexChoicesOf(data) {
        if (Array.isArray(data.countPerIndex)) {
            return [SELECT, ...data.countPerIndex.map(c => `${c.index}(${c.count})`)];
        }
        const counts = new Map();
        for (const s of data.subgroups) counts.set(Number(s.index), (counts.get(Number(s.index)) || 0) + 1);
        return [SELECT, ...[...counts.keys()].sort((a, b) => a - b).map(i => `${i}(${counts.get(i)})`)];
    }

    function indexChoiceOf(index) {
        return mIndexChoices.find(c => c !== SELECT && parseInt(c, 10) === Number(index)) || SELECT;
    }

    function subgroupChoicesFor(table, indexChoice) {
        if (!table || indexChoice === SELECT) return [SELECT];
        const index = parseInt(indexChoice, 10);
        const named = table.namer.hasNames(index);
        if (!named) askNames(table.info, index);
        const list = table.data.subgroups.filter(s => Number(s.index) === index).map(s => table.namer.nameOf(s));
        // catalogue names in their order: by type, then by ordinal
        if (named && table.namer.isCatalogue) list.sort(compareSubgroupNames);
        return [SELECT, ...list];
    }

    /** update index and subgroup choice lists from `table` and current selection */
    function showChoices(table) {
        if (table) {
            mIndexChoices = indexChoicesOf(table.data);
            const coming = nameComing(table);
            const entry = findSubgroup(table, mSubgroupStore.subgroup);
            if (entry) {
                select(table, entry);
                mUI.index = indexChoiceOf(entry.index);
            } else if (coming) {
                const index = table.namer.indexOfName(mSubgroupStore.subgroup);
                mUI.index = (index === null) ? SELECT : indexChoiceOf(index);
            } else {
                select(table, null);
                if (!mIndexChoices.includes(mUI.index)) mUI.index = SELECT;
            }
            mSubgroupChoices = subgroupChoicesFor(table, mUI.index);
            if (!mSubgroupChoices.includes(mSubgroupStore.subgroup)) mSubgroupChoices.push(mSubgroupStore.subgroup);
        } else {
            mIndexChoices = [SELECT];
            mUI.index = SELECT;
            if (!saveSubgroup) mSubgroupStore.subgroup = SELECT;
            mSubgroupChoices = (mSubgroupStore.subgroup === SELECT) ? [SELECT] : [SELECT, mSubgroupStore.subgroup];
        }
        // the values are in the lists: updateChoices() would change them otherwise
        params.index.updateChoices(mIndexChoices);
        params.subgroup.updateChoices(mSubgroupChoices);
        params.index.updateDisplay();
        params.subgroup.updateDisplay();
    }

    /** refresh choices, status row, and fit mark from `info` */
    function refresh(info = groupTable()) {
        mShown = info;
        mOffer = computeOffer(info);
        showChoices(mOffer);
        showStatus(info);
        showCheck(info ? info.pres : null);
    }

    // ── applying a picked or followed entry ───────────────────────────────────

    function applyEntry(table, entry) {
        if (!table || !entry) return;
        select(table, entry);
        mPermsKey = table.key;
        if (getCosetsParam) {
            const p = getCosetsParam();
            if (!p) return;
            mApplying = true;
            try {
                p.setValue(entry.cosets);
                if (onApplyEntry) onApplyEntry(entry);
            } finally {
                mApplying = false;
            }
        } else {
            setCosets(entry.cosets, entry);
            if (onApplyEntry) onApplyEntry(entry);
        }
    }

    // ── table arrival & following ─────────────────────────────────────────────

    function takeTable() {
        const table = mFile ? null : mOffer;
        if (!table) return;
        if (!followGroup) {
            const found = entryOfCosets(table, currentCosets());
            select(table, found);
            return;
        }
        const changed = mPermsKey !== undefined && mPermsKey !== table.key;
        if (!changed) mPermsKey = table.key;
        mTakeWaits = nameComing(table);   // onNames() comes back here
        if (mTakeWaits) return;
        mPermsKey = table.key;
        const cosets = currentCosets();
        const found = entryOfCosets(table, cosets);
        const named = (table.namer.indexOfName(mSubgroupStore.subgroup) === null)
            ? null : findSubgroup(table, mSubgroupStore.subgroup);
        const entry = (changed && named) || found || named;
        select(table, entry);
        if (!entry || !changed) return;
        const same = found && found.subgroup === entry.subgroup;
        if (!same || !checkCosets(table.pres, cosets).ok) applyEntry(table, entry);
    }

    /** sync table, match/follow selection, and refresh UI; returns the cut table data or null */
    function syncTable() {
        const info = groupTable();
        mOffer = computeOffer(info);
        takeTable();
        refresh(info);
        return mOffer ? mOffer.data : null;
    }

    /** names arrived from the worker: fill in lists and resume any waiting takeTable() */
    function onNames() {
        if (!isActive() && !mFile) return;
        const prev = currentCosets();
        if (mTakeWaits || (!followGroup && mOffer && !mFile)) takeTable();
        refresh(mFile ? mShown : groupTable());
        if (currentCosets() !== prev && onChange) onChange();
    }

    /** document finished loading: its group is now drawn */
    function endWaiting() {
        if (!mWaiting) return;
        mWaiting = false;
        syncTable();
    }

    // ── param handlers ────────────────────────────────────────────────────────

    function onMaxIndexParam() {
        if (isActive()) syncTable();
        if (onMaxIndexChanged) onMaxIndexChanged();
        if (onChange) onChange();
    }

    function onIndexChanged() {
        mSubgroupChoices = subgroupChoicesFor(mOffer, mUI.index);
        mSubgroupStore.subgroup = mSubgroupChoices.find(c => c !== SELECT) || SELECT;
        params.subgroup.updateChoices(mSubgroupChoices);
        params.subgroup.updateDisplay();
        onSubgroupChanged();
    }

    function onSubgroupChanged() {
        const entry = findSubgroup(mOffer, mSubgroupStore.subgroup);
        if (entry) applyEntry(mOffer, entry);
        if (isActive()) showStatus(mFile ? mShown : groupTable());
        if (onChange) onChange();
    }

    function onCosetsParam() {
        setCosets(config.cosets);
    }

    /** owner-config mode: normalize and store cosets, sync selection and fit mark */
    function setCosets(cosets, knownEntry = undefined) {
        if (getCosetsParam) {
            const p = getCosetsParam();
            if (p) p.setValue(cosets);
            return;
        }
        const norm = normalizeCosets(cosets);
        const differs = norm !== mLast;
        mLast = norm;
        config.cosets = norm;
        params.cosets.updateDisplay();
        if (mOffer) {
            const entry = (knownEntry !== undefined) ? knownEntry : entryOfCosets(mOffer, norm);
            select(mOffer, entry);
            showChoices(mOffer);
        }
        if (isActive()) {
            const info = mFile ? mShown : (mOffer ? mOffer.info : groupTable());
            showCheck(info ? info.pres : null);
        }
        onCosetsChanged(differs);
    }

    /** external-cosets mode: layer's cosets changed (typed or document load) */
    function onExternalCosetsChanged() {
        const info = groupTable();
        showCheck(info.pres);
        if (mApplying) return;
        mPermsKey = undefined;
        mTakeWaits = false;
        const table = mOffer;
        select(table, entryOfCosets(table, currentCosets()));
        showChoices(table);
    }

    // ── commands (status menu) ────────────────────────────────────────────────

    function recalculate() {
        const tables = getGroupTables();
        if (tables) tables.recalculate();
        refresh();
    }

    function useGroupTable() {
        mFile = null;
        if (isActive()) syncTable();
        else refresh(NO_TABLE);
        if (onChange) onChange();
    }

    async function loadTable() {
        const file = await openFile([{ description: 'JSON Files', accept: { 'application/json': ['.json'] } }]);
        if (!file) return;
        try {
            const parsed = JSON.parse(await file.text());
            const data = Array.isArray(parsed) ? { subgroups: parsed } : parsed;
            if (!Array.isArray(data.subgroups)) throw new Error('The file has no subgroups.');
            mFile = {
                data,
                pres:  null,
                file:  file.name,
                info:  null,
                key:   null,
                namer: makeSubgroupNamer({ data, name: data.name }),
            };
            mOffer = mFile;
            mUnnamed = null;
            const kept = entryOfCosets(mFile, currentCosets());
            const entry = kept || (saveSubgroup ? findSubgroup(mFile, mSubgroupStore.subgroup) : null);
            select(mFile, entry);
            if (entry && !kept) applyEntry(mFile, entry);
            refresh(isActive() ? groupTable() : NO_TABLE);
            if (onChange) onChange();
        } catch (e) {
            console.error(`${MYNAME}: table of ${file.name}:`, e);
            await getPrompt().alert({ title: 'Load table', message: `${file.name}\n\n${e.message}` });
        }
    }

    async function copyPresentation() {
        const text = presentationText(groupTable().pres);
        if (await writeClipboardText(text)) {
            params.status.flash();
            return;
        }
        await getPrompt().prompt({
            title:   'Copy presentation',
            label:   'Presentation:',
            value:   text,
            okLabel: 'Close',
            message: 'The browser did not let this page use the clipboard. Press Ctrl+C to copy the text.',
        });
    }

    function statusMenu() {
        const hasPresentation = groupTable().key !== null;
        const whenNone = 'This group has no presentation';
        return [
            {
                label:  'Load table…',
                action: loadTable,
                title:  'Read a table of subgroups from a JSON file, for a group with no presentation or a table made elsewhere',
            },
            ...(mFile ? [{
                label:  "Use the group's table",
                action: useGroupTable,
                title:  'Back from the table of the file to the table of the group drawn',
            }] : []),
            {
                label:    'Copy presentation',
                disabled: !hasPresentation,
                action:   copyPresentation,
                title:    hasPresentation ? 'Copy the generators and relators of this group as text' : whenNone,
            },
            {
                label:    'Recalculate',
                disabled: !hasPresentation,
                action:   recalculate,
                title:    hasPresentation
                    ? 'Calculate the table again, for a table the clock stopped: a table comes by itself when the group changes'
                    : whenNone,
            },
        ];
    }

    // ── renderer & document lifecycle ─────────────────────────────────────────

    function onGroupChanged() {
        if (!isActive()) return;
        const info = groupTable();
        if (info === mShown) return;
        mOffer = computeOffer(info);
        if (mOffer && !followGroup) takeTable();
        refresh(info);
    }

    function onPresentationChanged() {
        if (!isActive()) return;
        mWaiting = false;
        syncTable();
    }

    function updateCheck() {
        if (!isActive()) return;
        showCheck(groupTable().pres);
    }

    /** called by Subgroups.setParamsMap(params, initialize) for document loads */
    function beginDocumentLoad() {
        mFile = null;
        mPermsKey = undefined;
        mTakeWaits = false;
        mUnnamed = null;
        mWaiting = true;
        mOffer = null;
        queueMicrotask(endWaiting);
    }

    function clearUnnamed() {
        mUnnamed = null;
    }

    // ── params ────────────────────────────────────────────────────────────────

    const params = {
        status: ParamMenu({
            name:    'no table',
            status:  true,
            tooltip: 'Load a table, copy the presentation, recalculate',
            menu:    statusMenu,
        }),
        maxIndex: ParamInt({
            obj:      config,
            key:      'maxIndex',
            name:     names.maxIndex,
            min:      1,
            max:      maxMaxIndex,
            step:     1,
            tooltip:  'Maximum subgroup index',
            onChange: onMaxIndexParam,
        }),
        index: ParamChoice({
            obj:          mUI,
            key:          'index',
            name:         names.index,
            choice:       mIndexChoices,
            serializable: false,
            tooltip:      'Filter by subgroup index',
            onChange:     onIndexChanged,
        }),
        subgroup: ParamChoice({
            obj:          mSubgroupStore,
            key:          'subgroup',
            name:         names.subgroup,
            choice:       mSubgroupChoices,
            serializable: saveSubgroup,
            tooltip:      'Pick subgroup from table',
            onChange:     onSubgroupChanged,
        }),
    };

    if (!getCosetsParam) {
        params.cosets = ParamString({
            obj:      config,
            key:      'cosets',
            name:     names.cosets,
            tooltip:  'Coset generator permutations',
            onChange: onCosetsParam,
        });
    }

    return {
        params,
        syncTable,
        refresh:               () => refresh(groupTable()),
        onGroupChanged,
        onPresentationChanged,
        onExternalCosetsChanged,
        updateCheck,
        beginDocumentLoad,
        clearUnnamed,
        setCosets,
        recalculate,
        loadTable,
        useGroupTable,
        copyPresentation,
        statusMenu,
        getStatus:             () => tableStatus(isActive() ? groupTable() : NO_TABLE),
        getTable:              () => (mOffer ? mOffer.data : null),
        getNamer:              () => (mOffer ? mOffer.namer : null),
        getEntry:              () => entryOfCosets(mOffer, currentCosets()),
        nameOf,
        getChoices:            () => ({
            index:     mUI.index,
            subgroup:  mSubgroupStore.subgroup,
            indices:   mIndexChoices.slice(),
            subgroups: mSubgroupChoices.slice(),
        }),
        setIndex:              (choice) => { mUI.index = choice; onIndexChanged(); },
        setSubgroup:           (choice) => { mSubgroupStore.subgroup = choice; onSubgroupChanged(); },
    };
}
