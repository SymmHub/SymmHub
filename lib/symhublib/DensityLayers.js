/*
  DensityLayers.js — the colour picture of a density pattern whose histogram has a cell for
  each class of a subgroup H of the group drawn (SymChaos's colour symmetry,
  docs/symchaos_color_symmetry_plan.md 5.5)

  A pattern with such layers gives them in its pattern data (PatternData.js):

    patternData.getDensityLayers()  ->  null, or
        { texture,                   the cells (a texture, or an FBO with .texture): r the
                                     count of the hits, gba the sums of their colours
          n, cols, rows, cell, pitch,    the grid, in texels: class c in the cell
                                     (c mod cols, c div cols), its corner pitch times that
          next,                      the class table: next[c][i] the class across side i of a
                                     tile of class c, n rows of m (the sides of the group drawn)
          tone,                      { scale, contrast, brightness, gamma, saturation,
                                       dynamicRange, invert }: the tone mapping's numbers
          coloring,                  'palette' or 'hue shift' (DENSITY_COLORINGS)
          colors,                    the palette, n colours [r, g, b] in [0, 1]; none: the n
                                     hues of defaultLayerColors()
          placement,                 s, the class of F (the plan's section 17): the table is
                                     of the cosets with the classes 0 and s exchanged (τ), and
                                     colour c is the class τ(c) of the table; default 0
          orbits }                   by orbits: n x n cells, row r the hits as the walk from
                                     the class τ(r) of the table sees them; default false

  The Image layer hands over to createDensityLayers().render() when the pattern has them
  and the layer's symmetry is on (VisualizationImage.js).

  The fold of the pixels is the Fold G-Buffer's with permutations (foldPassPerm24): the
  permutations of the sides are the columns of the class table (layerSidePerms), read as
  orbits, so that perm[c] is the class a fold started in class c ends in; the view anchor's
  word starts it (ViewAnchor.foldPermutation) and the fast fold carries it
  (packFastFoldPerms), as Color Tiles sets them up. The shader is
  lib/shaders/densityLayers.glsl.mjs, the tone mapping lib/shaders/densityTone.glsl.mjs
  (SymChaos's plain picture takes the same, with densityToneUniforms()).

  The placement s: colour c is the class τ(c) of the table, the class c of the cosets as
  typed. By cosets colour c reads the cell perm[τ(c)]; by orbits it reads the cell
  (c, perm[0]) of the n x n grid, its row c at the column of the pixel's class
  (layerCellsRead says it on the CPU).

  Without the fold buffer (no float render targets) render() draws nothing and says so: the
  Image layer draws the plain picture then.
*/
import {
    ShaderFragments as SF,
    programBuilder,
    setViewport,
    enableBlending,
    getInterpolationId,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
    buildFastFoldPlan,
    packFastFoldPerms,
    createFastPermTexture,
    uploadFastPermTexture,
    packPerm,
    packSidePerms,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
} from './modules.js';

const MYNAME = 'DensityLayers';

export const DENSITY_COLORING_PALETTE   = 'palette';
export const DENSITY_COLORING_HUE_SHIFT = 'hue shift';
/** how the classes are coloured: a colour per class, or the points' colours turned by c/n */
export const DENSITY_COLORINGS = [DENSITY_COLORING_PALETTE, DENSITY_COLORING_HUE_SHIFT];

/** the name of the program (DensityLayersPrograms) */
export const DENSITY_LAYERS_PROGRAM = 'densityLayers';

const TWO_PI = 2 * Math.PI;

/**
 * The palette of n classes: n hues equally spaced on SymChaos's cosine palette (the colours
 * of its points, coloring_hue), class 0 at the hue 0. [[r, g, b], ...] in [0, 1].
 */
export function defaultLayerColors(n) {
    const out = [];
    for (let c = 0; c < n; c++) {
        const t = c / n;
        out.push([0.5 + 0.5 * Math.cos(TWO_PI * t),
                  0.5 + 0.5 * Math.cos(TWO_PI * (t - 1 / 3)),
                  0.5 + 0.5 * Math.cos(TWO_PI * (t - 2 / 3))]);
    }
    return out;
}

/**
 * The permutations of the sides from the class table: sidePerms[i][c] = next[c][i], the
 * class across side i of a tile of class c. Composed along a fold as orbits (useOrbit) they
 * give perm[c], the class a fold started in class c ends in (the plan's 2.3).
 */
export function layerSidePerms(next) {
    const n = next.length;
    const m = n ? next[0].length : 0;
    const out = [];
    for (let i = 0; i < m; i++) {
        const p = new Array(n);
        for (let c = 0; c < n; c++) p[c] = next[c][i];
        out.push(p);
    }
    return out;
}

/** the uniforms of the tone mapping (densityTone.glsl.mjs) for its numbers */
export function densityToneUniforms(tone) {
    return {
        uToneScale:        tone.scale,
        uToneBrightness:   tone.brightness,
        uToneContrast:     tone.contrast,
        uToneGamma:        tone.gamma,
        uToneSaturation:   tone.saturation,
        uToneDynamicRange: tone.dynamicRange,
        uToneInvert:       !!tone.invert,
    };
}

/**
 * The uniforms of the cells, their colours and their tone (densityLayers.glsl.mjs) for the
 * layers of getDensityLayers(): the palette packed in MAX_COLORS_COUNT colours, the colours
 * the layers do not give from defaultLayerColors().
 */
export function densityLayersUniforms(layers) {
    const n = layers.n | 0;
    const colors = new Float32Array(3 * MAX_COLORS_COUNT);
    const def = defaultLayerColors(n);
    for (let c = 0; c < Math.min(n, MAX_COLORS_COUNT); c++) {
        const col = (Array.isArray(layers.colors) && layers.colors[c]) || def[c];
        colors.set([+col[0] || 0, +col[1] || 0, +col[2] || 0], 3 * c);
    }
    return {
        uLayers:        layers.texture,
        uLayerCount:    n,
        uLayerCols:     layers.cols | 0,
        uLayerCell:     layers.cell | 0,
        uLayerPitch:    layers.pitch | 0,
        uLayerHueShift: layers.coloring === DENSITY_COLORING_HUE_SHIFT,
        uLayerColors:   colors,
        uLayerOrbits:   !!layers.orbits,
        uLayerHome:     layerPlacement(layers),
        ...densityToneUniforms(layers.tone),
    };
}

/** the placement of the layers: 0 <= s < n */
export function layerPlacement(layers) {
    const n = layers.n | 0;
    const s = Math.floor(Number(layers.placement) || 0);
    return n > 0 ? ((s % n) + n) % n : 0;
}

/**
 * What the shader reads, on the CPU: at a pixel whose fold permutation is perm (perm[k], the
 * walk from the class k of the table), the cell colour c reads, for c = 0..n-1. By cosets
 * the cell perm[τ(c)], by orbits the cell (c, perm[0]) of the n x n grid, c n + perm[0].
 */
export function layerCellsRead(perm, n, s, orbits) {
    const out = new Array(n);
    for (let c = 0; c < n; c++) {
        const t = (s > 0 && s < n) ? (c === 0 ? s : (c === s ? 0 : c)) : c;
        out[c] = orbits ? c * n + perm[0] : perm[t];
    }
    return out;
}

/**
 * Why the layers can not be drawn over the group with m sides, '' when they can: the table
 * must have n rows of m classes, 2 <= n <= MAX_COLORS_COUNT, m <= MAX_PERM_COUNT.
 */
export function densityLayersProblem(layers, m) {
    if (!layers) return 'no layers';
    const n = layers.n | 0;
    if (n < 2 || n > MAX_COLORS_COUNT) return `${n} classes, 2 to ${MAX_COLORS_COUNT} are drawn`;
    if (m > MAX_PERM_COUNT) return `${m} sides, at most ${MAX_PERM_COUNT}`;
    const next = layers.next;
    if (!Array.isArray(next) || next.length !== n) return 'no class table of n rows';
    for (const row of next) {
        if (!row || row.length !== m) return `the class table is not of the ${m} sides of the group`;
        for (const k of row) if (!(k >= 0 && k < n)) return 'a class out of range in the table';
    }
    if (layers.orbits && (layers.cols | 0) * (layers.rows | 0) < n * n) return `by orbits, no grid of ${n} x ${n} cells`;
    if (!layers.texture) return 'no texture';
    return '';
}

// built at the first use: the shader fragments are read then (no evaluation order to keep)
let sPrograms = null;

/** the program of the colour picture, on the Fold G-Buffer */
export function DensityLayersPrograms() {
    if (!sPrograms) {
        sPrograms = programBuilder({
            [DENSITY_LAYERS_PROGRAM]: {
                name:    'DensityLayers_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: SF, id: 'permutations24' },
                    { obj: SF, id: 'densityTone' },
                    { obj: SF, id: 'densityLayers' },
                ] },
            },
        }, false);
    }
    return sPrograms;
}

/**
 * The renderer of the layers, one for each Image layer (it keeps the permutations of the
 * table it last drew and the fast fold's texture):
 *
 *   render(gl, par, layers, opt) -> true when it drew; false when it can not (no fold buffer,
 *       a table that is not of the group drawn): draw the plain picture then.
 *       par: the visualization layer's render arguments (canvas, navigatorUni, renderUni,
 *       group, fastFoldPlan, anchor); opt = { opacity, interpolation (a name of
 *       InterpolationNames) }
 *   getRequiredPrograms(ctx) -> the program specs to compile ahead (ctx.useFoldGBuffer,
 *       ctx.foldModeGroup as SymRenderer gives them)
 *   problem() -> why the last render() did not draw, '' when it did
 */
export function createDensityLayers() {

    let mNext = null;                 // the class table the permutations are of
    let mSidePerms = [];
    let mPermData = packSidePerms([]);
    const mAnchorCache = {};          // the view anchor's permutation along its word
    let mFastPermTex = null;
    let mFastPermValid = false;
    let mFastPermOf = null;
    let mProblem = '';
    let mWarned = '';                 // the problem last told on the console

    function updateSidePerms(next) {
        if (next === mNext) return;
        mNext = next;
        mSidePerms = layerSidePerms(next);
        mPermData = packSidePerms(mSidePerms);
    }

    function updateFastPerms(gl, group, plan) {
        const p = plan || (group ? buildFastFoldPlan(group) : null);
        if (mFastPermOf && mFastPermOf.plan === p && mFastPermOf.sidePerms === mSidePerms) return;
        mFastPermOf = { plan: p, sidePerms: mSidePerms };
        if (!mFastPermTex) mFastPermTex = createFastPermTexture(gl);
        const packed = packFastFoldPerms(p, mSidePerms, true);
        mFastPermValid = packed.valid;
        if (packed.valid) uploadFastPermTexture(gl, mFastPermTex, packed);
    }

    function render(gl, par, layers, opt = {}) {
        mProblem = '';
        if (!gl || !isFoldBufferSupported(gl)) { mProblem = 'no fold buffer'; return false; }
        const group = par.group;
        if (!group) { mProblem = 'no group'; return false; }
        const problem = densityLayersProblem(layers, group.getFundDomain().length);
        if (problem) {
            if (problem !== mWarned) console.warn(`${MYNAME}: the plain picture: ${problem}`);
            mWarned = mProblem = problem;
            return false;
        }
        mWarned = '';
        const prog = DensityLayersPrograms().getProgram(gl, DENSITY_LAYERS_PROGRAM);
        if (!prog) { mProblem = 'no program'; return false; }

        updateSidePerms(layers.next);
        updateFastPerms(gl, group, par.fastFoldPlan);
        // the fold starts from the view anchor's permutation (the placement is the shader's)
        const ap = par.anchor ? par.anchor.foldPermutation(mAnchorCache, mSidePerms, true) : null;
        const permUni = {
            uPermData:        mPermData,
            uPermSize:        layers.n,
            uUseOrbit:        true,
            uAnchorPerm:      packPerm(ap || []),
            uFastPermEnabled: mFastPermValid,
            uFastPermData:    mFastPermTex,
        };
        const fold = getFoldBuffer(gl).ensurePerm24({
            width:        par.canvas.width,
            height:       par.canvas.height,
            navigatorUni: par.navigatorUni,
            renderUni:    par.renderUni,
            group,
            fastFoldPlan: par.fastFoldPlan,
            permUni,
        });
        if (!fold) { mProblem = 'no fold'; return false; }

        const opacity = Number.isFinite(opt.opacity) ? opt.opacity : 1;
        enableBlending(gl);
        setViewport(gl, par.canvas);
        prog.bind();
        prog.setUniforms(par.navigatorUni);
        prog.setUniforms(par.renderUni);
        prog.setUniforms({ uFoldGeomBuf: fold.geomTex, uFoldPermBuf: fold.permTex });
        prog.setUniforms(densityLayersUniforms(layers));
        prog.setUniforms({
            uTransparency:  1 - opacity,
            uInterpolation: getInterpolationId(opt.interpolation),
        });
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        if (!ctx.useFoldGBuffer) return [];
        return [
            { builder: DensityLayersPrograms(), name: DENSITY_LAYERS_PROGRAM, label: 'Density Layers', weight: 1, expectedMs: 140 },
            foldProgramSpec('perm24', ctx.foldModeGroup || 'none'),
        ];
    }

    return {
        render,
        getRequiredPrograms,
        problem: () => mProblem,
    };
}
