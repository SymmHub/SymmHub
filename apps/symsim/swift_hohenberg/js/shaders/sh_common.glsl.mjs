/**
 * sh_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda), analytical CFL guards for
 * 4th-order Swift-Hohenberg / PFC and 8th-order Lifshitz-Petrich operators,
 * G-invariant spatial modulation r(p), and portable bilinear/array samplers.
 *
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu(p) = gain
 *   1 = Hyperbolic : mu(p) = max(minMu, gain * (1 - |p - c|^2 / R^2))
 *   2 = Spherical  : mu(p) = gain * (1 + |p - c|^2 / R^2)
 *   3 = Half-Plane : mu(p) = max(minMu, gain * |n . p - d| / R)
 *   4 = Kleinian   : mu(p) = sample(uMetricTex, uv).r
 */

export const SH_common =
/*glsl*/`
#ifndef SYMSH_COMMON_GLSL
#define SYMSH_COMMON_GLSL

#define SH_METRIC_EUCLIDEAN  0
#define SH_METRIC_HYPERBOLIC 1
#define SH_METRIC_SPHERICAL  2
#define SH_METRIC_HALFPLANE  3
#define SH_METRIC_KLEINIAN   4

#define SH_RMOD_OFF         0
#define SH_RMOD_CENTER_BUMP 1
#define SH_RMOD_CENTER_DIP  2
#define SH_RMOD_RING        3
#define SH_RMOD_METRIC      4

#define SH_LP_RATIO 1.9318516525781366

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float shSampleMetricTex(vec2 uv) {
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

float shEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    float mu = gain;
    if (uMetricKind == SH_METRIC_KLEINIAN) {
        mu = max(uMetricMinMu, shSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    } else if (uMetricKind != SH_METRIC_EUCLIDEAN) {
        float invR = 1.0 / max(uMetricRadius, 1e-5);
        if (uMetricKind == SH_METRIC_HALFPLANE) {
            vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
            mu = max(uMetricMinMu, abs(dot(n, pnt) - uMetricOffset) * invR * gain);
        } else {
            vec2 d = (pnt - uMetricCenter) * invR;
            float r2 = dot(d, d);
            if (uMetricKind == SH_METRIC_HYPERBOLIC) {
                mu = max(uMetricMinMu, (1.0 - r2) * gain);
            } else {
                mu = (1.0 + r2) * gain;
            }
        }
    }
    // Cap extreme stereographic mu so high-order biharmonic/LP terms stay finite.
    return clamp(mu, 0.0, 6.0);
}

float shEvalMu2(vec2 uv, bool useOrb) {
    if (!useOrb) return 1.0;
    float mu = shEvalMuFromPnt(uv * 2.0 - vec2(1.0));
    return mu * mu;
}

// Spatial heterogeneity r(p) inspired by VisualPDE's Heterogeneous Swift-Hohenberg.
// Evaluated inside fundamental domain F before halo symmetrization, so global
// G-invariance holds identically across the entire orbifold plane.
float shEvalRMod(
    vec2  uv,
    float mu,
    float rBase,
    int   rModMode,
    float rModAmp,
    vec2  domCenter,
    float domRadius
) {
    if (rModMode == SH_RMOD_OFF || abs(rModAmp) <= 1e-6) {
        return rBase;
    }
    vec2 pnt = uv * 2.0 - vec2(1.0);
    float domR = max(0.15, domRadius);
    vec2 rel = (pnt - domCenter) / domR;
    float r2 = dot(rel, rel);
    float r = rBase;
    if (rModMode == SH_RMOD_CENTER_BUMP) {
        r += rModAmp * exp(-r2 * 4.5);
    } else if (rModMode == SH_RMOD_CENTER_DIP) {
        r -= rModAmp * exp(-r2 * 4.5);
    } else if (rModMode == SH_RMOD_RING) {
        float dist = sqrt(r2) - 0.55;
        r += rModAmp * exp(-(dist * dist) / 0.0484);
    } else if (rModMode == SH_RMOD_METRIC) {
        r += rModAmp * clamp(mu - 1.0, -2.0, 2.0);
    }
    return clamp(r, -2.0, 2.0);
}

// Analytical explicit CFL guard covering:
//   - Standard SH (4th order, opMax = max(k0^2, eigMax*mu^2 - k0^2)^2)
//   - Conserved PFC (6th order, extra factor eigMax*mu^2 from outer Delta_g)
//   - Lifshitz-Petrich (8th order, opMax = lpC * L1^2 * L2^2; 10th order with PFC)
float shEvalDtEff(
    float mu2,
    bool  useLaplas9,
    float k0,
    float rBase,
    float rModAmp,
    float bVal,
    float kappa,
    bool  usePFC,
    bool  useLP,
    float lpC,
    float dt
) {
    if (dt <= 0.0) return 0.0;
    float eigMax = useLaplas9 ? 6.4 : 8.0;
    float k1Sq = k0 * k0;
    float l1 = max(k1Sq, eigMax * mu2 - k1Sq);
    float opMax;
    if (useLP) {
        float k2Sq = k1Sq * SH_LP_RATIO * SH_LP_RATIO;
        float l2 = max(k2Sq, eigMax * mu2 - k2Sq);
        opMax = max(0.0, lpC) * l1 * l1 * l2 * l2;
    } else {
        opMax = l1 * l1;
    }
    float rMag = abs(rBase) + abs(rModAmp);
    float nonlin = 2.0 + 2.0 * abs(bVal) + 2.0 * max(0.0, kappa);
    float pfcMult = usePFC ? (eigMax * mu2) : 1.0;
    float stiffness = (opMax + rMag + nonlin) * pfcMult;
    if (stiffness <= 1e-8) return dt;
    return min(dt, 1.75 / stiffness);
}

vec4 shBilerp(sampler2D sam, vec2 uv) {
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

vec4 shSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return shBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 shBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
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

vec4 shSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return shBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

float shPick4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

#endif
`;
