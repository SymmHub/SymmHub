/**
 * vdp_step_scalar.glsl.mjs
 *
 * Plain single-field Van der Pol / Duffing solver on primary RG32F buffer
 * holding (u, v) — zero TEXTURE_2D_ARRAY VRAM.
 *
 * RK2 uses one tiny 2D RG32F midpoint scratch buffer (`uMidBuffer`).
 * Semi-implicit Verlet uses only the primary RG32F ping-pong.
 *
 * Requires prior fragment: VDP_common (and simplexNoise for init).
 */

export const VDP_rk2Stage1Scalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSource, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSource, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, uGammaEff, uOmega, uSimTime);
    float a = c * st.y + f;
    vec2 mid = vdpClampState(st + 0.5 * dtEff * vec2(st.y, a));
    outValue = vec4(mid, 0.0, 1.0);
}
`;

export const VDP_rk2Stage2Scalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform sampler2D uMidBuffer;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st0 = texelFetch(uSource, I, 0).xy;
    vec2 stMid = texelFetch(uMidBuffer, I, 0).xy;
    vec2 lapMid = vdpLaplacianXY(uMidBuffer, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, false);

    float c = vdpDampCoeff(stMid.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(stMid.x, lapMid.x, lapMid.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, stMid.x, uGammaEff, uOmega, uSimTime + 0.5 * uDeltaT);
    float a = c * stMid.y + f;
    vec2 next = vdpClampState(st0 + dtEff * vec2(stMid.y, a));
    outValue = vec4(next, 0.0, 1.0);
}
`;

export const VDP_verletKickDriftScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSource, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSource, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, uGammaEff, uOmega, uSimTime);
    float vHalf = vdpVerletKick1(st.y, f, c, 0.5 * dtEff);
    float uNext = st.x + dtEff * vHalf;
    outValue = vec4(vdpClampState(vec2(uNext, vHalf)), 0.0, 1.0);
}
`;

export const VDP_verletKickScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform int   uModel;
uniform float uD;
uniform float uVDiff;
uniform float uMuVdp;
uniform float uDelta;
uniform float uAlpha;
uniform float uBeta;
uniform float uGammaEff;
uniform float uOmega;
uniform float uSimTime;
uniform float uDeltaT;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec2 st = texelFetch(uSource, I, 0).xy;
    vec2 lap = vdpLaplacianXY(uSource, I, uUseLaplas9);
    float mu2 = vdpEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = vdpEvalDtEff(mu2, uUseLaplas9, uD, uVDiff, uModel, uMuVdp, uDelta, uDeltaT, true);

    float c = vdpDampCoeff(st.x, uModel, uMuVdp, uDelta);
    float f = vdpForceNoDamp(st.x, lap.x, lap.y, uD, uVDiff, mu2, uModel, uAlpha, uBeta, 0.0, st.x, uGammaEff, uOmega, uSimTime + uDeltaT);
    float vNext = vdpVerletKick2(st.y, f, c, 0.5 * dtEff);
    outValue = vec4(vdpClampState(vec2(st.x, vNext)), 0.0, 1.0);
}
`;

export const VDP_splatScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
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
    vec2 cur = texelFetch(uSource, I, 0).xy;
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

export const VDP_initScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uInitMode;     // 0=noise, 1=spiral, 2=kinks, 3=ring waves, 4=patches, 5=clear
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uAmplitude;
uniform float uSeed;

vec2 vdpSeedPair(vec2 pnt, float seed, int mode) {
    vec2 dp = pnt - uDomainCenter;
    float r = length(dp) / max(uDomainRadius, 1e-4);
    float ang = atan(dp.y, dp.x);
    float cs = max(0.05, uNoiseCell);
    vec2 sOff = vec2(seed * 13.73, seed * 7.19);
    float n1 = snoise(pnt / cs + sOff);
    float n2 = snoise(pnt / cs - sOff.yx + vec2(5.3, -3.1));

    if (mode == 5) {
        return vec2(0.0);
    }
    if (mode == 1) {
        // Rotating spiral initial phase: u = A*cos(theta - k*r), v = A*sin(...)
        float phase = ang - 4.2 * r + 0.55 * n1;
        float env = smoothstep(1.9, 0.15, r);
        return uAmplitude * env * vec2(cos(phase), sin(phase));
    }
    if (mode == 2) {
        // Double-well domain wall kinks with gentle velocity kick
        float w = tanh(4.5 * n1);
        return uAmplitude * vec2(w, 0.35 * n2);
    }
    if (mode == 3) {
        // Concentric target ring waves
        float ph = 7.5 * r + 0.3 * n1;
        return uAmplitude * vec2(cos(ph), -sin(ph));
    }
    if (mode == 4) {
        // Sharp localized oscillator patches
        float d1 = length(dp - uDomainRadius * vec2(0.28 * cos(seed), 0.28 * sin(seed)));
        float d2 = length(dp + uDomainRadius * vec2(0.28 * cos(seed + 1.1), 0.28 * sin(seed + 1.1)));
        float g1 = exp(-d1 * d1 / max(0.01, uDomainRadius * uDomainRadius * 0.16));
        float g2 = exp(-d2 * d2 / max(0.01, uDomainRadius * uDomainRadius * 0.16));
        return uAmplitude * vec2(g1 - g2 + 0.15 * n1, 0.5 * (g1 + g2) * n2);
    }
    // 0: smooth noise field
    return uAmplitude * vec2(n1, 0.65 * n2);
}

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 st = vdpSeedPair(pnt, uSeed, uInitMode);
    outValue = vec4(st, 0.0, 1.0);
}
`;
