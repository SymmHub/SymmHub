//
// Active shaders for Cyclic Competition / Generalized Lotka-Volterra simulation.
//
import { LV_common }                              from './lv_common.glsl.mjs';
import { LV_foldLut }                             from './lv_fold_lut.glsl.mjs';
import { LV_stepScalar, LV_initScalar }           from './lv_step_scalar.glsl.mjs';
import { LV_stepLayers }                          from './lv_step_layers.glsl.mjs';
import { LV_symLayers }                           from './lv_sym_layers.glsl.mjs';
import { LV_symLayersDirect }                     from './lv_sym_layers_direct.glsl.mjs';
import { LV_initLayers }                          from './lv_init_layers.glsl.mjs';
import { LV_splatLayer, LV_splatScalar }          from './lv_splat_layer.glsl.mjs';
import { LV_previewComposite, LV_diagnostics }    from './lv_preview_composite.glsl.mjs';

const LVName = 'LotkaVolterraFragments';

const LotkaVolterraFragments = {
    name:    LVName,
    getName: () => LVName,
    LV_common,
    LV_foldLut,
    LV_stepScalar,
    LV_initScalar,
    LV_stepLayers,
    LV_symLayers,
    LV_symLayersDirect,
    LV_initLayers,
    LV_splatLayer,
    LV_splatScalar,
    LV_previewComposite,
    LV_diagnostics,
};

export {
    LotkaVolterraFragments,
};
