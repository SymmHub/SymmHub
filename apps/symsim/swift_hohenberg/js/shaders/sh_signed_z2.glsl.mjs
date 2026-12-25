/**
 * sh_signed_z2.glsl.mjs
 *
 * Compact 1-buffer signed Z_2 Swift-Hohenberg / PFC / Lifshitz-Petrich
 * (colorMode === 'signed-z2', b == 0 strictly enforced so u -> -u is exact):
 *
 * Buffer layout (single ping-pong RGBA32F/RGBA16F texture, ZERO TEXTURE_2D_ARRAY):
 *   .r = u    (signed real order parameter)
 *   .g = 0.0  (exact imaginary zero -> complexPhaseTwist renders crisp Z_2 counter-change)
 *   .b = w    (intermediate Helmholtz or PFC chemical potential scratch)
 *   .a = 1.0
 *
 * Across odd color-swapping walls (invPerm[0] == 1), BOTH u and w flip sign:
 *   (u(p), 0, w(p), 1) = (-u(g(p)), 0, -w(g(p)), 1)
 */

export const SH_opSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform float uK2;
uniform bool  uFromR;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSignedBuffer, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 cur = texelFetch(uSignedBuffer, ivec2(x, y), 0);
    float c = uFromR ? cur.r : cur.b;
    float p0 = uFromR
        ? (texelFetch(uSignedBuffer, ivec2(l, y), 0).r
         + texelFetch(uSignedBuffer, ivec2(r, y), 0).r
         + texelFetch(uSignedBuffer, ivec2(x, u), 0).r
         + texelFetch(uSignedBuffer, ivec2(x, d), 0).r)
        : (texelFetch(uSignedBuffer, ivec2(l, y), 0).b
         + texelFetch(uSignedBuffer, ivec2(r, y), 0).b
         + texelFetch(uSignedBuffer, ivec2(x, u), 0).b
         + texelFetch(uSignedBuffer, ivec2(x, d), 0).b);
    float lap;
    if (uUseLaplas9) {
        float pp = uFromR
            ? (texelFetch(uSignedBuffer, ivec2(r, u), 0).r
             + texelFetch(uSignedBuffer, ivec2(l, d), 0).r
             + texelFetch(uSignedBuffer, ivec2(r, d), 0).r
             + texelFetch(uSignedBuffer, ivec2(l, u), 0).r)
            : (texelFetch(uSignedBuffer, ivec2(r, u), 0).b
             + texelFetch(uSignedBuffer, ivec2(l, d), 0).b
             + texelFetch(uSignedBuffer, ivec2(r, d), 0).b
             + texelFetch(uSignedBuffer, ivec2(l, u), 0).b);
        lap = 0.8 * p0 + 0.2 * pp - 4.0 * c;
    } else {
        lap = p0 - 4.0 * c;
    }

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    float res = clamp(uK2 * c + mu2 * lap, -256.0, 256.0);
    outValue = vec4(cur.r, 0.0, res, 1.0);
}
`;

export const SH_stepSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform float uK2;
uniform float uOpScale;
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
    ivec2 D = textureSize(uSignedBuffer, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 cur = texelFetch(uSignedBuffer, ivec2(x, y), 0);
    float p0 = texelFetch(uSignedBuffer, ivec2(l, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(r, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, u), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, d), 0).b;
    float lapW;
    if (uUseLaplas9) {
        float pp = texelFetch(uSignedBuffer, ivec2(r, u), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(r, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, u), 0).b;
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * cur.b;
    } else {
        lapW = p0 - 4.0 * cur.b;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    float opU = uOpScale * (uK2 * cur.b + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, 0.0, 0.0, false, uUseLP, uLpC, uDeltaT);

    // Strictly odd under u -> -u (b is locked to 0.0 in signed Z_2 mode)
    float uk = cur.r;
    float rhs = rLoc * uk - opU - uk * uk * uk;
    float nextU = clamp(uk + dtEff * rhs, -4.0, 4.0);
    outValue = vec4(nextU, 0.0, cur.b, 1.0);
}
`;

export const SH_pfcMuSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform float uR;
uniform float uK2;
uniform float uOpScale;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform int   uRModMode;
uniform float uRModAmp;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSignedBuffer, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 cur = texelFetch(uSignedBuffer, ivec2(x, y), 0);
    float p0 = texelFetch(uSignedBuffer, ivec2(l, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(r, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, u), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, d), 0).b;
    float lapW;
    if (uUseLaplas9) {
        float pp = texelFetch(uSignedBuffer, ivec2(r, u), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(r, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, u), 0).b;
        lapW = 0.8 * p0 + 0.2 * pp - 4.0 * cur.b;
    } else {
        lapW = p0 - 4.0 * cur.b;
    }

    float mu = uUseOrbifoldMetric ? shEvalMuFromPnt(vUv * 2.0 - vec2(1.0)) : 1.0;
    float mu2 = mu * mu;
    float opU = uOpScale * (uK2 * cur.b + mu2 * lapW);
    float rLoc = shEvalRMod(vUv, mu, uR, uRModMode, uRModAmp, uDomainCenter, uDomainRadius);
    float uk = cur.r;
    // Strictly odd chemical potential (b locked to 0.0)
    float muChem = clamp(-rLoc * uk + opU + uk * uk * uk, -64.0, 64.0);
    outValue = vec4(uk, 0.0, muChem, 1.0);
}
`;

export const SH_pfcStepSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform float uDeltaT;
uniform float uR;
uniform float uK0;
uniform bool  uUseLP;
uniform float uLpC;
uniform bool  uUseLaplas9;
uniform bool  uUseOrbifoldMetric;
uniform float uRModAmp;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    ivec2 D = textureSize(uSignedBuffer, 0);
    int w = D.x, h = D.y;
    int x = I.x, y = I.y;
    int l = max(0, x - 1);
    int r = min(w - 1, x + 1);
    int u = max(0, y - 1);
    int d = min(h - 1, y + 1);

    vec4 cur = texelFetch(uSignedBuffer, ivec2(x, y), 0);
    float p0 = texelFetch(uSignedBuffer, ivec2(l, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(r, y), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, u), 0).b
             + texelFetch(uSignedBuffer, ivec2(x, d), 0).b;
    float lapMu;
    if (uUseLaplas9) {
        float pp = texelFetch(uSignedBuffer, ivec2(r, u), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(r, d), 0).b
                 + texelFetch(uSignedBuffer, ivec2(l, u), 0).b;
        lapMu = 0.8 * p0 + 0.2 * pp - 4.0 * cur.b;
    } else {
        lapMu = p0 - 4.0 * cur.b;
    }

    float mu2 = shEvalMu2(vUv, uUseOrbifoldMetric);
    float dtEff = shEvalDtEff(mu2, uUseLaplas9, uK0, uR, uRModAmp, 0.0, 0.0, true, uUseLP, uLpC, uDeltaT);
    float nextU = clamp(cur.r + (dtEff * mu2) * lapMu, -4.0, 4.0);
    outValue = vec4(nextU, 0.0, cur.b, 1.0);
}
`;

export const SH_symSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D        uSignedBuffer;
uniform highp sampler2D  uFoldGeom;
uniform highp usampler2D uFoldPerm;
uniform float uSymMix;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uSignedBuffer, I, 0);
    vec4 fg = texelFetch(uFoldGeom, I, 0);

    if (fg.w > 0.5 && fg.w < 1.5) {
        outColor = vec4(origVal.r, 0.0, origVal.b, 1.0);
        return;
    }

    if (fg.w < 0.5) {
        outColor = mix(origVal, vec4(0.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }

    vec4 symVal = shSample(uSignedBuffer, fg.xy);
    uvec4 invPerm = texelFetch(uFoldPerm, I, 0);
    float sgn = (get_perm_val(invPerm, 0u) == 1u) ? -1.0 : 1.0;
    vec4 target = vec4(sgn * symVal.r, 0.0, sgn * symVal.b, 1.0);
    outColor = mix(origVal, target, uSymMix);
}
`;

export const SH_symSignedZ2Direct =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSignedBuffer;
uniform sampler2D uGroupData;
uniform uint  uPermSize;
uniform int   uIterations;
uniform float uSymMix;

uvec4 shZ2InvertPerm(uvec4 perm, uint n) {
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
        outColor = vec4(origVal.r, 0.0, origVal.b, 1.0);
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
        outColor = mix(origVal, vec4(0.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }
    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = mix(origVal, vec4(0.0, 0.0, 0.0, 1.0), uSymMix);
        return;
    }

    vec2 texel = 1.0 / vec2(textureSize(uSignedBuffer, 0));
    vec2 bestUv = uv0;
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
    if (!allInside) {
        vec2 baseI = floor(uv0 / texel);
        float bestD2 = 1e9;
        bool found = false;
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                vec2 tc = (baseI + vec2(float(dx) + 0.5, float(dy) + 0.5)) * texel;
                if (tc.x < 0.0 || tc.x > 1.0 || tc.y < 0.0 || tc.y > 1.0) continue;
                vec3 tp = vec3(tc * 2.0 - vec2(1.0), 0.0);
                bool inside = true;
                for (int g = 0; g < domainSize; g++) {
                    iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
                    if (iDistance(sp, tp) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, tp)) {
                        inside = false;
                        break;
                    }
                }
                if (inside) {
                    vec2 diff = tc - uv0;
                    float d2 = dot(diff, diff);
                    if (d2 < bestD2) { bestD2 = d2; bestUv = tc; found = true; }
                }
            }
        }
        if (!found) {
            outColor = mix(origVal, vec4(0.0, 0.0, 0.0, 1.0), uSymMix);
            return;
        }
    }

    vec4 symVal = shSample(uSignedBuffer, bestUv);
    uvec4 invPerm = shZ2InvertPerm(currentPerm, uPermSize);
    float sgn = (get_perm_val(invPerm, 0u) == 1u) ? -1.0 : 1.0;
    vec4 target = vec4(sgn * symVal.r, 0.0, sgn * symVal.b, 1.0);
    outColor = mix(origVal, target, uSymMix);
}
`;

export const SH_splatSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;
uniform vec2  uPoint;
uniform float uRadius;
uniform float uStrength;
uniform float uBrushVal;   // signed target (+A or -A)
uniform bool  uEraseMode;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uSignedBuffer, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = vec4(oldVal.r, 0.0, oldVal.b, 1.0);
        return;
    }
    float target = uEraseMode ? 0.0 : uBrushVal;
    float nextU = mix(oldVal.r, target, clamp(w * uStrength, 0.0, 1.0));
    outValue = vec4(clamp(nextU, -4.0, 4.0), 0.0, oldVal.b, 1.0);
}
`;

export const SH_previewSignedZ2 =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSignedBuffer;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    float u = texelFetch(uSignedBuffer, I, 0).r;
    outValue = vec4(u, abs(u), 0.0, 1.0);
}
`;
