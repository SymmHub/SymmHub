/*
  fastFold.glsl.mjs — single-source GLSL generator for fast fundamental-domain
  folding across plain (inversiveSampler), 24-color permutation (permutations24),
  and subgroup-class (overlay_subgroup) shaders.

  Modes:
    FAST_MODE_EUCLIDEAN_2D       (1)  2D Gauss-reduced lattice jump (48-bit hi+lo)
    FAST_MODE_EUCLIDEAN_1D       (2)  1D translation lattice jump   (48-bit hi+lo)
    FAST_MODE_SPHERICAL_ELLIPTIC (3)  Projective elliptic power E^k
    FAST_MODE_KLEINIAN_CYCLIC    (4)  Projective loxodromic/hyperbolic power L^k
    FAST_MODE_HYPERBOLIC_RING    (5)  2-Ring Blaschke angular accelerator + parabolic/elliptic cusp jumps
    FAST_MODE_KLEINIAN_HYBRID    (6)  32x32x2 2-hemisphere atlas + safe side triggers + direct Mobius

  Compile-time mode-group specialization via preprocessor define FF_MODE_GROUP:
    undefined / -1 : compile all 6 modes (default, backward-compatible)
    0              : NONE    (fast-fold bypassed; pure step-by-step folding)
    1              : EUC     (modes 1, 2)
    2              : SPH_CYC (modes 3, 4)
    3              : HYP     (mode 5)
    4              : HYB     (mode 6)
*/

export const fastFoldCommon =
/*glsl*/`
#ifndef FAST_FOLD_COMMON
#define FAST_FOLD_COMMON

#define FAST_MODE_NONE               0
#define FAST_MODE_EUCLIDEAN_2D       1
#define FAST_MODE_EUCLIDEAN_1D       2
#define FAST_MODE_SPHERICAL_ELLIPTIC 3
#define FAST_MODE_KLEINIAN_CYCLIC    4
#define FAST_MODE_HYPERBOLIC_RING    5
#define FAST_MODE_KLEINIAN_HYBRID    6

#define FF_AXIS_NONE        0
#define FF_AXIS_ELLIPTIC    1
#define FF_AXIS_LOXODROMIC  2
#define FF_AXIS_PARABOLIC   3
#define FF_AXIS_TRANSLATION 4

#define FF_PI     3.1415926535897932
#define FF_TWO_PI 6.2831853071795865

// false by default in WebGL2: fast folding runs automatically whenever
// fast-fold data is packed into uGroupData (texel(groupOffset+1).z > 0).
// Set uNoFastFold = true (e.g. mFastFolding = false or finite-reach overlay)
// to bypass fast folding and use uIterations strictly step-by-step.
uniform bool uNoFastFold;

int ffGetFastOffset(sampler2D groupData, int groupOffset) {
    return int(texelFetch(groupData, ivec2(groupOffset + 1, 0), 0).z + 0.5);
}

uint ffUvec4At(uvec4 v, uint c) {
    return (c == 0u) ? v.x : ((c == 1u) ? v.y : ((c == 2u) ? v.z : v.w));
}

float ffVec4At(vec4 v, int c) {
    return (c == 0) ? v.x : ((c == 1) ? v.y : ((c == 2) ? v.z : v.w));
}

uint ffGetPermVal(uvec4 perm, uint i) {
    uint comp  = i / 6u;
    uint shift = (i - comp * 6u) * 5u;
    return (ffUvec4At(perm, comp) >> shift) & 0x1Fu;
}

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP >= 2
float ffWrapPi(float a) {
    return a - FF_TWO_PI * round(a / FF_TWO_PI);
}

// Overflow-free projective Mobius power T^k(p) for elliptic, hyperbolic, and
// loxodromic elements with fixed points (z1, z2) or (z1, inf) and complex
// log-multiplier (ell, phi). Updates p.xy and conformal scale identically.
void ffApplyAxisPower(vec2 z1, vec2 z2, bool z2Inf, float ell, float phi, int k, inout vec3 pnt, inout float scale) {
    if (k == 0) return;
    float fk = float(k);
    float ang = fk * phi;
    float cr = cos(ang);
    float sr = sin(ang);
    float kl = fk * ell;

    if (z2Inf) {
        float mag = (ell == 0.0) ? 1.0 : exp(clamp(kl, -80.0, 80.0));
        vec2 d = pnt.xy - z1;
        vec2 r = vec2(cr * d.x - sr * d.y, sr * d.x + cr * d.y);
        pnt.xy = z1 + mag * r;
        scale *= mag;
        return;
    }

    vec2 u = pnt.xy - z1;
    vec2 v = pnt.xy - z2;
    vec2 ru = vec2(cr * u.x - sr * u.y, sr * u.x + cr * u.y);

    vec2 uh, vh;
    float scaleNum;
    if (kl > 0.0) {
        float invR = exp(-min(kl, 80.0));
        uh = ru;
        vh = v * invR;
        scaleNum = invR;
    } else {
        float rMag = (ell == 0.0) ? 1.0 : exp(max(kl, -80.0));
        uh = ru * rMag;
        vh = v;
        scaleNum = rMag;
    }

    vec2 den = uh - vh;
    float dd = dot(den, den);
    if (dd <= 1e-30) return;

    vec2 z12 = z2 - z1;
    float z12_2 = dot(z12, z12);
    if (dot(uh, uh) <= dot(vh, vh)) {
        vec2 num = vec2(z12.x * uh.x - z12.y * uh.y, z12.x * uh.y + z12.y * uh.x);
        pnt.xy = z1 + vec2(dot(num, den), num.y * den.x - num.x * den.y) / dd;
    } else {
        vec2 num = vec2(z12.x * vh.x - z12.y * vh.y, z12.x * vh.y + z12.y * vh.x);
        pnt.xy = z2 + vec2(dot(num, den), num.y * den.x - num.x * den.y) / dd;
    }
    scale *= scaleNum * z12_2 / dd;
}
#endif

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP >= 3
vec2 ffCMul(vec2 a, vec2 b) {
    return vec2(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
}

// Evaluate normalized 2x2 Mobius map M(z) = (a*z + b) / (c*z + d), det = 1
bool ffApplyMobius(vec4 r0, vec4 r1, vec2 z, out vec2 w, out float mScale) {
    vec2 num = ffCMul(r0.xy, z) + r0.zw;
    vec2 den = ffCMul(r1.xy, z) + r1.zw;
    float d2 = dot(den, den);
    if (d2 <= 1e-30) { w = z; mScale = 1.0; return false; }
    w = vec2(dot(num, den), num.y * den.x - num.x * den.y) / d2;
    mScale = 1.0 / d2;
    return true;
}

// Evaluate inverse M^{-1}(w) = (d*w - b) / (-c*w + a), det = 1
bool ffApplyMobiusInv(vec4 r0, vec4 r1, vec2 w, out vec2 z, out float mScale) {
    vec2 num = ffCMul(r1.zw, w) - r0.zw;
    vec2 den = r0.xy - ffCMul(r1.xy, w);
    float d2 = dot(den, den);
    if (d2 <= 1e-30) { z = w; mScale = 1.0; return false; }
    z = vec2(dot(num, den), num.y * den.x - num.x * den.y) / d2;
    mScale = 1.0 / d2;
    return true;
}

float ffDiskR2Eff(vec4 nR0, vec4 nR1, bool isIdN, vec2 p) {
    vec2 w;
    if (isIdN) {
        w = p;
    } else {
        float ms;
        if (!ffApplyMobius(nR0, nR1, p, w, ms)) return 1.0;
    }
    float r2 = dot(w, w);
    return (r2 > 1.0) ? (1.0 / r2) : r2;
}

// Parabolic power P^k(p) = z0 + (p - z0) / (1 + k * tau * (p - z0))
void ffApplyParabolicPower(vec2 z0, vec2 tau, int k, inout vec3 pnt, inout float scale) {
    if (k == 0) return;
    vec2 d = pnt.xy - z0;
    vec2 td = ffCMul(tau, d);
    float fk = float(k);
    vec2 den = vec2(1.0 + fk * td.x, fk * td.y);
    float dd = dot(den, den);
    if (dd <= 1e-30) return;
    pnt.xy = z0 + vec2(dot(d, den), d.y * den.x - d.x * den.y) / dd;
    scale /= dd;
}
#endif

#endif // FAST_FOLD_COMMON
`;

export const fastFoldCycleHelpers =
/*glsl*/`
#ifndef FAST_FOLD_CYCLE_HELPERS
#define FAST_FOLD_CYCLE_HELPERS

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP != 0
// O(1) evaluation of P^k(idx) from a 4-uvec4 cycle block in permTex at cycOffset.
uint ffEvalPermPowSingle(highp usampler2D permTex, int cycOffset, uint idx, int k) {
    if (k == 0) return idx;
    uint w = idx >> 1u;
    uint t = w >> 2u;
    uvec4 mt = texelFetch(permTex, ivec2(cycOffset + 1 + int(t), 0), 0);
    uint p15 = (ffUvec4At(mt, w & 3u) >> ((idx & 1u) * 15u)) & 0x7FFFu;
    int start = int(p15 & 31u);
    int pos   = int((p15 >> 5u) & 31u);
    int len   = int((p15 >> 10u) & 31u) + 1;
    if (len <= 1) return idx;
    // GLSL ES 3.00 §5.9: % on negative operands is undefined; use non-negative division.
    int ak = abs(k);
    int rem = ak - (ak / len) * len;
    if (k < 0 && rem != 0) rem = len - rem;
    int np = pos + rem;
    if (np >= len) np -= len;
    uvec4 elemPack = texelFetch(permTex, ivec2(cycOffset, 0), 0);
    return ffGetPermVal(elemPack, uint(start + np));
}

// O(permSize) fused update: cur <- P^k o cur (useOrbit) or cur o P^k (!useOrbit),
// independent of |k| (single unified loop keeps D3D11/FXC CFG compact while
// hoisting all 2-4 texture fetches outside the slot loop).
// Value-returning (not inout) avoids nested inout uvec4 aliasing on mobile drivers.
uvec4 ffApplyPermPow24(uvec4 cur, highp usampler2D permTex, int cycOffset, uint permSize, bool useOrbit, int k) {
    if (k == 0 || permSize <= 1u) return cur;
    uvec4 elemPack = texelFetch(permTex, ivec2(cycOffset, 0), 0);
    uvec4 m0 = texelFetch(permTex, ivec2(cycOffset + 1, 0), 0);
    uvec4 m1 = (permSize > 8u)  ? texelFetch(permTex, ivec2(cycOffset + 2, 0), 0) : uvec4(0u);
    uvec4 m2 = (permSize > 16u) ? texelFetch(permTex, ivec2(cycOffset + 3, 0), 0) : uvec4(0u);
    uvec4 res = uvec4(0u);
    int ak = abs(k);
    for (uint i = 0u; i < permSize; i++) {
        uint idx = useOrbit ? ffGetPermVal(cur, i) : i;
        uint w = idx >> 1u;
        uint t = w >> 2u;
        uvec4 mt = (t == 0u) ? m0 : ((t == 1u) ? m1 : m2);
        uint p15 = (ffUvec4At(mt, w & 3u) >> ((idx & 1u) * 15u)) & 0x7FFFu;
        int start = int(p15 & 31u);
        int pos   = int((p15 >> 5u) & 31u);
        int len   = int((p15 >> 10u) & 31u) + 1;
        uint ov = idx;
        if (len > 1) {
            int rem = ak - (ak / len) * len;
            if (k < 0 && rem != 0) rem = len - rem;
            int np = pos + rem;
            if (np >= len) np -= len;
            ov = ffGetPermVal(elemPack, uint(start + np));
        }
        if (!useOrbit) ov = ffGetPermVal(cur, ov);
        uint comp  = i / 6u;
        uint shift = (i - comp * 6u) * 5u;
        if (comp == 0u)      res.x |= (ov << shift);
        else if (comp == 1u) res.y |= (ov << shift);
        else if (comp == 2u) res.z |= (ov << shift);
        else                 res.w |= (ov << shift);
    }
    return res;
}
#endif

#endif // FAST_FOLD_CYCLE_HELPERS
`;

/**
 * Emit the fast-fold prefix function specialized for one of:
 *   'plain'    — geometry + scale only (inversiveSampler)
 *   'perm24'   — geometry + scale + uvec4 currentPerm (permutations24)
 *   'subgroup' — geometry + scale + int cls (overlay_subgroup)
 *
 * Returns GLSL code defining:
 *   plain:    int ffFastFoldPrefixPlain(inout vec3 pnt, sampler2D groupData, int fastOffset, inout float scale, inout int refcount)
 *   perm24:   int ffFastFoldPrefixPerm24(inout vec3 pnt, sampler2D groupData, int fastOffset, highp usampler2D permTex, uint permSize, inout uvec4 currentPerm, bool useOrbit, inout float scale, inout int refcount)
 *   subgroup: int ffFastFoldPrefixSub(inout vec3 pnt, sampler2D groupData, int fastOffset, highp usampler2D subPermTex, inout int cls, inout float scale, inout int refcount)
 *
 * Return value: recommended residual iteration cap (> 0 when a fast-fold mode was active, 0 if skipped).
 */
export function makeFastFoldPrefixGLSL(variant) {
    let sig, applyPow, declareMacroOffset, applyMacro, declareExtraLocal, writeBackExtra;
    if (variant === 'plain') {
        sig = 'int ffFastFoldPrefixPlain(inout vec3 pnt, sampler2D groupData, int groupOffset, int fastOffset, inout float scale, inout int refcount)';
        applyPow = () => '';
        declareMacroOffset = '';
        applyMacro = () => '';
        declareExtraLocal = '';
        writeBackExtra = '';
    } else if (variant === 'perm24') {
        sig = 'int ffFastFoldPrefixPerm24(inout vec3 pnt, sampler2D groupData, int groupOffset, int fastOffset, highp usampler2D permTex, uint permSize, inout uvec4 currentPerm, bool useOrbit, inout float scale, inout int refcount)';
        applyPow = (powIdx, kExpr) => `if (permSize > 1u) lperm = ffApplyPermPow24(lperm, permTex, 1 + 4 * (${powIdx}), permSize, useOrbit, ${kExpr});`;
        declareMacroOffset = 'int macroOffset = int(texelFetch(permTex, ivec2(0, 0), 0).z);';
        applyMacro = (macroIdx) => `if (permSize > 1u) { uvec4 mp = texelFetch(permTex, ivec2(macroOffset + (${macroIdx}), 0), 0); lperm = useOrbit ? compose_perms(mp, lperm, permSize) : compose_perms(lperm, mp, permSize); }`;
        declareExtraLocal = 'uvec4 lperm = currentPerm;';
        writeBackExtra = 'currentPerm = lperm;';
    } else if (variant === 'subgroup') {
        sig = 'int ffFastFoldPrefixSub(inout vec3 pnt, sampler2D groupData, int groupOffset, int fastOffset, highp usampler2D subPermTex, inout int cls, inout float scale, inout int refcount)';
        applyPow = (powIdx, kExpr) => `lcls = int(ffEvalPermPowSingle(subPermTex, 1 + 4 * (${powIdx}), uint(lcls), ${kExpr}));`;
        declareMacroOffset = 'int macroOffset = int(texelFetch(subPermTex, ivec2(0, 0), 0).z);';
        applyMacro = (macroIdx) => `{ uvec4 mp = texelFetch(subPermTex, ivec2(macroOffset + (${macroIdx}), 0), 0); lcls = int(ffGetPermVal(mp, uint(lcls))); }`;
        declareExtraLocal = 'int lcls = cls;';
        writeBackExtra = 'cls = lcls;';
    } else {
        throw new Error(`makeFastFoldPrefixGLSL: unknown variant ${variant}`);
    }

    return /*glsl*/`
${sig} {
#if defined(FF_MODE_GROUP) && FF_MODE_GROUP == 0
    return 0;
#else
    vec4 hdr = texelFetch(groupData, ivec2(fastOffset, 0), 0);
    int mode = int(hdr.x + 0.5);
    int maxRes = int(hdr.y + 0.5);
    vec3 lp = pnt;
    float ls = scale;
    int lref = refcount;
    ${declareExtraLocal}
    int resMax = 0;

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP == 1
    if (mode == FAST_MODE_EUCLIDEAN_2D) {
        vec4 r1 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 r2 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec4 r3 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
        vec4 r4 = texelFetch(groupData, ivec2(fastOffset + 4, 0), 0);
        vec2 q = lp.xy - r1.xy;
        float f1 = round(dot(q, r1.zw));
        float f2 = round(dot(q, r2.xy));
        if (abs(f1) < 1e8 && abs(f2) < 1e8) {
            int n1 = -int(f1);
            int n2 = -int(f2);
            if (n1 != 0 || n2 != 0) {
                float fn1 = float(n1);
                float fn2 = float(n2);
                lp.xy = ((lp.xy + fn1 * r2.zw) + fn2 * r3.zw) + (fn1 * r3.xy + fn2 * r4.xy);
                ${applyPow('0', 'n1')}
                ${applyPow('1', 'n2')}
                lref++;
            }
            resMax = maxRes;
        }
    }

    if (mode == FAST_MODE_EUCLIDEAN_1D) {
        vec4 r1 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 r2 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec2 q = lp.xy - r1.xy;
        float f1 = round(dot(q, r1.zw));
        if (abs(f1) < 1e8) {
            int n1 = -int(f1);
            if (n1 != 0) {
                float fn1 = float(n1);
                lp.xy = (lp.xy + fn1 * r2.xy) + fn1 * r2.zw;
                ${applyPow('0', 'n1')}
                lref++;
            }
            resMax = maxRes;
        }
    }
#endif

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP == 2
    if (mode == FAST_MODE_SPHERICAL_ELLIPTIC) {
        vec4 a0 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 a1 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec4 a2 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
        bool z2Inf = (a0.y > 0.5);
        vec2 z1 = a0.zw;
        vec2 z2 = a1.xy;
        float phi = a1.w;
        float refVal = a2.x;
        float ang = refVal;
        bool angOk = false;
        if (z2Inf) {
            vec2 u = lp.xy - z1;
            if (dot(u, u) > 1e-30) {
                ang = atan(u.y, u.x);
                angOk = true;
            }
        } else {
            vec2 u = lp.xy - z1;
            vec2 v = lp.xy - z2;
            if (dot(u, u) > 1e-30 && dot(v, v) > 1e-30) {
                ang = atan(u.y * v.x - u.x * v.y, u.x * v.x + u.y * v.y);
                angOk = true;
            }
        }
        if (angOk) {
            float dAng = ffWrapPi(ang - refVal);
            int k = -int(clamp(round(dAng / phi), -10000.0, 10000.0));
            if (k != 0) {
                ffApplyAxisPower(z1, z2, z2Inf, 0.0, phi, k, lp, ls);
                ${applyPow('0', 'k')}
                lref++;
            }
        }
        resMax = maxRes;
    }

    if (mode == FAST_MODE_KLEINIAN_CYCLIC) {
        vec4 a0 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 a1 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec4 a2 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
        bool z2Inf = (a0.y > 0.5);
        vec2 z1 = a0.zw;
        vec2 z2 = a1.xy;
        float ell = a1.z;
        float phi = a1.w;
        float refVal = a2.x;
        float lw;
        if (z2Inf) {
            vec2 u = lp.xy - z1;
            lw = 0.5 * log(max(dot(u, u), 1e-30));
        } else {
            vec2 u = lp.xy - z1;
            vec2 v = lp.xy - z2;
            lw = 0.5 * (log(max(dot(u, u), 1e-30)) - log(max(dot(v, v), 1e-30)));
        }
        int k = -int(clamp(round((lw - refVal) / ell), -100000.0, 100000.0));
        if (k != 0) {
            ffApplyAxisPower(z1, z2, z2Inf, ell, phi, k, lp, ls);
            ${applyPow('0', 'k')}
            lref++;
        }
        resMax = maxRes;
    }
#endif

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP == 3
    if (mode == FAST_MODE_HYPERBOLIC_RING) {
        int axisCount = int(hdr.z + 0.5);
        int ringBase  = fastOffset + int(hdr.w + 0.5);
        vec4 nR0 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 nR1 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec4 hp0 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
        vec4 hp1 = texelFetch(groupData, ivec2(fastOffset + 4, 0), 0);
        int K0 = int(hp0.x + 0.5);
        int K1 = int(hp0.y + 0.5);
        float rMin2    = hp0.z;
        float rSwitch2 = hp0.w;
        int hasRSideIdx  = int(floor(hp1.x + 0.5));
        bool isIdN       = (hp1.y > 0.5);
        int hasRMacroIdx = int(hp1.z + 0.5);
        ${declareMacroOffset}

        // 1. Optional hasR absolute-circle reflection when starting outside |w| <= 1
        if (hasRSideIdx >= 0) {
            vec2 wCheck = lp.xy;
            float msCheck = 1.0;
            bool okCheck = true;
            if (!isIdN) {
                okCheck = ffApplyMobius(nR0, nR1, lp.xy, wCheck, msCheck);
            }
            if (okCheck && dot(wCheck, wCheck) > 1.0) {
                int transformsOffset = fetchInt(groupData, groupOffset + 1);
                int transformOffset  = fetchInt(groupData, transformsOffset + hasRSideIdx + 1);
                int rCount = fetchInt(groupData, transformOffset);
                for (int r = 0; r < rCount; r++) {
                    iSPlane rsp = fetchSplane(groupData, transformOffset + 1 + r * 2);
                    iReflect(rsp, lp, ls);
                }
                ${applyMacro('hasRMacroIdx')}
                lref++;
            }
        }

        // 2. Pre-ring UHP translation cusp at infinity (if axis 0 is AXIS_TRANSLATION)
        if (axisCount > 0) {
            vec4 a0 = texelFetch(groupData, ivec2(fastOffset + 5, 0), 0);
            if (int(a0.x + 0.5) == FF_AXIS_TRANSLATION) {
                vec4 a1 = texelFetch(groupData, ivec2(fastOffset + 6, 0), 0);
                vec4 a2 = texelFetch(groupData, ivec2(fastOffset + 7, 0), 0);
                vec2 q = lp.xy - a0.zw;
                int k = -int(clamp(round(dot(q, a2.xy)), -100000.0, 100000.0));
                if (k != 0) {
                    float fk = float(k);
                    lp.xy = (lp.xy + fk * a1.xy) + fk * a1.zw;
                    ${applyPow('0', 'k')}
                    lref++;
                }
            }
        }

        // 3. Interleaved 2-Ring Blaschke loop + parabolic/elliptic cusp passes
        for (int stage = 0; stage < 3; stage++) {
            vec2 w = lp.xy;
            float nInScale = 1.0;
            bool okN = true;
            if (!isIdN) {
                okN = ffApplyMobius(nR0, nR1, lp.xy, w, nInScale);
            }
            if (okN) {
                float diskScale = 1.0;
                bool jumped = false;
                for (int it = 0; it < 6; it++) {
                    float r2 = dot(w, w);
                    float r2Eff = (r2 > 1.0) ? (1.0 / r2) : r2;
                    if (r2Eff <= rMin2) break;
                    bool useOuter = (r2Eff > rSwitch2);
                    int K = useOuter ? K1 : K0;
                    if (K <= 0) break;
                    float u = (atan(w.y, w.x) + FF_PI) / FF_TWO_PI;
                    int idx = clamp(int(floor(u * float(K))), 0, K - 1);
                    int binTex = ringBase + (useOuter ? (2 * K0) : 0) + 2 * idx;
                    vec4 b0 = texelFetch(groupData, ivec2(binTex, 0), 0);
                    vec4 b1 = texelFetch(groupData, ivec2(binTex + 1, 0), 0);
                    float oneMinusQ2 = b1.x;
                    if (oneMinusQ2 <= 0.0) break;
                    vec2 wp = (b1.y > 0.5) ? vec2(w.x, -w.y) : w;
                    vec2 q = b0.xy;
                    vec2 num = wp - q;
                    vec2 den = vec2(1.0 - (q.x * wp.x + q.y * wp.y), -(q.x * wp.y - q.y * wp.x));
                    float d2 = dot(den, den);
                    if (d2 <= 1e-10) break;
                    vec2 rat = vec2(dot(num, den), num.y * den.x - num.x * den.y) / d2;
                    vec2 wNext = vec2(b0.z * rat.x - b0.w * rat.y, b0.w * rat.x + b0.z * rat.y);
                    float nr2 = dot(wNext, wNext);
                    float nr2Eff = (nr2 > 1.0) ? (1.0 / nr2) : nr2;
                    float oldGap = 1.0 - sqrt(r2Eff);
                    float newGap = 1.0 - sqrt(nr2Eff);
                    if (!(newGap > oldGap * 1.15)) break;
                    w = wNext;
                    diskScale *= oneMinusQ2 / d2;
                    ${applyMacro('int(b1.z + 0.5)')}
                    lref++;
                    jumped = true;
                }
                if (jumped) {
                    if (isIdN) {
                        lp.xy = w;
                        ls *= diskScale;
                    } else {
                        vec2 zOut;
                        float nOutScale;
                        if (ffApplyMobiusInv(nR0, nR1, w, zOut, nOutScale)) {
                            lp.xy = zOut;
                            ls *= nInScale * diskScale * nOutScale;
                        }
                    }
                }
            }

            if (axisCount <= 0 || stage == 2) break;

            // Parabolic cusp & high-order elliptic cone axes
            bool anyAxis = false;
            float curR2Eff = ffDiskR2Eff(nR0, nR1, isIdN, lp.xy);
            for (int ai = 0; ai < 6; ai++) {
                if (ai >= axisCount) break;
                int aBase = fastOffset + 5 + 3 * ai;
                vec4 a0 = texelFetch(groupData, ivec2(aBase, 0), 0);
                vec4 a1 = texelFetch(groupData, ivec2(aBase + 1, 0), 0);
                vec4 a2 = texelFetch(groupData, ivec2(aBase + 2, 0), 0);
                int akind = int(a0.x + 0.5);
                int k = 0;
                vec3 candP = lp;
                float candS = ls;

                if (akind == FF_AXIS_TRANSLATION) {
                    vec2 q = lp.xy - a0.zw;
                    k = -int(clamp(round(dot(q, a2.xy)), -100000.0, 100000.0));
                    if (k != 0) {
                        float fk = float(k);
                        candP.xy = (lp.xy + fk * a1.xy) + fk * a1.zw;
                    }
                } else if (akind == FF_AXIS_PARABOLIC) {
                    vec2 d = lp.xy - a0.zw;
                    float d2 = dot(d, d);
                    if (d2 > 1e-30) {
                        vec2 u = vec2(d.x, -d.y) / d2;
                        float proj = dot(a1.xy, u) * a1.w;
                        k = -int(clamp(round(proj - a1.z), -100000.0, 100000.0));
                        if (k != 0) {
                            ffApplyParabolicPower(a0.zw, a1.xy, k, candP, candS);
                        }
                    }
                } else if (akind == FF_AXIS_ELLIPTIC) {
                    bool z2Inf = (a0.y > 0.5);
                    vec2 z1 = a0.zw;
                    vec2 z2 = a1.xy;
                    float phi = a1.w;
                    float refVal = a2.x;
                    float ang = refVal;
                    bool angOk = false;
                    if (z2Inf) {
                        vec2 u = lp.xy - z1;
                        if (dot(u, u) > 1e-30) { ang = atan(u.y, u.x); angOk = true; }
                    } else {
                        vec2 u = lp.xy - z1;
                        vec2 v = lp.xy - z2;
                        if (dot(u, u) > 1e-30 && dot(v, v) > 1e-30) {
                            ang = atan(u.y * v.x - u.x * v.y, u.x * v.x + u.y * v.y);
                            angOk = true;
                        }
                    }
                    if (angOk) {
                        k = -int(clamp(round(ffWrapPi(ang - refVal) / phi), -10000.0, 10000.0));
                        if (k != 0) {
                            ffApplyAxisPower(z1, z2, z2Inf, 0.0, phi, k, candP, candS);
                        }
                    }
                }

                if (k != 0) {
                    float candR2Eff = ffDiskR2Eff(nR0, nR1, isIdN, candP.xy);
                    if (candR2Eff < curR2Eff) {
                        lp = candP;
                        ls = candS;
                        curR2Eff = candR2Eff;
                        ${applyPow('int(a2.z + 0.5)', 'k')}
                        lref++;
                        anyAxis = true;
                    }
                }
            }
            if (!anyAxis) break;
            if (curR2Eff <= rMin2) break;
        }
        resMax = maxRes;
    }
#endif

#if !defined(FF_MODE_GROUP) || FF_MODE_GROUP < 0 || FF_MODE_GROUP == 4
    if (mode == FAST_MODE_KLEINIAN_HYBRID) {
        int sideCount    = int(hdr.z + 0.5);
        int sideMobOff   = fastOffset + int(hdr.w + 0.5);
        vec4 hp0 = texelFetch(groupData, ivec2(fastOffset + 1, 0), 0);
        vec4 hp1 = texelFetch(groupData, ivec2(fastOffset + 2, 0), 0);
        vec4 hp2 = texelFetch(groupData, ivec2(fastOffset + 3, 0), 0);
        vec2 c0 = hp0.xy;
        float R0 = hp0.z;
        float R0_2 = R0 * R0;
        int atlasGridOff = fastOffset + int(hp0.w + 0.5);
        int S            = int(hp1.x + 0.5);
        int paletteOff   = fastOffset + int(hp1.z + 0.5);
        int sideTrigOff  = fastOffset + int(hp1.w + 0.5);
        uint antiLo      = uint(hp2.x + 0.5);
        uint antiHi      = uint(hp2.y + 0.5);
        int trigCount    = int(hp2.z + 0.5);
        int trigDescOff  = fastOffset + int(hp2.w + 0.5);
        ${declareMacroOffset}

        int domainOffset        = fetchInt(groupData, groupOffset);
        int domainSplanesOffset = domainOffset + 1;
        int wallsOffset         = getWallsOffset(groupData, groupOffset);

        resMax = -2;
        for (int iter = 0; iter < 64; iter++) {
            if (iter >= maxRes) break;

            // 1. 2-Hemisphere 32x32x2 Atlas lookup
            vec2 d = lp.xy - c0;
            float r2 = dot(d, d);
            int hemi = 0;
            vec2 q;
            if (r2 <= R0_2) {
                q = d / R0;
            } else {
                hemi = 1;
                q = d * (R0 / r2);
            }
            int ix = clamp(int(floor((0.5 * q.x + 0.5) * float(S))), 0, S - 1);
            int iy = clamp(int(floor((0.5 * q.y + 0.5) * float(S))), 0, S - 1);
            int cellIdx = hemi * S * S + iy * S + ix;
            vec4 gTex = texelFetch(groupData, ivec2(atlasGridOff + (cellIdx >> 2), 0), 0);
            int cellVal = int(ffVec4At(gTex, cellIdx & 3) + 0.5);

            if (cellVal == 1) {
                // Strictly inside F already
                resMax = -1;
                break;
            }
            if (cellVal >= 2) {
                int code   = cellVal - 2;
                int palIdx = code >> 2;
                bool pAnti = (code & 1) != 0;
                bool isTerm = (code & 2) != 0;
                vec4 pm0 = texelFetch(groupData, ivec2(paletteOff + 2 * palIdx, 0), 0);
                vec4 pm1 = texelFetch(groupData, ivec2(paletteOff + 2 * palIdx + 1, 0), 0);
                vec2 zArg = pAnti ? vec2(lp.x, -lp.y) : lp.xy;
                vec2 pOut;
                float mScale;
                if (ffApplyMobius(pm0, pm1, zArg, pOut, mScale)) {
                    lp.xy = pOut;
                    ls *= mScale;
                    ${applyMacro('sideCount + palIdx')}
                    lref++;
                    if (isTerm) {
                        resMax = -1;
                        break;
                    }
                    continue;
                }
            }

            // 2. Empty boundary cell: find first crossed side g
            int found = -1;
            for (int g = 0; g < 32; g++) {
                if (g >= sideCount) break;
                iSPlane sp = fetchSplane(groupData, domainSplanesOffset + g * 2);
                if (iDistance(sp, lp) > 1.e-7 && inWallBounds(groupData, wallsOffset, g, lp)) {
                    found = g;
                    break;
                }
            }
            if (found < 0) {
                resMax = -1;
                break;
            }

            // 3. Check safe single-side power trigger (unwinds spirals & parabolic cusps in O(1))
            int tIdx = -1;
            int k = 1;
            if (trigCount > 0) {
                vec4 tRow = texelFetch(groupData, ivec2(sideTrigOff + (found >> 2), 0), 0);
                tIdx = int(floor(ffVec4At(tRow, found & 3) + 0.5));
            }
            if (tIdx >= 0) {
                int tb = trigDescOff + 3 * tIdx;
                vec4 t0 = texelFetch(groupData, ivec2(tb, 0), 0);
                vec4 t1 = texelFetch(groupData, ivec2(tb + 1, 0), 0);
                vec4 t2 = texelFetch(groupData, ivec2(tb + 2, 0), 0);
                int tkind = int(t0.x + 0.5);
                if (tkind == FF_AXIS_TRANSLATION) {
                    k = int(clamp(floor(dot(lp.xy, t0.zw) - t2.x) + 1.0, 1.0, 100000.0));
                    if (k > 1) {
                        float fk = float(k);
                        lp.xy = (lp.xy + fk * t1.xy) + fk * t1.zw;
                        ${applyPow('tIdx', 'k')}
                        lref++;
                        continue;
                    }
                } else if (tkind == FF_AXIS_PARABOLIC) {
                    vec2 dp = lp.xy - t0.zw;
                    float d2 = dot(dp, dp);
                    if (d2 > 1e-30) {
                        vec2 u = vec2(dp.x, -dp.y) / d2;
                        k = int(clamp(floor(dot(t1.zw, u) - t2.x) + 1.0, 1.0, 100000.0));
                        if (k > 1) {
                            ffApplyParabolicPower(t0.zw, t1.xy, k, lp, ls);
                            ${applyPow('tIdx', 'k')}
                            lref++;
                            continue;
                        }
                    }
                } else if (tkind == FF_AXIS_LOXODROMIC) {
                    bool z2Inf = (t0.y > 0.5);
                    vec2 u1 = lp.xy - t0.zw;
                    float lw;
                    if (z2Inf) {
                        lw = 0.5 * log(max(dot(u1, u1), 1e-30));
                    } else {
                        vec2 u2 = lp.xy - t1.xy;
                        lw = 0.5 * (log(max(dot(u1, u1), 1e-30)) - log(max(dot(u2, u2), 1e-30)));
                    }
                    if (lw < t2.x) {
                        k = int(clamp(floor((t2.x - lw) / t1.z) + 1.0, 1.0, 100000.0));
                        if (k > 1) {
                            ffApplyAxisPower(t0.zw, t1.xy, z2Inf, t1.z, t1.w, k, lp, ls);
                            ${applyPow('tIdx', 'k')}
                            lref++;
                            continue;
                        }
                    }
                }
            }

            // 4. Direct pre-composed 2x2 Mobius side pairing (replaces 2..4 sequential iReflects)
            vec4 sm0 = texelFetch(groupData, ivec2(sideMobOff + 2 * found, 0), 0);
            vec4 sm1 = texelFetch(groupData, ivec2(sideMobOff + 2 * found + 1, 0), 0);
            bool sAnti = (found < 16) ? (((antiLo >> uint(found)) & 1u) != 0u)
                                      : (((antiHi >> uint(found - 16)) & 1u) != 0u);
            vec2 zArg = sAnti ? vec2(lp.x, -lp.y) : lp.xy;
            vec2 pOut;
            float mScale;
            if (!ffApplyMobius(sm0, sm1, zArg, pOut, mScale)) {
                resMax = -2;
                break;
            }
            lp.xy = pOut;
            ls *= mScale;
            ${applyMacro('found')}
            lref++;
        }
    }
#endif

    pnt = lp;
    scale = ls;
    refcount = lref;
    ${writeBackExtra}
    return resMax;
#endif
}
`;
}
