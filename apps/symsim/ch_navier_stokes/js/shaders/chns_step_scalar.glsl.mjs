/**
 * chns_step_scalar.glsl.mjs
 *
 * Plain single-field binary Cahn-Hilliard (colorMode === 'off'):
 *   mu = 2*c*(1 - c)*(1 - 2*c) - eps^2 * Delta_g c
 *   dc/dt = M * Delta_g mu
 *
 * Packs (c, mu) into the primary RG32F buffer (.r = c, .g = mu) so binary mode
 * allocates ZERO extra TEXTURE_2D_ARRAY VRAM while driving the shared G velocity
 * through the exact Korteweg capillary force -sigma * mu(p) * c * grad_Euc(mu).
 *
 * Requires prior fragment: CHNS_common (and simplexNoise for CHNS_initScalar).
 */

export const CHNS_muScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uEpsilon;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSource, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    float c = texelFetch(uSource, ivec2(x, y), 0).r;
    float p0 = texelFetch(uSource, ivec2(l, y), 0).r
             + texelFetch(uSource, ivec2(r, y), 0).r
             + texelFetch(uSource, ivec2(x, u), 0).r
             + texelFetch(uSource, ivec2(x, d), 0).r;
    float lap;
    if (uUseLaplas9) {
        float pp = texelFetch(uSource, ivec2(r, u), 0).r
                 + texelFetch(uSource, ivec2(l, d), 0).r
                 + texelFetch(uSource, ivec2(r, d), 0).r
                 + texelFetch(uSource, ivec2(l, u), 0).r;
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c;
    } else {
        lap = p0 - 4.0 * c;
    }

    float mu2 = chnsEvalMu2(vUv, uUseOrbifoldMetric);
    float fPrime = chnsDoubleWellPrime(c);
    float mu = clamp(fPrime - uEpsilon * uEpsilon * mu2 * lap, -64.0, 64.0);
    outValue = vec4(c, mu, 0.0, 1.0);
}
`;

export const CHNS_stepScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uDeltaT;
uniform float uMobility;
uniform float uEpsilon;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSource, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec2 cur = texelFetch(uSource, ivec2(x, y), 0).rg;
    float p0 = texelFetch(uSource, ivec2(l, y), 0).g
             + texelFetch(uSource, ivec2(r, y), 0).g
             + texelFetch(uSource, ivec2(x, u), 0).g
             + texelFetch(uSource, ivec2(x, d), 0).g;
    float lapMu;
    if (uUseLaplas9) {
        float pp = texelFetch(uSource, ivec2(r, u), 0).g
                 + texelFetch(uSource, ivec2(l, d), 0).g
                 + texelFetch(uSource, ivec2(r, d), 0).g
                 + texelFetch(uSource, ivec2(l, u), 0).g;
        lapMu = 0.8 * p0 + 0.2 * pp - 4.0 * cur.g;
    } else {
        lapMu = p0 - 4.0 * cur.g;
    }

    float mu2 = chnsEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = chnsEvalChDtEff(mu2, uUseLaplas9, uMobility, uEpsilon, 0.0, 0.0, uDeltaT);
    float nextC = clamp(cur.r + dtEff * uMobility * mu2 * lapMu, -1.5, 2.5);
    outValue = vec4(nextC, cur.g, 0.0, 1.0);
}
`;

export const CHNS_initScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uInitMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform int   uSeed;

float chnsScalarHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

void main() {
    if (uInitMode == 6) {
        outValue = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.9 / cell, 2.0, 32.0);
    float domR = max(0.15, uDomainRadius);
    vec2 rel = pnt - uDomainCenter;
    vec2 off = vec2(float(uSeed) * 3.17, -float(uSeed) * 2.41);
    float c = 0.5;

    if (uInitMode == 0) {
        // Filaments: perturbed undulating ribbon that pinches into droplets via Rayleigh-Plateau
        float wobble = 0.14 * domR * (sin(rel.x * (6.2831853 / max(domR * 0.72, 0.12)) + float(uSeed)) + 0.5 * uNoiseFactor * snoise(pnt * freq + off));
        float yDist = abs(rel.y - wobble);
        float halfW = domR * 0.15;
        float fil = 1.0 - smoothstep(halfW * 0.65, halfW * 1.15, yDist);
        float drop = 1.0 - smoothstep(domR * 0.14, domR * 0.22, length(rel - domR * vec2(0.0, 0.42)));
        c = max(fil, drop);
    } else if (uInitMode == 1) {
        // Droplets: pair of nearby circular droplets poised for capillary coalescence
        float d1 = length(rel - domR * vec2(-0.19, 0.03)) / (domR * 0.23);
        float d2 = length(rel - domR * vec2( 0.19,-0.03)) / (domR * 0.20);
        c = max(1.0 - smoothstep(0.68, 1.05, d1), 1.0 - smoothstep(0.68, 1.05, d2));
    } else if (uInitMode == 4) {
        // Bands
        float n = snoise(pnt * (freq * 0.6) + off);
        float s = sin(rel.x * freq * 1.4 + 0.5 * uNoiseFactor * n + float(uSeed) * 0.5);
        c = 0.5 + 0.45 * tanh(s * 2.5);
    } else {
        // Spinodal noise / Voronoi / Pinwheel fallback: zero-mean mixture around 0.5
        float n1 = snoise(pnt * freq + off);
        float n2 = snoise(pnt * (freq * 2.3) - off * 0.7);
        float h  = chnsScalarHash(floor(vUv * 512.0) + vec2(float(uSeed) * 13.7, -float(uSeed) * 9.3)) * 2.0 - 1.0;
        float amp = clamp(0.18 + 0.26 * clamp(uNoiseFactor, -0.5, 1.0), 0.06, 0.46);
        c = clamp(0.5 + amp * (0.55 * n1 + 0.25 * n2 + 0.20 * h), 0.02, 0.98);
    }
    outValue = vec4(c, 0.0, 0.0, 1.0);
}
`;
