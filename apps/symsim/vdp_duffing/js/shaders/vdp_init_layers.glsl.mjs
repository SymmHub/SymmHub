/**
 * vdp_init_layers.glsl.mjs
 *
 * Initial condition generator for N packed oscillator pairs (u_k, v_k) stored
 * 2 pairs per RGBA slice in TEXTURE_2D_ARRAY (sliceCount = ceil(N / 2)).
 *
 * Modes:
 *   0 = noise      (smooth independent phase-plane noise per color)
 *   1 = spiral     (staggered rotating spiral waves across colors)
 *   2 = kinks      (opposing double-well domain walls across colors)
 *   3 = ring waves (concentric target rings with staggered phase)
 *   4 = patches    (localized oscillator seeds placed symmetrically in F)
 *   5 = clear      (zero state)
 *
 * Requires prior fragment: simplexNoise.
 */

export const VDP_initLayers =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uInitMode;
uniform vec2  uDomainCenter;
uniform float uDomainRadius;
uniform float uNoiseCell;
uniform float uAmplitude;
uniform float uSeed;

vec2 initOnePair(vec2 pnt, int k) {
    if (k >= uLayerCount || uInitMode == 5) return vec2(0.0);

    float fk = float(k);
    float fn = float(max(1, uLayerCount));
    float phiK = 6.283185307179586 * fk / fn;
    vec2 dp = pnt - uDomainCenter;
    float r = length(dp) / max(uDomainRadius, 1e-4);
    float ang = atan(dp.y, dp.x);
    float cs = max(0.05, uNoiseCell);

    vec2 off = vec2(fk * 11.31 + uSeed * 5.71, fk * 7.89 - uSeed * 3.17);
    float n1 = snoise(pnt / cs + off);
    float n2 = snoise(pnt / cs - off.yx + vec2(4.1, -2.7));

    if (uInitMode == 1) {
        // Staggered spirals rotated around domain center so each color owns an arm
        vec2 sc = uDomainCenter + uDomainRadius * 0.24 * vec2(cos(phiK + uSeed), sin(phiK + uSeed));
        vec2 dsk = pnt - sc;
        float rk = length(dsk) / max(uDomainRadius, 1e-4);
        float ak = atan(dsk.y, dsk.x);
        float phase = ak - 3.8 * rk + phiK + 0.35 * n1;
        return uAmplitude * vec2(cos(phase), sin(phase));
    }
    if (uInitMode == 2) {
        // Double-well kinks: each color occupies opposing wells with soft transitions
        float c0 = cos(phiK + 2.4 * n1);
        float s0 = sin(phiK + 2.4 * n2);
        return uAmplitude * vec2(tanh(3.2 * c0), 0.45 * s0);
    }
    if (uInitMode == 3) {
        // Concentric target rings phase-shifted per color
        float ph = 7.2 * r - phiK + 0.25 * n1;
        return uAmplitude * vec2(cos(ph), -sin(ph));
    }
    if (uInitMode == 4) {
        // Distinct Gaussian oscillator seeds distributed in a ring inside F
        vec2 sc = uDomainCenter + uDomainRadius * 0.42 * vec2(cos(phiK + uSeed), sin(phiK + uSeed));
        float dk = length(pnt - sc) / max(0.06, uDomainRadius * 0.30);
        float env = exp(-dk * dk);
        return uAmplitude * vec2(env * 1.25 - 0.15 + 0.12 * n1, env * 0.65 * sin(phiK) + 0.15 * n2);
    }
    // 0: smooth multi-color noise
    return uAmplitude * vec2(0.85 * n1 + 0.35 * cos(phiK), 0.65 * n2 + 0.25 * sin(phiK));
}

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    int k0 = uSliceIndex * 2;
    vec2 p0 = initOnePair(pnt, k0);
    vec2 p1 = initOnePair(pnt, k0 + 1);
    outValue = vec4(p0, p1);
}
`;
