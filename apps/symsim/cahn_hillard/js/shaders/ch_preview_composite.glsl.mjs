/**
 * ch_preview_composite.glsl.mjs
 *
 * Projects multi-phase Cahn-Hilliard (c_0..c_{N-1}) into:
 *   - Primary RG32F buffer (.x = max_k c_k, .y = S = sum_k c_k) so Colormap,
 *     Bumpmap, Isolines, and Slice Plot work seamlessly alongside VisualizationField.
 *   - Companion diagnostics RG32F buffer (.x = dominanceMargin, .y = wallEntropy),
 *     where wallEntropy = 1 - sum(c^4)/(sum(c^2))^2 highlights stained-glass
 *     cell boundaries and triple junctions.
 */

export const CH_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float maxC = 0.0;
    float sumC = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) { float v = clamp(sv.x, 0.0, 1.0); sumC += v; maxC = max(maxC, v); }
        if (baseIdx + 1 < uLayerCount) { float v = clamp(sv.y, 0.0, 1.0); sumC += v; maxC = max(maxC, v); }
        if (baseIdx + 2 < uLayerCount) { float v = clamp(sv.z, 0.0, 1.0); sumC += v; maxC = max(maxC, v); }
        if (baseIdx + 3 < uLayerCount) { float v = clamp(sv.w, 0.0, 1.0); sumC += v; maxC = max(maxC, v); }
    }
    outValue = vec4(maxC, clamp(sumC, 0.0, 2.0), 0.0, 1.0);
}
`;

export const CH_diagnostics =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float top1 = 0.0;
    float top2 = 0.0;
    float sum2 = 0.0;
    float sum4 = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        for (int ch = 0; ch < 4; ch++) {
            int idx = baseIdx + ch;
            if (idx >= uLayerCount) break;
            float v = clamp((ch == 0) ? sv.x : ((ch == 1) ? sv.y : ((ch == 2) ? sv.z : sv.w)), 0.0, 1.0);
            if (v > top1) { top2 = top1; top1 = v; }
            else if (v > top2) { top2 = v; }
            float v2 = v * v;
            sum2 += v2;
            sum4 += v2 * v2;
        }
    }
    float domMargin = clamp(top1 - top2, 0.0, 1.0);
    float wallEntropy = (sum2 > 1e-5) ? clamp(1.0 - sum4 / (sum2 * sum2), 0.0, 1.0) : 0.0;
    outValue = vec4(domMargin, wallEntropy, 0.0, 1.0);
}
`;
