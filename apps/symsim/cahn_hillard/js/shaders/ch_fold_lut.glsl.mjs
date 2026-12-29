/**
 * ch_fold_lut.glsl.mjs
 *
 * Precomputes the static simulation-grid Orbifold Fold LUT (W x H) once per
 * group / subgroup / metric change via WebGL2 MRT:
 *   Attachment 0 (outGeom, RGBA32F):
 *     .xy = folded uv0 in [0, 1]^2 (or own uv when strictly inside F)
 *     .z  = conformal metric factor mu(p)^2
 *     .w  = domain flag: 0.0 = unreachable, 1.0 = strictly inside F,
 *                        2.0 = halo (all 4 bilinear taps inside F),
 *                        3.0 = near-wall halo (some bilinear tap leaves F;
 *                              symmetrized at exact uv0 with 0.5 damping)
 *   Attachment 1 (outPerm, RGBA32UI):
 *     packed invPerm (uvec4, cosets) mapping destination layer k -> source layer invPerm[k]
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24, CH_common.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
 */

export const CH_foldLut =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4  outGeom;
layout(location = 1) out uvec4 outPerm;

uniform sampler2D uGroupData;
uniform uint uPermSize;
uniform int  uIterations;
uniform vec2 uLutTexel;

uvec4 chInvertPerm(uvec4 perm, uint n) {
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

bool chIsInsideDomain(vec3 p, int domainSize, int wallsOffset, int domainSplanesOffset, float eps) {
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

    // vUv in [-1, 1]^2 (WORLD_QUAD_UNI)
    vec3 pnt = vec3(vUv, 0.0);
    vec2 ownUv = 0.5 * vUv + vec2(0.5);
    float mu = chEvalMuFromPnt(vUv);
    float mu2 = mu * mu;

    // Strictly inside F -> keep exact texel (zero interior resampling blur)
    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    if (chIsInsideDomain(pnt, domainSize, wallsOffset, domainSplanesOffset, INSIDE_EPS)) {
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

    // Keep exact sub-pixel uv0 (never snap to an integer texel center, which
    // creates persistent staircased discontinuities along diagonal / non-aligned
    // FD walls). Mark halo pixels whose bilinear stencil touches another halo
    // texel as w=3.0 so chSymLayers applies 0.5 damping: monotone convergence
    // with zero 2-cycles and zero spatial shift.
    vec2 texel = (uLutTexel.x > 0.0 && uLutTexel.y > 0.0) ? uLutTexel : vec2(1.0 / 256.0);
    vec2 st = uv0 / texel - vec2(0.5);
    vec2 i0 = floor(st);
    bool allInside = true;
    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            vec2 tc = (i0 + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
            if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) {
                allInside = false;
            } else if (!chIsInsideDomain(vec3(tc * 2.0 - vec2(1.0), 0.0), domainSize, wallsOffset, domainSplanesOffset, INSIDE_EPS)) {
                allInside = false;
            }
        }
    }

    outGeom = vec4(uv0, mu2, allInside ? 2.0 : 3.0);
    outPerm = (uPermSize > 1u) ? chInvertPerm(currentPerm, uPermSize) : uvec4(0u);
}
`;
