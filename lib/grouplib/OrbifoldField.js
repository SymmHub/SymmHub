import {
    euclideanStructure,
    foldSides,
    standardFoldPoint,
    groupGeometry,
    SPLANE_PLANE,
} from './modules.js';

//
//  OrbifoldField - maps of the plane that are maps of the orbifold of a group by
//  construction (docs/symchaos_orbifold_field_plan.md and
//  docs/symchaos_smooth_families_assessment.md, outside the repository)
//
//  A map with f(g x) = g f(x) for every g in G passes to the orbifold O = plane / G, and a
//  folded orbit of it never jumps at a seam of F. Every such map is x + v(x), v a vector
//  field with v(g x) = A_g v(x) (A_g the linear part of g), and every such field is
//
//      v = grad a + J grad b     (+ a constant, for p1, pg, pm and cm only; not used)
//
//  a invariant, a(g x) = a(x); b invariant up to the sign of g, b(g x) = det(A_g) b(x);
//  J the quarter turn. This file makes a and b of waves for the Euclidean groups (the
//  wallpaper groups, the friezes, the rosettes): a random trigonometric polynomial s summed
//  over the cosets of G / L, L the translations (Reiter and Dumont's Theorem 6):
//
//      a(x) = sum over p in G / L of s_a(p x),     b(x) = sum of det(A_p) s_b(p x)
//
//  The sum is again a sum of waves: s(p x) has the wave vector A_p^T k for each wave vector
//  k of s. For a wallpaper group the k are the dual lattice's, which A_p^T keeps, so the
//  waves of s up to a frequency give as many distinct waves of a (the coefficients merged);
//  a frieze's are the dual of its translation along the axis and random across it, a
//  rosette's random (the sum over its point group makes them symmetric). The field is held
//  as those waves, about the point o of F:
//
//      v(x) = sum over the waves of  Q cos(W.r) + P sin(W.r),   r = x - o reduced mod L
//
//  (the GPU's uniforms the same: orbifoldField.glsl.mjs). grad a and J grad b are each
//  scaled to an RMS of 1 for their derivative (Parseval: the derivative's scale, since
//  2026-12-14; plan 9.1), so that
//
//      v = amp * ((1 - curl) grad a + curl J grad b)
//
//  and amp is the RMS of the derivative of v: the window of chaotic maps nearly the same at
//  every frequency and lattice (the first version scaled the field itself, amp * cell; a
//  document without the key 'scale' keeps that). The map of the orbifold is
//
//      x -> c + L (x - c) + K v(x)
//
//  with a multiplier L that passes to the orbifold, M g M^-1 in G for M = c + L (x - c)
//  and every g in G (then f(g x) = (M g M^-1) f(x)), and K = L; or Field's quilts without
//  the identity, x -> c + v(x) (L = 0, K = 1), c a point fixed by every linear part. The
//  table of multipliers (passing ones found by multiplierTable): odd integers pass on all
//  17 groups, even ones and c + v on the 13 symmorphic ones, Gaussian integers on p4 (and
//  1 + i on p4m), Eisenstein ones on p3 and p6 (1 - w on p6m), the cat map on p1 and p2.
//
//  A frieze's or a rosette's orbifold is not compact: the map squeezes toward the axis or
//  the centre, L = M S with S = diag(1, squeeze) across the axis or squeeze, and K = M, so
//  the points stay within |v| / (1 - squeeze) of it; the probe and the bumps look at a
//  window of F (the band |across| <= |t|, the disk r <= 1).
//
//  The waves reach freq - 1 shells beyond the group's base frequency, the lowest with
//  OF_MIN_WAVES waves in a (baseFrequency). probeOrbifoldMap tells a map that gives a
//  picture (chaotic, its density neither a cycle nor a flat grey); searchChaoticMap finds
//  one, amp bisected toward the window in the multiplier's range.
//
//  orbifoldGroupData also knows the hyperbolic and spherical groups (a circle absolute), for
//  the bump field (BumpField.js): their chart, the folds by their sides, a window of F
//  sampled. A group of no such kind gets the field of the square lattice of side 1 with no
//  symmetry (the plain torus): the map is then no map of that group's orbifold.
//

const MYNAME = 'OrbifoldField';

/** the most waves of a field (the GPU's uniform arrays) */
export const OF_MAX_WAVES = 64;
/**
 * the highest frequency: the field's waves reach freq - 1 shells beyond the group's base
 * frequency (baseFrequency), in units of the shortest wave of the lattice
 */
export const OF_MAX_FREQ = 4;
/** the fewest waves of the gradient part at freq 1 (fewer give mostly cycles: pg, p2, pmg at 3) */
export const OF_MIN_WAVES = 4;
// the frequencies fieldWaves reaches at most
const FREQ_CAP = 10;
/**
 * the field's scale: amp is the RMS of its derivative (the default since 2026-12-14: the same
 * chaotic window at every freq and lattice), or of the field itself in units of the cell (the
 * first version's, which documents without the key keep)
 */
export const OF_SCALE_DERIVATIVE = 'derivative';
export const OF_SCALE_GRADIENT = 'gradient';
/** the squeeze toward a frieze's axis or a rosette's centre when none is given */
export const OF_SQUEEZE = 0.8;

const TWO_PI = 2 * Math.PI;
const SQRT3_2 = Math.sqrt(3) / 2;

/**
 * the multipliers, by name: a complex number (a similarity), an integer matrix in the
 * lattice's coordinates, or the constant (Field's quilts without the identity). search: the
 * ranges a random search draws amp (log-uniform) and curl from, where chaotic maps are found
 * on the 17 wallpaper groups with the derivative's scale (docs/symchaos_orbifold_field_plan.md
 * sections 6 and 9.6): the expansions want smaller fields, those by more than 2 nearly
 * gradient ones (a curl field turns, it does not fold an expansion back)
 */
const ISOMETRIC = { amp: [1.2, 14], curl: [0, 1] };
export const OF_MULTIPLIERS = [
    { name: 'x',        complex: [1, 0],               search: ISOMETRIC },
    { name: 'c + v',    constant: true,                search: { amp: [2, 14], curl: [0, 1] } },
    { name: '-x',       complex: [-1, 0],              search: ISOMETRIC },
    { name: '2x',       complex: [2, 0],               search: { amp: [0.8, 6], curl: [0, 1] } },
    { name: '-2x',      complex: [-2, 0],              search: { amp: [0.8, 6], curl: [0, 1] } },
    { name: '3x',       complex: [3, 0],               search: { amp: [0.45, 2.6], curl: [0, 0.3] } },
    { name: 'ix',       complex: [0, 1],               search: ISOMETRIC },
    { name: '(1+i)x',   complex: [1, 1],               search: { amp: [0.9, 9], curl: [0, 1] } },
    { name: '(2+i)x',   complex: [2, 1],               search: { amp: [0.45, 2.6], curl: [0, 0.3] } },
    { name: 'ωx',       complex: [-0.5, SQRT3_2],      search: ISOMETRIC },
    { name: '(1-ω)x',   complex: [1.5, -SQRT3_2],      search: { amp: [0.8, 9], curl: [0, 1] } },
    { name: '(3+ω)x',   complex: [2.5, SQRT3_2],       search: { amp: [0.45, 2.4], curl: [0, 0.3] } },
    { name: 'stretch',  lattice: [2, 0, 0, 1],         search: { amp: [0.6, 6], curl: [0, 1] } },
    { name: 'cat',      lattice: [2, 1, 1, 1],         search: { amp: [1, 5], curl: [0, 1] } },
];
export const OF_IDENTITY = 'x';

/** the ranges a random search draws amp and curl from for this multiplier (the identity's for an unknown name) */
export function multiplierSearchRange(name) {
    const m = OF_MULTIPLIERS.find(m => m.name === name) || OF_MULTIPLIERS[0];
    return m.search;
}

// ---- small 2x2 and affine helpers (row major: [a, b, c, d] = [[a, b], [c, d]]) -------------

const m2Mul = (P, Q) => [P[0]*Q[0] + P[1]*Q[2], P[0]*Q[1] + P[1]*Q[3], P[2]*Q[0] + P[3]*Q[2], P[2]*Q[1] + P[3]*Q[3]];
const m2Det = (P) => P[0]*P[3] - P[1]*P[2];
const m2Inv = (P) => { const d = m2Det(P); return [P[3]/d, -P[1]/d, -P[2]/d, P[0]/d]; };
const m2Apply = (P, x, y) => [P[0]*x + P[1]*y, P[2]*x + P[3]*y];

/** the isometry z -> rot (anti ? conj z : z) + tau as a linear part (row major) and a translation */
function isoAffine(t) {
    const [c, s] = t.rot;
    const A = t.anti ? [c, s, s, -c] : [c, -s, s, c];
    return { A, t: [t.tau[0], t.tau[1]], det: t.anti ? -1 : 1 };
}

/** a seeded generator of numbers in [0, 1) (mulberry32) */
function seeded(seed) {
    let a = (seed >>> 0) ^ 0x9e3779b9;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
export { seeded as ofSeeded };

/**
 * a side's Möbius map {m: [a, b, c, d] complex pairs, anti} applied to (x, y):
 * (a w + b) / (c w + d), w = anti ? conj z : z
 */
export function sideMapApply(map, x, y, out) {
    const [a, b, c, d] = map.m;
    if (map.anti) y = -y;
    const nx = a[0]*x - a[1]*y + b[0], ny = a[0]*y + a[1]*x + b[1];
    const dx = c[0]*x - c[1]*y + d[0], dy = c[0]*y + c[1]*x + d[1];
    const q = dx*dx + dy*dy;
    out[0] = (nx*dx + ny*dy) / q; out[1] = (ny*dx - nx*dy) / q;
    return out;
}

/** the inverse of a side's Möbius map: f(z) = M(w) w = conj z when anti, f^-1(z) = conj(M^-1(z)) */
export function sideMapInverse(map) {
    const [a, b, c, d] = map.m;
    const neg = (p) => [-p[0], -p[1]];
    const m = [d, neg(b), neg(c), a];
    return map.anti ? { m: m.map(p => [p[0], -p[1]]), anti: true } : { m, anti: false };
}

// ---- the group's data ------------------------------------------------------------------------

/**
 * what a field and its multipliers need of a group:
 *
 *   kind      'wallpaper', 'frieze', 'rosette' (Euclidean: waves or bumps), 'hyperbolic',
 *             'spherical' (bumps only), 'none' (the square torus, no symmetry)
 *   orbifold  a map of the orbifold can be made (every kind but 'none')
 *   euclidean, curved, rank (2, 1, 0 for the Euclidean kinds)
 *   reps      the coset representatives of G / L as affine maps {A, t, det} (Euclidean)
 *   gens      the side maps, as affine maps (Euclidean)
 *   sides     the sides of F for the fold (standardFoldPoint), with their Möbius maps
 *   B, Bi     the lattice basis [t1 t2] as columns, and its inverse (a frieze: t and J t, a
 *             rosette: cell times the frame's [e, J e])
 *   periodic  the axes of B the waves are reduced along ([1, 1], [1, 0], [0, 0])
 *   origin    the point o of F the waves are about
 *   cell      the length of the waves: the side of a cell of L, a frieze's |t|, 1 (a rosette
 *             has no length of its own: its coordinates' unit)
 *   areaF     the area of F (of its window for a frieze or a rosette; in the metric)
 *   window    null (all of F), {band: true, p, n, h} (|(x - p).n| <= h) or {band: false, p, h}
 *   axis      a frieze's axis {p, u, n}; centre: a rosette's centre
 *   wavesOK   the waves can be made (a rosette of order at most OF_MAX_WAVES)
 *   chartC, chartS   u = (x - chartC) / chartS, the chart of the disk or the sphere (curved)
 *   geometry  0 the plane, 1 the hyperbolic disk, 2 the sphere (in the chart u)
 *   frame     {o, e}: a point and a unit vector of the group's own (a frieze's axis, a
 *             rosette's centre and the direction of a side, the lattice's t1, the chart's
 *             centre): the window's samples are laid out along it, a rosette's waves too
 */
export function orbifoldGroupData(group) {
    if (group) {
        const S = euclideanStructure(group, { anyRank: true });
        if (S) return euclideanData(S);
        const C = curvedData(group);
        if (C) return C;
    }
    return torusData();
}

function torusData() {
    const id = { A: [1, 0, 0, 1], t: [0, 0], det: 1 };
    return {
        kind: 'none', orbifold: false, euclidean: false, curved: false, rank: 2,
        reps: [id], gens: [], sides: null, sideMaps: null,
        B: [1, 0, 0, 1], Bi: [1, 0, 0, 1], periodic: [1, 1], origin: [0, 0], cell: 1, areaF: 1, order: 1,
        window: null, wavesOK: true, chartC: [0, 0], chartS: 1, geometry: 0, frame: { o: [0, 0], e: [1, 0] },
    };
}

// the unit direction along the first side of F that is a line (a rosette's sides are lines through its centre)
function sideDirection(sides) {
    for (const sd of sides || []) {
        const v = sd.splane && sd.splane.v;
        if (!v || sd.splane.type !== SPLANE_PLANE) continue;
        const l = Math.hypot(v[0], v[1]);
        if (l > 0) return [v[1] / l, -v[0] / l];
    }
    return [1, 0];
}

function euclideanData(S) {
    const reps = S.reps.map(isoAffine);
    const order = reps.length;
    const base = {
        orbifold: true, euclidean: true, curved: false, rank: S.rank,
        reps, gens: S.isos.map(isoAffine), sides: S.sides, sideMaps: S.sides.map(s => s.map),
        origin: [S.origin[0], S.origin[1]], order, chartC: [0, 0], chartS: 1, geometry: 0,
    };
    if (S.rank === 2) {
        const B = [S.t1[0], S.t2[0], S.t1[1], S.t2[1]];
        const area = Math.abs(m2Det(B));
        const l1 = Math.hypot(S.t1[0], S.t1[1]);
        return { ...base, kind: 'wallpaper', B, Bi: m2Inv(B), periodic: [1, 1], cell: Math.sqrt(area), areaF: area / order, window: null, wavesOK: true,
            frame: { o: base.origin, e: [S.t1[0] / l1, S.t1[1] / l1] } };
    }
    if (S.rank === 1) {
        const t = S.t1, len = Math.hypot(t[0], t[1]);
        const u = [t[0] / len, t[1] / len], n = [-u[1], u[0]];
        const B = [t[0], -t[1], t[1], t[0]];
        const p = friezeAxisPoint(reps, u, n, base.origin);
        return {
            ...base, kind: 'frieze', B, Bi: m2Inv(B), periodic: [1, 0], cell: len, areaF: 2 * len * len / order,
            window: { band: true, p, n, h: len }, axis: { p, u, n }, wavesOK: true, frame: { o: p, e: u },
        };
    }
    const c = rosetteCentre(reps, base.origin);
    const l = 1;
    const e = sideDirection(S.sides);
    const B = [l * e[0], -l * e[1], l * e[1], l * e[0]];
    return {
        ...base, kind: 'rosette', B, Bi: m2Inv(B), periodic: [0, 0], cell: l,
        areaF: Math.PI * l * l / order, window: { band: false, p: c, h: l }, centre: c, wavesOK: order <= OF_MAX_WAVES,
        frame: { o: c, e },
    };
}

/**
 * a point of a frieze's axis, the line every element keeps: the centre of a half turn, the
 * axis of a reflection or glide along t, else (translations and reflections across the axis
 * only, every parallel line kept) the line through o
 */
function friezeAxisPoint(reps, u, n, o) {
    for (const p of reps) {
        if (p.det > 0 && p.A[0] < -0.5) return [p.t[0] / 2, p.t[1] / 2];
        if (p.det < 0) {
            const Au = m2Apply(p.A, u[0], u[1]);
            if (Math.hypot(Au[0] - u[0], Au[1] - u[1]) < 1e-9) {
                const tn = p.t[0] * n[0] + p.t[1] * n[1];
                return [n[0] * tn / 2, n[1] * tn / 2];
            }
        }
    }
    return [o[0], o[1]];
}

/** a rosette's centre: the fixed point of a rotation, else of two reflections */
function rosetteCentre(reps, o) {
    for (const p of reps) {
        if (p.det < 0) continue;
        const a11 = 1 - p.A[0], a12 = -p.A[1], a21 = -p.A[2], a22 = 1 - p.A[3], d = a11*a22 - a12*a21;
        if (Math.abs(d) < 1e-9) continue;
        return [(a22*p.t[0] - a12*p.t[1]) / d, (-a21*p.t[0] + a11*p.t[1]) / d];
    }
    return [o[0], o[1]];
}

/** a hyperbolic or spherical group: its absolute, chart and sides (no Euclidean structure) */
function curvedData(group) {
    const g = groupGeometry(group);
    if (g.kind !== 'hyperbolic' && g.kind !== 'spherical') return null;
    const sides = foldSides(group);
    if (!sides || !sides.length) return null;
    const hyp = g.kind === 'hyperbolic';
    const D = {
        kind: g.kind, orbifold: true, euclidean: false, curved: true, rank: -1,
        reps: null, gens: [], sides, sideMaps: sides.map(s => s.map),
        B: [1, 0, 0, 1], Bi: [1, 0, 0, 1], periodic: [0, 0], order: 1,
        chartC: [g.c[0], g.c[1]], chartS: hyp ? g.r : g.R, geometry: hyp ? 1 : 2,
        window: null, wavesOK: false, frame: { o: [g.c[0], g.c[1]], e: [1, 0] },
    };
    // F in the chart (the disk's inside: a point folded from inside stays inside), its area in the metric
    const W = ofWindowSamples(D);
    if (!W || W.pts.length < 8) return null;
    let sx = 0, sy = 0;
    for (const p of W.pts) { sx += p[0]; sy += p[1]; }
    D.origin = [sx / W.pts.length, sy / W.pts.length];
    const fo = ofFoldInto(D, D.origin[0], D.origin[1]);
    if (fo.ok) D.origin = [fo.x, fo.y];
    D.cell = Math.sqrt(W.areaChart);
    D.areaF = W.areaMetric;
    return D;
}

/** the point is in the window of F the probe and the bumps look at (all of F for a compact one) */
export function ofInWindow(D, x, y) {
    const w = D.window;
    if (!w) return true;
    if (w.band) return Math.abs((x - w.p[0]) * w.n[0] + (y - w.p[1]) * w.n[1]) <= w.h;
    return Math.hypot(x - w.p[0], y - w.p[1]) <= w.h;
}

// the distance of a point from the axis or the centre, in units of the window
function windowReach(D, x, y) {
    const w = D.window;
    if (!w) return 0;
    if (w.band) return Math.abs((x - w.p[0]) * w.n[0] + (y - w.p[1]) * w.n[1]) / w.h;
    return Math.hypot(x - w.p[0], y - w.p[1]) / w.h;
}

/** the square of the metric's factor at (x, y) in the group's coordinates (1 in the plane) */
export function ofMetricFactor2(D, x, y) {
    if (!D.curved) return 1;
    const s = D.chartS, ux = (x - D.chartC[0]) / s, uy = (y - D.chartC[1]) / s, r2 = ux*ux + uy*uy;
    const l = 2 / (s * (D.geometry === 1 ? Math.max(1 - r2, 1e-12) : 1 + r2));
    return l * l;
}

const WINDOW_SAMPLES = new WeakMap();
const WINDOW_GRID = 48;
/**
 * points of F's window on a grid (chart-uniform) laid out in D.frame, for the bumps' centres
 * and the probe's starts: { pts: [[x, y, w]] (w the metric's factor squared), h (the grid's
 * step), areaChart, areaMetric, raw }; raw: random points of F's window (and a rosette's
 * centre, where its thin wedge holds no sample), for how far F is from the samples. Cached for D
 */
export function ofWindowSamples(D) {
    let W = WINDOW_SAMPLES.get(D);
    if (W !== undefined) return W;
    W = null;
    if (D.sides) {
        const rnd = seeded(12345);
        // the frame: x = o + a e + b J e
        const fo = D.frame ? D.frame.o : [0, 0], fe = D.frame ? D.frame.e : [1, 0];
        const fromFrame = (a, b) => [fo[0] + a * fe[0] - b * fe[1], fo[1] + a * fe[1] + b * fe[0]];
        const toFrame = (x, y) => [(x - fo[0]) * fe[0] + (y - fo[1]) * fe[1], -(x - fo[0]) * fe[1] + (y - fo[1]) * fe[0]];
        // points of F: random points of the window's region (a disk's or the sphere's chart), folded
        const raw = [];
        const o = D.origin || [0, 0];
        for (let k = 0; k < 600; k++) {
            let x, y;
            if (D.curved) {
                let ux, uy;
                if (D.geometry === 1) {
                    const r = 0.97 * Math.sqrt(rnd()), th = TWO_PI * rnd();
                    ux = r * Math.cos(th); uy = r * Math.sin(th);
                } else {
                    // uniform on the sphere, stereographically
                    const z = 2 * rnd() - 1, th = TWO_PI * rnd(), q = Math.sqrt(1 - z*z);
                    if (z > 0.999) continue;
                    ux = q * Math.cos(th) / (1 - z); uy = q * Math.sin(th) / (1 - z);
                }
                x = D.chartC[0] + D.chartS * ux; y = D.chartC[1] + D.chartS * uy;
            } else if (D.rank === 1) {
                const { p, u, n } = D.axis, s = D.cell * (2 * rnd() - 1), a = D.window.h * (2 * rnd() - 1);
                x = p[0] + s * u[0] + a * n[0]; y = p[1] + s * u[1] + a * n[1];
            } else if (D.rank === 0) {
                const r = D.window.h * Math.sqrt(rnd()), th = TWO_PI * rnd();
                [x, y] = fromFrame(r * Math.cos(th), r * Math.sin(th));
            } else {
                [x, y] = fromFrame(1.5 * D.cell * (2 * rnd() - 1), 1.5 * D.cell * (2 * rnd() - 1));
            }
            const f = ofFoldInto(D, x, y);
            if (f.ok && ofInWindow(D, f.x, f.y)) raw.push(toFrame(f.x, f.y));
        }
        if (raw.length >= 8) {
            // the grid in the frame's coordinates (a, b)
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const p of raw) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
            const pad = 0.02 * Math.max(x1 - x0, y1 - y0);
            x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
            const h = Math.max(x1 - x0, y1 - y0) / WINDOW_GRID;
            const pts = [];
            let wsum = 0;
            for (let i = 0; i < WINDOW_GRID; i++) for (let j = 0; j < WINDOW_GRID; j++) {
                const a = x0 + (i + 0.5) * h, b = y0 + (j + 0.5) * h;
                if (a > x1 || b > y1) continue;
                const [x, y] = fromFrame(a, b);
                if (D.geometry === 1) {
                    const ux = (x - D.chartC[0]) / D.chartS, uy = (y - D.chartC[1]) / D.chartS;
                    if (ux*ux + uy*uy >= 1) continue;
                }
                if (!ofInWindow(D, x, y)) continue;
                const r = standardFoldPoint(D.sides, [x, y], 1);
                if (!r.inDomain || r.steps !== 0) continue;
                const w = ofMetricFactor2(D, x, y);
                pts.push([x, y, w]);
                wsum += w;
            }
            if (pts.length >= 8) {
                const rawXY = raw.map(([a, b]) => fromFrame(a, b));
                if (D.rank === 0 && D.centre) rawXY.push([D.centre[0], D.centre[1]]);
                W = { pts, h, areaChart: pts.length * h * h, areaMetric: wsum * h * h, raw: rawXY };
            }
        }
    }
    WINDOW_SAMPLES.set(D, W);
    return W;
}

/** the vector (x, y) is in the translations L (a frieze's: Z t, a rosette's: 0) */
function inLattice(D, x, y, tol = 1e-6) {
    if (D.rank === 0) return Math.hypot(x, y) < tol * Math.max(1, D.cell);
    const q = m2Apply(D.Bi, x, y);
    if (Math.abs(q[0] - Math.round(q[0])) >= tol) return false;
    return D.rank === 1 ? Math.abs(q[1]) < tol : Math.abs(q[1] - Math.round(q[1])) < tol;
}

/** the affine (A, t) is an element of G: its linear part is a rep's, and t - t_p is in L */
function isElement(D, A, t, tol = 1e-6) {
    const scale = Math.max(1, Math.abs(A[0]) + Math.abs(A[1]) + Math.abs(A[2]) + Math.abs(A[3]));
    for (const p of D.reps) {
        let dA = 0;
        for (let k = 0; k < 4; k++) dA = Math.max(dA, Math.abs(A[k] - p.A[k]));
        if (dA > tol * scale) continue;
        if (inLattice(D, t[0] - p.t[0], t[1] - p.t[1], tol)) return true;
    }
    return false;
}

/** x -> c + L (x - c) passes to the orbifold: M g M^-1 is in G for every side map g */
function passesAt(D, L, Li, c) {
    // M = (L, m), m = c - L c; M g M^-1 = (L A Li, L t + m - L A Li m)
    const m = [c[0] - (L[0]*c[0] + L[1]*c[1]), c[1] - (L[2]*c[0] + L[3]*c[1])];
    for (const g of D.gens) {
        const H = m2Mul(L, m2Mul(g.A, Li));
        const Lt = m2Apply(L, g.t[0], g.t[1]);
        const Hm = m2Apply(H, m[0], m[1]);
        if (!isElement(D, H, [Lt[0] + m[0] - Hm[0], Lt[1] + m[1] - Hm[1]])) return false;
    }
    return true;
}

/** x -> c + v(x) is a map of the orbifold: every linear part fixes c in G, c - p(c) in L */
function constantAt(D, c) {
    for (const p of D.reps) {
        const pc = m2Apply(p.A, c[0], c[1]);
        if (!inLattice(D, c[0] - pc[0] - p.t[0], c[1] - pc[1] - p.t[1])) return false;
    }
    return true;
}

/**
 * the points a multiplier is tried about: a wallpaper group's point of high symmetry (the
 * centre of a rotation of the highest order, else a point of a mirror or glide axis, else o)
 * moved by twelfths of the lattice vectors, nearest o first; a frieze's points of its axis
 * (by 24ths of t); a rosette's centre
 */
function centreCandidates(D) {
    if (D.rank === 0) return [D.centre];
    if (D.rank === 1) {
        const out = [], { p } = D.axis, t = [D.B[0], D.B[2]];
        for (let i = 0; i < 24; i++) out.push([p[0] + t[0] * i / 24, p[1] + t[1] * i / 24]);
        return out;
    }
    let base = D.origin, best = 0;
    for (const p of D.reps) {
        if (p.det > 0) {
            // a rotation: its centre, (1 - A) c = t
            const a11 = 1 - p.A[0], a12 = -p.A[1], a21 = -p.A[2], a22 = 1 - p.A[3], d = a11*a22 - a12*a21;
            if (Math.abs(d) < 1e-9) continue;
            const order = Math.round(TWO_PI / Math.abs(Math.atan2(p.A[2], p.A[0])));
            if (order > best) {
                best = order;
                base = [(a22*p.t[0] - a12*p.t[1]) / d, (-a21*p.t[0] + a11*p.t[1]) / d];
            }
        } else if (best === 0) {
            // a reflection or glide: the point of its axis halfway along t's normal part
            const theta = Math.atan2(p.A[2], p.A[0]), u = [Math.cos(theta / 2), Math.sin(theta / 2)];
            const g = p.t[0]*u[0] + p.t[1]*u[1];
            base = [(p.t[0] - g*u[0]) / 2, (p.t[1] - g*u[1]) / 2];
            best = 1;
        }
    }
    const N = 12, out = [];
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        // nearest o: the shift of base about o's cell
        const x0 = base[0] + (D.B[0]*i + D.B[1]*j) / N, y0 = base[1] + (D.B[2]*i + D.B[3]*j) / N;
        const q = m2Apply(D.Bi, x0 - D.origin[0], y0 - D.origin[1]);
        const qi = Math.round(q[0]), qj = Math.round(q[1]);
        out.push([x0 - (D.B[0]*qi + D.B[1]*qj), y0 - (D.B[2]*qi + D.B[3]*qj)]);
    }
    out.sort((p, q) => Math.hypot(p[0] - D.origin[0], p[1] - D.origin[1]) - Math.hypot(q[0] - D.origin[0], q[1] - D.origin[1]));
    return out;
}

/** a multiplier's linear part in the group's coordinates, or null for the constant */
function multiplierLinear(D, mult) {
    if (mult.complex) { const [a, b] = mult.complex; return [a, -b, b, a]; }
    if (mult.lattice) return m2Mul(D.B, m2Mul(mult.lattice, D.Bi));
    return null;
}

// the linear part's own Lyapunov exponent: the log of its spectral radius (0 for c + v)
function linearExponent(L) {
    const tr = L[0] + L[3], det = m2Det(L), disc = 0.25 * tr * tr - det;
    const rho = disc >= 0 ? Math.max(Math.abs(0.5 * tr + Math.sqrt(disc)), Math.abs(0.5 * tr - Math.sqrt(disc))) : Math.sqrt(det);
    return Math.log(Math.max(1, rho));
}

/**
 * the multipliers that pass to the orbifold of D: name -> { L, K, c, lyap0, across } (row-
 * major 2x2 L and K, centre c, for x -> c + L (x - c) + K v(x); lyap0 the exponent of the
 * linear part alone, where a weak field leaves the map; across the factor of L across a
 * frieze's axis or out of a rosette's centre, which the squeeze must beat). The identity
 * always passes; a rosette keeps the isometries (an expansion leaves any window); a
 * hyperbolic or spherical group and the torus the identity only
 */
export function multiplierTable(D) {
    const table = new Map([[OF_IDENTITY, { L: [1, 0, 0, 1], K: [1, 0, 0, 1], c: D.rank === 0 ? D.centre : (D.rank === 1 ? D.axis.p : [0, 0]), lyap0: 0, across: 1 }]]);
    if (!D.euclidean) return table;
    const cands = centreCandidates(D);
    for (const mult of OF_MULTIPLIERS) {
        if (mult.name === OF_IDENTITY) continue;
        if (mult.constant) {
            const c = cands.find(c => constantAt(D, c));
            if (c) table.set(mult.name, { L: [0, 0, 0, 0], K: [1, 0, 0, 1], c, lyap0: 0, across: 0 });
            continue;
        }
        if (D.rank === 0 && !(mult.complex && Math.abs(Math.hypot(...mult.complex) - 1) < 1e-9)) continue;
        const L = multiplierLinear(D, mult);
        if (!(Math.abs(m2Det(L)) > 1e-9)) continue;
        const Li = m2Inv(L);
        const c = cands.find(c => passesAt(D, L, Li, c));
        if (!c) continue;
        const across = D.rank === 1 ? Math.hypot(...m2Apply(L, D.axis.n[0], D.axis.n[1])) : Math.sqrt(Math.abs(m2Det(L)));
        table.set(mult.name, { L, K: L, c, lyap0: linearExponent(L), across });
    }
    return table;
}

/** the squeeze S about c: across a frieze's axis, toward a rosette's centre; null for a compact orbifold */
function squeezeMatrix(D, rho) {
    if (D.rank === 1) {
        const [nx, ny] = D.axis.n, e = rho - 1;
        return [1 + e*nx*nx, e*nx*ny, e*nx*ny, 1 + e*ny*ny];
    }
    if (D.rank === 0) return [rho, 0, 0, rho];
    return null;
}

// ---- the field ---------------------------------------------------------------------------

/** the dual lattice's vectors (no 2 pi) of the half plane, |k| <= freq |k_min|, as integers (i, j) and the vector */
function dualModes(D, freq) {
    // the dual basis: the rows of B^-1, d1 . t1 = 1
    const d1 = [D.Bi[0], D.Bi[1]], d2 = [D.Bi[2], D.Bi[3]];
    const len = (i, j) => Math.hypot(i*d1[0] + j*d2[0], i*d1[1] + j*d2[1]);
    let kmin = Infinity;
    for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (i || j) kmin = Math.min(kmin, len(i, j));
    const kmax = freq * kmin * (1 + 1e-9);
    const t1 = Math.hypot(D.B[0], D.B[2]), t2 = Math.hypot(D.B[1], D.B[3]);
    const ni = Math.ceil(kmax * t1) + 1, nj = Math.ceil(kmax * t2) + 1;
    const modes = [];
    for (let i = 0; i <= ni; i++) for (let j = -nj; j <= nj; j++) {
        if (i === 0 && j <= 0) continue;
        const l = len(i, j);
        if (l > kmax) continue;
        modes.push({ i, j, k: [i*d1[0] + j*d2[0], i*d1[1] + j*d2[1]], rel: l / kmin });
    }
    modes.sort((a, b) => a.rel - b.rel);
    return modes;
}

/**
 * a frieze's or a rosette's waves of s, from the seed: a frieze's (i / |t|) along the axis for
 * i = 0 to freq, two random parts across each, |k| at least half a wave; a rosette's of
 * random direction and length 1 to freq + 1 (in units of 1 / cell), as many as fit
 * OF_MAX_WAVES once summed over the point group
 */
function freeModes(D, seed, freq) {
    const rnd = seeded((Math.imul(seed, 2654435761) ^ 0x51ed27) >>> 0);
    const l = D.cell, modes = [];
    if (D.rank === 1) {
        const { u, n } = D.axis;
        for (let i = 0; i <= freq; i++) for (let j = 0; j < 2; j++) {
            const kn = (2 * rnd() - 1) * (freq + 0.5);
            const rel = Math.hypot(i, kn);
            if (rel < 0.5) continue;
            modes.push({ k: [(i*u[0] + kn*n[0]) / l, (i*u[1] + kn*n[1]) / l], rel });
        }
    } else {
        const nb = Math.max(1, Math.min(2 + 2 * freq, Math.floor(OF_MAX_WAVES / D.order)));
        for (let j = 0; j < nb; j++) {
            const th = TWO_PI * rnd(), m = 1 + freq * rnd();
            modes.push({ k: [m * Math.cos(th) / l, m * Math.sin(th) / l], rel: m });
        }
    }
    return modes;
}

/** random coefficients (c, d) for each mode, of size 1/|k| (|k| in units of the shortest) */
function modeCoefficients(modes, seed) {
    const rnd = seeded(seed);
    return modes.map(m => [(2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel]);
}

/**
 * the waves of the field's a and b: the modes of s up to freq, coefficients from the seed
 * (morph in [0, 1] turns them toward those of seed + 1), summed over G / L and merged:
 * [{key, k, ca, sa, cb, sb}] with a(o + r) = sum ca cos(2 pi k.r) + sa sin(2 pi k.r), b likewise
 */
export function fieldWaves(D, { seed = 1, freq = 2, morph = 0 } = {}) {
    const f = Math.max(1, Math.min(FREQ_CAP, freq));
    const lattice = D.rank === 2;
    const modes = lattice ? dualModes(D, f) : freeModes(D, seed, f);
    const C0 = modeCoefficients(modes, seed);
    const C1 = modeCoefficients(modes, seed + 1);
    const ca = Math.cos(0.5 * Math.PI * morph), sa = Math.sin(0.5 * Math.PI * morph);
    const waves = new Map();
    const o = D.origin;
    // a key of the wave vector of the half plane: the lattice's integers, else the vector rounded
    const keyScale = 1e6 * D.cell, eps = 1e-9 / D.cell;
    for (let n = 0; n < modes.length; n++) {
        const md = modes[n];
        const coef = C0[n].map((v, q) => ca * v + sa * C1[n][q]);
        for (const p of D.reps) {
            // s(p x) at x = o + r: the wave A^T k, the phase k.(p(o) - o)
            const w = [p.A[0]*md.k[0] + p.A[2]*md.k[1], p.A[1]*md.k[0] + p.A[3]*md.k[1]];
            const po = m2Apply(p.A, o[0], o[1]);
            const ph = TWO_PI * (md.k[0]*(po[0] + p.t[0] - o[0]) + md.k[1]*(po[1] + p.t[1] - o[1]));
            const cph = Math.cos(ph), sph = Math.sin(ph);
            // c cos(th + ph) + d sin(th + ph) = (c cos ph + d sin ph) cos th + (d cos ph - c sin ph) sin th
            let a0 = coef[0]*cph + coef[1]*sph, a1 = coef[1]*cph - coef[0]*sph;
            let b0 = p.det * (coef[2]*cph + coef[3]*sph), b1 = p.det * (coef[3]*cph - coef[2]*sph);
            // the half plane: -w flips the sine
            let key, k = w;
            if (lattice) {
                let i = Math.round(w[0]*D.B[0] + w[1]*D.B[2]), j = Math.round(w[0]*D.B[1] + w[1]*D.B[3]);
                if (i < 0 || (i === 0 && j < 0)) { i = -i; j = -j; k = [-w[0], -w[1]]; a1 = -a1; b1 = -b1; }
                key = i + ',' + j;
            } else {
                if (w[0] < -eps || (Math.abs(w[0]) <= eps && w[1] < 0)) { k = [-w[0], -w[1]]; a1 = -a1; b1 = -b1; }
                key = Math.round(k[0] * keyScale) + ',' + Math.round(k[1] * keyScale);
            }
            const e = waves.get(key);
            if (e) { e.ca += a0; e.sa += a1; e.cb += b0; e.sb += b1; }
            else waves.set(key, { key, k, ca: a0, sa: a1, cb: b0, sb: b1 });
        }
    }
    // the coefficients the sum cancelled are rounding: 0 (b vanishes on every mirror, and
    // p4m and p6m have none at the lowest frequencies), and the waves left with none dropped
    const all = [...waves.values()];
    const big = all.reduce((m, e) => Math.max(m, Math.abs(e.ca), Math.abs(e.sa), Math.abs(e.cb), Math.abs(e.sb)), 0);
    const tol = 1e-9 * big;
    for (const e of all) for (const q of ['ca', 'sa', 'cb', 'sb']) if (Math.abs(e[q]) < tol) e[q] = 0;
    return all.filter(e => e.ca || e.sa || e.cb || e.sb);
}

/** the waves of a up to freq, and of b up to the lowest frequency from freq where b has any */
const BASE_FREQ = new WeakMap();
/**
 * the group's base frequency: the lowest whose gradient part has OF_MIN_WAVES waves (the
 * waves a group's symmetry keeps do not depend on the seed); 1 for a frieze or a rosette,
 * whose waves are not the lattice's
 */
export function baseFrequency(D) {
    let f = BASE_FREQ.get(D);
    if (f) return f;
    if (D.rank !== 2) f = 1;
    else for (f = 1; f < FREQ_CAP; f++) if (fieldWaves(D, { seed: 1, freq: f }).filter(e => e.ca || e.sa).length >= OF_MIN_WAVES) break;
    BASE_FREQ.set(D, f);
    return f;
}

function abWaves(D, { seed, freq, morph }) {
    const wa = fieldWaves(D, { seed, freq, morph });
    let wb = wa;
    for (let f = freq + 1; f <= Math.min(FREQ_CAP, freq + 3) && !wb.some(e => e.cb || e.sb); f++) wb = fieldWaves(D, { seed, freq: f, morph });
    if (wb === wa) return wa;
    const merged = new Map();
    for (const e of wa) if (e.ca || e.sa) merged.set(e.key, { ...e, cb: 0, sb: 0 });
    for (const e of wb) {
        if (!(e.cb || e.sb)) continue;
        const m = merged.get(e.key);
        if (m) { m.cb = e.cb; m.sb = e.sb; } else merged.set(e.key, { ...e, ca: 0, sa: 0 });
    }
    return [...merged.values()];
}

/**
 * the multiplier of the map: the table's (a name that does not pass: the identity,
 * substituted), the squeeze toward a frieze's axis or a rosette's centre in L (not for c + v)
 */
export function orbifoldMultiplier(D, table, multiplier, squeeze = OF_SQUEEZE) {
    const m = table.get(multiplier) || table.get(OF_IDENTITY);
    const S = m.across > 0 ? squeezeMatrix(D, Math.max(0, Math.min(1, squeeze))) : null;
    return {
        L: S ? m2Mul(m.L, S) : m.L, K: m.K, c: m.c, lyap0: m.lyap0, across: m.across,
        multiplier: table.has(multiplier) ? multiplier : OF_IDENTITY,
        substituted: !table.has(multiplier),
    };
}

/**
 * the field and map of the orbifold, ready to evaluate (orbifoldFieldMap) and to send to
 * the GPU (orbifoldFieldUniforms):
 *   W, Q, P    per wave, 2 numbers each: v(o + r) = sum Q cos(W.r) + P sin(W.r)
 *   n          the waves (0 where the group has none: a rosette of order past OF_MAX_WAVES)
 *   L, K, c    the multiplier (passing for the group, else the identity: substituted)
 */
export function makeOrbifoldField(D, { seed = 1, freq = 1, morph = 0, amp = 0.05, curl = 0.5, multiplier = OF_IDENTITY, table = null, scale = OF_SCALE_DERIVATIVE, squeeze = OF_SQUEEZE } = {}) {
    let waves = [];
    if (D.wavesOK) {
        const f = baseFrequency(D) + Math.max(1, Math.min(OF_MAX_FREQ, Math.round(freq))) - 1;
        waves = abWaves(D, { seed, freq: f, morph });
        if (waves.length > OF_MAX_WAVES) waves = waves.sort((a, b) => Math.hypot(...a.k) - Math.hypot(...b.k)).slice(0, OF_MAX_WAVES);
    }
    // over a cell (Parseval), the mean of |grad a|^2: sum over the waves of (2 pi |k|)^2 (ca^2 + sa^2) / 2;
    // of |Hess a|^2 (the derivative of grad a): (2 pi |k|)^4 (ca^2 + sa^2) / 2
    const derivative = scale !== OF_SCALE_GRADIENT;
    let ra = 0, rb = 0;
    for (const e of waves) {
        const k2 = TWO_PI*TWO_PI * (e.k[0]*e.k[0] + e.k[1]*e.k[1]), w = derivative ? k2 * k2 : k2;
        ra += 0.5 * w * (e.ca*e.ca + e.sa*e.sa);
        rb += 0.5 * w * (e.cb*e.cb + e.sb*e.sb);
    }
    // the derivative's scale has no length; the gradient's is that of a cell
    const len = derivative ? 1 : D.cell;
    const ka = ra > 1e-30 ? amp * len * (1 - curl) / Math.sqrt(ra) : 0;
    const kb = rb > 1e-30 ? amp * len * curl / Math.sqrt(rb) : 0;
    const n = waves.length;
    const W = new Float64Array(2 * n), Q = new Float64Array(2 * n), P = new Float64Array(2 * n);
    waves.forEach((e, q) => {
        const Wx = TWO_PI * e.k[0], Wy = TWO_PI * e.k[1];
        // grad (c cos th + s sin th) = W (s cos th - c sin th); J W = (-Wy, Wx)
        W[2*q] = Wx; W[2*q + 1] = Wy;
        Q[2*q]     = ka * e.sa * Wx - kb * e.sb * Wy;
        Q[2*q + 1] = ka * e.sa * Wy + kb * e.sb * Wx;
        P[2*q]     = -(ka * e.ca * Wx - kb * e.cb * Wy);
        P[2*q + 1] = -(ka * e.ca * Wy + kb * e.cb * Wx);
    });
    const M = orbifoldMultiplier(D, table || multiplierTable(D), multiplier, squeeze);
    return { D, n, W, Q, P, L: M.L, K: M.K, c: M.c, multiplier: M.multiplier, substituted: M.substituted };
}

/** v(x, y) into out: the field at a point of the plane (reduced mod L about o) */
export function orbifoldFieldAt(F, x, y, out) {
    const D = F.D;
    let rx = x - D.origin[0], ry = y - D.origin[1];
    let qx = D.Bi[0]*rx + D.Bi[1]*ry, qy = D.Bi[2]*rx + D.Bi[3]*ry;
    if (D.periodic[0]) qx -= Math.floor(qx);
    if (D.periodic[1]) qy -= Math.floor(qy);
    rx = D.B[0]*qx + D.B[1]*qy; ry = D.B[2]*qx + D.B[3]*qy;
    let vx = 0, vy = 0;
    const { W, Q, P, n } = F;
    for (let q = 0; q < n; q++) {
        const th = W[2*q]*rx + W[2*q + 1]*ry, c = Math.cos(th), s = Math.sin(th);
        vx += Q[2*q]*c + P[2*q]*s;
        vy += Q[2*q + 1]*c + P[2*q + 1]*s;
    }
    out[0] = vx; out[1] = vy;
    return out;
}

/** the map of the orbifold, x -> c + L (x - c) + K v(x), into out */
export function orbifoldFieldMap(F, x, y, out) {
    orbifoldFieldAt(F, x, y, out);
    const { L, K, c } = F;
    const vx = out[0], vy = out[1], dx = x - c[0], dy = y - c[1];
    out[0] = c[0] + L[0]*dx + L[1]*dy + K[0]*vx + K[1]*vy;
    out[1] = c[1] + L[2]*dx + L[3]*dy + K[2]*vx + K[3]*vy;
    return out;
}

/**
 * the uniforms of the GPU's chunk (lib/shaders/orbifoldField.glsl.mjs): the waves as two
 * vec4 each, (W, Q) and (P, 0, 0); the lattice, o and the axes reduced along; the
 * multiplier. The matrices column major, as GLSL takes them
 */
export function orbifoldFieldUniforms(F) {
    const waves = new Float32Array(8 * OF_MAX_WAVES);
    for (let q = 0; q < F.n; q++) {
        waves.set([F.W[2*q], F.W[2*q + 1], F.Q[2*q], F.Q[2*q + 1], F.P[2*q], F.P[2*q + 1], 0, 0], 8 * q);
    }
    const col = (M) => new Float32Array([M[0], M[2], M[1], M[3]]);
    return {
        uOfWave:      waves,
        uOfWaveCount: F.n,
        uOfOrigin:    [F.D.origin[0], F.D.origin[1]],
        uOfLat:       col(F.D.B),
        uOfLatInv:    col(F.D.Bi),
        uOfPeriodic:  [F.D.periodic[0], F.D.periodic[1]],
        uOfL:         col(F.L),
        uOfK:         col(F.K),
        uOfC:         [F.c[0], F.c[1]],
    };
}

// ---- a probe of the dynamics on the orbifold ------------------------------------------------

/** the side maps of the fold's word applied to a point (affine for a Euclidean group, Möbius else) */
function applyWord(D, word, x, y) {
    if (D.curved) {
        const p = [x, y];
        for (const g of word) sideMapApply(D.sideMaps[g], p[0], p[1], p);
        return p;
    }
    for (const g of word) {
        const a = D.gens[g];
        const nx = a.A[0]*x + a.A[1]*y + a.t[0];
        y = a.A[2]*x + a.A[3]*y + a.t[1];
        x = nx;
    }
    return [x, y];
}

/** fold into F (the plain torus: reduce into the unit cell about o) */
export function ofFoldInto(D, x, y, word) {
    if (!D.sides) {
        const q = m2Apply(D.Bi, x - D.origin[0], y - D.origin[1]);
        const r = m2Apply(D.B, q[0] - Math.floor(q[0]), q[1] - Math.floor(q[1]));
        return { ok: Number.isFinite(q[0] + q[1]), x: D.origin[0] + r[0], y: D.origin[1] + r[1], word: [] };
    }
    const r = standardFoldPoint(D.sides, [x, y], 400);
    if (word) word.push(...r.word);
    return { ok: r.inDomain && Number.isFinite(r.p[0] + r.p[1]), x: r.p[0], y: r.p[1], word: r.word };
}

/**
 * the dynamics of a map of the orbifold (map(x, y, out) in the group's coordinates), its
 * orbits folded: the largest Lyapunov exponent of a few orbits (a neighbour carried by the
 * same fold) and the share of F the orbits reach (cells of F's area / 1600: a flat density
 * of the probe's 4800 points reaches 95%; a frieze's or a rosette's window of F, a curved
 * group's cells weighted by the metric). chaotic: the window that gives pictures
 * (docs/symchaos_orbifold_field_plan.md section 5): above it the density is a flat
 * grey, below a cycle. side: 'chaos', 'flat' (too expanding: a larger field will not help;
 * an orbit that leaves a frieze's or a rosette's window far behind too) or 'cycle'
 * (regular: a larger field may help)
 */
export function probeOrbifoldMap(D, map, { orbits = 16, steps = 300, lyapOrbits = 4, lyapSteps = 400, random = Math.random } = {}) {
    const o = [0, 0], o2 = [0, 0];
    // a wallpaper group and the torus: about o; the others: points of F's window
    const S = (D.rank === 2 && !D.curved) ? null : ofWindowSamples(D);
    if ((D.rank !== 2 || D.curved) && !S) return { ok: false, chaotic: false, side: 'flat', lyap: NaN, cover: 0 };
    const start = () => {
        if (S) {
            const p = S.pts[Math.floor(random() * S.pts.length)];
            const f = ofFoldInto(D, p[0] + S.h * (random() - 0.5), p[1] + S.h * (random() - 0.5));
            return f.ok ? [f.x, f.y] : [p[0], p[1]];
        }
        const s = 0.3 * D.cell;
        const f = ofFoldInto(D, D.origin[0] + s * (2*random() - 1), D.origin[1] + s * (2*random() - 1));
        return f.ok ? [f.x, f.y] : [D.origin[0], D.origin[1]];
    };
    const fail = { ok: false, chaotic: false, lyap: NaN, cover: 0 };
    const escaped = { ok: true, chaotic: false, side: 'flat', lyap: 9, cover: 0, escaped: true };
    const FAR = 30;
    let x, y;
    // the Lyapunov exponent: the largest of a few orbits. A cone point is a fixed point of the
    // map, often a sink beside the chaotic set (a bright point in the picture): the chaotic set
    // is there when any orbit finds it; orbits that mostly fall into sinks reach little of F
    const lyaps = [];
    for (let k = 0; k < lyapOrbits; k++) {
        [x, y] = start();
        const eta = 1e-7 * D.cell;
        let ux = x + eta, uy = y, sum = 0, count = 0;
        for (let t = 0; t < lyapSteps + 50; t++) {
            map(x, y, o); map(ux, uy, o2);
            if (!Number.isFinite(o[0] + o[1] + o2[0] + o2[1])) return fail;
            const f = ofFoldInto(D, o[0], o[1]);
            if (!f.ok) return fail;
            if (D.window && windowReach(D, f.x, f.y) > FAR) return escaped;
            let qx, qy;
            if (D.sides) [qx, qy] = applyWord(D, f.word, o2[0], o2[1]);
            else { qx = f.x + (o2[0] - o[0]); qy = f.y + (o2[1] - o[1]); }
            const dx = qx - f.x, dy = qy - f.y, d = Math.hypot(dx, dy) || 1e-300;
            if (t >= 50) { sum += Math.log(d / eta); count++; }
            x = f.x; y = f.y; ux = x + eta * dx / d; uy = y + eta * dy / d;
        }
        lyaps.push(sum / Math.max(1, count));
    }
    const lyap = Math.max(...lyaps);
    // the share of F reached
    const h = Math.sqrt(S ? S.areaChart : D.areaF) / 40;
    const cells = new Map();
    for (let k = 0; k < orbits; k++) {
        [x, y] = start();
        for (let t = 0; t < steps + 20; t++) {
            map(x, y, o);
            const f = ofFoldInto(D, o[0], o[1]);
            if (!f.ok) break;
            x = f.x; y = f.y;
            if (t < 20 || (D.window && !ofInWindow(D, x, y))) continue;
            const key = Math.floor(x / h) * 100003 + Math.floor(y / h);
            if (!cells.has(key)) cells.set(key, D.curved ? ofMetricFactor2(D, x, y) : 1);
        }
    }
    let reached = 0;
    for (const w of cells.values()) reached += w;
    const cover = Math.min(1, reached * h * h / D.areaF);
    const chaotic = lyap > 0.03 && lyap < 1.2 && cover >= 0.04 && cover <= 0.7;
    const side = chaotic ? 'chaos' : (lyap >= 1.2 ? 'flat' : (lyap <= 0.03 ? 'cycle' : (cover > 0.7 ? 'flat' : 'cycle')));
    return { ok: true, chaotic, side, lyap, cover };
}

/**
 * chaotic with a margin: inside a window a little narrower than the probe's, so that a map the
 * search takes passes the probes that follow (their orbits start elsewhere) and not just one.
 * The cover varies most from probe to probe; the exponent's top keeps a small margin only (an
 * expansion by 3 is at ln 3 = 1.10 already)
 */
export function chaoticWithMargin(r) {
    return !!(r && r.chaotic && r.lyap > 0.05 && r.lyap < 1.17 && r.cover >= 0.05 && r.cover <= 0.64);
}

/** a score for the best of the tries when none is chaotic: near the window's middle */
export function chaosScore(r) {
    if (!r || !r.ok) return -Infinity;
    if (r.chaotic) return 1;
    if (r.edge) return 0;
    const dl = r.lyap < 0.03 ? 0.03 - r.lyap : (r.lyap > 1.2 ? r.lyap - 1.2 : 0);
    const dc = r.cover < 0.04 ? 0.04 - r.cover : (r.cover > 0.7 ? r.cover - 0.7 : 0);
    return -(dl + 2 * dc);
}

/**
 * a search for a chaotic map of a family: probeAt(params) -> probeOrbifoldMap's result,
 * propose() -> new params (the free ones drawn). With ampRange (amp free), each proposal's
 * amp is bisected on a log scale in the range toward the chaotic window, at most steps
 * probes a proposal (a seed's window is found where random amplitudes rarely land: the
 * expansions, pmg): up while the field is too weak to fold, the exponent near the linear
 * part's own lyap0 (multiplierTable: 0 for an isometry, where a weak field gives cycles, ln 3
 * for 3x, where it leaves the linear map's flat chaos), down while the field stretches more
 * (a flat density). A map is taken when its probe is chaotic with a margin
 * (chaoticWithMargin) and confirm more probes are chaotic (their orbits start elsewhere: a
 * map at the window's edge passes one probe in two); else it goes on as not chaotic. At most
 * tries probes in all, the confirming ones counted.
 * Returns { params, probe, probes, found }: the first chaotic map, else the best by
 * chaosScore (params null when nothing was probed)
 */
export function searchChaoticMap(probeAt, propose, { tries = 60, ampRange = null, lyap0 = 0, steps = 5, confirm = 1, random = Math.random, round = (v) => v } = {}) {
    let best = null, bestScore = -Infinity, probes = 0;
    const take = (params, r) => {
        const sc = chaosScore(r);
        if (sc > bestScore) { bestScore = sc; best = { params: { ...params }, probe: r }; }
    };
    // a probe, and when chaotic with a margin the confirming ones: the first that fails is the
    // result; a chaotic one without the margin counts as not chaotic (its score is kept)
    const probeConfirmed = (params) => {
        let r = probeAt(params); probes++;
        if (r.chaotic && !chaoticWithMargin(r)) return { ...r, chaotic: false, edge: true };
        for (let k = 0; k < confirm && r.chaotic; k++) {
            const r2 = probeAt(params); probes++;
            if (!r2.chaotic) r = r2;
        }
        return r;
    };
    while (probes < tries) {
        const params = propose();
        if (!ampRange) {
            const r = probeConfirmed(params);
            take(params, r);
            if (r.chaotic) return { ...best, probes, found: true };
            continue;
        }
        let lo = Math.log(ampRange[0]), hi = Math.log(ampRange[1]);
        for (let k = 0; k < steps && probes < tries; k++) {
            params.amp = round(Math.exp(lo + (hi - lo) * (0.3 + 0.4 * random())));
            const r = probeConfirmed(params);
            take(params, r);
            if (r.chaotic) return { ...best, probes, found: true };
            const up = r.lyap < 1.2 && (r.lyap <= lyap0 + 0.1 || r.cover < 0.05);
            if (up) lo = Math.log(params.amp); else hi = Math.log(params.amp);
        }
    }
    return { params: best ? best.params : null, probe: best ? best.probe : null, probes, found: false };
}
