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
    standardFoldPoint,
    foldWordPerm,
    invertPerm,
} from './modules.js';

export const METRIC_MODES = ['auto', 'euclidean', 'hyperbolic', 'spherical'];
export const METRIC_KIND_EUCLIDEAN  = 0;
export const METRIC_KIND_HYPERBOLIC = 1;
export const METRIC_KIND_SPHERICAL  = 2;

const DEFAULT_MIN_MU = 0.05;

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
 * Resolve conformal metric parameters (mu = 1 / lambda) for a group and UI mode.
 *   Euclidean  (kind 0): mu(p) = 1
 *   Hyperbolic (kind 1): mu(p) = max(minMu, 1 - |p - c|^2 / R^2)
 *   Spherical  (kind 2): mu(p) = 1 + |p - c|^2 / R^2
 */
export function resolveMetricParams(group, mode = 'auto', metricScale = 1.0, minMu = DEFAULT_MIN_MU) {
    const safeScale = (Number.isFinite(metricScale) && metricScale > 1e-4) ? metricScale : 1.0;
    const safeMinMu = (Number.isFinite(minMu) && minMu > 0) ? minMu : DEFAULT_MIN_MU;
    const geom = (group && typeof group.getFundDomain === 'function')
        ? groupGeometry(group)
        : { kind: 'euclidean' };

    let kindName = mode;
    if (mode === 'auto' || !METRIC_MODES.includes(mode)) {
        if (geom.kind === 'hyperbolic')     kindName = 'hyperbolic';
        else if (geom.kind === 'spherical') kindName = 'spherical';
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
            radius:   baseR / safeScale,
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
            radius:   baseR / safeScale,
            minMu:    safeMinMu,
        };
    }

    return {
        kind:     METRIC_KIND_EUCLIDEAN,
        kindName: 'euclidean',
        center:   [0, 0],
        radius:   1.0,
        minMu:    safeMinMu,
    };
}

/**
 * Evaluate inverse conformal factor mu(p) = 1 / lambda(p) and its gradient
 * gradMu(p) at a 2D coordinate point pnt.
 */
export function evalConformalMetric(metricParams, pnt) {
    if (!metricParams || metricParams.kind === METRIC_KIND_EUCLIDEAN) {
        return { mu: 1, gradMu: [0, 0], inside: true };
    }

    const R = Math.max(metricParams.radius || 1, 1e-6);
    const invR = 1 / R;
    const dx = (pnt[0] - (metricParams.center?.[0] || 0)) * invR;
    const dy = (pnt[1] - (metricParams.center?.[1] || 0)) * invR;
    const r2 = dx * dx + dy * dy;

    if (metricParams.kind === METRIC_KIND_HYPERBOLIC) {
        const minMu = metricParams.minMu ?? DEFAULT_MIN_MU;
        const raw = 1 - r2;
        const mu = Math.max(minMu, raw);
        const gradMu = raw > minMu ? [-2 * dx * invR, -2 * dy * invR] : [0, 0];
        return { mu, gradMu, inside: r2 < 1 };
    }

    // Spherical (stereographic plane)
    return {
        mu:     1 + r2,
        gradMu: [2 * dx * invR, 2 * dy * invR],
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
