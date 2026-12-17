/**
 * ns_viscosity.glsl.mjs
 *
 * Unconditionally stable implicit Jacobi diffusion step for velocity viscosity:
 *   (I - nu * dt * mu^2 * Delta) v_new = v_0
 */

export const nsViscosity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform sampler2D uVelocityInit;
uniform float uAlpha; // h^2 / (nu * dt)

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 vL = texture(uVelocity, clamp(vUv - vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).xy;
    vec2 vR = texture(uVelocity, clamp(vUv + vec2(texel.x, 0.0), vec2(0.0), vec2(1.0))).xy;
    vec2 vB = texture(uVelocity, clamp(vUv - vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).xy;
    vec2 vT = texture(uVelocity, clamp(vUv + vec2(0.0, texel.y), vec2(0.0), vec2(1.0))).xy;
    vec2 v0 = texture(uVelocityInit, vUv).xy;

    float mu = nsEvalMu(vUv);
    float alpha = uAlpha / max(mu * mu, 1e-4);
    vec2 vel = (vL + vR + vB + vT + alpha * v0) / (4.0 + alpha);
    outColor = vec4(vel, 0.0, 1.0);
}
`;
