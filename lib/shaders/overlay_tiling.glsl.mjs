export const OVERLAY_TILING =
/*glsl*/`
//
//  overlay item: edges of the tiling (the sides of the fundamental domain seen through the symmetry)
//
uniform float uTilingWidth;
uniform vec4  uTilingColor;

vec4 getItemColor(vec2 pnt, inout float scale, float pixelSize){

    OverlayPoint op = overlayFoldedPoint(pnt, scale, pixelSize);
    float halfW = 0.5 * uTilingWidth + 0.5;
    bool outerRim = false;
    if(op.inDomain == 0){
#ifdef USE_FOLD_GBUFFER
        // Keep the outer AA half of the reached region's boundary solid and smooth
        // without drawing any unconverged lines beyond the boundary.
        ivec2 pix = ivec2(gl_FragCoord.xy);
        ivec2 sz  = textureSize(uFoldGeomBuf, 0);
        int rad   = clamp(int(ceil(halfW)), 1, 6);
        float r2  = (halfW + 0.5) * (halfW + 0.5);
        for(int j = 0; j <= 12; j++){
            int dy = j - rad;
            if(dy > rad) break;
            for(int i = 0; i <= 12; i++){
                int dx = i - rad;
                if(dx > rad) break;
                if((dx == 0 && dy == 0) || float(dx*dx + dy*dy) > r2) continue;
                ivec2 q = clamp(pix + ivec2(dx, dy), ivec2(0), sz - ivec2(1));
                if(texelFetch(uFoldGeomBuf, q, 0).w > 0.5){
                    outerRim = true;
                    break;
                }
            }
            if(outerRim) break;
        }
        if(!outerRim) return vec4(0.);
#else
        return vec4(0.);
#endif
    }
    float clip = hypClipMask(op.pfg, op.gscale, pixelSize);
    if(clip <= 0.) return vec4(0.);

    // the sides of F at the folded point are the walls of the cell of the point;
    // with a subgroup only the walls between two H-tiles are edges of the tiling of H
    float tilingDens = 0.;
    float maxDistPix = -1.e6;
    float pixScale = max(pixelSize * op.gscale, 1.e-12);
    int domainSize = getDomainSize(uGroupData, 0);
    int wallsOffset = getWallsOffset(uGroupData, 0);
    for(int gindex = 0; gindex < domainSize; gindex++){
        // past the ends of its stretch a side is no edge of the tiling (inWallBounds)
        if(!inWallBounds(uGroupData, wallsOffset, gindex, vec3(op.pfg, 0.))) continue;
        iSPlane sp = getSplane(uGroupData, 0, gindex);
        float signedPix = iDistance(sp, vec3(op.pfg, 0.)) / pixScale;
        maxDistPix = max(maxDistPix, signedPix);
        if(uSubEnabled && !subIsBoundary(op.cls, gindex)) continue;
        float dens = smoothstep(0.5,-0.5, abs(signedPix) - 0.5*uTilingWidth);
        tilingDens = max(tilingDens, dens);
    }
    // On the outer AA rim or when symmetry is off, clip strictly to F + half line width
    if((outerRim || !uSymmetry) && !(maxDistPix <= halfW)) return vec4(0.);
    return (tilingDens * clip) * uTilingColor;
}
/*glsl*/`;
