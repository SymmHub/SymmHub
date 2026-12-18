/**
 * gl_preview_composite.glsl.mjs
 *
 * Projects the N-component complex TEXTURE_2D_ARRAY into the primary RG32F
 * buffer so Colormap, Bumpmap, Isolines, and Slice Plot stay live when
 * subgroup color symmetry is enabled:
 *   .x = total amplitude sqrt(sum_k |A_k|^2)          (strictly G-invariant)
 *   .y = domain-wall mixing entropy 1 - sum|A|^4/(sum|A|^2)^2  (peaks on color walls)
 */
export const GL_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uGLLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float sum2 = 0.0;
    float sum4 = 0.0;

    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uGLLayers, ivec3(I, s), 0);
        int idx0 = s * 2;
        if (idx0 < uLayerCount) {
            float a2 = dot(sv.xy, sv.xy);
            sum2 += a2;
            sum4 += a2 * a2;
        }
        if (idx0 + 1 < uLayerCount) {
            float a2 = dot(sv.zw, sv.zw);
            sum2 += a2;
            sum4 += a2 * a2;
        }
    }

    float totalAmp = sqrt(sum2);
    float wallEntropy = (sum2 > 1e-5) ? clamp(1.0 - sum4 / (sum2 * sum2), 0.0, 1.0) : 0.0;
    outValue = vec4(totalAmp, wallEntropy, 0.0, 1.0);
}
`;
