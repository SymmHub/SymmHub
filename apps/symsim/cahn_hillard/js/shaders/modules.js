//
// Active shaders for Multi-Phase & Non-Reciprocal Cahn-Hilliard simulation.
//
import { CH_common }                           from './ch_common.glsl.mjs';
import { CH_foldLut }                          from './ch_fold_lut.glsl.mjs';
import { CH_muLayers }                         from './ch_mu_layers.glsl.mjs';
import { CH_stepLayers }                       from './ch_step_layers.glsl.mjs';
import { CH_muScalar, CH_stepScalar, CH_initScalar } from './ch_step_scalar.glsl.mjs';
import { CH_symLayers }                        from './ch_sym_layers.glsl.mjs';
import { CH_symLayersDirect }                  from './ch_sym_layers_direct.glsl.mjs';
import { CH_initLayers }                       from './ch_init_layers.glsl.mjs';
import { CH_splatLayer, CH_splatScalar }       from './ch_splat_layer.glsl.mjs';
import { CH_previewComposite, CH_diagnostics } from './ch_preview_composite.glsl.mjs';

const CHName = 'CahnHillardFragments';

const CahnHillardFragments = {
    name:    CHName,
    getName: () => CHName,
    CH_common,
    CH_foldLut,
    CH_muLayers,
    CH_stepLayers,
    CH_muScalar,
    CH_stepScalar,
    CH_initScalar,
    CH_symLayers,
    CH_symLayersDirect,
    CH_initLayers,
    CH_splatLayer,
    CH_splatScalar,
    CH_previewComposite,
    CH_diagnostics,
};

export {
    CahnHillardFragments,
};
