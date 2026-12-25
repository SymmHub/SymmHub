/**
 * vdp_step_layers.glsl.mjs
 *
 * Multi-component S_N-equivariant Van der Pol & Duffing steppers on packed
 * TEXTURE_2D_ARRAY (2 pairs per RGBA slice, sliceCount = ceil(N / 2), 2 <= N <= 24).
 *
 * Slice s layout:
 *   .xy = (u_{2s},   v_{2s})
 *   .zw = (u_{2s+1}, v_{2s+1})
 *
 * Provides both:
 *   - Explicit RK2 midpoint (2 passes with midpoint halo sym via aux array)
 *   - Symmetric Strang-split Velocity-Verlet / leapfrog (2 passes, exact
 *     exp damping — rock-solid 2nd-order on stiff Van der Pol slow manifold)
 *
 * Requires prior fragment: VDP_common.
 */

const MEAN_U_BODY = /*glsl*/`
float vdpMeanULayers(highp sampler2DArray sam, ivec2 I, int sliceCount, int layerCount, int curSlice, vec4 curVal) {
    float sumU = 0.0;
    for (int s = 0; s < 12; s++) {
        if (s >= sliceCount) break;
        vec4 sv = (s == curSlice) ? curVal : texelFetch(sam, ivec3(I, s), 0);
        int idx0 = s * 2;
        if (idx0 < layerCount)     sumU += sv.x;
        if (idx0 + 1 < layerCount) sumU += sv.z;
    }
    return sumU / float(max(1, layerCount));
}
`;

export const VDP_rk2Stage1Layers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uKappa;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

${MEAN_U_BODY}

vec2 rk2Half(vec2 st, vec2 lap, float dtEff, float mu2, float meanU, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, uKappa, meanU, uGammaEff, uOmega, uSimTime);
    float a = c * st.y + f;
    return vdpClampState(st + 0.5 * dtEff * vec2(st.y, a));
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 cur = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec4 lap = vdpLaplacianVec4(uOscLayers, I, uSliceIndex, uUseLaplas9);
    float meanU = vdpMeanULayers(uOscLayers, I, uSliceCount, uLayerCount, uSliceIndex, cur);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);

    int k0 = uSliceIndex * 2;
    vec2 m0 = rk2Half(cur.xy, lap.xy, dtEff, mu2, meanU, k0);
    vec2 m1 = rk2Half(cur.zw, lap.zw, dtEff, mu2, meanU, k0 + 1);
    outValue = vec4(m0, m1);
}
`;

export const VDP_rk2Stage2Layers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform highp sampler2DArray uAuxLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uKappa;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

${MEAN_U_BODY}

vec2 rk2Full(vec2 st0, vec2 stMid, vec2 lapMid, float dtEff, float mu2, float meanUMid, float tMid, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    float c = vdpDampCoeff(stMid.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(stMid.x, lapMid.x, lapMid.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, uKappa, meanUMid, uGammaEff, uOmega, tMid);
    float a = c * stMid.y + f;
    return vdpClampState(st0 + dtEff * vec2(stMid.y, a));
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 cur = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec4 mid = texelFetch(uAuxLayers, ivec3(I, uSliceIndex), 0);
    vec4 lapMid = vdpLaplacianVec4(uAuxLayers, I, uSliceIndex, uUseLaplas9);
    float meanUMid = vdpMeanULayers(uAuxLayers, I, uSliceCount, uLayerCount, uSliceIndex, mid);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);
    float tMid = uSimTime + 0.5 * uDeltaT;

    int k0 = uSliceIndex * 2;
    vec2 n0 = rk2Full(cur.xy, mid.xy, lapMid.xy, dtEff, mu2, meanUMid, tMid, k0);
    vec2 n1 = rk2Full(cur.zw, mid.zw, lapMid.zw, dtEff, mu2, meanUMid, tMid, k0 + 1);
    outValue = vec4(n0, n1);
}
`;

export const VDP_verletKickDriftLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uKappa;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

${MEAN_U_BODY}

vec2 kickDrift(vec2 st, vec2 lap, float dtEff, float mu2, float meanU, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, uKappa, meanU, uGammaEff, uOmega, uSimTime);
    float vHalf = vdpVerletKick1(st.y, f, c, 0.5 * dtEff);
    float uNext = st.x + dtEff * vHalf;
    return vdpClampState(vec2(uNext, vHalf));
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 cur = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec4 lap = vdpLaplacianVec4(uOscLayers, I, uSliceIndex, uUseLaplas9);
    float meanU = vdpMeanULayers(uOscLayers, I, uSliceCount, uLayerCount, uSliceIndex, cur);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);

    int k0 = uSliceIndex * 2;
    vec2 n0 = kickDrift(cur.xy, lap.xy, dtEff, mu2, meanU, k0);
    vec2 n1 = kickDrift(cur.zw, lap.zw, dtEff, mu2, meanU, k0 + 1);
    outValue = vec4(n0, n1);
}
`;

export const VDP_verletKickLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uKappa;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

${MEAN_U_BODY}

vec2 finalKick(vec2 st, vec2 lap, float dtEff, float mu2, float meanU, float tNext, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, uKappa, meanU, uGammaEff, uOmega, tNext);
    float vNext = vdpVerletKick2(st.y, f, c, 0.5 * dtEff);
    return vdpClampState(vec2(st.x, vNext));
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 cur = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec4 lap = vdpLaplacianVec4(uOscLayers, I, uSliceIndex, uUseLaplas9);
    float meanU = vdpMeanULayers(uOscLayers, I, uSliceCount, uLayerCount, uSliceIndex, cur);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);
    float tNext = uSimTime + uDeltaT;

    int k0 = uSliceIndex * 2;
    vec2 n0 = finalKick(cur.xy, lap.xy, dtEff, mu2, meanU, tNext, k0);
    vec2 n1 = finalKick(cur.zw, lap.zw, dtEff, mu2, meanU, tNext, k0 + 1);
    outValue = vec4(n0, n1);
}
`;
