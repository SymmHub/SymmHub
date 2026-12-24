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
    ColormapFragments,
    programBuilder,
    setViewport,
    enableBlending,
    getInterpolationId,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
    createPerm24FoldState,
    defaultLayerColors,
    placementOfIndex,
    computeLayerAlphas,
    normalizePaperRGBA,
    packLayerColorsFlat,
    INK_LIGHT,
    INK_MIX,
    INK_PRINT,
    INK_MODES,
    inkModeId,
    inkCompositeCPU,
    channelColormapUniforms,
    LAYER_COLORING_COLORMAP,
    createDummyFoldTexHelper,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
} from './modules.js';

const MYNAME = 'FluidColorLayers';

export const FLUID_INK_LIGHT  = INK_LIGHT;
export const FLUID_INK_MIX    = INK_MIX;
export const FLUID_INK_PRINT  = INK_PRINT;
export const FLUID_INK_MODES  = INK_MODES;

export const FLUID_COLOR_LAYERS_PROGRAM    = 'fluidColorLayers';
export const FLUID_COLOR_LAYERS_CM_PROGRAM = 'fluidColorLayersColormap';

const ColormapShaderFrag = {
    name: 'ColormapsFragments',
    getName: () => 'ColormapsFragments',
    colormap: ColormapFragments.cm_fragment,
};

export function fluidInkModeId(mode) {
    return inkModeId(mode);
}

export function fluidPlacementOf(layers) {
    const n = (layers && layers.n) | 0;
    return placementOfIndex(layers && layers.placement, n);
}

export function fluidColorLayerAlphas(layers) {
    return computeLayerAlphas(layers);
}

export function fluidPaperRGBA(paper) {
    return normalizePaperRGBA(paper, [0, 0, 0, 0]);
}

export function fluidColorLayersUniforms(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const sliceCount = Math.max(1, Math.ceil(n / 4));
    const rawGain = layers && Number(layers.valueGain);
    const valueGain = (Number.isFinite(rawGain) && rawGain > 0) ? rawGain : 1.0;
    return {
        uDyeLayers:   layers.texture,
        uLayerCount:  n,
        uSliceCount:  sliceCount,
        uPlacement:   fluidPlacementOf(layers),
        uInkMode:     fluidInkModeId(layers.inks),
        uValueGain:   valueGain,
        uPaperColor:  new Float32Array(fluidPaperRGBA(layers.paper)),
        uLayerColors: packLayerColorsFlat(n, layers.colors),
        uLayerAlpha:  fluidColorLayerAlphas(layers),
    };
}

/**
 * Pure CPU reference mirror of compositeFluidLayers(), delegated to InkCompositor.
 */
export function fluidColorCompositeCPU(concentrations, perm, opt = {}) {
    return inkCompositeCPU(concentrations, perm, {
        kind:      'scalar',
        placement: opt.placement,
        inks:      opt.inks,
        colors:    opt.colors,
        mask:      opt.mask,
        alphas:    opt.alphas,
        paper:     opt.paper,
        gain:      opt.valueGain,
    });
}

// ── Shader program builder ───────────────────────────────────────────────────

let sPrograms = null;

export function FluidColorLayersPrograms() {
    if (!sPrograms) {
        const baseFrags = [
            { obj: SF, id: 'complex' },
            { obj: SF, id: 'bufferPose' },
            { obj: SF, id: 'texUtils' },
            { obj: SF, id: 'permutations24' },
            { obj: SF, id: 'fieldFrame' },
            { obj: SF, id: 'fieldSample' },
            { obj: SF, id: 'inkComposite' },
        ];
        sPrograms = programBuilder({
            [FLUID_COLOR_LAYERS_PROGRAM]: {
                name:    'FluidColorLayers_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...baseFrags, { obj: SF, id: 'fluidColorLayers' }] },
            },
            [FLUID_COLOR_LAYERS_CM_PROGRAM]: {
                name:    'FluidColorLayers_CM_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n#define USE_CHANNEL_COLORMAP 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...baseFrags, { obj: ColormapShaderFrag, id: 'colormap' }, { obj: SF, id: 'fluidColorLayers' }] },
            },
        }, false);
    }
    return sPrograms;
}

// ── Stateful renderer (one per VisualizationImage instance) ──────────────────

export function createFluidColorLayers() {
    const mFoldState = createPerm24FoldState();
    const mDummyFold = createDummyFoldTexHelper();
    let mProblem = '';

    function render(gl, par, layers, opt = {}) {
        mProblem = '';
        if (!gl || !layers || !layers.texture) { mProblem = 'no texture'; return false; }
        const n = layers.n | 0;
        if (n < 2 || n > MAX_COLORS_COUNT) { mProblem = `invalid layer count ${n}`; return false; }

        const useCm = (layers.layerColoring === LAYER_COLORING_COLORMAP) && !!layers.channelColormaps;
        const progName = useCm ? FLUID_COLOR_LAYERS_CM_PROGRAM : FLUID_COLOR_LAYERS_PROGRAM;
        const prog = FluidColorLayersPrograms().getProgram(gl, progName);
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
                    useOrbit: false,
                }
                : {
                    gl, group, fastFoldPlan: par.fastFoldPlan, anchor: par.anchor,
                    sidePerms: layers.sidePerms || [],
                    permSize: n,
                    useOrbit: false,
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
            const d = mDummyFold.ensure(gl);
            geomTex = d.geomTex;
            permTex = d.permTex;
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
        if (useCm) prog.setUniforms(channelColormapUniforms(layers));
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        const list = [
            { builder: FluidColorLayersPrograms(), name: FLUID_COLOR_LAYERS_PROGRAM, label: 'Fluid Color Layers', weight: 1, expectedMs: 120 },
        ];
        if (ctx.layerColoring === LAYER_COLORING_COLORMAP) {
            list.push({ builder: FluidColorLayersPrograms(), name: FLUID_COLOR_LAYERS_CM_PROGRAM, label: 'Fluid Color Layers (Colormap)', weight: 1, expectedMs: 140 });
        }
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
