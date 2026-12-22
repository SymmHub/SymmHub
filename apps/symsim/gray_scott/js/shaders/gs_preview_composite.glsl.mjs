/**
 * gs_preview_composite.glsl.mjs
 *
 * Projects Shared-Substrate Color-Symmetric Gray-Scott (U, V_0..V_{N-1}) into:
 *   - Primary RG32F buffer (.x = U, .y = S = sum_k V_k) so Colormap, Bumpmap,
 *     Isolines, and Slice Plot retain classical Gray-Scott (U, V) semantics.
 *   - Companion diagnostics RG32F buffer (.x = S, .y = wallEntropy), where
 *     wallEntropy = 1 - sum(V_k^4) / (sum(V_k^2))^2 peaks on color boundaries.
 */

export const GS_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D            uSubstrate;
uniform highp sampler2DArray uVLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float cU = texelFetch(uSubstrate, I, 0).r;
    float sumV = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uVLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) sumV += max(0.0, sv.x);
        if (baseIdx + 1 < uLayerCount) sumV += max(0.0, sv.y);
        if (baseIdx + 2 < uLayerCount) sumV += max(0.0, sv.z);
        if (baseIdx + 3 < uLayerCount) sumV += max(0.0, sv.w);
    }
    outValue = vec4(cU, sumV, 0.0, 1.0);
}
`;

export const GS_diagnostics =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uVLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float sumV = 0.0;
    float sum2 = 0.0;
    float sum4 = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uVLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) { float v = max(0.0, sv.x); float v2 = v * v; sumV += v; sum2 += v2; sum4 += v2 * v2; }
        if (baseIdx + 1 < uLayerCount) { float v = max(0.0, sv.y); float v2 = v * v; sumV += v; sum2 += v2; sum4 += v2 * v2; }
        if (baseIdx + 2 < uLayerCount) { float v = max(0.0, sv.z); float v2 = v * v; sumV += v; sum2 += v2; sum4 += v2 * v2; }
        if (baseIdx + 3 < uLayerCount) { float v = max(0.0, sv.w); float v2 = v * v; sumV += v; sum2 += v2; sum4 += v2 * v2; }
    }
    float wallEntropy = (sum2 > 1e-5) ? clamp(1.0 - sum4 / (sum2 * sum2), 0.0, 1.0) : 0.0;
    outValue = vec4(sumV, wallEntropy, 0.0, 1.0);
}
`;
