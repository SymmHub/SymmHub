/**
 * gs_splat_layer.glsl.mjs
 *
 * Interactive color-class brush stamper for Shared-Substrate Color-Symmetric
 * Gray-Scott (updates both substrate U and 4-packed activator slices V_k).
 */

export const GS_splatULayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSubstrate;
uniform vec2  uPoint;     // simulation coords in [-1, 1]^2
uniform float uRadius;
uniform float uStrength;  // [0, 1]
uniform float uBrushU;    // 0.5 for seed, 1.0 for erase
uniform bool  uEraseMode;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uSubstrate, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldVal;
        return;
    }
    float targetU = uEraseMode ? 1.0 : uBrushU;
    float nextU = mix(oldVal.r, targetU, clamp(w * uStrength, 0.0, 1.0));
    outValue = vec4(nextU, oldVal.g, 0.0, 1.0);
}
`;

export const GS_splatVLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uVLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uTargetLayer;
uniform vec2  uPoint;     // simulation coords in [-1, 1]^2
uniform float uRadius;
uniform float uStrength;  // [0, 1]
uniform float uBrushV;    // ~0.30 for seed
uniform bool  uExclusive;
uniform bool  uEraseMode;

float applyGSBrush(float oldV, float w, int k) {
    if (k >= uLayerCount) return 0.0;
    float amt = clamp(w * uStrength, 0.0, 1.0);
    if (uEraseMode) {
        return oldV * (1.0 - amt);
    }
    if (k == uTargetLayer) {
        return mix(oldV, uBrushV, amt);
    }
    if (uExclusive) {
        return oldV * (1.0 - amt);
    }
    return oldV;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldSlice = texelFetch(uVLayers, ivec3(I, uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldSlice;
        return;
    }
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        applyGSBrush(oldSlice.x, w, k0 + 0),
        applyGSBrush(oldSlice.y, w, k0 + 1),
        applyGSBrush(oldSlice.z, w, k0 + 2),
        applyGSBrush(oldSlice.w, w, k0 + 3)
    );
}
`;
