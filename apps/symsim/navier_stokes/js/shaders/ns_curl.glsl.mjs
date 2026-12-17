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

uniform sampler2D uVelocity;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float muC = nsEvalMu(vUv);
    float L = texture(uVelocity, uvL).y / nsEvalMu(uvL);
    float R = texture(uVelocity, uvR).y / nsEvalMu(uvR);
    float T = texture(uVelocity, uvT).x / nsEvalMu(uvT);
    float B = texture(uVelocity, uvB).x / nsEvalMu(uvB);

    float vorticity = 0.5 * (muC * muC) * (R - L - T + B);
    outColor = vec4(vorticity, 0.0, 0.0, 1.0);
}
`;
