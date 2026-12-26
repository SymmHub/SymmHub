/**
 * sph_brush_particles.glsl.mjs
 *
 * Interactive non-overwriting symmetric particle-jet / droplet / stir / erase
 * brush (replaces the prototype's overwriting KEY_W emitter):
 *   mode 0 = droplet (adds pure-species mass via Clusterize without blind overwrite)
 *   mode 1 = jet     (injects particles with directional velocity along pointer stroke)
 *   mode 2 = stir    (pushes existing particle velocities without changing mass)
 *   mode 3 = erase   (removes particles within capsule radius)
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_brushParticles =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform highp usampler2D uParticles;
uniform int   uMode;
uniform vec2  uPointATex;
uniform vec2  uPointBTex;
uniform float uRadiusTex;
uniform vec2  uVelTex;
uniform uint  uSpecies;
uniform float uIntensity;
uniform float uMaxVelocity;
uniform uint  uSeed;

float sphDistToSegment(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float denom = dot(ba, ba);
    float h = (denom > 1e-6) ? clamp(dot(pa, ba) / denom, 0.0, 1.0) : 0.0;
    return length(pa - ba * h);
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 cellOrigin = vec2(ic);
    vec2 pTex = cellOrigin + vec2(0.5);

    uvec4 orig = texelFetch(uParticles, ic, 0);
    float r = max(uRadiusTex, 1.0);
    float d = sphDistToSegment(pTex, uPointATex, uPointBTex);
    if (d > r) {
        outColor = orig;
        return;
    }

    if (uMode == 3) {
        // Erase
        outColor = uvec4(0u);
        return;
    }

    Particle p0, p1;
    sphUnpackParticles(orig, cellOrigin, p0, p1);
    float falloff = smoothstep(r, 0.0, d);

    if (uMode == 2) {
        // Stir existing particles with velocity impulse
        vec2 dv = uVelTex * falloff * uIntensity;
        float vMax = max(uMaxVelocity, 0.05);
        if (sphHasMass(p0)) {
            p0.vel += dv;
            float vr = length(p0.vel) / vMax;
            if (vr > 1.0) p0.vel /= vr;
        }
        if (sphHasMass(p1)) {
            p1.vel += dv;
            float vr = length(p1.vel) / vMax;
            if (vr > 1.0) p1.vel /= vr;
        }
        outColor = sphPackParticles(p0, p1, cellOrigin);
        return;
    }

    // Mode 0 (droplet) or mode 1 (jet): non-overwriting Clusterize injection!
    float spawnMean = uIntensity * falloff * ((uMode == 1) ? 0.95 : 1.15);
    uint addM = sphSampleMass(ic, spawnMean, uSeed);
    if (addM > 0u) {
        Particle inP = sphEmptyParticle();
        inP.species = uSpecies;
        inP.mass = min(addM, 8u);
        inP.pos = cellOrigin + vec2(
            0.2 + 0.6 * sphHash01(ic, uSeed ^ 0x41u),
            0.2 + 0.6 * sphHash01(ic, uSeed ^ 0x73u)
        );
        if (uMode == 1) {
            inP.vel = uVelTex;
        } else {
            // Gentle radial burst + optional stroke velocity
            vec2 outDir = (d > 1e-3) ? normalize(pTex - uPointBTex) : sphDir(sphHash01(ic, uSeed ^ 0x99u));
            inP.vel = uVelTex * 0.5 + outDir * 0.25 * uIntensity;
        }
        float vMax = max(uMaxVelocity, 0.05);
        float vr = length(inP.vel) / vMax;
        if (vr > 1.0) inP.vel /= vr;

        // Avoid blindly overwriting existing particles: merge into same species or empty slot,
        // or use Clusterize's unbiased 2-slot rule!
        sphClusterize(p0, p1, inP, cellOrigin, uSeed);
    }

    outColor = sphPackParticles(p0, p1, cellOrigin);
}
`;
