/**
 * fluidColorLayers.glsl.mjs
 *
 * Infinite-plane subgroup color-symmetric fluid compositor for VisualizationImage.
 * Built on the shared fieldFrame, fieldSample, and inkComposite GLSL modules.
 *
 * Samples N separated fluid concentration layers (2 <= N <= 24) packed 4-per-slice
 * into a WebGL2 sampler2DArray (depth = ceil(N / 4)), reads (q0, perm) from the
 * shared Fold G-Buffer, maps stored layer j to screen palette color
 * c = fieldSwapHome(perm[j], uPlacement), and composites via inkComposite.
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
uniform int   uLayerCount;  // number of screen colors N (2..24 cosets)
uniform int   uSliceCount;
uniform int   uPlacement;
uniform int   uInkMode;
uniform float uValueGain;   // optional concentration scale (1.0 default; >1 for Gray-Scott V)
uniform vec4  uPaperColor;
uniform vec3  uLayerColors[MAX_COLORS_COUNT];
uniform float uLayerAlpha[MAX_COLORS_COUNT];

vec4 compositeFluidLayers(vec2 uv, uvec4 perm) {
    InkAccum acc = inkInit();
    float gain = (uValueGain > 0.0) ? uValueGain : 1.0;

    for (int s = 0; s < 6; s++) {
        if (s >= uSliceCount) break;
        vec4 packed = fieldSampleArraySlice(uDyeLayers, uv, s, uInterpolation);
        int baseIdx = s * 4;
        for (int ch = 0; ch < 4; ch++) {
            int j = baseIdx + ch;
            if (j >= uLayerCount) break;
            int c = fieldSwapHome(int(get_perm_val(perm, uint(j))), uPlacement);
            inkAccumScalar(acc, fieldPickCh4(packed, ch) * gain, uLayerColors[c], uLayerAlpha[c], uInkMode);
        }
    }

    return inkResolveStandard(acc, uInkMode, uPaperColor, INK_LIGHT_SHOULDER);
}

void main() {
    vec2 wp;
    float foldScale;
    ivec2 pix;
    if (!fieldReadFoldGeom(uUseFoldBuf, uFoldGeomBuf, vUv, wp, foldScale, pix)) {
        outColor = vec4(0.0);
        return;
    }
    uvec4 perm = uUseFoldBuf ? texelFetch(uFoldPermBuf, pix, 0) : perm_identity(uint(uLayerCount));
    vec4 paper = fieldPremultPaper(uPaperColor, uInkMode == INK_MODE_LIGHT);

    float bendScale, mask;
    vec2 uv = fieldWorldToUV(wp, uBufScale, uBufCenter, u_pixelSize, bendScale, mask);
    if (mask <= 0.0) {
        outColor = fieldFinishOutput(paper, paper, 0.0, uDataSource, uTransparency);
        return;
    }

    vec4 color = compositeFluidLayers(uv, perm);
    outColor = fieldFinishOutput(color, paper, mask, uDataSource, uTransparency);
}
`;
