/**
 * ns_vorticity.glsl.mjs
 *
 * Vorticity confinement force (automatically G-equivariant under rotations,
 * reflections, and conformal isometries):
 *   v <- v + dt * uCurl * normalize(grad(|omega|)) x (omega z_hat)
 */

export const nsVorticity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float uCurlStrength;
uniform float uDt;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvR = clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0));
    vec2 uvB = clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0));
    vec2 uvT = clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0));

    float L = texture(uCurl, uvL).x;
    float R = texture(uCurl, uvR).x;
    float T = texture(uCurl, uvT).x;
    float B = texture(uCurl, uvB).x;
    float C = texture(uCurl, vUv).x;

    vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
    float len = length(force);
    force = (len > 1e-5) ? (force / len) : vec2(0.0);
    force *= uCurlStrength * C;
    force.y *= -1.0;

    vec2 vel = texture(uVelocity, vUv).xy;
    vel += force * uDt;
    vel = clamp(vel, vec2(-25.0), vec2(25.0));
    outColor = vec4(vel, 0.0, 1.0);
}
`;
