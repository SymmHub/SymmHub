/**
 * lv_step_scalar.glsl.mjs
 *
 * Plain N = 1 reduction (Fisher-KPP) when color symmetry is OFF:
 *   du/dt = D * Delta_g u + u * (1 - u)
 *
 * Also provides LV_initScalar for clean symmetry-breaking seeding of the
 * single-species mode (zero TEXTURE_2D_ARRAY allocation when OFF).
 *
 * Requires prior fragment: LV_common (and simplexNoise for LV_initScalar).
 */

export const LV_stepScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform float uDeltaT;
uniform float uDiffusivity;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSource, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    float c = clamp(texelFetch(uSource, ivec2(x, y), 0).r, 0.0, 1.0);
    float p0 = clamp(texelFetch(uSource, ivec2(l, y), 0).r, 0.0, 1.0)
             + clamp(texelFetch(uSource, ivec2(r, y), 0).r, 0.0, 1.0)
             + clamp(texelFetch(uSource, ivec2(x, u), 0).r, 0.0, 1.0)
             + clamp(texelFetch(uSource, ivec2(x, d), 0).r, 0.0, 1.0);
    float lap;
    if (uUseLaplas9) {
        float pp = clamp(texelFetch(uSource, ivec2(r, u), 0).r, 0.0, 1.0)
                 + clamp(texelFetch(uSource, ivec2(l, d), 0).r, 0.0, 1.0)
                 + clamp(texelFetch(uSource, ivec2(r, d), 0).r, 0.0, 1.0)
                 + clamp(texelFetch(uSource, ivec2(l, u), 0).r, 0.0, 1.0);
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c;
    } else {
        lap = p0 - 4.0 * c;
    }

    float factor = lvEvalDiffusionFactor(vUv, uUseOrbifoldMetric, uUseLaplas9, uDiffusivity, uDeltaT);
    float rhs = uDiffusivity * factor * lap + c * (1.0 - c);
    float nextU = clamp(c + uDeltaT * rhs, 0.0, 1.0);
    outValue = vec4(nextU, 0.0, 0.0, 1.0);
}
`;

export const LV_initScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uNoiseFactor;
uniform int   uSeed;

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float cell = max(0.05, uNoiseCell);
    float freq = clamp(0.9 / cell, 2.0, 24.0);
    vec2 off = vec2(float(uSeed) * 3.17, -float(uSeed) * 2.41);
    float n = snoise(pnt * freq + off);
    float dist = length(pnt - uDomainCenter) / max(0.15, uDomainRadius);
    float blob = smoothstep(0.12, 0.45, n + 0.3 * clamp(uNoiseFactor, -0.5, 1.0))
               * (1.0 - smoothstep(0.85, 1.35, dist));
    outValue = vec4(clamp(blob * 0.9, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;
