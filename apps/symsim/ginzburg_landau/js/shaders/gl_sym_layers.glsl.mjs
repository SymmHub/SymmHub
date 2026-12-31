/**
 * gl_sym_layers.glsl.mjs
 *
 * Ultra-fast Fold-LUT orbifold symmetrization for N packed complex fields
 * (2 complex fields per RGBA slice in uGLLayers).
 *
 * Uses the precomputed simulation-grid Fold LUT (uFoldGeom + uFoldPerm):
 *   - domainFlag == 1 (inside F) : preserves exact original texel (zero interior blur)
 *   - domainFlag == 0 (unreachable): damps toward 0 by uSymMix
 *   - domainFlag >= 2 (outside F): samples A_{invPerm[k]}(uv0) with Catmull-Rom bicubic
 *     and zero folding loops (skipping far pixels when uSubstepHalo > 0)
 *
 * Requires prior fragments: permutations24, GL_common.
 */
export const GL_symLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uGLLayers;
uniform highp sampler2D      uFoldGeom;
uniform highp usampler2D     uFoldPerm;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uSymMix;
uniform int   uSubstepHalo;  // 0 = full domain, >0 = fold only within uSubstepHalo px of F

vec2 sampleLayerAt(vec2 uv, int idx) {
    int s = idx / 2;
    vec4 v = glSampleBicubicArray(uGLLayers, uv, s);
    return ((idx - s * 2) == 0) ? v.xy : v.zw;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uGLLayers, ivec3(I, uSliceIndex), 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F -> untouched (zero interior resampling blur)
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }

    // Unreachable outside domain -> damp toward 0
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    // Thin-halo optimization: skip pixels far outside F during intermediate substeps
    if (uSubstepHalo > 0 && fg.w > 2.0 + float(uSubstepHalo) + 0.5) {
        outColor = origVal;
        return;
    }

    // Outside F -> exact coset pullback A_k(p) = A_{invPerm[k]}(g(p))
    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    vec2 uv0 = fg.xy;
    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;

    vec2 z0 = vec2(0.0);
    vec2 z1 = vec2(0.0);

    if (k0 < uLayerCount) {
        int src0 = int(get_perm_val(invPerm, uint(k0)));
        z0 = sampleLayerAt(uv0, src0);
    }
    if (k1 < uLayerCount) {
        int src1 = int(get_perm_val(invPerm, uint(k1)));
        z1 = sampleLayerAt(uv0, src1);
    }

    outColor = mix(origVal, vec4(z0, z1), uSymMix);
}
`;
