/**
 * ns_advect_layers.glsl.mjs
 *
 * Semi-Lagrangian advection of one packed 4-layer slice (uSliceIndex) of the
 * separated color-symmetry dye TEXTURE_2D_ARRAY.
 *
 * Supports BOTH:
 *   - Phase 6A (uUseVelLayers == false): shared G-symmetric uVelocity (1 velocity fetch)
 *   - Phase 6B (uUseVelLayers == true):  per-class H-symmetric uVelocityLayers
 *     (each dye channel j = 4*uSliceIndex + ch backtraces along its own velocity v_j!)
 *
 * Requires prior fragment: nsCommon.
 */

export const nsAdvectLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D            uVelocity;
uniform highp sampler2DArray uVelocityLayers;
uniform highp sampler2DArray uDyeLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform bool  uUseVelLayers;
uniform float uDt;
uniform float uDissipation;

void main() {
    float mu = nsEvalMu(vUv);
    float decay = 1.0 + max(0.0, uDissipation) * uDt;

    if (!uUseVelLayers) {
        vec2 vel = nsSample(uVelocity, vUv).xy;
        vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
        vec4 result = nsSampleArray(uDyeLayers, coord, uSliceIndex);
        outColor = max(vec4(0.0), result / decay);
        return;
    }

    // Phase 6B: each dye channel j in this packed slice advects along its own velocity layer v_j.
    int base = uSliceIndex * 4;
    float outCh[4];
    outCh[0] = 0.0; outCh[1] = 0.0; outCh[2] = 0.0; outCh[3] = 0.0;

    for (int ch = 0; ch < 4; ch++) {
        int j = base + ch;
        if (j >= uLayerCount) break;
        vec2 vel = nsSampleArray(uVelocityLayers, vUv, j).xy;
        vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
        vec4 s = nsSampleArray(uDyeLayers, coord, uSliceIndex);
        float val = (ch == 0) ? s.x : ((ch == 1) ? s.y : ((ch == 2) ? s.z : s.w));
        outCh[ch] = max(0.0, val / decay);
    }

    outColor = vec4(outCh[0], outCh[1], outCh[2], outCh[3]);
}
`;
