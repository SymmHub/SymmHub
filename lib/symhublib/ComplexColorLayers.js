/**
 * ComplexColorLayers.js
 *
 * Infinite-plane subgroup color-symmetric complex-to-ink compositor for
 * VisualizationImage (used by Coupled Multi-Component Ginzburg-Landau).
 *
 * Renders N separated complex fields A_0 .. A_{N-1} (2 <= N <= 24, cosets)
 * packed 2 complex fields per RGBA slice in a WebGL2 TEXTURE_2D_ARRAY
 * (depth = ceil(N / 2)).
 *
 * Uses Perm24FoldState + FoldBuffer.ensurePerm24 so the Fold G-Buffer is
 * deduplicated with VisualizationColorTiles in the same frame, guaranteeing
 * exact subgroup color symmetry across the entire infinite orbifold plane.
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
    packLayerColorsFlat,
    inkCompositeCPU,
    channelColormapUniforms,
    LAYER_COLORING_COLORMAP,
    createDummyFoldTexHelper,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
    FLUID_INK_LIGHT,
    FLUID_INK_MIX,
    FLUID_INK_PRINT,
    FLUID_INK_MODES,
    fluidInkModeId,
    fluidPlacementOf,
    fluidColorLayerAlphas,
    fluidPaperRGBA,
} from './modules.js';

export const COMPLEX_WAVE_CREST        = 'wave crest';
export const COMPLEX_WAVE_BANDS        = 'wave bands';
export const COMPLEX_WAVE_AMPLITUDE    = 'amplitude';
export const COMPLEX_WAVE_PHASE_SHADED = 'phase-shaded';
export const COMPLEX_WAVE_MODES = [
    COMPLEX_WAVE_CREST,
    COMPLEX_WAVE_BANDS,
    COMPLEX_WAVE_AMPLITUDE,
    COMPLEX_WAVE_PHASE_SHADED,
];

export const COMPLEX_COLOR_LAYERS_PROGRAM    = 'complexColorLayers';
export const COMPLEX_COLOR_LAYERS_CM_PROGRAM = 'complexColorLayersColormap';
export const COMPLEX_PHASE_TWIST_PROGRAM     = 'complexPhaseTwist';
export const COMPLEX_PHASE_TWIST_CM_PROGRAM  = 'complexPhaseTwistColormap';

const ColormapShaderFrag = {
    name: 'ColormapsFragments',
    getName: () => 'ColormapsFragments',
    colormap: ColormapFragments.cm_fragment,
};

export function complexWaveModeId(mode) {
    const idx = COMPLEX_WAVE_MODES.indexOf(mode);
    return idx < 0 ? 0 : idx;
}

export function complexColorLayersUniforms(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const sliceCount = Math.max(1, Math.ceil(n / 2));
    const phaseDeg = Number.isFinite(layers.phaseOffset) ? layers.phaseOffset : 0;
    const waveFreq = Number.isFinite(layers.waveFreq) ? Math.max(0.5, layers.waveFreq) : 1.0;
    const waveGain = Number.isFinite(layers.waveGain) ? Math.max(0.05, layers.waveGain) : 1.0;
    return {
        uComplexLayers: layers.texture,
        uLayerCount:    n,
        uSliceCount:    sliceCount,
        uPlacement:     fluidPlacementOf(layers),
        uInkMode:       fluidInkModeId(layers.inks),
        uWaveMode:      complexWaveModeId(layers.waveMode),
        uPhaseOffset:   phaseDeg * (Math.PI / 180),
        uWaveFreq:      waveFreq,
        uWaveGain:      waveGain,
        uPaperColor:    new Float32Array(fluidPaperRGBA(layers.paper)),
        uLayerColors:   packLayerColorsFlat(n, layers.colors),
        uLayerAlpha:    fluidColorLayerAlphas(layers),
    };
}

/**
 * Pure CPU reference mirror of compositeComplexLayers(), delegated to InkCompositor.
 */
export function complexColorCompositeCPU(complexFields, perm, opt = {}) {
    return inkCompositeCPU(complexFields, perm, {
        kind:        'complex',
        placement:   opt.placement,
        inks:        opt.inks,
        waveModeId:  complexWaveModeId(opt.waveMode),
        phaseOffset: opt.phaseOffset,
        waveFreq:    opt.waveFreq,
        gain:        opt.waveGain,
        colors:      opt.colors,
        mask:        opt.mask,
        alphas:      opt.alphas,
        paper:       opt.paper,
    });
}

// ── Shader program builder (lazy singleton) ──────────────────────────────────

let sPrograms = null;

export function ComplexColorLayersPrograms() {
    if (!sPrograms) {
        const baseFrags = [
            { obj: SF, id: 'complex' },
            { obj: SF, id: 'bufferPose' },
            { obj: SF, id: 'texUtils' },
            { obj: SF, id: 'permutations24' },
            { obj: SF, id: 'fieldFrame' },
            { obj: SF, id: 'fieldSample' },
            { obj: SF, id: 'fieldExtract' },
            { obj: SF, id: 'inkComposite' },
        ];
        const cmFrags = [...baseFrags, { obj: ColormapShaderFrag, id: 'colormap' }];
        sPrograms = programBuilder({
            [COMPLEX_COLOR_LAYERS_PROGRAM]: {
                name:    'ComplexColorLayers_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...baseFrags, { obj: SF, id: 'complexColorLayers' }] },
            },
            [COMPLEX_COLOR_LAYERS_CM_PROGRAM]: {
                name:    'ComplexColorLayers_CM_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n#define USE_CHANNEL_COLORMAP 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...cmFrags, { obj: SF, id: 'complexColorLayers' }] },
            },
            [COMPLEX_PHASE_TWIST_PROGRAM]: {
                name:    'ComplexPhaseTwist_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...baseFrags, { obj: SF, id: 'complexPhaseTwist' }] },
            },
            [COMPLEX_PHASE_TWIST_CM_PROGRAM]: {
                name:    'ComplexPhaseTwist_CM_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n#define USE_CHANNEL_COLORMAP 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [...cmFrags, { obj: SF, id: 'complexPhaseTwist' }] },
            },
        }, false);
    }
    return sPrograms;
}

// ── Stateful renderer (one per VisualizationImage instance) ──────────────────

export function createComplexColorLayers() {
    const mFoldState = createPerm24FoldState();
    const mDummyFold = createDummyFoldTexHelper();
    let mProblem = '';

    function render(gl, par, layers, opt = {}) {
        mProblem = '';
        if (!gl || !layers || !layers.texture) { mProblem = 'no texture'; return false; }
        const n = layers.n | 0;
        if (n < 2 || n > MAX_COLORS_COUNT) { mProblem = `invalid layer count ${n}`; return false; }

        const isPhaseTwist = (layers.mode === 'phase-twist');
        const useCm = (layers.layerColoring === LAYER_COLORING_COLORMAP) && !!layers.channelColormaps;
        const progName = isPhaseTwist
            ? (useCm ? COMPLEX_PHASE_TWIST_CM_PROGRAM : COMPLEX_PHASE_TWIST_PROGRAM)
            : (useCm ? COMPLEX_COLOR_LAYERS_CM_PROGRAM : COMPLEX_COLOR_LAYERS_PROGRAM);
        const prog = ComplexColorLayersPrograms().getProgram(gl, progName);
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
        const baseUni = complexColorLayersUniforms(layers);
        if (isPhaseTwist) {
            delete baseUni.uComplexLayers;
            delete baseUni.uSliceCount;
            delete baseUni.uPlacement;
            baseUni.uPhaseField = layers.texture;
            baseUni.uPhaseChannelOffset = (layers.channelOffset | 0) === 1 ? 1 : 0;
            baseUni.uAllowDihedral = !!layers.allowDihedral;
        }
        prog.setUniforms(baseUni);
        if (useCm) prog.setUniforms(channelColormapUniforms(layers));
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        const list = [];
        const mode = ctx.complexColorMode || null;
        const wantCm = ctx.layerColoring === LAYER_COLORING_COLORMAP;
        if (mode === 'phase-twist') {
            list.push({ builder: ComplexColorLayersPrograms(), name: COMPLEX_PHASE_TWIST_PROGRAM, label: 'Complex Phase Twist', weight: 1, expectedMs: 90 });
            if (wantCm) list.push({ builder: ComplexColorLayersPrograms(), name: COMPLEX_PHASE_TWIST_CM_PROGRAM, label: 'Complex Phase Twist (Colormap)', weight: 1, expectedMs: 110 });
        } else if (mode === 'subgroup') {
            list.push({ builder: ComplexColorLayersPrograms(), name: COMPLEX_COLOR_LAYERS_PROGRAM, label: 'Complex Color Layers', weight: 1, expectedMs: 120 });
            if (wantCm) list.push({ builder: ComplexColorLayersPrograms(), name: COMPLEX_COLOR_LAYERS_CM_PROGRAM, label: 'Complex Color Layers (Colormap)', weight: 1, expectedMs: 140 });
        } else {
            list.push(
                { builder: ComplexColorLayersPrograms(), name: COMPLEX_COLOR_LAYERS_PROGRAM, label: 'Complex Color Layers', weight: 1, expectedMs: 120 },
                { builder: ComplexColorLayersPrograms(), name: COMPLEX_PHASE_TWIST_PROGRAM,  label: 'Complex Phase Twist',  weight: 1, expectedMs: 90 },
            );
            if (wantCm) {
                list.push(
                    { builder: ComplexColorLayersPrograms(), name: COMPLEX_COLOR_LAYERS_CM_PROGRAM, label: 'Complex Color Layers (Colormap)', weight: 1, expectedMs: 140 },
                    { builder: ComplexColorLayersPrograms(), name: COMPLEX_PHASE_TWIST_CM_PROGRAM,  label: 'Complex Phase Twist (Colormap)',  weight: 1, expectedMs: 110 },
                );
            }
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

export { FLUID_INK_LIGHT, FLUID_INK_MIX, FLUID_INK_PRINT, FLUID_INK_MODES };
