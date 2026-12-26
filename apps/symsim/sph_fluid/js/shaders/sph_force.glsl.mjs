/**
 * sph_force.glsl.mjs
 *
 * Pass 3: Pairwise SPH Forces & Integration (i^2 + j^2 <= 12)
 *   - Same-species pressure (f_SPH) with negative MAX_ADHESION cohesion
 *   - Same-species linear + quadratic viscosity (f_VISC)
 *   - All-species short-range core repulsion (f_SPIK)
 *   - Cross-species immiscibility repulsion (f_SPEC), O(1) via p.species != q.species
 *   - Equal SPECIES_MASS = 1.0 (matches Pass 2 density identically)
 *   - Gravity = 0 by default; optional G-invariant radial orbifold potential -grad(Phi(p))
 *     evaluated around folded uFdCenter inside F and pulled back via Q^T
 *   - Caps speed at max_velocity = uMaxVelocity (default 2.0 / dt)
 *   - No internal box walls when orbifold symmetry is active; outer-edge box safety
 *     only when symmetry is disabled.
 *
 * Requires prior fragment: SPH_common.
 */

export const SPH_force =
/*glsl*/`
in vec2 vUv;
out uvec4 outColor;

uniform highp usampler2D uParticles;
uniform sampler2D        uDensity;
uniform bool             uUseFoldLut;
uniform highp sampler2D  uFoldGeom;
uniform highp sampler2D  uFoldFrame;

uniform float uDt;
uniform float uRestDensity;
uniform float uPressure;
uniform float uPressureRad;
uniform float uMaxAdhesion;
uniform float uViscosity;
uniform float uViscosity2;
uniform float uSpikeKernel;
uniform float uSpikeRad;
uniform float uSpeciesRepulsion;
uniform float uSpeciesRad;
uniform float uMaxVelocity;
uniform float uCooling;
uniform float uForceClamp;
uniform float uDamping;

uniform int   uGravityMode;    // 0=off, 1=fd-attract, 2=fd-repel, 3=ring-well
uniform float uGravityStrength;
uniform vec2  uFdCenterTex;
uniform float uFdRadiusTex;
uniform bool  uSymActive;
uniform float uBoundaryForce;
uniform float uBoundaryH;

void sphApplyForce(inout Particle p, Particle q) {
    if (p.mass == 0u || q.mass == 0u) return;

    float mp = float(p.mass) * SPH_SPECIES_MASS;
    float mq = float(q.mass) * SPH_SPECIES_MASS;
    vec2 dx = q.pos - p.pos;
    float r2 = dot(dx, dx);
    if (r2 <= 1e-10) return;

    float r = sqrt(r2);
    vec2 dir = dx / r;
    vec2 dv = q.vel - p.vel;

    float massK = mp * mq;
    bool sameSpecies = (p.species == q.species);

    if (sameSpecies) {
        float rho0 = max(p.density, 1e-4);
        float rho1 = max(q.density, 1e-4);
        float P0 = sphPressure(rho0, uRestDensity, uPressure, uMaxAdhesion);
        float P1 = sphPressure(rho1, uRestDensity, uPressure, uMaxAdhesion);
        vec2 gradW = sphGaussianGrad(dx, uPressureRad);
        float sph = (P0 / (rho0 * rho0) + P1 / (rho1 * rho1));
        vec2 fSPH = 0.5 * massK * sph * gradW;

        float dvn = dot(dv, dir);
        float vl = length(dv);
        vec2 fVISC = (uViscosity + uViscosity2 * vl) * massK * dvn * dir * sphGaussian(r, uPressureRad);
        p.force += fSPH + fVISC;
    } else {
        vec2 fSPEC = -uSpeciesRepulsion * massK * sphGaussian(r, uSpeciesRad) * dir;
        p.force += fSPEC;
    }

    vec2 fSPIK = -uSpikeKernel * massK * sphGaussian(r, uSpikeRad) * dir;
    p.force += fSPIK;
}

// G-invariant radial orbifold force evaluated in F around uFdCenterTex and
// pulled back by Q^T so exterior halo cells remain equivariant.
vec2 sphOrbifoldGravity(vec2 pPos, ivec2 ic) {
    if (uGravityMode == 0 || abs(uGravityStrength) <= 1e-8) return vec2(0.0);

    vec2 p0 = pPos;
    mat2 Q = mat2(1.0);
    if (uUseFoldLut) {
        vec4 fg = texelFetch(uFoldGeom, ic, 0);
        if (fg.w > 1.5) {
            vec4 fr = texelFetch(uFoldFrame, ic, 0);
            Q = mat2(fr.x, fr.y, fr.z, fr.w);
            vec2 pTex = vec2(ic) + vec2(0.5);
            p0 = fg.xy + Q * (pPos - pTex);
        }
    }

    vec2 d = p0 - uFdCenterTex;
    float r = length(d);
    if (r < 1e-4) return vec2(0.0);
    float rad = max(uFdRadiusTex, 4.0);
    vec2 u = d / r;
    float fMag = 0.0;

    if (uGravityMode == 1) {
        // Soft harmonic attraction toward F center
        fMag = -uGravityStrength * smoothstep(0.0, rad, r);
    } else if (uGravityMode == 2) {
        // Soft repulsion away from F center
        fMag = uGravityStrength * exp(-0.5 * (r * r) / (0.35 * rad * rad));
    } else if (uGravityMode == 3) {
        // Ring potential well at r = 0.55 * rad
        float target = 0.55 * rad;
        fMag = -uGravityStrength * clamp((r - target) / (0.45 * rad), -1.0, 1.0);
    }
    return transpose(Q) * (u * fMag);
}

void sphIntegrate(inout Particle p, ivec2 ic, vec2 res) {
    float m = max(float(p.mass) * SPH_SPECIES_MASS, 0.01);
    float fc = max(uForceClamp, 0.05);
    p.force = clamp(p.force / m, vec2(-fc), vec2(fc));
    p.force += sphOrbifoldGravity(p.pos, ic);

    if (!uSymActive) {
        vec3 B = sphBoundaryNormal(p.pos, res);
        float b = smoothstep(0.0, max(uBoundaryH, 1.0), -B.z);
        p.force += uBoundaryForce * b * B.xy;
    }

    p.vel += p.force * uDt;
    if (uDamping > 0.0) {
        p.vel *= max(0.0, 1.0 - uDamping * uDt);
    }
    p.pos += uCooling * p.force * uDt;

    float vMax = max(uMaxVelocity, 0.05);
    float vRatio = length(p.vel) / vMax;
    if (vRatio > 1.0) p.vel /= vRatio;
}

void main() {
    ivec2 ic = ivec2(gl_FragCoord.xy);
    vec2 cellOrigin = vec2(ic);
    ivec2 texSz = textureSize(uParticles, 0);

    uvec4 packed = texelFetch(uParticles, ic, 0);
    if ((packed.x | packed.z) == 0u) {
        outColor = uvec4(0u);
        return;
    }

    Particle p0, p1;
    sphUnpackParticles(packed, cellOrigin, p0, p1);
    vec2 dens = texelFetch(uDensity, ic, 0).xy;
    p0.density = dens.x;
    p1.density = dens.y;

    if (p0.mass + p1.mass > 0u) {
        sphRange(i, -SPH_FORCE_RAD, SPH_FORCE_RAD)
        sphRange(j, -SPH_FORCE_RAD, SPH_FORCE_RAD) {
            int d2 = i * i + j * j;
            if ((i == 0 && j == 0) || d2 > SPH_MAX_RADIUS2) continue;
            ivec2 nc = ic + ivec2(i, j);
            if (nc.x < 0 || nc.y < 0 || nc.x >= texSz.x || nc.y >= texSz.y) continue;
            uvec4 packedN = texelFetch(uParticles, nc, 0);
            if ((packedN.x | packedN.z) == 0u) continue;

            Particle q0, q1;
            sphUnpackParticles(packedN, vec2(nc), q0, q1);
            vec2 densN = texelFetch(uDensity, nc, 0).xy;
            q0.density = densN.x;
            q1.density = densN.y;

            sphApplyForce(p0, q0);
            sphApplyForce(p0, q1);
            sphApplyForce(p1, q0);
            sphApplyForce(p1, q1);
        }

        sphApplyForce(p0, p1);
        sphApplyForce(p1, p0);

        vec2 res = vec2(texSz);
        if (sphHasMass(p0)) sphIntegrate(p0, ic, res);
        if (sphHasMass(p1)) sphIntegrate(p1, ic, res);
    }

    outColor = sphPackParticles(p0, p1, cellOrigin);
}
`;
