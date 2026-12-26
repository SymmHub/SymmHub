/**
 * sph_advect_cluster.glsl.mjs
 *
 * Pass 1: Advect / Cluster / Split
 *   - Gathers 5x5 neighborhood (ADVECTION_RAD = 2) from previous symmetrized
 *     RGBA32UI particle buffer.
 *   - Advects p.pos += p.vel * uDt.
 *   - Merges arrivals landing inside this cell via pure-species 2-slot Clusterize
 *     (zero mass loss for same-species; unbiased PCG3D tie-break for 3-species collisions).
 *   - Splits a lone occupied slot with mass >= 2 into equal scalar halves with the
 *     exact same species ID (zero 0 -> 1 -> 2 index bias).
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_advectCluster =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform highp usampler2D uParticles;
uniform float uDt;
uniform uint  uFrameSeed;

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 cellOrigin = vec2(ic);
    ivec2 texSz = textureSize(uParticles, 0);

    Particle p0 = sphEmptyParticle();
    Particle p1 = sphEmptyParticle();

    sphRange(i, -SPH_ADVECTION_RAD, SPH_ADVECTION_RAD)
    sphRange(j, -SPH_ADVECTION_RAD, SPH_ADVECTION_RAD) {
        ivec2 nc = ic + ivec2(i, j);
        if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
        vec2 nOrigin = vec2(nc);
        uvec4 packedN = texelFetch(uParticles, nc, 0);
        if ((packedN.x | packedN.z) == 0u) continue;

        Particle q0, q1;
        sphUnpackParticles(packedN, nOrigin, q0, q1);
        if (sphHasMass(q0)) {
            q0.pos += q0.vel * uDt;
            sphClusterize(p0, p1, q0, cellOrigin, uFrameSeed);
        }
        if (sphHasMass(q1)) {
            q1.pos += q1.vel * uDt;
            sphClusterize(p0, p1, q1, cellOrigin, uFrameSeed);
        }
    }

    if (!sphHasMass(p1) && sphHasMass(p0)) sphSplitParticle(p0, p1, uFrameSeed);
    if (!sphHasMass(p0) && sphHasMass(p1)) sphSplitParticle(p1, p0, uFrameSeed);

    outColor = sphPackParticles(p0, p1, cellOrigin);
}
`;
