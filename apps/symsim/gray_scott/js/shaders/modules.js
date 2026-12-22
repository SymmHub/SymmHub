//
//  Active shaders for Gray-Scott simulation (PipelineManager workers).
//
import { grayScottShader } from './grayScottShader.glsl.mjs';
import { gsNoise1Shader }  from './gsNoise1Shader.glsl.mjs';
import { GS_common }       from './gs_common.glsl.mjs';
import { GS_foldLut }      from './gs_fold_lut.glsl.mjs';
import { GS_stepULayers, GS_stepVLayers }           from './gs_step_layers.glsl.mjs';
import { GS_symULayers, GS_symVLayers }             from './gs_sym_layers.glsl.mjs';
import { GS_symULayersDirect, GS_symVLayersDirect } from './gs_sym_layers_direct.glsl.mjs';
import { GS_initCommon, GS_initULayers, GS_initVLayers } from './gs_init_layers.glsl.mjs';
import { GS_splatULayer, GS_splatVLayer }           from './gs_splat_layer.glsl.mjs';
import { GS_previewComposite, GS_diagnostics }      from './gs_preview_composite.glsl.mjs';
import {
    GS_stepPhaseTwist,
    GS_symPhaseTwist,
    GS_symPhaseTwistDirect,
    GS_initPhaseTwist,
    GS_splatPhaseTwist,
    GS_previewPhaseTwist,
    GS_diagnosticsPhaseTwist,
} from './gs_phase_twist.glsl.mjs';

const GSName = 'GrayScottFragments';

const GrayScottFragments = {
    name:    GSName,
    getName: () => GSName,
    grayScottShader,
    gsNoise1Shader,
    GS_common,
    GS_foldLut,
    GS_stepULayers,
    GS_stepVLayers,
    GS_symULayers,
    GS_symVLayers,
    GS_symULayersDirect,
    GS_symVLayersDirect,
    GS_initCommon,
    GS_initULayers,
    GS_initVLayers,
    GS_splatULayer,
    GS_splatVLayer,
    GS_previewComposite,
    GS_diagnostics,
    GS_stepPhaseTwist,
    GS_symPhaseTwist,
    GS_symPhaseTwistDirect,
    GS_initPhaseTwist,
    GS_splatPhaseTwist,
    GS_previewPhaseTwist,
    GS_diagnosticsPhaseTwist,
};

export {
    GrayScottFragments,
};
