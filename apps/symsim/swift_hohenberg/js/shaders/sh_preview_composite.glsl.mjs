/**
 * sh_preview_composite.glsl.mjs
 *
 * Projects multi-component Swift-Hohenberg (u_0..u_{N-1}) into:
 *   - Primary RG32F buffer (.x = max_k u_k, .y = sqrt(Q)) so Colormap,
 *     Bumpmap, Isolines, and Slice Plot work seamlessly alongside VisualizationField.
 *   - Companion diagnostics RG32F buffer (.x = dominanceMargin, .y = rmsAmplitude).
 */

export const SH_previewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int uLayerCount;
uniform int uSliceCount;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float maxU = -1e9;
    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        if (baseIdx + 0 < uLayerCount) { float v = sv.x; Q += v * v; maxU = max(maxU, v); }
        if (baseIdx + 1 < uLayerCount) { float v = sv.y; Q += v * v; maxU = max(maxU, v); }
        if (baseIdx + 2 < uLayerCount) { float v = sv.z; Q += v * v; maxU = max(maxU, v); }
        if (baseIdx + 3 < uLayerCount) { float v = sv.w; Q += v * v; maxU = max(maxU, v); }
    }
    if (maxU < -1e8) maxU = 0.0;
    outValue = vec4(maxU, sqrt(Q), 0.0, 1.0);
}
`;

export const SH_diagnostics =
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
    float Q = 0.0;
    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 sv = texelFetch(uPhaseLayers, ivec3(I, s), 0);
        int baseIdx = s * 4;
        for (int ch = 0; ch < 4; ch++) {
            int idx = baseIdx + ch;
            if (idx >= uLayerCount) break;
            float v = (ch == 0) ? sv.x : ((ch == 1) ? sv.y : ((ch == 2) ? sv.z : sv.w));
            float pos = max(0.0, v);
            if (pos > top1) { top2 = top1; top1 = pos; }
            else if (pos > top2) { top2 = pos; }
            Q += v * v;
        }
    }
    float domMargin = clamp(top1 - top2, 0.0, 2.0);
    float rmsAmp = sqrt(Q / float(max(1, uLayerCount)));
    outValue = vec4(domMargin, rmsAmp, 0.0, 1.0);
}
`;
