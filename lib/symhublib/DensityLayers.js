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
          orbits,                    by orbits: n x n cells, row r the hits as the walk from
                                     the class τ(r) of the table sees them; default false
          inks,                      'off' (the tone: the density sets the lightness and the
                                     colours tint it), 'mix', 'print', 'light' (DENSITY_INKS:
                                     each colour an ink on the paper, docs/symchaos_inks_plan.md);
                                     default 'off'
          paper }                    the paper under the inks, [r, g, b, a] in [0, 1]; default
                                     transparent white (the tone's composition)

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

  The inks: the colours of the palette (or, with the hue shift, the mean colours of the hits
  turned) are inks that paint on the paper. Mix covers as the plain picture does and mixes
  the inks by the shares of the hits; print and light cover with each colour's own density,
  and the inks that meet darken (print) or add (light). Black ink on white paper is the tone's
  picture, white ink on black its inverted one. densityToneColor and densityInkColor are the
  shaders' formulas for one texel, on the CPU.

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
    createPerm24FoldState,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
} from './modules.js';

const MYNAME = 'DensityLayers';

export const DENSITY_COLORING_PALETTE   = 'palette';
export const DENSITY_COLORING_HUE_SHIFT = 'hue shift';
/** how the classes are coloured: a colour per class, or the points' colours turned by c/n */
export const DENSITY_COLORINGS = [DENSITY_COLORING_PALETTE, DENSITY_COLORING_HUE_SHIFT];

export const DENSITY_INKS_OFF   = 'off';
export const DENSITY_INKS_MIX   = 'mix';
export const DENSITY_INKS_PRINT = 'print';
export const DENSITY_INKS_LIGHT = 'light';
/**
 * The inks: off, the tone (the density sets the lightness, the colours tint it); mix, print,
 * light: each colour an ink on the paper, inks that meet mix, darken, add. In the order of
 * the shader's INKS_OFF .. INKS_LIGHT.
 */
export const DENSITY_INKS = [DENSITY_INKS_OFF, DENSITY_INKS_MIX, DENSITY_INKS_PRINT, DENSITY_INKS_LIGHT];

/** the paper the layers give when they give none: transparent white */
export const DENSITY_PAPER_DEFAULT = Object.freeze([1, 1, 1, 0]);

/** the name of the program (DensityLayersPrograms) */
export const DENSITY_LAYERS_PROGRAM = 'densityLayers';
export const DENSITY_LAYERS_UNPACK_PROGRAM = 'densityLayersUnpack';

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

/** the inks as the shader's number (DENSITY_INKS' index), 0 (off) for anything else */
export function densityInksId(inks) {
    const i = DENSITY_INKS.indexOf(inks);
    return i < 0 ? 0 : i;
}

/** the paper [r, g, b, a], each clamped to [0, 1]; DENSITY_PAPER_DEFAULT for no paper */
export function densityPaper(paper) {
    if (!Array.isArray(paper) || paper.length < 3) return DENSITY_PAPER_DEFAULT.slice();
    const v = (x, d) => { const f = Number(x); return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : d; };
    return [v(paper[0], 1), v(paper[1], 1), v(paper[2], 1), paper.length > 3 ? v(paper[3], 1) : 1];
}

/**
 * Per-colour visibility/opacity weights (Float32Array(MAX_COLORS_COUNT)) combining
 * `layers.mask` ('0' hides colour c, anything else shows) and optional `layers.alphas`
 * (per-colour [0, 1] alpha). Unused slots >= n are 0.
 */
export function densityLayerAlphas(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const mask = (layers && typeof layers.mask === 'string') ? layers.mask : '';
    const alphas = (layers && Array.isArray(layers.alphas)) ? layers.alphas : null;
    const out = new Float32Array(MAX_COLORS_COUNT);
    for (let c = 0; c < n; c++) {
        if (c < mask.length && mask[c] === '0') { out[c] = 0; continue; }
        const a = (alphas && Number.isFinite(alphas[c])) ? Math.min(1, Math.max(0, alphas[c])) : 1;
        out[c] = a;
    }
    return out;
}

/**
 * The uniforms of the cells, their colours and their tone (densityLayers.glsl.mjs) for the
 * layers of getDensityLayers(): the palette packed in MAX_COLORS_COUNT colours, the colours
 * the layers do not give from defaultLayerColors(); the inks, the paper, the palette in
 * the gamma's space (the inks, so that the shader takes no power for them), and per-colour
 * mask/opacity weights (uLayerAlpha).
 */
export function densityLayersUniforms(layers) {
    const n = layers.n | 0;
    const colors = new Float32Array(3 * MAX_COLORS_COUNT);
    const inkLin = new Float32Array(3 * MAX_COLORS_COUNT);
    const gamma = layers.tone.gamma;
    const def = defaultLayerColors(n);
    for (let c = 0; c < Math.min(n, MAX_COLORS_COUNT); c++) {
        const col = (Array.isArray(layers.colors) && layers.colors[c]) || def[c];
        const rgb = [+col[0] || 0, +col[1] || 0, +col[2] || 0];
        colors.set(rgb, 3 * c);
        inkLin.set(toneLin(rgb, gamma), 3 * c);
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
        uLayerInks:     densityInksId(layers.inks),
        uLayerPaper:    new Float32Array(densityPaper(layers.paper)),
        uLayerInkLin:   inkLin,
        uLayerAlpha:    densityLayerAlphas(layers),
        ...densityToneUniforms(layers.tone),
    };
}

// ── the shaders' formulas for one texel, on the CPU (densityTone.glsl.mjs,
//    densityLayers.glsl.mjs), in doubles ─────────────────────────────────────────

const OVERLAY_BRIGHTER = 0;
const OVERLAY_DARKER = 1;
const OVERLAY_ANY = 2;
const MAXG = 1e5;

function smoothLimit(x, k) {
    x = 2 * x - 1;
    const a = Math.pow(Math.abs(x), 1 / k);
    return Math.sign(x) * Math.pow(a / (a + 1), k) * 0.5 + 0.5;
}

function bestG(c0, c2, type) {
    const c20 = c2 - c0;
    if (c20 === 0) return MAXG;
    if (type === OVERLAY_DARKER)   return c20 < 0 ? -c0 / c20 : MAXG;
    if (type === OVERLAY_BRIGHTER) return c20 < 0 ? MAXG : (1 - c0) / c20;
    return c20 < 0 ? -c0 / c20 : (1 - c0) / c20;
}

// the premultiplied colour with the least alpha that gives incolor over backcolor
function extractOverlay(back, incolor, type) {
    let ming = MAXG;
    for (let i = 0; i < 3; i++) ming = Math.min(ming, bestG(back[i], incolor[i], type));
    const a = ming < MAXG ? 1 / ming : 0;
    if (a === 0) return [0, 0, 0, 0];
    const g = 1 / a;
    return [0, 1, 2].map(i => (back[i] + g * (incolor[i] - back[i])) / g).concat(a);
}

/** the coverage of count hits (densityCoverage): the tone curve without its gamma */
export function densityCoverage(count, tone) {
    const density = count / tone.scale;
    const v = density === 0 ? -20 : Math.log(density) / Math.log(1000);
    return smoothLimit(tone.contrast * v + tone.brightness, tone.dynamicRange);
}

/** a colour into the gamma's space (toneLin) */
function toneLin(rgb, gamma) {
    return rgb.slice(0, 3).map(v => Math.pow(Math.max(v, 0), gamma));
}

/** and back (toneEnc) */
function toneEnc(rgb, gamma) {
    return rgb.slice(0, 3).map(v => Math.pow(Math.min(1, Math.max(v, 0)), 1 / gamma));
}

/** the colour c (the gamma's space) of inks on the paper [r, g, b, a], premultiplied (inkOnPaper) */
function inkOnPaper(c, paper, gamma) {
    const rgb = toneEnc(c, gamma);
    if (paper[3] >= 1) return [...rgb, 1];
    const ink = extractOverlay(paper, rgb, OVERLAY_ANY);
    return [0, 1, 2].map(i => ink[i] + (1 - ink[3]) * paper[i] * paper[3]).concat(ink[3] + (1 - ink[3]) * paper[3]);
}

/**
 * The tone's colour of count hits whose colours sum to colorSum (densityTone), premultiplied
 * [r, g, b, a]: over white, over black when inverted.
 */
export function densityToneColor(count, colorSum, tone) {
    let value = densityCoverage(count, tone);
    if (!tone.invert) value = 1 - value;
    const rgb = colorSum.map(v => v / Math.max(count, 1));
    const y = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    const fade = tone.saturation * value * (1 - value) * 4;
    const u = 0.493 * (rgb[2] - y) * fade, w = 0.877 * (rgb[0] - y) * fade;
    const out = [value + (1 / 0.877) * w, value - 0.39393 * u - 0.58081 * w, value + (1 / 0.493) * u]
        .map(v => Math.pow(Math.min(1, Math.max(0, v)), 1 / tone.gamma));
    return tone.invert ? extractOverlay([0, 0, 0, 1], out, OVERLAY_BRIGHTER) : extractOverlay([1, 1, 1, 1], out, OVERLAY_DARKER);
}

/**
 * The inks' colour of a texel (layersToneAt with inks), premultiplied [r, g, b, a]: hits[c]
 * the hits colour c reads, inks[c] its ink [r, g, b] (the swatch, or with the hue shift the
 * mean colour of its hits turned), rule 'mix', 'print' or 'light', paper [r, g, b, a], tone
 * the tone's numbers (scale, contrast, brightness, gamma, dynamicRange).
 */
export function densityInkColor(hits, inks, rule, paper, tone, alphas = null) {
    const g = tone.gamma;
    const P = toneLin(paper, g);
    let total = 0;
    const sum = [0, 0, 0];
    const filt = [1, 1, 1];
    for (let c = 0; c < hits.length; c++) {
        const alpha = (alphas && Number.isFinite(alphas[c])) ? Math.min(1, Math.max(0, alphas[c])) : 1;
        if (!(alpha > 0)) continue;
        const n = hits[c];
        const w = n * alpha;
        total += w;
        if (!(w > 0)) continue;
        const ink = toneLin(inks[c], g);
        if (rule === DENSITY_INKS_MIX) {
            for (let i = 0; i < 3; i++) sum[i] += w * ink[i];
        } else {
            const a = densityCoverage(n, tone) * alpha;
            for (let i = 0; i < 3; i++) {
                if (rule === DENSITY_INKS_PRINT) filt[i] *= 1 - a * (1 - ink[i]);
                else                             sum[i] += a * ink[i];
            }
        }
    }
    let color = P;
    if (total > 0) {
        if (rule === DENSITY_INKS_MIX) {
            const A = densityCoverage(total, tone);
            color = P.map((p, i) => p * (1 - A) + (sum[i] / total) * A);
        } else if (rule === DENSITY_INKS_PRINT) {
            color = P.map((p, i) => p * filt[i]);
        } else {
            color = P.map((p, i) => p + sum[i]);
        }
    }
    return inkOnPaper(color, paper, g);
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
            [DENSITY_LAYERS_UNPACK_PROGRAM]: {
                name: 'DensityLayers_Unpack',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [{ obj: SF, id: 'densityLayersUnpack' }] },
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

    let mNext = null;                 // the class table the side permutations are of
    let mNextSidePerms = [];
    const mFoldState = createPerm24FoldState();
    let mProblem = '';
    let mWarned = '';                 // the problem last told on the console
    let mMipCache = { tex: null, cell: 0, count: 0 };
    let mMipFbo = null;
    let mDummyMipTex = null;

    function ensureDummyMipTex(gl) {
        if (mDummyMipTex) return mDummyMipTex;
        gl.activeTexture(gl.TEXTURE0);
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, 1, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        mDummyMipTex = tex;
        return tex;
    }

    // Unpack each cell of the packed histogram atlas into its own RGBA16F TEXTURE_2D_ARRAY
    // slice normalized by uToneScale, then build hardware mipmaps (RGBA16F is core WebGL2
    // texture-filterable and color-renderable via EXT_color_buffer_float).
    function updateMipArray(gl, layers) {
        const unpackProg = DensityLayersPrograms().getProgram(gl, DENSITY_LAYERS_UNPACK_PROGRAM);
        if (!unpackProg) return null;
        const cell = layers.cell | 0;
        const count = layers.orbits ? ((layers.n | 0) * (layers.n | 0)) : (layers.n | 0);
        if (cell <= 0 || count <= 0) return null;

        gl.activeTexture(gl.TEXTURE0);
        if (!mMipCache.tex || mMipCache.cell !== cell || mMipCache.count !== count) {
            if (mMipCache.tex) gl.deleteTexture(mMipCache.tex);
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA16F, cell, cell, count, 0, gl.RGBA, gl.HALF_FLOAT, null);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            mMipCache = { tex, cell, count };
        }
        if (!mMipFbo) mMipFbo = gl.createFramebuffer();

        const invToneScale = 1.0 / Math.max(1e-9, (layers.tone && layers.tone.scale) || 1);
        gl.disable(gl.BLEND);
        gl.viewport(0, 0, cell, cell);
        unpackProg.bind();
        for (let i = 0; i < count; i++) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, mMipFbo);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, mMipCache.tex, 0, i);
            unpackProg.setUniforms({
                u_aspect:      1.0,
                u_scale:       0.5,
                u_center:      [0.5, 0.5],
                u_rotation:    0.0,
                uLayers:       layers.texture,
                uLayerCols:    layers.cols | 0,
                uLayerCell:    cell,
                uLayerPitch:   layers.pitch | 0,
                uCellIndex:    i,
                uInvToneScale: invToneScale,
            });
            unpackProg.blit({ fbo: mMipFbo, width: cell, height: cell });
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, mMipFbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mMipCache.tex);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        return mMipCache.tex;
    }

    function updateNext(next) {
        if (next === mNext) return;
        mNext = next;
        mNextSidePerms = layerSidePerms(next);
    }

    function render(gl, par, layers, opt = {}) {
        mProblem = '';
        if (!gl || !isFoldBufferSupported(gl)) { mProblem = 'no fold buffer'; return false; }
        const group = par.group;
        if (!group) { mProblem = 'no group'; return false; }
        const m = group.getFundDomain().length;
        // When `layers.next` comes from a Dirichlet group's source generators rather than
        // its Dirichlet sides, expand through `group.dirichletWords` via Perm24FoldState.
        const dirSrcM = (group.dirichletWords && Array.isArray(group.dirichletSideNames))
            ? group.dirichletSideNames.length : 0;
        const nextCols = (layers && Array.isArray(layers.next) && layers.next[0]) ? layers.next[0].length : 0;
        const fromSource = dirSrcM > 0 && nextCols !== m && nextCols === dirSrcM;
        const problem = (m > MAX_PERM_COUNT)
            ? `${m} sides, at most ${MAX_PERM_COUNT}`
            : densityLayersProblem(layers, fromSource ? dirSrcM : m);
        if (problem) {
            if (problem !== mWarned) console.warn(`${MYNAME}: the plain picture: ${problem}`);
            mWarned = mProblem = problem;
            return false;
        }
        mWarned = '';
        const prog = DensityLayersPrograms().getProgram(gl, DENSITY_LAYERS_PROGRAM);
        if (!prog) { mProblem = 'no program'; return false; }

        updateNext(layers.next);
        // the fold starts from the view anchor's permutation (the placement is the shader's)
        const permUni = mFoldState.prepare(fromSource
            ? {
                gl, group, fastFoldPlan: par.fastFoldPlan, anchor: par.anchor,
                generatorPerms: mNextSidePerms, permSize: layers.n, useOrbit: true,
            }
            : {
                gl, group, fastFoldPlan: par.fastFoldPlan, anchor: par.anchor,
                sidePerms: mNextSidePerms, permSize: layers.n, useOrbit: true,
            });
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
        const mipTex = opt.useMipmap ? updateMipArray(gl, layers) : null;
        const useMip = !!mipTex;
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
            uDataSource:    Number.isInteger(opt.dataSource) ? opt.dataSource : 0,
            uUseMipmap:     useMip,
            uLayersMip:     useMip ? mipTex : ensureDummyMipTex(gl),
        });
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        if (!ctx.useFoldGBuffer) return [];
        const list = [
            { builder: DensityLayersPrograms(), name: DENSITY_LAYERS_PROGRAM, label: 'Density Layers', weight: 1, expectedMs: 140 },
            foldProgramSpec('perm24', ctx.foldModeGroup || 'none'),
        ];
        if (ctx.useMipmap) {
            list.push({ builder: DensityLayersPrograms(), name: DENSITY_LAYERS_UNPACK_PROGRAM, label: 'Density Mipmap Unpack', weight: 1, expectedMs: 40 });
        }
        return list;
    }

    return {
        render,
        getRequiredPrograms,
        problem: () => mProblem,
    };
}
