
export const  iterator_field_icons_frag = 

/*glsl*/`


uniform float u_a;
uniform float u_b;
uniform float u_c;
uniform float u_d;
uniform float u_e;
uniform float u_n;


vec2 iterate(vec2 z){

    // z = (a + b*z*conj(z) + c*re(z^n) + d * i )*z + e*conj(z^(n-1))
    return cMul(vec2(u_a + u_b*dot(z,z) + u_c*cPow(z, u_n).x, u_d), z) + u_e * cPow(z, u_n-1.)*vec2(1., -1.);
}

// main: iterator_main.glsl.mjs
`;

