/**
 * ns_curl.glsl.mjs
 *
 * Computes conformal physical vorticity (pseudoscalar):
 *   omega = mu^2 * curl_Euc(v / mu)
 */

export const nsCurl =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform NS_SAMPLER uVelocity;

void main() {
    vec2 texel = 1.0 / NS_TEX_SIZE(uVelocity);
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float muC = nsEvalMu(vUv);
    float L = NS_TEX(uVelocity, uvL).y / nsEvalMu(uvL);
    float R = NS_TEX(uVelocity, uvR).y / nsEvalMu(uvR);
    float T = NS_TEX(uVelocity, uvT).x / nsEvalMu(uvT);
    float B = NS_TEX(uVelocity, uvB).x / nsEvalMu(uvB);

    float vorticity = 0.5 * (muC * muC) * (R - L - T + B);
    outColor = vec4(vorticity, 0.0, 0.0, 1.0);
}
`;
