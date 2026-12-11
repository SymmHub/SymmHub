//
//  Active shaders for Ginzburg-Landau simulation (PipelineManager workers).
//
import { GL_reset } from './gl_reset.glsl.mjs';
import { GL_step }  from './gl_step.glsl.mjs';
import { GL_utils } from './gl_utils.glsl.mjs';

const GLName = 'GinzburgLandauFragments';

const GinzburgLandauFragments = {
    name:    GLName,
    getName: () => GLName,
    GL_reset,
    GL_step,
    GL_utils,
};

export {
    GinzburgLandauFragments,
};
