/**
 * ns_sym_velocity.glsl.mjs
 *
 * General orbifold symmetrization for 2D orthonormal physical velocity fields.
 * Requires prior fragments: isplane, inversiveSampler, inversiveFrame, nsCommon.
 *
 * Uses vUv in [-1, 1]^2 (u_scale = 1, u_center = [0, 0]):
 *   - Inside F (refcount == 0, inDomain == 1): keeps orig texel untouched (zero blur).
 *   - Outside F (refcount > 0, inDomain == 1): samples velocity at p0 = g(p) in F
 *     and pulls it back by the exact orthogonal frame transpose(Q).
 *   - Unreachable (inDomain == 0): smoothly damps velocity toward 0.
 */

export const nsSymVelocity =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform int   uIterations;
uniform float uSymMix;
uniform bool  uUseConformalScale;

void main() {
    vec3 pnt = vec3(vUv, 0.0);
    vec2 origUv = 0.5 * pnt.xy + vec2(0.5);
    vec4 origVal = texture(uSource, origUv);

    mat2 Q = mat2(1.0);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;

    iToFundamentalDomainFrame(pnt, Q, uGroupData, 0, inDomain, refcount, scale, uIterations);

    if (inDomain == 1 && refcount == 0) {
        outColor = origVal;
        return;
    }

    if (inDomain == 0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = vec4(mix(origVal.xy, vec2(0.0), uSymMix), 0.0, 1.0);
        return;
    }

    vec2 v0 = nsSample(uSource, uv0).xy;
    vec2 vSym = transpose(Q) * v0;
    if (uUseConformalScale) {
        vSym /= clamp(scale, 0.05, 20.0);
    }
    outColor = vec4(mix(origVal.xy, vSym, uSymMix), 0.0, 1.0);
}
`;
