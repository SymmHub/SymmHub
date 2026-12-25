/**
 * vdp_step_signed_z2.glsl.mjs
 *
 * Compact 1-buffer signed Z_2 mode (zero TEXTURE_2D_ARRAY) for Van der Pol
 * and unforced Duffing oscillators.
 *
 * Buffer layout (RGBA32F / RGBA16F):
 *   At rest:    .xy = (u, v), .zw = (0.0, 1.0)
 *   During RK2: .xy = (u_n, v_n), .zw = (u_mid, v_mid)
 *
 * Symmetry:
 *   - Strictly odd under (u, v) -> (-u, -v) across index-2 walls.
 *   - External forcing gamma is STRICTLY gated to 0.0 inside every shader
 *     (defense-in-depth alongside JS worker gating) because gamma*cos(omega*t)
 *     breaks single-field odd parity.
 *   - Fold shaders preserve exact sub-pixel uv0 and apply 0.5 damping on
 *     near-wall halo texels (fg.w > 2.5) for monotone convergence.
 *
 * Requires prior fragment: VDP_common (and permutations24 / inversiveSampler for sym).
 */

export const VDP_rk2Stage1SignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSignedBuffer, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSignedBuffer, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    // gammaEff strictly 0.0 in signed-z2 mode
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, 0.0, 1.0, uSimTime);
    float a = c * st.y + f;
    vec2 mid = vdpClampState(st + 0.5 * dtEff * vec2(st.y, a));
    outValue = vec4(st, mid);
}
`;

export const VDP_rk2Stage2SignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 raw = texelFetch(uSignedBuffer, I, 0);
    vec2 st0 = raw.xy;
    vec2 stMid = raw.zw;
    vec2 lapMid = vdpLaplacianZW(uSignedBuffer, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);

    float c = vdpDampCoeff(stMid.x, uModel, uMuVdp, uDelta);
    // gammaEff strictly 0.0 in signed-z2 mode
    float f = vdpForceNoDamp(stMid.x, lapMid.x, lapMid.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, stMid.x, 0.0, 1.0, uSimTime + 0.5 * uDeltaT);
    float a = c * stMid.y + f;
    vec2 next = vdpClampState(st0 + dtEff * vec2(stMid.y, a));
    outValue = vec4(next, 0.0, 1.0);
}
`;

export const VDP_verletKickDriftSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSignedBuffer, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSignedBuffer, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, 0.0, 1.0, uSimTime);
    float vHalf = vdpVerletKick1(st.y, f, c, 0.5 * dtEff);
    float uNext = st.x + dtEff * vHalf;
    outValue = vec4(vdpClampState(vec2(uNext, vHalf)), 0.0, 1.0);
}
`;

export const VDP_verletKickSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSignedBuffer, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSignedBuffer, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, 0.0, 1.0, uSimTime + uDeltaT);
    float vNext = vdpVerletKick2(st.y, f, c, 0.5 * dtEff);
    outValue = vec4(vdpClampState(vec2(st.x, vNext)), 0.0, 1.0);
}
`;

export const VDP_symSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D        uSignedBuffer;
uniform highp sampler2D  uFoldGeom;
uniform highp usampler2D uFoldPerm;
uniform float uSymMix;
uniform bool  uFoldMid;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uSignedBuffer, I, 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = uFoldMid ? origVal : vec4(origVal.xy, 0.0, 1.0);
        return;
    }

    if (fg.w < 0.5) {
        vec4 zero = uFoldMid ? vec4(0.0) : vec4(0.0, 0.0, 0.0, 1.0);
        outColor = mix(origVal, zero, uSymMix);
        return;
    }

    vec4 symVal = vdpSample(uSignedBuffer, fg.xy);
    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    float sgn = (get_perm_val(invPerm, 0u) == 1u) ? -1.0 : 1.0;
    vec4 target = uFoldMid
        ? vec4(sgn * symVal.xy, sgn * symVal.zw)
        : vec4(sgn * symVal.xy, 0.0, 1.0);
    float mixW = (fg.w > 2.5) ? (0.5 * uSymMix) : uSymMix;
    outColor = mix(origVal, target, mixW);
}
`;

export const VDP_symSignedZ2Direct =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSignedBuffer;
uniform sampler2D uGroupData;
uniform uint  uPermSize;
uniform int   uIterations;
uniform float uSymMix;
uniform bool  uFoldMid;

uvec4 vdpZ2InvertPerm(uvec4 perm, uint n) {
    uvec4 inv = uvec4(0u);
    for (uint c = 0u; c < uint(MAX_COLORS_COUNT); c++) {
        if (c >= n) break;
        uint j = get_perm_val(perm, c);
        uint comp = j / 6u;
        uint bits = c << ((j - comp * 6u) * 5u);
        if (comp == 0u)      inv.x |= bits;
        else if (comp == 1u) inv.y |= bits;
        else if (comp == 2u) inv.z |= bits;
        else                 inv.w |= bits;
    }
    return inv;
}

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uSignedBuffer, ivec2(gl_FragCoord.xy), 0);

    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            break;
        }
    }
    if (alreadyInside) {
        outColor = uFoldMid ? origVal : vec4(origVal.xy, 0.0, 1.0);
        return;
    }

    uvec4 currentPerm = perm_identity(uPermSize);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainSamplerPerm24(
        pnt, uGroupData, 0, uPermSize, currentPerm, false,
        inDomain, refcount, scale, uIterations
    );

    if (inDomain == 0) {
        vec4 zero = uFoldMid ? vec4(0.0) : vec4(0.0, 0.0, 0.0, 1.0);
        outColor = mix(origVal, zero, uSymMix);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        vec4 zero = uFoldMid ? vec4(0.0) : vec4(0.0, 0.0, 0.0, 1.0);
        outColor = mix(origVal, zero, uSymMix);
        return;
    }

    vec2 texel = 1.0 / vec2(textureSize(uSignedBuffer, 0));
    vec2 st = uv0 / texel - vec2(0.5);
    vec2 i0 = floor(st);
    bool allInside = true;
    for (int dy = 0; dy <= 1; dy++) {
        for (int dx = 0; dx <= 1; dx++) {
            vec2 tc = (i0 + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
            if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) {
                allInside = false;
                continue;
            }
            vec3 tp = vec3(tc * 2.0 - vec2(1.0), 0.0);
            for (int g = 0; g < domainSize; g++) {
                iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
                if (iDistance(sp, tp) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, tp)) {
                    allInside = false;
                    break;
                }
            }
        }
    }

    uvec4 invPerm = vdpZ2InvertPerm(currentPerm, uPermSize);
    float sgn = (get_perm_val(invPerm, 0u) == 1u) ? -1.0 : 1.0;
    vec4 symVal = vdpSample(uSignedBuffer, uv0);
    vec4 target = uFoldMid
        ? vec4(sgn * symVal.xy, sgn * symVal.zw)
        : vec4(sgn * symVal.xy, 0.0, 1.0);
    float mixW = allInside ? uSymMix : (0.5 * uSymMix);
    outColor = mix(origVal, target, mixW);
}
`;

export const VDP_splatSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform vec2  uPoint;
uniform float uRadius;
uniform float uStrength;
uniform float uTargetU;
uniform float uTargetV;
uniform bool  uPaintU;
uniform bool  uPaintV;
uniform bool  uErase;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 cur = texelFetch(uSignedBuffer, I, 0).xy;
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.5) * smoothstep(2.0, 0.45, s);
    if (w <= 1e-5) {
        outValue = vec4(cur, 0.0, 1.0);
        return;
    }
    float k = clamp(w * uStrength, 0.0, 1.0);
    float u = cur.x;
    float v = cur.y;
    if (uErase) {
        u = mix(u, 0.0, k);
        v = mix(v, 0.0, k);
    } else {
        if (uPaintU) u = mix(u, uTargetU, k);
        if (uPaintV) v = mix(v, uTargetV, k);
    }
    outValue = vec4(clamp(u, -8.0, 8.0), clamp(v, -24.0, 24.0), 0.0, 1.0);
}
`;

export const VDP_previewSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;

void main() {
    vec2 st = texelFetch(uSignedBuffer, ivec2(gl_FragCoord.xy), 0).xy;
    outValue = vec4(st.x, length(st), 0.0, 1.0);
}
`;
