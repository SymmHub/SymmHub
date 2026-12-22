/**
 * gray_scott_programs.js
 *
 * GPU shader program definitions for the Gray-Scott reaction-diffusion simulation.
 * Follows the same pattern as sympix_programs.js / Sympix_programs.
 *
 * Exports:
 *   GS_programs  — programBuilder result; call GS_programs.getProgram(gl, name)
 *   gsFragments  — fragment list for initFragments() in Gray-Scott workers
 */

import {
    GrayScottFragments as GS,
    ShaderFragments    as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragGsSimulation      = { obj: GS, id: 'grayScottShader' };
const fragGsNoise1          = { obj: GS, id: 'gsNoise1Shader' };
const fragGS_common         = { obj: GS, id: 'GS_common' };
const fragGS_foldLut        = { obj: GS, id: 'GS_foldLut' };
const fragGS_stepULayers    = { obj: GS, id: 'GS_stepULayers' };
const fragGS_stepVLayers    = { obj: GS, id: 'GS_stepVLayers' };
const fragGS_symULayers     = { obj: GS, id: 'GS_symULayers' };
const fragGS_symVLayers     = { obj: GS, id: 'GS_symVLayers' };
const fragGS_symUDirect     = { obj: GS, id: 'GS_symULayersDirect' };
const fragGS_symVDirect     = { obj: GS, id: 'GS_symVLayersDirect' };
const fragGS_initCommon     = { obj: GS, id: 'GS_initCommon' };
const fragGS_initULayers    = { obj: GS, id: 'GS_initULayers' };
const fragGS_initVLayers    = { obj: GS, id: 'GS_initVLayers' };
const fragGS_splatULayer    = { obj: GS, id: 'GS_splatULayer' };
const fragGS_splatVLayer    = { obj: GS, id: 'GS_splatVLayer' };
const fragGS_previewComp    = { obj: GS, id: 'GS_previewComposite' };
const fragGS_diagnostics    = { obj: GS, id: 'GS_diagnostics' };
const fragGS_stepPhase      = { obj: GS, id: 'GS_stepPhaseTwist' };
const fragGS_symPhase       = { obj: GS, id: 'GS_symPhaseTwist' };
const fragGS_symPhaseDirect = { obj: GS, id: 'GS_symPhaseTwistDirect' };
const fragGS_initPhase      = { obj: GS, id: 'GS_initPhaseTwist' };
const fragGS_splatPhase     = { obj: GS, id: 'GS_splatPhaseTwist' };
const fragGS_previewPhase   = { obj: GS, id: 'GS_previewPhaseTwist' };
const fragGS_diagPhase      = { obj: GS, id: 'GS_diagnosticsPhaseTwist' };

const fragSdf2d            = { obj: SF, id: 'sdf2d' };
const fragUtils            = { obj: SF, id: 'utils' };
const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragAddNoise         = { obj: SF, id: 'addNoiseShader' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const gsFragments = [
    fragGsSimulation,
    fragGsNoise1,
    fragGS_common,
    fragGS_foldLut,
    fragGS_stepULayers,
    fragGS_stepVLayers,
    fragGS_symULayers,
    fragGS_symVLayers,
    fragGS_symUDirect,
    fragGS_symVDirect,
    fragGS_initCommon,
    fragGS_initULayers,
    fragGS_initVLayers,
    fragGS_splatULayer,
    fragGS_splatVLayer,
    fragGS_previewComp,
    fragGS_diagnostics,
    fragGS_stepPhase,
    fragGS_symPhase,
    fragGS_symPhaseDirect,
    fragGS_initPhase,
    fragGS_splatPhase,
    fragGS_previewPhase,
    fragGS_diagPhase,
    fragBaseVertex,
    fragSimplexNoise,
    fragSdf2d,
    fragUtils,
    fragIsplane,
    fragInversiveSampler,
    fragPermutations24,
    fragSymSampler,
    fragAddNoise,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program compositions ──────────────────────────────────────────────────────

const progGsSimulation = {
    name: 'GsSimulation',
    vs: baseVertexShader,
    fs: { frags: [fragSdf2d, fragGsSimulation] },
};

const progGsNoise1 = {
    name: 'GsNoise1',
    vs: baseVertexShader,
    fs: { frags: [fragSimplexNoise, fragGsNoise1] },
};

const progSymSampler = {
    name: 'SymSampler',
    vs: baseVertexShader,
    fs: { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
};

const progSymNoise = {
    name: 'SymNoise',
    vs: baseVertexShader,
    fs: { frags: [fragUtils, fragIsplane, fragInversiveSampler, fragSimplexNoise, fragAddNoise] },
};

// ── Program registry ─────────────────────────────────────────────────────────

const gsPrograms = {
    gsSimulation: progGsSimulation,
    gsNoise1:     progGsNoise1,
    symSampler:   progSymSampler,
    symNoise:     progSymNoise,

    gsFoldLut: {
        name:    'GS_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGS_common, fragGS_foldLut] },
    },
    gsStepULayers: {
        name: 'GS_stepULayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSdf2d, fragGS_common, fragGS_stepULayers] },
    },
    gsStepVLayers: {
        name: 'GS_stepVLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSdf2d, fragGS_common, fragGS_stepVLayers] },
    },
    gsSymULayers: {
        name: 'GS_symULayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_common, fragGS_symULayers] },
    },
    gsSymVLayers: {
        name:    'GS_symVLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragGS_common, fragGS_symVLayers] },
    },
    gsSymULayersDirect: {
        name: 'GS_symULayersDirect',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragGS_common, fragGS_symUDirect] },
    },
    gsSymVLayersDirect: {
        name:    'GS_symVLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGS_common, fragGS_symVDirect] },
    },
    gsInitULayers: {
        name: 'GS_initULayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragGS_initCommon, fragGS_initULayers] },
    },
    gsInitVLayers: {
        name: 'GS_initVLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragGS_initCommon, fragGS_initVLayers] },
    },
    gsSplatULayer: {
        name: 'GS_splatULayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_splatULayer] },
    },
    gsSplatVLayer: {
        name: 'GS_splatVLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_splatVLayer] },
    },
    gsPreviewComposite: {
        name: 'GS_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_previewComp] },
    },
    gsDiagnostics: {
        name: 'GS_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_diagnostics] },
    },
    gsStepPhaseTwist: {
        name: 'GS_stepPhaseTwist',
        vs:   baseVertexShader,
        fs:   { frags: [fragSdf2d, fragGS_common, fragGS_stepPhase] },
    },
    gsSymPhaseTwist: {
        name:    'GS_symPhaseTwist',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragGS_common, fragGS_symPhase] },
    },
    gsSymPhaseTwistDirect: {
        name:    'GS_symPhaseTwistDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGS_common, fragGS_symPhaseDirect] },
    },
    gsInitPhaseTwist: {
        name: 'GS_initPhaseTwist',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragGS_initCommon, fragGS_initPhase] },
    },
    gsSplatPhaseTwist: {
        name: 'GS_splatPhaseTwist',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_splatPhase] },
    },
    gsPreviewPhaseTwist: {
        name: 'GS_previewPhaseTwist',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_previewPhase] },
    },
    gsDiagnosticsPhaseTwist: {
        name: 'GS_diagnosticsPhaseTwist',
        vs:   baseVertexShader,
        fs:   { frags: [fragGS_diagPhase] },
    },
};

export const GS_programs = programBuilder(gsPrograms, /* compileAll = */ false);
