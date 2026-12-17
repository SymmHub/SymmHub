/**
 * FluidColorLayers.js
 *
 * Infinite-plane subgroup color-symmetric fluid compositor for VisualizationImage.
 *
 * Renders N separated linear dye concentration layers (2 <= N <= 24) packed
 * 4-per-slice into a WebGL2 TEXTURE_2D_ARRAY (depth = ceil(N / 4)).
 *
 * Uses Perm24FoldState + FoldBuffer.ensurePerm24 so the Fold G-Buffer is
 * deduplicated with VisualizationColorTiles in the same frame, ensuring
 * exact 1-to-1 subgroup color symmetry across the entire infinite orbifold
 * plane at any zoom level, conformal map, or spherical projection.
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
    defaultLayerColors,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
} from './modules.js';

const MYNAME = 'FluidColorLayers';

export const FLUID_INK_LIGHT  = 'light';
export const FLUID_INK_MIX    = 'mix';
export const FLUID_INK_PRINT  = 'print';
export const FLUID_INK_MODES  = [FLUID_INK_LIGHT, FLUID_INK_MIX, FLUID_INK_PRINT];
export const MAX_ORBIT_COLORS = 6;

export const FLUID_COLOR_LAYERS_PROGRAM = 'fluidColorLayers';

export function fluidInkModeId(mode) {
    const idx = FLUID_INK_MODES.indexOf(mode);
    return idx < 0 ? 0 : idx;
}

export function fluidPlacementOf(layers) {
    const n = (layers && layers.n) | 0;
    if (n <= 1) return 0;
    const raw = (layers && Number.isFinite(layers.placement)) ? (layers.placement | 0) : 0;
    return ((raw % n) + n) % n;
}

export function fluidColorLayerAlphas(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const mask = (layers && typeof layers.mask === 'string') ? layers.mask : '';
    const alphas = (layers && layers.alphas && (Array.isArray(layers.alphas) || ArrayBuffer.isView(layers.alphas)))
        ? layers.alphas : null;
    const out = new Float32Array(MAX_COLORS_COUNT);
    for (let c = 0; c < n; c++) {
        if (c < mask.length && mask[c] === '0') { out[c] = 0; continue; }
        const a = (alphas && Number.isFinite(alphas[c])) ? Math.min(1, Math.max(0, alphas[c])) : 1;
        out[c] = a;
    }
    return out;
}

export function fluidPaperRGBA(paper) {
    if (!Array.isArray(paper) || paper.length < 3) return [0, 0, 0, 0];
    const clamp01 = (x, d) => {
        const f = Number(x);
        return Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : d;
    };
    return [
        clamp01(paper[0], 1),
        clamp01(paper[1], 1),
        clamp01(paper[2], 1),
        paper.length > 3 ? clamp01(paper[3], 1) : 1,
    ];
}

export function fluidColorLayersUniforms(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const orbitGrid = !!(layers && layers.orbitGrid && n >= 2 && n <= MAX_ORBIT_COLORS);
    const totalLayers = orbitGrid ? n * n : n;
    const sliceCount = Math.max(1, Math.ceil(totalLayers / 4));
    const colors = new Float32Array(3 * MAX_COLORS_COUNT);
    const def = defaultLayerColors(Math.max(1, n));
    for (let c = 0; c < n; c++) {
        const col = (Array.isArray(layers.colors) && layers.colors[c]) || def[c];
        colors[3 * c]     = +col[0] || 0;
        colors[3 * c + 1] = +col[1] || 0;
        colors[3 * c + 2] = +col[2] || 0;
    }
    return {
        uDyeLayers:   layers.texture,
        uLayerCount:  n,
        uSliceCount:  sliceCount,
        uPlacement:   fluidPlacementOf(layers),
        uInkMode:     fluidInkModeId(layers.inks),
        uOrbitGrid:   orbitGrid,
        uPaperColor:  new Float32Array(fluidPaperRGBA(layers.paper)),
        uLayerColors: colors,
        uLayerAlpha:  fluidColorLayerAlphas(layers),
    };
}

/**
 * Pure CPU reference mirror of compositeFluidLayers() in fluidColorLayers.glsl.mjs.
 * Useful for verifying exact commutativity, placement swap, mask hiding, orbit N x N grid, and ink math.
 */
export function fluidColorCompositeCPU(concentrations, perm, opt = {}) {
    const orbitGrid = !!opt.orbitGrid;
    const n = orbitGrid
        ? Math.max(1, Math.round(opt.n || Math.sqrt(concentrations.length)))
        : concentrations.length;
    const placement = ((opt.placement | 0) % n + n) % n;
    const swap = (c) => (c === 0 ? placement : (c === placement ? 0 : c));
    const inkId = fluidInkModeId(opt.inks);
    const colors = opt.colors || defaultLayerColors(Math.max(1, n));
    const alphas = fluidColorLayerAlphas({ n, mask: opt.mask, alphas: opt.alphas });
    const paper = fluidPaperRGBA(opt.paper);

    let lightR = 0, lightG = 0, lightB = 0;
    let mixR = 0, mixG = 0, mixB = 0;
    let weightSum = 0;
    let oneMinusA = 1;
    let filtR = 1, filtG = 1, filtB = 1;

    if (orbitGrid) {
        const d = (Array.isArray(perm) && perm.length > placement) ? perm[placement] : placement;
        for (let c = 0; c < n; c++) {
            const val = concentrations[c * n + d] || 0;
            const a = Math.max(0, Math.min(1, val)) * alphas[c];
            if (a <= 1e-5) continue;
            const ink = colors[c] || [1, 1, 1];
            oneMinusA *= (1 - a);
            if (inkId === 0) {
                lightR += a * ink[0];
                lightG += a * ink[1];
                lightB += a * ink[2];
            } else if (inkId === 1) {
                mixR += a * ink[0];
                mixG += a * ink[1];
                mixB += a * ink[2];
                weightSum += a;
            } else {
                filtR *= (1 - a * (1 - ink[0]));
                filtG *= (1 - a * (1 - ink[1]));
                filtB *= (1 - a * (1 - ink[2]));
            }
        }
    } else {
        for (let j = 0; j < n; j++) {
            const pj = (Array.isArray(perm) && perm.length > j) ? perm[j] : j;
            const c = swap(pj);
            const a = Math.max(0, Math.min(1, concentrations[j] || 0)) * alphas[c];
            if (a <= 1e-5) continue;

            const ink = colors[c] || [1, 1, 1];
            oneMinusA *= (1 - a);

            if (inkId === 0) {
                lightR += a * ink[0];
                lightG += a * ink[1];
                lightB += a * ink[2];
            } else if (inkId === 1) {
                mixR += a * ink[0];
                mixG += a * ink[1];
                mixB += a * ink[2];
                weightSum += a;
            } else {
                filtR *= (1 - a * (1 - ink[0]));
                filtG *= (1 - a * (1 - ink[1]));
                filtB *= (1 - a * (1 - ink[2]));
            }
        }
    }

    const cov = Math.max(0, Math.min(1, 1 - oneMinusA));

    if (inkId === 0) {
        return [
            Math.min(1, lightR / (1 + 0.25 * lightR)),
            Math.min(1, lightG / (1 + 0.25 * lightG)),
            Math.min(1, lightB / (1 + 0.25 * lightB)),
            cov,
        ];
    }

    if (inkId === 1) {
        const avgR = weightSum > 1e-5 ? mixR / weightSum : 0;
        const avgG = weightSum > 1e-5 ? mixG / weightSum : 0;
        const avgB = weightSum > 1e-5 ? mixB / weightSum : 0;
        if (paper[3] > 0.001) {
            return [
                (paper[0] * (1 - cov) + avgR * cov) * paper[3],
                (paper[1] * (1 - cov) + avgG * cov) * paper[3],
                (paper[2] * (1 - cov) + avgB * cov) * paper[3],
                paper[3],
            ];
        }
        return [avgR * cov, avgG * cov, avgB * cov, cov];
    }

    const pr = paper[3] > 0.001 ? paper[0] : 1;
    const pg = paper[3] > 0.001 ? paper[1] : 1;
    const pb = paper[3] > 0.001 ? paper[2] : 1;
    if (paper[3] > 0.001) {
        return [pr * filtR * paper[3], pg * filtG * paper[3], pb * filtB * paper[3], paper[3]];
    }
    return [pr * filtR * cov, pg * filtG * cov, pb * filtB * cov, cov];
}

// ── Shader program builder ───────────────────────────────────────────────────

let sPrograms = null;

export function FluidColorLayersPrograms() {
    if (!sPrograms) {
        sPrograms = programBuilder({
            [FLUID_COLOR_LAYERS_PROGRAM]: {
                name:    'FluidColorLayers_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: SF, id: 'permutations24' },
                    { obj: SF, id: 'fluidColorLayers' },
                ] },
            },
        }, false);
    }
    return sPrograms;
}

// ── Stateful renderer (one per VisualizationImage instance) ──────────────────

export function createFluidColorLayers() {
    const mFoldState = createPerm24FoldState();
    let mDummyGeomTex = null;
    let mDummyPermTex = null;
    let mProblem = '';

    function ensureDummyFoldTex(gl) {
        if (!mDummyGeomTex) {
            gl.activeTexture(gl.TEXTURE0);
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 1, 1]));
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyGeomTex = t;
        }
        if (!mDummyPermTex) {
            gl.activeTexture(gl.TEXTURE0);
            const t = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, 1, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, new Uint32Array([0, 0, 0, 0]));
            gl.bindTexture(gl.TEXTURE_2D, null);
            mDummyPermTex = t;
        }
    }

    function render(gl, par, layers, opt = {}) {
        mProblem = '';
        if (!gl || !layers || !layers.texture) { mProblem = 'no texture'; return false; }
        const n = layers.n | 0;
        if (n < 2 || n > MAX_COLORS_COUNT) { mProblem = `invalid layer count ${n}`; return false; }

        const prog = FluidColorLayersPrograms().getProgram(gl, FLUID_COLOR_LAYERS_PROGRAM);
        if (!prog) { mProblem = 'no program'; return false; }

        const useSym = (par.useSymmetry !== false) && !!par.group;
        let geomTex = null;
        let permTex = null;

        if (useSym) {
            if (!isFoldBufferSupported(gl)) { mProblem = 'no fold buffer'; return false; }
            const group = par.group;
            const m = group.getFundDomain().length;
            if (m > MAX_PERM_COUNT) { mProblem = `too many sides (${m})`; return false; }

            const prepArg = Array.isArray(layers.generatorPerms)
                ? {
                    gl, group, fastFoldPlan: par.fastFoldPlan, anchor: par.anchor,
                    generatorPerms: layers.generatorPerms,
                    permSize: n,
                    useOrbit: !!layers.useOrbit,
                }
                : {
                    gl, group, fastFoldPlan: par.fastFoldPlan, anchor: par.anchor,
                    sidePerms: layers.sidePerms || [],
                    permSize: n,
                    useOrbit: !!layers.useOrbit,
                };
            const permUni = mFoldState.prepare(prepArg);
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
            geomTex = fold.geomTex;
            permTex = fold.permTex;
        } else {
            ensureDummyFoldTex(gl);
            geomTex = mDummyGeomTex;
            permTex = mDummyPermTex;
        }

        const opacity = Number.isFinite(opt.opacity) ? opt.opacity : 1;
        enableBlending(gl);
        setViewport(gl, par.canvas);
        prog.bind();
        prog.setUniforms(par.navigatorUni);
        prog.setUniforms(par.renderUni);
        prog.setUniforms({
            uUseFoldBuf:    useSym,
            uFoldGeomBuf:   geomTex,
            uFoldPermBuf:   permTex,
            uTransparency:  1 - opacity,
            uInterpolation: getInterpolationId(opt.interpolation),
            uDataSource:    Number.isInteger(opt.dataSource) ? opt.dataSource : 0,
        });
        prog.setUniforms(fluidColorLayersUniforms(layers));
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        const list = [
            { builder: FluidColorLayersPrograms(), name: FLUID_COLOR_LAYERS_PROGRAM, label: 'Fluid Color Layers', weight: 1, expectedMs: 120 },
        ];
        if (ctx.useFoldGBuffer) {
            list.push(foldProgramSpec('perm24', ctx.foldModeGroup || 'none'));
        }
        return list;
    }

    return {
        render,
        getRequiredPrograms,
        problem: () => mProblem,
    };
}
