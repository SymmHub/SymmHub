//
//  attractor_explore_util.js
//
//  Fast CPU trajectory probe used by Randomize & Mutate so exploration avoids
//  divergent orbits (NaN / infinity) and collapsed fixed points / tiny cycles,
//  while strictly respecting user-locked parameter keys.
//

const WARMUP_STEPS = 40;
const SAMPLE_STEPS = 80;
const DIVERGE_R2   = 1e6;

/**
 * Evaluate the current attractor configuration via a fast CPU orbit probe.
 * Returns { bounded, chaotic, score }.
 */
export function probeAttractorOrbit(cpuIteratePoint) {
    const p0 = { x: 0.13, y: -0.17 };
    const p1 = { x: 0, y: 0 };

    for (let i = 0; i < WARMUP_STEPS; i++) {
        cpuIteratePoint(p0, p1);
        if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y)) {
            return { bounded: false, chaotic: false, score: -1 };
        }
        if (p1.x * p1.x + p1.y * p1.y > DIVERGE_R2) {
            return { bounded: false, chaotic: false, score: -1 };
        }
        p0.x = p1.x;
        p0.y = p1.y;
    }

    let minX = p0.x, maxX = p0.x;
    let minY = p0.y, maxY = p0.y;
    const cells = new Set();

    for (let i = 0; i < SAMPLE_STEPS; i++) {
        cpuIteratePoint(p0, p1);
        if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y)) {
            return { bounded: false, chaotic: false, score: -1 };
        }
        if (p1.x * p1.x + p1.y * p1.y > DIVERGE_R2) {
            return { bounded: false, chaotic: false, score: -1 };
        }
        if (p1.x < minX) minX = p1.x;
        if (p1.x > maxX) maxX = p1.x;
        if (p1.y < minY) minY = p1.y;
        if (p1.y > maxY) maxY = p1.y;

        cells.add(`${Math.round(p1.x * 50)},${Math.round(p1.y * 50)}`);
        p0.x = p1.x;
        p0.y = p1.y;
    }

    const span = Math.max(maxX - minX, maxY - minY);
    const distinct = cells.size;
    const chaotic = distinct >= 22 && span >= 0.12;
    const score = distinct + Math.min(span, 10) * 2;
    return { bounded: true, chaotic, score };
}

/**
 * Search for a non-trivial bounded parameter set by invoking `propose()` up to
 * `maxTries` times. Respects `lockedSet` (keys whose values must stay fixed).
 * Restores the best bounded candidate found (or the last proposal if all fail).
 */
export function searchChaoticParams({
    config,
    paramNames,
    lockedSet,
    propose,
    cpuIteratePoint,
    maxTries = 32,
}) {
    const locked = lockedSet instanceof Set ? lockedSet : new Set(lockedSet || []);
    const unlocked = paramNames.filter(k => !locked.has(k));
    if (unlocked.length === 0) return false;

    const saved = {};
    for (const k of paramNames) saved[k] = config[k];

    let bestSnapshot = null;
    let bestScore = -Infinity;

    for (let attempt = 0; attempt < maxTries; attempt++) {
        // Restore locked keys before each proposal
        for (const k of paramNames) {
            if (locked.has(k)) config[k] = saved[k];
        }
        propose(unlocked, saved);
        for (const k of paramNames) {
            if (locked.has(k)) config[k] = saved[k];
        }

        const res = probeAttractorOrbit(cpuIteratePoint);
        if (res.chaotic) {
            return true;
        }
        if (res.bounded && res.score > bestScore) {
            bestScore = res.score;
            bestSnapshot = {};
            for (const k of paramNames) bestSnapshot[k] = config[k];
        }
    }

    if (bestSnapshot) {
        for (const k of paramNames) config[k] = bestSnapshot[k];
        return true;
    }
    return true;
}

/**
 * Apply small bounded random perturbation around current unlocked parameters.
 */
export function mutateAttractorParams({
    config,
    paramNames,
    lockedSet,
    strength = 0.08,
    bounds = [-5, 5],
    cpuIteratePoint,
    maxTries = 20,
}) {
    const [minV, maxV] = bounds;
    return searchChaoticParams({
        config,
        paramNames,
        lockedSet,
        cpuIteratePoint,
        maxTries,
        propose: (unlocked, saved) => {
            for (const k of unlocked) {
                const delta = (2 * Math.random() - 1) * strength;
                const next = Math.max(minV, Math.min(maxV, saved[k] + delta));
                config[k] = Math.round(next * 10000) / 10000;
            }
        },
    });
}
