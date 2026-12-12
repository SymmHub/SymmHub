export const densityLayers =
/*glsl*/`
//
//  the colour picture of a density histogram with a cell for each class of a subgroup H of
//  the group (lib/symhublib/DensityLayers.js; docs/symchaos_color_symmetry_plan.md 5.5).
//
//  The Fold G-Buffer (foldPassPerm24, the permutations of the sides from the class table,
//  read as orbits) gives the fold of the pixel into F and its permutation perm: perm[c] is
//  the class a fold started in class c ends in. Colour c reads the cell perm[c] at the
//  folded point. The counts of the cells add up to the plain histogram, so the tone mapping
//  (densityTone) takes the lightness of the plain picture from them, and the colour from the
//  mix: a colour per class (the palette), or the colours of the points with the hue of
//  class c turned by c/n of the circle. The tone is taken at the texels and filtered after,
//  as the plain picture's texture is, so that the lightness is the plain picture's at any
//  zoom; the cells are summed in their order, as the plain picture sums them.
//
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;     // for the anti-aliased edge of the pattern box
uniform vec2  uBufCenter;      // the pose of the pattern box (as bufferToScreenImage)
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;  // INTERP_LINEAR, INTERP_BIQUADRATIC, INTERP_BOX (texUtils)

uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;

uniform highp sampler2D uLayers;   // the cells: r the count, gba the sums of the hits' colours
uniform int  uLayerCount;          // n, the classes
uniform int  uLayerCols;           // the columns of the grid of the cells
uniform int  uLayerCell;           // the side of a cell, texels
uniform int  uLayerPitch;          // from a cell to the next, texels
uniform bool uLayerHueShift;       // the points' colours turned (true), or the palette
uniform vec3 uLayerColors[MAX_COLORS_COUNT];   // the palette: the colour of class c

// the hue of rgb turned by the angle a about the grey axis: the cosine palette of the
// points' colours (SymChaos's coloring_hue) moves along its hue so
vec3 hueTurn(vec3 rgb, float a){
    const vec3 k = vec3(0.5773502691896258);
    float cs = cos(a);
    float sn = sin(a);
    return rgb * cs + cross(k, rgb) * sn + k * (dot(k, rgb) * (1. - cs));
}

// the inverse of the permutation of the classes: the colour that reads each cell
uvec4 layersInverse(uvec4 perm){
    uvec4 inv = uvec4(0u);
    for (int c = 0; c < uLayerCount; c++){
        uint j = get_perm_val(perm, uint(c));
        uint comp = j / 6u;
        uint bits = uint(c) << ((j - comp * 6u) * 5u);
        if (comp == 0u)      inv.x |= bits;
        else if (comp == 1u) inv.y |= bits;
        else if (comp == 2u) inv.z |= bits;
        else                 inv.w |= bits;
    }
    return inv;
}

// the picture at the texel t of the cells (0 <= t < cell): the cells in their order, each
// in the colour that reads it here
vec4 layersToneAt(ivec2 t, uvec4 inv){
    float total = 0.;
    vec3 sum = vec3(0.);
    float turn = 6.283185307179586 / float(uLayerCount);
    for (int j = 0; j < uLayerCount; j++){
        ivec2 org = ivec2(j % uLayerCols, j / uLayerCols) * uLayerPitch;
        vec4 h = texelFetch(uLayers, org + t, 0);
        int c = int(get_perm_val(inv, uint(j)));
        total += h.r;
        if (uLayerHueShift) sum += hueTurn(h.gba, turn * float(c));
        else                sum += h.r * uLayerColors[c];
    }
    return densityTone(total, sum);
}

// the nearest texel of uv (the texture box [0, 1]^2)
vec4 layersBox(vec2 uv, uvec4 inv){
    ivec2 t = clamp(ivec2(uv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    return layersToneAt(t, inv);
}

// the four texels round uv, mixed as a linear filter mixes them; the texels wrap round the
// cell as the plain picture's texture repeats
vec4 layersLinear(vec2 uv, uvec4 inv){
    float cell = float(uLayerCell);
    vec2 p = uv * cell - 0.5;
    vec2 i0 = floor(p);
    vec2 f = p - i0;
    ivec2 a = ivec2(mod(i0, cell));
    ivec2 b = ivec2(mod(i0 + 1., cell));
    vec4 c00 = layersToneAt(a, inv);
    vec4 c10 = layersToneAt(ivec2(b.x, a.y), inv);
    vec4 c01 = layersToneAt(ivec2(a.x, b.y), inv);
    vec4 c11 = layersToneAt(b, inv);
    return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

// four linear samples, as texture_biquad (texUtils) takes them
vec4 layersBiquad(vec2 uv, uvec4 inv){
    float res = float(uLayerCell);
    vec2 q = fract(uv * res);
    vec2 c = (q*(q - 1.0) + 0.5) / res;
    vec2 w0 = uv - c;
    vec2 w1 = uv + c;
    vec4 s = layersLinear(vec2(w0.x, w0.y), inv) + layersLinear(vec2(w0.x, w1.y), inv)
           + layersLinear(vec2(w1.x, w1.y), inv) + layersLinear(vec2(w1.x, w0.y), inv);
    return s / 4.0;
}

void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
    if (fg.w < 0.5) {
        outColor = vec4(0,0,0,0);
        return;
    }
    // the folded point in the texture box (the pose of the pattern box, bufferPose)
    float bendScale;
    vec2 tc = bufBentCoord(cMul(uBufScale, (fg.xy - uBufCenter)), bendScale);
    vec2 uv = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    float sdb = max(tc.x, tc.y) - 0.5;  // signed distance to the texture box
    float blurWidth = u_pixelSize*0.5;
    float mask = 1. - smoothstep(-blurWidth, blurWidth, sdb);
    if (mask <= 0.) {
        outColor = vec4(0,0,0,0);
        return;
    }
    uvec4 inv = layersInverse(texelFetch(uFoldPermBuf, pix, 0));
    vec4 color;
    if (uInterpolation == INTERP_BOX)              color = layersBox(uv, inv);
    else if (uInterpolation == INTERP_BIQUADRATIC) color = layersBiquad(uv, inv);
    else                                           color = layersLinear(uv, inv);
    outColor = color * mask * (1. - uTransparency);
}
`;
