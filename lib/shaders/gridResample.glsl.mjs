/**
 * gridResample.glsl.mjs
 *
 * Conformal Möbius grid resampling shader (destination box p_new in [-1, 1]^2
 * -> source box p_old = M(p_new), where M = P_old^-1 o P_new).
 *
 * Expects canvasVertexShader uniforms { u_aspect: 1, u_scale: 1, u_rotation: 0,
 * u_center: [0, 0] } so vUv spans [-1, 1]^2 directly.
 *
 * Uses texelFetch-based clamped Catmull-Rom bicubic interpolation so it works
 * identically across RG32F, RGBA32F, RG16F, and RGBA16F without requiring
 * OES_texture_float_linear, and never introduces ringing/negative overshoot.
 *
 * Define RESAMPLE_ARRAY before compiling to read from sampler2DArray at uSrcLayer.
 */
export const gridResampleShader = /*glsl*/`
in vec2 vUv;
out vec4 outColor;

#ifdef RESAMPLE_ARRAY
uniform sampler2DArray tSourceArray;
uniform int uSrcLayer;
#else
uniform sampler2D tSource;
#endif

uniform vec2 uMapA;
uniform vec2 uMapB;
uniform vec2 uMapC;
uniform vec2 uMapD;

uniform bool uHasGroup;
uniform sampler2D uGroupData;
uniform int uFoldIterations;
uniform bool uIsVector;

vec2 grCMul(vec2 a, vec2 b) {
    return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

vec2 grCDiv(vec2 a, vec2 b) {
    float d = max(dot(b, b), 1e-30);
    return vec2(a.x * b.x + a.y * b.y, a.y * b.x - a.x * b.y) / d;
}

vec4 grFetch(ivec2 ij, ivec2 sz) {
    ivec2 c = clamp(ij, ivec2(0), sz - ivec2(1));
#ifdef RESAMPLE_ARRAY
    return texelFetch(tSourceArray, ivec3(c, uSrcLayer), 0);
#else
    return texelFetch(tSource, c, 0);
#endif
}

float grCatmullWeight(float x) {
    float ax = abs(x);
    if (ax <= 1.0) return (1.5 * ax - 2.5) * ax * ax + 1.0;
    if (ax < 2.0)  return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0;
    return 0.0;
}

vec4 grSampleBicubicClamped(vec2 uv) {
#ifdef RESAMPLE_ARRAY
    ivec2 sz = textureSize(tSourceArray, 0).xy;
#else
    ivec2 sz = textureSize(tSource, 0);
#endif
    vec2 fsz = vec2(sz);
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * fsz - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);

    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = grCatmullWeight(float(i - 1) - f.x);
        wy[i] = grCatmullWeight(float(i - 1) - f.y);
    }

    vec4 sum = vec4(0.0);
    float wsum = 0.0;
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);

    for (int j = 0; j < 4; j++) {
        for (int i = 0; i < 4; i++) {
            vec4 s = grFetch(base + ivec2(i - 1, j - 1), sz);
            float w = wx[i] * wy[j];
            sum += s * w;
            wsum += w;
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    vec4 res = (abs(wsum) > 1e-6) ? (sum / wsum) : grFetch(base, sz);
    return clamp(res, lo, hi);
}

void main() {
    vec2 pNew = vUv;
    vec2 num = grCMul(uMapA, pNew) + uMapB;
    vec2 den = grCMul(uMapC, pNew) + uMapD;
    float den2 = dot(den, den);
    if (!(den2 > 1e-24)) {
        outColor = vec4(0.0);
        return;
    }
    vec2 pOld = grCDiv(num, den);

    bool inside = (abs(pOld.x) <= 1.0 && abs(pOld.y) <= 1.0);
    vec2 pSample = pOld;
    if (!inside && uHasGroup && !uIsVector) {
        vec3 fp = vec3(pOld, 0.0);
        int inDomain = 0;
        int refcount = 0;
        float sc = 1.0;
        iToFundamentalDomainSampler(fp, uGroupData, 0, inDomain, refcount, sc, uFoldIterations);
        if (inDomain == 1 && abs(fp.x) <= 1.0 && abs(fp.y) <= 1.0) {
            pSample = fp.xy;
        }
    }

    vec2 uvOld = clamp(0.5 * (pSample + vec2(1.0)), vec2(0.0), vec2(1.0));
    vec4 val = grSampleBicubicClamped(uvOld);

    if (uIsVector) {
        // Orthonormal velocity rotates by conj(M'(pNew)) / |M'(pNew)|
        vec2 det = grCMul(uMapA, uMapD) - grCMul(uMapB, uMapC);
        vec2 denSq = grCMul(den, den);
        vec2 deriv = grCDiv(det, denSq);
        float dLen = length(deriv);
        if (dLen > 1e-12) {
            vec2 rot = vec2(deriv.x, -deriv.y) / dLen;
            val.xy = grCMul(rot, val.xy);
        }
    }

    outColor = val;
}
`;
