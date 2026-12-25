/**
 * ch_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda), 4th-order biharmonic CFL guard,
 * and portable bilinear / array sampling helpers for Multi-Phase &
 * Non-Reciprocal Cahn-Hilliard.
 *
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu(p) = gain
 *   1 = Hyperbolic : mu(p) = max(minMu, gain * (1 - |p - c|^2 / R^2)) (Poincare disk)
 *   2 = Spherical  : mu(p) = gain * (1 + |p - c|^2 / R^2)             (stereographic)
 *   3 = Half-Plane : mu(p) = max(minMu, gain * |n . p - d| / R)       (Poincare UHP)
 *   4 = Kleinian   : mu(p) = sample(uMetricTex, uv).r                 (Kulkarni-Pinkall)
 */

export const CH_common =
/*glsl*/`
#ifndef SYMCH_COMMON_GLSL
#define SYMCH_COMMON_GLSL

#define CH_METRIC_EUCLIDEAN  0
#define CH_METRIC_HYPERBOLIC 1
#define CH_METRIC_SPHERICAL  2
#define CH_METRIC_HALFPLANE  3
#define CH_METRIC_KLEINIAN   4

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float chSampleMetricTex(vec2 uv) {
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

float chEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    float mu = gain;
    if (uMetricKind == CH_METRIC_KLEINIAN) {
        mu = max(uMetricMinMu, chSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    } else if (uMetricKind != CH_METRIC_EUCLIDEAN) {
        float invR = 1.0 / max(uMetricRadius, 1e-5);
        if (uMetricKind == CH_METRIC_HALFPLANE) {
            vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
            mu = max(uMetricMinMu, abs(dot(n, pnt) - uMetricOffset) * invR * gain);
        } else {
            vec2 d = (pnt - uMetricCenter) * invR;
            float r2 = dot(d, d);
            if (uMetricKind == CH_METRIC_HYPERBOLIC) {
                mu = max(uMetricMinMu, (1.0 - r2) * gain);
            } else {
                mu = (1.0 + r2) * gain;
            }
        }
    }
    // Cap extreme stereographic mu so mu^4 remains strictly finite in FP32/FP16.
    return clamp(mu, 0.0, 8.0);
}

float chEvalMu2(vec2 uv, bool useOrb) {
    if (!useOrb) return 1.0;
    float mu = chEvalMuFromPnt(uv * 2.0 - vec2(1.0));
    return mu * mu;
}

// Analytical 4th-order biharmonic CFL guard for explicit 2-pass Cahn-Hilliard:
//   dtEff * M * (sLoc * mu^2 * eigMax + eps^2 * mu^4 * eigMax^2) <= 1.75
// On Euclidean grids with moderate dt, dtEff == dt identically so discrete mass
// conservation holds to machine precision; on curved metrics (mu^4 stiffness) or
// aggressive sliders, dtEff smoothly caps without distorting epsilon.
float chEvalDtEff(
    float mu2,
    bool  useLaplas9,
    float mobility,
    float epsilon,
    float chi,
    float alphaNr,
    float dt
) {
    if (dt <= 0.0 || mobility <= 0.0) return max(0.0, dt);
    float eigMax = useLaplas9 ? 6.4 : 8.0;
    float sLoc = 2.0 + 6.0 * max(0.0, chi) + 2.0 * abs(alphaNr);
    float eps2 = epsilon * epsilon;
    float stiffness = mobility * (sLoc * mu2 * eigMax + eps2 * mu2 * mu2 * eigMax * eigMax);
    if (stiffness <= 1e-8) return dt;
    return min(dt, 1.75 / stiffness);
}

// Double-well derivative f'(c) = 2*c*(1 - c)*(1 - 2*c) on [0, 1], with exact
// C^1 quadratic potential extension outside [0, 1] (f'(c) = 2*c for c < 0 and
// 2*(c - 1) for c > 1). This keeps f''(c) bounded in [-1, 2] everywhere so
// sharp orbifold wall corners never trigger explicit period-2 blowups.
float chDoubleWellPrime(float c) {
    if (c < 0.0) return 2.0 * c;
    if (c > 1.0) return 2.0 * (c - 1.0);
    return 2.0 * c * (1.0 - c) * (1.0 - 2.0 * c);
}

vec4 chBilerp(sampler2D sam, vec2 uv) {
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

vec4 chSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return chBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 chBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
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

vec4 chSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return chBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

float chPick4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

#endif
`;
