export const densityTone =
/*glsl*/`
//
//  the tone mapping of a density histogram (SymChaos's picture; moved from its
//  draw_hist_frag so that the colour picture of lib/symhublib/DensityLayers.js takes the
//  same): the lightness from the logarithm of the density, the colour from the mean colour
//  of the hits with its saturation faded to zero at white and black, gamma, then the ink
//  over white (over black when inverted) as a premultiplied colour with its alpha.
//  DensityLayers.densityToneUniforms() sets the uniforms.
//
//  The inks (docs/symchaos_inks_plan.md) take the same curve as the coverage of a density
//  (densityCoverage) and mix in the gamma's space (toneLin, toneEnc); inkOnPaper gives
//  their colour on a paper. densityTone is the inks black on white: 1 - densityCoverage,
//  and densityCoverage when inverted (white on black).
//
uniform float uToneScale;          // the hits of a texel at the mean density
uniform float uToneBrightness;
uniform float uToneContrast;
uniform float uToneGamma;
uniform float uToneSaturation;
uniform float uToneDynamicRange;
uniform bool  uToneInvert;

#define MAXG  1.e5
#define OVERLAY_TYPE_BRIGHTER  0
#define OVERLAY_TYPE_DARKER  1
#define OVERLAY_TYPE_ANY  2

float get_best_g(float c0, float c2, int overlayType){

    float c20 = c2 - c0;
    if(c20 == 0.)
      return MAXG;

    switch(overlayType){
        default:
        case OVERLAY_TYPE_ANY:
            if(c20 < 0.) return -c0/c20;
            else  return (1.-c0)/c20;
        case OVERLAY_TYPE_DARKER:
            if(c20 < 0.) return -c0/c20;
            else return MAXG;
        case OVERLAY_TYPE_BRIGHTER:
            if(c20 < 0.) return MAXG;
            else return (1.-c0)/c20;
    }
}

vec4 extractOverlay(vec4 backcolor, vec4 incolor, int overlayType){

// non premult color
// combination of color c1 with alpha "a"  over color c0 give color c2
// c2 = (1-a) c0 + a c1
// given c2, c0  we have to find best (c1, a)
// c0 - background
// c2 - image to match (incolor)
// trivial solution if we put a = 1; c1 = c2;
// we want to find value "a" closest to 0,
// such that all colors are inside of allowed range (0, 1)
//
// c2-c0 = a (c1-c0)
// let g = 1/a
// (c1-c0) = g(c2-c0)
// c1 = c0 + g(c2-c0)
// c1 = 0, 1 are boundary values
// c0 + g(c2-c0) = 0 => g = -c0/(c2-c0)
// c0 + g(c2-c0) = 1 => g = (1-c0)/(c2-c0)
//
// we have to find minimal positive value of (g > 1) for which c1 is at the boundary [0,1]
// gmin = minimal values of all color components
// a = 1/gmin
// c1 = c0 + gmin (c2-c0)


    float ming = MAXG;
    float g = get_best_g(backcolor.x,incolor.x, overlayType);
    if(g < ming) ming = g;
    g = get_best_g(backcolor.y,incolor.y, overlayType);
    if(g < ming) ming = g;
    g = get_best_g(backcolor.z,incolor.z, overlayType);
    if(g < ming) ming = g;

    float a = 1.;
    if(ming < MAXG)
        a = 1./ming;
    else
        a = 0.;
    // make output premult
    if(a == 0.){
        // overlay is transparent. Premult Color is 0;
        return vec4(0,0,0,0);
    } else {
        float g = 1./a;
        // premult color
        vec4 outcolor;
        outcolor = (backcolor + g * (incolor - backcolor))/g;
        outcolor.w = a;
        return outcolor;
    }
}

vec3 rgb2yuv(vec3 rgb) {
    float y = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
    return vec3(y, 0.493 * (rgb.b - y), 0.877 * (rgb.r - y));
}

vec3 yuv2rgb(vec3 yuv) {
    return
        clamp(
            vec3(yuv.x + (1.0 / 0.877) * yuv.z,
                 yuv.x - 0.39393 * yuv.y - 0.58081 * yuv.z,
                 yuv.x + (1.0 / 0.493) * yuv.y),
            vec3(0.,0.,0.),
            vec3(1.,1.,1.)
        );
}

float smoothLimit(float x, float k) {
    x = 2. * x - 1.;
    float a = pow(abs(x), 1.0 / k);
    return sign(x) * pow(a / (a + 1.), k) * 0.5 + 0.5;
}

//
//  the coverage of count hits: the tone curve without its gamma, 0 to 1 (about 0 where there
//  are no hits, about 1 at the dense places)
//
float densityCoverage(float count){

    float density = count / uToneScale;

    float v = (density == 0.0) ? (-20.0) : (log(density)/log(1000.0));

    return smoothLimit(uToneContrast * v + uToneBrightness, uToneDynamicRange);
}

//
//  a colour into the gamma's space, where inks and paper mix (x^gamma), and back
//
vec3 toneLin(vec3 c){
    return pow(max(c, vec3(0.0)), vec3(uToneGamma));
}
vec3 toneEnc(vec3 c){
    return pow(clamp(c, vec3(0.0), vec3(1.0)), vec3(1.0 / uToneGamma));
}

//
//  the colour c (the gamma's space) of inks on the paper (its colour and alpha), as a
//  premultiplied colour: an opaque paper is painted; on a paper with alpha below 1 the inks
//  are an overlay taken against its colour, over the paper's alpha, so that the result over
//  the paper's own colour is c whatever the alpha (a transparent white paper composes as
//  densityTone does)
//
vec4 inkOnPaper(vec3 c, vec4 paper){
    vec3 rgb = toneEnc(c);
    if (paper.a >= 1.0) return vec4(rgb, 1.0);
    vec4 ink = extractOverlay(vec4(paper.rgb, 1.0), vec4(rgb, 1.0), OVERLAY_TYPE_ANY);
    return ink + (1.0 - ink.a) * vec4(paper.rgb * paper.a, paper.a);
}

//
//  the ink of count hits whose colours sum to colorSum
//
vec4 densityTone(float count, vec3 colorSum){

    float value = densityCoverage(count);
    if (!uToneInvert) value = 1.0 - value;

    vec3 rgb = colorSum / max(count, 1.0);
    vec3 yuv = rgb2yuv(rgb);

    // Use the lightness from the overall density
    yuv.x = value;

    yuv.yz *= uToneSaturation;
    // Fade the saturation to zero at white and black:
    yuv.yz *= value * (1.0 - value) * 4.;

    rgb = yuv2rgb(yuv);

    vec4 rgba = vec4(pow(rgb, vec3(1.0 / uToneGamma)), 1.0);
    if(uToneInvert)
        return extractOverlay(vec4(0.,0.,0.,1.), rgba, OVERLAY_TYPE_BRIGHTER);
    else
        return extractOverlay(vec4(1.,1.,1.,1.), rgba, OVERLAY_TYPE_DARKER);
}
`;
