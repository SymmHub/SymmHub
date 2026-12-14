/*
  tests/grouplib/smooth_copies.mjs — the map made smooth on the orbifold (lib/grouplib/SmoothCopies.js,
  docs/symchaos_smooth_attractor_plan.md, phase A).

    node tests/grouplib/smooth_copies.mjs

    1. the plan: the modes and widths of values, the mirrors found (the pairing fixes the
       side), the geometry of the mean, F's radius, a group of mirrors only has nothing to
       smooth
    2. the copies: the point first, every copy an image of the point by its word, every
       weight > 0 and the weights summing to 1, the copies of a point beyond the band the
       point alone
    3. the seams: at both sides of every paired side of the groups of the SymChaos presets
       (wallpaper, KLM, spherical, frieze), at widths 0.03, 0.1 and 0.25 of F's radius,
       the copies of the two points are the same with the same weights, the mean is the
       same and the equivariant mean is carried by the pairing (today's map jumps there)
    4. the equivariant mean commutes with the pairings (the plane, the hyperboloid, the
       sphere)
    5. δ -> 0: the step is the map itself, number for number
    6. shortest (phase C): the walk to the nearest copy finds the copy a search over all the
       words of four sides finds; the fold lands in F; at the seams the two points' steps are
       one point of the orbifold, but where copies of an image tie for the nearest (counted,
       few at 0.03); beyond the band the map itself
    7. a subgroup's orbifold (phase D, smoothCellPoint), the subgroups of index 2 and 3 of the
       presets' groups: every copy is the point by the subgroup (the subgroup's fold of both
       the same); at a seam of F the two states of a point step to the same point (mean), to
       points carried by the subgroup's element (equivariant), where the plain step jumps at
       the seams of the subgroup's domain; a point near sides inside that domain only steps
       as the map itself; δ -> 0 the map, number for number; shortest is the mean
*/

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRESETS = path.join(HERE, '../../apps/attractors/presets');

const quiet = (fn) => {
    const { log, warn, info } = console;
    console.log = console.warn = console.info = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; console.info = info; }
};

const G = await import('../../lib/grouplib/grouplib.js');
const { Group, iPoint, U4 } = await import('../../lib/invlib/invlib.js');
const {
    SMOOTH_OFF, SMOOTH_RANDOM, SMOOTH_EQUIVARIANT, SMOOTH_MEAN, SMOOTH_SHORTEST, SMOOTH_MODES,
    SMOOTH_MIN_WIDTH, SMOOTH_MAX_WIDTH, SMOOTH_DEFAULT_WIDTH,
    smoothModeOf, smoothWidthOf, smoothStep, makeSmoothPlan, makeSmoothBuffer,
    smoothCopies, copyWord, smoothPoint, geometricMean, mirrorSides,
    smoothFold, nearestCopy, geometryGap,
} = G;

let mSeed = 20261213;
function rnd() {
    mSeed = (Math.imul(mSeed, 1664525) + 1013904223) >>> 0;
    return mSeed / 4294967296;
}

const makeGroup = (className, params) => {
    const cls = { Group_WP: G.Group_WP, Group_KLM: G.Group_KLM, Group_Frieze: G.Group_Frieze, Group_Spherical: G.Group_Spherical }[className];
    const g = quiet(() => new cls(params).getGroup());
    return (g instanceof Group) ? g : new Group(g);
};

// ═════════════════════════════════════════════════════════════════════════════
//  1. the plan
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.deepEqual(SMOOTH_MODES, ['off', 'random', 'equivariant', 'mean', 'shortest']);
    assert.deepEqual(['random', 'mean', 'equivariant', 'shortest', 'off', 'x', undefined, null, 3].map(smoothModeOf),
        ['random', 'mean', 'equivariant', 'shortest', 'off', 'off', 'off', 'off', 'off']);
    assert.deepEqual([0.1, '0.2', 0, 9, -1, NaN, 'x'].map(smoothWidthOf),
        [0.1, 0.2, SMOOTH_MIN_WIDTH, SMOOTH_MAX_WIDTH, SMOOTH_MIN_WIDTH, SMOOTH_DEFAULT_WIDTH, SMOOTH_DEFAULT_WIDTH]);
    assert.equal(smoothStep(-1), 0);
    assert.equal(smoothStep(1), 1);
    assert.equal(smoothStep(0), 0.5);
    for (let t = -1; t <= 1; t += 0.125) assert.ok(Math.abs(smoothStep(t) + smoothStep(-t) - 1) < 1e-15, 'S(t) + S(-t) = 1');

    const wp = (type) => makeGroup('Group_WP', { type });
    assert.equal(makeSmoothPlan(wp('442'), { mode: SMOOTH_OFF }), null, 'off: no plan');
    assert.equal(makeSmoothPlan(null, { mode: SMOOTH_MEAN }), null, 'no group: no plan');
    const cases = [
        ['442', '000'], ['*442', '111'], ['4*2', '100'], ['o', '0000'], ['xx', '0000'], ['*2222', '1111'],
    ];
    for (const [type, mirrors] of cases) {
        const plan = makeSmoothPlan(wp(type), { mode: SMOOTH_MEAN, width: 0.1 });
        assert.equal(plan.mirror.map(Number).join(''), mirrors, `${type}: the mirrors`);
        assert.equal(plan.paired, [...mirrors].filter(c => c === '0').length);
        assert.equal(plan.geometry.kind, 'euclidean');
        assert.ok(plan.R > 0.1 && plan.R < 2, `${type}: R ${plan.R}`);
        assert.ok(Math.abs(plan.delta - 0.1 * plan.R) < 1e-15, 'the band is the width times R');
    }
    assert.match(makeSmoothPlan(wp('*442'), { mode: SMOOTH_MEAN }).note, /mirror/);
    const h = makeSmoothPlan(makeGroup('Group_KLM', { K: 2, L: 7, M: 3 }), { mode: SMOOTH_EQUIVARIANT, width: 0.1 });
    assert.equal(h.geometry.kind, 'hyperbolic');
    assert.ok(h.equivariant);
    const sph = makeSmoothPlan(makeGroup('Group_KLM', { K: 2, L: 3, M: 3 }), { mode: SMOOTH_EQUIVARIANT, width: 0.1 });
    assert.equal(sph.geometry.kind, 'spherical');
    assert.ok(sph.equivariant);
    assert.equal(makeSmoothPlan(wp('442'), { mode: SMOOTH_MEAN }).equivariant, false, 'mean: not equivariant');
    assert.ok(makeSmoothPlan(wp('442'), { mode: SMOOTH_SHORTEST }).shortest, 'shortest');
    assert.ok(makeSmoothPlan(makeGroup('Group_KLM', { K: 2, L: 7, M: 3 }), { mode: SMOOTH_SHORTEST }).shortest, 'shortest, hyperbolic');
    assert.equal(makeSmoothPlan(wp('442'), { mode: SMOOTH_MEAN }).shortest, false, 'mean: not shortest');
}

// ═════════════════════════════════════════════════════════════════════════════
//  the groups of the presets
// ═════════════════════════════════════════════════════════════════════════════
const groups = new Map();
for (const dir of ['wp', 'klm', 'spherical', 'frieze']) {
    for (const file of fs.readdirSync(path.join(PRESETS, dir)).filter(f => f.endsWith('.json')).sort()) {
        const j = JSON.parse(fs.readFileSync(path.join(PRESETS, dir, file), 'utf8'));
        const g = j.params && j.params.symmetry && j.params.symmetry.group;
        if (!g || !g.className) continue;
        const className = String(g.className).replace(/-class$/, '');
        const key = className + JSON.stringify(g.params);
        if (groups.has(key)) continue;
        const gp = g.params || {};
        const label = (gp.K !== undefined) ? `${gp.s ? '*' : ''}${gp.K}${gp.L}${gp.M}` : `${gp.type}${gp.n !== undefined ? ' n=' + gp.n : ''}`;
        groups.set(key, { label: `${dir}:${label}`, group: makeGroup(className, g.params) });
    }
}
assert.ok(groups.size >= 20, `the groups of the presets: ${groups.size}`);

/** a smooth map of the plane about F (group coordinates): x -> c + 0.8 R (sin, cos of x) */
function makeMap(plan) {
    const [cx, cy] = plan.centre, R = plan.R;
    return (x, y, out) => {
        const u = (x - cx) / R, v = (y - cy) / R;
        out[0] = cx + 0.8 * R * Math.sin(1.7 * u - 0.9 * v + 0.3) * Math.cos(0.6 * v);
        out[1] = cy + 0.8 * R * Math.sin(1.1 * v + 0.8 * u * u - 0.2);
        return out;
    };
}

const dist = (sp, p) => U4.sigDistanceSP(sp, iPoint([p[0], p[1], 0, 0]));
const fold = (group, p) => group.toFundDomain({ pnt: iPoint([p[0], p[1], 0, 0]), maxIterations: 200 });

/** points of F: random points of F's box folded into F */
function pointsOfF(plan, group, count) {
    const out = [];
    const [cx, cy] = plan.centre, R = plan.R;
    for (let t = 0; out.length < count && t < 50 * count; t++) {
        const res = fold(group, [cx + 3 * R * (2 * rnd() - 1), cy + 3 * R * (2 * rnd() - 1)]);
        if (res.inDomain && G.inDomain(plan, res.pnt.v[0], res.pnt.v[1])) out.push([res.pnt.v[0], res.pnt.v[1]]);
    }
    return out;
}

/** the point p moved by eps into F off side sp (against the gradient of its distance) */
function inward(sp, p, eps) {
    const hh = 1e-7;
    const gx = (dist(sp, [p[0] + hh, p[1]]) - dist(sp, [p[0] - hh, p[1]])) / (2 * hh);
    const gy = (dist(sp, [p[0], p[1] + hh]) - dist(sp, [p[0], p[1] - hh])) / (2 * hh);
    const gl = Math.hypot(gx, gy) || 1;
    return [p[0] - eps * gx / gl, p[1] - eps * gy / gl];
}

/** the point of side sp nearest p (a few Newton steps on the distance) */
function onSide(sp, p) {
    let q = [p[0], p[1]];
    for (let it = 0; it < 6; it++) q = inward(sp, q, dist(sp, q));
    return q;
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. the copies, 3. the seams
// ═════════════════════════════════════════════════════════════════════════════
const WIDTHS = [0.03, 0.1, 0.25];
const tot = { groups: 0, seams: 0, pairs: 0, jumpToday: 0, worstSet: 0, worstMean: 0, worstEqv: 0, truncated: 0, copies: 0, steps: 0 };
const buf = makeSmoothBuffer(), bufQ = makeSmoothBuffer();
const a = [0, 0], b = [0, 0], tmp = [0, 0];

for (const { label, group } of groups.values()) {
    const base = makeSmoothPlan(group, { mode: SMOOTH_MEAN, width: 0.1 });
    if (base.problem || base.paired === 0) continue;
    tot.groups++;
    const f = makeMap(base);
    const pts = pointsOfF(base, group, 60);
    assert.ok(pts.length >= 30, `${label}: points of F`);

    for (const width of WIDTHS) {
        const mean = makeSmoothPlan(group, { mode: SMOOTH_MEAN, width });
        const eqv = makeSmoothPlan(group, { mode: SMOOTH_EQUIVARIANT, width });
        const R = mean.R, delta = mean.delta;

        // ---- 2. the copies
        for (const p of pts) {
            const n = smoothCopies(mean, p[0], p[1], buf);
            assert.ok(n >= 1, `${label}: a point of F has copies`);
            assert.equal(buf.x[0], p[0]);
            assert.equal(buf.y[0], p[1]);
            let sum = 0;
            for (let k = 0; k < n; k++) {
                assert.ok(buf.w[k] > 0, `${label}: weight ${buf.w[k]}`);
                sum += buf.w[k];
                // the copy is the image of the point by its word
                let z = iPoint([p[0], p[1], 0, 0]);
                for (const i of copyWord(buf, k)) z = mean.rev[i].transform(z);
                assert.ok(Math.hypot(z.v[0] - buf.x[k], z.v[1] - buf.y[k]) < 1e-9 * Math.max(1, R), `${label}: copy ${k} by its word`);
            }
            assert.ok(Math.abs(sum - 1) < 1e-12, `${label}: the weights sum to 1`);
            tot.copies += n; tot.steps++;
            const far = mean.fd.every((sp, j) => mean.mirror[j] || dist(sp, p) <= -delta);
            if (far) assert.equal(n, 1, `${label}: beyond the band the point alone`);
        }

        // ---- 3. the seams: for every paired side, points of it, a hair inside F on both sides
        for (let i = 0; i < mean.m; i++) {
            if (mean.mirror[i]) continue;
            tot.seams++;
            for (const p0 of pts) {
                const p = onSide(mean.fd[i], p0);
                // on the side, in F's closure, away from the other sides
                if (Math.abs(dist(mean.fd[i], p)) > 1e-12 * Math.max(1, R)) continue;
                if (mean.fd.some((sp, j) => j !== i && dist(sp, p) > -1e-6 * R)) continue;
                const q = mean.rev[i].transform(iPoint([p[0], p[1], 0, 0])).v;
                const j = mean.fd.findIndex(sp => Math.abs(dist(sp, q)) < 1e-9 * Math.max(1, R));
                assert.ok(j >= 0, `${label}: the twin of a point of side ${i} is on a side`);
                const eps = 1e-9 * R;
                const pin = inward(mean.fd[i], p, eps);
                const qin = inward(mean.fd[j], q, eps);
                if (!G.inDomain(mean, ...pin) || !G.inDomain(mean, ...qin)) continue;
                tot.pairs++;

                // today's map jumps: f at p against f at its twin, as points of O (folded)
                const fp = fold(group, f(pin[0], pin[1], tmp)).pnt.v.slice(0, 2);
                const fq = fold(group, f(qin[0], qin[1], tmp)).pnt.v.slice(0, 2);
                tot.jumpToday = Math.max(tot.jumpToday, Math.hypot(fp[0] - fq[0], fp[1] - fq[1]) / R);

                // the copies: the same places, the same weights
                const np = smoothCopies(mean, pin[0], pin[1], buf);
                const nq = smoothCopies(mean, qin[0], qin[1], bufQ);
                let worst = 0;
                for (let k = 0; k < np; k++) {
                    let best = Infinity, wq = 0;
                    for (let l = 0; l < nq; l++) {
                        const d = Math.hypot(buf.x[k] - bufQ.x[l], buf.y[k] - bufQ.y[l]);
                        if (d < best) { best = d; wq = bufQ.w[l]; }
                    }
                    // a copy of nearly no weight may be missing on one side
                    worst = Math.max(worst, best < 1e-6 * R ? Math.abs(buf.w[k] - wq) : buf.w[k]);
                }
                tot.worstSet = Math.max(tot.worstSet, worst);
                assert.ok(worst < 1e-5, `${label}, width ${width}, side ${i}: the copies differ by ${worst}`);

                // the mean: the same value; the equivariant mean: carried by the pairing
                smoothPoint(mean, buf, pin[0], pin[1], f, a);
                smoothPoint(mean, bufQ, qin[0], qin[1], f, b);
                const dm = Math.hypot(a[0] - b[0], a[1] - b[1]) / R;
                tot.worstMean = Math.max(tot.worstMean, dm);
                assert.ok(dm < 1e-5, `${label}, width ${width}, side ${i}: the mean jumps by ${dm} R`);

                smoothPoint(eqv, buf, pin[0], pin[1], f, a);
                smoothPoint(eqv, bufQ, qin[0], qin[1], f, b);
                const ga = eqv.rev[i].transform(iPoint([a[0], a[1], 0, 0])).v;
                const de = Math.hypot(ga[0] - b[0], ga[1] - b[1]) / Math.max(R, Math.hypot(b[0], b[1]));
                tot.worstEqv = Math.max(tot.worstEqv, de);
                assert.ok(de < 1e-5, `${label}, width ${width}, side ${i}: the equivariant mean jumps by ${de}`);
            }
        }
        tot.truncated += buf.truncated + bufQ.truncated;
        buf.truncated = bufQ.truncated = 0;
    }
}
assert.ok(tot.pairs > 1000, `points at the seams: ${tot.pairs}`);
assert.ok(tot.jumpToday > 0.1, `today's map jumps at the seams: ${tot.jumpToday} R`);

// ═════════════════════════════════════════════════════════════════════════════
//  4. the equivariant mean commutes with the pairings
// ═════════════════════════════════════════════════════════════════════════════
{
    const cases = [['wp 632', makeGroup('Group_WP', { type: '632' })],
                   ['klm 273', makeGroup('Group_KLM', { K: 2, L: 7, M: 3 })],
                   ['klm 245', makeGroup('Group_KLM', { K: 2, L: 4, M: 5 })],
                   ['klm 233', makeGroup('Group_KLM', { K: 2, L: 3, M: 3 })],
                   ['klm 235', makeGroup('Group_KLM', { K: 2, L: 3, M: 5 })]];
    let worst = 0;
    for (const [label, group] of cases) {
        const plan = makeSmoothPlan(group, { mode: SMOOTH_EQUIVARIANT, width: 0.1 });
        assert.ok(plan.equivariant, `${label}: equivariant`);
        const N = 5;
        const px = new Float64Array(N), py = new Float64Array(N), w = new Float64Array(N);
        const gx = new Float64Array(N), gy = new Float64Array(N);
        for (let t = 0; t < 40; t++) {
            let sw = 0;
            for (let k = 0; k < N; k++) {
                px[k] = plan.centre[0] + plan.R * (2 * rnd() - 1);
                py[k] = plan.centre[1] + plan.R * (2 * rnd() - 1);
                w[k] = rnd(); sw += w[k];
            }
            for (let k = 0; k < N; k++) w[k] /= sw;
            const m = geometricMean(plan, px, py, w, N, [0, 0]);
            for (const tr of plan.rev) {
                for (let k = 0; k < N; k++) { const z = tr.transform(iPoint([px[k], py[k], 0, 0])).v; gx[k] = z[0]; gy[k] = z[1]; }
                const gm = geometricMean(plan, gx, gy, w, N, [0, 0]);
                const tm = tr.transform(iPoint([m[0], m[1], 0, 0])).v;
                const d = Math.hypot(gm[0] - tm[0], gm[1] - tm[1]) / Math.max(1, Math.hypot(tm[0], tm[1]));
                worst = Math.max(worst, d);
                assert.ok(d < 1e-9, `${label}: the mean of the images is the image of the mean (${d})`);
            }
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. δ -> 0: the map itself
// ═════════════════════════════════════════════════════════════════════════════
{
    let same = 0;
    for (const { label, group } of [...groups.values()].slice(0, 12)) {
        for (const mode of [SMOOTH_RANDOM, SMOOTH_MEAN, SMOOTH_EQUIVARIANT, SMOOTH_SHORTEST]) {
            const plan = makeSmoothPlan(group, { mode, width: SMOOTH_MIN_WIDTH });
            if (plan.problem || plan.paired === 0) continue;
            const f = makeMap(plan);
            const pts = pointsOfF(plan, group, 30);
            for (const zero of [0, 1e-12 * plan.R]) {
                plan.delta = zero;
                for (const p of pts) {
                    const n = smoothPoint(plan, buf, p[0], p[1], f, a);
                    f(p[0], p[1], b);
                    assert.equal(n, 1, `${label} ${mode}: one copy`);
                    assert.ok(a[0] === b[0] && a[1] === b[1], `${label} ${mode}: the map itself`);
                    same++;
                }
            }
        }
    }
    assert.ok(same > 500);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. shortest
// ═════════════════════════════════════════════════════════════════════════════
const short = { walks: 0, steps: 0, pairs: 0, ties: [0, 0, 0], worstMedian: 0, far: 0, folds: 0 };
{
    // every copy of b by the words of D sides
    const allCopies = (plan, b, D) => {
        let layer = [iPoint([b[0], b[1], 0, 0])];
        const all = [layer[0].v];
        for (let d = 0; d < D; d++) {
            const next = [];
            for (const p of layer) for (const t of plan.rev) {
                const z = t.transform(p);
                if (!Number.isFinite(z.v[0]) || !Number.isFinite(z.v[1])) continue;
                if (all.some(o => Math.abs(o[0] - z.v[0]) + Math.abs(o[1] - z.v[1]) < 1e-10)) continue;
                all.push(z.v); next.push(z);
            }
            layer = next;
        }
        return all;
    };
    const c = [0, 0], fa = [0, 0], fb = [0, 0];
    for (const { label, group } of groups.values()) {
        const plan0 = makeSmoothPlan(group, { mode: SMOOTH_SHORTEST, width: 0.1 });
        if (plan0.problem || plan0.paired === 0) continue;
        const pts = pointsOfF(plan0, group, 40);
        // the walk against all the words of four sides; the fold of a far point lands in F
        for (let t = 0; t < 25; t++) {
            const a = pts[Math.floor(rnd() * pts.length)], b = pts[Math.floor(rnd() * pts.length)];
            short.steps += nearestCopy(plan0, b[0], b[1], a[0], a[1], c);
            const walk = geometryGap(plan0, c[0], c[1], a[0], a[1]);
            let best = Infinity;
            for (const z of allCopies(plan0, b, 4)) best = Math.min(best, geometryGap(plan0, z[0], z[1], a[0], a[1]));
            assert.ok(walk <= best * (1 + 1e-9) + 1e-18, `${label}: the walk finds the nearest copy (${walk} against ${best})`);
            short.walks++;
            const far = makeMap(plan0)(a[0], a[1], [0, 0]);
            const inF = smoothFold(plan0, 3 * far[0] - 2 * a[0], 3 * far[1] - 2 * a[1], fa);
            if (inF) { assert.ok(G.inDomain(plan0, fa[0], fa[1]), `${label}: the fold lands in F`); short.folds++; }
        }
        // the seams
        WIDTHS.forEach((width, wi) => {
            const plan = makeSmoothPlan(group, { mode: SMOOTH_SHORTEST, width });
            const f = makeMap(plan), R = plan.R;
            const jumps = [];
            for (let i = 0; i < plan.m; i++) {
                if (plan.mirror[i]) continue;
                for (const p0 of pts) {
                    const p = onSide(plan.fd[i], p0);
                    if (Math.abs(dist(plan.fd[i], p)) > 1e-12 * Math.max(1, R)) continue;
                    if (plan.fd.some((sp, j) => j !== i && dist(sp, p) > -1e-6 * R)) continue;
                    const q = plan.rev[i].transform(iPoint([p[0], p[1], 0, 0])).v;
                    const j = plan.fd.findIndex(sp => Math.abs(dist(sp, q)) < 1e-9 * Math.max(1, R));
                    if (j < 0) continue;
                    const pin = inward(plan.fd[i], p, 1e-9 * R), qin = inward(plan.fd[j], q, 1e-9 * R);
                    if (!G.inDomain(plan, ...pin) || !G.inDomain(plan, ...qin)) continue;
                    smoothPoint(plan, buf, pin[0], pin[1], f, fa);
                    smoothPoint(plan, bufQ, qin[0], qin[1], f, fb);
                    // as points of the orbifold: folded, the gap to the nearest copy
                    smoothFold(plan, fa[0], fa[1], fa);
                    smoothFold(plan, fb[0], fb[1], fb);
                    nearestCopy(plan, fb[0], fb[1], fa[0], fa[1], c);
                    jumps.push(Math.hypot(c[0] - fa[0], c[1] - fa[1]) / R);
                }
            }
            jumps.sort((x, y) => x - y);
            const median = jumps.length ? jumps[Math.floor(jumps.length / 2)] : 0;
            short.worstMedian = Math.max(short.worstMedian, median);
            assert.ok(median < 1e-6, `${label}, width ${width}: shortest jumps at the seams by ${median} R (the median)`);
            short.pairs += jumps.length;
            short.ties[wi] += jumps.filter(x => x > 1e-4).length;
            // beyond the band: the map itself
            for (const p of pts) {
                if (!plan.fd.every((sp, k) => plan.mirror[k] || dist(sp, p) <= -plan.delta)) continue;
                assert.equal(smoothPoint(plan, buf, p[0], p[1], f, fa), 1);
                f(p[0], p[1], fb);
                assert.ok(fa[0] === fb[0] && fa[1] === fb[1], `${label}: beyond the band the map itself`);
                short.far++;
            }
        });
    }
    assert.ok(short.pairs > 1000, `shortest at the seams: ${short.pairs}`);
    assert.ok(short.ties[0] <= 0.02 * short.pairs / WIDTHS.length, `shortest ties at width 0.03: ${short.ties[0]}`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. a subgroup's orbifold
// ═════════════════════════════════════════════════════════════════════════════
const sub = { subgroups: 0, copies: 0, pairs: 0, plainJumps: 0, worstMean: 0, worstEquiv: 0, inside: 0, zero: 0 };
{
    const SD = await import('../../lib/grouplib/SubgroupDomain.js');
    const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
    const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');
    for (const { label, group } of groups.values()) {
        const base = makeSmoothPlan(group, { mode: SMOOTH_MEAN, width: 0.1, cells: true });
        if (base.problem || base.paired === 0) continue;
        const pres = groupPresentation(group);
        let subs;
        try {
            subs = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 3 })).subgroups.filter(s => s.index >= 2);
        } catch (e) { continue; }
        for (const sg of subs.slice(0, 2)) {
            let domain;
            try {
                if (SD.cosetTableProblems({ group, cosets: sg.cosets }).length) continue;
                domain = quiet(() => SD.buildSubgroupDomain({ group, cosets: sg.cosets }));
            } catch (e) { continue; }
            const table = SD.subgroupDomainTable(domain);
            const cells = domain.cells.map(c => c.itrans);
            const n = domain.n;
            sub.subgroups++;
            const move = (c, p) => c > 0 ? cells[c].transform(iPoint([p[0], p[1], 0, 0])).v.slice(0, 2) : [p[0], p[1]];
            const hFold = (p) => SD.subgroupFold({ group, table, pnt: iPoint([p[0], p[1], 0, 0]), maxIterations: 200 });
            const cellOf = (x, c) => ({ cls: c, next: table.next, cells, zx: move(c, x)[0], zy: move(c, x)[1] });
            const pts = pointsOfF(base, group, 25);
            for (const width of [0.1, 0.25]) {
                const plans = {
                    mean: makeSmoothPlan(group, { mode: SMOOTH_MEAN, width, cells: true }),
                    equivariant: makeSmoothPlan(group, { mode: SMOOTH_EQUIVARIANT, width, cells: true }),
                    shortest: makeSmoothPlan(group, { mode: SMOOTH_SHORTEST, width, cells: true }),
                };
                assert.equal(plans.shortest.shortest, false, 'shortest in a subgroup: the mean');
                assert.match(plans.shortest.note, /subgroup/);
                const f = makeMap(plans.mean), R = plans.mean.R, tol = 1e-6 * Math.max(1, R);
                const a1 = [0, 0], a2 = [0, 0], fz = [0, 0];
                for (let i = 0; i < plans.mean.m; i++) {
                    if (plans.mean.mirror[i]) continue;
                    for (const p0 of pts) {
                        const p = onSide(plans.mean.fd[i], p0);
                        const pin = inward(plans.mean.fd[i], p, 1e-9 * R), pout = inward(plans.mean.fd[i], p, -1e-9 * R);
                        if (!G.inDomain(plans.mean, ...pin)) continue;
                        const c0 = Math.floor(rnd() * n);
                        // the other state of the point: the point beyond the side folded across it,
                        // its class walked across it (T_c2 x2 = h T_c0 pout, h = T_c2 rev[i] T_c0^-1 in the subgroup)
                        const x2 = plans.mean.rev[i].transform(iPoint([pout[0], pout[1], 0, 0])).v.slice(0, 2);
                        const c2 = table.next[c0][i];
                        if (!G.inDomain(plans.mean, ...x2)) continue;
                        const cell1 = cellOf(pin, c0), cell2 = cellOf(x2, c2);
                        // the mean: the same point
                        G.smoothCellPoint(plans.mean, buf, pin[0], pin[1], cell1, f, a1);
                        G.smoothCellPoint(plans.mean, bufQ, x2[0], x2[1], cell2, f, a2);
                        const dm = Math.hypot(a1[0] - a2[0], a1[1] - a2[1]) / R;
                        sub.worstMean = Math.max(sub.worstMean, dm);
                        assert.ok(dm < 1e-6, `${label} [${sg.index}] w=${width}: the mean at a seam jumps ${dm} R`);
                        // shortest is the mean
                        G.smoothCellPoint(plans.shortest, bufQ, pin[0], pin[1], cell1, f, a2);
                        assert.ok(a1[0] === a2[0] && a1[1] === a2[1], 'shortest in a subgroup: the mean');
                        // the equivariant mean: carried by the subgroup's element h (T_c2 x2 = h z_out)
                        G.smoothCellPoint(plans.equivariant, buf, pin[0], pin[1], cell1, f, a1);
                        G.smoothCellPoint(plans.equivariant, bufQ, x2[0], x2[1], cell2, f, a2);
                        let back = iPoint([a2[0], a2[1], 0, 0]);
                        if (c2 > 0) back = cells[c2].inverseTransform(back);
                        back = plans.mean.rev[i].inverseTransform(back);
                        if (c0 > 0) back = cells[c0].transform(back);
                        back = back.v;
                        const de = Math.hypot(a1[0] - back[0], a1[1] - back[1]) / R;
                        sub.worstEquiv = Math.max(sub.worstEquiv, de);
                        assert.ok(de < 1e-6, `${label} [${sg.index}] w=${width}: the equivariant mean at a seam is off by ${de} R`);
                        // the plain step: f at the two states' points
                        const p1 = f(...cell1.zx !== undefined ? [cell1.zx, cell1.zy] : pin, [0, 0]);
                        const p2 = f(cell2.zx, cell2.zy, [0, 0]);
                        if (Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) > 1e-3 * R) sub.plainJumps++;
                        sub.pairs++;
                    }
                }
                // points of F (off the sides) of every class: every copy is the point by the
                // subgroup; one whose copies are all itself steps as the map
                for (const p of pts) {
                    const cell = cellOf(p, Math.floor(rnd() * n));
                    const k = smoothCellPointChecked(plans.mean, p, cell);
                    if (!k.inside) continue;
                    G.smoothCellPoint(plans.mean, buf, p[0], p[1], cell, f, a1);
                    f(cell.zx, cell.zy, fz);
                    assert.ok(Math.hypot(a1[0] - fz[0], a1[1] - fz[1]) < 1e-12 * Math.max(1, R), `${label}: inside the subgroup's domain the map`);
                    sub.inside++;
                }
            }
            // δ -> 0: the map of z, number for number
            const z0 = makeSmoothPlan(group, { mode: SMOOTH_EQUIVARIANT, width: SMOOTH_MIN_WIDTH, cells: true });
            z0.delta = 0;
            const f0 = makeMap(z0), o1 = [0, 0], o2 = [0, 0];
            for (const p of pts) {
                const cell = cellOf(p, Math.floor(rnd() * n));
                G.smoothCellPoint(z0, buf, p[0], p[1], cell, f0, o1);
                f0(cell.zx, cell.zy, o2);
                assert.ok(o1[0] === o2[0] && o1[1] === o2[1], 'δ = 0: the map');
                sub.zero++;
            }

            // the copies of x: each its point by the subgroup
            function smoothCellPointChecked(plan, x, cell) {
                const nk = G.smoothCellPoint(plan, buf, x[0], x[1], cell, (a, b, o) => { o[0] = a; o[1] = b; return o; }, [0, 0]);
                const zf = hFold([cell.zx, cell.zy]);
                let inside = nk > 1;
                for (let k = 1; k < nk; k++) {
                    if (buf.cls[k] < 0) continue;
                    inside = false;
                    const kf = hFold([buf.cx[k], buf.cy[k]]);
                    assert.equal(kf.cls, zf.cls, `${label}: copy ${k} in the point's class`);
                    assert.ok(Math.hypot(kf.pnt.v[0] - zf.pnt.v[0], kf.pnt.v[1] - zf.pnt.v[1]) < tolOf(plan), `${label}: copy ${k} is the point by the subgroup`);
                    sub.copies++;
                }
                return { n: nk, inside };
            }
        }
    }
    assert.ok(sub.subgroups >= 20, `subgroups: ${sub.subgroups}`);
    assert.ok(sub.pairs > 2000 && sub.plainJumps > 200, `seam pairs ${sub.pairs}, plain jumps ${sub.plainJumps}`);
    assert.ok(sub.copies > 500 && sub.inside > 20, `copies ${sub.copies}, inside ${sub.inside}`);
}
function tolOf(plan) { return 1e-7 * Math.max(1, 3 * plan.R); }

console.log(`smooth_copies: ${groups.size} groups of the presets, ${tot.groups} with paired sides; ${tot.seams} seams at ${WIDTHS.length} widths, ` +
    `${tot.pairs} pairs of points: today's map jumps up to ${tot.jumpToday.toFixed(2)} R; the copies differ by ${tot.worstSet.toExponential(1)}, ` +
    `the mean by ${tot.worstMean.toExponential(1)} R, the equivariant mean by ${tot.worstEqv.toExponential(1)}; ` +
    `${(tot.copies / tot.steps).toFixed(2)} copies a point on average; ${tot.truncated} points with too many copies`);
console.log(`shortest: ${short.walks} walks the nearest copy (${short.steps} steps), ${short.folds} folds into F; ${short.pairs} seam pairs, ` +
    `median jump at most ${short.worstMedian.toExponential(1)} R, ties at ${WIDTHS.join(' / ')}: ${short.ties.join(' / ')}; ${short.far} points beyond the band the map itself`);
console.log(`a subgroup's orbifold: ${sub.subgroups} subgroups; ${sub.copies} copies the point by the subgroup; ${sub.pairs} seam pairs ` +
    `(the plain step jumps at ${sub.plainJumps}): the mean off by at most ${sub.worstMean.toExponential(1)} R, the equivariant mean ` +
    `${sub.worstEquiv.toExponential(1)} R; ${sub.inside} points inside the subgroup's domain the map; δ = 0 ${sub.zero} the map`);
console.log('smooth_copies: all passed');
