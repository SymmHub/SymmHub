/*
  tests/attractors/color_symmetry_rules.mjs — SymChaos colour symmetry, phase A of
  docs/symchaos_color_symmetry_plan.md: the class of the points, on the CPU.

  A subgroup H of the group G splits G's tiles into classes; the fold of a point into F
  reads the class of the tile it came from (AttractorColorSym.js, iterateCpuBatch).

    1. 'last fold': the points are the plain fold's, number for number; the class is the
       library's (fastFoldPoint with the class table), and the class of the tile the image
       landed in by the library's own step-by-step fold (SubgroupDomain.subgroupFold)
    2. 'subgroup domain': before the map a point of class c moves by T_c; each step equals
       the library calls (the cell transform, the map, fastFoldPoint with the class table),
       and the moved points lie in the domain of H (SubgroupDomain.subgroupImage keeps them)
    3. AttractorColorSym: the rule, the cosets, the status, no rebuild without a change
    4. the engine: the parameters, the rule switches the fold on, the status is not saved

  Wallpaper groups, the subgroups of index 2 to 4 of the catalogue (sublib), the Clifford
  attractor in a box turned and scaled against the group.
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
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/attractors/att_wp.html' },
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
    GroupMakerFactory,
    iterateCpuBatch,
    createAttractorColorSym,
    colorRuleOf,
    normalizeCosets,
    COLOR_RULE_OFF,
    COLOR_RULE_LAST_FOLD,
    COLOR_RULE_SUBGROUP_DOMAIN,
    buildFastFoldPlan,
    fastFoldPoint,
    iPoint,
    cMul,
    cDiv,
    cAdd,
    cSub,
    cPolar,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { subgroupFold, subgroupImage } = await import('../../lib/grouplib/SubgroupDomain.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');

const TYPES = ['*442', '442', '4*2', '632', '3*3', '2222', '22*'];
const POINTS = 300;
const STEPS = 10;
const MAX_ITER = 60;

// the attractor's box against the group: turned, scaled, moved (attractor -> group coordinates)
const S = cPolar(0.45, 0.37);
const T = [0.031, -0.047];
const bufTrans = { transScale: S, transCenter: T };
const toGroup = (x, y) => cAdd(cMul(S, [x, y]), T);
const toAtt = (p) => cDiv(cSub(p, T), S);

let mSeed = 20261212;
function rnd() {
    mSeed = (mSeed * 1103515245 + 12345) & 0x7fffffff;
    return mSeed / 0x7fffffff;
}

function startArray() {
    const a = new Float64Array(4 * POINTS);
    for (let i = 0; i < POINTS; i++) {
        a[4 * i]     = 2 * rnd() - 1;
        a[4 * i + 1] = 2 * rnd() - 1;
        a[4 * i + 2] = 0;
        a[4 * i + 3] = i;
    }
    return a;
}

const near = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol * (1 + Math.abs(a) + Math.abs(b));

const gmf = GroupMakerFactory();
const wpMaker = gmf.getObject('Wallpaper');
const clifford = AttractorsFactory().getObject('Clifford');
const step = (x, y) => {
    const p1 = { x: 0, y: 0 };
    clifford.cpuIteratePoint({ x, y }, p1);
    return [p1.x, p1.y];
};

/** the group of a wallpaper type and its subgroups of index 2 to 4, a few of each index */
function groupAndSubgroups(type) {
    wpMaker.getParams().type.setValue(type);
    const g = wpMaker.getGroup();
    const group = (g instanceof Group) ? g : new Group(g);
    // the presentation from the domain: one generator a side, in the order of the sides
    const pres = groupPresentation(group);
    const data = subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 4 });
    const subs = [];
    for (const index of [2, 3, 4]) subs.push(...data.subgroups.filter(s => s.index === index).slice(0, 2));
    return { group, subs };
}

const tot = {
    groups: 0, subgroups: 0, steps: 0,
    sameAsPlain: 0, classLib: 0, classSteps: 0, classStepsSkipped: 0,
    subStepLib: 0, inDomainH: 0, inDomainHSkipped: 0, moved: 0,
};

// ═════════════════════════════════════════════════════════════════════════════
//  1 and 2. the two rules against the library
// ═════════════════════════════════════════════════════════════════════════════
for (const type of TYPES) {
    const { group, subs } = groupAndSubgroups(type);
    assert.ok(subs.length > 0, `${type}: no subgroups of index 2 to 4`);
    tot.groups++;
    const plan = buildFastFoldPlan(group);
    const symmetry = { enabled: true, maxIter: MAX_ITER };
    const cs = createAttractorColorSym();
    cs.init(null);

    for (const sub of subs) {
        tot.subgroups++;
        const label = `${type} ${sub.subgroup || sub.cosets}`;
        const last = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets }, group);
        assert.ok(last, `${label}: no colour state (${cs.status()})`);
        assert.equal(last.n, sub.index, `${label}: index`);
        assert.equal(last.moveToCell, false);
        const table = { next: last.next };
        const domain = cs.getDomain();
        const foldOpt = { plan, subNext: last.next, maxResidualSteps: MAX_ITER };

        // ---- 1. the last fold, in step with the plain fold
        const a0 = startArray();
        const a1 = a0.slice();
        const c1 = new Uint8Array(POINTS);
        const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan };
        for (let k = 0; k < STEPS; k++) {
            const prev = a1.slice();
            iterateCpuBatch({ ...arg, colorSym: null, array: a0 });
            iterateCpuBatch({ ...arg, colorSym: last, array: a1, classes: c1 });
            tot.steps++;
            for (let i = 0; i < POINTS; i++) {
                const j = 4 * i;
                assert.ok(a1[j] === a0[j] && a1[j + 1] === a0[j + 1],
                    `${label}: last fold, step ${k}, point ${i}: (${a1[j]}, ${a1[j + 1]}) is not the plain fold's (${a0[j]}, ${a0[j + 1]})`);
                tot.sameAsPlain++;
                // the library calls from the point before the step
                const y = toGroup(...step(prev[j], prev[j + 1]));
                const r = fastFoldPoint(group, y, foldOpt);
                assert.equal(c1[i], r.cls, `${label}: last fold, step ${k}, point ${i}: class ${c1[i]}, the library's ${r.cls}`);
                assert.equal(a1[j + 3], r.cls, `${label}: the fourth number is the class`);
                tot.classLib++;
                // the class of the tile, by the library's own fold side by side
                const s = subgroupFold({ group, table, pnt: iPoint([y[0], y[1], 0, 0]), maxIterations: 400 });
                if (r.inDomain && s.inDomain && Math.hypot(s.pnt.v[0] - r.p[0], s.pnt.v[1] - r.p[1]) < 1e-9) {
                    assert.equal(s.cls, r.cls, `${label}: step ${k}, point ${i}: subgroupFold says class ${s.cls}, fastFoldPoint ${r.cls}`);
                    tot.classSteps++;
                } else {
                    tot.classStepsSkipped++;   // on a side of F, where the two folds may part
                }
            }
        }

        // ---- 2. the subgroup's domain
        const sd = cs.update({ colorRule: COLOR_RULE_SUBGROUP_DOMAIN, cosets: sub.cosets }, group);
        assert.ok(sd && sd.moveToCell, `${label}: subgroup domain state`);
        assert.equal(cs.getDomain(), domain, `${label}: the same group and cosets do not rebuild the domain`);
        const a2 = startArray();
        const c2 = new Uint8Array(POINTS);
        for (let k = 0; k < STEPS; k++) {
            const prev = a2.slice();
            const prevC = c2.slice();
            iterateCpuBatch({ ...arg, colorSym: sd, array: a2, classes: c2 });
            for (let i = 0; i < POINTS; i++) {
                const j = 4 * i;
                // z = T_c(x), the map, the fold with the class
                let z = [prev[j], prev[j + 1]];
                const c = prevC[i];
                if (c > 0) {
                    const zg = sd.cells[c].transform(iPoint([...toGroup(z[0], z[1]), 0, 0])).v;
                    z = toAtt([zg[0], zg[1]]);
                    tot.moved++;
                    // the moved point lies in the domain of H: its image there is itself
                    const img = subgroupImage({ group, table, domain, pnt: iPoint([zg[0], zg[1], 0, 0]), maxIterations: 400 });
                    if (img.inDomain && Math.hypot(img.pnt.v[0] - zg[0], img.pnt.v[1] - zg[1]) < 1e-9) {
                        tot.inDomainH++;
                    } else {
                        // on a wall of H's domain the image may be the paired point
                        const g0 = toGroup(prev[j], prev[j + 1]);
                        const f = fastFoldPoint(group, g0, { plan, subNext: sd.next, maxResidualSteps: MAX_ITER });
                        assert.ok(Math.hypot(f.p[0] - g0[0], f.p[1] - g0[1]) < 1e-9,
                            `${label}: step ${k}, point ${i}: T_${c}(x) is not in the domain of H`);
                        tot.inDomainHSkipped++;
                    }
                }
                const y = toGroup(...step(z[0], z[1]));
                const r = fastFoldPoint(group, y, foldOpt);
                const x1 = toAtt(r.p);
                assert.ok(near(a2[j], x1[0], 1e-9) && near(a2[j + 1], x1[1], 1e-9),
                    `${label}: subgroup domain, step ${k}, point ${i}: (${a2[j]}, ${a2[j + 1]}) against the library's (${x1[0]}, ${x1[1]})`);
                assert.equal(c2[i], r.cls, `${label}: subgroup domain, step ${k}, point ${i}: class`);
                tot.subStepLib++;
            }
        }
    }
}
assert.ok(tot.moved > 0, 'the second rule moved no point: the test tells nothing');
assert.ok(tot.classStepsSkipped <= 0.01 * (tot.classSteps + tot.classStepsSkipped), `too many points on the sides of F: ${tot.classStepsSkipped}`);

// ═════════════════════════════════════════════════════════════════════════════
//  3. AttractorColorSym
// ═════════════════════════════════════════════════════════════════════════════
{
    const { group, subs } = groupAndSubgroups('*442');
    const cs = createAttractorColorSym();
    cs.init(null);
    assert.equal(cs.update({ colorRule: COLOR_RULE_OFF, cosets: subs[0].cosets }, group), null);
    assert.equal(cs.status(), COLOR_RULE_OFF);
    assert.equal(cs.update({ colorRule: 'a rule nobody knows', cosets: subs[0].cosets }, group), null, 'an unknown rule is off');
    assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: '  ' }, group), null);
    assert.match(cs.status(), /^no subgroup/);
    assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ab ba' }, group), null, 'two permutations for a group of more generators');
    assert.match(cs.status(), /^no subgroup/);
    // permutations of no subgroup: a mirror of *442 taken to a 3-cycle (the relator a^2)
    assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: 'bca abc abc' }, group), null, 'a 3-cycle for a mirror');
    assert.match(cs.status(), /^no subgroup: the relator \S+ takes coset [a-z] to [a-z]$/);
    assert.equal(cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: subs[0].cosets }, null), null);
    assert.equal(cs.status(), 'no group');
    const st = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: ` ${subs[0].cosets.replace(/ /g, '   ')} ` }, group);
    assert.ok(st, 'the cosets with extra spaces');
    assert.match(cs.status(), new RegExp(`^index ${subs[0].index}`));
    assert.equal(st.next.length, st.n);
    assert.equal(st.cells.length, st.n);
    assert.equal(st.m, group.getFundDomain().length);
    assert.equal(normalizeCosets(' ab,  ba '), 'ab ba');
    assert.equal(colorRuleOf({}), COLOR_RULE_OFF);
    assert.equal(colorRuleOf(null), COLOR_RULE_OFF);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the engine's parameters
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    const p = pat.getParams();
    assert.ok(p.symmetry.colorRule && p.symmetry.cosets && p.symmetry.colorStatus, 'the colour parameters');
    assert.equal(p.symmetry.colorRule.getValue(), COLOR_RULE_OFF, 'colour is off by default');
    p.symmetry.enabled.setValue(false);
    p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD);
    assert.equal(p.symmetry.enabled.getValue(), true, 'the rule switches the fold on');
    p.symmetry.cosets.setValue('abc bca');
    const saved = p.symmetry.getValue();
    assert.equal(saved.colorRule, COLOR_RULE_LAST_FOLD);
    assert.equal(saved.cosets, 'abc bca');
    assert.ok(!('status' in saved) && !('colorStatus' in saved), 'the status line is not saved');

    pat.setParamsMap({ symmetry: { enabled: true, maxIter: 5, colorRule: COLOR_RULE_SUBGROUP_DOMAIN, cosets: 'ba ab ab' } }, true);
    assert.equal(p.symmetry.colorRule.getValue(), COLOR_RULE_SUBGROUP_DOMAIN);
    assert.equal(p.symmetry.cosets.getValue(), 'ba ab ab');

    // a document of before the colours opens with colour off
    const fresh = IteratedAttractorCreator.create();
    fresh.init(null);
    fresh.setParamsMap({ symmetry: { enabled: true, maxIter: 7 } }, true);
    assert.equal(fresh.getParams().symmetry.colorRule.getValue(), COLOR_RULE_OFF);
    assert.equal(fresh.getParams().symmetry.cosets.getValue(), '');
}

console.log(`groups ${tot.groups}, subgroups ${tot.subgroups}, ${POINTS} points x ${STEPS} steps each`);
console.log(`last fold: ${tot.sameAsPlain} points the plain fold's; ${tot.classLib} classes the library's; ${tot.classSteps} checked by the step-by-step fold (${tot.classStepsSkipped} on a side, skipped)`);
console.log(`subgroup domain: ${tot.subStepLib} steps the library's; ${tot.moved} points moved by T_c, ${tot.inDomainH} in the domain of H (${tot.inDomainHSkipped} on its walls)`);
console.log('color_symmetry_rules: ALL PASSED');
