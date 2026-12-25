/**
 * ch_splat_layer.glsl.mjs
 *
 * Interactive phase brush stamper for Multi-Phase & Non-Reciprocal
 * Cahn-Hilliard (supports both packed 4-phase TEXTURE_2D_ARRAY slices and
 * plain N = 1 binary RG32F buffer).
 */

export const CH_splatLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uTargetLayer;
uniform vec2  uPoint;     // simulation coords in [-1, 1]^2
uniform float uRadius;
uniform float uStrength;  // [0, 1]
uniform float uBrushVal;  // target phase concentration [0, 1]
uniform bool  uExclusive;
uniform bool  uEraseMode;

float applyCHBrush(float oldV, float w, int k) {
    if (k >= uLayerCount) return 0.0;
    float amt = clamp(w * uStrength, 0.0, 1.0);
    if (uEraseMode) {
        return oldV * (1.0 - amt);
    }
    if (k == uTargetLayer) {
        return mix(oldV, uBrushVal, amt);
    }
    if (uExclusive) {
        return oldV * (1.0 - amt);
    }
    return oldV;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldSlice = texelFetch(uPhaseLayers, ivec3(I, uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldSlice;
        return;
    }
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        applyCHBrush(oldSlice.x, w, k0 + 0),
        applyCHBrush(oldSlice.y, w, k0 + 1),
        applyCHBrush(oldSlice.z, w, k0 + 2),
        applyCHBrush(oldSlice.w, w, k0 + 3)
    );
}
`;

export const CH_splatScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform vec2  uPoint;
uniform float uRadius;
uniform float uStrength;
uniform float uBrushVal;
uniform bool  uEraseMode;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uSource, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float s = length(pnt - uPoint) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldVal;
        return;
    }
    float target = uEraseMode ? 0.0 : uBrushVal;
    float nextC = mix(oldVal.r, target, clamp(w * uStrength, 0.0, 1.0));
    outValue = vec4(clamp(nextC, 0.0, 1.0), oldVal.g, 0.0, 1.0);
}
`;
