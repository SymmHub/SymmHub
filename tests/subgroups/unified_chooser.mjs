/*
  tests/subgroups/unified_chooser.mjs — Phase 3 unified SubgroupChooser tests:
    1. Conjugacy-aware `cosetsOnly` lookup in owner-config mode (relabeled cosets
       and chiral 442/442[5]#1 vs #2 parity between SubgroupChooser and Subgroups)
    2. Automatic `checkCosets` fit marks on `params.cosets` in owner-config mode
       (valid, wrong count, relator violation, empty, domain change)
    3. Status summary (`getStatus`) and commands (`statusMenu`, `recalculate`) across
       SubgroupChooser, OverlaySymmetry, and Subgroups
    4. Lazy activation (`isActive: () => false`) never wakes `getGroupTables().current()`
    5. Saved-key preservation across all ownership modes (owner-config vs Subgroups)
*/

const storage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener() {}, localStorage: storage };

import {
    Group_WP,
    makeGroupTables,
    subgroupTable,
    makeSubgroupChooser,
    Subgroups,
    SUBGROUP_SELECT,
    normalizeCosets,
} from '../../lib/grouplib/modules.js';
import { getWallpaperDomainShapes } from '../../lib/grouplib/WallpaperGroups.js';
import { getParamValues } from '../../lib/uilib/uilib.js';
import { OverlayTiling } from '../../lib/symhublib/modules.js';

const quiet = console.log;
console.log = () => {};
const say = (...a) => quiet(...a);

let failures = 0;
function check(ok, msg) {
    if (!ok) {
        failures++;
        say('  FAIL:', msg);
    }
    return ok;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tick = () => new Promise(r => setTimeout(r, 0));

const [SHAPE_A, SHAPE_B] = getWallpaperDomainShapes('632');
const PRES_632_A = new Group_WP({ type: '632', domainShape: SHAPE_A }).getPresentation();
const PRES_632_B = new Group_WP({ type: '632', domainShape: SHAPE_B }).getPresentation();
const PRES_442   = new Group_WP({ type: '442' }).getPresentation();

// ── 1. Conjugacy-aware cosetsOnly lookup & chiral parity ─────────────────────

say('1. Conjugacy-aware cosetsOnly lookup & chiral parity');
{
    let pres = PRES_442;
    const cfg = { maxIndex: 8, cosets: '' };
    let diffs = [];
    const tables = makeGroupTables({
        getPresentation: () => pres,
        onChanged: () => chooser.onPresentationChanged(),
    });
    const chooser = makeSubgroupChooser({
        config: cfg,
        getGroupTables: () => tables,
        onCosetsChanged: (d) => diffs.push(d),
    });

    chooser.syncTable();
    await tick();

    const raw442 = subgroupTable(PRES_442, { maxIndex: 5 });
    const s1 = raw442.subgroups.find(e => e.subgroup === '442.5.1');
    const s2 = raw442.subgroups.find(e => e.subgroup === '442.5.2');
    check(!!s1 && !!s2, '442 has chiral pair 442.5.1 and 442.5.2');

    // Conjugate s1.cosets by swapping colours 0 and 1
    const swap01 = (str) => str.split(' ').map(w => {
        const v = [...w].map(c => c.charCodeAt(0) - 97);
        const t = i => (i < 2 ? 1 - i : i);
        return v.map((_, i) => String.fromCharCode(97 + t(v[t(i)]))).join('');
    }).join(' ');
    const conj = swap01(s1.cosets);
    check(conj !== s1.cosets, 'conjugated cosets string differs from canonical');

    chooser.setCosets(conj);
    await tick();
    check(cfg.cosets === conj, 'conjugated cosets preserved untouched');
    check(chooser.getChoices().subgroup === '442/442[5]#1',
        `conjugacy lookup selects 442/442[5]#1, got ${chooser.getChoices().subgroup}`);
    check(chooser.getEntry()?.subgroup === '442.5.1', 'getEntry() returns 442.5.1');
    check(chooser.params.cosets.getMark() === null, 'valid conjugated cosets have no error mark');

    // Chiral distinction: s1.invcos is recognized as #2 (NOT #1), matching Subgroups.js
    chooser.setCosets(s1.invcos);
    await tick();
    check(chooser.getChoices().subgroup === '442/442[5]#2',
        `chiral invcos of #1 selects 442/442[5]#2, got ${chooser.getChoices().subgroup}`);
    check(chooser.getEntry()?.subgroup === '442.5.2', 'getEntry() returns 442.5.2');

    // Exact saved keys in owner-config mode: only maxIndex and cosets
    const saved = getParamValues(chooser.params);
    check(same(Object.keys(saved).sort(), ['cosets', 'maxIndex']),
        `owner-config saves only maxIndex and cosets, got ${JSON.stringify(Object.keys(saved))}`);
}

// ── 2. Fit marks in owner-config mode & domain switch without overwriting ────

say('2. Fit marks & followGroup=false on domain change');
{
    let pres = PRES_632_A;
    const cfg = { maxIndex: 12, cosets: '' };
    const tables = makeGroupTables({
        getPresentation: () => pres,
        onChanged: () => chooser.onPresentationChanged(),
    });
    const chooser = makeSubgroupChooser({
        config: cfg,
        getGroupTables: () => tables,
    });

    chooser.syncTable();
    await tick();

    // Pick index 3 subgroup on 632 default domain
    chooser.setIndex('3(2)');
    await tick();
    const cos3 = cfg.cosets;
    check(chooser.params.cosets.getMark() === null, 'picked subgroup has no fit mark');

    // Type invalid cosets (wrong generator count, then bad relator, then empty)
    chooser.params.cosets.setValue('ab ba');
    check(/permutations for/.test(chooser.params.cosets.getMark() || ''),
        `wrong count marked: ${chooser.params.cosets.getMark()}`);
    check(chooser.getChoices().subgroup === SUBGROUP_SELECT, 'invalid cosets clear selection');

    chooser.params.cosets.setValue('bca abc abc');
    check(chooser.params.cosets.getMark() !== null, `relator violation marked: ${chooser.params.cosets.getMark()}`);

    chooser.params.cosets.setValue('');
    check(chooser.params.cosets.getMark() === null, 'empty cosets clear fit mark');

    // Restore valid 632 default cosets, then switch to kite domain (different generator count)
    chooser.setCosets(cos3);
    await tick();
    check(chooser.params.cosets.getMark() === null, 'valid 632 cosets clear mark');

    pres = PRES_632_B;
    tables.update();
    chooser.onGroupChanged();
    await tick();
    check(cfg.cosets === cos3, 'followGroup=false leaves cosets untouched on domain change');
    check(chooser.params.cosets.getMark() !== null, `stale cosets marked on new domain: ${chooser.params.cosets.getMark()}`);
    check(chooser.getChoices().subgroup === SUBGROUP_SELECT, 'stale cosets select nothing on new domain');
}

// ── 3. Status summary, statusMenu, recalculate on Chooser & OverlaySymmetry ──

say('3. Status, statusMenu, and recalculate on Chooser & OverlaySymmetry');
{
    let pres = PRES_632_A;
    let recalcCalls = 0;
    const rawTables = makeGroupTables({
        getPresentation: () => pres,
        onChanged: () => {
            it.getSymmetry().onPresentationChanged();
        },
    });
    const wrappedTables = {
        current:     () => rawTables.current(),
        update:      () => rawTables.update(),
        recalculate: () => { recalcCalls++; return rawTables.recalculate(); },
    };

    const it = OverlayTiling({ id: 'tiling' });
    it.init({ groupTables: wrappedTables, glCtx: null, onChange() {} });
    const sym = it.getSymmetry();
    const p = it.getParams();

    // Inactive ('renderer'): status is 'none' and table not fetched
    check(sym.getTable() === null, 'overlay renderer mode: no table');
    check(sym.getStatus().state === 'none', `inactive status is none, got ${sym.getStatus().state}`);

    // Activate subgroup mode
    p.symmetry.type.setValue('subgroup');
    await tick();
    const st = sym.getStatus();
    check(st.state === 'ready' && /^632 · /.test(st.text), `active overlay status: ${st.state} '${st.text}'`);

    const menu = sym.statusMenu();
    const labels = menu.map(m => m.label);
    check(labels.includes('Load table…') && labels.includes('Copy presentation') && labels.includes('Recalculate'),
        `statusMenu exposes table commands: ${JSON.stringify(labels)}`);
    check(!menu.find(m => m.label === 'Recalculate').disabled, 'Recalculate enabled with presentation');

    sym.recalculate();
    check(recalcCalls === 1, 'recalculate forwards to groupTables.recalculate()');
    await tick();
    check(sym.getStatus().state === 'ready', 'ready again after recalculate');

    // Without presentation: Copy presentation & Recalculate disabled
    pres = null;
    rawTables.update();
    sym.onGroupChanged();
    await tick();
    const menuNone = sym.statusMenu();
    check(menuNone.find(m => m.label === 'Recalculate').disabled, 'Recalculate disabled without presentation');
    check(menuNone.find(m => m.label === 'Copy presentation').disabled, 'Copy presentation disabled without presentation');
}

// ── 4. Lazy activation guard (isActive: () => false) ─────────────────────────

say('4. Lazy activation guard never wakes groupTables while inactive');
{
    let currentCalls = 0;
    let active = false;
    const realTables = makeGroupTables({
        getPresentation: () => PRES_632_A,
        onChanged: () => chooser.onPresentationChanged(),
    });
    const spyTables = {
        current: () => { currentCalls++; return realTables.current(); },
        update:  () => realTables.update(),
        recalculate: () => realTables.recalculate(),
    };
    const cfg = { maxIndex: 8, cosets: '' };
    const chooser = makeSubgroupChooser({
        config: cfg,
        getGroupTables: () => spyTables,
        isActive: () => active,
    });

    chooser.onGroupChanged();
    chooser.onPresentationChanged();
    chooser.params.maxIndex.setValue(6);
    chooser.setCosets('abc bca cab');
    chooser.updateCheck();
    check(currentCalls === 0, `inactive chooser never calls groupTables.current() (called ${currentCalls} times)`);
    check(chooser.getTable() === null, 'getTable() stays null while inactive');

    active = true;
    chooser.syncTable();
    await tick();
    check(currentCalls > 0 && chooser.getTable() !== null, 'once active, syncTable() loads the table');
}

// ── 5. normalizeCosets consistency & Subgroups saved keys ────────────────────

say('5. normalizeCosets & Subgroups saved keys');
{
    check(normalizeCosets('  acb,  bca\tcab  ') === 'acb bca cab', 'normalizeCosets handles whitespace and commas');
    check(normalizeCosets('') === '', 'normalizeCosets empty');

    const tables = makeGroupTables({
        getPresentation: () => PRES_442,
        onChanged: () => sub.onPresentationChanged(),
    });
    const sub = Subgroups({
        getGroupTables: () => tables,
        getLayerParams: () => null,
    });
    const saved = getParamValues(sub.getParams());
    check(same(Object.keys(saved).sort(), ['maxIndex', 'subgroup']),
        `Subgroups saves only maxIndex and subgroup, got ${JSON.stringify(Object.keys(saved))}`);
}

say(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED');
if (failures) process.exitCode = 1;
