/**
 * GridPoseOptimizer.js
 *
 * Tier 1 optimal Möbius PatternPose solver and live grid diagnostics for
 * solving conformal PDEs on a fundamental domain F_w in E^2, S^2, H^2
 * (Poincaré disk or upper half-plane), or Kleinian limit-set complements.
 *
 * Key mathematical identity (see docs/symsim-pde-grid-bending.md):
 *   For a Möbius pose P(p) = c + d p / (1 - k p), the inverse conformal factor
 *   pulled back to the computational grid p in [-1, 1]^2 satisfies
 *
 *       mu_p(P^-1(w)) = mu_w(w) * |(P^-1)'(w)|  ~  mu_w(w) / |w - w_inf|^2,
 *
 *   where w_inf = c - d / k. Thus the metric dynamic range
 *
 *       kappa = max_{F_w} mu_p / min_{F_w} mu_p
 *
 *   depends ONLY on the single complex pole w_inf in C^ \ F_w (2 real DOFs),
 *   completely independent of center, scale, and angle. Once w_inf* is found,
 *   (centerX, centerY, scale, angle) fit P^-1(F_w) plus a ghost-halo margin
 *   tightly into [-1, 1]^2.
 */

import {
    SPLANE_PLANE,
    SPLANE_SPHERE,
    groupGeometry,
    maximalDiskFinder,
    mobiusApply,
    mobiusCompose,
    mobiusInverse,
    cSub,
    cDiv,
    detectHalfPlaneModel,
    evalKulkarniPinkallMu,
    resolveMetricParams,
    evalConformalMetric,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_KLEINIAN,
    poseMatrix,
    poseConfig,
    poseToPattern,
} from './modules.js';

const ONE = [1, 0];
const ZERO = [0, 0];
const DEFAULT_MIN_MU = 0.05;
const DEFAULT_HALO_MARGIN = 0.06;
const DEFAULT_MIN_HALO_PX = 10;

/**
 * Compute the effective fractional halo margin in [-1, 1]^2 so low-resolution
 * grids (e.g. 128^2) retain at least `minHaloPx` ghost-halo texels around F.
 */
export function effectiveHaloMargin(gridSize, baseMargin = DEFAULT_HALO_MARGIN, minHaloPx = DEFAULT_MIN_HALO_PX) {
    const base = Math.max(0, Math.min(0.35, Number.isFinite(baseMargin) ? baseMargin : DEFAULT_HALO_MARGIN));
    if (!(Number.isFinite(gridSize) && gridSize > 0 && Number.isFinite(minHaloPx) && minHaloPx > 0)) {
        return base;
    }
    return Math.max(base, Math.min(0.30, minHaloPx / (gridSize * 0.5)));
}

// Cache world-domain samples & metric evaluations per Group object so live
// slider drags recompute diagnostics instantaneously without re-running
// maximalDiskFinder.
const sDomainCache = new WeakMap();

// ── Geometry & Splane Helpers ────────────────────────────────────────────────

function normalizePlane(sp) {
    const v = sp.v;
    const len = Math.hypot(v[0], v[1]);
    if (!(len > 1e-12)) return null;
    return { nx: v[0] / len, ny: v[1] / len, d: (v[3] || 0) / len };
}

function isInsideDomain(fd, x, y, tol = 1e-6) {
    for (let i = 0; i < fd.length; i++) {
        const sp = fd[i];
        if (!sp || !Array.isArray(sp.v)) continue;
        if (sp.type === SPLANE_PLANE) {
            const pl = normalizePlane(sp);
            if (!pl) continue;
            if (pl.nx * x + pl.ny * y - pl.d > tol) return false;
        } else if (sp.type === SPLANE_SPHERE) {
            const v = sp.v;
            const r = v[3];
            if (!(Math.abs(r) > 1e-12)) continue;
            const sgn = r >= 0 ? 1 : -1;
            if (sgn * (Math.hypot(x - v[0], y - v[1]) - Math.abs(r)) > tol) return false;
        }
    }
    return true;
}

function intersectSplanes2D(spA, spB) {
    if (!spA || !spB || !Array.isArray(spA.v) || !Array.isArray(spB.v)) return [];
    const aPlane = spA.type === SPLANE_PLANE;
    const bPlane = spB.type === SPLANE_PLANE;
    if (aPlane && bPlane) {
        const A = normalizePlane(spA);
        const B = normalizePlane(spB);
        if (!A || !B) return [];
        const det = A.nx * B.ny - A.ny * B.nx;
        if (Math.abs(det) < 1e-11) return [];
        return [[(A.d * B.ny - A.ny * B.d) / det, (A.nx * B.d - A.d * B.nx) / det]];
    }
    if (aPlane !== bPlane) {
        const pl = normalizePlane(aPlane ? spA : spB);
        const cv = (aPlane ? spB : spA).v;
        if (!pl) return [];
        const cx = cv[0], cy = cv[1], r = Math.abs(cv[3]);
        if (!(r > 1e-12)) return [];
        const signed = pl.nx * cx + pl.ny * cy - pl.d;
        const absD = Math.abs(signed);
        if (absD > r + 1e-9) return [];
        const fx = cx - signed * pl.nx;
        const fy = cy - signed * pl.ny;
        const h2 = Math.max(0, r * r - signed * signed);
        if (h2 < 1e-16) return [[fx, fy]];
        const h = Math.sqrt(h2);
        const tx = -pl.ny, ty = pl.nx;
        return [[fx + h * tx, fy + h * ty], [fx - h * tx, fy - h * ty]];
    }
    const va = spA.v, vb = spB.v;
    const ax = va[0], ay = va[1], ra = Math.abs(va[3]);
    const bx = vb[0], by = vb[1], rb = Math.abs(vb[3]);
    if (!(ra > 1e-12 && rb > 1e-12)) return [];
    const dx = bx - ax, dy = by - ay;
    const d = Math.hypot(dx, dy);
    if (d < 1e-11 || d > ra + rb + 1e-9 || d < Math.abs(ra - rb) - 1e-9) return [];
    const a = (ra * ra - rb * rb + d * d) / (2 * d);
    const h2 = Math.max(0, ra * ra - a * a);
    const ux = dx / d, uy = dy / d;
    const px = ax + a * ux, py = ay + a * uy;
    if (h2 < 1e-16) return [[px, py]];
    const h = Math.sqrt(h2);
    return [[px - h * uy, py + h * ux], [px + h * uy, py - h * ux]];
}

function dedupPoints(pts, eps = 1e-5) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
        let dup = false;
        for (let j = 0; j < out.length; j++) {
            if (Math.hypot(p[0] - out[j][0], p[1] - out[j][1]) <= eps) {
                dup = true;
                break;
            }
        }
        if (!dup) out.push([p[0], p[1]]);
    }
    return out;
}

function convexHull2D(pts) {
    if (pts.length <= 2) return pts.slice();
    const sorted = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (const p of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
    }
    const upper = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
        const p = sorted[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
}

function polygonArea(poly) {
    if (poly.length < 3) return 0;
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        s += a[0] * b[1] - b[0] * a[1];
    }
    return 0.5 * Math.abs(s);
}

// ── 2D Nelder–Mead Optimizer ─────────────────────────────────────────────────

function nelderMead2D(fn, start, step = 0.15, maxIter = 120) {
    const s = Math.max(1e-4, step);
    let simplex = [
        { x: [start[0], start[1]], f: fn(start[0], start[1]) },
        { x: [start[0] + s, start[1]], f: fn(start[0] + s, start[1]) },
        { x: [start[0], start[1] + s], f: fn(start[0], start[1] + s) },
    ];
    for (let it = 0; it < maxIter; it++) {
        simplex.sort((a, b) => a.f - b.f);
        const best = simplex[0];
        const mid = simplex[1];
        const worst = simplex[2];
        const spread = Math.max(
            Math.hypot(mid.x[0] - best.x[0], mid.x[1] - best.x[1]),
            Math.hypot(worst.x[0] - best.x[0], worst.x[1] - best.x[1]),
        );
        if (spread < 1e-6) break;

        const cx = 0.5 * (best.x[0] + mid.x[0]);
        const cy = 0.5 * (best.x[1] + mid.x[1]);
        const rx = cx + (cx - worst.x[0]);
        const ry = cy + (cy - worst.x[1]);
        const fr = fn(rx, ry);

        if (fr < best.f) {
            const ex = cx + 2 * (rx - cx);
            const ey = cy + 2 * (ry - cy);
            const fe = fn(ex, ey);
            simplex[2] = (fe < fr) ? { x: [ex, ey], f: fe } : { x: [rx, ry], f: fr };
        } else if (fr < mid.f) {
            simplex[2] = { x: [rx, ry], f: fr };
        } else {
            const kx = fr < worst.f ? cx + 0.5 * (rx - cx) : cx + 0.5 * (worst.x[0] - cx);
            const ky = fr < worst.f ? cy + 0.5 * (ry - cy) : cy + 0.5 * (worst.x[1] - cy);
            const fk = fn(kx, ky);
            if (fk < Math.min(fr, worst.f)) {
                simplex[2] = { x: [kx, ky], f: fk };
            } else {
                simplex[1] = {
                    x: [0.5 * (best.x[0] + mid.x[0]), 0.5 * (best.x[1] + mid.x[1])],
                    f: fn(0.5 * (best.x[0] + mid.x[0]), 0.5 * (best.x[1] + mid.x[1])),
                };
                simplex[2] = {
                    x: [0.5 * (best.x[0] + worst.x[0]), 0.5 * (best.x[1] + worst.x[1])],
                    f: fn(0.5 * (best.x[0] + worst.x[0]), 0.5 * (best.x[1] + worst.x[1])),
                };
            }
        }
    }
    simplex.sort((a, b) => a.f - b.f);
    return simplex[0];
}

// ── Fundamental Domain Geometry Detection & Sampling ─────────────────────────

function resolveWorldGeometry(worldGroup, metricMode = 'auto') {
    const geom = (worldGroup && typeof worldGroup.getFundDomain === 'function')
        ? groupGeometry(worldGroup)
        : { kind: 'euclidean' };
    const halfPlane = (geom.kind !== 'hyperbolic' && geom.kind !== 'spherical' && geom.kind !== 'euclidean')
        ? detectHalfPlaneModel(worldGroup)
        : null;

    let kindName = metricMode;
    if (!metricMode || metricMode === 'auto') {
        if (geom.kind === 'hyperbolic') kindName = 'hyperbolic';
        else if (geom.kind === 'spherical') kindName = 'spherical';
        else if (halfPlane) kindName = 'halfplane';
        else if (geom.kind === 'kleinian') kindName = 'kleinian';
        else kindName = 'euclidean';
    }
    return { geom, halfPlane, kindName };
}

function getBounds(pts) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
        const x = pts[i][0], y = pts[i][1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
    }
    return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

function filterByHalfPlaneSide(pts, hp) {
    if (!hp || pts.length === 0) return pts;
    const [nx, ny] = hp.normal;
    const d = hp.offset || 0;
    const pos = [];
    const neg = [];
    for (const p of pts) {
        const sd = nx * p[0] + ny * p[1] - d;
        if (sd >= -1e-6) pos.push(p);
        if (sd <= 1e-6) neg.push(p);
    }
    const posInt = pos.filter(p => (nx * p[0] + ny * p[1] - d) > 1e-5).length;
    const negInt = neg.filter(p => (nx * p[0] + ny * p[1] - d) < -1e-5).length;
    return (negInt > posInt) ? neg : pos;
}

/**
 * Sample boundary corners, arc samples, and interior points of a group's
 * fundamental domain F_w in world coordinates.
 * Returns { fitPoints, interiorPoints, corners, centroid, geom, halfPlane, kindName }.
 */
export function sampleFundamentalDomain(worldGroup, options = {}) {
    const metricMode = options.metricMode || 'auto';
    const { geom, halfPlane, kindName } = resolveWorldGeometry(worldGroup, metricMode);

    if (!worldGroup || typeof worldGroup.getFundDomain !== 'function') {
        return { fitPoints: [], interiorPoints: [], corners: [], centroid: [0, 0], geom, halfPlane, kindName };
    }
    const fd = worldGroup.getFundDomain() || [];
    if (fd.length === 0) {
        return { fitPoints: [], interiorPoints: [], corners: [], centroid: [0, 0], geom, halfPlane, kindName };
    }

    // Build augmented splane list including absolute boundary if hyperbolic / halfplane
    const auxSplanes = fd.slice();
    if (geom.kind === 'hyperbolic' && geom.c && geom.r > 1e-6) {
        auxSplanes.push({ type: SPLANE_SPHERE, v: [geom.c[0], geom.c[1], 0, geom.r] });
    } else if (halfPlane) {
        auxSplanes.push({
            type: SPLANE_PLANE,
            v: [halfPlane.normal[0], halfPlane.normal[1], 0, halfPlane.offset || 0],
        });
    }

    // 1. Exact pairwise corners inside F_w
    const rawCorners = [];
    for (let i = 0; i < auxSplanes.length; i++) {
        for (let j = i + 1; j < auxSplanes.length; j++) {
            const hits = intersectSplanes2D(auxSplanes[i], auxSplanes[j]);
            for (const p of hits) {
                if (!isInsideDomain(fd, p[0], p[1], 1e-5)) continue;
                if (geom.kind === 'hyperbolic' && geom.c && geom.r > 1e-6) {
                    if (Math.hypot(p[0] - geom.c[0], p[1] - geom.c[1]) > geom.r * 1.0005) continue;
                }
                rawCorners.push(p);
            }
        }
    }
    let corners = dedupPoints(rawCorners, 1e-5);
    if (halfPlane) corners = filterByHalfPlaneSide(corners, halfPlane);

    // Collect circle metadata and drop far-side intersections of giant pseudo-line
    // circles (e.g. slightly bent walls with |r| >> 10) from the active region.
    const circles = [];
    for (const sp of fd) {
        if (sp && sp.type === SPLANE_SPHERE && Array.isArray(sp.v) && Math.abs(sp.v[3]) > 1e-12) {
            circles.push({ cx: sp.v[0], cy: sp.v[1], r: Math.abs(sp.v[3]), neg: sp.v[3] < 0 });
        }
    }
    const sortedR = circles.map(c => c.r).sort((a, b) => a - b);
    const medR = sortedR.length > 0 ? sortedR[sortedR.length >> 1] : 1.0;
    const maxSampleR = Math.max(10.0, 8.0 * medR);

    if (corners.length >= 4 && kindName === 'kleinian') {
        const xs = corners.map(p => p[0]).sort((a, b) => a - b);
        const ys = corners.map(p => p[1]).sort((a, b) => a - b);
        const mx = xs[xs.length >> 1], my = ys[ys.length >> 1];
        const dists = corners.map(p => Math.hypot(p[0] - mx, p[1] - my)).sort((a, b) => a - b);
        const mad = dists[dists.length >> 1];
        const cut = Math.max(8.0, 8.0 * mad);
        const filtered = corners.filter(p => Math.hypot(p[0] - mx, p[1] - my) <= cut);
        if (filtered.length >= 3) corners = filtered;
    }

    // 2. Circle arc sample points inside F_w (captures curved boundaries even when corners are sparse)
    const arcPts = [];
    for (const c of circles) {
        if (c.r > maxSampleR) continue; // skip near-flat wall circles
        const nAng = 48;
        for (let k = 0; k < nAng; k++) {
            const a = (2 * Math.PI * k) / nAng;
            const px = c.cx + c.r * Math.cos(a);
            const py = c.cy + c.r * Math.sin(a);
            if (isInsideDomain(fd, px, py, 1e-5)) {
                if (geom.kind === 'hyperbolic' && geom.c && Math.hypot(px - geom.c[0], py - geom.c[1]) > geom.r * 1.0001) continue;
                arcPts.push([px, py]);
            }
        }
    }
    let seedBoundary = dedupPoints(corners.concat(arcPts), 1e-4);
    if (halfPlane) seedBoundary = filterByHalfPlaneSide(seedBoundary, halfPlane);

    // 3. Determine adaptive sampling bounding box
    let bbox = null;
    if (seedBoundary.length >= 2) {
        const b = getBounds(seedBoundary);
        if (Number.isFinite(b.w) && Number.isFinite(b.h) && (b.w > 1e-6 || b.h > 1e-6) && b.w < 100 && b.h < 100) {
            const span = Math.max(b.w, b.h, 0.1);
            const pad = 0.08 * span;
            bbox = { minX: b.minX - pad, maxX: b.maxX + pad, minY: b.minY - pad, maxY: b.maxY + pad };
        }
    }
    if (!bbox) {
        if (geom.kind === 'hyperbolic' && geom.c && geom.r > 1e-6) {
            const r = geom.r * 0.99;
            bbox = { minX: geom.c[0] - r, maxX: geom.c[0] + r, minY: geom.c[1] - r, maxY: geom.c[1] + r };
        } else if (geom.kind === 'spherical' && geom.c && geom.R > 1e-6) {
            const r = geom.R * 2.0;
            bbox = { minX: geom.c[0] - r, maxX: geom.c[0] + r, minY: geom.c[1] - r, maxY: geom.c[1] + r };
        } else if (circles.length > 0) {
            const cb = getBounds(circles.flatMap(c => [[c.cx - c.r, c.cy - c.r], [c.cx + c.r, c.cy + c.r]]));
            const pad = 0.5 * Math.max(cb.w, cb.h, 1.0);
            bbox = { minX: cb.minX - pad, maxX: cb.maxX + pad, minY: cb.minY - pad, maxY: cb.maxY + pad };
        } else {
            bbox = { minX: -1.5, maxX: 1.5, minY: -1.5, maxY: 1.5 };
        }
    }

    // For half-plane domains that are unbounded toward infinity (e.g. ideal cusp strip),
    // extend upward moderately so interior points represent the active region.
    let hpSign = 1;
    if (halfPlane) {
        const [nx, ny] = halfPlane.normal;
        const d = halfPlane.offset || 0;
        let maxSigned = -Infinity, minSigned = Infinity;
        for (const p of seedBoundary) {
            const sd = nx * p[0] + ny * p[1] - d;
            if (sd > maxSigned) maxSigned = sd;
            if (sd < minSigned) minSigned = sd;
        }
        hpSign = (Math.abs(minSigned) > Math.abs(maxSigned) && minSigned < -1e-4) ? -1 : 1;
        const maxFdR = circles.reduce((m, c) => Math.max(m, c.r), 0);
        const curH = hpSign > 0 ? maxSigned : -minSigned;
        if (!Number.isFinite(curH) || curH < 0.05) {
            const hSpan = Math.max(1.5, 2.5 * maxFdR);
            const cx = 0.5 * (bbox.minX + bbox.maxX);
            const cy = 0.5 * (bbox.minY + bbox.maxY);
            const p0x = nx * d + hpSign * nx * 0.5 * hSpan;
            const p0y = ny * d + hpSign * ny * 0.5 * hSpan;
            const rx = Math.max(1.0, 0.5 * (bbox.maxX - bbox.minX), Math.abs(cx - p0x) + hSpan);
            const ry = Math.max(1.0, 0.5 * (bbox.maxY - bbox.minY), Math.abs(cy - p0y) + hSpan);
            bbox = { minX: p0x - rx, maxX: p0x + rx, minY: p0y - ry, maxY: p0y + ry };
        }
    }

    // 4. Sample interior grid inside bbox
    const interiorPoints = [];
    const N = 25;
    for (let iy = 0; iy < N; iy++) {
        const y = bbox.minY + ((bbox.maxY - bbox.minY) * (iy + 0.5)) / N;
        for (let ix = 0; ix < N; ix++) {
            const x = bbox.minX + ((bbox.maxX - bbox.minX) * (ix + 0.5)) / N;
            if (!isInsideDomain(fd, x, y, -1e-6)) continue;
            if (geom.kind === 'hyperbolic' && geom.c && geom.r > 1e-6) {
                if (Math.hypot(x - geom.c[0], y - geom.c[1]) >= geom.r * 0.985) continue;
            }
            if (halfPlane) {
                const sd = hpSign * (halfPlane.normal[0] * x + halfPlane.normal[1] * y - (halfPlane.offset || 0));
                if (sd <= 0.02 * Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY, 0.5)) continue;
            }
            interiorPoints.push([x, y]);
        }
    }

    // Fallback centroid if grid missed a very thin domain
    let centroid = [0, 0];
    if (interiorPoints.length > 0) {
        let sx = 0, sy = 0;
        for (const p of interiorPoints) { sx += p[0]; sy += p[1]; }
        centroid = [sx / interiorPoints.length, sy / interiorPoints.length];
    } else if (seedBoundary.length > 0) {
        let sx = 0, sy = 0;
        for (const p of seedBoundary) { sx += p[0]; sy += p[1]; }
        centroid = [sx / seedBoundary.length, sy / seedBoundary.length];
        if (isInsideDomain(fd, centroid[0], centroid[1], 1e-5)) {
            interiorPoints.push(centroid);
        }
    }

    // Add slightly inset copies along rays from centroid to corners so acute corners
    // contribute to metric dynamic range without hitting mu = 0 at ideal vertices.
    if (interiorPoints.length > 0 && corners.length > 0) {
        for (const c of corners) {
            for (const t of [0.85, 0.95]) {
                const px = centroid[0] + t * (c[0] - centroid[0]);
                const py = centroid[1] + t * (c[1] - centroid[1]);
                if (!isInsideDomain(fd, px, py, -1e-6)) continue;
                if (geom.kind === 'hyperbolic' && geom.c && Math.hypot(px - geom.c[0], py - geom.c[1]) >= geom.r * 0.985) continue;
                if (halfPlane) {
                    const sd = hpSign * (halfPlane.normal[0] * px + halfPlane.normal[1] * py - (halfPlane.offset || 0));
                    if (sd <= 0.015) continue;
                }
                interiorPoints.push([px, py]);
            }
        }
    }

    // Construct fitPoints: corners (clamped slightly inside boundary disk if hyperbolic ideal)
    // plus boundary arc samples and interior points.
    const fitRaw = seedBoundary.concat(interiorPoints);
    const fitPoints = dedupPoints(fitRaw, 1e-4);

    return {
        fitPoints,
        interiorPoints: dedupPoints(interiorPoints, 1e-4),
        corners,
        centroid,
        geom,
        halfPlane,
        halfPlaneSign: hpSign,
        kindName,
    };
}

// ── World Metric Evaluation (Cached per Group) ───────────────────────────────

function buildWorldMetricData(worldGroup, metricMode = 'auto', minMu = DEFAULT_MIN_MU) {
    const cacheKey = `${metricMode}|${minMu.toFixed(4)}`;
    let perGroup = sDomainCache.get(worldGroup);
    if (!perGroup) {
        perGroup = new Map();
        sDomainCache.set(worldGroup, perGroup);
    }
    const cached = perGroup.get(cacheKey);
    if (cached) return cached;

    const sample = sampleFundamentalDomain(worldGroup, { metricMode });
    const { geom, halfPlane, kindName, centroid } = sample;
    const basePts = sample.interiorPoints.length >= 4 ? sample.interiorPoints : sample.fitPoints;

    let finder = null;
    const metricPts = [];
    const muW = [];

    if (kindName === 'kleinian') {
        finder = maximalDiskFinder(worldGroup, {
            minScale:      0.015,
            maxWords:      2000,
            maxPoints:     3000,
            maxIterations: 120,
        });
        // Stride-subsample for snappy interactive optimization (<160 points)
        const maxKP = 160;
        const step = Math.max(1, Math.ceil(basePts.length / maxKP));
        for (let i = 0; i < basePts.length; i += step) {
            const p = basePts[i];
            const mu = evalKulkarniPinkallMu(finder, p, 1.0, minMu);
            if (mu > minMu * 1.02 && Number.isFinite(mu)) {
                metricPts.push(p);
                muW.push(mu);
            }
        }
    } else {
        for (let i = 0; i < basePts.length; i++) {
            const p = basePts[i];
            let mu = 1.0;
            if (kindName === 'hyperbolic') {
                const cx = (geom.kind === 'hyperbolic' && geom.c) ? geom.c[0] : 0;
                const cy = (geom.kind === 'hyperbolic' && geom.c) ? geom.c[1] : 0;
                const R = (geom.kind === 'hyperbolic' && geom.r > 1e-6) ? geom.r : 1.0;
                const r2 = ((p[0] - cx) * (p[0] - cx) + (p[1] - cy) * (p[1] - cy)) / (R * R);
                mu = R * (1 - r2);
                if (mu <= 1e-4 * R) continue;
            } else if (kindName === 'halfplane') {
                const n = halfPlane ? halfPlane.normal : [0, 1];
                const d = halfPlane ? (halfPlane.offset || 0) : 0;
                mu = 2.0 * Math.abs(n[0] * p[0] + n[1] * p[1] - d);
                if (mu <= 1e-4) continue;
            } else if (kindName === 'spherical') {
                const cx = (geom.kind === 'spherical' && geom.c) ? geom.c[0] : 0;
                const cy = (geom.kind === 'spherical' && geom.c) ? geom.c[1] : 0;
                const R = (geom.kind === 'spherical' && geom.R > 1e-6) ? geom.R : 1.0;
                const r2 = ((p[0] - cx) * (p[0] - cx) + (p[1] - cy) * (p[1] - cy)) / (R * R);
                mu = R * (1 + r2);
            }
            if (Number.isFinite(mu) && mu > 1e-9) {
                metricPts.push(p);
                muW.push(mu);
            }
        }
    }

    const entry = {
        ...sample,
        metricPts,
        muW,
        finder,
        centroid,
    };
    if (worldGroup && typeof worldGroup === 'object') {
        perGroup.set(cacheKey, entry);
    }
    return entry;
}

// ── Pole Computation (2 Real DOFs) ───────────────────────────────────────────

function evalKappaForPole(metricPts, muW, wInf) {
    const n = metricPts.length;
    if (n === 0) return { kappa: 1, muMin: 1, muMax: 1 };
    let mn = Infinity, mx = -Infinity;
    if (!wInf) {
        for (let i = 0; i < n; i++) {
            const v = muW[i];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
    } else {
        const wx = wInf[0], wy = wInf[1];
        for (let i = 0; i < n; i++) {
            const dx = metricPts[i][0] - wx;
            const dy = metricPts[i][1] - wy;
            const d2 = dx * dx + dy * dy;
            if (!(d2 > 1e-10)) return { kappa: Infinity, muMin: 0, muMax: Infinity };
            const v = muW[i] / d2;
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
    }
    if (!(mn > 0 && Number.isFinite(mx))) return { kappa: Infinity, muMin: 0, muMax: Infinity };
    return { kappa: mx / mn, muMin: mn, muMax: mx };
}

function findHyperbolicCircumcenterUnitDisk(unitPts) {
    if (unitPts.length === 0) return [0, 0];
    let sx = 0, sy = 0;
    for (const p of unitPts) { sx += p[0]; sy += p[1]; }
    let ax = sx / unitPts.length;
    let ay = sy / unitPts.length;
    const ar = Math.hypot(ax, ay);
    if (ar > 0.92) { ax *= 0.92 / ar; ay *= 0.92 / ar; }

    // Parameterize disk unconditionally via a(u) = tanh(|u|) * u / |u|
    const toDisk = (ux, uy) => {
        const r = Math.hypot(ux, uy);
        if (r < 1e-12) return [0, 0];
        const t = Math.tanh(Math.min(r, 3.0)) / r;
        return [ux * t, uy * t];
    };
    const fromDisk = (x, y) => {
        const r = Math.min(0.995, Math.hypot(x, y));
        if (r < 1e-12) return [0, 0];
        const u = Math.atanh(r) / r;
        return [x * u, y * u];
    };
    const obj = (ux, uy) => {
        const [px, py] = toDisk(ux, uy);
        const denA = 1 - (px * px + py * py);
        if (denA <= 1e-9) return 1e30;
        let worst = 0;
        for (let i = 0; i < unitPts.length; i++) {
            const z = unitPts[i];
            const dx = z[0] - px, dy = z[1] - py;
            const denZ = Math.max(1e-9, 1 - (z[0] * z[0] + z[1] * z[1]));
            const val = (dx * dx + dy * dy) / (denA * denZ);
            if (val > worst) worst = val;
        }
        return worst;
    };

    const u0 = fromDisk(ax, ay);
    const r0 = nelderMead2D(obj, [0, 0], 0.35, 100);
    const r1 = nelderMead2D(obj, u0, 0.25, 120);
    const best = (r1.f < r0.f) ? r1 : r0;
    return toDisk(best.x[0], best.x[1]);
}

function findOptimalPoleHyperbolic(data) {
    const cx = (data.geom.kind === 'hyperbolic' && data.geom.c) ? data.geom.c[0] : 0;
    const cy = (data.geom.kind === 'hyperbolic' && data.geom.c) ? data.geom.c[1] : 0;
    const R = (data.geom.kind === 'hyperbolic' && data.geom.r > 1e-6) ? data.geom.r : 1.0;

    const unitPts = [];
    for (const p of data.metricPts) {
        const zx = (p[0] - cx) / R, zy = (p[1] - cy) / R;
        if (zx * zx + zy * zy < 0.998) unitPts.push([zx, zy]);
    }
    const a = findHyperbolicCircumcenterUnitDisk(unitPts);
    const d2 = a[0] * a[0] + a[1] * a[1];
    if (d2 < 1e-8) return null; // origin is already optimal -> bend = 0
    // Inversive reflection of w_0 = c_0 + R a across circle B(c_0, R): c_0 + R / conj(a)
    return [cx + (R * a[0]) / d2, cy + (R * a[1]) / d2];
}

function findOptimalPoleHalfPlane(data) {
    if (data.metricPts.length === 0) return null;
    const n = data.halfPlane ? data.halfPlane.normal : [0, 1];
    const d = data.halfPlane ? (data.halfPlane.offset || 0) : 0;
    const sgn = data.halfPlaneSign || 1;
    const nx = sgn * n[0], ny = sgn * n[1];
    const tx = ny, ty = -nx;
    const p0x = n[0] * d, p0y = n[1] * d;

    const zetas = [];
    let sx = 0, slogY = 0;
    for (const p of data.metricPts) {
        const rx = p[0] - p0x, ry = p[1] - p0y;
        const x = rx * tx + ry * ty;
        const y = rx * nx + ry * ny;
        if (y > 1e-5) {
            zetas.push([x, y]);
            sx += x;
            slogY += Math.log(y);
        }
    }
    if (zetas.length === 0) return null;
    const zc = [sx / zetas.length, Math.exp(slogY / zetas.length)];
    const zcConj = [zc[0], -zc[1]];

    const unitPts = zetas.map(z => cDiv(cSub(z, zc), cSub(z, zcConj)));
    const a = findHyperbolicCircumcenterUnitDisk(unitPts);
    // Pull back a -> zeta_0 = (zc - conj(zc) * a) / (1 - a)
    const num = [
        zc[0] - (zcConj[0] * a[0] - zcConj[1] * a[1]),
        zc[1] - (zcConj[0] * a[1] + zcConj[1] * a[0]),
    ];
    const den = [1 - a[0], -a[1]];
    const zeta0 = cDiv(num, den);
    // Reflect across boundary line: zeta_inf = conj(zeta_0)
    const xi = zeta0[0], yi = -zeta0[1];
    return [p0x + xi * tx + yi * nx, p0y + xi * ty + yi * ny];
}

function findOptimalPoleSpherical(data) {
    const cx = (data.geom.kind === 'spherical' && data.geom.c) ? data.geom.c[0] : 0;
    const cy = (data.geom.kind === 'spherical' && data.geom.c) ? data.geom.c[1] : 0;
    const R = (data.geom.kind === 'spherical' && data.geom.R > 1e-6) ? data.geom.R : 1.0;

    if (data.metricPts.length === 0) return null;
    const spherePts = [];
    let mx = 0, my = 0, mz = 0;
    for (const p of data.metricPts) {
        const zx = (p[0] - cx) / R, zy = (p[1] - cy) / R;
        const r2 = zx * zx + zy * zy;
        const inv = 1 / (1 + r2);
        const X = 2 * zx * inv, Y = 2 * zy * inv, Z = (1 - r2) * inv;
        spherePts.push([X, Y, Z]);
        mx += X; my += Y; mz += Z;
    }
    const mlen = Math.hypot(mx, my, mz);
    const seed = (mlen > 1e-6 && mz / mlen > -0.95)
        ? [mx / (mlen + mz), my / (mlen + mz)]
        : [0, 0];

    const obj = (ax, ay) => {
        const r2 = ax * ax + ay * ay;
        const inv = 1 / (1 + r2);
        const X0 = 2 * ax * inv, Y0 = 2 * ay * inv, Z0 = (1 - r2) * inv;
        let worst = -1;
        for (let i = 0; i < spherePts.length; i++) {
            const q = spherePts[i];
            const negDot = -(X0 * q[0] + Y0 * q[1] + Z0 * q[2]);
            if (negDot > worst) worst = negDot;
        }
        return worst;
    };

    const best = nelderMead2D(obj, seed, 0.25, 100);
    const a2 = best.x[0] * best.x[0] + best.x[1] * best.x[1];
    if (a2 < 1e-8) return null;
    // Antipode of w_0 = c_0 + R a on stereographic sphere: c_0 - R / conj(a)
    return [cx - (R * best.x[0]) / a2, cy - (R * best.x[1]) / a2];
}

function findOptimalPoleKleinian(data) {
    const pts = data.metricPts;
    const muW = data.muW;
    const fitPts = data.fitPoints;
    if (pts.length < 2) return null;

    const wc = data.centroid;
    let scale = 0;
    for (const p of fitPts) {
        const d = Math.hypot(p[0] - wc[0], p[1] - wc[1]);
        if (d > scale) scale = d;
    }
    scale = Math.max(scale, 0.1);

    // Parameterize pole via u = scale / (w_inf - wc): u = 0 is unbent (w_inf = infinity).
    const kappaOfU = (ux, uy) => {
        const u2 = ux * ux + uy * uy;
        if (u2 > 9.0) return Infinity;
        // Keep pole safely outside fitPoints
        for (let i = 0; i < fitPts.length; i++) {
            const rx = (fitPts[i][0] - wc[0]) / scale;
            const ry = (fitPts[i][1] - wc[1]) / scale;
            const dx = 1 - (ux * rx - uy * ry);
            const dy = -(ux * ry + uy * rx);
            if (dx * dx + dy * dy < 0.0025) return Infinity;
        }
        let mn = Infinity, mx = -Infinity;
        for (let i = 0; i < pts.length; i++) {
            const rx = (pts[i][0] - wc[0]) / scale;
            const ry = (pts[i][1] - wc[1]) / scale;
            const dx = 1 - (ux * rx - uy * ry);
            const dy = -(ux * ry + uy * rx);
            const d2 = dx * dx + dy * dy;
            if (d2 < 0.004) return Infinity;
            const v = muW[i] / d2;
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
        return (mn > 0 && Number.isFinite(mx)) ? (mx / mn) : Infinity;
    };

    const seeds = [[0, 0]];

    // Seed from maximal disk reflection at centroid
    if (data.finder) {
        const disk = data.finder(wc);
        if (disk && disk.kind === 'hyperbolic' && disk.r > 1e-6) {
            const dx = wc[0] - disk.c[0];
            const dy = wc[1] - disk.c[1];
            const d2 = dx * dx + dy * dy;
            if (d2 > 1e-8) {
                const wx = disk.c[0] + (disk.r * disk.r * dx) / d2;
                const wy = disk.c[1] + (disk.r * disk.r * dy) / d2;
                const u = cDiv([scale, 0], [wx - wc[0], wy - wc[1]]);
                if (Math.hypot(u[0], u[1]) < 2.5) seeds.push(u);
            }
        } else if (disk && disk.kind === 'halfplane') {
            const nx = -disk.e[1], ny = disk.e[0];
            const signed = (wc[0] - disk.p[0]) * nx + (wc[1] - disk.p[1]) * ny;
            const wx = wc[0] - 2 * signed * nx;
            const wy = wc[1] - 2 * signed * ny;
            const u = cDiv([scale, 0], [wx - wc[0], wy - wc[1]]);
            if (Math.hypot(u[0], u[1]) < 2.5) seeds.push(u);
        }
    }

    // Coarse polar ring over u-plane (64 cheap samples)
    for (const rad of [0.2, 0.45, 0.7, 0.95]) {
        for (let a = 0; a < 16; a++) {
            const ang = (2 * Math.PI * a) / 16;
            seeds.push([rad * Math.cos(ang), rad * Math.sin(ang)]);
        }
    }

    let bestSeed = [0, 0];
    let bestK = kappaOfU(0, 0);
    for (const s of seeds) {
        const k = kappaOfU(s[0], s[1]);
        if (k < bestK) {
            bestK = k;
            bestSeed = s;
        }
    }

    const res = nelderMead2D((ux, uy) => {
        const k = kappaOfU(ux, uy);
        return Number.isFinite(k) ? Math.log(k) : 1e6;
    }, bestSeed, 0.15, 100);

    const optU = res.x;
    const optK = kappaOfU(optU[0], optU[1]);
    const unbentK = kappaOfU(0, 0);
    const chosenU = (optK < unbentK * 0.999) ? optU : [0, 0];
    if (Math.hypot(chosenU[0], chosenU[1]) < 1e-4) return null;

    const disp = cDiv([scale, 0], chosenU);
    return [wc[0] + disp[0], wc[1] + disp[1]];
}

// ── Fitting Oriented Bounding Square & Recovering 6 Pose Parameters ──────────

function fitBoundingSquare(qPts) {
    const hull = convexHull2D(qPts);
    const pts = hull.length >= 3 ? hull : qPts;

    const evalAngle = (theta) => {
        const cs = Math.cos(theta), sn = Math.sin(theta);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < pts.length; i++) {
            const rx = cs * pts[i][0] + sn * pts[i][1];
            const ry = -sn * pts[i][0] + cs * pts[i][1];
            if (rx < minX) minX = rx;
            if (rx > maxX) maxX = rx;
            if (ry < minY) minY = ry;
            if (ry > maxY) maxY = ry;
        }
        return {
            side: Math.max(maxX - minX, maxY - minY),
            cx:   0.5 * (minX + maxX),
            cy:   0.5 * (minY + maxY),
        };
    };

    const halfPi = 0.5 * Math.PI;
    const steps = 36;
    let bestTheta = 0;
    let bestSide = Infinity;
    for (let i = 0; i < steps; i++) {
        const t = (halfPi * i) / steps;
        const s = evalAngle(t).side;
        if (s < bestSide) { bestSide = s; bestTheta = t; }
    }

    // Golden-section polish around bestTheta
    let lo = bestTheta - halfPi / steps;
    let hi = bestTheta + halfPi / steps;
    const phi = 0.5 * (Math.sqrt(5) - 1);
    for (let i = 0; i < 20; i++) {
        const m1 = hi - phi * (hi - lo);
        const m2 = lo + phi * (hi - lo);
        if (evalAngle(m1).side < evalAngle(m2).side) hi = m2;
        else lo = m1;
    }
    const theta = 0.5 * (lo + hi);
    const fit = evalAngle(theta);
    const cs = Math.cos(theta), sn = Math.sin(theta);
    const qcx = cs * fit.cx - sn * fit.cy;
    const qcy = sn * fit.cx + cs * fit.cy;
    return { qc: [qcx, qcy], halfSide: Math.max(fit.side * 0.5, 1e-6), theta };
}

function poseFromPoleAndPoints(wInf, fitPoints, haloMargin = DEFAULT_HALO_MARGIN) {
    if (!fitPoints || fitPoints.length === 0) return null;
    const safeHalo = Math.max(0, Math.min(0.35, haloMargin));

    let MqInv;
    const qPts = [];
    if (!wInf) {
        MqInv = [[ONE, ZERO], [ZERO, ONE]];
        for (const p of fitPoints) qPts.push([p[0], p[1]]);
    } else {
        // q(w) = 1 / (w - wInf), so q^-1(z) = wInf + 1 / z = (wInf*z + 1) / z
        MqInv = [[wInf, ONE], [ONE, ZERO]];
        for (const p of fitPoints) {
            const dx = p[0] - wInf[0], dy = p[1] - wInf[1];
            const d2 = dx * dx + dy * dy;
            if (!(d2 > 1e-10)) return null;
            qPts.push([dx / d2, -dy / d2]);
        }
    }

    const { qc, halfSide, theta } = fitBoundingSquare(qPts);
    const rq = halfSide / (1 - safeHalo);
    const dSim = [rq * Math.cos(theta), rq * Math.sin(theta)];
    const Msim = [[dSim, qc], [ZERO, ONE]];
    const Mp = mobiusCompose(MqInv, Msim);
    const cfg = poseConfig(Mp, {});
    if (!cfg) return null;

    // Normalize angle to (-180, 180] and verify SymRenderer bounds
    let ang = cfg.angle;
    while (ang > 180) ang -= 360;
    while (ang <= -180) ang += 360;
    cfg.angle = ang;

    if (Math.abs(cfg.centerX) > 10 || Math.abs(cfg.centerY) > 10) return null;
    if (!(cfg.scale >= 1e-4 && cfg.scale <= 100)) return null;
    if (Math.abs(cfg.bendX) > 100 || Math.abs(cfg.bendY) > 100) return null;

    return {
        centerX: cfg.centerX,
        centerY: cfg.centerY,
        scale:   cfg.scale,
        angle:   cfg.angle,
        bendX:   cfg.bendX,
        bendY:   cfg.bendY,
    };
}

// ── Public API: Diagnostics & Optimizer ──────────────────────────────────────

/**
 * Analyze the conformal metric distortion and bounding-box fill factor of a
 * PatternPose on the given world symmetry group.
 */
export function analyzeGridPose({
    worldGroup,
    pose = {},
    metricMode = 'auto',
    minMu = DEFAULT_MIN_MU,
    haloMargin = null,
    gridSize = null,
    minHaloPx = DEFAULT_MIN_HALO_PX,
} = {}) {
    const effHalo = (haloMargin !== null && Number.isFinite(haloMargin))
        ? Math.max(0, Math.min(0.35, haloMargin))
        : effectiveHaloMargin(gridSize, DEFAULT_HALO_MARGIN, minHaloPx);
    const empty = {
        metricKind:   'euclidean',
        kappa:        1,
        stiffness:    1,
        muMin:        1,
        muMax:        1,
        fillFactor:   0,
        maxCoord:     0,
        fitsBox:      true,
        fitsWithHalo: true,
        sampleCount:  0,
    };
    if (!worldGroup) return empty;

    const data = buildWorldMetricData(worldGroup, metricMode, minMu);
    if (data.fitPoints.length === 0) {
        return { ...empty, metricKind: data.kindName };
    }

    const ptc = {
        centerX: pose.centerX || 0,
        centerY: pose.centerY || 0,
        scale:   pose.scale !== undefined ? pose.scale : 1,
        angle:   pose.angle || 0,
        bendX:   pose.bendX || 0,
        bendY:   pose.bendY || 0,
    };
    const M = poseMatrix(ptc);
    const Minv = mobiusInverse(M);
    const [[ia, ib], [ic, id]] = Minv;
    const det = [
        ia[0] * id[0] - ia[1] * id[1] - (ib[0] * ic[0] - ib[1] * ic[1]),
        ia[0] * id[1] + ia[1] * id[0] - (ib[0] * ic[1] + ib[1] * ic[0]),
    ];
    const detAbs = Math.hypot(det[0], det[1]);

    // Evaluate |mu_p(w)| = mu_w(w) * |(P^-1)'(w)| directly from exact derivative
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < data.metricPts.length; i++) {
        const w = data.metricPts[i];
        const denX = ic[0] * w[0] - ic[1] * w[1] + id[0];
        const denY = ic[0] * w[1] + ic[1] * w[0] + id[1];
        const den2 = denX * denX + denY * denY;
        if (!(den2 > 1e-12)) continue;
        const mup = (data.muW[i] * detAbs) / den2;
        if (mup < mn) mn = mup;
        if (mup > mx) mx = mup;
    }
    const kappa = (mn > 0 && Number.isFinite(mx)) ? (mx / mn) : Infinity;

    // Project fitPoints into grid coordinates [-1, 1]^2 for fill & halo check
    const pPts = [];
    let maxCoord = 0;
    for (const w of data.fitPoints) {
        const p = mobiusApply(Minv, w);
        if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
            maxCoord = Infinity;
            continue;
        }
        pPts.push(p);
        const mc = Math.max(Math.abs(p[0]), Math.abs(p[1]));
        if (mc > maxCoord) maxCoord = mc;
    }

    const hull = convexHull2D(pPts.map(p => [Math.max(-1, Math.min(1, p[0])), Math.max(-1, Math.min(1, p[1]))]));
    const fillFactor = Math.max(0, Math.min(1, polygonArea(hull) / 4.0));

    return {
        metricKind:   data.kindName,
        kappa,
        stiffness:    Number.isFinite(kappa) ? kappa * kappa : Infinity,
        muMin:        Number.isFinite(mn) ? mn : 0,
        muMax:        Number.isFinite(mx) ? mx : 0,
        fillFactor,
        maxCoord,
        fitsBox:      maxCoord <= 1.0 + 1e-6,
        fitsWithHalo: maxCoord <= 1.0 - effHalo + 1e-4,
        sampleCount:  data.metricPts.length,
    };
}

/**
 * Compute the optimal grid resolution N to match the old grid's worst-case
 * physical spacing ds_max = 2 / (N * mu_min).
 *
 * Since mu = 1 / lambda (ds = dp / mu_p), the exact matching size is:
 *   N_req = N_old * (muMin_old / muMin_new)
 *
 * When `sizes` is explicitly supplied, picks the smallest tier S in `sizes` with
 * S * tolerance >= N_req. Otherwise (default), keeps `oldSize` when `nReq` is
 * already within `tolerance` of it, and otherwise rounds `nReq` up to the
 * nearest multiple of `align` (default 16), constrained to
 * `[minAutoSize, maxAutoSize ?? max(oldSize, 1024)]`.
 */
export function recommendGridResolution({
    oldStats,
    newStats,
    oldSize = 512,
    sizes = null,
    align = 16,
    tolerance = 1.12,
    minAutoSize = 128,
    maxAutoSize = null,
} = {}) {
    const safeOld = (Number.isFinite(oldSize) && oldSize >= 16) ? Math.round(oldSize) : 512;
    const oldMuMin = oldStats?.muMin;
    const newMuMin = newStats?.muMin;
    if (!(oldMuMin > 0 && Number.isFinite(oldMuMin) && newMuMin > 0 && Number.isFinite(newMuMin))) {
        return { oldSize: safeOld, newSize: safeOld, requiredSize: safeOld, precisionGain: 1, cellSpeedup: 1, stiffnessSpeedup: 1, totalSpeedup: 1 };
    }
    const nReq = safeOld * (oldMuMin / newMuMin);
    const floor = (Number.isFinite(minAutoSize) && minAutoSize > 0) ? Math.min(minAutoSize, safeOld) : 16;
    const cap = (Number.isFinite(maxAutoSize) && maxAutoSize > 0) ? maxAutoSize : Math.max(safeOld, 1024);
    const tol = (Number.isFinite(tolerance) && tolerance >= 1.0) ? tolerance : 1.0;

    let newSize;
    if (Array.isArray(sizes) && sizes.length > 0) {
        const sorted = sizes
            .map(v => parseInt(v, 10))
            .filter(v => Number.isFinite(v) && v >= 16)
            .sort((a, b) => a - b);
        if (!sorted.length) {
            return { oldSize: safeOld, newSize: safeOld, requiredSize: safeOld, precisionGain: 1, cellSpeedup: 1, stiffnessSpeedup: 1, totalSpeedup: 1 };
        }
        const allowed = sorted.filter(s => s >= floor && s <= cap);
        const pool = allowed.length ? allowed : sorted.filter(s => s <= cap);
        const finalPool = pool.length ? pool : [sorted[0]];
        newSize = finalPool[finalPool.length - 1];
        for (const s of finalPool) {
            if (s * tol >= nReq) {
                newSize = s;
                break;
            }
        }
    } else if (nReq <= safeOld * tol && nReq >= safeOld / tol) {
        newSize = safeOld;
    } else {
        const step = (Number.isFinite(align) && align >= 1) ? Math.round(align) : 16;
        const aligned = Math.ceil(nReq / step) * step;
        const minAligned = Math.max(16, Math.ceil(floor / step) * step);
        const maxAligned = Math.max(minAligned, Math.floor(cap / step) * step);
        newSize = Math.max(minAligned, Math.min(maxAligned, aligned));
    }

    const precisionGain = (newSize * newMuMin) / (safeOld * oldMuMin);
    const cellSpeedup = (safeOld / newSize) ** 2;
    const oldStiff = oldStats?.stiffness;
    const newStiff = newStats?.stiffness;
    const stiffnessSpeedup = (oldStiff > 0 && newStiff > 0 && Number.isFinite(oldStiff) && Number.isFinite(newStiff))
        ? (oldStiff / newStiff)
        : 1;
    return {
        oldSize: safeOld,
        newSize,
        requiredSize: nReq,
        precisionGain,
        cellSpeedup,
        stiffnessSpeedup,
        totalSpeedup: cellSpeedup * stiffnessSpeedup,
    };
}

/**
 * Preserve physical diffusion length (2 * sqrt(D) * mu_eff / N) and physical
 * time per frame (passes * steps * dt) when resizing the simulation grid
 * from `oldSize` to `newSize` (and/or migrating legacy unbent H-metric).
 *
 * Handles Gray-Scott (incl. phase-twist dispersive alphaDisp), Ginzburg-Landau,
 * and leaves Navier-Stokes untouched (it already uses physical h = 2 / width).
 *
 * Returns { scaled, dtNote }.
 */
export function scaleWorkersForGridResize({
    pattern = null,
    workers = null,
    oldSize,
    newSize,
    oldPose = null,
    newPose = null,
    oldGroup = null,
    oldStats = null,
    newStats = null,
    relaxDt = true,
} = {}) {
    const list = Array.isArray(workers)
        ? workers
        : (pattern && typeof pattern.getWorkers === 'function' ? pattern.getWorkers() : []);
    const sizeRatio = (oldSize > 0 && newSize > 0) ? (newSize / oldSize) : 1;
    const MAX_AUTO_STEPS_PER_PASS = 64;
    const MAX_METRIC_SCALE = 10;
    const MIN_METRIC_SCALE = 0.01;
    let dtNote = '';
    let scaled = false;

    const adjustStepsForDt = (wp, dtParam, oldDt, nextDt) => {
        if (!(oldDt > 0 && nextDt > 0 && Math.abs(nextDt - oldDt) > 1e-6)) return '';
        dtParam.setValue(nextDt);
        scaled = true;
        let stepsNote = '';
        if (wp.stepsCount && typeof wp.stepsCount.getValue === 'function' && typeof wp.stepsCount.setValue === 'function') {
            const oldSteps = Math.max(1, Math.round(Number(wp.stepsCount.getValue()) || 1));
            const spfParam = pattern?.getParams?.()?.stepsPerFrame;
            const hasSpf = !!(spfParam && typeof spfParam.getValue === 'function' && typeof spfParam.setValue === 'function');
            const oldPasses = hasSpf ? Math.max(1, Math.round(Number(spfParam.getValue()) || 1)) : 1;
            const oldTotal = oldSteps * oldPasses;
            const newTotal = Math.max(1, Math.min(100000, Math.round(oldTotal * (oldDt / nextDt))));

            let nextPasses = oldPasses;
            let nextSteps;
            if (hasSpf && newTotal > MAX_AUTO_STEPS_PER_PASS * oldPasses) {
                nextPasses = Math.min(10000, Math.ceil(newTotal / MAX_AUTO_STEPS_PER_PASS));
                nextSteps = Math.max(1, Math.round(newTotal / nextPasses));
            } else if (hasSpf && sizeRatio < 1 && oldPasses > 1 && newTotal <= MAX_AUTO_STEPS_PER_PASS) {
                nextPasses = 1;
                nextSteps = newTotal;
            } else {
                nextSteps = Math.max(1, Math.min(10000, Math.round(newTotal / oldPasses)));
            }
            if (nextSteps !== oldSteps) wp.stepsCount.setValue(nextSteps);
            if (hasSpf && nextPasses !== oldPasses) spfParam.setValue(nextPasses);
            if (nextPasses !== oldPasses) {
                stepsNote = `, steps ${oldSteps}\u2192${nextSteps}\u00D7${nextPasses}`;
            } else if (nextSteps !== oldSteps) {
                stepsNote = `, steps ${oldSteps}\u2192${nextSteps}`;
            }
        }
        return `, dt ${oldDt.toFixed(2)}\u2192${nextDt.toFixed(3)}${stepsNote}`;
    };

    const isEuclideanMetric = (mMode, useH) => {
        if (!oldGroup) return false;
        if (useH && mMode === 'auto') return false;
        const effMode = (mMode === 'legacy') ? 'euclidean' : mMode;
        return resolveMetricParams(oldGroup, effMode, 1.0).kind === METRIC_KIND_EUCLIDEAN;
    };

    const resolveMuMax = (mMode, useH) => {
        // Euclidean shaders evaluate mu = uMetricGain (without 1 / pose.scale),
        // whereas analyzeGridPose reports mu = 1 / pose.scale in world coords.
        if (isEuclideanMetric(mMode, useH)) return 1.0;
        if (newStats && newStats.muMax > 0 && Number.isFinite(newStats.muMax)) return newStats.muMax;
        if (oldGroup) {
            const effMode = (useH && mMode === 'auto') ? 'hyperbolic' : (mMode === 'legacy' ? 'euclidean' : mMode);
            const mp = resolveMetricParams(oldGroup, effMode, 1.0);
            if (mp.kind === METRIC_KIND_EUCLIDEAN) return 1.0;
            const st = analyzeGridPose({
                worldGroup: oldGroup,
                pose: newPose || oldPose || { centerX: 0, centerY: 0, scale: 1, angle: 0, bendX: 0, bendY: 0 },
                metricMode: effMode,
            });
            if (st && st.muMax > 0 && Number.isFinite(st.muMax)) return st.muMax;
        }
        return 1.0;
    };

    for (const w of list) {
        const wp = w && typeof w.getParams === 'function' ? w.getParams() : null;
        if (!wp) continue;
        const cls = w.getClassName ? String(w.getClassName()) : '';
        const isGS = /GrayScott/i.test(cls);
        const isGL = /GinzburgLandau/i.test(cls);
        if (!isGS && !isGL) continue;

        const wasLegacy = wp.metric?.getValue?.() === 'legacy';
        if (wasLegacy && newPose && wp.metric?.setValue) {
            wp.metric.setValue('auto');
            scaled = true;
        }

        const useH = !!(wp.useHMetric?.getValue?.());
        const mMode = wp.metric?.getValue?.() ?? 'auto';
        const isEuc = isEuclideanMetric(mMode, useH);
        // Non-Euclidean conformal metrics transform with the group into pattern coords,
        // canceling |P'(p)|. Euclidean shaders use mu = uMetricGain directly, so world
        // diffusion scales as (metricScale * pose.scale / N)^2.
        const poseScaleRatio = (isEuc && !wasLegacy && oldPose?.scale > 0 && newPose?.scale > 0)
            ? (oldPose.scale / newPose.scale)
            : 1.0;
        const scaleFactor = sizeRatio * poseScaleRatio;
        if (!(Math.abs(scaleFactor - 1) > 1e-6 || (wasLegacy && newPose))) continue;

        const useHScale = isGS && mMode === 'auto' && useH && wp.HMetricScale;
        const scaleParam = useHScale ? wp.HMetricScale : (mMode !== 'legacy' ? wp.metricScale : null);

        const muMax = resolveMuMax(mMode, useH);
        let effScale = 1.0;

        if (scaleParam && typeof scaleParam.getValue === 'function' && typeof scaleParam.setValue === 'function') {
            const oldScale = Number(scaleParam.getValue()) || 1;
            let newScaleRaw = oldScale * scaleFactor;
            if (wasLegacy && newPose && isGS && oldStats && oldStats.muMin > 0 && oldStats.muMax > 0) {
                const oldH = Number(wp.HMetricScale?.getValue?.()) || 1;
                const pCenter = oldPose ? poseToPattern(oldPose, [newPose.centerX, newPose.centerY]) : null;
                const pOk = pCenter && Number.isFinite(pCenter[0]) && Number.isFinite(pCenter[1]);
                const r2 = pOk ? (oldH * oldH * (pCenter[0] * pCenter[0] + pCenter[1] * pCenter[1])) : 0;
                const muLegacy = Math.max(0.05, 1.0 - r2);
                let muOrb = Math.sqrt(oldStats.muMin * oldStats.muMax);
                if (pOk && oldGroup) {
                    const oldMp = resolveMetricParams(oldGroup, 'auto', 1.0);
                    if (oldMp.kind !== METRIC_KIND_KLEINIAN) {
                        const evalOld = evalConformalMetric(oldMp, pCenter);
                        if (evalOld && evalOld.mu > 1e-4 && Number.isFinite(evalOld.mu)) {
                            muOrb = evalOld.mu;
                        }
                    }
                }
                if (muOrb > 1e-4) {
                    newScaleRaw = sizeRatio * (muLegacy / muOrb);
                }
            }
            const newScale = Math.max(MIN_METRIC_SCALE, Math.min(MAX_METRIC_SCALE, newScaleRaw));
            scaleParam.setValue(newScale);
            scaled = true;
            effScale = newScale;

            if (newScale > 0 && Math.abs(newScaleRaw - newScale) > 1e-6) {
                const res2 = (newScaleRaw / newScale) ** 2;
                if (isGS) {
                    for (const k of ['DiffR', 'DiffG', 'alphaDisp']) {
                        const p = wp[k];
                        if (p && typeof p.getValue === 'function' && typeof p.setValue === 'function') {
                            const v = Number(p.getValue()) || 0;
                            if (v !== 0) p.setValue(Math.max(-2, Math.min(2, v * res2)));
                        }
                    }
                } else if (isGL) {
                    for (const k of ['Da', 'Db']) {
                        const p = wp[k];
                        if (p && typeof p.getValue === 'function' && typeof p.setValue === 'function') {
                            const v = Number(p.getValue()) || 0;
                            if (v !== 0) p.setValue(v * res2);
                        }
                    }
                }
            }
        } else {
            const r2 = sizeRatio * sizeRatio;
            if (isGS) {
                for (const k of ['DiffR', 'DiffG', 'alphaDisp']) {
                    const p = wp[k];
                    if (p && typeof p.getValue === 'function' && typeof p.setValue === 'function') {
                        const v = Number(p.getValue()) || 0;
                        if (v !== 0) { p.setValue(Math.max(-2, Math.min(2, v * r2))); scaled = true; }
                    }
                }
            } else if (isGL) {
                for (const k of ['Da', 'Db']) {
                    const p = wp[k];
                    if (p && typeof p.getValue === 'function' && typeof p.setValue === 'function') {
                        const v = Number(p.getValue()) || 0;
                        if (v !== 0) { p.setValue(v * r2); scaled = true; }
                    }
                }
            }
        }

        if (isGS && wp.deltaT && muMax > 0) {
            const oldDt = Number(wp.deltaT.getValue()) || 0;
            const diffR = Number(wp.DiffR?.getValue?.()) || 0;
            const diffG = Number(wp.DiffG?.getValue?.()) || 0;
            const alphaDisp = Number(wp.alphaDisp?.getValue?.()) || 0;
            const dEff = Math.max(diffR, Math.hypot(diffG, alphaDisp));
            const eigMax = wp.useLaplas9?.getValue?.() ? 6.4 : 8.0;
            const muMaxEff = muMax * effScale;
            if (oldDt > 0 && dEff > 0 && muMaxEff > 0) {
                const dtSafe = (0.95 * 1.85) / (muMaxEff * muMaxEff * dEff * eigMax);
                let nextDt = oldDt;
                if (oldDt > dtSafe) {
                    nextDt = Math.max(0.001, Math.floor(dtSafe * 1000) / 1000);
                } else if (relaxDt && scaleFactor < 1 && oldDt < 0.8) {
                    const target = Math.min(dtSafe, 0.8, oldDt / (scaleFactor * scaleFactor));
                    const rounded = Math.max(0.001, Math.floor(target * 1000) / 1000);
                    if (rounded > oldDt * 1.05) nextDt = rounded;
                }
                dtNote += adjustStepsForDt(wp, wp.deltaT, oldDt, nextDt);
            }
        } else if (isGL && wp.timestep && muMax > 0) {
            const oldDt = Number(wp.timestep.getValue()) || 0;
            const dEff = Math.max(Number(wp.Da?.getValue?.()) || 0, Number(wp.Db?.getValue?.()) || 0);
            const muMaxEff = muMax * effScale;
            if (oldDt > 0 && dEff > 0 && muMaxEff > 0) {
                const dtSafe = (0.95 * 1.85) / (muMaxEff * muMaxEff * dEff * 6.4);
                let nextDt = oldDt;
                if (oldDt > dtSafe) {
                    nextDt = Math.max(0.0005, Math.floor(dtSafe * 10000) / 10000);
                } else if (relaxDt && scaleFactor < 1 && oldDt < 0.06) {
                    const target = Math.min(dtSafe, 0.06, oldDt / (scaleFactor * scaleFactor));
                    const rounded = Math.max(0.0005, Math.floor(target * 10000) / 10000);
                    if (rounded > oldDt * 1.05) nextDt = rounded;
                }
                dtNote += adjustStepsForDt(wp, wp.timestep, oldDt, nextDt);
            }
        }
    }
    return { scaled, dtNote };
}

/**
 * Compute the normalized double-precision Möbius matrix M = P_old^-1 o P_new
 * mapping destination box coordinates p_new in [-1, 1]^2 to source box
 * coordinates p_old in [-1, 1]^2.
 */
export function poseResampleMatrix(oldPose = {}, newPose = {}) {
    const mOld = poseMatrix(oldPose);
    const mNew = poseMatrix(newPose);
    const raw = mobiusCompose(mobiusInverse(mOld), mNew);
    const [[a, b], [c, d]] = raw;
    const scale = Math.max(
        Math.hypot(a[0], a[1]),
        Math.hypot(b[0], b[1]),
        Math.hypot(c[0], c[1]),
        Math.hypot(d[0], d[1]),
    );
    const s = (scale > 1e-30 && Number.isFinite(scale)) ? 1 / scale : 1;
    return {
        a: [a[0] * s, a[1] * s],
        b: [b[0] * s, b[1] * s],
        c: [c[0] * s, c[1] * s],
        d: [d[0] * s, d[1] * s],
    };
}

/**
 * True when two PatternPoses represent essentially the same placement.
 */
export function posesMatch(a = {}, b = {}, eps = 1e-4) {
    const dAng = Math.abs((((a.angle || 0) - (b.angle || 0) + 540) % 360) - 180);
    return Math.abs((a.centerX || 0) - (b.centerX || 0)) <= eps
        && Math.abs((a.centerY || 0) - (b.centerY || 0)) <= eps
        && Math.abs((a.scale ?? 1) - (b.scale ?? 1)) <= eps * Math.max(1, Math.abs(b.scale ?? 1))
        && dAng <= eps * 100
        && Math.abs((a.bendX || 0) - (b.bendX || 0)) <= eps
        && Math.abs((a.bendY || 0) - (b.bendY || 0)) <= eps;
}

/**
 * Compute the optimal Möbius PatternPose (centerX, centerY, scale, angle,
 * bendX, bendY) minimizing conformal metric distortion kappa across the
 * fundamental domain F_w while fitting F_p plus ghost halo inside [-1, 1]^2.
 * When `oldPose` and `gridSize` are provided, also evaluates `oldStats` and
 * recommends an optimal power-of-two `resolution` matching worst-case spacing.
 *
 * Returns { pose, stats, unbentStats, wInf, oldStats?, resolution? } or null.
 */
export function optimizeGridPose({
    worldGroup,
    metricMode = 'auto',
    minMu = DEFAULT_MIN_MU,
    haloMargin = null,
    minHaloPx = DEFAULT_MIN_HALO_PX,
    oldPose = null,
    gridSize = null,
    gridSizes = null,
    gridAlign = 16,
    resolutionTolerance = 1.12,
    minAutoSize = 128,
    maxAutoSize = null,
} = {}) {
    if (!worldGroup) return null;
    const data = buildWorldMetricData(worldGroup, metricMode, minMu);
    if (data.fitPoints.length < 2) return null;

    let wInf = null;
    if (data.kindName === 'hyperbolic') {
        wInf = findOptimalPoleHyperbolic(data);
    } else if (data.kindName === 'halfplane') {
        wInf = findOptimalPoleHalfPlane(data);
    } else if (data.kindName === 'spherical') {
        wInf = findOptimalPoleSpherical(data);
    } else if (data.kindName === 'kleinian') {
        wInf = findOptimalPoleKleinian(data);
    }

    const explicitHalo = (haloMargin !== null && Number.isFinite(haloMargin));
    const baseHalo = explicitHalo ? Math.max(0, Math.min(0.35, haloMargin)) : DEFAULT_HALO_MARGIN;

    const buildFit = (halo) => {
        let candWInf = wInf;
        let candPose = poseFromPoleAndPoints(candWInf, data.fitPoints, halo);
        if (!candPose && candWInf !== null) {
            candWInf = null;
            candPose = poseFromPoleAndPoints(null, data.fitPoints, halo);
        }
        if (!candPose) return null;

        const candUnbentPose = poseFromPoleAndPoints(null, data.fitPoints, halo);
        let candStats = analyzeGridPose({ worldGroup, pose: candPose, metricMode, minMu, haloMargin: halo });
        const candUnbentStats = candUnbentPose
            ? analyzeGridPose({ worldGroup, pose: candUnbentPose, metricMode, minMu, haloMargin: halo })
            : null;

        // Guard: if the bent pose did not meaningfully beat unbent (e.g. numerical noise),
        // keep the cleaner bend = 0 pose.
        if (candUnbentStats && candStats.kappa >= candUnbentStats.kappa * 0.999 && (candPose.bendX || candPose.bendY)) {
            candPose = candUnbentPose;
            candStats = candUnbentStats;
            candWInf = null;
        }
        return { pose: candPose, stats: candStats, unbentStats: candUnbentStats, wInf: candWInf };
    };

    let activeHalo = baseHalo;
    let fit = buildFit(activeHalo);
    if (!fit) return null;

    const oldStats = oldPose
        ? analyzeGridPose({ worldGroup, pose: oldPose, metricMode, minMu, haloMargin: explicitHalo ? baseHalo : effectiveHaloMargin(gridSize, baseHalo, minHaloPx) })
        : null;
    let resolution = (oldStats && Number.isFinite(gridSize) && gridSize > 0)
        ? recommendGridResolution({ oldStats, newStats: fit.stats, oldSize: gridSize, sizes: gridSizes, align: gridAlign, tolerance: resolutionTolerance, minAutoSize, maxAutoSize })
        : null;

    // Ensure low-resolution target grids keep at least minHaloPx ghost-halo texels
    // around F so explicit PDE substeps stay clear of CLAMP_TO_EDGE box boundaries.
    if (!explicitHalo && Number.isFinite(gridSize) && gridSize > 0) {
        for (let pass = 0; pass < 2; pass++) {
            const targetSize = resolution ? resolution.newSize : gridSize;
            const nextHalo = effectiveHaloMargin(targetSize, baseHalo, minHaloPx);
            if (Math.abs(nextHalo - activeHalo) <= 1e-4) break;
            const nextFit = buildFit(nextHalo);
            if (!nextFit) break;
            activeHalo = nextHalo;
            fit = nextFit;
            if (oldStats) {
                resolution = recommendGridResolution({ oldStats, newStats: fit.stats, oldSize: gridSize, sizes: gridSizes, align: gridAlign, tolerance: resolutionTolerance, minAutoSize, maxAutoSize });
            }
        }
    }

    return {
        pose: fit.pose,
        stats: fit.stats,
        unbentStats: fit.unbentStats,
        wInf: fit.wInf,
        ...(oldStats ? { oldStats } : {}),
        ...(resolution ? { resolution } : {}),
    };
}

/**
 * Format compact single-line diagnostics string for UI display.
 */
export function formatGridStats(stats) {
    if (!stats || !stats.sampleCount) return 'no domain samples';
    const kStr = Number.isFinite(stats.kappa) ? stats.kappa.toFixed(2) : '\u221E';
    const sStr = Number.isFinite(stats.stiffness) ? `${stats.stiffness.toFixed(1)}\u00D7` : '\u221E';
    const fStr = `${Math.round(stats.fillFactor * 100)}%`;
    const flag = !stats.fitsBox ? ' \u26A0 clips' : (!stats.fitsWithHalo ? ' \u26A0 tight' : '');
    return `\u03BA=${kStr} \u00B7 stiff ${sStr} \u00B7 fill ${fStr}${flag}`;
}

export { evalKappaForPole, poseToPattern };
