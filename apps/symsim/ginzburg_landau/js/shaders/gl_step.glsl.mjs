/**
 * gl_step.glsl.mjs
 *
 * Single-component Complex Ginzburg-Landau PDE step shader.
 * Supports:
 *   - Exact 2D conformal Laplace-Beltrami operator Delta_g = mu(p)^2 Delta_Euc
 *     for Euclidean, Poincaré disk (H^2), Poincaré UHP half-plane (H^2), and
 *     stereographic sphere (S^2), plus legacy `useHMetric` compatibility.
 *   - Optional CFL diffusion clamping (essential for S^2 and UHP stability).
 *   - Optional exponential split-step local reaction (`uSplitStep`).
 */
export const GL_step = /*glsl*/`

in vec2 vUv;
out vec4 outValue;

uniform sampler2D tSource;
uniform float
    alpha,
    beta,
    alphaGradient,
    betaGradient,
    Da,
    Db,
    timestep;
uniform bool useHMetric;
uniform bool uUseOrbifoldMetric;
uniform bool uCflClamp;
uniform bool uSplitStep;
uniform int   uResonanceOrder;   // 0 = off, N >= 2 = Z_N regularized N:1 resonant forcing
uniform float uResonanceAmp;     // gamma
uniform float uResonanceEps;     // regularization epsilon (> 0)
uniform float uDetuning;         // linear phase detuning nu

vec2 glResonantForcing(vec2 z, int n, float eps) {
    if (n < 2) return vec2(0.0);
    vec2 conjZ = vec2(z.x, -z.y);
    vec2 p = vec2(1.0, 0.0);
    for (int k = 1; k < 24; k++) {
        if (k >= n) break;
        p = vec2(p.x * conjZ.x - p.y * conjZ.y, p.x * conjZ.y + p.y * conjZ.x);
    }
    if (n == 2) return p;
    float e = max(eps, 1e-4);
    float denom = pow(e * e + dot(z, z), 0.5 * float(n - 2));
    return p / max(denom, 1e-6);
}

void main() {

    #define Src(ipnt) texelFetch(tSource, ipnt, 0)
    #define S(x,y) Src(ivec2(x,y)).xy
    #define cmul(a,b) vec2((a.x*b.x - a.y*b.y), a.x*b.y + a.y*b.x)

    // vUv in [0,1], pnt in [-1,1]
    vec2 pnt = vUv * 2.0 - vec2(1.0, 1.0);
    float aa = alpha + pnt.x * alphaGradient;
    float bb = beta  + pnt.y * betaGradient;

    float factor = 1.0;
    if (uUseOrbifoldMetric) {
        factor = glEvalMu2(vUv);
    } else if (useHMetric) {
        float r2 = dot(pnt, pnt);
        float ff = max((1.0 - r2), 0.0);
        factor = ff * ff;
    }

    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 v = Src(I).xy;

    ivec2 D = textureSize(tSource, 0);
    int w = D.x, h = D.y;
    int
        x = I.x,
        y = I.y,
        l = (x - 1 + w) % w,
        r = (x + 1) % w,
        u = (y - 1 + h) % h,
        d = (y + 1) % h;

    vec2 v_p0 = S(l, y) + S(r, y) + S(x, d) + S(x, u);
    vec2 v_pp = S(r, u) + S(l, d) + S(r, d) + S(l, u);
    // isotropic 9-point Mehrstellen Laplacian (scaled by 1.2)
    vec2 lapl = (0.8 * v_p0 + 0.2 * v_pp - 4.0 * v);

    vec2 Dab = vec2(Da, Db) * factor;
    if (uResonanceOrder >= 3) {
        // Exact Z_N phase equivariance for N >= 3 requires isotropic diffusion Da == Db.
        float dIso = 0.5 * (Dab.x + Dab.y);
        Dab = vec2(dIso, dIso);
    }
    if (uCflClamp) {
        Dab = glClampDiffCfl(Dab, aa, timestep);
    }

    vec2 ca = vec2(1.0, aa);
    vec2 cb = vec2(1.0, -bb);
    vec2 detuneTerm = (uDetuning != 0.0) ? vec2(-uDetuning * v.y, uDetuning * v.x) : vec2(0.0);
    vec2 resTerm = (uResonanceOrder >= 2 && uResonanceAmp != 0.0)
        ? (uResonanceAmp * glResonantForcing(v, uResonanceOrder, uResonanceEps))
        : vec2(0.0);

    vec2 nextV;
    if (uSplitStep) {
        vec2 vDiff = v + timestep * (cmul(ca, (lapl * Dab)) + detuneTerm + resTerm);
        float amp2 = dot(vDiff, vDiff);
        nextV = glExpLocalStep(vDiff, 1.0 - amp2, bb * amp2, timestep);
    } else {
        nextV = v + timestep * (v + detuneTerm + cmul(ca, (lapl * Dab)) - cmul(cb, v) * dot(v, v) + resTerm);
    }

    // Soft safety cap against extreme slider values
    float mag2 = dot(nextV, nextV);
    if (mag2 > 16.0) nextV *= inversesqrt(mag2) * 4.0;
    outValue = vec4(nextV, 0.0, 1.0);
}
`;
