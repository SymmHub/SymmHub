//
//  the ground under the sphere view's front (lib/symhublib/SphereInterior.js): one
//  full-screen draw of the background colour whose blending makes the back pass on the
//  canvas darker and puts the background under it. The colour is all it outputs
//
export const sphereInterior =
/*glsl*/`
out vec4 outColor;

// the background colour, premultiplied
uniform vec4 uSphereGround;

void main () {
    outColor = uSphereGround;
}
/*glsl*/`;
