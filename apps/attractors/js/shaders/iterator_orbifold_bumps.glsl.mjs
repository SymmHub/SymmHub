//
//  the Orbifold Field attractor's iterate with the field of bumps (attractor_orbifold_field.js):
//  the map of the orbifold (the library's orbifoldBumps chunk, obMap) in the group's
//  coordinates, the point carried there from the attractor's and back
//
export const iterator_orbifold_bumps_frag =
/*glsl*/`
uniform vec2 uOfTransScale;    // attractor -> group coordinates: z = uOfTransScale p + uOfTransCenter
uniform vec2 uOfTransCenter;

vec2 iterate(vec2 p){
    vec2 z = cMul(uOfTransScale, p) + uOfTransCenter;
    return cDiv(obMap(z) - uOfTransCenter, uOfTransScale);
}

// main: iterator_main.glsl.mjs
`;
