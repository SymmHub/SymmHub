/**
 * ns_sym_scalar.glsl.mjs
 *
 * General orbifold symmetrization for scalar/RGBA fields (dye, pressure).
 * Requires prior fragments: isplane, inversiveSampler, nsCommon.
 *
 * Uses vUv in [-1, 1]^2 (u_scale = 1, u_center = [0, 0]) and preserves interior
 * fundamental-domain texels untouched (zero repeated bilinear blur inside F).
 */

export const nsSymScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform int   uIterations;
uniform float uSymMix;

void main() {
    const float EPS = 1.e-7;

    vec3 pnt = vec3(vUv, 0.0);
    vec2 origUv = 0.5 * pnt.xy + vec2(0.5);
    vec4 origVal = texture(uSource, origUv);

    // Fast interior check: points strictly inside F stay crisp (zero resampling).
    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
            alreadyInside = false;
            break;
        }
    }
    if (alreadyInside) {
        outColor = origVal;
        return;
    }

    int inDomain = 0;
    int refcount = 0;
    float scale = 1.0;
    iToFundamentalDomainSampler(pnt, uGroupData, 0, inDomain, refcount, scale, uIterations);

    if (inDomain == 0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    vec2 uv0 = 0.5 * pnt.xy + vec2(0.5);
    if (uv0.x < 0.0 || uv0.x > 1.0 || uv0.y < 0.0 || uv0.y > 1.0) {
        outColor = mix(origVal, vec4(0.0), uSymMix);
        return;
    }

    vec4 symVal = nsSample(uSource, uv0);
    outColor = mix(origVal, symVal, uSymMix);
}
`;
