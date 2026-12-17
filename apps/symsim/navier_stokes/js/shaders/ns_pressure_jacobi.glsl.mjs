/**
 * ns_pressure_jacobi.glsl.mjs
 *
 * Single Jacobi relaxation step for the conformal pressure Poisson equation
 *   Delta_Euc(P) = div_Euc(v / mu)
 * (where the conformal factors cancel identically on both sides).
 */

export const nsPressureJacobi =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

#ifndef NS_SAMPLER
#define NS_SAMPLER sampler2D
#define NS_TEX_SIZE(s) vec2(textureSize(s, 0))
#define NS_TEX(s, uv) texture(s, uv)
#endif

uniform NS_SAMPLER uPressure;
uniform NS_SAMPLER uDivergence;

void main() {
    vec2 texel = 1.0 / NS_TEX_SIZE(uPressure);
    float L = NS_TEX(uPressure, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float R = NS_TEX(uPressure, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float B = NS_TEX(uPressure, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float T = NS_TEX(uPressure, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float div = NS_TEX(uDivergence, vUv).x;

    float pressure = 0.25 * (L + R + B + T - div);
    outColor = vec4(pressure, 0.0, 0.0, 1.0);
}
`;
