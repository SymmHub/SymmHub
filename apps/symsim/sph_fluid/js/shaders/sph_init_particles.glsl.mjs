/**
 * sph_init_particles.glsl.mjs
 *
 * Seeds symmetric multi-species (or single-species) Lagrangian SPH particle
 * configurations inside the fundamental domain F (outer halo is populated
 * immediately by sphSymParticles):
 *   0 = droplets   (ring of pure-species circular blobs around F center)
 *   1 = jets       (opposing tangential jets aiming toward F center)
 *   2 = emulsion   (shuffled multi-species Voronoi droplets filling F)
 *   3 = layers     (angular wedge sectors, one pure species per sector)
 *   4 = clear      (empty buffer)
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_initParticles =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform int   uInitType;
uniform int   uSpeciesCount;
uniform float uRestDensity;
uniform float uJetSpeed;
uniform float uBlobScale;
uniform vec2  uFdCenterTex;
uniform float uFdRadiusTex;
uniform uint  uSeed;
uniform vec2  uGridSize;

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 cellOrigin = vec2(ic);
    vec2 pTex = cellOrigin + vec2(0.5);

    if (uInitType == 4) {
        outColor = uvec4(0u);
        return;
    }

    int N = max(1, uSpeciesCount);
    vec2 rel = pTex - uFdCenterTex;
    float R = max(uFdRadiusTex, 8.0);
    float dist = length(rel);
    float scale = clamp(uBlobScale, 0.3, 1.8);

    Particle p0 = sphEmptyParticle();
    Particle p1 = sphEmptyParticle();

    int chosenSp = -1;
    vec2 initVel = vec2(0.0);
    float meanMass = uRestDensity * 1.45;

    if (uInitType == 0) {
        // Pure-species circular droplets arranged symmetrically around F center
        float ringR = (N == 1) ? 0.0 : (R * 0.44);
        float blobR = R * scale * ((N == 1) ? 0.56 : ((N <= 3) ? 0.34 : ((N <= 6) ? 0.25 : 0.17)));
        float bestD = 1e9;
        for (int k = 0; k < 24; k++) {
            if (k >= N) break;
            float ang = SPH_TWO_PI * (float(k) / float(N)) + 0.18 * float(uSeed % 17u);
            vec2 c = uFdCenterTex + ringR * vec2(cos(ang), sin(ang));
            float dk = length(pTex - c);
            if (dk < blobR && dk < bestD) {
                bestD = dk;
                chosenSp = k;
                // Gentle tangential swirl + slight inward drift so droplets collide cleanly
                vec2 toC = (length(uFdCenterTex - c) > 1e-3) ? normalize(uFdCenterTex - c) : vec2(0.0);
                vec2 tang = vec2(-toC.y, toC.x);
                initVel = uJetSpeed * (0.45 * toC + 0.55 * tang);
            }
        }
        // Small inner core drop when N >= 3 for rich 3-way junctions
        if (chosenSp < 0 && N >= 3 && dist < blobR * 0.72) {
            float a = atan(rel.y, rel.x);
            chosenSp = int(floor(mod((a + SPH_PI) / SPH_TWO_PI * float(N), float(N))));
            initVel = uJetSpeed * 0.25 * vec2(-sin(a), cos(a));
        }
    } else if (uInitType == 1) {
        // Opposing splashing jets aimed slightly off-center for swirling collisions
        float jetR = R * scale * ((N <= 3) ? 0.30 : 0.22);
        float ringR = (N == 1) ? (R * 0.35) : (R * 0.56);
        int jetCount = (N == 1) ? 2 : N;
        float bestD = 1e9;
        for (int k = 0; k < 24; k++) {
            if (k >= jetCount) break;
            float ang = SPH_TWO_PI * (float(k) / float(jetCount)) + 0.11 * float(uSeed % 19u);
            vec2 dir = vec2(cos(ang), sin(ang));
            vec2 c = uFdCenterTex + ringR * dir;
            float dk = length(pTex - c);
            if (dk < jetR && dk < bestD) {
                bestD = dk;
                chosenSp = (N == 1) ? 0 : k;
                vec2 tang = vec2(-dir.y, dir.x);
                initVel = uJetSpeed * (-0.95 * dir + 0.30 * tang);
            }
        }
    } else if (uInitType == 2) {
        // Dense multi-species Voronoi droplets filling F with random pure species
        float cellSize = max(5.5, R * 0.34 * scale);
        vec2 gPos = pTex / cellSize;
        ivec2 gi = ivec2(floor(gPos));
        float minD1 = 1e9;
        float minD2 = 1e9;
        uint bestHash = 0u;
        vec2 bestCenter = pTex;
        sphRange(dy, -1, 1)
        sphRange(dx, -1, 1) {
            ivec2 nc = gi + ivec2(dx, dy);
            uvec3 h = sphPcg3d(uvec3(uint(nc.x + 1024), uint(nc.y + 1024), uSeed));
            vec2 jitter = vec2(float(h.x & 0xFFFFu), float(h.y & 0xFFFFu)) / 65535.0;
            vec2 center = (vec2(nc) + 0.18 + 0.64 * jitter) * cellSize;
            float d = length(pTex - center);
            if (d < minD1) {
                minD2 = minD1;
                minD1 = d;
                bestHash = h.z;
                bestCenter = center;
            } else if (d < minD2) {
                minD2 = d;
            }
        }
        // Thin gap along Voronoi borders keeps droplets crisp at t = 0
        if (dist < R * 0.96 && (minD2 - minD1) > 1.25) {
            chosenSp = int(bestHash % uint(N));
            float ang = float(bestHash & 0xFFFu) / 4095.0 * SPH_TWO_PI;
            vec2 toF = (length(uFdCenterTex - bestCenter) > 1e-3) ? normalize(uFdCenterTex - bestCenter) : vec2(0.0);
            initVel = uJetSpeed * (0.35 * vec2(cos(ang), sin(ang)) + 0.15 * toF);
            meanMass = uRestDensity * 1.25;
        }
    } else if (uInitType == 3) {
        // Pure-species angular wedges inside a disk around F center
        if (dist < R * min(0.95, 0.78 * scale) && dist > 1.5) {
            float ang = atan(rel.y, rel.x) + SPH_PI + 0.1 * float(uSeed % 13u);
            chosenSp = int(floor(mod(ang / SPH_TWO_PI * float(N), float(N))));
            vec2 tang = vec2(-rel.y, rel.x) / dist;
            initVel = uJetSpeed * 0.65 * tang;
            meanMass = uRestDensity * 1.35;
        }
    }

    if (chosenSp >= 0) {
        uint sp = uint(chosenSp % N);
        uint m0 = sphSampleMass(ic, meanMass * 0.55, uSeed ^ 0x101u);
        uint m1 = sphSampleMass(ic, meanMass * 0.55, uSeed ^ 0x202u);
        if (m0 == 0u && m1 == 0u && sphHash01(ic, uSeed ^ 0x303u) < min(1.0, meanMass)) {
            m0 = 1u;
        }
        if (m0 > 0u) {
            p0.species = sp;
            p0.mass = m0;
            p0.pos = cellOrigin + vec2(0.25 + 0.2 * sphHash01(ic, uSeed ^ 0x11u), 0.25 + 0.2 * sphHash01(ic, uSeed ^ 0x22u));
            p0.vel = initVel;
        }
        if (m1 > 0u) {
            p1.species = sp;
            p1.mass = m1;
            p1.pos = cellOrigin + vec2(0.55 + 0.2 * sphHash01(ic, uSeed ^ 0x33u), 0.55 + 0.2 * sphHash01(ic, uSeed ^ 0x44u));
            p1.vel = initVel;
        }
    }

    outColor = sphPackParticles(p0, p1, cellOrigin);
}
`;
