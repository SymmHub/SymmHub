/**
 * vdp_splat_layer.glsl.mjs
 *
 * Interactive displacement (u) and/or velocity (v) perturbation brush for
 * N packed oscillator pairs (2 pairs per RGBA slice in TEXTURE_2D_ARRAY).
 * When `uExclusive` is true, gently damps competing layers toward 0 so crisp
 * color-class kicks can be painted directly in any tile.
 */

export const VDP_splatLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uOscLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uTargetLayer;
uniform vec2  uPoint;
uniform float uRadius;
uniform float uStrength;
uniform float uTargetU;
uniform float uTargetV;
uniform bool  uPaintU;
uniform bool  uPaintV;
uniform bool  uExclusive;
uniform bool  uErase;

vec2 applyVdpBrush(vec2 oldSt, float kMix, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    if (uErase) {
        return mix(oldSt, vec2(0.0), kMix);
    }
    if (k == uTargetLayer) {
        float u = uPaintU ? mix(oldSt.x, uTargetU, kMix) : oldSt.x;
        float v = uPaintV ? mix(oldSt.y, uTargetV, kMix) : oldSt.y;
        return vec2(clamp(u, -8.0, 8.0), clamp(v, -24.0, 24.0));
    }
    if (uExclusive) {
        return oldSt * (1.0 - kMix);
    }
    return oldSt;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldSlice = texelFetch(uOscLayers, ivec3(I, uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.5) * smoothstep(2.0, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldSlice;
        return;
    }

    float kMix = clamp(w * uStrength, 0.0, 1.0);
    int k0 = uSliceIndex * 2;
    vec2 p0 = applyVdpBrush(oldSlice.xy, kMix, k0);
    vec2 p1 = applyVdpBrush(oldSlice.zw, kMix, k0 + 1);
    outValue = vec4(p0, p1);
}
`;
