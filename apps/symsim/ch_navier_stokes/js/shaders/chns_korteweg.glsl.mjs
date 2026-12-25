/**
 * chns_korteweg.glsl.mjs
 *
 * Strictly S_N-invariant Korteweg capillary force (Form A) added to the shared
 * G-symmetric incompressible fluid velocity BEFORE pressure projection:
 *
 *   f_cap = -sigma * sum_{k=0}^{N-1} c_k * grad_g(mu_k)
 *         = -sigma * mu(p) * sum_{k=0}^{N-1} c_k * grad_Euc_px(mu_k)
 *
 * Conformal covariance proof (orbifold isometry g with Dg = s_g * Q_g,
 * s_g = mu(g(p)) / mu(p)):
 *   mu(p) * grad_p(mu_k(g(p))) = mu(p) * (mu(g(p)) / mu(p)) * Q_g^T * grad(mu_k)(g(p))
 *                              = Q_g^T * [mu(g(p)) * grad(mu_k)(g(p))].
 * The conformal scale factor cancels identically, leaving exact orthogonal
 * tangent-frame pullback on E^2, H^2, S^2, half-plane, and Kleinian metrics.
 *
 * Reuses the ALREADY halo-symmetrized chemical potential uMuLayers (or .g in
 * binary RG32F 'off' mode). Includes an explicit capillary CFL guard and a soft
 * per-step impulse clamp for rock-solid interactive stability.
 *
 * Requires prior fragment: CHNS_common.
 */

export const CHNS_kortewegLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D            uVelocity;
uniform highp sampler2DArray uPhaseLayers;
uniform highp sampler2DArray uMuLayers;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform float uSigma;
uniform float uDt;
uniform float uEpsilon;
uniform float uChi;
uniform float uMaxDeltaV;
uniform bool  uUseOrbifoldMetric;

void main() {
    vec2 vel = chnsSample(uVelocity, vUv).xy;
    if (abs(uSigma) <= 1e-8 || uDt <= 0.0) {
        outColor = vec4(vel, 0.0, 1.0);
        return;
    }

    vec2 texel = 1.0 / vec2(textureSize(uMuLayers, 0).xy);
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float mu = uUseOrbifoldMetric ? chnsEvalMu(vUv) : 1.0;

    // Strictly S_N-invariant Korteweg sum: sum_{k=0}^{N-1} c_k * grad_Euc_px(mu_k)
    vec2 sumCGradMu = vec2(0.0);
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 cS  = chnsSampleArray(uPhaseLayers, vUv, s);
        vec4 mL  = chnsSampleArray(uMuLayers,    uvL, s);
        vec4 mR  = chnsSampleArray(uMuLayers,    uvR, s);
        vec4 mB  = chnsSampleArray(uMuLayers,    uvB, s);
        vec4 mT  = chnsSampleArray(uMuLayers,    uvT, s);
        vec4 dmx = 0.5 * (mR - mL);
        vec4 dmy = 0.5 * (mT - mB);

        int baseIdx = s * 4;
        vec4 mask = vec4(
            (baseIdx + 0 < uLayerCount) ? 1.0 : 0.0,
            (baseIdx + 1 < uLayerCount) ? 1.0 : 0.0,
            (baseIdx + 2 < uLayerCount) ? 1.0 : 0.0,
            (baseIdx + 3 < uLayerCount) ? 1.0 : 0.0
        );
        vec4 cm = cS * mask;
        sumCGradMu.x += dot(cm, dmx);
        sumCGradMu.y += dot(cm, dmy);
    }

    vec2 fCap = -uSigma * mu * sumCGradMu;
    float dtCap = chnsEvalCapillaryDtEff(mu, uSigma, uEpsilon, uChi, uDt);
    vec2 dv = dtCap * fCap;
    float maxDv = max(0.05, uMaxDeltaV);
    float dvLen = length(dv);
    if (dvLen > maxDv) {
        dv *= maxDv / dvLen;
    }

    outColor = vec4(clamp(vel + dv, vec2(-25.0), vec2(25.0)), 0.0, 1.0);
}
`;

export const CHNS_kortewegScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uSource;   // RG32F: (.r = c, .g = mu)
uniform float uSigma;
uniform float uDt;
uniform float uEpsilon;
uniform float uMaxDeltaV;
uniform bool  uUseOrbifoldMetric;

void main() {
    vec2 vel = chnsSample(uVelocity, vUv).xy;
    if (abs(uSigma) <= 1e-8 || uDt <= 0.0) {
        outColor = vec4(vel, 0.0, 1.0);
        return;
    }

    vec2 texel = 1.0 / vec2(textureSize(uSource, 0));
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float c  = chnsSample(uSource, vUv).r;
    float mL = chnsSample(uSource, uvL).g;
    float mR = chnsSample(uSource, uvR).g;
    float mB = chnsSample(uSource, uvB).g;
    float mT = chnsSample(uSource, uvT).g;

    float mu = uUseOrbifoldMetric ? chnsEvalMu(vUv) : 1.0;
    vec2 gradMu = 0.5 * vec2(mR - mL, mT - mB);
    vec2 fCap = -uSigma * mu * c * gradMu;
    float dtCap = chnsEvalCapillaryDtEff(mu, uSigma, uEpsilon, 0.0, uDt);
    vec2 dv = dtCap * fCap;
    float maxDv = max(0.05, uMaxDeltaV);
    float dvLen = length(dv);
    if (dvLen > maxDv) {
        dv *= maxDv / dvLen;
    }

    outColor = vec4(clamp(vel + dv, vec2(-25.0), vec2(25.0)), 0.0, 1.0);
}
`;
