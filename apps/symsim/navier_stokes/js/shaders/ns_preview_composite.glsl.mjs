/**
 * ns_preview_composite.glsl.mjs
 *
 * Composites the packed separated dye TEXTURE_2D_ARRAY into a standard RGBA
 * buffer (using identity permutation) so auxiliary single-buffer consumers
 * (VisualizationBumpmap, VisualizationColormap on 'dye', DataPlotPanel slice)
 * stay live and meaningful while color-symmetry mode is active.
 */

export const nsPreviewComposite =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uDyeLayers;
uniform int   uLayerCount;
uniform int   uColorCount;
uniform int   uSliceCount;
uniform int   uPlacement;
uniform int   uInkMode;
uniform bool  uOrbitGrid;
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[24];
uniform float uLayerAlpha[24];

#define FLUID_INK_LIGHT 0
#define FLUID_INK_MIX   1
#define FLUID_INK_PRINT 2

int swapHome(int c) {
    return (c == 0) ? uPlacement : ((c == uPlacement) ? 0 : c);
}

float pickCh(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

void main() {
    vec3  lightSum  = vec3(0.0);
    vec3  mixSum    = vec3(0.0);
    float weightSum = 0.0;
    float oneMinusA = 1.0;
    vec3  printFilt = vec3(1.0);

    if (uOrbitGrid) {
        // Option A orbit grid: in the home fundamental domain F, orbit class is d = uPlacement.
        int n = max(1, uColorCount);
        int d = clamp(uPlacement, 0, n - 1);
        int cachedSlice = -1;
        vec4 packed = vec4(0.0);
        for (int c = 0; c < 6; c++) {
            if (c >= n) break;
            float alphaC = uLayerAlpha[c];
            if (alphaC <= 1e-5) continue;
            int idx = c * n + d;
            int slice = idx / 4;
            int ch = idx - slice * 4;
            if (slice != cachedSlice) {
                cachedSlice = slice;
                packed = texture(uDyeLayers, vec3(vUv, float(slice)));
            }
            float a = clamp(pickCh(packed, ch), 0.0, 1.0) * alphaC;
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
            vec4 packed = texture(uDyeLayers, vec3(vUv, float(s)));
            int baseIdx = s * 4;
            for (int ch = 0; ch < 4; ch++) {
                int j = baseIdx + ch;
                if (j >= uLayerCount) break;
                int c = swapHome(j);
                float a = clamp(pickCh(packed, ch), 0.0, 1.0) * uLayerAlpha[c];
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
        vec3 rgb = lightSum / (vec3(1.0) + 0.25 * lightSum);
        outColor = vec4(clamp(rgb, 0.0, 1.0), cov);
    } else if (uInkMode == FLUID_INK_MIX) {
        vec3 avg = (weightSum > 1e-5) ? (mixSum / weightSum) : vec3(0.0);
        outColor = vec4(avg * cov, cov);
    } else {
        vec3 paperRgb = (uPaperColor.a > 0.001) ? uPaperColor.rgb : vec3(1.0);
        vec3 printed = paperRgb * printFilt;
        outColor = (uPaperColor.a > 0.001)
            ? vec4(printed * uPaperColor.a, uPaperColor.a)
            : vec4(printed * cov, cov);
    }
}
`;
