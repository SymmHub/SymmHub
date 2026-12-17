/**
 * ns_init_noise.glsl.mjs
 *
 * Curl-noise divergence-free velocity initializer (uMode == 0) and colorful
 * premultiplied RGBA simplex dye initializer (uMode == 1).
 * Requires prior fragment: simplexNoise (provides snoise(vec2)).
 */

export const nsInitNoise =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform int   uMode;      // 0 = divergence-free curl velocity, 1 = colorful RGBA dye
uniform float uScale;
uniform float uStrength;
uniform vec2  uOffset;
uniform float uAlpha;

vec3 nsHsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main() {
    vec2 pnt = vUv * 2.0 - vec2(1.0);
    vec2 p = pnt * uScale + uOffset;

    if (uMode == 0) {
        // Divergence-free streamfunction curl: v = (dpsi/dy, -dpsi/dx)
        float eps = 0.01;
        float psiYp = snoise(p + vec2(0.0, eps)) + 0.5 * snoise((p + vec2(0.0, eps)) * 2.1 + vec2(17.3, -9.1));
        float psiYm = snoise(p - vec2(0.0, eps)) + 0.5 * snoise((p - vec2(0.0, eps)) * 2.1 + vec2(17.3, -9.1));
        float psiXp = snoise(p + vec2(eps, 0.0)) + 0.5 * snoise((p + vec2(eps, 0.0)) * 2.1 + vec2(17.3, -9.1));
        float psiXm = snoise(p - vec2(eps, 0.0)) + 0.5 * snoise((p - vec2(eps, 0.0)) * 2.1 + vec2(17.3, -9.1));

        vec2 vel = vec2((psiYp - psiYm), -(psiXp - psiXm)) / (2.0 * eps);
        vel *= uStrength * 0.25;
        outColor = vec4(vel, 0.0, 1.0);
    } else {
        float h = fract(0.5 + 0.5 * snoise(p + vec2(3.1, 7.4)));
        float m = smoothstep(-0.2, 0.65, snoise(p * 1.35 + vec2(-5.2, 2.8)));
        vec3 rgb = nsHsv2rgb(vec3(h, 0.85, 0.95));
        float a = clamp(m * uAlpha, 0.0, 1.0);
        outColor = vec4(rgb * a, a);
    }
}
`;
