//
//  Dedicated Fold G-Buffer pass shaders (Option A decoupled architecture).
//
//  Each fold pass computes projection + view anchor + fundamental-domain fold
//  ONCE per pixel into a floating-point / uint MRT G-Buffer:
//    outFoldGeom (RGBA32F): vec4(wpnt.x, wpnt.y, scale, status)
//      status = -1.0  clipped outside unit sphere (spherical projection)
//      status =  0.0  folded with uSymmetry=true, did not converge (inDomain == 0)
//      status =  1.0  valid (!uSymmetry or inDomain != 0)
//    outFoldPerm (RGBA32UI, foldPassPerm24): uvec4 currentPerm (24x5-bit packed)
//    outFoldSub  (RGBA32UI, foldPassSub):    uvec4(uint(cls), 0u, 0u, 0u)
//
//  Compiled per active FF_MODE_GROUP (0..4) so D3D11/ANGLE FXC compiles each
//  variant in ~200–700 ms while downstream visualization and overlay shaders
//  contain ZERO folding code.
//

export const foldPassPlain =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outFoldGeom;

uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;
uniform bool uSphereResetScale;

void main() {
    vec2 pp = vUv;
    float scale = 1.0;

    #ifdef HAS_SPHERICAL_PROJECTION
    if (u_sphericalProjectionEnabled) {
        float sdist = makeSphericalProjection(pp, scale);
        if (sdist > 0.0) {
            outFoldGeom = vec4(0.0, 0.0, 1.0, -1.0);
            return;
        }
        if (uSphereResetScale) scale = sphereResetScale(pp);
    }
    #endif

    #ifdef HAS_PROJECTION
    makeProjection(pp, scale);
    #endif

    vec3 wpnt = vec3(pp, 0.0);
    int inDomain = 1;
    if (uSymmetry) {
        int refcount = 0;
        applyAnchor(wpnt, scale);
        iToFundamentalDomainSampler(wpnt, uGroupData, 0, inDomain, refcount, scale, uIterations);
    }
    outFoldGeom = vec4(wpnt.xy, scale, (inDomain != 0) ? 1.0 : 0.0);
}
`;

export const foldPassPerm24 =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outFoldGeom;
layout(location = 1) out uvec4 outFoldPerm;

uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;
uniform uint uPermSize;
uniform bool uUseOrbit;

void main() {
    vec2 pp = vUv;
    float scale = 1.0;

    #ifdef HAS_SPHERICAL_PROJECTION
    if (u_sphericalProjectionEnabled) {
        float sdist = makeSphericalProjection(pp, scale);
        if (sdist > 0.0) {
            outFoldGeom = vec4(0.0, 0.0, 1.0, -1.0);
            outFoldPerm = uvec4(0u);
            return;
        }
    }
    #endif

    #ifdef HAS_PROJECTION
    makeProjection(pp, scale);
    #endif

    vec3 wpnt = vec3(pp, 0.0);
    if (uSymmetry) {
        applyAnchor(wpnt, scale);
    }
    uvec4 currentPerm = (uSymmetry && uAnchorEnabled) ? uAnchorPerm : perm_identity(uPermSize);

    int inDomain = 1;
    if (uSymmetry) {
        int refcount = 0;
        iToFundamentalDomainSamplerPerm24(wpnt, uGroupData, 0, uPermSize, currentPerm, uUseOrbit, inDomain, refcount, scale, uIterations);
    }
    outFoldGeom = vec4(wpnt.xy, scale, (inDomain != 0) ? 1.0 : 0.0);
    outFoldPerm = currentPerm;
}
`;

export const foldPassSub =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outFoldGeom;
layout(location = 1) out uvec4 outFoldSub;

uniform int uIterations;
uniform bool uSymmetry;
uniform bool uSphereResetScale;

void main() {
    vec2 pp = vUv;
    float scale = 1.0;

    #ifdef HAS_SPHERICAL_PROJECTION
    if (u_sphericalProjectionEnabled) {
        float sdist = makeSphericalProjection(pp, scale);
        if (sdist > 0.0) {
            outFoldGeom = vec4(0.0, 0.0, 1.0, -1.0);
            outFoldSub = uvec4(0u);
            return;
        }
        if (uSphereResetScale) scale = sphereResetScale(pp);
    }
    #endif

    #ifdef HAS_PROJECTION
    makeProjection(pp, scale);
    #endif

    vec3 wpnt = vec3(pp, 0.0);
    int inDomain = 1;
    int cls = 0;
    if (uSymmetry) {
        applyAnchor(wpnt, scale);
        subFold(wpnt, scale, cls, inDomain, uIterations);
    }
    outFoldGeom = vec4(wpnt.xy, scale, (inDomain != 0) ? 1.0 : 0.0);
    outFoldSub = uvec4(uint(max(cls, 0)), 0u, 0u, 0u);
}
`;
