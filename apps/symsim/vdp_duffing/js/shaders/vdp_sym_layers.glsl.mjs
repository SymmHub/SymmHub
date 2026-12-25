/**
 * vdp_sym_layers.glsl.mjs
 *
 * Fast Fold-LUT orbifold symmetrization for N packed oscillator pairs
 * (u_k, v_k) stored 2 pairs per RGBA slice in TEXTURE_2D_ARRAY
 * (sliceCount = ceil(N / 2), 2 <= N <= 24).
 *
 * Zero interior blur inside F; near-wall halo pixels (fg.w > 2.5) use 0.5
 * damping at exact sub-pixel uv0 for monotone convergence without 2-cycles.
 *
 * Requires prior fragments: permutations24, VDP_common.
 */

export const VDP_symLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uOscLayers;
uniform highp sampler2D      uFoldGeom;
uniform highp usampler2D     uFoldPerm;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uSymMix;

vec2 vdpSamplePair(vec2 uv, int idx) {
    int s = idx / 2;
    vec4 v = vdpSampleArray(uOscLayers, uv, s);
    return ((idx - s * 2) == 0) ? v.xy : v.zw;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    vec2 uv0 = fg.xy;
    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;

    vec2 p0 = vec2(0.0);
    vec2 p1 = vec2(0.0);
    if (k0 < uLayerCount) {
        int src0 = int(get_perm_val(invPerm, uint(k0)));
        p0 = vdpSamplePair(uv0, src0);
    }
    if (k1 < uLayerCount) {
        int src1 = int(get_perm_val(invPerm, uint(k1)));
        p1 = vdpSamplePair(uv0, src1);
    }

    float mixW = (fg.w > 2.5) ? (0.5 * uSymMix) : uSymMix;
    outColor = mix(origVal, vec4(p0, p1), mixW);
}
`;
