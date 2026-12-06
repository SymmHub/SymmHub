//
//  the sphere view with lights (lib/symhublib/SphereInterior.js light(),
//  docs/sphere_interior_plan.md phase 2): one full-screen draw that takes the front pass
//  and the back pass from their copies, lights both by the sphere's normal and puts
//  front over (darker) back over the background. Its CPU twin is sphereLitPixel in
//  lib/symhublib/SphereLighting.js.
//
//  vUv is the sphere point p (canvasVertexShader with the navigator's uniforms), the
//  normal (p, z) on the front and (-p, z) on the back's inner face; the light directions
//  come in the view's axes (SphereLighting.sphereLightUniforms). The passes cut the disk
//  at the pixels' centres; here the limb fades over the last pixel inside.
//  Off the disk the front's pixel is kept as it is (screen-space overlay items) over the
//  background
//
export const sphereLighting =
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

// the passes, premultiplied, read at the pixel
uniform sampler2D uSphereFront;
uniform sampler2D uSphereBackSide;
uniform bool uSphereHasBack;
// the background colour, premultiplied
uniform vec4 uSphereGround;
// the interior's darkness, 0 to 1
uniform float uSphereDarkness;

uniform float uLightAmbient;
uniform float uLightSpecular;
uniform float uLightShininess;
// toward the lights, unit, the view's axes; the colours times the intensities (black: off)
uniform vec3 uLightDir0;
uniform vec3 uLightDir1;
uniform vec3 uLightColor0;
uniform vec3 uLightColor1;

void addLight(vec3 n, vec3 L, vec3 col, inout vec3 diff, inout vec3 spec){
    float d = dot(n, L);
    if (d <= 0.) return;
    vec3 h = normalize(L + vec3(0., 0., 1.));
    diff += col*d;
    spec += col*pow(max(dot(n, h), 0.), uLightShininess);
}

vec4 shade(vec4 c, vec3 n){
    vec3 diff = vec3(uLightAmbient);
    vec3 spec = vec3(0.);
    addLight(n, uLightDir0, uLightColor0, diff, spec);
    addLight(n, uLightDir1, uLightColor1, diff, spec);
    vec3 rgb = c.rgb*diff + c.a*uLightSpecular*spec;
    return vec4(min(rgb, vec3(c.a)), c.a);
}

void main () {
    ivec2 ij = ivec2(gl_FragCoord.xy);
    vec4 F = texelFetch(uSphereFront, ij, 0);
    vec4 B = uSphereHasBack ? texelFetch(uSphereBackSide, ij, 0) : vec4(0.);
    vec2 p = vUv;
    float r = length(p);
    // the pixel's size in p, and no branch at all: a compiler may move a derivative into
    // the branch that uses it, where a quad across the limb gives it no value (seen in
    // the pane: limb pixels with the coverage 1)
    float w = max(fwidth(r), 1.e-7);
    float cov = clamp((1. - r)/w, 0., 1.);
    float inside = 1. - step(1., r);
    float z = sqrt(max(0., 1. - r*r));
    vec4 Fl = shade(F, vec3(p, z))*cov;
    vec4 Bl = shade(B, vec3(-p, z))*cov;
    Bl.rgb *= 1. - uSphereDarkness;
    F = mix(F, Fl, inside);
    B = Bl*inside;
    vec4 under = B + (1. - B.a)*uSphereGround;
    outColor = F + (1. - F.a)*under;
}
/*glsl*/`;
