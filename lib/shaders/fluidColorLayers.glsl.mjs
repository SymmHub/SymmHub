/**
 * fluidColorLayers.glsl.mjs
 *
 * Infinite-plane subgroup color-symmetric fluid compositor for VisualizationImage.
 *
 * Samples N separated fluid concentration layers (2 <= N <= 24) packed 4-per-slice
 * into a WebGL2 sampler2DArray (depth = ceil(N / 4)), reads (q0, perm) from the
 * shared Fold G-Buffer (FoldBuffer.ensurePerm24 — deduplicated with Color Tiles),
 * maps stored layer j to screen palette color c = swap(perm[j], uPlacement), and
 * composites with strictly commutative ink modes:
 *   0 = light (additive glow with soft shoulder over transparent / dark bg)
 *   1 = mix   (concentration-weighted smooth ink blending)
 *   2 = print (subtractive multiplicative pigment over paper)
 */

export const fluidColorLayers =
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

uniform highp sampler2DArray uDyeLayers;
uniform int   uLayerCount;  // number of screen colors N (2..24 cosets, 2..6 orbits)
uniform int   uSliceCount;
uniform int   uPlacement;
uniform int   uInkMode;
uniform bool  uOrbitGrid;   // true -> N x N orbit cells (idx = c * N + d, d = perm[uPlacement])
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

#define FLUID_INK_LIGHT 0
#define FLUID_INK_MIX   1
#define FLUID_INK_PRINT 2

int fluidSwap(int c) {
    return (c == 0) ? uPlacement : ((c == uPlacement) ? 0 : c);
}

vec4 sampleFluidSlice(vec2 uv, int slice, int interp) {
    float z = float(slice);
    if (interp == INTERP_BOX) {
        ivec2 sz = textureSize(uDyeLayers, 0).xy;
        ivec2 iq = clamp(ivec2(uv * vec2(sz)), ivec2(0), sz - ivec2(1));
        return texelFetch(uDyeLayers, ivec3(iq, slice), 0);
    }
    if (interp == INTERP_BIQUADRATIC) {
        vec2 res = vec2(textureSize(uDyeLayers, 0).xy);
        vec2 q = fract(uv * res);
        vec2 c = (q * (q - 1.0) + 0.5) / res;
        vec2 w0 = clamp(uv - c, vec2(0.0), vec2(1.0));
        vec2 w1 = clamp(uv + c, vec2(0.0), vec2(1.0));
        vec4 s = texture(uDyeLayers, vec3(w0.x, w0.y, z))
               + texture(uDyeLayers, vec3(w0.x, w1.y, z))
               + texture(uDyeLayers, vec3(w1.x, w1.y, z))
               + texture(uDyeLayers, vec3(w1.x, w0.y, z));
        return s * 0.25;
    }
    return texture(uDyeLayers, vec3(uv, z));
}

float pickChannel4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

vec4 compositeFluidLayers(vec2 uv, uvec4 perm) {
    vec3  lightSum  = vec3(0.0);
    vec3  mixSum    = vec3(0.0);
    float weightSum = 0.0;
    float oneMinusA = 1.0;
    vec3  printFilt = vec3(1.0);

    if (uOrbitGrid) {
        // Option A seam-free orbit coloring:
        // Tile orbit class d = perm[uPlacement] obeys d(w * s) = P_s[d(w)] across every wall s.
        // Screen color c reads cell idx = c * N + d (packed 4-per-slice in uDyeLayers).
        int d = int(get_perm_val(perm, uint(uPlacement)));
        int cachedSlice = -1;
        vec4 packed = vec4(0.0);
        for (int c = 0; c < 6; c++) {
            if (c >= uLayerCount) break;
            float alphaC = uLayerAlpha[c];
            if (alphaC <= 1e-5) continue;
            int idx = c * uLayerCount + d;
            int slice = idx / 4;
            int ch = idx - slice * 4;
            if (slice != cachedSlice) {
                cachedSlice = slice;
                packed = sampleFluidSlice(uv, slice, uInterpolation);
            }
            float a = clamp(pickChannel4(packed, ch), 0.0, 1.0) * alphaC;
            if (a <= 1e-5) continue;

            vec3 ink = uLayerColors[c];
            oneMinusA *= (1.0 - a);

            if (uInkMode == FLUID_INK_LIGHT) {
                lightSum += a * ink;
            } else if (uInkMode == FLUID_INK_MIX) {
                mixSum += a * ink;
                weightSum += a;
            } else {
                printFilt *= (vec3(1.0) - a * (vec3(1.0) - ink));
            }
        }
    } else {
        for (int s = 0; s < 6; s++) {
            if (s >= uSliceCount) break;
            vec4 packed = sampleFluidSlice(uv, s, uInterpolation);
            int baseIdx = s * 4;
            for (int ch = 0; ch < 4; ch++) {
                int j = baseIdx + ch;
                if (j >= uLayerCount) break;
                int c = fluidSwap(int(get_perm_val(perm, uint(j))));
                float a = clamp(pickChannel4(packed, ch), 0.0, 1.0) * uLayerAlpha[c];
                if (a <= 1e-5) continue;

                vec3 ink = uLayerColors[c];
                oneMinusA *= (1.0 - a);

                if (uInkMode == FLUID_INK_LIGHT) {
                    lightSum += a * ink;
                } else if (uInkMode == FLUID_INK_MIX) {
                    mixSum += a * ink;
                    weightSum += a;
                } else {
                    printFilt *= (vec3(1.0) - a * (vec3(1.0) - ink));
                }
            }
        }
    }

    float cov = clamp(1.0 - oneMinusA, 0.0, 1.0);

    if (uInkMode == FLUID_INK_LIGHT) {
        // Smooth shoulder avoids harsh white clipping where multiple bright plumes meet
        vec3 rgb = lightSum / (vec3(1.0) + 0.25 * lightSum);
        return vec4(clamp(rgb, 0.0, 1.0), cov);
    }

    if (uInkMode == FLUID_INK_MIX) {
        vec3 avg = (weightSum > 1e-5) ? (mixSum / weightSum) : vec3(0.0);
        if (uPaperColor.a > 0.001) {
            vec3 over = mix(uPaperColor.rgb, avg, cov);
            return vec4(over * uPaperColor.a, uPaperColor.a);
        }
        return vec4(avg * cov, cov);
    }

    // FLUID_INK_PRINT (subtractive multiplicative pigment)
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

    vec4 paper = (uInkMode == FLUID_INK_LIGHT || uPaperColor.a <= 0.001)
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

    vec4 color = compositeFluidLayers(uv, perm);
    outColor = applyImageChannel(color * mask + paper * (1.0 - mask), uDataSource) * (1.0 - uTransparency);
}
`;
