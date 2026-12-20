//
//  Active shaders for Ginzburg-Landau simulation (PipelineManager workers).
//
import { GL_common }           from './gl_common.glsl.mjs';
import { GL_reset }            from './gl_reset.glsl.mjs';
import { GL_step }             from './gl_step.glsl.mjs';
import { GL_utils }            from './gl_utils.glsl.mjs';
import { GL_foldLut }          from './gl_fold_lut.glsl.mjs';
import { GL_stepLayers }       from './gl_step_layers.glsl.mjs';
import { GL_symLayers }        from './gl_sym_layers.glsl.mjs';
import { GL_symLayersDirect }  from './gl_sym_layers_direct.glsl.mjs';
import { GL_symScalar }        from './gl_sym_scalar.glsl.mjs';
import { GL_initLayers }       from './gl_init_layers.glsl.mjs';
import { GL_previewComposite, GL_diagnostics } from './gl_preview_composite.glsl.mjs';
import { GL_splatLayer, GL_splatScalar }     from './gl_splat_layer.glsl.mjs';

const GLName = 'GinzburgLandauFragments';

const GinzburgLandauFragments = {
    name:    GLName,
    getName: () => GLName,
    GL_common,
    GL_reset,
    GL_step,
    GL_utils,
    GL_foldLut,
    GL_stepLayers,
    GL_symLayers,
    GL_symLayersDirect,
    GL_symScalar,
    GL_initLayers,
    GL_previewComposite,
    GL_diagnostics,
    GL_splatLayer,
    GL_splatScalar,
};

export {
    GinzburgLandauFragments,
};
