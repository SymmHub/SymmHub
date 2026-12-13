/*
  tests/attractors/crown_copies.mjs — SymChaos's crown of copies (docs/symchaos_crown_plan.md,
  AttractorCrown.js)

    node tests/attractors/crown_copies.mjs

    1. the reach: texels from the points' size, AA and the filter; the filter from the Image
       layers that show the pattern folded; the group's units from the width of a cell
    2. the texture: packCrown's units, read the way the GPU's crown reads them (a copy in
       JavaScript of accumulator_crown.glsl.mjs's tests), give boundaryImages' copies, point
       for point, on wallpaper groups, a hyperbolic triangle group and a bent Kleinian one
    3. the copies' cells: for points y just outside F, the copy of y's fold that lands on y
       goes to the cell of the class that walks along y's fold to the hit's class
       (fastFoldPoint from every class), by cosets and by orbits (the row kept)
    4. the engine: the crown on by default, no shell; a document's old keys (useCrown false,
       shellThickness) leave it on; the toggle turns it off and is saved as 'crown'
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
    IteratedAttractorCreator,
    GroupMakerFactory,
    CrownCalculator,
    createAttractorColorSym,
    createAttractorCrown,
    crownReachTexels,
    crownFilterReach,
    crownReach,
    packCrown,
    crownInversePerms,
    CROWN_DEFAULT_FILTER_REACH,
    COLOR_RULE_LAST_FOLD,
    buildFastFoldPlan,
    fastFoldPoint,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { Group_KLM, Group_KLMN } = await import('../../lib/grouplib/grouplib.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');

const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};
const asGroup = g => (g instanceof Group) ? g : new Group(g);
const near = (a, b, tol) => Math.abs(a - b) <= tol;

let mSeed = 20261213;
function rnd() {
    mSeed = (mSeed * 1103515245 + 12345) & 0x7fffffff;
    return mSeed / 0x7fffffff;
}

const tot = { reach: 0, packedPoints: 0, packedCopies: 0, cells: 0, cellPoints: 0, orbitCells: 0 };

// ═════════════════════════════════════════════════════════════════════════════
//  1. the reach
// ═════════════════════════════════════════════════════════════════════════════
{
    const R2 = Math.SQRT2;
    const cases = [
        [{ pointSize: 1, pointsAA: false, filterReach: 1 },   R2 * (0.5 + 1 + 0.5)],
        [{ pointSize: 1, pointsAA: true,  filterReach: 1 },   R2 * (1 + 1 + 0.5)],      // ceil(1) + 1 = 2 texels drawn
        [{ pointSize: 2.5, pointsAA: true, filterReach: 1.5 }, R2 * (2 + 1.5 + 0.5)],   // ceil(2.5) + 1 = 4
        [{ pointSize: 3, pointsAA: false, filterReach: 0.5 }, R2 * (1.5 + 0.5 + 0.5)],
    ];
    for (const [opt, want] of cases) {
        assert.ok(near(crownReachTexels(opt), want, 1e-12), `reach ${JSON.stringify(opt)}: ${crownReachTexels(opt)}, want ${want}`);
        tot.reach++;
    }
    const image = (interpolation, enabled = true, useSymmetry = true) => ({ enabled, useSymmetry, interpolation });
    const overlay = { enabled: true, useSymmetry: true };
    assert.equal(crownFilterReach([]), CROWN_DEFAULT_FILTER_REACH, 'no layers: the default');
    assert.equal(crownFilterReach([overlay]), CROWN_DEFAULT_FILTER_REACH, 'a layer that does not read the image');
    assert.equal(crownFilterReach([image('box')]), 0.5);
    assert.equal(crownFilterReach([image('linear')]), 1);
    assert.equal(crownFilterReach([image('biquadratic')]), 1.5);
    assert.equal(crownFilterReach([image('box'), image('linear'), overlay]), 1, 'the widest filter');
    assert.equal(crownFilterReach([image('biquadratic', false), image('box')]), 0.5, 'a disabled layer does not count');
    assert.equal(crownFilterReach([image('biquadratic', true, false), image('box')]), 0.5, 'nor one with symmetry off');
    assert.equal(crownFilterReach([image('something new')]), CROWN_DEFAULT_FILTER_REACH, 'an unknown filter: the default');
    // the group's units: 2 / the cell's width a texel (the cells with colour, else the histogram)
    const coloring = { pointSize: 1, pointsAA: true };
    const t = crownReachTexels({ pointSize: 1, pointsAA: true, filterReach: 1 });
    assert.ok(near(crownReach({ coloring, histogram: { width: 1000 }, crownFilter: 1 }), 2 * t / 1000, 1e-15));
    assert.ok(near(crownReach({ coloring, histogram: { width: 3000 }, layers: { n: 4, cell: 700 }, crownFilter: () => 1 }), 2 * t / 700, 1e-15));
    assert.ok(near(crownReach({ coloring, histogram: { width: 1000 }, layers: { n: 1, cell: 1000 } }),
        2 * crownReachTexels({ pointSize: 1, pointsAA: true, filterReach: CROWN_DEFAULT_FILTER_REACH }) / 1000, 1e-15),
        'no filter given: the default');
    assert.equal(crownReach({ coloring: null, histogram: { width: 1000 } }), 0);
    tot.reach += 4;
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. the texture, read as the GPU's crown reads it
// ═════════════════════════════════════════════════════════════════════════════

// the shader's splanes (isplane.glsl.mjs): iGeneralSplane, iDistance, iReflect
function gpuSplane(v, type) {
    if (type === 2) {
        const len = Math.hypot(v[0], v[1], v[2]) || 1;
        return { type, c: [v[0] / len, v[1] / len], r: v[3] };
    }
    if (type === 1) return { type, c: [v[0], v[1]], r: v[3] };
    return { type: 0 };
}
function gpuDistance(s, p) {
    if (s.type === 1) {
        const d = Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - Math.abs(s.r);
        return s.r > 0 ? d : -d;
    }
    if (s.type === 2) return s.c[0] * p[0] + s.c[1] * p[1] - s.r;
    return -1;
}
function gpuReflect(s, p) {
    if (s.type === 2) {
        const vn = (p[0] - s.c[0] * s.r) * s.c[0] + (p[1] - s.c[1] * s.r) * s.c[1];
        return [p[0] - 2 * vn * s.c[0], p[1] - 2 * vn * s.c[1]];
    }
    if (s.type === 1) {
        const dx = p[0] - s.c[0], dy = p[1] - s.c[1];
        const f = s.r * s.r / (dx * dx + dy * dy);
        return [s.c[0] + dx * f, s.c[1] + dy * f];
    }
    return p;
}

/** accumulator_crown.glsl.mjs's tests on the packed data: every copy it may pick, [{ x, y, e }] */
function gpuCopies(packed, uni, p) {
    const data = packed.data;
    const unit = u => [data[4 * u], data[4 * u + 1], data[4 * u + 2], data[4 * u + 3]];
    const splaneAt = u => gpuSplane(unit(u), Math.trunc(unit(u + 1)[0]));
    const [elementsTable, cornersTable, cornerCount, boundsTable] = uni.uCrownLayout;
    const K = uni.uCrownSides;
    const side = k => gpuSplane(Array.from(uni.uCrownSide.subarray(4 * k, 4 * k + 4)), Math.trunc(uni.uCrownSideInfo[4 * k]));
    const info = k => Array.from(uni.uCrownSideInfo.subarray(4 * k, 4 * k + 4));
    const inBounds = (k, x, margin) => {
        if (info(k)[2] < 0.5) return true;
        const [at, count] = unit(boundsTable + k);
        for (let j = 0; j < count; j++) if (gpuDistance(splaneAt(at + 2 * j), x) <= -margin) return false;
        return true;
    };
    const apply = (e, x) => {
        const [at, , count] = unit(elementsTable + e);
        for (let r = 0; r < count; r++) x = gpuReflect(splaneAt(at + 2 * r), x);
        return x;
    };
    const within = y => {
        for (let k = 0; k < K; k++) if (gpuDistance(side(k), y) >= uni.uCrownReach) return false;
        return true;
    };
    let nearSide = false;
    for (let k = 0; k < K; k++) if (gpuDistance(side(k), p) > -info(k)[1]) nearSide = true;
    if (!nearSide) return [];
    for (let k = 0; k < K; k++) if (gpuDistance(side(k), p) > info(k)[1] && inBounds(k, p, 0)) return [];
    let corner = -1, best = 1e30;
    for (let c = 0; c < cornerCount; c++) {
        const cu = unit(cornersTable + 2 * c);
        const d = Math.hypot(p[0] - cu[0], p[1] - cu[1]);
        if (d < uni.uCrownReach * cu[2] && d < best) { best = d; corner = c; }
    }
    const out = [];
    if (corner >= 0) {
        const [at, len] = unit(cornersTable + 2 * corner + 1);
        for (let j = 0; j < len; j++) {
            const e = Math.trunc(unit(at + j)[0]);
            const y = apply(e, p);
            if (within(y)) out.push({ x: y[0], y: y[1], e });
        }
    } else {
        let tried = 0;
        for (let k = 0; k < K; k++) {
            const rk = info(k)[1];
            if (gpuDistance(side(k), p) > -rk && inBounds(k, p, rk)) {
                const e = Math.trunc(info(k)[3] + 0.5);
                if (tried & (1 << e)) continue;
                tried |= 1 << e;
                const y = apply(e, p);
                if (within(y)) out.push({ x: y[0], y: y[1], e });
            }
        }
    }
    return out;
}

const gmf = GroupMakerFactory();
const wpMaker = gmf.getObject('Wallpaper');
function wallpaper(type) {
    wpMaker.getParams().type.setValue(type);
    return asGroup(quiet(() => wpMaker.getGroup()));
}

const GROUPS = [];
for (const type of ['442', '*442', '632', '*632', '333', '2222', '22x', 'xx', '4*2', '3*3']) GROUPS.push({ name: type, group: wallpaper(type) });
GROUPS.push({ name: 'KLM 3 4 3', group: asGroup(quiet(() => new Group_KLM({}).getGroup())) });
{
    // turns only, K = 2: the half-turn's centre cuts a side in two, both paired by it
    const maker = new Group_KLM({});
    quiet(() => maker.setParamsMap({ s: false, K: 2, L: 7, M: 3, hasR: false }));
    GROUPS.push({ name: 'KLM 2 7 3 turns', group: asGroup(quiet(() => maker.getGroup())) });
}
{
    const maker = new Group_KLMN();
    quiet(() => maker.setParamsMap({ s: true, K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.49, bend: 20, uhp: false }));
    GROUPS.push({ name: 'KLMN bent', group: asGroup(quiet(() => maker.getGroup())) });
}

/** points of the box near F's sides and corners: inside F within the reach and a few beyond */
function boundaryPoints(crown, r, count) {
    const pts = [];
    const f = crown.flat;
    const corners = crown.corners.map(c => c.p);
    for (let i = 0; i < count; i++) {
        let p;
        if (corners.length && rnd() < 0.3) {
            const c = corners[Math.floor(rnd() * corners.length)];
            const a = 2 * Math.PI * rnd(), d = 3 * r * Math.sqrt(rnd());
            p = [c[0] + d * Math.cos(a), c[1] + d * Math.sin(a)];
        } else {
            p = [2 * rnd() - 1, 2 * rnd() - 1];
        }
        pts.push(p);
    }
    void f;
    return pts;
}

for (const { name, group } of GROUPS) {
    const crown = createAttractorCrown();
    crown.init(null);
    assert.ok(crown.update(group, null), `${name}: a crown (${crown.status()})`);
    const c = crown.getCrown();
    const r = 0.03;
    const uni = crown.uniforms(r);
    const packed = packCrown(c, null);
    let copies = 0, points = 0;
    for (const p of boundaryPoints(c, r, 4000)) {
        const want = CrownCalculator.boundaryImages(c, p[0], p[1], r);
        const got = gpuCopies(packed, uni, p);
        assert.equal(got.length, want.length, `${name}: (${p[0]}, ${p[1]}): ${got.length} copies from the texture, ${want.length} from boundaryImages`);
        for (let j = 0; j < got.length; j++) {
            assert.equal(got[j].e, want[j].element, `${name}: copy ${j}: element ${got[j].e}, want ${want[j].element}`);
            assert.ok(near(got[j].x, want[j].x, 1e-5) && near(got[j].y, want[j].y, 1e-5),
                `${name}: copy ${j} at (${got[j].x}, ${got[j].y}), want (${want[j].x}, ${want[j].y})`);
        }
        copies += got.length;
        points++;
    }
    assert.ok(copies > 0, `${name}: some copies`);
    tot.packedPoints += points;
    tot.packedCopies += copies;
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. the copies' cells
// ═════════════════════════════════════════════════════════════════════════════
for (const type of ['442', '*442', '632', '2222', '3*3', '22x']) {
    const group = wallpaper(type);
    const pres = groupPresentation(group);
    const data = subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 4 });
    const subs = [];
    for (const index of [2, 3, 4]) subs.push(...data.subgroups.filter(s => s.index === index).slice(0, 2));
    assert.ok(subs.length, `${type}: subgroups`);
    const plan = buildFastFoldPlan(group);
    const cs = createAttractorColorSym();
    cs.init(null);
    for (const sub of subs) {
        const label = `${type} ${sub.subgroup || sub.cosets}`;
        const state = cs.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets }, group);
        assert.ok(state, `${label}: colour state (${cs.status()})`);
        const n = state.n;
        const crown = createAttractorCrown();
        crown.init(null);
        assert.ok(crown.update(group, state), `${label}: a crown`);
        const c = crown.getCrown();
        const inv = crownInversePerms(c, state.next);
        for (const row of inv) assert.deepEqual([...row].sort((a, b) => a - b), [...Array(n).keys()], `${label}: Π^-1 is a permutation`);
        const r = 0.03;
        // the points: in the box of F's corners and the reach round it
        const cx = c.corners.map(k => k.p[0]), cy = c.corners.map(k => k.p[1]);
        const x0 = Math.max(-1, Math.min(...cx) - r), x1 = Math.min(1, Math.max(...cx) + r);
        const y0 = Math.max(-1, Math.min(...cy) - r), y1 = Math.min(1, Math.max(...cy) + r);
        let checked = 0;
        for (let i = 0; i < 20000 && checked < 300; i++) {
            const y = [x0 + (x1 - x0) * rnd(), y0 + (y1 - y0) * rnd()];
            // y outside F within the reach of it
            const sides = c.flat.dom.sides;
            const dists = sides.map(s => (s.plane ? s.nx * y[0] + s.ny * y[1] - s.d
                : (s.r > 0 ? 1 : -1) * (Math.hypot(y[0] - s.cx, y[1] - s.cy) - Math.abs(s.r))));
            const out = Math.max(...dists);
            if (!(out > 1e-6 && out < r * 0.9)) continue;
            // its fold, from every class: Π_W[k], the class the walk takes k to
            const f0 = fastFoldPoint(group, y, { plan, subNext: state.next, initClass: 0 });
            if (!f0.inDomain) continue;
            const walk = [];
            for (let k = 0; k < n; k++) walk.push(fastFoldPoint(group, y, { plan, subNext: state.next, initClass: k }).cls);
            const x = f0.p;
            // the copy of x that lands on y
            const imgs = CrownCalculator.boundaryImages(c, x[0], x[1], r);
            const hit = imgs.find(im => Math.hypot(im.x - y[0], im.y - y[1]) < 1e-7);
            assert.ok(hit, `${label}: no copy of y's fold lands on y (${y[0]}, ${y[1]}), ${imgs.length} copies`);
            for (let k = 0; k < n; k++) {
                const w = walk[k];
                assert.equal(crown.copyCell(hit.element, w), k,
                    `${label}: the copy of a hit of class ${w} by element ${hit.element} goes to cell ${crown.copyCell(hit.element, w)}, want ${k}`);
                // by orbits: row q of the n x n cells keeps its row
                const q = (k + 1) % n;
                assert.equal(crown.copyCell(hit.element, q * n + w), q * n + k, `${label}: orbits, row ${q}`);
                tot.cells++;
                tot.orbitCells++;
            }
            checked++;
        }
        assert.ok(checked >= 50, `${label}: only ${checked} points checked`);
        tot.cellPoints += checked;
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the engine
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    const p = pat.getParams();
    assert.ok(p.symmetry.crown, 'the crown toggle');
    assert.equal(p.symmetry.crown.getValue(), true, 'the crown is on by default');
    assert.ok(!('shellThickness' in p.symmetry) && !('useCrown' in p.symmetry), 'no shell, no old key');
    // a document of before (useCrown false, a shell): the crown stays on
    quiet(() => pat.setParamsMap({ symmetry: { enabled: true, maxIter: 5, useCrown: false, shellThickness: 0.08 } }, true));
    assert.equal(p.symmetry.crown.getValue(), true, 'the old keys are ignored');
    const saved = p.symmetry.getValue();
    assert.equal(saved.crown, true, 'saved as crown');
    assert.ok(!('useCrown' in saved) && !('shellThickness' in saved), 'the old keys are not saved');
    // the toggle for comparisons
    p.symmetry.crown.setValue(false);
    assert.equal(p.symmetry.getValue().crown, false);
    quiet(() => pat.setParamsMap({ symmetry: { enabled: true, crown: false } }, true));
    assert.equal(p.symmetry.crown.getValue(), false, 'a document with the crown off opens with it off');
}

console.log(`reach: ${tot.reach} cases`);
console.log(`texture: ${GROUPS.length} groups, ${tot.packedPoints} points, ${tot.packedCopies} copies the same as boundaryImages'`);
console.log(`cells: ${tot.cellPoints} points outside F, ${tot.cells} cells by cosets and ${tot.orbitCells} by orbits`);
console.log('crown_copies: ALL PASSED');
