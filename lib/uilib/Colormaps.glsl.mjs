//=========================================
//
//  cm_utils
//
//=========================================
export const cm_utils = /*glsl*/`
float sstep(float x0, float x1, float x) {

  // Cubic or linear smoothing both work well.
  //return smoothstep(x0,x1,x);
  float denom = x1 - x0;
  if (denom <= 1e-12) return (x >= x0) ? 1.0 : 0.0;
  return clamp((x - x0) / denom, 0.0, 1.0);
}

vec4 toLinear(vec4 c){
    return vec4(pow(c.xyz, vec3(2.2)), c.w);
    //return pow(c,vec4(2.2));
}

vec4 toGamma(vec4 c){
    return vec4(pow(c.xyz, vec3(0.4545)), c.w);
    //return pow(c, vec4(0.4545));
}

vec4 premult(vec4 c){
    return vec4(c.xyz*c.w, c.w);
}
`;

//=========================================
//
//  cm_sampler
//
//=========================================
export const cm_sampler = 
/*glsl*/`
int cmSize(sampler2D tex){
    return textureSize(tex, 0).x/3;
}

float cmEV(sampler2D tex, int index){
    return texelFetch(tex, ivec2(index*3,0),0).x;
}

vec4 cmCL(sampler2D tex, int index){
    return texelFetch(tex, ivec2(index*3 + 1,0),0);
}

vec4 cmCR(sampler2D tex, int index){
    return texelFetch(tex, ivec2(index*3 + 2,0),0);
}


vec4 getInterpColor2(sampler2D tex, int index, float value, float colorFactor){
    
    //return vec4(1,0,0,1);
    //if(index < 0) {
    //    return CL(0);
    //}
    int size = cmSize(tex);
    vec4 c0 = toLinear(cmCR(tex,index));  // start color
    vec4 c1 = toLinear(cmCL(tex,index + 1));  // end color 
    
    float v0 = cmEV(tex,index);
    float v1 = cmEV(tex,index + 1);
    
    float mixFactor = (value - v0)/(v1-v0);
    if(colorFactor != 1.) 
        c0.xyz *= colorFactor;
    return mix(c0, c1, mixFactor);
        
}

vec4 getColormapColorRepeat(sampler2D tex, float value, float colorFactor) {
    int size = cmSize(tex);
    if(size == 1){
        // not useful case, but we need to return something 
        // we return mix of left and right colors 
        return premult(toGamma(mix(cmCL(tex,0),cmCR(tex,0),0.5)));    
    }
    int index = -1;
    float px = 0.5*length(vec2(dFdx(value),dFdy(value))); 
    float vv;
    vec4 c0, c1;
    float vstart = cmEV(tex,0);
    float range = cmEV(tex,size-1) - vstart;
        
    value = vstart + range*fract((value-vstart)/range);
    
    int minIndex = -1;
    float minDist = 1.e10;
    for(int i = 0; i < size; i++){
        float dist = abs(value - cmEV(tex,i));
        if(dist < minDist) {
           minIndex = i;
           minDist = dist;
        }
    }
    if(minIndex < 0) {
        // should not happens 
        return vec4(1,0,1, 1.);       
    } 
    vv = cmEV(tex,minIndex);
    
    if(minIndex == 0){
    
        c0 = getInterpColor2(tex,size-2, value+range, colorFactor); //eft 
        c1 = getInterpColor2(tex,0, value, colorFactor); // right 
        
    } else if(minIndex == (size-1)){
    
        c0 = getInterpColor2(tex,size-2, value, colorFactor); // left 
        c1 = getInterpColor2(tex,0, value-range, colorFactor); // right 
        
    } else {    
    
        c0 = getInterpColor2(tex,minIndex-1, value, colorFactor); // left
        c1 = getInterpColor2(tex,minIndex, value, colorFactor); // right 
    }
    
    return premult(toGamma(mix(c0,c1,sstep(vv-px,vv+px,value))));    

}

vec4 getColormapColorClamp(sampler2D tex, float value, float colorFactor) {

    int size = cmSize(tex);
    int index = -1;
    float px = 0.5*length(vec2(dFdx(value),dFdy(value))); 
    float vv;
    int minIndex = -1;
    vec4 c0, c1;
    if(size == 1) {
        c0 = toLinear(cmCL(tex, 0));
        c1 = toLinear(cmCR(tex, 0));
        vv = cmEV(tex, 0);
        return premult(toGamma(mix(c0,c1,sstep(vv-px,vv+px,value))));            
    }
    
    float minDist = 1.e10;
    minIndex = -1;
    for(int i = 0; i < size; i++){
    float dist = abs(value - cmEV(tex,i));
        if(dist < minDist) {
           minIndex = i;
           minDist = dist;
        }
    }
    if(minIndex == 0) {
        c0 = toLinear(cmCL(tex,0));
        c1 = getInterpColor2(tex, 0, value, colorFactor);
        vv = cmEV(tex,0);    
    }  else if(minIndex == (size-1)){
        c0 = getInterpColor2(tex,size-2, value, colorFactor);
        c1 = toLinear(cmCR(tex,size-1));
        vv = cmEV(tex,size-1);        
    } else {        
        c0 = getInterpColor2(tex,minIndex-1, value, colorFactor); // left of minIndex
        c1 = getInterpColor2(tex,minIndex, value, colorFactor); // right of minIndex
        vv = cmEV(tex,minIndex);
    }
    
    return premult(toGamma(mix(c0,c1,sstep(vv-px,vv+px,value))));    
    
}

#define WRAP_CLAMP 1
#define WRAP_REPEAT 0

vec4 getColormapColor(float value, sampler2D tex, int wrapFilter, float colorFactor) {
    switch(wrapFilter){
        default: 
        case WRAP_REPEAT: 
            return getColormapColorRepeat(tex, value, colorFactor);
        case WRAP_CLAMP: 
            return getColormapColorClamp(tex, value, colorFactor);
        
    }
}
vec4 getColormapColor(float value, sampler2D tex) {
    return getColormapColor(value, tex, WRAP_CLAMP, 1.);
}

// ── Row-indexed colormap lookup for N-row rotated colormap textures ──────────

int cmClampRow(sampler2D tex, int row) {
    int rows = max(1, textureSize(tex, 0).y);
    return clamp(row, 0, rows - 1);
}

float cmEVRow(sampler2D tex, int index, int row) {
    return texelFetch(tex, ivec2(index * 3, row), 0).x;
}

vec4 cmCLRow(sampler2D tex, int index, int row) {
    return texelFetch(tex, ivec2(index * 3 + 1, row), 0);
}

vec4 cmCRRow(sampler2D tex, int index, int row) {
    return texelFetch(tex, ivec2(index * 3 + 2, row), 0);
}

vec4 getInterpColor2Row(sampler2D tex, int index, int row, float value, float colorFactor) {
    vec4 c0 = toLinear(cmCRRow(tex, index, row));
    vec4 c1 = toLinear(cmCLRow(tex, index + 1, row));
    float v0 = cmEVRow(tex, index, row);
    float v1 = cmEVRow(tex, index + 1, row);
    float dv = v1 - v0;
    float mixFactor = (abs(dv) > 1e-12) ? (value - v0) / dv : 0.0;
    if (colorFactor != 1.)
        c0.xyz *= colorFactor;
    return mix(c0, c1, mixFactor);
}

vec4 getColormapColorRepeatRow(sampler2D tex, int row, float value, float colorFactor, float px) {
    int r = cmClampRow(tex, row);
    int size = cmSize(tex);
    if (size <= 0) return vec4(0.0);
    if (size == 1) {
        return premult(toGamma(mix(cmCLRow(tex, 0, r), cmCRRow(tex, 0, r), 0.5)));
    }
    float vstart = cmEVRow(tex, 0, r);
    float range = max(1e-12, cmEVRow(tex, size - 1, r) - vstart);
    value = vstart + range * fract((value - vstart) / range);

    int minIndex = 0;
    float minDist = 1.e10;
    for (int i = 0; i < size; i++) {
        float dist = abs(value - cmEVRow(tex, i, r));
        if (dist < minDist) {
            minIndex = i;
            minDist = dist;
        }
    }
    float vv = cmEVRow(tex, minIndex, r);
    vec4 c0, c1;
    if (minIndex == 0) {
        c0 = getInterpColor2Row(tex, size - 2, r, value + range, colorFactor);
        c1 = getInterpColor2Row(tex, 0, r, value, colorFactor);
    } else if (minIndex == (size - 1)) {
        c0 = getInterpColor2Row(tex, size - 2, r, value, colorFactor);
        c1 = getInterpColor2Row(tex, 0, r, value - range, colorFactor);
    } else {
        c0 = getInterpColor2Row(tex, minIndex - 1, r, value, colorFactor);
        c1 = getInterpColor2Row(tex, minIndex, r, value, colorFactor);
    }
    float p = max(px, 1e-6);
    return premult(toGamma(mix(c0, c1, sstep(vv - p, vv + p, value))));
}

vec4 getColormapColorClampRow(sampler2D tex, int row, float value, float colorFactor, float px) {
    int r = cmClampRow(tex, row);
    int size = cmSize(tex);
    if (size <= 0) return vec4(0.0);
    float p = max(px, 1e-6);
    if (size == 1) {
        vec4 c0 = toLinear(cmCLRow(tex, 0, r));
        vec4 c1 = toLinear(cmCRRow(tex, 0, r));
        float vv = cmEVRow(tex, 0, r);
        return premult(toGamma(mix(c0, c1, sstep(vv - p, vv + p, value))));
    }
    int minIndex = 0;
    float minDist = 1.e10;
    for (int i = 0; i < size; i++) {
        float dist = abs(value - cmEVRow(tex, i, r));
        if (dist < minDist) {
            minIndex = i;
            minDist = dist;
        }
    }
    float vv = cmEVRow(tex, minIndex, r);
    vec4 c0, c1;
    if (minIndex == 0) {
        c0 = toLinear(cmCLRow(tex, 0, r));
        c1 = getInterpColor2Row(tex, 0, r, value, colorFactor);
    } else if (minIndex == (size - 1)) {
        c0 = getInterpColor2Row(tex, size - 2, r, value, colorFactor);
        c1 = toLinear(cmCRRow(tex, size - 1, r));
    } else {
        c0 = getInterpColor2Row(tex, minIndex - 1, r, value, colorFactor);
        c1 = getInterpColor2Row(tex, minIndex, r, value, colorFactor);
    }
    return premult(toGamma(mix(c0, c1, sstep(vv - p, vv + p, value))));
}

vec4 getColormapColorRow(float value, sampler2D tex, int row, int wrapFilter, float colorFactor, float px) {
    if (wrapFilter == WRAP_REPEAT) {
        return getColormapColorRepeatRow(tex, row, value, colorFactor, px);
    }
    return getColormapColorClampRow(tex, row, value, colorFactor, px);
}

// Suppress opaque lowest-stop colors below minValue in clamp mode with an AA edge.
vec4 cmMaskOutside(vec4 cm, float rawT, int wrapFilter, bool maskBelowMin, float px) {
    if (wrapFilter == WRAP_CLAMP && maskBelowMin) {
        float vis = sstep(0.0, 2.0 * max(px, 1e-6), rawT);
        return cm * vis;
    }
    return cm;
}
`;

export const ColormapFragments = {
    cm_fragment: cm_utils + cm_sampler,
    cm_utils,
    cm_sampler,
};
