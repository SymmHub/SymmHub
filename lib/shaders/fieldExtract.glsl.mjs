/**
 * fieldExtract.glsl.mjs
 *
 * Unified multidimensional feature extraction:
 *   - Scalar extraction across arbitrary channels (.x/.y/.z/.w), norms (|xy|,
 *     |yz|, |xyz|), angles (arg(xy), arg(yz), world-space vec2 angle), abs,
 *     luminance, sum.
 *   - Complex wave-intensity extraction shared by multi-component CGLE and
 *     1-field Z_N/D_N phase-twist shaders.
 *   - Smooth HSV direction+speed flow-wheel coloring for vec2 fields.
 *   - Hue rotation around the grey axis (cosine-palette hue shift).
 */

export const fieldExtract =
/*glsl*/`
#ifndef PI
#define PI 3.1415926535897932384626433832795
#endif

// Keep 0..5 aligned with legacy DATA_SOURCE_U..DATA_SOURCE_ABSV in texUtils.
#define FIELD_SRC_CH0         0
#define FIELD_SRC_CH1         1
#define FIELD_SRC_MOD_XY      2
#define FIELD_SRC_ARG_XY      3
#define FIELD_SRC_ABS_CH0     4
#define FIELD_SRC_ABS_CH1     5
#define FIELD_SRC_CH2         6
#define FIELD_SRC_CH3         7
#define FIELD_SRC_ABS_CH2     8
#define FIELD_SRC_MOD_YZ      9
#define FIELD_SRC_ARG_YZ      10
#define FIELD_SRC_MOD_XYZ     11
#define FIELD_SRC_LUMA        12
#define FIELD_SRC_WORLD_ANGLE 13
#define FIELD_SRC_SUM_XY      14

// Complex wave extractor modes (matches ComplexColorLayers.COMPLEX_WAVE_MODES)
#define COMPLEX_WAVE_CREST        0
#define COMPLEX_WAVE_BANDS        1
#define COMPLEX_WAVE_AMPLITUDE    2
#define COMPLEX_WAVE_PHASE_SHADED 3

float fieldExtractScalar(vec4 v, int srcMode, vec2 worldVec) {
    switch (srcMode) {
        default:
        case FIELD_SRC_CH0:         return v.x;
        case FIELD_SRC_CH1:         return v.y;
        case FIELD_SRC_MOD_XY:      return length(v.xy);
        case FIELD_SRC_ARG_XY:      return atan(v.y, v.x) / PI;
        case FIELD_SRC_ABS_CH0:     return abs(v.x);
        case FIELD_SRC_ABS_CH1:     return abs(v.y);
        case FIELD_SRC_CH2:         return v.z;
        case FIELD_SRC_CH3:         return v.w;
        case FIELD_SRC_ABS_CH2:     return abs(v.z);
        case FIELD_SRC_MOD_YZ:      return length(v.yz);
        case FIELD_SRC_ARG_YZ:      return atan(v.z, v.y) / PI;
        case FIELD_SRC_MOD_XYZ:     return length(v.xyz);
        case FIELD_SRC_LUMA:        return dot(v.rgb, vec3(0.299, 0.587, 0.114));
        case FIELD_SRC_WORLD_ANGLE: return atan(worldVec.y, worldVec.x) / PI;
        case FIELD_SRC_SUM_XY:      return v.x + v.y;
    }
}

// Smooth HSV direction+magnitude color wheel for 2D vector fields (premultiplied RGBA).
vec4 fieldFlowWheelRGBA(vec2 vWorld, float gain) {
    float mag = length(vWorld) * max(gain, 1e-4);
    float normMag = clamp(mag / (1.0 + 0.35 * mag), 0.0, 1.0);
    float h = fract(atan(vWorld.y, vWorld.x) * 0.15915494309189535 + 1.0);
    vec3 k = vec3(1.0, 2.0 / 3.0, 1.0 / 3.0);
    vec3 p = abs(fract(vec3(h) + k) * 6.0 - 3.0);
    vec3 rgb = clamp(p - 1.0, 0.0, 1.0);
    float alpha = clamp(normMag, 0.0, 1.0);
    return vec4(rgb * normMag, alpha);
}

// Shared un-clamped S_N-equivariant complex wave feature extractor (gain = 1).
float fieldEvalComplexWaveRaw(
    vec2 z,
    int waveMode,
    float waveFreq,
    float phaseOffset,
    out float amp2,
    out float shade
) {
    amp2 = dot(z, z);
    float r = sqrt(amp2);
    if (r <= 1e-6) {
        shade = 0.5;
        return 0.0;
    }
    float phi = atan(z.y, z.x);
    float cPhase = cos(waveFreq * phi + phaseOffset);
    shade = 0.55 + 0.45 * cPhase;

    if (waveMode == COMPLEX_WAVE_AMPLITUDE || waveMode == COMPLEX_WAVE_PHASE_SHADED) {
        return r;
    }
    if (waveMode == COMPLEX_WAVE_BANDS) {
        return r * (0.5 + 0.5 * cPhase);
    }
    // COMPLEX_WAVE_CREST (and default)
    float cs = cos(phaseOffset);
    float sn = sin(phaseOffset);
    float reRot = z.x * cs - z.y * sn;
    return 0.5 * (r + reRot);
}

// Shared S_N-equivariant complex wave density extractor.
float fieldEvalComplexWave(
    vec2 z,
    int waveMode,
    float waveFreq,
    float phaseOffset,
    float waveGain,
    out float amp2,
    out float shade
) {
    return clamp(fieldEvalComplexWaveRaw(z, waveMode, waveFreq, phaseOffset, amp2, shade) * waveGain, 0.0, 1.0);
}

// Rotate RGB hue around the neutral grey axis (matches SymChaos cosine palette).
vec3 fieldHueTurn(vec3 rgb, float angle) {
    const vec3 k = vec3(0.5773502691896258);
    float cs = cos(angle);
    float sn = sin(angle);
    return rgb * cs + cross(k, rgb) * sn + k * (dot(k, rgb) * (1.0 - cs));
}
`;
