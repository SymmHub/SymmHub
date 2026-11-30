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
    isPlanarTransform,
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
const DEFAULT_RESIDUAL_CAP = 64;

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

function buildEuclideanPlan(group, sides, origin) {
    const isos = sides.map(s => toEuclideanIso(s.map));
    const idIso = { rot: [1, 0], tau: [0, 0], anti: false };

    // Schreier BFS on the finite point group P = rho(G) subset O(2)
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

    // Characteristic scale of the fundamental domain
    const scale = Math.max(
        1e-4,
        ...sides.map(s => Math.abs(sideDist(s.splane, origin))),
        ...translations.map(vLen)
    );
    const lat = reduceLatticeVectors(translations, scale);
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

    // Quadratic c z^2 + (d - a) z - b = 0
    const ad = cSub(a, d);
    const disc = cAdd(cMul(ad, ad), cMul([4, 0], cMul(b, c)));
    const sq = cSqrt(disc);
    const twoC = [2 * c[0], 2 * c[1]];
    const z1 = cDiv(cAdd(ad, sq), twoC);
    const z2 = cDiv(cSub(ad, sq), twoC);

    if (cAbs(cSub(z1, z2)) < 1e-7 * (1 + cAbs(z1))) {
        return { kind: 'parabolic', z0: z1 };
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
    const p1 = applyMap(map, z1);
    if (z2Inf) {
        // Must fix z1 (and infinity)
        return !!p1 && cAbs(cSub(p1.p, z1)) < tol && cAbs(map.m[2]) < 1e-7 * Math.max(1, cAbs(map.m[0]), cAbs(map.m[3]));
    }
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

// ── Main planner entry point ─────────────────────────────────────────────────

const mPlanCache = new WeakMap();

/**
 * Analyze `group` and build a FastFoldPlan (cached per Group object).
 * Returns a plan with mode === FAST_MODE_NONE if the group is non-planar,
 * empty, or not accelerated in the current phase.
 */
export function buildFastFoldPlan(group) {
    if (!group) return { mode: FAST_MODE_NONE, sideCount: 0, powerWords: [], commutePairs: [], axes: [], lattice: null };
    if (mPlanCache.has(group)) return mPlanCache.get(group);

    const plan = computeFastFoldPlan(group);
    mPlanCache.set(group, plan);
    return plan;
}

function computeFastFoldPlan(group) {
    const none = { mode: FAST_MODE_NONE, sideCount: 0, origin: null, lattice: null, axes: [], powerWords: [], commutePairs: [], maxResidualSteps: DEFAULT_RESIDUAL_CAP };
    const sides = extractSides(group);
    if (!sides || sides.length === 0) return none;

    const origin = findInteriorPoint(group, sides);
    if (!origin) return { ...none, sideCount: sides.length };

    const geom = groupGeometry(group);

    // 1. Euclidean (Wallpaper, Frieze, Euclidean point groups)
    if (geom.kind === 'euclidean' && sides.every(s => s.splane.type === SPLANE_PLANE && isEuclideanMap(s.map))) {
        const eucPlan = buildEuclideanPlan(group, sides, origin);
        if (eucPlan) return eucPlan;
        // Rank-0 Euclidean point group (*n, n): check elliptic rotation
        const ellPlan = buildSphericalEllipticPlan(sides, origin);
        if (ellPlan) return ellPlan;
    }

    // 2. Spherical (Dihedral *nn..22n and Polyhedral *532..332),
    //    plus elementary dihedral/cyclic groups whose 2-side domain leaves domainAbsolute underdetermined (*nn/nn off-center)
    if (geom.kind === 'spherical') {
        const sphPlan = buildSphericalEllipticPlan(sides, origin, false);
        if (sphPlan) return sphPlan;
    } else {
        const elemEllPlan = buildSphericalEllipticPlan(sides, origin, true);
        if (elemEllPlan) return elemEllPlan;
    }

    // 3. Rank-1 Cyclic Loxodromic / Hyperbolic (Group_Cyclic, etc.)
    const cycPlan = buildCyclicLoxodromicPlan(sides, origin);
    if (cycPlan) return cycPlan;

    // Hyperbolic (Phase 2) & general Kleinian (Phase 3) fall through to NONE in Phase 1
    return { ...none, sideCount: sides.length, origin };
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

    const sides = extractSides(group);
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
