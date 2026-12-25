/**
 * sh_fold_lut.glsl.mjs
 *
 * Precomputes the static simulation-grid Orbifold Fold LUT (W x H) once per
 * group / subgroup / metric change via WebGL2 MRT:
 *   Attachment 0 (outGeom, RGBA32F):
 *     .xy = folded uv0 in [0, 1]^2 (or own uv when strictly inside F)
 *     .z  = conformal metric factor mu(p)^2
 *     .w  = domain flag: 0.0 = unreachable, 1.0 = strictly inside F, 2.0 = folded halo
 *   Attachment 1 (outPerm, RGBA32UI):
 *     packed invPerm (uvec4, cosets) mapping destination layer k -> source layer invPerm[k]
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, SH_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */

export const SH_foldLut =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4  outGeom;
layout(location = 1) out uvec4 outPerm;

uniform sampler2D uGroupData;
uniform uint uPermSize;
uniform int  uIterations;
uniform vec2 uLutTexel;

uvec4 shInvertPerm(uvec4 perm, uint n) {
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

bool shIsInsideDomain(vec3 p, int domainSize, int wallsOffset, int domainSplanesOffset, float eps) {
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, p) > eps && inWallBounds(uGroupData, wallsOffset, g, p)) {
            return false;
        }
    }
    return true;
}

void main() {
    const float INSIDE_EPS = 1.e-5;

    vec3 pnt = vec3(vUv, 0.0);
    vec2 ownUv = 0.5 * vUv + vec2(0.5);
    float mu = shEvalMuFromPnt(vUv);
    float mu2 = mu * mu;

    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    if (shIsInsideDomain(pnt, domainSize, wallsOffset, domainSplanesOffset, INSIDE_EPS)) {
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

    // Snap boundary taps to the nearest strictly-inside texel center so halo
    // symmetrization of u_k, w_k, and mu_k is idempotent (no boundary 2-cycles).
    vec2 bestUv = uv0;
    vec2 texel = (uLutTexel.x > 0.0 && uLutTexel.y > 0.0) ? uLutTexel : vec2(1.0 / 256.0);
    vec2 st = uv0 / texel - vec2(0.5);
    vec2 i0 = floor(st);
    bool allInside = true;
    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            vec2 tc = (i0 + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
            if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) {
                allInside = false;
            } else if (!shIsInsideDomain(vec3(tc * 2.0 - vec2(1.0), 0.0), domainSize, wallsOffset, domainSplanesOffset, INSIDE_EPS)) {
                allInside = false;
            }
        }
    }
    if (!allInside) {
        vec2 baseI = floor(uv0 / texel);
        float bestD2 = 1e9;
        bool found = false;
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                vec2 tc = (baseI + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
                if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) continue;
                if (shIsInsideDomain(vec3(tc * 2.0 - vec2(1.0), 0.0), domainSize, wallsOffset, domainSplanesOffset, INSIDE_EPS)) {
                    vec2 diff = tc - uv0;
                    float d2 = dot(diff, diff);
                    if (d2 < bestD2) { bestD2 = d2; bestUv = tc; found = true; }
                }
            }
        }
        if (!found) {
            outGeom = vec4(0.0, 0.0, mu2, 0.0);
            outPerm = uvec4(0u);
            return;
        }
    }

    outGeom = vec4(bestUv, mu2, 2.0);
    outPerm = (uPermSize > 1u) ? shInvertPerm(currentPerm, uPermSize) : uvec4(0u);
}
`;
