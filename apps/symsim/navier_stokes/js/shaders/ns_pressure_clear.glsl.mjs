/**
 * ns_pressure_clear.glsl.mjs
 *
 * Warm-start decay of the pressure buffer before Jacobi iterations.
 */

export const nsPressureClear =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uTexture;
uniform float uValue;

void main() {
    outColor = uValue * texture(uTexture, vUv);
}
`;
