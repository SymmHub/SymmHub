/**
 * ns_velocity_coupling.glsl.mjs
 *
 * Phase 6B: Unconditionally stable G-symmetric inter-layer drag relaxation
 * for per-class velocity fields (uVelocityLayers, depth N <= 8):
 *     v_mean = (1 / N) * sum_{k=0}^{N-1} v_k
 *     v_k_new = v_mean + uDecay * (v_k - v_mean),   uDecay = exp(-gamma * dt)
 *
 * Also doubles as the 1-pass mean-velocity preview exporter (`uOutputMean = true`)
 * into the primary 2D mVelocity buffer so Colormap / Bumpmap / Slice Plot remain live.
 */

export const nsVelocityCoupling =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform highp sampler2DArray uVelocityLayers;
uniform int   uLayerCount;
uniform int   uLayerIndex;
uniform float uDecay;      // exp(-coupling * dt) in [0, 1]
uniform bool  uOutputMean; // true -> output mean velocity (or layer 0) for 2D preview

void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec2 meanVel = vec2(0.0);
    vec2 selfVel = vec2(0.0);

    int count = max(1, min(uLayerCount, 8));
    for (int k = 0; k < 8; k++) {
        if (k >= count) break;
        vec2 vk = texelFetch(uVelocityLayers, ivec3(pix, k), 0).xy;
        meanVel += vk;
        if (k == uLayerIndex) selfVel = vk;
    }
    meanVel /= float(count);

    if (uOutputMean) {
        outColor = vec4(meanVel, 0.0, 1.0);
        return;
    }

    vec2 coupled = meanVel + clamp(uDecay, 0.0, 1.0) * (selfVel - meanVel);
    outColor = vec4(clamp(coupled, vec2(-25.0), vec2(25.0)), 0.0, 1.0);
}
`;
