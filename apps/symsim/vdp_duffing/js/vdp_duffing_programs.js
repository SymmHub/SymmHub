/**
 * vdp_duffing_programs.js
 *
 * GPU shader program definitions for diffusively coupled Van der Pol & Duffing
 * oscillators (multi-component S_N with 2 pairs/RGBA slice, compact 1-buffer
 * signed Z_2, and plain RG32F single-field mode).
 *
 * Exports:
 *   VDP_programs  — programBuilder result; call VDP_programs.getProgram(gl, name)
 *   vdpFragments  — fragment list passed to initFragments() before compilation
 */

import {
    VdPDuffingFragments as VDP,
    ShaderFragments     as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };
const fragSymSampler       = { obj: SF, id: 'symSamplerShader' };

const fragVDP_common         = { obj: VDP, id: 'VDP_common' };
const fragVDP_foldLut        = { obj: VDP, id: 'VDP_foldLut' };
const fragVDP_rk2Stage1L     = { obj: VDP, id: 'VDP_rk2Stage1Layers' };
const fragVDP_rk2Stage2L     = { obj: VDP, id: 'VDP_rk2Stage2Layers' };
const fragVDP_verletKDL      = { obj: VDP, id: 'VDP_verletKickDriftLayers' };
const fragVDP_verletKL       = { obj: VDP, id: 'VDP_verletKickLayers' };
const fragVDP_rk2Stage1Z2    = { obj: VDP, id: 'VDP_rk2Stage1SignedZ2' };
const fragVDP_rk2Stage2Z2    = { obj: VDP, id: 'VDP_rk2Stage2SignedZ2' };
const fragVDP_verletKDZ2     = { obj: VDP, id: 'VDP_verletKickDriftSignedZ2' };
const fragVDP_verletKZ2      = { obj: VDP, id: 'VDP_verletKickSignedZ2' };
const fragVDP_symZ2          = { obj: VDP, id: 'VDP_symSignedZ2' };
const fragVDP_symZ2Direct    = { obj: VDP, id: 'VDP_symSignedZ2Direct' };
const fragVDP_splatZ2        = { obj: VDP, id: 'VDP_splatSignedZ2' };
const fragVDP_previewZ2      = { obj: VDP, id: 'VDP_previewSignedZ2' };
const fragVDP_rk2Stage1S     = { obj: VDP, id: 'VDP_rk2Stage1Scalar' };
const fragVDP_rk2Stage2S     = { obj: VDP, id: 'VDP_rk2Stage2Scalar' };
const fragVDP_verletKDS      = { obj: VDP, id: 'VDP_verletKickDriftScalar' };
const fragVDP_verletKS       = { obj: VDP, id: 'VDP_verletKickScalar' };
const fragVDP_splatS         = { obj: VDP, id: 'VDP_splatScalar' };
const fragVDP_initS          = { obj: VDP, id: 'VDP_initScalar' };
const fragVDP_symLayers      = { obj: VDP, id: 'VDP_symLayers' };
const fragVDP_symDirect      = { obj: VDP, id: 'VDP_symLayersDirect' };
const fragVDP_initLayers     = { obj: VDP, id: 'VDP_initLayers' };
const fragVDP_splatLayer     = { obj: VDP, id: 'VDP_splatLayer' };
const fragVDP_previewComp    = { obj: VDP, id: 'VDP_previewComposite' };
const fragVDP_diagnostics    = { obj: VDP, id: 'VDP_diagnostics' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const vdpFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragPermutations24,
    fragSymSampler,
    fragVDP_common,
    fragVDP_foldLut,
    fragVDP_rk2Stage1L,
    fragVDP_rk2Stage2L,
    fragVDP_verletKDL,
    fragVDP_verletKL,
    fragVDP_rk2Stage1Z2,
    fragVDP_rk2Stage2Z2,
    fragVDP_verletKDZ2,
    fragVDP_verletKZ2,
    fragVDP_symZ2,
    fragVDP_symZ2Direct,
    fragVDP_splatZ2,
    fragVDP_previewZ2,
    fragVDP_rk2Stage1S,
    fragVDP_rk2Stage2S,
    fragVDP_verletKDS,
    fragVDP_verletKS,
    fragVDP_splatS,
    fragVDP_initS,
    fragVDP_symLayers,
    fragVDP_symDirect,
    fragVDP_initLayers,
    fragVDP_splatLayer,
    fragVDP_previewComp,
    fragVDP_diagnostics,
];

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program registry ─────────────────────────────────────────────────────────

const vdpPrograms = {
    symSampler: {
        name: 'VDP_symSampler',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragSymSampler] },
    },
    vdpFoldLut: {
        name:    'VDP_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragVDP_common, fragVDP_foldLut] },
    },
    vdpRk2Stage1Layers: {
        name: 'VDP_rk2Stage1Layers',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage1L] },
    },
    vdpRk2Stage2Layers: {
        name: 'VDP_rk2Stage2Layers',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage2L] },
    },
    vdpVerletKickDriftLayers: {
        name: 'VDP_verletKickDriftLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKDL] },
    },
    vdpVerletKickLayers: {
        name: 'VDP_verletKickLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKL] },
    },
    vdpSymLayers: {
        name:    'VDP_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragVDP_common, fragVDP_symLayers] },
    },
    vdpSymLayersDirect: {
        name:    'VDP_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragVDP_common, fragVDP_symDirect] },
    },
    vdpRk2Stage1SignedZ2: {
        name: 'VDP_rk2Stage1SignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage1Z2] },
    },
    vdpRk2Stage2SignedZ2: {
        name: 'VDP_rk2Stage2SignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage2Z2] },
    },
    vdpVerletKickDriftSignedZ2: {
        name: 'VDP_verletKickDriftSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKDZ2] },
    },
    vdpVerletKickSignedZ2: {
        name: 'VDP_verletKickSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKZ2] },
    },
    vdpSymSignedZ2: {
        name:    'VDP_symSignedZ2',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragVDP_common, fragVDP_symZ2] },
    },
    vdpSymSignedZ2Direct: {
        name:    'VDP_symSignedZ2Direct',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragVDP_common, fragVDP_symZ2Direct] },
    },
    vdpSplatSignedZ2: {
        name: 'VDP_splatSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_splatZ2] },
    },
    vdpPreviewSignedZ2: {
        name: 'VDP_previewSignedZ2',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_previewZ2] },
    },
    vdpRk2Stage1Scalar: {
        name: 'VDP_rk2Stage1Scalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage1S] },
    },
    vdpRk2Stage2Scalar: {
        name: 'VDP_rk2Stage2Scalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_rk2Stage2S] },
    },
    vdpVerletKickDriftScalar: {
        name: 'VDP_verletKickDriftScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKDS] },
    },
    vdpVerletKickScalar: {
        name: 'VDP_verletKickScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_common, fragVDP_verletKS] },
    },
    vdpInitScalar: {
        name: 'VDP_initScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragVDP_initS] },
    },
    vdpSplatScalar: {
        name: 'VDP_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_splatS] },
    },
    vdpInitLayers: {
        name: 'VDP_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragVDP_initLayers] },
    },
    vdpSplatLayer: {
        name: 'VDP_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_splatLayer] },
    },
    vdpPreviewComposite: {
        name: 'VDP_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_previewComp] },
    },
    vdpDiagnostics: {
        name: 'VDP_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragVDP_diagnostics] },
    },
};

export const VDP_programs = programBuilder(vdpPrograms, /* compileAll = */ false);
