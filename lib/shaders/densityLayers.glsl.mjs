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
uniform int   uInterpolation;  // INTERP_LINEAR, INTERP_BIQUADRATIC, INTERP_BOX, INTERP_BICUBIC (texUtils)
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

#ifdef USE_CHANNEL_COLORMAP
uniform sampler2D uChannelColormaps;
uniform float     uMinValue;
uniform float     uMaxValue;
uniform float     uCmBanding;
uniform int       uCmWrap;
uniform bool      uCmMaskBelowMin;
#endif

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

float densityCatmullWeight(float x) {
    float ax = abs(x);
    if (ax <= 1.0) return (1.5 * ax - 2.5) * ax * ax + 1.0;
    if (ax < 2.0)  return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0;
    return 0.0;
}

int densityWrapCell(int i) {
    return ((i % uLayerCell) + uLayerCell) % uLayerCell;
}

vec4 layersBicubic(vec2 uv, uvec4 inv, int col) {
    vec2 pos = uv * float(uLayerCell) - 0.5;
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = densityCatmullWeight(float(i - 1) - f.x);
        wy[i] = densityCatmullWeight(float(i - 1) - f.y);
    }
    vec4 sum = vec4(0.0);
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);
    for (int j = 0; j < 4; j++) {
        int cy = densityWrapCell(base.y + j - 1);
        for (int i = 0; i < 4; i++) {
            int cx = densityWrapCell(base.x + i - 1);
            vec4 s = layersToneAt(ivec2(cx, cy), inv, col);
            sum += s * (wx[i] * wy[j]);
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    return clamp(sum, lo, hi);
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

#ifdef USE_CHANNEL_COLORMAP
// Sample scalar hit count for cell k BEFORE densityCoverage/colormap lookup so
// sharp colormap boundaries stay smooth and anti-aliased across texels.
float sampleCellHitsTexel(ivec2 t, int k) {
    ivec2 org = ivec2(k % uLayerCols, k / uLayerCols) * uLayerPitch;
    return texelFetch(uLayers, org + t, 0).r;
}

float sampleCellHitsBox(vec2 uv, int k) {
    ivec2 t = clamp(ivec2(uv * float(uLayerCell)), ivec2(0), ivec2(uLayerCell - 1));
    return sampleCellHitsTexel(t, k);
}

float sampleCellHitsLinear(vec2 uv, int k) {
    float cell = float(uLayerCell);
    vec2 p = uv * cell - 0.5;
    vec2 i0 = floor(p);
    vec2 f = p - i0;
    ivec2 a = ivec2(mod(i0, cell));
    ivec2 b = ivec2(mod(i0 + 1.0, cell));
    float h00 = sampleCellHitsTexel(a, k);
    float h10 = sampleCellHitsTexel(ivec2(b.x, a.y), k);
    float h01 = sampleCellHitsTexel(ivec2(a.x, b.y), k);
    float h11 = sampleCellHitsTexel(b, k);
    return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}

float sampleCellHitsBiquad(vec2 uv, int k) {
    float res = float(uLayerCell);
    vec2 q = fract(uv * res);
    vec2 c = (q * (q - 1.0) + 0.5) / res;
    vec2 w0 = uv - c;
    vec2 w1 = uv + c;
    float s = sampleCellHitsLinear(vec2(w0.x, w0.y), k) + sampleCellHitsLinear(vec2(w0.x, w1.y), k)
            + sampleCellHitsLinear(vec2(w1.x, w1.y), k) + sampleCellHitsLinear(vec2(w1.x, w0.y), k);
    return s * 0.25;
}

float sampleCellHitsBicubic(vec2 uv, int k) {
    vec2 pos = uv * float(uLayerCell) - 0.5;
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = densityCatmullWeight(float(i - 1) - f.x);
        wy[i] = densityCatmullWeight(float(i - 1) - f.y);
    }
    float sum = 0.0;
    float lo = 1e30;
    float hi = -1e30;
    for (int j = 0; j < 4; j++) {
        int cy = densityWrapCell(base.y + j - 1);
        for (int i = 0; i < 4; i++) {
            int cx = densityWrapCell(base.x + i - 1);
            float s = sampleCellHitsTexel(ivec2(cx, cy), k);
            sum += s * (wx[i] * wy[j]);
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    return clamp(sum, lo, hi);
}

float sampleCellHits(vec2 uv, float lod, int k) {
    if (uUseMipmap && lod >= 0.5) {
        return textureLod(uLayersMip, vec3(uv, float(k)), lod).r * uToneScale;
    }
    float h;
    if (uInterpolation == INTERP_BOX)              h = sampleCellHitsBox(uv, k);
    else if (uInterpolation == INTERP_BIQUADRATIC) h = sampleCellHitsBiquad(uv, k);
    else if (uInterpolation == INTERP_BICUBIC)     h = sampleCellHitsBicubic(uv, k);
    else                                           h = sampleCellHitsLinear(uv, k);
    if (uUseMipmap && lod > 0.0) {
        float hm = textureLod(uLayersMip, vec3(uv, float(k)), lod).r * uToneScale;
        h = mix(h, hm, lod * 2.0);
    }
    return h;
}

vec4 layersColormap(vec2 uv, float lod, uvec4 inv, int col) {
    int inkMode = densityToInkMode(uLayerInks);
    int effInk = (inkMode == INK_MODE_TONE) ? INK_MODE_MIX : inkMode;
    vec4 effPaper = (inkMode == INK_MODE_TONE)
        ? (uToneInvert ? vec4(0.0, 0.0, 0.0, 1.0) : vec4(1.0, 1.0, 1.0, 1.0))
        : uLayerPaper;
    vec3 P = toneLin(effPaper.rgb);
    float denom = max(1e-7, uMaxValue - uMinValue);

    float oneMinusA = 1.0;
    float weightSum = 0.0;
    vec3 mixSum = vec3(0.0);
    vec3 lightSum = vec3(0.0);
    vec3 printFilt = vec3(1.0);

    for (int j = 0; j < uLayerCount; j++) {
        int k = uLayerOrbits ? j * uLayerCount + col : j;
        int c = uLayerOrbits ? j : layersSwap(int(get_perm_val(inv, uint(j))));
        float hits = max(0.0, sampleCellHits(uv, lod, k));
        float covD = densityCoverage(hits);
        float t = (covD - uMinValue) / denom;
        float px = max(1e-6, 0.5 * length(vec2(dFdx(t), dFdy(t))));
        float alpha = uLayerAlpha[c];
        if (alpha <= 0.0) continue;
        vec4 cm = cmMaskOutside(
            getColormapColorRow(t, uChannelColormaps, c, uCmWrap, uCmBanding, px),
            t, uCmWrap, uCmMaskBelowMin, px
        );
        float a = clamp(cm.a, 0.0, 1.0) * alpha;
        if (a <= 1e-5) continue;
        vec3 inkL = toneLin((cm.a > 1e-5) ? (cm.rgb / cm.a) : vec3(0.0));
        oneMinusA *= (1.0 - a);
        if (effInk == INK_MODE_MIX) {
            mixSum += a * inkL;
            weightSum += a;
        } else if (effInk == INK_MODE_PRINT) {
            printFilt *= vec3(1.0) - a * (vec3(1.0) - inkL);
        } else {
            lightSum += a * inkL;
        }
    }

    float cov = clamp(1.0 - oneMinusA, 0.0, 1.0);
    vec3 color = P;
    if (effInk == INK_MODE_MIX) {
        if (weightSum > 1e-6) color = mix(P, mixSum / weightSum, cov);
    } else if (effInk == INK_MODE_PRINT) {
        color = P * printFilt;
    } else {
        color = P + lightSum;
    }
    return inkOnPaper(color, effPaper);
}
#endif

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
#ifndef USE_CHANNEL_COLORMAP
    if (mask <= 0.0) {
        outColor = fieldFinishOutput(paper, paper, 0.0, uDataSource, uTransparency);
        return;
    }
#endif
    uvec4 perm = texelFetch(uFoldPermBuf, pix, 0);
    uvec4 inv = uLayerOrbits ? uvec4(0u) : layersInverse(perm);
    int col = uLayerOrbits ? int(get_perm_val(perm, 0u)) : 0;
    float lod = uUseMipmap ? max(0.0, log2(float(uLayerCell) * u_pixelSize * foldScale * length(uBufScale) * bendScale)) : 0.0;
    vec4 color;
#ifdef USE_CHANNEL_COLORMAP
    color = layersColormap(uv, lod, inv, col);
#else
    if (uUseMipmap && lod >= 0.5) {
        color = layersMipAt(uv, lod, inv, col);
    } else {
        if (uInterpolation == INTERP_BOX)              color = layersBox(uv, inv, col);
        else if (uInterpolation == INTERP_BIQUADRATIC) color = layersBiquad(uv, inv, col);
        else if (uInterpolation == INTERP_BICUBIC)     color = layersBicubic(uv, inv, col);
        else                                           color = layersLinear(uv, inv, col);
        if (uUseMipmap && lod > 0.0) {
            color = mix(color, layersMipAt(uv, lod, inv, col), lod * 2.0);
        }
    }
#endif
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
