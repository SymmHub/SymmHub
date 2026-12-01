//
//  Color Images of sprites: every item of a drawing in a buffer of its own
//  (lib/drawlib/Sprites.js), shown at its own place and in every copy.
//
//  For a pixel: fold it into the domain with its colour permutation (as
//  colorImageArray does), then map the folded point into every tile the
//  sprites are seen through (uTileData: the tiles' maps from the domain,
//  nearest first, with their permutations). A sprite contributes where one of
//  its tiles sends the point inside its box: the sprite is sampled there and
//  coloured by the cell colour of the tile's permuted slot. The contributions
//  overlay in sprite order, the copies of a sprite meeting at the pixel with
//  the copy whose centre (its box's) is nearest on top: two overlapping copies
//  cut each other along their bisector, whatever tiles their parts lie in (in
//  the order of the tiles they were cut along the tiles' sides, and the cuts
//  changed as the sprite moved across the tiling). With depth sort on they are
//  sorted by the tilt depth of their place - the domain's own tile like any
//  other - plus the
//  sprite's own depth (uSpriteDepth; the sort is on while any is set, with
//  a zero tilt when depth sort is off), plus the height of its picture
//  there (uSpriteHeightArray, the sprites' layout, times uSpriteHeightScale;
//  0: none, not sampled).
//

export const colorImageSprites =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;

uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;
uniform float uTransparency;

#ifndef USE_GLOBAL_UPERM
uniform uvec4 uPermData[MAX_PERM_COUNT];
#endif
uniform uint uPermSize;
uniform bool uUseOrbit;

uniform bool uFillCells;
uniform vec4 uCellColors[MAX_COLORS_COUNT];
uniform uint uCellColorPermIndex;
// 0 = none, 1 = multiply image by cell color, 2 = 1-(cellColor*(1-imgColor)), 3 = hue shift
uniform int uColoringType;
// alpha factor per colour (0.0 = hidden, 1.0 = visible), padded with 1s.
uniform float uTexAlpha[MAX_COLORS_COUNT];

// Tilt: unit direction vector [cos(angle), sin(angle)] for depth-sort compositing.
uniform vec2 uTiltVector;
uniform bool uUseTilt;
uniform bool uUseMipmap;

// the bounds of VisualizationColorSym's sprite path
#define MAX_SPRITES 32
#define MAX_TILES 64
// ivec4s of tile indices: 4 each
#define MAX_SPRITE_TILES 64
#ifndef MAX_HITS
#define MAX_HITS 4
#endif

uniform highp sampler2DArray uSpriteArray;
uniform float uSpriteTexSize;
uniform int uSpriteCount;
// the heights of the sprites' pictures (red, 0 to 1), the layers as uSpriteArray's
uniform highp sampler2DArray uSpriteHeightArray;
// lazy per-sprite interior SDF array (R16F, normalized sprite-local [-1, 1] units)
uniform highp sampler2DArray uSpriteSdfArray;
// Packed sprite float metadata (64x1 RGBA32F) to stay well under mobile MAX_FRAGMENT_UNIFORM_VECTORS (224):
//   texels 0..31:  box (cx, cy, half, opacity)
//   texels 32..63: (depth, heightScale, slot2, sdfMin)
uniform highp sampler2D uSpriteFloatData;
// Packed sprite/tile uint metadata (192x1 RGBA32UI):
//   texels 0..31:    info (firstTile, tileCount, slot | (cosetMask << 8), layerIndex)
//   texels 32..63:   spritePermData
//   texels 64..127:  tileIndex (4 tile indices per uvec4)
//   texels 128..191: tilePermData
uniform highp usampler2D uSpriteIntData;
// the tiles' maps from the domain, packed as a group (DataPacking)
uniform sampler2D uTileData;
uniform int uTileCount;
// Select secondary placement slot (extra.z) for Pass B of 2-layer transitions
uniform bool uUseSlot2;

#ifdef USE_FOLD_GBUFFER
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldPermBuf;
#endif

// Resolve a single sprite slot through the composed domain+tile permutation in O(1)
uint resolveTileSlot(uvec4 currentPerm, uvec4 tilePerm, uint slot, bool useOrbit) {
    return useOrbit
        ? get_perm_val(tilePerm, get_perm_val(currentPerm, slot))
        : get_perm_val(currentPerm, get_perm_val(tilePerm, slot));
}

int tileIndexAt(int n){
    uvec4 v = texelFetch(uSpriteIntData, ivec2(2 * MAX_SPRITES + (n >> 2), 0), 0);
    int k = n & 3;
    return int((k == 0) ? v.x : ((k == 1) ? v.y : ((k == 2) ? v.z : v.w)));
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
    // outside the sprite/tile loop so neither runtime nor FXC repeats them inside the nested loop.
    bool preMixValid = uMixEnabled && uMixSplaneType != TRANS_FIELD_SPRITE_SELF && (uMixSpace < 2 || uMixSplaneType == TRANS_FIELD_DOMAIN);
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

    int transformsOffset = fetchInt(uTileData, groupOffset + 1);
    int tileCount = min(min(fetchInt(uTileData, transformsOffset), uTileCount), MAX_TILES);

    vec4 color = vec4(0.0);
    if(uFillCells) {
        color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
    }

    #if MAX_HITS == 1
    vec4 hc0 = vec4(0.0);
    float hz0 = -1e30;
    #elif MAX_HITS == 4
    // Register-resident 4-slot depth-sorted accumulator (zero thread-local array spill)
    vec4 hc0 = vec4(0.0), hc1 = vec4(0.0), hc2 = vec4(0.0), hc3 = vec4(0.0);
    float hz0 = -1e30, hz1 = -1e30, hz2 = -1e30, hz3 = -1e30;
    #else
    // Configurable depth-sorted accumulator (MAX_HITS slots, maintained back-to-front)
    vec4  hitColor[MAX_HITS];
    float hitZ[MAX_HITS];
    #endif
    int hits = 0;
    int spriteCount = min(uSpriteCount, MAX_SPRITES);

    for (int i = 0; i < MAX_SPRITES; i++) {
        if (i >= spriteCount) break;
        vec4  box        = texelFetch(uSpriteFloatData, ivec2(i, 0), 0);
        vec4  extra      = texelFetch(uSpriteFloatData, ivec2(MAX_SPRITES + i, 0), 0);
        uvec4 info       = texelFetch(uSpriteIntData, ivec2(i, 0), 0);
        uvec4 spritePerm = texelFetch(uSpriteIntData, ivec2(MAX_SPRITES + i, 0), 0);
        int   firstTile  = int(info.x);
        int   tileCnt    = int(info.y);
        float layerF     = float(info.w);
        #if defined(HAS_TRANSITION) || defined(HAS_SHAPE_TRANSITION)
        uint  slot2      = uint(max(0.0, extra.z + 0.5));
        #endif
        for (int k = 0; k < MAX_TILES; k++) {
            if (k >= tileCnt) break;
            int j = tileIndexAt(firstTile + k);
            if (j >= tileCount) continue;
            vec3  tv  = wpnt;
            float tss = scale;
            int transformOffset = fetchInt(uTileData, transformsOffset + j + 1);
            int refCount        = fetchInt(uTileData, transformOffset);
            int splanesOffset   = transformOffset + 1;
            for (int r = 0; r < refCount; r++) {
                iSPlane rsp = fetchSplane(uTileData, splanesOffset + r * 2);
                iReflect(rsp, tv, tss);
            }
            vec2 d = (tv.xy - box.xy) / box.z;
            float pixD = u_pixelSize * tss / max(box.z, 1e-5);
            float aaHalf = uUseMipmap ? min(0.5 * pixD, 1.0) : 0.0;
            vec2 ad = abs(d);
            if (max(ad.x, ad.y) > 1.0 + aaHalf) continue;
            uvec4 tilePermJ = texelFetch(uSpriteIntData, ivec2(2 * MAX_SPRITES + MAX_SPRITE_TILES + j, 0), 0);
            vec2 tc = clamp(d * 0.5 + 0.5, 0.0, 1.0);
            vec4 rawC;
            if (uUseMipmap) {
                // texels per screen pixel at this copy; always use explicit textureLod
                // so divergent tile loops never trigger implicit dFdx/dFdy seams at FD walls
                float lod = log2(0.5 * uSpriteTexSize * pixD);
                rawC = textureLod(uSpriteArray, vec3(tc, layerF), max(lod, 0.0));
                if (aaHalf > 0.0) {
                    vec2 edgeCov = clamp((1.0 + aaHalf - ad) / (2.0 * aaHalf), 0.0, 1.0);
                    rawC *= edgeCov.x * edgeCov.y;
                }
            } else {
                rawC = textureLod(uSpriteArray, vec3(tc, layerF), 0.0);
            }
            if (rawC.a <= 0.0) continue;
            vec4 c = vec4(0.0);
            #if !defined(HAS_TRANSITION) && !defined(HAS_SHAPE_TRANSITION)
            uint slot = uUseSlot2 ? uint(max(0.0, extra.z + 0.5)) : (info.z & 255u);
            uint ci = get_perm_val(spritePerm, resolveTileSlot(currentPerm, tilePermJ, slot, uUseOrbit));
            // seen in the tiles of the cosets its layer is listed for alone
            if (((info.z >> (8u + ci)) & 1u) == 0u) continue;
            c = rawC * (uTexAlpha[ci] * box.w);
            c = applyColoring(c, uCellColors[ci], uColoringType);
            #else
            if (!uMixEnabled) {
                uint ci = get_perm_val(spritePerm, resolveTileSlot(currentPerm, tilePermJ, info.z & 255u, uUseOrbit));
                // seen in the tiles of the cosets its layer is listed for alone
                if (((info.z >> (8u + ci)) & 1u) == 0u) continue;
                c = rawC * (uTexAlpha[ci] * box.w);
                c = applyColoring(c, uCellColors[ci], uColoringType);
            } else {
                float mixLine = 0.0;
                float m;
                #ifndef HAS_SHAPE_TRANSITION
                if (preMixValid) {
                    m = preMixM;
                    mixLine = preMixLine;
                } else
                #endif
                if (uMixSplaneType == TRANS_FIELD_SPRITE_SELF) {
                    float rawD = textureLod(uSpriteSdfArray, vec3(tc, layerF), 0.0).r;
                    float dSelf;
                    float aaSelf;
                    float wSelf;
                    if (uMixFieldB.x > 0.5) {
                        // Normalized per-sprite sweep over [sdfMin, +endPad] in sprite-local [-1, 1] units
                        aaSelf = pixD * 1.15;
                        wSelf = max(uMixBlur, aaSelf);
                        float sMin = min(extra.w, -1e-4);
                        float endPad = max(wSelf, 0.005);
                        float thr = mix(sMin, endPad, uMixFieldB.y);
                        dSelf = rawD - thr;
                    } else {
                        // Physical world units: uniform erosion speed across all sprites
                        aaSelf = u_pixelSize * tss * 1.15;
                        wSelf = max(uMixBlur, aaSelf);
                        dSelf = rawD * box.z - uMixFieldB.z;
                    }
                    if (uMixInvert) dSelf = -dSelf;
                    if (uMixShowLine) {
                        mixLine = 1.0 - smoothstep(0.0, aaSelf * 1.8, abs(dSelf));
                    }
                    m = 1.0 - smoothstep(-wSelf, wSelf, dSelf);
                } else {
                    vec3 mixP;
                    float aaMix;
                    if (uMixSpace == 3) {
                        mixP = vec3(d, 0.0);
                        aaMix = pixD * 1.15;
                    } else {
                        // uMixSpace == 2 (domain, non-TRANS_FIELD_DOMAIN)
                        mixP = tv;
                        aaMix = u_pixelSize * tss * 1.15;
                    }
                    m = evalLocalPlacementMix(mixP, aaMix, mixLine);
                }
                vec4 c1 = vec4(0.0);
                if (m < 0.999) {
                    uint ci1 = get_perm_val(spritePerm, resolveTileSlot(currentPerm, tilePermJ, info.z & 255u, uUseOrbit));
                    if (((info.z >> (8u + ci1)) & 1u) != 0u) {
                        c1 = applyColoring(rawC * (uTexAlpha[ci1] * box.w), uCellColors[ci1], uColoringType);
                    }
                }
                vec4 c2 = vec4(0.0);
                if (m > 0.001) {
                    uint ci2 = get_perm_val(spritePerm, resolveTileSlot(currentPerm, tilePermJ, slot2, uUseOrbit));
                    if (((info.z >> (8u + ci2)) & 1u) != 0u) {
                        c2 = applyColoring(rawC * (uTexAlpha[ci2] * box.w), uCellColors[ci2], uColoringType);
                    }
                }
                c = mix(c1, c2, m);
                if (mixLine > 0.001 && c.a > 0.01) {
                    c = applyCutLine(c, mixLine * c.a);
                }
            }
            #endif
            if (c.a <= 0.0) continue;
            float z;
            if (uUseTilt) {
                z = dot(uTiltVector, tv.xy) + extra.x;
                if (extra.y > 0.0) {
                    z += extra.y * textureLod(uSpriteHeightArray, vec3(tc, layerF), 0.0).r;
                }
            } else {
                // the copy whose centre is nearest the pixel on top: the point of
                // the sprite seen here is that far from its centre
                vec2 dc = tv.xy - box.xy;
                z = -dot(dc, dc);
            }
            #if MAX_HITS == 1
            if (hits == 0) {
                hc0 = c; hz0 = z; hits = 1;
            } else if (z < hz0) {
                color = overlayColor(color, c);
            } else {
                color = overlayColor(color, hc0);
                hc0 = c; hz0 = z;
            }
            #elif MAX_HITS == 4
            if (hits == 0) {
                hc0 = c; hz0 = z; hits = 1;
            } else if (hits == 1) {
                if (z < hz0) { hc1 = hc0; hz1 = hz0; hc0 = c; hz0 = z; }
                else { hc1 = c; hz1 = z; }
                hits = 2;
            } else if (hits == 2) {
                if (z < hz0) { hc2 = hc1; hz2 = hz1; hc1 = hc0; hz1 = hz0; hc0 = c; hz0 = z; }
                else if (z < hz1) { hc2 = hc1; hz2 = hz1; hc1 = c; hz1 = z; }
                else { hc2 = c; hz2 = z; }
                hits = 3;
            } else if (hits == 3) {
                if (z < hz0) { hc3 = hc2; hz3 = hz2; hc2 = hc1; hz2 = hz1; hc1 = hc0; hz1 = hz0; hc0 = c; hz0 = z; }
                else if (z < hz1) { hc3 = hc2; hz3 = hz2; hc2 = hc1; hz2 = hz1; hc1 = c; hz1 = z; }
                else if (z < hz2) { hc3 = hc2; hz3 = hz2; hc2 = c; hz2 = z; }
                else { hc3 = c; hz3 = z; }
                hits = 4;
            } else {
                if (z < hz0) {
                    color = overlayColor(color, c);
                } else {
                    color = overlayColor(color, hc0);
                    if (z < hz1) { hc0 = c; hz0 = z; }
                    else if (z < hz2) { hc0 = hc1; hz0 = hz1; hc1 = c; hz1 = z; }
                    else if (z < hz3) { hc0 = hc1; hz0 = hz1; hc1 = hc2; hz1 = hz2; hc2 = c; hz2 = z; }
                    else { hc0 = hc1; hz0 = hz1; hc1 = hc2; hz1 = hz2; hc2 = hc3; hz2 = hz3; hc3 = c; hz3 = z; }
                }
            }
            #else
            if (hits < MAX_HITS) {
                int pos = hits;
                for (int s = MAX_HITS - 1; s >= 1; s--) {
                    if (s > hits) continue;
                    if (z < hitZ[s - 1]) {
                        hitColor[s] = hitColor[s - 1];
                        hitZ[s]     = hitZ[s - 1];
                        pos = s - 1;
                    } else {
                        break;
                    }
                }
                hitColor[pos] = c;
                hitZ[pos]     = z;
                hits++;
            } else {
                if (z < hitZ[0]) {
                    color = overlayColor(color, c);
                } else {
                    color = overlayColor(color, hitColor[0]);
                    int pos = MAX_HITS - 1;
                    for (int s = 0; s < MAX_HITS - 1; s++) {
                        if (z < hitZ[s + 1]) {
                            pos = s;
                            break;
                        }
                        hitColor[s] = hitColor[s + 1];
                        hitZ[s]     = hitZ[s + 1];
                    }
                    hitColor[pos] = c;
                    hitZ[pos]     = z;
                }
            }
            #endif
        }
        // Single flush site (per sprite when !uUseTilt, or once at the last sprite when uUseTilt)
        if ((!uUseTilt || i == spriteCount - 1) && hits > 0) {
            #if MAX_HITS == 1
            color = overlayColor(color, hc0);
            #elif MAX_HITS == 4
            if (hits > 0) color = overlayColor(color, hc0);
            if (hits > 1) color = overlayColor(color, hc1);
            if (hits > 2) color = overlayColor(color, hc2);
            if (hits > 3) color = overlayColor(color, hc3);
            #else
            for (int h = 0; h < MAX_HITS; h++) {
                if (h >= hits) break;
                color = overlayColor(color, hitColor[h]);
            }
            #endif
            hits = 0;
        }
    }

    #ifdef HAS_TRANSITION
    color *= clipMask;
    color = applyCutLine(color, clipLine);
    #endif
    outColor = color * (1. - uTransparency);
}
`;
