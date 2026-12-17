/**
 * ns_sym_velocity_layers.glsl.mjs
 *
 * Phase 6B: Exact H-symmetric orbifold velocity pullback for per-class
 * velocity layers (uVelocityLayers, RG32F/RG16F TEXTURE_2D_ARRAY of depth N <= 8).
 *
 * For a point p outside F folded to p0 = g(p) in F with differential Dg = s * Q
 * and subgroup permutation perm:
 *     v_{dst}(p) = transpose(Q) * v_{invPerm[dst]}(g(p))
 *
 * Across a color-swapping mirror wall m (swapping classes 0 <-> 1), this sets
 * v_0(m(p)) = Q_m * v_1(p) instead of Q_m * v_0(p), lifting the v.n = 0 mirror
 * barrier so fluid streams can flow directly through color-swapping mirrors!
 *
 * Inside F (alreadyInside): preserves original texel untouched (zero interior blur).
 *
 * Requires prior fragments: isplane, inversiveSampler, permutations24,
 * inversiveFrame, nsCommon.
 * Compiled with: #define USE_GLOBAL_UPERM 1, #define NO_PLAIN_FOLD 1,
 * #define FF_MODE_GROUP 1, #define INVERSIVE_FRAME_PERM24 1.
 */

export const nsSymVelocityLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uVelocityLayers;
uniform sampler2D uGroupData;
uniform int   uLayerIndex;
uniform uint  uPermSize;
uniform bool  uUseOrbit;
uniform bool  uOrbitGrid;
uniform int   uIterations;
uniform float uSymMix;
uniform bool  uUseConformalScale;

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
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uVelocityLayers, ivec3(ivec2(gl_FragCoord.xy), uLayerIndex), 0);

    mat2 Q = mat2(1.0, 0.0, 0.0, 1.0);
    uvec4 currentPerm = perm_identity(uPermSize);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainFramePerm24(
        pnt, Q, uGroupData, 0, uPermSize, currentPerm, uUseOrbit,
        inDomain, refcount, scale, uIterations
    );

    if (inDomain == 0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }

    // Points strictly inside F keep exact original velocity (zero interior resampling).
    if (refcount == 0) {
        outColor = origVal;
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }

    int srcLayer;
    if (uOrbitGrid) {
        // Option A orbit velocity: N layers indexed by tile orbit class d.
        // Direct currentPerm obeys d(w * u) = currentPerm[d(w)] with zero seams.
        srcLayer = int(get_perm_val(currentPerm, uint(uLayerIndex)));
    } else {
        uvec4 invPerm = nsInvertPerm(currentPerm, uPermSize);
        srcLayer = int(get_perm_val(invPerm, uint(uLayerIndex)));
    }
    vec2 v0 = nsSampleArray(uVelocityLayers, uv0, srcLayer).xy;

    // Pull back tangent vector: v_dst(p) = Q^T * v_{invPerm[dst]}(g(p))
    vec2 symVel = transpose(Q) * v0;
    if (uUseConformalScale && scale > 1e-4) {
        symVel /= scale;
    }

    vec2 vel = clamp(mix(origVal.xy, symVel, uSymMix), vec2(-25.0), vec2(25.0));
    outColor = vec4(vel, 0.0, 1.0);
}
`;
