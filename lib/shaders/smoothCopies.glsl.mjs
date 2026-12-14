//
//  smoothCopies.glsl.mjs — one step of a map smoothed over the copies of a point of F near
//  its paired sides, the GPU's half of lib/grouplib/SmoothCopies.js
//  (docs/symchaos_smooth_attractor_plan.md)
//
//      rho(y) = prod over the paired sides j of S(-d_j(y) / delta), 0 across a mirror
//      copies   y_k = g_k x with rho(y_k) > 0, found breadth first by crossing the sides
//               nearer than delta, the point first; at most SMOOTH_K copies, each reached
//               by at most uSmoothMaxDepth crossings (the CPU's limits, the same order)
//      random       the image of the copy drawn with probability rho_k / sum rho
//      mean         sum rho_k f(y_k) / sum rho
//      equivariant  the weighted mean of g_k^-1 f(y_k) in the geometry (affine in the
//                   plane, on the hyperboloid, on the sphere)
//
//  The group comes as uniforms (SmoothCopies.smoothUniforms): the sides as lines and circles,
//  the pairing of each, the fold's transform at that side, as a Moebius matrix (composed in
//  double on the CPU), so that the loops over the sides read no texture. A copy's word is
//  kept as a number, the sides crossed as digits base m + 1, the last the lowest (the CPU's
//  smoothWordCode): g_k^-1 undoes them from the lowest digit up.
//
//  Most points are near no paired side: one pass over the sides tells, and only the others
//  declare the copies' array. WebGL initialises every variable a shader declares, for every
//  point it runs, and a warp runs the path any of its points takes: the array's writes are
//  most of the cost (measured 2026-12-13: 0.24 ms a million points for 16 copies, 0.065 for
//  8), so it holds 3 numbers a copy (its place and the code of its word, whose digits are
//  its depth) and the program comes in sizes (SMOOTH_K, SmoothCopies.SMOOTH_GPU_COPIES, the
//  smallest that holds the group's copies). The images are summed as the copies are found,
//  and random draws by a weighted reservoir, so the array holds all a copy needs.
//
//  The includer defines vec2 smoothMap(vec2 z), the map in the group's coordinates, and
//  calls smoothStep. Needs the complex chunk (cMul, cDiv).
//
export const smoothCopies = /*glsl*/`
#ifndef SMOOTH_K
#define SMOOTH_K 16
#endif
#define SMOOTH_MAX_SIDES 30
#define SMOOTH_MAX_DEPTH 8
// a point is in F when no side is farther out than this (floats: looser than the CPU's)
#define SC_IN_F 1.e-5
#define SC_PLANE 2

uniform int   uSmoothSideCount;   // the sides of F, m
uniform vec4  uSmoothSides[SMOOTH_MAX_SIDES];       // a line: normal, distance; a circle: centre, signed radius; type
uniform vec4  uSmoothMobius[2 * SMOOTH_MAX_SIDES];  // the pairing of side i: (a, b), (c, d)
uniform int   uSmoothReversing;   // bit i: the pairing of side i reverses the orientation
uniform int   uSmoothMode;        // 0 off, 1 random, 2 mean, 3 equivariant
uniform float uSmoothDelta;       // the band's width, in the group's units
uniform int   uSmoothMirrors;     // bit i: side i is a mirror (never crossed)
uniform int   uSmoothMaxDepth;    // the crossings a copy may take
uniform float uSmoothSame;        // two copies nearer than this are one
uniform int   uSmoothGeometry;    // the mean: 0 the plane, 1 the hyperboloid, 2 the sphere
uniform vec3  uSmoothAbsolute;    // its circle (the absolute, the sphere's equator): centre, radius

// the map in the group's coordinates (the includer's)
vec2 smoothMap(vec2 z);

bool scTruncated;   // the last step had more copies with weight than SMOOTH_K
int  scCopies;      // the copies of the last step

bool scMirror(int i){
    return ((uSmoothMirrors >> i) & 1) != 0;
}

// the signed distance of p from side j, as the CPU's iDistanceU4 (positive outside F)
float scDistance(int j, vec2 p){
    vec4 s = uSmoothSides[j];
    if(int(s.w + 0.5) == SC_PLANE) return dot(p, s.xy) - s.z;
    float d = length(p - s.xy) - abs(s.z);
    return (s.z > 0.) ? d : -d;
}

// the pairing of side i (the fold's transform at that side), or its inverse:
// z -> (a w + b)/(c w + d), w = conj z when it reverses the orientation
vec2 scTransform(int i, vec2 p, bool inverse){
    vec4 ab = uSmoothMobius[2 * i];
    vec4 cd = uSmoothMobius[2 * i + 1];
    bool rev = ((uSmoothReversing >> i) & 1) != 0;
    if(!inverse){
        if(rev) p.y = -p.y;
        return cDiv(cMul(ab.xy, p) + ab.zw, cMul(cd.xy, p) + cd.zw);
    }
    vec2 w = cDiv(cMul(cd.zw, p) - ab.zw, ab.xy - cMul(cd.xy, p));
    if(rev) w.y = -w.y;
    return w;
}

// the quintic step: 0 at t <= -1, 1 at t >= 1
float scStep(float t){
    if(t <= -1.) return 0.;
    if(t >= 1.) return 1.;
    float u = 0.5 * (t + 1.);
    return u * u * u * (u * (6. * u - 15.) + 10.);
}

// m: the sides
float scRho(int m, vec2 p){
    float r = 1.;
    for(int j = 0; j < SMOOTH_MAX_SIDES; j++){
        if(j >= m) break;
        float d = scDistance(j, p);
        if(scMirror(j)){
            if(d > SC_IN_F) return 0.;
            continue;
        }
        if(d >= uSmoothDelta) return 0.;
        r *= scStep(-d / uSmoothDelta);
    }
    return r;
}

// the sides crossed to the copy of the code: its digits
int scDepth(int base, int code){
    int depth = 0;
    for(int s = 0; s < SMOOTH_MAX_DEPTH; s++){
        if(code <= 0) break;
        code /= base;
        depth++;
    }
    return depth;
}

// g^-1 p for the copy of the code: the sides crossed undone, the last first
vec2 scCarryBack(int base, int code, vec2 p){
    for(int s = 0; s < SMOOTH_MAX_DEPTH; s++){
        if(code <= 0) break;
        int next = code / base;
        p = scTransform(code - next * base - 1, p, true);
        code = next;
    }
    return p;
}

uint scHash(uint x){
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}

// a number in [0, 1) for the point's seed and its k-th copy
float scRandom(uint seed, int k){
    uint h = scHash(seed ^ scHash(uint(k) * 0x9e3779b9u + 0x85ebca77u));
    return float(h >> 8u) * (1.0 / 16777216.0);
}

// the weighted mean in the geometry (SmoothCopies.geometricMean): a point outside the
// absolute's circle is taken as its inverse, the mean lands outside when most weight is
vec3  scAcc;
float scOutside;

void scMeanAdd(vec2 p, float w){
    if(uSmoothGeometry == 0){
        scAcc.xy += w * p;
        return;
    }
    vec2 u = (p - uSmoothAbsolute.xy) / uSmoothAbsolute.z;
    float r2 = dot(u, u);
    if(uSmoothGeometry == 1){
        if(r2 > 1.){ u /= r2; r2 = 1. / r2; scOutside += w; } else scOutside -= w;
        float d = max(1. - r2, 1.e-7);
        scAcc += w * vec3(2. * u, 1. + r2) / d;
    } else {
        scAcc += w * vec3(2. * u, r2 - 1.) / (1. + r2);
    }
}

// total: the sum of the weights added
vec2 scMeanEnd(float total){
    if(uSmoothGeometry == 0) return scAcc.xy / total;
    vec3 P = scAcc;
    vec2 u;
    if(uSmoothGeometry == 1){
        // the time-like sum of points of the upper sheet, normalised
        P /= sqrt(max(1.e-30, P.z * P.z - dot(P.xy, P.xy)));
        u = P.xy / (1. + P.z);
        if(scOutside > 0.){
            float r2 = dot(u, u);
            if(r2 > 0.) u /= r2;
        }
    } else {
        float len = length(P);
        if(len > 0.) P /= len;
        u = P.xy / (1. - P.z);
    }
    return uSmoothAbsolute.xy + uSmoothAbsolute.z * u;
}

//  one smoothed step of a point x (the group's coordinates) whose plain image is fx0.
//  Returns the copies the step mixed: 0 when x is not in F, 1 when it mixes nothing (the
//  image is then fx0 and code 0). fx: the image; code: under random the code of the copy
//  drawn (0: the point itself, fx is then fx0). seed: the point's and the step's random seed
int smoothStep(vec2 x, vec2 fx0, uint seed, out vec2 fx, out int code){
    fx = fx0;
    code = 0;
    scTruncated = false;
    scCopies = 1;
    int m = uSmoothSideCount;

    // one pass over the sides: x in F, its weight, and a paired side nearer than delta
    float rho0 = 1.;
    bool near = false;
    for(int j = 0; j < SMOOTH_MAX_SIDES; j++){
        if(j >= m) break;
        float d = scDistance(j, x);
        if(d > SC_IN_F){ scCopies = 0; return 0; }
        if(scMirror(j) || d <= -uSmoothDelta) continue;
        near = true;
        rho0 *= scStep(-d / uSmoothDelta);
    }
    if(!near || !(rho0 > 0.)) return 1;

    bool random = (uSmoothMode == 1);
    bool carry = (uSmoothMode == 3);
    int base = m + 1;
    // the copies: x, y, the code of the word
    vec3 cp[SMOOTH_K];
    cp[0] = vec3(x, 0.);
    int n = 1;
    float total = rho0;
    vec2 drawn = x;
    scAcc = vec3(0.);
    scOutside = 0.;
    if(!random) scMeanAdd(fx0, rho0);
    for(int k = 0; k < SMOOTH_K; k++){
        if(k >= n) break;
        vec3 c = cp[k];
        if(scDepth(base, int(c.z)) >= uSmoothMaxDepth) continue;
        for(int i = 0; i < SMOOTH_MAX_SIDES; i++){
            if(i >= m) break;
            if(scMirror(i)) continue;
            float d = scDistance(i, c.xy);
            if(d <= -uSmoothDelta || d >= uSmoothDelta) continue;
            vec2 z = scTransform(i, c.xy, false);
            if(any(isnan(z)) || any(isinf(z))) continue;
            bool seen = false;
            for(int j = 0; j < SMOOTH_K; j++){
                if(j >= n) break;
                vec2 dz = abs(cp[j].xy - z);
                if(dz.x + dz.y < uSmoothSame){ seen = true; break; }
            }
            if(seen) continue;
            float r = scRho(m, z);
            if(!(r > 0.)) continue;
            if(n >= SMOOTH_K){ scTruncated = true; continue; }
            int zc = int(c.z) * base + i + 1;
            cp[n] = vec3(z, float(zc));
            n++;
            total += r;
            if(random){
                // the weighted reservoir: the new copy replaces the draw with probability r / total
                if(scRandom(seed, n) * total < r){ drawn = z; code = zc; }
            } else {
                vec2 f = smoothMap(z);
                if(carry) f = scCarryBack(base, zc, f);
                scMeanAdd(f, r);
            }
        }
    }
    scCopies = n;
    if(n <= 1) return 1;
    if(random){
        if(code != 0) fx = smoothMap(drawn);
    } else {
        fx = scMeanEnd(total);
    }
    return n;
}
`;
