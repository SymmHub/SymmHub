/**
 * lv_init_layers.glsl.mjs
 *
 * Symmetry-breaking multi-species initializer for Cyclic Competition /
 * Generalized Lotka-Volterra (N species u_k in [0, 1], packed 4 per slice).
 *
 * Modes (uInitMode):
 *   0 = color patches   : organic Voronoi/simplex territories inside F
 *   1 = rps pinwheel    : N swirling angular sectors around domain center
 *   2 = color seeds     : N pure circular seed disks on a golden-angle spiral
 *   3 = per-class noise : dense random multi-species soup (spiral chaos)
 *   4 = clear           : empty zero field ready to paint
 *
 * Requires prior fragment: simplexNoise.
 */

export const LV_initLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uCyclePos[24];
uniform int   uInitMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform int   uSeed;

#define SYMLV_INIT_PATCHES  0
#define SYMLV_INIT_PINWHEEL 1
#define SYMLV_INIT_SEEDS    2
#define SYMLV_INIT_NOISE    3
#define SYMLV_INIT_CLEAR    4

vec2 lvSeedPosForClass(int k, int n) {
    float fk = float(k);
    float fn = float(max(1, n));
    float r = max(0.15, uDomainRadius) * (0.24 + 0.52 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

float lvEvalClassDensity(vec2 pnt, int k) {
    if (k >= uLayerCount || uInitMode == SYMLV_INIT_CLEAR) return 0.0;

    float domR = max(0.15, uDomainRadius);
    vec2 rel = pnt - uDomainCenter;
    float distDom = length(rel) / domR;
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 32.0);
    float amp = clamp(0.85 + 0.15 * clamp(uNoiseFactor, -0.5, 1.0), 0.25, 1.0);

    if (uInitMode == SYMLV_INIT_SEEDS) {
        float seedR = max(0.04, domR * min(0.28, 0.58 / sqrt(float(max(2, uLayerCount)))));
        vec2 cPos = lvSeedPosForClass(k, uLayerCount);
        float d = length(pnt - cPos);
        float w = 1.0 - smoothstep(seedR * 0.55, seedR, d);
        return clamp(amp * w, 0.0, 1.0);
    }

    if (uInitMode == SYMLV_INIT_PINWHEEL) {
        float rNorm = distDom;
        float twist = 2.1 * rNorm + 0.55 * uNoiseFactor * snoise(pnt * (freq * 0.65) + vec2(float(uSeed) * 1.7, -float(uSeed) * 1.3));
        float ang = atan(rel.y, rel.x) + twist + float(uSeed) * 0.61;
        float sector = fract(ang / 6.28318530718) * float(uLayerCount);
        float dCirc = abs(sector - (float(uCyclePos[k]) + 0.5));
        dCirc = min(dCirc, float(uLayerCount) - dCirc);
        // Smooth sector edges with slight overlap so spirals ignite immediately
        float w = 1.0 - smoothstep(0.32, 0.68, dCirc);
        float coreFade = smoothstep(0.0, 0.06, rNorm);
        return clamp(amp * w * mix(0.35, 1.0, coreFade), 0.0, 1.0);
    }

    if (uInitMode == SYMLV_INIT_NOISE) {
        vec2 off = vec2(float(k) * 7.31 + float(uSeed) * 1.91, float(k) * 11.73 - float(uSeed) * 1.13);
        float n = snoise(pnt * (freq * 1.35) + off);
        // Winner-boosted noise field: gives dense spiral cores / mosaic grains
        float best = n;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            if (j == k) continue;
            vec2 offJ = vec2(float(j) * 7.31 + float(uSeed) * 1.91, float(j) * 11.73 - float(uSeed) * 1.13);
            float nj = snoise(pnt * (freq * 1.35) + offJ);
            if (nj > best) best = nj;
        }
        float margin = n - best;
        float w = smoothstep(-0.22, 0.05, margin) * smoothstep(-0.35, 0.35, n);
        return clamp(amp * w, 0.0, 1.0);
    }

    // Default: SYMLV_INIT_PATCHES (organic Voronoi/simplex territories)
    float patchR = max(0.05, domR * 0.48);
    float myScore = -1e9;
    float bestOther = -1e9;
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        vec2 cPos = lvSeedPosForClass(j, uLayerCount);
        float d = length(pnt - cPos) / patchR;
        vec2 off = vec2(float(j) * 5.71 + float(uSeed) * 1.37, float(j) * 9.19 - float(uSeed) * 0.89);
        float n = snoise(pnt * (freq * 0.72) + off);
        float score = 1.0 - d + 0.62 * n;
        if (j == k) myScore = score;
        else if (score > bestOther) bestOther = score;
    }
    float margin = myScore - bestOther;
    float w = smoothstep(-0.18, 0.14, margin);
    return clamp(amp * w, 0.0, 1.0);
}

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        lvEvalClassDensity(pnt, k0 + 0),
        lvEvalClassDensity(pnt, k0 + 1),
        lvEvalClassDensity(pnt, k0 + 2),
        lvEvalClassDensity(pnt, k0 + 3)
    );
}
`;
