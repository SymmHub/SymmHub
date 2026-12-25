/**
 * chns_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda, grad(mu)), 4th-order biharmonic
 * and explicit capillary CFL guards, C^1-extended double-well potential, and
 * portable bilinear / array sampling helpers for Cahn-Hilliard–Navier-Stokes.
 *
 * Coordinate conventions:
 *   - Texture UV space: vUv in [0, 1]^2
 *   - Simulation space: pnt = 2.0 * vUv - 1.0 in [-1, 1]^2
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu = gain
 *   1 = Hyperbolic : mu = max(minMu, gain * (1 - |p - c|^2 / R^2))
 *   2 = Spherical  : mu = gain * (1 + |p - c|^2 / R^2)
 *   3 = Half-Plane : mu = max(minMu, gain * |n . p - d| / R)
 *   4 = Kleinian   : mu = sample(uMetricTex, uv).r (Kulkarni-Pinkall)
 */

export const CHNS_common =
/*glsl*/`
#ifndef SYMCHNS_COMMON_GLSL
#define SYMCHNS_COMMON_GLSL

#define CHNS_METRIC_EUCLIDEAN  0
#define CHNS_METRIC_HYPERBOLIC 1
#define CHNS_METRIC_SPHERICAL  2
#define CHNS_METRIC_HALFPLANE  3
#define CHNS_METRIC_KLEINIAN   4

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float chnsSampleMetricTex(vec2 uv) {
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

float chnsEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    float mu = gain;
    if (uMetricKind == CHNS_METRIC_KLEINIAN) {
        mu = max(uMetricMinMu, chnsSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    } else if (uMetricKind != CHNS_METRIC_EUCLIDEAN) {
        float invR = 1.0 / max(uMetricRadius, 1e-5);
        if (uMetricKind == CHNS_METRIC_HALFPLANE) {
            vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
            mu = max(uMetricMinMu, abs(dot(n, pnt) - uMetricOffset) * invR * gain);
        } else {
            vec2 d = (pnt - uMetricCenter) * invR;
            float r2 = dot(d, d);
            if (uMetricKind == CHNS_METRIC_HYPERBOLIC) {
                mu = max(uMetricMinMu, (1.0 - r2) * gain);
            } else {
                mu = (1.0 + r2) * gain;
            }
        }
    }
    // Cap extreme stereographic mu so mu^4 remains strictly finite in FP32/FP16.
    return clamp(mu, 0.0, 8.0);
}

float chnsEvalMu(vec2 uv) {
    return chnsEvalMuFromPnt(uv * 2.0 - vec2(1.0));
}

float chnsEvalMu2(vec2 uv, bool useOrb) {
    if (!useOrb) return 1.0;
    float mu = chnsEvalMuFromPnt(uv * 2.0 - vec2(1.0));
    return mu * mu;
}

vec2 chnsEvalGradMu(vec2 uv) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == CHNS_METRIC_EUCLIDEAN) return vec2(0.0);
    if (uMetricKind == CHNS_METRIC_KLEINIAN) {
        float muC = max(uMetricMinMu, chnsSampleMetricTex(uv));
        if (muC <= uMetricMinMu + 1e-6) return vec2(0.0);
        vec2 sz = vec2(textureSize(uMetricTex, 0));
        float eps = 1.0 / max(min(sz.x, sz.y), 16.0);
        float gx = (chnsSampleMetricTex(uv + vec2(eps, 0.0)) - chnsSampleMetricTex(uv - vec2(eps, 0.0))) / (4.0 * eps);
        float gy = (chnsSampleMetricTex(uv + vec2(0.0, eps)) - chnsSampleMetricTex(uv - vec2(0.0, eps))) / (4.0 * eps);
        return vec2(gx, gy);
    }
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == CHNS_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        float signedD = dot(n, pnt) - uMetricOffset;
        float raw = abs(signedD) * invR * gain;
        float sgn = (signedD >= 0.0) ? 1.0 : -1.0;
        return (raw > uMetricMinMu) ? (sgn * n * invR * gain) : vec2(0.0);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    if (uMetricKind == CHNS_METRIC_HYPERBOLIC) {
        float raw = (1.0 - dot(d, d)) * gain;
        return (raw > uMetricMinMu) ? (-2.0 * d * invR * gain) : vec2(0.0);
    }
    return 2.0 * d * invR * gain;
}

// Analytical 4th-order biharmonic CFL guard for explicit 2-pass Cahn-Hilliard:
//   dtEff * M * (sLoc * mu^2 * eigMax + eps^2 * mu^4 * eigMax^2) <= 1.75
float chnsEvalChDtEff(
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

// Explicit capillary-wave CFL guard for Korteweg forcing:
//   dtCap = min(dt, 0.35 / sqrt(max(sigma, 0) * mu^2 * (1 + chi + eps^2 * mu^2)))
// Keeps explicit surface-tension coupling bounded on curved metrics (H2/S2)
// and under aggressive sigma slider drags.
float chnsEvalCapillaryDtEff(
    float mu,
    float sigma,
    float epsilon,
    float chi,
    float dt
) {
    if (dt <= 0.0 || abs(sigma) <= 1e-8) return max(0.0, dt);
    float mu2 = mu * mu;
    float stiff = abs(sigma) * mu2 * (1.0 + max(0.0, chi) + epsilon * epsilon * mu2);
    if (stiff <= 1e-8) return dt;
    return min(dt, 0.35 / sqrt(stiff));
}

// Double-well derivative f'(c) = 2*c*(1 - c)*(1 - 2*c) on [0, 1], with exact
// C^1 quadratic potential extension outside [0, 1] so f''(c) stays in [-1, 2].
float chnsDoubleWellPrime(float c) {
    if (c < 0.0) return 2.0 * c;
    if (c > 1.0) return 2.0 * (c - 1.0);
    return 2.0 * c * (1.0 - c) * (1.0 - 2.0 * c);
}

vec4 chnsBilerp(sampler2D sam, vec2 uv) {
    vec2 size = vec2(textureSize(sam, 0));
    vec2 tsize = 1.0 / size;
    vec2 st = uv * size - 0.5;
    vec2 iuv = floor(st);
    vec2 fuv = fract(st);
    vec4 a = texture(sam, clamp((iuv + vec2(0.5, 0.5)) * tsize, vec2(0.0), vec2(1.0)));
    vec4 b = texture(sam, clamp((iuv + vec2(1.5, 0.5)) * tsize, vec2(0.0), vec2(1.0)));
    vec4 c = texture(sam, clamp((iuv + vec2(0.5, 1.5)) * tsize, vec2(0.0), vec2(1.0)));
    vec4 d = texture(sam, clamp((iuv + vec2(1.5, 1.5)) * tsize, vec2(0.0), vec2(1.0)));
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}

vec4 chnsSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return chnsBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 chnsBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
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

vec4 chnsSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return chnsBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

float chnsPick4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

#endif
`;
