/**
 * ns_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda, grad(mu)) and portable bilinear
 * sampling helpers for the orbifold Navier-Stokes solver.
 *
 * Coordinate conventions:
 *   - Texture UV space:    vUv in [0, 1]^2
 *   - Simulation space:    pnt = 2.0 * vUv - 1.0 in [-1, 1]^2
 *   - Metric kinds match OrbifoldFrame.js:
 *       0 = Euclidean  (mu = 1, gradMu = 0)
 *       1 = Hyperbolic (mu = max(minMu, 1 - |p - c|^2 / R^2))
 *       2 = Spherical  (mu = 1 + |p - c|^2 / R^2)
 */

export const nsCommon =
/*glsl*/`
#ifndef NS_COMMON_GLSL
#define NS_COMMON_GLSL

#define NS_METRIC_EUCLIDEAN  0
#define NS_METRIC_HYPERBOLIC 1
#define NS_METRIC_SPHERICAL  2

uniform int   uMetricKind;
uniform vec2  uMetricCenter;
uniform float uMetricRadius;
uniform float uMetricMinMu;
uniform bool  uManualFilter;

float nsEvalMu(vec2 uv) {
    if (uMetricKind == NS_METRIC_EUCLIDEAN) return 1.0;
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    vec2 d = (pnt - uMetricCenter) * invR;
    float r2 = dot(d, d);
    if (uMetricKind == NS_METRIC_HYPERBOLIC) {
        return max(uMetricMinMu, 1.0 - r2);
    }
    return 1.0 + r2;
}

vec2 nsEvalGradMu(vec2 uv) {
    if (uMetricKind == NS_METRIC_EUCLIDEAN) return vec2(0.0);
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    vec2 d = (pnt - uMetricCenter) * invR;
    if (uMetricKind == NS_METRIC_HYPERBOLIC) {
        float raw = 1.0 - dot(d, d);
        return (raw > uMetricMinMu) ? (-2.0 * d * invR) : vec2(0.0);
    }
    return 2.0 * d * invR;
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

#endif
`;
