import {
    U4,
    iPoint,
    domainBox,
    groupGeometry,
    SPLANE_SPHERE,
    SPLANE_PLANE,
    isPlanarTransform,
    getMatrixMobius,
} from './modules.js';

//
//  SmoothCopies - a map of the plane made smooth on the orbifold of a group by a partition
//  of unity over the copies of the point (docs/symchaos_smooth_attractor_plan.md, outside
//  the repository)
//
//  SymChaos iterates x -> fold(f(x)) for x in the fundamental domain F. As a map of the
//  orbifold it jumps across every side of F that is not a mirror: a point of such a side
//  and its twin on the paired side are one point of the orbifold, but f sees two points.
//  The smoothing mixes the map's values at the copies of x near F:
//
//      rho(y)  = prod over the paired sides j of  S(-d_j(y) / delta),   0 across a mirror
//                (d_j the signed distance to the side, > 0 outside; S the quintic step from
//                0 at -1 to 1 at +1, S(t) + S(-t) = 1)
//      copies  y_k = g_k x with rho(y_k) > 0, found by crossing the sides nearer than delta
//      w_k     = rho(y_k) / sum_j rho(y_j)
//
//  The sum runs over the copies of one point, so every copy of x has the same weights and
//  the result is one map of the orbifold, whatever rho is. Beyond delta from every paired
//  side it is the map itself. The ways to mix:
//
//      random       one copy drawn with probability w_k: fold(f(y_k)); not a map but a
//                   Markov chain, its density the mixture: the cuts become ramps
//      mean         sum w_k f(y_k): invariant (the orbifold's map goes through the plane)
//      equivariant  the images carried back, g_k^-1 f(y_k), mixed by a mean the group's
//                   isometries keep: affine in the plane, the normalised Minkowski sum on
//                   the hyperboloid, the normalised sum in R^3 for the sphere; cone points
//                   become fixed points. A Kleinian group keeps no mean: the plain mean.
//      shortest     the mean in the orbifold itself: the images folded into F, each moved to
//                   its copy nearest the image of the heaviest copy (the anchor), mixed by the
//                   geometry's mean; then again with the mean as the anchor (two passes, a
//                   step of Karcher's mean); the result carried back into the first anchor's
//                   tile (so the fold of the step, and its colour, is the heaviest copy's).
//                   The bridges are the shortest; it jumps only where copies of an image tie
//                   for the nearest (images spread far over the orbifold). The nearest copy is found by walking the tiles across F's sides
//                   while that brings the image nearer (nearestCopy). A Kleinian group has no
//                   metric to measure by: the plain mean.
//
//  A subgroup H of G (SymChaos's colour rule 'subgroup domain', smoothCellPoint): the map
//  acts on H's orbifold, its domain the tiles T_c F, a point held as x in F and its class c
//  at z = T_c x. The copies of z by H near H's domain are T_{c_k} y_k, y_k the copies of x by
//  G near F with their weights and c_k the class walked from c along y_k's word: one for each
//  copy of x, since sum over H of rho_H(h z), rho_H(y) = sum_c rho(T_c^-1 y), is the sum over
//  G of rho(g x). A side inside H's domain gives z itself again: the map there is not mixed.
//  The modes as above, equivariant by h_k^-1 = T_c g_k^-1 T_{c_k}^-1; shortest is the mean
//  (H's walls are not at hand to walk).
//
//  Mirrors are never smoothed (rho is 0 across them): the map is continuous there already.
//  delta = width * R, R the radius of F (half the diagonal of its box; twice its inradius
//  when F has no bounds). Groups whose sides share a line (walls) are not supported.
//
//  The map is given in the group's coordinates. Everything a step needs is preallocated in
//  a buffer (makeSmoothBuffer), the copies' words included.
//
//  The GPU does the same (lib/shaders/smoothCopies.glsl.mjs, smoothUniforms): the same
//  copies in the same order, at most SMOOTH_MAX_COPIES of them, each reached by at most
//  plan.maxDepth crossings, so that the word of a copy fits in a float as a number
//  (smoothWordCode: the sides crossed as digits base m + 1, the last the lowest), which
//  random hands on to the passes that walk the colour classes. The shader takes the sides
//  and the pairings as uniforms (plan.gpu): the sides as lines and circles, a pairing as
//  the Moebius matrix of its reflections; a group whose sides or pairings are not maps of
//  the plane has none, and smooths on the CPU only. Its array of copies is the smallest of
//  SMOOTH_GPU_COPIES that holds the most copies a point takes (plan.copies, sampled near
//  F's corners and sides): WebGL writes the whole array for every point near a side.
//

const MYNAME = 'SmoothCopies';

export const SMOOTH_OFF         = 'off';
export const SMOOTH_RANDOM      = 'random';
export const SMOOTH_EQUIVARIANT = 'equivariant';
export const SMOOTH_MEAN        = 'mean';
export const SMOOTH_SHORTEST    = 'shortest';
export const SMOOTH_MODES = Object.freeze([SMOOTH_OFF, SMOOTH_RANDOM, SMOOTH_EQUIVARIANT, SMOOTH_MEAN, SMOOTH_SHORTEST]);

export const SMOOTH_MIN_WIDTH     = 0.001;
export const SMOOTH_MAX_WIDTH     = 0.5;
export const SMOOTH_DEFAULT_WIDTH = 0.05;

// the copies of a point a step looks at, and the sides crossed to reach one (the groups of the
// SymChaos presets need at most 8 copies and 5 crossings at width 0.5); the GPU's arrays
export const SMOOTH_MAX_COPIES = 16;
export const SMOOTH_MAX_DEPTH  = 8;
// the most sides a smoothed group may have (the GPU's mirror flags are the bits of an int)
export const SMOOTH_MAX_SIDES  = 30;
// the sizes of the GPU's array of copies (its programs, one a size)
export const SMOOTH_GPU_COPIES = Object.freeze([4, 8, 16]);
// a word's code is below this (exact in a float)
const WORD_CODE_LIMIT = 1 << 24;
// shortest: the passes over the sides that fold an image into F
export const SMOOTH_FOLD_ITER = 32;
// shortest: the means taken, each anchored at the last (the first at the heaviest copy's
// image): a second pass removes most ties where three or more copies mix, more change little
export const SMOOTH_SHORTEST_PASSES = 2;

// a point is in F when no side is farther out than this (the fold's own tolerance)
const IN_F_EPS = 1.e-6;
// shortest: a copy is nearer when its gap is below the last one's by this part
const NEARER = 1.e-12;
// two copies closer than this (times R) are one
const SAME_COPY = 1.e-9;

/** the mode of a value: one of SMOOTH_MODES, 'off' for anything else */
export function smoothModeOf(value) {
    return SMOOTH_MODES.includes(value) ? value : SMOOTH_OFF;
}

/** the width of a value, clamped to SMOOTH_MIN_WIDTH .. SMOOTH_MAX_WIDTH */
export function smoothWidthOf(value) {
    const w = Number(value);
    if (!Number.isFinite(w)) return SMOOTH_DEFAULT_WIDTH;
    return Math.min(SMOOTH_MAX_WIDTH, Math.max(SMOOTH_MIN_WIDTH, w));
}

/** the quintic step: 0 at t <= -1, 1 at t >= 1, S(t) + S(-t) = 1, twice differentiable */
export function smoothStep(t) {
    if (t <= -1) return 0;
    if (t >= 1) return 1;
    const u = 0.5 * (t + 1);
    return u * u * u * (u * (6 * u - 15) + 10);
}

const sideDistance = (sp, x, y) => U4.sigDistanceSP(sp, iPoint([x, y, 0, 0]));

/**
 * the size of F: { R, centre: [x, y], bounded }. R is half the diagonal of F's box, or
 * twice the largest distance of a point of F from its sides when F has no bounds (a box
 * that grows with the window it is taken in)
 */
export function domainRadius(group) {
    const fd = group.getFundDomain();
    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : undefined;
    const box1 = domainBox(fd, { walls });
    if (!box1) return { R: 1, centre: [0, 0], bounded: false };
    const w1 = Math.max(box1[2] - box1[0], box1[3] - box1[1]);
    const box2 = domainBox(fd, { walls, window: 8 * Math.max(1, w1) });
    const same = box2 && box2.every((v, k) => Math.abs(v - box1[k]) <= 1.e-6 * Math.max(1, w1));
    const centre = [0.5 * (box1[0] + box1[2]), 0.5 * (box1[1] + box1[3])];
    if (same) return { R: 0.5 * Math.hypot(box1[2] - box1[0], box1[3] - box1[1]), centre, bounded: true };
    // no bounds: the deepest point of F within the first box, by a grid
    const sides = fd.filter(sp => sp && sp.v);
    let best = 0, at = centre;
    const N = 48;
    for (let iy = 1; iy < N; iy++) {
        const y = box1[1] + (box1[3] - box1[1]) * iy / N;
        for (let ix = 1; ix < N; ix++) {
            const x = box1[0] + (box1[2] - box1[0]) * ix / N;
            let far = -Infinity;
            for (const sp of sides) far = Math.max(far, sideDistance(sp, x, y));
            if (-far > best) { best = -far; at = [x, y]; }
        }
    }
    return { R: best > 0 ? 2 * best : 1, centre: at, bounded: false };
}

/** two points of a side (a line or a circle) */
function sidePoints(sp) {
    const v = sp.v;
    if (sp.type === 2) {
        // a plane: unit normal (v0, v1), distance v3
        const n = Math.hypot(v[0], v[1]) || 1;
        const nx = v[0] / n, ny = v[1] / n, d = v[3] / n;
        const o = [nx * d, ny * d];
        return [o, [o[0] - 0.37 * ny, o[1] + 0.37 * nx]];
    }
    // a sphere: centre (v0, v1), radius |v3|
    const r = Math.abs(v[3]);
    return [[v[0] + r, v[1]], [v[0] + r * Math.cos(0.7), v[1] + r * Math.sin(0.7)]];
}

/** the sides of F whose pairing is the reflection in them (it fixes two of their points) */
export function mirrorSides(group) {
    const fd = group.getFundDomain();
    const rev = group.getReverseITransforms();
    return fd.map((sp, i) => sidePoints(sp).every(p => {
        const q = rev[i].transform(iPoint([p[0], p[1], 0, 0])).v;
        return Math.hypot(q[0] - p[0], q[1] - p[1]) < 1.e-7 * Math.max(1, Math.hypot(p[0], p[1]));
    }));
}

/**
 * the plan of the smoothing of a group: null when the mode is off or there is no group;
 * { problem } when the group cannot be smoothed
 *
 *   options = { mode, width, cells (the map acts on a subgroup's orbifold: smoothCellPoint) }
 *
 *   plan = { mode, width, delta, R, centre, fd, rev, m, mirror, paired (the count of the
 *            paired sides), geometry (groupGeometry), equivariant (the mode that is run is
 *            the equivariant mean), shortest (the mode that is run is shortest), cells, note }
 */
export function makeSmoothPlan(group, options = {}) {
    const mode = smoothModeOf(options.mode);
    if (mode === SMOOTH_OFF || !group || typeof group.getFundDomain !== 'function') return null;
    const width = smoothWidthOf(options.width ?? SMOOTH_DEFAULT_WIDTH);
    const fd = group.getFundDomain();
    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : null;
    if (Array.isArray(walls) && walls.some(w => Array.isArray(w) && w.length > 1)) {
        return { mode, width, problem: 'sides that share a line (walls) are not smoothed' };
    }
    if (fd.length > SMOOTH_MAX_SIDES) {
        return { mode, width, problem: `more than ${SMOOTH_MAX_SIDES} sides are not smoothed` };
    }
    const rev = group.getReverseITransforms();
    const mirror = mirrorSides(group);
    const paired = mirror.filter(f => !f).length;
    const { R, centre } = domainRadius(group);
    const geometry = groupGeometry(group);
    // the crossings whose word fits a float's code: base^depth <= 2^24
    const base = fd.length + 1;
    let maxDepth = 0;
    while (maxDepth < SMOOTH_MAX_DEPTH && Math.pow(base, maxDepth + 1) <= WORD_CODE_LIMIT) maxDepth++;
    const plan = {
        mode, width, delta: width * R, R, centre, fd, rev, m: fd.length, mirror, paired, geometry,
        equivariant: mode === SMOOTH_EQUIVARIANT && geometry.kind !== 'kleinian',
        shortest: mode === SMOOTH_SHORTEST && geometry.kind !== 'kleinian' && !options.cells,
        cells: !!options.cells,
        maxDepth, base,
        gpu: gpuGroupData(fd, rev),
        copies: 1,
        note: '',
    };
    if (mode === SMOOTH_EQUIVARIANT && geometry.kind === 'kleinian') {
        plan.note = 'a Kleinian group keeps no mean: the plain mean';
    }
    if (mode === SMOOTH_SHORTEST && geometry.kind === 'kleinian') {
        plan.note = 'a Kleinian group has no metric for the nearest copy: the plain mean';
    } else if (mode === SMOOTH_SHORTEST && options.cells) {
        plan.note = "shortest in a subgroup's domain has no walls of the subgroup to walk: the plain mean";
    }
    if (paired === 0) plan.note = 'every side a mirror: nothing to smooth';
    if (paired > 0) {
        plan.copies = sampledCopies(group, plan);
        if (plan.gpu) plan.gpu.copies = SMOOTH_GPU_COPIES.find(k => k >= plan.copies) ?? SMOOTH_MAX_COPIES;
    }
    return plan;
}

// the most copies a point of F takes (at most SMOOTH_MAX_COPIES), sampled where they are
// most: near F's corners (a corner itself is a single copy when a rotation fixes it) and at
// a point of each side, in rings out to delta, folded into F
function sampledCopies(group, plan) {
    const buf = makeSmoothBuffer();
    const spots = domainSpots(plan);
    let most = 1;
    for (const [cx, cy] of spots) {
        for (const r of [0.02, 0.3, 0.6, 0.95]) {
            for (let a = 0; a < 16; a++) {
                const t = 2 * Math.PI * (a + 0.5 * r) / 16;
                const p = iPoint([cx + r * plan.delta * Math.cos(t), cy + r * plan.delta * Math.sin(t), 0, 0]);
                const f = group.toFundDomain({ pnt: p, maxIterations: 100 });
                if (!f.inDomain) continue;
                most = Math.max(most, smoothCopies(plan, f.pnt.v[0], f.pnt.v[1], buf));
            }
        }
    }
    return most;
}

// a side as a line n.p = d or a circle |p - c| = r
function sideShape(sp) {
    const v = sp.v;
    return (sp.type === SPLANE_PLANE) ? { line: true, n: [v[0], v[1]], d: v[3] } : { line: false, c: [v[0], v[1]], r: Math.abs(v[3]) };
}

// the points where two sides meet
function sidesMeet(a, b) {
    if (a.line && b.line) {
        const det = a.n[0] * b.n[1] - a.n[1] * b.n[0];
        if (Math.abs(det) < 1e-12 * Math.hypot(...a.n) * Math.hypot(...b.n)) return [];
        return [[(a.d * b.n[1] - b.d * a.n[1]) / det, (a.n[0] * b.d - b.n[0] * a.d) / det]];
    }
    if (!a.line && b.line) return sidesMeet(b, a);
    if (a.line) {
        // the line's points nearest the circle's centre, then along it
        const len = Math.hypot(...a.n), n = [a.n[0] / len, a.n[1] / len], d = a.d / len;
        const off = n[0] * b.c[0] + n[1] * b.c[1] - d;
        const h2 = b.r * b.r - off * off;
        if (h2 < 0) return [];
        const f = [b.c[0] - off * n[0], b.c[1] - off * n[1]], h = Math.sqrt(h2);
        return [[f[0] - h * n[1], f[1] + h * n[0]], [f[0] + h * n[1], f[1] - h * n[0]]];
    }
    const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1], D = Math.hypot(dx, dy);
    if (!(D > 0) || D > a.r + b.r || D < Math.abs(a.r - b.r)) return [];
    const t = (a.r * a.r - b.r * b.r + D * D) / (2 * D), h = Math.sqrt(Math.max(0, a.r * a.r - t * t));
    const f = [a.c[0] + t * dx / D, a.c[1] + t * dy / D];
    return [[f[0] - h * dy / D, f[1] + h * dx / D], [f[0] + h * dy / D, f[1] - h * dx / D]];
}

// F's corners (the points of F where two sides meet) and the point of each side nearest F's
// centre, where they lie on F
function domainSpots(plan) {
    const shapes = plan.fd.map(sideShape);
    const onF = (p) => inDomain(plan, p[0], p[1]) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
    const spots = [];
    for (let i = 0; i < shapes.length; i++) {
        for (let j = i + 1; j < shapes.length; j++) {
            for (const p of sidesMeet(shapes[i], shapes[j])) if (onF(p)) spots.push(p);
        }
        const s = shapes[i], [cx, cy] = plan.centre;
        let p;
        if (s.line) {
            const n2 = s.n[0] * s.n[0] + s.n[1] * s.n[1], e = (s.n[0] * cx + s.n[1] * cy - s.d) / n2;
            p = [cx - e * s.n[0], cy - e * s.n[1]];
        } else {
            const ux = cx - s.c[0], uy = cy - s.c[1], u = Math.hypot(ux, uy) || 1;
            p = [s.c[0] + s.r * ux / u, s.c[1] + s.r * uy / u];
        }
        if (onF(p)) spots.push(p);
    }
    return spots;
}

/** the buffer of the copies of a point, for a plan */
export function makeSmoothBuffer() {
    const K = SMOOTH_MAX_COPIES, D = SMOOTH_MAX_DEPTH;
    return {
        n: 0,
        x: new Float64Array(K), y: new Float64Array(K),
        rho: new Float64Array(K), w: new Float64Array(K),
        len: new Int8Array(K), word: new Int16Array(K * D),
        chosen: -1,          // the copy random took
        truncated: 0,        // the points whose copies did not all fit (running count)
        mx: new Float64Array(K), my: new Float64Array(K),   // scratch: the images
        fx: new Float64Array(K), fy: new Float64Array(K),   // scratch: the images folded (shortest)
        cx: new Float64Array(K), cy: new Float64Array(K),   // the copies in the subgroup's domain (smoothCellPoint)
        cls: new Int16Array(K),                              // their classes, -1: the point itself
        out: [0, 0],
    };
}

/** rho of a point of the plane */
function rhoOf(plan, x, y) {
    const { fd, m, mirror, delta } = plan;
    const p = iPoint([x, y, 0, 0]);
    let r = 1;
    for (let j = 0; j < m; j++) {
        const d = U4.sigDistanceSP(fd[j], p);
        if (mirror[j]) { if (d > IN_F_EPS) return 0; continue; }
        if (d >= delta) return 0;
        r *= smoothStep(-d / delta);
    }
    return r;
}

/** the point (x, y) lies in F */
export function inDomain(plan, x, y) {
    const p = iPoint([x, y, 0, 0]);
    for (let j = 0; j < plan.m; j++) if (U4.sigDistanceSP(plan.fd[j], p) > IN_F_EPS) return false;
    return true;
}

/**
 * the copies of a point x of F near F, with their weights, into buf: buf.n of them, the
 * first x itself; buf.n = 0 when x is not in F. Copy k is buf.x[k], buf.y[k], its weight
 * buf.w[k], the sides crossed to reach it buf.word[k * SMOOTH_MAX_DEPTH ..], buf.len[k] of
 * them (y_k = rev[i_last] ... rev[i_first] x)
 */
export function smoothCopies(plan, x, y, buf) {
    const { fd, m, mirror, rev, delta } = plan;
    const K = SMOOTH_MAX_COPIES, D = SMOOTH_MAX_DEPTH;
    buf.n = 0;
    if (!inDomain(plan, x, y)) return 0;
    buf.x[0] = x; buf.y[0] = y; buf.len[0] = 0;
    buf.rho[0] = rhoOf(plan, x, y);
    let n = 1;
    const same = SAME_COPY * Math.max(1, plan.R);
    let full = false;
    const maxDepth = plan.maxDepth ?? D;
    for (let k = 0; k < n; k++) {
        if (buf.len[k] >= maxDepth) continue;
        const p = iPoint([buf.x[k], buf.y[k], 0, 0]);
        for (let i = 0; i < m; i++) {
            if (mirror[i]) continue;
            const d = U4.sigDistanceSP(fd[i], p);
            if (d <= -delta || d >= delta) continue;
            const z = rev[i].transform(p).v;
            const zx = z[0], zy = z[1];
            if (!Number.isFinite(zx) || !Number.isFinite(zy)) continue;
            let seen = false;
            for (let j = 0; j < n; j++) {
                if (Math.abs(buf.x[j] - zx) + Math.abs(buf.y[j] - zy) < same) { seen = true; break; }
            }
            if (seen) continue;
            const r = rhoOf(plan, zx, zy);
            if (!(r > 0)) continue;
            if (n >= K) { full = true; continue; }
            buf.x[n] = zx; buf.y[n] = zy; buf.rho[n] = r;
            const L = buf.len[k];
            for (let s = 0; s < L; s++) buf.word[n * D + s] = buf.word[k * D + s];
            buf.word[n * D + L] = i;
            buf.len[n] = L + 1;
            n++;
        }
    }
    if (full) buf.truncated++;
    let sum = 0;
    for (let k = 0; k < n; k++) sum += buf.rho[k];
    if (!(sum > 0)) {
        // no weight anywhere (a band of no width): the point alone
        buf.w[0] = 1;
        buf.n = 1;
        return 1;
    }
    for (let k = 0; k < n; k++) buf.w[k] = buf.rho[k] / sum;
    buf.n = n;
    return n;
}

/** the sides crossed to reach copy k of the buffer, as an array */
export function copyWord(buf, k) {
    const D = SMOOTH_MAX_DEPTH;
    return Array.from(buf.word.subarray(k * D, k * D + buf.len[k]));
}

/**
 * the sides and the pairings of a group for the GPU's chunk (smoothUniforms), null when a side
 * is not a line or a circle of the plane z = 0 or a pairing is not a map of that plane:
 * sides: 4 numbers a side (a line: its normal x, y and distance; a circle: its centre x, y and
 * signed radius; then the type, SPLANE_PLANE or SPLANE_SPHERE), as iDistanceU4 measures them;
 * mobius: 8 numbers a side, the matrix [[a, b], [c, d]] of the pairing (a.re, a.im, b.re,
 * b.im, c.re, c.im, d.re, d.im), z -> (a w + b)/(c w + d) with w = conj z for a reversing one
 * (bit i of reversing)
 */
function gpuGroupData(fd, rev) {
    const m = fd.length;
    const sides = new Float32Array(4 * SMOOTH_MAX_SIDES);
    const mobius = new Float32Array(8 * SMOOTH_MAX_SIDES);
    let reversing = 0;
    for (let i = 0; i < m; i++) {
        const sp = fd[i], v = sp.v;
        const flat = Math.abs(v[2]) <= 1e-12 * (Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[3]) + 1);
        if (!flat || (sp.type !== SPLANE_PLANE && sp.type !== SPLANE_SPHERE)) return null;
        sides.set([v[0], v[1], v[3], sp.type], 4 * i);
        if (!isPlanarTransform(rev[i])) return null;
        const { m: mat, reversing: rv } = getMatrixMobius(rev[i]);
        mobius.set([mat[0][0][0], mat[0][0][1], mat[0][1][0], mat[0][1][1],
                    mat[1][0][0], mat[1][0][1], mat[1][1][0], mat[1][1][1]], 8 * i);
        if (rv) reversing |= (1 << i);
    }
    return { sides, mobius, reversing };
}

/** the code of a word of sides: digits side + 1 base plan.base, the last crossed the lowest (0: none) */
export function smoothWordCode(plan, word) {
    let code = 0;
    for (const side of word) code = code * plan.base + side + 1;
    return code;
}

/** the word of a code (smoothWordCode), the first crossed first */
export function smoothWordOfCode(base, code) {
    const word = [];
    for (let c = Math.round(code); c > 0; c = Math.floor(c / base)) word.unshift((c % base) - 1);
    return word;
}

/**
 * the uniforms of the GPU's chunk (lib/shaders/smoothCopies.glsl.mjs) for a plan (null: off):
 * the mode as a number (0 off, 1 random, 2 mean, 3 equivariant, 4 shortest; equivariant and
 * shortest in a Kleinian group are the mean), the band, the mirror flags, the crossings, the copies' tolerance, the geometry
 * of the mean (0 the plane, 1 the hyperboloid, 2 the sphere) and its circle (centre, radius),
 * the sides and the pairings (gpuGroupData). Mode 0 when the plan has no GPU data
 */
export function smoothUniforms(plan) {
    if (!plan || plan.problem || !(plan.paired > 0) || !plan.gpu) return { uSmoothMode: 0 };
    let mirrors = 0;
    plan.mirror.forEach((f, i) => { if (f) mirrors |= (1 << i); });
    const g = plan.geometry;
    const geom = !(plan.equivariant || plan.shortest) ? 0 : (g.kind === 'hyperbolic' ? 1 : (g.kind === 'spherical' ? 2 : 0));
    return {
        uSmoothMode:     plan.mode === SMOOTH_RANDOM ? 1 : (plan.equivariant ? 3 : (plan.shortest ? 4 : 2)),
        uSmoothDelta:    plan.delta,
        uSmoothMirrors:  mirrors,
        uSmoothMaxDepth: plan.maxDepth,
        uSmoothSame:     1.e-5 * Math.max(1, plan.R),
        uSmoothGeometry: geom,
        uSmoothAbsolute: geom === 1 ? [g.c[0], g.c[1], g.r] : (geom === 2 ? [g.c[0], g.c[1], g.R] : [0, 0, 1]),
        uSmoothSideCount: plan.m,
        uSmoothSides:     plan.gpu.sides,
        uSmoothMobius:    plan.gpu.mobius,
        uSmoothReversing: plan.gpu.reversing,
    };
}

/** g_k^-1 of copy k applied to a point: the sides of its word undone, the last first */
function carryBack(plan, buf, k, x, y) {
    const D = SMOOTH_MAX_DEPTH;
    let p = iPoint([x, y, 0, 0]);
    for (let s = buf.len[k] - 1; s >= 0; s--) p = plan.rev[buf.word[k * D + s]].inverseTransform(p);
    return p.v;
}

/**
 * the weighted mean of n points (px, py) in the geometry of the plan: the plane; the
 * hyperboloid over the disc of the absolute; the unit sphere over the stereographic plane
 * of the absolute's equator.
 *
 * A point outside the absolute's circle is the hyperbolic plane's point mirrored in it (its
 * inverse): the mean is taken of the points inside, and lands outside when more of the
 * weight is outside (the group keeps the circle, so this commutes with it too).
 */
export function geometricMean(plan, px, py, w, n, out) {
    const g = plan.geometry;
    if (!(plan.equivariant || plan.shortest) || g.kind === 'euclidean') {
        let x = 0, y = 0;
        for (let k = 0; k < n; k++) { x += w[k] * px[k]; y += w[k] * py[k]; }
        out[0] = x; out[1] = y;
        return out;
    }
    const hyp = g.kind === 'hyperbolic';
    const cx = g.c[0], cy = g.c[1], s = hyp ? g.r : g.R;
    let X = 0, Y = 0, Z = 0, side = 0;
    for (let k = 0; k < n; k++) {
        let u = (px[k] - cx) / s, v = (py[k] - cy) / s;
        let r2 = u * u + v * v;
        if (hyp) {
            // outside: its inverse; on the circle: as near it as the numbers go
            if (r2 > 1) { u /= r2; v /= r2; r2 = 1 / r2; side -= w[k]; } else side += w[k];
            const d = Math.max(1 - r2, 1.e-15);
            X += w[k] * 2 * u / d; Y += w[k] * 2 * v / d; Z += w[k] * (1 + r2) / d;
        } else {
            const d = 1 + r2;
            X += w[k] * 2 * u / d; Y += w[k] * 2 * v / d; Z += w[k] * (r2 - 1) / d;
        }
    }
    let u, v;
    if (hyp) {
        // a sum of points of the upper sheet is in its cone: the time-like part normalised
        const nrm = Math.sqrt(Math.max(1e-300, Z * Z - X * X - Y * Y));
        X /= nrm; Y /= nrm; Z /= nrm;
        u = X / (1 + Z); v = Y / (1 + Z);
        if (side < 0) { const r2 = u * u + v * v; if (r2 > 0) { u /= r2; v /= r2; } }
    } else {
        const nrm = Math.hypot(X, Y, Z) || 1;
        X /= nrm; Y /= nrm; Z /= nrm;
        u = X / (1 - Z); v = Y / (1 - Z);
    }
    out[0] = cx + s * u; out[1] = cy + s * v;
    return out;
}

// ---- shortest -----------------------------------------------------------------------------

/**
 * the gap between two points in the plan's geometry: a number that grows with their distance
 * (the squared distance in the plane; |u - v|^2 / ((1 - |u|^2)(1 - |v|^2)) in the disc of the
 * absolute, a point outside it taken as its inverse; |u - v|^2 / ((1 + |u|^2)(1 + |v|^2)) on
 * the sphere over its equator)
 */
export function geometryGap(plan, px, py, qx, qy) {
    const g = plan.geometry;
    if (g.kind !== 'hyperbolic' && g.kind !== 'spherical') {
        const dx = px - qx, dy = py - qy;
        return dx * dx + dy * dy;
    }
    const hyp = g.kind === 'hyperbolic';
    const s = hyp ? g.r : g.R;
    let ux = (px - g.c[0]) / s, uy = (py - g.c[1]) / s, vx = (qx - g.c[0]) / s, vy = (qy - g.c[1]) / s;
    let u2 = ux * ux + uy * uy, v2 = vx * vx + vy * vy;
    if (hyp) {
        if (u2 > 1) { ux /= u2; uy /= u2; u2 = 1 / u2; }
        if (v2 > 1) { vx /= v2; vy /= v2; v2 = 1 / v2; }
    }
    const dx = ux - vx, dy = uy - vy;
    const den = hyp ? Math.max(1 - u2, 1e-300) * Math.max(1 - v2, 1e-300) : (1 + u2) * (1 + v2);
    return (dx * dx + dy * dy) / den;
}

/**
 * the point (x, y) folded into F by the pairings: passes over the sides, each side the point
 * is beyond crossing it back (rev[j]), until a pass crosses none (at most SMOOTH_FOLD_ITER
 * passes). out = [x, y]; steps (an array, or null) gets the sides crossed, in order. Returns
 * whether the point ended in F
 */
export function smoothFold(plan, x, y, out, steps = null) {
    const { fd, rev, m } = plan;
    let p = iPoint([x, y, 0, 0]);
    if (steps) steps.length = 0;
    let inF = false;
    for (let it = 0; it < SMOOTH_FOLD_ITER && !inF; it++) {
        inF = true;
        for (let j = 0; j < m; j++) {
            if (U4.sigDistanceSP(fd[j], p) > IN_F_EPS) {
                p = rev[j].transform(p);
                if (steps) steps.push(j);
                inF = false;
            }
        }
    }
    out[0] = p.v[0]; out[1] = p.v[1];
    return inF;
}

/**
 * the copy of b nearest a (both points of F, or near it), by a walk over the tiles: from F,
 * to the neighbour across a side (rev[i] F, the copy rev[i] b, g rev[i] b from the tile g F)
 * whose copy of b is nearer a, while one is, at most plan.maxDepth steps. The neighbours'
 * copies are compared with a carried into F's frame (g^-1 a), so the walk needs the copies of
 * b around F alone. out = [x, y]; returns the steps taken
 */
export function nearestCopy(plan, bx, by, ax, ay, out) {
    const { rev, m } = plan;
    const maxSteps = plan.maxDepth ?? SMOOTH_MAX_DEPTH;
    const b = iPoint([bx, by, 0, 0]);
    const cand = [];
    for (let i = 0; i < m; i++) cand.push(rev[i].transform(b).v);
    let a = iPoint([ax, ay, 0, 0]);
    let best = geometryGap(plan, bx, by, ax, ay);
    const word = [];
    while (word.length < maxSteps) {
        let bi = -1, gap = best * (1 - NEARER);
        for (let i = 0; i < m; i++) {
            const c = cand[i];
            if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
            const d = geometryGap(plan, c[0], c[1], a.v[0], a.v[1]);
            if (d < gap) { gap = d; bi = i; }
        }
        if (bi < 0) break;
        word.push(bi);
        best = gap;
        a = rev[bi].inverseTransform(a);
    }
    // c = g b, g = rev[w_0] rev[w_1] ... rev[w_last]
    let c = b;
    for (let s = word.length - 1; s >= 0; s--) c = rev[word[s]].transform(c);
    out[0] = c.v[0]; out[1] = c.v[1];
    return word.length;
}

// the anchor's fold, the images: shortest's scratch
const SHORT_STEPS = [];
const SHORT_P = [0, 0], SHORT_Q = [0, 0], SHORT_M = [0, 0];

/** shortest's mix of the n copies in buf: the result, before the fold, in out */
function shortestMix(plan, buf, n, map, out) {
    let kb = 0;
    for (let k = 1; k < n; k++) if (buf.w[k] > buf.w[kb]) kb = k;
    // the images folded into F; for the heaviest copy's the sides its fold crossed
    for (let k = 0; k < n; k++) {
        map(buf.x[k], buf.y[k], SHORT_P);
        smoothFold(plan, SHORT_P[0], SHORT_P[1], SHORT_Q, k === kb ? SHORT_STEPS : null);
        buf.fx[k] = SHORT_Q[0]; buf.fy[k] = SHORT_Q[1];
    }
    // the anchor: the heaviest copy's image, then the last mean
    let ax = buf.fx[kb], ay = buf.fy[kb];
    for (let pass = 0; pass < SMOOTH_SHORTEST_PASSES; pass++) {
        for (let k = 0; k < n; k++) {
            if (pass === 0 && k === kb) { buf.mx[k] = ax; buf.my[k] = ay; continue; }
            nearestCopy(plan, buf.fx[k], buf.fy[k], ax, ay, SHORT_P);
            buf.mx[k] = SHORT_P[0]; buf.my[k] = SHORT_P[1];
        }
        geometricMean(plan, buf.mx, buf.my, buf.w, n, SHORT_M);
        ax = SHORT_M[0]; ay = SHORT_M[1];
    }
    // back into the anchor's tile: its fold undone, the last side first
    let p = iPoint([SHORT_M[0], SHORT_M[1], 0, 0]);
    for (let s = SHORT_STEPS.length - 1; s >= 0; s--) p = plan.rev[SHORT_STEPS[s]].inverseTransform(p);
    out[0] = p.v[0]; out[1] = p.v[1];
    return out;
}

/**
 * one smoothed step of a point x of F: the map's value before the fold, in out ([x, y]).
 * map(x, y, res) is the map in the group's coordinates (res: [x, y]). random() a number in
 * [0, 1) for the mode random. Returns the number of copies used: 0 when x is not in F (out
 * is then map(x)), 1 inside F's core. For random buf.chosen is the copy taken (its word is
 * the sides the step crossed before the map), else -1.
 */
export function smoothPoint(plan, buf, x, y, map, out, random = Math.random) {
    buf.chosen = -1;
    const n = smoothCopies(plan, x, y, buf);
    if (n <= 1) {
        map(x, y, out);
        if (n === 1) buf.chosen = 0;
        return n;
    }
    const res = buf.out;
    if (plan.mode === SMOOTH_RANDOM) {
        let u = random(), k = 0;
        while (k < n - 1 && u >= buf.w[k]) { u -= buf.w[k]; k++; }
        buf.chosen = k;
        map(buf.x[k], buf.y[k], out);
        return n;
    }
    if (plan.shortest) {
        shortestMix(plan, buf, n, map, out);
        return n;
    }
    for (let k = 0; k < n; k++) {
        map(buf.x[k], buf.y[k], res);
        if (plan.equivariant && buf.len[k] > 0) {
            const b = carryBack(plan, buf, k, res[0], res[1]);
            buf.mx[k] = b[0]; buf.my[k] = b[1];
        } else {
            buf.mx[k] = res[0]; buf.my[k] = res[1];
        }
    }
    geometricMean(plan, buf.mx, buf.my, buf.w, n, out);
    return n;
}

/** the class reached from cls along the word of copy k, by the class table next[class][side] */
export function copyClass(buf, k, next, cls) {
    const D = SMOOTH_MAX_DEPTH;
    for (let s = 0; s < buf.len[k]; s++) cls = next[cls][buf.word[k * D + s]];
    return cls;
}

const CELL_P = [0, 0];

/**
 * one smoothed step of a point of a subgroup's orbifold (the rule 'subgroup domain'): x in F
 * (the group's coordinates) of class cell.cls, at z = T_cls x. cell = { cls, next (the class
 * table next[class][side]), cells (T_c as ITransforms, F -> the c-th tile of the subgroup's
 * domain, T_0 the identity), zx, zy (z as the caller has it: the map takes these numbers
 * whenever no other point mixes, so the step is the plain one number for number) }.
 *
 * The copies of x by G near F with their weights (smoothCopies) are the copies of z by the
 * subgroup at T_{c_k} y_k, c_k the class walked from cls along the copy's word (copyClass).
 * One that is z itself (a side inside the subgroup's domain) maps as z. random draws a copy
 * (buf.chosen; 0 when the copy drawn is z), mean averages the images, equivariant carries
 * an image back by T_cls g_k^-1 T_{c_k}^-1 and averages in the geometry; shortest is the
 * mean (plan.shortest is off for a plan made with cells). The image, before the fold, in out.
 * Returns the copies of x, as smoothPoint: 0 when x is not in F.
 */
export function smoothCellPoint(plan, buf, x, y, cell, map, out, random = Math.random) {
    buf.chosen = -1;
    const n = smoothCopies(plan, x, y, buf);
    const zx = cell.zx, zy = cell.zy;
    if (n <= 1) {
        map(zx, zy, out);
        if (n === 1) buf.chosen = 0;
        return n;
    }
    const { next, cells } = cell;
    const c0 = cell.cls;
    const same = SAME_COPY * Math.max(1, plan.R);
    // the copies in the subgroup's domain: z itself is class -1
    buf.cls[0] = -1;
    for (let k = 1; k < n; k++) {
        const c = copyClass(buf, k, next, c0);
        let px = buf.x[k], py = buf.y[k];
        if (c > 0) {
            const p = cells[c].transform(iPoint([px, py, 0, 0])).v;
            px = p[0]; py = p[1];
        }
        if (Math.abs(px - zx) + Math.abs(py - zy) < same) {
            buf.cls[k] = -1;
        } else {
            buf.cls[k] = c;
            buf.cx[k] = px; buf.cy[k] = py;
        }
    }
    if (plan.mode === SMOOTH_RANDOM) {
        let u = random(), k = 0;
        while (k < n - 1 && u >= buf.w[k]) { u -= buf.w[k]; k++; }
        if (buf.cls[k] < 0) {
            buf.chosen = 0;
            map(zx, zy, out);
        } else {
            buf.chosen = k;
            map(buf.cx[k], buf.cy[k], out);
        }
        return n;
    }
    // the image of z, once
    map(zx, zy, CELL_P);
    const fzx = CELL_P[0], fzy = CELL_P[1];
    const res = buf.out;
    for (let k = 0; k < n; k++) {
        const c = buf.cls[k];
        if (c < 0) { buf.mx[k] = fzx; buf.my[k] = fzy; continue; }
        map(buf.cx[k], buf.cy[k], res);
        if (!plan.equivariant) { buf.mx[k] = res[0]; buf.my[k] = res[1]; continue; }
        // h_k^-1 = T_cls g_k^-1 T_c^-1
        let p = iPoint([res[0], res[1], 0, 0]);
        if (c > 0) p = cells[c].inverseTransform(p);
        let v = (buf.len[k] > 0) ? carryBack(plan, buf, k, p.v[0], p.v[1]) : p.v;
        if (c0 > 0) v = cells[c0].transform(iPoint([v[0], v[1], 0, 0])).v;
        buf.mx[k] = v[0]; buf.my[k] = v[1];
    }
    geometricMean(plan, buf.mx, buf.my, buf.w, n, out);
    return n;
}
