/**
 * vdp_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda), wave + parabolic + stiff-VdP CFL
 * guards, Van der Pol / Duffing dynamics helpers, and portable bilinear
 * sampling helpers for the orbifold Van der Pol & Duffing oscillator solver.
 *
 * Models:
 *   0 = Van der Pol:
 *       du_k/dt = v_k
 *       dv_k/dt = D * Delta_g u_k + nu_v * Delta_g v_k
 *               + mu_vdp * (1 - u_k^2) * v_k - u_k + kappa * (mean(u) - u_k)
 *   1 = Duffing:
 *       du_k/dt = v_k
 *       dv_k/dt = D * Delta_g u_k + nu_v * Delta_g v_k
 *               - delta * v_k + alpha * u_k - beta * u_k^3
 *               + kappa * (mean(u) - u_k) + gamma_eff * cos(omega * t)
 *
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu(p) = gain
 *   1 = Hyperbolic : mu(p) = max(minMu, gain * (1 - |p - c|^2 / R^2))
 *   2 = Spherical  : mu(p) = gain * (1 + |p - c|^2 / R^2)
 *   3 = Half-Plane : mu(p) = max(minMu, gain * |n . p - d| / R)
 *   4 = Kleinian   : mu(p) = sample(uMetricTex, uv).r
 */

export const VDP_common =
/*glsl*/`
#ifndef SYMVDP_COMMON_GLSL
#define SYMVDP_COMMON_GLSL

#define SYMVDP_METRIC_EUCLIDEAN  0
#define SYMVDP_METRIC_HYPERBOLIC 1
#define SYMVDP_METRIC_SPHERICAL  2
#define SYMVDP_METRIC_HALFPLANE  3
#define SYMVDP_METRIC_KLEINIAN   4

#define VDP_MODEL_VDP     0
#define VDP_MODEL_DUFFING 1

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float vdpSampleMetricTex(vec2 uv) {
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

float vdpEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == SYMVDP_METRIC_EUCLIDEAN) return gain;
    if (uMetricKind == SYMVDP_METRIC_KLEINIAN) {
        return max(uMetricMinMu, vdpSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    }
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == SYMVDP_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        float raw = abs(dot(n, pnt) - uMetricOffset) * invR * gain;
        return max(uMetricMinMu, raw);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    float r2 = dot(d, d);
    if (uMetricKind == SYMVDP_METRIC_HYPERBOLIC) {
        return max(uMetricMinMu, (1.0 - r2) * gain);
    }
    return (1.0 + r2) * gain;
}

float vdpEvalMu2(vec2 uv, bool useOrbifoldMetric) {
    if (!useOrbifoldMetric) return 1.0;
    float mu = vdpEvalMuFromPnt(uv * 2.0 - vec2(1.0));
    return mu * mu;
}

vec4 vdpBilerp(sampler2D sam, vec2 uv) {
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

vec4 vdpSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return vdpBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 vdpBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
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

vec4 vdpSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return vdpBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

// Compute effective local dt guarded by wave CFL, velocity-viscosity CFL, and
// (for explicit RK2) Van der Pol / Duffing damping stiffness.
float vdpEvalDtEff(
    float mu2,
    bool useLaplas9,
    float D,
    float vDiff,
    int model,
    float muVdp,
    float delta,
    float dt,
    bool isVerlet
) {
    float eigMax = useLaplas9 ? 6.4 : 8.0;
    float dtEff = max(1e-5, dt);
    if (D > 1e-6) {
        float dtWave = 1.60 / sqrt(max(1e-6, D * mu2 * eigMax));
        dtEff = min(dtEff, dtWave);
    }
    if (vDiff > 1e-6) {
        float dtVisc = 1.45 / max(1e-6, vDiff * mu2 * eigMax);
        dtEff = min(dtEff, dtVisc);
    }
    if (!isVerlet) {
        float stiff = (model == VDP_MODEL_VDP) ? (3.5 * abs(muVdp) + 1.0) : (abs(delta) + 1.0);
        dtEff = min(dtEff, 1.55 / max(1.0, stiff));
    }
    return dtEff;
}

float vdpDampCoeff(float u, int model, float muVdp, float delta) {
    return (model == VDP_MODEL_VDP) ? (muVdp * (1.0 - u * u)) : (-delta);
}

float vdpForceNoDamp(
    float u,
    float lapU,
    float lapV,
    float D,
    float vDiff,
    float mu2,
    int model,
    float alpha,
    float beta,
    float kappa,
    float meanU,
    float gammaEff,
    float omega,
    float tSim
) {
    float diff = (D * lapU + vDiff * lapV) * mu2;
    float coupling = kappa * (meanU - u);
    float local = (model == VDP_MODEL_VDP)
        ? (-u)
        : (alpha * u - beta * u * u * u + gammaEff * cos(omega * tSim));
    return diff + local + coupling;
}

// Symmetric 2nd-order Strang-split Velocity-Verlet damping kicks:
//   Pass 1: vHalf = v * exp(halfDt * c) + halfDt * force
//   Drift : uNext = u + dt * vHalf
//   Pass 2: vNext = (vHalf + halfDt * force) * exp(halfDt * c)
// Exact symplectic Verlet when c = 0; unconditionally A-stable when c < 0
// (stiff VdP slow manifold |u| > 1 & Duffing damping); strictly odd in (v, force).
float vdpVerletKick1(float v, float force, float c, float halfDt) {
    float e = exp(clamp(halfDt * c, -20.0, 0.65));
    return v * e + halfDt * force;
}

float vdpVerletKick2(float vHalf, float force, float c, float halfDt) {
    float e = exp(clamp(halfDt * c, -20.0, 0.65));
    return (vHalf + halfDt * force) * e;
}

vec2 vdpClampState(vec2 st) {
    return vec2(clamp(st.x, -8.0, 8.0), clamp(st.y, -24.0, 24.0));
}

// 9-point isotropic Mehrstellen (eigMax = 6.4) or 5-point (eigMax = 8.0) Laplacian.
vec4 vdpLaplacianVec4(highp sampler2DArray sam, ivec2 I, int slice, bool useLap9) {
    ivec2 D = textureSize(sam, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec4 c0 = texelFetch(sam, ivec3(x, y, slice), 0);
    vec4 p0 = texelFetch(sam, ivec3(l, y, slice), 0)
            + texelFetch(sam, ivec3(r, y, slice), 0)
            + texelFetch(sam, ivec3(x, u, slice), 0)
            + texelFetch(sam, ivec3(x, d, slice), 0);
    if (useLap9) {
        vec4 pp = texelFetch(sam, ivec3(r, u, slice), 0)
                + texelFetch(sam, ivec3(l, d, slice), 0)
                + texelFetch(sam, ivec3(r, d, slice), 0)
                + texelFetch(sam, ivec3(l, u, slice), 0);
        return 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    }
    return p0 - 4.0 * c0;
}

vec2 vdpLaplacianXY(sampler2D sam, ivec2 I, bool useLap9) {
    ivec2 D = textureSize(sam, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec2 c0 = texelFetch(sam, ivec2(x, y), 0).xy;
    vec2 p0 = texelFetch(sam, ivec2(l, y), 0).xy
            + texelFetch(sam, ivec2(r, y), 0).xy
            + texelFetch(sam, ivec2(x, u), 0).xy
            + texelFetch(sam, ivec2(x, d), 0).xy;
    if (useLap9) {
        vec2 pp = texelFetch(sam, ivec2(r, u), 0).xy
                + texelFetch(sam, ivec2(l, d), 0).xy
                + texelFetch(sam, ivec2(r, d), 0).xy
                + texelFetch(sam, ivec2(l, u), 0).xy;
        return 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    }
    return p0 - 4.0 * c0;
}

vec2 vdpLaplacianZW(sampler2D sam, ivec2 I, bool useLap9) {
    ivec2 D = textureSize(sam, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec2 c0 = texelFetch(sam, ivec2(x, y), 0).zw;
    vec2 p0 = texelFetch(sam, ivec2(l, y), 0).zw
            + texelFetch(sam, ivec2(r, y), 0).zw
            + texelFetch(sam, ivec2(x, u), 0).zw
            + texelFetch(sam, ivec2(x, d), 0).zw;
    if (useLap9) {
        vec2 pp = texelFetch(sam, ivec2(r, u), 0).zw
                + texelFetch(sam, ivec2(l, d), 0).zw
                + texelFetch(sam, ivec2(r, d), 0).zw
                + texelFetch(sam, ivec2(l, u), 0).zw;
        return 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    }
    return p0 - 4.0 * c0;
}

#endif
`;
