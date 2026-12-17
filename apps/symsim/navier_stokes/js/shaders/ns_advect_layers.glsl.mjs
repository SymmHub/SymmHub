/**
 * ns_advect_layers.glsl.mjs
 *
 * Semi-Lagrangian advection of one packed 4-layer slice (uSliceIndex) of the
 * separated color-symmetry dye TEXTURE_2D_ARRAY along the shared velocity field.
 * Requires prior fragment: nsCommon.
 */

export const nsAdvectLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform highp sampler2DArray uDyeLayers;
uniform int   uSliceIndex;
uniform float uDt;
uniform float uDissipation;

void main() {
    vec2 vel = nsSample(uVelocity, vUv).xy;
    float mu = nsEvalMu(vUv);

    vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
    vec4 result = nsSampleArray(uDyeLayers, coord, uSliceIndex);

    float decay = 1.0 + max(0.0, uDissipation) * uDt;
    outColor = max(vec4(0.0), result / decay);
}
`;
