//
// https://en.wikipedia.org/wiki/Tinkerbell_map
//
export const  iterator_tinkerbell_frag = 

/*glsl*/`


uniform float u_a;
uniform float u_b;
uniform float u_c;
uniform float u_d;

vec2 iterate(vec2 p){
   
   return vec2(
        (p.x*p.x - p.y*p.y + u_a*p.x + u_b*p.y),
        (2.* p.x*p.y + u_c*p.x + u_d*p.y));
}

// main: iterator_main.glsl.mjs
`;

