import { CHNS_common }                               from './chns_common.glsl.mjs';
import { CHNS_foldLut }                              from './chns_fold_lut.glsl.mjs';
import { CHNS_muLayers }                             from './chns_mu_layers.glsl.mjs';
import { CHNS_stepLayers }                           from './chns_step_layers.glsl.mjs';
import { CHNS_muScalar, CHNS_stepScalar, CHNS_initScalar } from './chns_step_scalar.glsl.mjs';
import { CHNS_kortewegLayers, CHNS_kortewegScalar }  from './chns_korteweg.glsl.mjs';
import {
    CHNS_curl,
    CHNS_vorticity,
    CHNS_divergence,
    CHNS_pressureClear,
    CHNS_pressureJacobi,
    CHNS_gradientSubtract,
    CHNS_viscosity,
    CHNS_advection,
    CHNS_advectLayers,
    CHNS_advectScalar,
    CHNS_splat,
    CHNS_symVelocity,
    CHNS_symScalar,
} from './chns_fluid.glsl.mjs';
import { CHNS_symLayers }                            from './chns_sym_layers.glsl.mjs';
import { CHNS_symLayersDirect }                      from './chns_sym_layers_direct.glsl.mjs';
import { CHNS_initLayers, CHNS_initVelocity }        from './chns_init_layers.glsl.mjs';
import { CHNS_splatLayer, CHNS_splatScalar }         from './chns_splat_layer.glsl.mjs';
import { CHNS_previewComposite, CHNS_diagnostics }   from './chns_preview_composite.glsl.mjs';

const CHNSName = 'CHNSFragments';

export const CHNSFragments = {
    name:    CHNSName,
    getName: () => CHNSName,
    CHNS_common,
    CHNS_foldLut,
    CHNS_muLayers,
    CHNS_stepLayers,
    CHNS_muScalar,
    CHNS_stepScalar,
    CHNS_initScalar,
    CHNS_kortewegLayers,
    CHNS_kortewegScalar,
    CHNS_curl,
    CHNS_vorticity,
    CHNS_divergence,
    CHNS_pressureClear,
    CHNS_pressureJacobi,
    CHNS_gradientSubtract,
    CHNS_viscosity,
    CHNS_advection,
    CHNS_advectLayers,
    CHNS_advectScalar,
    CHNS_splat,
    CHNS_symVelocity,
    CHNS_symScalar,
    CHNS_symLayers,
    CHNS_symLayersDirect,
    CHNS_initLayers,
    CHNS_initVelocity,
    CHNS_splatLayer,
    CHNS_splatScalar,
    CHNS_previewComposite,
    CHNS_diagnostics,
};
