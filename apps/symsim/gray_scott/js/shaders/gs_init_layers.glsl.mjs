/**
 * gs_init_layers.glsl.mjs
 *
 * Symmetry-breaking multi-class initializer for Shared-Substrate Color-Symmetric
 * Gray-Scott (1 U + N V_k packed 4 real activators per RGBA slice).
 *
 * Modes (uInitMode):
 *   0 = color patches   : organic Voronoi/simplex winner-take-all patches inside F
 *   1 = color seeds     : N circular seed disks on a golden-angle spiral inside F
 *   2 = per-class noise : independent winner-take-all simplex blotches per class
 *   3 = clear 10        : blank substrate (U = 1, V_k = 0) ready to paint
 *
 * Shared helper `gsEvalInitSample()` ensures U and V_k are initialized consistently
 * (every seeded activator peak starts with depleted substrate U ~ 0.5).
 *
 * Requires prior fragment: simplexNoise.
 */

export const GS_initCommon =
/*glsl*/`
#ifndef SYMGS_INIT_COMMON_GLSL
#define SYMGS_INIT_COMMON_GLSL

#define SYMGS_INIT_PATCHES  0
#define SYMGS_INIT_SEEDS    1
#define SYMGS_INIT_NOISE    2
#define SYMGS_INIT_CLEAR10  3

uniform int   uInitMode;
uniform int   uLayerCount;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform int   uSeed;

vec2 gsSeedPosForClass(int k, int n) {
    float fk = float(k);
    float fn = float(max(1, n));
    float r = uDomainRadius * (0.24 + 0.52 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

// Returns winning class index in [0, uLayerCount-1], or -1 if unseeded background (U=1, V=0).
int gsEvalInitWinner(vec2 pnt, out float strength) {
    strength = 0.0;
    if (uInitMode == SYMGS_INIT_CLEAR10) return -1;

    float domR = max(0.15, uDomainRadius);
    float distDom = length(pnt - uDomainCenter) / domR;

    if (uInitMode == SYMGS_INIT_SEEDS) {
        float seedR = max(0.035, domR * min(0.24, 0.52 / sqrt(float(max(2, uLayerCount)))));
        float best = 0.0;
        int winner = -1;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            vec2 cPos = gsSeedPosForClass(j, uLayerCount);
            float d = length(pnt - cPos);
            float w = 1.0 - smoothstep(seedR * 0.55, seedR, d);
            if (w > best) {
                best = w;
                winner = j;
            }
        }
        if (best > 0.05) {
            strength = clamp(0.28 * best * (0.85 + 0.3 * clamp(uNoiseFactor, 0.0, 1.0)), 0.0, 0.45);
            return winner;
        }
        return -1;
    }

    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 28.0);

    if (uInitMode == SYMGS_INIT_NOISE) {
        if (distDom > 1.25) return -1;
        float best = 0.0;
        int winner = -1;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            vec2 off = vec2(float(j) * 7.31 + float(uSeed) * 1.91, float(j) * 11.73 - float(uSeed) * 1.13);
            float n = snoise(pnt * freq + off);
            if (n > best) {
                best = n;
                winner = j;
            }
        }
        float thresh = 0.48 - 0.18 * clamp(uNoiseFactor, -0.5, 1.0);
        if (winner >= 0 && best > thresh) {
            strength = clamp(0.28 * smoothstep(thresh, thresh + 0.18, best), 0.0, 0.42);
            return winner;
        }
        return -1;
    }

    // Default: SYMGS_INIT_PATCHES (organic Voronoi/simplex color territories inside F)
    float patchR = max(0.05, domR * 0.46);
    float bestScore = -1e9;
    int winner = -1;
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        vec2 cPos = gsSeedPosForClass(j, uLayerCount);
        float d = length(pnt - cPos) / patchR;
        vec2 off = vec2(float(j) * 5.71 + float(uSeed) * 1.37, float(j) * 9.19 - float(uSeed) * 0.89);
        float n = snoise(pnt * (freq * 0.7) + off);
        float score = 1.0 - d + 0.55 * n;
        if (score > bestScore) {
            bestScore = score;
            winner = j;
        }
    }
    // Create lively organic holes/stripes so spots & mazes nucleate immediately
    float spotNoise = snoise(pnt * (freq * 1.15) + vec2(float(uSeed) * 3.17, -float(uSeed) * 2.41));
    if (winner >= 0 && bestScore > 0.12 && spotNoise > -0.18) {
        float w = smoothstep(0.12, 0.35, bestScore) * smoothstep(-0.18, 0.12, spotNoise);
        strength = clamp(0.30 * w, 0.0, 0.45);
        return winner;
    }
    return -1;
}

#endif
`;

export const GS_initULayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float strength = 0.0;
    int winner = gsEvalInitWinner(pnt, strength);
    float u = (winner >= 0 && strength > 0.02) ? mix(1.0, 0.5, clamp(strength / 0.25, 0.0, 1.0)) : 1.0;
    float s = (winner >= 0) ? strength : 0.0;
    outValue = vec4(u, s, 0.0, 1.0);
}
`;

export const GS_initVLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int uSliceIndex;

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float strength = 0.0;
    int winner = gsEvalInitWinner(pnt, strength);
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        (winner == k0 + 0) ? strength : 0.0,
        (winner == k0 + 1) ? strength : 0.0,
        (winner == k0 + 2) ? strength : 0.0,
        (winner == k0 + 3) ? strength : 0.0
    );
}
`;
