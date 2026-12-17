//
// Active shaders for Navier-Stokes orbifold fluid simulation.
//
import { nsCommon }           from './ns_common.glsl.mjs';
import { nsCurl }             from './ns_curl.glsl.mjs';
import { nsVorticity }        from './ns_vorticity.glsl.mjs';
import { nsDivergence }       from './ns_divergence.glsl.mjs';
import { nsPressureClear }    from './ns_pressure_clear.glsl.mjs';
import { nsPressureJacobi }   from './ns_pressure_jacobi.glsl.mjs';
import { nsGradientSubtract } from './ns_gradient_subtract.glsl.mjs';
import { nsViscosity }        from './ns_viscosity.glsl.mjs';
import { nsAdvection }        from './ns_advection.glsl.mjs';
import { nsSplat }            from './ns_splat.glsl.mjs';
import { nsSymVelocity }      from './ns_sym_velocity.glsl.mjs';
import { nsSymScalar }        from './ns_sym_scalar.glsl.mjs';
import { nsInitNoise }        from './ns_init_noise.glsl.mjs';
import { nsAdvectLayers }     from './ns_advect_layers.glsl.mjs';
import { nsSplatLayer }       from './ns_splat_layer.glsl.mjs';
import { nsSymDyeLayers }     from './ns_sym_dye_layers.glsl.mjs';
import { nsInitNoiseLayers }  from './ns_init_noise_layers.glsl.mjs';
import { nsPreviewComposite } from './ns_preview_composite.glsl.mjs';
import { nsSymVelocityLayers } from './ns_sym_velocity_layers.glsl.mjs';
import { nsSymPressureLayers } from './ns_sym_pressure_layers.glsl.mjs';
import { nsVelocityCoupling }  from './ns_velocity_coupling.glsl.mjs';
import { nsEmitNoise }         from './ns_emit_noise.glsl.mjs';
import { nsEmitNoiseLayers }   from './ns_emit_noise_layers.glsl.mjs';

const NSName = 'NavierStokesFragments';

const NavierStokesFragments = {
    name:    NSName,
    getName: () => NSName,
    nsCommon,
    nsCurl,
    nsVorticity,
    nsDivergence,
    nsPressureClear,
    nsPressureJacobi,
    nsGradientSubtract,
    nsViscosity,
    nsAdvection,
    nsSplat,
    nsSymVelocity,
    nsSymScalar,
    nsInitNoise,
    nsAdvectLayers,
    nsSplatLayer,
    nsSymDyeLayers,
    nsInitNoiseLayers,
    nsPreviewComposite,
    nsSymVelocityLayers,
    nsSymPressureLayers,
    nsVelocityCoupling,
    nsEmitNoise,
    nsEmitNoiseLayers,
};

export {
    NavierStokesFragments,
};
