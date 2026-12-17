/**
 * ns_emit_noise.glsl.mjs
 *
 * Continuous drifting curl-noise velocity forcing (uMode == 0) and organic
 * simplex dye cloud injection (uMode == 1) for FluidEmitterWorker's `noise field` mode.
 *
 * Dual-mode via NS_LAYER_MODE (defined in ns_common.glsl.mjs):
 *   - Plain 2D mode (nsEmitNoise):         sampler2D uSource (velocity or plain RGBA dye)
 *   - Layer array mode (nsEmitNoiseVelLayer): sampler2DArray uSource (Phase 6B H-velocity slice uLayerIndex)
 *
 * Requires prior fragments: simplexNoise, nsCommon.
 */

export const nsEmitNoise =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform NS_SAMPLER uSource;
uniform int   uMode;      // 0 = additive divergence-free curl velocity, 1 = over-blend simplex RGBA dye
uniform float uScale;
uniform float uStrength;
uniform vec2  uOffset;
uniform float uAlpha;
uniform bool  uColorful;
uniform vec3  uColor;
uniform float uHueOffset;

vec3 nsEmitHsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
#ifdef NS_LAYER_MODE
    vec4 base = texelFetch(uSource, ivec3(ivec2(gl_FragCoord.xy), uLayerIndex), 0);
    vec2 layerShift = vec2(float(uLayerIndex) * 7.13, -float(uLayerIndex) * 5.47);
#else
    vec4 base = texelFetch(uSource, ivec2(gl_FragCoord.xy), 0);
    vec2 layerShift = vec2(0.0);
#endif

    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 p = pnt * max(0.1, uScale) + uOffset + layerShift;

    if (uMode == 0) {
        if (abs(uStrength) <= 1e-6) {
            outColor = base;
            return;
        }
        // Divergence-free streamfunction curl: v = (dpsi/dy, -dpsi/dx)
        float eps = 0.012;
        vec2 pyP = p + vec2(0.0, eps);
        vec2 pyM = p - vec2(0.0, eps);
        vec2 pxP = p + vec2(eps, 0.0);
        vec2 pxM = p - vec2(eps, 0.0);

        float psiYp = snoise(pyP) + 0.5 * snoise(pyP * 2.1 + vec2(17.3, -9.1));
        float psiYm = snoise(pyM) + 0.5 * snoise(pyM * 2.1 + vec2(17.3, -9.1));
        float psiXp = snoise(pxP) + 0.5 * snoise(pxP * 2.1 + vec2(17.3, -9.1));
        float psiXm = snoise(pxM) + 0.5 * snoise(pxM * 2.1 + vec2(17.3, -9.1));

        vec2 curlVel = vec2(psiYp - psiYm, -(psiXp - psiXm)) / (2.0 * eps);
        vec2 vel = clamp(base.xy + curlVel * (uStrength * 0.035), vec2(-25.0), vec2(25.0));
        outColor = vec4(vel, 0.0, 1.0);
    } else {
        if (uAlpha <= 1e-6) {
            outColor = base;
            return;
        }
        float m = smoothstep(0.18, 0.72, snoise(p * 1.35 + vec2(-5.2, 2.8)));
        float w = clamp(m * uAlpha * 0.25, 0.0, 1.0);
        if (w <= 1e-5) {
            outColor = base;
            return;
        }
        vec3 rgb = uColor;
        if (uColorful) {
            float h = fract(0.5 + 0.5 * snoise(p + vec2(3.1, 7.4)) + uHueOffset);
            rgb = nsEmitHsv2rgb(vec3(h, 0.88, 0.96));
        }
        vec4 src = vec4(rgb * w, w);
        outColor = clamp(base * (1.0 - w) + src, vec4(0.0), vec4(1.0));
    }
}
`;
