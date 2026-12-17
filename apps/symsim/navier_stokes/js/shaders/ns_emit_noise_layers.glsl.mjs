/**
 * ns_emit_noise_layers.glsl.mjs
 *
 * Continuous drifting simplex dye cloud injection for separated subgroup
 * color-symmetry slices (both Cosets and Option A N x N Orbit Grid).
 *
 * - uTargetClass < 0: cycles across all classes (rotating simplex lobes in Cosets,
 *   or distinct drifting diagonal clouds c == d in Option A Orbit Grid).
 * - uTargetClass >= 0: injects drifting clouds strictly into the chosen screen color
 *   class (with optional orbit-scoped / coset-scoped uExclusive carving).
 *
 * Requires prior fragment: simplexNoise.
 */

export const nsEmitNoiseLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uDyeLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uColorCount;
uniform bool  uOrbitGrid;
uniform int   uTargetClass; // -1 = all/cycle, 0..N-1 = specific screen color class
uniform int   uPlacement;
uniform float uScale;
uniform vec2  uOffset;
uniform float uAlpha;
uniform bool  uExclusive;

int emitSwapHome(int c) {
    return (c == 0) ? uPlacement : ((c == uPlacement) ? 0 : c);
}

float emitPick4(vec4 v, int ch) {
    return (ch == 0) ? v.x : ((ch == 1) ? v.y : ((ch == 2) ? v.z : v.w));
}

void main() {
    vec4 base = texelFetch(uDyeLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);
    if (uAlpha <= 1e-6) {
        outColor = base;
        return;
    }

    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 p = pnt * max(0.1, uScale) + uOffset;

    int baseLayer = uSliceIndex * 4;
    float res[4];
    res[0] = base.x; res[1] = base.y; res[2] = base.z; res[3] = base.w;

    float rate = clamp(uAlpha * 0.28, 0.0, 1.0);

    if (uOrbitGrid) {
        int n = max(1, uColorCount);
        int fixedC = (uTargetClass >= 0) ? (uTargetClass - (uTargetClass / n) * n) : -1;
        float fixedDep = 0.0;
        if (fixedC >= 0) {
            float nVal = snoise(p * 1.3 + vec2(float(fixedC) * 7.13 - 4.7, float(fixedC) * 4.31 + 2.9));
            fixedDep = clamp(smoothstep(0.20, 0.72, nVal) * rate, 0.0, 1.0);
        }
        for (int ch = 0; ch < 4; ch++) {
            int k = baseLayer + ch;
            if (k >= uLayerCount) continue;
            int c = k / n;
            int d = k - c * n;
            float b = emitPick4(base, ch);
            if (fixedC < 0) {
                if (c != d) continue;
                float nVal = snoise(p * 1.3 + vec2(float(d) * 7.13 - 4.7, float(d) * 4.31 + 2.9));
                float dep = clamp(smoothstep(0.22, 0.72, nVal) * rate, 0.0, 1.0);
                res[ch] = clamp(b + (1.0 - b) * dep, 0.0, 1.0);
            } else {
                if (c == fixedC && d == fixedC) {
                    res[ch] = clamp(b + (1.0 - b) * fixedDep, 0.0, 1.0);
                } else if (uExclusive && d == fixedC) {
                    res[ch] = clamp(b * (1.0 - fixedDep), 0.0, 1.0);
                }
            }
        }
    } else {
        int n = max(1, uLayerCount);
        if (uTargetClass < 0) {
            float phase = fract(0.5 + 0.5 * snoise(p + vec2(3.1, 7.4))) * float(n);
            float mask  = smoothstep(0.18, 0.70, snoise(p * 1.35 + vec2(-4.7, 2.9)));
            for (int ch = 0; ch < 4; ch++) {
                int k = baseLayer + ch;
                if (k >= n) continue;
                float dist = abs(phase - (float(k) + 0.5));
                dist = min(dist, float(n) - dist);
                float lobe = smoothstep(0.75, 0.15, dist);
                float dep = clamp(lobe * mask * rate, 0.0, 1.0);
                float b = emitPick4(base, ch);
                res[ch] = clamp(b + (1.0 - b) * dep, 0.0, 1.0);
            }
        } else {
            int fixedC = uTargetClass - (uTargetClass / n) * n;
            int targetLayer = emitSwapHome(fixedC);
            float mask = smoothstep(0.20, 0.72, snoise(p * 1.35 + vec2(-4.7, 2.9)));
            float dep = clamp(mask * rate, 0.0, 1.0);
            for (int ch = 0; ch < 4; ch++) {
                int k = baseLayer + ch;
                if (k >= n) continue;
                float b = emitPick4(base, ch);
                if (k == targetLayer) {
                    res[ch] = clamp(b + (1.0 - b) * dep, 0.0, 1.0);
                } else if (uExclusive) {
                    res[ch] = clamp(b * (1.0 - dep), 0.0, 1.0);
                }
            }
        }
    }

    outColor = vec4(res[0], res[1], res[2], res[3]);
}
`;
