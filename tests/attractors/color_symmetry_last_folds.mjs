/*
  tests/attractors/color_symmetry_last_folds.mjs — SymChaos colour symmetry: the last k folds
  of the rule 'last fold' (docs/symchaos_color_symmetry_plan.md section 18).

    node tests/attractors/color_symmetry_last_folds.mjs

    1. the colour state: k = symmetry.lastFolds for the rule 'last fold' by cosets (1 to 16,
       anything else clamped), 1 by orbits and for the rule 'subgroup domain'; the status
       says it; the side permutations of the class table for k > 1, none for k = 1 by cosets
    2. the CPU iterator, at the placements 0 and n-1: the points of every k those of k = 1,
       number for number (the dynamics is the plain fold's); w the class; with k = 1 the class
       the walk of the last fold from F; for k > 1 the class of a hit at step t the walk of
       the folds of the steps t-k+1 to t from F (since the restart for t < k-1), each walk
       the library's (fastFoldPoint from every class)
    3. the engine's parameter: the default 1, saved and loaded, a document without it opens
       with 1, the panel hears the rule
    4. the shaders: the library's fold calls SUB_FOLD_CROSSED at every side it crosses, the
       counters' program defines it, the class pass reads the counter with
       CLASS_FROM_COUNTERS; the GPU iterator binds every sampler of the two programs' own
       chunks (WebGL checks the texture of each)

  Wallpaper groups, the subgroups of index 2 to 4 of the catalogue (sublib), the Clifford
  attractor in a box turned and scaled against the group.
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/attractors/att_color.html' },
    addEventListener() {},
    removeEventListener() {},
};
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
    AttractorsFactory,
    IteratedAttractorCreator,
    iterateCpuBatch,
    createAttractorColorSym,
    COLOR_RULE_LAST_FOLD,
    COLOR_RULE_SUBGROUP_DOMAIN,
    COLOR_SYMMETRY_DEFAULTS,
    COLOR_MAX_LAST_FOLDS,
    lastFoldsOf,
    withColorDefaults,
    buildFastFoldPlan,
    fastFoldPoint,
    cMul,
    cAdd,
    cPolar,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { Group_WP } = await import('../../lib/grouplib/grouplib.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');
const { layerSidePerms } = await import('../../lib/symhublib/symhublib.js');

const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};

const TYPES = ['*442', '442', '632', '2222', '22*', '*2222'];
const POINTS = 150;
const STEPS = 9;
const MAX_ITER = 60;
const MAX_FOLD = 2000;
const KS = [2, 3, 5];

// the attractor's box against the group: turned, scaled, moved (attractor -> group coordinates)
const S = cPolar(0.45, 0.37);
const T = [0.031, -0.047];
const bufTrans = { transScale: S, transCenter: T };
const toGroup = (x, y) => cAdd(cMul(S, [x, y]), T);

let mSeed = 20261213;
function rnd() {
    mSeed = (Math.imul(mSeed, 1664525) + 1013904223) >>> 0;
    return mSeed / 4294967296;
}

function startArray() {
    const a = new Float64Array(4 * POINTS);
    for (let i = 0; i < POINTS; i++) {
        a[4 * i]     = 2 * rnd() - 1;
        a[4 * i + 1] = 2 * rnd() - 1;
        a[4 * i + 2] = 0;
        a[4 * i + 3] = 0;
    }
    return a;
}

const clifford = AttractorsFactory().getObject('Clifford');
const mapOf = (x, y) => {
    const p1 = { x: 0, y: 0 };
    clifford.cpuIteratePoint({ x, y }, p1);
    return [p1.x, p1.y];
};

/** the group of a wallpaper type and its subgroups of index 2 to 4, a few of each index */
function groupAndSubgroups(type) {
    const g = quiet(() => new Group_WP({ type }).getGroup());
    const group = (g instanceof Group) ? g : new Group(g);
    const pres = groupPresentation(group);
    const data = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 4 }));
    const subs = [];
    for (const index of [2, 3, 4]) subs.push(...data.subgroups.filter(s => s.index === index).slice(0, 2));
    return { group, subs };
}

/** the class walk of a fold: W[c], the class the fold of p started in c ends in */
const walkOf = (group, plan, next, p) =>
    next.map((_, c) => fastFoldPoint(group, p, { plan, subNext: next, initClass: c, maxResidualSteps: MAX_FOLD }).cls);

const tot = { groups: 0, subgroups: 0, runs: 0, points: 0, hits: 0, kOne: 0, moved: 0, short: 0 };

// ═════════════════════════════════════════════════════════════════════════════
//  1 and 2, for each group and subgroup
// ═════════════════════════════════════════════════════════════════════════════
for (const type of TYPES) {
    const { group, subs } = groupAndSubgroups(type);
    assert.ok(subs.length > 0, `${type}: no subgroups of index 2 to 4`);
    tot.groups++;
    const plan = buildFastFoldPlan(group);
    const symmetry = { enabled: true, maxIter: MAX_ITER };
    const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan };

    for (const sub of subs) {
        tot.subgroups++;
        const n = sub.index;
        const label0 = `${type} ${sub.subgroup || sub.cosets} (index ${n})`;
        const cs = createAttractorColorSym();
        cs.init(null);

        // ---- 1. the colour state
        const one = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets }, group, { width: 1000 });
        assert.ok(one, `${label0}: no colour state (${cs.status()})`);
        assert.equal(one.lastFolds, 1, `${label0}: k = 1 without the key`);
        assert.equal(one.sidePerms, null, `${label0}: no side permutations for k = 1 by cosets`);
        assert.doesNotMatch(cs.status(), /last/);
        const three = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, lastFolds: 3 }, group, { width: 1000 });
        assert.equal(three.lastFolds, 3);
        assert.equal(three.next, one.next, `${label0}: k does not rebuild the domain`);
        assert.deepEqual(three.sidePerms, layerSidePerms(three.next), `${label0}: the side permutations of the table`);
        assert.match(cs.status(), new RegExp(`^index ${n}, last 3 folds(, its domain not convex)?, `));
        assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, lastFolds: 99 }, group, { width: 1000 }).lastFolds, COLOR_MAX_LAST_FOLDS);
        assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, lastFolds: '4' }, group, { width: 1000 }).lastFolds, 4);
        assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, lastFolds: 0 }, group, { width: 1000 }).lastFolds, 1);
        const orb = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, lastFolds: 3, useOrbit: true }, group, { width: 1000 });
        assert.equal(orb.lastFolds, 1, `${label0}: by orbits one fold`);
        assert.ok(orb.sidePerms, 'by orbits the side permutations');
        assert.match(cs.status(), /, by orbits \(the last fold only\), /);
        const dom = cs.update({ colorRule: COLOR_RULE_SUBGROUP_DOMAIN, cosets: sub.cosets, lastFolds: 3 }, group, { width: 1000 });
        assert.equal(dom.lastFolds, 1, `${label0}: the rule 'subgroup domain' takes no k`);
        assert.equal(dom.sidePerms, null);
        assert.doesNotMatch(cs.status(), /last/);

        // ---- 2. the CPU iterator
        for (const s of new Set([0, n - 1])) {
            const base = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, permIndex: s }, group, { width: 1000 });
            for (const k of KS) {
                const label = `${label0}, placement ${s}, k = ${k}`;
                const st = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, permIndex: s, lastFolds: k }, group, { width: 1000 });
                assert.equal(st.lastFolds, k);
                assert.equal(st.next, base.next, `${label}: the same class table`);
                tot.runs++;
                const a0 = startArray();
                const a1 = a0.slice();
                const c0 = new Uint8Array(POINTS), c1 = new Uint8Array(POINTS);
                const counters = new Uint8Array(POINTS * k);
                const walks = [];   // walks[t][j]: the walk of the fold of point j at step t
                for (let t = 0; t < STEPS; t++) {
                    const prev = a1.slice();
                    iterateCpuBatch({ ...arg, colorSym: base, array: a0, classes: c0 });
                    iterateCpuBatch({ ...arg, colorSym: st, array: a1, classes: c1, counters, step: t });
                    const W = [];
                    for (let j = 0; j < POINTS; j++) {
                        const q = 4 * j;
                        assert.ok(a1[q] === a0[q] && a1[q + 1] === a0[q + 1] && a1[q + 2] === a0[q + 2],
                            `${label}: step ${t}, point ${j}: k moves the point`);
                        tot.points++;
                        assert.equal(a1[q + 3], c1[j], `${label}: w is the class`);
                        // the walk of this step's fold, the library's: the hit is the map of the point before
                        const w = walkOf(group, plan, st.next, toGroup(...mapOf(prev[q], prev[q + 1])));
                        W.push(w);
                        assert.equal(c0[j], w[0], `${label}: step ${t}, point ${j}: k = 1 is the walk of the last fold`);
                        tot.kOne++;
                        // the walk of the last k folds (since the restart: the first k-1 steps)
                        let c = 0;
                        for (let u = Math.max(0, t - k + 1); u < t; u++) c = walks[u][j][c];
                        c = w[c];
                        assert.equal(c1[j], c, `${label}: step ${t}, point ${j}: class ${c1[j]}, the last folds walk to ${c}`);
                        tot.hits++;
                        if (c1[j] !== c0[j]) tot.moved++;
                        if (t < k - 1) tot.short++;
                    }
                    walks.push(W);
                }
            }
        }
    }
}
assert.ok(tot.moved > 0.05 * tot.hits, `k > 1 should change the classes of some hits: ${tot.moved} of ${tot.hits}`);

// ═════════════════════════════════════════════════════════════════════════════
//  3. the engine's parameter
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(COLOR_SYMMETRY_DEFAULTS.lastFolds, 1);
    assert.equal(COLOR_MAX_LAST_FOLDS, 16);
    assert.deepEqual([0, 1, 3, '5', 99, -2, NaN, 2.7].map(v => lastFoldsOf({ lastFolds: v })), [1, 1, 3, 5, 16, 1, 1, 2]);
    assert.equal(lastFoldsOf({}), 1);
    assert.equal(lastFoldsOf(null), 1);
    assert.equal(withColorDefaults({ symmetry: { enabled: true } }).symmetry.lastFolds, 1, 'a document without the key: 1');
    assert.equal(withColorDefaults({ symmetry: { lastFolds: 4 } }).symmetry.lastFolds, 4, 'the key a document has stays');

    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    const p = pat.getParams();
    assert.ok(p.symmetry.lastFolds, 'the parameter of the last folds');
    assert.equal(p.symmetry.lastFolds.getValue(), 1);
    p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD);
    p.symmetry.lastFolds.setValue(4);
    assert.equal(p.symmetry.getValue().lastFolds, 4, 'saved');
    assert.equal(pat.getColorClasses().rule, COLOR_RULE_LAST_FOLD, 'the panel hears the rule');

    pat.setParamsMap({ symmetry: { enabled: true, colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ba ab ab', lastFolds: 6 } }, true);
    assert.equal(p.symmetry.lastFolds.getValue(), 6, 'loaded');

    // a document of before the last folds opens with 1
    const fresh = IteratedAttractorCreator.create();
    fresh.init(null);
    fresh.setParamsMap({ symmetry: { enabled: true, colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ba ab ab' } }, true);
    assert.equal(fresh.getParams().symmetry.lastFolds.getValue(), 1);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the shaders
// ═════════════════════════════════════════════════════════════════════════════
{
    const { ShaderFragments } = await import('../../lib/shaders/shaders.js');
    const fold = ShaderFragments.subgroupFold;
    const steps = fold.slice(fold.indexOf('void subFoldSteps('));
    assert.match(steps, /cls = subNextClass\(cls, g\);\s*#ifdef SUB_FOLD_CROSSED\s*SUB_FOLD_CROSSED\(g\);\s*#endif/,
        'the library\'s fold calls SUB_FOLD_CROSSED after the class steps across a side');

    const sh = await import('../../apps/attractors/js/shaders/modules.js');
    const S = sh.Shaders;
    assert.match(S.fold_counters_pre, /void countersCross\(int side\);/);
    assert.match(S.fold_counters_frag, /void countersCross\(int side\)\{/);
    assert.match(S.fold_counters_frag, /out uvec4 outCounters;/);
    assert.match(S.fold_counters_frag, /gCounters = cntSet\(texelFetch\(uCounters, pix, 0\), uResetSlot, 0u\);/,
        'the counter of the step starts from F');
    assert.match(S.fold_counters_frag, /subFoldSteps\(p, scale, cls, inDomain, uMaxIter\);/);
    assert.match(S.last_folds_common, /uint cntGet\(uvec4 cnt, int i\)/);
    assert.match(S.last_folds_common, /uvec4 cntSet\(uvec4 cnt, int i, uint v\)/);
    assert.match(S.symmetrization_class_frag,
        /#ifdef CLASS_FROM_COUNTERS\s*cls = int\(cntGet\(texelFetch\(uCounters, ivec2\(gl_FragCoord\.xy\), 0\), uReadSlot\)\);\s*#endif/);

    // the programs: the counters' defines the call, the class pass reads the counters
    const progSrc = readFileSync(new URL('../../apps/attractors/js/att_programs.js', import.meta.url), 'utf8');
    const defOf = (name) => {
        const m = progSrc.match(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n\\}`));
        assert.ok(m, `the program ${name}`);
        return m[1];
    };
    const fc = defOf('foldCounters'), ck = defOf('symmetrizationClassK');
    assert.ok(fc.includes(`#define SUB_FOLD_CROSSED(side) countersCross(side)\\n`), 'foldCounters defines SUB_FOLD_CROSSED');
    assert.match(fc, /lastFoldsCommon, foldCountersPre, subgroupFoldFrag, smoothWordFrag, foldCountersFrag/, 'the prototype before the fold, the frag after it');
    assert.ok(ck.includes('#define CLASS_FROM_COUNTERS 1\\n'), 'symmetrizationClassK reads the counters');
    assert.match(ck, /lastFoldsCommon, subgroupFoldFrag, smoothWordFrag, symClassFrag/);
    assert.match(progSrc, /foldCounters,\s*symmetrizationClassK,\s*\}, false\);/, 'both registered');

    // every sampler of the programs' own chunks is bound by the GPU iterator's step with k > 1
    // (symUni gives the group and the subgroup's domain)
    const samplersOf = (txt) => [...txt.matchAll(/uniform\s+(?:highp\s+)?u?sampler2D\s+(\w+)\s*;/g)].map(m => m[1]);
    const own = new Set([...samplersOf(S.symmetrization_class_pre), ...samplersOf(S.fold_counters_frag), ...samplersOf(S.symmetrization_class_frag)]);
    assert.deepEqual([...own].sort(), ['uCounters', 'uGroupData', 'uPointsData', 'uSubData'], 'the samplers of the two programs');
    const gpuSrc = readFileSync(new URL('../../apps/attractors/js/iterator_gpu.js', import.meta.url), 'utf8');
    const kBranch = gpuSrc.slice(gpuSrc.indexOf('if (k > 1) {'), gpuSrc.indexOf("getProgram(gl, 'symmetrizationClass')"));
    assert.ok(kBranch.includes("'foldCounters'") && kBranch.includes("'symmetrizationClassK'"), 'the step with k > 1 runs both programs');
    const symUniSrc = gpuSrc.slice(gpuSrc.indexOf('const symUni = {'), gpuSrc.indexOf('const coloringUni'));
    for (const prog of ['foldCounters', 'symmetrizationClassK']) {
        const at = kBranch.indexOf(`'${prog}'`);
        const block = kBranch.slice(at, kBranch.indexOf('.blit(', at));
        assert.ok(block.includes('setUniforms(symUni)'), `${prog} takes symUni`);
        for (const s of own) {
            const bound = new RegExp(`\\b${s}\\s*:`).test(block) || new RegExp(`\\b${s}\\s*:|symUni\\.${s}\\s*=`).test(symUniSrc);
            assert.ok(bound, `${prog} binds ${s}`);
        }
    }
}

console.log(`groups ${tot.groups}, subgroups ${tot.subgroups}, runs ${tot.runs} (k = ${KS.join(', ')}, placements 0 and n-1)`);
console.log(`2: ${tot.points} points as with k = 1; ${tot.kOne} classes of k = 1 the walk of the last fold; `
    + `${tot.hits} classes of k > 1 the walk of the last k folds (${tot.short} in the first k-1 steps), ${tot.moved} unlike k = 1`);
console.log('color_symmetry_last_folds: ALL PASSED');
