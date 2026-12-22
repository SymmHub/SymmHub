/**
 * gs_phase_twist.glsl.mjs
 *
 * Family 4: Compact 1-Buffer Signed Z_2, Complex Z_N Phase-Twist, and
 * Non-Abelian Dihedral D_N (including *632 S_3 ~= D_3!) Gray-Scott shaders.
 *
 * Buffer layout (`uPhaseBuffer`, single RGBA32F/RGBA16F ping-pong texture):
 *   .r = U      (real substrate, rest state 1.0)
 *   .g = Re(Z)  (real part of complex activator, rest state 0.0)
 *   .b = Im(Z)  (imag part of complex activator, rest state 0.0)
 *   .a = 1.0
 *
 * Governing equations:
 *   dU/dt = D_u * Delta_g U - U * |Z|^2 + F * (1 - U)
 *   dZ/dt = (D_v + i*alpha_v) * Delta_g Z + U * |Z| * Z
 *           - (F + k - i*omega) * Z + i*beta_v * |Z|^2 * Z
 *           + gamma * conj(Z)^(N-1) / (eps^2 + |Z|^2)^((N-2)/2)
 *
 * Symmetries:
 *   - Exact reduction to classical Gray-Scott when Z = V * e^{i*theta_0} and
 *     alpha_v = beta_v = omega = gamma = 0.
 *   - Exact signed Z_2 Gray-Scott (U|V|V) when N = 2 and Im(Z) = 0.
 *   - Cyclic Z_N (alpha_v, beta_v, omega allowed) AND Dihedral D_N (incl. S_3:
 *     alpha_v = beta_v = omega = 0, real gamma -> exact conjugation equivariance!).
 */

export const GS_stepPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uPhaseBuffer;
uniform float deltaT;
uniform float feedCoeff;
uniform float killCoeff;
uniform float feedGradient;
uniform float killGradient;
uniform float DiffR;
uniform float DiffG;
uniform bool  useLaplas9;
uniform bool  useHMetric;
uniform float HMetricScale;
uniform bool  uUseOrbifoldMetric;

uniform int   uResonanceOrder;   // N >= 2
uniform float uResonanceAmp;     // gamma (scaled to O(F+k), e.g. 0.005..0.03)
uniform float uResonanceEps;     // regularization floor (> 0)
uniform float uAlphaDisp;        // dispersive diffusion (0 for dihedral D_N)
uniform float uBetaDisp;         // nonlinear phase dispersion (0 for dihedral D_N)
uniform float uDetuning;         // linear phase rotation omega (0 for dihedral D_N)

uniform bool  useBoundary;
uniform float boundaryR;
uniform float boundaryG;
uniform bool  useDisk;
uniform float diskX;
uniform float diskY;
uniform float diskR;

vec2 gsResonantForcing(vec2 z, int n, float eps) {
    if (n < 2) return vec2(0.0);
    vec2 conjZ = vec2(z.x, -z.y);
    vec2 p = vec2(1.0, 0.0);
    for (int m = 1; m < 24; m++) {
        if (m >= n) break;
        p = vec2(p.x * conjZ.x - p.y * conjZ.y, p.x * conjZ.y + p.y * conjZ.x);
    }
    if (n == 2) return p;
    float e = max(eps, 1e-4);
    float denom = pow(e * e + dot(z, z), 0.5 * float(n - 2));
    return p / max(denom, 1e-6);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uPhaseBuffer, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = (x - 1 + w) % w;
    int r = (x + 1) % w;
    int u = (y - 1 + h) % h;
    int d = (y + 1) % h;

    vec3 c0 = texelFetch(uPhaseBuffer, ivec2(x, y), 0).rgb;
    vec3 p0 = texelFetch(uPhaseBuffer, ivec2(l, y), 0).rgb
            + texelFetch(uPhaseBuffer, ivec2(r, y), 0).rgb
            + texelFetch(uPhaseBuffer, ivec2(x, u), 0).rgb
            + texelFetch(uPhaseBuffer, ivec2(x, d), 0).rgb;
    vec3 lap;
    if (useLaplas9) {
        vec3 pp = texelFetch(uPhaseBuffer, ivec2(r, u), 0).rgb
                + texelFetch(uPhaseBuffer, ivec2(l, d), 0).rgb
                + texelFetch(uPhaseBuffer, ivec2(r, d), 0).rgb
                + texelFetch(uPhaseBuffer, ivec2(l, u), 0).rgb;
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c0;
    } else {
        lap = p0 - 4.0 * c0;
    }

    float dt = deltaT;
    float dEff = max(DiffR, sqrt(DiffG * DiffG + uAlphaDisp * uAlphaDisp));
    float factor = gsEvalDiffusionFactor(vUv, uUseOrbifoldMetric, useHMetric, HMetricScale, useLaplas9, dEff, dt);

    float cU = c0.x;
    vec2 z = c0.yz;
    float z2 = dot(z, z);
    float amp = sqrt(z2);

    float feed = feedCoeff + feedGradient * vUv.y;
    float kill = killCoeff + killGradient * vUv.x;

    float nextU = clamp(cU + dt * (DiffR * factor * lap.x - cU * z2 + feed * (1.0 - cU)), 0.0, 1.5);

    vec2 lapZ = lap.yz;
    vec2 diffZ = (DiffG * factor) * lapZ + (uAlphaDisp * factor) * vec2(-lapZ.y, lapZ.x);
    vec2 reactZ = cU * amp * z - (feed + kill) * z;
    vec2 dispZ = (uDetuning + uBetaDisp * z2) * vec2(-z.y, z.x);
    vec2 resZ = (uResonanceOrder >= 2 && abs(uResonanceAmp) > 1e-6)
        ? (uResonanceAmp * gsResonantForcing(z, uResonanceOrder, uResonanceEps))
        : vec2(0.0);

    vec2 nextZ = z + dt * (diffZ + reactZ + dispZ + resZ);
    float mag2 = dot(nextZ, nextZ);
    if (mag2 > 4.0) nextZ *= inversesqrt(mag2) * 2.0;

    if (useBoundary) {
        vec2 dd = 1.0 / vec2(D);
        float m = gsBoxMask(dd, vec2(1.0) - dd, vUv);
        nextU = mix(boundaryR, nextU, m);
        nextZ = mix(vec2(0.0), nextZ, m);
    }
    if (useDisk) {
        float sd = sdDisk(vUv, vec2(diskX, diskY), diskR);
        float dx = 1.0 / float(w);
        float m = smoothstep(-dx, dx, sd);
        nextU = mix(boundaryR, nextU, m);
        nextZ = mix(vec2(0.0), nextZ, m);
    }

    outValue = vec4(nextU, nextZ.x, nextZ.y, 1.0);
}
`;

export const GS_symPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D        uPhaseBuffer;
uniform highp sampler2D  uFoldGeom;
uniform highp usampler2D uFoldPerm;
uniform int   uTwistOrder;
uniform bool  uAllowDihedral;
uniform float uSymMix;

vec2 gsApplyInvTwist(vec2 z, uvec4 invPerm, int order, bool allowDihedral) {
    if (order < 2) return z;
    uint s = get_perm_val(invPerm, 0u);
    bool isRefl = false;
    if (allowDihedral && order >= 3) {
        uint p1 = get_perm_val(invPerm, 1u);
        uint diff = (p1 + uint(order) - s) % uint(order);
        isRefl = (diff == uint(order - 1));
    }
    if (isRefl) {
        // invPerm = (s, -1) -> forward perm is (+s, -1): Z -> exp(+i 2pi s/N) conj(Z)
        float ang = 6.283185307179586 * float(s) / float(order);
        float cs = cos(ang), sn = sin(ang);
        vec2 zc = vec2(z.x, -z.y);
        return vec2(zc.x * cs - zc.y * sn, zc.x * sn + zc.y * cs);
    }
    // invPerm = (s, +1) -> forward perm is (-s, +1): Z -> exp(-i 2pi s/N) Z
    float ang = -6.283185307179586 * float(s) / float(order);
    float cs = cos(ang), sn = sin(ang);
    return vec2(z.x * cs - z.y * sn, z.x * sn + z.y * cs);
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uPhaseBuffer, I, 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    // Strictly inside F -> untouched (zero interior blur)
    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = origVal;
        return;
    }

    // Unreachable outside domain -> rest state (U = 1, Z = 0)
    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(1.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }

    vec4 symVal = gsSample(uPhaseBuffer, fg.xy);
    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    vec2 zTwisted = gsApplyInvTwist(symVal.yz, invPerm, uTwistOrder, uAllowDihedral);
    outColor = mix(origVal, vec4(symVal.x, zTwisted.x, zTwisted.y, 1.0), uSymMix);
}
`;

export const GS_symPhaseTwistDirect =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uPhaseBuffer;
uniform sampler2D uGroupData;
uniform uint  uPermSize;
uniform bool  uAllowDihedral;
uniform int   uIterations;
uniform float uSymMix;

uvec4 gsPhaseInvertPerm(uvec4 perm, uint n) {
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

vec2 gsApplyInvTwistDirect(vec2 z, uvec4 invPerm, int order, bool allowDihedral) {
    if (order < 2) return z;
    uint s = get_perm_val(invPerm, 0u);
    bool isRefl = false;
    if (allowDihedral && order >= 3) {
        uint p1 = get_perm_val(invPerm, 1u);
        uint diff = (p1 + uint(order) - s) % uint(order);
        isRefl = (diff == uint(order - 1));
    }
    if (isRefl) {
        float ang = 6.283185307179586 * float(s) / float(order);
        float cs = cos(ang), sn = sin(ang);
        vec2 zc = vec2(z.x, -z.y);
        return vec2(zc.x * cs - zc.y * sn, zc.x * sn + zc.y * cs);
    }
    float ang = -6.283185307179586 * float(s) / float(order);
    float cs = cos(ang), sn = sin(ang);
    return vec2(z.x * cs - z.y * sn, z.x * sn + z.y * cs);
}

void main() {
    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);
    vec4 origVal = texelFetch(uPhaseBuffer, ivec2(gl_FragCoord.xy), 0);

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
        outColor = origVal;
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
        outColor = mix(origVal, vec4(1.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }
    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = mix(origVal, vec4(1.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }
    vec4 symVal = gsSample(uPhaseBuffer, uv0);
    uvec4 invPerm = gsPhaseInvertPerm(currentPerm, uPermSize);
    vec2 zTwisted = gsApplyInvTwistDirect(symVal.yz, invPerm, int(uPermSize), uAllowDihedral);
    outColor = mix(origVal, vec4(symVal.x, zTwisted.x, zTwisted.y, 1.0), uSymMix);
}
`;

export const GS_initPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float strength = 0.0;
    int winner = gsEvalInitWinner(pnt, strength);
    if (winner < 0 || strength <= 0.0) {
        outValue = vec4(1.0, 0.0, 0.0, 1.0);
        return;
    }
    float u = (strength > 0.02) ? mix(1.0, 0.5, clamp(strength / 0.25, 0.0, 1.0)) : 1.0;
    float ang = 6.283185307179586 * float(winner) / float(max(2, uLayerCount));
    outValue = vec4(u, strength * cos(ang), strength * sin(ang), 1.0);
}
`;

export const GS_splatPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uPhaseBuffer;
uniform vec2  uPoint;
uniform float uRadius;
uniform float uStrength;
uniform float uBrushU;
uniform vec2  uBrushZ;
uniform bool  uEraseMode;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uPhaseBuffer, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldVal;
        return;
    }
    float amt = clamp(w * uStrength, 0.0, 1.0);
    float targetU = uEraseMode ? 1.0 : uBrushU;
    vec2 targetZ = uEraseMode ? vec2(0.0) : uBrushZ;
    float nextU = mix(oldVal.x, targetU, amt);
    vec2 nextZ = mix(oldVal.yz, targetZ, amt);
    outValue = vec4(nextU, nextZ.x, nextZ.y, 1.0);
}
`;

export const GS_previewPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uPhaseBuffer;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec3 v = texelFetch(uPhaseBuffer, I, 0).rgb;
    float amp = length(v.yz);
    outValue = vec4(v.x, amp, 0.0, 1.0);
}
`;

export const GS_diagnosticsPhaseTwist =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uPhaseBuffer;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec3 v = texelFetch(uPhaseBuffer, I, 0).rgb;
    float amp = length(v.yz);
    float phase01 = (amp > 1e-6) ? fract(atan(v.z, v.y) * 0.15915494309189535) : 0.0;
    outValue = vec4(amp, phase01, 0.0, 1.0);
}
`;
