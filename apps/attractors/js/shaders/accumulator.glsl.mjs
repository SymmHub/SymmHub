//
// accumulation of iterated points 
//


export const accumulator_vert = 
/*glsl*/`

in vec4 a_position; // point in attractor coordinates   
out vec3 vertColor;
out float actualPointSize;

// parameters to transfform attractor point into world coordinates 
uniform vec2 uTransScale;
uniform vec2 uTransCenter;
uniform float uJitter;
uniform float uPointSize;

uniform sampler2D uHistogram;  // previous histogram data 
uniform sampler2D uPointsData; // poiunts data stored in sampler (if(uUseGpu)
uniform bool uUseGpu;          // flag to use pointsData stored in  uPointsData 
uniform float uHistThreshold;  // max accumulation threshold 
uniform bool uUsePointsAA;     // whether to render antialised points 

// colour symmetry (AttractorColorSym.layerGrid): the histogram holds a cell of the pattern box
// for each class of the points; one cell is the plain histogram
uniform int  uLayerCount;      // the cells
uniform int  uLayerSum;        // the first cells, whose sum is the plain histogram (by orbits a row)
uniform int  uLayerCols;       // the columns of their grid
uniform vec2 uLayerCell;       // a cell's size in texels
uniform vec2 uLayerPitch;      // from a cell to the next, texels (the cell and the gutter)

// the texel of the lower left corner of the cell of class c
ivec2 layerOrigin(int c){
    return ivec2(c % uLayerCols, c / uLayerCols) * ivec2(uLayerPitch);
}

void main () {    

    vec4 pntData   = a_position;
    if(uUseGpu){
        // in if(uUseGpu) points attribute is index of point in the sampler
       pntData = texelFetch(uPointsData, ivec2(pntData.xy), 0); 
    }
    float pntValue = pntData.z; // value used for coloring
    float pntId    = pntData.w; // 
    vec2 pndAtt  = pntData.xy;  // point in attractor coordinates 
    
    vertColor = getPointColor(pntValue);
    
    // point in clip coordinates (-1,1)
    vec2 pntClip = cMul(uTransScale,pndAtt) + uTransCenter;     
    gl_Position = vec4(pntClip, 0, 1);
    // point in histogram coordinates (0,1)
    vec2 pntHist = 0.5*(pntClip + 1.); 
    vec2 res = vec2(textureSize(uHistogram, 0));
    ivec2 iPntHist = ivec2(pntHist*res);    
    float hits;
    if(uLayerCount > 1){
        // the cells: a hit outside the pattern box is dropped (one cell clips it; here it
        // would land in a neighbour)
        if(abs(pntClip.x) > 1. || abs(pntClip.y) > 1.){
            gl_Position = vec4(-2,-2,0,0);
            gl_PointSize = 1.;
            return;
        }
        // the class the fold wrote in w (a point not folded yet is of class 0)
        int cls = int(pntData.w);
        if(cls < 0 || cls >= uLayerCount) cls = 0;
        // the cap is on the plain histogram at the texel, the sum of its cells
        iPntHist = min(ivec2(pntHist*uLayerCell), ivec2(uLayerCell) - 1);
        hits = 0.;
        for(int c = 0; c < uLayerSum; c++){
            hits += texelFetch(uHistogram, layerOrigin(c) + iPntHist, 0).x;
        }
        // the hit at its place in the cell of its class
        gl_Position.xy = 2.*(vec2(layerOrigin(cls)) + pntHist*uLayerCell)/res - 1.;
    } else {
        hits = texelFetch(uHistogram,iPntHist,0).x;
    }

    if(hits >= uHistThreshold){
        // too many points hit this pixel already 
        // move point outside of screen 
        gl_Position = vec4(-2,-2,0,0);
        gl_PointSize = 1.;
    } else {
        if(uUsePointsAA) {
            // draw larger point and use Signed Distance Function in fragment shader 
            actualPointSize = (ceil(uPointSize) + 1.);
        } else {
            actualPointSize = uPointSize;
        }
        gl_PointSize = actualPointSize; 
       // gl_Position.xy += uJitter * (qrand2(pntId) - 0.5) / res;
    }
}
`;



export const accumulator_frag = 
/*glsl*/`
in vec3 vertColor;
in float actualPointSize;
#ifdef CROWN_WEIGHT
in float vertWeight;     // the crown's copy stands for this many (accumulator_crown.glsl.mjs)
#endif
out vec4 outColor;

uniform float uPixelSizeFactor;
uniform float uPointSize;
uniform bool uUsePointsAA;
#define POINT_SQUARE 0
#define POINT_CIRCLE 1
#define POINT_CAP 2
#define POINT_GRADIENT_X 3
#define POINT_GRADIENT_Y 4
#define POINT_PYRAMID 5
#define POINT_AA_SQUARE 6

//uniform 
//int uPointShape = POINT_AA_SQUARE;
uniform int uPointShape;// = POINT_CAP;

float linearstep(float edge0, float edge1, float x){
    return  clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
}

float getPointShape(int shape, vec2 pnt){

    switch(shape){
        default: 
        case POINT_SQUARE: 
            return 1.;
        case POINT_CIRCLE: {
            float dist = distance(pnt, vec2(0.5));
            float radius = uPointSize/(2.*actualPointSize);
            float delta = 0.1;
            return (1.-smoothstep(radius-delta, radius, dist));            
        }        
        case POINT_CAP: {
            float dist = distance(pnt, vec2(0.5));
            float radius = uPointSize/(2.*actualPointSize);
            return (1.-smoothstep(0., radius, dist));                    
        }        
        case POINT_GRADIENT_X: {
            return 1.-2.*abs(pnt.x-0.5);
        }        
        case POINT_GRADIENT_Y: {
            return 1.-2.*abs(pnt.y-0.5);
        }        
        case POINT_PYRAMID: {
            float ratio = (actualPointSize/uPointSize);
            vec2 p = ratio*abs(pnt-vec2(0.5));
            return clamp((1.- p.y),0.,1.)*clamp((1.- p.x),0.,1.);
        }        
        case POINT_AA_SQUARE: {
            //float ratio = (actualPointSize/uPointSize);
            // p is in range (0, actualPointSize/2);
            float ps2 = uPointSize/2.+0.5;
            vec2 p = actualPointSize * abs(pnt-vec2(0.5));
            return min(clamp((ps2-p.x), 0., 1.),clamp((ps2-p.y), 0., 1.));

            //float ratio = (actualPointSize/uPointSize);
            //vec2 p = 2.*(pnt-vec2(0.5));//ratio*abs(pnt-vec2(0.5));
            //return clamp((1.-p.x),0.,1.)*clamp((1.-p.y), 0., 1.) ;
        }        
    }
}

void main () {

    // 1. Calculate distance from the center (0.5, 0.5)
    float dist = distance(gl_PointCoord, vec2(0.5));
    // fwidth(dist) calculates how much 'dist' changes between pixels.
    //float delta = fwidth(dist);
    float delta = 0.25;
    // Create a smooth alpha ramp.
    // This maps the edge of the circle (0.5) to a smooth transition.
    // calculate effective circle radius here 
    // because we increased gl_PointSize in vertex shader 
    // float radius = uPointSize/(2.*actualPointSize);

    float alpha = getPointShape(uPointShape, gl_PointCoord);

    outColor = alpha * vec4(1., vertColor);//* uPixelSizeFactor;
#ifdef CROWN_WEIGHT
    outColor *= vertWeight;
#endif
}
`;

