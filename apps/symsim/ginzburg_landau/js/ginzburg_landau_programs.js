/**
 * ginzburg_landau_programs.js
 *
 * GPU shader program definitions for the Ginzburg-Landau simulation workers
 * (scalar orbifold CGLE + Coupled Multi-Component S_N color-symmetric CGLE).
 *
 * Exports:
 *   GL_programs  — programBuilder result; call GL_programs.getProgram(gl, name)
 *   gsFragments  — fragment list for initFragments() in Ginzburg-Landau workers
 */

import {
    GinzburgLandauFragments as GLF,
    ShaderFragments         as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragGL_common           = { obj: GLF, id: 'GL_common' };
const fragGL_utils            = { obj: GLF, id: 'GL_utils' };
const fragGL_reset            = { obj: GLF, id: 'GL_reset' };
const fragGL_step             = { obj: GLF, id: 'GL_step' };
const fragGL_foldLut          = { obj: GLF, id: 'GL_foldLut' };
const fragGL_stepLayers       = { obj: GLF, id: 'GL_stepLayers' };
const fragGL_symLayers        = { obj: GLF, id: 'GL_symLayers' };
const fragGL_symLayersDirect  = { obj: GLF, id: 'GL_symLayersDirect' };
const fragGL_symScalar        = { obj: GLF, id: 'GL_symScalar' };
const fragGL_initLayers       = { obj: GLF, id: 'GL_initLayers' };
const fragGL_previewComposite = { obj: GLF, id: 'GL_previewComposite' };
const fragGL_diagnostics      = { obj: GLF, id: 'GL_diagnostics' };
const fragGL_splatLayer       = { obj: GLF, id: 'GL_splatLayer' };
const fragGL_splatScalar      = { obj: GLF, id: 'GL_splatScalar' };

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragUtils            = { obj: SF, id: 'utils' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };
const fragAddNoise         = { obj: SF, id: 'addNoiseShader' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const gsFragments = [
    fragGL_common,
    fragGL_utils,
    fragGL_reset,
    fragGL_step,
    fragGL_foldLut,
    fragGL_stepLayers,
    fragGL_symLayers,
    fragGL_symLayersDirect,
    fragGL_symScalar,
    fragGL_initLayers,
    fragGL_previewComposite,
    fragGL_diagnostics,
    fragGL_splatLayer,
    fragGL_splatScalar,
    fragBaseVertex,
    fragSimplexNoise,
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

const glPrograms = {
    glReset: {
        name: 'GL_reset',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_utils, fragGL_reset] },
    },
    glStep: {
        name: 'GL_step',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_common, fragGL_step] },
    },
    symSampler: {
        name: 'SymSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
    symNoise: {
        name: 'SymNoise',
        vs:   baseVertexShader,
        fs:   { frags: [fragUtils, fragIsplane, fragInversiveSampler, fragSimplexNoise, fragAddNoise] },
    },
    glSymScalar: {
        name: 'GL_symScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGL_common, fragGL_symScalar] },
    },
    glFoldLut: {
        name:    'GL_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGL_common, fragGL_foldLut] },
    },
    glStepLayers: {
        name: 'GL_stepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_common, fragGL_stepLayers] },
    },
    glSymLayers: {
        name:    'GL_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragGL_common, fragGL_symLayers] },
    },
    glSymLayersDirect: {
        name:    'GL_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragGL_common, fragGL_symLayersDirect] },
    },
    glInitLayers: {
        name: 'GL_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_utils, fragSimplexNoise, fragGL_initLayers] },
    },
    glPreviewComposite: {
        name: 'GL_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_previewComposite] },
    },
    glDiagnostics: {
        name: 'GL_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_diagnostics] },
    },
    glSplatLayer: {
        name: 'GL_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_splatLayer] },
    },
    glSplatScalar: {
        name: 'GL_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragGL_splatScalar] },
    },
};

export const GL_programs = programBuilder(glPrograms, /* compileAll = */ false);
