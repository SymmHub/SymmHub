/**
 * vdp_preview_composite.glsl.mjs
 *
 * Strictly G-invariant projections of N packed oscillator pairs (u_k, v_k) into:
 *   - Primary RG32F buffer:
 *       .x = max_k u_k
 *       .y = rmsAmp = sqrt(mean_k(u_k^2 + v_k^2))
 *   - Diagnostics RG32F buffer:
 *       .x = phaseSpread = sqrt(mean_k((u_k - meanU)^2))
 *       .y = rmsAmp
 */

export const VDP_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float maxU = -1e9;
    float sumE = 0.0;
    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uOscLayers, ivec3(I, s), 0);
        int idx0 = s * 2;
        if (idx0 < uLayerCount) {
            maxU = max(maxU, sv.x);
            sumE += dot(sv.xy, sv.xy);
        }
        if (idx0 + 1 < uLayerCount) {
            maxU = max(maxU, sv.z);
            sumE += dot(sv.zw, sv.zw);
        }
    }
    if (maxU < -1e8) maxU = 0.0;
    float rmsAmp = sqrt(sumE / float(max(1, uLayerCount)));
    outValue = vec4(maxU, rmsAmp, 0.0, 1.0);
}
`;

export const VDP_diagnostics =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float sumU = 0.0;
    float sumU2 = 0.0;
    float sumE = 0.0;
    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uOscLayers, ivec3(I, s), 0);
        int idx0 = s * 2;
        if (idx0 < uLayerCount) {
            sumU  += sv.x;
            sumU2 += sv.x * sv.x;
            sumE  += dot(sv.xy, sv.xy);
        }
        if (idx0 + 1 < uLayerCount) {
            sumU  += sv.z;
            sumU2 += sv.z * sv.z;
            sumE  += dot(sv.zw, sv.zw);
        }
    }
    float invN = 1.0 / float(max(1, uLayerCount));
    float meanU = sumU * invN;
    float variance = max(0.0, sumU2 * invN - meanU * meanU);
    float rmsAmp = sqrt(sumE * invN);
    outValue = vec4(sqrt(variance), rmsAmp, 0.0, 1.0);
}
`;
