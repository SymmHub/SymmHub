/**
 * ns_pressure_clear.glsl.mjs
 *
 * Warm-start decay of the pressure buffer before Jacobi iterations.
 */

export const nsPressureClear =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

#ifndef NS_SAMPLER
#define NS_SAMPLER sampler2D
#define NS_TEX(s, uv) texture(s, uv)
#endif

uniform NS_SAMPLER uTexture;
uniform float uValue;

void main() {
    outColor = uValue * NS_TEX(uTexture, vUv);
}
`;
