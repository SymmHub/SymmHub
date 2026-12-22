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

export const COMPLEX_COLOR_LAYERS_PROGRAM = 'complexColorLayers';
export const COMPLEX_PHASE_TWIST_PROGRAM  = 'complexPhaseTwist';

export function complexWaveModeId(mode) {
    const idx = COMPLEX_WAVE_MODES.indexOf(mode);
    return idx < 0 ? 0 : idx;
}

export function complexColorLayersUniforms(layers) {
    const n = Math.min(Math.max(0, (layers && layers.n) | 0), MAX_COLORS_COUNT);
    const sliceCount = Math.max(1, Math.ceil(n / 2));
    const colors = new Float32Array(3 * MAX_COLORS_COUNT);
    const def = defaultLayerColors(Math.max(1, n));
    for (let c = 0; c < n; c++) {
        const col = (Array.isArray(layers.colors) && layers.colors[c]) || def[c];
        colors[3 * c]     = +col[0] || 0;
        colors[3 * c + 1] = +col[1] || 0;
        colors[3 * c + 2] = +col[2] || 0;
    }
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
        uLayerColors:   colors,
        uLayerAlpha:    fluidColorLayerAlphas(layers),
    };
}

/**
 * Pure CPU reference mirror of compositeComplexLayers() in complexColorLayers.glsl.mjs.
 * `complexFields` is an array of N pairs `[re, im]`.
 */
export function complexColorCompositeCPU(complexFields, perm, opt = {}) {
    const n = complexFields.length;
    const placement = ((opt.placement | 0) % n + n) % n;
    const swap = (c) => (c === 0 ? placement : (c === placement ? 0 : c));
    const inkId = fluidInkModeId(opt.inks);
    const waveId = complexWaveModeId(opt.waveMode);
    const phaseRad = (Number.isFinite(opt.phaseOffset) ? opt.phaseOffset : 0) * (Math.PI / 180);
    const waveFreq = Number.isFinite(opt.waveFreq) ? Math.max(0.5, opt.waveFreq) : 1.0;
    const waveGain = Number.isFinite(opt.waveGain) ? Math.max(0.05, opt.waveGain) : 1.0;
    const colors = opt.colors || defaultLayerColors(Math.max(1, n));
    const alphas = fluidColorLayerAlphas({ n, mask: opt.mask, alphas: opt.alphas });
    const paper = fluidPaperRGBA(opt.paper);

    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const lightSum = [0, 0, 0];
    const mixSum = [0, 0, 0];
    const terrColorSum = [0, 0, 0];
    const printFilt = [1, 1, 1];
    let weightSum = 0;
    let terrWeight = 0;
    let oneMinusA = 1;

    const cs = Math.cos(phaseRad);
    const sn = Math.sin(phaseRad);

    for (let j = 0; j < n; j++) {
        const rawC = Array.isArray(perm) && j < perm.length ? perm[j] : j;
        const c = swap(rawC);
        const alphaC = alphas[c] || 0;
        if (alphaC <= 1e-5) continue;

        const z = complexFields[j] || [0, 0];
        const zx = +z[0] || 0;
        const zy = +z[1] || 0;
        const amp2 = zx * zx + zy * zy;
        const r = Math.sqrt(amp2);
        if (r <= 1e-6) continue;

        const phi = Math.atan2(zy, zx);
        const cPhase = Math.cos(waveFreq * phi + phaseRad);
        const shade = 0.55 + 0.45 * cPhase;
        const ink = colors[c] || [1, 1, 1];

        if (waveId === 3) {
            const a = clamp01(r * waveGain) * alphaC;
            if (a <= 1e-5) continue;
            const w = amp2 * alphaC;
            oneMinusA *= (1 - a);
            if (inkId === 0) {
                for (let k = 0; k < 3; k++) lightSum[k] += a * ink[k] * shade;
            } else if (inkId === 1) {
                for (let k = 0; k < 3; k++) terrColorSum[k] += w * ink[k] * shade;
                terrWeight += w;
            } else {
                const pStrength = clamp01(a * (0.35 + 0.65 * shade));
                for (let k = 0; k < 3; k++) printFilt[k] *= (1 - pStrength * (1 - ink[k]));
            }
        } else {
            let dens = 0;
            if (waveId === 2) {
                dens = clamp01(r * waveGain);
            } else if (waveId === 1) {
                dens = clamp01(r * (0.5 + 0.5 * cPhase) * waveGain);
            } else {
                const reRot = zx * cs - zy * sn;
                dens = clamp01(0.5 * (r + reRot) * waveGain);
            }
            const a = dens * alphaC;
            if (a <= 1e-5) continue;
            oneMinusA *= (1 - a);

            if (inkId === 0) {
                for (let k = 0; k < 3; k++) lightSum[k] += a * ink[k];
            } else if (inkId === 1) {
                for (let k = 0; k < 3; k++) mixSum[k] += a * ink[k];
                weightSum += a;
            } else {
                for (let k = 0; k < 3; k++) printFilt[k] *= (1 - a * (1 - ink[k]));
            }
        }
    }

    const cov = clamp01(1 - oneMinusA);

    if (inkId === 0) {
        return [
            clamp01(lightSum[0] / (1 + 0.25 * lightSum[0])),
            clamp01(lightSum[1] / (1 + 0.25 * lightSum[1])),
            clamp01(lightSum[2] / (1 + 0.25 * lightSum[2])),
            cov,
        ];
    }

    if (inkId === 1) {
        const avg = (waveId === 3)
            ? (terrWeight > 1e-6 ? terrColorSum.map(v => v / terrWeight) : [0, 0, 0])
            : (weightSum  > 1e-6 ? mixSum.map(v => v / weightSum)        : [0, 0, 0]);
        if (paper[3] > 0.001) {
            return [
                (paper[0] * (1 - cov) + avg[0] * cov) * paper[3],
                (paper[1] * (1 - cov) + avg[1] * cov) * paper[3],
                (paper[2] * (1 - cov) + avg[2] * cov) * paper[3],
                paper[3],
            ];
        }
        return [avg[0] * cov, avg[1] * cov, avg[2] * cov, cov];
    }

    const pRgb = paper[3] > 0.001 ? [paper[0], paper[1], paper[2]] : [1, 1, 1];
    const printed = [pRgb[0] * printFilt[0], pRgb[1] * printFilt[1], pRgb[2] * printFilt[2]];
    if (paper[3] > 0.001) {
        return [printed[0] * paper[3], printed[1] * paper[3], printed[2] * paper[3], paper[3]];
    }
    return [printed[0] * cov, printed[1] * cov, printed[2] * cov, cov];
}

// ── Shader program builder (lazy singleton) ──────────────────────────────────

let sPrograms = null;

export function ComplexColorLayersPrograms() {
    if (!sPrograms) {
        sPrograms = programBuilder({
            [COMPLEX_COLOR_LAYERS_PROGRAM]: {
                name:    'ComplexColorLayers_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: SF, id: 'permutations24' },
                    { obj: SF, id: 'complexColorLayers' },
                ] },
            },
            [COMPLEX_PHASE_TWIST_PROGRAM]: {
                name:    'ComplexPhaseTwist_GBuf',
                defines: '#define USE_GLOBAL_UPERM 1\n#define USE_FOLD_GBUFFER 1\n',
                vs: { frags: [{ obj: SF, id: 'canvasVertexShader' }] },
                fs: { frags: [
                    { obj: SF, id: 'complex' },
                    { obj: SF, id: 'bufferPose' },
                    { obj: SF, id: 'texUtils' },
                    { obj: SF, id: 'permutations24' },
                    { obj: SF, id: 'complexPhaseTwist' },
                ] },
            },
        }, false);
    }
    return sPrograms;
}

// ── Stateful renderer (one per VisualizationImage instance) ──────────────────

export function createComplexColorLayers() {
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

        const isPhaseTwist = (layers.mode === 'phase-twist');
        const progName = isPhaseTwist ? COMPLEX_PHASE_TWIST_PROGRAM : COMPLEX_COLOR_LAYERS_PROGRAM;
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
        prog.blit(null);
        return true;
    }

    function getRequiredPrograms(ctx = {}) {
        const list = [
            { builder: ComplexColorLayersPrograms(), name: COMPLEX_COLOR_LAYERS_PROGRAM, label: 'Complex Color Layers', weight: 1, expectedMs: 120 },
            { builder: ComplexColorLayersPrograms(), name: COMPLEX_PHASE_TWIST_PROGRAM,  label: 'Complex Phase Twist',  weight: 1, expectedMs: 90 },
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

export { FLUID_INK_LIGHT, FLUID_INK_MIX, FLUID_INK_PRINT, FLUID_INK_MODES };
