/**
 * sh_op_layers.glsl.mjs
 *
 * Reusable linear Helmholtz operator pass for packed 4-scalar TEXTURE_2D_ARRAY:
 *   w_out = (k^2 + Delta_g) * w_in
 *
 * Reused across:
 *   - Standard 2-pass SH:         (k0^2 + Delta_g) u
 *   - Conserved 3-pass PFC:       (k0^2 + Delta_g) u
 *   - Lifshitz-Petrich 4/5-pass:  (k1^2 + Delta_g), (k2^2 + Delta_g), (k1^2 + Delta_g)
 *
 * Requires prior fragment: SH_common.
 */

export const SH_opLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uSrcLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uK2;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSrcLayers, 0).xy;
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 c0 = texelFetch(uSrcLayers, ivec3(x, y, uSliceIndex), 0);
    vec4 p0 = texelFetch(uSrcLayers, ivec3(l, y, uSliceIndex), 0)
            + texelFetch(uSrcLayers, ivec3(r, y, uSliceIndex), 0)
            + texelFetch(uSrcLayers, ivec3(x, u, uSliceIndex), 0)
            + texelFetch(uSrcLayers, ivec3(x, d, uSliceIndex), 0);
    vec4 lap;
    if (uUseLaplas9) {
        vec4 pp = texelFetch(uSrcLayers, ivec3(r, u, uSliceIndex), 0)
                + texelFetch(uSrcLayers, ivec3(l, d, uSliceIndex), 0)
                + texelFetch(uSrcLayers, ivec3(r, d, uSliceIndex), 0)
                + texelFetch(uSrcLayers, ivec3(l, u, uSliceIndex), 0);
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    } else {
        lap = p0 - 4.0 * c0;
    }

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    vec4 res = clamp(uK2 * c0 + mu2 * lap, vec4(-256.0), vec4(256.0));
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        (k0 + 0 < uLayerCount) ? res.x : 0.0,
        (k0 + 1 < uLayerCount) ? res.y : 0.0,
        (k0 + 2 < uLayerCount) ? res.z : 0.0,
        (k0 + 3 < uLayerCount) ? res.w : 0.0
    );
}
`;
