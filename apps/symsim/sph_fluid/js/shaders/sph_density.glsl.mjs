/**
 * sph_density.glsl.mjs
 *
 * Pass 2: Species-Overlap Gaussian Density (i^2 + j^2 <= 12, KERNEL_RADIUS = 1.75)
 *   - Evaluated over BOTH F and the symmetrized ghost halo (do NOT symmetrize
 *     density separately, preventing p0/p1 slot-order mismatch with Pass 1).
 *   - With pure single-species IDs, speciesOverlap collapses to O(1):
 *       (p.species == q.species) ? 1.0 : 0.0
 *     regardless of N in 2..24.
 *   - Uses equal SPECIES_MASS = 1.0 matching Pass 3 ApplyForce identically.
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_density =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp usampler2D uParticles;
uniform float uKernelRadius;

void sphAddDensity(inout Particle p, Particle incoming, float kernelRad) {
    if (p.mass == 0u || incoming.mass == 0u) return;
    if (p.species != incoming.species) return;
    float d = distance(p.pos, incoming.pos);
    float w = sphGaussian(d, kernelRad);
    p.density += float(incoming.mass) * SPH_SPECIES_MASS * w;
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 cellOrigin = vec2(ic);
    ivec2 texSz = textureSize(uParticles, 0);

    uvec4 packed = texelFetch(uParticles, ic, 0);
    if ((packed.x | packed.z) == 0u) {
        outColor = vec4(0.0);
        return;
    }

    Particle p0, p1;
    sphUnpackParticles(packed, cellOrigin, p0, p1);
    float kr = max(uKernelRadius, 0.25);

    if (p0.mass + p1.mass > 0u) {
        sphRange(i, -SPH_DENSITY_RAD, SPH_DENSITY_RAD)
        sphRange(j, -SPH_DENSITY_RAD, SPH_DENSITY_RAD) {
            int d2 = i * i + j * j;
            if ((i == 0 && j == 0) || d2 > SPH_MAX_RADIUS2) continue;
            ivec2 nc = ic + ivec2(i, j);
            if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
            uvec4 packedN = texelFetch(uParticles, nc, 0);
            if ((packedN.x | packedN.z) == 0u) continue;

            Particle q0, q1;
            sphUnpackParticles(packedN, vec2(nc), q0, q1);
            sphAddDensity(p0, q0, kr);
            sphAddDensity(p0, q1, kr);
            sphAddDensity(p1, q0, kr);
            sphAddDensity(p1, q1, kr);
        }

        // Self & sibling contributions
        sphAddDensity(p0, p1, kr);
        sphAddDensity(p0, p0, kr);
        sphAddDensity(p1, p0, kr);
        sphAddDensity(p1, p1, kr);
    }

    outColor = vec4(p0.density, p1.density, 0.0, 0.0);
}
`;
