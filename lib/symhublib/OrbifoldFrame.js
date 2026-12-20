/**
 * OrbifoldFrame.js
 *
 * CPU twin of lib/shaders/inversiveFrame.glsl.mjs plus conformal metric and
 * geodesic parallel-transport helpers for orbifold PDE / fluid simulations.
 *
 * Matrix convention (column-major, matching GLSL mat2):
 *   Q = [q00, q10, q01, q11]
 *   column 0 = (q00, q10), column 1 = (q01, q11)
 *   Dg(p) = scale * Q,   Q^T Q = I,   det(Q) = +/-1
 *
 * Vector laws between world tile p and fundamental domain p0 = g(p):
 *   pushforward (p -> p0):  v0 = Q * v     (pushforwardVector)
 *   pullback    (p0 -> p):  v  = Q^T * v0  (pullbackVector)
 */

import {
    iPoint,
    SPLANE_PLANE,
    SPLANE_SPHERE,
    groupGeometry,
    maximalDiskFinder,
    standardFoldPoint,
    foldWordPerm,
    invertPerm,
} from './modules.js';

export const METRIC_MODES = ['auto', 'euclidean', 'hyperbolic', 'halfplane', 'spherical', 'kleinian'];
export const METRIC_KIND_EUCLIDEAN  = 0;
export const METRIC_KIND_HYPERBOLIC = 1;
export const METRIC_KIND_SPHERICAL  = 2;
export const METRIC_KIND_HALFPLANE  = 3;
export const METRIC_KIND_KLEINIAN   = 4;

const DEFAULT_MIN_MU = 0.05;
const MAX_KP_MU      = 4.0;

/** Identity 2x2 column-major frame matrix. */
export function identityFrame2D() {
    return [1, 0, 0, 1];
}

/** Determinant of a column-major 2x2 frame matrix (+1 orientation-preserving, -1 reversing). */
export function detFrame2D(Q) {
    return Q[0] * Q[3] - Q[1] * Q[2];
}

/** Pushforward Q * v (transforms tangent vector from p to p0 = g(p)). */
export function pushforwardVector(Q, v) {
    return [
        Q[0] * v[0] + Q[2] * v[1],
        Q[1] * v[0] + Q[3] * v[1],
    ];
}

/** Pullback Q^T * v0 (transforms tangent vector from p0 = g(p) back to p). */
export function pullbackVector(Q, v0) {
    return [
        Q[0] * v0[0] + Q[1] * v0[1],
        Q[2] * v0[0] + Q[3] * v0[1],
    ];
}

/**
 * Reflect 2D point pnt and orthogonal frame Q through a single iSplane
 * (plane reflection or circle inversion), accumulating conformal scale.
 * Matches iReflectFrame() in lib/shaders/inversiveFrame.glsl.mjs.
 */
export function reflectFrame2D(splane, pnt, Q, scale = 1) {
    let x = pnt[0], y = pnt[1];
    let q00 = Q[0], q10 = Q[1], q01 = Q[2], q11 = Q[3];
    let s = scale;

    if (!splane || !splane.v) {
        return { pnt: [x, y], Q: [q00, q10, q01, q11], scale: s };
    }

    if (splane.type === SPLANE_PLANE) {
        let nx = splane.v[0], ny = splane.v[1];
        const dist = splane.v[3] || 0;
        const n2 = nx * nx + ny * ny;
        if (n2 > 1e-30) {
            const invN = 1 / Math.sqrt(n2);
            nx *= invN;
            ny *= invN;
            const vn = (x * nx + y * ny) - dist;
            x -= 2 * vn * nx;
            y -= 2 * vn * ny;
            const d0 = 2 * (q00 * nx + q10 * ny);
            q00 -= d0 * nx;
            q10 -= d0 * ny;
            const d1 = 2 * (q01 * nx + q11 * ny);
            q01 -= d1 * nx;
            q11 -= d1 * ny;
        }
    } else if (splane.type === SPLANE_SPHERE) {
        const cx = splane.v[0], cy = splane.v[1], r = splane.v[3];
        const dx = x - cx, dy = y - cy;
        const len2 = Math.max(dx * dx + dy * dy, 1e-30);
        const factor = (r * r) / len2;
        x = cx + dx * factor;
        y = cy + dy * factor;
        s *= factor;
        const invLen2 = 2 / len2;
        const d0 = (q00 * dx + q10 * dy) * invLen2;
        q00 -= d0 * dx;
        q10 -= d0 * dy;
        const d1 = (q01 * dx + q11 * dy) * invLen2;
        q01 -= d1 * dx;
        q11 -= d1 * dy;
    }

    return { pnt: [x, y], Q: [q00, q10, q01, q11], scale: s };
}

/**
 * Apply an ITransform (or array of iSplane reflections) to a 2D point while
 * computing the exact differential Dg(p) = scale * Q.
 */
export function transformWithFrame(itransform, pnt) {
    const refs = Array.isArray(itransform)
        ? itransform
        : (itransform && typeof itransform.getRef === 'function'
            ? itransform.getRef()
            : (itransform?.ref || []));

    let state = { pnt: [pnt[0], pnt[1]], Q: identityFrame2D(), scale: 1 };
    for (let i = 0; i < refs.length; i++) {
        state = reflectFrame2D(refs[i], state.pnt, state.Q, state.scale);
    }

    return {
        pnt:      state.pnt,
        Q:        state.Q,
        scale:    state.scale,
        det:      detFrame2D(state.Q),
        refcount: refs.length,
    };
}

/**
 * Fold a 2D point into the fundamental domain of an invlib Group while
 * computing the exact orthogonal frame Q and conformal scale of the fold map.
 */
export function foldPointWithFrame(group, pnt, maxIterations = 100) {
    if (!group || typeof group.toFundDomain !== 'function') {
        return {
            pnt:       [pnt[0], pnt[1]],
            Q:         identityFrame2D(),
            scale:     1,
            det:       1,
            inDomain:  true,
            refcount:  0,
            transform: null,
        };
    }

    const res = group.toFundDomain({
        pnt:           iPoint([pnt[0], pnt[1], 0, 0]),
        maxIterations,
    });
    const framed = transformWithFrame(res.transform, pnt);
    return {
        ...framed,
        inDomain:  !!res.inDomain,
        transform: res.transform,
    };
}

/**
 * Fold a 2D point into the fundamental domain of `group` while tracking BOTH:
 *   - exact orthogonal tangent frame Q and conformal scale (`Dg = scale * Q`), and
 *   - exact subgroup fold permutation `perm` (and `invPerm`) matching GPU
 *     `iToFundamentalDomainSamplerPerm24` (`Perm24FoldState` / `ColorTiles`).
 *
 * Returns `refs` (flat array of iSplane reflections applied) so callers can
 * transform auxiliary points (e.g. capsule endpoint `pointB`) via
 * `transformWithFrame(folded.refs, pointB)`.
 */
export function foldPointWithFrameAndPerm(group, pnt, sidePerms = [], useOrbit = false, maxIterations = 120) {
    const n = (Array.isArray(sidePerms) && sidePerms.length > 0 && Array.isArray(sidePerms[0]))
        ? sidePerms[0].length : 0;
    const idPerm = Array.from({ length: n }, (_, i) => i);

    if (!group || typeof group.getFundDomain !== 'function') {
        return {
            pnt:      [pnt[0], pnt[1]],
            Q:        identityFrame2D(),
            scale:    1,
            det:      1,
            inDomain: true,
            refcount: 0,
            word:     [],
            refs:     [],
            perm:     idPerm,
            invPerm:  idPerm.slice(),
        };
    }

    const folded = standardFoldPoint(group, pnt, maxIterations);
    const revTrs = (typeof group.getReverseTransforms === 'function') ? group.getReverseTransforms() : [];
    const word = folded.word || [];
    const refs = [];
    let state = { pnt: [pnt[0], pnt[1]], Q: identityFrame2D(), scale: 1 };

    for (let i = 0; i < word.length; i++) {
        const tr = revTrs[word[i]];
        if (!tr) continue;
        for (let r = 0; r < tr.length; r++) {
            refs.push(tr[r]);
            state = reflectFrame2D(tr[r], state.pnt, state.Q, state.scale);
        }
    }

    const perm = n > 0 ? foldWordPerm(word, sidePerms, !!useOrbit) : [];
    const invPerm = n > 0 ? invertPerm(perm) : [];

    return {
        pnt:      state.pnt,
        Q:        state.Q,
        scale:    state.scale,
        det:      detFrame2D(state.Q),
        inDomain: !!folded.inDomain,
        refcount: refs.length,
        word,
        refs,
        perm,
        invPerm,
    };
}

/**
 * Detect whether `group` acts on a hyperbolic half-plane model (e.g. Poincaré
 * Upper Half Plane y > 0 for unbent KLMN, KLx / nmX, etc.):
 *   - at least one circle splane (all circle centers collinear on a line L: n . p = d),
 *   - every plane splane in the fundamental domain and pairing transforms is
 *     either perpendicular to L or coincides with L itself.
 *
 * Returns { kind: 'halfplane', normal: [nx, ny], offset: d, scale } or null.
 * Rejects bent Kleinian groups whose circles leave the common boundary line.
 */
export function detectHalfPlaneModel(group) {
    if (!group || typeof group.getFundDomain !== 'function') return null;
    const fd = group.getFundDomain() || [];
    const circles = [];
    const planes = [];
    const fdCircles = [];

    const collect = (sp, isFd) => {
        if (!sp || !Array.isArray(sp.v)) return;
        if (sp.type === SPLANE_SPHERE) {
            circles.push(sp);
            if (isFd) fdCircles.push(sp);
        } else if (sp.type === SPLANE_PLANE) {
            planes.push(sp);
        }
    };

    for (const sp of fd) collect(sp, true);
    const revTrs = (typeof group.getReverseITransforms === 'function')
        ? group.getReverseITransforms()
        : null;
    for (const tr of revTrs || []) {
        const refs = tr && (typeof tr.getRef === 'function' ? tr.getRef() : tr.ref);
        for (const sp of refs || []) collect(sp, false);
    }

    if (circles.length === 0) return null;

    const FIT_TOL = 1e-4;
    const candidates = [];

    const pushCand = (nx, ny, d) => {
        const len = Math.hypot(nx, ny);
        if (!(len > 1e-12)) return;
        let ux = nx / len, uy = ny / len, ud = d / len;
        if (uy < -1e-12 || (Math.abs(uy) <= 1e-12 && ux < 0)) {
            ux = -ux; uy = -uy; ud = -ud;
        }
        candidates.push({ normal: [ux, uy], offset: ud });
    };

    // Candidate 0: explicit group.absolute plane (set by Group_KLx, Group_KLMN, etc.)
    if (group.absolute && group.absolute.type === SPLANE_PLANE && Array.isArray(group.absolute.v)) {
        const v = group.absolute.v;
        pushCand(v[0], v[1], v[3] || 0);
    }

    // Candidate 1: PCA line through all circle centers
    let mx = 0, my = 0;
    for (const sp of circles) { mx += sp.v[0]; my += sp.v[1]; }
    mx /= circles.length;
    my /= circles.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const sp of circles) {
        const dx = sp.v[0] - mx, dy = sp.v[1] - my;
        sxx += dx * dx; sxy += dx * dy; syy += dy * dy;
    }
    if (sxx + syy > 1e-10) {
        const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
        const nx = -Math.sin(theta), ny = Math.cos(theta);
        pushCand(nx, ny, nx * mx + ny * my);
    } else if (planes.length > 0) {
        const v = planes[0].v;
        pushCand(-v[1], v[0], (-v[1]) * mx + v[0] * my);
    }

    // Candidate 2: any plane side itself (in case absolute line is a hasR reflection side)
    for (const sp of fd) {
        if (sp && sp.type === SPLANE_PLANE && Array.isArray(sp.v)) {
            pushCand(sp.v[0], sp.v[1], sp.v[3] || 0);
        }
    }

    const scaleS = Math.max(1, ...circles.map(sp => Math.abs(sp.v[3] || 0)));

    for (const cand of candidates) {
        const [nx, ny] = cand.normal;
        const dL = cand.offset;
        let ok = true;

        for (const sp of circles) {
            const err = Math.abs(nx * sp.v[0] + ny * sp.v[1] - dL);
            const normRef = Math.max(1, Math.abs(sp.v[3] || 0), Math.hypot(sp.v[0], sp.v[1]));
            if (err > FIT_TOL * normRef) { ok = false; break; }
        }
        if (!ok) continue;

        for (const sp of planes) {
            const v = sp.v;
            const l = Math.hypot(v[0], v[1]) || 1;
            const px = v[0] / l, py = v[1] / l, pd = (v[3] || 0) / l;
            const dot = Math.abs(nx * px + ny * py);
            if (dot <= FIT_TOL) continue; // orthogonal to L
            const sameSign = (nx * px + ny * py) >= 0 ? 1 : -1;
            const lineErr = Math.hypot(px - sameSign * nx, py - sameSign * ny)
                + Math.abs(pd - sameSign * dL) / scaleS;
            if (lineErr > 2 * FIT_TOL) { ok = false; break; }
        }
        if (!ok) continue;

        return {
            kind:   'halfplane',
            normal: [nx, ny],
            offset: dL,
            scale:  1.0,
        };
    }

    return null;
}

/**
 * Resolve conformal metric parameters (mu = 1 / lambda) for a group and UI mode.
 * Normalized to constant-curvature K = -4 (unit Poincaré disk mu(0) = 1, matching
 * evalKulkarniPinkallMu = 2 * mu_{K=-1}) and K = +4 (unit sphere mu(0) = 1) so
 * the PDE metric is strictly Möbius-invariant under PatternPose scale & bend,
 * and `metricScale` scales `gain` without shifting geometric boundaries:
 *   Euclidean  (kind 0): mu(p) = gain                            (gain = metricScale)
 *   Hyperbolic (kind 1): mu(p) = max(minMu, gain * (1 - |d|^2))  (gain = R * metricScale)
 *   Spherical  (kind 2): mu(p) = gain * (1 + |d|^2)              (gain = R * metricScale)
 *   Half-Plane (kind 3): mu(p) = max(minMu, gain * |n . p - d|)  (gain = 2 * metricScale)
 *   Kleinian   (kind 4): mu(p) = kpField(p)                      (2 * mu_KP * metricScale)
 */
export function resolveMetricParams(group, mode = 'auto', metricScale = 1.0, minMu = DEFAULT_MIN_MU) {
    const safeScale = (Number.isFinite(metricScale) && metricScale > 1e-4) ? metricScale : 1.0;
    const safeMinMu = (Number.isFinite(minMu) && minMu > 0) ? minMu : DEFAULT_MIN_MU;
    const geom = (group && typeof group.getFundDomain === 'function')
        ? groupGeometry(group)
        : { kind: 'euclidean' };
    const halfPlane = (geom.kind !== 'hyperbolic' && geom.kind !== 'spherical' && geom.kind !== 'euclidean')
        ? detectHalfPlaneModel(group)
        : null;

    let kindName = mode;
    if (mode === 'auto' || !METRIC_MODES.includes(mode)) {
        if (geom.kind === 'hyperbolic')     kindName = 'hyperbolic';
        else if (geom.kind === 'spherical') kindName = 'spherical';
        else if (halfPlane)                 kindName = 'halfplane';
        else if (geom.kind === 'kleinian')  kindName = 'kleinian';
        else                                kindName = 'euclidean';
    }

    if (kindName === 'hyperbolic') {
        const cx = (geom.kind === 'hyperbolic' && geom.c) ? geom.c[0] : 0;
        const cy = (geom.kind === 'hyperbolic' && geom.c) ? geom.c[1] : 0;
        const baseR = (geom.kind === 'hyperbolic' && Number.isFinite(geom.r) && geom.r > 1e-6) ? geom.r : 1.0;
        return {
            kind:     METRIC_KIND_HYPERBOLIC,
            kindName: 'hyperbolic',
            center:   [cx, cy],
            normal:   [0, 1],
            offset:   0,
            radius:   baseR,
            gain:     baseR * safeScale,
            minMu:    safeMinMu,
        };
    }

    if (kindName === 'halfplane') {
        const hp = halfPlane || detectHalfPlaneModel(group) || { normal: [0, 1], offset: 0, scale: 1.0 };
        const [nx, ny] = hp.normal;
        const dL = hp.offset || 0;
        return {
            kind:     METRIC_KIND_HALFPLANE,
            kindName: 'halfplane',
            center:   [nx * dL, ny * dL],
            normal:   [nx, ny],
            offset:   dL,
            radius:   1.0,
            gain:     2.0 * safeScale,
            minMu:    safeMinMu,
        };
    }

    if (kindName === 'spherical') {
        const cx = (geom.kind === 'spherical' && geom.c) ? geom.c[0] : 0;
        const cy = (geom.kind === 'spherical' && geom.c) ? geom.c[1] : 0;
        const baseR = (geom.kind === 'spherical' && Number.isFinite(geom.R) && geom.R > 1e-6) ? geom.R : 1.0;
        return {
            kind:     METRIC_KIND_SPHERICAL,
            kindName: 'spherical',
            center:   [cx, cy],
            normal:   [0, 1],
            offset:   0,
            radius:   baseR,
            gain:     baseR * safeScale,
            minMu:    safeMinMu,
        };
    }

    if (kindName === 'kleinian') {
        return {
            kind:     METRIC_KIND_KLEINIAN,
            kindName: 'kleinian',
            center:   [0, 0],
            normal:   [0, 1],
            offset:   0,
            radius:   1.0 / safeScale,
            gain:     safeScale,
            minMu:    safeMinMu,
        };
    }

    return {
        kind:     METRIC_KIND_EUCLIDEAN,
        kindName: 'euclidean',
        center:   [0, 0],
        normal:   [0, 1],
        offset:   0,
        radius:   1.0,
        gain:     safeScale,
        minMu:    safeMinMu,
    };
}

/**
 * Evaluate raw Kulkarni-Pinkall (Thurston) conformal factor mu_raw(p) = 1 / lambda(p)
 * from a GroupGeometry.maximalDiskFinder(group) instance:
 *   - disk (c, r):   max(0, (r^2 - |p - c|^2) / (2r))   (equals (1 - |p|^2)/2 for unit disk)
 *   - halfplane:     |(p - p0) . n|                      (equals |y| for UHP y > 0)
 * Multiply by 2 * metricScale to match SymmHub's METRIC_KIND_HYPERBOLIC normalization.
 */
export function evalKulkarniPinkallMu(finder, pnt, metricScale = 1.0, minMu = DEFAULT_MIN_MU) {
    if (typeof finder !== 'function' || !pnt) return 0;
    const disk = finder(pnt);
    if (!disk) return 0;
    let raw = 0;
    if (disk.kind === 'hyperbolic') {
        const dx = pnt[0] - disk.c[0];
        const dy = pnt[1] - disk.c[1];
        const r = Math.max(disk.r, 1e-9);
        raw = Math.max(0, (r * r - (dx * dx + dy * dy)) / (2 * r));
    } else if (disk.kind === 'halfplane') {
        const nx = -disk.e[1];
        const ny = disk.e[0];
        raw = Math.abs((pnt[0] - disk.p[0]) * nx + (pnt[1] - disk.p[1]) * ny);
    }
    const safeScale = (Number.isFinite(metricScale) && metricScale > 1e-4) ? metricScale : 1.0;
    const safeMinMu = (Number.isFinite(minMu) && minMu > 0) ? minMu : DEFAULT_MIN_MU;
    return Math.min(MAX_KP_MU, Math.max(safeMinMu, 2.0 * raw * safeScale));
}

/**
 * Precompute the Kulkarni-Pinkall (Thurston) conformal factor mu(p) on a
 * [-1, 1]^2 simulation-space texture grid for bent Kleinian groups.
 * Returns `{ width, height, data: Float32Array (RGBA: [mu, mu^2, 0, 1]), rawMax, validCount }`
 * or null if the group has no usable limit-set sample (e.g., Euclidean / finite groups).
 */
export function buildKulkarniPinkallMetricField(group, options = {}) {
    if (!group || typeof group.getFundDomain !== 'function') return null;
    const geom = groupGeometry(group);
    if (geom.kind === 'euclidean' || geom.kind === 'spherical') return null;
    const size = Math.max(16, Math.min(256, (options.size | 0) || 96));
    const metricScale = (Number.isFinite(options.metricScale) && options.metricScale > 1e-4)
        ? options.metricScale : 1.0;
    const minMu = (Number.isFinite(options.minMu) && options.minMu > 0)
        ? options.minMu : DEFAULT_MIN_MU;

    // Fuchsian disk & half-plane models have exact closed-form Poincaré metrics;
    // reserve maximalDiskFinder for true Kleinian groups (avoids LimitSet elliptic quirks).
    const halfPlane = (geom.kind === 'kleinian') ? detectHalfPlaneModel(group) : null;
    if (geom.kind === 'hyperbolic' || halfPlane) {
        const mp = halfPlane
            ? resolveMetricParams(group, 'halfplane', metricScale, minMu)
            : resolveMetricParams(group, 'hyperbolic', metricScale, minMu);
        const data = new Float32Array(size * size * 4);
        let rawMax = 0;
        let validCount = 0;
        for (let iy = 0; iy < size; iy++) {
            const y = -1 + (2 * (iy + 0.5)) / size;
            for (let ix = 0; ix < size; ix++) {
                const x = -1 + (2 * (ix + 0.5)) / size;
                const ev = evalConformalMetric(mp, [x, y]);
                const mu = Math.min(MAX_KP_MU, Math.max(minMu, ev.mu));
                if (ev.inside) {
                    validCount++;
                    const raw = ev.mu / (2.0 * metricScale);
                    if (raw > rawMax) rawMax = raw;
                }
                const off = (iy * size + ix) * 4;
                data[off]     = mu;
                data[off + 1] = mu * mu;
                data[off + 2] = 0;
                data[off + 3] = 1;
            }
        }
        return validCount > 0 ? { width: size, height: size, data, rawMax, validCount } : null;
    }

    const finder = maximalDiskFinder(group, {
        minScale:      options.minScale ?? 0.015,
        maxWords:      options.maxWords ?? 2000,
        maxPoints:     options.maxPoints ?? 3000,
        maxIterations: options.maxIterations ?? 120,
    });
    if (!finder || !finder.sample || (finder.sample.count + (finder.sample.infinity ? 1 : 0)) < 2) {
        return null;
    }

    const data = new Float32Array(size * size * 4);
    let rawMax = 0;
    let validCount = 0;
    for (let iy = 0; iy < size; iy++) {
        const y = -1 + (2 * (iy + 0.5)) / size;
        for (let ix = 0; ix < size; ix++) {
            const x = -1 + (2 * (ix + 0.5)) / size;
            const disk = finder([x, y]);
            let raw = 0;
            if (disk) {
                if (disk.kind === 'hyperbolic') {
                    const dx = x - disk.c[0];
                    const dy = y - disk.c[1];
                    const r = Math.max(disk.r, 1e-9);
                    raw = Math.max(0, (r * r - (dx * dx + dy * dy)) / (2 * r));
                } else if (disk.kind === 'halfplane') {
                    raw = Math.abs((x - disk.p[0]) * (-disk.e[1]) + (y - disk.p[1]) * disk.e[0]);
                }
            }
            if (raw > 0) {
                validCount++;
                if (raw > rawMax) rawMax = raw;
            }
            const mu = Math.min(MAX_KP_MU, Math.max(minMu, 2.0 * raw * metricScale));
            const off = (iy * size + ix) * 4;
            data[off]     = mu;
            data[off + 1] = mu * mu;
            data[off + 2] = 0;
            data[off + 3] = 1;
        }
    }
    if (validCount === 0) return null;
    return { width: size, height: size, data, rawMax, validCount };
}

function sampleMetricFieldBilinear(field, pnt) {
    const { width, height, data } = field;
    const u = Math.max(0, Math.min(1, pnt[0] * 0.5 + 0.5));
    const v = Math.max(0, Math.min(1, pnt[1] * 0.5 + 0.5));
    const fx = u * width - 0.5;
    const fy = v * height - 0.5;
    const x0 = Math.max(0, Math.min(width - 1, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(fy)));
    const x1 = Math.max(0, Math.min(width - 1, x0 + 1));
    const y1 = Math.max(0, Math.min(height - 1, y0 + 1));
    const tx = Math.max(0, Math.min(1, fx - x0));
    const ty = Math.max(0, Math.min(1, fy - y0));
    const a = data[(y0 * width + x0) * 4];
    const b = data[(y0 * width + x1) * 4];
    const c = data[(y1 * width + x0) * 4];
    const d = data[(y1 * width + x1) * 4];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

/**
 * Evaluate inverse conformal factor mu(p) = 1 / lambda(p) and its gradient
 * gradMu(p) at a 2D coordinate point pnt.
 */
export function evalConformalMetric(metricParams, pnt) {
    if (!metricParams) {
        return { mu: 1, gradMu: [0, 0], inside: true };
    }
    const gain = (Number.isFinite(metricParams.gain) && metricParams.gain > 0) ? metricParams.gain : 1.0;
    if (metricParams.kind === METRIC_KIND_EUCLIDEAN) {
        return { mu: gain, gradMu: [0, 0], inside: true };
    }

    if (metricParams.kind === METRIC_KIND_KLEINIAN) {
        const minMu = metricParams.minMu ?? DEFAULT_MIN_MU;
        if (!metricParams.kpField) {
            return { mu: gain, gradMu: [0, 0], inside: true };
        }
        const mu = Math.max(minMu, sampleMetricFieldBilinear(metricParams.kpField, pnt));
        const eps = 2 / Math.max(metricParams.kpField.width, 16);
        const gx = (sampleMetricFieldBilinear(metricParams.kpField, [pnt[0] + eps, pnt[1]])
                  - sampleMetricFieldBilinear(metricParams.kpField, [pnt[0] - eps, pnt[1]])) / (2 * eps);
        const gy = (sampleMetricFieldBilinear(metricParams.kpField, [pnt[0], pnt[1] + eps])
                  - sampleMetricFieldBilinear(metricParams.kpField, [pnt[0], pnt[1] - eps])) / (2 * eps);
        return { mu, gradMu: [gx, gy], inside: mu > minMu + 1e-6 };
    }

    const R = Math.max(metricParams.radius || 1, 1e-6);
    const invR = 1 / R;

    if (metricParams.kind === METRIC_KIND_HALFPLANE) {
        const minMu = metricParams.minMu ?? DEFAULT_MIN_MU;
        const nx = metricParams.normal?.[0] ?? 0;
        const ny = metricParams.normal?.[1] ?? 1;
        const offset = metricParams.offset ?? 0;
        const signed = nx * pnt[0] + ny * pnt[1] - offset;
        const raw = Math.abs(signed) * invR * gain;
        const mu = Math.max(minMu, raw);
        const sgn = signed >= 0 ? 1 : -1;
        const gradScale = sgn * invR * gain;
        const gradMu = raw > minMu ? [gradScale * nx, gradScale * ny] : [0, 0];
        return { mu, gradMu, inside: Math.abs(signed) > 1e-12 };
    }

    const dx = (pnt[0] - (metricParams.center?.[0] || 0)) * invR;
    const dy = (pnt[1] - (metricParams.center?.[1] || 0)) * invR;
    const r2 = dx * dx + dy * dy;

    if (metricParams.kind === METRIC_KIND_HYPERBOLIC) {
        const minMu = metricParams.minMu ?? DEFAULT_MIN_MU;
        const raw = (1 - r2) * gain;
        const mu = Math.max(minMu, raw);
        const gs = -2 * invR * gain;
        const gradMu = raw > minMu ? [gs * dx, gs * dy] : [0, 0];
        return { mu, gradMu, inside: r2 < 1 };
    }

    // Spherical (stereographic plane)
    const gs = 2 * invR * gain;
    return {
        mu:     (1 + r2) * gain,
        gradMu: [gs * dx, gs * dy],
        inside: true,
    };
}

/**
 * Exact length-preserving geodesic parallel-transport rotation for orthonormal
 * physical velocity v over time step dt in a conformal metric with gradMu:
 *     dv/dt = (v . gradMu) v - |v|^2 gradMu
 *           = (v_y * mu_x - v_x * mu_y) * (-v_y, v_x)
 */
export function geodesicRotateVelocity(v, gradMu, dt) {
    const omega = v[1] * gradMu[0] - v[0] * gradMu[1];
    const theta = dt * omega;
    if (Math.abs(theta) < 1e-15) return [v[0], v[1]];
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    return [
        c * v[0] - s * v[1],
        s * v[0] + c * v[1],
    ];
}
