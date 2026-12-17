/**
 * inversiveFrame.glsl.mjs
 *
 * Orbifold folding with exact 2D orthogonal tangent-frame tracking for vector
 * fields (e.g. Navier-Stokes velocity) on Euclidean, spherical, hyperbolic,
 * and Kleinian orbifolds.
 *
 * Requires prior fragments: isplane, inversiveSampler.
 *
 * For a group element g: p -> p0 = g(p) composed of plane reflections and
 * circle inversions, the differential is a 2D similarity:
 *     Dg(p) = scale * Q
 * where scale > 0 and Q in O(2) (Q^T Q = I).
 *
 * Physical (orthonormal-frame) velocity transforms across tiles by pure
 * orthogonal pullback:
 *     v(p) = transpose(Q) * v(g(p))
 *
 * Phase 6 seam: iReflectFrame() is factored standalone so a future
 * iToFundamentalDomainFramePerm24() can track uvec4 coset permutations
 * alongside (pnt, Q, scale) without duplicating reflection differential math.
 */

export const inversiveFrame =
/*glsl*/`
//
// Reflect point v in splane s while accumulating the orthogonal part Q in O(2)
// and conformal scale factor of the Jacobian Dg(p) = scale * Q.
//
void iReflectFrame(iSPlane s, inout vec3 v, inout mat2 Q, inout float scale) {
    if (s.type == SPLANE_PLANE) {
        vec2 n = s.center.xy;
        float n2 = dot(n, n);
        if (n2 > 1e-30) {
            n *= inversesqrt(n2);
            float vn = dot(v - s.center * s.radius, s.center);
            v -= 2.0 * vn * s.center;
            Q[0] -= 2.0 * dot(Q[0], n) * n;
            Q[1] -= 2.0 * dot(Q[1], n) * n;
        }
    } else if (s.type == SPLANE_SPHERE) {
        vec3 d = v - s.center;
        float len2 = dot(d, d);
        float r2 = s.radius * s.radius;
        float safeLen2 = max(len2, 1e-30);
        float factor = r2 / safeLen2;
        v = s.center + d * factor;
        scale *= factor;
        vec2 d2 = d.xy;
        float d2len2 = max(dot(d2, d2), 1e-30);
        Q[0] -= (2.0 * dot(Q[0], d2) / d2len2) * d2;
        Q[1] -= (2.0 * dot(Q[1], d2) / d2len2) * d2;
    }
}

//
// Fold pnt into the fundamental domain of groupData while tracking the exact
// orthogonal differential Q in O(2) and conformal scale of the fold map g.
//
// Points strictly inside F exit immediately with refcount == 0, inDomain == 1,
// Q == I, scale == 1 (guaranteeing zero interior resampling blur).
//
void iToFundamentalDomainFrame(
    inout vec3 pnt,
    inout mat2 Q,
    sampler2D groupData,
    int groupOffset,
    inout int inDomain,
    inout int refcount,
    inout float scale,
    int iterations
) {
    const float EPS = 1.e-7;

    int domainOffset = fetchInt(groupData, groupOffset);
    int transformsOffset = fetchInt(groupData, groupOffset + 1);
    int domainSize = fetchInt(groupData, domainOffset);
    int wallsOffset = getWallsOffset(groupData, groupOffset);
    int domainSplanesOffset = domainOffset + 1;

    Q = mat2(1.0, 0.0, 0.0, 1.0);
    refcount = 0;
    inDomain = 0;

    // Fast interior check: points already inside F keep refcount == 0 and Q == I.
    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(groupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > EPS && inWallBounds(groupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            break;
        }
    }
    if (alreadyInside) {
        inDomain = 1;
        return;
    }

    // Fast Euclidean 1D/2D lattice translation prefix: pure translations have Dg = I
    // so Q and scale remain untouched.
    if (!uNoFastFold && iterations > 0) {
        int fastOffset = ffGetFastOffset(groupData, groupOffset);
        if (fastOffset > 0) {
            vec4 hdr = texelFetch(groupData, ivec2(fastOffset, 0), 0);
            int mode = int(hdr.x + 0.5);
            if (mode == FAST_MODE_EUCLIDEAN_2D) {
                vec4 r1 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
                vec4 r2 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
                vec4 r3 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
                vec4 r4 = texelFetch(groupData, ivec2(fastOffset + 4, 0), 0);
                vec2 q = pnt.xy - r1.xy;
                float f1 = round(dot(q, r1.zw));
                float f2 = round(dot(q, r2.xy));
                if (abs(f1) < 1e8 && abs(f2) < 1e8) {
                    int n1 = -int(f1);
                    int n2 = -int(f2);
                    if (n1 != 0 || n2 != 0) {
                        float fn1 = float(n1);
                        float fn2 = float(n2);
                        pnt.xy = ((pnt.xy + fn1 * r2.zw) + fn2 * r3.zw) + (fn1 * r3.xy + fn2 * r4.xy);
                        refcount++;
                    }
                }
            } else if (mode == FAST_MODE_EUCLIDEAN_1D) {
                vec4 r1 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
                vec4 r2 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
                vec2 q = pnt.xy - r1.xy;
                float f1 = round(dot(q, r1.zw));
                if (abs(f1) < 1e8) {
                    int n1 = -int(f1);
                    if (n1 != 0) {
                        float fn1 = float(n1);
                        pnt.xy = (pnt.xy + fn1 * r2.xy) + fn1 * r2.zw;
                        refcount++;
                    }
                }
            }
        }
    }

    // Step-by-step reflection/inversion folding with exact orthogonal frame tracking.
    for (int count = 0; count < iterations; count++) {
        int found = 0;
        for (int g = 0; g < domainSize; g++) {
            iSPlane sp = fetchSplane(groupData, domainSplanesOffset + g * 2);
            float ip = iDistance(sp, pnt);
            if (ip > EPS && inWallBounds(groupData, wallsOffset, g, pnt)) {
                int transformOffset = fetchInt(groupData, transformsOffset + g + 1);
                int transformSplanesOffset = transformOffset + 1;
                int rCount = fetchInt(groupData, transformOffset);
                for (int r = 0; r < rCount; r++) {
                    iSPlane rsp = fetchSplane(groupData, transformSplanesOffset + r * 2);
                    iReflectFrame(rsp, pnt, Q, scale);
                }
                refcount++;
                found = 1;
                break;
            }
        }
        if (found == 0) {
            inDomain = 1;
            break;
        }
    }
}

#ifdef INVERSIVE_FRAME_PERM24
//
// Phase 6B: Fold pnt into the fundamental domain while simultaneously tracking:
//   - exact orthogonal differential Q in O(2) and conformal scale (Dg = scale * Q), AND
//   - exact subgroup coset/orbit permutation currentPerm (uvec4, up to 24 classes).
//
// Requires prior fragments: isplane, inversiveSampler, permutations24
// and #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1, #define FF_MODE_GROUP 1.
//
// Fast-fold acceleration is used strictly for pure Euclidean 1D/2D lattice
// translations (whose differential is identically Q = I, scale = 1); all other
// reflections/inversions run step-by-step through iReflectFrame + compose_perms.
//
void iToFundamentalDomainFramePerm24(
    inout vec3 pnt,
    inout mat2 Q,
    sampler2D groupData,
    int groupOffset,
    uint permSize,
    inout uvec4 currentPerm,
    bool useOrbit,
    inout int inDomain,
    inout int refcount,
    inout float scale,
    int maxIterations
) {
    const float EPS = 1.e-7;

    int domainOffset = fetchInt(groupData, groupOffset);
    int transformsOffset = fetchInt(groupData, groupOffset + 1);
    int domainSize = fetchInt(groupData, domainOffset);
    int wallsOffset = getWallsOffset(groupData, groupOffset);
    int domainSplanesOffset = domainOffset + 1;

    Q = mat2(1.0, 0.0, 0.0, 1.0);
    refcount = 0;
    inDomain = 0;

    // Fast interior check: points strictly inside F exit with Q = I and untouched perm.
    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(groupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > EPS && inWallBounds(groupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            break;
        }
    }
    if (alreadyInside) {
        inDomain = 1;
        return;
    }

    int maxSteps = maxIterations;
    bool doneFold = false;
    // Only accelerate pure Euclidean lattice translations (Dg = I preserves Q & scale).
    if (!uNoFastFold && (permSize <= 1u || uFastPermEnabled) && maxIterations > 0) {
        int fastOffset = ffGetFastOffset(groupData, groupOffset);
        if (fastOffset > 0) {
            vec4 hdr = texelFetch(groupData, ivec2(fastOffset, 0), 0);
            int mode = int(hdr.x + 0.5);
            if (mode == FAST_MODE_EUCLIDEAN_2D || mode == FAST_MODE_EUCLIDEAN_1D) {
                int fastMaxRes = ffFastFoldPrefixPerm24(
                    pnt, groupData, groupOffset, fastOffset,
                    uFastPermData, permSize, currentPerm, useOrbit, scale, refcount
                );
                if (fastMaxRes == -1) { inDomain = 1; doneFold = true; }
                else if (fastMaxRes == -2) { inDomain = 0; doneFold = true; }
                else if (fastMaxRes > 0) maxSteps = fastMaxRes;
            }
        }
    }

    if (!doneFold) {
        for (int count = 0; count < maxSteps; count++) {
            int found = 0;
            for (int g = 0; g < domainSize; g++) {
                iSPlane sp = fetchSplane(groupData, domainSplanesOffset + g * 2);
                float ip = iDistance(sp, pnt);
                if (ip > EPS && inWallBounds(groupData, wallsOffset, g, pnt)) {
                    int transformOffset = fetchInt(groupData, transformsOffset + g + 1);
                    int transformSplanesOffset = transformOffset + 1;
                    int rCount = fetchInt(groupData, transformOffset);
                    for (int r = 0; r < rCount; r++) {
                        iSPlane rsp = fetchSplane(groupData, transformSplanesOffset + r * 2);
                        iReflectFrame(rsp, pnt, Q, scale);
                    }
                    if (permSize > 1u) {
                        #ifdef USE_GLOBAL_UPERM
                        if (useOrbit)
                            currentPerm = compose_perms(uPermData[g], currentPerm, permSize);
                        else
                            currentPerm = compose_perms(currentPerm, uPermData[g], permSize);
                        #endif
                    }
                    refcount++;
                    found = 1;
                    break;
                }
            }
            if (found == 0) {
                inDomain = 1;
                break;
            }
        }
    }
}
#endif // INVERSIVE_FRAME_PERM24
`;
