/**
 * sph_fluid_programs.js
 *
 * GPU shader program registry for Grid-Clustered Multi-Species SPH Fluid
 * (Proposal #17).
 */

import {
    SPHFragments    as F,
    ShaderFragments as SF,
    programBuilder,
} from './modules.js';

const fragBaseVertex       = { obj: SF, id: 'canvasVertexShader' };
const fragIsplane          = { obj: SF, id: 'isplane' };
const fragInversiveSampler = { obj: SF, id: 'inversiveSampler' };
const fragInversiveFrame   = { obj: SF, id: 'inversiveFrame' };
const fragPermutations24   = { obj: SF, id: 'permutations24' };

const fragCommon           = { obj: F, id: 'SPH_common' };
const fragFoldLut          = { obj: F, id: 'SPH_foldLut' };
const fragAdvectCluster    = { obj: F, id: 'SPH_advectCluster' };
const fragDensity          = { obj: F, id: 'SPH_density' };
const fragForce            = { obj: F, id: 'SPH_force' };
const fragSymParticles     = { obj: F, id: 'SPH_symParticles' };
const fragSymDirect        = { obj: F, id: 'SPH_symParticlesDirect' };
const fragInitParticles    = { obj: F, id: 'SPH_initParticles' };
const fragBrushParticles   = { obj: F, id: 'SPH_brushParticles' };
const fragSplatLayers      = { obj: F, id: 'SPH_splatLayers' };
const fragPreviewComp      = { obj: F, id: 'SPH_previewComposite' };
const fragVelPreview       = { obj: F, id: 'SPH_velocityPreview' };

export const sphFragments = [
    fragBaseVertex,
    fragIsplane,
    fragInversiveSampler,
    fragInversiveFrame,
    fragPermutations24,
    fragCommon,
    fragFoldLut,
    fragAdvectCluster,
    fragDensity,
    fragForce,
    fragSymParticles,
    fragSymDirect,
    fragInitParticles,
    fragBrushParticles,
    fragSplatLayers,
    fragPreviewComp,
    fragVelPreview,
];

const baseVertexShader = { frags: [fragBaseVertex] };

const FRAME_PERM_DEFINES =
    '#define INVERSIVE_FRAME_PERM24 1\n' +
    '#define USE_GLOBAL_UPERM 1\n' +
    '#define NO_PLAIN_FOLD 1\n' +
    '#define FF_MODE_GROUP 1\n';

const sphPrograms = {
    sphFoldLut: {
        name:    'SPH_foldLut',
        defines: FRAME_PERM_DEFINES,
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragInversiveFrame, fragFoldLut] },
    },
    sphAdvectCluster: {
        name: 'SPH_advectCluster',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragAdvectCluster] },
    },
    sphDensity: {
        name: 'SPH_density',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragDensity] },
    },
    sphForce: {
        name: 'SPH_force',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragForce] },
    },
    sphSymParticles: {
        name:    'SPH_symParticles',
        defines: '#define USE_FOLD_GBUFFER 1\n',
        vs:      baseVertexShader,
        fs:      { frags: [fragPermutations24, fragCommon, fragSymParticles] },
    },
    sphSymParticlesDirect: {
        name:    'SPH_symParticlesDirect',
        defines: FRAME_PERM_DEFINES,
        vs:      baseVertexShader,
        fs:      { frags: [fragIsplane, fragInversiveSampler, fragPermutations24, fragInversiveFrame, fragCommon, fragSymDirect] },
    },
    sphInitParticles: {
        name: 'SPH_initParticles',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragInitParticles] },
    },
    sphBrushParticles: {
        name: 'SPH_brushParticles',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragBrushParticles] },
    },
    sphSplatLayers: {
        name: 'SPH_splatLayers',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragSplatLayers] },
    },
    sphPreviewComposite: {
        name: 'SPH_previewComposite',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragPreviewComp] },
    },
    sphVelocityPreview: {
        name: 'SPH_velocityPreview',
        vs:   baseVertexShader,
        fs:   { frags: [fragCommon, fragVelPreview] },
    },
};

export const SPH_programs = programBuilder(sphPrograms, /* compileAll = */ false);
