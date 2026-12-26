/**
 * sph_sym_particles.glsl.mjs
 *
 * Orbifold particle symmetrization (LUT fast path + direct-fold fallback):
 *   - Strictly interior cells in F pass through untouched (zero resampling).
 *   - Exterior halo cells fold p -> p0 = g(p) in F with Q in O(2) (scale = 1 on E^2)
 *     and forward coset permutation perm:
 *       p_sym.pos     = (vec2(I) + 0.5) + transpose(Q) * (q.pos - p0_tex)
 *       p_sym.vel     = transpose(Q) * q.vel
 *       p_sym.species = perm[q.species]   (forward perm! home j -> exterior perm[j])
 *       p_sym.mass    = q.mass
 *
 * CRITICAL: Symmetrize particles AFTER Pass 1 (and after Pass 3 to sync velocities
 * for next step's Pass 1 + splat render); do NOT symmetrize Pass 2 density separately.
 */

export const SPH_symParticles =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform highp usampler2D uParticles;
uniform highp sampler2D  uFoldGeom;
uniform highp sampler2D  uFoldFrame;
uniform highp usampler2D uFoldPerm;
uniform uint             uPermSize;

Particle sphPullbackParticle(Particle q, vec2 pTex, vec2 p0Tex, mat2 Qt, uvec4 perm, uint permSize) {
    if (!sphHasMass(q)) return sphEmptyParticle();
    Particle outP;
    outP.pos     = pTex + Qt * (q.pos - p0Tex);
    outP.vel     = Qt * q.vel;
    outP.mass    = q.mass;
    outP.species = (permSize > 1u) ? get_perm_val(perm, q.species) : 0u;
    outP.force   = vec2(0.0);
    outP.density = 0.0;
    return outP;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    uvec4 orig = texelFetch(uParticles, I, 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F: untouched!
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = orig;
        return;
    }
    // Unreachable cell
    if (fg.w < 0.5) {
        outColor = uvec4(0u);
        return;
    }

    ivec2 texSz = textureSize(uParticles, 0);
    vec2 pTex = vec2(I) + vec2(0.5);
    vec2 p0Tex = fg.xy;
    ivec2 J = clamp(ivec2(floor(p0Tex)), ivec2(0), texSz - ivec2(1));
    uvec4 srcPacked = texelFetch(uParticles, J, 0);
    if ((srcPacked.x | srcPacked.z) == 0u) {
        outColor = uvec4(0u);
        return;
    }

    Particle q0, q1;
    sphUnpackParticles(srcPacked, vec2(J), q0, q1);

    vec4 fr = texelFetch(uFoldFrame, I, 0);
    mat2 Q = mat2(fr.x, fr.y, fr.z, fr.w);
    mat2 Qt = transpose(Q);
    uvec4 perm = (uPermSize > 1u) ? texelFetch(uFoldPerm, I, 0) : uvec4(0u);

    Particle s0 = sphPullbackParticle(q0, pTex, p0Tex, Qt, perm, uPermSize);
    Particle s1 = sphPullbackParticle(q1, pTex, p0Tex, Qt, perm, uPermSize);
    outColor = sphPackParticles(s0, s1, vec2(I));
}
`;

export const SPH_symParticlesDirect =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform highp usampler2D uParticles;
uniform sampler2D        uGroupData;
uniform uint             uPermSize;
uniform int              uIterations;

Particle sphPullbackParticleDirect(Particle q, vec2 pTex, vec2 p0Tex, mat2 Qt, uvec4 perm, uint permSize) {
    if (!sphHasMass(q)) return sphEmptyParticle();
    Particle outP;
    outP.pos     = pTex + Qt * (q.pos - p0Tex);
    outP.vel     = Qt * q.vel;
    outP.mass    = q.mass;
    outP.species = (permSize > 1u) ? get_perm_val(perm, q.species) : 0u;
    outP.force   = vec2(0.0);
    outP.density = 0.0;
    return outP;
}

void main() {
    const float INSIDE_EPS = 1.e-5;
    ivec2 I = ivec2(gl_FragCoord.xy);
    uvec4 orig = texelFetch(uParticles, I, 0);
    vec3 pnt = vec3(vUv, 0.0);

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
        outColor = orig;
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
        outColor = uvec4(0u);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = uvec4(0u);
        return;
    }

    ivec2 texSz = textureSize(uParticles, 0);
    vec2 pTex = vec2(I) + vec2(0.5);
    vec2 p0Tex = uv0 * vec2(texSz);
    ivec2 J = clamp(ivec2(floor(p0Tex)), ivec2(0), texSz - ivec2(1));
    uvec4 srcPacked = texelFetch(uParticles, J, 0);
    if ((srcPacked.x | srcPacked.z) == 0u) {
        outColor = uvec4(0u);
        return;
    }

    Particle q0, q1;
    sphUnpackParticles(srcPacked, vec2(J), q0, q1);
    mat2 Qt = transpose(Q);
    Particle s0 = sphPullbackParticleDirect(q0, pTex, p0Tex, Qt, currentPerm, uPermSize);
    Particle s1 = sphPullbackParticleDirect(q1, pTex, p0Tex, Qt, currentPerm, uPermSize);
    outColor = sphPackParticles(s0, s1, vec2(I));
}
`;
