/**
 * gs_sym_layers.glsl.mjs
 *
 * Ultra-fast Fold-LUT orbifold symmetrization for shared-substrate
 * color-symmetric Gray-Scott (zero interior resampling blur inside F):
 *   - GS_symULayers: folds substrate U (unreachable damps toward rest state U = 1.0).
 *   - GS_symVLayers: folds 4-packed activator slice V_{4s..4s+3} using invPerm.
 *
 * Requires prior fragments: permutations24, GS_common.
 */

export const GS_symULayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D       uSubstrate;
uniform highp sampler2D uFoldGeom;
uniform float uSymMix;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uSubstrate, I, 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F -> untouched (zero interior blur)
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }

    // Unreachable outside domain -> damp substrate toward rest state U = 1.0, S = 0.0
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(1.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }

    vec4 symVal = gsSample(uSubstrate, fg.xy);
    outColor = mix(origVal, vec4(symVal.r, symVal.g, 0.0, 1.0), uSymMix);
}
`;

export const GS_symVLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uVLayers;
uniform highp sampler2D      uFoldGeom;
uniform highp usampler2D     uFoldPerm;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uSymMix;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uVLayers, ivec3(I, uSliceIndex), 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F -> untouched (zero interior blur)
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }

    // Unreachable outside domain -> damp activators toward 0.0
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    // Outside F -> exact coset pullback V_k(p) = V_{invPerm[k]}(g(p))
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
            cachedVal = gsSampleArray(uVLayers, uv0, srcSlice);
        }
        res[ch] = gsPick4(cachedVal, srcCh);
    }

    outColor = mix(origVal, vec4(res[0], res[1], res[2], res[3]), uSymMix);
}
`;
