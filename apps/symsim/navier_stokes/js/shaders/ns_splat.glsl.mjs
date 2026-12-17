/**
 * ns_splat.glsl.mjs
 *
 * Portable shader-side capsule splat shader (zero dependence on EXT_float_blend).
 * Supports Gaussian, Disk, and Ring shapes from v2/frag/splat*Shader.glsl.
 *
 * Coordinates:
 *   uPointA, uPointB in simulation space [-1, 1]^2
 *   uRadius          in simulation world units
 *
 * uShape:     0 = gauss, 1 = disk, 2 = ring
 * uBlendMode: 0 = additive (velocity impulse),
 *             1 = premultiplied Porter-Duff over (RGBA dye),
 *             2 = additive RGBA (glowing dye)
 */

export const nsSplat =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

#ifndef NS_SAMPLER
#define NS_SAMPLER sampler2D
#define NS_TEX(s, uv) texture(s, uv)
#endif

uniform NS_SAMPLER uSource;
uniform vec2  uPointA;
uniform vec2  uPointB;
uniform vec4  uValue;
uniform float uRadius;
uniform float uRingAspect;
uniform int   uShape;
uniform int   uBlendMode;

void main() {
    vec4 orig = NS_TEX(uSource, vUv);
    vec2 pnt = vUv * 2.0 - vec2(1.0);

    vec2 pa = pnt - uPointA;
    vec2 ba = uPointB - uPointA;
    float ba2 = dot(ba, ba);
    float h = (ba2 > 1e-10) ? clamp(dot(pa, ba) / ba2, 0.0, 1.0) : 0.0;
    vec2 p = pa - ba * h;

    float r = max(uRadius, 1e-4);
    float d2 = dot(p, p);
    float splat = 0.0;

    if (uShape == 1) {
        // Disk
        float d = sqrt(d2);
        splat = 1.0 - smoothstep(r * 0.92, r * 1.04, d);
    } else if (uShape == 2) {
        // Ring
        float d = sqrt(d2);
        float innerR = clamp(uRingAspect, 0.01, 0.98) * r;
        splat = (1.0 - smoothstep(r * 0.95, r * 1.05, d))
              * smoothstep(innerR * 0.95, innerR * 1.05, d);
    } else {
        // Gaussian
        splat = exp(-d2 / (r * r));
    }

    if (uBlendMode == 0) {
        // Velocity impulse (additive RG, clamped safely)
        vec2 vel = clamp(orig.xy + splat * uValue.xy, vec2(-25.0), vec2(25.0));
        outColor = vec4(vel, orig.z, orig.w);
    } else if (uBlendMode == 2) {
        // Additive RGBA
        outColor = orig + splat * uValue;
    } else {
        // Premultiplied Porter-Duff over (uValue is already premultiplied: rgb*a, a)
        vec4 src = splat * uValue;
        float a = clamp(src.a, 0.0, 1.0);
        outColor = src + orig * (1.0 - a);
    }
}
`;
