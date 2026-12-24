export const densityLayers =
/*glsl*/`
//
//  the colour picture of a density histogram with a cell for each class of a subgroup H of
//  the group (lib/symhublib/DensityLayers.js; docs/symchaos_color_symmetry_plan.md 5.5).
//  Uses the shared fieldFrame, fieldSample, fieldExtract, and inkComposite modules.
//
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;     // for the anti-aliased edge of the pattern box
uniform vec2  uBufCenter;      // the pose of the pattern box (as bufferToScreenImage)
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;  // INTERP_LINEAR, INTERP_BIQUADRATIC, INTERP_BOX (texUtils)
uniform int   uDataSource;     // IMAGE_CHANNEL_RGBA..IMAGE_CHANNEL_A (texUtils)
uniform bool  uUseMipmap;      // sample per-cell RGBA16F mipmap array when zoomed out

uniform highp sampler2D      uFoldGeomBuf;
uniform highp usampler2D     uFoldPermBuf;
uniform highp sampler2DArray uLayersMip;   // unpacked per-cell density mip chain (RGBA16F)

uniform highp sampler2D uLayers;   // the cells: r the count, gba the sums of the hits' colours
uniform int  uLayerCount;          // n, the classes
uniform int  uLayerCols;           // the columns of the grid of the cells
uniform int  uLayerCell;           // the side of a cell, texels
uniform int  uLayerPitch;          // from a cell to the next, texels
uniform bool uLayerHueShift;       // the points' colours turned (true), or the palette
uniform vec3 uLayerColors[MAX_COLORS_COUNT];   // the palette: the colour of class c
uniform bool uLayerOrbits;         // by orbits: n x n cells, colour c reads the row c
uniform int  uLayerHome;           // the placement s: colour c is the class τ(c) of the table
uniform int  uLayerInks;           // INKS_OFF (densityTone), INKS_MIX, INKS_PRINT, INKS_LIGHT
uniform vec4 uLayerPaper;          // the paper under the inks: its colour and alpha
uniform vec3 uLayerInkLin[MAX_COLORS_COUNT];   // the palette in the gamma's space: the inks
uniform float uLayerAlpha[MAX_COLORS_COUNT];   // per-colour mask/opacity (0 = hidden, 1 = full)

// the inks (DensityLayers.DENSITY_INKS, in its order)
#define INKS_OFF   0
#define INKS_MIX   1
#define INKS_PRINT 2
#define INKS_LIGHT 3

int densityToInkMode(int densityInks) {
    if (densityInks == INKS_MIX)   return INK_MODE_MIX;
    if (densityInks == INKS_PRINT) return INK_MODE_PRINT;
    if (densityInks == INKS_LIGHT) return INK_MODE_LIGHT;
    return INK_MODE_TONE;
}

int layersSwap(int c) {
    return fieldSwapHome(c, uLayerHome);
}

vec3 hueTurn(vec3 rgb, float a) {
    return fieldHueTurn(rgb, a);
}

uvec4 layersInverse(uvec4 perm) {
    return fieldPermInverse(perm, uLayerCount);
}

vec4 layersToneAt(ivec2 t, uvec4 inv, int col) {
    InkAccum acc = inkInit();
    int inkMode = densityToInkMode(uLayerInks);
    float turn = 6.283185307179586 / float(uLayerCount);
    for (int j = 0; j < uLayerCount; j++) {
        int k = uLayerOrbits ? j * uLayerCount + col : j;
        int c = uLayerOrbits ? j : layersSwap(int(get_perm_val(inv, uint(j))));
        float alpha = uLayerAlpha[c];
        if (alpha <= 0.0) continue;
        ivec2 org = ivec2(k % uLayerCols, k / uLayerCols) * uLayerPitch;
        vec4 h = texelFetch(uLayers, org + t, 0);
        inkAccumDensity(acc, h.r, h.gba, uLayerColors[c], uLayerInkLin[c], alpha, inkMode, uLayerHueShift, turn * float(c));
    }
    return inkResolveDensity(acc, inkMode, uLayerPaper);
}

vec4 layersBox(vec2 uv, uvec4 inv, int col) {
    ivec2 t = clamp(ivec2(uv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    return layersToneAt(t, inv, col);
}

vec4 layersLinear(vec2 uv, uvec4 inv, int col) {
    float cell = float(uLayerCell);
    vec2 p = uv * cell - 0.5;
    vec2 i0 = floor(p);
    vec2 f = p - i0;
    ivec2 a = ivec2(mod(i0, cell));
    ivec2 b = ivec2(mod(i0 + 1.0, cell));
    vec4 c00 = layersToneAt(a, inv, col);
    vec4 c10 = layersToneAt(ivec2(b.x, a.y), inv, col);
    vec4 c01 = layersToneAt(ivec2(a.x, b.y), inv, col);
    vec4 c11 = layersToneAt(b, inv, col);
    return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}

vec4 layersBiquad(vec2 uv, uvec4 inv, int col) {
    float res = float(uLayerCell);
    vec2 q = fract(uv * res);
    vec2 c = (q * (q - 1.0) + 0.5) / res;
    vec2 w0 = uv - c;
    vec2 w1 = uv + c;
    vec4 s = layersLinear(vec2(w0.x, w0.y), inv, col) + layersLinear(vec2(w0.x, w1.y), inv, col)
           + layersLinear(vec2(w1.x, w1.y), inv, col) + layersLinear(vec2(w1.x, w0.y), inv, col);
    return s / 4.0;
}

vec4 layersMipAt(vec2 uv, float lod, uvec4 inv, int col) {
    InkAccum acc = inkInit();
    int inkMode = densityToInkMode(uLayerInks);
    float turn = 6.283185307179586 / float(uLayerCount);
    for (int j = 0; j < uLayerCount; j++) {
        int k = uLayerOrbits ? j * uLayerCount + col : j;
        int c = uLayerOrbits ? j : layersSwap(int(get_perm_val(inv, uint(j))));
        float alpha = uLayerAlpha[c];
        if (alpha <= 0.0) continue;
        vec4 h = textureLod(uLayersMip, vec3(uv, float(k)), lod) * uToneScale;
        inkAccumDensity(acc, h.r, h.gba, uLayerColors[c], uLayerInkLin[c], alpha, inkMode, uLayerHueShift, turn * float(c));
    }
    if (uLayerInks == INKS_OFF && acc.totalWeight > 0.0 && acc.totalWeight < 1.0) {
        acc.toneSum /= acc.totalWeight;
    }
    return inkResolveDensity(acc, inkMode, uLayerPaper);
}

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(true, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0, 0, 0, 0);
        return;
    }
    vec4 paper = (uLayerInks == INKS_OFF) ? vec4(0.0) : vec4(uLayerPaper.rgb * uLayerPaper.a, uLayerPaper.a);
    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
    if (mask <= 0.0) {
        outColor = fieldFinishOutput(paper, paper, 0.0, uDataSource, uTransparency);
        return;
    }
    uvec4 perm = texelFetch(uFoldPermBuf, pix, 0);
    uvec4 inv = uLayerOrbits ? uvec4(0u) : layersInverse(perm);
    int col = uLayerOrbits ? int(get_perm_val(perm, 0u)) : 0;
    float lod = uUseMipmap ? max(0.0, log2(float(uLayerCell) * u_pixelSize * foldScale * length(uBufScale) * bendScale)) : 0.0;
    vec4 color;
    if (uUseMipmap && lod >= 0.5) {
        color = layersMipAt(uv, lod, inv, col);
    } else {
        if (uInterpolation == INTERP_BOX)              color = layersBox(uv, inv, col);
        else if (uInterpolation == INTERP_BIQUADRATIC) color = layersBiquad(uv, inv, col);
        else                                           color = layersLinear(uv, inv, col);
        if (uUseMipmap && lod > 0.0) {
            color = mix(color, layersMipAt(uv, lod, inv, col), lod * 2.0);
        }
    }
    outColor = fieldFinishOutput(color, paper, mask, uDataSource, uTransparency);
}
`;

export const densityLayersUnpack =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform highp sampler2D uLayers;
uniform int   uLayerCols;
uniform int   uLayerCell;
uniform int   uLayerPitch;
uniform int   uCellIndex;
uniform float uInvToneScale;

void main() {
    ivec2 t = clamp(ivec2(vUv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    ivec2 org = ivec2(uCellIndex % uLayerCols, uCellIndex / uLayerCols) * uLayerPitch;
    vec4 h = texelFetch(uLayers, org + t, 0);
    // Normalize by uToneScale so values stay well inside RGBA16F finite range
    float d = min(h.r * uInvToneScale, 60000.0);
    vec3 c = (h.r > 0.0) ? (h.gba / h.r) * d : vec3(0.0);
    outColor = vec4(d, c);
}
`;
