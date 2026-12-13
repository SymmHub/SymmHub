/*
  tests/attractors/color_symmetry_files.mjs — SymChaos colour symmetry, phase D of
  docs/symchaos_color_symmetry_plan.md: the chooser, the colours of the classes, the files,
  restart and repaint, undo.

    node tests/attractors/color_symmetry_files.mjs

    1. the colours of the classes (AttractorColorSym.js): the saved list, the swatches,
       the picture's colours, a colour set; a document's colour keys filled in
    2. files: a document with the colour keys round trips into a fresh engine; an old
       document (no colour keys, or no symmetry and coloring at all) opens with colour off
       after a colour one; a patch (no initialize) leaves the keys it does not have
    3. the chooser in the engine (SubgroupChooser.js on the renderer's table): nothing
       listed while colour is off; colour on lists the table of 632 to the max index 12;
       an index sets the cosets of its first subgroup; the max index cuts the lists; a
       restored document selects its subgroup again; a change of the presentation (the
       kite domain) empties the lists until its table comes, the cosets stay
    4. restart and repaint: the rule and the cosets restart the points while colour is on;
       the cosets with colour off, the max index and the colours do not; the undo steps of
       the user's edits (a click before each: a gesture of its own) and their undo follow
       the same rules

  The table of subgroups runs in the page (no Worker in Node), as tests/overlay/symmetry.mjs.
*/

import assert from 'node:assert/strict';

const storageMap = new Map();
globalThis.localStorage = {
    getItem:    (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem:    (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
};
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    insertBefore() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    firstChild: null,
});
// the window is an event target: the undo's InputWatch hears the input events the test
// sends before an edit, as it hears the user's in the page
const win = new EventTarget();
Object.assign(win, {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/attractors/att_wp.html' },
});
globalThis.window = win;
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
};

const {
    IteratedAttractorCreator,
    getParamValues,
    COLOR_RULE_OFF,
    COLOR_RULE_LAST_FOLD,
    COLOR_RULE_SUBGROUP_DOMAIN,
    COLOR_MAX_INDEX,
    withColorDefaults,
    normalizeClassColors,
    classColorItems,
    classColorsRGB,
    withClassColor,
    defaultLayerColors,
} = await import('../../apps/attractors/js/modules.js');
const { makeGroupTables } = await import('../../lib/grouplib/grouplib.js');
const { iWallpaperGroup, getWallpaperDomainShapes } = await import('../../lib/grouplib/WallpaperGroups.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { Group } = await import('../../lib/invlib/invlib.js');

// the library's debug lines (ObjectFactory) and the warnings of unusable cosets stay quiet
const quiet = { log: console.log, warn: console.warn };
console.log = () => {};
console.warn = () => {};
const tick = () => new Promise(r => setTimeout(r, 0));
/** the user's click in this task: the next edits are theirs, a gesture (an undo step) of their own */
const userInput = () => win.dispatchEvent(new Event('click'));

const GEO = { a: 0.5, b: 0.5, c: 0.038 };
const KITE = '6-2-3-2 kite';
const G632 = new Group(iWallpaperGroup({ name: '632', ...GEO }));
const G632kite = new Group(iWallpaperGroup({ name: '632', ...GEO, domainShape: KITE }));
// presentations as Group_WP.getPresentation() gives them
const catalogue632 = { name: '632', domainShape: getWallpaperDomainShapes('632')[0], label: '632', preset: 'wallpaper:632' };
const kitePres = (() => {
    const p = groupPresentation(G632kite);
    return { name: '632', domainShape: KITE, label: '632 [' + KITE + ']', gens: p.gens, relators: p.relators };
})();

/** an engine without GL on the renderer's table of the presentation pres() */
function makeEngine(pres) {
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    pat.setPerfMode('manual');
    const tables = makeGroupTables({
        getPresentation: pres,
        onChanged: (info) => pat.onPresentationChanged(info),
    });
    pat.setGroupTables(tables);
    pat.setGroup(G632);
    return pat;
}

let checks = 0;
const check = (ok, msg) => { checks++; assert.ok(ok, msg); };

// ═════════════════════════════════════════════════════════════════════════════
//  1. the colours of the classes
// ═════════════════════════════════════════════════════════════════════════════
{
    check(JSON.stringify(normalizeClassColors(['#FF0000', 'red', '', 7, ' #00ff00 ', '', ''])) === JSON.stringify(['#ff0000', '', '', '', '#00ff00']),
          'the saved list: lower case hex, anything else the default, none at the end');
    check(normalizeClassColors(null).length === 0 && normalizeClassColors('#ff0000').length === 0, 'no list: all the defaults');
    check(normalizeClassColors(new Array(30).fill('#123456')).length === 24, 'at most 24 classes');

    const items = classColorItems(['', '#ff0000'], 3);
    const def = defaultLayerColors(3);
    const hex = (rgb) => '#' + rgb.map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
    check(items.length === 3 && items[1].color === '#ff0000' && items[1].marked && !items[0].marked && items[0].color === hex(def[0]) && items[2].color === hex(def[2]),
          `the swatches: the defaults' hues and the colour set by hand, marked: ${JSON.stringify(items)}`);
    check(classColorItems([], 0).length === 0, 'no classes, no swatches');

    check(classColorsRGB([], 4) === null && classColorsRGB(['', ''], 4) === null, 'all the defaults: none for the picture');
    check(classColorsRGB(['', '', '', '', '#ff0000'], 4) === null, 'a colour beyond the classes drawn is not used');
    const rgb = classColorsRGB(['', '#ff8000'], 3);
    check(rgb.length === 3 && rgb[0] === null && rgb[2] === null && rgb[1][0] === 1 && Math.abs(rgb[1][1] - 128 / 255) < 1e-12 && rgb[1][2] === 0,
          `the picture's colours: the set one, null for the defaults: ${JSON.stringify(rgb)}`);

    check(JSON.stringify(withClassColor([], 2, '#00FF00')) === JSON.stringify(['', '', '#00ff00']), 'a colour set grows the list');
    check(JSON.stringify(withClassColor(['', '', '#00ff00'], 2, '')) === JSON.stringify([]), 'its default again shrinks it');
    check(JSON.stringify(withClassColor(['#111111'], 30, '#222222')) === JSON.stringify(['#111111']), 'a class beyond 24 is not set');

    const doc = { attType: 'Clifford', symmetry: { enabled: true, maxIter: 7 } };
    const filled = withColorDefaults(doc);
    check(filled.symmetry.colorRule === COLOR_RULE_OFF && filled.symmetry.cosets === '' && filled.symmetry.maxIndex === COLOR_MAX_INDEX && filled.symmetry.maxIter === 7,
          `a document's symmetry gets the colour keys it does not have: ${JSON.stringify(filled.symmetry)}`);
    check(Object.keys(filled.symmetry).join() === 'enabled,maxIter,colorRule,maxIndex,cosets,permIndex,useOrbit,lastFolds', 'its own keys first, in its order');
    check(filled.symmetry.permIndex === 0 && filled.symmetry.useOrbit === false, 'the placement 0, by cosets (plan 17)');
    check(filled.symmetry.lastFolds === 1, 'the last fold only (plan 18)');
    check(filled.coloring.classColoring === 'palette' && Array.isArray(filled.coloring.classColors) && filled.coloring.classColors.length === 0,
          'and a coloring of its own with the colours of the classes');
    check(!('colorRule' in doc.symmetry) && !('coloring' in doc), 'the document itself is left as it is');
    const kept = withColorDefaults({ symmetry: { colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ab ba' }, coloring: { classColors: ['#ff0000'] } });
    check(kept.symmetry.colorRule === COLOR_RULE_LAST_FOLD && kept.symmetry.cosets === 'ab ba' && kept.coloring.classColors[0] === '#ff0000',
          'the keys a document has stay');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. files
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    const p = pat.getParams();
    const saved0 = getParamValues(p);
    check(saved0.symmetry.colorRule === COLOR_RULE_OFF && saved0.symmetry.maxIndex === COLOR_MAX_INDEX && saved0.symmetry.cosets === '',
          `a new document saves colour off: ${JSON.stringify(saved0.symmetry)}`);
    check(!('index' in saved0.symmetry) && !('subgroup' in saved0.symmetry) && !('colorStatus' in saved0.symmetry) && !('status' in saved0.symmetry),
          'the choices of the chooser and the status are not saved');
    check(saved0.coloring.classColoring === 'palette' && JSON.stringify(saved0.coloring.classColors) === '[]', 'nor any colour of a class');

    // a colour document
    const colourDoc = getParamValues(p);
    colourDoc.symmetry = { ...colourDoc.symmetry, enabled: true, colorRule: COLOR_RULE_SUBGROUP_DOMAIN, maxIndex: 10, cosets: 'acb bca cab' };
    colourDoc.coloring = { ...colourDoc.coloring, classColoring: 'hue shift', classColors: ['#ff0000', '', '#00ff00'] };
    pat.setParamsMap(colourDoc, true);
    const back = getParamValues(p);
    check(back.symmetry.colorRule === COLOR_RULE_SUBGROUP_DOMAIN && back.symmetry.maxIndex === 10 && back.symmetry.cosets === 'acb bca cab',
          `the colour keys load: ${JSON.stringify(back.symmetry)}`);
    check(back.coloring.classColoring === 'hue shift' && JSON.stringify(back.coloring.classColors) === JSON.stringify(['#ff0000', '', '#00ff00']),
          `and the colours of the classes: ${JSON.stringify(back.coloring.classColors)}`);
    const fresh = IteratedAttractorCreator.create();
    fresh.init(null);
    fresh.setParamsMap(JSON.parse(JSON.stringify(back)), true);
    const again = getParamValues(fresh.getParams());
    check(JSON.stringify(again.symmetry) === JSON.stringify(back.symmetry) && JSON.stringify(again.coloring) === JSON.stringify(back.coloring),
          'the document round trips through JSON into a fresh engine');

    // an old document after the colour one: colour off, though no control resets the keys
    const old = JSON.parse(JSON.stringify(back));
    for (const k of ['colorRule', 'maxIndex', 'cosets']) delete old.symmetry[k];
    for (const k of ['classColoring', 'classColors']) delete old.coloring[k];
    pat.setParamsMap(old, true);
    const afterOld = getParamValues(p);
    check(afterOld.symmetry.colorRule === COLOR_RULE_OFF && afterOld.symmetry.cosets === '' && afterOld.symmetry.maxIndex === COLOR_MAX_INDEX,
          `an old document opens with colour off: ${JSON.stringify(afterOld.symmetry)}`);
    check(afterOld.coloring.classColoring === 'palette' && JSON.stringify(afterOld.coloring.classColors) === '[]',
          'and the colours of the classes are the defaults');
    check(pat.getColorClasses().on === false, 'the panel hears colour off');

    // older still: no symmetry, no coloring
    pat.setParamsMap(colourDoc, true);
    pat.setParamsMap({ attType: 'Clifford' }, true);
    const bare = getParamValues(p);
    check(bare.symmetry.colorRule === COLOR_RULE_OFF && bare.symmetry.cosets === '' && JSON.stringify(bare.coloring.classColors) === '[]',
          'a document without symmetry and coloring opens with colour off too');

    // a patch (no initialize) changes only the keys it has
    pat.setParamsMap(colourDoc, true);
    pat.setParamsMap({ symmetry: { maxIter: 9 } }, false);
    const patched = getParamValues(p);
    check(patched.symmetry.colorRule === COLOR_RULE_SUBGROUP_DOMAIN && patched.symmetry.cosets === 'acb bca cab' && patched.symmetry.maxIter === 9,
          'a patch leaves the colour keys it does not have');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. the chooser in the engine
// ═════════════════════════════════════════════════════════════════════════════
let cosets3 = null;
let name3 = null;
{
    let pres = catalogue632;
    const pat = makeEngine(() => pres);
    const p = pat.getParams();
    const ch = pat.getSubgroupChooser();
    await tick();
    check(ch.getTable() === null && ch.getChoices().indices.length === 1, 'colour off: nothing is listed (no worker started)');

    p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD);
    await tick();
    const table = ch.getTable();
    check(table && table.name === '632' && table.maxIndex === COLOR_MAX_INDEX, `colour on: the table of 632 to index 12: ${table && table.subgroups.length} subgroups`);
    const indices = ch.getChoices().indices;
    check(indices[0] === '[select]' && indices[1] === '1(1)' && indices.includes('3(2)') && indices.every(c => c === '[select]' || parseInt(c, 10) <= 12),
          `the index choices: ${indices}`);

    ch.setIndex('3(2)');
    await tick();
    cosets3 = p.symmetry.cosets.getValue();
    name3 = ch.getChoices().subgroup;
    check(cosets3 && cosets3 === table.subgroups.find(s => s.index === 3 && ch.nameOf(s) === name3).cosets,
          `the index sets the cosets of its first subgroup: ${name3} '${cosets3}'`);
    check(name3 === '632/2222[3]', `under its name in the catalogue: ${name3}`);

    p.symmetry.maxIndex.setValue(5);
    check(ch.getTable().maxIndex === 5 && ch.getChoices().indices.every(c => c === '[select]' || parseInt(c, 10) <= 5),
          `the max index cuts the lists: ${ch.getChoices().indices}`);
    check(ch.getChoices().subgroup === name3, 'the subgroup chosen stays chosen');
    p.symmetry.maxIndex.setValue(2);
    check(ch.getChoices().index === '[select]' && p.symmetry.cosets.getValue() === cosets3,
          'below its index it is not listed, its cosets stay');
    p.symmetry.maxIndex.setValue(COLOR_MAX_INDEX);
    check(ch.getChoices().index === '3(2)', 'listed again');

    // a document restored into an engine on the same table selects its subgroup
    const doc = getParamValues(p);
    const other = makeEngine(() => catalogue632);
    other.setParamsMap(doc, true);
    await tick();
    const och = other.getSubgroupChooser();
    check(och.getChoices().index === '3(2)' && och.getChoices().subgroup === name3,
          `a restored document selects its subgroup: ${och.getChoices().index} ${och.getChoices().subgroup}`);

    // another presentation of the group (the kite domain): nothing listed until its table comes
    pres = kitePres;
    pat.setGroup(G632kite);
    check(ch.getTable() === null && ch.getChoices().indices.length === 1, 'the lists empty while the table of the kite is calculated');
    await tick();
    const kiteTable = ch.getTable();
    check(kiteTable && kiteTable !== table && kiteTable.subgroups.some(s => s.index === 3), 'the kite\'s table comes');
    check(p.symmetry.cosets.getValue() === cosets3, 'the cosets stay (the status says they do not fit, plan 5.7)');
    ch.setIndex('3(2)');
    const kiteCosets = p.symmetry.cosets.getValue();
    check(kiteCosets !== cosets3 && kiteCosets.split(' ').length === kitePres.gens.split(/\s+/).length,
          `the kite's subgroup: a permutation for each of its generators: '${kiteCosets}' for '${kitePres.gens}'`);

    // colour off: the chooser rests; on again: it follows the table of the group drawn
    p.symmetry.colorRule.setValue(COLOR_RULE_OFF);
    pres = catalogue632;
    pat.setGroup(G632);
    await tick();
    check(ch.getTable() === kiteTable, 'colour off: the lists are not followed');
    p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD);
    await tick();
    check(ch.getTable() !== kiteTable && ch.getTable().name === '632', 'colour on again: the table of the group drawn');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. restart and repaint, undo
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = makeEngine(() => catalogue632);
    const p = pat.getParams();
    const ch = pat.getSubgroupChooser();
    const restarts = (fn) => { pat.setRunning(false); fn(); return pat.isRunning(); };

    check(restarts(() => { userInput(); p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD); }), 'the rule restarts');
    await tick();
    check(restarts(() => { userInput(); ch.setIndex('3(2)'); }), 'a subgroup chosen restarts');
    await tick();
    const chosen = p.symmetry.cosets.getValue();
    check(!restarts(() => { userInput(); ch.setSubgroup(ch.getChoices().subgroup); }), 'the same subgroup again does not');
    check(!restarts(() => { userInput(); p.symmetry.cosets.setValue(chosen + ' '); }), 'nor the same cosets typed again');
    check(!restarts(() => { userInput(); p.symmetry.maxIndex.setValue(8); }), 'the max index does not');
    await tick();
    check(pat.canUndo() && pat.undoLabel().includes('orbit symmetry'), `the max index is an undo step: ${pat.undoLabel()}`);
    check(!restarts(() => pat.undo()) && p.symmetry.maxIndex.getValue() === COLOR_MAX_INDEX, 'its undo does not restart');
    check(ch.getTable().maxIndex === COLOR_MAX_INDEX, 'the lists follow the undo');

    check(!restarts(() => { userInput(); pat.setClassColor(1, '#00ff00', false); }), 'a colour picked does not restart');
    check(!restarts(() => { userInput(); pat.setClassColor(1, '#ff0000', true); }), 'nor its last pick');
    await tick();
    check(pat.undoLabel().includes('class colours'), `the colours are an undo step: ${pat.undoLabel()}`);
    check(JSON.stringify(getParamValues(p).coloring.classColors) === JSON.stringify(['', '#ff0000']), 'the colour saved');
    check(!restarts(() => pat.undo()) && JSON.stringify(getParamValues(p).coloring.classColors) === '[]', 'its undo: the default again, no restart');
    check(pat.getColorClasses().items.length === 0, 'no classes drawn without GL: no swatches');
    check(!restarts(() => { userInput(); p.coloring.classColoring.setValue('hue shift'); }), 'the colouring does not restart');
    await tick();

    check(restarts(() => { userInput(); p.symmetry.cosets.setValue('xyz'); }), 'other cosets restart while colour is on');
    await tick();
    check(restarts(() => pat.undo()) && p.symmetry.cosets.getValue() === chosen, 'and their undo does');
    check(ch.getChoices().subgroup !== '[select]', 'the chooser selects the cosets the undo set');

    check(restarts(() => { userInput(); p.symmetry.colorRule.setValue(COLOR_RULE_OFF); }), 'colour off restarts');
    await tick();
    check(!restarts(() => { userInput(); p.symmetry.cosets.setValue('xyz'); }), 'with colour off other cosets do not');
    await tick();
    check(pat.canUndo() && p.symmetry.cosets.getValue() === 'xyz', 'they are an undo step all the same');
}

console.warn = quiet.warn;
console.log = quiet.log;
console.log(`color_symmetry_files: ${checks} checks, ALL PASSED`);
