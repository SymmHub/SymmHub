/**
 * complexColorLayers.glsl.mjs
 *
 * Infinite-plane subgroup color-symmetric complex-to-ink compositor for
 * multi-component Coupled Complex Ginzburg-Landau (and other complex PDEs).
 *
 * Samples N separated complex fields A_0, ..., A_{N-1} (2 <= N <= 24) packed
 * 2 complex fields per RGBA slice into a WebGL2 sampler2DArray (depth = ceil(N / 2),
 * .xy = A_{2s}, .zw = A_{2s+1}), reads (q0, perm) from the shared Fold G-Buffer
 * (FoldBuffer.ensurePerm24 — deduplicated with Color Tiles), maps stored layer j
 * to screen palette color c = swap(perm[j], uPlacement), extracts a strictly
 * S_N-equivariant wave intensity w_j = f(A_j), and composites using commutative
 * ink formulas:
 *   Wave extractors (uWaveMode):
 *     0 = wave crest   : 0.5 * (|A| + Re(e^{i*phi0} A))
 *     1 = wave bands   : |A| * (0.5 + 0.5 * cos(m * arg(A) + phi0))
 *     2 = amplitude    : |A|
 *     3 = phase-shaded : territory color weighted by |A|^2, shaded by phase cos
 *   Ink modes (uInkMode):
 *     0 = light (additive glow with soft shoulder over dark/transparent bg)
 *     1 = mix   (weighted smooth ink mix)
 *     2 = print (subtractive multiplicative pigment over paper)
 */

export const complexColorLayers =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uDataSource;

uniform bool             uUseFoldBuf;
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;

uniform highp sampler2DArray uComplexLayers;
uniform int   uLayerCount;    // N in [2, 24]
uniform int   uSliceCount;    // ceil(N / 2) in [1, 12]
uniform int   uPlacement;
uniform int   uInkMode;
uniform int   uWaveMode;
uniform float uPhaseOffset;   // radians
uniform float uWaveFreq;      // harmonic multiplier m >= 1
uniform float uWaveGain;      // intensity scale
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

#define COMPLEX_INK_LIGHT 0
#define COMPLEX_INK_MIX   1
#define COMPLEX_INK_PRINT 2

#define COMPLEX_WAVE_CREST        0
#define COMPLEX_WAVE_BANDS        1
#define COMPLEX_WAVE_AMPLITUDE    2
#define COMPLEX_WAVE_PHASE_SHADED 3

int complexSwap(int c) {
    return (c == 0) ? uPlacement : ((c == uPlacement) ? 0 : c);
}

vec4 sampleComplexSlice(vec2 uv, int slice, int interp) {
    float z = float(slice);
    if (interp == INTERP_BOX) {
        ivec2 sz = textureSize(uComplexLayers, 0).xy;
        ivec2 iq = clamp(ivec2(uv * vec2(sz)), ivec2(0), sz - ivec2(1));
        return texelFetch(uComplexLayers, ivec3(iq, slice), 0);
    }
    if (interp == INTERP_BIQUADRATIC) {
        vec2 res = vec2(textureSize(uComplexLayers, 0).xy);
        vec2 q = fract(uv * res);
        vec2 c = (q * (q - 1.0) + 0.5) / res;
        vec2 w0 = clamp(uv - c, vec2(0.0), vec2(1.0));
        vec2 w1 = clamp(uv + c, vec2(0.0), vec2(1.0));
        vec4 s = texture(uComplexLayers, vec3(w0.x, w0.y, z))
               + texture(uComplexLayers, vec3(w0.x, w1.y, z))
               + texture(uComplexLayers, vec3(w1.x, w1.y, z))
               + texture(uComplexLayers, vec3(w1.x, w0.y, z));
        return s * 0.25;
    }
    return texture(uComplexLayers, vec3(uv, z));
}

float evalComplexWaveDensity(vec2 z, out float amp2, out float shade) {
    amp2 = dot(z, z);
    float r = sqrt(amp2);
    if (r <= 1e-6) {
        shade = 0.5;
        return 0.0;
    }
    float phi = atan(z.y, z.x);
    float cPhase = cos(uWaveFreq * phi + uPhaseOffset);
    shade = 0.55 + 0.45 * cPhase;

    if (uWaveMode == COMPLEX_WAVE_AMPLITUDE) {
        return clamp(r * uWaveGain, 0.0, 1.0);
    }
    if (uWaveMode == COMPLEX_WAVE_BANDS) {
        return clamp(r * (0.5 + 0.5 * cPhase) * uWaveGain, 0.0, 1.0);
    }
    // COMPLEX_WAVE_CREST (and default)
    float cs = cos(uPhaseOffset);
    float sn = sin(uPhaseOffset);
    float reRot = z.x * cs - z.y * sn;
    return clamp(0.5 * (r + reRot) * uWaveGain, 0.0, 1.0);
}

vec4 compositeComplexLayers(vec2 uv, uvec4 perm) {
    vec3  lightSum  = vec3(0.0);
    vec3  mixSum    = vec3(0.0);
    float weightSum = 0.0;
    float oneMinusA = 1.0;
    vec3  printFilt = vec3(1.0);

    // Phase-shaded territory accumulators (strictly symmetric sums over j)
    vec3  terrColorSum = vec3(0.0);
    float terrWeight   = 0.0;

    for (int s = 0; s < 12; s++) {
        if (s >= uSliceCount) break;
        vec4 packed = sampleComplexSlice(uv, s, uInterpolation);
        int baseIdx = s * 2;
        for (int p = 0; p < 2; p++) {
            int j = baseIdx + p;
            if (j >= uLayerCount) break;
            int c = complexSwap(int(get_perm_val(perm, uint(j))));
            float alphaC = uLayerAlpha[c];
            if (alphaC <= 1e-5) continue;

            vec2 z = (p == 0) ? packed.xy : packed.zw;
            float amp2, shade;
            float dens = evalComplexWaveDensity(z, amp2, shade);
            vec3 ink = uLayerColors[c];

            if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
                float r = sqrt(amp2);
                float a = clamp(r * uWaveGain, 0.0, 1.0) * alphaC;
                if (a <= 1e-5) continue;
                float w = amp2 * alphaC;
                vec3 shadedInk = ink * shade;
                oneMinusA *= (1.0 - a);
                if (uInkMode == COMPLEX_INK_LIGHT) {
                    lightSum += a * shadedInk;
                } else if (uInkMode == COMPLEX_INK_MIX) {
                    terrColorSum += w * shadedInk;
                    terrWeight   += w;
                } else {
                    // Print: modulate pigment saturation/strength by wave shade
                    float pStrength = clamp(a * (0.35 + 0.65 * shade), 0.0, 1.0);
                    printFilt *= (vec3(1.0) - pStrength * (vec3(1.0) - ink));
                }
            } else {
                float a = dens * alphaC;
                if (a <= 1e-5) continue;
                oneMinusA *= (1.0 - a);

                if (uInkMode == COMPLEX_INK_LIGHT) {
                    lightSum += a * ink;
                } else if (uInkMode == COMPLEX_INK_MIX) {
                    mixSum += a * ink;
                    weightSum += a;
                } else {
                    printFilt *= (vec3(1.0) - a * (vec3(1.0) - ink));
                }
            }
        }
    }

    float cov = clamp(1.0 - oneMinusA, 0.0, 1.0);

    if (uInkMode == COMPLEX_INK_LIGHT) {
        vec3 rgb = lightSum / (vec3(1.0) + 0.25 * lightSum);
        return vec4(clamp(rgb, 0.0, 1.0), cov);
    }

    if (uInkMode == COMPLEX_INK_MIX) {
        vec3 avg = (uWaveMode == COMPLEX_WAVE_PHASE_SHADED)
            ? ((terrWeight > 1e-6) ? (terrColorSum / terrWeight) : vec3(0.0))
            : ((weightSum  > 1e-6) ? (mixSum / weightSum)        : vec3(0.0));
        if (uPaperColor.a > 0.001) {
            vec3 over = mix(uPaperColor.rgb, avg, cov);
            return vec4(over * uPaperColor.a, uPaperColor.a);
        }
        return vec4(avg * cov, cov);
    }

    // COMPLEX_INK_PRINT (subtractive multiplicative pigment)
    vec3 paperRgb = (uPaperColor.a > 0.001) ? uPaperColor.rgb : vec3(1.0);
    vec3 printed  = paperRgb * printFilt;
    if (uPaperColor.a > 0.001) {
        return vec4(printed * uPaperColor.a, uPaperColor.a);
    }
    return vec4(printed * cov, cov);
}

void main() {
    vec2 wp;
    uvec4 perm;

    if (uUseFoldBuf) {
        ivec2 pix = ivec2(gl_FragCoord.xy);
        vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
        if (fg.w < 0.5) {
            outColor = vec4(0.0);
            return;
        }
        wp = fg.xy;
        perm = texelFetch(uFoldPermBuf, pix, 0);
    } else {
        wp = vUv;
        perm = perm_identity(uint(uLayerCount));
    }

    vec4 paper = (uInkMode == COMPLEX_INK_LIGHT || uPaperColor.a <= 0.001)
        ? vec4(0.0)
        : vec4(uPaperColor.rgb * uPaperColor.a, uPaperColor.a);

    float bendScale;
    vec2 tc = bufBentCoord(cMul(uBufScale, (wp - uBufCenter)), bendScale);
    vec2 uv = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    float sdb = max(tc.x, tc.y) - 0.5;
    float blurWidth = max(u_pixelSize * 0.5, 1e-5);
    float mask = 1.0 - smoothstep(-blurWidth, blurWidth, sdb);
    if (mask <= 0.0) {
        outColor = applyImageChannel(paper, uDataSource) * (1.0 - uTransparency);
        return;
    }

    vec4 color = compositeComplexLayers(uv, perm);
    outColor = applyImageChannel(color * mask + paper * (1.0 - mask), uDataSource) * (1.0 - uTransparency);
}
`;

/**
 * complexPhaseTwist
 *
 * Infinite-plane 1-field Z_N phase-twisted CGLE renderer (Extension 2).
 * Samples a single complex RG32F field A(q0) at folded q0, applies the
 * exact cyclic character twist A(q) = exp(+i * 2*pi*perm[0]/N) * A(q0),
 * maps arg(A(q)) smoothly across uLayerColors[0..N-1], and modulates by
 * strictly Z_N-invariant wave density and ink mode (light / mix / print).
 */
export const complexPhaseTwist =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform vec2  uBufCenter;
uniform vec2  uBufScale;
uniform float uTransparency;
uniform int   uInterpolation;
uniform int   uDataSource;

uniform bool             uUseFoldBuf;
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;

uniform sampler2D uPhaseField;
uniform int   uLayerCount;    // cyclic/dihedral order N in [2, 24]
uniform int   uPhaseChannelOffset; // 0 = .xy (GL), 1 = .yz (Gray-Scott U, ReZ, ImZ)
uniform bool  uAllowDihedral; // true -> apply conjugation when perm is orientation-reversing in D_N
uniform int   uInkMode;
uniform int   uWaveMode;
uniform float uPhaseOffset;   // radians
uniform float uWaveFreq;      // harmonic multiplier m >= 1 (rounded to int for exact Z_N invariance)
uniform float uWaveGain;      // intensity scale
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

#define COMPLEX_INK_LIGHT 0
#define COMPLEX_INK_MIX   1
#define COMPLEX_INK_PRINT 2

#define COMPLEX_WAVE_CREST        0
#define COMPLEX_WAVE_BANDS        1
#define COMPLEX_WAVE_AMPLITUDE    2
#define COMPLEX_WAVE_PHASE_SHADED 3

vec2 pickPhaseVec(vec4 texel) {
    return (uPhaseChannelOffset == 1) ? texel.yz : texel.xy;
}

vec2 samplePhaseField(vec2 uv, int interp) {
    if (interp == INTERP_BOX) {
        ivec2 sz = textureSize(uPhaseField, 0);
        ivec2 iq = clamp(ivec2(uv * vec2(sz)), ivec2(0), sz - ivec2(1));
        return pickPhaseVec(texelFetch(uPhaseField, iq, 0));
    }
    if (interp == INTERP_BIQUADRATIC) {
        vec2 res = vec2(textureSize(uPhaseField, 0));
        vec2 q = fract(uv * res);
        vec2 c = (q * (q - 1.0) + 0.5) / res;
        vec2 w0 = clamp(uv - c, vec2(0.0), vec2(1.0));
        vec2 w1 = clamp(uv + c, vec2(0.0), vec2(1.0));
        vec2 s = pickPhaseVec(texture(uPhaseField, vec2(w0.x, w0.y)))
               + pickPhaseVec(texture(uPhaseField, vec2(w0.x, w1.y)))
               + pickPhaseVec(texture(uPhaseField, vec2(w1.x, w1.y)))
               + pickPhaseVec(texture(uPhaseField, vec2(w1.x, w0.y)));
        return s * 0.25;
    }
    return pickPhaseVec(texture(uPhaseField, uv));
}

vec4 shadePhaseTwist(vec2 uv, uvec4 perm) {
    int n = max(2, min(uLayerCount, MAX_COLORS_COUNT));
    vec2 z = samplePhaseField(uv, uInterpolation);
    uint shiftIdx = get_perm_val(perm, 0u);
    if (uAllowDihedral && n >= 3) {
        uint p1 = get_perm_val(perm, 1u);
        uint diff = (p1 + uint(n) - shiftIdx) % uint(n);
        if (diff == uint(n - 1)) {
            z.y = -z.y;
        }
    }
    float twistAng = 6.283185307179586 * float(shiftIdx) / float(n);
    float csT = cos(twistAng);
    float snT = sin(twistAng);
    vec2 zRot = vec2(z.x * csT - z.y * snT, z.x * snT + z.y * csT);

    float amp2 = dot(zRot, zRot);
    float r = sqrt(amp2);
    if (r <= 1e-6) {
        return (uInkMode == COMPLEX_INK_LIGHT || uPaperColor.a <= 0.001)
            ? vec4(0.0)
            : vec4(uPaperColor.rgb * uPaperColor.a, uPaperColor.a);
    }

    float phi = atan(zRot.y, zRot.x);
    float tNorm = fract((phi + uPhaseOffset) * 0.15915494309189535) * float(n);
    int i0 = int(floor(tNorm)) % n;
    int i1 = (i0 + 1) % n;
    float frac = fract(tNorm);
    vec3 ink = mix(uLayerColors[i0], uLayerColors[i1], frac);
    float alphaC = mix(uLayerAlpha[i0], uLayerAlpha[i1], frac);

    float mHarm = max(1.0, floor(uWaveFreq + 0.5));
    float cPhase = cos(float(n) * mHarm * phi + uPhaseOffset);
    float shade = 0.55 + 0.45 * cPhase;

    float dens;
    if (uWaveMode == COMPLEX_WAVE_AMPLITUDE) {
        dens = clamp(r * uWaveGain, 0.0, 1.0);
    } else if (uWaveMode == COMPLEX_WAVE_BANDS) {
        dens = clamp(r * (0.5 + 0.5 * cPhase) * uWaveGain, 0.0, 1.0);
    } else if (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) {
        dens = clamp(r * uWaveGain, 0.0, 1.0);
        ink *= shade;
    } else {
        dens = clamp(r * (0.55 + 0.45 * cPhase) * uWaveGain, 0.0, 1.0);
    }

    float a = clamp(dens * alphaC, 0.0, 1.0);
    if (uInkMode == COMPLEX_INK_LIGHT) {
        vec3 rgb = (a * ink) / (vec3(1.0) + 0.25 * a * ink);
        return vec4(clamp(rgb, 0.0, 1.0), a);
    }
    if (uInkMode == COMPLEX_INK_MIX) {
        if (uPaperColor.a > 0.001) {
            vec3 over = mix(uPaperColor.rgb, ink, a);
            return vec4(over * uPaperColor.a, uPaperColor.a);
        }
        return vec4(ink * a, a);
    }
    // COMPLEX_INK_PRINT
    float pStrength = (uWaveMode == COMPLEX_WAVE_PHASE_SHADED)
        ? clamp(a * (0.35 + 0.65 * shade), 0.0, 1.0)
        : a;
    vec3 rawInk = (uWaveMode == COMPLEX_WAVE_PHASE_SHADED) ? mix(uLayerColors[i0], uLayerColors[i1], frac) : ink;
    vec3 paperRgb = (uPaperColor.a > 0.001) ? uPaperColor.rgb : vec3(1.0);
    vec3 printed = paperRgb * (vec3(1.0) - pStrength * (vec3(1.0) - rawInk));
    if (uPaperColor.a > 0.001) {
        return vec4(printed * uPaperColor.a, uPaperColor.a);
    }
    return vec4(printed * a, a);
}

void main() {
    vec2 wp;
    uvec4 perm;

    if (uUseFoldBuf) {
        ivec2 pix = ivec2(gl_FragCoord.xy);
        vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
        if (fg.w < 0.5) {
            outColor = vec4(0.0);
            return;
        }
        wp = fg.xy;
        perm = texelFetch(uFoldPermBuf, pix, 0);
    } else {
        wp = vUv;
        perm = perm_identity(uint(max(2, uLayerCount)));
    }

    vec4 paper = (uInkMode == COMPLEX_INK_LIGHT || uPaperColor.a <= 0.001)
        ? vec4(0.0)
        : vec4(uPaperColor.rgb * uPaperColor.a, uPaperColor.a);

    float bendScale;
    vec2 tc = bufBentCoord(cMul(uBufScale, (wp - uBufCenter)), bendScale);
    vec2 uv = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    float sdb = max(tc.x, tc.y) - 0.5;
    float blurWidth = max(u_pixelSize * 0.5, 1e-5);
    float mask = 1.0 - smoothstep(-blurWidth, blurWidth, sdb);
    if (mask <= 0.0) {
        outColor = applyImageChannel(paper, uDataSource) * (1.0 - uTransparency);
        return;
    }

    vec4 color = shadePhaseTwist(uv, perm);
    outColor = applyImageChannel(color * mask + paper * (1.0 - mask), uDataSource) * (1.0 - uTransparency);
}
`;
