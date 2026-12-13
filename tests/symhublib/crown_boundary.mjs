/*
  tests/symhublib/crown_boundary.mjs — the boundary of F for SymChaos's crown of copies
  (CrownCalculator.boundaryCrown and boundaryImages, docs/symchaos_crown_plan.md 5.1)

    node tests/symhublib/crown_boundary.mjs

    1. every wallpaper group, hyperbolic triangle groups (KLM 3 4 3; 2 7 3 of turns only, whose
       half-turn pairs the two halves of a side) and a bent Kleinian one (KLMN *2222 bent): a
       crown, no problems, the first elements the sides' pairings, each side's copy folding back
       across one side and the pairs matching (i' of i' is i), a side paired by an earlier
       side's element said so (sideElement)
    2. the walks: an element's walk, its pairings applied to the copy of a point of F, bring
       the copy back to the point
    3. the copies are complete: for points of F near its boundary, every element of the group
       (a walk of up to four tiles from F, reference code of invlib) whose image of the point
       is within the reach of F is among boundaryImages' copies, and each copy is such an
       image, once; none for points away from the boundary
    4. the corners: every angle of a wallpaper domain, the corner radius from the smallest
*/

import { CrownCalculator } from '../../lib/symhublib/CrownCalculator.js';

const storageMap = new Map();
globalThis.localStorage = {
    getItem:    (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem:    (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
};
globalThis.window = globalThis.window || { addEventListener() {}, removeEventListener() {}, localStorage: globalThis.localStorage, location: { search: '', hash: '' } };

const { Group, ITransform, iPoint, iDistanceU4 } = await import('../../lib/invlib/invlib.js');
const { Group_WP, Group_KLM, Group_KLMN } = await import('../../lib/grouplib/grouplib.js');

let failed = 0;
function check(ok, what) {
    if (!ok) { failed++; console.log('FAILED: ' + what); }
}
const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};
const asGroup = g => (g instanceof Group) ? g : new Group(g);

const WALLPAPER = ['o', '2222', '333', '442', '632', '**', '*x', 'xx', '22*', '22x', '*2222', '2*22',
                   '*333', '3*3', '*442', '4*2', '*632'];
const groups = [];
for (const type of WALLPAPER) groups.push({ name: type, group: asGroup(quiet(() => new Group_WP({ type }).getGroup()))});
groups.push({ name: 'KLM 3 4 3', group: asGroup(quiet(() => new Group_KLM({}).getGroup())), disk: true });
{
    // turns only, K = 2: the centre of the half-turn cuts a side in two, both paired by it
    const maker = new Group_KLM({});
    quiet(() => maker.setParamsMap({ s: false, K: 2, L: 7, M: 3, hasR: false }));
    groups.push({ name: 'KLM 2 7 3 turns', group: asGroup(quiet(() => maker.getGroup())), disk: true });
}
{
    const maker = new Group_KLMN();
    quiet(() => maker.setParamsMap({ s: true, K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.49, bend: 20, uhp: false }));
    groups.push({ name: 'KLMN *2223 bent', group: asGroup(quiet(() => maker.getGroup())) });
}

// reference code: invlib's transforms and distances
const refsOf = t => (Array.isArray(t) ? t : t.ref);
const apply = (refs, x, y) => new ITransform(refs).transform(iPoint([x, y, 0, 0])).v;
const maxDist = (sides, x, y) => Math.max(...sides.map(s => iDistanceU4(s, iPoint([x, y, 0, 0]))));

/** the elements of up to four tiles from F (the tile across side k of h(F) is h T_k^-1 (F)) */
function nearElements(group) {
    const rev = group.getReverseTransforms().map(refsOf);
    const keyOf = refs => [[0.1234567, 0.0456789], [-0.0891011, 0.1213141]].map(p => apply(refs, p[0], p[1]))
        .flat().map(v => v.toFixed(7)).join(',');
    const seen = new Map([[keyOf([]), []]]);
    let front = [[]];
    for (let depth = 0; depth < 4; depth++) {
        const next = [];
        for (const h of front) {
            for (const t of rev) {
                const refs = t.slice().reverse().concat(h);
                const key = keyOf(refs);
                if (seen.has(key)) continue;
                seen.set(key, refs);
                next.push(refs);
            }
        }
        front = next;
    }
    return [...seen.values()].filter(r => r.length);
}

// 1, 2, 4 ─────────────────────────────────────────────────────────────────────

const crowns = new Map();
for (const { name, group } of groups) {
    const crown = CrownCalculator.boundaryCrown(group);
    check(!!crown, `${name}: a crown`);
    if (!crown) continue;
    crowns.set(name, crown);
    const K = group.getFundDomain().length;
    check(crown.problems.length === 0, `${name}: no problems (${crown.problems.join('; ')})`);
    check(crown.sides.length === K && crown.sideScale.length === K && crown.sideElement.length === K, `${name}: the sides`);
    crown.sideElement.forEach((j, i) => check(j <= i && (j === i || crown.elements[j].refs !== crown.elements[i].refs),
        `${name}: side ${i}'s element is side ${j}'s`));
    check(crown.elements.length > K, `${name}: elements besides the sides' pairings`);
    const rev = group.getReverseTransforms().map(refsOf);
    for (let i = 0; i < K; i++) {
        check(crown.elements[i].refs === rev[i], `${name}: element ${i} is side ${i}'s pairing`);
        const w = crown.elements[i].walk;
        check(w.length === 1, `${name}: side ${i}'s copy folds back across one side (${w.join(',')})`);
        // (two halves of a side cut by a half-turn's centre lie on one line: the fold crosses
        // the first of them, and their pairs are the same element)
        if (w.length === 1) check(crown.sideElement[crown.elements[w[0]].walk[0]] === crown.sideElement[i],
            `${name}: the pair of side ${i}'s pair is ${i} (or a side of the same element)`);
    }
    // a point well inside F: the centre of the corners within the disk of a hyperbolic group
    const cs = crown.corners.filter(c => Math.hypot(c.p[0], c.p[1]) < 1);
    const c0 = [cs.reduce((t, c) => t + c.p[0], 0) / cs.length, cs.reduce((t, c) => t + c.p[1], 0) / cs.length];
    check(maxDist(crown.sides, c0[0], c0[1]) < 0, `${name}: the centre of the corners is in F`);
    crown.elements.forEach((e, k) => {
        let p = apply(e.refs, c0[0], c0[1]);
        for (const s of e.walk) p = apply(rev[s], p[0], p[1]);
        check(Math.hypot(p[0] - c0[0], p[1] - c0[1]) < 1e-9, `${name}: element ${k}'s walk brings its copy back`);
    });
    for (const c of crown.corners) {
        check(c.list.length > 0 && c.radius >= 1, `${name}: corner (${c.p}) has a list and a radius`);
        check(c.list.every(e => e >= 0 && e < crown.elements.length), `${name}: the list is of elements`);
    }
}

// the angles of the wallpaper domains, and the radius of their corners
const angles = (name) => crowns.get(name).corners.map(c => Math.round(c.angle * 180 / Math.PI)).sort((a, b) => a - b).join(',');
check(angles('442') === '45,45,90', `442: angles 45 45 90 (${angles('442')})`);
check(angles('632') === '30,30,120', `632: angles 30 30 120 (${angles('632')})`);
check(angles('2222') === '90,90,90,90', `2222: four right angles (${angles('2222')})`);
{
    const c = crowns.get('632');
    check(c.corners.every(k => Math.abs(k.radius - 1 / Math.sin(Math.PI / 12)) < 1e-6), '632: corner radius 1/sin(15°)');
    check(crowns.get('442').elements.length === 14, `442: 3 pairings and 11 tiles at the corners (${crowns.get('442').elements.length})`);
    const big = c.corners.filter(k => Math.round(k.angle * 180 / Math.PI) === 30);
    check(big.every(k => k.list.length === 11), '632: the 30° corners meet 11 other tiles');
}

// 3 ───────────────────────────────────────────────────────────────────────────

let tested = 0, copies = 0;
for (const { name, group } of groups) {
    const crown = crowns.get(name);
    if (!crown) continue;
    const near = nearElements(group);
    const corners = crown.corners.filter(c => Math.hypot(c.p[0], c.p[1]) < 1).map(c => c.p);
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const span = Math.max(x1 - x0, y1 - y0);
    for (const r of [0.02 * span, 0.05 * span]) {
        const step = r / 2.3;
        let missed = 0, wrong = 0, extra = 0, twice = 0, points = 0;
        for (let x = x0 - r; x <= x1 + r; x += step) {
            for (let y = y0 - r; y <= y1 + r; y += step) {
                if (Math.hypot(x, y) > 0.999) continue;
                const d = maxDist(crown.sides, x, y);
                if (d > 0) continue;
                const got = CrownCalculator.boundaryImages(crown, x, y, r);
                const want = near.map(refs => apply(refs, x, y)).filter(q => maxDist(crown.sides, q[0], q[1]) < r * (1 - 1e-9));
                if (d < -r * Math.max(...crown.sideScale)) {
                    if (got.length) extra++;
                    if (want.length) missed++;
                    continue;
                }
                points++;
                for (const q of want) {
                    if (!got.some(g => Math.hypot(g.x - q[0], g.y - q[1]) < 1e-9)) missed++;
                }
                got.forEach((g, k) => {
                    const q = apply(crown.elements[g.element].refs, x, y);
                    if (Math.hypot(g.x - q[0], g.y - q[1]) > 1e-9 || maxDist(crown.sides, g.x, g.y) >= r * (1 + 1e-9)) wrong++;
                    // a copy made twice (two sides paired by one element) would count double
                    if (got.some((h, j) => j < k && Math.hypot(h.x - g.x, h.y - g.y) < 1e-9)) twice++;
                });
                copies += got.length;
            }
        }
        tested += points;
        check(points > 50, `${name}, reach ${r.toFixed(4)}: points near the boundary (${points})`);
        check(missed === 0, `${name}, reach ${r.toFixed(4)}: no copy missed (${missed})`);
        check(wrong === 0, `${name}, reach ${r.toFixed(4)}: every copy an image within the reach (${wrong})`);
        check(extra === 0, `${name}, reach ${r.toFixed(4)}: no copies away from the boundary (${extra})`);
        check(twice === 0, `${name}, reach ${r.toFixed(4)}: no copy made twice (${twice})`);
    }
}

console.log(`crown boundary: ${groups.length} groups, ${tested} points near the boundary, ${copies} copies`);
if (failed) {
    console.log(`${failed} check(s) FAILED`);
    process.exit(1);
}
console.log('all crown boundary checks passed');
