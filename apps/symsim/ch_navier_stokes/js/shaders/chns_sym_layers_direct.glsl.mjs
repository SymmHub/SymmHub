/**
 * chns_sym_layers_direct.glsl.mjs
 *
 * Direct-fold fallback symmetrization for Cahn-Hilliard–Navier-Stokes phase
 * and chemical potential layers when MRT Fold LUT is unavailable.
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, CHNS_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */

export const CHNS_symLayersDirect =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uPhaseLayers;
uniform sampler2D uGroupData;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform uint  uPermSize;
uniform int   uIterations;
uniform float uSymMix;

uvec4 chnsDirectInvertPerm(uvec4 perm, uint n) {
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

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uPhaseLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);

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

    // Keep exact sub-pixel uv0 (no nearest-texel snap); apply 0.5 damping when
    // any bilinear tap leaves F to eliminate 2-cycles without spatial shift.
    vec2 texel = 1.0 / vec2(textureSize(uPhaseLayers, 0).xy);
    vec2 st = uv0 / texel - vec2(0.5);
    vec2 i0 = floor(st);
    bool allInside = true;
    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            vec2 tc = (i0 + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
            if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) {
                allInside = false;
                continue;
            }
            vec3 tp = vec3(tc * 2.0 - vec2(1.0), 0.0);
            for (int g = 0; g < domainSize; g++) {
                iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
                if (iDistance(sp, tp) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, tp)) {
                    allInside = false;
                    break;
                }
            }
        }
    }

    uvec4 invPerm = chnsDirectInvertPerm(currentPerm, uPermSize);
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
            cachedVal = chnsSampleArray(uPhaseLayers, uv0, srcSlice);
        }
        res[ch] = chnsPick4(cachedVal, srcCh);
    }

    float mixW = allInside ? uSymMix : (0.5 * uSymMix);
    outColor = mix(origVal, vec4(res[0], res[1], res[2], res[3]), mixW);
}
`;
