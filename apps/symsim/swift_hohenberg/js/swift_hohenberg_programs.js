/**
 * swift_hohenberg_programs.js
 *
 * GPU shader program definitions for Swift-Hohenberg & Phase-Field Crystal
 * (multi-component S_N, compact 1-buffer signed Z_2, conserved PFC,
 * Lifshitz-Petrich dual-scale quasicrystals, and G-invariant r(p) modulation).
 *
 * Exports:
 *   SH_programs  — programBuilder result; call SH_programs.getProgram(gl, name)
 *   shFragments  — fragment list passed to initFragments() before compilation
 */

import {
    SwiftHohenbergFragments as SH,
    ShaderFragments         as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

const fragSH_common        = { obj: SH, id: 'SH_common' };
const fragSH_foldLut       = { obj: SH, id: 'SH_foldLut' };
const fragSH_opLayers      = { obj: SH, id: 'SH_opLayers' };
const fragSH_stepLayers    = { obj: SH, id: 'SH_stepLayers' };
const fragSH_pfcMuLayers   = { obj: SH, id: 'SH_pfcMuLayers' };
const fragSH_pfcStepLayers = { obj: SH, id: 'SH_pfcStepLayers' };
const fragSH_opScalar      = { obj: SH, id: 'SH_opScalar' };
const fragSH_stepScalar    = { obj: SH, id: 'SH_stepScalar' };
const fragSH_pfcMuScalar   = { obj: SH, id: 'SH_pfcMuScalar' };
const fragSH_pfcStepScalar = { obj: SH, id: 'SH_pfcStepScalar' };
const fragSH_initScalar    = { obj: SH, id: 'SH_initScalar' };
const fragSH_opZ2          = { obj: SH, id: 'SH_opSignedZ2' };
const fragSH_stepZ2        = { obj: SH, id: 'SH_stepSignedZ2' };
const fragSH_pfcMuZ2       = { obj: SH, id: 'SH_pfcMuSignedZ2' };
const fragSH_pfcStepZ2     = { obj: SH, id: 'SH_pfcStepSignedZ2' };
const fragSH_symZ2         = { obj: SH, id: 'SH_symSignedZ2' };
const fragSH_symZ2Direct   = { obj: SH, id: 'SH_symSignedZ2Direct' };
const fragSH_splatZ2       = { obj: SH, id: 'SH_splatSignedZ2' };
const fragSH_previewZ2     = { obj: SH, id: 'SH_previewSignedZ2' };
const fragSH_symLayers     = { obj: SH, id: 'SH_symLayers' };
const fragSH_symDirect     = { obj: SH, id: 'SH_symLayersDirect' };
const fragSH_initLayers    = { obj: SH, id: 'SH_initLayers' };
const fragSH_splatLayer    = { obj: SH, id: 'SH_splatLayer' };
const fragSH_splatScalar   = { obj: SH, id: 'SH_splatScalar' };
const fragSH_previewComp   = { obj: SH, id: 'SH_previewComposite' };
const fragSH_diagnostics   = { obj: SH, id: 'SH_diagnostics' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const shFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragPermutations24,
    fragSymSampler,
    fragSH_common,
    fragSH_foldLut,
    fragSH_opLayers,
    fragSH_stepLayers,
    fragSH_pfcMuLayers,
    fragSH_pfcStepLayers,
    fragSH_opScalar,
    fragSH_stepScalar,
    fragSH_pfcMuScalar,
    fragSH_pfcStepScalar,
    fragSH_initScalar,
    fragSH_opZ2,
    fragSH_stepZ2,
    fragSH_pfcMuZ2,
    fragSH_pfcStepZ2,
    fragSH_symZ2,
    fragSH_symZ2Direct,
    fragSH_splatZ2,
    fragSH_previewZ2,
    fragSH_symLayers,
    fragSH_symDirect,
    fragSH_initLayers,
    fragSH_splatLayer,
    fragSH_splatScalar,
    fragSH_previewComp,
    fragSH_diagnostics,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program registry ─────────────────────────────────────────────────────────

const shPrograms = {
    symSampler: {
        name: 'SH_symSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
    shFoldLut: {
        name:    'SH_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragSH_common, fragSH_foldLut] },
    },
    shOpScalar: {
        name: 'SH_opScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_opScalar] },
    },
    shStepScalar: {
        name: 'SH_stepScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_stepScalar] },
    },
    shPfcMuScalar: {
        name: 'SH_pfcMuScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcMuScalar] },
    },
    shPfcStepScalar: {
        name: 'SH_pfcStepScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcStepScalar] },
    },
    shInitScalar: {
        name: 'SH_initScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragSH_initScalar] },
    },
    shOpLayers: {
        name: 'SH_opLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_opLayers] },
    },
    shStepLayers: {
        name: 'SH_stepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_stepLayers] },
    },
    shPfcMuLayers: {
        name: 'SH_pfcMuLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcMuLayers] },
    },
    shPfcStepLayers: {
        name: 'SH_pfcStepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcStepLayers] },
    },
    shSymLayers: {
        name:    'SH_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragSH_common, fragSH_symLayers] },
    },
    shSymLayersDirect: {
        name:    'SH_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragSH_common, fragSH_symDirect] },
    },
    shOpSignedZ2: {
        name: 'SH_opSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_opZ2] },
    },
    shStepSignedZ2: {
        name: 'SH_stepSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_stepZ2] },
    },
    shPfcMuSignedZ2: {
        name: 'SH_pfcMuSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcMuZ2] },
    },
    shPfcStepSignedZ2: {
        name: 'SH_pfcStepSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_common, fragSH_pfcStepZ2] },
    },
    shSymSignedZ2: {
        name:    'SH_symSignedZ2',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragSH_common, fragSH_symZ2] },
    },
    shSymSignedZ2Direct: {
        name:    'SH_symSignedZ2Direct',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragSH_common, fragSH_symZ2Direct] },
    },
    shSplatSignedZ2: {
        name: 'SH_splatSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_splatZ2] },
    },
    shPreviewSignedZ2: {
        name: 'SH_previewSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_previewZ2] },
    },
    shInitLayers: {
        name: 'SH_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragSH_initLayers] },
    },
    shSplatLayer: {
        name: 'SH_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_splatLayer] },
    },
    shSplatScalar: {
        name: 'SH_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_splatScalar] },
    },
    shPreviewComposite: {
        name: 'SH_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_previewComp] },
    },
    shDiagnostics: {
        name: 'SH_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragSH_diagnostics] },
    },
};

export const SH_programs = programBuilder(shPrograms, /* compileAll = */ false);
