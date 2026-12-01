//
//  Lightweight 2-layer transition composite shader (clip, curtain, domain).
//
//  Combines one (clip) or two (curtain / domain) pre-rendered base layer buffers
//  using the active SPlane / analytical SDF / FD-interior SDF / doc-shape SDF.
//  Reads folded domain coordinates (wpnt.xy, scale, status) from uFoldGeomBuf
//  with ZERO folding or permutation code, compiling in ~150 ms on ANGLE/D3D11.
//

export const transitionComposite =
/*glsl*/`
in vec2 vUv;

layout(location = 0) out vec4 outColor;

uniform float u_pixelSize;
uniform sampler2D uGroupData;
uniform bool uSymmetry;
uniform float uTransparency;
// false for Color Tiles (divider hairline drawn across full cell),
// true for Color Images (divider hairline weighted by image alpha).
uniform bool uCutLineAlphaMask;

uniform highp sampler2D uLayerA;
uniform highp sampler2D uLayerB;
uniform highp sampler2D uFoldGeomBuf;

void main() {
    ivec2 pix = ivec2(gl_FragCoord.xy);
    vec4 fg = texelFetch(uFoldGeomBuf, pix, 0);
    if (fg.w < 0.5) {
        outColor = vec4(0.0);
        return;
    }

    vec2 screenWorldP = vUv;
    vec2 pp = vUv;
    float scale = 1.0;

    #ifdef HAS_SPHERICAL_PROJECTION
    if (u_sphericalProjectionEnabled) {
        float sdist = makeSphericalProjection(pp, scale);
        if (sdist > 0.0) {
            outColor = vec4(0.0);
            return;
        }
    }
    #endif

    #ifdef HAS_PROJECTION
    makeProjection(pp, scale);
    #endif

    vec2 projWorldP = pp;
    float projScale = scale;
    vec3 anchorWorldP = vec3(pp, 0.0);
    float anchorScale = scale;
    if (uSymmetry) {
        applyAnchor(anchorWorldP, anchorScale);
    }

    if (uClipEnabled) {
        float clipLine = 0.0;
        float clipMask = evalWorldClip(
            screenWorldP, projWorldP, anchorWorldP,
            u_pixelSize * 1.15, u_pixelSize * projScale * 1.15, u_pixelSize * anchorScale * 1.15,
            uGroupData, clipLine
        );
        if (clipMask <= 0.001 && clipLine <= 0.001) {
            outColor = vec4(0.0);
            return;
        }
        vec4 color = texelFetch(uLayerA, pix, 0) * clipMask;
        color = applyCutLine(color, clipLine);
        outColor = color * (1.0 - uTransparency);
        return;
    }

    if (uMixEnabled) {
        vec3 mixP;
        float aaMix;
        if (uMixSpace == 2) {
            mixP = vec3(fg.xy, 0.0);
            aaMix = u_pixelSize * fg.z * 1.15;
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
        vec4 color;
        if (m <= 0.001) {
            color = texelFetch(uLayerA, pix, 0);
        } else if (m >= 0.999) {
            color = texelFetch(uLayerB, pix, 0);
        } else {
            color = mix(texelFetch(uLayerA, pix, 0), texelFetch(uLayerB, pix, 0), m);
        }
        if (mixLine > 0.001) {
            if (!uCutLineAlphaMask) {
                color = applyCutLine(color, mixLine);
            } else if (color.a > 0.01) {
                color = applyCutLine(color, mixLine * color.a);
            }
        }
        outColor = color * (1.0 - uTransparency);
        return;
    }

    outColor = texelFetch(uLayerA, pix, 0) * (1.0 - uTransparency);
}
`;
