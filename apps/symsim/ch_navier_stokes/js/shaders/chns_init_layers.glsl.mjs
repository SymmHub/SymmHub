/**
 * chns_init_layers.glsl.mjs
 *
 * Mass-conserving multi-phase initializer and initial velocity generator for
 * Cahn-Hilliard–Navier-Stokes (sum_k c_k = 1.0 at every pixel for modes 0..5).
 *
 * Phase modes (uInitMode):
 *   0 = filaments      : undulating parallel liquid jets (Rayleigh-Plateau pinch-off)
 *   1 = droplets       : pure phase droplets poised for coalescence / NRCH self-stirring
 *   2 = spinodal noise : uniform 1/N + multi-scale perturbation (spinodal emulsions)
 *   3 = voronoi cells  : organic territories (triple-junction foam)
 *   4 = color bands    : cycling warped stripes (shear & traveling waves)
 *   5 = pinwheel       : swirling angular sectors (NRCH active vortices)
 *   6 = clear          : empty zero field ready to paint
 *
 * Velocity modes (uVelMode):
 *   0 = none
 *   1 = shear
 *   2 = vortex pairs
 *   3 = curl noise
 *   4 = radial
 *
 * Requires prior fragment: simplexNoise.
 */

export const CHNS_initLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uInitMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform int   uSeed;

#define CHNS_INIT_FILAMENTS 0
#define CHNS_INIT_DROPLETS  1
#define CHNS_INIT_SPINODAL  2
#define CHNS_INIT_VORONOI   3
#define CHNS_INIT_BANDS     4
#define CHNS_INIT_PINWHEEL  5
#define CHNS_INIT_CLEAR     6

float chnsHash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec2 chnsSeedPosForClass(int k, int n) {
    float fk = float(k);
    float fn = float(max(1, n));
    float r = max(0.15, uDomainRadius) * (0.20 + 0.50 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

float chnsEvalRawWeight(vec2 pnt, int k) {
    if (k >= uLayerCount || uInitMode == CHNS_INIT_CLEAR) return 0.0;

    float domR = max(0.15, uDomainRadius);
    vec2 rel = pnt - uDomainCenter;
    float rNorm = length(rel) / domR;
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 32.0);
    float nCount = float(max(1, uLayerCount));

    if (uInitMode == CHNS_INIT_FILAMENTS) {
        // Thin undulating ribbons of each phase except background phase 0
        if (k == 0) {
            return 0.42;
        }
        float rot = float(uSeed) * 0.37 + float(k - 1) * (3.14159265 / max(1.0, nCount - 1.0));
        vec2 dir = vec2(cos(rot), sin(rot));
        vec2 nrm = vec2(-dir.y, dir.x);
        float along = dot(rel, dir);
        float perp  = dot(rel, nrm);
        float wave = 0.09 * domR * sin(along * (6.2831853 / max(domR * 0.65, 0.14)) + float(k) * 1.3);
        float nWarp = 0.05 * domR * uNoiseFactor * snoise(pnt * (freq * 0.7) + vec2(float(k) * 3.1, float(uSeed) * 1.7));
        float spacing = (nCount <= 2.0) ? 0.0 : (float(k - 1) - 0.5 * (nCount - 2.0)) * (domR * 0.42 / max(1.0, nCount - 2.0));
        float dLine = abs(perp - spacing - wave - nWarp);
        float halfW = domR * clamp(0.15 / sqrt(max(1.0, nCount - 1.0)), 0.055, 0.14);
        float fil = 1.0 - smoothstep(halfW * 0.55, halfW * 1.15, dLine);
        float bulb = 1.0 - smoothstep(halfW * 0.9, halfW * 1.8, length(vec2(mod(along + 0.5 * domR, domR * 0.72) - 0.36 * domR, perp - spacing)));
        return 0.02 + 1.35 * max(fil, 0.65 * bulb);
    }

    if (uInitMode == CHNS_INIT_DROPLETS) {
        // Pure immiscible droplets of phases 1..N-1 suspended in continuous phase 0
        // (avoids muddy 1/N mixed background and shows immediate crisp coalescence).
        if (k == 0) {
            return 0.55;
        }
        float dropCount = max(1.0, nCount - 1.0);
        float seedR = max(0.055, domR * min(0.28, 0.56 / sqrt(dropCount + 0.5)));
        vec2 cPos = chnsSeedPosForClass(k - 1, int(dropCount));
        float d1 = length(pnt - cPos);
        vec2 cPos2 = uDomainCenter + (cPos - uDomainCenter) * 0.45 + seedR * vec2(0.85, -0.5);
        float d2 = length(pnt - cPos2);
        float drop = max(1.0 - smoothstep(seedR * 0.58, seedR * 1.05, d1),
                         0.98 * (1.0 - smoothstep(seedR * 0.48, seedR * 0.88, d2)));
        return 0.01 + 1.85 * drop;
    }

    if (uInitMode == CHNS_INIT_SPINODAL) {
        vec2 off = vec2(float(k) * 7.31 + float(uSeed) * 1.91, float(k) * 11.73 - float(uSeed) * 1.13);
        float n1 = snoise(pnt * freq + off);
        float n2 = snoise(pnt * (freq * 2.2) - off * 0.65);
        float h = chnsHash21(floor(vUv * 512.0) + off) * 2.0 - 1.0;
        float amp = clamp(0.45 + 0.45 * clamp(uNoiseFactor, -0.5, 1.0), 0.12, 0.92);
        return max(0.01, (1.0 / nCount) * (1.0 + amp * (0.55 * n1 + 0.25 * n2 + 0.20 * h)));
    }

    if (uInitMode == CHNS_INIT_VORONOI) {
        float patchR = max(0.05, domR * 0.52);
        float myScore = -1e9;
        float bestOther = -1e9;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            vec2 cPos = chnsSeedPosForClass(j, uLayerCount);
            float d = length(pnt - cPos) / patchR;
            vec2 off = vec2(float(j) * 5.71 + float(uSeed) * 1.37, float(j) * 9.19 - float(uSeed) * 0.89);
            float n = snoise(pnt * (freq * 0.72) + off);
            float score = 1.0 - d + 0.55 * uNoiseFactor * n;
            if (j == k) myScore = score;
            else if (score > bestOther) bestOther = score;
        }
        return smoothstep(-0.18, 0.14, myScore - bestOther) + 0.002;
    }

    if (uInitMode == CHNS_INIT_BANDS) {
        float warp = 0.22 * uNoiseFactor * snoise(pnt * (freq * 0.55) + vec2(float(uSeed) * 1.3, -float(uSeed) * 0.9));
        float angRot = float(uSeed) * 0.47;
        vec2 dir = vec2(cos(angRot), sin(angRot));
        float phase = (dot(rel, dir) / domR + warp) * (0.75 * nCount);
        float idx = fract(phase / nCount) * nCount;
        float dCirc = abs(idx - (float(k) + 0.5));
        dCirc = min(dCirc, nCount - dCirc);
        return (1.0 - smoothstep(0.32, 0.72, dCirc)) + 0.004;
    }

    // CHNS_INIT_PINWHEEL
    float twist = 1.8 * rNorm + 0.48 * uNoiseFactor * snoise(pnt * (freq * 0.65) + vec2(float(uSeed) * 1.7, -float(uSeed) * 1.3));
    float ang = atan(rel.y, rel.x) + twist + float(uSeed) * 0.61;
    float sector = fract(ang / 6.28318530718) * nCount;
    float dCirc = abs(sector - (float(k) + 0.5));
    dCirc = min(dCirc, nCount - dCirc);
    return (1.0 - smoothstep(0.30, 0.72, dCirc)) + 0.005;
}

void main() {
    if (uInitMode == CHNS_INIT_CLEAR) {
        outValue = vec4(0.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float totalW = 0.0;
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        totalW += chnsEvalRawWeight(pnt, j);
    }
    float invSum = 1.0 / max(totalW, 1e-5);
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        (k0 + 0 < uLayerCount) ? chnsEvalRawWeight(pnt, k0 + 0) * invSum : 0.0,
        (k0 + 1 < uLayerCount) ? chnsEvalRawWeight(pnt, k0 + 1) * invSum : 0.0,
        (k0 + 2 < uLayerCount) ? chnsEvalRawWeight(pnt, k0 + 2) * invSum : 0.0,
        (k0 + 3 < uLayerCount) ? chnsEvalRawWeight(pnt, k0 + 3) * invSum : 0.0
    );
}
`;

export const CHNS_initVelocity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform int   uVelMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uVelStrength;
uniform float uNoiseScale;
uniform int   uSeed;

void main() {
    if (uVelMode == 0 || abs(uVelStrength) <= 1e-6) {
        outColor = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 rel = pnt - uDomainCenter;
    float domR = max(0.15, uDomainRadius);
    vec2 vel = vec2(0.0);

    if (uVelMode == 1) {
        // Double-sine shear flow inside F
        float k = 3.14159265 / domR;
        vel = uVelStrength * vec2(sin(k * rel.y), 0.28 * sin(k * rel.x + float(uSeed) * 0.5));
    } else if (uVelMode == 2) {
        // Counter-rotating cellular vortex pairs
        float k = 3.14159265 / max(domR * 0.75, 0.15);
        vel = uVelStrength * vec2(
            -sin(k * rel.x) * cos(k * rel.y),
             cos(k * rel.x) * sin(k * rel.y)
        );
    } else if (uVelMode == 3) {
        // Divergence-free simplex curl velocity
        float sc = max(0.5, uNoiseScale);
        vec2 p = pnt * sc + vec2(float(uSeed) * 2.31, -float(uSeed) * 1.73);
        float eps = 0.015;
        float nX1 = snoise(p + vec2(eps, 0.0));
        float nX0 = snoise(p - vec2(eps, 0.0));
        float nY1 = snoise(p + vec2(0.0, eps));
        float nY0 = snoise(p - vec2(0.0, eps));
        vel = uVelStrength * 0.25 * vec2(nY1 - nY0, -(nX1 - nX0)) / eps;
    } else {
        // Gentle radial swirl
        float r = length(rel) / domR;
        float env = exp(-r * r * 1.6);
        vec2 tang = vec2(-rel.y, rel.x) / max(length(rel), 1e-3);
        vel = uVelStrength * env * tang;
    }

    outColor = vec4(clamp(vel, vec2(-25.0), vec2(25.0)), 0.0, 1.0);
}
`;
