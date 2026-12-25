/**
 * sh_init_layers.glsl.mjs
 *
 * Initial field generator for multi-component S_N Swift-Hohenberg,
 * Lifshitz-Petrich quasicrystals, and conserved Phase-Field Crystal.
 *
 * Modes (uInitMode):
 *   0 = noise    : multi-scale random noise per color class (labyrinths / PFC grains)
 *   1 = stripes  : parallel stripes seeded at wavenumber uK0
 *   2 = hex seed : hexagonal triad seed localized per color territory
 *   3 = domains  : Voronoi/simplex color territories with internal texture
 *   4 = pinwheel : angular radial wave sectors
 *   5 = clear    : zero field ready to paint
 *
 * Requires prior fragment: simplexNoise.
 */

export const SH_initLayers =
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
uniform float uK0;
uniform int   uSeed;

#define SYMSH_INIT_NOISE    0
#define SYMSH_INIT_STRIPES  1
#define SYMSH_INIT_HEX      2
#define SYMSH_INIT_DOMAINS  3
#define SYMSH_INIT_PINWHEEL 4
#define SYMSH_INIT_CLEAR    5

float shHash21(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

vec2 shSeedPosForClass(int k, int n) {
    float fk = float(k);
    float fn = float(max(1, n));
    float r = max(0.15, uDomainRadius) * (0.20 + 0.54 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

float shEvalLayerInit(vec2 pnt, int k) {
    if (k >= uLayerCount || uInitMode == SYMSH_INIT_CLEAR) return 0.0;

    float domR = max(0.15, uDomainRadius);
    vec2 rel = pnt - uDomainCenter;
    float rNorm = length(rel) / domR;
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 32.0);
    float nCount = float(max(1, uLayerCount));
    float kPx = max(0.25, uK0) * 64.0;
    float amp = clamp(0.32 + 0.40 * clamp(uNoiseFactor, -0.5, 1.0), 0.08, 0.90);
    vec2 off = vec2(float(k) * 7.31 + float(uSeed) * 1.91, float(k) * 11.73 - float(uSeed) * 1.13);

    if (uInitMode == SYMSH_INIT_NOISE) {
        float n1 = snoise(pnt * freq + off);
        float n2 = snoise(pnt * (freq * 2.3) - off * 0.65);
        float h = shHash21(floor(vUv * 512.0) + off) * 2.0 - 1.0;
        return amp * (0.45 * n1 + 0.25 * n2 + 0.30 * h);
    }

    if (uInitMode == SYMSH_INIT_STRIPES) {
        float warp = 0.20 * uNoiseFactor * snoise(pnt * (freq * 0.55) + vec2(float(uSeed) * 1.3, -float(uSeed) * 0.9));
        float angRot = float(uSeed) * 0.47;
        vec2 dir = vec2(cos(angRot), sin(angRot));
        float bandPos = (dot(rel, dir) / domR + warp) * (0.75 * nCount);
        float idx = fract(bandPos / nCount) * nCount;
        float dCirc = abs(idx - (float(k) + 0.5));
        dCirc = min(dCirc, nCount - dCirc);
        float env = 1.0 - smoothstep(0.36, 0.78, dCirc);
        float wave = cos((dot(rel, dir) + warp * 0.14) * kPx);
        return amp * env * (0.25 + 0.75 * wave);
    }

    if (uInitMode == SYMSH_INIT_HEX) {
        vec2 cPos = shSeedPosForClass(k, uLayerCount);
        vec2 loc = pnt - cPos;
        float env = exp(-dot(loc, loc) / (domR * domR * (0.75 / max(1.5, nCount))));
        vec2 p = loc * kPx;
        float h3 = (cos(p.x)
                  + cos(-0.5 * p.x + 0.8660254 * p.y)
                  + cos(-0.5 * p.x - 0.8660254 * p.y)) / 3.0;
        float n = 0.22 * snoise(pnt * freq + off);
        return amp * (env * (0.25 + 0.75 * h3) + 0.12 * n);
    }

    if (uInitMode == SYMSH_INIT_DOMAINS) {
        float patchR = max(0.05, domR * 0.52);
        float myScore = -1e9;
        float bestOther = -1e9;
        for (int j = 0; j < 24; j++) {
            if (j >= uLayerCount) break;
            vec2 cPos = shSeedPosForClass(j, uLayerCount);
            float d = length(pnt - cPos) / patchR;
            vec2 joff = vec2(float(j) * 5.71 + float(uSeed) * 1.37, float(j) * 9.19 - float(uSeed) * 0.89);
            float n = snoise(pnt * (freq * 0.72) + joff);
            float score = 1.0 - d + 0.50 * uNoiseFactor * n;
            if (j == k) myScore = score;
            else if (score > bestOther) bestOther = score;
        }
        float mask = smoothstep(-0.18, 0.14, myScore - bestOther);
        float grain = 0.55 * snoise(pnt * (freq * 2.1) + off)
                    + 0.45 * (shHash21(floor(vUv * 512.0) + off) * 2.0 - 1.0);
        return amp * mask * (0.35 + 0.65 * grain);
    }

    // SYMSH_INIT_PINWHEEL
    float twist = 1.6 * rNorm + 0.42 * uNoiseFactor * snoise(pnt * (freq * 0.65) + vec2(float(uSeed) * 1.7, -float(uSeed) * 1.3));
    float ang = atan(rel.y, rel.x) + twist + float(uSeed) * 0.61;
    float sector = fract(ang / 6.28318530718) * nCount;
    float dCirc = abs(sector - (float(k) + 0.5));
    dCirc = min(dCirc, nCount - dCirc);
    float env = 1.0 - smoothstep(0.32, 0.74, dCirc);
    float wave = cos(rNorm * domR * kPx + float(k) * 0.8);
    return amp * env * (0.20 + 0.80 * wave);
}

void main() {
    if (uInitMode == SYMSH_INIT_CLEAR) {
        outValue = vec4(0.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        shEvalLayerInit(pnt, k0 + 0),
        shEvalLayerInit(pnt, k0 + 1),
        shEvalLayerInit(pnt, k0 + 2),
        shEvalLayerInit(pnt, k0 + 3)
    );
}
`;
