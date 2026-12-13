export const draw_hist_frag =
/*glsl*/`
in vec2 texCoord;
uniform sampler2D src;

// colour symmetry (AttractorColorSym.layerGrid): a cell of the histogram for each class
uniform int  uLayerCount;      // the cells; one is the plain histogram
uniform int  uLayerSum;        // the first cells, whose sum is the plain histogram (by orbits a row)
uniform int  uLayerCols;       // the columns of their grid
uniform vec2 uLayerCell;       // a cell's size in texels
uniform vec2 uLayerPitch;      // from a cell to the next, texels

out vec4 outColor;

// the histogram at tc: the plain one, or the sum of the cells at the texel of tc
vec4 histogramAt(vec2 tc){
    if(uLayerCount <= 1) return texture(src, tc);
    ivec2 t = clamp(ivec2(tc*uLayerCell), ivec2(0), ivec2(uLayerCell) - 1);
    vec4 sum = vec4(0.);
    for(int c = 0; c < uLayerSum; c++){
        ivec2 org = ivec2(c % uLayerCols, c / uLayerCols) * ivec2(uLayerPitch);
        sum += texelFetch(src, org + t, 0);
    }
    return sum;
}

// the tone mapping is the library's (lib/shaders/densityTone.glsl.mjs), which the colour
// picture of the cells takes too (lib/symhublib/DensityLayers.js)
void main () {
    vec4 state = histogramAt(texCoord);
    outColor = densityTone(state.r, state.gba);
}
`;
