/**
 * sh_step_layers.glsl.mjs
 *
 * Reaction & integration shaders for multi-component S_N-equivariant
 * Swift-Hohenberg, Lifshitz-Petrich quasicrystals, and conserved Phase-Field
 * Crystal (O(N) coupling via Q = sum_j u_j^2).
 *
 *   SH_stepLayers    : final pass for non-conserved SH / Lifshitz-Petrich
 *   SH_pfcMuLayers   : intermediate chemical potential mu_k for conserved PFC
 *   SH_pfcStepLayers : final pass du_k/dt = Delta_g mu_k (independent per color)
 *
 * Requires prior fragment: SH_common.
 */

export const SH_stepLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform highp sampler2DArray uAuxLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform float uK2;
uniform float uOpScale;
uniform float uB;
uniform float uKappa;
uniform bool  uUseLP;
uniform float uLpC;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform int   uRModMode;
uniform float uRModAmp;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;

float evalStepOne(float uk, float opUk, float Q, float rLoc, float dtEff, int k) {
    if (k >= uLayerCount) return 0.0;
    float u2 = uk * uk;
    float cross = max(0.0, Q - u2);
    float rhs = rLoc * uk - opUk + uB * u2 - uk * u2 - uKappa * uk * cross;
    return clamp(uk + dtEff * rhs, -4.0, 4.0);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uPhaseLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 u0 = texelFetch(uPhaseLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 w0 = texelFetch(uAuxLayers,   ivec3(x, y, uSliceIndex), 0);
    vec4 p0 = texelFetch(uAuxLayers,   ivec3(l, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(r, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, u, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, d, uSliceIndex), 0);
    vec4 lapW;
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uAuxLayers, ivec3(r, u, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(r, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, u, uSliceIndex), 0);
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * w0;
    } else {
        lapW = p0 - 4.0 * w0;
    }

    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? u0 : texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) Q += sv.x * sv.x;
        if (baseIdx + 1 < uLayerCount) Q += sv.y * sv.y;
        if (baseIdx + 2 < uLayerCount) Q += sv.z * sv.z;
        if (baseIdx + 3 < uLayerCount) Q += sv.w * sv.w;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    vec4 opU = uOpScale * (uK2 * w0 + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, uB, uKappa, false, uUseLP, uLpC, uDeltaT);

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        evalStepOne(u0.x, opU.x, Q, rLoc, dtEff, k0 + 0),
        evalStepOne(u0.y, opU.y, Q, rLoc, dtEff, k0 + 1),
        evalStepOne(u0.z, opU.z, Q, rLoc, dtEff, k0 + 2),
        evalStepOne(u0.w, opU.w, Q, rLoc, dtEff, k0 + 3)
    );
}
`;

export const SH_pfcMuLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform highp sampler2DArray uAuxLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float uR;
uniform float uK2;
uniform float uOpScale;
uniform float uB;
uniform float uKappa;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform int   uRModMode;
uniform float uRModAmp;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;

float evalMuOne(float uk, float opUk, float Q, float rLoc, int k) {
    if (k >= uLayerCount) return 0.0;
    float u2 = uk * uk;
    float cross = max(0.0, Q - u2);
    float muVal = -rLoc * uk + opUk - uB * u2 + uk * u2 + uKappa * uk * cross;
    return clamp(muVal, -64.0, 64.0);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uPhaseLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 u0 = texelFetch(uPhaseLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 w0 = texelFetch(uAuxLayers,   ivec3(x, y, uSliceIndex), 0);
    vec4 p0 = texelFetch(uAuxLayers,   ivec3(l, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(r, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, u, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, d, uSliceIndex), 0);
    vec4 lapW;
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uAuxLayers, ivec3(r, u, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(r, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, u, uSliceIndex), 0);
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * w0;
    } else {
        lapW = p0 - 4.0 * w0;
    }

    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? u0 : texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) Q += sv.x * sv.x;
        if (baseIdx + 1 < uLayerCount) Q += sv.y * sv.y;
        if (baseIdx + 2 < uLayerCount) Q += sv.z * sv.z;
        if (baseIdx + 3 < uLayerCount) Q += sv.w * sv.w;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    vec4 opU = uOpScale * (uK2 * w0 + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        evalMuOne(u0.x, opU.x, Q, rLoc, k0 + 0),
        evalMuOne(u0.y, opU.y, Q, rLoc, k0 + 1),
        evalMuOne(u0.z, opU.z, Q, rLoc, k0 + 2),
        evalMuOne(u0.w, opU.w, Q, rLoc, k0 + 3)
    );
}
`;

export const SH_pfcStepLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform highp sampler2DArray uAuxLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;

uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform float uB;
uniform float uKappa;
uniform bool  uUseLP;
uniform float uLpC;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform float uRModAmp;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uPhaseLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 u0 = texelFetch(uPhaseLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 m0 = texelFetch(uAuxLayers,   ivec3(x, y, uSliceIndex), 0);
    vec4 p0 = texelFetch(uAuxLayers,   ivec3(l, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(r, y, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, u, uSliceIndex), 0)
            + texelFetch(uAuxLayers,   ivec3(x, d, uSliceIndex), 0);
    vec4 lapMu;
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uAuxLayers, ivec3(r, u, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(r, d, uSliceIndex), 0)
                + texelFetch(uAuxLayers, ivec3(l, u, uSliceIndex), 0);
        lapMu = 0.8 * p0 + 0.2 * pp - 4.0 * m0;
    } else {
        lapMu = p0 - 4.0 * m0;
    }

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, uB, uKappa, true, uUseLP, uLpC, uDeltaT);
    vec4 nextU = clamp(u0 + (dtEff * mu2) * lapMu, vec4(-4.0), vec4(4.0));

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        (k0 + 0 < uLayerCount) ? nextU.x : 0.0,
        (k0 + 1 < uLayerCount) ? nextU.y : 0.0,
        (k0 + 2 < uLayerCount) ? nextU.z : 0.0,
        (k0 + 3 < uLayerCount) ? nextU.w : 0.0
    );
}
`;
