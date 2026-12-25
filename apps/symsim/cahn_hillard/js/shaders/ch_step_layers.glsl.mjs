/**
 * ch_step_layers.glsl.mjs
 *
 * Pass 2 of the 2-pass Multi-Phase & Non-Reciprocal Cahn-Hilliard split:
 *   dc_k/dt = M * Delta_g (mu_k - mean(mu))
 *           = M * mu^2 * (Delta_Euc mu_k - (1/N) * sum_j Delta_Euc mu_j)
 *
 * Reuses the 9-point Mehrstellen (or 5-point) Laplacian on the already
 * halo-symmetrized chemical potential array uMuLayers, with an analytical
 * 4th-order biharmonic CFL guard on dtEff.
 *
 * Requires prior fragment: CH_common.
 */

export const CH_stepLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform highp sampler2DArray uMuLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float uDeltaT;
uniform float uMobility;
uniform float uEpsilon;
uniform float uChi;
uniform float uAlphaNr;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

vec4 lapMuSlice(int slice, int x, int y, int l, int r, int u, int d) {
    vec4 m0 = texelFetch(uMuLayers, ivec3(x, y, slice), 0);
    vec4 p0 = texelFetch(uMuLayers, ivec3(l, y, slice), 0)
            + texelFetch(uMuLayers, ivec3(r, y, slice), 0)
            + texelFetch(uMuLayers, ivec3(x, u, slice), 0)
            + texelFetch(uMuLayers, ivec3(x, d, slice), 0);
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uMuLayers, ivec3(r, u, slice), 0)
                + texelFetch(uMuLayers, ivec3(l, d, slice), 0)
                + texelFetch(uMuLayers, ivec3(r, d, slice), 0)
                + texelFetch(uMuLayers, ivec3(l, u, slice), 0);
        return 0.8 * p0 + 0.2 * pp - 4.0 * m0;
    }
    return p0 - 4.0 * m0;
}

float stepOne(float ck, float lapMuK, float meanLapMu, float coeff, int k) {
    if (k >= uLayerCount) return 0.0;
    float nextC = ck + coeff * (lapMuK - meanLapMu);
    // Wide anti-blowup safety bounds (bulk phases sit near 0..1 with slight chi overshoot).
    return clamp(nextC, -1.5, 2.5);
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

    vec4 c0 = texelFetch(uPhaseLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 myLapMu = vec4(0.0);
    float sumLapMu = 0.0;

    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 lv = lapMuSlice(s, x, y, l, r, u, d);
        if (s == uSliceIndex) myLapMu = lv;
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) sumLapMu += lv.x;
        if (baseIdx + 1 < uLayerCount) sumLapMu += lv.y;
        if (baseIdx + 2 < uLayerCount) sumLapMu += lv.z;
        if (baseIdx + 3 < uLayerCount) sumLapMu += lv.w;
    }

    float meanLapMu = sumLapMu / float(max(1, uLayerCount));
    float mu2 = chEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = chEvalDtEff(mu2, uUseLaplas9, uMobility, uEpsilon, uChi, uAlphaNr, uDeltaT);
    float coeff = dtEff * uMobility * mu2;

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        stepOne(c0.x, myLapMu.x, meanLapMu, coeff, k0 + 0),
        stepOne(c0.y, myLapMu.y, meanLapMu, coeff, k0 + 1),
        stepOne(c0.z, myLapMu.z, meanLapMu, coeff, k0 + 2),
        stepOne(c0.w, myLapMu.w, meanLapMu, coeff, k0 + 3)
    );
}
`;
