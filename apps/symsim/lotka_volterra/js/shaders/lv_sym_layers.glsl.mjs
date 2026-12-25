/**
 * lv_sym_layers.glsl.mjs
 *
 * Ultra-fast Fold-LUT orbifold symmetrization for Lotka-Volterra color layers
 * (zero interior resampling blur inside F):
 *   u_k(p) = u_{invPerm[k]}(g(p)),  k = 0..N-1.
 *
 * Requires prior fragments: permutations24, LV_common.
 */

export const LV_symLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uSpeciesLayers;
uniform highp sampler2D      uFoldGeom;
uniform highp usampler2D     uFoldPerm;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uSymMix;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uSpeciesLayers, ivec3(I, uSliceIndex), 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F -> untouched (zero interior blur)
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }

    // Unreachable outside domain -> damp toward 0.0
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    // Outside F -> exact coset pullback u_k(p) = u_{invPerm[k]}(g(p))
    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    vec2 uv0 = fg.xy;
    int baseLayer = uSliceIndex * 4;
    float res[4];
    res[0] = 0.0; res[1] = 0.0; res[2] = 0.0; res[3] = 0.0;

    int cachedSlice = -1;
    vec4 cachedVal = vec4(0.0);
    for (int ch = 0; ch < 4; ch++) {
        int dstLayer = baseLayer + ch;
        if (dstLayer >= uLayerCount) continue;
        int srcLayer = int(get_perm_val(invPerm, uint(dstLayer)));
        int srcSlice = srcLayer / 4;
        int srcCh    = srcLayer - srcSlice * 4;
        if (srcSlice != cachedSlice) {
            cachedSlice = srcSlice;
            cachedVal = lvSampleArray(uSpeciesLayers, uv0, srcSlice);
        }
        res[ch] = lvPick4(cachedVal, srcCh);
    }

    outColor = mix(origVal, vec4(res[0], res[1], res[2], res[3]), uSymMix);
}
`;
