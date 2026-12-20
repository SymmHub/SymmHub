/**
 * ns_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda, grad(mu)) and portable bilinear
 * sampling helpers for the orbifold Navier-Stokes solver.
 *
 * Coordinate conventions:
 *   - Texture UV space:    vUv in [0, 1]^2
 *   - Simulation space:    pnt = 2.0 * vUv - 1.0 in [-1, 1]^2
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu = gain
 *   1 = Hyperbolic : mu = max(minMu, gain * (1 - |p - c|^2 / R^2))
 *   2 = Spherical  : mu = gain * (1 + |p - c|^2 / R^2)
 *   3 = Half-Plane : mu = max(minMu, gain * |n . p - d| / R)
 *   4 = Kleinian   : mu = sample(uMetricTex, uv).r (Kulkarni-Pinkall)
 */

export const nsCommon =
/*glsl*/`
#ifndef NS_COMMON_GLSL
#define NS_COMMON_GLSL

#define NS_METRIC_EUCLIDEAN  0
#define NS_METRIC_HYPERBOLIC 1
#define NS_METRIC_SPHERICAL  2
#define NS_METRIC_HALFPLANE  3
#define NS_METRIC_KLEINIAN   4

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float nsSampleMetricTex(vec2 uv) {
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

float nsEvalMu(vec2 uv) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == NS_METRIC_EUCLIDEAN) return gain;
    if (uMetricKind == NS_METRIC_KLEINIAN) {
        return max(uMetricMinMu, nsSampleMetricTex(uv));
    }
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == NS_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        float raw = abs(dot(n, pnt) - uMetricOffset) * invR * gain;
        return max(uMetricMinMu, raw);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    float r2 = dot(d, d);
    if (uMetricKind == NS_METRIC_HYPERBOLIC) {
        return max(uMetricMinMu, (1.0 - r2) * gain);
    }
    return (1.0 + r2) * gain;
}

vec2 nsEvalGradMu(vec2 uv) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == NS_METRIC_EUCLIDEAN) return vec2(0.0);
    if (uMetricKind == NS_METRIC_KLEINIAN) {
        float muC = max(uMetricMinMu, nsSampleMetricTex(uv));
        if (muC <= uMetricMinMu + 1e-6) return vec2(0.0);
        vec2 sz = vec2(textureSize(uMetricTex, 0));
        float eps = 1.0 / max(min(sz.x, sz.y), 16.0);
        float gx = (nsSampleMetricTex(uv + vec2(eps, 0.0)) - nsSampleMetricTex(uv - vec2(eps, 0.0))) / (4.0 * eps);
        float gy = (nsSampleMetricTex(uv + vec2(0.0, eps)) - nsSampleMetricTex(uv - vec2(0.0, eps))) / (4.0 * eps);
        return vec2(gx, gy);
    }
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == NS_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        float signedD = dot(n, pnt) - uMetricOffset;
        float raw = abs(signedD) * invR * gain;
        float sgn = (signedD >= 0.0) ? 1.0 : -1.0;
        return (raw > uMetricMinMu) ? (sgn * n * invR * gain) : vec2(0.0);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    if (uMetricKind == NS_METRIC_HYPERBOLIC) {
        float raw = (1.0 - dot(d, d)) * gain;
        return (raw > uMetricMinMu) ? (-2.0 * d * invR * gain) : vec2(0.0);
    }
    return 2.0 * d * invR * gain;
}

vec4 nsBilerp(sampler2D sam, vec2 uv) {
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

vec4 nsSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return nsBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 nsBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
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

vec4 nsSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return nsBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

#ifdef NS_LAYER_MODE
uniform int uLayerIndex;
#define NS_SAMPLER highp sampler2DArray
#define NS_TEX_SIZE(s) vec2(textureSize(s, 0).xy)
#define NS_TEX(s, uv) texture(s, vec3(uv, float(uLayerIndex)))
#define NS_SAMPLE(s, uv) nsSampleArray(s, uv, uLayerIndex)
#else
#define NS_SAMPLER sampler2D
#define NS_TEX_SIZE(s) vec2(textureSize(s, 0))
#define NS_TEX(s, uv) texture(s, uv)
#define NS_SAMPLE(s, uv) nsSample(s, uv)
#endif

#endif
`;
