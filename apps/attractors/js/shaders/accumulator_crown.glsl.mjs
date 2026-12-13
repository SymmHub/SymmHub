//
//  the crown of copies (docs/symchaos_crown_plan.md, AttractorCrown.js): one draw after the
//  accumulator's adds, for the points of F near its boundary, copies in the tiles round F, so
//  that the texels along F's sides and the collar outside them get the hits of the
//  neighbouring tiles.
//
//  A vertex reads CROWN_GROUP points of the batch (gl_VertexID: a vertex is the pipeline's
//  cost, a read is cheap) and takes each one's distances to F's sides (uniforms). A point
//  farther than the reach from every side has no copies: most have none. A point within a
//  corner's radius tries the copies of the corner's list, any other the pairings of the sides
//  it is near. Of all the copies of the group's points that land within the reach of F one is
//  drawn, picked at random, with the weight of their number: every copy counts once on
//  average. Its cell with colour: the class of its hit carried across,
//  (w div n) n + Π^-1[w mod n].
//
//  The fragment shader is the accumulator's with CROWN_WEIGHT: the sprite times vertWeight.
//

export const accumulator_crown_vert =
/*glsl*/`

out vec3 vertColor;
out float actualPointSize;
out float vertWeight;    // the copies the drawn one stands for

// the attractor's points into the pattern box (the group's coordinates)
uniform vec2 uTransScale;
uniform vec2 uTransCenter;
uniform float uPointSize;

uniform sampler2D uHistogram;  // the histogram so far (the cap)
uniform sampler2D uPointsData; // the points
uniform float uHistThreshold;  // the cap of the hits a texel
uniform bool uUsePointsAA;

// the cells of the classes (accumulator.glsl.mjs)
uniform int  uLayerCount;
uniform int  uLayerSum;
uniform int  uLayerCols;
uniform vec2 uLayerCell;
uniform vec2 uLayerPitch;

#define CROWN_MAX_SIDES 24
uniform int  uCrownSides;                      // F's sides
uniform vec4 uCrownSide[CROWN_MAX_SIDES];      // their splanes' numbers
uniform vec4 uCrownSideInfo[CROWN_MAX_SIDES];  // x the type, y the reach at the side, z 1 for a side with bounds,
                                               // w the first side paired by the same element (sideElement)
uniform float uCrownReach;                     // a copy is drawn when within this of F
uniform ivec4 uCrownLayout;                    // the elements' table, the corners, their count, the bounds' table
uniform sampler2D uCrownData;                  // the elements, corners, lists, bounds (AttractorCrown.packCrown)
uniform int  uCrownClasses;                    // n, the classes of the cells (1: none)
uniform int  uCrownSeed;                       // the random pick, a number a draw
uniform int  uCrownPoints;                     // the points of the batch, at texel (i mod width, i div width)

#ifndef CROWN_GROUP
#define CROWN_GROUP 4                          // the points a vertex reads
#endif

ivec2 layerOrigin(int c){
    return ivec2(c % uLayerCols, c / uLayerCols) * ivec2(uLayerPitch);
}

vec4 crownUnit(int u){
    return texelFetch(uCrownData, ivec2(u, 0), 0);
}

iSPlane crownSplane(int u){
    return iGeneralSplane(crownUnit(u), int(crownUnit(u + 1).x));
}

iSPlane crownSide(int k){
    return iGeneralSplane(uCrownSide[k], int(uCrownSideInfo[k].x));
}

// is x within the stretch of side k (a bounded wall), the bounds' distances above -margin
bool crownInBounds(int k, vec3 x, float margin){
    if (uCrownSideInfo[k].z < 0.5) return true;
    vec4 b = crownUnit(uCrownLayout.w + k);
    int at = int(b.x);
    int count = int(b.y);
    for (int j = 0; j < count; j++){
        if (iDistance(crownSplane(at + 2*j), x) <= -margin) return false;
    }
    return true;
}

// the copy of x by element e
vec3 crownApply(int e, vec3 x){
    vec4 t = crownUnit(uCrownLayout.x + e);
    int at = int(t.x);
    int count = int(t.z);
    float scale = 1.;
    for (int r = 0; r < count; r++){
        iReflect(crownSplane(at + 2*r), x, scale);
    }
    return x;
}

// is y within the reach of F: every side's distance below it
bool crownWithin(vec3 y){
    for (int k = 0; k < uCrownSides; k++){
        if (iDistance(crownSide(k), y) >= uCrownReach) return false;
    }
    return true;
}

// the cell of element e's copy of a hit in the cell w
int crownCell(int e, int w){
    int n = uCrownClasses;
    if (n <= 1) return w;
    int row = w / n;
    int q = w - row * n;
    int at = int(crownUnit(uCrownLayout.x + e).y);
    vec4 u = crownUnit(at + q / 4);
    int k = q - (q / 4) * 4;
    float c = (k == 0) ? u.x : ((k == 1) ? u.y : ((k == 2) ? u.z : u.w));
    return row * n + int(c + 0.5);
}

uint crownHash(uint x){
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

// a number in [0, 1) for the vertex and the j-th copy
float crownRandom(uint j){
    uint h = crownHash(uint(gl_VertexID) ^ crownHash(uint(uCrownSeed) * 0x9e3779b9u + j * 0x85ebca77u));
    return float(h >> 8u) * (1.0 / 16777216.0);
}

void drop(){
    gl_Position = vec4(-2., -2., 0., 0.);
    gl_PointSize = 1.;
    vertWeight = 0.;
}

// the copies of the point x (the group's coordinates, its data d) within the reach of F, into
// the pick: each copy kept with chance 1/count (count the copies so far)
void crownTry(vec3 x, vec4 d, inout int count, inout vec3 pick, inout int pickE, inout vec4 pickData){
    // near the boundary? (most points are not)
    bool near = false;
    for (int k = 0; k < uCrownSides; k++){
        if (iDistance(crownSide(k), x) > -uCrownSideInfo[k].y) near = true;
    }
    if (!near) return;
    // a point outside F beyond the reach (its fold did not end): no copies
    for (int k = 0; k < uCrownSides; k++){
        if (iDistance(crownSide(k), x) > uCrownSideInfo[k].y && crownInBounds(k, x, 0.)) return;
    }
    // the corner nearest x within its radius
    int corner = -1;
    float best = 1e30;
    for (int c = 0; c < uCrownLayout.z; c++){
        vec4 cu = crownUnit(uCrownLayout.y + 2*c);
        float dc = distance(x.xy, cu.xy);
        if (dc < uCrownReach * cu.z && dc < best) { best = dc; corner = c; }
    }
    if (corner >= 0) {
        vec4 lu = crownUnit(uCrownLayout.y + 2*corner + 1);
        int at = int(lu.x);
        int len = int(lu.y);
        for (int j = 0; j < len; j++){
            int e = int(crownUnit(at + j).x);
            vec3 y = crownApply(e, x);
            if (crownWithin(y)) {
                count++;
                if (crownRandom(uint(count)) * float(count) < 1.) { pick = y; pickE = e; pickData = d; }
            }
        }
    } else {
        // the pairings of the sides x is near, an element once
        int tried = 0;
        for (int k = 0; k < uCrownSides; k++){
            float rk = uCrownSideInfo[k].y;
            if (iDistance(crownSide(k), x) > -rk && crownInBounds(k, x, rk)) {
                int e = int(uCrownSideInfo[k].w + 0.5);
                if ((tried & (1 << e)) != 0) continue;
                tried |= 1 << e;
                vec3 y = crownApply(e, x);
                if (crownWithin(y)) {
                    count++;
                    if (crownRandom(uint(count)) * float(count) < 1.) { pick = y; pickE = e; pickData = d; }
                }
            }
        }
    }
}

void main () {

    vertColor = vec3(0.);
    actualPointSize = 1.;
    int width = textureSize(uPointsData, 0).x;
    int count = 0;
    int pickE = -1;
    vec3 pick = vec3(0.);
    vec4 pickData = vec4(0.);
    for (int j = 0; j < CROWN_GROUP; j++){
        int i = gl_VertexID * CROWN_GROUP + j;
        if (i >= uCrownPoints) break;
        vec4 d = texelFetch(uPointsData, ivec2(i % width, i / width), 0);
        crownTry(vec3(cMul(uTransScale, d.xy) + uTransCenter, 0.), d, count, pick, pickE, pickData);
    }
    if (count == 0) { drop(); return; }

    vec2 pntClip = pick.xy;
    gl_Position = vec4(pntClip, 0, 1);
    vec2 pntHist = 0.5*(pntClip + 1.);
    vec2 res = vec2(textureSize(uHistogram, 0));
    ivec2 iPntHist = ivec2(pntHist*res);
    float hits;
    if (uLayerCount > 1) {
        // the cells: a copy outside the pattern box is dropped (it would land in a neighbour)
        if (abs(pntClip.x) > 1. || abs(pntClip.y) > 1.) { drop(); return; }
        int cls = int(pickData.w);
        if (cls < 0 || cls >= uLayerCount) cls = 0;
        cls = crownCell(pickE, cls);
        if (cls < 0 || cls >= uLayerCount) cls = 0;
        iPntHist = min(ivec2(pntHist*uLayerCell), ivec2(uLayerCell) - 1);
        hits = 0.;
        for (int c = 0; c < uLayerSum; c++){
            hits += texelFetch(uHistogram, layerOrigin(c) + iPntHist, 0).x;
        }
        gl_Position.xy = 2.*(vec2(layerOrigin(cls)) + pntHist*uLayerCell)/res - 1.;
    } else {
        hits = texelFetch(uHistogram, iPntHist, 0).x;
    }
    if (hits >= uHistThreshold) { drop(); return; }

    vertColor = getPointColor(pickData.z);
    actualPointSize = uUsePointsAA ? (ceil(uPointSize) + 1.) : uPointSize;
    gl_PointSize = actualPointSize;
    vertWeight = float(count);
}
`;
