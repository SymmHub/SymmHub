/**
 * lv_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda), explicit Euler CFL guard,
 * and portable bilinear sampling helpers for Cyclic Competition /
 * Generalized Lotka-Volterra.
 *
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu(p) = gain
 *   1 = Hyperbolic : mu(p) = max(minMu, gain * (1 - |p - c|^2 / R^2)) (Poincare disk)
 *   2 = Spherical  : mu(p) = gain * (1 + |p - c|^2 / R^2)             (stereographic)
 *   3 = Half-Plane : mu(p) = max(minMu, gain * |n . p - d| / R)       (Poincare UHP)
 *   4 = Kleinian   : mu(p) = sample(uMetricTex, uv).r                 (Kulkarni-Pinkall)
 */

export const LV_common =
/*glsl*/`
#ifndef SYMLV_COMMON_GLSL
#define SYMLV_COMMON_GLSL

#define LV_METRIC_EUCLIDEAN  0
#define LV_METRIC_HYPERBOLIC 1
#define LV_METRIC_SPHERICAL  2
#define LV_METRIC_HALFPLANE  3
#define LV_METRIC_KLEINIAN   4

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float lvSampleMetricTex(vec2 uv) {
    vec2 muv = clamp(uv, vec2(0.0), vec2(1.0));
    if (uManualFilter) {
        vec2 size = vec2(textureSize(uMetricTex, 0));
        vec2 tsize = 1.0 / size;
        vec2 st = muv * size - 0.5;
        vec2 iuv = floor(st);
        vec2 fuv = fract(st);
        float a = texture(uMetricTex, clamp((iuv + vec2(0.5, 0.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float b = texture(uMetricTex, clamp((iuv + vec2(1.5, 0.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float c = texture(uMetricTex, clamp((iuv + vec2(0.5, 1.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float d = texture(uMetricTex, clamp((iuv + vec2(1.5, 1.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
    }
    return texture(uMetricTex, muv).r;
}

float lvEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == LV_METRIC_EUCLIDEAN) return gain;
    if (uMetricKind == LV_METRIC_KLEINIAN) {
        return max(uMetricMinMu, lvSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    }
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == LV_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        return max(uMetricMinMu, abs(dot(n, pnt) - uMetricOffset) * invR * gain);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    float r2 = dot(d, d);
    if (uMetricKind == LV_METRIC_HYPERBOLIC) {
        return max(uMetricMinMu, (1.0 - r2) * gain);
    }
    return (1.0 + r2) * gain;
}

float lvEvalMu(vec2 uv) {
    return lvEvalMuFromPnt(uv * 2.0 - vec2(1.0));
}

float lvEvalDiffusionFactor(vec2 uv, bool useOrb, bool useLaplas9, float diff, float dt) {
    float factor = 1.0;
    if (useOrb) {
        float mu = lvEvalMu(uv);
        factor = mu * mu;
    }
    // Explicit Euler CFL guard: 9-pt Mehrstellen max eigenvalue is 6.4; 5-pt is 8.0.
    float eigMax = useLaplas9 ? 6.4 : 8.0;
    if (diff > 0.0 && dt > 0.0) {
        factor = min(factor, 1.85 / (dt * diff * eigMax));
    }
    return factor;
}

vec4 lvBilerp(sampler2D sam, vec2 uv) {
    vec2 size = vec2(textureSize(sam, 0));
    vec2 tsize = 1.0 / size;
    vec2 st = uv * size - 0.5;
    vec2 iuv = floor(st);
    vec2 fuv = fract(st);
    vec4 a = texture(sam, (iuv + vec2(0.5, 0.5)) * tsize);
    vec4 b = texture(sam, (iuv + vec2(1.5, 0.5)) * tsize);
    vec4 c = texture(sam, (iuv + vec2(0.5, 1.5)) * tsize);
    vec4 d = texture(sam, (iuv + vec2(1.5, 1.5)) * tsize);
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}

vec4 lvSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return lvBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 lvBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
    vec2 size = vec2(textureSize(sam, 0).xy);
    vec2 st = uv * size - 0.5;
    ivec2 sz = ivec2(size);
    ivec2 i0 = clamp(ivec2(floor(st)), ivec2(0), sz - ivec2(1));
    ivec2 i1 = clamp(i0 + ivec2(1),    ivec2(0), sz - ivec2(1));
    vec2 fuv = fract(st);
    vec4 a = texelFetch(sam, ivec3(i0.x, i0.y, slice), 0);
    vec4 b = texelFetch(sam, ivec3(i1.x, i0.y, slice), 0);
    vec4 c = texelFetch(sam, ivec3(i0.x, i1.y, slice), 0);
    vec4 d = texelFetch(sam, ivec3(i1.x, i1.y, slice), 0);
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}

vec4 lvSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return lvBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

float lvPick4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

#endif
`;
