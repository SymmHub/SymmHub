/**
 * cahn_hillard_programs.js
 *
 * GPU shader program definitions for Multi-Phase & Non-Reciprocal Cahn-Hilliard.
 *
 * Exports:
 *   CH_programs  — programBuilder result; call CH_programs.getProgram(gl, name)
 *   chFragments  — fragment list passed to initFragments() before compilation
 */

import {
    CahnHillardFragments as CH,
    ShaderFragments      as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

const fragCH_common      = { obj: CH, id: 'CH_common' };
const fragCH_foldLut     = { obj: CH, id: 'CH_foldLut' };
const fragCH_muScalar    = { obj: CH, id: 'CH_muScalar' };
const fragCH_stepScalar  = { obj: CH, id: 'CH_stepScalar' };
const fragCH_initScalar  = { obj: CH, id: 'CH_initScalar' };
const fragCH_muLayers    = { obj: CH, id: 'CH_muLayers' };
const fragCH_stepLayers  = { obj: CH, id: 'CH_stepLayers' };
const fragCH_symLayers   = { obj: CH, id: 'CH_symLayers' };
const fragCH_symDirect   = { obj: CH, id: 'CH_symLayersDirect' };
const fragCH_initLayers  = { obj: CH, id: 'CH_initLayers' };
const fragCH_splatLayer  = { obj: CH, id: 'CH_splatLayer' };
const fragCH_splatScalar = { obj: CH, id: 'CH_splatScalar' };
const fragCH_previewComp = { obj: CH, id: 'CH_previewComposite' };
const fragCH_diagnostics = { obj: CH, id: 'CH_diagnostics' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const chFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragPermutations24,
    fragSymSampler,
    fragCH_common,
    fragCH_foldLut,
    fragCH_muScalar,
    fragCH_stepScalar,
    fragCH_initScalar,
    fragCH_muLayers,
    fragCH_stepLayers,
    fragCH_symLayers,
    fragCH_symDirect,
    fragCH_initLayers,
    fragCH_splatLayer,
    fragCH_splatScalar,
    fragCH_previewComp,
    fragCH_diagnostics,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program registry ─────────────────────────────────────────────────────────

const chPrograms = {
    symSampler: {
        name: 'CH_symSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
    chFoldLut: {
        name:    'CH_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragCH_common, fragCH_foldLut] },
    },
    chMuScalar: {
        name: 'CH_muScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_common, fragCH_muScalar] },
    },
    chStepScalar: {
        name: 'CH_stepScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_common, fragCH_stepScalar] },
    },
    chInitScalar: {
        name: 'CH_initScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragCH_initScalar] },
    },
    chMuLayers: {
        name: 'CH_muLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_common, fragCH_muLayers] },
    },
    chStepLayers: {
        name: 'CH_stepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_common, fragCH_stepLayers] },
    },
    chSymLayers: {
        name:    'CH_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragCH_common, fragCH_symLayers] },
    },
    chSymLayersDirect: {
        name:    'CH_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragCH_common, fragCH_symDirect] },
    },
    chInitLayers: {
        name: 'CH_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragCH_initLayers] },
    },
    chSplatLayer: {
        name: 'CH_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_splatLayer] },
    },
    chSplatScalar: {
        name: 'CH_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_splatScalar] },
    },
    chPreviewComposite: {
        name: 'CH_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_previewComp] },
    },
    chDiagnostics: {
        name: 'CH_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragCH_diagnostics] },
    },
};

export const CH_programs = programBuilder(chPrograms, /* compileAll = */ false);
