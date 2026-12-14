//
//  orbifoldField.glsl.mjs — the map of the orbifold of a Euclidean group (wallpaper, frieze,
//  rosette) made of an equivariant field, the GPU's half of lib/grouplib/OrbifoldField.js
//  (docs/symchaos_orbifold_field_plan.md)
//
//      v(o + r) = sum over the waves of  Q cos(W.r) + P sin(W.r),   r reduced mod the translations
//      ofMap(z) = c + L (z - c) + K v(z)
//
//  The uniforms are OrbifoldField.orbifoldFieldUniforms: a wave is two vec4, (W, Q) and
//  (P, 0, 0); the lattice basis as the columns of uOfLat, uOfPeriodic the axes reduced along
//  (a wallpaper group's both, a frieze's the first, a rosette's none). The reduction keeps
//  the phases exact for points far from F (an orbit that is not folded).
//
export const orbifoldField = /*glsl*/`
#ifndef OF_MAX_WAVES
#define OF_MAX_WAVES 64
#endif

uniform vec4  uOfWave[2 * OF_MAX_WAVES];
uniform int   uOfWaveCount;
uniform vec2  uOfOrigin;
uniform mat2  uOfLat;        // the lattice basis t1, t2 as columns
uniform mat2  uOfLatInv;
uniform vec2  uOfPeriodic;   // 1: the axis of uOfLat reduced along
uniform mat2  uOfL;          // the multiplier: z -> c + L (z - c) + K v(z)
uniform mat2  uOfK;
uniform vec2  uOfC;

vec2 ofField(vec2 z){
    vec2 q = uOfLatInv * (z - uOfOrigin);
    vec2 r = uOfLat * (q - uOfPeriodic * floor(q));
    vec2 v = vec2(0.);
    for(int i = 0; i < OF_MAX_WAVES; i++){
        if(i >= uOfWaveCount) break;
        vec4 wq = uOfWave[2 * i];
        vec2 p  = uOfWave[2 * i + 1].xy;
        float th = dot(wq.xy, r);
        v += wq.zw * cos(th) + p * sin(th);
    }
    return v;
}

vec2 ofMap(vec2 z){
    return uOfC + uOfL * (z - uOfC) + uOfK * ofField(z);
}
`;
