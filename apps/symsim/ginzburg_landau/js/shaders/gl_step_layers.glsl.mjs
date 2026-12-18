/**
 * gl_step_layers.glsl.mjs
 *
 * Multi-Component Coupled Complex Ginzburg-Landau (S_N-equivariant) PDE step.
 *
 * State layout: N complex fields A_0 .. A_{N-1} (2 <= N <= 24) packed 2 complex
 * fields per RGBA slice in `uGLLayers` (depth S = ceil(N / 2)):
 *   slice s: .xy = A_{2s}, .zw = A_{2s + 1}
 *
 * Governing equation for component k in {0, ..., N-1}:
 *   dA_k/dt = A_k + (1 + i*alpha) D * mu(p)^2 * Delta A_k
 *           - (1 - i*beta) |A_k|^2 A_k
 *           - (1 - i*beta_c) * crossTerm_k * A_k
 *           + (1 + i*alpha_c) * eta * (meanA - A_k)
 *
 * where:
 *   - Symmetric S_N mode (uCyclicAsym == 0):
 *       crossTerm_k = kappa * sum_{j != k} |A_j|^2   (O(N) via totalAmp2 - |A_k|^2)
 *   - Optional cyclic Rock-Paper-Scissors mode (uCyclicAsym != 0, valid when pi(G) <= Z_N):
 *       crossTerm_k = (kappa + asym) * |A_{(k+1) mod N}|^2
 *                   + (kappa - asym) * |A_{(k-1) mod N}|^2
 *                   + kappa * sum_{other j} |A_j|^2
 *
 * Requires prior fragment: GL_common.
 */
export const GL_stepLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uGLLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uSliceCount;

uniform float alpha;
uniform float beta;
uniform float Da;
uniform float Db;
uniform float timestep;

uniform float uCrossCoupling;     // kappa: 0=independent, <1=miscible, 1=Manakov, >1=competitive
uniform float uCrossDispersion;   // beta_c: cross-phase modulation dispersion
uniform float uMeanCoupling;      // eta: >0 synchronizing toward mean, <0 anti-phase repulsive
uniform float uMeanDispersion;    // alpha_c: dispersive part of mean-field coupling
uniform float uCyclicAsym;        // delta_kappa: RPS chasing asymmetry (nonzero only if cyclic)
uniform bool  uCflClamp;
uniform bool  uSplitStep;

vec2 glCmul(vec2 a, vec2 b) {
    return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 fetchLayerAt(ivec2 I, int idx) {
    int s = idx / 2;
    vec4 v = texelFetch(uGLLayers, ivec3(I, s), 0);
    return ((idx - s * 2) == 0) ? v.xy : v.zw;
}

vec2 stepOneComponent(
    vec2 v,
    vec2 lapl,
    vec2 Dab,
    float totalAmp2,
    vec2 meanA,
    float asymCross,
    int k
) {
    if (k >= uLayerCount) return vec2(0.0);

    vec2 ca  = vec2(1.0, alpha);
    vec2 cac = vec2(1.0, uMeanDispersion);

    vec2 diffTerm = glCmul(ca, lapl * Dab);
    vec2 meanTerm = (abs(uMeanCoupling) > 1e-6)
        ? glCmul(cac, uMeanCoupling * (meanA - v))
        : vec2(0.0);

    float selfAmp2 = dot(v, v);
    float otherAmp2 = max(0.0, totalAmp2 - selfAmp2);
    float effCross = uCrossCoupling * otherAmp2 + asymCross;

    vec2 nextV;
    if (uSplitStep) {
        vec2 vLin = v + timestep * (diffTerm + meanTerm);
        float a2 = dot(vLin, vLin);
        // Keep cross-term evaluated at step start for exact S_N symmetry across slices
        float r = 1.0 - a2 - effCross;
        float w = beta * a2 + uCrossDispersion * effCross;
        nextV = glExpLocalStep(vLin, r, w, timestep);
    } else {
        vec2 cb  = vec2(1.0, -beta);
        vec2 cbc = vec2(1.0, -uCrossDispersion);
        vec2 nl = glCmul(cb, v) * selfAmp2 + glCmul(cbc, v) * effCross;
        nextV = v + timestep * (v + diffTerm + meanTerm - nl);
    }

    float mag2 = dot(nextV, nextV);
    if (mag2 > 16.0) nextV *= inversesqrt(mag2) * 4.0;
    return nextV;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uGLLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    // 9-point isotropic Mehrstellen Laplacian on the current slice only (2 complex fields in SIMD)
    vec4 c0  = texelFetch(uGLLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 vp0 = texelFetch(uGLLayers, ivec3(l, y, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(r, y, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(x, d, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(x, u, uSliceIndex), 0);
    vec4 vpp = texelFetch(uGLLayers, ivec3(r, u, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(l, d, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(r, d, uSliceIndex), 0)
             + texelFetch(uGLLayers, ivec3(l, u, uSliceIndex), 0);
    vec4 lapl = 0.8 * vp0 + 0.2 * vpp - 4.0 * c0;

    // O(N) center-only cross-coupling invariants across all S = ceil(N / 2) slices
    float totalAmp2 = 0.0;
    vec2 sumA = vec2(0.0);
    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = (s == uSliceIndex) ? c0 : texelFetch(uGLLayers, ivec3(I, s), 0);
        int idx0 = s * 2;
        if (idx0 < uLayerCount) {
            totalAmp2 += dot(sv.xy, sv.xy);
            sumA += sv.xy;
        }
        if (idx0 + 1 < uLayerCount) {
            totalAmp2 += dot(sv.zw, sv.zw);
            sumA += sv.zw;
        }
    }
    vec2 meanA = sumA / float(max(1, uLayerCount));

    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;
    float asym0 = 0.0;
    float asym1 = 0.0;
    if (abs(uCyclicAsym) > 1e-6 && uLayerCount >= 3) {
        vec2 n0p = fetchLayerAt(I, (k0 + 1) % uLayerCount);
        vec2 n0m = fetchLayerAt(I, (k0 + uLayerCount - 1) % uLayerCount);
        asym0 = uCyclicAsym * (dot(n0p, n0p) - dot(n0m, n0m));
        if (k1 < uLayerCount) {
            vec2 n1p = fetchLayerAt(I, (k1 + 1) % uLayerCount);
            vec2 n1m = fetchLayerAt(I, (k1 + uLayerCount - 1) % uLayerCount);
            asym1 = uCyclicAsym * (dot(n1p, n1p) - dot(n1m, n1m));
        }
    }

    float mu2 = glEvalMu2(vUv);
    vec2 Dab = vec2(Da, Db) * mu2;
    if (uCflClamp) {
        Dab = glClampDiffCfl(Dab, alpha, timestep);
    }

    vec2 out0 = stepOneComponent(c0.xy, lapl.xy, Dab, totalAmp2, meanA, asym0, k0);
    vec2 out1 = stepOneComponent(c0.zw, lapl.zw, Dab, totalAmp2, meanA, asym1, k1);
    outValue = vec4(out0, out1);
}
`;
