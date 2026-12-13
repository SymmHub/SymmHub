import {
    iPoint,
    ITransform,
    TODEGREE,
    poseMatrix,
    mobiusApply,
    mobiusInverse,
    FAST_MODE_NONE,
    buildFastFoldPlan,
    hasCachedFastFoldPlan,
    fastFoldToITransform,
} from './modules.js';

// the tiles of the box are found two ways: the big ones by folding a grid of
// box points, the rest by walking from the found tiles across their sides
const DEFAULT_GRID_RADIUS = 15;
const DEFAULT_MAX_ITERATIONS = 20;
// at most this many tiles are added by the walk (the grid's are always kept)
const DEFAULT_MAX_COUNT = 1000;
// a tile whose image of the domain is smaller than this (pattern units, the
// box is [-1, 1]^2) is left out, with everything beyond it
const DEFAULT_MIN_SIZE = 1e-3;
// the walk tests whether a tile meets the box with this many domain points
const CLOUD_SIZE = 32;
// a box whose centre is not folded home in maxIterations steps is brought near
// first, by the centre's fold of at most this many steps (a sprite dragged far
// out), done HOME_CHUNK steps at a time with the map factorized after each
const DEFAULT_HOME_STEPS = 2000;
const HOME_CHUNK = 200;

/**
 * Checks if two points in U4 are epsilon-equal.
 *
 * @param {iSplane} pnt1 - First point
 * @param {iSplane} pnt2 - Second point
 * @param {number} eps - Epsilon threshold
 * @returns {boolean} True if points are close enough
 */
function isEpsilonEqualU4(pnt1, pnt2, eps) {
    if (pnt1.type !== pnt2.type) return false;
    for (let i = 0; i < pnt1.v.length; i++) {
        if (Math.abs(pnt1.v[i] - pnt2.v[i]) > eps) return false;
    }
    return true;
}

/**
 * Generates grid points in a (2*radius + 1)x(2*radius + 1) square region,
 * starting from the center (0, 0) and spiraling outwards.
 *
 * @param {number} radius - Grid radius (number of rings around center)
 * @returns {Array<Array<number>>} Array of [gridX, gridY] coordinate pairs
 */
function generateSpiralPoints(radius) {
    const points = [];
    points.push([0, 0]);
    for (let r = 1; r <= radius; r++) {
        // Left side: x = -r, y from -r to r
        for (let y = -r; y <= r; y++) {
            points.push([-r, y]);
        }
        // Top side: y = r, x from -r + 1 to r
        for (let x = -r + 1; x <= r; x++) {
            points.push([x, r]);
        }
        // Right side: x = r, y from r - 1 down to -r
        for (let y = r - 1; y >= -r; y--) {
            points.push([r, y]);
        }
        // Bottom side: y = -r, x from r - 1 down to -r + 1
        for (let x = r - 1; x >= -r + 1; x--) {
            points.push([x, -r]);
        }
    }
    return points;
}

/**
 * the maps between the pattern box [-1, 1]^2 and the group's coordinates for
 * a pattern transform (a config object or a TransformMotion2D instance)
 */
function boxMaps(patternTransform) {
    // the maps of the pose (PatternPose.js, a similarity without a bend), from a plain
    // config or a TransformMotion2D instance
    let ptc = patternTransform || {};
    if (ptc.tranParams) {
        const tp = ptc.tranParams;
        ptc = { centerX: tp.center ? tp.center[0] : 0, centerY: tp.center ? tp.center[1] : 0,
                scale: tp.scale !== undefined ? tp.scale : 1, angle: (tp.angle || 0) * TODEGREE,
                bendX: tp.bend ? tp.bend[0] : 0, bendY: tp.bend ? tp.bend[1] : 0 };
    }
    const m = poseMatrix(ptc), mi = mobiusInverse(m);
    return {
        toWorld: (px, py) => mobiusApply(m, [px, py]),
        toPattern: (wx, wy) => mobiusApply(mi, [wx, wy]),
    };
}

// ── the boundary of F, for the crown of copies (SymChaos, docs/symchaos_crown_plan.md) ──

// the iSplane types of the sides and reflections (isplane.glsl.mjs)
const SPLANE_SPHERE_TYPE = 1;
const SPLANE_PLANE_TYPE = 2;
// a side is crossed by the fold beyond this distance (the shaders' EPS)
const FOLD_EPS = 1e-7;
// the most sides the fold of a point next to F crosses
const NEAR_FOLD_STEPS = 64;
// the points round a corner of F that find the tiles meeting there
const CORNER_SAMPLES = 720;
// a corner with a smaller angle is a cusp: it gets no list (its tiles do not end)
const MIN_CORNER_ANGLE = 1e-3;
// the most a pairing may shrink the reach, and the largest corner radius (in reaches); a
// map that is not an isometry shrinks the band next to a side a little more than the side
const MAX_SIDE_SCALE = 8;
const SCALE_MARGIN = 1.05;
const MAX_CORNER_RADIUS = 16;
// two points of general position telling group elements apart
const KEY_POINTS = [[0.1234567, 0.0456789], [-0.0891011, 0.1213141]];

/** a side or a reflection in the plane: a line n.p = d (n a unit vector) or a circle; null for other types */
function flatSplane(s) {
    if (!s || !s.v) return null;
    const v = s.v;
    if (s.type === SPLANE_PLANE_TYPE) {
        const len = Math.hypot(v[0], v[1], v[2]) || 1;
        return { plane: true, nx: v[0] / len, ny: v[1] / len, d: v[3] };
    }
    if (s.type === SPLANE_SPHERE_TYPE) return { plane: false, cx: v[0], cy: v[1], r: v[3] };
    return null;
}

/** the signed distance of (x, y) to a side, negative inside F (iDistance) */
function flatDistance(s, x, y) {
    if (s.plane) return s.nx * x + s.ny * y - s.d;
    const d = Math.hypot(x - s.cx, y - s.cy) - Math.abs(s.r);
    return s.r > 0 ? d : -d;
}

/** the reflection of p = [x, y] (iReflect); null reflects nothing */
function flatReflect(s, p) {
    if (!s) return p;
    if (s.plane) {
        const vn = (p[0] - s.nx * s.d) * s.nx + (p[1] - s.ny * s.d) * s.ny;
        return [p[0] - 2 * vn * s.nx, p[1] - 2 * vn * s.ny];
    }
    const dx = p[0] - s.cx, dy = p[1] - s.cy;
    const f = (s.r * s.r) / (dx * dx + dy * dy);
    return [s.cx + dx * f, s.cy + dy * f];
}

/** the reflections applied in their order */
function flatApply(refs, p) {
    for (let i = 0; i < refs.length; i++) p = flatReflect(refs[i], p);
    return p;
}

/** how much the reflections stretch lengths at p (they are conformal) */
function flatScale(refs, p) {
    const h = 1e-7 * (1 + Math.hypot(p[0], p[1]));
    const a = flatApply(refs, p), b = flatApply(refs, [p[0] + h, p[1]]);
    return Math.hypot(b[0] - a[0], b[1] - a[1]) / h;
}

/** the points where two sides meet (none for parallel lines and circles apart) */
function flatMeet(a, b) {
    if (a.plane && b.plane) {
        const det = a.nx * b.ny - a.ny * b.nx;
        if (Math.abs(det) < 1e-12) return [];
        return [[(a.d * b.ny - b.d * a.ny) / det, (a.nx * b.d - b.nx * a.d) / det]];
    }
    if (!a.plane && b.plane) return flatMeet(b, a);
    if (a.plane) {
        // the line and the circle: the foot of the centre on the line, and the half chord
        const t = a.nx * b.cx + a.ny * b.cy - a.d;
        const r = Math.abs(b.r);
        const h2 = r * r - t * t;
        if (h2 < -1e-12 * r * r) return [];
        const h = Math.sqrt(Math.max(0, h2));
        const fx = b.cx - t * a.nx, fy = b.cy - t * a.ny;
        return h === 0 ? [[fx, fy]] : [[fx - h * a.ny, fy + h * a.nx], [fx + h * a.ny, fy - h * a.nx]];
    }
    const dx = b.cx - a.cx, dy = b.cy - a.cy;
    const dd = Math.hypot(dx, dy);
    const ra = Math.abs(a.r), rb = Math.abs(b.r);
    if (dd < 1e-14) return [];
    const along = (dd * dd + ra * ra - rb * rb) / (2 * dd);
    const h2 = ra * ra - along * along;
    if (h2 < -1e-12 * ra * ra) return [];
    const h = Math.sqrt(Math.max(0, h2));
    const ux = dx / dd, uy = dy / dd;
    const mx = a.cx + along * ux, my = a.cy + along * uy;
    return h === 0 ? [[mx, my]] : [[mx - h * uy, my + h * ux], [mx + h * uy, my - h * ux]];
}

/**
 * F of a group in the plane: its sides, their pairings (the reverse transforms, T_i folds the
 * tile across side i into F) and the bounds of the sides that are stretches of a wall; null
 * for a group whose sides are not lines and circles
 */
function flatDomain(group) {
    const fd = (group && typeof group.getFundDomain === 'function') ? group.getFundDomain() : null;
    const rev = (group && typeof group.getReverseTransforms === 'function') ? group.getReverseTransforms() : null;
    if (!Array.isArray(fd) || !fd.length || !Array.isArray(rev) || rev.length !== fd.length) return null;
    const sides = fd.map(flatSplane);
    if (sides.some(s => !s)) return null;
    const pairRefs = rev.map(t => (Array.isArray(t) ? t : (t && t.ref) || []));
    const pairs = pairRefs.map(refs => refs.map(flatSplane));
    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : null;
    const hasBounds = Array.isArray(walls) && walls.length === fd.length && walls.some(w => w.length > 1);
    const boundRefs = fd.map((_, i) => (hasBounds ? walls[i].slice(1) : []));
    const bounds = boundRefs.map(b => b.map(flatSplane).filter(Boolean));
    return { fd, pairRefs, boundRefs, sides, pairs, bounds };
}

/** is p within the stretch of side i, the bounds' distances above -margin (inWallBounds for 0) */
function flatInBounds(dom, i, p, margin = 0) {
    const b = dom.bounds[i];
    for (let j = 0; j < b.length; j++) if (flatDistance(b[j], p[0], p[1]) <= -margin) return false;
    return true;
}

/** is p in F, the sides crossed beyond tol (the fold's rule) */
function flatInside(dom, p, tol) {
    for (let i = 0; i < dom.sides.length; i++) {
        if (flatDistance(dom.sides[i], p[0], p[1]) > tol && flatInBounds(dom, i, p)) return false;
    }
    return true;
}

/** the fold of p into F as the shaders do it, side by side: { p, walk (the sides crossed), inDomain } */
function flatFold(dom, p, maxSteps = NEAR_FOLD_STEPS) {
    const walk = [];
    for (let step = 0; step < maxSteps; step++) {
        let crossed = -1;
        for (let i = 0; i < dom.sides.length; i++) {
            if (flatDistance(dom.sides[i], p[0], p[1]) > FOLD_EPS && flatInBounds(dom, i, p)) { crossed = i; break; }
        }
        if (crossed < 0) return { p, walk, inDomain: true };
        p = flatApply(dom.pairs[crossed], p);
        walk.push(crossed);
    }
    return { p, walk, inDomain: false };
}

/** a point of side i on the boundary of F, away from its corners; null when there is none */
function sidePoint(dom, i, corners) {
    const s = dom.sides[i];
    const on = corners.filter(c => Math.abs(flatDistance(s, c[0], c[1])) < 1e-8);
    const onF = p => flatInside(dom, p, 1e-9);
    const candidates = [];
    if (s.plane) {
        const tx = -s.ny, ty = s.nx;
        const fx = s.d * s.nx, fy = s.d * s.ny;
        const at = t => [fx + t * tx, fy + t * ty];
        if (on.length >= 2) {
            const ts = on.map(c => (c[0] - fx) * tx + (c[1] - fy) * ty);
            candidates.push(at((Math.min(...ts) + Math.max(...ts)) / 2));
        }
        const reach = 4 * (1 + Math.max(0, ...corners.map(c => Math.hypot(c[0], c[1]))));
        for (let k = 0; k <= 400; k++) candidates.push(at(-reach + 2 * reach * k / 400));
    } else {
        const r = Math.abs(s.r);
        const at = a => [s.cx + r * Math.cos(a), s.cy + r * Math.sin(a)];
        if (on.length >= 2) {
            const as = on.map(c => Math.atan2(c[1] - s.cy, c[0] - s.cx));
            const mid = Math.atan2(as.reduce((t, a) => t + Math.sin(a), 0), as.reduce((t, a) => t + Math.cos(a), 0));
            candidates.push(at(mid), at(mid + Math.PI));
        }
        for (let k = 0; k < 720; k++) candidates.push(at(2 * Math.PI * k / 720));
    }
    // the first candidate on F's boundary, the midpoint of the side's corners when it is one;
    // otherwise the middle one of the boundary's points the search finds
    if (candidates.length && on.length >= 2) {
        for (const c of candidates.slice(0, s.plane ? 1 : 2)) if (onF(c)) return c;
    }
    const found = candidates.filter(onF);
    return found.length ? found[found.length >> 1] : null;
}

/** points along side i's edge on F: from its point m to its corners, n steps (m alone without corners) */
function edgePoints(dom, i, corners, m, n = 32) {
    if (!m) return [];
    const s = dom.sides[i];
    const on = corners.filter(c => Math.abs(flatDistance(s, c[0], c[1])) < 1e-8);
    const out = [m];
    if (s.plane) {
        const tx = -s.ny, ty = s.nx;
        const ts = on.map(c => (c[0] - m[0]) * tx + (c[1] - m[1]) * ty);
        const lo = Math.min(0, ...ts), hi = Math.max(0, ...ts);
        for (let k = 0; k <= n; k++) {
            const t = lo + (hi - lo) * k / n;
            out.push([m[0] + t * tx, m[1] + t * ty]);
        }
    } else {
        const r = Math.abs(s.r);
        const am = Math.atan2(m[1] - s.cy, m[0] - s.cx);
        const rel = on.map(c => {
            let a = Math.atan2(c[1] - s.cy, c[0] - s.cx) - am;
            while (a > Math.PI) a -= 2 * Math.PI;
            while (a <= -Math.PI) a += 2 * Math.PI;
            return a;
        });
        const lo = Math.min(0, ...rel), hi = Math.max(0, ...rel);
        for (let k = 0; k <= n; k++) {
            const a = am + lo + (hi - lo) * k / n;
            out.push([s.cx + r * Math.cos(a), s.cy + r * Math.sin(a)]);
        }
    }
    return out;
}

/**
 * the most the reflections shrink lengths at the points, 1 when they shrink nothing; a map
 * that is not an isometry gets a margin for the points off them (the band next to a side)
 */
function shrinkAt(refs, points) {
    let lo = Infinity, hi = 0;
    for (const p of points) {
        const sc = flatScale(refs, p);
        if (sc > 0) { lo = Math.min(lo, sc); hi = Math.max(hi, sc); }
    }
    if (!Number.isFinite(lo)) return 1;
    if (Math.abs(lo - 1) < 1e-9 && Math.abs(hi - 1) < 1e-9) return 1;
    return Math.min(MAX_SIDE_SCALE, Math.max(1, 1 / lo) * SCALE_MARGIN);
}

/** the reflections of the inverse element: the same reflections in the other order */
function inverseRefs(refs) {
    return refs.slice().reverse();
}

/** the generators of the group as ITransforms, with their inverses */
function generatorTransforms(group) {
    const genMap = group.genMap;
    const names = group.genNames;
    if (!genMap || !names) return [];
    const gens = [];
    for (const name of names) {
        for (const letter of [name, name.toUpperCase()]) {
            if (genMap[letter] && !gens.some(g => g.word === letter)) gens.push(new ITransform(genMap[letter], letter));
        }
    }
    return gens;
}

export const CrownCalculator = {
    /**
     * the fold of a point that may be far from the fundamental domain (an iPoint):
     * {transform k, pnt k(p), inDomain}; k is null when p is in the domain, its word
     * the words of the sides' pairings applied, in order. The fold goes HOME_CHUNK
     * steps at a time with the map factorized after each (at most 5 reflections, the
     * word kept), so a long way leaves no long chain to lose precision in; inDomain
     * false when maxSteps did not reach the domain
     */
    foldHome(group, p, maxSteps = 20000) {
        // Small explicit budget (<= 24 steps): always fold step-by-step so the answer
        // does not depend on whether a FastFoldPlan has been cached yet. Also try up to
        // 24 direct steps before building a plan on an uncached group.
        if (maxSteps <= 24 || !hasCachedFastFoldPlan(group)) {
            const quickSteps = Math.min(24, maxSteps);
            const quick = group.toFundDomain({ pnt: p, maxIterations: quickSteps });
            if (quick.inDomain) {
                const tr = (quick.transform && quick.transform.getLength()) ? quick.transform : null;
                if (tr) tr.doFactorization();
                return { transform: tr, pnt: quick.pnt, inDomain: true };
            }
            if (quickSteps >= maxSteps) {
                const tr = (quick.transform && quick.transform.getLength()) ? quick.transform : null;
                if (tr) tr.doFactorization();
                return { transform: tr, pnt: quick.pnt, inDomain: false };
            }
        }
        const plan = buildFastFoldPlan(group);
        if (plan && plan.mode !== FAST_MODE_NONE) {
            const fast = fastFoldToITransform(group, p, { maxIterations: maxSteps, plan });
            const tr = (fast.transform && fast.transform.getLength()) ? fast.transform : null;
            return { transform: tr, pnt: fast.pnt, inDomain: fast.inDomain };
        }
        let total = null;
        let pnt = p;
        for (let done = 0; done < maxSteps; done += HOME_CHUNK) {
            const res = group.toFundDomain({ pnt, maxIterations: Math.min(HOME_CHUNK, maxSteps - done) });
            if (res.transform && res.transform.getLength()) {
                total = total ? total.concat(res.transform) : res.transform.getCopy();
                total.doFactorization();
            }
            pnt = res.pnt;
            if (res.inDomain) return { transform: total, pnt, inDomain: true };
        }
        return { transform: total, pnt, inDomain: false };
    },

    /**
     * a key telling equal group elements apart: the image of a point in
     * general position, rounded (equal transforms give equal keys)
     */
    elementKey(transform) {
        const p = transform.transform(iPoint([0.1, 0.2, 0.3, 0.1]));
        // a point sent to infinity comes back with a single number
        if (!Array.isArray(p.v)) return `inf ${p.type}`;
        return p.v.map(x => x.toFixed(6)).join(',');
    },

    /**
     * Calculates the transforms (crown) which map the tiles meeting the pattern box
     * into the fundamental domain, nearest to the box centre first.
     *
     * The tiles are found two ways. Grid points of the box are folded into the
     * domain, which finds every tile larger than the grid step. Then, from the
     * domain and the tiles found, the walk across the sides (the group's
     * generators) adds the tiles that meet the box and were missed by the grid:
     * with a box much larger than the domain the grid steps over the tiles
     * next to the domain, and Color Images, which draws the first
     * MAX_CROWN_COUNT tiles, needs those. The walk stops at options.maxCount
     * tiles and at tiles smaller than options.minSize.
     *
     * A box far from the domain, its centre not folded home in maxIterations
     * steps, is brought near first: the grid points are moved by k, the fold
     * of the centre (foldHome, at most options.homeSteps steps), before their
     * own folds, and the tiles are kept factorized (their words kept), so a
     * sprite dragged hundreds of cells out still finds its tiles.
     *
     * @param {Group} group - Current symmetry group in world coordinates
     * @param {Object|TransformMotion2D} patternTransform - Pattern transform (config object or TransformMotion2D instance)
     * @param {Object} [options] - Options for the calculation
     * @param {number} [options.gridRadius=15] - Grid radius for scanning
     * @param {number} [options.maxIterations=20] - Max iterations to map point to FD
     * @param {number} [options.maxCount=1000] - Most tiles the walk adds to the grid's
     * @param {number} [options.minSize=1e-3] - Smallest tile the walk keeps (pattern units)
     * @param {number} [options.homeSteps=2000] - Most fold steps bringing a far box near
     * @param {iSplane} [options.basePoint] - Base point to check transform equality
     * @param {number} [options.epsilon=1e-7] - Threshold to consider two transformed points equal
     * @returns {Array<ITransform>} Array of direct ITransforms
     */
    calculate(group, patternTransform, options = {}) {
        const radius = options.gridRadius !== undefined ? options.gridRadius : DEFAULT_GRID_RADIUS;
        const maxIterations = options.maxIterations !== undefined ? options.maxIterations : DEFAULT_MAX_ITERATIONS;
        const maxCount = options.maxCount !== undefined ? options.maxCount : DEFAULT_MAX_COUNT;
        const minSize = options.minSize !== undefined ? options.minSize : DEFAULT_MIN_SIZE;
        const basePoint = options.basePoint || iPoint([0.1, 0.2, 0.3, 0.1]);
        const eps = options.epsilon !== undefined ? options.epsilon : 1e-7;
        const homeSteps = options.homeSteps !== undefined ? options.homeSteps : DEFAULT_HOME_STEPS;

        const box = boxMaps(patternTransform);
        const gridPoints = generateSpiralPoints(radius);

        // k: the far box brought near (null for a box near the domain, which is
        // searched as it is)
        let k = null;
        const centreWorld = iPoint(box.toWorld(0, 0));
        if (homeSteps > maxIterations && !group.toFundDomain({ pnt: centreWorld, maxIterations }).inDomain) {
            const f = CrownCalculator.foldHome(group, centreWorld, homeSteps);
            if (f.inDomain && f.transform) k = f.transform;
        }
        // the map of a tile found through k, made short (the same element and word)
        const short = t => { if (k) t.doFactorization(); return t; };

        // the tiles: {toFD, fromFD} with the image of the base point under
        // toFD, which tells equal group elements apart
        const tiles = [];
        const seen = [];
        function known(tp) {
            for (let j = 0; j < seen.length; j++) {
                if (isEpsilonEqualU4(tp, seen[j], eps)) return true;
            }
            return false;
        }
        function add(toFD, fromFD, tp) {
            tiles.push({ toFD, fromFD });
            seen.push(tp);
        }

        // 1. the tiles the grid points of the box fold from; the folded points
        //    are a cloud of domain points for the tests of the walk
        const cloud = [];
        for (let i = 0; i < gridPoints.length; i++) {
            const [gx, gy] = gridPoints[i];
            const wp = iPoint(box.toWorld(gx / radius, gy / radius));
            const res = group.toFundDomain({ pnt: k ? k.transform(wp) : wp, maxIterations: maxIterations });
            // through k: apply k, then the fold
            const trans = k ? short(res.transform ? k.getCopy().concat(res.transform) : k.getCopy()) : res.transform;
            if (!trans) continue;
            if (res.inDomain && cloud.length < gridPoints.length) cloud.push(res.pnt);
            const tp = trans.transform(basePoint);
            if (!known(tp)) add(trans, null, tp);
        }
        const step = Math.max(1, Math.floor(cloud.length / CLOUD_SIZE));
        const sample = cloud.filter((p, i) => i % step === 0).slice(0, CLOUD_SIZE);
        const centre = iPoint([0, 0]);
        if (sample.length) {
            const c = [0, 0];
            sample.forEach(p => { c[0] += p.v[0]; c[1] += p.v[1]; });
            centre.v[0] = c[0] / sample.length;
            centre.v[1] = c[1] / sample.length;
        }

        // the tile fromFD(domain): does it meet the box, how large is it and
        // how far its centre is from the box centre (pattern units)
        function measure(fromFD) {
            let meets = false;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const s of sample) {
                const q = fromFD.transform(s);
                const p = box.toPattern(q.v[0], q.v[1]);
                if (Math.abs(p[0]) <= 1 && Math.abs(p[1]) <= 1) meets = true;
                x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
                y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
            }
            const q = fromFD.transform(centre);
            const p = box.toPattern(q.v[0], q.v[1]);
            return { meets, size: Math.hypot(x1 - x0, y1 - y0), d: Math.hypot(p[0], p[1]) };
        }
        for (const t of tiles) {
            t.fromFD = t.toFD.getInverse();
            t.d = measure(t.fromFD).d;
        }

        // 2. the walk: from the domain and the grid's tiles, nearest first,
        //    across their sides
        const gens = generatorTransforms(group);
        if (gens.length && sample.length) {
            // the domain itself, when the grid missed it and it meets the box
            const identity = new ITransform([], '');
            const tpId = identity.transform(basePoint);
            if (!known(tpId)) {
                const m = measure(identity);
                if (m.meets) {
                    add(identity, identity, tpId);
                    tiles[tiles.length - 1].d = m.d;
                }
            }
            const queue = tiles.slice();
            let added = 0;
            while (queue.length && added < maxCount) {
                let at = 0;
                for (let i = 1; i < queue.length; i++) if (queue[i].d < queue[at].d) at = i;
                const tile = queue.splice(at, 1)[0];
                for (const gen of gens) {
                    // the tile across side gen: apply gen, then the tile's map
                    const fromFD = new ITransform(gen.ref.slice(), gen.word);
                    short(fromFD.concat(tile.fromFD));
                    const toFD = fromFD.getInverse();
                    const tp = toFD.transform(basePoint);
                    if (known(tp)) continue;
                    seen.push(tp);
                    const m = measure(fromFD);
                    if (!m.meets || m.size < minSize) continue;
                    const t = { toFD, fromFD, d: m.d };
                    tiles.push(t);
                    queue.push(t);
                    if (++added >= maxCount) break;
                }
            }
        }

        // 3. nearest to the box centre first
        tiles.sort((a, b) => a.d - b.d);
        return tiles.map(t => t.toFD);
    },

    /**
     * The boundary of the fundamental domain F for a crown of copies (SymChaos,
     * docs/symchaos_crown_plan.md 5.1). A point x of F within a reach r of the boundary is
     * drawn again in the tiles round F where its copy g(x) lands within r of F: near one side
     * by the side's pairing, near a corner by the elements of the tiles meeting at the
     * corners. boundaryImages() says which copies a point needs.
     *
     * The corners are where two sides meet (or a side meets a bound of its stretch) on F. The
     * tiles at a corner w are found by folding points on a small circle round it: a fold e
     * carries w to a corner u of F, and a point near u needs e^-1, its copy landing near w.
     *
     * Returns null for a group whose sides are not lines and circles, or
     *   { sides:     [iSplane] F's sides (group.getFundDomain()),
     *     bounds:    [[iSplane]] per side the bounds of its stretch of a wall, [] for none,
     *     elements:  [{ refs, walk }] the copies' maps: refs the reflections in their order,
     *                walk the sides the fold of a point of the tile g(F) crosses (the class of
     *                a copy, the colour symmetry's walk). The first one per side: T_i, the
     *                reverse transform, whose copy of a point near side i lands across the
     *                side paired with i; then the corners' elements
     *     sideElement: [j] per side i the first side whose pairing is T_i's element (i itself
     *                but for the two halves of a side cut by the centre of a half-turn): a
     *                point near both makes the copy once
     *     sideScale: [M_i] the most T_i shrinks lengths near side i (1 for isometries): a point
     *                is near side i within r M_i
     *     corners:   [{ p: [x, y], angle, radius, list }] the corners of F with an angle (a cusp
     *                has none and is left out): radius, in reaches, within which a point is the
     *                corner's; list, the elements whose copies of a point near p land near
     *                some corner of F (the two sides' pairings among them)
     *     minAngle:  F's smallest angle
     *     problems:  [string] what the search could not place, [] when all is well }
     */
    boundaryCrown(group) {
        const dom = flatDomain(group);
        if (!dom) return null;
        const K = dom.sides.length;
        const problems = [];

        // 1. the corners
        const raw = [];
        const meet = (a, b) => {
            for (const p of flatMeet(a, b)) {
                if (Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.hypot(p[0], p[1]) < 1e6) raw.push(p);
            }
        };
        for (let i = 0; i < K; i++) {
            for (let j = i + 1; j < K; j++) meet(dom.sides[i], dom.sides[j]);
            for (const b of dom.bounds[i]) meet(dom.sides[i], b);
        }
        const points = [];
        for (const p of raw) {
            if (!flatInside(dom, p, 1e-9)) continue;
            const tol = 1e-8 * (1 + Math.hypot(p[0], p[1]));
            if (points.some(q => Math.hypot(q[0] - p[0], q[1] - p[1]) < tol)) continue;
            points.push(p);
        }
        // the circle round a corner that meets the tiles there, well within the shortest side
        let span = Infinity;
        for (let a = 0; a < points.length; a++) {
            for (let b = a + 1; b < points.length; b++) {
                span = Math.min(span, Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]));
            }
        }
        if (!Number.isFinite(span)) span = 1;
        const eps = Math.max(1e-6, 1e-4 * span);
        const nearCorner = q => {
            let at = -1, best = 1e-6 * (1 + Math.hypot(q[0], q[1]));
            points.forEach((p, k) => {
                const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
                if (d < best) { best = d; at = k; }
            });
            return at;
        };

        // 2. the elements, told apart by the images of two points; the sides' pairings first
        const elements = [];
        const keys = [];
        const keyOf = flat => KEY_POINTS.map(p => flatApply(flat, p));
        const sameKey = (a, b) => a.every((p, k) => Math.hypot(p[0] - b[k][0], p[1] - b[k][1]) < 1e-8 * (1 + Math.hypot(p[0], p[1])));
        const identity = KEY_POINTS.map(p => p.slice());
        function elementOf(refs, flat, walk) {
            const key = keyOf(flat);
            if (sameKey(key, identity)) return -1;
            const at = keys.findIndex(k => sameKey(k, key));
            if (at >= 0) {
                if (!elements[at].walk && walk) elements[at].walk = walk;
                return at;
            }
            elements.push({ refs, flat, walk });
            keys.push(key);
            return elements.length - 1;
        }
        for (let i = 0; i < K; i++) {
            elements.push({ refs: dom.pairRefs[i], flat: dom.pairs[i], walk: null });
            keys.push(keyOf(dom.pairs[i]));
        }
        // a side paired by an earlier side's element (the two halves of a side cut by the centre
        // of a half-turn: T_i = T_j, its own inverse): its copies are that side's, made once
        const sideElement = [];
        for (let i = 0; i < K; i++) {
            let j = 0;
            while (j < i && !sameKey(keys[j], keys[i])) j++;
            sideElement.push(j);
        }
        // the walk of a side's copy: a point just inside the side, carried across
        const sidePoints = [];
        for (let i = 0; i < K; i++) {
            const m = sidePoint(dom, i, points);
            sidePoints.push(m);
            if (!m) {
                problems.push(`side ${i}: no point of it on F`);
                continue;
            }
            const s = dom.sides[i];
            let nx, ny;
            if (s.plane) { nx = s.nx; ny = s.ny; } else {
                const len = Math.hypot(m[0] - s.cx, m[1] - s.cy) || 1;
                const sg = s.r > 0 ? 1 : -1;
                nx = sg * (m[0] - s.cx) / len; ny = sg * (m[1] - s.cy) / len;
            }
            const delta = Math.max(1e-6, 1e-3 * span);
            const f = flatFold(dom, flatApply(dom.pairs[i], [m[0] - delta * nx, m[1] - delta * ny]));
            if (f.inDomain && f.walk.length) elements[i].walk = f.walk;
            else problems.push(`side ${i}: its copy does not fold back`);
        }

        // 3. the tiles meeting at each corner, from the folds of a circle round it
        const corners = points.map(p => ({ p, angle: 0, radius: 1, list: [] }));
        corners.forEach(c => {
            let inside = 0;
            for (let k = 0; k < CORNER_SAMPLES; k++) {
                const a = 2 * Math.PI * (k + 0.5) / CORNER_SAMPLES;
                const p = [c.p[0] + eps * Math.cos(a), c.p[1] + eps * Math.sin(a)];
                if (flatInside(dom, p, 0)) { inside++; continue; }
                const f = flatFold(dom, p);
                if (!f.inDomain || !f.walk.length) continue;
                const eflat = [], erefs = [];
                for (const s of f.walk) { eflat.push(...dom.pairs[s]); erefs.push(...dom.pairRefs[s]); }
                const u = nearCorner(flatApply(eflat, c.p));
                if (u < 0) {
                    if (!problems.includes('a corner\'s tile does not end at a corner')) problems.push('a corner\'s tile does not end at a corner');
                    continue;
                }
                const e = elementOf(inverseRefs(erefs), inverseRefs(eflat), f.walk);
                if (e >= 0 && !corners[u].list.includes(e)) corners[u].list.push(e);
            }
            c.angle = 2 * Math.PI * inside / CORNER_SAMPLES;
        });
        const kept = corners.filter(c => c.angle >= MIN_CORNER_ANGLE);
        const minAngle = kept.length ? Math.min(...kept.map(c => c.angle)) : Math.PI;

        // 4. how far from the boundary a point needs its copies: the pairings' shrinking, and the
        //    corners' radius (two sides within r of a point, or a copy in a tile meeting F at a
        //    corner only, within r of F: the point is within r / sin(minAngle/2) of a corner)
        const sideScale = dom.sides.map((s, i) => shrinkAt(dom.pairs[i], edgePoints(dom, i, points, sidePoints[i])));
        const sinHalf = Math.sin(Math.min(minAngle, Math.PI) / 2);
        for (const c of kept) {
            let m = 1;
            dom.sides.forEach((s, i) => {
                if (Math.abs(flatDistance(s, c.p[0], c.p[1])) < 1e-8) m = Math.max(m, sideScale[i]);
            });
            for (const e of c.list) m = Math.max(m, shrinkAt(elements[e].flat, [c.p]));
            c.radius = Math.min(MAX_CORNER_RADIUS, m / Math.max(1e-6, sinHalf));
        }

        const crown = {
            sides:    dom.fd,
            bounds:   dom.boundRefs,
            elements: elements.map(e => ({ refs: e.refs, walk: e.walk || [] })),
            sideElement,
            sideScale,
            corners:  kept.map(c => ({ p: c.p, angle: c.angle, radius: c.radius, list: c.list })),
            minAngle,
            problems,
        };
        // the plane forms of the sides and the elements, for boundaryImages
        Object.defineProperty(crown, 'flat', { value: { dom, elements: elements.map(e => e.flat) } });
        return crown;
    },

    /**
     * The copies a point (x, y) of F needs from the crown boundaryCrown() made, for the
     * reach r (the group's units): [{ x, y, element }], the images within r of F (each
     * side's distance below r). None for a point farther than r M_i from every side, or
     * beyond r outside F. A point within a corner's radius tries the corner's list, any
     * other the pairings of the sides it is near. The GPU's crown draws one of them, picked
     * at random and weighted by their number; the CPU's draws them all.
     */
    boundaryImages(crown, x, y, r, out = []) {
        out.length = 0;
        const f = crown && crown.flat;
        if (!f || !(r > 0)) return out;
        const { dom, elements } = f;
        const K = dom.sides.length;
        const p = [x, y];
        let near = false;
        for (let k = 0; k < K; k++) {
            const d = flatDistance(dom.sides[k], x, y);
            const rk = r * crown.sideScale[k];
            if (d > rk && flatInBounds(dom, k, p)) return out;
            if (d > -rk) near = true;
        }
        if (!near) return out;
        let corner = null;
        let best = Infinity;
        for (const c of crown.corners) {
            const dc = Math.hypot(x - c.p[0], y - c.p[1]);
            if (dc < r * c.radius && dc < best) { best = dc; corner = c; }
        }
        const test = e => {
            const q = flatApply(elements[e], p);
            for (let k = 0; k < K; k++) if (flatDistance(dom.sides[k], q[0], q[1]) >= r) return;
            out.push({ x: q[0], y: q[1], element: e });
        };
        if (corner) {
            for (const e of corner.list) test(e);
        } else {
            // the pairings of the sides x is near, an element once (sideElement)
            const tried = [];
            for (let k = 0; k < K; k++) {
                const rk = r * crown.sideScale[k];
                if (flatDistance(dom.sides[k], x, y) > -rk && flatInBounds(dom, k, p, rk)) {
                    const e = crown.sideElement ? crown.sideElement[k] : k;
                    if (tried.includes(e)) continue;
                    tried.push(e);
                    test(e);
                }
            }
        }
        return out;
    },
};
