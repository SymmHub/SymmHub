
export const  iterator_dejong_frag = 

/*glsl*/`
#ifndef PI
#define PI 3.14159265358979323846
#endif



uniform float u_a;// = 3.;
uniform float u_b;// = 1.25;
uniform float u_c;// = 1.58;
uniform float u_d;// = 1.72;

vec2 iterate(vec2 p){
   
   return vec2(
        sin(u_a * p.y) - cos(u_b * p.x),
        sin(u_c * p.x) - cos(u_d * p.y));
}

// main: iterator_main.glsl.mjs
`;

