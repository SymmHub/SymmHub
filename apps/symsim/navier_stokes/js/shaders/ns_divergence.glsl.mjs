/**
 * ns_divergence.glsl.mjs
 *
 * Conservative flux divergence in conformal coordinates:
 *   div = 0.5 * ((vR.x / muR - vL.x / muL) + (vT.y / muT - vB.y / muB))
 * Optionally enforces reflective outer-box boundary walls when symmetry is off.
 */

export const nsDivergence =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uVelocity;
uniform bool uReflectiveBoundary;

void main() {
    vec2 texel = 1.0 / vec2(textureSize(uVelocity, 0));
    vec2 uvL = vUv - vec2(texel.x, 0.0);
    vec2 uvR = vUv + vec2(texel.x, 0.0);
    vec2 uvB = vUv - vec2(0.0, texel.y);
    vec2 uvT = vUv + vec2(0.0, texel.y);

    vec2 C = texture(uVelocity, vUv).xy;
    float muC = nsEvalMu(vUv);

    float L = texture(uVelocity, clamp(uvL, vec2(0.0), vec2(1.0))).x / nsEvalMu(clamp(uvL, vec2(0.0), vec2(1.0)));
    float R = texture(uVelocity, clamp(uvR, vec2(0.0), vec2(1.0))).x / nsEvalMu(clamp(uvR, vec2(0.0), vec2(1.0)));
    float T = texture(uVelocity, clamp(uvT, vec2(0.0), vec2(1.0))).y / nsEvalMu(clamp(uvT, vec2(0.0), vec2(1.0)));
    float B = texture(uVelocity, clamp(uvB, vec2(0.0), vec2(1.0))).y / nsEvalMu(clamp(uvB, vec2(0.0), vec2(1.0)));

    if (uReflectiveBoundary) {
        if (uvL.x < 0.0) L = -C.x / muC;
        if (uvR.x > 1.0) R = -C.x / muC;
        if (uvT.y > 1.0) T = -C.y / muC;
        if (uvB.y < 0.0) B = -C.y / muC;
    }

    float div = 0.5 * (R - L + T - B);
    outColor = vec4(div, 0.0, 0.0, 1.0);
}
`;
