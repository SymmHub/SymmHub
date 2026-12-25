/**
 * vdp_sym_layers_direct.glsl.mjs
 *
 * Direct-fold fallback symmetrization for N packed oscillator pairs (2 pairs
 * per RGBA slice) when MRT Fold LUT is unavailable. Keeps exact sub-pixel uv0
 * and applies 0.5 damping whenever any bilinear tap leaves F.
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, VDP_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */

export const VDP_symLayersDirect =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uOscLayers;
uniform sampler2D uGroupData;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform uint  uPermSize;
uniform int   uIterations;
uniform float uSymMix;

uvec4 vdpDirectInvertPerm(uvec4 perm, uint n) {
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

vec2 vdpSamplePairDirect(vec2 uv, int idx) {
    int s = idx / 2;
    vec4 v = vdpSampleArray(uOscLayers, uv, s);
    return ((idx - s * 2) == 0) ? v.xy : v.zw;
}

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uOscLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);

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

    // Exact sub-pixel uv0 with 0.5 damping if any bilinear tap leaves F.
    vec2 texel = 1.0 / vec2(textureSize(uOscLayers, 0).xy);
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

    uvec4 invPerm = vdpDirectInvertPerm(currentPerm, uPermSize);
    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;

    vec2 p0 = vec2(0.0);
    vec2 p1 = vec2(0.0);
    if (k0 < uLayerCount) {
        int src0 = int(get_perm_val(invPerm, uint(k0)));
        p0 = vdpSamplePairDirect(uv0, src0);
    }
    if (k1 < uLayerCount) {
        int src1 = int(get_perm_val(invPerm, uint(k1)));
        p1 = vdpSamplePairDirect(uv0, src1);
    }

    float mixW = allInside ? uSymMix : (0.5 * uSymMix);
    outColor = mix(origVal, vec4(p0, p1), mixW);
}
`;
