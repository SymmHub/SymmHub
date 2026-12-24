/**
 * complexColorLayers.glsl.mjs
 *
 * Infinite-plane subgroup color-symmetric complex-to-ink compositor and
 * 1-field Z_N / D_N phase-twist compositor.
 * Built on the shared fieldFrame, fieldSample, fieldExtract, and inkComposite modules.
 */

export const complexColorLayers =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uDataSource;

uniform bool             uUseFoldBuf;
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;

uniform highp sampler2DArray uComplexLayers;
uniform int   uLayerCount;    // N in [2, 24]
uniform int   uSliceCount;    // ceil(N / 2) in [1, 12]
uniform int   uPlacement;
uniform int   uInkMode;
uniform int   uWaveMode;
uniform float uPhaseOffset;   // radians
uniform float uWaveFreq;      // harmonic multiplier m >= 1
uniform float uWaveGain;      // intensity scale
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

#ifdef USE_CHANNEL_COLORMAP
uniform sampler2D uChannelColormaps;
uniform float     uMinValue;
uniform float     uMaxValue;
uniform float     uCmBanding;
uniform int       uCmWrap;
uniform bool      uCmMaskBelowMin;
#endif

vec4 compositeComplexLayers(vec2 uv, uvec4 perm) {
    InkAccum acc = inkInit();
#ifdef USE_CHANNEL_COLORMAP
    float denom = max(1e-7, uMaxValue - uMinValue);
#endif

    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 packed = fieldSampleArraySlice(uComplexLayers, uv, s, uInterpolation);
        int baseIdx = s * 2;
        for (int p = 0; p < 2; p++) {
            int j = baseIdx + p;
            if (j >= uLayerCount) break;
            int c = fieldSwapHome(int(get_perm_val(perm, uint(j))), uPlacement);
            float alphaC = uLayerAlpha[c];
            vec2 z = (p == 0) ? packed.xy : packed.zw;
            float amp2, shade;
#ifdef USE_CHANNEL_COLORMAP
            float rawVal = fieldEvalComplexWaveRaw(z, uWaveMode, uWaveFreq, uPhaseOffset, amp2, shade);
            float t = (rawVal - uMinValue) / denom;
            float px = max(1e-6, 0.5 * length(vec2(dFdx(t), dFdy(t))));
            if (alphaC <= 1e-5) continue;
            vec4 cm = cmMaskOutside(
                getColormapColorRow(t, uChannelColormaps, c, uCmWrap, uCmBanding, px),
                t, uCmWrap, uCmMaskBelowMin, px
            );
            vec3 cmRgb = (cm.a > 1e-5) ? (cm.rgb / cm.a) : vec3(0.0);
            if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
                if (uInkMode == INK_MODE_PRINT) {
                    inkAccumScalar(acc, clamp(cm.a * (0.35 + 0.65 * shade), 0.0, 1.0), cmRgb, alphaC, uInkMode);
                } else {
                    inkAccumScalar(acc, cm.a, cmRgb * shade, alphaC, uInkMode);
                }
            } else {
                inkAccumScalar(acc, cm.a, cmRgb, alphaC, uInkMode);
            }
#else
            if (alphaC <= 1e-5) continue;
            float dens = fieldEvalComplexWave(z, uWaveMode, uWaveFreq, uPhaseOffset, uWaveGain, amp2, shade);
            vec3 ink = uLayerColors[c];

            if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
                inkAccumPhaseShaded(acc, sqrt(amp2), amp2, shade, uWaveGain, ink, alphaC, uInkMode);
            } else {
                inkAccumScalar(acc, dens, ink, alphaC, uInkMode);
            }
#endif
        }
    }

    return inkResolveStandard(acc, uInkMode, uPaperColor, INK_LIGHT_SHOULDER);
}

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(uUseFoldBuf, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0.0);
        return;
    }
    uvec4 perm = uUseFoldBuf ? texelFetch(uFoldPermBuf, pix, 0) : perm_identity(uint(uLayerCount));
    vec4 paper = fieldPremultPaper(uPaperColor, uInkMode == INK_MODE_LIGHT);

    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
#ifndef USE_CHANNEL_COLORMAP
    if (mask <= 0.0) {
        outColor = fieldFinishOutput(paper, paper, 0.0, uDataSource, uTransparency);
        return;
    }
#endif

    vec4 color = compositeComplexLayers(uv, perm);
    outColor = fieldFinishOutput(color, paper, mask, uDataSource, uTransparency);
}
`;

/**
 * complexPhaseTwist
 *
 * Infinite-plane 1-field Z_N / D_N phase-twisted CGLE / Gray-Scott renderer.
 * Samples a single complex field (channelOffset 0 = .xy, 1 = .yz), applies
 * fieldApplyPhaseTwist(), maps arg(A(q)) smoothly across uLayerColors[0..N-1],
 * and resolves via the shared inkComposite module.
 */
export const complexPhaseTwist =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uDataSource;

uniform bool             uUseFoldBuf;
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;

uniform sampler2D uPhaseField;
uniform int   uLayerCount;         // cyclic/dihedral order N in [2, 24]
uniform int   uPhaseChannelOffset; // 0 = .xy (GL), 1 = .yz (Gray-Scott U, ReZ, ImZ)
uniform bool  uAllowDihedral;      // true -> conjugate on orientation-reversing perm in D_N
uniform int   uInkMode;
uniform int   uWaveMode;
uniform float uPhaseOffset;        // radians
uniform float uWaveFreq;           // harmonic multiplier m >= 1 (rounded for Z_N invariance)
uniform float uWaveGain;           // intensity scale
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

#ifdef USE_CHANNEL_COLORMAP
uniform sampler2D uChannelColormaps;
uniform float     uMinValue;
uniform float     uMaxValue;
uniform float     uCmBanding;
uniform int       uCmWrap;
uniform bool      uCmMaskBelowMin;
#endif

vec4 shadePhaseTwist(vec2 uv, uvec4 perm) {
    int n = max(2, min(uLayerCount, MAX_COLORS_COUNT));
    vec4 rawTex = fieldSampleTex2D(uPhaseField, uv, uInterpolation);
    vec2 z = fieldPickPair(rawTex, uPhaseChannelOffset);
    vec2 zRot = fieldApplyPhaseTwist(z, perm, n, uAllowDihedral);

    float amp2 = dot(zRot, zRot);
    float r = sqrt(amp2);
    float phi = (r > 1e-6) ? atan(zRot.y, zRot.x) : 0.0;
    float tNorm = fract((phi + uPhaseOffset) * 0.15915494309189535) * float(n);
    int i0 = int(floor(tNorm)) % n;
    int i1 = (i0 + 1) % n;
    float frac = fract(tNorm);
    float alphaC = mix(uLayerAlpha[i0], uLayerAlpha[i1], frac);

    float mHarm = max(1.0, floor(uWaveFreq + 0.5));
    float cPhase = cos(float(n) * mHarm * phi + uPhaseOffset);
    float shade = 0.55 + 0.45 * cPhase;

#ifdef USE_CHANNEL_COLORMAP
    float rawVal = (uWaveMode == COMPLEX_WAVE_AMPLITUDE || uWaveMode == COMPLEX_WAVE_PHASE_SHADED)
        ? r
        : ((uWaveMode == COMPLEX_WAVE_BANDS)
            ? (r * (0.5 + 0.5 * cPhase))
            : (r * (0.55 + 0.45 * cPhase)));
    float denom = max(1e-7, uMaxValue - uMinValue);
    float t = (rawVal - uMinValue) / denom;
    float px = max(1e-6, 0.5 * length(vec2(dFdx(t), dFdy(t))));
    if (r <= 1e-6) {
        return fieldPremultPaper(uPaperColor, uInkMode == INK_MODE_LIGHT);
    }
    vec4 cm0 = getColormapColorRow(t, uChannelColormaps, i0, uCmWrap, uCmBanding, px);
    vec4 cm1 = getColormapColorRow(t, uChannelColormaps, i1, uCmWrap, uCmBanding, px);
    vec4 cm = cmMaskOutside(mix(cm0, cm1, frac), t, uCmWrap, uCmMaskBelowMin, px);
    vec3 cmRgb = (cm.a > 1e-5) ? (cm.rgb / cm.a) : vec3(0.0);

    InkAccum acc = inkInit();
    if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
        if (uInkMode == INK_MODE_PRINT) {
            inkAccumScalar(acc, clamp(cm.a * (0.35 + 0.65 * shade), 0.0, 1.0), cmRgb, alphaC, uInkMode);
        } else {
            inkAccumScalar(acc, cm.a, cmRgb * shade, alphaC, uInkMode);
        }
    } else {
        inkAccumScalar(acc, cm.a, cmRgb, alphaC, uInkMode);
    }
    return inkResolveStandard(acc, uInkMode, uPaperColor, INK_LIGHT_SHOULDER);
#else
    if (r <= 1e-6) {
        return fieldPremultPaper(uPaperColor, uInkMode == INK_MODE_LIGHT);
    }
    vec3 rawInk = mix(uLayerColors[i0], uLayerColors[i1], frac);

    InkAccum acc = inkInit();
    if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
        inkAccumPhaseShaded(acc, r, amp2, shade, uWaveGain, rawInk, alphaC, uInkMode);
    } else {
        float dens = (uWaveMode == COMPLEX_WAVE_AMPLITUDE)
            ? clamp(r * uWaveGain, 0.0, 1.0)
            : ((uWaveMode == COMPLEX_WAVE_BANDS)
                ? clamp(r * (0.5 + 0.5 * cPhase) * uWaveGain, 0.0, 1.0)
                : clamp(r * (0.55 + 0.45 * cPhase) * uWaveGain, 0.0, 1.0));
        inkAccumScalar(acc, dens, rawInk, alphaC, uInkMode);
    }

    return inkResolveStandard(acc, uInkMode, uPaperColor, INK_LIGHT_SHOULDER);
#endif
}

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(uUseFoldBuf, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0.0);
        return;
    }
    uvec4 perm = uUseFoldBuf ? texelFetch(uFoldPermBuf, pix, 0) : perm_identity(uint(max(2, uLayerCount)));
    vec4 paper = fieldPremultPaper(uPaperColor, uInkMode == INK_MODE_LIGHT);

    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
#ifndef USE_CHANNEL_COLORMAP
    if (mask <= 0.0) {
        outColor = fieldFinishOutput(paper, paper, 0.0, uDataSource, uTransparency);
        return;
    }
#endif

    vec4 color = shadePhaseTwist(uv, perm);
    outColor = fieldFinishOutput(color, paper, mask, uDataSource, uTransparency);
}
`;
