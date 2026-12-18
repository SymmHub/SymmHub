/**
 * gl_sym_scalar.glsl.mjs
 *
 * Zero-interior-blur scalar orbifold symmetrization (used when colorMode === 'off')
 * reading either the precomputed Fold LUT (`uUseFoldLut == true`) or direct
 * `iToFundamentalDomainSampler` fallback.
 *
 * Requires prior fragments: isplane, inversiveSampler, GL_common.
 */
export const GL_symScalar =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform highp sampler2D uFoldGeom;
uniform bool  uUseFoldLut;
uniform int   uIterations;
uniform float uSymMix;

void main() {
    ivec2 I = ivec2(gl_FragCoord.xy);
    vec4 origVal = texelFetch(uSource, I, 0);

    if (uUseFoldLut) {
        vec4 fg = texelFetch(uFoldGeom, I, 0);
        if (fg.w > 0.5 && fg.w < 1.5) {
            outColor = origVal;
            return;
        }
        if (fg.w < 0.5) {
            outColor = mix(origVal, vec4(0.0), uSymMix);
            return;
        }
        vec4 symVal = glSample(uSource, fg.xy);
        outColor = mix(origVal, symVal, uSymMix);
        return;
    }

    const float INSIDE_EPS = 1.e-5;
    vec3 pnt = vec3(vUv, 0.0);

    int domainOffset = fetchInt(uGroupData, 0);
    int domainSize = fetchInt(uGroupData, domainOffset);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    int domainSplanesOffset = domainOffset + 1;

    bool alreadyInside = true;
    for (int g = 0; g < domainSize; g++) {
        iSPlane sp = fetchSplane(uGroupData, domainSplanesOffset + g * 2);
        if (iDistance(sp, pnt) > INSIDE_EPS && inWallBounds(uGroupData, wallsOffset, g, pnt)) {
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
    vec4 symVal = glSample(uSource, uv0);
    outColor = mix(origVal, symVal, uSymMix);
}
`;
