/**
 * gl_splat_layer.glsl.mjs
 *
 * Interactive color-class brush / vortex stamper for multi-component GL.
 * Writes into slice `uSliceIndex` of uGLLayers:
 *   - For the target layer `uTargetLayer`, blends toward either a constant
 *     complex value `uBrushValue` or a twisting spiral vortex seed around `uPoint`.
 *   - When `uExclusive` is true, smoothly attenuates competing layers j != uTargetLayer.
 */
export const GL_splatLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform highp sampler2DArray uGLLayers;
uniform int   uSliceIndex;
uniform int   uLayerCount;
uniform int   uTargetLayer;
uniform vec2  uPoint;       // simulation coords in [-1, 1]^2
uniform float uRadius;      // in simulation units
uniform float uStrength;    // [0, 1]
uniform vec2  uBrushValue;  // complex constant when uVortexMode == false
uniform bool  uVortexMode;
uniform float uVortexTwist; // integer charge +-1, +-2
uniform float uVortexWave;  // radial wavenumber
uniform bool  uExclusive;

vec2 applyBrush(vec2 oldVal, vec2 dp, float dist, float w, int k) {
    if (k >= uLayerCount) return vec2(0.0);
    if (k == uTargetLayer) {
        vec2 target = uBrushValue;
        if (uVortexMode) {
            float s = dist / max(uRadius, 1e-4);
            float ang = uVortexTwist * atan(dp.y, dp.x) - uVortexWave * s;
            float core = 1.0 - exp(-2.5 * s);
            target = core * vec2(cos(ang), sin(ang));
        }
        return mix(oldVal, target, clamp(w * uStrength, 0.0, 1.0));
    }
    if (uExclusive) {
        return oldVal * (1.0 - clamp(w * uStrength, 0.0, 1.0));
    }
    return oldVal;
}

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldSlice = texelFetch(uGLLayers, ivec3(I, uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 dp = pnt - uPoint;
    float dist = length(dp);
    float s = dist / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.5) * smoothstep(2.0, 0.5, s);

    if (w <= 1e-5) {
        outValue = oldSlice;
        return;
    }

    int k0 = uSliceIndex * 2;
    int k1 = k0 + 1;
    vec2 z0 = applyBrush(oldSlice.xy, dp, dist, w, k0);
    vec2 z1 = applyBrush(oldSlice.zw, dp, dist, w, k1);
    outValue = vec4(z0, z1);
}
`;

/**
 * Interactive single-field vortex / phase-sector stamper for 1-field Z_N
 * phase-twist mode (writes directly into the primary RG32F buffer).
 */
export const GL_splatScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

uniform sampler2D uSource;
uniform vec2  uPoint;       // simulation coords in [-1, 1]^2
uniform float uRadius;      // in simulation units
uniform float uStrength;    // [0, 1]
uniform vec2  uBrushValue;  // complex constant when uVortexMode == false
uniform bool  uVortexMode;
uniform float uVortexTwist; // integer charge +-1, +-2
uniform float uVortexWave;  // radial wavenumber
uniform float uPhaseShift;  // radians (class hue - phaseOffset - group twist)

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 oldVal = texelFetch(uSource, I, 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 dp = pnt - uPoint;
    float dist = length(dp);
    float s = dist / max(uRadius, 1e-4);
    float w = exp(-s * s * 2.5) * smoothstep(2.0, 0.5, s);

    if (w <= 1e-5) {
        outValue = oldVal;
        return;
    }

    vec2 target;
    if (uVortexMode) {
        float ang = uVortexTwist * atan(dp.y, dp.x) - uVortexWave * s + uPhaseShift;
        float core = 1.0 - exp(-2.5 * s);
        target = core * vec2(cos(ang), sin(ang));
    } else {
        float cs = cos(uPhaseShift);
        float sn = sin(uPhaseShift);
        target = vec2(
            uBrushValue.x * cs - uBrushValue.y * sn,
            uBrushValue.x * sn + uBrushValue.y * cs
        );
    }
    vec2 nextV = mix(oldVal.xy, target, clamp(w * uStrength, 0.0, 1.0));
    outValue = vec4(nextV, 0.0, 1.0);
}
`;
