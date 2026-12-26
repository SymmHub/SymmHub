/**
 * sph_common.glsl.mjs
 *
 * Shared WebGL2 RGBA32UI particle packing, O(1) pure-species SPH math,
 * unbiased PCG3D hashing, and boundary utilities for Proposal #17
 * (Grid-Clustered Multi-Species SPH Fluid).
 *
 * Symmetric 64-bit-per-slot layout inside one RGBA32UI texel (zero NaN hazards,
 * zero cross-particle bit sharing, N = 2..24 pure species in O(1)):
 *   p0 -> (.x = w0, .y = w1)
 *   p1 -> (.z = w0, .w = w1)
 *
 *   w0: bits  0..9  (10b) pos.x - cellOrigin.x in [-1.0, 2.0] (~0.00293 px)
 *       bits 10..19 (10b) pos.y - cellOrigin.y in [-1.0, 2.0] (~0.00293 px)
 *       bits 20..29 (10b) integer mass [0..1023] (merge cap SPH_MAX_MASS = 255u)
 *   w1: bits  0..26 (27b) shared-exponent vec2 velocity (5b exp [-16,15] + 2x11b mantissa)
 *       bits 27..31 ( 5b) pure species ID [0..31] (covers N = 2..24; 0u in single mode)
 *
 * Symmetry-breaker fixes vs prototype:
 *   1. Equal SPECIES_MASS = 1.0 across all species (resolves totalMassU vs trueMass).
 *   2. Default gravity = 0.0 (optional G-invariant radial orbifold force -grad(Phi)).
 *   3. Pure single-species ID per particle eliminates 0 -> 1 -> 2 splitMasses bias.
 */

export const SPH_common =
/*glsl*/`
#ifndef SYMSPH_COMMON_GLSL
#define SYMSPH_COMMON_GLSL

#define SPH_PI     3.14159265359
#define SPH_TWO_PI 6.28318530718

#define SPH_ADVECTION_RAD 2
#define SPH_DENSITY_RAD   3
#define SPH_FORCE_RAD     3
#define SPH_RENDER_RAD    2
#define SPH_MAX_RADIUS2   12

#define SPH_POS_MIN  -1.0
#define SPH_POS_MAX   2.0
#define SPH_POS_SPAN  3.0
#define SPH_MAX_MASS  255u

#define SPH_SPECIES_MASS 1.0

#define sphRange(i, a, b) for (int i = (a); i <= (b); i++)

struct Particle {
    uint species;   // 0..31 (0..23 active; pure single-species ID)
    uint mass;      // 0..1023 (equal SPECIES_MASS = 1.0)
    vec2 pos;       // world-texel coordinates (relative to grid origin)
    vec2 vel;       // texels / unit-time
    vec2 force;
    float density;
};

Particle sphEmptyParticle() {
    Particle p;
    p.species = 0u;
    p.mass    = 0u;
    p.pos     = vec2(0.0);
    p.vel     = vec2(0.0);
    p.force   = vec2(0.0);
    p.density = 0.0;
    return p;
}

bool sphHasMass(Particle p) {
    return p.mass > 0u;
}

// ── Math & SPH Kernels ───────────────────────────────────────────────────────

float sphGaussian(float r, float d) {
    float s2 = max(d * d, 1e-6);
    return exp(-0.5 * r * r / s2) / (2.0 * SPH_PI * s2);
}

vec2 sphGaussianGrad(vec2 dx, float d) {
    float s2 = max(d * d, 1e-6);
    float g = sphGaussian(length(dx), d);
    return -dx * (g / s2);
}

float sphPressure(float rho, float restDensity, float pressureK, float maxAdhesion) {
    float diff = rho - restDensity;
    return max(pressureK * diff, -maxAdhesion);
}

vec2 sphDir(float phi) {
    float a = SPH_TWO_PI * phi;
    return vec2(cos(a), sin(a));
}

// ── RNG Utilities (PCG3D) ────────────────────────────────────────────────────

uvec3 sphPcg3d(uvec3 v) {
    v = v * 1664525u + 1013904223u;
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    v ^= (v >> 16u);
    v.x += v.y * v.z;
    v.y += v.z * v.x;
    v.z += v.x * v.y;
    return v;
}

float sphHash01(ivec2 cell, uint seed) {
    uvec3 v = uvec3(uint(cell.x + 16384), uint(cell.y + 16384), seed);
    return float(sphPcg3d(v).x) * (1.0 / 4294967295.0);
}

float sphHashPos01(vec2 p, uint seed) {
    uvec3 v = uvec3(uint(max(0.0, p.x * 4096.0)), uint(max(0.0, p.y * 4096.0)), seed);
    return float(sphPcg3d(v).x) * (1.0 / 4294967295.0);
}

uint sphSampleMass(ivec2 cell, float mean, uint frameSeed) {
    if (mean <= 0.0) return 0u;
    float m0 = floor(mean);
    float frac = mean - m0;
    float r = sphHash01(cell, frameSeed);
    uint m = uint(m0) + ((r < frac) ? 1u : 0u);
    return min(m, SPH_MAX_MASS);
}

// ── Shared-Exponent vec2 Velocity Packing (27 bits, exact 0u) ────────────────

uint sphPackVec2(vec2 v) {
    float m = max(abs(v.x), abs(v.y));
    if (!(m > 1e-12)) return 0u;
    int e = clamp(int(ceil(log2(m))), -16, 15);
    float s = exp2(-float(e));
    vec2 sv = clamp(v * s, vec2(-1.0), vec2(1.0));
    uvec2 q = uvec2(round(sv * 1023.0) + 1023.0);
    uint ue = uint(e + 16);
    return ue | (q.x << 5u) | (q.y << 16u);
}

vec2 sphUnpackVec2(uint w) {
    if (w == 0u) return vec2(0.0);
    uint ue =  w         & 0x1Fu;
    uint qx = (w >>  5u) & 0x7FFu;
    uint qy = (w >> 16u) & 0x7FFu;
    int e = int(ue) - 16;
    float s = exp2(float(e));
    vec2 sv = (vec2(qx, qy) - 1023.0) / 1023.0;
    return sv * s;
}

// ── Symmetric 64-bit Single-Particle Pack / Unpack ───────────────────────────

uvec2 sphPackOne(Particle p, vec2 cellOrigin) {
    if (p.mass == 0u) return uvec2(0u);
    vec2 rel = clamp((p.pos - cellOrigin - vec2(SPH_POS_MIN)) / SPH_POS_SPAN, vec2(0.0), vec2(1.0));
    uint qx = uint(round(rel.x * 1023.0)) & 0x3FFu;
    uint qy = uint(round(rel.y * 1023.0)) & 0x3FFu;
    uint m  = min(p.mass, 1023u);
    uint sp = p.species & 0x1Fu;
    uint v  = sphPackVec2(p.vel) & 0x07FFFFFFu;
    return uvec2(
        qx | (qy << 10u) | (m << 20u),
        v  | (sp << 27u)
    );
}

Particle sphUnpackOne(uvec2 w, vec2 cellOrigin) {
    Particle p = sphEmptyParticle();
    uint m = (w.x >> 20u) & 0x3FFu;
    if (m == 0u) return p;
    uint qx =  w.x         & 0x3FFu;
    uint qy = (w.x >> 10u) & 0x3FFu;
    p.pos = cellOrigin + vec2(SPH_POS_MIN) + (vec2(qx, qy) / 1023.0) * SPH_POS_SPAN;
    p.mass = m;
    p.vel = sphUnpackVec2(w.y & 0x07FFFFFFu);
    p.species = (w.y >> 27u) & 0x1Fu;
    return p;
}

uvec4 sphPackParticles(Particle p0, Particle p1, vec2 cellOrigin) {
    uvec2 a = sphPackOne(p0, cellOrigin);
    uvec2 b = sphPackOne(p1, cellOrigin);
    return uvec4(a.x, a.y, b.x, b.y);
}

void sphUnpackParticles(uvec4 packed, vec2 cellOrigin, out Particle p0, out Particle p1) {
    p0 = sphUnpackOne(packed.xy, cellOrigin);
    p1 = sphUnpackOne(packed.zw, cellOrigin);
}

// ── Pure-Species Clustering (2-Slot Policy w/ Unbiased 3-Species Tie-Break) ──

void sphBlendSameSpecies(inout Particle dst, Particle src) {
    float m0 = float(dst.mass);
    float m1 = float(src.mass);
    float mt = m0 + m1;
    if (mt > 0.0) {
        dst.pos = (dst.pos * m0 + src.pos * m1) / mt;
        dst.vel = (dst.vel * m0 + src.vel * m1) / mt;
    }
    dst.mass = min(dst.mass + src.mass, SPH_MAX_MASS);
}

// 5-rule pure-species clustering policy:
//   1. Empty slot -> place inP directly.
//   2. Same species as p0 (and != p1) -> merge into p0.
//   3. Same species as p1 (and != p0) -> merge into p1.
//   4. Both slots share species A and inP is species C -> merge p1 into p0 (zero mass loss), place inP in p1.
//   5. Three distinct species (A, B, C) in one texel -> keep two heaviest; break exact mass ties
//      via species-blind spatial PCG3D hash so no species ID wins systematically.
void sphClusterize(inout Particle p0, inout Particle p1, Particle inP, vec2 cellOrigin, uint frameSeed) {
    if (!sphHasMass(inP)) return;
    if (any(notEqual(cellOrigin, floor(inP.pos)))) return;

    if (!sphHasMass(p0)) { p0 = inP; return; }
    if (!sphHasMass(p1)) { p1 = inP; return; }

    bool same0 = (inP.species == p0.species);
    bool same1 = (inP.species == p1.species);
    bool same01 = (p0.species == p1.species);

    if (same0 && same1) {
        float d0 = dot(p0.pos - inP.pos, p0.pos - inP.pos);
        float d1 = dot(p1.pos - inP.pos, p1.pos - inP.pos);
        if (d0 <= d1) sphBlendSameSpecies(p0, inP);
        else          sphBlendSameSpecies(p1, inP);
        return;
    }
    if (same0) { sphBlendSameSpecies(p0, inP); return; }
    if (same1) { sphBlendSameSpecies(p1, inP); return; }

    if (same01) {
        sphBlendSameSpecies(p0, p1);
        p1 = inP;
        return;
    }

    // True 3-species collision in one 2-slot cell: keep the two heaviest with species-blind hash tie-break.
    ivec2 ic = ivec2(cellOrigin);
    uint h0 = sphPcg3d(uvec3(uint(ic.x + 16384), uint(ic.y + 16384), frameSeed ^ 0x13579Bu)).x;
    uint h1 = sphPcg3d(uvec3(uint(ic.x + 16384), uint(ic.y + 16384), frameSeed ^ 0x2468ACu)).x;
    uint h2 = sphPcg3d(uvec3(uint(ic.x + 16384), uint(ic.y + 16384), frameSeed ^ 0x5A5A5Au)).x;

    // Score strictly prioritizes mass; hash breaks exact ties with zero species-ID bias.
    bool drop0 = (p0.mass < p1.mass || (p0.mass == p1.mass && h0 < h1))
              && (p0.mass < inP.mass || (p0.mass == inP.mass && h0 < h2));
    bool drop1 = !drop0 && (p1.mass < inP.mass || (p1.mass == inP.mass && h1 < h2));

    if (drop0)      p0 = inP;
    else if (drop1) p1 = inP;
}

// Unbiased pure-species scalar split (eliminates prototype 0 -> 1 -> 2 splitMasses bias).
void sphSplitParticle(inout Particle p1, inout Particle p2, uint frameSeed) {
    if (p1.mass <= 1u) {
        p2 = sphEmptyParticle();
        return;
    }
    uint left  = p1.mass / 2u;
    uint right = p1.mass - left;
    float h = sphHashPos01(p1.pos, frameSeed ^ p1.mass);
    vec2 dir = sphDir(h);
    vec2 basePos = p1.pos;
    vec2 baseVel = p1.vel;
    uint sp = p1.species;

    p1.mass = left;
    p1.pos  = basePos - dir * 5e-3;
    p1.vel  = baseVel;
    p1.species = sp;

    p2.mass = right;
    p2.pos  = basePos + dir * 5e-3;
    p2.vel  = baseVel;
    p2.species = sp;
}

// ── Outer Texture Safety Box Boundary (used only when orbifold sym is OFF) ───

float sphSdBox(vec2 p, vec2 b) {
    vec2 d = abs(p) - b;
    return length(max(d, vec2(0.0))) + min(max(d.x, d.y), 0.0);
}

float sphBorder(vec2 p, vec2 res) {
    return -sphSdBox(p + 0.001 - res * 0.5, res * 0.475);
}

vec3 sphBoundaryNormal(vec2 p, vec2 res) {
    float h = 1.0;
    vec3 dx = vec3(-h, 0.0, h);
    vec4 idx = vec4(-1.0 / h, 0.0, 1.0 / h, 0.25);
    vec3 r = idx.zyw * sphBorder(p + dx.zy, res)
           + idx.xyw * sphBorder(p + dx.xy, res)
           + idx.yzw * sphBorder(p + dx.yz, res)
           + idx.yxw * sphBorder(p + dx.yx, res);
    float len = max(length(r.xy), 1e-5);
    return vec3(r.xy / len, r.z + 1e-4);
}

#endif
`;
