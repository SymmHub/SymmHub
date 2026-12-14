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
//      shortest     the images folded into F, each moved to its copy nearest the anchor (the
//                   heaviest copy's image, then the last mean), the weighted mean in the
//                   geometry, twice; carried back into the heaviest copy's image's tile by its
//                   fold, kept as a Moebius map (ScMap)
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
//  With SMOOTH_CELLS the map acts on a subgroup's orbifold (SymChaos's colour rule 'subgroup
//  domain', SmoothCopies.smoothCellPoint): the point comes as z = T_c x with its class c in
//  scCell0, x in F; the copies of z by the subgroup are T_{c_k} y_k, y_k the copies of x as
//  above and c_k the class walked from c along y_k's word. One that is z again (a side inside
//  the subgroup's domain) maps as z (fx0); equivariant carries an image back by
//  T_c g_k^-1 T_{c_k}^-1. The includer then defines smoothCellNext (the class table) and
//  smoothCellMove (T_c and its inverse) and sets scCell0.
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
// shortest: the passes that fold an image, the means taken (SmoothCopies.SMOOTH_FOLD_ITER,
// SMOOTH_SHORTEST_PASSES), the part by which a copy must be nearer to be taken
#define SC_FOLD_ITER 32
#define SC_SHORTEST_PASSES 2
#define SC_NEARER 1.e-6
// a point is in F when no side is farther out than this (floats: looser than the CPU's)
#define SC_IN_F 1.e-5
#define SC_PLANE 2

uniform int   uSmoothSideCount;   // the sides of F, m
uniform vec4  uSmoothSides[SMOOTH_MAX_SIDES];       // a line: normal, distance; a circle: centre, signed radius; type
uniform vec4  uSmoothMobius[2 * SMOOTH_MAX_SIDES];  // the pairing of side i: (a, b), (c, d)
uniform int   uSmoothReversing;   // bit i: the pairing of side i reverses the orientation
uniform int   uSmoothMode;        // 0 off, 1 random, 2 mean, 3 equivariant, 4 shortest
uniform float uSmoothDelta;       // the band's width, in the group's units
uniform int   uSmoothMirrors;     // bit i: side i is a mirror (never crossed)
uniform int   uSmoothMaxDepth;    // the crossings a copy may take
uniform float uSmoothSame;        // two copies nearer than this are one
uniform int   uSmoothGeometry;    // the mean, shortest's gaps: 0 the plane, 1 the hyperboloid, 2 the sphere
uniform vec3  uSmoothAbsolute;    // its circle (the absolute, the sphere's equator): centre, radius

// the map in the group's coordinates (the includer's)
vec2 smoothMap(vec2 z);

bool scTruncated;   // the last step had more copies with weight than SMOOTH_K
int  scCopies;      // the copies of the last step

#ifdef SMOOTH_CELLS
// the subgroup's domain, the includer's: the class across side, T_cls p (or its inverse; cls 0: p)
int smoothCellNext(int cls, int side);
vec2 smoothCellMove(int cls, vec2 p, bool inverse);
int scCell0;        // the class of the point the step takes (the includer sets it)
#endif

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

#ifdef SMOOTH_CELLS
// the class walked from scCell0 along the word of the code, the first side crossed first
int scCellOf(int base, int code){
    int depth = scDepth(base, code);
    int pw = 1;
    for(int s = 1; s < SMOOTH_MAX_DEPTH; s++){
        if(s >= depth) break;
        pw *= base;
    }
    int c = scCell0;
    for(int s = 0; s < SMOOTH_MAX_DEPTH; s++){
        if(s >= depth) break;
        int d = code / pw;
        code -= d * pw;
        pw /= base;
        c = smoothCellNext(c, d - 1);
    }
    return c;
}
#endif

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

// ---- shortest ---------------------------------------------------------------------------

// the gap of two points in the geometry, growing with their distance (SmoothCopies.geometryGap)
float scGap(vec2 p, vec2 q){
    if(uSmoothGeometry == 0){
        vec2 d = p - q;
        return dot(d, d);
    }
    vec2 u = (p - uSmoothAbsolute.xy) / uSmoothAbsolute.z;
    vec2 v = (q - uSmoothAbsolute.xy) / uSmoothAbsolute.z;
    float u2 = dot(u, u), v2 = dot(v, v);
    if(uSmoothGeometry == 1){
        if(u2 > 1.){ u /= u2; u2 = 1. / u2; }
        if(v2 > 1.){ v /= v2; v2 = 1. / v2; }
        vec2 d = u - v;
        return dot(d, d) / (max(1. - u2, 1.e-12) * max(1. - v2, 1.e-12));
    }
    vec2 d = u - v;
    return dot(d, d) / ((1. + u2) * (1. + v2));
}

// a Moebius map z -> (a w + b)/(c w + d), w = conj z when r (scTransform's form)
struct ScMap {
    vec4 ab;
    vec4 cd;
    bool r;
};

vec2 scApplyInverse(ScMap g, vec2 p){
    vec2 w = cDiv(cMul(g.cd.zw, p) - g.ab.zw, g.ab.xy - cMul(g.cd.xy, p));
    if(g.r) w.y = -w.y;
    return w;
}

// the pairing of side j after g: z -> T_j(g(z))
ScMap scAfter(int j, ScMap g){
    vec4 nab = uSmoothMobius[2 * j];
    vec4 ncd = uSmoothMobius[2 * j + 1];
    bool rj = ((uSmoothReversing >> j) & 1) != 0;
    vec2 a = g.ab.xy, b = g.ab.zw, c = g.cd.xy, d = g.cd.zw;
    // T_j reverses: conj(M w) = conj(M) conj(w)
    if(rj){ a.y = -a.y; b.y = -b.y; c.y = -c.y; d.y = -d.y; }
    ScMap h;
    h.ab = vec4(cMul(nab.xy, a) + cMul(nab.zw, c), cMul(nab.xy, b) + cMul(nab.zw, d));
    h.cd = vec4(cMul(ncd.xy, a) + cMul(ncd.zw, c), cMul(ncd.xy, b) + cMul(ncd.zw, d));
    h.r = (g.r != rj);
    // the matrix up to a factor: kept near 1
    float s = max(max(length(h.ab.xy), length(h.ab.zw)), max(length(h.cd.xy), length(h.cd.zw)));
    if(s > 0.){ h.ab /= s; h.cd /= s; }
    return h;
}

// p folded into F by the pairings (SmoothCopies.smoothFold); with track, g gets the fold's
// sides after it (the fold of p is then g)
vec2 scFold(vec2 p, bool track, inout ScMap g){
    int m = uSmoothSideCount;
    for(int it = 0; it < SC_FOLD_ITER; it++){
        bool moved = false;
        for(int j = 0; j < SMOOTH_MAX_SIDES; j++){
            if(j >= m) break;
            if(scDistance(j, p) > SC_IN_F){
                p = scTransform(j, p, false);
                if(track) g = scAfter(j, g);
                moved = true;
            }
        }
        if(!moved) break;
    }
    return p;
}

// the copy of b nearest a, by the walk over the tiles across F's sides (SmoothCopies.nearestCopy)
vec2 scNearest(int base, vec2 b, vec2 a){
    int m = uSmoothSideCount;
    float best = scGap(b, a);
    int code = 0;
    for(int s = 0; s < SMOOTH_MAX_DEPTH; s++){
        if(s >= uSmoothMaxDepth) break;
        int bi = -1;
        float gap = best * (1. - SC_NEARER);
        for(int i = 0; i < SMOOTH_MAX_SIDES; i++){
            if(i >= m) break;
            vec2 c = scTransform(i, b, false);
            if(any(isnan(c)) || any(isinf(c))) continue;
            float d = scGap(c, a);
            if(d < gap){ gap = d; bi = i; }
        }
        if(bi < 0) break;
        code = code * base + bi + 1;
        best = gap;
        a = scTransform(bi, a, true);
    }
    // g b: the sides of the walk, the last first
    for(int s = 0; s < SMOOTH_MAX_DEPTH; s++){
        if(code <= 0) break;
        int next = code / base;
        b = scTransform(code - next * base - 1, b, false);
        code = next;
    }
    return b;
}

//  one smoothed step of a point x (the group's coordinates) whose plain image is fx0.
//  Returns the copies the step mixed: 0 when x is not in F, 1 when it mixes nothing (the
//  image is then fx0 and code 0). fx: the image; code: under random the code of the copy
//  drawn (0: the point itself, fx is then fx0). seed: the point's and the step's random seed.
//  With SMOOTH_CELLS x is the point in the subgroup's domain, T_scCell0 of a point of F
int smoothStep(vec2 x, vec2 fx0, uint seed, out vec2 fx, out int code){
    fx = fx0;
    code = 0;
    scTruncated = false;
    scCopies = 1;
    int m = uSmoothSideCount;
#ifdef SMOOTH_CELLS
    // the point of F the copies are of; z0 the point the map took
    vec2 z0 = x;
    if(scCell0 > 0) x = smoothCellMove(scCell0, z0, true);
#endif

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
    bool shortest = (uSmoothMode == 4);
    int base = m + 1;
    // the copies: x, y, the code of the word
    vec3 cp[SMOOTH_K];
    cp[0] = vec3(x, 0.);
    int n = 1;
    float total = rho0;
    vec2 drawn = x;
    scAcc = vec3(0.);
    scOutside = 0.;
    if(!random && !shortest) scMeanAdd(fx0, rho0);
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
#ifdef SMOOTH_CELLS
            // the copy in the subgroup's domain; z0 itself maps as z0
            int ck = scCellOf(base, zc);
            vec2 zh = smoothCellMove(ck, z, false);
            vec2 dh = abs(zh - z0);
            bool self = (dh.x + dh.y < uSmoothSame);
            if(random){
                if(scRandom(seed, n) * total < r){ drawn = zh; code = self ? 0 : zc; }
            } else if(self){
                scMeanAdd(fx0, r);
            } else {
                vec2 f = smoothMap(zh);
                if(carry){
                    // h^-1 = T_c g^-1 T_ck^-1
                    f = scCarryBack(base, zc, smoothCellMove(ck, f, true));
                    f = smoothCellMove(scCell0, f, false);
                }
                scMeanAdd(f, r);
            }
#else
            if(random){
                // the weighted reservoir: the new copy replaces the draw with probability r / total
                if(scRandom(seed, n) * total < r){ drawn = z; code = zc; }
            } else if(!shortest){
                vec2 f = smoothMap(z);
                if(carry) f = scCarryBack(base, zc, f);
                scMeanAdd(f, r);
            }
#endif
        }
    }
    scCopies = n;
    if(n <= 1) return 1;
    if(shortest){
        // the heaviest copy (the first of the heaviest)
        int kb = 0;
        float wb = rho0;
        for(int k = 1; k < SMOOTH_K; k++){
            if(k >= n) break;
            float r = scRho(m, cp[k].xy);
            if(r > wb){ wb = r; kb = k; }
        }
        // the images folded into F; the heaviest copy's fold kept
        vec2 img[SMOOTH_K];
        ScMap ga = ScMap(vec4(1., 0., 0., 0.), vec4(0., 0., 1., 0.), false);
        for(int k = 0; k < SMOOTH_K; k++){
            if(k >= n) break;
            vec2 f = (k == 0) ? fx0 : smoothMap(cp[k].xy);
            img[k] = scFold(f, k == kb, ga);
        }
        vec2 anchor = img[kb];
        for(int pass = 0; pass < SC_SHORTEST_PASSES; pass++){
            scAcc = vec3(0.);
            scOutside = 0.;
            for(int k = 0; k < SMOOTH_K; k++){
                if(k >= n) break;
                vec2 c = (pass == 0 && k == kb) ? anchor : scNearest(base, img[k], anchor);
                scMeanAdd(c, (k == 0) ? rho0 : scRho(m, cp[k].xy));
            }
            anchor = scMeanEnd(total);
        }
        // back into the tile of the heaviest copy's image
        fx = scApplyInverse(ga, anchor);
        return n;
    }
    if(random){
        if(code != 0) fx = smoothMap(drawn);
    } else {
        fx = scMeanEnd(total);
    }
    return n;
}
`;
