/**
 * gl_common.glsl.mjs
 *
 * Shared conformal metric (mu = 1 / lambda), CFL diffusion clamp, exponential
 * split-step local reaction helper, and portable bilinear sampling helpers
 * for the orbifold Ginzburg-Landau solver.
 *
 * Metric kinds match OrbifoldFrame.js (K = -4 unit-disk normalization):
 *   0 = Euclidean  : mu(p) = gain
 *   1 = Hyperbolic : mu(p) = max(minMu, gain * (1 - |p - c|^2 / R^2)) (Poincaré disk)
 *   2 = Spherical  : mu(p) = gain * (1 + |p - c|^2 / R^2)             (stereographic)
 *   3 = Half-Plane : mu(p) = max(minMu, gain * |n . p - d| / R)       (Poincaré UHP)
 *   4 = Kleinian   : mu(p) = sample(uMetricTex, uv).r                 (Kulkarni-Pinkall)
 */

export const GL_common =
/*glsl*/`
#ifndef SYMGL_COMMON_GLSL
#define SYMGL_COMMON_GLSL

#define SYMGL_METRIC_EUCLIDEAN  0
#define SYMGL_METRIC_HYPERBOLIC 1
#define SYMGL_METRIC_SPHERICAL  2
#define SYMGL_METRIC_HALFPLANE  3
#define SYMGL_METRIC_KLEINIAN   4

uniform int       uMetricKind;
uniform vec2      uMetricCenter;
uniform vec2      uMetricNormal;
uniform float     uMetricOffset;
uniform float     uMetricRadius;
uniform float     uMetricGain;
uniform float     uMetricMinMu;
uniform sampler2D uMetricTex;
uniform bool      uManualFilter;

float glSampleMetricTex(vec2 uv) {
    vec2 muv = clamp(uv, vec2(0.0), vec2(1.0));
    if (uManualFilter) {
        vec2 size = vec2(textureSize(uMetricTex, 0));
        vec2 tsize = 1.0 / size;
        vec2 st = muv * size - 0.5;
        vec2 iuv = floor(st);
        vec2 fuv = fract(st);
        float a = texture(uMetricTex, clamp((iuv + vec2(0.5, 0.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float b = texture(uMetricTex, clamp((iuv + vec2(1.5, 0.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float c = texture(uMetricTex, clamp((iuv + vec2(0.5, 1.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        float d = texture(uMetricTex, clamp((iuv + vec2(1.5, 1.5)) * tsize, vec2(0.0), vec2(1.0))).r;
        return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
    }
    return texture(uMetricTex, muv).r;
}

float glEvalMuFromPnt(vec2 pnt) {
    float gain = (uMetricGain > 0.0) ? uMetricGain : 1.0;
    if (uMetricKind == SYMGL_METRIC_EUCLIDEAN) return gain;
    if (uMetricKind == SYMGL_METRIC_KLEINIAN) {
        return max(uMetricMinMu, glSampleMetricTex(pnt * 0.5 + vec2(0.5)));
    }
    float invR = 1.0 / max(uMetricRadius, 1e-5);
    if (uMetricKind == SYMGL_METRIC_HALFPLANE) {
        vec2 n = (dot(uMetricNormal, uMetricNormal) > 1e-6) ? normalize(uMetricNormal) : vec2(0.0, 1.0);
        float raw = abs(dot(n, pnt) - uMetricOffset) * invR * gain;
        return max(uMetricMinMu, raw);
    }
    vec2 d = (pnt - uMetricCenter) * invR;
    float r2 = dot(d, d);
    if (uMetricKind == SYMGL_METRIC_HYPERBOLIC) {
        return max(uMetricMinMu, (1.0 - r2) * gain);
    }
    return (1.0 + r2) * gain;
}

float glEvalMu(vec2 uv) {
    return glEvalMuFromPnt(uv * 2.0 - vec2(1.0));
}

float glEvalMu2(vec2 uv) {
    float mu = glEvalMu(uv);
    return mu * mu;
}

// 9-point isotropic stencil max eigenvalue is 6.4 -> explicit Euler requires
// dt * D * 6.4 * (1 + alpha^2) <= 2.0. Clamp safely at 1.85 / (6.4 * ...).
vec2 glClampDiffCfl(vec2 Dab, float aa, float dt) {
    float denom = max(dt, 1e-6) * 6.4 * (1.0 + aa * aa);
    float dMax = 1.85 / denom;
    return min(Dab, vec2(dMax));
}

// Exact exponential local step for dz/dt = (r + i*w) * z.
// Unconditionally non-exploding for large negative r (strong competition kappa > 1).
vec2 glExpLocalStep(vec2 z, float r, float w, float dt) {
    float er = exp(clamp(r * dt, -20.0, 2.0));
    float ang = w * dt;
    float cs = cos(ang);
    float sn = sin(ang);
    return er * vec2(z.x * cs - z.y * sn, z.x * sn + z.y * cs);
}

vec4 glBilerp(sampler2D sam, vec2 uv) {
    vec2 size = vec2(textureSize(sam, 0));
    vec2 tsize = 1.0 / size;
    vec2 st = uv * size - 0.5;
    vec2 iuv = floor(st);
    vec2 fuv = fract(st);
    vec4 a = texture(sam, (iuv + vec2(0.5, 0.5)) * tsize);
    vec4 b = texture(sam, (iuv + vec2(1.5, 0.5)) * tsize);
    vec4 c = texture(sam, (iuv + vec2(0.5, 1.5)) * tsize);
    vec4 d = texture(sam, (iuv + vec2(1.5, 1.5)) * tsize);
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}

vec4 glSample(sampler2D sam, vec2 uv) {
    if (uManualFilter) return glBilerp(sam, uv);
    return texture(sam, uv);
}

vec4 glBilerpArray(highp sampler2DArray sam, vec2 uv, int slice) {
    vec2 size = vec2(textureSize(sam, 0).xy);
    vec2 st = uv * size - 0.5;
    ivec2 sz = ivec2(size);
    ivec2 i0 = clamp(ivec2(floor(st)), ivec2(0), sz - ivec2(1));
    ivec2 i1 = clamp(i0 + ivec2(1),    ivec2(0), sz - ivec2(1));
    vec2 fuv = fract(st);
    vec4 a = texelFetch(sam, ivec3(i0.x, i0.y, slice), 0);
    vec4 b = texelFetch(sam, ivec3(i1.x, i0.y, slice), 0);
    vec4 c = texelFetch(sam, ivec3(i0.x, i1.y, slice), 0);
    vec4 d = texelFetch(sam, ivec3(i1.x, i1.y, slice), 0);
    return mix(mix(a, b, fuv.x), mix(c, d, fuv.x), fuv.y);
}

vec4 glSampleArray(highp sampler2DArray sam, vec2 uv, int slice) {
    if (uManualFilter) return glBilerpArray(sam, uv, slice);
    return texture(sam, vec3(uv, float(slice)));
}

float glCatmullWeight(float x) {
    float ax = abs(x);
    if (ax <= 1.0) return (1.5 * ax - 2.5) * ax * ax + 1.0;
    if (ax < 2.0)  return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0;
    return 0.0;
}

// Unclamped texelFetch-based Catmull-Rom bicubic sampling: preserves complex
// wave amplitude (~100x less damping than bilinear at k=0.23 rad/px), is exact
// at texel centers, does not flatten local crests/troughs, and works without
// OES_texture_float_linear.
vec4 glSampleBicubic(sampler2D sam, vec2 uv) {
    ivec2 sz = textureSize(sam, 0);
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = glCatmullWeight(float(i - 1) - f.x);
        wy[i] = glCatmullWeight(float(i - 1) - f.y);
    }
    ivec2 maxPx = sz - ivec2(1);
    vec4 sum = vec4(0.0);
    for (int j = 0; j < 4; j++) {
        int cy = clamp(base.y + j - 1, 0, maxPx.y);
        vec4 row = vec4(0.0);
        for (int i = 0; i < 4; i++) {
            int cx = clamp(base.x + i - 1, 0, maxPx.x);
            row += texelFetch(sam, ivec2(cx, cy), 0) * wx[i];
        }
        sum += row * wy[j];
    }
    return sum;
}

vec4 glSampleBicubicArray(highp sampler2DArray sam, vec2 uv, int slice) {
    ivec2 sz = textureSize(sam, 0).xy;
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = glCatmullWeight(float(i - 1) - f.x);
        wy[i] = glCatmullWeight(float(i - 1) - f.y);
    }
    ivec2 maxPx = sz - ivec2(1);
    vec4 sum = vec4(0.0);
    for (int j = 0; j < 4; j++) {
        int cy = clamp(base.y + j - 1, 0, maxPx.y);
        vec4 row = vec4(0.0);
        for (int i = 0; i < 4; i++) {
            int cx = clamp(base.x + i - 1, 0, maxPx.x);
            row += texelFetch(sam, ivec3(cx, cy, slice), 0) * wx[i];
        }
        sum += row * wy[j];
    }
    return sum;
}

#endif
`;
