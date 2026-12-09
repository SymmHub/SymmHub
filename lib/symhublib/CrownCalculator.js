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
    }
};
