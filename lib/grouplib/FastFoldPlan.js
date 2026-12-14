/*
  FastFoldPlan.js — automatic geometric analysis and fast-folding plan builder
  for planar inversive groups (Phase 1: Euclidean 2D/1D lattices, Spherical &
  Euclidean elliptic powers, Rank-1 Cyclic loxodromic/hyperbolic powers).

  Given any SymmHub Group (after transformGroup and optional DirichletDomain),
  buildFastFoldPlan(group) extracts:
    - mode:        FAST_MODE_* strategy code
    - origin:      strictly interior point o of the fundamental domain F
    - lattice:     for EUCLIDEAN_2D / EUCLIDEAN_1D, Gauss-reduced primitive
                   translation basis (t1, t2), dual basis (d1, d2), and exact
                   forward side-index words (word1, word2)
    - axes:        for SPHERICAL_ELLIPTIC / KLEINIAN_CYCLIC, primary Mobius
                   power axis descriptor(s) with fixed points (z1, z2), complex
                   log-multiplier (ell, phi), reference coordinate, and exact
                   forward side-index word
    - powerWords:  ordered array of side-index words whose permutation cycle
                   decompositions are packed for O(1) GPU P^k evaluation
    - commutePairs: pairs [i, j] of powerWords whose color permutations must
                   commute for the shortcut to preserve hand-typed permutations

  Also provides CPU reference implementations (standardFoldPoint, fastFoldPoint,
  foldWordPerm) for exact differential verification against GPU shaders.
*/

import {
    SPLANE_SPHERE,
    SPLANE_PLANE,
    SPLANE_POINT,
    U4,
    Group,
    iPlane,
    iPoint,
    ITransform,
    mobiusToSplanes,
    isPlanarTransform,
    domainAbsolute,
    groupGeometry,
    composePerms,
    invertPerm,
} from './modules.js';

export const FAST_MODE_NONE               = 0;
export const FAST_MODE_EUCLIDEAN_2D       = 1;
export const FAST_MODE_EUCLIDEAN_1D       = 2;
export const FAST_MODE_SPHERICAL_ELLIPTIC = 3;
export const FAST_MODE_KLEINIAN_CYCLIC    = 4;
export const FAST_MODE_HYPERBOLIC_RING    = 5;  // reserved for Phase 2
export const FAST_MODE_KLEINIAN_HYBRID    = 6;  // reserved for Phase 3

export const AXIS_NONE        = 0;
export const AXIS_ELLIPTIC    = 1;
export const AXIS_LOXODROMIC  = 2;
export const AXIS_PARABOLIC   = 3;
export const AXIS_TRANSLATION = 4;

const EPS = 1.e-7;
const TWO_PI = 2 * Math.PI;
const MAX_POINT_GROUP = 128;
const MAX_ELLIPTIC_ORDER = 1000;
const DEFAULT_RESIDUAL_CAP = 48;

// ── complex & 2x2 Mobius helpers (double precision) ──────────────────────────

const cAdd  = (a, b) => [a[0] + b[0], a[1] + b[1]];
const cSub  = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cMul  = (a, b) => [a[0]*b[0] - a[1]*b[1], a[0]*b[1] + a[1]*b[0]];
const cDiv  = (a, b) => {
    const d = b[0]*b[0] + b[1]*b[1];
    return [(a[0]*b[0] + a[1]*b[1]) / d, (a[1]*b[0] - a[0]*b[1]) / d];
};
const cConj = (a) => [a[0], -a[1]];
const cNeg  = (a) => [-a[0], -a[1]];
const cAbs  = (a) => Math.hypot(a[0], a[1]);
const cArg  = (a) => Math.atan2(a[1], a[0]);

function cSqrt(a) {
    const r = cAbs(a);
    if (r === 0) return [0, 0];
    if (a[0] >= 0) {
        const x = Math.sqrt((r + a[0]) / 2);
        return [x, a[1] / (2 * x)];
    }
    const y = (a[1] < 0 ? -1 : 1) * Math.sqrt((r - a[0]) / 2);
    return [a[1] / (2 * y), y];
}

const IDENTITY_MAP = { m: [[1, 0], [0, 0], [0, 0], [1, 0]], anti: false };

function matMul(P, Q) {
    return [
        cAdd(cMul(P[0], Q[0]), cMul(P[1], Q[2])),
        cAdd(cMul(P[0], Q[1]), cMul(P[1], Q[3])),
        cAdd(cMul(P[2], Q[0]), cMul(P[3], Q[2])),
        cAdd(cMul(P[2], Q[1]), cMul(P[3], Q[3])),
    ];
}

function matNormalize(M) {
    const det = cSub(cMul(M[0], M[3]), cMul(M[1], M[2]));
    const s = cSqrt(det);
    if (!(cAbs(s) > 0)) return M;
    return M.map(e => cDiv(e, s));
}

function composeMaps(S, T) {
    const t = S.anti ? T.m.map(cConj) : T.m;
    return { m: matNormalize(matMul(S.m, t)), anti: S.anti !== T.anti };
}

function invertMap(T) {
    const M = T.m;
    const inv = [M[3], cNeg(M[1]), cNeg(M[2]), M[0]];
    return { m: T.anti ? inv.map(cConj) : inv, anti: T.anti };
}

function reflectionMap(sp) {
    const v = sp.v;
    if (sp.type === SPLANE_SPHERE) {
        const c = [v[0], v[1]];
        const r2 = v[3] * v[3];
        return { m: matNormalize([c, [r2 - (c[0]*c[0] + c[1]*c[1]), 0], [1, 0], cNeg(cConj(c))]), anti: true };
    }
    if (sp.type === SPLANE_PLANE) {
        const l = Math.hypot(v[0], v[1]);
        if (!(l > 0)) return null;
        const n = [v[0] / l, v[1] / l];
        const d = v[3] / l;
        return { m: matNormalize([cNeg(cMul(n, n)), [2 * d * n[0], 2 * d * n[1]], [0, 0], [1, 0]]), anti: true };
    }
    return null;
}

function applyMap(T, p) {
    const z = T.anti ? [p[0], -p[1]] : [p[0], p[1]];
    const M = T.m;
    const den = cAdd(cMul(M[2], z), M[3]);
    const d2 = den[0]*den[0] + den[1]*den[1];
    if (!(d2 > 0)) return null;
    const num = cAdd(cMul(M[0], z), M[1]);
    const w = [(num[0]*den[0] + num[1]*den[1]) / d2, (num[1]*den[0] - num[0]*den[1]) / d2];
    if (!Number.isFinite(w[0]) || !Number.isFinite(w[1])) return null;
    return { p: w, scale: 1 / d2 };
}

function mapsClose(A, B, tol = 1e-6) {
    if (A.anti !== B.anti) return false;
    const size = Math.max(1, ...A.m.map(cAbs), ...B.m.map(cAbs));
    const eps = tol * size;
    const near = (sg) => A.m.every((e, i) => cAbs([e[0] - sg * B.m[i][0], e[1] - sg * B.m[i][1]]) <= eps);
    return near(1) || near(-1);
}

// ── splanes, sides & standard CPU fold ───────────────────────────────────────

function sideDist(sp, p) {
    const v = sp.v;
    if (sp.type === SPLANE_SPHERE) {
        const d = Math.hypot(p[0] - v[0], p[1] - v[1]) - Math.abs(v[3]);
        return v[3] > 0 ? d : -d;
    }
    if (sp.type === SPLANE_PLANE) {
        return p[0] * v[0] + p[1] * v[1] - v[3];
    }
    return 1;
}

function reflectSplane(sp, p, scale) {
    const v = sp.v;
    if (sp.type === SPLANE_PLANE) {
        const vn = (p[0] - v[0] * v[3]) * v[0] + (p[1] - v[1] * v[3]) * v[1];
        return { p: [p[0] - 2 * vn * v[0], p[1] - 2 * vn * v[1]], scale };
    }
    if (sp.type === SPLANE_SPHERE) {
        const dx = p[0] - v[0], dy = p[1] - v[1];
        const len2 = dx * dx + dy * dy;
        if (!(len2 > 0)) return { p: [NaN, NaN], scale: NaN };
        const factor = (v[3] * v[3]) / len2;
        return { p: [v[0] + dx * factor, v[1] + dy * factor], scale: scale * factor };
    }
    return { p, scale };
}

function crossesSide(side, p, eps = EPS) {
    if (!(sideDist(side.splane, p) > eps)) return false;
    for (const b of side.bounds) {
        if (sideDist(b, p) <= 0) return false;
    }
    return true;
}

function extractSides(group) {
    if (!group || typeof group.getFundDomain !== 'function' || typeof group.getReverseTransforms !== 'function') {
        return null;
    }
    const fd = group.getFundDomain();
    const trs = group.getReverseTransforms();
    if (!fd || !fd.length || !trs || trs.length !== fd.length) return null;

    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : null;
    const hasWalls = Array.isArray(walls) && walls.length === fd.length;

    const sides = [];
    for (let g = 0; g < fd.length; g++) {
        const sp = fd[g];
        if (!sp || (sp.type !== SPLANE_PLANE && sp.type !== SPLANE_SPHERE)) return null;
        if (!isPlanarTransform([sp])) return null;
        const bounds = (hasWalls && walls[g]) ? walls[g].slice(1) : [];
        for (const b of bounds) {
            if (!b || (b.type !== SPLANE_PLANE && b.type !== SPLANE_SPHERE)) return null;
            if (!isPlanarTransform([b])) return null;
        }
        const t = trs[g];
        const refs = t ? (t.getRef ? t.getRef() : t) : [];
        if (!isPlanarTransform(refs)) return null;
        let map = IDENTITY_MAP;
        for (const r of refs) {
            const R = reflectionMap(r);
            if (!R) return null;
            map = composeMaps(R, map);
        }
        // Keep affine maps cleanly affine
        const M = map.m;
        if (cAbs(M[2]) < 1e-12 * Math.max(cAbs(M[0]), cAbs(M[3]))) {
            map = { m: matNormalize([M[0], M[1], [0, 0], M[3]]), anti: map.anti };
        }
        sides.push({ index: g, splane: sp, bounds, refs, map });
    }
    return sides;
}

function wordMap(sides, word) {
    let M = IDENTITY_MAP;
    for (let i = 0; i < word.length; i++) {
        M = composeMaps(sides[word[i]].map, M);
    }
    return M;
}

/**
 * Standard step-by-step CPU fold matching iToFundamentalDomainSampler exactly.
 * Returns { inDomain, p, scale, steps, word }.
 */
export function standardFoldPoint(groupOrSides, p0, maxIter = 2000) {
    const sides = Array.isArray(groupOrSides) ? groupOrSides : extractSides(groupOrSides);
    if (!sides) return { inDomain: false, p: [p0[0], p0[1]], scale: 1, steps: 0, word: [] };
    let p = [p0[0], p0[1]];
    let scale = 1;
    const word = [];
    for (let count = 0; count < maxIter; count++) {
        let found = -1;
        for (let g = 0; g < sides.length; g++) {
            if (crossesSide(sides[g], p, EPS)) {
                found = g;
                break;
            }
        }
        if (found < 0) {
            return { inDomain: true, p, scale, steps: count, word };
        }
        const refs = sides[found].refs;
        for (let r = 0; r < refs.length; r++) {
            const next = reflectSplane(refs[r], p, scale);
            p = next.p;
            scale = next.scale;
        }
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
            return { inDomain: false, p, scale, steps: count + 1, word };
        }
        word.push(found);
    }
    return { inDomain: false, p, scale, steps: maxIter, word };
}

/**
 * Margin of a point inside F: negative distance to the closest active side
 * (positive strictly inside F, <= 0 on or outside the boundary).
 */
function interiorMargin(sides, p) {
    let minMargin = Infinity;
    for (const s of sides) {
        let insideBounds = true;
        for (const b of s.bounds) {
            if (sideDist(b, p) <= 0) { insideBounds = false; break; }
        }
        if (!insideBounds) continue;
        const m = -sideDist(s.splane, p);
        if (m < minMargin) minMargin = m;
    }
    return minMargin;
}

/**
 * Find a strictly interior, well-centered point o in int(F).
 */
function findInteriorPoint(group, sides) {
    const candidates = [];

    if (group.dirichletBase && group.dirichletBase.v &&
        Number.isFinite(group.dirichletBase.v[0]) && Number.isFinite(group.dirichletBase.v[1])) {
        candidates.push([group.dirichletBase.v[0], group.dirichletBase.v[1]]);
    }

    // Polygon vertices for all-plane domains
    const planes = sides.filter(s => s.splane.type === SPLANE_PLANE);
    if (planes.length >= 2) {
        const verts = [];
        for (let i = 0; i < planes.length; i++) {
            const [a1, b1, , d1] = planes[i].splane.v;
            for (let j = i + 1; j < planes.length; j++) {
                const [a2, b2, , d2] = planes[j].splane.v;
                const det = a1 * b2 - a2 * b1;
                if (Math.abs(det) < 1e-11) continue;
                const q = [(d1 * b2 - d2 * b1) / det, (a1 * d2 - a2 * d1) / det];
                if (sides.every(s => !crossesSide(s, q, 1e-5))) verts.push(q);
            }
        }
        if (verts.length >= 3) {
            let cx = 0, cy = 0;
            for (const q of verts) { cx += q[0]; cy += q[1]; }
            candidates.push([cx / verts.length, cy / verts.length]);
        } else if (verts.length >= 1) {
            // Wedge / unbounded strip: step inward along sum of inward normals
            let nx = 0, ny = 0;
            for (const s of planes) { nx -= s.splane.v[0]; ny -= s.splane.v[1]; }
            const nl = Math.hypot(nx, ny);
            const v0 = verts[0];
            if (nl > 1e-9) {
                for (const step of [0.1, 0.5, 1.0]) {
                    candidates.push([v0[0] + step * nx / nl, v0[1] + step * ny / nl]);
                }
            }
        }
    }

    // Parallel plane pair midpoints (e.g. frieze strips)
    for (let i = 0; i < planes.length; i++) {
        const [a1, b1, , d1] = planes[i].splane.v;
        for (let j = i + 1; j < planes.length; j++) {
            const [a2, b2, , d2] = planes[j].splane.v;
            if (a1 * a2 + b1 * b2 < -0.999) {
                const mid = 0.5 * (d1 - d2);
                candidates.push([a1 * mid, b1 * mid]);
                candidates.push([a1 * mid - b1 * 0.25, b1 * mid + a1 * 0.25]);
            }
        }
    }

    // Concentric / nested sphere pair midpoints (e.g. Group_Cyclic annulus)
    const spheres = sides.filter(s => s.splane.type === SPLANE_SPHERE);
    for (let i = 0; i < spheres.length; i++) {
        const v1 = spheres[i].splane.v;
        const r1 = Math.abs(v1[3]);
        for (let j = i + 1; j < spheres.length; j++) {
            const v2 = spheres[j].splane.v;
            const r2 = Math.abs(v2[3]);
            const dc = Math.hypot(v2[0] - v1[0], v2[1] - v1[1]);
            const dir = dc > 1e-9 ? [(v2[0] - v1[0]) / dc, (v2[1] - v1[1]) / dc] : [1, 0];
            // Midpoint between the two circle boundaries along line of centers
            if (v1[3] * v2[3] < 0) {
                const outer = v1[3] > 0 ? v1 : v2;
                const inner = v1[3] > 0 ? v2 : v1;
                const rOut = Math.abs(outer[3]), rIn = Math.abs(inner[3]);
                const pOut = [outer[0] + dir[0] * rOut, outer[1] + dir[1] * rOut];
                const pIn  = [inner[0] + dir[0] * rIn,  inner[1] + dir[1] * rIn];
                candidates.push([0.5 * (pOut[0] + pIn[0]), 0.5 * (pOut[1] + pIn[1])]);
                const pOut2 = [outer[0] - dir[0] * rOut, outer[1] - dir[1] * rOut];
                const pIn2  = [inner[0] - dir[0] * rIn,  inner[1] - dir[1] * rIn];
                candidates.push([0.5 * (pOut2[0] + pIn2[0]), 0.5 * (pOut2[1] + pIn2[1])]);
            }
        }
        // Probe just inside each sphere boundary
        const sgn = v1[3] > 0 ? -1 : 1;
        for (const frac of [0.05, 0.25, 0.5]) {
            const rr = r1 * (1 + sgn * frac);
            if (rr > 0) {
                candidates.push([v1[0] + rr, v1[1]]);
                candidates.push([v1[0], v1[1] + rr]);
            }
        }
    }

    // Generic probes
    const seeds = [
        [0, 0], [0.123, 0.234], [-0.17, 0.31], [0.5, 0.13],
        [0.01, 0.02], [1.0, 0.05], [0, 1.0], [0.3, -0.2],
    ];
    for (const s of seeds) candidates.push(s);

    let best = null, bestMargin = -Infinity;
    for (const c of candidates) {
        if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
        const m = interiorMargin(sides, c);
        if (m > bestMargin) {
            bestMargin = m;
            best = c;
        }
    }

    // Fallback: fold generic seeds if none was directly strictly inside
    if (!(bestMargin > 1e-6)) {
        for (const s of seeds) {
            const res = standardFoldPoint(sides, s, 1000);
            if (res.inDomain) {
                const m = interiorMargin(sides, res.p);
                if (m > bestMargin) {
                    bestMargin = m;
                    best = res.p;
                }
            }
        }
    }

    return (best && bestMargin > 1e-8) ? best : null;
}

// ── Euclidean Schreier lattice extraction & Gauss 2D reduction ───────────────

function isEuclideanMap(T) {
    const M = T.m;
    if (cAbs(M[2]) > 1e-10 * Math.max(1, cAbs(M[0]), cAbs(M[3]))) return false;
    const ra = cAbs(M[0]), rd = cAbs(M[3]);
    return ra > 0 && rd > 0 && Math.abs(ra / rd - 1) < 1e-6;
}

function toEuclideanIso(T) {
    const M = T.m;
    const rot = cDiv(M[0], M[3]);
    const rl = cAbs(rot);
    return {
        rot: [rot[0] / rl, rot[1] / rl],
        tau: cDiv(M[1], M[3]),
        anti: T.anti,
    };
}

function applyLin(rot, anti, v) {
    const u = anti ? [v[0], -v[1]] : v;
    return [rot[0] * u[0] - rot[1] * u[1], rot[0] * u[1] + rot[1] * u[0]];
}

function composeIso(A, B) {
    // A(B(z)) = A.rot * (A.anti ? conj(B.rot * B(z) + B.tau) : ...) + A.tau
    const rotB = A.anti ? [B.rot[0], -B.rot[1]] : B.rot;
    const rot = [A.rot[0] * rotB[0] - A.rot[1] * rotB[1], A.rot[0] * rotB[1] + A.rot[1] * rotB[0]];
    const rl = Math.hypot(rot[0], rot[1]) || 1;
    const tau = cAdd(applyLin(A.rot, A.anti, B.tau), A.tau);
    return { rot: [rot[0] / rl, rot[1] / rl], tau, anti: A.anti !== B.anti };
}

function invertIso(A) {
    // If A(z) = rot * z' + tau:
    //   non-anti: z' = conj(rot) * (w - tau)
    //   anti:     conj(z) = conj(rot) * (w - tau) => z = rot * conj(w - tau) = rot * conj(w) - rot * conj(tau)
    if (!A.anti) {
        const rInv = [A.rot[0], -A.rot[1]];
        const tInv = applyLin(rInv, false, [-A.tau[0], -A.tau[1]]);
        return { rot: rInv, tau: tInv, anti: false };
    }
    const tInv = applyLin(A.rot, true, [-A.tau[0], -A.tau[1]]);
    return { rot: A.rot.slice(), tau: tInv, anti: true };
}

function sameLinear(A, B) {
    return A.anti === B.anti && Math.hypot(A.rot[0] - B.rot[0], A.rot[1] - B.rot[1]) < 1e-4;
}

const vDot   = (a, b) => a[0] * b[0] + a[1] * b[1];
const vCross = (a, b) => a[0] * b[1] - a[1] * b[0];
const vLen2  = (a) => a[0] * a[0] + a[1] * a[1];
const vLen   = (a) => Math.hypot(a[0], a[1]);

function gaussReduce2D(a, b) {
    let u = a.slice(), v = b.slice();
    for (let it = 0; it < 64; it++) {
        if (vLen2(v) < vLen2(u)) { const tmp = u; u = v; v = tmp; }
        const u2 = vLen2(u);
        if (!(u2 > 0)) break;
        const mu = Math.round(vDot(u, v) / u2);
        if (mu === 0) break;
        v = [v[0] - mu * u[0], v[1] - mu * u[1]];
    }
    // Canonical right-handed orientation (u x v > 0)
    if (vCross(u, v) < 0) v = [-v[0], -v[1]];
    return [u, v];
}

function reduceLatticeVectors(vectors, scale) {
    const tol = 1e-5 * Math.max(1e-6, scale);
    const nonzero = vectors.filter(v => vLen(v) > tol);
    if (nonzero.length === 0) return { rank: 0 };

    // Sort shortest first
    nonzero.sort((a, b) => vLen2(a) - vLen2(b));
    let t1 = nonzero[0].slice();

    // Check if there is any linearly independent vector (rank 2)
    let t2 = null;
    for (let i = 1; i < nonzero.length; i++) {
        const v = nonzero[i];
        if (Math.abs(vCross(t1, v)) > 1e-5 * vLen(t1) * vLen(v)) {
            t2 = v.slice();
            break;
        }
    }

    if (!t2) {
        // Rank 1 (Frieze): Euclidean GCD along unit direction u
        const uLen = vLen(t1);
        const u = [t1[0] / uLen, t1[1] / uLen];
        let g = uLen;
        for (let pass = 0; pass < 32; pass++) {
            let changed = false;
            for (const v of nonzero) {
                const x = Math.abs(vDot(v, u));
                const rem = Math.abs(x - Math.round(x / g) * g);
                if (rem > 1e-4 * g) {
                    g = rem;
                    changed = true;
                }
            }
            if (!changed) break;
            if (g < tol) return null; // non-discrete
        }
        return { rank: 1, t1: [u[0] * g, u[1] * g], t2: null };
    }

    // Rank 2 (Wallpaper): exact multi-vector 2D Hermite/Gauss reduction
    [t1, t2] = gaussReduce2D(t1, t2);
    const queue = nonzero.slice();
    let ops = 0;
    const MAX_OPS = 512;

    while (queue.length > 0 && ops < MAX_OPS) {
        ops++;
        const v = queue.pop();
        const det = vCross(t1, t2);
        if (!(Math.abs(det) > tol * tol)) return null;
        // v = c1 * t1 + c2 * t2
        const c1 = vCross(v, t2) / det;
        const c2 = vCross(t1, v) / det;
        const r = [
            v[0] - Math.round(c1) * t1[0] - Math.round(c2) * t2[0],
            v[1] - Math.round(c1) * t1[1] - Math.round(c2) * t2[1],
        ];
        const rLen = vLen(r);
        if (rLen <= 1e-4 * Math.min(vLen(t1), vLen(t2))) continue;
        if (rLen < tol) return null; // non-discrete

        // Pick whichever replacement strictly shrinks the fundamental cell area,
        // and re-enqueue the evicted basis vector so no lattice point is lost.
        const a1 = Math.abs(vCross(t1, r));
        const a2 = Math.abs(vCross(r, t2));
        const absDet = Math.abs(det);
        let evicted;
        if (a1 > tol * tol && a1 < absDet * (1 - 1e-4) && (a2 <= tol * tol || a1 <= a2)) {
            evicted = t2;
            [t1, t2] = gaussReduce2D(t1, r);
        } else if (a2 > tol * tol && a2 < absDet * (1 - 1e-4)) {
            evicted = t1;
            [t1, t2] = gaussReduce2D(r, t2);
        } else {
            // r is collinear with one basis vector: shorten that one via GCD
            if (a1 <= tol * tol) {
                evicted = t1;
                [t1, t2] = gaussReduce2D(r, t2);
            } else {
                evicted = t2;
                [t1, t2] = gaussReduce2D(t1, r);
            }
        }
        queue.push(evicted);
    }
    if (ops >= MAX_OPS) return null;

    // Final verification: all Schreier vectors are integer combinations of (t1, t2)
    const det = vCross(t1, t2);
    if (!(Math.abs(det) > tol * tol)) return null;
    for (const v of nonzero) {
        const c1 = vCross(v, t2) / det;
        const c2 = vCross(t1, v) / det;
        if (Math.abs(c1 - Math.round(c1)) > 1e-3 || Math.abs(c2 - Math.round(c2)) > 1e-3) {
            return null;
        }
    }
    return { rank: 2, t1, t2 };
}

/**
 * Schreier BFS on the finite point group P = rho(G) subset O(2) of the side maps (isos):
 * reps, one element of G for each linear part (a product of side maps, reps[0] the
 * identity), and the translations of the Schreier generators, which generate the lattice;
 * null when P is too large to be finite
 */
function pointGroupOf(isos) {
    const idIso = { rot: [1, 0], tau: [0, 0], anti: false };
    const reps = [idIso];
    const translations = [];
    for (let qi = 0; qi < reps.length; qi++) {
        const u = reps[qi];
        for (let g = 0; g < isos.length; g++) {
            const prod = composeIso(isos[g], u);
            const idx = reps.findIndex(r => sameLinear(r, prod));
            if (idx < 0) {
                if (reps.length >= MAX_POINT_GROUP) return null;
                reps.push(prod);
            } else {
                const schreier = composeIso(invertIso(reps[idx]), prod);
                translations.push(schreier.tau);
            }
        }
    }
    return { reps, translations };
}

/** the lattice of the translations, its characteristic scale that of F about origin */
function latticeOf(sides, translations, origin) {
    const scale = Math.max(
        1e-4,
        ...sides.map(s => Math.abs(sideDist(s.splane, origin))),
        ...translations.map(vLen)
    );
    return reduceLatticeVectors(translations, scale);
}

/**
 * The structure of a Euclidean group whose lattice has rank 2 (a wallpaper group), from its
 * side pairings alone:
 *
 *   sides    the sides of F with their maps (standardFoldPoint folds with them)
 *   isos     the side maps (the fold's direction) as isometries {rot, tau, anti}:
 *            z -> rot (anti ? conj(z) : z) + tau
 *   reps     coset representatives of G / L, one element of G for each linear part of the
 *            point group (reps[0] the identity), as isometries
 *   t1, t2   a reduced basis of the lattice L (t1 x t2 > 0)
 *   origin   a point well inside F
 *
 * null for a group whose sides are not lines or whose maps are not Euclidean isometries,
 * and for a lattice of rank 0 or 1 (rosettes, friezes) unless options.anyRank: then also
 *
 *   rank     2, 1 (a frieze: t1 its translation, t2 null) or 0 (a rosette: t1, t2 null)
 */
export function euclideanStructure(group, options = null) {
    const anyRank = !!(options && options.anyRank);
    const sides = extractSides(group);
    if (!sides || sides.length === 0) return null;
    if (!sides.every(s => s.splane.type === SPLANE_PLANE && isEuclideanMap(s.map))) return null;
    const origin = findInteriorPoint(group, sides);
    if (!origin) return null;
    const isos = sides.map(s => toEuclideanIso(s.map));
    const pg = pointGroupOf(isos);
    if (!pg) return null;
    const lat = latticeOf(sides, pg.translations, origin);
    if (!lat || (lat.rank !== 2 && !anyRank)) return null;
    return { sides, isos, reps: pg.reps, t1: lat.t1 || null, t2: lat.t2 || null, origin, rank: lat.rank };
}

/**
 * the sides of the group's fundamental domain with their maps, as standardFoldPoint folds by
 * them ({index, splane, bounds, refs, map}: map the side's Möbius map {m, anti}, the fold's
 * direction), or null when a side is no line or circle
 */
export function foldSides(group) {
    return extractSides(group);
}

function buildEuclideanPlan(group, sides, origin) {
    const isos = sides.map(s => toEuclideanIso(s.map));
    const pg = pointGroupOf(isos);
    if (!pg) return null;
    const lat = latticeOf(sides, pg.translations, origin);
    if (!lat || lat.rank === 0) return null;

    // Recover exact forward side-index words by folding (origin - t_i) into F
    const findTransWord = (vec) => {
        const target = [origin[0] - vec[0], origin[1] - vec[1]];
        const res = standardFoldPoint(sides, target, 2000);
        if (!res.inDomain || res.word.length === 0) return null;
        const expected = { m: [[1, 0], [vec[0], vec[1]], [0, 0], [1, 0]], anti: false };
        const actual = wordMap(sides, res.word);
        if (!mapsClose(actual, expected, 1e-5)) return null;
        return res.word;
    };

    if (lat.rank === 1) {
        const word1 = findTransWord(lat.t1);
        if (!word1) return null;
        const len2 = vLen2(lat.t1);
        const d1 = [lat.t1[0] / len2, lat.t1[1] / len2];
        return {
            mode: FAST_MODE_EUCLIDEAN_1D,
            sideCount: sides.length,
            origin,
            lattice: { rank: 1, origin, t1: lat.t1, t2: null, d1, d2: null, word1, word2: null },
            axes: [],
            powerWords: [word1],
            commutePairs: [],
            maxResidualSteps: DEFAULT_RESIDUAL_CAP,
        };
    }

    const word1 = findTransWord(lat.t1);
    const word2 = findTransWord(lat.t2);
    if (!word1 || !word2) return null;

    const det = vCross(lat.t1, lat.t2);
    const d1 = [ lat.t2[1] / det, -lat.t2[0] / det];
    const d2 = [-lat.t1[1] / det,  lat.t1[0] / det];

    return {
        mode: FAST_MODE_EUCLIDEAN_2D,
        sideCount: sides.length,
        origin,
        lattice: { rank: 2, origin, t1: lat.t1, t2: lat.t2, d1, d2, word1, word2 },
        axes: [],
        powerWords: [word1, word2],
        commutePairs: [[0, 1]],
        maxResidualSteps: DEFAULT_RESIDUAL_CAP,
    };
}

// ── Mobius element eigen-analysis (Elliptic & Loxodromic/Hyperbolic) ─────────

/**
 * Analyze an orientation-preserving Mobius map T (det = 1, anti = false).
 * Returns fixed points (z1, z2, z2Inf) and exact complex multiplier lambda
 * such that C(T(z)) = lambda * C(z), where C(z) = z - z1 (if z2Inf) or
 * C(z) = (z - z1)/(z - z2) (if both finite).
 */
function analyzeMobiusElement(T) {
    if (T.anti) return null;
    const [a, b, c, d] = T.m;
    const cMag = cAbs(c);
    const scale = Math.max(1, cAbs(a), cAbs(d));

    if (cMag < 1e-10 * scale) {
        // Affine: z -> lam * z + shift
        const lam = cDiv(a, d);
        const shift = cDiv(b, d);
        const oneMinusLam = cSub([1, 0], lam);
        if (cAbs(oneMinusLam) < 1e-9) {
            if (cAbs(shift) < 1e-9) return { kind: 'identity' };
            return { kind: 'translation', tau: shift };
        }
        const z1 = cDiv(shift, oneMinusLam);
        const ell = Math.log(cAbs(lam));
        const phi = cArg(lam);
        if (Math.abs(ell) < 1e-7) {
            return { kind: 'elliptic', z2Inf: true, z1, z2: [0, 0], ell: 0, phi };
        }
        return { kind: 'loxodromic', z2Inf: true, z1, z2: [0, 0], ell, phi };
    }

    // Quadratic c z^2 + (d - a) z - b = 0; disc = (a - d)^2 + 4bc = (a + d)^2 - 4
    const ad = cSub(a, d);
    const disc = cAdd(cMul(ad, ad), cMul([4, 0], cMul(b, c)));
    const twoC = [2 * c[0], 2 * c[1]];
    if (cAbs(disc) < 1e-8 * scale * scale) {
        const z0 = cDiv(ad, twoC);
        const tr = cAdd(a, d);
        // Normalize trace sign so s*(a + d) = +2 => 1/(T(z) - z0) = 1/(z - z0) + s*c
        const trLen = cAbs(tr) || 1;
        const s = [tr[0] / trLen, tr[1] / trLen];
        const tau = cMul(s, c);
        return { kind: 'parabolic', z0, tau };
    }
    const sq = cSqrt(disc);
    const z1 = cDiv(cAdd(ad, sq), twoC);
    const z2 = cDiv(cSub(ad, sq), twoC);

    if (cAbs(cSub(z1, z2)) < 1e-7 * (1 + cAbs(z1))) {
        const z0 = cDiv(ad, twoC);
        const tr = cAdd(a, d);
        const trLen = cAbs(tr) || 1;
        const s = [tr[0] / trLen, tr[1] / trLen];
        const tau = cMul(s, c);
        return { kind: 'parabolic', z0, tau };
    }

    // Exact multiplier at z1: lambda = T'(z1) = 1 / (c*z1 + d)^2
    const den1 = cAdd(cMul(c, z1), d);
    const lam = cDiv([1, 0], cMul(den1, den1));
    const r = cAbs(lam);
    if (!(r > 0) || !Number.isFinite(r)) return null;
    const ell = Math.log(r);
    const phi = cArg(lam);

    if (Math.abs(ell) < 1e-6) {
        return { kind: 'elliptic', z2Inf: false, z1, z2, ell: 0, phi };
    }
    return { kind: 'loxodromic', z2Inf: false, z1, z2, ell, phi };
}

function exactEllipticOrder(phi) {
    const absPhi = Math.abs(phi);
    if (absPhi < 1e-7) return 0;
    const turn = absPhi / TWO_PI;
    const n = Math.round(1 / turn);
    if (n >= 3 && n <= MAX_ELLIPTIC_ORDER && Math.abs(absPhi - TWO_PI / n) < 1e-4 * (TWO_PI / n)) {
        return n;
    }
    return 0;
}

function verifyAxisFormula(T, axis, testPoint) {
    const expected = applyMap(T, testPoint);
    if (!expected) return false;
    const actual = applyAxisPower(axis, testPoint, 1.0, 1);
    if (!actual || !Number.isFinite(actual.p[0]) || !Number.isFinite(actual.p[1])) return false;
    const tol = 1e-5 * (1 + cAbs(expected.p));
    return Math.hypot(actual.p[0] - expected.p[0], actual.p[1] - expected.p[1]) < tol;
}

function preservesFixedPair(map, z1, z2, z2Inf) {
    const tol = 1e-4 * (1 + cAbs(z1) + (z2Inf ? 0 : cAbs(z2)));
    if (z2Inf) {
        const [a, , c, d] = map.m;
        const scale = Math.max(1, cAbs(a), cAbs(c), cAbs(d));
        // Fixes z1 and infinity: affine (c == 0) with map(z1) == z1
        const p1 = applyMap(map, z1);
        const fixes = !!p1 && cAbs(cSub(p1.p, z1)) < tol && cAbs(c) < 1e-7 * scale;
        // Swaps z1 <-> infinity (e.g. centered spherical nx, n*, *22n, 2*n, 22n):
        // pole at z1 (c*z1' + d == 0) and map(infinity) = a/c == z1
        let swaps = false;
        if (cAbs(c) > 1e-7 * scale) {
            const z1p = map.anti ? cConj(z1) : z1;
            const poleErr = cAbs(cAdd(cMul(c, z1p), d));
            const infImg = cDiv(a, c);
            swaps = poleErr < tol * cAbs(c) && cAbs(cSub(infImg, z1)) < tol;
        }
        return fixes || swaps;
    }
    const p1 = applyMap(map, z1);
    const p2 = applyMap(map, z2);
    if (!p1 || !p2) return false;
    const fixes = cAbs(cSub(p1.p, z1)) < tol && cAbs(cSub(p2.p, z2)) < tol;
    const swaps = cAbs(cSub(p1.p, z2)) < tol && cAbs(cSub(p2.p, z1)) < tol;
    return fixes || swaps;
}

function buildSphericalEllipticPlan(sides, origin, requireElementary = false) {
    // Search single pairings r_g, squares r_g^2 (catches nx rotoreflections),
    // and adjacent pairs r_j o r_i (catches reflection dihedral groups *nn, *22n, 2*n)
    const candidates = [];
    for (let g = 0; g < sides.length; g++) {
        candidates.push({ word: [g], map: sides[g].map });
        candidates.push({ word: [g, g], map: composeMaps(sides[g].map, sides[g].map) });
    }
    for (let i = 0; i < sides.length; i++) {
        for (let j = i + 1; j < sides.length; j++) {
            candidates.push({ word: [i, j], map: composeMaps(sides[j].map, sides[i].map) });
        }
    }

    let best = null;
    for (const cand of candidates) {
        const info = analyzeMobiusElement(cand.map);
        if (!info || info.kind !== 'elliptic') continue;
        const order = exactEllipticOrder(info.phi);
        if (order < 3) continue;
        if (requireElementary && !sides.every(s => preservesFixedPair(s.map, info.z1, info.z2, info.z2Inf))) {
            continue;
        }
        // Prefer highest order, then shortest word
        if (!best || order > best.order || (order === best.order && cand.word.length < best.word.length)) {
            best = { ...info, order, word: cand.word, map: cand.map };
        }
    }
    if (!best) return null;

    // Ensure phi > 0 when both fixed points are finite (swap z1 <-> z2 flips sign of phi)
    let { z1, z2, z2Inf, phi } = best;
    if (!z2Inf && phi < 0) {
        const tmp = z1; z1 = z2; z2 = tmp;
        phi = -phi;
    }

    // Compute reference angle theta0 of origin in C(z)
    let refVal;
    if (z2Inf) {
        const u = [origin[0] - z1[0], origin[1] - z1[1]];
        if (cAbs(u) < 1e-9) return null;
        refVal = Math.atan2(u[1], u[0]);
    } else {
        const u = [origin[0] - z1[0], origin[1] - z1[1]];
        const v = [origin[0] - z2[0], origin[1] - z2[1]];
        if (cAbs(u) < 1e-9 || cAbs(v) < 1e-9) return null;
        refVal = Math.atan2(u[1] * v[0] - u[0] * v[1], u[0] * v[0] + u[1] * v[1]);
    }

    const axis = {
        kind: AXIS_ELLIPTIC,
        z2Inf,
        z1,
        z2,
        ell: 0,
        phi,
        order: best.order,
        refVal,
        word: best.word,
    };

    if (!verifyAxisFormula(best.map, axis, origin)) return null;

    return {
        mode: FAST_MODE_SPHERICAL_ELLIPTIC,
        sideCount: sides.length,
        origin,
        lattice: null,
        axes: [axis],
        powerWords: [best.word],
        commutePairs: [],
        maxResidualSteps: DEFAULT_RESIDUAL_CAP,
    };
}

function sameFixedPointPair(a, b) {
    if (a.z2Inf !== b.z2Inf) return false;
    if (a.z2Inf) {
        return cAbs(cSub(a.z1, b.z1)) < 1e-4 * (1 + cAbs(a.z1));
    }
    const tol = 1e-4 * (1 + cAbs(a.z1) + cAbs(a.z2));
    const direct  = cAbs(cSub(a.z1, b.z1)) < tol && cAbs(cSub(a.z2, b.z2)) < tol;
    const swapped = cAbs(cSub(a.z1, b.z2)) < tol && cAbs(cSub(a.z2, b.z1)) < tol;
    return direct || swapped;
}

function buildCyclicLoxodromicPlan(sides, origin) {
    // Detect rank-1 loxodromic/hyperbolic groups (Group_Cyclic, including finiteFP
    // and Jorgensen hexagonal Dirichlet domains): all pairings are orientation-preserving
    // loxodromic/hyperbolic sharing the same pair of fixed points.
    const analyzed = [];
    for (let g = 0; g < sides.length; g++) {
        const info = analyzeMobiusElement(sides[g].map);
        if (!info || info.kind !== 'loxodromic') return null;
        analyzed.push({ ...info, word: [g], map: sides[g].map });
    }
    if (analyzed.length === 0) return null;

    const first = analyzed[0];
    for (let i = 1; i < analyzed.length; i++) {
        if (!sameFixedPointPair(first, analyzed[i])) return null;
    }

    // Choose the generator with smallest |ell| > 0 (preferring ell > 0 if z2Inf)
    let best = null;
    for (const item of analyzed) {
        const absEll = Math.abs(item.ell);
        if (absEll < 1e-6) continue;
        if (!best || absEll < Math.abs(best.ell) - 1e-7 ||
            (Math.abs(absEll - Math.abs(best.ell)) <= 1e-7 && item.ell > best.ell)) {
            best = item;
        }
    }
    if (!best) return null;

    let { z1, z2, z2Inf, ell, phi, word, map } = best;
    if (ell < 0) {
        if (!z2Inf) {
            // Swap fixed points to invert C -> 1/C, making ell > 0 with the same word
            const tmp = z1; z1 = z2; z2 = tmp;
            ell = -ell;
            phi = -phi;
        } else {
            // Look for partner side with ell > 0 (the inverse side of the annulus)
            const posPartner = analyzed.find(it => it.ell > 0 && Math.abs(it.ell + ell) < 1e-5 * Math.abs(ell));
            if (posPartner) {
                ({ z1, z2, z2Inf, ell, phi, word, map } = posPartner);
            }
        }
    }
    if (Math.abs(ell) < 1e-6) return null;

    // Reference log|C(origin)|
    let refVal;
    if (z2Inf) {
        const r = Math.hypot(origin[0] - z1[0], origin[1] - z1[1]);
        if (!(r > 1e-12)) return null;
        refVal = Math.log(r);
    } else {
        const r1 = Math.hypot(origin[0] - z1[0], origin[1] - z1[1]);
        const r2 = Math.hypot(origin[0] - z2[0], origin[1] - z2[1]);
        if (!(r1 > 1e-12 && r2 > 1e-12)) return null;
        refVal = Math.log(r1 / r2);
    }

    const axis = {
        kind: AXIS_LOXODROMIC,
        z2Inf,
        z1,
        z2,
        ell,
        phi,
        order: 0,
        refVal,
        word,
    };

    if (!verifyAxisFormula(map, axis, origin)) return null;

    return {
        mode: FAST_MODE_KLEINIAN_CYCLIC,
        sideCount: sides.length,
        origin,
        lattice: null,
        axes: [axis],
        powerWords: [word],
        commutePairs: [],
        maxResidualSteps: DEFAULT_RESIDUAL_CAP,
    };
}

// ── Phase 2: Hyperbolic (Fuchsian Disk & Half-Plane) 2-Ring + Cusp Planner ───

const HYP_RING0_K = 64;
const HYP_RING1_K = 256;
const MAX_HYP_AXES = 6;
const MIN_HYP_ELLIPTIC_ORDER = 8;

function clampNum(x, lo, hi) {
    return x < lo ? lo : (x > hi ? hi : x);
}

/**
 * Detect whether a planar group is a hyperbolic (Fuchsian) group in either the
 * disk model (|z - c| = r) or the half-plane model (n . z = d, e.g. UHP y = 0).
 * Keeps GroupGeometry.js's existing return contract untouched.
 */
function detectHyperbolicModel(group, sides, geom) {
    const FIT_TOL = 1e-4;

    // 1. Round-circle disk model from groupGeometry (or domainAbsolute for hasR domains
    //    where the absolute circle itself is listed as a reflection side)
    const diskGeom = geom.kind === 'hyperbolic' ? geom : domainAbsolute(group.getFundDomain());
    if (diskGeom.kind === 'hyperbolic') {
        const c = diskGeom.c, r = diskGeom.r;
        // Verify every side pairing preserves the absolute circle
        const testPts = [0, 1.1, 2.3, 3.7, 5.1].map(a => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
        let circlePreserved = true;
        for (const s of sides) {
            let okPts = 0;
            for (const q of testPts) {
                const img = applyMap(s.map, q);
                if (!img) continue;
                const rad = Math.hypot(img.p[0] - c[0], img.p[1] - c[1]);
                if (Math.abs(rad - r) > 5e-4 * Math.max(1, r)) { circlePreserved = false; break; }
                okPts++;
            }
            if (!circlePreserved || okPts < 3) { circlePreserved = false; break; }
        }
        if (circlePreserved) {
            let hasRSideIdx = -1;
            for (let g = 0; g < sides.length; g++) {
                const sp = sides[g].splane;
                if (sp.type === SPLANE_SPHERE && sides[g].bounds.length === 0) {
                    const v = sp.v;
                    if (Math.hypot(v[0] - c[0], v[1] - c[1]) < FIT_TOL * Math.max(1, r) &&
                        Math.abs(Math.abs(v[3]) - r) < FIT_TOL * Math.max(1, r)) {
                        hasRSideIdx = g;
                        break;
                    }
                }
            }
            return { kind: 'disk', c: [c[0], c[1]], r, hasRSideIdx };
        }
    }

    // 2. Half-plane hyperbolic model (all circle centers collinear on a line L,
    //    all line splanes perpendicular to L, except optional absolute-line hasR side)
    const allSplanes = [];
    const circles = [];
    const planes = [];
    for (const s of sides) {
        allSplanes.push(s.splane);
        if (s.splane.type === SPLANE_SPHERE) circles.push(s.splane);
        else if (s.splane.type === SPLANE_PLANE) planes.push(s.splane);
        for (const r of s.refs) {
            allSplanes.push(r);
            if (r.type === SPLANE_SPHERE) circles.push(r);
            else if (r.type === SPLANE_PLANE) planes.push(r);
        }
    }
    if (circles.length === 0) return null;

    const candidates = [];

    // Candidate A: PCA line through all circle centers
    let mx = 0, my = 0;
    for (const sp of circles) { mx += sp.v[0]; my += sp.v[1]; }
    mx /= circles.length;
    my /= circles.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const sp of circles) {
        const dx = sp.v[0] - mx, dy = sp.v[1] - my;
        sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    const trace = sxx + syy;
    if (trace > 1e-10) {
        // Principal direction (largest eigenvector); normal is perpendicular
        const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        const nx = -Math.sin(theta), ny = Math.cos(theta);
        candidates.push({ n: [nx, ny], d: nx * mx + ny * my });
    } else if (planes.length > 0) {
        // All circle centers coincide at (mx, my); try normal perpendicular to first plane side
        const v = planes[0].v;
        const l = Math.hypot(v[0], v[1]) || 1;
        const nx = -v[1] / l, ny = v[0] / l;
        candidates.push({ n: [nx, ny], d: nx * mx + ny * my });
    }

    // Candidate B: any plane side itself (in case the absolute line is a hasR side)
    for (const s of sides) {
        if (s.splane.type === SPLANE_PLANE) {
            const v = s.splane.v;
            const l = Math.hypot(v[0], v[1]);
            if (l > 0) candidates.push({ n: [v[0] / l, v[1] / l], d: v[3] / l });
        }
    }

    const scaleS = Math.max(1, ...circles.map(sp => Math.abs(sp.v[3])));
    for (const cand of candidates) {
        const [nx, ny] = cand.n;
        const dL = cand.d;
        let ok = true;
        for (const sp of circles) {
            const err = Math.abs(nx * sp.v[0] + ny * sp.v[1] - dL);
            if (err > FIT_TOL * Math.max(1, Math.abs(sp.v[3]), Math.hypot(sp.v[0], sp.v[1]))) {
                ok = false;
                break;
            }
        }
        if (!ok) continue;

        for (const sp of planes) {
            const v = sp.v;
            const l = Math.hypot(v[0], v[1]) || 1;
            const px = v[0] / l, py = v[1] / l, pd = v[3] / l;
            const dot = Math.abs(nx * px + ny * py);
            if (dot <= FIT_TOL) continue; // perpendicular to L
            // Otherwise must coincide with L itself
            const sameSign = (nx * px + ny * py) >= 0 ? 1 : -1;
            const lineErr = Math.hypot(px - sameSign * nx, py - sameSign * ny) + Math.abs(pd - sameSign * dL) / scaleS;
            if (lineErr > 2 * FIT_TOL) { ok = false; break; }
        }
        if (!ok) continue;

        // Verify every side pairing maps line L to line L
        const ex = ny, ey = -nx;
        const base = [nx * dL, ny * dL];
        const linePts = [-1.7, -0.5, 0.2, 0.9, 2.1].map(t => [base[0] + t * scaleS * ex, base[1] + t * scaleS * ey]);
        for (const s of sides) {
            let finiteOk = 0;
            for (const q of linePts) {
                const img = applyMap(s.map, q);
                if (!img) continue;
                const mag = Math.hypot(img.p[0], img.p[1]);
                if (mag > 1e6 * scaleS) continue; // sent near infinity
                const err = Math.abs(nx * img.p[0] + ny * img.p[1] - dL);
                if (err > 5e-4 * Math.max(1, scaleS, mag)) { ok = false; break; }
                finiteOk++;
            }
            if (!ok || finiteOk < 3) { ok = false; break; }
        }
        if (!ok) continue;

        let hasRSideIdx = -1;
        for (let g = 0; g < sides.length; g++) {
            const sp = sides[g].splane;
            if (sp.type === SPLANE_PLANE && sides[g].bounds.length === 0) {
                const v = sp.v;
                const l = Math.hypot(v[0], v[1]) || 1;
                const px = v[0] / l, py = v[1] / l, pd = v[3] / l;
                const sameSign = (nx * px + ny * py) >= 0 ? 1 : -1;
                const lineErr = Math.hypot(px - sameSign * nx, py - sameSign * ny) + Math.abs(pd - sameSign * dL) / scaleS;
                if (lineErr <= 2 * FIT_TOL) { hasRSideIdx = g; break; }
            }
        }
        return { kind: 'halfplane', n: [nx, ny], d: dL, hasRSideIdx };
    }

    return null;
}

/**
 * Find a strictly interior point well inside the hyperbolic fundamental domain
 * and safely away from the absolute boundary (and away from ideal cusps).
 */
function findHyperbolicCenter(model, sides, fallbackOrigin) {
    const probes = [];
    if (fallbackOrigin) probes.push(fallbackOrigin);

    if (model.kind === 'disk') {
        const [cx, cy] = model.c;
        const R = model.r;
        probes.push([cx, cy]);
        for (let i = 0; i < 32; i++) {
            const th = i * 2.399963229728653;
            const rr = R * (0.08 + 0.72 * ((i + 0.5) / 32));
            probes.push([cx + rr * Math.cos(th), cy + rr * Math.sin(th)]);
        }
        const candidates = [];
        for (const p of probes) {
            if (interiorMargin(sides, p) > 1e-6) {
                candidates.push(p);
            } else {
                const res = standardFoldPoint(sides, p, 150);
                if (res.inDomain && interiorMargin(sides, res.p) > 1e-6) candidates.push(res.p);
            }
        }
        let bestIn = null, bestInScore = -Infinity;
        let bestOut = null, bestOutScore = -Infinity;
        for (const p of candidates) {
            const m = interiorMargin(sides, p);
            if (!(m > 1e-6)) continue;
            const dist = Math.hypot(p[0] - cx, p[1] - cy);
            const rad = dist / R;
            if (Math.abs(rad - 1) < 1e-3) continue;
            if (rad < 1) {
                const gap = 1 - rad;
                const score = Math.min(m / (R * Math.max(0.05, gap)), 1.5) * Math.pow(gap, 0.35);
                if (score > bestInScore) { bestInScore = score; bestIn = p; }
            } else {
                const gap = 1 - 1 / rad;
                const score = Math.min(m / (R * rad * Math.max(0.05, gap)), 1.5) * Math.pow(gap, 0.35);
                if (score > bestOutScore) { bestOutScore = score; bestOut = p; }
            }
        }
        if (bestIn) return { origin: bestIn, model };
        if (bestOut) return { origin: bestOut, model };
        return null;
    }

    // Half-plane model
    const [nx, ny] = model.n;
    const dL = model.d;
    const ex = ny, ey = -nx;
    const radii = sides.filter(s => s.splane.type === SPLANE_SPHERE).map(s => Math.abs(s.splane.v[3]));
    radii.sort((a, b) => a - b);
    const S = radii.length ? Math.max(1e-3, radii[Math.floor(radii.length / 2)]) : 1.0;

    // Reference tangent span along L from circle centers
    const ts = sides.filter(s => s.splane.type === SPLANE_SPHERE).map(s => ex * s.splane.v[0] + ey * s.splane.v[1]);
    const tMid = ts.length ? 0.5 * (Math.min(...ts) + Math.max(...ts)) : 0;
    const tSpan = ts.length ? Math.max(S, Math.max(...ts) - Math.min(...ts)) : S;

    const base = [nx * dL + ex * tMid, ny * dL + ey * tMid];
    for (const sign of [1, -1]) {
        for (const hFrac of [0.2, 0.5, 0.9, 1.5]) {
            for (const xFrac of [-0.6, -0.2, 0.0, 0.2, 0.6]) {
                probes.push([
                    base[0] + xFrac * tSpan * ex + sign * hFrac * S * nx,
                    base[1] + xFrac * tSpan * ey + sign * hFrac * S * ny,
                ]);
            }
        }
    }

    const candidates = [];
    for (const p of probes) {
        if (interiorMargin(sides, p) > 1e-6) {
            candidates.push(p);
        } else {
            const res = standardFoldPoint(sides, p, 150);
            if (res.inDomain && interiorMargin(sides, res.p) > 1e-6) candidates.push(res.p);
        }
    }

    let bestPos = null, bestPosScore = -Infinity;
    let bestNeg = null, bestNegScore = -Infinity;
    for (const p of candidates) {
        const m = interiorMargin(sides, p);
        if (!(m > 1e-6)) continue;
        const h = nx * p[0] + ny * p[1] - dL;
        const ah = Math.abs(h);
        if (ah < 1e-3 * S) continue;
        const score = Math.min(m / ah, 1.5) / (1 + 0.35 * Math.abs(Math.log(Math.max(1e-4, ah / S))));
        if (h > 0) {
            if (score > bestPosScore) { bestPosScore = score; bestPos = p; }
        } else {
            if (score > bestNegScore) { bestNegScore = score; bestNeg = p; }
        }
    }
    if (bestPos) return { origin: bestPos, model };
    if (bestNeg) {
        return {
            origin: bestNeg,
            model: { ...model, n: [-nx, -ny], d: -dL },
        };
    }
    return null;
}

/**
 * Build normalizing orientation-preserving Mobius map N (det = 1) sending
 * origin -> 0 and the absolute boundary to |w| = 1, with origin's side -> |w| < 1.
 */
function buildHyperbolicNormMap(model, origin) {
    let rawM;
    if (model.kind === 'disk') {
        const c = model.c, R = model.r;
        const u0 = [(origin[0] - c[0]) / R, (origin[1] - c[1]) / R];
        const u0_2 = u0[0] * u0[0] + u0[1] * u0[1];
        if (u0_2 < 1) {
            // N(z) = (z - origin) / (-conj(u0) * z + (R + conj(u0) * c))
            const cu0 = cConj(u0);
            rawM = [
                [1, 0],
                cNeg(origin),
                cNeg(cu0),
                cAdd([R, 0], cMul(cu0, c)),
            ];
        } else {
            // Exterior domain: v0 = 1/u0 (|v0| < 1), N(z) = (-v0*z + (R + v0*c)) / (z - (c + R*conj(v0)))
            const v0 = cDiv([1, 0], u0);
            const cv0 = cConj(v0);
            rawM = [
                cNeg(v0),
                cAdd([R, 0], cMul(v0, c)),
                [1, 0],
                cNeg(cAdd(c, [R * cv0[0], R * cv0[1]])),
            ];
        }
    } else {
        // Half-plane: N(z) = (z - origin) / (z - origin*), where origin* is mirror across L
        const [nx, ny] = model.n;
        const h0 = nx * origin[0] + ny * origin[1] - model.d;
        const oStar = [origin[0] - 2 * h0 * nx, origin[1] - 2 * h0 * ny];
        rawM = [
            [1, 0],
            cNeg(origin),
            [1, 0],
            cNeg(oStar),
        ];
    }
    const N = { m: matNormalize(rawM), anti: false };
    const Ninv = invertMap(N);
    const isIdentityN = mapsClose(N, IDENTITY_MAP, 1e-6);

    // Self-check origin -> 0
    const w0 = applyMap(N, origin);
    const z0 = applyMap(Ninv, [0, 0]);
    if (!w0 || !z0 || cAbs(w0.p) > 1e-7 || cAbs(cSub(z0.p, origin)) > 1e-6 * (1 + cAbs(origin))) {
        return null;
    }
    return { N, Ninv, isIdentityN };
}

/**
 * Apply a canonical unit-disk Blaschke isometry:
 *   w_next = e^{i psi} * (w' - q) / (1 - conj(q) * w'),  w' = anti ? conj(w) : w
 */
function applyBlaschke(bin, w, scale) {
    const wx = w[0], wy = bin.anti ? -w[1] : w[1];
    const numx = wx - bin.q[0], numy = wy - bin.q[1];
    const denx = 1 - (bin.q[0] * wx + bin.q[1] * wy);
    const deny = -(bin.q[0] * wy - bin.q[1] * wx);
    const d2 = denx * denx + deny * deny;
    if (!(d2 > 1e-12)) return null;
    const rx = (numx * denx + numy * deny) / d2;
    const ry = (numy * denx - numx * deny) / d2;
    const ox = bin.cosPsi * rx - bin.sinPsi * ry;
    const oy = bin.sinPsi * rx + bin.cosPsi * ry;
    if (!Number.isFinite(ox) || !Number.isFinite(oy)) return null;
    return { p: [ox, oy], scale: scale * bin.oneMinusQ2 / d2 };
}

function diskR2Eff(N, isIdentityN, p) {
    const w = isIdentityN ? p : (applyMap(N, p)?.p || null);
    if (!w) return 1.0;
    const r2 = w[0] * w[0] + w[1] * w[1];
    if (!Number.isFinite(r2)) return 1.0;
    return r2 > 1.0 ? 1.0 / r2 : r2;
}

/**
 * Extract parabolic cusp axes (AXIS_TRANSLATION / AXIS_PARABOLIC) and high-order
 * elliptic cone axes (AXIS_ELLIPTIC, order >= MIN_HYP_ELLIPTIC_ORDER) on dF.
 */
function extractHyperbolicAxes(model, sides, origin, N) {
    const rawAxes = [];
    const candidates = [];

    for (let g = 0; g < sides.length; g++) {
        if (!sides[g].map.anti) {
            candidates.push({ word: [g], map: sides[g].map });
        }
    }
    for (let i = 0; i < sides.length; i++) {
        for (let j = 0; j < sides.length; j++) {
            if (i === j) continue;
            if (sides[i].map.anti === sides[j].map.anti) {
                candidates.push({ word: [i, j], map: composeMaps(sides[j].map, sides[i].map) });
            }
        }
    }

    const onBoundary = (pt, word) => {
        const tol = 2e-3 * (1 + cAbs(pt));
        for (const s of sides) {
            if (crossesSide(s, pt, tol)) return false;
        }
        return word.some(g => Math.abs(sideDist(sides[g].splane, pt)) <= tol);
    };

    for (const cand of candidates) {
        const info = analyzeMobiusElement(cand.map);
        if (!info) continue;

        if (info.kind === 'translation' && model.kind === 'halfplane') {
            const tau = info.tau;
            const tau2 = tau[0] * tau[0] + tau[1] * tau[1];
            if (!(tau2 > 1e-10)) continue;
            // Must be parallel to the half-plane boundary line L
            if (Math.abs(model.n[0] * tau[0] + model.n[1] * tau[1]) > 1e-3 * Math.sqrt(tau2)) continue;
            // All generating sides should be planes perpendicular to L
            const allPerpPlanes = cand.word.every(g => {
                const sp = sides[g].splane;
                if (sp.type !== SPLANE_PLANE) return false;
                const l = Math.hypot(sp.v[0], sp.v[1]) || 1;
                return Math.abs(model.n[0] * sp.v[0] + model.n[1] * sp.v[1]) <= 1e-3 * l;
            });
            if (!allPerpPlanes) continue;
            const axis = {
                kind: AXIS_TRANSLATION,
                origin: origin.slice(),
                tau: tau.slice(),
                d1: [tau[0] / tau2, tau[1] / tau2],
                word: cand.word,
                priority: 0,
                mag: Math.sqrt(tau2),
            };
            if (verifyAxisFormula(cand.map, axis, origin)) rawAxes.push(axis);
            continue;
        }

        if (info.kind === 'parabolic') {
            const z0 = info.z0;
            const tau = info.tau;
            const tau2 = tau[0] * tau[0] + tau[1] * tau[1];
            if (!(tau2 > 1e-12) || !Number.isFinite(z0[0]) || !Number.isFinite(z0[1])) continue;
            // z0 must lie on the absolute boundary |N(z0)| == 1 and on dF
            const wZ0 = applyMap(N, z0);
            if (!wZ0 || Math.abs(cAbs(wZ0.p) - 1) > 2e-3) continue;
            if (!onBoundary(z0, cand.word)) continue;
            const dz = cSub(origin, z0);
            const dz2 = dz[0] * dz[0] + dz[1] * dz[1];
            if (!(dz2 > 1e-12)) continue;
            const u0 = [dz[0] / dz2, -dz[1] / dz2];
            const invTau2 = 1 / tau2;
            const refProj = (tau[0] * u0[0] + tau[1] * u0[1]) * invTau2;
            const axis = {
                kind: AXIS_PARABOLIC,
                z0: z0.slice(),
                tau: tau.slice(),
                refProj,
                invTau2,
                word: cand.word,
                priority: 1,
                mag: Math.sqrt(tau2),
            };
            if (verifyAxisFormula(cand.map, axis, origin)) rawAxes.push(axis);
            continue;
        }

        if (info.kind === 'elliptic') {
            const order = exactEllipticOrder(info.phi);
            if (order < MIN_HYP_ELLIPTIC_ORDER) continue;
            let { z1, z2, z2Inf, phi } = info;
            if (!z2Inf) {
                const w1 = applyMap(N, z1);
                const w2 = applyMap(N, z2);
                if (!w1 || !w2) continue;
                if (cAbs(w1.p) > 1 && cAbs(w2.p) < 1) {
                    const tmp = z1; z1 = z2; z2 = tmp;
                    phi = -phi;
                }
                const wIn = applyMap(N, z1);
                if (!wIn || cAbs(wIn.p) >= 1 - 1e-4) continue;
            }
            if (!onBoundary(z1, cand.word)) continue;
            let refVal;
            if (z2Inf) {
                const u = cSub(origin, z1);
                if (cAbs(u) < 1e-10) continue;
                refVal = Math.atan2(u[1], u[0]);
            } else {
                const u = cSub(origin, z1), v = cSub(origin, z2);
                if (cAbs(u) < 1e-10 || cAbs(v) < 1e-10) continue;
                refVal = Math.atan2(u[1] * v[0] - u[0] * v[1], u[0] * v[0] + u[1] * v[1]);
            }
            const axis = {
                kind: AXIS_ELLIPTIC,
                z2Inf,
                z1: z1.slice(),
                z2: z2.slice(),
                ell: 0,
                phi,
                order,
                refVal,
                word: cand.word,
                priority: 2,
                mag: Math.abs(phi),
            };
            if (verifyAxisFormula(cand.map, axis, origin)) rawAxes.push(axis);
        }
    }

    // Deduplicate by fixed point, keeping primitive generator (smallest mag, then shortest word)
    rawAxes.sort((a, b) => (a.priority - b.priority) || (a.mag - b.mag) || (a.word.length - b.word.length));
    const unique = [];
    for (const ax of rawAxes) {
        const dup = unique.some(u => {
            if (u.kind !== ax.kind) return false;
            if (ax.kind === AXIS_TRANSLATION) return true;
            const pA = ax.kind === AXIS_PARABOLIC ? ax.z0 : ax.z1;
            const pU = u.kind === AXIS_PARABOLIC ? u.z0 : u.z1;
            return Math.hypot(pA[0] - pU[0], pA[1] - pU[1]) < 2e-3 * (1 + Math.hypot(pU[0], pU[1]));
        });
        if (!dup) {
            unique.push(ax);
            if (unique.length >= MAX_HYP_AXES) break;
        }
    }
    return unique;
}

/**
 * Build Phase 2 Hyperbolic 2-Ring + Cusp/Elliptic FastFoldPlan.
 */
function buildHyperbolicRingPlan(group, sides, fallbackOrigin, geom) {
    const model = detectHyperbolicModel(group, sides, geom);
    if (!model) return null;

    const centered = findHyperbolicCenter(model, sides, fallbackOrigin);
    if (!centered) return null;
    const { origin } = centered;
    const normModel = centered.model;

    const norm = buildHyperbolicNormMap(normModel, origin);
    if (!norm) return null;
    const { N, Ninv, isIdentityN } = norm;

    // Validate hasRSideIdx if present
    let hasRSideIdx = normModel.hasRSideIdx;
    if (hasRSideIdx >= 0) {
        const extZ = applyMap(Ninv, [1.5, 0]);
        if (!extZ || !crossesSide(sides[hasRSideIdx], extZ.p)) {
            hasRSideIdx = -1;
        } else {
            const after = applyMap(sides[hasRSideIdx].map, extZ.p);
            const wAfter = after ? applyMap(N, after.p) : null;
            if (!wAfter || !(cAbs(wAfter.p) < 1 - 1e-4)) hasRSideIdx = -1;
        }
    }

    // Measure median hyperbolic radius D_med of F around w = 0 via 32 rays
    const rayDists = [];
    const nRays = 32;
    for (let i = 0; i < nRays; i++) {
        const th = (TWO_PI * i) / nRays;
        const cth = Math.cos(th), sth = Math.sin(th);
        let lo = 0, hi = 0.995;
        const pHi = applyMap(Ninv, [hi * cth, hi * sth]);
        if (!pHi || sides.every(s => !crossesSide(s, pHi.p))) continue; // funnel or cusp ray
        for (let b = 0; b < 10; b++) {
            const mid = 0.5 * (lo + hi);
            const pm = applyMap(Ninv, [mid * cth, mid * sth]);
            if (pm && sides.every(s => !crossesSide(s, pm.p))) lo = mid;
            else hi = mid;
        }
        const rEdge = 0.5 * (lo + hi);
        if (rEdge < 0.99) rayDists.push(2 * Math.atanh(rEdge));
    }
    rayDists.sort((a, b) => a - b);
    const Dmed = rayDists.length ? clampNum(rayDists[Math.floor(rayDists.length / 2)], 0.3, 3.0) : 1.0;

    // Adaptive 2-ring radii
    const R0 = clampNum(Dmed + 1.5, 1.8, 3.2);
    const R1 = clampNum(Math.max(R0 + 2.0, 4.5), 4.4, 5.0);
    const r0 = Math.tanh(0.5 * R0);
    const r1 = Math.tanh(0.5 * R1);
    const rSwitch2 = Math.tanh(0.5 * (R0 + 1.0)) ** 2;
    const rMin2 = Math.tanh(0.5 * Math.max(0.7, Dmed * 0.85)) ** 2;

    // Deduplicated macro-word table
    const macroWords = [];
    const wordCache = new Map();
    let hasRMacroPermIdx = -1;
    if (hasRSideIdx >= 0) {
        hasRMacroPermIdx = 0;
        macroWords.push([hasRSideIdx]);
        wordCache.set(String(hasRSideIdx), { macroPermIdx: 0, bin: null });
    }

    const emptyBin = () => ({ valid: false, q: [0, 0], cosPsi: 1, sinPsi: 0, oneMinusQ2: 0, anti: false, macroPermIdx: 0 });

    const buildRing = (K, rRing) => {
        const bins = new Array(K);
        let validCount = 0;
        for (let j = 0; j < K; j++) {
            const th0 = -Math.PI + (TWO_PI * (j + 0.5)) / K;
            let res = null;
            let sampleW = null;
            for (const dth of [0, 0.2 * TWO_PI / K]) {
                const th = th0 + dth;
                const w = [rRing * Math.cos(th), rRing * Math.sin(th)];
                const z = applyMap(Ninv, w);
                if (!z) continue;
                const f = standardFoldPoint(sides, z.p, 300);
                if (f.inDomain && f.word.length > 0) {
                    res = f;
                    sampleW = w;
                    break;
                }
            }
            if (!res) {
                bins[j] = emptyBin();
                continue;
            }
            const key = res.word.join(',');
            const cached = wordCache.get(key);
            if (cached && cached.bin) {
                bins[j] = cached.bin;
                validCount++;
                continue;
            }

            // Compute conjugated unit-disk Blaschke isometry N o M o N^-1
            const M = wordMap(sides, res.word);
            const Mt = composeMaps(N, composeMaps(M, Ninv));
            const [a, b, c, d] = Mt.m;
            const a2 = a[0] * a[0] + a[1] * a[1];
            const d2 = d[0] * d[0] + d[1] * d[1];
            if (!(a2 > 1e-12 && d2 > 1e-12)) {
                bins[j] = emptyBin();
                continue;
            }
            const q = cNeg(cDiv(b, a));
            const q2 = q[0] * q[0] + q[1] * q[1];
            const oneMinusQ2 = 1 - q2;
            const cd = cDiv(c, d);
            const isoErr = cAbs(cAdd(cd, cConj(q)));
            if (!(oneMinusQ2 > 1e-6) || isoErr > 1e-4) {
                bins[j] = emptyBin();
                continue;
            }
            const psi = cDiv(a, d);
            const psiL = cAbs(psi) || 1;
            const cosPsi = psi[0] / psiL, sinPsi = psi[1] / psiL;

            const macroPermIdx = cached ? cached.macroPermIdx : macroWords.length;
            const bin = {
                valid: true,
                q,
                cosPsi,
                sinPsi,
                oneMinusQ2,
                anti: Mt.anti,
                macroPermIdx,
            };

            // Verify Blaschke matches N(res.p) on sampleW
            const expectedW = applyMap(N, res.p);
            const actualW = applyBlaschke(bin, sampleW, 1.0);
            if (!expectedW || !actualW ||
                Math.hypot(actualW.p[0] - expectedW.p[0], actualW.p[1] - expectedW.p[1]) > 1e-4) {
                bins[j] = emptyBin();
                continue;
            }

            if (!cached) {
                macroWords.push(res.word);
                wordCache.set(key, { macroPermIdx, bin });
            } else {
                cached.bin = bin;
            }
            bins[j] = bin;
            validCount++;
        }
        return { bins, validCount };
    };

    const ring0Res = buildRing(HYP_RING0_K, r0);
    const ring1Res = buildRing(HYP_RING1_K, r1);
    const axes = extractHyperbolicAxes(normModel, sides, origin, N);

    if (ring0Res.validCount === 0 && ring1Res.validCount === 0 && axes.length === 0) {
        return null;
    }

    // Collect geometric relators & equivalent word pairs for validating hand-typed color perms
    const relatorWords = [];
    const equivWordPairs = [];
    for (let i = 0; i < sides.length && relatorWords.length < 16; i++) {
        const m2 = composeMaps(sides[i].map, sides[i].map);
        if (mapsClose(m2, IDENTITY_MAP, 1e-5)) {
            relatorWords.push([i, i]);
        }
        for (let j = i + 1; j < sides.length && relatorWords.length < 16; j++) {
            const prod = composeMaps(sides[j].map, sides[i].map);
            if (mapsClose(prod, IDENTITY_MAP, 1e-5)) {
                relatorWords.push([i, j]);
                continue;
            }
            // Short vertex cycles (r_j o r_i)^n == id for 2 <= n <= 12
            let acc = prod;
            for (let n = 2; n <= 12; n++) {
                acc = composeMaps(prod, acc);
                if (mapsClose(acc, IDENTITY_MAP, 1e-5)) {
                    const w = [];
                    for (let k = 0; k < n; k++) w.push(i, j);
                    relatorWords.push(w);
                    break;
                }
            }
        }
    }
    for (let s = 0; s < 6 && equivWordPairs.length < 8; s++) {
        const th = s * 1.04719755 + 0.17;
        const zProbe = applyMap(Ninv, [0.68 * Math.cos(th), 0.68 * Math.sin(th)]);
        if (!zProbe) continue;
        const fA = standardFoldPoint(sides, zProbe.p, 200);
        if (!fA.inDomain || fA.word.length === 0) continue;
        const gAlt = (fA.word[0] + 1) % sides.length;
        const pAlt = applyMap(sides[gAlt].map, zProbe.p);
        if (!pAlt) continue;
        const fB = standardFoldPoint(sides, pAlt.p, 200);
        if (!fB.inDomain) continue;
        const wB = [gAlt, ...fB.word];
        if (fA.word.join(',') !== wB.join(',') && mapsClose(wordMap(sides, fA.word), wordMap(sides, wB), 1e-5)) {
            equivWordPairs.push([fA.word, wB]);
        }
    }

    return {
        mode: FAST_MODE_HYPERBOLIC_RING,
        sideCount: sides.length,
        origin,
        lattice: null,
        axes,
        powerWords: axes.map(a => a.word),
        macroWords,
        commutePairs: [],
        relatorWords,
        equivWordPairs,
        maxResidualSteps: DEFAULT_RESIDUAL_CAP,
        hyperbolic: {
            modelKind: normModel.kind,
            N,
            Ninv,
            isIdentityN,
            hasRSideIdx,
            hasRMacroPermIdx,
            K0: HYP_RING0_K,
            K1: HYP_RING1_K,
            R0,
            R1,
            rMin2,
            rSwitch2,
            ring0: ring0Res.bins,
            ring1: ring1Res.bins,
        },
    };
}

// ── Phase 3: Kleinian & Polyhedral Spherical Hybrid (32x32x2 Atlas + Triggers + 2x2 Mobius) ──

const ATLAS_SIZE = 32;
const ATLAS_DEPTH = 5; // 2^5 = 32
const MAX_ATLAS_PALETTE = 512;
const MAX_HYBRID_SIDES = 32;
const ATLAS_NODE_MAX_STEPS = 24;

function minSideDistDisk(sp, D) {
    const v = sp.v;
    if (sp.type === SPLANE_PLANE) {
        return D.c[0] * v[0] + D.c[1] * v[1] - v[3] - D.r;
    }
    if (sp.type === SPLANE_SPHERE) {
        const distC = Math.hypot(D.c[0] - v[0], D.c[1] - v[1]);
        const R = Math.abs(v[3]);
        return v[3] > 0 ? (distC - D.r - R) : (R - (distC + D.r));
    }
    return 1;
}

function maxSideDistDisk(sp, D) {
    const v = sp.v;
    if (sp.type === SPLANE_PLANE) {
        return D.c[0] * v[0] + D.c[1] * v[1] - v[3] + D.r;
    }
    if (sp.type === SPLANE_SPHERE) {
        const distC = Math.hypot(D.c[0] - v[0], D.c[1] - v[1]);
        const R = Math.abs(v[3]);
        return v[3] > 0 ? (distC + D.r - R) : (R - Math.max(0, distC - D.r));
    }
    return 1;
}

function diskAllOutsideSide(side, D, margin) {
    if (!(minSideDistDisk(side.splane, D) > margin)) return false;
    for (const b of side.bounds) {
        if (!(minSideDistDisk(b, D) > margin)) return false;
    }
    return true;
}

function diskSideInactive(side, D, margin) {
    if (maxSideDistDisk(side.splane, D) < -margin) return true;
    for (const b of side.bounds) {
        if (maxSideDistDisk(b, D) < -margin) return true;
    }
    return false;
}

/**
 * Exact Mobius image of a Euclidean disk D = { c, r } under normalized map M (det = 1).
 * Returns null if D approaches the pole of M or overflows.
 */
function mapDiskExact(M, D) {
    const [a, b, c, d] = M.m;
    const cMag = cAbs(c);
    const scale = Math.max(1, cAbs(a), cAbs(d));
    if (cMag < 1e-12 * scale) {
        const img = applyMap(M, D.c);
        if (!img) return null;
        const rNew = D.r * Math.sqrt(img.scale);
        if (!Number.isFinite(rNew) || rNew > 1e6) return null;
        return { c: img.p, r: rNew };
    }
    const zc = M.anti ? [D.c[0], -D.c[1]] : [D.c[0], D.c[1]];
    const zPole = cNeg(cDiv(d, c));
    const uc = cSub(zc, zPole);
    const dp = cAbs(uc);
    if (!(dp > D.r * 1.03 + 1e-9)) return null;
    const denom = dp * dp - D.r * D.r;
    if (!(denom > 1e-24)) return null;
    const invC = [uc[0] / denom, -uc[1] / denom];
    const c2 = cMul(c, c);
    const c2Mag = cAbs(c2);
    if (!(c2Mag > 1e-24)) return null;
    const newC = cSub(cDiv(a, c), cDiv(invC, c2));
    const newR = (D.r / denom) / c2Mag;
    if (!Number.isFinite(newC[0]) || !Number.isFinite(newC[1]) || !Number.isFinite(newR) || newR > 1e6) {
        return null;
    }
    return { c: newC, r: newR };
}

/**
 * Exact greedy disk fold: repeatedly applies the first active side that EVERY point
 * in disk D strictly crosses (stopping cleanly if D straddles any active wall or lands
 * 100% strictly inside F).
 */
function foldDiskGreedy(sides, D0, maxSteps) {
    let D = D0;
    const word = [];
    let terminal = false;
    for (let step = 0; step < maxSteps; step++) {
        const margin = 1e-4 * (1 + Math.hypot(D.c[0], D.c[1]) + D.r);
        let chosen = -1;
        let straddled = false;
        for (let g = 0; g < sides.length; g++) {
            if (diskSideInactive(sides[g], D, margin)) continue;
            if (diskAllOutsideSide(sides[g], D, margin)) {
                chosen = g;
                break;
            }
            straddled = true;
            break;
        }
        if (chosen < 0) {
            if (!straddled) terminal = true;
            break;
        }
        const nextD = mapDiskExact(sides[chosen].map, D);
        if (!nextD) break;
        word.push(chosen);
        D = nextD;
    }
    // Check if the disk landed strictly inside F on the last step
    if (!terminal && word.length > 0) {
        const margin = 1e-4 * (1 + Math.hypot(D.c[0], D.c[1]) + D.r);
        if (sides.every(s => diskSideInactive(s, D, margin))) {
            terminal = true;
        }
    }
    return { word, D, terminal };
}

/**
 * Extract safe non-overshooting single-side power trigger for side g:
 *   - AXIS_TRANSLATION: side g is a plane, r_g(z) = z + tau pushing inward
 *   - AXIS_PARABOLIC:   z0 lies on side g, r_g pushes inward in u = 1/(z - z0) half-plane
 *   - AXIS_LOXODROMIC:  repelling z1 strictly outside side g, z2 strictly inside side g
 */
function extractSideTrigger(side, sides, origin) {
    if (side.bounds.length > 0 || side.map.anti) return null;
    const info = analyzeMobiusElement(side.map);
    if (!info) return null;
    const sp = side.splane;

    if (info.kind === 'translation' && sp.type === SPLANE_PLANE) {
        const tau = info.tau;
        const tauMag = cAbs(tau);
        if (!(tauMag > 1e-8)) return null;
        const nx = sp.v[0], ny = sp.v[1], dWall = sp.v[3];
        const stepN = -(nx * tau[0] + ny * tau[1]);
        if (!(stepN > 1e-4 * tauMag)) return null;
        const axis = {
            kind: AXIS_TRANSLATION,
            sideIdx: side.index,
            origin: origin.slice(),
            tau: tau.slice(),
            d1: [nx / stepN, ny / stepN],
            projMin: dWall / stepN,
            word: [side.index],
        };
        if (!verifyAxisFormula(side.map, axis, origin)) return null;
        return axis;
    }

    if (info.kind === 'parabolic') {
        const z0 = info.z0, tau = info.tau;
        const tauMag = cAbs(tau);
        if (!(tauMag > 1e-8) || !Number.isFinite(z0[0]) || !Number.isFinite(z0[1])) return null;
        // z0 must lie on side g's circle or line so side g maps to a straight line in u = 1/(z - z0)
        if (Math.abs(sideDist(sp, z0)) > 2e-3 * (1 + cAbs(z0))) return null;

        // Sample boundary points of side g away from z0 to fit the exact line m . u = c0
        const bPts = [];
        if (sp.type === SPLANE_SPHERE) {
            const cx = sp.v[0], cy = sp.v[1], R = Math.abs(sp.v[3]);
            for (let i = 0; i < 16; i++) {
                const th = (TWO_PI * (i + 0.37)) / 16;
                const q = [cx + R * Math.cos(th), cy + R * Math.sin(th)];
                if (Math.hypot(q[0] - z0[0], q[1] - z0[1]) > 0.05 * R) bPts.push(q);
            }
        } else if (sp.type === SPLANE_PLANE) {
            const nx = sp.v[0], ny = sp.v[1], ex = ny, ey = -nx;
            for (const t of [-2.0, -0.7, 0.5, 1.8]) {
                bPts.push([z0[0] + t * ex, z0[1] + t * ey]);
            }
        }
        if (bPts.length < 4) return null;
        const uPts = bPts.map(q => {
            const dx = q[0] - z0[0], dy = q[1] - z0[1], d2 = dx * dx + dy * dy;
            return [dx / d2, -dy / d2];
        });
        // Pick two well-separated points in u-space
        let bestI = 0, bestJ = 1, bestDist = 0;
        for (let i = 0; i < uPts.length; i++) {
            for (let j = i + 1; j < uPts.length; j++) {
                const d = Math.hypot(uPts[j][0] - uPts[i][0], uPts[j][1] - uPts[i][1]);
                if (d > bestDist) { bestDist = d; bestI = i; bestJ = j; }
            }
        }
        if (!(bestDist > 1e-6)) return null;
        const ux = uPts[bestJ][0] - uPts[bestI][0], uy = uPts[bestJ][1] - uPts[bestI][1];
        let mx = -uy / bestDist, my = ux / bestDist;
        let c0 = mx * uPts[bestI][0] + my * uPts[bestI][1];
        // Verify collinearity of all sampled uPts
        for (const u of uPts) {
            if (Math.abs(mx * u[0] + my * u[1] - c0) > 2e-3 * (1 + Math.abs(c0) + cAbs(u))) return null;
        }
        // Orient normal m so origin lies on the negative (inside) side: m . u(origin) < c0
        const dox = origin[0] - z0[0], doy = origin[1] - z0[1], do2 = dox * dox + doy * doy;
        if (!(do2 > 1e-12)) return null;
        const uOrig = [dox / do2, -doy / do2];
        if (mx * uOrig[0] + my * uOrig[1] > c0) {
            mx = -mx; my = -my; c0 = -c0;
        }
        const stepN = -(mx * tau[0] + my * tau[1]);
        if (!(stepN > 1e-4 * tauMag)) return null;
        const axis = {
            kind: AXIS_PARABOLIC,
            sideIdx: side.index,
            z0: z0.slice(),
            tau: tau.slice(),
            mScaled: [mx / stepN, my / stepN],
            cScaled: c0 / stepN,
            word: [side.index],
        };
        if (!verifyAxisFormula(side.map, axis, origin)) return null;
        return axis;
    }

    if (info.kind === 'loxodromic') {
        let { z1, z2, z2Inf, ell, phi } = info;
        if (Math.abs(ell) < 1e-4) return null;
        if (ell < 0) {
            if (z2Inf) return null; // repelling point at infinity: skip
            const tmp = z1; z1 = z2; z2 = tmp;
            ell = -ell;
            phi = -phi;
        }
        // Repelling fixed point z1 must lie strictly OUTSIDE side g; attracting z2 strictly INSIDE
        if (!(sideDist(sp, z1) > 1e-4 * (1 + cAbs(z1)))) return null;
        if (!z2Inf && !(sideDist(sp, z2) < -1e-4 * (1 + cAbs(z2)))) return null;

        const evalL = (q) => {
            const r1 = Math.hypot(q[0] - z1[0], q[1] - z1[1]);
            if (z2Inf) return Math.log(Math.max(r1, 1e-30));
            const r2 = Math.hypot(q[0] - z2[0], q[1] - z2[1]);
            return Math.log(Math.max(r1, 1e-30) / Math.max(r2, 1e-30));
        };

        // Compute EXACT analytical Lmin = min_{q on d(side)} ln|C(q)| via 1/C(q) = 1 + (z1 - z2)/(q - z1).
        // Because z1 never lies on d(side), 1/C maps every circle or line bijectively to a finite
        // circle |w - wc| = rw with max|1/C| = |wc| + rw (sum of positives, zero cancellation,
        // works regardless of whether z1, z2 lie inside, outside, or even on d(side)).
        const minLOnSplane = (sPlane) => {
            if (sPlane.type === SPLANE_SPHERE) {
                const cx = sPlane.v[0], cy = sPlane.v[1], R = Math.abs(sPlane.v[3]);
                if (z2Inf) {
                    const dMin = Math.abs(Math.hypot(cx - z1[0], cy - z1[1]) - R);
                    return dMin > 1e-12 ? Math.log(dMin) : -Infinity;
                }
                const ux = cx - z1[0], uy = cy - z1[1];
                const D = ux * ux + uy * uy - R * R;
                if (!(Math.abs(D) > 1e-18 * (1 + R * R))) return -Infinity;
                const dz = cSub(z1, z2);
                const d = cMul(dz, [ux / D, -uy / D]);
                const wc = [1 + d[0], d[1]];
                const rw = cAbs(dz) * R / Math.abs(D);
                const wMax = cAbs(wc) + rw;
                return (Number.isFinite(wMax) && wMax > 1e-12) ? -Math.log(wMax) : -Infinity;
            }
            if (sPlane.type === SPLANE_PLANE) {
                const nx = sPlane.v[0], ny = sPlane.v[1], dWall = sPlane.v[3];
                const h1 = nx * z1[0] + ny * z1[1] - dWall;
                if (!(Math.abs(h1) > 1e-12)) return -Infinity;
                if (z2Inf) return Math.log(Math.abs(h1));
                const dz = cSub(z1, z2);
                const d = cMul(dz, [-nx / (2 * h1), ny / (2 * h1)]);
                const wc = [1 + d[0], d[1]];
                const rw = cAbs(dz) / (2 * Math.abs(h1));
                const wMax = cAbs(wc) + rw;
                return (Number.isFinite(wMax) && wMax > 1e-12) ? -Math.log(wMax) : -Infinity;
            }
            return -Infinity;
        };

        let Lmin = minLOnSplane(sp);
        if (!Number.isFinite(Lmin)) return null;
        // Ensure no earlier side h < side.index overlaps the safe ball L < Lmin
        // (guarantees exact greedy equivalence even on overlapping non-Ford domains!)
        for (let h = 0; h < side.index; h++) {
            if (sideDist(sides[h].splane, z1) >= -1e-6) return null; // z1 itself crosses earlier side h
            const lh = minLOnSplane(sides[h].splane);
            if (!Number.isFinite(lh)) return null; // earlier side h is tangent/within 3% of z1 or z2: unsafe
            if (lh < Lmin) Lmin = lh;
        }
        // Apply small safety cushion and verify origin has L(origin) > Lmin
        const Lsafe = Lmin - 0.02 * ell;
        if (!(evalL(origin) > Lsafe + 0.05 * ell)) return null;

        const axis = {
            kind: AXIS_LOXODROMIC,
            sideIdx: side.index,
            z2Inf,
            z1: z1.slice(),
            z2: z2.slice(),
            ell,
            phi,
            Lmin: Lsafe,
            word: [side.index],
        };
        if (!verifyAxisFormula(side.map, axis, origin)) return null;
        return axis;
    }

    return null;
}

/**
 * Build Phase 3 Hybrid plan (2-hemisphere 32x32x2 foldDisk quadtree atlas +
 * safe single-side power triggers + direct 2x2 Mobius side pairings) for
 * Polyhedral Spherical and general Kleinian groups.
 */
function buildKleinianHybridPlan(group, sides, origin, geom) {
    if (!origin || sides.length === 0 || sides.length > MAX_HYBRID_SIDES) return null;

    // 1. Choose 2-hemisphere pivot (c0, R0)
    let c0, R0;
    if (geom.kind === 'spherical') {
        c0 = [geom.c[0], geom.c[1]];
        R0 = geom.R;
    } else {
        const spheres = sides.filter(s => s.splane.type === SPLANE_SPHERE);
        if (spheres.length > 0) {
            let sx = origin[0], sy = origin[1];
            for (const s of spheres) { sx += s.splane.v[0]; sy += s.splane.v[1]; }
            c0 = [sx / (spheres.length + 1), sy / (spheres.length + 1)];
            let maxExt = Math.hypot(origin[0] - c0[0], origin[1] - c0[1]) + 0.25;
            for (const s of spheres) {
                const ext = Math.hypot(s.splane.v[0] - c0[0], s.splane.v[1] - c0[1]) + Math.abs(s.splane.v[3]);
                if (ext > maxExt) maxExt = ext;
            }
            R0 = clampNum(maxExt * 1.15, 0.5, 25.0);
        } else {
            c0 = [origin[0], origin[1]];
            R0 = 1.5;
        }
    }

    // 2. Extract safe non-overshooting side power triggers
    const sideTrigIdx = new Int32Array(sides.length).fill(-1);
    const triggers = [];
    for (let g = 0; g < sides.length; g++) {
        const trig = extractSideTrigger(sides[g], sides, origin);
        if (trig) {
            sideTrigIdx[g] = triggers.length;
            triggers.push(trig);
        }
    }

    // 3. Build 32x32x2 quadtree atlas via BFS by level (so large high-area tiles claim palette slots first)
    const S = ATLAS_SIZE;
    const grid = new Int32Array(2 * S * S); // 0 = empty, 1 = already inside F, >=2 => code = val - 2
    const palette = [];                     // [{ M, anti, word }]
    const wordToPal = new Map();            // wordKey -> palIdx

    const getPaletteIndex = (word) => {
        const key = word.join(',');
        const existing = wordToPal.get(key);
        if (existing !== undefined) return existing;
        if (palette.length >= MAX_ATLAS_PALETTE) return -1;
        const M = wordMap(sides, word);
        const palIdx = palette.length;
        palette.push({ M, anti: M.anti, word });
        wordToPal.set(key, palIdx);
        return palIdx;
    };

    const stampRect = (hemi, x0, y0, size, cellVal) => {
        const base = hemi * S * S;
        for (let y = y0; y < y0 + size; y++) {
            const row = base + y * S;
            for (let x = x0; x < x0 + size; x++) {
                grid[row + x] = cellVal;
            }
        }
    };

    // Map a quadtree square in [-1, 1]^2 of hemisphere `hemi` to its world bounding disk
    const nodeWorldDisk = (hemi, x0, y0, size) => {
        const h = size / S; // half-width in [-1, 1] space
        const qx = -1 + (2 * x0 + size) / S;
        const qy = -1 + (2 * y0 + size) / S;
        const rc = h * Math.SQRT2;
        const qMag = Math.hypot(qx, qy);
        if (qMag - rc > 1.001) return { skip: true }; // completely outside unit disk |q| <= 1
        if (hemi === 0) {
            return { D: { c: [c0[0] + R0 * qx, c0[1] + R0 * qy], r: R0 * rc } };
        }
        // Hemisphere 1: inversion p = c0 + R0 * q / |q|^2
        if (qMag <= rc * 1.05) {
            // Contains infinity (q = 0); subdivide if not yet leaf, leave empty at leaf
            return { pole: true };
        }
        const d2 = qMag * qMag - rc * rc;
        return {
            D: {
                c: [c0[0] + (R0 / d2) * qx, c0[1] + (R0 / d2) * qy],
                r: (R0 * rc) / d2,
            },
        };
    };

    // BFS queue starting at level 1 (4 quadrants per hemisphere; level 0 contains pole in hemi 1)
    let queue = [];
    for (let hemi = 0; hemi < 2; hemi++) {
        const half = S >> 1;
        for (let qy = 0; qy < 2; qy++) {
            for (let qx = 0; qx < 2; qx++) {
                queue.push({ hemi, x0: qx * half, y0: qy * half, size: half, prefixWord: [], prefixMap: null });
            }
        }
    }

    let filledCells = 0, terminalCells = 0;
    while (queue.length > 0) {
        const nextQueue = [];
        for (const node of queue) {
            const { hemi, x0, y0, size, prefixWord, prefixMap } = node;
            const wd = nodeWorldDisk(hemi, x0, y0, size);
            if (wd.skip) continue;

            if (wd.pole) {
                if (size > 1) {
                    const hs = size >> 1;
                    for (let dy = 0; dy < 2; dy++) {
                        for (let dx = 0; dx < 2; dx++) {
                            nextQueue.push({ hemi, x0: x0 + dx * hs, y0: y0 + dy * hs, size: hs, prefixWord, prefixMap });
                        }
                    }
                }
                continue;
            }

            // Apply inherited prefix map to this node's tighter disk D
            const curD = prefixMap ? mapDiskExact(prefixMap, wd.D) : wd.D;
            let word = prefixWord;
            let terminal = false;
            let nextMap = prefixMap;

            if (curD) {
                const fold = foldDiskGreedy(sides, curD, ATLAS_NODE_MAX_STEPS);
                terminal = fold.terminal;
                if (fold.word.length > 0) {
                    word = prefixWord.length ? prefixWord.concat(fold.word) : fold.word;
                    nextMap = wordMap(sides, word);
                }
            }

            if (terminal) {
                // Entire subtree lands strictly inside F — stop subdividing!
                if (word.length === 0) {
                    stampRect(hemi, x0, y0, size, 1);
                    filledCells += size * size;
                    terminalCells += size * size;
                } else {
                    const palIdx = getPaletteIndex(word);
                    if (palIdx >= 0) {
                        const code = (palIdx << 2) | (palette[palIdx].anti ? 1 : 0) | 2;
                        stampRect(hemi, x0, y0, size, code + 2);
                        filledCells += size * size;
                        terminalCells += size * size;
                    }
                }
                continue;
            }

            if (size > 1) {
                const hs = size >> 1;
                for (let dy = 0; dy < 2; dy++) {
                    for (let dx = 0; dx < 2; dx++) {
                        nextQueue.push({ hemi, x0: x0 + dx * hs, y0: y0 + dy * hs, size: hs, prefixWord: word, prefixMap: nextMap });
                    }
                }
            } else if (word.length > 0) {
                // If a non-terminal leaf cell only repeats a single power-triggered side,
                // leave it empty so deep spiral/cusp points fire the O(1) power trigger r_g^k
                // directly instead of stepping L=1..2 turns per atlas hit!
                const onlySingleTrig = word.length === 1 && sideTrigIdx[word[0]] >= 0;
                if (!onlySingleTrig) {
                    const palIdx = getPaletteIndex(word);
                    if (palIdx >= 0) {
                        const code = (palIdx << 2) | (palette[palIdx].anti ? 1 : 0);
                        grid[hemi * S * S + y0 * S + x0] = code + 2;
                        filledCells++;
                    }
                }
            }
        }
        queue = nextQueue;
    }

    // Build macroWords: [0..sideCount-1] = single-side words [g], [sideCount..sideCount+palette.length-1] = palette words
    const macroWords = [];
    for (let g = 0; g < sides.length; g++) macroWords.push([g]);
    for (let p = 0; p < palette.length; p++) macroWords.push(palette[p].word);

    // Collect geometric relators & equivalent word pairs for validating hand-typed color perms
    const relatorWords = [];
    const equivWordPairs = [];
    for (let i = 0; i < sides.length && relatorWords.length < 16; i++) {
        if (mapsClose(composeMaps(sides[i].map, sides[i].map), IDENTITY_MAP, 1e-5)) {
            relatorWords.push([i, i]);
        }
        for (let j = i + 1; j < sides.length && relatorWords.length < 16; j++) {
            const prod = composeMaps(sides[j].map, sides[i].map);
            if (mapsClose(prod, IDENTITY_MAP, 1e-5)) {
                relatorWords.push([i, j]);
                continue;
            }
            let acc = prod;
            for (let n = 2; n <= 12; n++) {
                acc = composeMaps(prod, acc);
                if (mapsClose(acc, IDENTITY_MAP, 1e-5)) {
                    const w = [];
                    for (let k = 0; k < n; k++) w.push(i, j);
                    relatorWords.push(w);
                    break;
                }
            }
        }
    }
    for (let s = 0; s < 6 && equivWordPairs.length < 8; s++) {
        const th = s * 1.04719755 + 0.19;
        const zProbe = [c0[0] + 0.65 * R0 * Math.cos(th), c0[1] + 0.65 * R0 * Math.sin(th)];
        const fA = standardFoldPoint(sides, zProbe, 200);
        if (!fA.inDomain || fA.word.length === 0) continue;
        const gAlt = (fA.word[0] + 1) % sides.length;
        const pAlt = applyMap(sides[gAlt].map, zProbe);
        if (!pAlt) continue;
        const fB = standardFoldPoint(sides, pAlt.p, 200);
        if (!fB.inDomain) continue;
        const wB = [gAlt, ...fB.word];
        if (fA.word.join(',') !== wB.join(',') && mapsClose(wordMap(sides, fA.word), wordMap(sides, wB), 1e-5)) {
            equivWordPairs.push([fA.word, wB]);
        }
    }

    return {
        mode: FAST_MODE_KLEINIAN_HYBRID,
        sideCount: sides.length,
        origin,
        lattice: null,
        axes: triggers,
        powerWords: triggers.map(t => t.word),
        macroWords,
        commutePairs: [],
        relatorWords,
        equivWordPairs,
        maxResidualSteps: geom.kind === 'spherical' ? 24 : 64,
        hybrid: {
            c0,
            R0,
            atlasSize: S,
            grid,
            palette,
            sideMaps: sides.map(s => s.map),
            sideTrigIdx,
            triggers,
            filledCells,
            terminalCells,
        },
    };
}

// ── Main planner entry point ─────────────────────────────────────────────────

const mPlanCache = new WeakMap();

/**
 * Returns true if `group` already has a valid cached FastFoldPlan.
 */
export function hasCachedFastFoldPlan(group) {
    if (!group || !mPlanCache.has(group)) return false;
    const cached = mPlanCache.get(group);
    return cached._revITransformsRef === group.revITransforms;
}

/**
 * Analyze `group` and build a FastFoldPlan (cached per Group object).
 * Returns a plan with mode === FAST_MODE_NONE if the group is non-planar,
 * empty, or not accelerated in the current phase.
 */
export function buildFastFoldPlan(group) {
    if (!group) return { mode: FAST_MODE_NONE, sideCount: 0, powerWords: [], macroWords: [], commutePairs: [], axes: [], lattice: null };
    if (mPlanCache.has(group)) {
        const cached = mPlanCache.get(group);
        if (cached._revITransformsRef === group.revITransforms) return cached;
    }

    const plan = computeFastFoldPlan(group);
    plan._revITransformsRef = group.revITransforms;
    mPlanCache.set(group, plan);
    return plan;
}

function computeFastFoldPlan(group) {
    const none = { mode: FAST_MODE_NONE, sideCount: 0, origin: null, lattice: null, axes: [], powerWords: [], macroWords: [], commutePairs: [], maxResidualSteps: DEFAULT_RESIDUAL_CAP };
    const sides = extractSides(group);
    if (!sides || sides.length === 0) return none;

    const attachSides = (p) => { p._sides = sides; return p; };
    const origin = findInteriorPoint(group, sides);
    const geom = groupGeometry(group);

    // 1. Euclidean (Wallpaper, Frieze, Euclidean Dirichlet domains, Euclidean point groups)
    // Note: Dirichlet domains may carry cancelling sphere pairs in raw refs, causing
    // groupGeometry() to return 'kleinian' even when every side is a plane and every
    // composed side pairing is an exact Euclidean isometry.
    if (origin && sides.every(s => s.splane.type === SPLANE_PLANE && isEuclideanMap(s.map))) {
        const eucPlan = buildEuclideanPlan(group, sides, origin);
        if (eucPlan) return attachSides(eucPlan);
        // Rank-0 Euclidean point group (*n, n): check elliptic rotation
        const ellPlan = buildSphericalEllipticPlan(sides, origin);
        if (ellPlan) return attachSides(ellPlan);
    }

    // 2. Elementary Dihedral / Cyclic Spherical groups (*nn..22n centered & off-center):
    //    Polyhedral spherical groups (*532..3*2) fall through to Phase 3's 32x32x2 atlas!
    if (origin) {
        const elemEllPlan = buildSphericalEllipticPlan(sides, origin, true);
        if (elemEllPlan) return attachSides(elemEllPlan);

        // 3. Rank-1 Cyclic Loxodromic / Hyperbolic (Group_Cyclic, Jorgensen hexagons)
        const cycPlan = buildCyclicLoxodromicPlan(sides, origin);
        if (cycPlan) return attachSides(cycPlan);
    }

    // 4. Hyperbolic (Fuchsian Disk & Half-Plane / UHP, including cusps & high-order cones)
    const hypPlan = buildHyperbolicRingPlan(group, sides, origin, geom);
    if (hypPlan) return attachSides(hypPlan);

    // 5. Phase 3: Polyhedral Spherical & general Kleinian Hybrid (32x32x2 atlas + triggers + 2x2 Mobius)
    const hybPlan = buildKleinianHybridPlan(group, sides, origin, geom);
    if (hybPlan) return attachSides(hybPlan);

    return attachSides({ ...none, sideCount: sides.length, origin });
}

// ── CPU reference implementation of fast folding (mirrors GLSL exactly) ──────

function wrapAnglePi(a) {
    a = a - TWO_PI * Math.round(a / TWO_PI);
    return a;
}

/**
 * Apply axis^k to point p (and update conformal scale), mirroring GLSL fastFold.
 */
export function applyAxisPower(axis, p, scale, k) {
    if (k === 0) return { p: [p[0], p[1]], scale };
    if (axis.kind === AXIS_TRANSLATION) {
        return {
            p: [p[0] + k * axis.tau[0], p[1] + k * axis.tau[1]],
            scale,
        };
    }
    if (axis.kind === AXIS_PARABOLIC) {
        const { z0, tau } = axis;
        const dx = p[0] - z0[0], dy = p[1] - z0[1];
        const tdx = tau[0] * dx - tau[1] * dy;
        const tdy = tau[0] * dy + tau[1] * dx;
        const denx = 1 + k * tdx, deny = k * tdy;
        const dd = denx * denx + deny * deny;
        if (!(dd > 1e-30)) return { p: [p[0], p[1]], scale };
        return {
            p: [
                z0[0] + (dx * denx + dy * deny) / dd,
                z0[1] + (dy * denx - dx * deny) / dd,
            ],
            scale: scale / dd,
        };
    }
    const { z1, z2, z2Inf, ell, phi } = axis;
    const angle = k * phi;
    const cr = Math.cos(angle), sr = Math.sin(angle);
    const kl = k * ell;

    if (z2Inf) {
        const mag = ell === 0 ? 1 : Math.exp(kl);
        const dx = p[0] - z1[0], dy = p[1] - z1[1];
        const rx = cr * dx - sr * dy;
        const ry = sr * dx + cr * dy;
        return {
            p: [z1[0] + mag * rx, z1[1] + mag * ry],
            scale: scale * mag,
        };
    }

    const ux = p[0] - z1[0], uy = p[1] - z1[1];
    const vx = p[0] - z2[0], vy = p[1] - z2[1];
    const rux = cr * ux - sr * uy, ruy = sr * ux + cr * uy;

    let uhx, uhy, vhx, vhy, scaleNum;
    if (kl > 0) {
        const invR = Math.exp(-kl);
        uhx = rux; uhy = ruy;
        vhx = vx * invR; vhy = vy * invR;
        scaleNum = invR;
    } else {
        const rMag = ell === 0 ? 1 : Math.exp(kl);
        uhx = rux * rMag; uhy = ruy * rMag;
        vhx = vx; vhy = vy;
        scaleNum = rMag;
    }

    const denx = uhx - vhx, deny = uhy - vhy;
    const dd = denx * denx + deny * deny;
    if (!(dd > 1e-30)) return { p: [p[0], p[1]], scale };

    const z12x = z2[0] - z1[0], z12y = z2[1] - z1[1];
    const z12_2 = z12x * z12x + z12y * z12y;
    const u2 = uhx * uhx + uhy * uhy;
    const v2 = vhx * vhx + vhy * vhy;

    let outP;
    if (u2 <= v2) {
        const numx = z12x * uhx - z12y * uhy;
        const numy = z12x * uhy + z12y * uhx;
        outP = [
            z1[0] + (numx * denx + numy * deny) / dd,
            z1[1] + (numy * denx - numx * deny) / dd,
        ];
    } else {
        const numx = z12x * vhx - z12y * vhy;
        const numy = z12x * vhy + z12y * vhx;
        outP = [
            z2[0] + (numx * denx + numy * deny) / dd,
            z2[1] + (numy * denx - numx * deny) / dd,
        ];
    }
    return { p: outP, scale: scale * scaleNum * z12_2 / dd };
}

/**
 * Compute the permutation of a side-index word in the shader's convention
 * (useOrbit = true: P_g o cur; useOrbit = false: cur o P_g).
 */
export function foldWordPerm(word, sidePerms, useOrbit) {
    if (!sidePerms || sidePerms.length === 0) return [];
    const n = sidePerms[0].length;
    let cur = Array.from({ length: n }, (_, i) => i);
    for (let i = 0; i < word.length; i++) {
        const p = sidePerms[word[i]];
        if (!p) continue;
        cur = useOrbit ? composePerms(p, cur) : composePerms(cur, p);
    }
    return cur;
}

/**
 * Compute P^k for any signed integer k in O(N) via cycle decomposition.
 */
export function permPower(perm, k) {
    const n = perm.length;
    if (n === 0 || k === 0) return Array.from({ length: n }, (_, i) => i);
    const out = new Array(n);
    const visited = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        if (visited[i]) continue;
        const cycle = [];
        let cur = i;
        while (!visited[cur]) {
            visited[cur] = 1;
            cycle.push(cur);
            cur = perm[cur];
        }
        const L = cycle.length;
        let rem = k % L;
        if (rem < 0) rem += L;
        for (let j = 0; j < L; j++) {
            out[cycle[j]] = cycle[(j + rem) % L];
        }
    }
    return out;
}

/**
 * CPU reference fast fold matching the GPU shader logic, including exact color
 * permutation tracking (if sidePerms provided) and subgroup class tracking
 * (if subNext provided).
 */
export function fastFoldPoint(group, p0, options = {}) {
    const {
        plan = buildFastFoldPlan(group),
        sidePerms = null,
        useOrbit = true,
        subNext = null,
        initPerm = null,
        initClass = 0,
        maxResidualSteps = DEFAULT_RESIDUAL_CAP,
    } = options;

    const sides = plan._sides || extractSides(group);
    if (!sides) return { inDomain: false, p: [p0[0], p0[1]], scale: 1, steps: 0, perm: initPerm, cls: initClass };

    let p = [p0[0], p0[1]];
    let scale = 1;
    let steps = 0;
    const permSize = (sidePerms && sidePerms.length) ? sidePerms[0].length : 0;
    let perm = permSize > 0
        ? (initPerm ? initPerm.slice() : Array.from({ length: permSize }, (_, i) => i))
        : null;
    let cls = initClass;

    const applyPower = (word, k) => {
        if (k === 0) return;
        if (perm) {
            const P = foldWordPerm(word, sidePerms, useOrbit);
            const Pk = permPower(P, k);
            perm = useOrbit ? composePerms(Pk, perm) : composePerms(perm, Pk);
        }
        if (subNext) {
            const n = subNext.length;
            const P = Array.from({ length: n }, (_, c) => {
                let x = c;
                for (const g of word) x = subNext[x][g];
                return x;
            });
            cls = permPower(P, k)[cls];
        }
    };

    if (plan.mode === FAST_MODE_EUCLIDEAN_2D) {
        const { origin, t1, t2, d1, d2, word1, word2 } = plan.lattice;
        const qx = p[0] - origin[0], qy = p[1] - origin[1];
        const n1 = -Math.round(qx * d1[0] + qy * d1[1]);
        const n2 = -Math.round(qx * d2[0] + qy * d2[1]);
        if (n1 !== 0 || n2 !== 0) {
            p = [p[0] + n1 * t1[0] + n2 * t2[0], p[1] + n1 * t1[1] + n2 * t2[1]];
            applyPower(word1, n1);
            applyPower(word2, n2);
            steps++;
        }
    } else if (plan.mode === FAST_MODE_EUCLIDEAN_1D) {
        const { origin, t1, d1, word1 } = plan.lattice;
        const qx = p[0] - origin[0], qy = p[1] - origin[1];
        const n1 = -Math.round(qx * d1[0] + qy * d1[1]);
        if (n1 !== 0) {
            p = [p[0] + n1 * t1[0], p[1] + n1 * t1[1]];
            applyPower(word1, n1);
            steps++;
        }
    } else if (plan.mode === FAST_MODE_SPHERICAL_ELLIPTIC) {
        const axis = plan.axes[0];
        let ang;
        if (axis.z2Inf) {
            ang = Math.atan2(p[1] - axis.z1[1], p[0] - axis.z1[0]);
        } else {
            const ux = p[0] - axis.z1[0], uy = p[1] - axis.z1[1];
            const vx = p[0] - axis.z2[0], vy = p[1] - axis.z2[1];
            ang = Math.atan2(uy * vx - ux * vy, ux * vx + uy * vy);
        }
        const dAng = wrapAnglePi(ang - axis.refVal);
        const k = -Math.round(dAng / axis.phi);
        if (k !== 0) {
            const next = applyAxisPower(axis, p, scale, k);
            p = next.p;
            scale = next.scale;
            applyPower(axis.word, k);
            steps++;
        }
    } else if (plan.mode === FAST_MODE_KLEINIAN_CYCLIC) {
        const axis = plan.axes[0];
        let lw;
        if (axis.z2Inf) {
            const r2 = (p[0] - axis.z1[0]) ** 2 + (p[1] - axis.z1[1]) ** 2;
            lw = 0.5 * Math.log(Math.max(r2, 1e-38));
        } else {
            const r1_2 = (p[0] - axis.z1[0]) ** 2 + (p[1] - axis.z1[1]) ** 2;
            const r2_2 = (p[0] - axis.z2[0]) ** 2 + (p[1] - axis.z2[1]) ** 2;
            lw = 0.5 * (Math.log(Math.max(r1_2, 1e-38)) - Math.log(Math.max(r2_2, 1e-38)));
        }
        const k = -Math.round((lw - axis.refVal) / axis.ell);
        if (k !== 0) {
            const next = applyAxisPower(axis, p, scale, k);
            p = next.p;
            scale = next.scale;
            applyPower(axis.word, k);
            steps++;
        }
    } else if (plan.mode === FAST_MODE_HYPERBOLIC_RING) {
        const hyp = plan.hyperbolic;
        const applyMacro = (macroIdx) => {
            const word = plan.macroWords[macroIdx];
            if (!word || word.length === 0) return;
            applyPower(word, 1);
        };

        // 1. Optional hasR side jump when outside |w| <= 1
        if (hyp.hasRSideIdx >= 0) {
            const w0 = hyp.isIdentityN ? p : (applyMap(hyp.N, p)?.p || null);
            if (w0 && (w0[0] * w0[0] + w0[1] * w0[1]) > 1.0) {
                const refs = sides[hyp.hasRSideIdx].refs;
                for (let r = 0; r < refs.length; r++) {
                    const nxt = reflectSplane(refs[r], p, scale);
                    p = nxt.p;
                    scale = nxt.scale;
                }
                applyMacro(hyp.hasRMacroPermIdx);
                steps++;
            }
        }

        // 2. Pre-ring UHP translation cusp at infinity (keeps full precision at huge |x|)
        for (const axis of plan.axes) {
            if (axis.kind !== AXIS_TRANSLATION) continue;
            const qx = p[0] - axis.origin[0], qy = p[1] - axis.origin[1];
            const k = -clampNum(Math.round(qx * axis.d1[0] + qy * axis.d1[1]), -100000, 100000);
            if (k !== 0) {
                const nxt = applyAxisPower(axis, p, scale, k);
                p = nxt.p;
                scale = nxt.scale;
                applyPower(axis.word, k);
                steps++;
            }
        }

        // 3. 2-Ring Blaschke angular macro-jump loop in unit-disk w-space
        const runRingLoop = (maxRingIters) => {
            const nIn = hyp.isIdentityN ? { p: [p[0], p[1]], scale: 1.0 } : applyMap(hyp.N, p);
            if (!nIn) return;
            let w = nIn.p;
            let diskScale = 1.0;
            let jumped = false;
            for (let it = 0; it < maxRingIters; it++) {
                const r2 = w[0] * w[0] + w[1] * w[1];
                if (!Number.isFinite(r2)) break;
                const r2Eff = r2 > 1.0 ? 1.0 / r2 : r2;
                if (r2Eff <= hyp.rMin2) break;
                const useOuter = r2Eff > hyp.rSwitch2;
                const ring = useOuter ? hyp.ring1 : hyp.ring0;
                const K = ring.length;
                const ang = Math.atan2(w[1], w[0]);
                const u = (ang + Math.PI) / TWO_PI;
                const idx = clampNum(Math.floor(u * K), 0, K - 1);
                const bin = ring[idx];
                if (!bin || !bin.valid) break;
                const nxt = applyBlaschke(bin, w, diskScale);
                if (!nxt) break;
                const nr2 = nxt.p[0] * nxt.p[0] + nxt.p[1] * nxt.p[1];
                if (!Number.isFinite(nr2)) break;
                const nr2Eff = nr2 > 1.0 ? 1.0 / nr2 : nr2;
                const oldGap = 1.0 - Math.sqrt(r2Eff);
                if (!(oldGap > 1e-13)) break;
                const newGap = 1.0 - Math.sqrt(nr2Eff);
                if (!(newGap > oldGap * 1.15)) break;
                w = nxt.p;
                diskScale = nxt.scale;
                applyMacro(bin.macroPermIdx);
                steps++;
                jumped = true;
            }
            if (jumped) {
                if (hyp.isIdentityN) {
                    p = w;
                    scale *= diskScale;
                } else {
                    const nOut = applyMap(hyp.Ninv, w);
                    if (nOut) {
                        p = nOut.p;
                        scale *= nIn.scale * diskScale * nOut.scale;
                    }
                }
            }
        };

        runRingLoop(6);

        // 4. Parabolic cusp & high-order elliptic cone jumps (with optional ring follow-up)
        if (plan.axes.length > 0 && (1.0 - Math.sqrt(diskR2Eff(hyp.N, hyp.isIdentityN, p))) > 1e-13) {
            for (let pass = 0; pass < 2; pass++) {
                let anyAxis = false;
                let curR2Eff = diskR2Eff(hyp.N, hyp.isIdentityN, p);
                for (const axis of plan.axes) {
                    let k = 0;
                    if (axis.kind === AXIS_TRANSLATION) {
                        const qx = p[0] - axis.origin[0], qy = p[1] - axis.origin[1];
                        k = -clampNum(Math.round(qx * axis.d1[0] + qy * axis.d1[1]), -100000, 100000);
                    } else if (axis.kind === AXIS_PARABOLIC) {
                        const dx = p[0] - axis.z0[0], dy = p[1] - axis.z0[1];
                        const d2 = dx * dx + dy * dy;
                        if (d2 > 1e-30) {
                            const ux = dx / d2, uy = -dy / d2;
                            const proj = (axis.tau[0] * ux + axis.tau[1] * uy) * axis.invTau2;
                            k = -clampNum(Math.round(proj - axis.refProj), -100000, 100000);
                        }
                    } else if (axis.kind === AXIS_ELLIPTIC) {
                        let ang;
                        if (axis.z2Inf) {
                            ang = Math.atan2(p[1] - axis.z1[1], p[0] - axis.z1[0]);
                        } else {
                            const ux = p[0] - axis.z1[0], uy = p[1] - axis.z1[1];
                            const vx = p[0] - axis.z2[0], vy = p[1] - axis.z2[1];
                            ang = Math.atan2(uy * vx - ux * vy, ux * vx + uy * vy);
                        }
                        const dAng = wrapAnglePi(ang - axis.refVal);
                        k = -clampNum(Math.round(dAng / axis.phi), -10000, 10000);
                    }
                    if (k === 0) continue;
                    const cand = applyAxisPower(axis, p, scale, k);
                    if (!Number.isFinite(cand.p[0]) || !Number.isFinite(cand.p[1])) continue;
                    const candR2Eff = diskR2Eff(hyp.N, hyp.isIdentityN, cand.p);
                    if (candR2Eff < curR2Eff) {
                        p = cand.p;
                        scale = cand.scale;
                        curR2Eff = candR2Eff;
                        applyPower(axis.word, k);
                        steps++;
                        anyAxis = true;
                    }
                }
                if (!anyAxis) break;
                if (curR2Eff > hyp.rMin2) runRingLoop(4);
            }
        }
    } else if (plan.mode === FAST_MODE_KLEINIAN_HYBRID) {
        const hyb = plan.hybrid;
        const S = hyb.atlasSize;
        const maxHybridSteps = Math.max(plan.maxResidualSteps || 64, maxResidualSteps);
        const applyMacro = (macroIdx) => {
            const word = plan.macroWords[macroIdx];
            if (!word || word.length === 0) return;
            applyPower(word, 1);
        };

        for (let iter = 0; iter < maxHybridSteps; iter++) {
            // 1. 2-Hemisphere 32x32x2 Atlas lookup
            const dx = p[0] - hyb.c0[0], dy = p[1] - hyb.c0[1];
            const r2 = dx * dx + dy * dy;
            const R0 = hyb.R0;
            let hemi, qx, qy;
            if (r2 <= R0 * R0) {
                hemi = 0;
                qx = dx / R0;
                qy = dy / R0;
            } else {
                hemi = 1;
                const s = R0 / r2;
                qx = dx * s;
                qy = dy * s;
            }
            const ix = clampNum(Math.floor((0.5 * qx + 0.5) * S), 0, S - 1);
            const iy = clampNum(Math.floor((0.5 * qy + 0.5) * S), 0, S - 1);
            const cellVal = hyb.grid[hemi * S * S + iy * S + ix];

            if (cellVal === 1) {
                // Cell is strictly inside F already!
                return { inDomain: true, p, scale, steps, perm, cls };
            }
            if (cellVal >= 2) {
                const code = cellVal - 2;
                const palIdx = code >> 2;
                const isTerminal = (code & 2) !== 0;
                const entry = hyb.palette[palIdx];
                const img = applyMap(entry.M, p);
                if (img) {
                    p = img.p;
                    scale *= img.scale;
                    applyMacro(sides.length + palIdx);
                    steps++;
                    if (isTerminal) {
                        return { inDomain: true, p, scale, steps, perm, cls };
                    }
                    continue;
                }
            }

            // 2. Empty boundary cell: find first crossed side g
            let found = -1;
            for (let g = 0; g < sides.length; g++) {
                if (crossesSide(sides[g], p, EPS)) { found = g; break; }
            }
            if (found < 0) {
                return { inDomain: true, p, scale, steps, perm, cls };
            }

            // Check safe power trigger on side `found`
            const tIdx = hyb.sideTrigIdx[found];
            let k = 1;
            if (tIdx >= 0) {
                const tr = hyb.triggers[tIdx];
                if (tr.kind === AXIS_TRANSLATION) {
                    k = clampNum(Math.floor(p[0] * tr.d1[0] + p[1] * tr.d1[1] - tr.projMin) + 1, 1, 100000);
                } else if (tr.kind === AXIS_PARABOLIC) {
                    const ux0 = p[0] - tr.z0[0], uy0 = p[1] - tr.z0[1];
                    const d2 = ux0 * ux0 + uy0 * uy0;
                    if (d2 > 1e-30) {
                        const ux = ux0 / d2, uy = -uy0 / d2;
                        const val = tr.mScaled[0] * ux + tr.mScaled[1] * uy - tr.cScaled;
                        k = clampNum(Math.floor(val) + 1, 1, 100000);
                    }
                } else if (tr.kind === AXIS_LOXODROMIC) {
                    const r1_2 = (p[0] - tr.z1[0]) ** 2 + (p[1] - tr.z1[1]) ** 2;
                    let lw;
                    if (tr.z2Inf) {
                        lw = 0.5 * Math.log(Math.max(r1_2, 1e-38));
                    } else {
                        const r2_2 = (p[0] - tr.z2[0]) ** 2 + (p[1] - tr.z2[1]) ** 2;
                        lw = 0.5 * (Math.log(Math.max(r1_2, 1e-38)) - Math.log(Math.max(r2_2, 1e-38)));
                    }
                    if (lw < tr.Lmin) {
                        k = clampNum(Math.floor((tr.Lmin - lw) / tr.ell) + 1, 1, 100000);
                    }
                }
            }

            if (tIdx >= 0 && k > 1) {
                const tr = hyb.triggers[tIdx];
                const nxt = applyAxisPower(tr, p, scale, k);
                p = nxt.p;
                scale = nxt.scale;
                applyPower(tr.word, k);
                steps++;
            } else {
                // Direct pre-composed 2x2 Mobius side pairing
                const img = applyMap(hyb.sideMaps[found], p);
                if (!img) return { inDomain: false, p, scale, steps, perm, cls };
                p = img.p;
                scale *= img.scale;
                applyMacro(found);
                steps++;
            }
        }
        return { inDomain: false, p, scale, steps, perm, cls };
    }

    // Residual standard fold
    const res = standardFoldPoint(sides, p, maxResidualSteps);
    for (const g of res.word) {
        if (perm && sidePerms[g]) {
            perm = useOrbit ? composePerms(sidePerms[g], perm) : composePerms(perm, sidePerms[g]);
        }
        if (subNext) {
            cls = subNext[cls][g];
        }
    }
    return {
        inDomain: res.inDomain,
        p: res.p,
        scale: scale * res.scale,
        steps: steps + res.steps,
        perm,
        cls,
    };
}

// ── Phase 4: Exact 2x2 Mobius power maps, compressed CPU folding & ITransform synthesis ──

/**
 * Exact closed-form det = 1 Mobius map { m, anti: false } for axis^k (any signed integer k).
 * Returns null if the power overflows float64.
 */
export function mobiusPowerMap(axis, k) {
    if (!axis || k === 0) return IDENTITY_MAP;
    if (axis.kind === AXIS_TRANSLATION) {
        const tx = k * axis.tau[0], ty = k * axis.tau[1];
        if (!Number.isFinite(tx) || !Number.isFinite(ty)) return null;
        return { m: [[1, 0], [tx, ty], [0, 0], [1, 0]], anti: false };
    }
    if (axis.kind === AXIS_PARABOLIC) {
        const { z0, tau } = axis;
        const c = [k * tau[0], k * tau[1]];
        const cz0 = cMul(c, z0);
        const a = [1 + cz0[0], cz0[1]];
        const b = cNeg(cMul(cz0, z0));
        const d = [1 - cz0[0], -cz0[1]];
        const m = [a, b, c, d];
        if (!m.every(e => Number.isFinite(e[0]) && Number.isFinite(e[1]))) return null;
        return { m, anti: false };
    }
    if (axis.kind === AXIS_ELLIPTIC || axis.kind === AXIS_LOXODROMIC) {
        const { z1, z2, z2Inf, ell, phi } = axis;
        const halfKl = 0.5 * k * (ell || 0);
        if (Math.abs(halfKl) > 300) return null;
        const halfAng = 0.5 * k * (phi || 0);
        const ch = Math.cos(halfAng), sh = Math.sin(halfAng);
        const ePos = ell === 0 ? 1 : Math.exp(halfKl);
        const eNeg = ell === 0 ? 1 : Math.exp(-halfKl);
        const s = [ePos * ch, ePos * sh];
        const sInv = [eNeg * ch, -eNeg * sh];
        if (z2Inf) {
            const diff = cSub(sInv, s);
            const m = [s, cMul(z1, diff), [0, 0], sInv];
            if (!m.every(e => Number.isFinite(e[0]) && Number.isFinite(e[1]))) return null;
            return { m, anti: false };
        }
        const delta = cSub(z2, z1);
        if (!(cAbs(delta) > 1e-15)) return null;
        const a = cDiv(cSub(cMul(z2, s), cMul(z1, sInv)), delta);
        const b = cDiv(cMul(cMul(z1, z2), cSub(sInv, s)), delta);
        const c = cDiv(cSub(s, sInv), delta);
        const d = cDiv(cSub(cMul(z2, sInv), cMul(z1, s)), delta);
        const m = [a, b, c, d];
        if (!m.every(e => Number.isFinite(e[0]) && Number.isFinite(e[1]))) return null;
        return { m, anti: false };
    }
    return null;
}

function blaschkeToOrigMap(hyp, bin) {
    if (bin._origMap) return bin._origMap;
    const halfPsi = 0.5 * Math.atan2(bin.sinPsi, bin.cosPsi);
    const e = [Math.cos(halfPsi), Math.sin(halfPsi)];
    const eBar = [e[0], -e[1]];
    const invS = 1 / Math.sqrt(Math.max(1e-30, bin.oneMinusQ2));
    const eS = [e[0] * invS, e[1] * invS];
    const eBarS = [eBar[0] * invS, eBar[1] * invS];
    const mDisk = {
        m: [
            eS,
            cNeg(cMul(eS, bin.q)),
            cNeg(cMul(eBarS, cConj(bin.q))),
            eBarS,
        ],
        anti: !!bin.anti,
    };
    const orig = hyp.isIdentityN ? mDisk : composeMaps(hyp.Ninv, composeMaps(mDisk, hyp.N));
    bin._origMap = orig;
    return orig;
}

function getSideInverses(plan, sides) {
    if (plan._sideInverses) return plan._sideInverses;
    const inv = new Int32Array(sides.length);
    for (let i = 0; i < sides.length; i++) {
        let found = -1;
        for (let j = 0; j < sides.length; j++) {
            if (mapsClose(composeMaps(sides[j].map, sides[i].map), IDENTITY_MAP, 1e-8)) {
                found = j;
                break;
            }
        }
        inv[i] = found;
    }
    plan._sideInverses = inv;
    return inv;
}

function resolveInverseWord(plan, sides, word) {
    if (!word || word.length === 0) return [];
    if (!plan._invWordCache) plan._invWordCache = new Map();
    const key = word.join(',');
    if (plan._invWordCache.has(key)) return plan._invWordCache.get(key);

    const sideInv = getSideInverses(plan, sides);
    let allHaveInv = true;
    const direct = new Array(word.length);
    for (let i = 0; i < word.length; i++) {
        const g = sideInv[word[word.length - 1 - i]];
        if (g < 0) { allHaveInv = false; break; }
        direct[i] = g;
    }
    if (allHaveInv) {
        plan._invWordCache.set(key, direct);
        return direct;
    }

    // Fallback: fold T^{-1}(origin) into F to obtain an exact side-index word for T^{-1}
    let resolved = null;
    if (plan.origin) {
        let wMap = IDENTITY_MAP;
        for (const g of word) wMap = composeMaps(sides[g].map, wMap);
        const invMap = invertMap(wMap);
        const img = applyMap(invMap, plan.origin);
        if (img) {
            const folded = standardFoldPoint(sides, img.p, 256);
            if (folded.inDomain) {
                let checkMap = IDENTITY_MAP;
                for (const g of folded.word) checkMap = composeMaps(sides[g].map, checkMap);
                if (mapsClose(checkMap, invMap, 1e-6)) {
                    resolved = folded.word;
                }
            }
        }
    }
    plan._invWordCache.set(key, resolved);
    return resolved;
}

function cleanAffineMap(T) {
    const M = T.m;
    if (cAbs(M[2]) < 1e-12 * Math.max(cAbs(M[0]), cAbs(M[3]))) {
        return { m: matNormalize([M[0], M[1], [0, 0], M[3]]), anti: T.anti };
    }
    return T;
}

/**
 * Exact double-precision compressed CPU fast fold.
 * Returns { inDomain, p, map, ops, tail, steps, plan } where:
 *   - map = exact det=1 Mobius map { m, anti } taking p0 -> p
 *   - ops = compressed prefix jump ops [{ word, invWord, exp, map }, ...]
 *   - tail = short array of residual side indices applied after ops
 */
export function fastFoldCompressed(group, p0, options = {}) {
    const plan = options.plan || buildFastFoldPlan(group);
    const maxResidualSteps = options.maxResidualSteps !== undefined ? options.maxResidualSteps : DEFAULT_RESIDUAL_CAP;
    const sides = plan._sides || extractSides(group);
    if (!sides) {
        return { inDomain: false, p: [p0[0], p0[1]], map: IDENTITY_MAP, ops: [], tail: [], steps: 0, plan };
    }

    let p = [p0[0], p0[1]];
    let map = IDENTITY_MAP;
    const ops = [];
    const tail = [];
    let steps = 0;

    const pushOp = (word, exp, opMap) => {
        if (exp === 0 || !word || word.length === 0) return;
        const invWord = exp < 0 ? resolveInverseWord(plan, sides, word) : null;
        ops.push({ word, invWord, exp, map: opMap });
        map = cleanAffineMap(composeMaps(opMap, map));
    };

    const pushAxisPower = (axis, k) => {
        if (k === 0) return false;
        const opMap = mobiusPowerMap(axis, k);
        if (!opMap) return false;
        if (k < 0 && !resolveInverseWord(plan, sides, axis.word)) return false;
        const nxt = applyAxisPower(axis, p, 1, k);
        if (!Number.isFinite(nxt.p[0]) || !Number.isFinite(nxt.p[1])) return false;
        p = nxt.p;
        pushOp(axis.word, k, opMap);
        steps++;
        return true;
    };

    if (plan.mode === FAST_MODE_EUCLIDEAN_2D) {
        const { origin, t1, t2, d1, d2, word1, word2 } = plan.lattice;
        const qx = p[0] - origin[0], qy = p[1] - origin[1];
        const n1 = -Math.round(qx * d1[0] + qy * d1[1]);
        const n2 = -Math.round(qx * d2[0] + qy * d2[1]);
        if (n1 !== 0) {
            const m1 = { m: [[1, 0], [n1 * t1[0], n1 * t1[1]], [0, 0], [1, 0]], anti: false };
            pushOp(word1, n1, m1);
        }
        if (n2 !== 0) {
            const m2 = { m: [[1, 0], [n2 * t2[0], n2 * t2[1]], [0, 0], [1, 0]], anti: false };
            pushOp(word2, n2, m2);
        }
        if (n1 !== 0 || n2 !== 0) {
            p = [p[0] + n1 * t1[0] + n2 * t2[0], p[1] + n1 * t1[1] + n2 * t2[1]];
            steps++;
        }
    } else if (plan.mode === FAST_MODE_EUCLIDEAN_1D) {
        const { origin, t1, d1, word1 } = plan.lattice;
        const qx = p[0] - origin[0], qy = p[1] - origin[1];
        const n1 = -Math.round(qx * d1[0] + qy * d1[1]);
        if (n1 !== 0) {
            const m1 = { m: [[1, 0], [n1 * t1[0], n1 * t1[1]], [0, 0], [1, 0]], anti: false };
            pushOp(word1, n1, m1);
            p = [p[0] + n1 * t1[0], p[1] + n1 * t1[1]];
            steps++;
        }
    } else if (plan.mode === FAST_MODE_SPHERICAL_ELLIPTIC) {
        const axis = plan.axes[0];
        let ang;
        if (axis.z2Inf) {
            ang = Math.atan2(p[1] - axis.z1[1], p[0] - axis.z1[0]);
        } else {
            const ux = p[0] - axis.z1[0], uy = p[1] - axis.z1[1];
            const vx = p[0] - axis.z2[0], vy = p[1] - axis.z2[1];
            ang = Math.atan2(uy * vx - ux * vy, ux * vx + uy * vy);
        }
        const dAng = wrapAnglePi(ang - axis.refVal);
        const k = -Math.round(dAng / axis.phi);
        if (k !== 0) pushAxisPower(axis, k);
    } else if (plan.mode === FAST_MODE_KLEINIAN_CYCLIC) {
        const axis = plan.axes[0];
        let lw;
        if (axis.z2Inf) {
            const r2 = (p[0] - axis.z1[0]) ** 2 + (p[1] - axis.z1[1]) ** 2;
            lw = 0.5 * Math.log(Math.max(r2, 1e-300));
        } else {
            const r1_2 = (p[0] - axis.z1[0]) ** 2 + (p[1] - axis.z1[1]) ** 2;
            const r2_2 = (p[0] - axis.z2[0]) ** 2 + (p[1] - axis.z2[1]) ** 2;
            lw = 0.5 * (Math.log(Math.max(r1_2, 1e-300)) - Math.log(Math.max(r2_2, 1e-300)));
        }
        const k = -Math.round((lw - axis.refVal) / axis.ell);
        if (k !== 0) pushAxisPower(axis, k);
    } else if (plan.mode === FAST_MODE_HYPERBOLIC_RING) {
        const hyp = plan.hyperbolic;
        // 1. Optional hasR flip if outside |w| <= 1
        if (hyp.hasRSideIdx >= 0) {
            const w0 = hyp.isIdentityN ? p : (applyMap(hyp.N, p)?.p || null);
            if (w0 && (w0[0] * w0[0] + w0[1] * w0[1]) > 1.0) {
                const img = applyMap(sides[hyp.hasRSideIdx].map, p);
                if (img) {
                    p = img.p;
                    pushOp([hyp.hasRSideIdx], 1, sides[hyp.hasRSideIdx].map);
                    steps++;
                }
            }
        }

        // 2. Pre-ring UHP translation cusp
        for (const axis of plan.axes) {
            if (axis.kind !== AXIS_TRANSLATION) continue;
            const qx = p[0] - axis.origin[0], qy = p[1] - axis.origin[1];
            const k = -Math.round(qx * axis.d1[0] + qy * axis.d1[1]);
            if (k !== 0) pushAxisPower(axis, k);
        }

        // 3. 2-Ring Blaschke angular macro-jump loop
        const runRingLoop = (maxRingIters) => {
            const nIn = hyp.isIdentityN ? { p: [p[0], p[1]] } : applyMap(hyp.N, p);
            if (!nIn) return;
            let w = nIn.p;
            let jumped = false;
            for (let it = 0; it < maxRingIters; it++) {
                const r2 = w[0] * w[0] + w[1] * w[1];
                if (!Number.isFinite(r2)) break;
                const r2Eff = r2 > 1.0 ? 1.0 / r2 : r2;
                if (r2Eff <= hyp.rMin2) break;
                const useOuter = r2Eff > hyp.rSwitch2;
                const ring = useOuter ? hyp.ring1 : hyp.ring0;
                const K = ring.length;
                const ang = Math.atan2(w[1], w[0]);
                const idx = clampNum(Math.floor(((ang + Math.PI) / TWO_PI) * K), 0, K - 1);
                const bin = ring[idx];
                if (!bin || !bin.valid) break;
                const nxt = applyBlaschke(bin, w, 1);
                if (!nxt) break;
                const nr2 = nxt.p[0] * nxt.p[0] + nxt.p[1] * nxt.p[1];
                if (!Number.isFinite(nr2)) break;
                const nr2Eff = nr2 > 1.0 ? 1.0 / nr2 : nr2;
                const oldGap = 1.0 - Math.sqrt(r2Eff);
                if (!(oldGap > 1e-13)) break;
                const newGap = 1.0 - Math.sqrt(nr2Eff);
                if (!(newGap > oldGap * 1.15)) break;
                w = nxt.p;
                const bWord = plan.macroWords[bin.macroPermIdx];
                pushOp(bWord, 1, blaschkeToOrigMap(hyp, bin));
                steps++;
                jumped = true;
            }
            if (jumped) {
                if (hyp.isIdentityN) {
                    p = w;
                } else {
                    const nOut = applyMap(hyp.Ninv, w);
                    if (nOut) p = nOut.p;
                }
            }
        };

        runRingLoop(8);

        // 4. Parabolic cusp & high-order elliptic cone jumps
        if (plan.axes.length > 0 && (1.0 - Math.sqrt(diskR2Eff(hyp.N, hyp.isIdentityN, p))) > 1e-13) {
            for (let pass = 0; pass < 2; pass++) {
                let anyAxis = false;
                let curR2Eff = diskR2Eff(hyp.N, hyp.isIdentityN, p);
                for (const axis of plan.axes) {
                    let k = 0;
                    if (axis.kind === AXIS_TRANSLATION) {
                        const qx = p[0] - axis.origin[0], qy = p[1] - axis.origin[1];
                        k = -Math.round(qx * axis.d1[0] + qy * axis.d1[1]);
                    } else if (axis.kind === AXIS_PARABOLIC) {
                        const dx = p[0] - axis.z0[0], dy = p[1] - axis.z0[1];
                        const d2 = dx * dx + dy * dy;
                        if (d2 > 1e-30) {
                            const ux = dx / d2, uy = -dy / d2;
                            const proj = (axis.tau[0] * ux + axis.tau[1] * uy) * axis.invTau2;
                            k = -Math.round(proj - axis.refProj);
                        }
                    } else if (axis.kind === AXIS_ELLIPTIC) {
                        let ang;
                        if (axis.z2Inf) {
                            ang = Math.atan2(p[1] - axis.z1[1], p[0] - axis.z1[0]);
                        } else {
                            const ux = p[0] - axis.z1[0], uy = p[1] - axis.z1[1];
                            const vx = p[0] - axis.z2[0], vy = p[1] - axis.z2[1];
                            ang = Math.atan2(uy * vx - ux * vy, ux * vx + uy * vy);
                        }
                        const dAng = wrapAnglePi(ang - axis.refVal);
                        k = -Math.round(dAng / axis.phi);
                    }
                    if (k === 0) continue;
                    const cand = applyAxisPower(axis, p, 1, k);
                    if (!Number.isFinite(cand.p[0]) || !Number.isFinite(cand.p[1])) continue;
                    const candR2Eff = diskR2Eff(hyp.N, hyp.isIdentityN, cand.p);
                    if (candR2Eff < curR2Eff) {
                        if (pushAxisPower(axis, k)) {
                            curR2Eff = candR2Eff;
                            anyAxis = true;
                        }
                    }
                }
                if (!anyAxis) break;
                if (curR2Eff > hyp.rMin2) runRingLoop(4);
            }
        }
    } else if (plan.mode === FAST_MODE_KLEINIAN_HYBRID) {
        const hyb = plan.hybrid;
        const S = hyb.atlasSize;
        const maxHybridSteps = Math.max(plan.maxResidualSteps || 64, maxResidualSteps);
        let inDomain = false;
        for (let iter = 0; iter < maxHybridSteps; iter++) {
            const dx = p[0] - hyb.c0[0], dy = p[1] - hyb.c0[1];
            const r2 = dx * dx + dy * dy;
            const R0 = hyb.R0;
            let hemi, qx, qy;
            if (r2 <= R0 * R0) {
                hemi = 0; qx = dx / R0; qy = dy / R0;
            } else {
                hemi = 1; const s = R0 / r2; qx = dx * s; qy = dy * s;
            }
            const ix = clampNum(Math.floor((0.5 * qx + 0.5) * S), 0, S - 1);
            const iy = clampNum(Math.floor((0.5 * qy + 0.5) * S), 0, S - 1);
            const cellVal = hyb.grid[hemi * S * S + iy * S + ix];

            if (cellVal === 1) { inDomain = true; break; }
            if (cellVal >= 2) {
                const code = cellVal - 2;
                const palIdx = code >> 2;
                const isTerminal = (code & 2) !== 0;
                const entry = hyb.palette[palIdx];
                const img = applyMap(entry.M, p);
                if (img) {
                    p = img.p;
                    pushOp(plan.macroWords[sides.length + palIdx], 1, entry.M);
                    steps++;
                    if (isTerminal) { inDomain = true; break; }
                    continue;
                }
            }

            let found = -1;
            for (let g = 0; g < sides.length; g++) {
                if (crossesSide(sides[g], p, EPS)) { found = g; break; }
            }
            if (found < 0) { inDomain = true; break; }

            const tIdx = hyb.sideTrigIdx[found];
            let k = 1;
            if (tIdx >= 0) {
                const tr = hyb.triggers[tIdx];
                if (tr.kind === AXIS_TRANSLATION) {
                    k = Math.max(1, Math.floor(p[0] * tr.d1[0] + p[1] * tr.d1[1] - tr.projMin) + 1);
                } else if (tr.kind === AXIS_PARABOLIC) {
                    const ux0 = p[0] - tr.z0[0], uy0 = p[1] - tr.z0[1];
                    const d2 = ux0 * ux0 + uy0 * uy0;
                    if (d2 > 1e-30) {
                        const ux = ux0 / d2, uy = -uy0 / d2;
                        k = Math.max(1, Math.floor(tr.mScaled[0] * ux + tr.mScaled[1] * uy - tr.cScaled) + 1);
                    }
                } else if (tr.kind === AXIS_LOXODROMIC) {
                    const r1_2 = (p[0] - tr.z1[0]) ** 2 + (p[1] - tr.z1[1]) ** 2;
                    let lw;
                    if (tr.z2Inf) {
                        lw = 0.5 * Math.log(Math.max(r1_2, 1e-300));
                    } else {
                        const r2_2 = (p[0] - tr.z2[0]) ** 2 + (p[1] - tr.z2[1]) ** 2;
                        lw = 0.5 * (Math.log(Math.max(r1_2, 1e-300)) - Math.log(Math.max(r2_2, 1e-300)));
                    }
                    if (lw < tr.Lmin) {
                        k = Math.max(1, Math.floor((tr.Lmin - lw) / tr.ell) + 1);
                    }
                }
            }

            if (tIdx >= 0 && k > 1 && pushAxisPower(hyb.triggers[tIdx], k)) {
                continue;
            }
            const img = applyMap(hyb.sideMaps[found], p);
            if (!img) return { inDomain: false, p, map, ops, tail, steps, plan };
            p = img.p;
            pushOp([found], 1, hyb.sideMaps[found]);
            steps++;
        }
        // Move trailing single-side exp===1 ops into tail (preserving exact order)
        let splitIdx = ops.length;
        while (splitIdx > 0 && ops[splitIdx - 1].exp === 1 && ops[splitIdx - 1].word.length === 1) {
            splitIdx--;
        }
        for (let i = splitIdx; i < ops.length; i++) tail.push(ops[i].word[0]);
        ops.length = splitIdx;
        return { inDomain, p, map, ops, tail, steps, plan };
    }

    // Residual standard fold (exact 2x2 double composition)
    let inDomain = false;
    for (let it = 0; it < maxResidualSteps; it++) {
        let found = -1;
        for (let g = 0; g < sides.length; g++) {
            if (crossesSide(sides[g], p, EPS)) { found = g; break; }
        }
        if (found < 0) { inDomain = true; break; }
        const img = applyMap(sides[found].map, p);
        if (!img) break;
        p = img.p;
        tail.push(found);
        map = cleanAffineMap(composeMaps(sides[found].map, map));
        steps++;
    }
    return { inDomain, p, map, ops, tail, steps, plan };
}

function euclideanMapToSplanes(T) {
    const M = T.m;
    const u = cDiv(M[0], M[3]);
    const b = cDiv(M[1], M[3]);
    const theta = Math.atan2(u[1], u[0]);
    const refs = [];
    if (T.anti) {
        // z -> e^{i theta} conj(z): 1 plane through origin with normal (-sin(theta/2), cos(theta/2))
        refs.push(iPlane([-Math.sin(0.5 * theta), Math.cos(0.5 * theta), 0, 0]));
    } else if (Math.abs(theta) > 1e-14) {
        // z -> e^{i theta} z: 2 planes through origin
        refs.push(iPlane([0, 1, 0, 0]));
        refs.push(iPlane([-Math.sin(0.5 * theta), Math.cos(0.5 * theta), 0, 0]));
    }
    const bLen = Math.hypot(b[0], b[1]);
    if (bLen > 1e-14) {
        const nx = b[0] / bLen, ny = b[1] / bLen;
        refs.push(iPlane([nx, ny, 0, 0]));
        refs.push(iPlane([nx, ny, 0, 0.5 * bLen]));
    }
    return refs;
}

/**
 * Fast CPU drop-in replacement for Group.toFundDomain({ pnt, maxIterations }) that
 * synthesizes a compact (<= 5 reflections) ITransform directly from the exact 2x2
 * Mobius map and builds the exact generator word string.
 *
 * Options:
 *   - maxIterations (default 200): step cap for fallback / non-accelerated groups
 *   - plan: optional pre-built FastFoldPlan
 *   - lazyPlan (default false): if true and group has no cached plan yet, try a tiny
 *       24-step greedy fold first so 1-shot throwaway groups pay zero plan-build cost
 *   - maxWordLen (default 200000): max expanded word string length (0 skips word build)
 */
export function fastFoldToITransform(group, pnt, options = {}) {
    const maxIterations = options.maxIterations !== undefined ? options.maxIterations : 200;
    const maxWordLen = options.maxWordLen !== undefined ? options.maxWordLen : 200000;
    const lazyPlan = !!options.lazyPlan;

    // Non-planar points (3D or infinity): delegate directly to standard toFundDomain
    if (!group || !pnt || pnt.type !== SPLANE_POINT || !Array.isArray(pnt.v) ||
        !Number.isFinite(pnt.v[0]) || !Number.isFinite(pnt.v[1]) ||
        Math.abs(pnt.v[2] || 0) > 1e-12 || Math.abs(pnt.v[3] || 0) > 1e-12) {
        return group.toFundDomain({ pnt, maxIterations });
    }

    // Lazy plan mode: honor small explicit budgets (<= 24) consistently regardless of cache,
    // and avoid building an atlas/ring table on uncached groups if pnt is nearby.
    if (lazyPlan && !options.plan && (maxIterations <= 24 || !hasCachedFastFoldPlan(group))) {
        const quickSteps = Math.min(24, maxIterations);
        const quick = group.toFundDomain({ pnt, maxIterations: quickSteps });
        if (quick.inDomain || quickSteps >= maxIterations) return quick;
    }

    const plan = options.plan || buildFastFoldPlan(group);
    if (!plan || plan.mode === FAST_MODE_NONE) {
        return group.toFundDomain({ pnt, maxIterations });
    }

    const res = fastFoldCompressed(group, [pnt.v[0], pnt.v[1]], {
        plan,
        maxResidualSteps: Math.max(plan.maxResidualSteps || DEFAULT_RESIDUAL_CAP, Math.min(maxIterations, 128)),
    });
    if (!res.inDomain) {
        return { inDomain: false, transform: new ITransform(), pnt: iPoint([res.p[0], res.p[1], 0, 0]), word: '' };
    }

    const revITrs = group.getReverseITransforms();
    const fd = group.getFundDomain();
    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : null;

    let transform;
    let pntOut;

    if (res.ops.length === 0 && res.tail.length === 0) {
        transform = new ITransform([], '');
        pntOut = pnt;
    } else if (res.ops.length === 0 && res.tail.length <= 2) {
        // Tiny direct fold: concat exact side transforms with zero matrix-to-splane overhead
        transform = new ITransform([], '');
        pntOut = pnt;
        for (const g of res.tail) {
            const tr = revITrs[g];
            pntOut = tr.transform(pntOut);
            transform.concat(tr);
        }
    } else {
        const M = res.map.m;
        const refs = isEuclideanMap(res.map)
            ? euclideanMapToSplanes(res.map)
            : mobiusToSplanes([[M[0], M[1]], [M[2], M[3]]], res.map.anti);
        if (!refs) {
            return group.toFundDomain({ pnt, maxIterations });
        }
        transform = new ITransform(refs, '');
        pntOut = iPoint([res.p[0], res.p[1], 0, 0]);
    }

    // Exact U4 boundary polish (0-4 steps) matching Group.toFundDomain's strict `> 0` rule
    const polishTail = [];
    let polished = false;
    for (let k = 0; k < 4; k++) {
        let found = -1;
        for (let i = 0; i < fd.length; i++) {
            if (U4.sigDistanceSP(fd[i], pntOut) > 0 && Group.withinWallBounds(walls && walls[i], pntOut)) {
                found = i;
                break;
            }
        }
        if (found < 0) { polished = true; break; }
        const tr = revITrs[found];
        pntOut = tr.transform(pntOut);
        transform.concat(tr);
        polishTail.push(found);
    }
    if (!polished) {
        // Check once more after the 4th step
        polished = true;
        for (let i = 0; i < fd.length; i++) {
            if (U4.sigDistanceSP(fd[i], pntOut) > 0 && Group.withinWallBounds(walls && walls[i], pntOut)) {
                polished = false;
                break;
            }
        }
    }
    if (transform.ref.length > 5) transform.doFactorization();

    // Build exact generator word string if requested and within maxWordLen
    if (maxWordLen > 0 && !(res.ops.length === 0 && res.tail.length <= 2 && polishTail.length === 0)) {
        const sideWords = revITrs.map(t => (t && typeof t.getWord === 'function' ? t.getWord() : '') || '');
        const wordStrOf = (arr) => {
            let s = '';
            for (let i = 0; i < arr.length; i++) s += sideWords[arr[i]];
            return s;
        };
        let totalLen = 0;
        let canBuild = true;
        const opChunks = [];
        for (const op of res.ops) {
            const eff = op.exp >= 0 ? op.word : op.invWord;
            if (!eff) { canBuild = false; break; }
            const chunk = wordStrOf(eff);
            const cnt = Math.abs(op.exp);
            totalLen += chunk.length * cnt;
            if (totalLen > maxWordLen) { canBuild = false; break; }
            opChunks.push({ chunk, cnt });
        }
        if (canBuild) {
            const tailStr = wordStrOf(res.tail) + wordStrOf(polishTail);
            totalLen += tailStr.length;
            if (totalLen <= maxWordLen) {
                let w = '';
                for (const c of opChunks) w += c.chunk.repeat(c.cnt);
                w += tailStr;
                transform.word = w;
            }
        }
    }

    return {
        inDomain: polished,
        transform,
        pnt: pntOut,
        word: transform.getWord(),
        ops: res.ops,
        fastSteps: res.steps,
    };
}
