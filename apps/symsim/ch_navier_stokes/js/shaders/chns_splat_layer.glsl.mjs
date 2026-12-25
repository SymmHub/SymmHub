/**
 * chns_splat_layer.glsl.mjs
 *
 * Interactive phase brush stamper for Cahn-Hilliard–Navier-Stokes (supports
 * both packed 4-phase TEXTURE_2D_ARRAY slices and binary RG32F scalar mode).
 */

export const CHNS_splatLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uPhaseLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uTargetLayer;
uniform vec2  uPointA;
uniform vec2  uPointB;
uniform float uRadius;
uniform float uStrength;
uniform float uBrushVal;
uniform bool  uExclusive;
uniform bool  uEraseMode;

float applyCHNSBrush(float oldV, float w, int k) {
    if (k >= uLayerCount) return 0.0;
    float amt = clamp(w * uStrength, 0.0, 1.0);
    if (uEraseMode) return oldV * (1.0 - amt);
    if (k == uTargetLayer) return mix(oldV, uBrushVal, amt);
    if (uExclusive) return oldV * (1.0 - amt);
    return oldV;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldSlice = texelFetch(uPhaseLayers, ivec3(I, uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 pa = pnt - uPointA;
    vec2 ba = uPointB - uPointA;
    float ba2 = dot(ba, ba);
    float h = (ba2 > 1e-10) ? clamp(dot(pa, ba) / ba2, 0.0, 1.0) : 0.0;
    float s = length(pa - ba * h) / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.6) * smoothstep(1.8, 0.45, s);
    if (w <= 1e-5) {
        outValue = oldSlice;
        return;
    }
    int k0 = uSliceIndex * 4;
    outValue = vec4(
        applyCHNSBrush(oldSlice.x, w, k0 + 0),
        applyCHNSBrush(oldSlice.y, w, k0 + 1),
        applyCHNSBrush(oldSlice.z, w, k0 + 2),
        applyCHNSBrush(oldSlice.w, w, k0 + 3)
    );
}
`;

export const CHNS_splatScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform vec2  uPointA;
uniform vec2  uPointB;
uniform float uRadius;
uniform float uStrength;
uniform float uBrushVal;
uniform bool  uEraseMode;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uSource, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 pa = pnt - uPointA;
    vec2 ba = uPointB - uPointA;
    float ba2 = dot(ba, ba);
    float h = (ba2 > 1e-10) ? clamp(dot(pa, ba) / ba2, 0.0, 1.0) : 0.0;
    float s = length(pa - ba * h) / max(uRadius, 1e-4);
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
