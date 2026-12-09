export const OVERLAY_PRE =
/*glsl*/`
//
//  overlay items: shared declarations and helpers
//
//  the program of an overlay item is assembled as
//
//     [isplane, utils, inversiveSampler, complex, texUtils, projection, iso_util, grid_util,
//      overlay_pre, overlay_subgroup, overlay_<kind>, overlay_main]
//
//  overlay_<kind> defines
//
//     vec4 getItemColor(vec2 pnt, inout float scale, float pixelSize)
//
//  which returns the premultiplied colour of the item at the point, and may
//  #define OVERLAY_ITEM_SCREEN when it draws in screen space (no projection,
//  no clipping to the unit circle).
//

#define OVERLAY_PRE_DECLS

in vec2 vUv;        // fs input coming from vertex shader

out vec4 outColor;  // premultiplied output colour

uniform sampler2D uSimBuffer;
uniform vec2 uBufCenter;
uniform vec2 uBufScale;

uniform sampler2D uGroupData;
uniform int uIterations;
uniform bool uSymmetry;

// the symmetry of the item is a subgroup of the renderer's group, see overlay_subgroup
uniform bool      uSubEnabled;
uniform sampler2D uSubData;
// the class of the view anchor's cell (applyAnchor), set by each item with a subgroup
uniform int       uAnchorClass;

uniform int uInterpolation;

// transparency of the item, the transparency of the overlay layer included
uniform float uTransparency;

// Pure H^2 Poincare-disk clip circle: (cx, cy, r, side), side = 0 off, +1 inside, -1 outside.
// Bent / Kleinian / Euclidean / spherical groups use side = 0 so all components render.
uniform vec4 uHypClip;

float hypClipMask(vec2 p, float scale, float pixelSize){
    if(uHypClip.w == 0.) return 1.;
    float adist = (length(p - uHypClip.xy) - uHypClip.z) * uHypClip.w;
    // Strictly reject exterior (including NaN/Inf and exterior inversion poles where scale ~ |p|^2)
    if(!(adist < 0.)) return 0.;
    float denom = max(pixelSize * max(scale, 1.e-12), 1.e-12);
    return smoothstep(0., 1., -adist / denom);
}

#ifdef USE_FOLD_GBUFFER
uniform highp sampler2D  uFoldGeomBuf;
uniform highp usampler2D uFoldSubBuf;
int gFoldInDomain = 1;
#endif

// defined in overlay_subgroup
#if !defined(NO_FOLD_CODE) && !defined(USE_FOLD_GBUFFER)
void subFold(inout vec3 pnt, inout float scale, inout int cls, inout int inDomain, int iterations);
#endif
void subCellTransform(int cell, bool inverse, inout vec3 pnt, inout float scale);

#ifndef USE_FOLD_GBUFFER
// apply projection to the point
void applyTransform(inout vec2 pp, inout float scale){

  makeProjection(pp, scale);  // from projection.glsl

}
#endif

#if !defined(NO_FOLD_CODE) && !defined(USE_FOLD_GBUFFER)
// map the point into the fundamental domain
void applySymmetry(inout vec2 pp, sampler2D groupData, inout float scale, bool useSymm, int symIter){

  int groupOffset = 0;
  int inDomain = 0;
  int refcount = 0;

  if(useSymm){
    vec3 pnt = vec3(pp, 0.);
    applyAnchor(pnt, scale);
    iToFundamentalDomainSampler(pnt, groupData, groupOffset, inDomain, refcount, scale, symIter);
    pp = pnt.xy;
  }
}
#endif

//
//  thickness of spherical lens build inside of unit circle
//  s - max thickness
float lens(vec2 p, float s){
    float R = (1. + s*s)/(2.*s);
    float Z = R-s;
    float r2 = dot(p,p);
    float h = sqrt(R*R - r2)-Z;
    return h;
}

//
//  inverse of metric inside of poincare circle
//
float inv_circle_metric(vec2 p, float s){
    return  s *max(0.,(1.-dot(p,p)));
}

//
//  the point of an item: in world coordinates after the projection and,
//  for the items which read the pattern, folded into the fundamental domain
//
struct OverlayPoint {
    vec2  pnt;       // world point after the projection
    float pntscale;  // scale of the projection at pnt
    vec2  pfg;       // pnt folded into the fundamental domain F of the renderer's group
    float gscale;    // scale after that folding
    int   cls;       // class of the cell of pnt, for a subgroup symmetry (0 otherwise)
    int   inDomain;  // 1 when folding reached F (or uSymmetry is false), 0 when iterations ran out
    vec2  pfd;       // pnt folded into the domain of the item's symmetry: the cell T_cls(pfg) for a subgroup, pfg otherwise
    float scale;     // scale after the folding into that domain
    vec2  tpnt;      // pfd in texture coordinates of the pattern buffer
    float mask;      // 1 inside of the pattern buffer, 0 outside
};

#ifndef USE_FOLD_GBUFFER
// projection only: for items drawn in world space (domain, generators, buffer box, world grid)
OverlayPoint overlayWorldPoint(vec2 pnt, float scale){
    OverlayPoint op;
    applyTransform(pnt, scale);
    op.pnt      = pnt;
    op.pntscale = scale;
    op.pfg      = pnt;
    op.gscale   = scale;
    op.cls      = 0;
    op.inDomain = 1;
    op.pfd      = pnt;
    op.scale    = scale;
    op.tpnt     = vec2(0.);
    op.mask     = 1.;
    return op;
}
#endif

#ifdef USE_FOLD_GBUFFER
// Decoupled Fold G-Buffer path: pnt/scale arrive already projected & folded into F
OverlayPoint overlayFoldedPoint(vec2 pnt, float scale, float pixelSize){
    OverlayPoint op;
    op.pnt      = pnt;
    op.pntscale = scale;
    op.pfg      = pnt;
    op.gscale   = scale;
    int cls = (uSymmetry && uSubEnabled) ? int(texelFetch(uFoldSubBuf, ivec2(gl_FragCoord.xy), 0).x) : 0;
    op.cls      = cls;
    op.inDomain = gFoldInDomain;
    vec3 p = vec3(pnt, 0.);
    float s = scale;
    // with a subgroup the domain of the item is the union of the cells: into the cell of the class
    if(uSymmetry && uSubEnabled) subCellTransform(cls, false, p, s);
    op.pfd   = p.xy;
    op.scale = s;
    float bendScale;
    op.tpnt  = world2texBent(op.pfd, uBufScale, uBufCenter, bendScale);
    op.mask  = getTexMask(op.tpnt, pixelSize);
    return op;
}
#elif !defined(NO_FOLD_CODE)
// projection and folding: for items which read the pattern (isolines, limit set) or draw the tiling
OverlayPoint overlayFoldedPoint(vec2 pnt, float scale, float pixelSize){
    OverlayPoint op = overlayWorldPoint(pnt, scale);
    vec3 p = vec3(op.pnt, 0.);
    float s = op.pntscale;
    int cls = 0;
    int inDomain = 1;
    if(uSymmetry){
        inDomain = 0;
        applyAnchor(p, s);
        if(uSubEnabled){
            subFold(p, s, cls, inDomain, uIterations);
        } else {
            int refcount = 0;
            iToFundamentalDomainSampler(p, uGroupData, 0, inDomain, refcount, s, uIterations);
        }
    }
    op.pfg      = p.xy;
    op.gscale   = s;
    op.cls      = cls;
    op.inDomain = inDomain;
    // with a subgroup the domain of the item is the union of the cells: into the cell of the class
    if(uSymmetry && uSubEnabled) subCellTransform(cls, false, p, s);
    op.pfd   = p.xy;
    op.scale = s;
    // map world point into texture coordinates (the pose of the pattern box, bufferPose)
    float bendScale;
    op.tpnt  = world2texBent(op.pfd, uBufScale, uBufCenter, bendScale);
    // texture mask to avoid reading data outside of texture
    op.mask  = getTexMask(op.tpnt, pixelSize);
    return op;
}
#endif
/*glsl*/`;
