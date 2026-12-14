/*
  tests/attractors/color_symmetry_placement.mjs — SymChaos colour symmetry: SymPix's two
  parameters of the colouring by a subgroup, the placement and the orbits
  (docs/symchaos_color_symmetry_plan.md section 17).

    node tests/attractors/color_symmetry_placement.mjs

    1. the placed cosets (AttractorColorSym.placedCosets): τ p τ for each permutation, τ the
       exchange of 0 and s; a coset table again; the class table of the domain built from
       them is the table of the cosets given with the classes renamed by τ:
       next'[k][i] = τ(next[τ(k)][i]); s = 0 and out of range keep the cosets, twice is the
       cosets again; a normal subgroup keeps the tiles of its domain (the placement only
       recolours it)
    2. the colour state: the placement modulo the index, τ, that class table, the status, by
       orbits the grid of n x n cells whose first n cells sum to the plain histogram
    3. the CPU iterator by orbits: the points and the classes those of the colouring by
       cosets, number for number; perm[c] the class of the fold of the hit started in c
       (the library's fastFoldPoint), perm[0] the class; a hit has a cell in every row and
       in every column of the n x n cells
    4. the picture, the cells read as the shader reads them (layerCellsRead), with the hits
       in F (a map keeping F in F): at a pixel whose fold walks the classes of the cosets
       given by W, colour c lights by cosets where W(c) = s, by orbits for c = W(s) (the
       colours s·w^-1 and s·w of the tile w); by cosets a side transform permutes the
       colours, by orbits a side whose class walk keeps s keeps them
    5. the lightness: with the iterator's own hits, the colours at a pixel sum to the plain
       histogram, by cosets and by orbits, at every placement
    6. the uniforms, the problems, the engine's parameters, their defaults and the panel's max;
       the CPU draw binds every sampler of the accumulator (WebGL checks the texture of each)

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
    cosetsIndex,
    placementOf,
    placementSwap,
    placedCosets,
    layerGrid,
    layerUniforms,
    cosetTableProblems,
    buildFastFoldPlan,
    fastFoldPoint,
    iPoint,
    cMul,
    cAdd,
    cPolar,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { Group_WP } = await import('../../lib/grouplib/grouplib.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');
const {
    layerSidePerms,
    layerPlacement,
    layerCellsRead,
    densityLayersUniforms,
    densityLayersProblem,
} = await import('../../lib/symhublib/symhublib.js');

const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};

const TYPES = ['*442', '442', '4*2', '632', '3*3', '2222', '22*', '*2222'];
const POINTS = 200;
const STEPS = 6;
const MAX_ITER = 60;
const MAX_FOLD = 2000;
const SAMPLES = 40;

// the attractor's box against the group: turned, scaled, moved (attractor -> group coordinates)
const S = cPolar(0.45, 0.37);
const T = [0.031, -0.047];
const bufTrans = { transScale: S, transCenter: T };
const toGroup = (x, y) => cAdd(cMul(S, [x, y]), T);

let mSeed = 20261212;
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
const step = (x, y) => {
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
    for (const index of [2, 3, 4]) subs.push(...data.subgroups.filter(s => s.index === index).slice(0, 3));
    return { group, subs };
}

/** the permutations of a coset string, 'a' = 0 */
const permsOf = (str) => str.split(' ').map(w => Array.from(w, ch => ch.charCodeAt(0) - 97));

/** is the subgroup of the permutations normal: does the group they generate act regularly? */
function isNormal(perms) {
    const n = perms[0].length;
    const key = p => p.join(',');
    const seen = new Map([[key(perms[0].map((_, i) => i)), perms[0].map((_, i) => i)]]);
    const queue = [...seen.values()];
    while (queue.length) {
        const p = queue.shift();
        for (const g of perms) {
            const q = p.map(k => g[k]);
            if (!seen.has(key(q))) { seen.set(key(q), q); queue.push(q); }
        }
    }
    return seen.size === n;
}

/** the class walk of a fold: W[c], the class the fold of p started in c ends in */
const walkOf = (group, plan, next, p) =>
    next.map((_, c) => fastFoldPoint(group, p, { plan, subNext: next, initClass: c, maxResidualSteps: MAX_FOLD }).cls);

const tot = {
    groups: 0, subgroups: 0, placements: 0, normal: 0, normalSameTiles: 0, conjugateMoved: 0,
    orbitPoints: 0, orbitPerms: 0, pixels: 0, pixelsSkipped: 0, perfect: 0, orbitKept: 0, sums: 0,
};

// ═════════════════════════════════════════════════════════════════════════════
//  1 to 5, for each group and subgroup
// ═════════════════════════════════════════════════════════════════════════════
for (const type of TYPES) {
    const { group, subs } = groupAndSubgroups(type);
    assert.ok(subs.length > 0, `${type}: no subgroups of index 2 to 4`);
    tot.groups++;
    const plan = buildFastFoldPlan(group);
    const symmetry = { enabled: true, maxIter: MAX_ITER };
    const tInv = group.getReverseITransforms();
    const m = group.getFundDomain().length;
    // a point inside F, away from its sides: the reference of the tiles
    const x0 = fastFoldPoint(group, [0.1234, 0.0567], { plan, maxResidualSteps: MAX_FOLD }).p;

    for (const sub of subs) {
        tot.subgroups++;
        const n = sub.index;
        const label0 = `${type} ${sub.subgroup || sub.cosets} (index ${n})`;
        assert.equal(cosetsIndex(sub.cosets), n, `${label0}: the index of the cosets`);
        const cs = createAttractorColorSym();
        cs.init(null);
        const base = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets }, group, { width: 1000 });
        assert.ok(base, `${label0}: no colour state (${cs.status()})`);
        assert.equal(base.placement, 0);
        assert.deepEqual(base.swap, placementSwap(n, 0));
        const next0 = base.next;
        const tiles0 = base.cells.map(t => t.transform(iPoint([x0[0], x0[1], 0, 0])).v);
        const normal = isNormal(permsOf(sub.cosets));
        if (normal) tot.normal++;

        for (let s = 0; s < n; s++) {
            const label = `${label0}, placement ${s}`;
            tot.placements++;
            const t = placementSwap(n, s);

            // ---- 1. the placed cosets
            const placed = placedCosets(sub.cosets, s);
            const p0 = permsOf(sub.cosets), p1 = permsOf(placed);
            assert.equal(p1.length, p0.length);
            for (let g = 0; g < p0.length; g++) {
                for (let c = 0; c < n; c++) assert.equal(p1[g][c], t[p0[g][t[c]]], `${label}: generator ${g}, point ${c}`);
            }
            assert.deepEqual(cosetTableProblems({ group, cosets: placed }), [], `${label}: the placed cosets are a coset table`);
            assert.equal(placedCosets(placed, s), sub.cosets, `${label}: placed twice is the cosets again`);
            if (s === 0) assert.equal(placed, sub.cosets);

            // ---- 2. the colour state at the placement (and the same modulo the index)
            const st = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, permIndex: s + n }, group, { width: 1000 });
            assert.ok(st, `${label}: no colour state (${cs.status()})`);
            assert.equal(st.placement, s, `${label}: the placement modulo the index`);
            assert.deepEqual(st.swap, t);
            assert.equal(st.orbits, false);
            assert.equal(st.sidePerms, null, 'no side permutations by cosets');
            assert.equal(st.grid.n, n);
            assert.equal(st.grid.sum, n);
            if (s > 0) assert.match(cs.status(), new RegExp(`^index ${n}, placement ${s}(, its domain not convex)?, `));
            else assert.match(cs.status(), new RegExp(`^index ${n}(, its domain not convex)?, `));
            // the class table: the table of the cosets given, the classes renamed by τ
            for (let k = 0; k < n; k++) {
                for (let i = 0; i < m; i++) {
                    assert.equal(st.next[k][i], t[next0[t[k]][i]], `${label}: class ${k} across side ${i}`);
                }
            }
            // a normal subgroup keeps its tiles; a conjugate's domain may move
            const tiles = st.cells.map(tr => tr.transform(iPoint([x0[0], x0[1], 0, 0])).v);
            const sameTiles = tiles0.every(a => tiles.some(b => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9));
            if (normal) {
                assert.ok(sameTiles, `${label}: a normal subgroup's domain moved with the placement`);
                tot.normalSameTiles++;
            } else if (!sameTiles) {
                tot.conjugateMoved++;
            }

            const orb = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, permIndex: s, useOrbit: true }, group, { width: 1000 });
            assert.ok(orb && orb.orbits, `${label}: by orbits`);
            assert.equal(orb.next, st.next, `${label}: the orbits do not rebuild the domain`);
            assert.equal(orb.grid.n, n * n);
            assert.equal(orb.grid.sum, n);
            assert.ok(orb.grid.cols * orb.grid.rows >= n * n);
            assert.match(cs.status(), /, by orbits/);
            assert.deepEqual(orb.sidePerms, layerSidePerms(orb.next), `${label}: the side permutations of the table`);

            // ---- 3. the CPU iterator by orbits against by cosets, and the library
            if (s === n - 1) {
                for (const rule of [COLOR_RULE_LAST_FOLD, COLOR_RULE_SUBGROUP_DOMAIN]) {
                    const byCosets = cs.update({ colorRule: rule, cosets: sub.cosets, permIndex: s }, group, { width: 1000 });
                    const byOrbits = cs.update({ colorRule: rule, cosets: sub.cosets, permIndex: s, useOrbit: true }, group, { width: 1000 });
                    const a0 = startArray();
                    const a1 = a0.slice();
                    const c0 = new Uint8Array(POINTS), c1 = new Uint8Array(POINTS);
                    const perms = new Uint8Array(POINTS * n);
                    for (let j = 0; j < POINTS; j++) for (let c = 0; c < n; c++) perms[j * n + c] = c;
                    const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan };
                    for (let k = 0; k < STEPS; k++) {
                        const prev = a1.slice();
                        iterateCpuBatch({ ...arg, colorSym: byCosets, array: a0, classes: c0 });
                        iterateCpuBatch({ ...arg, colorSym: byOrbits, array: a1, classes: c1, perms });
                        for (let j = 0; j < POINTS; j++) {
                            const q = 4 * j;
                            assert.ok(a1[q] === a0[q] && a1[q + 1] === a0[q + 1] && a1[q + 3] === a0[q + 3] && c1[j] === c0[j],
                                `${label} ${rule}: step ${k}, point ${j}: by orbits is not by cosets`);
                            tot.orbitPoints++;
                            assert.equal(perms[j * n], c1[j], `${label}: perm[0] is the class`);
                            // the walk from every class, the library's (the last fold: the hit is the map of the point before)
                            if (rule === COLOR_RULE_LAST_FOLD) {
                                const y = toGroup(...step(prev[q], prev[q + 1]));
                                const w = walkOf(group, plan, byOrbits.next, y);
                                for (let c = 0; c < n; c++) assert.equal(perms[j * n + c], w[c], `${label}: step ${k}, point ${j}: the walk from ${c}`);
                                tot.orbitPerms++;
                            }
                            // the cells of the hit: one a row, one a column
                            const cols = new Set();
                            for (let r = 0; r < n; r++) cols.add(perms[j * n + byOrbits.swap[r]]);
                            assert.equal(cols.size, n, `${label}: the hit's cells share a column`);
                        }
                    }
                }
            }

            // ---- 4. the picture with the hits in F, and 5. the lightness
            for (const orbits of [false, true]) {
                const state = orbits ? orb : st;
                const sidePerms = layerSidePerms(state.next);
                for (let k = 0; k < SAMPLES; k++) {
                    const a = 2 * Math.PI * rnd(), r = 1.5 * Math.sqrt(rnd());
                    const p = [r * Math.cos(a), r * Math.sin(a)];
                    const f = fastFoldPoint(group, p, { plan, sidePerms, useOrbit: true, maxResidualSteps: MAX_FOLD });
                    if (!f.inDomain) { tot.pixelsSkipped++; continue; }
                    // the hit at the folded point, in F: the iterator's cells of it
                    const h = fastFoldPoint(group, f.p, { plan, sidePerms, useOrbit: true, maxResidualSteps: MAX_FOLD });
                    if (h.steps > 0 || h.perm.some((v, c) => v !== c)) { tot.pixelsSkipped++; continue; }   // on a side of F
                    const hitCells = orbits
                        ? new Set(Array.from({ length: n }, (_, row) => row * n + h.perm[state.swap[row]]))
                        : new Set([h.cls]);
                    const read = layerCellsRead(f.perm, n, s, orbits);
                    const lit = read.map((cell, c) => (hitCells.has(cell) ? c : -1)).filter(c => c >= 0);
                    assert.equal(lit.length, 1, `${label}${orbits ? ', by orbits' : ''}: ${lit.length} colours lit at a pixel`);
                    const W = walkOf(group, plan, next0, p);
                    const want = orbits ? W[s] : W.indexOf(s);
                    assert.equal(lit[0], want, `${label}${orbits ? ', by orbits' : ''}: colour ${lit[0]} lit, ${want} expected (walk ${W})`);
                    tot.pixels++;
                    // a side transform: q = t_i^-1(p)
                    for (let i = 0; i < m; i++) {
                        const qv = tInv[i].inverseTransform(iPoint([p[0], p[1], 0, 0])).v;
                        const q = [qv[0], qv[1]];
                        const fq = fastFoldPoint(group, q, { plan, sidePerms, useOrbit: true, maxResidualSteps: MAX_FOLD });
                        if (!fq.inDomain || Math.hypot(fq.p[0] - f.p[0], fq.p[1] - f.p[1]) > 1e-9) continue;
                        const readQ = layerCellsRead(fq.perm, n, s, orbits);
                        const litQ = readQ.findIndex(cell => hitCells.has(cell));
                        const N = next0.map(row => row[i]);   // the class walk across side i, the cosets given
                        if (!orbits) {
                            // by cosets the colours are permuted: the colour at q is N^-1 of the colour at p
                            assert.equal(N[litQ], lit[0], `${label}: side ${i} does not permute the colours`);
                            tot.perfect++;
                        } else if (N[s] === s) {
                            // by orbits a side whose walk keeps s keeps the colours
                            assert.equal(litQ, lit[0], `${label}, by orbits: side ${i} keeps s and changes the colour`);
                            tot.orbitKept++;
                        }
                    }
                }

                // 5. the iterator's hits, counted in their cells (one texel), read at pixels
                const a1 = startArray();
                const c1 = new Uint8Array(POINTS);
                const perms = new Uint8Array(POINTS * n);
                for (let j = 0; j < POINTS; j++) for (let c = 0; c < n; c++) perms[j * n + c] = c;
                const arg = { attractor: clifford, group, symmetry, bufTrans, coloringTypeIdx: 0, plan };
                for (let k = 0; k < 3; k++) iterateCpuBatch({ ...arg, colorSym: state, array: a1, classes: c1, perms: orbits ? perms : null });
                const count = new Array(orbits ? n * n : n).fill(0);
                for (let j = 0; j < POINTS; j++) {
                    if (orbits) for (let row = 0; row < n; row++) count[row * n + perms[j * n + state.swap[row]]]++;
                    else count[c1[j]]++;
                }
                // the first n cells are the plain histogram
                assert.equal(count.slice(0, n).reduce((x, y) => x + y, 0), POINTS, `${label}: the first row is not the plain count`);
                for (let k = 0; k < 8; k++) {
                    const p = [3 * rnd() - 1.5, 3 * rnd() - 1.5];
                    const f = fastFoldPoint(group, p, { plan, sidePerms, useOrbit: true, maxResidualSteps: MAX_FOLD });
                    const sum = layerCellsRead(f.perm, n, s, orbits).reduce((x, cell) => x + count[cell], 0);
                    assert.equal(sum, POINTS, `${label}${orbits ? ', by orbits' : ''}: the colours sum to ${sum}, not the plain ${POINTS}`);
                    tot.sums++;
                }
            }
        }
    }
}
assert.ok(tot.normal > 0 && tot.normalSameTiles > 0, 'no normal subgroup tried');
assert.ok(tot.pixels > 2000 && tot.pixelsSkipped < 0.05 * tot.pixels, `pixels: ${tot.pixels}, skipped ${tot.pixelsSkipped}`);
assert.ok(tot.perfect > 1000 && tot.orbitKept > 100, `side checks: ${tot.perfect} by cosets, ${tot.orbitKept} by orbits`);

// ═════════════════════════════════════════════════════════════════════════════
//  6. the small pieces
// ═════════════════════════════════════════════════════════════════════════════
{
    // the placed cosets: by hand, and what is left as it is
    assert.equal(placedCosets('bac cab', 1), 'bac bca', 'τ = (0 1): (01) stays, (012) turns the other way');
    assert.equal(placedCosets('bac cab', 0), 'bac cab');
    assert.equal(placedCosets('bac cab', 3), 'bac cab', 'a placement past the index');
    assert.equal(placedCosets('  bac   cab ', 2), 'acb bca');
    assert.equal(placedCosets('', 1), '');
    assert.equal(placedCosets('bad cab', 1), 'bad cab', 'not a permutation of the classes');
    assert.equal(cosetsIndex(' abc bca '), 3);
    assert.equal(cosetsIndex(''), 0);
    assert.deepEqual(placementSwap(4, 2), [2, 1, 0, 3]);
    assert.deepEqual(placementSwap(3, 0), [0, 1, 2]);
    assert.equal(placementOf({ permIndex: 7 }, 3), 1);
    assert.equal(placementOf({ permIndex: -1 }, 3), 2);
    assert.equal(placementOf({}, 3), 0);
    assert.equal(placementOf({ permIndex: 2 }, 0), 0);

    // the grid and the uniforms: the plain sum of the orbits' cells is their first row
    const g = layerGrid({ n: 16, sum: 4, width: 1000 });
    assert.equal(g.sum, 4);
    assert.equal(layerUniforms(g).uLayerSum, 4);
    assert.equal(layerUniforms(layerGrid({ n: 4, width: 1000 })).uLayerSum, 4, 'by cosets every cell');
    assert.equal(layerUniforms(layerGrid({ n: 1, width: 500 })).uLayerSum, 1);
    assert.equal(layerGrid({ n: 9, sum: 30, width: 1000 }).sum, 9, 'no more than the cells');
    const sizes = [2, 3, 4, 5].map(k => layerGrid({ n: k * k, sum: k, width: 1000 }).cell);
    assert.deepEqual(sizes.slice(0, 1), [1000], 'index 2 by orbits keeps cells of 1000');

    // the layers' uniforms and what the shader reads
    const next = [[1, 0], [0, 2], [2, 1]];
    const lu = densityLayersUniforms({ texture: {}, n: 3, cols: 3, rows: 3, cell: 10, pitch: 34, next, tone: {}, placement: 5, orbits: true });
    assert.equal(lu.uLayerHome, 2, 'the placement modulo the index');
    assert.equal(lu.uLayerOrbits, true);
    const plainLu = densityLayersUniforms({ texture: {}, n: 3, cols: 2, rows: 2, cell: 10, pitch: 34, next, tone: {} });
    assert.equal(plainLu.uLayerHome, 0);
    assert.equal(plainLu.uLayerOrbits, false);
    assert.equal(layerPlacement({ n: 4, placement: -3 }), 1);
    assert.deepEqual(layerCellsRead([2, 0, 1], 3, 0, false), [2, 0, 1]);
    assert.deepEqual(layerCellsRead([2, 0, 1], 3, 1, false), [0, 2, 1], 'colour c reads the cell perm[τ(c)]');
    assert.deepEqual(layerCellsRead([2, 0, 1], 3, 1, true), [2, 5, 8], 'by orbits the column perm[0]');
    assert.equal(densityLayersProblem({ n: 3, cols: 2, rows: 2, next, texture: {}, orbits: true }, 2), 'by orbits, no grid of 3 x 3 cells');
    assert.equal(densityLayersProblem({ n: 3, cols: 3, rows: 3, next, texture: {}, orbits: true }, 2), '');

    // the shader declares them
    const { ShaderFragments } = await import('../../lib/shaders/shaders.js');
    assert.match(ShaderFragments.densityLayers, /uniform bool uLayerOrbits;/);
    assert.match(ShaderFragments.densityLayers, /uniform int  uLayerHome;/);
    const { symmetrization_class_frag } = await import('../../apps/attractors/js/shaders/symmetrization_class.glsl.mjs');
    // the class starts at uClassStart, walked first along the sides of the smoothing's copy (w < 0)
    assert.match(symmetrization_class_frag, /int cls = smoothWordClass\(uClassStart, smoothWordCode\(p0\.w\)\);/);
    assert.match(symmetrization_class_frag, /float\(uCellBase \+ cls\)/);

    // the CPU draw binds a texture on every sampler of the accumulator: WebGL checks them all,
    // and the density layers leave their integer permutations on a unit (every CPU draw with
    // colour on failed, found with the orbits)
    const { accumulator_vert } = await import('../../apps/attractors/js/shaders/accumulator.glsl.mjs');
    const samplers = [...accumulator_vert.matchAll(/uniform\s+sampler2D\s+(\w+)\s*;/g)].map(m => m[1]);
    assert.ok(samplers.length >= 2, 'the accumulator samples the histogram and the points');
    const { readFileSync } = await import('node:fs');
    const cpuSrc = readFileSync(new URL('../../apps/attractors/js/iterator_cpu.js', import.meta.url), 'utf8');
    const cpuDraw = cpuSrc.slice(cpuSrc.indexOf('function appendPointToHistogram'), cpuSrc.indexOf('function prepareFloat32Array'));
    const bound = [...cpuDraw.matchAll(/setUniforms\(\{([^}]*)\}\)/g)].map(m => m[1]).join(',');
    for (const s of samplers) assert.ok(new RegExp(`\\b${s}\\s*:`).test(bound), `the CPU draw binds ${s}`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. the engine's parameters
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(COLOR_SYMMETRY_DEFAULTS.permIndex, 0);
    assert.equal(COLOR_SYMMETRY_DEFAULTS.useOrbit, false);
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    const p = pat.getParams();
    assert.ok(p.symmetry.permIndex && p.symmetry.useOrbit, 'the placement and the orbits');
    assert.equal(p.symmetry.permIndex.getValue(), 0);
    assert.equal(p.symmetry.useOrbit.getValue(), false);
    p.symmetry.colorRule.setValue(COLOR_RULE_LAST_FOLD);
    p.symmetry.permIndex.setValue(2);
    p.symmetry.useOrbit.setValue(true);
    const saved = p.symmetry.getValue();
    assert.equal(saved.permIndex, 2);
    assert.equal(saved.useOrbit, true);

    pat.setParamsMap({ symmetry: { enabled: true, colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ba ab ab', permIndex: 1, useOrbit: true } }, true);
    assert.equal(p.symmetry.permIndex.getValue(), 1);
    assert.equal(p.symmetry.useOrbit.getValue(), true);

    // a document of before the placement opens with placement 0, by cosets
    const fresh = IteratedAttractorCreator.create();
    fresh.init(null);
    fresh.setParamsMap({ symmetry: { enabled: true, colorRule: COLOR_RULE_LAST_FOLD, cosets: 'ba ab ab' } }, true);
    assert.equal(fresh.getParams().symmetry.permIndex.getValue(), 0);
    assert.equal(fresh.getParams().symmetry.useOrbit.getValue(), false);
}

console.log(`groups ${tot.groups}, subgroups ${tot.subgroups} (${tot.normal} normal), placements ${tot.placements}`);
console.log(`1, 2: the placed cosets and their class tables; normal subgroups kept their tiles ${tot.normalSameTiles} times, `
    + `conjugates moved theirs ${tot.conjugateMoved} times`);
console.log(`3: ${tot.orbitPoints} points by orbits as by cosets, ${tot.orbitPerms} walks from every class the library's`);
console.log(`4: ${tot.pixels} pixels lit in the colour expected (${tot.pixelsSkipped} on sides, skipped); `
    + `colours permuted by a side ${tot.perfect} times by cosets, kept ${tot.orbitKept} times by orbits`);
console.log(`5: the colours summed to the plain count at ${tot.sums} pixels`);
console.log('color_symmetry_placement: ALL PASSED');
