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

uniform uvec4 uPermData[MAX_PERM_COUNT];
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
#define MAX_HITS 16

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

// the first n contributions by depth, back-most first (insertion sort; of equal
// depths the earlier first, as the later is on top)
void sortHits(inout vec4 colorBuf[MAX_HITS], inout float zBuf[MAX_HITS], int n){
    for (int i = 1; i < MAX_HITS; i++) {
        if (i >= n) break;
        vec4  keyColor = colorBuf[i];
        float keyZ     = zBuf[i];
        int j = i - 1;
        for (int k = 0; k < MAX_HITS; k++) {
            if (j < 0 || zBuf[j] <= keyZ) break;
            colorBuf[j + 1] = colorBuf[j];
            zBuf[j + 1]     = zBuf[j];
            j--;
        }
        colorBuf[j + 1] = keyColor;
        zBuf[j + 1]     = keyZ;
    }
}

int tileIndexAt(int n){
    uvec4 v = texelFetch(uSpriteIntData, ivec2(2 * MAX_SPRITES + (n >> 2), 0), 0);
    int k = n & 3;
    return int((k == 0) ? v.x : ((k == 1) ? v.y : ((k == 2) ? v.z : v.w)));
}

void main() {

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
        iToFundamentalDomainSamplerPerm24(wpnt, uGroupData, groupOffset, uPermData, uPermSize, currentPerm, uUseOrbit, inDomain, refcount, scale, uIterations);
    }
    if(uSymmetry && inDomain == 0) {
        outColor = vec4(0,0,0,0);
        return;
    }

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

    // the folded point in every tile, with the scale and the permutation there
    vec3  tpos[MAX_TILES];
    float tscale[MAX_TILES];
    uvec4 tperm[MAX_TILES];
    int transformsOffset = fetchInt(uTileData, groupOffset + 1);
    int tileCount = min(min(fetchInt(uTileData, transformsOffset), uTileCount), MAX_TILES);
    for (int j = 0; j < MAX_TILES; j++) {
        if (j >= tileCount) break;
        vec3  v  = wpnt;
        float ss = scale;
        int transformOffset = fetchInt(uTileData, transformsOffset + j + 1);
        int refCount        = fetchInt(uTileData, transformOffset);
        int splanesOffset   = transformOffset + 1;
        for (int r = 0; r < refCount; r++) {
            iSPlane rsp = fetchSplane(uTileData, splanesOffset + r * 2);
            iReflect(rsp, v, ss);
        }
        tpos[j]   = v;
        tscale[j] = ss;
        uvec4 tilePerm = texelFetch(uSpriteIntData, ivec2(2 * MAX_SPRITES + MAX_SPRITE_TILES + j, 0), 0);
        if (uUseOrbit) {
            tperm[j] = compose_perms(tilePerm, currentPerm, uPermSize);
        } else {
            tperm[j] = compose_perms(currentPerm, tilePerm, uPermSize);
        }
    }

    vec4 color = vec4(0.0);
    if(uFillCells) {
        color = uCellColors[get_perm_val(currentPerm, uCellColorPermIndex)];
    }

    // the contributions waiting to be overlaid, by depth (sortHits)
    vec4  colorBuf[MAX_HITS];
    float zBuf[MAX_HITS];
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
        #ifdef HAS_TRANSITION
        uint  slot2      = uint(max(0.0, extra.z + 0.5));
        #endif
        for (int k = 0; k < MAX_TILES; k++) {
            if (k >= tileCnt) break;
            int j = tileIndexAt(firstTile + k);
            vec2 d = (tpos[j].xy - box.xy) / box.z;
            if (max(abs(d.x), abs(d.y)) > 1.0) continue;
            vec2 tc = d * 0.5 + 0.5;
            vec4 rawC;
            if (uUseMipmap) {
                // texels per screen pixel at this copy
                float lod = log2(uSpriteTexSize * u_pixelSize * tscale[j] / (2.0 * box.z));
                rawC = (lod > 0.0) ? textureLod(uSpriteArray, vec3(tc, layerF), lod)
                                   : texture(uSpriteArray, vec3(tc, layerF));
            } else {
                rawC = texture(uSpriteArray, vec3(tc, layerF));
            }
            vec4 c = vec4(0.0);
            #ifndef HAS_TRANSITION
            uint ci = get_perm_val(spritePerm, get_perm_val(tperm[j], info.z & 255u));
            // seen in the tiles of the cosets its layer is listed for alone
            if (((info.z >> (8u + ci)) & 1u) == 0u) continue;
            c = rawC * (uTexAlpha[ci] * box.w);
            c = applyColoring(c, uCellColors[ci], uColoringType);
            #else
            if (!uMixEnabled) {
                uint ci = get_perm_val(spritePerm, get_perm_val(tperm[j], info.z & 255u));
                // seen in the tiles of the cosets its layer is listed for alone
                if (((info.z >> (8u + ci)) & 1u) == 0u) continue;
                c = rawC * (uTexAlpha[ci] * box.w);
                c = applyColoring(c, uCellColors[ci], uColoringType);
            } else {
                float mixLine = 0.0;
                float m;
                if (preMixValid) {
                    m = preMixM;
                    mixLine = preMixLine;
                } else if (uMixSplaneType == TRANS_FIELD_SPRITE_SELF) {
                    float rawD = texture(uSpriteSdfArray, vec3(tc, layerF)).r;
                    float dSelf;
                    float aaSelf;
                    float wSelf;
                    if (uMixFieldB.x > 0.5) {
                        // Normalized per-sprite sweep over [sdfMin, +endPad] in sprite-local [-1, 1] units
                        aaSelf = (u_pixelSize * tscale[j] / max(box.z, 1e-5)) * 1.15;
                        wSelf = max(uMixBlur, aaSelf);
                        float sMin = min(extra.w, -1e-4);
                        float endPad = max(wSelf, 0.005);
                        float thr = mix(sMin, endPad, uMixFieldB.y);
                        dSelf = rawD - thr;
                    } else {
                        // Physical world units: uniform erosion speed across all sprites
                        aaSelf = u_pixelSize * tscale[j] * 1.15;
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
                        aaMix = (u_pixelSize * tscale[j] / max(box.z, 1e-5)) * 1.15;
                    } else {
                        // uMixSpace == 2 (domain, non-TRANS_FIELD_DOMAIN)
                        mixP = tpos[j];
                        aaMix = u_pixelSize * tscale[j] * 1.15;
                    }
                    m = evalLocalPlacementMix(mixP, aaMix, mixLine);
                }
                vec4 c1 = vec4(0.0);
                if (m < 0.999) {
                    uint ci1 = get_perm_val(spritePerm, get_perm_val(tperm[j], info.z & 255u));
                    if (((info.z >> (8u + ci1)) & 1u) != 0u) {
                        c1 = applyColoring(rawC * (uTexAlpha[ci1] * box.w), uCellColors[ci1], uColoringType);
                    }
                }
                vec4 c2 = vec4(0.0);
                if (m > 0.001) {
                    uint ci2 = get_perm_val(spritePerm, get_perm_val(tperm[j], slot2));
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
                z = dot(uTiltVector, tpos[j].xy) + extra.x;
                if (extra.y > 0.0) {
                    z += extra.y * textureLod(uSpriteHeightArray, vec3(tc, layerF), 0.0).r;
                }
            } else {
                // the copy whose centre is nearest the pixel on top: the point of
                // the sprite seen here is that far from its centre
                vec2 dc = tpos[j].xy - box.xy;
                z = -dot(dc, dc);
            }
            if (hits < MAX_HITS) {
                colorBuf[hits] = c;
                zBuf[hits]     = z;
                hits++;
                continue;
            }
            // full: the back-most hit goes under the rest unsorted, never one
            // in front; of equal depths the earliest, as the later is on top
            int back = 0;
            for (int b = 1; b < MAX_HITS; b++) {
                if (zBuf[b] < zBuf[back]) back = b;
            }
            if (z < zBuf[back]) {
                color = overlayColor(color, c);
                continue;
            }
            color = overlayColor(color, colorBuf[back]);
            for (int b = back; b < MAX_HITS - 1; b++) {
                colorBuf[b] = colorBuf[b + 1];
                zBuf[b]     = zBuf[b + 1];
            }
            colorBuf[MAX_HITS - 1] = c;
            zBuf[MAX_HITS - 1]     = z;
        }
        // Single flush/sort site (per sprite when !uUseTilt, or once at the last sprite when uUseTilt)
        // avoids duplicating sortHits() during D3D11/ANGLE compilation.
        if ((!uUseTilt || i == spriteCount - 1) && hits > 0) {
            sortHits(colorBuf, zBuf, hits);
            for (int h = 0; h < MAX_HITS; h++) {
                if (h >= hits) break;
                color = overlayColor(color, colorBuf[h]);
            }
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
