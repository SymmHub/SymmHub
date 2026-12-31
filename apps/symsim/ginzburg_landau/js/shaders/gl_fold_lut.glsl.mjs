/**
 * gl_fold_lut.glsl.mjs
 *
 * Precomputes the static simulation-grid Orbifold Fold LUT (W x H) once per
 * group / subgroup / metric change via WebGL2 MRT:
 *   Attachment 0 (outGeom, RGBA32F):
 *     .xy = folded uv0 in [0, 1]^2 (or own uv when strictly inside F)
 *     .z  = conformal metric factor mu(p)^2
 *     .w  = domain flag: 0.0 = unreachable, 1.0 = strictly inside F,
 *           >= 2.0 = folded outside F encoded as 2.0 + haloDistPx (1..64 conservative
 *           Euclidean distance in texels to F, so substep passes can skip far pixels)
 *   Attachment 1 (outPerm, RGBA32UI):
 *     packed invPerm (uvec4, cosets) mapping destination layer k -> source layer invPerm[k]
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, GL_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */
export const GL_foldLut =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4  outGeom;
layout(location = 1) out uvec4 outPerm;

uniform sampler2D uGroupData;
uniform uint uPermSize;
uniform int  uIterations;
uniform float uPixelWorld;

uvec4 glInvertPerm(uvec4 perm, uint n) {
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

    // vUv in [-1, 1]^2 (WORLD_QUAD_UNI)
    vec3 pnt = vec3(vUv, 0.0);
    vec2 ownUv = 0.5 * vUv + vec2(0.5);
    float mu = glEvalMuFromPnt(vUv);
    float mu2 = mu * mu;

    // Fast interior check: points strictly inside (or on the wall of) F keep exact texel (zero blur).
    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    float maxWallDist = 0.0;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        float d = iDistance(sp, pnt);
        if (d > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            maxWallDist = max(maxWallDist, d);
        }
    }
    if (alreadyInside) {
        outGeom = vec4(ownUv, mu2, 1.0);
        outPerm = (uPermSize > 1u) ? perm_identity(uPermSize) : uvec4(0u);
        return;
    }

    uvec4 currentPerm = (uPermSize > 1u) ? perm_identity(uPermSize) : uvec4(0u);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainSamplerPerm24(
        pnt, uGroupData, 0, uPermSize, currentPerm, false,
        inDomain, refcount, scale, uIterations
    );

    if (inDomain == 0) {
        outGeom = vec4(0.0, 0.0, mu2, 0.0);
        outPerm = uvec4(0u);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outGeom = vec4(0.0, 0.0, mu2, 0.0);
        outPerm = uvec4(0u);
        return;
    }

    float pxSize = max(uPixelWorld, 1e-6);
    float distPx = clamp(ceil(maxWallDist / pxSize), 1.0, 64.0);
    outGeom = vec4(uv0, mu2, 2.0 + distPx);
    outPerm = (uPermSize > 1u) ? glInvertPerm(currentPerm, uPermSize) : uvec4(0u);
}
`;
