/**
 * ns_advection.glsl.mjs
 *
 * Semi-Lagrangian advection in conformal coordinates:
 *   coord = vUv - 0.5 * dt * mu(p) * v(p)
 *   result = sample(uSource, coord) / (1 + dissipation * dt)
 *
 * When uIsVelocity is true on curved metrics (H2/S2), applies exact
 * length-preserving geodesic parallel-transport rotation:
 *   theta = dt * (v_y * mu_x - v_x * mu_y)
 */

export const nsAdvection =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform NS_SAMPLER uVelocity;
uniform NS_SAMPLER uSource;
uniform float uDt;
uniform float uDissipation;
uniform bool uIsVelocity;

void main() {
    vec2 vel = NS_SAMPLE(uVelocity, vUv).xy;
    float mu = nsEvalMu(vUv);

    // Velocity is in world units/sec; [-1, 1] maps to UV [0, 1] with factor 0.5
    vec2 coord = clamp(vUv - 0.5 * uDt * mu * vel, vec2(0.0), vec2(1.0));
    vec4 result = NS_SAMPLE(uSource, coord);

    if (uIsVelocity && uMetricKind != NS_METRIC_EUCLIDEAN) {
        vec2 gradMu = nsEvalGradMu(vUv);
        float theta = uDt * (result.y * gradMu.x - result.x * gradMu.y);
        float c = cos(theta);
        float s = sin(theta);
        result.xy = vec2(c * result.x - s * result.y, s * result.x + c * result.y);
    }

    float decay = 1.0 + max(0.0, uDissipation) * uDt;
    outColor = result / decay;
}
`;
