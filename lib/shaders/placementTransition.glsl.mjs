//
//  Shared GLSL helpers for animatable World Curtain Split (per-layer clip)
//  and Solution 1 Placement Mixing (splanes + analytical 2D SDFs + FD interior SDF).
//
//  Used by colorTiles, colorImageArray, and colorImageSprites via ColorSymPrograms.
//  When uClipEnabled and uMixEnabled are both false (default), overhead is a
//  single uniform branch.
//

export const placementTransition =
/*glsl*/`
#define TRANS_FIELD_IDENTITY    0
#define TRANS_FIELD_SPHERE      1
#define TRANS_FIELD_PLANE       2
#define TRANS_FIELD_BOX         3
#define TRANS_FIELD_ELLIPSE     4
#define TRANS_FIELD_POLYGON     5
#define TRANS_FIELD_DOMAIN      6
#define TRANS_FIELD_TEX_2D      7
#define TRANS_FIELD_SPRITE_SELF 8

// Sampled 2D SDF texture (used when fieldType == TRANS_FIELD_TEX_2D, e.g. a document shape)
uniform highp sampler2D uTransSdfTex;

#ifndef HAS_SHAPE_TRANSITION
// World-space curtain clip (clips this layer so two layers can split the canvas)
uniform bool  uClipEnabled;
uniform int   uClipSpace;       // 0 = screen-world vUv, 1 = projected plane pp (geodesics / FD)
uniform int   uClipSplaneType;  // 0..2 = iSPlane, 3..6 = analytical SDF, 7 = sampled 2D SDF texture
uniform vec4  uClipSplaneData;  // iSPlane data, or SDF fieldA: (cx, cy, rx/r/half, ry/n/distScale)
uniform vec4  uClipFieldB;      // SDF fieldB: (cosA, sinA, extra, threshold)
uniform float uClipBlur;        // softness in active-space units (0 = crisp pixel AA)
uniform bool  uClipInvert;      // false: keep outside (d > 0), true: keep inside (d < 0)
#endif

// Single-layer placement mix (primary placement outside, uMixPlacement2 inside)
uniform bool  uMixEnabled;
uniform uint  uMixPlacement2;   // second placement index (0..23)
uniform int   uMixSpace;        // 0 = screen-world vUv, 1 = projected pp, 2 = domain FD, 3 = shape/sprite local
uniform int   uMixSplaneType;   // 0..2 = iSPlane, 3..6 = analytical SDF, 7 = 2D SDF tex, 8 = sprite self SDF
uniform vec4  uMixSplaneData;   // iSPlane data, or SDF fieldA
uniform vec4  uMixFieldB;       // SDF fieldB: (cosA, sinA, extra, threshold)
uniform float uMixBlur;
uniform bool  uMixInvert;

// Optional subtle divider hairline along the active level curve d(p) = threshold
uniform bool  uMixShowLine;
uniform vec4  uMixLineColor;    // premultiplied RGBA

// Transform point into shape-local coordinates rotated by -angle where cs = (cosA, sinA)
vec2 transToShapeLocal(vec2 p, vec2 center, vec2 cs) {
    vec2 q = p - center;
    return vec2(cs.x * q.x + cs.y * q.y, -cs.y * q.x + cs.x * q.y);
}

// Evaluate shifted signed distance for fields that do not loop over group walls
// (splanes, analytical SDFs, sampled 2D SDF texture). Keeping the group-wall loop
// (TRANS_FIELD_DOMAIN) out of per-tile/per-sprite inner loops avoids costly FXC
// loop-inlining overhead at shader compile time.
float evalLocalTransitionDistance(int fieldType, vec4 fieldA, vec4 fieldB, vec3 p) {
    if (fieldType <= SPLANE_PLANE) {
        iSPlane sp = iGeneralSplane(fieldA, fieldType);
        return iDistance(sp, p);
    }
    if (fieldType == TRANS_FIELD_BOX) {
        vec2 lp = transToShapeLocal(p.xy, fieldA.xy, fieldB.xy);
        return sdRoundedBox(lp, fieldA.zw, fieldB.z) - fieldB.w;
    }
    if (fieldType == TRANS_FIELD_ELLIPSE) {
        vec2 lp = transToShapeLocal(p.xy, fieldA.xy, fieldB.xy);
        return sdEllipse(lp, fieldA.zw) - fieldB.w;
    }
    if (fieldType == TRANS_FIELD_POLYGON) {
        vec2 lp = transToShapeLocal(p.xy, fieldA.xy, fieldB.xy);
        return sdRegularPolygon(lp, fieldA.z, fieldA.w) - fieldB.w;
    }
    if (fieldType == TRANS_FIELD_TEX_2D) {
        vec2 lp = transToShapeLocal(p.xy, fieldA.xy, fieldB.xy);
        float halfBox = max(fieldA.z, 1e-5);
        vec2 clampedLp = clamp(lp, vec2(-halfBox), vec2(halfBox));
        float outsideBox = length(lp - clampedLp);
        vec2 uv = clampedLp / (2.0 * halfBox) + 0.5;
        float rawD = textureLod(uTransSdfTex, uv, 0.0).r * fieldA.w + outsideBox;
        return rawD - fieldB.w;
    }
    return 1.0;
}

#ifndef HAS_SHAPE_TRANSITION
// Evaluate shifted signed distance d(p) - threshold (< 0 inside, > 0 outside)
float evalTransitionDistance(int fieldType, vec4 fieldA, vec4 fieldB, vec3 p, sampler2D groupData) {
    if (fieldType == TRANS_FIELD_DOMAIN) {
        return iGetFundDomainDistanceSampler(p, groupData, 0) - fieldB.w;
    }
    return evalLocalTransitionDistance(fieldType, fieldA, fieldB, p);
}

// Evaluate world curtain clip alpha in [0, 1] and optional divider hairline weight.
float evalWorldClip(vec2 screenWorldP, vec2 projWorldP, vec3 anchorWorldP, float aaScreen, float aaProj, float aaAnchor, sampler2D groupData, out float lineWeight) {
    lineWeight = 0.0;
    if (!uClipEnabled) return 1.0;
    vec3 p;
    float aa;
    if (uClipSplaneType == TRANS_FIELD_DOMAIN) {
        p = anchorWorldP;
        aa = aaAnchor;
    } else if (uClipSpace == 1) {
        p = vec3(projWorldP, 0.0);
        aa = aaProj;
    } else {
        p = vec3(screenWorldP, 0.0);
        aa = aaScreen;
    }
    float d = evalTransitionDistance(uClipSplaneType, uClipSplaneData, uClipFieldB, p, groupData);
    float w = max(uClipBlur, aa);
    float inside = 1.0 - smoothstep(-w, w, d);
    if (uMixShowLine && uClipSplaneType != SPLANE_IDENTITY) {
        lineWeight = 1.0 - smoothstep(0.0, aa * 1.9, abs(d));
    }
    return uClipInvert ? inside : (1.0 - inside);
}

// Evaluate placement mix factor m in [0, 1] (including TRANS_FIELD_DOMAIN).
//   0 = outside (primary placement), 1 = inside (uMixPlacement2)
float evalPlacementMix(vec3 p, float aa, sampler2D groupData, out float lineWeight) {
    lineWeight = 0.0;
    if (!uMixEnabled) return 0.0;
    float d = evalTransitionDistance(uMixSplaneType, uMixSplaneData, uMixFieldB, p, groupData);
    if (uMixInvert) d = -d;
    float w = max(uMixBlur, aa);
    if (uMixShowLine && uMixSplaneType != SPLANE_IDENTITY) {
        lineWeight = 1.0 - smoothstep(0.0, aa * 1.8, abs(d));
    }
    return 1.0 - smoothstep(-w, w, d);
}
#endif // !HAS_SHAPE_TRANSITION

// Evaluate per-tile / per-sprite placement mix factor (non-domain fields only).
float evalLocalPlacementMix(vec3 p, float aa, out float lineWeight) {
    lineWeight = 0.0;
    if (!uMixEnabled) return 0.0;
    float d = evalLocalTransitionDistance(uMixSplaneType, uMixSplaneData, uMixFieldB, p);
    if (uMixInvert) d = -d;
    float w = max(uMixBlur, aa);
    if (uMixShowLine && uMixSplaneType != SPLANE_IDENTITY) {
        lineWeight = 1.0 - smoothstep(0.0, aa * 1.8, abs(d));
    }
    return 1.0 - smoothstep(-w, w, d);
}

// Overlay optional divider hairline (premultiplied SRC_OVER)
vec4 applyCutLine(vec4 base, float lineWeight) {
    if (lineWeight <= 0.001) return base;
    vec4 ln = uMixLineColor * lineWeight;
    return ln + base * (1.0 - ln.a);
}
`;
