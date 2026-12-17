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

uniform sampler2D uPressure;
uniform sampler2D uDivergence;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uPressure, 0));
    float L = texture(uPressure, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float R = texture(uPressure, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).x;
    float B = texture(uPressure, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float T = texture(uPressure, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).x;
    float div = texture(uDivergence, vUv).x;

    float pressure = 0.25 * (L + R + B + T - div);
    outColor = vec4(pressure, 0.0, 0.0, 1.0);
}
`;
