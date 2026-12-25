/**
 * sh_step_scalar.glsl.mjs
 *
 * Plain single-field Swift-Hohenberg / PFC / Lifshitz-Petrich (colorMode === 'off'):
 * Packs (u, w) or (u, mu) into the primary RG32F buffer (.r = u, .g = scratch)
 * with ZERO extra TEXTURE_2D_ARRAY or auxiliary FBO VRAM across all variants!
 *
 * Requires prior fragment: SH_common (and simplexNoise for SH_initScalar).
 */

export const SH_opScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uK2;
uniform bool  uFromR;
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
    float c = uFromR ? cur.r : cur.g;
    float p0 = uFromR
        ? (texelFetch(uSource, ivec2(l, y), 0).r
         + texelFetch(uSource, ivec2(r, y), 0).r
         + texelFetch(uSource, ivec2(x, u), 0).r
         + texelFetch(uSource, ivec2(x, d), 0).r)
        : (texelFetch(uSource, ivec2(l, y), 0).g
         + texelFetch(uSource, ivec2(r, y), 0).g
         + texelFetch(uSource, ivec2(x, u), 0).g
         + texelFetch(uSource, ivec2(x, d), 0).g);
    float lap;
    if (uUseLaplas9) {
        float pp = uFromR
            ? (texelFetch(uSource, ivec2(r, u), 0).r
             + texelFetch(uSource, ivec2(l, d), 0).r
             + texelFetch(uSource, ivec2(r, d), 0).r
             + texelFetch(uSource, ivec2(l, u), 0).r)
            : (texelFetch(uSource, ivec2(r, u), 0).g
             + texelFetch(uSource, ivec2(l, d), 0).g
             + texelFetch(uSource, ivec2(r, d), 0).g
             + texelFetch(uSource, ivec2(l, u), 0).g);
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c;
    } else {
        lap = p0 - 4.0 * c;
    }

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    float res = clamp(uK2 * c + mu2 * lap, -256.0, 256.0);
    outValue = vec4(cur.r, res, 0.0, 1.0);
}
`;

export const SH_stepScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform float uK2;
uniform float uOpScale;
uniform float uB;
uniform bool  uUseLP;
uniform float uLpC;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform int   uRModMode;
uniform float uRModAmp;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;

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
    float lapW;
    if (uUseLaplas9) {
        float pp = texelFetch(uSource, ivec2(r, u), 0).g
                 + texelFetch(uSource, ivec2(l, d), 0).g
                 + texelFetch(uSource, ivec2(r, d), 0).g
                 + texelFetch(uSource, ivec2(l, u), 0).g;
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * cur.g;
    } else {
        lapW = p0 - 4.0 * cur.g;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    float opU = uOpScale * (uK2 * cur.g + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, uB, 0.0, false, uUseLP, uLpC, uDeltaT);

    float uk = cur.r;
    float rhs = rLoc * uk - opU + uB * uk * uk - uk * uk * uk;
    float nextU = clamp(uk + dtEff * rhs, -4.0, 4.0);
    outValue = vec4(nextU, cur.g, 0.0, 1.0);
}
`;

export const SH_pfcMuScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uR;
uniform float uK2;
uniform float uOpScale;
uniform float uB;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform int   uRModMode;
uniform float uRModAmp;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;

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
    float lapW;
    if (uUseLaplas9) {
        float pp = texelFetch(uSource, ivec2(r, u), 0).g
                 + texelFetch(uSource, ivec2(l, d), 0).g
                 + texelFetch(uSource, ivec2(r, d), 0).g
                 + texelFetch(uSource, ivec2(l, u), 0).g;
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * cur.g;
    } else {
        lapW = p0 - 4.0 * cur.g;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    float opU = uOpScale * (uK2 * cur.g + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);
    float uk = cur.r;
    float muChem = clamp(-rLoc * uk + opU - uB * uk * uk + uk * uk * uk, -64.0, 64.0);
    outValue = vec4(uk, muChem, 0.0, 1.0);
}
`;

export const SH_pfcStepScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform float uB;
uniform bool  uUseLP;
uniform float uLpC;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform float uRModAmp;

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

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, uB, 0.0, true, uUseLP, uLpC, uDeltaT);
    float nextU = clamp(cur.r + (dtEff * mu2) * lapMu, -4.0, 4.0);
    outValue = vec4(nextU, cur.g, 0.0, 1.0);
}
`;

export const SH_initScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uInitMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform float uK0;
uniform int   uSeed;

float shHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
}

void main() {
    if (uInitMode == 5) {
        outValue = vec4(0.0, 0.0, 0.0, 1.0);
        return;
    }
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 rel = pnt - uDomainCenter;
    float domR = max(0.15, uDomainRadius);
    float cell = max(0.04, uNoiseCell);
    float freq = clamp(0.85 / cell, 2.0, 32.0);
    vec2 off = vec2(float(uSeed) * 3.17, -float(uSeed) * 2.41);
    float amp = clamp(0.28 + 0.36 * clamp(uNoiseFactor, -0.5, 1.0), 0.08, 0.85);
    float val = 0.0;

    if (uInitMode == 1) {
        // Stripes
        float kPx = max(0.25, uK0) * 64.0;
        float warp = 0.18 * uNoiseFactor * snoise(pnt * (freq * 0.6) + off);
        float ang = float(uSeed) * 0.53;
        vec2 dir = vec2(cos(ang), sin(ang));
        val = amp * cos((dot(rel, dir) + warp * 0.18) * kPx);
    } else if (uInitMode == 2) {
        // Hex seed
        float kPx = max(0.25, uK0) * 64.0;
        vec2 p = rel * kPx;
        float h3 = (cos(p.x)
                  + cos(-0.5 * p.x + 0.8660254 * p.y)
                  + cos(-0.5 * p.x - 0.8660254 * p.y)) / 3.0;
        float env = exp(-dot(rel, rel) / (domR * domR * 0.85));
        float n = 0.25 * snoise(pnt * freq + off);
        val = amp * (h3 * (0.45 + 0.55 * env) + n);
    } else if (uInitMode == 3) {
        // Domains
        float n1 = snoise(pnt * (freq * 0.55) + off);
        float n2 = snoise(pnt * (freq * 2.0) - off * 0.6);
        val = amp * (tanh(n1 * 2.6) * 0.7 + 0.3 * n2);
    } else if (uInitMode == 4) {
        // Pinwheel
        float r = length(rel) / domR;
        float ang = atan(rel.y, rel.x);
        float kPx = max(0.25, uK0) * 58.0;
        val = amp * cos(r * domR * kPx + ang * 3.0 + float(uSeed) * 0.7);
    } else {
        // Noise
        float n1 = snoise(pnt * freq + off);
        float n2 = snoise(pnt * (freq * 2.5) - off * 0.7);
        float h = shHash(floor(vUv * 512.0) + vec2(float(uSeed) * 13.7, -float(uSeed) * 9.3)) * 2.0 - 1.0;
        val = amp * (0.45 * n1 + 0.25 * n2 + 0.30 * h);
    }
    outValue = vec4(val, 0.0, 0.0, 1.0);
}
`;
