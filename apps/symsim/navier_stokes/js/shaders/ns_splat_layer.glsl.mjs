/**
 * ns_splat_layer.glsl.mjs
 *
 * Portable shader-side capsule splat into one packed 4-layer slice of the
 * separated dye TEXTURE_2D_ARRAY.
 *
 * - Target channel mask `uChannelMask` is a one-hot vec4 (or vec4(0) when
 *   running an exclusive carve pass on a non-target slice).
 * - When `uExclusive` is true, non-target channels are attenuated by (1 - w)
 *   so pure-color strokes can carve cleanly through existing dye.
 */

export const nsSplatLayer =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uDyeLayers;
uniform int   uSliceIndex;
uniform vec2  uPointA;      // in simulation coords [-1, 1]^2
uniform vec2  uPointB;      // in simulation coords [-1, 1]^2
uniform vec4  uChannelMask; // one-hot mask for target channel in slice (or 0 for carve-only)
uniform vec4  uCarveMask;   // per-channel mask of competing layers to carve when uExclusive is true
uniform float uAlpha;       // target concentration deposit [0, 1]
uniform float uRadius;
uniform float uRingAspect;
uniform int   uShape;       // 0 = gauss, 1 = disk, 2 = ring
uniform bool  uExclusive;   // carve competing layers under the brush

float distToSegment(vec2 p, vec2 a, vec2 b) {
    vec2 ab = b - a;
    float len2 = dot(ab, ab);
    if (len2 < 1e-12) return length(p - a);
    float t = clamp(dot(p - a, ab) / len2, 0.0, 1.0);
    return length(p - (a + ab * t));
}

float evalShapeWeight(float dist, float radius, int shape, float ringAspect) {
    float r = max(radius, 1e-4);
    float u = dist / r;
    if (shape == 0) {
        return exp(-u * u * 2.5);
    } else if (shape == 1) {
        return 1.0 - smoothstep(0.75, 1.0, u);
    } else {
        float halfW = max(0.05, 0.5 * ringAspect);
        float center = 1.0 - halfW;
        float d = abs(u - center) / halfW;
        return 1.0 - smoothstep(0.4, 1.0, d);
    }
}

void main() {
    vec4 base = texelFetch(uDyeLayers, ivec3(ivec2(gl_FragCoord.xy), uSliceIndex), 0);
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    float dist = distToSegment(pnt, uPointA, uPointB);
    float w = evalShapeWeight(dist, uRadius, uShape, uRingAspect);

    if (w < 1e-4) {
        outColor = base;
        return;
    }

    float deposit = clamp(w * uAlpha, 0.0, 1.0);
    vec4 updated = base;

    if (uExclusive) {
        // Carve specified competing channels proportionally under the stroke, saturate target channel
        updated = base * (vec4(1.0) - uCarveMask * deposit) + uChannelMask * ((1.0 - base) * deposit);
    } else {
        // Screen-like saturation into target channel without overwriting other classes
        updated = base + uChannelMask * ((1.0 - base) * deposit);
    }

    outColor = clamp(updated, vec4(0.0), vec4(1.0));
}
`;
