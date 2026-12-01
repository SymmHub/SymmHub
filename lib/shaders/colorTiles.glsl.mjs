export const colorTiles =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;
uniform float uTransparency;

// permutation data
#ifndef USE_GLOBAL_UPERM
uniform uvec4 uPermData[MAX_PERM_COUNT];
#endif
uniform uint uPermSize;

// cell fill
uniform bool uFillCells;
uniform vec4 uCellColors[MAX_COLORS_COUNT];
uniform uint uCellColorPermIndex;
uniform bool uUseOrbit;

#ifdef USE_FOLD_GBUFFER
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;
#endif

void main() {

#ifdef USE_FOLD_GBUFFER
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
    if (fg.w < 0.5) {
        outColor = vec4(0,0,0,0);
        return;
    }
    uvec4 currentPerm = texelFetch(uFoldPermBuf, pix, 0);
    vec4 color = vec4(0.0);
    if (uFillCells) {
        color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
    }
    outColor = color * (1. - uTransparency);
#else
    int groupOffset = 0;
    int inDomain = 0;
    int refcount = 0;

    vec2 screenWorldP = vUv;
    vec2 pp = vUv;
    float scale = 1.;

    #ifdef HAS_SPHERICAL_PROJECTION
    if(u_sphericalProjectionEnabled){
        float sdist = makeSphericalProjection(pp, scale);
        if(sdist > 0.) {
            outColor = vec4(0,0,0,0);
            return;
        }
    }
    #endif

    #ifdef HAS_PROJECTION
    makeProjection(pp, scale);
    #endif

    vec2 projWorldP = pp;
    float projScale = scale;
    vec3 anchorWorldP = vec3(pp, 0.);
    float anchorScale = scale;
    if (uSymmetry) {
        applyAnchor(anchorWorldP, anchorScale);
    }
    #ifdef HAS_TRANSITION
    float clipLine = 0.0;
    float clipMask = evalWorldClip(screenWorldP, projWorldP, anchorWorldP, u_pixelSize * 1.15, u_pixelSize * projScale * 1.15, u_pixelSize * anchorScale * 1.15, uGroupData, clipLine);
    if (clipMask <= 0.001 && clipLine <= 0.001) {
        outColor = vec4(0.0);
        return;
    }
    #endif

    vec3 wpnt = anchorWorldP;
    scale = anchorScale;
    // the fold starts from the view anchor's permutation (inversiveSampler: applyAnchor)
    uvec4 currentPerm = (uSymmetry && uAnchorEnabled) ? uAnchorPerm : perm_identity(uPermSize);

    if(uSymmetry){
        #ifdef USE_GLOBAL_UPERM
        iToFundamentalDomainSamplerPerm24(wpnt, uGroupData, groupOffset, uPermSize, currentPerm, uUseOrbit, inDomain, refcount, scale, uIterations);
        #else
        iToFundamentalDomainSamplerPerm24(wpnt, uGroupData, groupOffset, uPermData, uPermSize, currentPerm, uUseOrbit, inDomain, refcount, scale, uIterations);
        #endif
    }
    if(uSymmetry && inDomain == 0) {
        outColor = vec4(0,0,0,0);
        return;
    }

    vec4 color = vec4(0.0);
    if(uFillCells) {
        #ifdef HAS_TRANSITION
        if (uMixEnabled) {
            vec3 mixP;
            float aaMix;
            if (uMixSpace == 2) {
                mixP = wpnt;
                aaMix = u_pixelSize * scale * 1.15;
            } else if (uMixSplaneType == TRANS_FIELD_DOMAIN) {
                mixP = anchorWorldP;
                aaMix = u_pixelSize * anchorScale * 1.15;
            } else if (uMixSpace == 1) {
                mixP = vec3(projWorldP, 0.0);
                aaMix = u_pixelSize * projScale * 1.15;
            } else {
                mixP = vec3(screenWorldP, 0.0);
                aaMix = u_pixelSize * 1.15;
            }
            float mixLine = 0.0;
            float m = evalPlacementMix(mixP, aaMix, uGroupData, mixLine);
            if (m <= 0.001) {
                color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
            } else if (m >= 0.999) {
                color = uCellColors[get_perm_val(currentPerm, uMixPlacement2)];
            } else {
                vec4 c1 = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
                vec4 c2 = uCellColors[get_perm_val(currentPerm, uMixPlacement2)];
                color = mix(c1, c2, m);
            }
            color = applyCutLine(color, mixLine);
        } else {
            color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
        }
        #else
        color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
        #endif
    }
    #ifdef HAS_TRANSITION
    color *= clipMask;
    color = applyCutLine(color, clipLine);
    #endif
    outColor = color * (1. - uTransparency);
#endif
}
`;
