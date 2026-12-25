//
// Active shaders for Swift-Hohenberg & Phase-Field Crystal simulation.
//
import { SH_common }                           from './sh_common.glsl.mjs';
import { SH_foldLut }                          from './sh_fold_lut.glsl.mjs';
import { SH_opLayers }                         from './sh_op_layers.glsl.mjs';
import { SH_stepLayers, SH_pfcMuLayers, SH_pfcStepLayers } from './sh_step_layers.glsl.mjs';
import { SH_opScalar, SH_stepScalar, SH_pfcMuScalar, SH_pfcStepScalar, SH_initScalar } from './sh_step_scalar.glsl.mjs';
import {
    SH_opSignedZ2,
    SH_stepSignedZ2,
    SH_pfcMuSignedZ2,
    SH_pfcStepSignedZ2,
    SH_symSignedZ2,
    SH_symSignedZ2Direct,
    SH_splatSignedZ2,
    SH_previewSignedZ2,
} from './sh_signed_z2.glsl.mjs';
import { SH_symLayers }                        from './sh_sym_layers.glsl.mjs';
import { SH_symLayersDirect }                  from './sh_sym_layers_direct.glsl.mjs';
import { SH_initLayers }                       from './sh_init_layers.glsl.mjs';
import { SH_splatLayer, SH_splatScalar }       from './sh_splat_layer.glsl.mjs';
import { SH_previewComposite, SH_diagnostics } from './sh_preview_composite.glsl.mjs';

const SHName = 'SwiftHohenbergFragments';

const SwiftHohenbergFragments = {
    name:    SHName,
    getName: () => SHName,
    SH_common,
    SH_foldLut,
    SH_opLayers,
    SH_stepLayers,
    SH_pfcMuLayers,
    SH_pfcStepLayers,
    SH_opScalar,
    SH_stepScalar,
    SH_pfcMuScalar,
    SH_pfcStepScalar,
    SH_initScalar,
    SH_opSignedZ2,
    SH_stepSignedZ2,
    SH_pfcMuSignedZ2,
    SH_pfcStepSignedZ2,
    SH_symSignedZ2,
    SH_symSignedZ2Direct,
    SH_splatSignedZ2,
    SH_previewSignedZ2,
    SH_symLayers,
    SH_symLayersDirect,
    SH_initLayers,
    SH_splatLayer,
    SH_splatScalar,
    SH_previewComposite,
    SH_diagnostics,
};

export {
    SwiftHohenbergFragments,
};
