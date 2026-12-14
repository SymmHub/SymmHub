import {
    euclideanStructure,
    standardFoldPoint,
} from './modules.js';

//
//  OrbifoldField - maps of the plane that are maps of the orbifold of a wallpaper group by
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
//  J the quarter turn. a and b come from a random lattice-periodic trigonometric
//  polynomial s summed over the cosets of G / L (Reiter and Dumont's Theorem 6):
//
//      a(x) = sum over p in G / L of s_a(p x),     b(x) = sum of det(A_p) s_b(p x)
//
//  The sum is again a trigonometric polynomial: s(p x) has the wave vector A_p^T k for
//  each wave vector k of s, and A_p^T keeps the dual lattice and the lengths, so the waves
//  of s up to a frequency give as many distinct waves of a (the coefficients merged). The
//  field is held as those waves, about the point o of F:
//
//      v(x) = sum over the waves of  Q cos(W.r) + P sin(W.r),   r = x - o reduced mod L
//
//  (the GPU's uniforms the same: orbifoldField.glsl.mjs). grad a and J grad b are each
//  scaled to an RMS of 1 over a cell of L (Parseval), so that
//
//      v = amp * l * ((1 - curl) grad a + curl J grad b),   l the side of the cell, sqrt(|t1 x t2|)
//
//  The map of the orbifold is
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
//  The waves reach freq - 1 shells beyond the group's base frequency, the lowest with
//  OF_MIN_WAVES waves in a (baseFrequency). probeOrbifoldMap tells a map that gives a
//  picture (chaotic, its density neither a cycle nor a flat grey); searchChaoticMap finds
//  one, amp bisected toward the window in the multiplier's range.
//
//  A group that is not a wallpaper group gets the field of the square lattice of side 1
//  with no symmetry (the plain torus): the map is then no map of that group's orbifold.
//

const MYNAME = 'OrbifoldField';

/** the most waves of a field (the GPU's uniform arrays) */
export const OF_MAX_WAVES = 48;
/**
 * the highest frequency: the field's waves reach freq - 1 shells beyond the group's base
 * frequency (baseFrequency), in units of the shortest wave of the lattice
 */
export const OF_MAX_FREQ = 4;
/** the fewest waves of the gradient part at freq 1 (fewer give mostly cycles: pg, p2, pmg at 3) */
export const OF_MIN_WAVES = 4;
// the frequencies fieldWaves reaches at most
const FREQ_CAP = 10;

const TWO_PI = 2 * Math.PI;
const SQRT3_2 = Math.sqrt(3) / 2;

/**
 * the multipliers, by name: a complex number (a similarity), an integer matrix in the
 * lattice's coordinates, or the constant (Field's quilts without the identity). search: the
 * ranges a random search draws amp (log-uniform) and curl from, where chaotic maps are found
 * on the 17 wallpaper groups (docs/symchaos_orbifold_field_plan.md section 6): the
 * expansions want smaller fields, those by more than 2 nearly gradient ones (a curl field
 * turns, it does not fold an expansion back)
 */
const ISOMETRIC = { amp: [0.15, 0.7], curl: [0, 1] };
export const OF_MULTIPLIERS = [
    { name: 'x',        complex: [1, 0],               search: ISOMETRIC },
    { name: 'c + v',    constant: true,                search: { amp: [0.22, 0.7], curl: [0, 1] } },
    { name: '-x',       complex: [-1, 0],              search: ISOMETRIC },
    { name: '2x',       complex: [2, 0],               search: { amp: [0.07, 0.45], curl: [0, 1] } },
    { name: '-2x',      complex: [-2, 0],              search: { amp: [0.07, 0.45], curl: [0, 1] } },
    { name: '3x',       complex: [3, 0],               search: { amp: [0.07, 0.4], curl: [0, 0.3] } },
    { name: 'ix',       complex: [0, 1],               search: ISOMETRIC },
    { name: '(1+i)x',   complex: [1, 1],               search: { amp: [0.06, 0.35], curl: [0, 1] } },
    { name: '(2+i)x',   complex: [2, 1],               search: { amp: [0.07, 0.4], curl: [0, 0.3] } },
    { name: 'ωx',       complex: [-0.5, SQRT3_2],      search: ISOMETRIC },
    { name: '(1-ω)x',   complex: [1.5, -SQRT3_2],      search: { amp: [0.06, 0.35], curl: [0, 1] } },
    { name: '(3+ω)x',   complex: [2.5, SQRT3_2],       search: { amp: [0.07, 0.35], curl: [0, 0.3] } },
    { name: 'stretch',  lattice: [2, 0, 0, 1],         search: { amp: [0.02, 0.4], curl: [0, 1] } },
    { name: 'cat',      lattice: [2, 1, 1, 1],         search: { amp: [0.09, 0.4], curl: [0, 1] } },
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

// ---- the group's data ------------------------------------------------------------------------

/**
 * what a field and its multipliers need of a group (null or not a wallpaper group: the
 * square lattice of side 1, no symmetry, euclidean false):
 *
 *   reps      the coset representatives of G / L as affine maps {A, t, det}
 *   gens      the side maps, as affine maps
 *   B, Bi     the lattice basis [t1 t2] as columns, and its inverse
 *   origin    the point o of F the waves are about
 *   cell      the side of a cell of L, sqrt(|t1 x t2|)
 *   areaF     the area of F, |t1 x t2| / |G / L|
 *   sides     the sides of F for the fold (euclidean only)
 */
export function orbifoldGroupData(group) {
    const S = group ? euclideanStructure(group) : null;
    if (!S) {
        const id = { A: [1, 0, 0, 1], t: [0, 0], det: 1 };
        return {
            euclidean: false, reps: [id], gens: [], sides: null,
            B: [1, 0, 0, 1], Bi: [1, 0, 0, 1], origin: [0, 0], cell: 1, areaF: 1, order: 1,
        };
    }
    const reps = S.reps.map(isoAffine);
    const B = [S.t1[0], S.t2[0], S.t1[1], S.t2[1]];
    const area = Math.abs(m2Det(B));
    return {
        euclidean: true,
        reps,
        gens: S.isos.map(isoAffine),
        sides: S.sides,
        B,
        Bi: m2Inv(B),
        origin: [S.origin[0], S.origin[1]],
        cell: Math.sqrt(area),
        areaF: area / reps.length,
        order: reps.length,
    };
}

/** the affine (A, t) is an element of G: its linear part is a rep's, and t - t_p is in L */
function isElement(D, A, t, tol = 1e-6) {
    const scale = Math.max(1, Math.abs(A[0]) + Math.abs(A[1]) + Math.abs(A[2]) + Math.abs(A[3]));
    for (const p of D.reps) {
        let dA = 0;
        for (let k = 0; k < 4; k++) dA = Math.max(dA, Math.abs(A[k] - p.A[k]));
        if (dA > tol * scale) continue;
        const q = m2Apply(D.Bi, t[0] - p.t[0], t[1] - p.t[1]);
        if (Math.abs(q[0] - Math.round(q[0])) < tol && Math.abs(q[1] - Math.round(q[1])) < tol) return true;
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
        const q = m2Apply(D.Bi, c[0] - pc[0] - p.t[0], c[1] - pc[1] - p.t[1]);
        if (Math.abs(q[0] - Math.round(q[0])) > 1e-6 || Math.abs(q[1] - Math.round(q[1])) > 1e-6) return false;
    }
    return true;
}

/**
 * the points a multiplier is tried about: a point of high symmetry (the centre of a
 * rotation of the highest order, else a point of a mirror or glide axis, else o) moved by
 * twelfths of the lattice vectors, nearest o first
 */
function centreCandidates(D) {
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

/**
 * the multipliers that pass to the orbifold of the group: name -> {L, K, c} (row-major
 * 2x2 L and K, centre c) for x -> c + L (x - c) + K v(x). The identity always passes; for
 * a group that is not a wallpaper group only the identity
 */
// the linear part's own Lyapunov exponent: the log of its spectral radius (0 for c + v)
function linearExponent(L) {
    const tr = L[0] + L[3], det = m2Det(L), disc = 0.25 * tr * tr - det;
    const rho = disc >= 0 ? Math.max(Math.abs(0.5 * tr + Math.sqrt(disc)), Math.abs(0.5 * tr - Math.sqrt(disc))) : Math.sqrt(det);
    return Math.log(Math.max(1, rho));
}

/**
 * the multipliers that pass to the orbifold of D: name -> { L, K, c, lyap0 } (lyap0: the
 * exponent of the linear part alone, where a weak field leaves the map)
 */
export function multiplierTable(D) {
    const table = new Map([[OF_IDENTITY, { L: [1, 0, 0, 1], K: [1, 0, 0, 1], c: [0, 0], lyap0: 0 }]]);
    if (!D.euclidean) return table;
    const cands = centreCandidates(D);
    for (const mult of OF_MULTIPLIERS) {
        if (mult.name === OF_IDENTITY) continue;
        if (mult.constant) {
            const c = cands.find(c => constantAt(D, c));
            if (c) table.set(mult.name, { L: [0, 0, 0, 0], K: [1, 0, 0, 1], c, lyap0: 0 });
            continue;
        }
        const L = multiplierLinear(D, mult);
        if (!(Math.abs(m2Det(L)) > 1e-9)) continue;
        const Li = m2Inv(L);
        const c = cands.find(c => passesAt(D, L, Li, c));
        if (c) table.set(mult.name, { L, K: L, c, lyap0: linearExponent(L) });
    }
    return table;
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

/** random coefficients (c, d) for each mode, of size 1/|k| (|k| in units of the shortest) */
function modeCoefficients(modes, seed) {
    const rnd = seeded(seed);
    return modes.map(m => [(2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel, (2*rnd() - 1) / m.rel]);
}

/**
 * the waves of the field's a and b: the modes of s up to freq, coefficients from the seed
 * (morph in [0, 1] turns them toward those of seed + 1), summed over G / L and merged:
 * [{ij, k, ca, sa, cb, sb}] with a(o + r) = sum ca cos(2 pi k.r) + sa sin(2 pi k.r), b likewise
 */
export function fieldWaves(D, { seed = 1, freq = 2, morph = 0 } = {}) {
    const modes = dualModes(D, Math.max(1, Math.min(FREQ_CAP, freq)));
    const C0 = modeCoefficients(modes, seed);
    const C1 = modeCoefficients(modes, seed + 1);
    const ca = Math.cos(0.5 * Math.PI * morph), sa = Math.sin(0.5 * Math.PI * morph);
    const waves = new Map();
    const o = D.origin;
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
            // the wave's integers in the dual basis; the half plane: -w flips the sine
            let i = Math.round(w[0]*D.B[0] + w[1]*D.B[2]), j = Math.round(w[0]*D.B[1] + w[1]*D.B[3]);
            let k = w;
            if (i < 0 || (i === 0 && j < 0)) { i = -i; j = -j; k = [-w[0], -w[1]]; a1 = -a1; b1 = -b1; }
            const key = i + ',' + j;
            const e = waves.get(key);
            if (e) { e.ca += a0; e.sa += a1; e.cb += b0; e.sb += b1; }
            else waves.set(key, { ij: [i, j], k, ca: a0, sa: a1, cb: b0, sb: b1 });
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
 * waves a group's symmetry keeps do not depend on the seed)
 */
export function baseFrequency(D) {
    let f = BASE_FREQ.get(D);
    if (f) return f;
    for (f = 1; f < FREQ_CAP; f++) if (fieldWaves(D, { seed: 1, freq: f }).filter(e => e.ca || e.sa).length >= OF_MIN_WAVES) break;
    BASE_FREQ.set(D, f);
    return f;
}

function abWaves(D, { seed, freq, morph }) {
    const wa = fieldWaves(D, { seed, freq, morph });
    let wb = wa;
    for (let f = freq + 1; f <= Math.min(FREQ_CAP, freq + 3) && !wb.some(e => e.cb || e.sb); f++) wb = fieldWaves(D, { seed, freq: f, morph });
    if (wb === wa) return wa;
    const merged = new Map();
    for (const e of wa) if (e.ca || e.sa) merged.set(e.ij.join(','), { ...e, cb: 0, sb: 0 });
    for (const e of wb) {
        if (!(e.cb || e.sb)) continue;
        const key = e.ij.join(','), m = merged.get(key);
        if (m) { m.cb = e.cb; m.sb = e.sb; } else merged.set(key, { ...e, ca: 0, sa: 0 });
    }
    return [...merged.values()];
}

/**
 * the field and map of the orbifold, ready to evaluate (orbifoldFieldMap) and to send to
 * the GPU (orbifoldFieldUniforms):
 *   W, Q, P    per wave, 2 numbers each: v(o + r) = sum Q cos(W.r) + P sin(W.r)
 *   n          the waves
 *   L, K, c    the multiplier (passing for the group, else the identity: substituted)
 */
export function makeOrbifoldField(D, { seed = 1, freq = 1, morph = 0, amp = 0.05, curl = 0.5, multiplier = OF_IDENTITY, table = null } = {}) {
    const f = baseFrequency(D) + Math.max(1, Math.min(OF_MAX_FREQ, Math.round(freq))) - 1;
    let waves = abWaves(D, { seed, freq: f, morph });
    if (waves.length > OF_MAX_WAVES) waves = waves.sort((a, b) => Math.hypot(...a.k) - Math.hypot(...b.k)).slice(0, OF_MAX_WAVES);
    // the RMS of |grad a| over a cell: sum over the waves of (2 pi |k|)^2 (ca^2 + sa^2) / 2
    let ra = 0, rb = 0;
    for (const e of waves) {
        const k2 = TWO_PI*TWO_PI * (e.k[0]*e.k[0] + e.k[1]*e.k[1]);
        ra += 0.5 * k2 * (e.ca*e.ca + e.sa*e.sa);
        rb += 0.5 * k2 * (e.cb*e.cb + e.sb*e.sb);
    }
    const ka = ra > 1e-30 ? amp * D.cell * (1 - curl) / Math.sqrt(ra) : 0;
    const kb = rb > 1e-30 ? amp * D.cell * curl / Math.sqrt(rb) : 0;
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
    const tab = table || multiplierTable(D);
    const m = tab.get(multiplier) || tab.get(OF_IDENTITY);
    return {
        D, n, W, Q, P,
        L: m.L, K: m.K, c: m.c,
        multiplier: tab.has(multiplier) ? multiplier : OF_IDENTITY,
        substituted: !tab.has(multiplier),
    };
}

/** v(x, y) into out: the field at a point of the plane (reduced mod L about o) */
export function orbifoldFieldAt(F, x, y, out) {
    const D = F.D;
    let rx = x - D.origin[0], ry = y - D.origin[1];
    const qx = D.Bi[0]*rx + D.Bi[1]*ry, qy = D.Bi[2]*rx + D.Bi[3]*ry;
    const fx = qx - Math.floor(qx), fy = qy - Math.floor(qy);
    rx = D.B[0]*fx + D.B[1]*fy; ry = D.B[2]*fx + D.B[3]*fy;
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
 * vec4 each, (W, Q) and (P, 0, 0); the lattice and o for the reduction; the multiplier. The
 * matrices column major, as GLSL takes them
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
        uOfL:         col(F.L),
        uOfK:         col(F.K),
        uOfC:         [F.c[0], F.c[1]],
    };
}

// ---- a probe of the dynamics on the orbifold ------------------------------------------------

/** the isometries of the side maps, applied as the fold's word to a point */
function applyWord(D, word, x, y) {
    for (const g of word) {
        const a = D.gens[g];
        const nx = a.A[0]*x + a.A[1]*y + a.t[0];
        y = a.A[2]*x + a.A[3]*y + a.t[1];
        x = nx;
    }
    return [x, y];
}

/** fold into F (the plain torus: reduce into the unit cell about o) */
function foldInto(D, x, y, word) {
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
 * of the probe's 4800 points reaches 95%). chaotic: the window that gives pictures
 * (docs/symchaos_orbifold_field_plan.md section 5): above it the density is a flat
 * grey, below a cycle. side: 'chaos', 'flat' (too expanding: a larger field will not help)
 * or 'cycle' (regular: a larger field may help)
 */
export function probeOrbifoldMap(D, map, { orbits = 16, steps = 300, lyapOrbits = 4, lyapSteps = 400, random = Math.random } = {}) {
    const o = [0, 0], o2 = [0, 0];
    const start = () => {
        const s = 0.3 * D.cell;
        const f = foldInto(D, D.origin[0] + s * (2*random() - 1), D.origin[1] + s * (2*random() - 1));
        return f.ok ? [f.x, f.y] : [D.origin[0], D.origin[1]];
    };
    const fail = { ok: false, chaotic: false, lyap: NaN, cover: 0 };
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
            const f = foldInto(D, o[0], o[1]);
            if (!f.ok) return fail;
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
    const h = Math.sqrt(D.areaF) / 40;
    const cells = new Set();
    for (let k = 0; k < orbits; k++) {
        [x, y] = start();
        for (let t = 0; t < steps + 20; t++) {
            map(x, y, o);
            const f = foldInto(D, o[0], o[1]);
            if (!f.ok) break;
            x = f.x; y = f.y;
            if (t >= 20) cells.add(Math.floor(x / h) * 100003 + Math.floor(y / h));
        }
    }
    const cover = Math.min(1, cells.size * h * h / D.areaF);
    const chaotic = lyap > 0.03 && lyap < 1.2 && cover >= 0.04 && cover <= 0.7;
    const side = chaotic ? 'chaos' : (lyap >= 1.2 ? 'flat' : (lyap <= 0.03 ? 'cycle' : (cover > 0.7 ? 'flat' : 'cycle')));
    return { ok: true, chaotic, side, lyap, cover };
}

/** a score for the best of the tries when none is chaotic: near the window's middle */
export function chaosScore(r) {
    if (!r || !r.ok) return -Infinity;
    if (r.chaotic) return 1;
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
 * (a flat density). At most tries probes in all.
 * Returns { params, probe, probes, found }: the first chaotic map, else the best by
 * chaosScore (params null when nothing was probed)
 */
export function searchChaoticMap(probeAt, propose, { tries = 60, ampRange = null, lyap0 = 0, steps = 5, random = Math.random, round = (v) => v } = {}) {
    let best = null, bestScore = -Infinity, probes = 0;
    const take = (params, r) => {
        const sc = chaosScore(r);
        if (sc > bestScore) { bestScore = sc; best = { params: { ...params }, probe: r }; }
    };
    while (probes < tries) {
        const params = propose();
        if (!ampRange) {
            const r = probeAt(params); probes++;
            take(params, r);
            if (r.chaotic) return { ...best, probes, found: true };
            continue;
        }
        let lo = Math.log(ampRange[0]), hi = Math.log(ampRange[1]);
        for (let k = 0; k < steps && probes < tries; k++) {
            params.amp = round(Math.exp(lo + (hi - lo) * (0.3 + 0.4 * random())));
            const r = probeAt(params); probes++;
            take(params, r);
            if (r.chaotic) return { ...best, probes, found: true };
            const up = r.lyap < 1.2 && (r.lyap <= lyap0 + 0.1 || r.cover < 0.04);
            if (up) lo = Math.log(params.amp); else hi = Math.log(params.amp);
        }
    }
    return { params: best ? best.params : null, probe: best ? best.probe : null, probes, found: false };
}
