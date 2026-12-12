//
//  AttractorBoxFit.js
//
//  Pure-math geometry & coordinate helpers for SymChaos's unified transform model:
//    - Single user-facing transform `attTrans` (A0) in canonical group space G0
//    - Automatically fitted pattern box B0 enclosing the fundamental domain FD(G0)
//      (or the attractor's folded/unfolded extent for unbounded / no-symmetry cases)
//    - World pattern box B = Tg ∘ B0, where Tg is SymRenderer's `symmetry.transform`
//
//  Because both A = Tg ∘ A0 and B = Tg ∘ B0 ride rigidly with Tg, moving/rotating/
//  scaling the symmetry group leaves B^-1 ∘ A = B0^-1 ∘ A0 and B^-1(G) = B0^-1(G0)
//  invariant — preventing cropping AND avoiding unnecessary histogram restarts.
//

import {
    SPLANE_SPHERE,
    SPLANE_PLANE,
    TORADIANS,
    TODEGREE,
    iPoint,
    cMul,
    cDiv,
    cAdd,
    cSub,
    cPolar,
    cAbs,
    cArg,
    groupWalls,
    domainAbsolute,
    domainBox,
    FAST_MODE_NONE,
    buildFastFoldPlan,
    fastFoldPoint,
} from './modules.js';

const MIN_BOX_SCALE = 1e-4;
const MAX_BOX_SCALE = 1e4;
const DEFAULT_PROBE_WARMUP = 40;
const DEFAULT_PROBE_STEPS = 700;
const DIVERGE_R2 = 1e6;
const ROTATION_SAVE_THRESHOLD = 0.94; // only rotate away from 0° if half-side shrinks > 6%

// ── Group Transform Similarity Algebra ───────────────────────────────────────
//
// SymRenderer applies Tg(p) = s * R(rot) * (p + t)  (lib/symhublib/sym_utils.js)
// In complex form: Tg(p) = Sg * p + Cg, where Sg = s * e^(i*rot), Cg = Sg * t.

function finiteNum(v, fallback) {
    return (typeof v === 'number' && Number.isFinite(v)) ? v : fallback;
}

export function normalizeGroupTransform(gt) {
    if (!gt || typeof gt !== 'object') {
        return { translationX: 0, translationY: 0, rotation: 0, scale: 1 };
    }
    const scale = finiteNum(gt.scale, 1);
    return {
        translationX: finiteNum(gt.translationX, 0),
        translationY: finiteNum(gt.translationY, 0),
        rotation:     finiteNum(gt.rotation, 0),
        scale:        Math.abs(scale) > 1e-9 ? scale : 1,
    };
}

export function groupTransformToAffine(gt) {
    const t = normalizeGroupTransform(gt);
    const S = cPolar(t.scale, t.rotation * TORADIANS);
    const C = cMul(S, [t.translationX, t.translationY]);
    return { scale: S, center: C };
}

export function groupPointToWorld(p, gt) {
    const { scale: S, center: C } = groupTransformToAffine(gt);
    return cAdd(cMul(S, p), C);
}

export function worldPointToGroup(w, gt) {
    const { scale: S, center: C } = groupTransformToAffine(gt);
    return cDiv(cSub(w, C), S);
}

export function similarityToAffine(t) {
    const scale = Math.max(1e-9, finiteNum(t?.scale, 1));
    const angle = finiteNum(t?.angle, 0);
    return {
        scale:  cPolar(scale, angle * TORADIANS),
        center: [finiteNum(t?.centerX, 0), finiteNum(t?.centerY, 0)],
    };
}

export function affineToSimilarity({ scale, center }) {
    const s = Math.max(1e-9, cAbs(scale));
    let deg = cArg(scale) * TODEGREE;
    if (!Number.isFinite(deg)) deg = 0;
    return {
        centerX: finiteNum(center[0], 0),
        centerY: finiteNum(center[1], 0),
        scale:   s,
        angle:   deg,
    };
}

/** Compose two similarities M1 ∘ M2: z -> M1(M2(z)). */
export function composeSimilarities(m1, m2) {
    const a1 = similarityToAffine(m1);
    const a2 = similarityToAffine(m2);
    return affineToSimilarity({
        scale:  cMul(a1.scale, a2.scale),
        center: cAdd(cMul(a1.scale, a2.center), a1.center),
    });
}

/** Compose group transform Tg with a group-local box B0 -> world box B = Tg ∘ B0. */
export function composeBoxWithGroupTransform(box0, gt) {
    const g = groupTransformToAffine(gt);
    const b = similarityToAffine(box0);
    return affineToSimilarity({
        scale:  cMul(g.scale, b.scale),
        center: cAdd(cMul(g.scale, b.center), g.center),
    });
}

/** Map a world-space box B back to canonical group space: B0 = Tg^-1 ∘ B. */
export function worldBoxToLocalBox(worldBox, gt) {
    const g = groupTransformToAffine(gt);
    const b = similarityToAffine(worldBox);
    return affineToSimilarity({
        scale:  cDiv(b.scale, g.scale),
        center: cDiv(cSub(b.center, g.center), g.scale),
    });
}

/**
 * Losslessly convert a legacy (attTrans, patternTransform, groupTransform) triple
 * into a single canonical group-relative attTrans A0:
 *   - If legacy attTrans.absolute === false: A_world = B_old ∘ A_old, A0 = Tg^-1 ∘ A_world
 *   - If legacy attTrans.absolute === true:  A_world = A_old,         A0 = Tg^-1 ∘ A_world
 */
export function convertLegacyAttTransToGroup({ attTrans, patternTransform, groupTransform }) {
    const at = attTrans || { absolute: true, centerX: 0, centerY: 0, scale: 1, angle: 0 };
    const worldAtt = (at.absolute === false && patternTransform)
        ? composeSimilarities(patternTransform, at)
        : {
            centerX: finiteNum(at.centerX, 0),
            centerY: finiteNum(at.centerY, 0),
            scale:   Math.max(1e-9, finiteNum(at.scale, 1)),
            angle:   finiteNum(at.angle, 0),
        };
    return worldBoxToLocalBox(worldAtt, groupTransform);
}

// ── Convex Hull & Minimum Enclosing Oriented Square ──────────────────────────

function cross2(o, a, b) {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function convexHull(points) {
    const pts = points
        .filter(p => p && Number.isFinite(p[0]) && Number.isFinite(p[1]))
        .map(p => [p[0], p[1]]);
    if (pts.length <= 2) return pts;

    pts.sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
    const dedup = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
        const prev = dedup[dedup.length - 1];
        if (Math.hypot(pts[i][0] - prev[0], pts[i][1] - prev[1]) > 1e-10) {
            dedup.push(pts[i]);
        }
    }
    if (dedup.length <= 2) return dedup;

    const lower = [];
    for (const p of dedup) {
        while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
            lower.pop();
        }
        lower.push(p);
    }
    const upper = [];
    for (let i = dedup.length - 1; i >= 0; i--) {
        const p = dedup[i];
        while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
            upper.pop();
        }
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
}

function evalSquareAtAngle(hull, theta) {
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    let uMin = Infinity, uMax = -Infinity;
    let vMin = Infinity, vMax = -Infinity;
    for (let i = 0; i < hull.length; i++) {
        const x = hull[i][0];
        const y = hull[i][1];
        const u = cs * x + sn * y;
        const v = -sn * x + cs * y;
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
    }
    const uMid = 0.5 * (uMin + uMax);
    const vMid = 0.5 * (vMin + vMax);
    const half = 0.5 * Math.max(uMax - uMin, vMax - vMin);
    return {
        centerX: cs * uMid - sn * vMid,
        centerY: sn * uMid + cs * vMid,
        half,
        angle:   theta * TODEGREE,
    };
}

/**
 * Compute an oriented enclosing square { centerX, centerY, scale, angle }
 * for a set of 2D points, with optional safety padding for pointSize/AA/crown.
 *
 * Maps clip [-1, 1]^2 -> world via: w = center + scale * R(angle) * q.
 */
export function fitOrientedSquare(points, opt = {}) {
    const {
        relPad       = 0.025,
        absPad       = 0,
        pointSize    = 1,
        bufferWidth  = 1000,
        allowRotate  = true,
    } = opt;

    const hull = convexHull(points);
    if (hull.length === 0) {
        return { centerX: 0, centerY: 0, scale: 1, angle: 0 };
    }

    const base = evalSquareAtAngle(hull, 0);
    let best = base;

    if (allowRotate && hull.length >= 2 && base.half > 1e-9) {
        const STEPS = 60;
        const step = (Math.PI * 0.5) / STEPS;
        let bestTheta = 0;
        for (let i = 1; i < STEPS; i++) {
            const theta = i * step;
            const cand = evalSquareAtAngle(hull, theta);
            if (cand.half < best.half) {
                best = cand;
                bestTheta = theta;
            }
        }
        // Fine local refinement around bestTheta
        if (bestTheta > 0) {
            const fineStep = step / 10;
            for (let k = -10; k <= 10; k++) {
                const theta = bestTheta + k * fineStep;
                if (theta < 0 || theta >= Math.PI * 0.5) continue;
                const cand = evalSquareAtAngle(hull, theta);
                if (cand.half < best.half) best = cand;
            }
        }
        // Keep clean axis-aligned box unless rotating meaningfully reduces scale
        if (best.half >= base.half * ROTATION_SAVE_THRESHOLD) {
            best = base;
        }
    }

    const rawHalf = Math.max(MIN_BOX_SCALE, best.half);
    const bw = Math.max(64, finiteNum(bufferWidth, 1000));
    const ps = Math.max(1, finiteNum(pointSize, 1));
    const pixelPad = ((ps + 4) / bw) * (2 * rawHalf);
    const margin = Math.max(finiteNum(absPad, 0), pixelPad);
    const paddedScale = Math.min(MAX_BOX_SCALE, Math.max(MIN_BOX_SCALE, rawHalf * (1 + relPad) + margin));

    // Normalize angle to (-45, 45] for neat display
    let angle = best.angle;
    if (angle > 45) angle -= 90;
    if (Math.abs(angle) < 1e-4) angle = 0;

    return {
        centerX: best.centerX,
        centerY: best.centerY,
        scale:   paddedScale,
        angle,
    };
}

// ── Fundamental Domain Analysis & Boundary Sampling ──────────────────────────

function sigDist2D(sp, p) {
    const v = sp.v;
    if (sp.type === SPLANE_PLANE) {
        return v[0] * p[0] + v[1] * p[1] - v[3];
    }
    const dx = p[0] - v[0];
    const dy = p[1] - v[1];
    const r = v[3];
    const d = Math.hypot(dx, dy);
    return r >= 0 ? (d - r) : (-r - d);
}

function insideFundDomain(sides, p, eps = 1e-6) {
    for (let i = 0; i < sides.length; i++) {
        if (sigDist2D(sides[i], p) > eps) return false;
    }
    return true;
}

function getModelDiskFromAbsolute(fd) {
    const abs = domainAbsolute(fd);
    if (abs && abs.kind === 'hyperbolic' && Number.isFinite(abs.r) && abs.r > 0) {
        return { center: abs.c, radius: abs.r };
    }
    return null;
}

function splaneIntersections2D(s1, s2) {
    if (s1.type === SPLANE_PLANE && s2.type === SPLANE_PLANE) {
        const [a1, b1, , d1] = s1.v;
        const [a2, b2, , d2] = s2.v;
        const det = a1 * b2 - b1 * a2;
        if (Math.abs(det) < 1e-12) return [];
        return [[(d1 * b2 - b1 * d2) / det, (a1 * d2 - d1 * a2) / det]];
    }
    if (s1.type === SPLANE_SPHERE && s2.type === SPLANE_PLANE) {
        return splaneIntersections2D(s2, s1);
    }
    if (s1.type === SPLANE_PLANE && s2.type === SPLANE_SPHERE) {
        const [nx, ny, , d] = s1.v;
        const len = Math.hypot(nx, ny);
        if (len < 1e-12) return [];
        const ux = nx / len, uy = ny / len, ud = d / len;
        const [cx, cy, , r] = s2.v;
        const R = Math.abs(r);
        const h = ux * cx + uy * cy - ud;
        if (Math.abs(h) > R + 1e-9) return [];
        const fx = cx - h * ux;
        const fy = cy - h * uy;
        const t = Math.sqrt(Math.max(0, R * R - h * h));
        if (t < 1e-9) return [[fx, fy]];
        return [[fx - t * uy, fy + t * ux], [fx + t * uy, fy - t * ux]];
    }
    if (s1.type === SPLANE_SPHERE && s2.type === SPLANE_SPHERE) {
        const [x1, y1, , r1] = s1.v;
        const [x2, y2, , r2] = s2.v;
        const R1 = Math.abs(r1), R2 = Math.abs(r2);
        const dx = x2 - x1, dy = y2 - y1;
        const dist = Math.hypot(dx, dy);
        if (dist < 1e-12 || dist > R1 + R2 + 1e-9 || dist < Math.abs(R1 - R2) - 1e-9) return [];
        const a = (R1 * R1 - R2 * R2 + dist * dist) / (2 * dist);
        const h = Math.sqrt(Math.max(0, R1 * R1 - a * a));
        const mx = x1 + (a * dx) / dist;
        const my = y1 + (a * dy) / dist;
        if (h < 1e-9) return [[mx, my]];
        const px = (-dy * h) / dist;
        const py = (dx * h) / dist;
        return [[mx + px, my + py], [mx - px, my - py]];
    }
    return [];
}

function findFundDomainCorners(sides, disk = null, eps = 1e-5) {
    const corners = [];
    for (let i = 0; i < sides.length; i++) {
        for (let j = i + 1; j < sides.length; j++) {
            const pts = splaneIntersections2D(sides[i], sides[j]);
            for (const p of pts) {
                if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
                if (disk) {
                    const dx = p[0] - disk.center[0];
                    const dy = p[1] - disk.center[1];
                    if (dx * dx + dy * dy > disk.radius * disk.radius * (1 + 1e-4)) continue;
                }
                let ok = true;
                for (let k = 0; k < sides.length; k++) {
                    if (k === i || k === j) continue;
                    if (sigDist2D(sides[k], p) > eps) { ok = false; break; }
                }
                if (ok) corners.push(p);
            }
        }
    }
    return corners;
}

function sampleFundDomainPoints(sides, { walls, disk, clipBox, samples = 96 } = {}) {
    const [x0, y0, x1, y1] = clipBox;
    const span = Math.max(1, x1 - x0, y1 - y0);
    const eps = 1e-5 * span;

    const inDisk = (p) => {
        if (!disk) return true;
        const dx = p[0] - disk.center[0];
        const dy = p[1] - disk.center[1];
        return dx * dx + dy * dy <= disk.radius * disk.radius * (1 + 1e-5);
    };
    const inClip = (p) => (
        p[0] >= x0 - eps && p[0] <= x1 + eps &&
        p[1] >= y0 - eps && p[1] <= y1 + eps
    );

    const pts = [];
    const take = (p, skipIdx = -1) => {
        if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
        if (!inClip(p) || !inDisk(p)) return;
        for (let j = 0; j < sides.length; j++) {
            if (j === skipIdx) continue;
            if (sigDist2D(sides[j], p) > eps) return;
        }
        pts.push([p[0], p[1]]);
    };

    // Exact corners (line-line, line-circle, and circle-circle intersections)
    const corners = findFundDomainCorners(sides, disk, eps);
    for (const c of corners) {
        take(c, -1);
    }

    // Sample each side (circle arcs or line segments clipped to clipBox)
    for (let k = 0; k < sides.length; k++) {
        const sp = sides[k];
        if (sp.type === SPLANE_SPHERE) {
            const [cx, cy, , r] = sp.v;
            const R = Math.abs(r);
            for (let i = 0; i < samples; i++) {
                const t = (2 * Math.PI * i) / samples;
                take([cx + R * Math.cos(t), cy + R * Math.sin(t)], k);
            }
        } else if (sp.type === SPLANE_PLANE) {
            const [nx, ny, , d] = sp.v;
            const len2 = nx * nx + ny * ny || 1;
            const len = Math.sqrt(len2);
            const foot = [(nx * d) / len2, (ny * d) / len2];
            const dir = [-ny / len, nx / len];
            let u0 = -Infinity, u1 = Infinity;
            const clipAxis = (f, e, lo, hi) => {
                if (Math.abs(e) < 1e-14) {
                    return f >= lo - eps && f <= hi + eps;
                }
                const ua = (lo - f) / e;
                const ub = (hi - f) / e;
                u0 = Math.max(u0, Math.min(ua, ub));
                u1 = Math.min(u1, Math.max(ua, ub));
                return true;
            };
            if (!clipAxis(foot[0], dir[0], x0, x1)) continue;
            if (!clipAxis(foot[1], dir[1], y0, y1)) continue;
            if (!(u0 <= u1) || !Number.isFinite(u0) || !Number.isFinite(u1)) continue;
            const nSteps = Math.max(16, Math.min(samples, 64));
            for (let i = 0; i <= nSteps; i++) {
                const u = u0 + ((u1 - u0) * i) / nSteps;
                take([foot[0] + u * dir[0], foot[1] + u * dir[1]], k);
            }
        }
    }

    // Arc of the hyperbolic model disk (if the FD reaches the ideal boundary)
    if (disk) {
        for (let i = 0; i < samples; i++) {
            const t = (2 * Math.PI * i) / samples;
            take([disk.center[0] + disk.radius * Math.cos(t), disk.center[1] + disk.radius * Math.sin(t)], -1);
        }
    }

    // Intersections of FD interior with the clipBox perimeter (important for unbounded FDs)
    const nEdge = 32;
    for (let i = 0; i <= nEdge; i++) {
        const t = i / nEdge;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        take([x, y0], -1);
        take([x, y1], -1);
        take([x0, y], -1);
        take([x1, y], -1);
    }

    return pts;
}

/**
 * Inspect a canonical group's fundamental domain:
 * returns { kind: 'none' | 'bounded' | 'unbounded', sides, walls, disk, box, points }.
 */
export function analyzeFundDomain(group) {
    if (!group || typeof group.getFundDomain !== 'function') {
        return { kind: 'none', sides: [], walls: null, disk: null, box: null, points: [] };
    }
    const fd = group.getFundDomain();
    const sides = (fd || []).filter(sp => sp && sp.v && (sp.type === SPLANE_SPHERE || sp.type === SPLANE_PLANE));
    if (sides.length === 0) {
        return { kind: 'none', sides: [], walls: null, disk: null, box: null, points: [] };
    }

    const walls = groupWalls(group);
    const disk = getModelDiskFromAbsolute(sides);

    let reach = 1;
    for (const sp of sides) {
        const [a, b, , c] = sp.v;
        const r = sp.type === SPLANE_SPHERE
            ? Math.hypot(a, b) + Math.abs(c)
            : Math.abs(c) / (Math.hypot(a, b) || 1);
        if (Number.isFinite(r)) reach = Math.max(reach, r);
    }
    if (disk) {
        reach = Math.max(reach, Math.hypot(disk.center[0], disk.center[1]) + disk.radius);
    }

    const W1 = Math.max(4, 3 * reach + 2);
    const W2 = W1 * 2;
    const box1 = domainBox(fd, { walls, window: W1, samples: 128 });
    const box2 = domainBox(fd, { walls, window: W2, samples: 128 });

    if (!box1 || !box2) {
        return { kind: 'none', sides, walls, disk, box: null, points: [] };
    }

    const tol = 1e-3 * Math.max(1, reach);
    const grewX0 = Math.abs(box2[0] - box1[0]) > tol;
    const grewY0 = Math.abs(box2[1] - box1[1]) > tol;
    const grewX1 = Math.abs(box2[2] - box1[2]) > tol;
    const grewY1 = Math.abs(box2[3] - box1[3]) > tol;
    const grew = grewX0 || grewY0 || grewX1 || grewY1;
    const boundedAxes = [
        grewX0 ? null : box1[0],
        grewY0 ? null : box1[1],
        grewX1 ? null : box1[2],
        grewY1 ? null : box1[3],
    ];

    if (!grew) {
        const pad = 1e-3 * Math.max(1, box1[2] - box1[0], box1[3] - box1[1]);
        const clipBox = [box1[0] - pad, box1[1] - pad, box1[2] + pad, box1[3] + pad];
        const points = sampleFundDomainPoints(sides, { walls, disk, clipBox, samples: 96 });
        if (points.length === 0) {
            points.push([box1[0], box1[1]], [box1[2], box1[1]], [box1[2], box1[3]], [box1[0], box1[3]]);
        }
        return { kind: 'bounded', sides, walls, disk, box: box1, boundedAxes, points };
    }

    return { kind: 'unbounded', sides, walls, disk, box: box1, boundedAxes, points: [] };
}

// ── Fast CPU Attractor Reach Prober (for Unbounded FDs & No-Symmetry Mode) ──

function makeFolder(group, maxIter) {
    if (!group) return (p) => p;
    const plan = buildFastFoldPlan(group);
    const useFast = !!(plan && plan.mode !== FAST_MODE_NONE);
    const foldOpt = useFast ? { plan, maxResidualSteps: maxIter } : null;
    return (p) => {
        if (useFast) {
            const res = fastFoldPoint(group, [p[0], p[1]], foldOpt);
            return res && res.p ? [res.p[0], res.p[1]] : [p[0], p[1]];
        }
        if (typeof group.toFundDomain === 'function') {
            const ip = iPoint([p[0], p[1], 0, 0]);
            group.toFundDomain({ pnt: ip, maxIterations: maxIter });
            return [ip.v[0], ip.v[1]];
        }
        return [p[0], p[1]];
    };
}

/**
 * Sample the attractor orbit in canonical group space G0 (via A0 = attTrans).
 * - If `foldMode === 'orbit'`, folds each iteration into `group`'s FD (matches orbit symmetry ON).
 * - If `foldMode === 'filter'`, iterates unfolded and keeps points inside `sides` (unbounded FD with orbit symmetry OFF).
 * - If `foldMode === 'none'`, iterates unfolded and keeps all bounded points (No Symmetry).
 */
export function probeAttractorPoints({
    attractor,
    attTrans,
    group = null,
    sides = null,
    foldMode = 'none',
    maxIter = 8,
    warmup = DEFAULT_PROBE_WARMUP,
    samples = DEFAULT_PROBE_STEPS,
    cloudCenterX = 0,
    cloudCenterY = 0,
}) {
    const A = similarityToAffine(attTrans);
    const out = [];
    const fallbackOut = [];

    if (!attractor || typeof attractor.cpuIteratePoint !== 'function') {
        return out;
    }

    const foldPoint = (foldMode === 'orbit' && group) ? makeFolder(group, maxIter) : null;
    const seeds = [
        [cloudCenterX + 0.13, cloudCenterY - 0.17],
        [cloudCenterX - 0.29, cloudCenterY + 0.23],
        [cloudCenterX + 0.41, cloudCenterY + 0.11],
    ];
    const perSeed = Math.max(60, Math.ceil(samples / seeds.length));

    for (const seed of seeds) {
        const p0 = { x: seed[0], y: seed[1] };
        const p1 = { x: 0, y: 0 };
        let alive = true;

        for (let i = 0; i < warmup + perSeed; i++) {
            attractor.cpuIteratePoint(p0, p1);
            if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y) ||
                (p1.x * p1.x + p1.y * p1.y) > DIVERGE_R2) {
                alive = false;
                break;
            }
            let nextAttX = p1.x;
            let nextAttY = p1.y;
            let pg = cAdd(cMul(A.scale, [p1.x, p1.y]), A.center);

            if (foldPoint) {
                pg = foldPoint(pg);
                if (!Number.isFinite(pg[0]) || !Number.isFinite(pg[1]) ||
                    (pg[0] * pg[0] + pg[1] * pg[1]) > DIVERGE_R2) {
                    alive = false;
                    break;
                }
                const back = cDiv(cSub(pg, A.center), A.scale);
                nextAttX = back[0];
                nextAttY = back[1];
            }

            p0.x = nextAttX;
            p0.y = nextAttY;

            if (i >= warmup) {
                if (!Number.isFinite(pg[0]) || !Number.isFinite(pg[1])) continue;
                if (pg[0] * pg[0] + pg[1] * pg[1] > DIVERGE_R2) continue;
                if (foldMode === 'filter' && sides && sides.length) {
                    if (insideFundDomain(sides, pg, 1e-4)) {
                        out.push(pg);
                    } else if (fallbackOut.length < 200) {
                        fallbackOut.push(pg);
                    }
                } else {
                    out.push(pg);
                }
            }
        }
        if (!alive) continue;
    }

    if (out.length >= 8) return out;
    // If unfolded attractor barely intersected an unbounded FD, fall back to folded samples
    if (foldMode === 'filter' && fallbackOut.length >= 8 && group) {
        const folder = makeFolder(group, maxIter);
        return fallbackOut.map(p => folder(p))
            .filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]) && (p[0] * p[0] + p[1] * p[1]) <= DIVERGE_R2);
    }
    return out;
}

function attFrameCornersInGroup(attTrans, r = 2.0) {
    const A = similarityToAffine(attTrans);
    const corners = [[-r, -r], [r, -r], [r, r], [-r, r]];
    return corners.map(c => cAdd(cMul(A.scale, c), A.center));
}

function boundsOfPoints(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i++) {
        const [x, y] = pts[i];
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
    }
    return (x0 <= x1 && y0 <= y1) ? [x0, y0, x1, y1] : null;
}

// ── Main Auto-Fit Entry Point ────────────────────────────────────────────────

/**
 * Determine whether rendering symmetry is active on any enabled pattern-sampling
 * visualization layer (e.g. VisualizationImage / VisualizationColormap).
 */
export function isVisualSymmetryEnabled(visLayers) {
    if (!Array.isArray(visLayers) || visLayers.length === 0) return true;
    let sawImageLayer = false;
    for (const layer of visLayers) {
        if (!layer || !layer.enabled) continue;
        const cls = typeof layer.getClassName === 'function' ? layer.getClassName() : '';
        if (cls === 'VisualizationOverlay') continue;
        sawImageLayer = true;
        if (layer.useSymmetry !== false) return true;
    }
    // If only overlay layers exist, treat symmetry as enabled by default
    return !sawImageLayer;
}

/**
 * Compute the canonical group-local pattern box B0 and world pattern box B = Tg ∘ B0.
 *
 * Returns:
 *   {
 *     localBox: { centerX, centerY, scale, angle },
 *     worldBox: { centerX, centerY, scale, angle },
 *     mode:     'bounded-fd' | 'unbounded-fd' | 'attractor-bounds',
 *     fdCenter: [cx, cy],   // useful for "Center on domain"
 *     fdRadius: r,          // useful for "Fit attractor to domain"
 *   }
 */
export function computeAutoPatternBox({
    canonicalGroup = null,
    groupTransform = null,
    visualSymmetry = true,
    orbitSymmetry = null,
    attractor = null,
    attTrans = null,
    coloring = null,
    bufferWidth = 1000,
    cloudCenterX = 0,
    cloudCenterY = 0,
    cachedFdInfo = null,
}) {
    const gt = normalizeGroupTransform(groupTransform);
    const orbitOn = !!(orbitSymmetry && orbitSymmetry.enabled);
    const useCrown = !!(orbitSymmetry && orbitSymmetry.useCrown);
    const crownShell = useCrown ? Math.max(0, finiteNum(orbitSymmetry.shellThickness, 0.01)) : 0;
    const pointSize = finiteNum(coloring?.pointSize, 1);
    const maxIter = Math.max(1, Math.min(40, Math.round(finiteNum(orbitSymmetry?.maxIter, 5))));

    const fitOpt = {
        relPad:      0.025,
        absPad:      crownShell,
        pointSize,
        bufferWidth,
        allowRotate: true,
    };

    const symmetryActive = visualSymmetry || orbitOn;
    const fdInfo = symmetryActive
        ? (cachedFdInfo || analyzeFundDomain(canonicalGroup))
        : { kind: 'none', sides: [], walls: null, disk: null, box: null, points: [] };

    let localBox;
    let mode;
    let fdCenter = [0, 0];
    let fdRadius = 1;

    if (fdInfo.kind === 'bounded' && fdInfo.points.length > 0) {
        localBox = fitOrientedSquare(fdInfo.points, fitOpt);
        mode = 'bounded-fd';
        fdCenter = [localBox.centerX, localBox.centerY];
        fdRadius = localBox.scale;
    } else if (fdInfo.kind === 'unbounded') {
        // Hybrid: intersect unbounded FD with the attractor's folded (or in-FD) reach
        const foldMode = orbitOn ? 'orbit' : 'filter';
        let attPts = probeAttractorPoints({
            attractor,
            attTrans,
            group: canonicalGroup,
            sides: fdInfo.sides,
            foldMode,
            maxIter,
            cloudCenterX,
            cloudCenterY,
        });
        if (attPts.length < 4) {
            const framePts = attFrameCornersInGroup(attTrans, 2.0);
            const folder = makeFolder(canonicalGroup, maxIter);
            attPts = framePts.map(p => folder(p));
        }

        const attBounds = boundsOfPoints(attPts) || fdInfo.box || [-2, -2, 2, 2];
        const span = Math.max(0.25, attBounds[2] - attBounds[0], attBounds[3] - attBounds[1]);
        const pad = 0.1 * span;
        let clipBox = [
            attBounds[0] - pad,
            attBounds[1] - pad,
            attBounds[2] + pad,
            attBounds[3] + pad,
        ];

        // Ensure any bounded axis of an unbounded FD (e.g. Frieze strip [0, a] or half-strip y >= 0)
        // is always covered in full.
        if (fdInfo.boundedAxes) {
            if (fdInfo.boundedAxes[0] !== null) clipBox[0] = Math.min(clipBox[0], fdInfo.boundedAxes[0] - pad);
            if (fdInfo.boundedAxes[1] !== null) clipBox[1] = Math.min(clipBox[1], fdInfo.boundedAxes[1] - pad);
            if (fdInfo.boundedAxes[2] !== null) clipBox[2] = Math.max(clipBox[2], fdInfo.boundedAxes[2] + pad);
            if (fdInfo.boundedAxes[3] !== null) clipBox[3] = Math.max(clipBox[3], fdInfo.boundedAxes[3] + pad);
        }

        // Include finite FD corners that are reasonably close so bounded walls (e.g. Frieze strip
        // width [0, a] or y = 0, Spherical wedge vertex at origin) are always covered cleanly.
        const corners = findFundDomainCorners(fdInfo.sides, fdInfo.disk);
        const maxCornerDist = Math.max(4, span * 3);
        const attMidX = 0.5 * (attBounds[0] + attBounds[2]);
        const attMidY = 0.5 * (attBounds[1] + attBounds[3]);
        for (const c of corners) {
            if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
            if (Math.hypot(c[0] - attMidX, c[1] - attMidY) <= maxCornerDist) {
                clipBox[0] = Math.min(clipBox[0], c[0] - pad);
                clipBox[1] = Math.min(clipBox[1], c[1] - pad);
                clipBox[2] = Math.max(clipBox[2], c[0] + pad);
                clipBox[3] = Math.max(clipBox[3], c[1] + pad);
            }
        }

        const fdSlicePts = sampleFundDomainPoints(fdInfo.sides, {
            walls:   fdInfo.walls,
            disk:    fdInfo.disk,
            clipBox,
            samples: 64,
        });
        const allPts = attPts.concat(fdSlicePts);
        localBox = fitOrientedSquare(allPts, { ...fitOpt, relPad: 0.04 });
        mode = 'unbounded-fd';
        fdCenter = [localBox.centerX, localBox.centerY];
        fdRadius = localBox.scale;
    } else {
        // No symmetry (att_nosym, Wallpaper: trivial, or visual symmetry OFF)
        let attPts = probeAttractorPoints({
            attractor,
            attTrans,
            foldMode: 'none',
            cloudCenterX,
            cloudCenterY,
        });
        if (attPts.length < 8) {
            attPts = attFrameCornersInGroup(attTrans, 2.0);
        }
        localBox = fitOrientedSquare(attPts, { ...fitOpt, relPad: 0.06, allowRotate: false });
        mode = 'attractor-bounds';
        fdCenter = [localBox.centerX, localBox.centerY];
        fdRadius = localBox.scale;
    }

    const worldBox = composeBoxWithGroupTransform(localBox, gt);
    return { localBox, worldBox, mode, fdCenter, fdRadius, fdInfo };
}
