/**
 * ch_mu_layers.glsl.mjs
 *
 * Pass 1 of the 2-pass Multi-Phase & Non-Reciprocal Cahn-Hilliard split:
 *   mu_k = 2*c_k*(1 - c_k)*(1 - 2*c_k)
 *        + 2*chi*(S - c_k)
 *        - eps^2 * Delta_g c_k
 *        + alpha_nr * (c_{k+1 mod N} - c_{k-1 mod N})
 *
 * where S = sum_j c_j and Delta_g = mu(p)^2 * Delta_Euc.
 *
 * Between Pass 1 and Pass 2, CHSymmetrizationWorker folds the mu halo across
 * orbifold walls so Pass 2 applies M * Delta_g (mu_k - mean(mu)) using only
 * the 9-point Mehrstellen Laplacian (no 25-point stencil).
 *
 * Concentrations are intentionally NOT hard-clamped to [0, 1] inside the PDE
 * so exact individual mass conservation and sum(c_k) = const hold without drift.
 *
 * Requires prior fragment: CH_common.
 */

export const CH_muLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float uChi;
uniform float uEpsilon;
uniform float uAlphaNr;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

float fetchPhaseAt(ivec2 I, int idx) {
    int s = idx / 4;
    vec4 v = texelFetch(uPhaseLayers, ivec3(I, s), 0);
    return chPick4(v, idx - s * 4);
}

float evalMuOne(ivec2 I, float ck, float lapCk, float S, float eps2Mu2, int k) {
    if (k >= uLayerCount) return 0.0;
    float fPrime = chDoubleWellPrime(ck);
    float inter  = 2.0 * uChi * (S - ck);
    float nr = 0.0;
    if (abs(uAlphaNr) > 1e-6 && uLayerCount >= 3) {
        float cNext = fetchPhaseAt(I, (k + 1) % uLayerCount);
        float cPrev = fetchPhaseAt(I, (k + uLayerCount - 1) % uLayerCount);
        nr = uAlphaNr * (cNext - cPrev);
    }
    float mu = fPrime + inter - eps2Mu2 * lapCk + nr;
    return clamp(mu, -64.0, 64.0);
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
    vec4 p0 = texelFetch(uPhaseLayers, ivec3(l, y, uSliceIndex), 0)
            + texelFetch(uPhaseLayers, ivec3(r, y, uSliceIndex), 0)
            + texelFetch(uPhaseLayers, ivec3(x, u, uSliceIndex), 0)
            + texelFetch(uPhaseLayers, ivec3(x, d, uSliceIndex), 0);
    vec4 lap;
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uPhaseLayers, ivec3(r, u, uSliceIndex), 0)
                + texelFetch(uPhaseLayers, ivec3(l, d, uSliceIndex), 0)
                + texelFetch(uPhaseLayers, ivec3(r, d, uSliceIndex), 0)
                + texelFetch(uPhaseLayers, ivec3(l, u, uSliceIndex), 0);
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    } else {
        lap = p0 - 4.0 * c0;
    }

    // O(N) total concentration S = sum_j c_j across all slices
    float S = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? c0 : texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) S += sv.x;
        if (baseIdx + 1 < uLayerCount) S += sv.y;
        if (baseIdx + 2 < uLayerCount) S += sv.z;
        if (baseIdx + 3 < uLayerCount) S += sv.w;
    }

    float mu2 = chEvalMu2(vUv, uUseOrbifoldMetric);
    float eps2Mu2 = uEpsilon * uEpsilon * mu2;

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        evalMuOne(I, c0.x, lap.x, S, eps2Mu2, k0 + 0),
        evalMuOne(I, c0.y, lap.y, S, eps2Mu2, k0 + 1),
        evalMuOne(I, c0.z, lap.z, S, eps2Mu2, k0 + 2),
        evalMuOne(I, c0.w, lap.w, S, eps2Mu2, k0 + 3)
    );
}
`;
