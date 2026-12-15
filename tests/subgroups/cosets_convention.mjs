/*
  tests/subgroups/cosets_convention.mjs — Phase 1 canonical `cosets` convention tests

    node tests/subgroups/cosets_convention.mjs

  1. Permutations helpers: permutationsToStr, invertPermStr, cosetsToFoldPerms,
     foldPermsStr, foldPermsToCosets (round-trip, involution, malformed input)
  2. Color Images & Color Tiles === SymChaos (DensityLayers) across 10 wallpaper groups,
     all 234 subgroups of index 2..5, all placements, both readings (1660 cases), plus
     self-consistency of colour-s tiles (H_s * F) when toggling useOrbit
  3. Zero picture drift over every shipped SymDraw & SymPix preset JSON: legacy
     `permutations` auto-upgrades to canonical `cosets`, delivers the exact same
     shader fold permutations before and after, saves `cosets` (not `permutations`),
     and round-trips identically
  4. Catalog live links (SymDocumentManager patch / override) & catalog_driver.js
     (applyParams on non-enumerable `permutations` alias) compatibility
  5. Chiral 442/442[5]#1 vs #2: legacy `useOrbit: false` document keeps its picture
     and displays its true subgroup (#2); legacy `useOrbit: true` document keeps its
     picture, upgrades `cosets` to #1's cosets, and displays #1
*/

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const storage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener() {}, localStorage: storage };

import { Group } from '../../lib/invlib/invlib.js';
import {
    Group_WP,
    groupPresentation,
    makeGroupTables,
    subgroupTable,
    buildSubgroupDomain,
    subgroupDomainTable,
    composePerms,
    strToPermutations,
    permutationsToStr,
    invertPermStr,
    cosetsToFoldPerms,
    foldPermsStr,
    foldPermsToCosets,
    entryPermutations,
} from '../../lib/grouplib/modules.js';
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import { getParamValues, ParamObj, ParamObjArray, ObjArray } from '../../lib/uilib/uilib.js';
import {
    VisualizationColorSym,
    VisualizationColorTiles,
    layerSidePerms,
    layerCellsRead,
} from '../../lib/symhublib/modules.js';
import { createDocumentManager } from '../../lib/symhublib/SymDocumentManager.js';

const quiet = (fn) => {
    const { log, warn, trace } = console;
    console.log = console.warn = console.trace = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; console.trace = trace; }
};

let failures = 0;
function check(ok, msg) {
    if (!ok) {
        failures++;
        console.log('  FAIL:', msg);
    }
    return ok;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tick = () => new Promise(r => setTimeout(r, 0));

// ── 1. Conversion helpers ────────────────────────────────────────────────────

console.log('1. Permutations helpers');
{
    const cos = 'adebc bdace cadbe';
    const inv = 'adebc cadbe bdace';
    check(permutationsToStr(strToPermutations(cos)) === cos, 'strToPermutations <-> permutationsToStr');
    check(permutationsToStr([]) === '', 'empty perms -> empty string');
    check(invertPermStr(cos) === inv, 'invertPermStr(cosets) === invcos');
    check(invertPermStr(inv) === cos, 'invertPermStr is an involution');
    check(invertPermStr('  adebc   bdace  cadbe ') === inv, 'invertPermStr normalizes whitespace');
    check(invertPermStr('') === '', 'invertPermStr empty');
    check(invertPermStr('aab bdace') === 'aab cadbe', 'invertPermStr preserves malformed word safely');

    check(foldPermsStr(cos, false) === cos, 'foldPermsStr(cos, false) === cos');
    check(foldPermsStr(cos, true) === inv, 'foldPermsStr(cos, true) === inv');
    check(foldPermsToCosets(cos, false) === cos, 'foldPermsToCosets(cos, false) === cos');
    check(foldPermsToCosets(inv, true) === cos, 'foldPermsToCosets(inv, true) === cos');
    check(same(cosetsToFoldPerms(cos, false), strToPermutations(cos)), 'cosetsToFoldPerms(cos, false)');
    check(same(cosetsToFoldPerms(cos, true), strToPermutations(inv)), 'cosetsToFoldPerms(cos, true)');
    check(same(cosetsToFoldPerms(strToPermutations('aab bdace'), true), strToPermutations('aab cadbe')),
        'cosetsToFoldPerms handles malformed word safely');
}

// ── 2. Color Images / Color Tiles === SymChaos (1660 cases) ──────────────────

console.log('2. Color Images & Color Tiles === SymChaos across 10 wallpaper groups');
{
    const TYPES = ['*442', '442', '4*2', '632', '3*3', '2222', '22*', '*2222', '**', 'o'];
    const WALKS = 40;
    let seed = 20261215;
    const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };

    const identity = (n) => Array.from({ length: n }, (_, c) => c);
    const swapOf = (n, s) => identity(n).map(c => (c === 0 ? s : (c === s ? 0 : c)));
    const placedStr = (str, t) => strToPermutations(str)
        .map(p => p.map((_, c) => String.fromCharCode(97 + t[p[t[c]]])).join('')).join(' ');

    function symChaosColor(sp, sides, n, s, t, orbits) {
        let W = identity(n);
        for (const i of sides) W = composePerms(sp[i], W);
        const cells = layerCellsRead(W, n, s, orbits);
        const lit = [];
        for (let c = 0; c < n; c++) {
            if (orbits ? (cells[c] % n === t[Math.floor(cells[c] / n)]) : cells[c] === 0) lit.push(c);
        }
        return lit.length === 1 ? lit[0] : -1;
    }

    function layerColor(foldPerms, sides, n, s, orbits) {
        let P = identity(n);
        for (const i of sides) P = orbits ? composePerms(foldPerms[i], P) : composePerms(P, foldPerms[i]);
        return P[s];
    }

    const ciLayer = VisualizationColorSym();
    const ctLayer = VisualizationColorTiles();
    let totalCases = 0, exactMatches = 0, selfMatches = 0;

    for (const type of TYPES) {
        const g = quiet(() => new Group_WP({ type }).getGroup());
        const group = (g instanceof Group) ? g : new Group(g);
        const pres = groupPresentation(group);
        const m = group.getFundDomain().length;
        const data = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 5 }));

        for (const sub of data.subgroups.filter(e => e.index >= 2)) {
            const n = sub.index;
            if (strToPermutations(sub.cosets).length !== m) continue;

            // Load canonical cosets once; toggle useOrbit between false and true without rewriting cosets
            ciLayer.setParamsMap({ cosets: sub.cosets, useOrbit: false }, false);
            ctLayer.setParamsMap({ cosets: sub.cosets, useOrbit: false }, false);
            const foldCosCI = ciLayer.getFoldPerms();
            const foldCosCT = ctLayer.getFoldPerms();
            check(same(foldCosCI, foldCosCT), `${type} ${sub.subgroup}: Color Images & Color Tiles same cosets fold perms`);
            check(permutationsToStr(foldCosCI) === entryPermutations(pres, sub, false),
                `${type} ${sub.subgroup}: cosets fold perms === entryPermutations(..., false)`);

            ciLayer.getParams().useOrbit.setValue(true);
            ctLayer.getParams().useOrbit.setValue(true);
            check(ciLayer.getParams().cosets.getValue() === sub.cosets, `${type} ${sub.subgroup}: toggling useOrbit keeps cosets`);
            const foldOrbCI = ciLayer.getFoldPerms();
            const foldOrbCT = ctLayer.getFoldPerms();
            check(same(foldOrbCI, foldOrbCT), `${type} ${sub.subgroup}: Color Images & Color Tiles same orbits fold perms`);
            check(permutationsToStr(foldOrbCI) === entryPermutations(pres, sub, true),
                `${type} ${sub.subgroup}: orbits fold perms === entryPermutations(..., true)`);

            for (let s = 0; s < n; s++) {
                const t = swapOf(n, s);
                const domain = quiet(() => buildSubgroupDomain({ group, cosets: placedStr(sub.cosets, t) }));
                const sp = layerSidePerms(subgroupDomainTable(domain).next);

                let okCos = true, okOrb = true, okSelf = true;
                for (let w = 0; w < WALKS; w++) {
                    const sides = Array.from({ length: Math.floor(rnd() * 9) }, () => Math.floor(rnd() * m));
                    const scCos = symChaosColor(sp, sides, n, s, t, false);
                    const scOrb = symChaosColor(sp, sides, n, s, t, true);
                    const ciCos = layerColor(foldCosCI, sides, n, s, false);
                    const ciOrb = layerColor(foldOrbCI, sides, n, s, true);
                    if (scCos !== ciCos) okCos = false;
                    if (scOrb !== ciOrb) okOrb = false;
                    if ((ciCos === s) !== (ciOrb === s)) okSelf = false;
                }
                totalCases += 2;
                if (okCos) exactMatches++;
                if (okOrb) exactMatches++;
                if (okSelf) selfMatches++;
                check(okCos, `${type} ${sub.subgroup} s=${s} cosets: Color Images === SymChaos`);
                check(okOrb, `${type} ${sub.subgroup} s=${s} orbits: Color Images === SymChaos`);
                check(okSelf, `${type} ${sub.subgroup} s=${s}: colour-s tiles invariant across useOrbit`);
            }
        }
    }
    console.log(`   ${exactMatches}/${totalCases} exact Color Images === SymChaos matches, ${selfMatches}/${totalCases / 2} self-consistent`);
    check(totalCases === 1660, `expected 1660 subgroup x placement x reading cases, got ${totalCases}`);
}

// ── 3. All shipped SymDraw & SymPix presets: zero picture drift ──────────────

console.log('3. All shipped SymDraw & SymPix presets preserve exact shader fold permutations');
{
    const APPS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps');
    const NOT_SHIPPED = [/(^|\/)local\/presets$/, /(^|\/)test-out$/, /^sympix\/gap\/sub$/];

    function jsonFiles(dir, found = []) {
        if (!fs.existsSync(dir)) return found;
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
                const rel = path.relative(APPS, p).split(path.sep).join('/');
                if (e.name === 'node_modules' || e.name === 'thumbnails' || NOT_SHIPPED.some(r => r.test(rel))) continue;
                jsonFiles(p, found);
            } else if (e.name.endsWith('.json')) {
                found.push(p);
            }
        }
        return found;
    }

    function walk(o, visit) {
        if (Array.isArray(o)) o.forEach(x => walk(x, visit));
        else if (o && typeof o === 'object') {
            visit(o);
            for (const k in o) walk(o[k], visit);
        }
    }

    let filesChecked = 0, layersChecked = 0, orbitLayers = 0;
    const files = [
        ...jsonFiles(path.join(APPS, 'symdraw')),
        ...jsonFiles(path.join(APPS, 'sympix')),
    ];

    for (const file of files) {
        let doc;
        try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { continue; }
        let hadLayer = false;
        walk(doc, node => {
            if (!node || typeof node !== 'object' || !node.params) return;
            if (node.className !== 'VisualizationColorSym' && node.className !== 'VisualizationColorTiles') return;
            const p = node.params;
            if (typeof p.permutations !== 'string' && typeof p.cosets !== 'string') return;
            hadLayer = true;
            layersChecked++;
            const useOrbit = !!p.useOrbit;
            if (useOrbit) orbitLayers++;
            const expectedFoldPerms = (p.cosets !== undefined)
                ? cosetsToFoldPerms(p.cosets, useOrbit)
                : strToPermutations(p.permutations);

            const make = node.className === 'VisualizationColorSym'
                ? VisualizationColorSym
                : VisualizationColorTiles;
            const layer = make();
            layer.setParamsMap(p, true);

            check(same(layer.getFoldPerms(), expectedFoldPerms),
                `${path.basename(file)} (${p.id}): fold perms preserved on load`);
            check(layer.getParams().useOrbit.getValue() === useOrbit,
                `${path.basename(file)} (${p.id}): useOrbit preserved`);

            // Saved JSON uses canonical `cosets`, never legacy `permutations`
            const saved = getParamValues(layer.getParams());
            check('cosets' in saved && !('permutations' in saved),
                `${path.basename(file)} (${p.id}): saves cosets only`);

            // Reloading the newly saved JSON yields identical fold perms
            const layer2 = make();
            layer2.setParamsMap(saved, true);
            check(same(layer2.getFoldPerms(), expectedFoldPerms),
                `${path.basename(file)} (${p.id}): round-trip fold perms identical`);
        });
        if (hadLayer) filesChecked++;
    }
    console.log(`   ${filesChecked} preset files, ${layersChecked} colour layers (${orbitLayers} with useOrbit=true)`);
    check(filesChecked >= 100 && layersChecked >= 140, `expected >= 100 files / 140 layers, got ${filesChecked}/${layersChecked}`);
}

// ── 4. Catalog live links & catalog_driver.js compatibility ──────────────────

console.log('4. Catalog live links & catalog_driver.js compatibility');
{
    const COS = 'adebc bdace cadbe';
    const INVCOS = 'adebc cadbe bdace';

    for (const [label, make] of [
        ['Color Images', VisualizationColorSym],
        ['Color Tiles', VisualizationColorTiles],
    ]) {
        const layer = make();
        // Start from a saved new-format preset with cosets
        layer.setParamsMap({ cosets: 'abcde abcde abcde', useOrbit: false }, true);

        // 4a. Live patch (SymDocumentManager.applyLiveLayerPatch -> setParamsMap(..., false))
        // Catalog .o link sends { permutations: INVCOS, useOrbit: true }
        layer.setParamsMap({ permutations: INVCOS, useOrbit: true, permIndex: 2 }, false);
        check(layer.getParams().cosets.getValue() === COS, `${label}: live orbit patch -> canonical cosets`);
        check(layer.getParams().permutations.getValue() === INVCOS, `${label}: live orbit patch -> fold perms === INVCOS`);
        check(same(layer.getFoldPerms(), strToPermutations(INVCOS)), `${label}: live orbit patch -> shader perms === INVCOS`);

        // Catalog .1 link sends { permutations: COS, useOrbit: false }
        layer.setParamsMap({ permutations: COS, useOrbit: false, permIndex: 0 }, false);
        check(layer.getParams().cosets.getValue() === COS, `${label}: live cosets patch -> canonical cosets`);
        check(same(layer.getFoldPerms(), strToPermutations(COS)), `${label}: live cosets patch -> shader perms === COS`);

        // 4b. catalog_driver.js applyParams(layer.getParams(), patch): useOrbit before permutations
        const p = layer.getParams();
        check(!Object.keys(p).includes('permutations'), `${label}: permutations alias is non-enumerable`);
        check(p.permutations && p.permutations.serializable === false, `${label}: permutations alias is non-serializable`);
        p.useOrbit.setValue(true);
        p.permutations.setValue(INVCOS);
        check(p.cosets.getValue() === COS, `${label}: driver applyParams orbit -> cosets === COS`);
        check(same(layer.getFoldPerms(), strToPermutations(INVCOS)), `${label}: driver applyParams orbit -> fold perms === INVCOS`);
        p.useOrbit.setValue(false);
        p.permutations.setValue(COS);
        check(p.cosets.getValue() === COS, `${label}: driver applyParams cosets -> cosets === COS`);
        check(same(layer.getFoldPerms(), strToPermutations(COS)), `${label}: driver applyParams cosets -> fold perms === COS`);

        // 4c. Headless initialize=true without useOrbit resets useOrbit to false before legacy conversion
        layer.setParamsMap({ cosets: COS, useOrbit: true }, true);
        layer.setParamsMap({ permutations: COS }, true);
        check(layer.getParams().useOrbit.getValue() === false, `${label}: initialize resets omitted useOrbit to false`);
        check(layer.getParams().cosets.getValue() === COS, `${label}: legacy load without useOrbit keeps COS`);
        check(same(layer.getFoldPerms(), strToPermutations(COS)), `${label}: legacy load fold perms === COS`);
    }

    // 4d. SymDocumentManager.setDocumentData + applyLayerOverrides:
    //     catalog legacy `permutations` URL override wins over a new-format preset's `cosets`
    //     (and a `cosets` override wins over a legacy preset's `permutations`)
    {
        const factory = {
            getObject: () => VisualizationColorSym(),
            getNames: () => ['Color Images'],
        };
        const layerArr = ObjArray({ id: 'layers', children: [VisualizationColorSym()], factory });
        const holder = { layers: layerArr };
        const layersParam = ParamObjArray({ obj: holder, key: 'layers', name: 'layers', factory });
        const vizParam = ParamObj({ name: 'visualization', obj: { getParams: () => ({ layers: layersParam }) } });
        const dm = quiet(() => createDocumentManager({
            docFolderId: 'test_cosets_convention',
            appInfo: { name: 'test' },
            params: { visualization: vizParam },
            getThumbMaker: () => null,
            setTitle() {},
            setTool() {},
            getToolName: () => '',
        }));
        quiet(() => dm.createInitialDocument());

        const newPreset = {
            appInfo: { name: 'test', fileFormatRelease: 1 },
            params: {
                visualization: {
                    params: {
                        layers: {
                            className: 'ObjArray',
                            params: {
                                children: [{
                                    className: 'Color Images',
                                    params: { id: 'colorSym', cosets: 'abcde abcde abcde', useOrbit: false },
                                }],
                            },
                        },
                    },
                },
            },
        };
        await quiet(() => dm.setDocumentData(structuredClone(newPreset), null, null, {
            layers: { colorSym: { permutations: INVCOS, useOrbit: true } },
        }));
        const loaded1 = layerArr.getChildren()[0];
        check(loaded1.getParams().cosets.getValue() === COS, 'DocumentManager override: legacy permutations wins over preset cosets');
        check(loaded1.getParams().useOrbit.getValue() === true, 'DocumentManager override: useOrbit applied');
        check(same(loaded1.getFoldPerms(), strToPermutations(INVCOS)), 'DocumentManager override: fold perms === INVCOS');

        const legacyPreset = {
            appInfo: { name: 'test', fileFormatRelease: 1 },
            params: {
                visualization: {
                    params: {
                        layers: {
                            className: 'ObjArray',
                            params: {
                                children: [{
                                    className: 'Color Images',
                                    params: { id: 'colorSym', permutations: 'abcde abcde abcde', useOrbit: false },
                                }],
                            },
                        },
                    },
                },
            },
        };
        await quiet(() => dm.setDocumentData(structuredClone(legacyPreset), null, null, {
            layers: { colorSym: { cosets: COS, useOrbit: true } },
        }));
        const loaded2 = layerArr.getChildren()[0];
        check(loaded2.getParams().cosets.getValue() === COS, 'DocumentManager override: cosets wins over legacy preset permutations');
        check(same(loaded2.getFoldPerms(), strToPermutations(INVCOS)), 'DocumentManager override: cosets + useOrbit -> fold perms === INVCOS');

        // Ancient document with `leftCoset: true` + `permutations: INVCOS`:
        // SymRendererUpgradeData renames leftCoset -> useOrbit before setParamsMap upgrades permutations -> cosets
        const ancientPreset = {
            appInfo: { name: 'test', fileFormatRelease: 1 },
            params: {
                visualization: {
                    params: {
                        layers: {
                            className: 'ObjArray',
                            params: {
                                children: [{
                                    className: 'Color Images',
                                    params: { id: 'colorSym', permutations: INVCOS, leftCoset: true },
                                }],
                            },
                        },
                    },
                },
            },
        };
        await quiet(() => dm.setDocumentData(structuredClone(ancientPreset), null, null, {}));
        const loaded3 = layerArr.getChildren()[0];
        check(loaded3.getParams().useOrbit.getValue() === true, 'DocumentManager ancient leftCoset -> useOrbit');
        check(loaded3.getParams().cosets.getValue() === COS, 'DocumentManager ancient leftCoset + permutations -> canonical cosets');
        check(same(loaded3.getFoldPerms(), strToPermutations(INVCOS)), 'DocumentManager ancient leftCoset -> fold perms === INVCOS');
    }
}

// ── 5. Chiral 442/442[5]#1 vs #2 naming on legacy document load ──────────────

console.log('5. Chiral 442/442[5]#1 vs #2 on legacy document load');
{
    const pres = new Group_WP({ type: '442' }).getPresentation();
    const data = quiet(() => subgroupTable(pres, { maxIndex: 5 }));
    const s1 = data.subgroups.find(e => e.subgroup === '442.5.1');

    // Mock minimal glCtx + renderer groupTables
    const makeConnectedLayer = () => {
        const layer = VisualizationColorSym();
        const tables = makeGroupTables({
            getPresentation: () => pres,
            onChanged: () => layer.onPresentationChanged(),
        });
        // Minimal mock GL just for init()
        const mockGl = {
            TEXTURE_2D: 1, RGBA: 2, RGBA32F: 3, FLOAT: 4, NEAREST: 5, CLAMP_TO_EDGE: 6,
            TEXTURE_MIN_FILTER: 7, TEXTURE_MAG_FILTER: 8, TEXTURE_WRAP_S: 9, TEXTURE_WRAP_T: 10,
            RGBA32UI: 11, RGBA_INTEGER: 12, UNSIGNED_INT: 13, UNPACK_ALIGNMENT: 14,
            createTexture: () => ({}),
            bindTexture() {},
            texParameteri() {},
            texImage2D() {},
            pixelStorei() {},
        };
        layer.init({ glCtx: { gl: mockGl }, onChange() {}, groupTables: tables });
        return { layer, tables };
    };

    // 5a. Old document with useOrbit=false and s1.invcos (really drew #2!):
    //     picture stays s1.invcos, chooser truthfully shows 442/442[5]#2
    const a = makeConnectedLayer();
    a.layer.setParamsMap({
        permutations: s1.invcos,
        useOrbit: false,
        subgroups: { maxIndex: 5, subgroup: '442/442[5]#1' },
    }, true);
    a.tables.update();
    await tick();
    await tick();
    check(same(a.layer.getFoldPerms(), strToPermutations(s1.invcos)), 'legacy cosets chiral: fold perms unchanged');
    check(a.layer.getParams().cosets.getValue() === s1.invcos, 'legacy cosets chiral: cosets === old string');
    const subA = a.layer.getParams().subgroups.getObj().getChoices().subgroup;
    check(subA === '442/442[5]#2', `legacy cosets chiral: chooser shows true subgroup 442/442[5]#2, got ${subA}`);

    // 5b. Old document with useOrbit=true and s1.invcos (really drew #1!):
    //     picture stays s1.invcos, cosets upgraded to s1.cosets, chooser shows 442/442[5]#1
    const b = makeConnectedLayer();
    b.layer.setParamsMap({
        permutations: s1.invcos,
        useOrbit: true,
        subgroups: { maxIndex: 5, subgroup: '442/442[5]#1' },
    }, true);
    b.tables.update();
    await tick();
    await tick();
    check(same(b.layer.getFoldPerms(), strToPermutations(s1.invcos)), 'legacy orbits chiral: fold perms unchanged');
    check(b.layer.getParams().cosets.getValue() === s1.cosets, 'legacy orbits chiral: cosets upgraded to s1.cosets');
    const subB = b.layer.getParams().subgroups.getObj().getChoices().subgroup;
    check(subB === '442/442[5]#1', `legacy orbits chiral: chooser keeps 442/442[5]#1, got ${subB}`);
}

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED');
if (failures) process.exitCode = 1;
