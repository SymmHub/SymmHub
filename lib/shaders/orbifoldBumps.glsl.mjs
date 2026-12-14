//
//  orbifoldBumps.glsl.mjs — the map of the orbifold of a group made of a field of bumps at
//  the orbit points of a few centres, the GPU's half of lib/grouplib/BumpField.js
//  (docs/symchaos_orbifold_field_plan.md section 9.2). Uses the complex chunk (cMul, cDiv).
//
//      u = (z - chartC) / chartS          the chart: the plane, the unit disk, the sphere's
//      v(u) = (Ka grad a + Kb J grad b) / lambda^2,   a = sum alpha k(t), b = sum beta k(t)
//      k(t) = (1 - t)^3, t = gap(u, q) / gap(r) < 1
//      obMap(z) = c + L (z - c) + K v      in the plane
//               = chartC + chartS exp_u(v) in the disk or on the sphere
//
//  The uniforms are BumpField.bumpFieldUniforms: a point is a vec4 (q, alpha, beta). A point
//  outside the disk is taken as its mirror image in the absolute.
//
export const orbifoldBumps = /*glsl*/`
#ifndef OB_MAX_POINTS
#define OB_MAX_POINTS 128
#endif

uniform vec4  uObPoint[OB_MAX_POINTS];
uniform int   uObCount;
uniform int   uObGeometry;   // 0 the plane, 1 the disk, 2 the sphere
uniform float uObDeltaR;     // the gap at the bumps' radius
uniform float uObKa;
uniform float uObKb;
uniform vec3  uObChart;      // chartC, chartS
uniform mat2  uObL;          // the plane's multiplier: z -> c + L (z - c) + K v
uniform mat2  uObK;
uniform vec2  uObC;

vec2 obField(vec2 u){
    float u2 = dot(u, u);
    float sg = uObGeometry == 1 ? -1. : 1.;
    vec2 ga = vec2(0.), gb = vec2(0.);
    for(int i = 0; i < OB_MAX_POINTS; i++){
        if(i >= uObCount) break;
        vec4 q = uObPoint[i];
        vec2 d = u - q.xy;
        float e2 = dot(d, d);
        float delta;
        vec2 grad;
        if(uObGeometry == 0){
            delta = e2;
            grad = 2. * d;
        } else {
            float A = 1. + sg * u2, B = 1. + sg * dot(q.xy, q.xy);
            delta = e2 / (A * B);
            grad = (2. * A * d - sg * 2. * e2 * u) / (A * A * B);
        }
        float t = delta / uObDeltaR;
        if(t < 1.){
            float w = -3. * (1. - t) * (1. - t) / uObDeltaR;
            ga += q.z * w * grad;
            gb += q.w * w * grad;
        }
    }
    float lam = uObGeometry == 0 ? 1. : 2. / max(1. + sg * u2, 1e-12);
    return (uObKa * ga + uObKb * vec2(-gb.y, gb.x)) / (lam * lam);
}

// exp_u(v) in the unit disk or the sphere's chart: T(z) = (z - u) / (1 + s conj(u) z) takes u to 0
vec2 obExp(vec2 u, vec2 v){
    float s = uObGeometry == 1 ? -1. : 1.;
    vec2 w = v / (1. + s * dot(u, u));
    float wl = length(w);
    if(wl < 1e-30) return u;
    float rho = uObGeometry == 1 ? tanh(wl) : tan(min(wl, 1.5));
    vec2 z = rho * w / wl;
    vec2 ubar = vec2(u.x, -u.y);
    return cDiv(z + u, vec2(1., 0.) - s * cMul(ubar, z));
}

vec2 obMap(vec2 z){
    vec2 u = (z - uObChart.xy) / uObChart.z;
    if(uObGeometry == 1){
        float r2 = dot(u, u);
        if(r2 >= 1.) u /= r2 * 1.0000001;
    }
    vec2 v = obField(u);
    if(uObGeometry == 0){
        v *= uObChart.z;
        return uObC + uObL * (z - uObC) + uObK * v;
    }
    return uObChart.xy + uObChart.z * obExp(u, v);
}
`;
