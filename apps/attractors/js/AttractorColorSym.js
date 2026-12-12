/*
  AttractorColorSym.js — colour symmetry of SymChaos: the class of the points
  (docs/symchaos_color_symmetry_plan.md)

  A subgroup H of index n of the group G drawn splits the tiles of G into n classes: two
  tiles are of one class when an element of H takes one to the other; F, the fundamental
  domain, is of class 0. The fold of a point into F by G reads the class of the tile the
  point came from, from the class table of SubgroupDomain.js, as the overlay's subgroup
  symmetry does. The rule (symmetry.colorRule) says what the class does:

    'off'              the plain fold, as without colour
    'last fold'        the class of the tile of H's tiling the image f(x), x in F, landed
                       in: the dynamics is the plain fold's, point for point
    'subgroup domain'  the map folded into the domain of H, D = T_0 F u ... u T_{n-1} F:
                       before the map a point x of class c moves to T_c(x), and the fold of
                       f(T_c x) reads the class again. SymChaos with the group H, folded by
                       words of G only

  Colour on folds, whatever the fold switch says (the switch is set with the rule).

  The subgroup (symmetry.cosets) is the sublib string of the coset permutations, one per
  generator of G ('acb bca cab'), as an overlay item keeps its subgroup. The domain of H is
  built from the simulation's group (the renderer's group in the box's coordinates, the one
  the points are folded by) when the iterator restarts, and packed for the shaders
  (shaders/symmetrization_class.glsl.mjs). Typed permutations which are not the coset
  action of a subgroup (a relator of G moves a coset: cosetTableProblems) are refused, as
  the class would depend on the path of the fold and the GPU and the CPU would part.

  Phase A of the plan: the class is in the points (the fourth number, and an array of the
  CPU iterator). Phase B: the histogram holds a cell of the pattern box for every class
  (layerGrid), the accumulators put a hit into the cell of its class, the plain picture is
  the sum of the cells. With colour off the histogram is one cell, as it always was.
*/
import {
    DataPacking,
    buildSubgroupDomain,
    subgroupDomainTable,
    packSubgroupDomainToSampler,
    cosetTableProblems,
} from './modules.js';

const MYNAME = 'AttractorColorSym';

export const COLOR_RULE_OFF             = 'off';
export const COLOR_RULE_LAST_FOLD       = 'last fold';
export const COLOR_RULE_SUBGROUP_DOMAIN = 'subgroup domain';
export const COLOR_RULES = [COLOR_RULE_OFF, COLOR_RULE_LAST_FOLD, COLOR_RULE_SUBGROUP_DOMAIN];

/** the most classes the layers hold (the picture's fold carries permutations of 24) */
export const MAX_LAYERS = 24;
/** texels between two cells: a point of size 20, anti-aliased, reaches 11 texels out of its cell */
export const LAYER_GUTTER = 24;
/** bytes of the histogram's pair of textures when it has more than one cell (decision D3) */
export const LAYER_MEMORY_LIMIT = 256e6;
// RGBA32F, the read and the write copy
const PAIR_BYTES_PER_TEXEL = 32;
// no cell narrower than this
const MIN_CELL = 16;

/**
 * The histogram as cells of one texture, a cell for each class (plan 5.3).
 *
 *   layerGrid({ n, width, memoryLimit, maxTextureSize, gutter })
 *     -> { n, cols, rows, cell, gutter, pitch, texWidth, texHeight, bytes, narrowed }
 *
 * n = 1 is the plain histogram: one cell of the buffer's width, the texture as it always was
 * (no limit applied). With n > 1 the cells make a grid of cols = ceil(sqrt n) by
 * rows = ceil(n / cols); class c is in the cell (c mod cols, c div cols), `pitch` texels from
 * its neighbours (`gutter` texels between them, which points spill into and nothing reads).
 * A cell is the pattern box, `cell` texels a side: the buffer's width, or the largest width
 * under the memory limit and the GL's texture size (narrowed). Throws when not even a cell of
 * 16 texels fits.
 */
export function layerGrid(opt = {}) {
    const n = Math.max(1, Math.floor(Number(opt.n) || 1));
    const width = Math.max(1, Math.floor(Number(opt.width) || 1000));
    if (n === 1) {
        return { n, cols: 1, rows: 1, cell: width, gutter: 0, pitch: width,
                 texWidth: width, texHeight: width, bytes: PAIR_BYTES_PER_TEXEL * width * width, narrowed: false };
    }
    const memoryLimit = Number.isFinite(opt.memoryLimit) ? opt.memoryLimit : LAYER_MEMORY_LIMIT;
    const maxTex = Number.isFinite(opt.maxTextureSize) ? Math.floor(opt.maxTextureSize) : 16384;
    const gutter = Number.isFinite(opt.gutter) ? Math.max(0, Math.floor(opt.gutter)) : LAYER_GUTTER;
    const cols = Math.ceil(Math.sqrt(n));
    const rows = Math.ceil(n / cols);
    const texW = c => cols * c + (cols - 1) * gutter;
    const texH = c => rows * c + (rows - 1) * gutter;
    const fits = c => texW(c) <= maxTex && texH(c) <= maxTex && PAIR_BYTES_PER_TEXEL * texW(c) * texH(c) <= memoryLimit;
    let cell = width;
    if (!fits(cell)) {
        // the root of 32 (cols c + gc) (rows c + gr) = limit, then the steps to the largest that fits
        const gc = (cols - 1) * gutter, gr = (rows - 1) * gutter;
        const a = cols * rows, b = cols * gr + rows * gc, k = gc * gr - memoryLimit / PAIR_BYTES_PER_TEXEL;
        let c = Math.floor((-b + Math.sqrt(b * b - 4 * a * k)) / (2 * a));
        c = Math.min(width, c, Math.floor((maxTex - gc) / cols), Math.floor((maxTex - gr) / rows));
        while (c >= MIN_CELL && !fits(c)) c--;
        while (c + 1 <= width && fits(c + 1)) c++;
        if (c < MIN_CELL) throw new Error(`no room for ${n} cells`);
        cell = c;
    }
    return { n, cols, rows, cell, gutter, pitch: cell + gutter,
             texWidth: texW(cell), texHeight: texH(cell),
             bytes: PAIR_BYTES_PER_TEXEL * texW(cell) * texH(cell), narrowed: cell < width };
}

/** the texel of the lower left corner of the cell of class c: [x, y] */
export function layerCellOrigin(grid, c) {
    return [(c % grid.cols) * grid.pitch, Math.floor(c / grid.cols) * grid.pitch];
}

/** the uniforms of the grid, for the accumulators and the histogram's renderer */
export function layerUniforms(grid) {
    return {
        uLayerCount: grid.n,
        uLayerCols:  grid.cols,
        uLayerCell:  [grid.cell, grid.cell],
        uLayerPitch: [grid.pitch, grid.pitch],
    };
}

/** what the grid takes: '2 x 2 cells of 1000, 131 MB' */
export function layerGridText(grid) {
    return `${grid.cols} x ${grid.rows} cells of ${grid.cell}${grid.narrowed ? ' (memory)' : ''}, ${Math.round(grid.bytes / 1e6)} MB`;
}

/** the coset string with single spaces, '' for none */
export function normalizeCosets(str) {
    return String(str || '').trim().split(/[\s,]+/).filter(Boolean).join(' ');
}

/** the rule of a symmetry config, 'off' for anything else */
export function colorRuleOf(cfg) {
    const rule = cfg && cfg.colorRule;
    return COLOR_RULES.includes(rule) ? rule : COLOR_RULE_OFF;
}

/**
 * The colour state of the simulation.
 *
 *   init(gl)             the sampler of the subgroup's domain (no GL: CPU only)
 *   update(cfg, group, opt)
 *                        the state the iterators use, null for the plain fold:
 *                          { rule, moveToCell, n, m, next, cells, sampler, grid }
 *                        next[c][s]: the class across side s of a tile of class c;
 *                        cells[c]: T_c as an ITransform (F -> the c-th tile of H's domain);
 *                        grid: layerGrid() of the histogram for opt = { width (the buffer's),
 *                        maxTextureSize, memoryLimit, maxLayers (default MAX_LAYERS) }
 *   status()             a line saying what is on, or why it is not
 */
export function createAttractorColorSym() {

    let mGL      = null;
    let mSampler = null;     // the packed domain of H (uSubData)
    let mGroup   = null;     // the group the domain was built from
    let mCosets  = null;     // and the cosets
    let mDomain  = null;     // SubgroupDomain.buildSubgroupDomain()
    let mNext    = null;     // its class table
    let mCells   = null;     // its cell transforms
    let mError   = '';
    let mPacked  = false;
    let mStatus  = COLOR_RULE_OFF;

    function init(gl) {
        mGL = gl || null;
        mSampler = mGL ? DataPacking.createGroupDataSampler(mGL) : null;
        mPacked = false;
    }

    function rebuild(group, cosets) {
        mGroup  = group;
        mCosets = cosets;
        mDomain = null;
        mNext   = null;
        mCells  = null;
        mError  = '';
        mPacked = false;
        try {
            const problems = cosetTableProblems({ group, cosets });
            if (problems.length) throw new Error(problems[0]);
            mDomain = buildSubgroupDomain({ group, cosets });
            mNext   = subgroupDomainTable(mDomain).next;
            mCells  = mDomain.cells.map(c => c.itrans);
        } catch (e) {
            mDomain = null;
            mError  = (e && e.message) ? e.message : String(e);
            console.warn(`${MYNAME}: no subgroup for the cosets '${cosets}': ${mError}`);
        }
    }

    function update(cfg, group, opt = {}) {
        const rule = colorRuleOf(cfg);
        if (rule === COLOR_RULE_OFF) {
            mStatus = COLOR_RULE_OFF;
            return null;
        }
        if (!group) {
            mStatus = 'no group';
            return null;
        }
        const cosets = normalizeCosets(cfg.cosets);
        if (!cosets) {
            mStatus = 'no subgroup: the cosets are empty';
            return null;
        }
        if (group !== mGroup || cosets !== mCosets) rebuild(group, cosets);
        if (!mDomain) {
            mStatus = `no subgroup: ${mError}`;
            return null;
        }
        if (mGL && mSampler && !mPacked) {
            packSubgroupDomainToSampler(mGL, mSampler, mDomain);
            mPacked = true;
        }
        const n = mDomain.n;
        const maxLayers = Number.isFinite(opt.maxLayers) ? opt.maxLayers : MAX_LAYERS;
        if (n > maxLayers) {
            mStatus = `no layers: index ${n}, at most ${maxLayers}`;
            return null;
        }
        let grid;
        try {
            grid = layerGrid({ n, width: opt.width, maxTextureSize: opt.maxTextureSize, memoryLimit: opt.memoryLimit });
        } catch (e) {
            mStatus = `no layers: ${(e && e.message) ? e.message : e}`;
            return null;
        }
        mStatus = `index ${n}` + (mDomain.isConvex ? '' : ', its domain not convex') + `, ${layerGridText(grid)}`;
        return {
            rule,
            moveToCell: rule === COLOR_RULE_SUBGROUP_DOMAIN,
            n,
            m:       mNext[0].length,
            next:    mNext,
            cells:   mCells,
            sampler: mSampler,
            grid,
        };
    }

    return {
        init,
        update,
        status:    () => mStatus,
        getDomain: () => mDomain,
    };
}
