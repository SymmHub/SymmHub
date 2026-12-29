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

  Phase D: the subgroup is chosen from the table of subgroups of the group drawn by the
  overlay items' chooser (SubgroupChooser.js, listed to symmetry.maxIndex); the colours of
  the classes are coloring.classColors, one '#rrggbb' or '' (the default hue) per class.
  A document without the colour keys is colour off (withColorDefaults).

  The inks (docs/symchaos_inks_plan.md): coloring.classInks, 'off' (the tone tints the
  lightness of the density with the colours), 'mix', 'print' or 'light' (each class paints
  with its colour as an ink on the paper, DensityLayers.js), and coloring.paperColor, the
  paper, '#rrggbbaa' (transparent white by default: the tone's composition). A document
  without them has the inks off.

  Placement and orbits (plan section 17), SymPix's two parameters of the colouring by a
  subgroup. symmetry.permIndex, the placement s: the class of F is s, the subgroup the
  conjugate H_s, the stabiliser of the coset s. The simulation runs with the cosets
  relabelled so that s is 0 (placedCosets: the points 0 and s exchanged, τ), the domain is
  the conjugate's own, and the picture starts its fold with τ, so that colour c is still
  the class c of the cosets as typed. symmetry.useOrbit: the colouring by the orbits of
  H_s instead of its cosets. Every hit is then classified from every class (row r of an
  n x n grid of cells: the walk from τ(r)), and colour c reads, at a pixel of class d, the
  cell (c, d). Both colourings have the lightness of the plain picture; where the image of
  F stays in F they are SymPix's (colour s·w^-1 by cosets, s·w by orbits, on the tile w).

  The last k folds (plan section 18), symmetry.lastFolds, the rule 'last fold' by cosets: a
  hit takes the class of the walk of its last k folds instead of its last one. Each point
  keeps k counters, classes the folds walk: at step t the counter t mod k starts from F
  (class 0), every counter walks the step's fold, and the hit takes the counter (t+1) mod k,
  which has walked the folds of the steps t-k+1 to t (since the restart, the first k-1
  steps). k = 1 is the last fold. The picture is as perfect for any k (its fold of the
  pixels); the larger k, the greyer. By orbits keeps one fold (it would need n x k counters).
*/
import {
    DataPacking,
    buildSubgroupDomain,
    subgroupDomainTable,
    packSubgroupDomainToSampler,
    cosetTableProblems,
    defaultLayerColors,
    DENSITY_COLORING_PALETTE,
    DENSITY_INKS,
    DENSITY_INKS_OFF,
} from './modules.js';

const MYNAME = 'AttractorColorSym';

export const COLOR_RULE_OFF             = 'off';
export const COLOR_RULE_LAST_FOLD       = 'last fold';
export const COLOR_RULE_SUBGROUP_DOMAIN = 'subgroup domain';
export const COLOR_RULES = [COLOR_RULE_OFF, COLOR_RULE_LAST_FOLD, COLOR_RULE_SUBGROUP_DOMAIN];

/** the most classes the layers hold (the picture's fold carries permutations of 24) */
export const MAX_LAYERS = 24;
/** how far the chooser lists the subgroups at first (decision D3) */
export const COLOR_MAX_INDEX = 12;
/** the most folds the rule 'last fold' looks back (symmetry.lastFolds: a counter of 5 bits
 *  each, 24 fit the GPU's uvec4 of a point; past 10 the colours are nearly grey) */
export const COLOR_MAX_LAST_FOLDS = 16;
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
 *   layerGrid({ n, sum, width, memoryLimit, maxTextureSize, gutter })
 *     -> { n, sum, cols, rows, cell, gutter, pitch, texWidth, texHeight, bytes, narrowed }
 *
 * n = 1 is the plain histogram: one cell of the buffer's width, the texture as it always was
 * (no limit applied). With n > 1 the cells make a grid of cols = ceil(sqrt n) by
 * rows = ceil(n / cols); class c is in the cell (c mod cols, c div cols), `pitch` texels from
 * its neighbours (`gutter` texels between them, which points spill into and nothing reads).
 * A cell is the pattern box, `cell` texels a side: the buffer's width, or the largest width
 * under the memory limit and the GL's texture size (narrowed). Throws when not even a cell of
 * 16 texels fits. `sum`: the first cells, whose sum is the plain histogram (default all; the
 * orbits' n x n cells hold every hit n times, once a row: their first row).
 */
export function layerGrid(opt = {}) {
    const n = Math.max(1, Math.floor(Number(opt.n) || 1));
    const width = Math.max(1, Math.floor(Number(opt.width) || 1000));
    if (n === 1) {
        return { n, sum: 1, cols: 1, rows: 1, cell: width, gutter: 0, pitch: width,
                 texWidth: width, texHeight: width, bytes: PAIR_BYTES_PER_TEXEL * width * width, narrowed: false };
    }
    // the cells whose sum is the plain histogram, the first ones (orbits: the first row)
    const sum = Math.min(n, Math.max(1, Math.floor(Number(opt.sum) || n)));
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
    return { n, sum, cols, rows, cell, gutter, pitch: cell + gutter,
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
        uLayerSum:   grid.sum || grid.n,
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

/** the colour keys of the symmetry and of the coloring, as a document without them has them */
export const COLOR_SYMMETRY_DEFAULTS = Object.freeze({ colorRule: COLOR_RULE_OFF, maxIndex: COLOR_MAX_INDEX, cosets: '',
                                                      permIndex: 0, useOrbit: false, lastFolds: 1 });

/** the folds the rule 'last fold' looks back, of a symmetry config: 1 to COLOR_MAX_LAST_FOLDS */
export function lastFoldsOf(cfg) {
    const k = Math.floor(Number(cfg && cfg.lastFolds) || 1);
    return Math.min(COLOR_MAX_LAST_FOLDS, Math.max(1, k));
}

// ── the placement (plan 17) ─────────────────────────────────────────────────────

// the permutations of a coset string, one word a generator, 'a' = 0 (as
// SubgroupDomain.parseCosetPerms reads them), and back
const parseCosetWords  = str => str.split(' ').map(w => Array.from(w, ch => ch.charCodeAt(0) - 97));
const formatCosetWords = perms => perms.map(p => String.fromCharCode(...p.map(k => 97 + k))).join(' ');

/** the index of the subgroup of a coset string (the length of its words), 0 for none */
export function cosetsIndex(cosets) {
    const str = normalizeCosets(cosets);
    return str ? str.split(' ')[0].length : 0;
}

/** the placement of a symmetry config for a subgroup of index n: permIndex modulo n */
export function placementOf(cfg, n) {
    const k = Math.floor(Number(cfg && cfg.permIndex) || 0);
    return n > 0 ? ((k % n) + n) % n : 0;
}

/** τ, the exchange of the classes 0 and s: [τ(0), ..., τ(n-1)] (the identity for s = 0) */
export function placementSwap(n, s) {
    const t = Array.from({ length: Math.max(0, n | 0) }, (_, c) => c);
    if (s > 0 && s < t.length) { t[0] = s; t[s] = 0; }
    return t;
}

/**
 * The cosets of the conjugate subgroup at the placement s: the coset string with its points 0
 * and s exchanged, p' = τ p τ for each permutation p. The subgroup of the result, the
 * stabiliser of its point 0, is the stabiliser of the point s of the cosets given,
 * H_s = T_s^-1 H T_s; the class k of the result is the class τ(k) of the cosets given, the
 * walk from s. A normal subgroup comes back as itself, with the classes 0 and s exchanged.
 * The cosets as they are for s = 0, and when they are not n letters a word.
 */
export function placedCosets(cosets, s) {
    const str = normalizeCosets(cosets);
    const n = cosetsIndex(str);
    if (!str || !(s > 0) || s >= n) return str;
    const perms = parseCosetWords(str);
    if (perms.some(p => p.length !== n || p.some(k => !(k >= 0 && k < n)))) return str;
    const t = placementSwap(n, s);
    return formatCosetWords(perms.map(p => p.map((_, c) => t[p[t[c]]])));
}
/** the paper under the inks when a document has none: transparent white */
export const PAPER_COLOR_DEFAULT = '#ffffff00';

/**
 * Default SymChaos ColorTiles parameters: the built-in 'spectrum' cosine palette
 * (matches defaultLayerColors(n) bit-for-bit when neutral), with optional hand-edited slots.
 */
export function defaultClassPaletteParams(edited = {}) {
    const cleanEdited = {};
    for (const [k, v] of Object.entries(edited || {})) {
        if (/^\d+$/.test(k) && +k >= 0 && +k < MAX_LAYERS && typeof v === 'string' && HEX_COLOR.test(v.trim())) {
            cleanEdited[k] = v.trim().toLowerCase();
        }
    }
    const hasEdited = Object.keys(cleanEdited).length > 0;
    return {
        className: 'ColorTiles',
        params: {
            palette: hasEdited ? 'custom' : 'spectrum',
            a:       { R: 0.5, G: 0.5, B: 0.5 },
            b:       { R: 0.5, G: 0.5, B: 0.5 },
            c:       { R: 1.0, G: 1.0, B: 1.0 },
            d:       { R: 0.0, G: 2 / 3, B: 1 / 3 },
            adjust:  { hueShift: 0, satMult: 1, lightOffset: 0, contrastMult: 1 },
            edited:  cleanEdited,
            alphas:  {},
        },
    };
}

/** Convert legacy `coloring.classColors` array (`['#ff0000', '', '#00ff00']`) to ColorTiles params. */
export function classColorsToPaletteParams(classColors) {
    const list = normalizeClassColors(classColors);
    const edited = {};
    list.forEach((hex, i) => { if (hex) edited[i] = hex; });
    return defaultClassPaletteParams(edited);
}

/** Extract legacy `classColors` array from ColorTiles `edited` map (`{ "1": "#ff0000" }`). */
export function paletteEditedToClassColors(edited) {
    const list = [];
    for (const [k, v] of Object.entries(edited || {})) {
        const i = parseInt(k, 10);
        if (Number.isInteger(i) && i >= 0 && i < MAX_LAYERS && typeof v === 'string' && HEX_COLOR.test(v.trim())) {
            while (list.length <= i) list.push('');
            list[i] = v.trim().toLowerCase();
        }
    }
    return normalizeClassColors(list);
}

/**
 * Per-colour visibility mask: '0' hides colour c, anything else shows it.
 * Trailing visible characters are stripped so '' means all colours shown.
 */
export function normalizeClassMask(value) {
    const s = (typeof value === 'string') ? value.trim().slice(0, MAX_LAYERS) : '';
    return s.includes('0') ? s.replace(/[^0]+$/, '') : '';
}

export const COLOR_COLORING_DEFAULTS = Object.freeze({
    classColoring: DENSITY_COLORING_PALETTE,
    classMask:     '',
    classInks:     DENSITY_INKS_OFF,
    paperColor:    PAPER_COLOR_DEFAULT,
});

function fillMissing(values, defaults) {
    const out = (values && typeof values === 'object') ? { ...values } : {};
    for (const [k, v] of Object.entries(defaults)) {
        if (!(k in out)) out[k] = Array.isArray(v) ? v.slice() : v;
    }
    return out;
}

/**
 * Upgrade a partial coloring patch (initialize = false) that carries legacy `classColors`
 * without `classPalette` into `classPalette`.
 */
export function upgradeClassColoringPatch(values) {
    if (!values || typeof values !== 'object' || !values.coloring || typeof values.coloring !== 'object') {
        return values;
    }
    const col = values.coloring;
    if ('classPalette' in col || !('classColors' in col)) return values;
    const nextCol = { ...col, classPalette: classColorsToPaletteParams(col.classColors) };
    delete nextCol.classColors;
    return { ...values, coloring: nextCol };
}

/**
 * The values of a document with the colour keys it does not have as colour off (plan 5.7):
 * a document is the whole state, and a key it leaves out would keep the value of the one
 * before when no control resets it (the parameters' init resets only those with a control:
 * not in Node, the thumbnails, a closed panel). The keys it has come first, in its order.
 * Legacy `coloring.classColors` is transparently upgraded to `coloring.classPalette`
 * (ColorTiles on the 'spectrum' palette) so all existing presets keep their exact colours.
 */
export function withColorDefaults(values) {
    if (!values || typeof values !== 'object') return values;
    const col = fillMissing(values.coloring, COLOR_COLORING_DEFAULTS);
    if (!('classPalette' in col)) {
        col.classPalette = ('classColors' in col)
            ? classColorsToPaletteParams(col.classColors)
            : defaultClassPaletteParams();
    }
    delete col.classColors;
    return {
        ...values,
        symmetry: fillMissing(values.symmetry, COLOR_SYMMETRY_DEFAULTS),
        coloring: col,
    };
}

// ── the colours of the classes ──────────────────────────────────────────────────

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const hexOfRGB = (rgb) => '#' + rgb.map(v => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');
const rgbOfHex = (hex) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

/**
 * The saved colours of the classes (coloring.classColors): '#rrggbb', lower case, or ''
 * for the default hue of the class, at most MAX_LAYERS, none '' at the end ([]: all the
 * defaults). Anything else in a list is ''.
 */
export function normalizeClassColors(value) {
    const list = Array.isArray(value)
        ? value.slice(0, MAX_LAYERS).map(c => (typeof c === 'string' && HEX_COLOR.test(c.trim())) ? c.trim().toLowerCase() : '')
        : [];
    while (list.length && !list[list.length - 1]) list.pop();
    return list;
}

/** the inks of a document: one of DENSITY_INKS, 'off' for anything else */
export function inksOf(value) {
    return DENSITY_INKS.includes(value) ? value : DENSITY_INKS_OFF;
}

const HEX_PAPER = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** the paper as saved: '#rrggbbaa', lower case ('#rrggbb' is opaque); the default for anything else */
export function normalizePaperColor(value) {
    const s = (typeof value === 'string') ? value.trim().toLowerCase() : '';
    if (!HEX_PAPER.test(s)) return PAPER_COLOR_DEFAULT;
    return s.length === 7 ? s + 'ff' : s;
}

/** the paper for the picture (DensityLayers.js): [r, g, b, a] in [0, 1] */
export function paperColorRGBA(value) {
    const s = normalizePaperColor(value);
    return [1, 3, 5, 7].map(i => parseInt(s.slice(i, i + 2), 16) / 255);
}

/** the swatches of the n classes: [{ color '#rrggbb', marked: set by hand }] */
export function classColorItems(classColors, n) {
    const list = normalizeClassColors(classColors);
    return defaultLayerColors(Math.max(0, n | 0)).map((rgb, c) =>
        list[c] ? { color: list[c], marked: true } : { color: hexOfRGB(rgb), marked: false });
}

/**
 * The colours of the n classes for the picture (DensityLayers.js: [r, g, b] in [0, 1], null
 * for a class of the default hue), null when every one is the default.
 */
export function classColorsRGB(classColors, n) {
    const list = normalizeClassColors(classColors).slice(0, Math.max(0, n | 0));
    if (!list.some(Boolean)) return null;
    return Array.from({ length: n }, (_, c) => (list[c] ? rgbOfHex(list[c]) : null));
}

/** the list with the colour of class c set ('' or none: the default) */
export function withClassColor(classColors, c, hex) {
    const list = normalizeClassColors(classColors);
    if (!(c >= 0 && c < MAX_LAYERS)) return list;
    while (list.length <= c) list.push('');
    list[c] = (typeof hex === 'string' && HEX_COLOR.test(hex.trim())) ? hex.trim().toLowerCase() : '';
    return normalizeClassColors(list);
}

/**
 * The colour state of the simulation.
 *
 *   init(gl)             the sampler of the subgroup's domain (no GL: CPU only)
 *   update(cfg, group, opt)
 *                        the state the iterators use, null for the plain fold:
 *                          { rule, moveToCell, n, m, next, cells, sampler, grid,
 *                            placement, swap, orbits, lastFolds, sidePerms }
 *                        next[c][s]: the class across side s of a tile of class c;
 *                        cells[c]: T_c as an ITransform (F -> the c-th tile of H's domain),
 *                        both of the subgroup at the placement (placedCosets);
 *                        grid: layerGrid() of the histogram for opt = { width (the buffer's),
 *                        maxTextureSize, memoryLimit, maxLayers (default MAX_LAYERS) }: n
 *                        cells, n x n by orbits; placement: s; swap: τ (placementSwap);
 *                        orbits: by orbits; lastFolds: k, the folds the class of a hit
 *                        walks (the rule 'last fold' by cosets, else 1); sidePerms[i][c] =
 *                        next[c][i], by orbits and for k > 1 (the CPU iterator walks from
 *                        every class with them)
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
    let mSidePerms = null;   // the columns of the class table, by orbits (made when asked)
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
        mSidePerms = null;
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
        // the placement: the subgroup is the conjugate whose cosets have s at 0
        const s = placementOf(cfg, cosetsIndex(cosets));
        const placed = placedCosets(cosets, s);
        if (group !== mGroup || placed !== mCosets) rebuild(group, placed);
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
        // by orbits every hit is classified from every class: n rows of n cells, the first
        // row (the walk from s) is the plain histogram
        const orbits = !!cfg.useOrbit;
        let grid;
        try {
            grid = layerGrid({ n: orbits ? n * n : n, sum: n, width: opt.width,
                               maxTextureSize: opt.maxTextureSize, memoryLimit: opt.memoryLimit });
        } catch (e) {
            mStatus = `no layers: ${(e && e.message) ? e.message : e}`;
            return null;
        }
        // the last k folds: the rule 'last fold' by cosets (by orbits one fold)
        const wanted = rule === COLOR_RULE_LAST_FOLD ? lastFoldsOf(cfg) : 1;
        const lastFolds = orbits ? 1 : wanted;
        mStatus = `index ${n}` + (s ? `, placement ${s}` : '') + (orbits ? ', by orbits' : '')
                + (lastFolds > 1 ? `, last ${lastFolds} folds` : (wanted > 1 ? ' (the last fold only)' : ''))
                + (mDomain.isConvex ? '' : ', its domain not convex') + `, ${layerGridText(grid)}`;
        const walks = orbits || lastFolds > 1;
        if (walks && !mSidePerms) mSidePerms = mNext[0].map((_, i) => mNext.map(row => row[i]));
        return {
            rule,
            moveToCell: rule === COLOR_RULE_SUBGROUP_DOMAIN,
            n,
            m:         mNext[0].length,
            next:      mNext,
            cells:     mCells,
            sampler:   mSampler,
            grid,
            placement: s,
            swap:      placementSwap(n, s),
            orbits,
            lastFolds,
            sidePerms: walks ? mSidePerms : null,
        };
    }

    function dispose(glOverride = null) {
        const gl = glOverride || mGL;
        if (gl && mSampler && gl.deleteTexture) {
            try { gl.deleteTexture(mSampler); } catch (_) { /* ignore */ }
        }
        mSampler = null;
        mGL = null;
        mPacked = false;
    }

    return {
        init,
        dispose,
        update,
        status:    () => mStatus,
        getDomain: () => mDomain,
    };
}
