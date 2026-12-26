/**
 * sph_fold_lut.glsl.mjs
 *
 * Precomputes the static 3-attachment WebGL2 MRT Orbifold Fold LUT (W x H) once
 * per group / subgroup change for Euclidean wallpaper groups (E^2, scale = 1):
 *   Attachment 0 (outGeom, RGBA32F):
 *     .xy = folded p0_tex in texel coordinates [0, W] x [0, H]
 *     .z  = 0.0 (reserved)
 *     .w  = flag: 0.0 = unreachable, 1.0 = strictly inside F, 2.0 = exterior halo
 *   Attachment 1 (outFrame, RGBA32F):
 *     exact orthogonal differential Q in O(2) packed column-major:
 *       (Q[0].x, Q[0].y, Q[1].x, Q[1].y)
 *   Attachment 2 (outPerm, RGBA32UI):
 *     forward permutation perm (uvec4) mapping home species j in F -> perm[j] at p!
 *
 * Compiled with:
 *   #define INVERSIVE_FRAME_PERM24 1
 *   #define USE_GLOBAL_UPERM 1
 *   #define NO_PLAIN_FOLD 1
 *   #define FF_MODE_GROUP 1
 * Requires prior fragments: isplane, inversiveSampler, permutations24, inversiveFrame.
 */

export const SPH_foldLut =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4  outGeom;
layout(location = 1) out vec4  outFrame;
layout(location = 2) out uvec4 outPerm;

uniform sampler2D uGroupData;
uniform uint uPermSize;
uniform int  uIterations;
uniform vec2 uGridSize;

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec2 pTex = vec2(ivec2(gl_FragCoord.xy)) + vec2(0.5);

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
        outGeom  = vec4(pTex, 0.0, 1.0);
        outFrame = vec4(1.0, 0.0, 0.0, 1.0);
        outPerm  = (uPermSize > 1u) ? perm_identity(uPermSize) : uvec4(0u);
        return;
    }

    mat2 Q = mat2(1.0);
    uvec4 currentPerm = (uPermSize > 1u) ? perm_identity(uPermSize) : uvec4(0u);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainFramePerm24(
        pnt, Q, uGroupData, 0, uPermSize, currentPerm, false,
        inDomain, refcount, scale, uIterations
    );

    if (inDomain == 0) {
        outGeom  = vec4(0.0, 0.0, 0.0, 0.0);
        outFrame = vec4(1.0, 0.0, 0.0, 1.0);
        outPerm  = uvec4(0u);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outGeom  = vec4(0.0, 0.0, 0.0, 0.0);
        outFrame = vec4(1.0, 0.0, 0.0, 1.0);
        outPerm  = uvec4(0u);
        return;
    }

    vec2 p0Tex = uv0 * uGridSize;
    outGeom  = vec4(p0Tex, 0.0, 2.0);
    outFrame = vec4(Q[0].x, Q[0].y, Q[1].x, Q[1].y);
    outPerm  = (uPermSize > 1u) ? currentPerm : uvec4(0u);
}
`;
