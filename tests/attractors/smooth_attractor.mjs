/*
  tests/attractors/smooth_attractor.mjs — SymChaos: the map smoothed on the orbifold, the CPU
  path (docs/symchaos_smooth_attractor_plan.md, phase A; the library: grouplib SmoothCopies.js,
  tests/grouplib/smooth_copies.mjs)

    node tests/attractors/smooth_attractor.mjs

    1. off: no plan, and the plan of a group of mirrors only, step the points as today,
       number for number
    2. δ -> 0: every mode steps the points as today, number for number, the classes of the
       rule 'last fold' too
    3. mean, equivariant and shortest: a step is the library's smoothed map of the point in
       the group's coordinates, folded; some points mix copies; under shortest the class is
       the plain fold's of the step (no walk)
    4. random: a step takes the copy the random number draws (the library's weights), the
       class walks the copy's sides before the fold's (fastFoldPoint from that class)
    4b. the rule 'subgroup domain' (phase D): δ -> 0 steps as today, classes too; a step is
       the library's smoothCellPoint of the point before its move, at the moved point, folded
       with the class from F's (random: the copy drawn, no walk)
    5. the engine: off and 0.05 by default; saved and loaded; a document without the keys
       opens with off; AutoPerf runs a smoothed workload on the GPU (since phase B), at a higher
       cost, shortest's higher still

  Wallpaper groups and a hyperbolic triangle group, the Clifford attractor in a box turned
  and scaled against the group.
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
    buildFastFoldPlan,
    fastFoldPoint,
    makeSmoothPlan,
    makeSmoothBuffer,
    SMOOTH_DEFAULTS,
    withSmoothDefaults,
    probeHardwareCapabilities,
    planAutoRun,
    computeWorkloadCost,
    PERF_MODE_AUTO,
    cMul,
    cAdd,
    cDiv,
    cSub,
    cPolar,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { Group_WP, Group_KLM, smoothCopies, smoothPoint, smoothCellPoint, copyWord } = await import('../../lib/grouplib/grouplib.js');
const { iPoint } = await import('../../lib/invlib/invlib.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');

const quiet = (fn) => {
    const { log, warn, info } = console;
    console.log = console.warn = console.info = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; console.info = info; }
};

const POINTS = 200;
const STEPS = 8;
const MAX_ITER = 60;
const MODES = ['random', 'mean', 'equivariant', 'shortest'];

const asGroup = (g) => (g instanceof Group) ? g : new Group(g);
const GROUPS = [
    ['442', asGroup(quiet(() => new Group_WP({ type: '442' }).getGroup()))],
    ['632', asGroup(quiet(() => new Group_WP({ type: '632' }).getGroup()))],
    ['xx',  asGroup(quiet(() => new Group_WP({ type: 'xx' }).getGroup()))],
    ['4*2', asGroup(quiet(() => new Group_WP({ type: '4*2' }).getGroup()))],
    ['245', asGroup(quiet(() => new Group_KLM({ K: 2, L: 4, M: 5 }).getGroup()))],
];

let mSeed = 20261213;
function rnd() {
    mSeed = (Math.imul(mSeed, 1664525) + 1013904223) >>> 0;
    return mSeed / 4294967296;
}
/** a random generator of its own, from a seed: the iterator's and the test's replay */
function lcg(seed) {
    let s = seed >>> 0;
    return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

const clifford = quiet(() => AttractorsFactory().getObject('Clifford'));

/** the attractor's box against a group: its scale about F's size, turned, moved */
function boxFor(plan) {
    const S = cPolar(0.4 * plan.R, 0.37);
    const T = cAdd(plan.centre, [0.031 * plan.R, -0.047 * plan.R]);
    return { bufTrans: { transScale: S, transCenter: T },
             toGroup: (x, y) => cAdd(cMul(S, [x, y]), T),
             toAtt:   (p) => cDiv(cSub(p, T), S) };
}

/** points of F (in the attractor's coordinates): random points stepped once with the fold */
function startArray(arg) {
    const a = new Float64Array(4 * POINTS);
    for (let i = 0; i < POINTS; i++) {
        a[4 * i]     = 4 * rnd() - 2;
        a[4 * i + 1] = 4 * rnd() - 2;
    }
    iterateCpuBatch({ ...arg, array: a });
    return a;
}

const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k] || (Number.isNaN(v) && Number.isNaN(b[k])));
const tot = { off: 0, zero: 0, mixed: 0, checked: 0, random: 0, copied: 0, classes: 0, cellZero: 0, cellSteps: 0, cellMixed: 0, cellMoved: 0 };

for (const [label, group] of GROUPS) {
    const plan0 = makeSmoothPlan(group, { mode: 'mean', width: 0.1 });
    const { bufTrans, toGroup, toAtt } = boxFor(plan0);
    const foldPlan = buildFastFoldPlan(group);
    const symmetry = { enabled: true, maxIter: MAX_ITER };
    const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan: foldPlan };
    // the map in the group's coordinates, as the iterator makes it
    const mapG = (gx, gy, res) => {
        const q = toAtt([gx, gy]);
        const p1 = { x: 0, y: 0 };
        clifford.cpuIteratePoint({ x: q[0], y: q[1] }, p1);
        const z = toGroup(p1.x, p1.y);
        res[0] = z[0]; res[1] = z[1];
        return res;
    };

    // ---- 1. off
    {
        const a0 = startArray(arg), a1 = a0.slice(), a2 = a0.slice();
        const mirrors = makeSmoothPlan(asGroup(quiet(() => new Group_WP({ type: '*442' }).getGroup())), { mode: 'mean', width: 0.1 });
        assert.equal(mirrors.paired, 0);
        for (let t = 0; t < STEPS; t++) {
            iterateCpuBatch({ ...arg, array: a0 });
            iterateCpuBatch({ ...arg, array: a1, smooth: null });
            iterateCpuBatch({ ...arg, array: a2, smooth: mirrors });
        }
        assert.ok(same(a0, a1) && same(a0, a2), `${label}: off steps as today`);
        tot.off++;
    }

    // ---- 2. δ -> 0, with and without the colour
    const pres = groupPresentation(group);
    const sub = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 3 }))
        .subgroups.find(s => s.index >= 2);
    assert.ok(sub, `${label}: a subgroup`);
    const cs = createAttractorColorSym();
    cs.init(null);
    const st = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets }, group, { width: 1000 });
    assert.ok(st && st.next, `${label}: the colour state`);
    for (const mode of MODES) {
        const plan = makeSmoothPlan(group, { mode, width: 0.1 });
        plan.delta = 0;
        const a0 = startArray(arg), a1 = a0.slice();
        const c0 = new Uint8Array(POINTS), c1 = new Uint8Array(POINTS);
        for (let t = 0; t < STEPS; t++) {
            iterateCpuBatch({ ...arg, array: a0, colorSym: st, classes: c0 });
            iterateCpuBatch({ ...arg, array: a1, colorSym: st, classes: c1, smooth: plan, random: lcg(t) });
        }
        assert.ok(same(a0, a1), `${label} ${mode}: δ = 0 steps as today`);
        assert.ok(same(c0, c1), `${label} ${mode}: δ = 0, the classes as today`);
        tot.zero++;
    }

    // ---- 3. mean, equivariant and shortest: the library's map, folded
    for (const mode of ['mean', 'equivariant', 'shortest']) {
        const plan = makeSmoothPlan(group, { mode, width: 0.25 });
        const a = startArray(arg);
        const cls = new Uint8Array(POINTS);
        for (let t = 0; t < 3; t++) {
            const prev = a.slice();
            iterateCpuBatch({ ...arg, array: a, smooth: plan, colorSym: st, classes: cls });
            const buf = makeSmoothBuffer();
            for (let j = 0; j < POINTS; j++) {
                const q = 4 * j;
                const g = toGroup(prev[q], prev[q + 1]);
                const out = [0, 0];
                const n = smoothPoint(plan, buf, g[0], g[1], mapG, out);
                if (n > 1) tot.mixed++;
                const res = fastFoldPoint(group, out, { plan: foldPlan, subNext: st.next, initClass: 0, maxResidualSteps: MAX_ITER });
                const want = toAtt(res.p);
                const err = Math.hypot(want[0] - a[q], want[1] - a[q + 1]);
                assert.ok(err < 1e-9, `${label} ${mode}: step ${t}, point ${j}: ${err} from the library's`);
                assert.equal(cls[j], res.cls, `${label} ${mode}: step ${t}, point ${j}: the class the plain fold's`);
                tot.checked++;
            }
        }
    }

    // ---- 4. random: the copy drawn, the class walked along its sides
    {
        const plan = makeSmoothPlan(group, { mode: 'random', width: 0.25 });
        const a = startArray(arg);
        const cls = new Uint8Array(POINTS);
        for (let t = 0; t < 4; t++) {
            const prev = a.slice();
            iterateCpuBatch({ ...arg, array: a, colorSym: st, classes: cls, smooth: plan, random: lcg(100 + t) });
            const replay = lcg(100 + t);
            const buf = makeSmoothBuffer();
            for (let j = 0; j < POINTS; j++) {
                const q = 4 * j;
                const g = toGroup(prev[q], prev[q + 1]);
                const n = smoothCopies(plan, g[0], g[1], buf);
                let k = 0;
                if (n > 1) {
                    let u = replay();
                    while (k < n - 1 && u >= buf.w[k]) { u -= buf.w[k]; k++; }
                }
                const word = k > 0 ? copyWord(buf, k) : [];
                let c = 0;
                for (const side of word) c = st.next[c][side];
                const img = mapG(buf.x[k] ?? g[0], buf.y[k] ?? g[1], [0, 0]);
                const res = fastFoldPoint(group, img, { plan: foldPlan, subNext: st.next, initClass: c, maxResidualSteps: MAX_ITER });
                const want = toAtt(res.p);
                const err = Math.hypot(want[0] - a[q], want[1] - a[q + 1]);
                assert.ok(err < 1e-9, `${label} random: step ${t}, point ${j}: ${err} from the copy drawn`);
                assert.equal(cls[j], res.cls, `${label} random: step ${t}, point ${j}: the class walks the copy's sides`);
                tot.random++;
                if (k > 0) { tot.copied++; if (c !== 0) tot.classes++; }
            }
        }
    }
}
// ---- 4b. the rule 'subgroup domain'
for (const [label, group] of GROUPS) {
    const plan0 = makeSmoothPlan(group, { mode: 'mean', width: 0.1 });
    const { bufTrans, toGroup, toAtt } = boxFor(plan0);
    const foldPlan = buildFastFoldPlan(group);
    const symmetry = { enabled: true, maxIter: MAX_ITER };
    const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan: foldPlan };
    const mapG = (gx, gy, res) => {
        const q = toAtt([gx, gy]);
        const p1 = { x: 0, y: 0 };
        clifford.cpuIteratePoint({ x: q[0], y: q[1] }, p1);
        const z = toGroup(p1.x, p1.y);
        res[0] = z[0]; res[1] = z[1];
        return res;
    };
    const pres = groupPresentation(group);
    const sub = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 3 }))
        .subgroups.find(s => s.index >= 2);
    const cs = createAttractorColorSym();
    cs.init(null);
    const st = quiet(() => cs.update({ colorRule: COLOR_RULE_SUBGROUP_DOMAIN, cosets: sub.cosets }, group, { width: 1000 }));
    assert.ok(st && st.moveToCell && st.cells, `${label}: the second rule's state`);
    // the points folded once with their classes (the second rule's points, as a run has them)
    const startCells = () => {
        const a = startArray(arg), c = new Uint8Array(POINTS);
        iterateCpuBatch({ ...arg, array: a, colorSym: st, classes: c });
        return [a, c];
    };
    for (const mode of MODES) {
        const plan = makeSmoothPlan(group, { mode, width: 0.1, cells: true });
        plan.delta = 0;
        const [a0, c0] = startCells(), a1 = a0.slice(), c1 = c0.slice();
        for (let t = 0; t < STEPS; t++) {
            iterateCpuBatch({ ...arg, array: a0, colorSym: st, classes: c0 });
            iterateCpuBatch({ ...arg, array: a1, colorSym: st, classes: c1, smooth: plan, random: lcg(t) });
        }
        assert.ok(same(a0, a1), `${label} ${mode}: δ = 0 by the second rule steps as today`);
        assert.ok(same(c0, c1), `${label} ${mode}: δ = 0 by the second rule, the classes as today`);
        tot.cellZero++;
    }
    for (const mode of ['random', 'mean', 'equivariant', 'shortest']) {
        const plan = makeSmoothPlan(group, { mode, width: 0.25, cells: true });
        const [a, cls] = startCells();
        for (let t = 0; t < 3; t++) {
            const prev = a.slice(), prevCls = cls.slice();
            iterateCpuBatch({ ...arg, array: a, colorSym: st, classes: cls, smooth: plan, random: lcg(300 + t) });
            const replay = lcg(300 + t);
            const buf = makeSmoothBuffer();
            for (let j = 0; j < POINTS; j++) {
                const q = 4 * j;
                const c = prevCls[j];
                const x = toGroup(prev[q], prev[q + 1]);
                // the moved point as the iterator has it: z, in the attractor's coordinates, back
                const zg = c > 0 ? st.cells[c].transform(iPoint([x[0], x[1], 0, 0])).v : x;
                const z = toGroup(...toAtt(zg));
                const out = [0, 0];
                const n = smoothCellPoint(plan, buf, x[0], x[1], { cls: c, next: st.next, cells: st.cells, zx: z[0], zy: z[1] }, mapG, out, replay);
                if (n > 1) tot.cellMixed++;
                if (mode === 'random' && n > 1 && buf.chosen > 0) tot.cellMoved++;
                const res = fastFoldPoint(group, out, { plan: foldPlan, subNext: st.next, initClass: 0, maxResidualSteps: MAX_ITER });
                const want = toAtt(res.p);
                const err = Math.hypot(want[0] - a[q], want[1] - a[q + 1]);
                assert.ok(err < 1e-9, `${label} ${mode}: step ${t}, point ${j}: ${err} from the library's`);
                assert.equal(cls[j], res.cls, `${label} ${mode}: step ${t}, point ${j}: the class the fold's`);
                tot.cellSteps++;
            }
        }
    }
}
assert.ok(tot.cellMixed > 50 && tot.cellMoved > 20, `by the second rule: ${tot.cellMixed} mixed, random from another point ${tot.cellMoved}`);

assert.ok(tot.mixed > 50, `points that mix copies: ${tot.mixed}`);
assert.ok(tot.copied > 20, `steps from a copy: ${tot.copied}`);
assert.ok(tot.classes > 0, `copies in another class: ${tot.classes}`);

// ═════════════════════════════════════════════════════════════════════════════
//  5. the engine
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.deepEqual({ ...SMOOTH_DEFAULTS }, { smooth: 'off', smoothWidth: 0.05 });
    assert.deepEqual(withSmoothDefaults({ symmetry: { enabled: true } }).symmetry, { enabled: true, smooth: 'off', smoothWidth: 0.05 });
    assert.deepEqual(withSmoothDefaults({ symmetry: { smooth: 'mean', smoothWidth: 0.2 } }).symmetry, { smooth: 'mean', smoothWidth: 0.2 });
    assert.deepEqual(withSmoothDefaults({ symmetry: { smooth: 'bad', smoothWidth: 7 } }).symmetry, { smooth: 'off', smoothWidth: 0.5 });
    assert.equal(withSmoothDefaults({}).symmetry.smooth, 'off');

    const pat = quiet(() => IteratedAttractorCreator.create());
    quiet(() => pat.init(null));
    const p = pat.getParams();
    assert.ok(p.symmetry.smooth && p.symmetry.smoothWidth, 'the parameters of the smoothing');
    assert.equal(p.symmetry.smooth.getValue(), 'off');
    assert.equal(p.symmetry.smoothWidth.getValue(), 0.05);
    quiet(() => { p.symmetry.smooth.setValue('equivariant'); p.symmetry.smoothWidth.setValue(0.2); });
    const saved = p.symmetry.getValue();
    assert.equal(saved.smooth, 'equivariant', 'saved');
    assert.equal(saved.smoothWidth, 0.2, 'saved');

    quiet(() => pat.setParamsMap({ symmetry: { enabled: true, smooth: 'random', smoothWidth: 0.1 } }, true));
    assert.equal(p.symmetry.smooth.getValue(), 'random', 'loaded');
    assert.equal(p.symmetry.smoothWidth.getValue(), 0.1, 'loaded');
    quiet(() => pat.setParamsMap({ symmetry: { enabled: true } }, true));
    assert.equal(p.symmetry.smooth.getValue(), 'off', 'a document without the keys: off');
    assert.equal(p.symmetry.smoothWidth.getValue(), 0.05);

    const caps = probeHardwareCapabilities(null, {
        renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)', vendor: 'Google Inc. (NVIDIA)',
        isWebGL2: true, colorBufferFloat: true, floatBlend: true, maxVertexTexUnits: 16, maxTextureSize: 16384, fboReady: true,
    });
    const work = { symmetryEnabled: true, symmetryMaxIter: 5 };
    assert.equal(planAutoRun({ caps, mode: PERF_MODE_AUTO, workload: work }).useGPU, true);
    assert.equal(planAutoRun({ caps, mode: PERF_MODE_AUTO, workload: { ...work, smooth: 'off' } }).useGPU, true);
    // since phase B the GPU smooths too
    const sm = planAutoRun({ caps, mode: PERF_MODE_AUTO, workload: { ...work, smooth: 'mean' } });
    assert.equal(sm.useGPU, true, 'smoothing runs on the GPU');
    assert.equal(planAutoRun({ caps, mode: PERF_MODE_AUTO, workload: { symmetryEnabled: false, smooth: 'mean' } }).useGPU, true,
        'no fold, no smoothing');
    assert.ok(computeWorkloadCost({ ...work, smooth: 'random' }, false) > computeWorkloadCost(work, false));
    for (const gpu of [true, false]) {
        assert.ok(computeWorkloadCost({ ...work, smooth: 'shortest' }, gpu) > computeWorkloadCost({ ...work, smooth: 'mean' }, gpu),
            'shortest costs more than mean');
    }
}

console.log(`smooth_attractor: ${GROUPS.length} groups; off ${tot.off}, δ = 0 ${tot.zero} runs as today; ` +
    `${tot.checked} steps the library's (${tot.mixed} mixed); ${tot.random} random steps, ${tot.copied} from a copy (${tot.classes} in another class)`);
console.log(`by the rule 'subgroup domain': δ = 0 ${tot.cellZero} runs as today; ${tot.cellSteps} steps the library's ` +
    `(${tot.cellMixed} mixed; random took another point ${tot.cellMoved} times)`);
console.log('smooth_attractor: all passed');
