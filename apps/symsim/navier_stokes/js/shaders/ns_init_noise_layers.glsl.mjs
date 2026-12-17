/**
 * ns_init_noise_layers.glsl.mjs
 *
 * Multi-class simplex concentration initializer for separated color-symmetry dye
 * slices (packed 4 layers per slice). Assigns distinct smooth simplex lobes to
 * each coset class k in [0, uLayerCount - 1] so curl-noise initialization starts
 * with vivid, separated color regions ready to swirl together.
 *
 * Requires prior fragment: simplexNoise (provides snoise(vec2)).
 */

export const nsInitNoiseLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uColorCount;
uniform bool  uOrbitGrid;
uniform float uScale;
uniform vec2  uOffset;
uniform float uAlpha;

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 p = pnt * uScale + uOffset;

    int baseLayer = uSliceIndex * 4;
    float outCh[4];
    outCh[0] = 0.0; outCh[1] = 0.0; outCh[2] = 0.0; outCh[3] = 0.0;

    if (uOrbitGrid) {
        // Option A orbit grid: seed diagonal (c == d) so each orbit tile class d
        // begins with organic puffs of its matching ColorTiles screen color c = d.
        int n = max(1, uColorCount);
        for (int ch = 0; ch < 4; ch++) {
            int k = baseLayer + ch;
            if (k >= uLayerCount) continue;
            int c = k / n;
            int d = k - c * n;
            if (c != d) continue;
            float nVal = snoise(p * 1.3 + vec2(float(d) * 7.13 - 4.7, float(d) * 4.31 + 2.9));
            float mask = smoothstep(-0.05, 0.55, nVal);
            outCh[ch] = clamp(mask * uAlpha, 0.0, 1.0);
        }
    } else {
        // Smooth class-selector field in [0, uLayerCount)
        float phase = fract(0.5 + 0.5 * snoise(p + vec2(3.1, 7.4))) * float(uLayerCount);
        float mask  = smoothstep(-0.15, 0.55, snoise(p * 1.3 + vec2(-4.7, 2.9)));

        for (int ch = 0; ch < 4; ch++) {
            int k = baseLayer + ch;
            if (k >= uLayerCount) continue;
            float d = abs(phase - (float(k) + 0.5));
            d = min(d, float(uLayerCount) - d);
            float lobe = smoothstep(0.75, 0.15, d);
            outCh[ch] = clamp(lobe * mask * uAlpha, 0.0, 1.0);
        }
    }

    outColor = vec4(outCh[0], outCh[1], outCh[2], outCh[3]);
}
`;
