export const drawDotShader = 
/*glsl*/`
in vec2 vUv;
out vec4 outValue;

// requires sdf2d.glsl 

uniform vec4 color;
uniform vec2 pointA; // point location in pattern space
uniform float thickness; 
uniform float blurValue; 

uniform sampler2D tSource; 

#define ZERO vec4(0.,0.,0.,0.)
#define ONE vec4(1.,1.,1.,1.)

void main () {
  
    vec2 p = vUv;

    vec4 srcColor = texture(tSource, p*0.5+vec2(0.5, 0.5));
   
    // signed distance to brush centre
    float distA = sdPoint(p, pointA);

    // blurValue in [0, 1]: 0 = crisp hard edge, 1 = soft radial falloff across full radius
    float r = max(thickness, 1e-6);
    float blur = clamp(blurValue, 0.0, 1.0);
    float inner = r * (1.0 - blur);
    float edge  = max(r - inner, r * 0.02);
    float density = 1.0 - smoothstep(inner, inner + edge, distA);

    float shape = clamp(color.w, 0.0, 1.0) * density;
    outValue = overlayColor(vec4(srcColor.xyz, 1.), premultColor(vec4(color.xyz, shape)));
    
}
/*glsl*/`;
