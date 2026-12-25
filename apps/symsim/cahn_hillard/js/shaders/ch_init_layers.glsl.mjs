/**
 * ch_init_layers.glsl.mjs
 *
 * Mass-conserving multi-phase initializer for Cahn-Hilliard (N concentrations
 * c_0..c_{N-1}, normalized so sum_k c_k = 1.0 at every pixel for modes 0..4).
 *
 * Modes (uInitMode):
 *   0 = spinodal noise : uniform 1/N + multi-scale perturbation (labyrinths / NRCH)
 *   1 = voronoi cells  : organic simplex/Voronoi territories (stained glass / triple junctions)
 *   2 = color bands    : cycling parallel stripes (NRCH traveling bands)
 *   3 = pinwheel       : swirling angular sectors (NRCH chasing pinwheels)
 *   4 = droplets       : pure phase disks on balanced background (Ostwald coarsening)
 *   5 = clear          : empty zero field ready to paint
 *
 * Requires prior fragment: simplexNoise.
 */

export const CH_initLayers =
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

#define SYMCH_INIT_SPINODAL 0
#define SYMCH_INIT_VORONOI  1
#define SYMCH_INIT_BANDS    2
#define SYMCH_INIT_PINWHEEL 3
#define SYMCH_INIT_DROPLETS 4
#define SYMCH_INIT_CLEAR    5

float chHash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec2 chSeedPosForClass(int k, int n) {
    float fk = float(k);
    float fn = float(max(1, n));
    float r = max(0.15, uDomainRadius) * (0.22 + 0.54 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

float chEvalRawWeight(vec2 pnt, int k) {
    if (k >= uLayerCount || uInitMode == SYMCH_INIT_CLEAR) return 0.0;

    float domR = max(0.15, uDomainRadius);
    vec2 rel = pnt - uDomainCenter;
    float rNorm = length(rel) / domR;
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 32.0);
    float nCount = float(max(1, uLayerCount));

    if (uInitMode == SYMCH_INIT_SPINODAL) {
        vec2 off = vec2(float(k) * 7.31 + float(uSeed) * 1.91, float(k) * 11.73 - float(uSeed) * 1.13);
        float n1 = snoise(pnt * freq + off);
        float n2 = snoise(pnt * (freq * 2.2) - off * 0.65);
        float h = chHash21(floor(vUv * 512.0) + off) * 2.0 - 1.0;
        float amp = clamp(0.45 + 0.45 * clamp(uNoiseFactor, -0.5, 1.0), 0.12, 0.92);
        return max(0.01, (1.0 / nCount) * (1.0 + amp * (0.55 * n1 + 0.25 * n2 + 0.20 * h)));
    }

    if (uInitMode == SYMCH_INIT_VORONOI) {
        float patchR = max(0.05, domR * 0.52);
        float myScore = -1e9;
        float bestOther = -1e9;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            vec2 cPos = chSeedPosForClass(j, uLayerCount);
            float d = length(pnt - cPos) / patchR;
            vec2 off = vec2(float(j) * 5.71 + float(uSeed) * 1.37, float(j) * 9.19 - float(uSeed) * 0.89);
            float n = snoise(pnt * (freq * 0.72) + off);
            float score = 1.0 - d + 0.55 * uNoiseFactor * n;
            if (j == k) myScore = score;
            else if (score > bestOther) bestOther = score;
        }
        return smoothstep(-0.18, 0.14, myScore - bestOther) + 0.002;
    }

    if (uInitMode == SYMCH_INIT_BANDS) {
        float warp = 0.22 * uNoiseFactor * snoise(pnt * (freq * 0.55) + vec2(float(uSeed) * 1.3, -float(uSeed) * 0.9));
        float angRot = float(uSeed) * 0.47;
        vec2 dir = vec2(cos(angRot), sin(angRot));
        float phase = (dot(rel, dir) / domR + warp) * (0.75 * nCount);
        float idx = fract(phase / nCount) * nCount;
        float dCirc = abs(idx - (float(k) + 0.5));
        dCirc = min(dCirc, nCount - dCirc);
        return (1.0 - smoothstep(0.32, 0.72, dCirc)) + 0.004;
    }

    if (uInitMode == SYMCH_INIT_PINWHEEL) {
        float twist = 1.8 * rNorm + 0.48 * uNoiseFactor * snoise(pnt * (freq * 0.65) + vec2(float(uSeed) * 1.7, -float(uSeed) * 1.3));
        float ang = atan(rel.y, rel.x) + twist + float(uSeed) * 0.61;
        float sector = fract(ang / 6.28318530718) * nCount;
        float dCirc = abs(sector - (float(k) + 0.5));
        dCirc = min(dCirc, nCount - dCirc);
        return (1.0 - smoothstep(0.30, 0.72, dCirc)) + 0.005;
    }

    // SYMCH_INIT_DROPLETS: pure circular droplets on balanced background
    float seedR = max(0.05, domR * min(0.28, 0.58 / sqrt(max(2.0, nCount))));
    vec2 cPos = chSeedPosForClass(k, uLayerCount);
    float d = length(pnt - cPos);
    float drop = 1.0 - smoothstep(seedR * 0.58, seedR, d);
    return drop + 0.08 / nCount;
}

void main() {
    if (uInitMode == SYMCH_INIT_CLEAR) {
        outValue = vec4(0.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float totalW = 0.0;
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        totalW += chEvalRawWeight(pnt, j);
    }
    float invSum = (totalW > 1e-6) ? (1.0 / totalW) : 0.0;
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        (k0 + 0 < uLayerCount) ? chEvalRawWeight(pnt, k0 + 0) * invSum : 0.0,
        (k0 + 1 < uLayerCount) ? chEvalRawWeight(pnt, k0 + 1) * invSum : 0.0,
        (k0 + 2 < uLayerCount) ? chEvalRawWeight(pnt, k0 + 2) * invSum : 0.0,
        (k0 + 3 < uLayerCount) ? chEvalRawWeight(pnt, k0 + 3) * invSum : 0.0
    );
}
`;
