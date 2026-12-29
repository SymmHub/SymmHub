/*
  AttractorCrown.js — SymChaos's crown of copies (docs/symchaos_crown_plan.md)

  The points of F near its boundary are drawn again in the tiles round F, so that the texels
  along F's sides and the collar outside them hold the hits of the neighbouring tiles too:
  without them the texels a side cuts hold only their part inside F, and the Image layer's
  filter, mixing them with their neighbours, draws a thin line of low density along every
  edge of the tiling. The geometry (the sides, their pairings, the corners and the elements
  of the tiles meeting there) is the group's, CrownCalculator.boundaryCrown; this module
  packs it for the GPU's crown pass (shaders/accumulator_crown.glsl.mjs, one draw of the
  points, one copy at most a point) and gives the CPU iterator its copies.

  The reach: a copy is needed when it lands within r of F,

      r = √2 (a/2 + f + 1/2) texels,

  a the square a point is drawn in (its size, ceil(size) + 1 with AA), f how far the Image
  layer's filter reads beyond a texel (box 1/2, linear 1, biquadratic 3/2), 1/2 a texel's
  rounding, √2 for a texel's diagonal; in the group's units through the width of the
  histogram's cell (2 / width a texel: the pattern box is [-1, 1]^2).

  Colour (the plan's 5.4): the copy g(x) of a hit in the cell w goes to the cell
  (w div n) n + Π_g^-1[w mod n], Π_g the walk of the classes along the fold of the tile g(F)
  (σ_s[c] = next[c][s] for each side s it crosses): the colour picture (DensityLayers.js)
  reads, at the texel of the copy, the cell of the class the pixel's own tile gives it.
*/

import {
    CrownCalculator,
    DataPacking,
} from './modules.js';

const MYNAME = 'AttractorCrown';

/** the most sides the GPU's crown takes (its uniform arrays) */
export const CROWN_MAX_SIDES = 24;

/**
 * the points a vertex of the GPU's crown reads: a vertex costs the pipeline more than its
 * reads, and the copies of its points are one pick (two of them near the boundary are rare)
 */
export const CROWN_GROUP = 4;

/** how far an Image layer's filter reads beyond a texel, by its interpolation (texels) */
export const CROWN_FILTER_REACH = Object.freeze({ box: 0.5, linear: 1, biquadratic: 1.5 });
/** the filter's reach when no layer says which filter it takes */
export const CROWN_DEFAULT_FILTER_REACH = 1.5;

/**
 * how far the filters of the layers that show the pattern folded read beyond a texel: the
 * largest among the enabled layers with symmetry on that read the image (VisualizationImage:
 * they say their interpolation), CROWN_DEFAULT_FILTER_REACH when there is none
 */
export function crownFilterReach(visLayers) {
    let reach = -1;
    for (const layer of (Array.isArray(visLayers) ? visLayers : [])) {
        if (!layer || !layer.enabled || layer.useSymmetry === false) continue;
        const name = layer.interpolation;
        if (typeof name !== 'string') continue;
        const f = Object.prototype.hasOwnProperty.call(CROWN_FILTER_REACH, name)
            ? CROWN_FILTER_REACH[name] : CROWN_DEFAULT_FILTER_REACH;
        reach = Math.max(reach, f);
    }
    return reach >= 0 ? reach : CROWN_DEFAULT_FILTER_REACH;
}

/** the reach in texels for the points' size, AA and the filter's reach */
export function crownReachTexels({ pointSize = 1, pointsAA = false, filterReach = CROWN_DEFAULT_FILTER_REACH } = {}) {
    const size = Math.max(0, Number(pointSize) || 0);
    const drawn = pointsAA ? Math.ceil(size) + 1 : size;
    return Math.SQRT2 * (drawn / 2 + Math.max(0, filterReach) + 0.5);
}

/**
 * the reach of the crown in the group's units for the iterators' parameters: the points' size
 * and AA (coloring), the filter's reach (crownFilter, a function or a number), and the width
 * of the histogram's cell (layers, else the histogram's); 0 without them
 */
export function crownReach(iterParams) {
    const { coloring, layers, histogram } = iterParams || {};
    const cell = (layers && layers.cell > 0) ? layers.cell : (histogram ? histogram.width : 0);
    if (!(cell > 0) || !coloring) return 0;
    const f = (typeof iterParams.crownFilter === 'function') ? iterParams.crownFilter() : iterParams.crownFilter;
    const texels = crownReachTexels({ pointSize: coloring.pointSize, pointsAA: coloring.pointsAA,
                                      filterReach: Number.isFinite(f) ? f : CROWN_DEFAULT_FILTER_REACH });
    return texels * 2 / cell;
}

/**
 * Π_g^-1 for every element of the crown: inv[e][q] the class c whose walk along the fold of
 * the tile g_e(F) ends in q (the columns of the class table composed along the element's walk)
 */
export function crownInversePerms(crown, next) {
    const n = next.length;
    return crown.elements.map(e => {
        const inv = new Array(n).fill(-1);
        for (let c = 0; c < n; c++) {
            let k = c;
            for (const s of e.walk) k = next[k][s];
            inv[k] = c;
        }
        return inv;
    });
}

/**
 * The texture of the crown for the GPU (vec4 units, read by texelFetch):
 *   elements' table: a unit an element, (offset of its reflections, offset of its Π^-1, count)
 *   reflections:     2 units each (the splane's 4 numbers; its type)
 *   Π^-1:            ceil(n/4) units, 4 classes a unit (with colour)
 *   corners:         2 units each: (x, y, radius in reaches); (offset of the list, its length)
 *   lists:           a unit an element index
 *   bounds' table:   a unit a side, (offset of its bounds, count), 0 for a side without
 *   bounds:          2 units each
 * Unit 0 is unused. layout: [elements' table, corners, corner count, bounds' table].
 */
export function packCrown(crown, inversePerms = null) {
    const K = crown.sides.length;
    const E = crown.elements.length;
    const C = crown.corners.length;
    const n = inversePerms ? inversePerms[0].length : 0;
    const permUnits = Math.ceil(n / 4);
    let size = 1;
    const elementsTable = size; size += E;
    const refsAt = crown.elements.map(e => { const at = size; size += 2 * e.refs.length; return at; });
    const permsAt = crown.elements.map(() => { const at = size; size += permUnits; return at; });
    const cornersTable = size; size += 2 * C;
    const listsAt = crown.corners.map(c => { const at = size; size += c.list.length; return at; });
    const boundsTable = size; size += K;
    const boundsAt = crown.bounds.map(b => { if (!b.length) return 0; const at = size; size += 2 * b.length; return at; });

    const data = new Float32Array(4 * size);
    const unit = (u, x, y = 0, z = 0, w = 0) => { data[4 * u] = x; data[4 * u + 1] = y; data[4 * u + 2] = z; data[4 * u + 3] = w; };
    const splane = (u, s) => { unit(u, s.v[0], s.v[1], s.v[2], s.v[3]); unit(u + 1, s.type); };
    crown.elements.forEach((e, k) => {
        unit(elementsTable + k, refsAt[k], permsAt[k], e.refs.length);
        e.refs.forEach((s, r) => splane(refsAt[k] + 2 * r, s));
        if (inversePerms) {
            inversePerms[k].forEach((c, q) => { data[4 * (permsAt[k] + (q >> 2)) + (q & 3)] = c; });
        }
    });
    crown.corners.forEach((c, k) => {
        unit(cornersTable + 2 * k, c.p[0], c.p[1], c.radius);
        unit(cornersTable + 2 * k + 1, listsAt[k], c.list.length);
        c.list.forEach((e, j) => unit(listsAt[k] + j, e));
    });
    crown.bounds.forEach((b, k) => {
        unit(boundsTable + k, boundsAt[k], b.length);
        b.forEach((s, j) => splane(boundsAt[k] + 2 * j, s));
    });
    return { data, units: size, layout: [elementsTable, cornersTable, C, boundsTable] };
}

/** the numbers of a group's sides, their pairings and bounds: a crown is the same for the same key */
function groupKey(group) {
    if (!group) return null;
    const out = [];
    const splane = s => { if (s && s.v) out.push(s.type, s.v[0], s.v[1], s.v[2], s.v[3]); else out.push('-'); };
    const fd = (typeof group.getFundDomain === 'function') ? group.getFundDomain() : null;
    (fd || []).forEach(splane);
    out.push('|');
    const rev = (typeof group.getReverseTransforms === 'function') ? group.getReverseTransforms() : null;
    (rev || []).forEach(t => { (Array.isArray(t) ? t : (t && t.ref) || []).forEach(splane); out.push(';'); });
    out.push('|');
    const walls = (typeof group.getFundDomainWalls === 'function') ? group.getFundDomainWalls() : null;
    (walls || []).forEach(w => { (w || []).forEach(splane); out.push(';'); });
    return out.join(',');
}

/**
 * The crown of the simulation.
 *
 *   init(gl)                 the texture of the crown (no GL: the CPU's copies only)
 *   update(group, colorSym)  the crown of the group the points fold by, with the class table
 *                            of the colour symmetry (null: none); false when there is none
 *                            (a group whose sides are not lines and circles, or too many)
 *   uniforms(reach)          the crown pass's uniforms for the reach (the group's units)
 *   images(x, y, r, out)     the copies a point of F needs (CrownCalculator.boundaryImages)
 *   copyCell(e, w)           the cell of element e's copy of a hit in the cell w
 *   status()                 '' when the crown is ready, else why not
 */
export function createAttractorCrown() {

    let mGL = null;
    let mTexture = null;
    let mMaxUnits = 4096;
    let mGroup = null;       // the key of the group the crown is of (groupKey)
    let mCrown = null;       // CrownCalculator.boundaryCrown(mGroup)
    let mNext = null;        // the class table the copies' cells are of
    let mInverse = null;     // crownInversePerms(mCrown, mNext)
    let mN = 1;
    let mPacked = null;      // packCrown(): the texture's units and layout
    let mUploaded = false;
    let mStatus = 'no group';
    const mSide = new Float32Array(4 * CROWN_MAX_SIDES);
    const mSideInfo = new Float32Array(4 * CROWN_MAX_SIDES);

    function init(gl) {
        mGL = gl || null;
        mTexture = mGL ? DataPacking.createDataTexture(mGL) : null;
        mMaxUnits = mGL ? mGL.getParameter(mGL.MAX_TEXTURE_SIZE) : 4096;
        mUploaded = false;
    }

    function update(group, colorSym = null) {
        const key = groupKey(group);
        if (key !== mGroup) {
            mGroup = key;
            mCrown = null;
            mPacked = null;
            mInverse = null;
            mNext = null;
            if (group) {
                try {
                    mCrown = CrownCalculator.boundaryCrown(group);
                } catch (e) {
                    console.warn(`${MYNAME}: no crown: ${e && e.message ? e.message : e}`);
                    mCrown = null;
                }
                if (mCrown && mCrown.problems.length) console.warn(`${MYNAME}: ${mCrown.problems.join('; ')}`);
            }
        }
        if (!mCrown) {
            mStatus = group ? 'its sides are not lines and circles' : 'no group';
            return false;
        }
        if (mCrown.sides.length > CROWN_MAX_SIDES) {
            mStatus = `${mCrown.sides.length} sides, at most ${CROWN_MAX_SIDES}`;
            return false;
        }
        const next = (colorSym && colorSym.next) ? colorSym.next : null;
        if (next !== mNext || !mPacked) {
            mNext = next;
            mN = next ? next.length : 1;
            mInverse = next ? crownInversePerms(mCrown, next) : null;
            mPacked = packCrown(mCrown, mInverse);
            mUploaded = false;
        }
        if (mGL && mPacked.units > mMaxUnits) {
            mStatus = `${mPacked.units} units of data, at most ${mMaxUnits}`;
            return false;
        }
        if (mGL && mTexture && !mUploaded) {
            const gl = mGL;
            gl.bindTexture(gl.TEXTURE_2D, mTexture);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, mPacked.units, 1, 0, gl.RGBA, gl.FLOAT, mPacked.data);
            gl.bindTexture(gl.TEXTURE_2D, null);
            mUploaded = true;
        }
        mStatus = '';
        return true;
    }

    function uniforms(reach) {
        const K = mCrown.sides.length;
        mSide.fill(0);
        mSideInfo.fill(0);
        mCrown.sides.forEach((s, k) => {
            mSide.set([s.v[0], s.v[1], s.v[2], s.v[3]], 4 * k);
            mSideInfo.set([s.type, reach * mCrown.sideScale[k], mCrown.bounds[k].length ? 1 : 0, mCrown.sideElement[k]], 4 * k);
        });
        return {
            uCrownSides:    K,
            uCrownSide:     mSide,
            uCrownSideInfo: mSideInfo,
            uCrownReach:    reach,
            uCrownLayout:   mPacked.layout,
            uCrownClasses:  mN,
            uCrownData:     mTexture,
        };
    }

    function copyCell(e, w) {
        if (!mInverse) return 0;
        const n = mN;
        const row = Math.floor(w / n);
        const q = w - row * n;
        const c = mInverse[e][q];
        return row * n + (c >= 0 ? c : q);
    }

    function dispose(glOverride = null) {
        const gl = glOverride || mGL;
        if (gl && mTexture && gl.deleteTexture) {
            try { gl.deleteTexture(mTexture); } catch (_) { /* ignore */ }
        }
        mTexture = null;
        mGL = null;
        mUploaded = false;
    }

    return {
        init,
        dispose,
        update,
        uniforms,
        images:   (x, y, r, out) => CrownCalculator.boundaryImages(mCrown, x, y, r, out),
        copyCell,
        status:   () => mStatus,
        getCrown: () => mCrown,
    };
}
