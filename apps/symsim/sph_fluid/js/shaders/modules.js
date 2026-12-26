import { SPH_common }                                    from './sph_common.glsl.mjs';
import { SPH_foldLut }                                   from './sph_fold_lut.glsl.mjs';
import { SPH_advectCluster }                             from './sph_advect_cluster.glsl.mjs';
import { SPH_density }                                   from './sph_density.glsl.mjs';
import { SPH_force }                                     from './sph_force.glsl.mjs';
import { SPH_symParticles, SPH_symParticlesDirect }      from './sph_sym_particles.glsl.mjs';
import { SPH_initParticles }                             from './sph_init_particles.glsl.mjs';
import { SPH_brushParticles }                            from './sph_brush_particles.glsl.mjs';
import { SPH_splatLayers, SPH_previewComposite, SPH_velocityPreview } from './sph_splat_layers.glsl.mjs';

const SPHName = 'SPHFragments';

export const SPHFragments = {
    name:    SPHName,
    getName: () => SPHName,
    SPH_common,
    SPH_foldLut,
    SPH_advectCluster,
    SPH_density,
    SPH_force,
    SPH_symParticles,
    SPH_symParticlesDirect,
    SPH_initParticles,
    SPH_brushParticles,
    SPH_splatLayers,
    SPH_previewComposite,
    SPH_velocityPreview,
};
