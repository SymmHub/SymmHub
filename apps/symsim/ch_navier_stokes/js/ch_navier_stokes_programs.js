/**
 * ch_navier_stokes_programs.js
 *
 * GPU shader program registry for Cahn-Hilliard–Navier-Stokes (Proposal #8).
 */

import {
    CHNSFragments   as F,
    ShaderFragments as SF,
    programBuilder,
} from './modules.js';

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF, id: 'simplexNoise' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragInversiveFrame   = { obj: SF, id: 'inversiveFrame' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };

const fragCommon           = { obj: F, id: 'CHNS_common' };
const fragFoldLut          = { obj: F, id: 'CHNS_foldLut' };
const fragMuLayers         = { obj: F, id: 'CHNS_muLayers' };
const fragStepLayers       = { obj: F, id: 'CHNS_stepLayers' };
const fragMuScalar         = { obj: F, id: 'CHNS_muScalar' };
const fragStepScalar       = { obj: F, id: 'CHNS_stepScalar' };
const fragInitScalar       = { obj: F, id: 'CHNS_initScalar' };
const fragKortewegLayers   = { obj: F, id: 'CHNS_kortewegLayers' };
const fragKortewegScalar   = { obj: F, id: 'CHNS_kortewegScalar' };
const fragCurl             = { obj: F, id: 'CHNS_curl' };
const fragVorticity        = { obj: F, id: 'CHNS_vorticity' };
const fragDivergence       = { obj: F, id: 'CHNS_divergence' };
const fragPressureClear    = { obj: F, id: 'CHNS_pressureClear' };
const fragPressureJacobi   = { obj: F, id: 'CHNS_pressureJacobi' };
const fragGradientSubtract = { obj: F, id: 'CHNS_gradientSubtract' };
const fragViscosity        = { obj: F, id: 'CHNS_viscosity' };
const fragAdvection        = { obj: F, id: 'CHNS_advection' };
const fragAdvectLayers     = { obj: F, id: 'CHNS_advectLayers' };
const fragAdvectScalar     = { obj: F, id: 'CHNS_advectScalar' };
const fragSplat            = { obj: F, id: 'CHNS_splat' };
const fragSymVelocity      = { obj: F, id: 'CHNS_symVelocity' };
const fragSymScalar        = { obj: F, id: 'CHNS_symScalar' };
const fragSymLayers        = { obj: F, id: 'CHNS_symLayers' };
const fragSymDirect        = { obj: F, id: 'CHNS_symLayersDirect' };
const fragInitLayers       = { obj: F, id: 'CHNS_initLayers' };
const fragInitVelocity     = { obj: F, id: 'CHNS_initVelocity' };
const fragSplatLayer       = { obj: F, id: 'CHNS_splatLayer' };
const fragSplatScalar      = { obj: F, id: 'CHNS_splatScalar' };
const fragPreviewComp      = { obj: F, id: 'CHNS_previewComposite' };
const fragDiagnostics      = { obj: F, id: 'CHNS_diagnostics' };

export const chnsFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragInversiveFrame,
    fragPermutations24,
    fragCommon,
    fragFoldLut,
    fragMuLayers,
    fragStepLayers,
    fragMuScalar,
    fragStepScalar,
    fragInitScalar,
    fragKortewegLayers,
    fragKortewegScalar,
    fragCurl,
    fragVorticity,
    fragDivergence,
    fragPressureClear,
    fragPressureJacobi,
    fragGradientSubtract,
    fragViscosity,
    fragAdvection,
    fragAdvectLayers,
    fragAdvectScalar,
    fragSplat,
    fragSymVelocity,
    fragSymScalar,
    fragSymLayers,
    fragSymDirect,
    fragInitLayers,
    fragInitVelocity,
    fragSplatLayer,
    fragSplatScalar,
    fragPreviewComp,
    fragDiagnostics,
];

const baseVertexShader = { frags: [fragBaseVertex] };

const chnsPrograms = {
    chnsFoldLut: {
        name:    'CHNS_foldLut',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragCommon, fragFoldLut] },
    },
    chnsMuLayers: {
        name: 'CHNS_muLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragMuLayers] },
    },
    chnsStepLayers: {
        name: 'CHNS_stepLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragStepLayers] },
    },
    chnsMuScalar: {
        name: 'CHNS_muScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragMuScalar] },
    },
    chnsStepScalar: {
        name: 'CHNS_stepScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragStepScalar] },
    },
    chnsInitScalar: {
        name: 'CHNS_initScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragInitScalar] },
    },
    chnsKortewegLayers: {
        name: 'CHNS_kortewegLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragKortewegLayers] },
    },
    chnsKortewegScalar: {
        name: 'CHNS_kortewegScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragKortewegScalar] },
    },
    chnsCurl: {
        name: 'CHNS_curl',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragCurl] },
    },
    chnsVorticity: {
        name: 'CHNS_vorticity',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragVorticity] },
    },
    chnsDivergence: {
        name: 'CHNS_divergence',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragDivergence] },
    },
    chnsPressureClear: {
        name: 'CHNS_pressureClear',
        vs:   baseVertexShader,
        fs:   { frags: [fragPressureClear] },
    },
    chnsPressureJacobi: {
        name: 'CHNS_pressureJacobi',
        vs:   baseVertexShader,
        fs:   { frags: [fragPressureJacobi] },
    },
    chnsGradientSubtract: {
        name: 'CHNS_gradientSubtract',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragGradientSubtract] },
    },
    chnsViscosity: {
        name: 'CHNS_viscosity',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragViscosity] },
    },
    chnsAdvection: {
        name: 'CHNS_advection',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragAdvection] },
    },
    chnsAdvectLayers: {
        name: 'CHNS_advectLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragAdvectLayers] },
    },
    chnsAdvectScalar: {
        name: 'CHNS_advectScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragAdvectScalar] },
    },
    chnsSplat: {
        name: 'CHNS_splat',
        vs:   baseVertexShader,
        fs:   { frags: [fragSplat] },
    },
    chnsSymVelocity: {
        name:    'CHNS_symVelocity',
        defines: '#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragInversiveFrame, fragCommon, fragSymVelocity] },
    },
    chnsSymScalar: {
        name: 'CHNS_symScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragCommon, fragSymScalar] },
    },
    chnsSymLayers: {
        name:    'CHNS_symLayers',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragCommon, fragSymLayers] },
    },
    chnsSymLayersDirect: {
        name:    'CHNS_symLayersDirect',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragCommon, fragSymDirect] },
    },
    chnsInitLayers: {
        name: 'CHNS_initLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragInitLayers] },
    },
    chnsInitVelocity: {
        name: 'CHNS_initVelocity',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragInitVelocity] },
    },
    chnsSplatLayer: {
        name: 'CHNS_splatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragSplatLayer] },
    },
    chnsSplatScalar: {
        name: 'CHNS_splatScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragSplatScalar] },
    },
    chnsPreviewComposite: {
        name: 'CHNS_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragPreviewComp] },
    },
    chnsDiagnostics: {
        name: 'CHNS_diagnostics',
        vs:   baseVertexShader,
        fs:   { frags: [fragDiagnostics] },
    },
};

export const CHNS_programs = programBuilder(chnsPrograms, /* compileAll = */ false);
