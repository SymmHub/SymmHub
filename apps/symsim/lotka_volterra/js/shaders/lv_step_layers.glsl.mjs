/**
 * lv_step_layers.glsl.mjs
 *
 * O(N) Generalized Lotka-Volterra / Cyclic Competition PDE step shader:
 *
 *   S = sum_{j=0}^{N-1} u_j
 *
 *   du_k/dt = D * Delta_g u_k
 *           + u_k * [ 1 - u_k - c * (S - u_k) - alpha * (u_{k+1 mod N} - u_{k-1 mod N}) ]
 *
 * Exact properties:
 *   - Equal diffusivity D preserves exact permutation symmetry.
 *   - alpha = 0: full S_N symmetry for any subgroup H <= G (2 <= N <= 24).
 *     c > 1 produces crisp winner-take-all territorial mosaics;
 *     c < 1 yields smooth coexistence u* = 1 / (1 + (N - 1) * c).
 *   - alpha != 0 (gated to cyclic Z_N, N >= 3): cyclic Rock-Paper-Scissors
 *     spiral-wave chaos. For N = 3, c = (a + b)/2 and alpha = (a - b)/2
 *     recovers VisualPDE's exact du/dt = D lap(u) + u(1 - u - a*v - b*w).
 *   - Bounded in [0, 1]^N with a single explicit Euler pass per slice.
 *
 * Packing:
 *   - uSpeciesLayers: RGBA32F/RGBA16F TEXTURE_2D_ARRAY, 4 species per slice
 *     (sliceCount = ceil(N / 4), up to N = 24 -> 6 slices).
 *
 * Requires prior fragment: LV_common.
 */

export const LV_stepLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uSpeciesLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uCycleNext[24];
uniform int   uCyclePrev[24];

uniform float uDeltaT;
uniform float uDiffusivity;
uniform float uCompetition;   // c (symmetric inter-species competition)
uniform float uCyclicAsym;    // alpha (cyclic Z_N asymmetry; 0 when non-cyclic or N < 3)
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

float fetchSpeciesAt(ivec2 I, int idx) {
    int s = idx / 4;
    vec4 v = texelFetch(uSpeciesLayers, ivec3(I, s), 0);
    return clamp(lvPick4(v, idx - s * 4), 0.0, 1.0);
}

float stepOneSpecies(ivec2 I, float uk, float lapUk, float S, float dEff, int k) {
    if (k >= uLayerCount) return 0.0;
    float u = clamp(uk, 0.0, 1.0);
    float others = max(0.0, S - u);
    float cyclic = 0.0;
    if (abs(uCyclicAsym) > 1e-6 && uLayerCount >= 3) {
        float uNext = fetchSpeciesAt(I, uCycleNext[k]);
        float uPrev = fetchSpeciesAt(I, uCyclePrev[k]);
        cyclic = uCyclicAsym * (uNext - uPrev);
    }
    float growth = 1.0 - u - uCompetition * others - cyclic;
    float rhs = dEff * lapUk + u * growth;
    return clamp(u + uDeltaT * rhs, 0.0, 1.0);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSpeciesLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec4 c0 = clamp(texelFetch(uSpeciesLayers, ivec3(x, y, uSliceIndex), 0), vec4(0.0), vec4(1.0));
    vec4 p0 = clamp(texelFetch(uSpeciesLayers, ivec3(l, y, uSliceIndex), 0), vec4(0.0), vec4(1.0))
            + clamp(texelFetch(uSpeciesLayers, ivec3(r, y, uSliceIndex), 0), vec4(0.0), vec4(1.0))
            + clamp(texelFetch(uSpeciesLayers, ivec3(x, u, uSliceIndex), 0), vec4(0.0), vec4(1.0))
            + clamp(texelFetch(uSpeciesLayers, ivec3(x, d, uSliceIndex), 0), vec4(0.0), vec4(1.0));
    vec4 lap;
    if (uUseLaplas9) {
        vec4 pp = clamp(texelFetch(uSpeciesLayers, ivec3(r, u, uSliceIndex), 0), vec4(0.0), vec4(1.0))
                + clamp(texelFetch(uSpeciesLayers, ivec3(l, d, uSliceIndex), 0), vec4(0.0), vec4(1.0))
                + clamp(texelFetch(uSpeciesLayers, ivec3(r, d, uSliceIndex), 0), vec4(0.0), vec4(1.0))
                + clamp(texelFetch(uSpeciesLayers, ivec3(l, u, uSliceIndex), 0), vec4(0.0), vec4(1.0));
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    } else {
        lap = p0 - 4.0 * c0;
    }

    // O(N) center-only total density S = sum_j u_j across all slices
    float S = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? c0 : clamp(texelFetch(uSpeciesLayers, ivec3(I, s), 0), vec4(0.0), vec4(1.0));
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) S += sv.x;
        if (baseIdx + 1 < uLayerCount) S += sv.y;
        if (baseIdx + 2 < uLayerCount) S += sv.z;
        if (baseIdx + 3 < uLayerCount) S += sv.w;
    }

    float factor = lvEvalDiffusionFactor(vUv, uUseOrbifoldMetric, uUseLaplas9, uDiffusivity, uDeltaT);
    float dEff = uDiffusivity * factor;

    int k0 = uSliceIndex * 4;
    outValue = vec4(
        stepOneSpecies(I, c0.x, lap.x, S, dEff, k0 + 0),
        stepOneSpecies(I, c0.y, lap.y, S, dEff, k0 + 1),
        stepOneSpecies(I, c0.z, lap.z, S, dEff, k0 + 2),
        stepOneSpecies(I, c0.w, lap.w, S, dEff, k0 + 3)
    );
}
`;
