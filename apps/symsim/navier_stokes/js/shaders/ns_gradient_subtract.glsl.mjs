/**
 * ns_gradient_subtract.glsl.mjs
 *
 * Helmholtz-Hodge projection subtracting the conformal pressure gradient:
 *   v <- v - 0.5 * mu(p) * (P_R - P_L, P_T - P_B)
 */

export const nsGradientSubtract =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform NS_SAMPLER uPressure;
uniform NS_SAMPLER uVelocity;

void main() {
    vec2 texel = 1.0 / NS_TEX_SIZE(uPressure);
    float L = NS_TEX(uPressure, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float R = NS_TEX(uPressure, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float B = NS_TEX(uPressure, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float T = NS_TEX(uPressure, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;

    float muC = nsEvalMu(vUv);
    vec2 vel = NS_TEX(uVelocity, vUv).xy;
    vel -= 0.5 * muC * vec2(R - L, T - B);
    outColor = vec4(vel, 0.0, 1.0);
}
`;
