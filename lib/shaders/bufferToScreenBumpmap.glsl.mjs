export const bufferToScreenBumpmap = 

/*glsl*/`
in vec2 vUv;
out vec4 outColor;


uniform float u_pixelSize; 

uniform sampler2D uSimBuffer;
uniform vec2 uBufCenter;
uniform vec2 uBufScale;
uniform int uDataSource;

uniform sampler2D uGroupData;
uniform int uIterations; 
uniform bool uSymmetry;

#ifdef USE_FOLD_GBUFFER
uniform highp sampler2D uFoldGeomBuf;
#else
// apply projection and symmetry mapping transform to the inout vec2 pnt

void applyTransform(inout vec2 pp, sampler2D groupData, inout float scale){
  
  int groupOffset = 0;
  int inDomain = 0;
  int refcount = 0;
  
  makeProjection(pp, scale);  // from projection.glsl
  
  if(uSymmetry){
    vec3 pnt = vec3(pp, 0.);
    applyAnchor(pnt, scale);
    iToFundamentalDomainSampler(pnt, groupData, groupOffset, inDomain, refcount, scale, uIterations);
    pp = pnt.xy;
  }  
}
#endif

#define USE_MIPMAP  
#ifdef USE_MIPMAP 
uniform bool uUseMipmap;
uniform sampler2D uMipmapData;
#endif  // USE_MIPMAP 


uniform float uMinValue, uMaxValue;
uniform float uBumpHeight;
uniform float uBumpSmoothFactor;

uniform int uBumpStyle;// = HEIGHT_STYLE_WAVE;
uniform float uTransparency;

float heightFromPoint(vec2 uv, float scale){
    // map world point into texture coordinates (the pose of the pattern box, bufferPose)
    float bendScale;
    vec2 tpnt = world2texBent(uv, uBufScale, uBufCenter, bendScale);
    
    float mask = getTexMask(tpnt, u_pixelSize); 
    
    float value = getDataSouceValue(texture_biquad(uSimBuffer, tpnt), uDataSource);
    float height = value2height(value, uBumpStyle, uBumpSmoothFactor, uMinValue, uMaxValue);
        
    #ifdef USE_MIPMAP 
    if(uUseMipmap) {
        #define TSIZE(tex) float(textureSize(tex,0).x) 
        #define LOD(tex) (log2(TSIZE(tex)*u_pixelSize*scale*length(uBufScale)*bendScale))
        
        float mipmapLevel = LOD(uMipmapData);        

        if(mipmapLevel > 0.) {
            height = textureLod(uMipmapData, tpnt, mipmapLevel).x;
        }
    } 
    #endif // ifdef USE_MIPMAP
    
    height = height / max(scale, 1e-6);

    return height * mask;
}

#ifdef USE_FOLD_GBUFFER
float heightAtFoldPx(ivec2 px, ivec2 maxPx, vec4 fallback){
    vec4 fg = texelFetch(uFoldGeomBuf, clamp(px, ivec2(0), maxPx), 0);
    vec4 g = (fg.w < 0.5) ? fallback : fg;
    return heightFromPoint(g.xy, g.z);
}

vec3 getNormalGBuf(ivec2 px, ivec2 maxPx, vec4 fgC, vec3 sn, float bumpHeight){
    float dd = max(0.00001, (2. * u_pixelSize));
    float f_x = heightAtFoldPx(px - ivec2(2, 0), maxPx, fgC);
    float fx  = heightAtFoldPx(px + ivec2(2, 0), maxPx, fgC);
    float fy  = heightAtFoldPx(px + ivec2(0, 2), maxPx, fgC);
    float f_y = heightAtFoldPx(px - ivec2(0, 2), maxPx, fgC);

    float dfdx = (fx - f_x) / (2. * dd);
    float dfdy = (fy - f_y) / (2. * dd);

    return normalize(sn - vec3(dfdx, dfdy, 0.) * bumpHeight);
}
#else
float heightFunc(vec2 uv){
    float scale = 1.;
    applyTransform(uv, uGroupData, scale);
    return heightFromPoint(uv, scale);
}

vec3 getNormal(vec3 p0,vec3 sn, float bumpHeight){
    
    // BUMP MAPPING - PERTURBING THE NORMAL
    //
    
    float dd = max(0.00001, (2.*u_pixelSize));
    vec2 e = vec2(dd, 0.);
    //float f   = heightFunc(p0.xy); 
    float f_x = heightFunc(p0.xy - e); 
    float fx  = heightFunc(p0.xy + e); 
    float fy  = heightFunc(p0.xy + e.yx);       
    float f_y = heightFunc(p0.xy - e.yx);       
    
    // Using the above to determine the dx and dy function gradients.
    float dfdx = (fx - f_x)/(2.*dd); // Change in X
    float dfdy = (fy - f_y)/(2.*dd); 
    
    // HW derivatives produce artifacts 
    //float dfdx = dFdx(f)/u_pixelSize;
    //float dfdy = dFdy(f)/u_pixelSize;

    
    return normalize( sn - vec3(dfdx, dfdy, 0)*bumpHeight); 
              
}
#endif


void main() {

    vec2 pp = vUv;  
    vec3 pn = vec3(0,0,-1); // plane normal 
    vec3 sp;
    vec3 sn;

#ifdef USE_FOLD_GBUFFER
    ivec2 maxPx = textureSize(uFoldGeomBuf, 0) - ivec2(1);
    ivec2 px = clamp(ivec2(gl_FragCoord.xy), ivec2(0), maxPx);
    vec4 fgC = texelFetch(uFoldGeomBuf, px, 0);
    if (fgC.w < 0.5) {
        outColor = vec4(0,0,0,0);
        return;
    }
    sp = vec3(pp, 0.);
    sn = getNormalGBuf(px, maxPx, fgC, pn, uBumpHeight);
#else
    float scale = 1.;
    
    #ifdef HAS_SPHERICAL_PROJECTION
    if(u_sphericalProjectionEnabled){
        float sdist = makeSphericalProjection(pp, scale);
        if(sdist > 0.) { // signed distance to sphere 
            outColor = vec4(0,0,0,0);
            return;
        }
    }        
    #endif  //HAS_SPHERICAL_PROJECTION

    // point in world coordinates 
    vec3 wpnt = vec3(pp, 0.);
    sp = wpnt;
    sn = getNormal(wpnt, pn, uBumpHeight);
#endif
    
    vec3 lp = vec3(-0.3, .2, -2); // Light position - Back from the screen.
    vec3 ld = lp - sp;
    float lDist = max(length(ld), 0.001);
    ld /= lDist;
    float atten = min(1./(1. + lDist*0.125 + lDist*lDist*0.05), 64.);
    vec3 rd = vec3(0.,0.,1.);

    

    float diff = max(dot(sn, ld), 0.);  

    // Enhancing the diffuse value a bit. Made up.
    diff = pow(diff, 2.)*0.66 + pow(diff, 4.)*0.34; 
    // Specular highlighting.
    float spec = pow(max(dot( reflect(-ld, sn), -rd), 0.),16.); 
    // surface color 
    vec3 texCol = vec3(0.2, 0.13, 0.1);
    
    //vec3 col = (texCol*(diff*1. + 0.125) + (texCol*.5 + .5)*vec3(0.5, 0.5, 0.5)*spec)*atten;
    vec3 col = (texCol*(diff) + (texCol*.5 + .5)*vec3(0.5, 0.5, 0.5)*spec)*atten;
    
    col += col*vec3(1)*diff;
    
    // Rough gamma correction, and we're done.
    outColor = vec4(sqrt(min(col, 1.)), 1.)*(1.-uTransparency);

}
/*glsl*/`;
