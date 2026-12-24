/**
 * ns_preview_composite.glsl.mjs
 *
 * Composites the packed separated dye TEXTURE_2D_ARRAY into a standard RGBA
 * buffer (identity permutation) via the shared inkComposite module so
 * auxiliary single-buffer consumers stay live while color symmetry is active.
 */

export const nsPreviewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uDyeLayers;
uniform int   uLayerCount;
uniform int   uSliceCount;
uniform int   uPlacement;
uniform int   uInkMode;
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[24];
uniform float uLayerAlpha[24];

void main() {
    InkAccum acc = inkInit();
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 packed = texture(uDyeLayers, vec3(vUv, float(s)));
        int baseIdx = s * 4;
        for (int ch = 0; ch < 4; ch++) {
            int j = baseIdx + ch;
            if (j >= uLayerCount) break;
            int c = fieldSwapHome(j, uPlacement);
            inkAccumScalar(acc, fieldPickCh4(packed, ch), uLayerColors[c], uLayerAlpha[c], uInkMode);
        }
    }
    outColor = inkResolveStandard(acc, uInkMode, uPaperColor, INK_LIGHT_SHOULDER);
}
`;
