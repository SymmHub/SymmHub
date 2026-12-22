/**
 * gs_step_layers.glsl.mjs
 *
 * Shared-Substrate N-Activator Competitive Gray-Scott PDE step shaders
 * (Family 1 + optional Family 3 conservative cyclic RPS invasion):
 *
 *   S = sum_{j=0}^{N-1} V_j,    Q = sum_{j=0}^{N-1} V_j^2
 *
 *   dU/dt   = D_u * Delta_g U - U * ((1 - lambda) * Q + lambda * S^2) + F * (1 - U)
 *   dV_k/dt = D_v * Delta_g V_k + U * V_k * ((1 - lambda) * V_k + lambda * S)
 *             - (F + k) * V_k - kappa * V_k * (Q - V_k^2)
 *             + gamma_rps * V_k * (V_{k-1 mod N} - V_{k+1 mod N})   (cyclic Z_N, N >= 3 only)
 *
 * Exact properties:
 *   - Single-color reduction: setting V_{j != 0} = 0 recovers classical Gray-Scott identically.
 *   - lambda < 1: winner-take-all immiscible territories (pure colors demix spontaneously).
 *   - lambda = 1: exact neutral Manakov-like degeneracy (total (U, S) obeys classical Gray-Scott).
 *   - lambda > 1: miscible / homogenizing blending.
 *   - gamma_rps: zero-sum mass conservation (sum_k T_k == 0) and strict positivity preservation.
 *
 * Packing:
 *   - uSubstrate: RG32F/RG16F (.r = U, .g = S)
 *   - uVLayers  : RGBA32F/RGBA16F TEXTURE_2D_ARRAY, 4 real activators per slice (S_slice = ceil(N / 4))
 *
 * Both passes read from the step-start read buffers and write to write buffers
 * before swapping together, guaranteeing exact synchronous S_N symmetry.
 *
 * Requires prior fragments: sdf2d, GS_common.
 */

export const GS_stepULayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D            uSubstrate;
uniform highp sampler2DArray uVLayers;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float deltaT;
uniform float feedCoeff;
uniform float killCoeff;
uniform float feedGradient;
uniform float killGradient;
uniform float DiffR;
uniform float DiffG;
uniform bool  useLaplas9;
uniform bool  useHMetric;
uniform float HMetricScale;
uniform bool  uUseOrbifoldMetric;
uniform float uMiscibility;   // lambda

uniform bool  useBoundary;
uniform float boundaryR;
uniform float boundaryG;
uniform bool  useDisk;
uniform float diskX;
uniform float diskY;
uniform float diskR;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSubstrate, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    float cU = texelFetch(uSubstrate, ivec2(x, y), 0).r;
    float p0 = texelFetch(uSubstrate, ivec2(l, y), 0).r
             + texelFetch(uSubstrate, ivec2(r, y), 0).r
             + texelFetch(uSubstrate, ivec2(x, u), 0).r
             + texelFetch(uSubstrate, ivec2(x, d), 0).r;
    float lapU;
    if (useLaplas9) {
        float pp = texelFetch(uSubstrate, ivec2(r, u), 0).r
                 + texelFetch(uSubstrate, ivec2(l, d), 0).r
                 + texelFetch(uSubstrate, ivec2(r, d), 0).r
                 + texelFetch(uSubstrate, ivec2(l, u), 0).r;
        lapU = 0.8 * p0 + 0.2 * pp - 4.0 * cU;
    } else {
        lapU = p0 - 4.0 * cU;
    }

    // O(N) center-only sums S = sum_j V_j and Q = sum_j V_j^2 across all slices
    float S = 0.0;
    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uVLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) { float v = max(0.0, sv.x); S += v; Q += v * v; }
        if (baseIdx + 1 < uLayerCount) { float v = max(0.0, sv.y); S += v; Q += v * v; }
        if (baseIdx + 2 < uLayerCount) { float v = max(0.0, sv.z); S += v; Q += v * v; }
        if (baseIdx + 3 < uLayerCount) { float v = max(0.0, sv.w); S += v; Q += v * v; }
    }

    float dt = deltaT;
    float factor = gsEvalDiffusionFactor(vUv, uUseOrbifoldMetric, useHMetric, HMetricScale, useLaplas9, max(DiffR, DiffG), dt);
    float feed = feedCoeff + feedGradient * vUv.y;
    float cons = cU * ((1.0 - uMiscibility) * Q + uMiscibility * S * S);
    float nextU = clamp(cU + dt * (DiffR * factor * lapU - cons + feed * (1.0 - cU)), 0.0, 1.5);

    if (useBoundary) {
        vec2 dd = 1.0 / vec2(D);
        nextU = mix(boundaryR, nextU, gsBoxMask(dd, vec2(1.0) - dd, vUv));
    }
    if (useDisk) {
        float sd = sdDisk(vUv, vec2(diskX, diskY), diskR);
        float dx = 1.0 / float(w);
        nextU = mix(boundaryR, nextU, smoothstep(-dx, dx, sd));
    }

    outValue = vec4(nextU, clamp(S, 0.0, 2.0), 0.0, 1.0);
}
`;

export const GS_stepVLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D            uSubstrate;
uniform highp sampler2DArray uVLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float deltaT;
uniform float feedCoeff;
uniform float killCoeff;
uniform float feedGradient;
uniform float killGradient;
uniform float DiffR;
uniform float DiffG;
uniform bool  useLaplas9;
uniform bool  useHMetric;
uniform float HMetricScale;
uniform bool  uUseOrbifoldMetric;
uniform float uMiscibility;   // lambda: 0 = winner-take-all, 1 = neutral Manakov, >1 = miscible
uniform float uCrossInhib;    // kappa >= 0: cubic cross-inhibition -kappa * V_k * (Q - V_k^2)
uniform float uCyclicAsym;    // gamma_rps: conservative cyclic invasion (cyclic Z_N, N >= 3 only)

uniform bool  useBoundary;
uniform float boundaryR;
uniform float boundaryG;
uniform bool  useDisk;
uniform float diskX;
uniform float diskY;
uniform float diskR;

float fetchVAt(ivec2 I, int idx) {
    int s = idx / 4;
    vec4 v = texelFetch(uVLayers, ivec3(I, s), 0);
    return max(0.0, gsPick4(v, idx - s * 4));
}

float stepOneV(
    ivec2 I,
    float v,
    float lapV,
    float cU,
    float S,
    float Q,
    float dv,
    float feed,
    float fk,
    float dt,
    int k
) {
    if (k >= uLayerCount) return 0.0;
    float vv = max(0.0, v);
    float rx = cU * vv * ((1.0 - uMiscibility) * vv + uMiscibility * S);
    float crossTerm = (uCrossInhib > 0.0) ? (uCrossInhib * vv * max(0.0, Q - vv * vv)) : 0.0;
    float rpsTerm = 0.0;
    if (abs(uCyclicAsym) > 1e-6 && uLayerCount >= 3) {
        float vPrev = fetchVAt(I, (k + uLayerCount - 1) % uLayerCount);
        float vNext = fetchVAt(I, (k + 1) % uLayerCount);
        rpsTerm = uCyclicAsym * vv * (vPrev - vNext);
    }
    return clamp(vv + dt * (dv * lapV + rx - fk * vv - crossTerm + rpsTerm), 0.0, 2.0);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uVLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec4 c0  = max(vec4(0.0), texelFetch(uVLayers, ivec3(x, y, uSliceIndex), 0));
    vec4 vp0 = max(vec4(0.0), texelFetch(uVLayers, ivec3(l, y, uSliceIndex), 0))
             + max(vec4(0.0), texelFetch(uVLayers, ivec3(r, y, uSliceIndex), 0))
             + max(vec4(0.0), texelFetch(uVLayers, ivec3(x, u, uSliceIndex), 0))
             + max(vec4(0.0), texelFetch(uVLayers, ivec3(x, d, uSliceIndex), 0));
    vec4 lapV;
    if (useLaplas9) {
        vec4 vpp = max(vec4(0.0), texelFetch(uVLayers, ivec3(r, u, uSliceIndex), 0))
                 + max(vec4(0.0), texelFetch(uVLayers, ivec3(l, d, uSliceIndex), 0))
                 + max(vec4(0.0), texelFetch(uVLayers, ivec3(r, d, uSliceIndex), 0))
                 + max(vec4(0.0), texelFetch(uVLayers, ivec3(l, u, uSliceIndex), 0));
        lapV = 0.8 * vp0 + 0.2 * vpp - 4.0 * c0;
    } else {
        lapV = vp0 - 4.0 * c0;
    }

    float cU = texelFetch(uSubstrate, I, 0).r;

    // O(N) center-only sums S and Q across all slices
    float S = 0.0;
    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? c0 : texelFetch(uVLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) { float v = max(0.0, sv.x); S += v; Q += v * v; }
        if (baseIdx + 1 < uLayerCount) { float v = max(0.0, sv.y); S += v; Q += v * v; }
        if (baseIdx + 2 < uLayerCount) { float v = max(0.0, sv.z); S += v; Q += v * v; }
        if (baseIdx + 3 < uLayerCount) { float v = max(0.0, sv.w); S += v; Q += v * v; }
    }

    float dt = deltaT;
    float factor = gsEvalDiffusionFactor(vUv, uUseOrbifoldMetric, useHMetric, HMetricScale, useLaplas9, max(DiffR, DiffG), dt);
    float dv = DiffG * factor;
    float feed = feedCoeff + feedGradient * vUv.y;
    float kill = killCoeff + killGradient * vUv.x;
    float fk = feed + kill;

    int k0 = uSliceIndex * 4;
    vec4 nextV = vec4(
        stepOneV(I, c0.x, lapV.x, cU, S, Q, dv, feed, fk, dt, k0 + 0),
        stepOneV(I, c0.y, lapV.y, cU, S, Q, dv, feed, fk, dt, k0 + 1),
        stepOneV(I, c0.z, lapV.z, cU, S, Q, dv, feed, fk, dt, k0 + 2),
        stepOneV(I, c0.w, lapV.w, cU, S, Q, dv, feed, fk, dt, k0 + 3)
    );

    if (useBoundary) {
        vec2 dd = 1.0 / vec2(D);
        nextV = mix(vec4(0.0), nextV, gsBoxMask(dd, vec2(1.0) - dd, vUv));
    }
    if (useDisk) {
        float sd = sdDisk(vUv, vec2(diskX, diskY), diskR);
        float dx = 1.0 / float(w);
        nextV = mix(vec4(0.0), nextV, smoothstep(-dx, dx, sd));
    }

    outValue = nextV;
}
`;
