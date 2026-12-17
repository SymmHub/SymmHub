/**
 * ns_sym_dye_layers.glsl.mjs
 *
 * Exact subgroup color-symmetric orbifold folding for separated packed 4-layer
 * fluid dye concentrations (uDyeLayers, depth = ceil(uLayerCount / 4)).
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, nsCommon.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 *
 * Uses vUv in [-1, 1]^2 (u_scale = 1, u_center = [0, 0]):
 *   - Inside F (alreadyInside): preserves original texel untouched (zero interior blur).
 *   - Outside F: runs iToFundamentalDomainSamplerPerm24 ONCE per pixel to find (p0, perm),
 *     inverts perm -> invPerm, and writes each destination layer dst = 4*uSliceIndex + ch
 *     by sampling source layer src = invPerm[dst] at p0 in F:
 *         c_dst(p) = c_{invPerm[dst]}(g(p))
 *   - Unreachable (inDomain == 0): smoothly damps toward 0.
 */

export const nsSymDyeLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uDyeLayers;
uniform sampler2D uGroupData;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uColorCount;
uniform uint  uPermSize;
uniform bool  uUseOrbit;
uniform bool  uOrbitGrid;
uniform int   uIterations;
uniform float uSymMix;

uvec4 nsInvertPerm(uvec4 perm, uint n) {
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

float pickComp4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

void main() {
    const float EPS = 1.e-7;

    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uDyeLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);

    // Fast interior check: points strictly inside F stay crisp (zero resampling).
    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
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
        pnt, uGroupData, 0, uPermSize, currentPerm, uUseOrbit,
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

    uvec4 invPerm = uOrbitGrid ? uvec4(0u) : nsInvertPerm(currentPerm, uPermSize);
    int nColors = max(1, uColorCount);

    // Fetch up to 4 needed source slices (usually 1 for N <= 4)
    int baseLayer = uSliceIndex * 4;
    float res[4];
    res[0] = 0.0; res[1] = 0.0; res[2] = 0.0; res[3] = 0.0;

    int cachedSlice = -1;
    vec4 cachedVal = vec4(0.0);

    for (int ch = 0; ch < 4; ch++) {
        int dstLayer = baseLayer + ch;
        if (dstLayer >= uLayerCount) continue;
        int srcLayer;
        if (uOrbitGrid) {
            // Option A seam-free orbit grid: idx = c * N + d.
            // Crossing from tile w (orbit class dDst) into w * u shifts orbit class
            // to dSrc = currentPerm[dDst] while preserving fixed screen color c.
            int c    = dstLayer / nColors;
            int dDst = dstLayer - c * nColors;
            int dSrc = int(get_perm_val(currentPerm, uint(dDst)));
            srcLayer = c * nColors + dSrc;
        } else {
            srcLayer = int(get_perm_val(invPerm, uint(dstLayer)));
        }
        int srcSlice = srcLayer / 4;
        int srcCh    = srcLayer - srcSlice * 4;
        if (srcSlice != cachedSlice) {
            cachedSlice = srcSlice;
            cachedVal = nsSampleArray(uDyeLayers, uv0, srcSlice);
        }
        res[ch] = pickComp4(cachedVal, srcCh);
    }

    vec4 symVal = vec4(res[0], res[1], res[2], res[3]);
    outColor = mix(origVal, symVal, uSymMix);
}
`;
