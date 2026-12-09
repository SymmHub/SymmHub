import {renderImage} from './renderImage.glsl.mjs';
import {renderHeight} from './renderHeight.glsl.mjs';

// the color symmetry shaders (colorImageArray, colorTiles, permutations24,
// colorUtils) are in lib/shaders


const MYNAME = import.meta.url;

export const Shaders = {
    getName:            () => {return MYNAME;},
    renderImage:        renderImage,
    renderHeight:       renderHeight,
};
