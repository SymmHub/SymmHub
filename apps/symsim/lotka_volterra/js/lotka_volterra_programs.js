/**
 * lotka_volterra_programs.js
 *
 * GPU shader program definitions for Cyclic Competition / Generalized Lotka-Volterra.
 *
 * Exports:
 *   LV_programs  — programBuilder result; call LV_programs.getProgram(gl, name)
 *   lvFragments  — fragment list passed to initFragments() before compilation
 */

import {
    LotkaVolterraFragments as LV,
    ShaderFragments        as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

const fragLV_common      = { obj: LV, id: 'LV_common' };
const fragLV_foldLut     = { obj: LV, id: 'LV_foldLut' };
const fragLV_stepScalar  = { obj: LV, id: 'LV_stepScalar' };
const fragLV_initScalar  = { obj: LV, id: 'LV_initScalar' };
const fragLV_stepLayers  = { obj: LV, id: 'LV_stepLayers' };
const fragLV_symLayers   = { obj: LV, id: 'LV_symLayers' };
const fragLV_symDirect   = { obj: LV, id: 'LV_symLayersDirect' };
const fragLV_initLayers  = { obj: LV, id: 'LV_initLayers' };
const fragLV_splatLayer  = { obj: LV, id: 'LV_splatLayer' };
const fragLV_splatScalar = { obj: LV, id: 'LV_splatScalar' };
const fragLV_previewComp = { obj: LV, id: 'LV_previewComposite' };
const fragLV_diagnostics = { obj: LV, id: 'LV_diagnostics' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const lvFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragPermutations24,
    fragSymSampler,
    fragLV_common,
    fragLV_foldLut,
    fragLV_stepScalar,
    fragLV_initScalar,
    fragLV_stepLayers,
    fragLV_symLayers,
    fragLV_symDirect,
    fragLV_initLayers,
    fragLV_splatLayer,
    fragLV_splatScalar,
    fragLV_previewComp,
    fragLV_diagnostics,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program registry ─────────────────────────────────────────────────────────

const lvPrograms = {
    symSampler: {
        name: 'LV_symSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
    lvFoldLut: {
        name:    'LV_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragLV_common, fragLV_foldLut] },
    },
    lvStepScalar: {
        name: 'LV_stepScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_common, fragLV_stepScalar] },
    },
    lvInitScalar: {
        name: 'LV_initScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragLV_initScalar] },
    },
    lvStepLayers: {
        name: 'LV_stepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_common, fragLV_stepLayers] },
    },
    lvSymLayers: {
        name:    'LV_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragLV_common, fragLV_symLayers] },
    },
    lvSymLayersDirect: {
        name:    'LV_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragLV_common, fragLV_symDirect] },
    },
    lvInitLayers: {
        name: 'LV_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragLV_initLayers] },
    },
    lvSplatLayer: {
        name: 'LV_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_splatLayer] },
    },
    lvSplatScalar: {
        name: 'LV_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_splatScalar] },
    },
    lvPreviewComposite: {
        name: 'LV_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_previewComp] },
    },
    lvDiagnostics: {
        name: 'LV_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragLV_diagnostics] },
    },
};

export const LV_programs = programBuilder(lvPrograms, /* compileAll = */ false);
