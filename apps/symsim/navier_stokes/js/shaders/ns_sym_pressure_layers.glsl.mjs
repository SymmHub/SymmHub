/**
 * ns_sym_pressure_layers.glsl.mjs
 *
 * Phase 6B: Exact H-symmetric scalar pressure folding for per-class
 * pressure layers (uPressureLayers, R32F/R16F TEXTURE_2D_ARRAY of depth N <= 8):
 *     P_{dst}(p) = P_{invPerm[dst]}(g(p))  for p outside F.
 *
 * Enforces exact pressure continuity across color-swapping mirror and rotation
 * walls so Helmholtz-Hodge projection drives fluid cleanly across walls into
 * permuted classes without artificial zero-normal barriers.
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, nsCommon.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */

export const nsSymPressureLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uPressureLayers;
uniform sampler2D uGroupData;
uniform int   uLayerIndex;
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

void main() {
    const float EPS = 1.e-7;

    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uPressureLayers, ivec3(ivec2(gl_FragCoord.xy), uLayerIndex), 0);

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
        outColor = vec4(mix(origVal.x, 0.0, uSymMix), 0.0, 0.0, 1.0);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = vec4(mix(origVal.x, 0.0, uSymMix), 0.0, 0.0, 1.0);
        return;
    }

    int srcLayer;
    if (uOrbitGrid) {
        srcLayer = int(get_perm_val(currentPerm, uint(uLayerIndex)));
    } else {
        uvec4 invPerm = nsInvertPerm(currentPerm, uPermSize);
        srcLayer = int(get_perm_val(invPerm, uint(uLayerIndex)));
    }
    float p0 = nsSampleArray(uPressureLayers, uv0, srcLayer).x;

    outColor = vec4(mix(origVal.x, p0, uSymMix), 0.0, 0.0, 1.0);
}
`;
