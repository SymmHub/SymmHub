//
//  Active shaders for Gray-Scott simulation (PipelineManager workers).
//
import { grayScottShader } from './grayScottShader.glsl.mjs';
import { gsNoise1Shader }  from './gsNoise1Shader.glsl.mjs';

const GSName = 'GrayScottFragments';

const GrayScottFragments = {
    name:    GSName,
    getName: () => GSName,
    grayScottShader,
    gsNoise1Shader,
};

export {
    GrayScottFragments,
};
