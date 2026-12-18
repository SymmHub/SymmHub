/**
 * gl_init_layers.glsl.mjs
 *
 * Symmetry-breaking multi-class initializer for N packed complex fields
 * (2 complex fields per RGBA slice in uGLLayers).
 *
 * Modes (uInitMode):
 *   0 = color patches   : smooth Voronoi/simplex partition inside F giving each
 *                         color class k a distinct territory with swirling phase
 *   1 = per-class noise : independent hash noise per class k (never gray collapse)
 *   2 = color vortices  : N quantized spiral vortex seeds (alternating charge +-1)
 *                         placed inside F, one per color class
 *   3 = clear           : constant complex value (uClearValue)
 *
 * Requires prior fragments: GL_utils, simplexNoise.
 */
export const GL_initLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uInitMode;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform float uNoiseForce;
uniform float uNoiseOffset;
uniform float uNoiseCell;
uniform vec2  uClearValue;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform int   uSeed;

#define SYMGL_INIT_PATCHES  0
#define SYMGL_INIT_NOISE    1
#define SYMGL_INIT_VORTICES 2
#define SYMGL_INIT_CLEAR    3

vec2 seedPosForClass(int k, int n) {
    // Golden-angle spiral inside the fundamental domain disk
    float fk = float(k);
    float fn = float(max(1, n));
    float r = uDomainRadius * (0.28 + 0.55 * sqrt((fk + 0.5) / fn));
    float ang = fk * 2.3999632297 + float(uSeed) * 0.73;
    return uDomainCenter + r * vec2(cos(ang), sin(ang));
}

vec2 evalPatchClass(vec2 pnt, int k) {
    // Smooth multi-frequency simplex field per class, winner-take-all softmax
    float freq = max(1.0, 2.5 * (4.0 / max(0.5, uNoiseCell)));
    float bestScore = -1e9;
    float myScore = -1e9;
    float sumExp = 0.0;

    // First pass: find max score for numerically stable softmax
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        vec2 cPos = seedPosForClass(j, uLayerCount);
        float d = length(pnt - cPos) / max(0.15, uDomainRadius);
        vec2 off = vec2(float(j) * 7.31 + float(uSeed) * 1.13, float(j) * 11.73 - float(uSeed) * 0.67);
        float nVal = snoise(pnt * freq + off);
        float score = -1.65 * d + 0.75 * nVal;
        bestScore = max(bestScore, score);
        if (j == k) myScore = score;
    }

    float sharpness = 6.0;
    for (int j = 0; j < 24; j++) {
        if (j >= uLayerCount) break;
        vec2 cPos = seedPosForClass(j, uLayerCount);
        float d = length(pnt - cPos) / max(0.15, uDomainRadius);
        vec2 off = vec2(float(j) * 7.31 + float(uSeed) * 1.13, float(j) * 11.73 - float(uSeed) * 0.67);
        float nVal = snoise(pnt * freq + off);
        float score = -1.65 * d + 0.75 * nVal;
        sumExp += exp(clamp(sharpness * (score - bestScore), -30.0, 0.0));
    }

    float weight = exp(clamp(sharpness * (myScore - bestScore), -30.0, 0.0)) / max(sumExp, 1e-6);

    // Gentle swirling spiral phase so waves & vortices nucleate rapidly
    vec2 center = seedPosForClass(k, uLayerCount);
    vec2 dp = pnt - center;
    float q = ((k & 1) == 0) ? 1.0 : -1.0;
    float ang = q * atan(dp.y, dp.x) - 5.0 * length(dp) / max(0.15, uDomainRadius)
              + 1.5 * snoise(pnt * (freq * 1.3) + vec2(float(k) * 13.7, 5.1));
    float amp = clamp(uNoiseForce * 1.4, 0.15, 1.15) * sqrt(weight);
    return amp * vec2(cos(ang), sin(ang));
}

vec2 evalNoiseClass(ivec2 I, int k) {
    int cell = max(1, int(round(uNoiseCell)));
    ivec2 cellI = I / cell;
    vec3 h = hash(ivec3(cellI.x + k * 97 + uSeed * 131, cellI.y + k * 193, k * 53 + uSeed * 17));
    return uNoiseForce * (h.xy + vec2(uNoiseOffset));
}

vec2 evalVortexClass(vec2 pnt, int k) {
    vec2 center = seedPosForClass(k, uLayerCount);
    vec2 dp = pnt - center;
    float dist = length(dp);
    float rad = max(0.12, uDomainRadius * 0.55);
    float core = dist / (dist + 0.06 * max(0.2, uDomainRadius));
    float env = exp(-(dist * dist) / (2.0 * rad * rad));
    float q = ((k & 1) == 0) ? 1.0 : -1.0;
    float wave = 8.0 * dist / max(0.15, uDomainRadius);
    float ang = q * atan(dp.y, dp.x) - wave + float(k) * 1.04719755;
    float amp = clamp(uNoiseForce * 1.6, 0.25, 1.1) * core * env;
    return amp * vec2(cos(ang), sin(ang));
}

vec2 evalOneClass(ivec2 I, vec2 pnt, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    if (uInitMode == SYMGL_INIT_CLEAR)    return uClearValue;
    if (uInitMode == SYMGL_INIT_NOISE)    return evalNoiseClass(I, k);
    if (uInitMode == SYMGL_INIT_VORTICES) return evalVortexClass(pnt, k);
    return evalPatchClass(pnt, k);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;
    vec2 z0 = evalOneClass(I, pnt, k0);
    vec2 z1 = evalOneClass(I, pnt, k1);
    outValue = vec4(z0, z1);
}
`;
