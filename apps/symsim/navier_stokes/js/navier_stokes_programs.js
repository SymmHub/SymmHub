/**
 * navier_stokes_programs.js
 *
 * GPU shader program registry for the orbifold Navier-Stokes fluid simulation
 * (including Phase 6A subgroup color-symmetric separated dye layer shaders).
 *
 * Exports:
 *   NS_programs  — programBuilder result; call NS_programs.getProgram(gl, name)
 *   nsFragments  — fragment list passed to initFragments() before compilation
 */

import {
    NavierStokesFragments as NSF,
    ShaderFragments       as SF,
    programBuilder,
} from './modules.js';

// ── Fragment references ───────────────────────────────────────────────────────

const fragBaseVertex       = { obj: SF,  id: 'canvasVertexShader' };
const fragSimplexNoise     = { obj: SF,  id: 'simplexNoise' };
const fragIsplane          = { obj: SF,  id: 'isplane' };
const fragInversiveSampler = { obj: SF,  id: 'inversiveSampler' };
const fragInversiveFrame   = { obj: SF,  id: 'inversiveFrame' };
const fragPermutations24   = { obj: SF,  id: 'permutations24' };
const fragFieldSample      = { obj: SF,  id: 'fieldSample' };
const fragInkComposite     = { obj: SF,  id: 'inkComposite' };

const fragNsCommon           = { obj: NSF, id: 'nsCommon' };
const fragNsCurl             = { obj: NSF, id: 'nsCurl' };
const fragNsVorticity        = { obj: NSF, id: 'nsVorticity' };
const fragNsDivergence       = { obj: NSF, id: 'nsDivergence' };
const fragNsPressureClear    = { obj: NSF, id: 'nsPressureClear' };
const fragNsPressureJacobi   = { obj: NSF, id: 'nsPressureJacobi' };
const fragNsGradientSubtract = { obj: NSF, id: 'nsGradientSubtract' };
const fragNsViscosity        = { obj: NSF, id: 'nsViscosity' };
const fragNsAdvection        = { obj: NSF, id: 'nsAdvection' };
const fragNsSplat            = { obj: NSF, id: 'nsSplat' };
const fragNsSymVelocity      = { obj: NSF, id: 'nsSymVelocity' };
const fragNsSymScalar        = { obj: NSF, id: 'nsSymScalar' };
const fragNsInitNoise        = { obj: NSF, id: 'nsInitNoise' };
const fragNsAdvectLayers     = { obj: NSF, id: 'nsAdvectLayers' };
const fragNsSplatLayer       = { obj: NSF, id: 'nsSplatLayer' };
const fragNsSymDyeLayers     = { obj: NSF, id: 'nsSymDyeLayers' };
const fragNsInitNoiseLayers   = { obj: NSF, id: 'nsInitNoiseLayers' };
const fragNsPreviewComposite  = { obj: NSF, id: 'nsPreviewComposite' };
const fragNsSymVelocityLayers = { obj: NSF, id: 'nsSymVelocityLayers' };
const fragNsSymPressureLayers = { obj: NSF, id: 'nsSymPressureLayers' };
const fragNsVelocityCoupling  = { obj: NSF, id: 'nsVelocityCoupling' };
const fragNsEmitNoise         = { obj: NSF, id: 'nsEmitNoise' };
const fragNsEmitNoiseLayers   = { obj: NSF, id: 'nsEmitNoiseLayers' };

// ── All fragments — passed to initFragments() before first use ────────────────

export const nsFragments = [
    fragBaseVertex,
    fragSimplexNoise,
    fragIsplane,
    fragInversiveSampler,
    fragInversiveFrame,
    fragPermutations24,
    fragFieldSample,
    fragInkComposite,
    fragNsCommon,
    fragNsCurl,
    fragNsVorticity,
    fragNsDivergence,
    fragNsPressureClear,
    fragNsPressureJacobi,
    fragNsGradientSubtract,
    fragNsViscosity,
    fragNsAdvection,
    fragNsSplat,
    fragNsSymVelocity,
    fragNsSymScalar,
    fragNsInitNoise,
    fragNsAdvectLayers,
    fragNsSplatLayer,
    fragNsSymDyeLayers,
    fragNsInitNoiseLayers,
    fragNsPreviewComposite,
    fragNsSymVelocityLayers,
    fragNsSymPressureLayers,
    fragNsVelocityCoupling,
    fragNsEmitNoise,
    fragNsEmitNoiseLayers,
];

// ── Shared vertex stage ───────────────────────────────────────────────────────

const baseVertexShader = { frags: [fragBaseVertex] };

// ── Program compositions ──────────────────────────────────────────────────────

const nsPrograms = {
    nsCurl: {
        name: 'NSCurl',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsCurl] },
    },
    nsVorticity: {
        name: 'NSVorticity',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsVorticity] },
    },
    nsDivergence: {
        name: 'NSDivergence',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsDivergence] },
    },
    nsPressureClear: {
        name: 'NSPressureClear',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsPressureClear] },
    },
    nsPressureJacobi: {
        name: 'NSPressureJacobi',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsPressureJacobi] },
    },
    nsGradientSubtract: {
        name: 'NSGradientSubtract',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsGradientSubtract] },
    },
    nsViscosity: {
        name: 'NSViscosity',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsViscosity] },
    },
    nsAdvection: {
        name: 'NSAdvection',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsAdvection] },
    },
    nsSplat: {
        name: 'NSSplat',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsSplat] },
    },
    nsSymVelocity: {
        name:    'NSSymVelocity',
        defines: '#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragInversiveFrame, fragNsCommon, fragNsSymVelocity] },
    },
    nsSymScalar: {
        name: 'NSSymScalar',
        vs:   baseVertexShader,
        fs:   { frags: [fragIsplane, fragInversiveSampler, fragNsCommon, fragNsSymScalar] },
    },
    nsInitNoise: {
        name: 'NSInitNoise',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragNsInitNoise] },
    },
    // Phase 6A: Subgroup color-symmetric separated dye layer shaders
    nsAdvectLayers: {
        name: 'NSAdvectLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsCommon, fragNsAdvectLayers] },
    },
    nsSplatLayer: {
        name: 'NSSplatLayer',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsSplatLayer] },
    },
    nsSymDyeLayers: {
        name:    'NSSymDyeLayers',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragNsCommon, fragNsSymDyeLayers] },
    },
    nsInitNoiseLayers: {
        name: 'NSInitNoiseLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragNsInitNoiseLayers] },
    },
    nsPreviewComposite: {
        name: 'NSPreviewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragFieldSample, fragInkComposite, fragNsPreviewComposite] },
    },
    // Phase 6B: Per-class H-symmetric velocity & pressure array programs (lazy-compiled)
    nsCurlLayer: {
        name:    'NSCurlLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsCurl] },
    },
    nsVorticityLayer: {
        name:    'NSVorticityLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsVorticity] },
    },
    nsDivergenceLayer: {
        name:    'NSDivergenceLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsDivergence] },
    },
    nsPressureClearLayer: {
        name:    'NSPressureClearLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsPressureClear] },
    },
    nsPressureJacobiLayer: {
        name:    'NSPressureJacobiLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsPressureJacobi] },
    },
    nsGradientSubtractLayer: {
        name:    'NSGradientSubtractLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsGradientSubtract] },
    },
    nsViscosityLayer: {
        name:    'NSViscosityLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsViscosity] },
    },
    nsAdvectionLayer: {
        name:    'NSAdvectionLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsAdvection] },
    },
    nsSplatVelLayer: {
        name:    'NSSplatVelLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragNsCommon, fragNsSplat] },
    },
    nsSymVelocityLayers: {
        name:    'NSSymVelocityLayers',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n#define INVERSIVE_FRAME_PERM24 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragInversiveFrame, fragNsCommon, fragNsSymVelocityLayers] },
    },
    nsSymPressureLayers: {
        name:    'NSSymPressureLayers',
        defines: '#define USE_GLOBAL_UPERM 1\n#define NO_PLAIN_FOLD 1\n#define FF_MODE_GROUP 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragNsCommon, fragNsSymPressureLayers] },
    },
    nsVelocityCoupling: {
        name: 'NSVelocityCoupling',
        vs:   baseVertexShader,
        fs:   { frags: [fragNsVelocityCoupling] },
    },
    // Continuous noise-field fluid emission (lazy-compiled when noise field emitter is enabled)
    nsEmitNoise: {
        name: 'NSEmitNoise',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragNsCommon, fragNsEmitNoise] },
    },
    nsEmitNoiseVelLayer: {
        name:    'NSEmitNoiseVelLayer',
        defines: '#define NS_LAYER_MODE 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragSimplexNoise, fragNsCommon, fragNsEmitNoise] },
    },
    nsEmitNoiseLayers: {
        name: 'NSEmitNoiseLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragSimplexNoise, fragNsEmitNoiseLayers] },
    },
};

export const NS_programs = programBuilder(nsPrograms, /* compileAll = */ false);
