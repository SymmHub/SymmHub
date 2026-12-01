export const colorImageArray = 
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;

uniform highp sampler2DArray uImageArray;
uniform int uNumImages;

uniform vec2 uBufCenter;
uniform vec2 uBufScale;
uniform int uDataSource;

uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;
uniform int uInterpolation;
uniform float uTransparency;

// array of permutations, 
// each permutation may have up to 24 integer elements (0-23) 
// each of 4 components of uvec4 are packing 6 integers each (0-23)
// 5 bits are enough for each integer (2^5 = 32 > 24)
// 6 * 5 = 30 bits are packed into each uvec4 component
// 
#ifndef USE_GLOBAL_UPERM
uniform uvec4 uPermData[MAX_PERM_COUNT];
#endif
// size of permutation,  
uniform uint uPermSize;

// 
uniform bool uFillCells;
uniform vec4 uCellColors[MAX_COLORS_COUNT];
uniform uint uCellColorPermIndex;
uniform uint uTexPermIndex;
uniform bool uUseCrown;
uniform bool uUseOrbit;
// 0 = none, 1 = multiply image by cell color, 2 = 1-(cellColor*(1-imgColor))
uniform int uColoringType;

// Tilt: unit direction vector [cos(angle), sin(angle)] for depth-sort compositing.
uniform vec2 uTiltVector;
// When true, crown tiles are sorted by z = dot(uTiltVector, tc) before compositing.
uniform bool uUseTilt;
uniform bool uUseMipmap;

#ifndef MAX_CROWN_COUNT
#define MAX_CROWN_COUNT 20
#endif
uniform sampler2D uCrownData;
uniform uvec4 uCrownPermData[MAX_CROWN_COUNT];
// alpha factor per texture layer (0.0 = hidden, 1.0 = visible), padded with 1s.
uniform float uTexAlpha[MAX_COLORS_COUNT];

#ifdef USE_FOLD_GBUFFER
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;
#endif

vec4 getImageComponentData(vec2 wpnt, highp sampler2DArray imageArray, vec2 imgScale,  vec2 imgCenter, uint componentIndex, float blurRadius, bool useMipmap, float scale){
    // Map world point into texture coordinates (the pose of the pattern box, bufferPose).
    float bendScale;
    vec2 tc = bufBentCoord(cMul(imgScale, (wpnt - imgCenter)), bendScale);
    // coordinates in [0,1] to feed to texture
    vec2 tpnt = tc + vec2(0.5, 0.5);
    tc = abs(tc);
    // signed distance to texture box, negative inside, zero at edge, positive outside
    float sdb = max(tc.x, tc.y) - 0.5;
    // edge mask
    float mask = 1. - smoothstep(-blurRadius, blurRadius, sdb);
    if (useMipmap) {
        float texSize = float(textureSize(imageArray, 0).x);
        float lod = log2(texSize * u_pixelSize * scale * length(imgScale) * bendScale);
        if (lod > 0.0) {
            return textureLod(imageArray, vec3(tpnt, float(componentIndex)), lod) * mask;
        }
    }
    return textureLod(imageArray, vec3(tpnt, float(componentIndex)), 0.0) * mask;
}

vec3 rgb2oklch(vec3 color);
vec3 oklch2rgb(vec3 oklch);

// Sample one image/color contribution for a given placement slot, optionally mixing
// with uMixPlacement2 across the active placement SPlane / SDF (world, domain, or shape-local).
vec4 samplePlacementImage(
    vec3 v,
    float ss,
    #ifdef HAS_TRANSITION
    bool preMixValid,
    float preMixM,
    float preMixLine,
    #endif
    highp sampler2DArray imageArray,
    float texAlpha[MAX_COLORS_COUNT],
    vec2 imgScale,
    vec2 imgCenter,
    uvec4 perm,
    uint texIndex,
    float blurWidth,
    int coloringType,
    vec4 cellColors[MAX_COLORS_COUNT],
    bool useMipmap
) {
    #if !defined(HAS_TRANSITION) && !defined(HAS_SHAPE_TRANSITION)
    uint imgIdx = get_perm_val(perm, texIndex);
    if (texAlpha[imgIdx] <= 0.0) return vec4(0.0);
    vec4 imgColor = texAlpha[imgIdx] * getImageComponentData(v.xy, imageArray, imgScale, imgCenter, imgIdx, blurWidth, useMipmap, ss);
    return applyColoring(imgColor, cellColors[imgIdx], coloringType);
    #else
    if (!uMixEnabled) {
        uint imgIdx = get_perm_val(perm, texIndex);
        if (texAlpha[imgIdx] <= 0.0) return vec4(0.0);
        vec4 imgColor = texAlpha[imgIdx] * getImageComponentData(v.xy, imageArray, imgScale, imgCenter, imgIdx, blurWidth, useMipmap, ss);
        return applyColoring(imgColor, cellColors[imgIdx], coloringType);
    }

    float mixLine = 0.0;
    float m;
    #ifdef HAS_SHAPE_TRANSITION
    vec3 mixP;
    float aaMix;
    if (uMixSpace == 3) {
        float bendScale;
        vec2 tc = bufBentCoord(cMul(imgScale, (v.xy - imgCenter)), bendScale);
        mixP = vec3(tc, 0.0);
        aaMix = u_pixelSize * ss * length(imgScale) * bendScale * 1.15;
    } else {
        // uMixSpace == 2 (domain, non-TRANS_FIELD_DOMAIN)
        mixP = v;
        aaMix = u_pixelSize * ss * 1.15;
    }
    m = evalLocalPlacementMix(mixP, aaMix, mixLine);
    #else
    if (preMixValid) {
        m = preMixM;
        mixLine = preMixLine;
    } else {
        vec3 mixP;
        float aaMix;
        if (uMixSpace == 3) {
            float bendScale;
            vec2 tc = bufBentCoord(cMul(imgScale, (v.xy - imgCenter)), bendScale);
            mixP = vec3(tc, 0.0);
            aaMix = u_pixelSize * ss * length(imgScale) * bendScale * 1.15;
        } else {
            // uMixSpace == 2 (domain, non-TRANS_FIELD_DOMAIN)
            mixP = v;
            aaMix = u_pixelSize * ss * 1.15;
        }
        m = evalLocalPlacementMix(mixP, aaMix, mixLine);
    }
    #endif

    vec4 c1 = vec4(0.0);
    if (m < 0.999) {
        uint idx1 = get_perm_val(perm, texIndex);
        if (texAlpha[idx1] > 0.0) {
            c1 = texAlpha[idx1] * getImageComponentData(v.xy, imageArray, imgScale, imgCenter, idx1, blurWidth, useMipmap, ss);
            c1 = applyColoring(c1, cellColors[idx1], coloringType);
        }
    }
    vec4 c2 = vec4(0.0);
    if (m > 0.001) {
        uint idx2 = get_perm_val(perm, uMixPlacement2);
        if (texAlpha[idx2] > 0.0) {
            c2 = texAlpha[idx2] * getImageComponentData(v.xy, imageArray, imgScale, imgCenter, idx2, blurWidth, useMipmap, ss);
            c2 = applyColoring(c2, cellColors[idx2], coloringType);
        }
    }
    vec4 res = mix(c1, c2, m);
    if (mixLine > 0.001 && res.a > 0.01) {
        res = applyCutLine(res, mixLine * res.a);
    }
    return res;
    #endif
}


//
// Crown rendering — unified direct & depth-sorted variant.
// Keeping a single crown loop avoids duplicating the heavy inner body during
// D3D11/ANGLE shader compilation (cutting compile time roughly in half).
// When useTilt is false, visible contributions overlay directly in loop order;
// when useTilt is true, they are collected, insertion-sorted by
//   z = dot(tiltVector, bufBentCoord(cMul(imgScale, v.xy - imgCenter)))
// and composited back-to-front with overlayColor().
//
vec4 getImageArrayCrown(vec3 pnt,
                        #ifdef HAS_TRANSITION
                        bool preMixValid,
                        float preMixM,
                        float preMixLine,
                        #endif
                        highp sampler2DArray imageArray,
                        float texAlpha[MAX_COLORS_COUNT],
                        vec2 imgScale,
                        vec2 imgCenter,
                        sampler2D groupData,
                        int groupOffset,
                        float scale,
                        uvec4 permData[MAX_CROWN_COUNT],
                        uint permSize,
                        uvec4 currentPerm,
                        bool useOrbit,
                        uint texIndex,
                        float blurWidth,
                        int coloringType,
                        vec4 cellColors[MAX_COLORS_COUNT],
                        bool useTilt,
                        vec2 tiltVector,
                        bool useMipmap) {

    int transformsOffset = fetchInt(groupData, groupOffset + 1);
    int transformsCount  = fetchInt(groupData, transformsOffset);
    int loopCount = min(transformsCount, MAX_CROWN_COUNT);

    vec4 color = vec4(0.0);
    vec4  colorBuf[MAX_CROWN_COUNT];
    float zBuf[MAX_CROWN_COUNT];
    int   count = 0;

    for (int g = 0; g < loopCount; g++) {
        vec3  v  = pnt;
        float ss = scale;

        int transformOffset        = fetchInt(groupData, transformsOffset + g + 1);
        int refCount               = fetchInt(groupData, transformOffset);
        int transformSplanesOffset = transformOffset + 1;

        for (int r = 0; r < refCount; r++) {
            iSPlane rsp = fetchSplane(groupData, transformSplanesOffset + r * 2);
            iReflect(rsp, v, ss);
        }
        uvec4 gperm = permData[g];
        uvec4 perm;
        if(useOrbit) {
            perm = compose_perms(gperm, currentPerm, permSize);
        } else {
            perm = compose_perms(currentPerm, gperm, permSize);
        }

        vec4 imgColor = samplePlacementImage(
            v, ss,
            #ifdef HAS_TRANSITION
            preMixValid, preMixM, preMixLine,
            #endif
            imageArray, texAlpha, imgScale, imgCenter, perm, texIndex, blurWidth, coloringType, cellColors, useMipmap);
        if (imgColor.w > 0.0) {
            if (useTilt) {
                if (count < MAX_CROWN_COUNT) {
                    float bs;
                    vec2 tc = bufBentCoord(cMul(imgScale, v.xy - imgCenter), bs);
                    colorBuf[count] = imgColor;
                    zBuf[count]     = dot(tiltVector, tc);
                    count++;
                }
            } else {
                color = overlayColor(color, imgColor);
            }
        }
    }

    if (useTilt && count > 0) {
        // Insertion sort by z (ascending = back-most first).
        for (int i = 1; i < MAX_CROWN_COUNT; i++) {
            if (i >= count) break;
            vec4  keyColor = colorBuf[i];
            float keyZ     = zBuf[i];
            int j = i - 1;
            for (int k = 0; k < MAX_CROWN_COUNT; k++) {
                if (j < 0 || zBuf[j] <= keyZ) break;
                colorBuf[j + 1] = colorBuf[j];
                zBuf[j + 1]     = zBuf[j];
                j--;
            }
            colorBuf[j + 1] = keyColor;
            zBuf[j + 1]     = keyZ;
        }
        // Composite in z-order (back to front).
        for (int i = 0; i < MAX_CROWN_COUNT; i++) {
            if (i >= count) break;
            color = overlayColor(color, colorBuf[i]);
        }
    }

    return color;
}


void main() {

    int groupOffset = 0;

#ifdef USE_FOLD_GBUFFER
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
    if (fg.w < 0.5) {
        outColor = vec4(0,0,0,0);
        return;
    }
    vec3 wpnt = vec3(fg.xy, 0.);
    float scale = fg.z;
    uvec4 currentPerm = texelFetch(uFoldPermBuf, pix, 0);
#else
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
#endif

    #ifdef HAS_TRANSITION
    // Hoist loop-invariant transition fields (world/projected curtain and domain-interior SDF)
    // outside the crown loop so neither runtime nor FXC repeats them per crown tile.
    bool preMixValid = uMixEnabled && (uMixSpace < 2 || uMixSplaneType == TRANS_FIELD_DOMAIN);
    float preMixM = 0.0;
    float preMixLine = 0.0;
    if (preMixValid) {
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
        preMixM = evalPlacementMix(mixP, aaMix, uGroupData, preMixLine);
    }
    #endif

    vec4 color = vec4(0.0);
    if(uFillCells) {
        color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
    }
    float blurWidth = u_pixelSize * 0.5;
    if(uUseCrown){
        // Crown: accumulate neighbour-cell contributions.
        vec4 crownColor = getImageArrayCrown(
            wpnt,
            #ifdef HAS_TRANSITION
            preMixValid, preMixM, preMixLine,
            #endif
            uImageArray, uTexAlpha, uBufScale, uBufCenter, uCrownData, groupOffset, scale, uCrownPermData, uPermSize, currentPerm, uUseOrbit, uTexPermIndex, blurWidth, uColoringType, uCellColors, uUseTilt, uTiltVector, uUseMipmap);
        color = overlayColor(color, crownColor);
    } else {
        // Main tile: single image (or SPlane/SDF-mixed placement pair).
        vec4 layer = samplePlacementImage(
            wpnt, scale,
            #ifdef HAS_TRANSITION
            preMixValid, preMixM, preMixLine,
            #endif
            uImageArray, uTexAlpha, uBufScale, uBufCenter, currentPerm, uTexPermIndex, blurWidth, uColoringType, uCellColors, uUseMipmap);
        if (layer.w > 0.0) {
            color = overlayColor(color, layer);
        }
    }
    #ifdef HAS_TRANSITION
    color *= clipMask;
    color = applyCutLine(color, clipLine);
    #endif
    outColor = color * (1. - uTransparency);
    //outColor = vec4(1.,0,0,1.)*mask;
    
}
`;

