//
//  the pixel's offset from the view's centre, as canvasVertexShader gives it
//  (without u_center, so exact in float however far the view is). Only the
//  programs drawn with canvasVertexShader include it: applyAnchor()
//  (inversiveSampler) then takes the pixel's anchored world point from it
//  through the view map composed in double (ViewAnchor.js, step 1b of
//  docs/infinite_navigation_plan.md)
//
export const viewOffset =
/*glsl*/`
#define VIEW_OFFSET
in vec2 vViewOffset;
// the pixel's sphere step as the pass took it (makeSphericalProjection and
// sphereResetScale, projection_v2.glsl.mjs), for applyAnchor's step 1b after the
// sphere step (uAnchorViewSphere, phase 5 of docs/navigation_modes_plan.md): taken (the
// pixel on the sphere), on the back, the plane point and the scale the pass keeps
bool gSphereView = false;
bool gSphereBack = false;
vec2 gSpherePnt = vec2(0.);
float gSphereScale = 1.;
/*glsl*/`;
