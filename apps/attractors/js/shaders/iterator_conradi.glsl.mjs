
export const  iterator_conradi_frag = 

/*glsl*/`


uniform float u_a;
uniform float u_b;
vec2 iterate(vec2 p){
   
   return vec2(
        sin(p.x*p.x - p.y*p.y + u_a),
        cos(2.* p.x*p.y + u_b));
}

// main: iterator_main.glsl.mjs
`;

