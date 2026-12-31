/**
 * gl_sym_layers_direct.glsl.mjs
 *
 * Direct-fold fallback symmetrization for N packed complex fields when MRT
 * Fold LUT is unavailable. Mirrors ns_sym_dye_layers.glsl.mjs (cosets only).
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, GL_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */
export const GL_symLayersDirect =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uGLLayers;
uniform sampler2D uGroupData;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform uint  uPermSize;
uniform int   uIterations;
uniform float uSymMix;

uvec4 glDirectInvertPerm(uvec4 perm, uint n) {
    uvec4 inv = uvec4(0u);
    for (uint c = 0u; c < uint(MAX_COLORS_COUNT); c++) {
        if (c >= n) break;
        uint j = get_perm_val(perm, c);
        uint comp = j / 6u;
        uint bits = c << ((j - comp * 6u) * 5u);
        if (comp == 0u)      inv.x |= bits;
        else if (comp == 1u) inv.y |= bits;
        else if (comp == 2u) inv.z |= bits;
        else                 inv.w |= bits;
    }
    return inv;
}

vec2 sampleLayerDirect(vec2 uv, int idx) {
    int s = idx / 2;
    vec4 v = glSampleBicubicArray(uGLLayers, uv, s);
    return ((idx - s * 2) == 0) ? v.xy : v.zw;
}

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uGLLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);

    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            break;
        }
    }
    if (alreadyInside) {
        outColor = origVal;
        return;
    }

    uvec4 currentPerm = perm_identity(uPermSize);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainSamplerPerm24(
        pnt, uGroupData, 0, uPermSize, currentPerm, false,
        inDomain, refcount, scale, uIterations
    );

    if (inDomain == 0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    uvec4 invPerm = glDirectInvertPerm(currentPerm, uPermSize);
    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;

    vec2 z0 = vec2(0.0);
    vec2 z1 = vec2(0.0);
    if (k0 < uLayerCount) {
        int src0 = int(get_perm_val(invPerm, uint(k0)));
        z0 = sampleLayerDirect(uv0, src0);
    }
    if (k1 < uLayerCount) {
        int src1 = int(get_perm_val(invPerm, uint(k1)));
        z1 = sampleLayerDirect(uv0, src1);
    }

    outColor = mix(origVal, vec4(z0, z1), uSymMix);
}
`;
