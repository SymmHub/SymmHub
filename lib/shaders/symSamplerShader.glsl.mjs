export const symSamplerShader = 
/*glsl*/`
in vec2 vUv;
out vec4 outColor;

uniform sampler2D uSource;
uniform sampler2D uGroupData;
uniform int uIterations; 
uniform float uSymMix;

void tunnelPoint(inout vec3 p){
  vec3 q = p - vec3(0.25,0.25, 0.);
  float r = sqrt(dot(q,q));
  if(r < 0.5){
      p -= vec3(0.5, 0.5, 0.);
  }
}

// biquadratic sampling of texture 
vec4 sample_biquadratic(sampler2D data, vec2 uv) {
    vec2 res = vec2(textureSize(data, 0));
    vec2 q = fract(uv * res);
    vec2 c = (q*(q - 1.0) + 0.5) / res;
    vec2 w0 = uv - c;
    vec2 w1 = uv + c;
    vec4 s = texture(data, vec2(w0.x, w0.y))
       + texture(data, vec2(w0.x, w1.y))
       + texture(data, vec2(w1.x, w1.y))
       + texture(data, vec2(w1.x, w0.y));
    return s / 4.0;
}

float symCatmullWeight(float x) {
    float ax = abs(x);
    if (ax <= 1.0) return (1.5 * ax - 2.5) * ax * ax + 1.0;
    if (ax < 2.0)  return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0;
    return 0.0;
}

// Clamped texelFetch-based Catmull-Rom bicubic sampling: eliminates bilinear
// chord-damping kinks along tilted FD boundaries without negative overshoot on
// non-negative PDE fields (e.g., Gray-Scott, Lotka-Volterra).
vec4 symSampleBicubicClamped(sampler2D data, vec2 uv) {
    ivec2 sz = textureSize(data, 0);
    vec2 pos = clamp(uv, vec2(0.0), vec2(1.0)) * vec2(sz) - vec2(0.5);
    ivec2 base = ivec2(floor(pos));
    vec2 f = pos - floor(pos);
    float wx[4];
    float wy[4];
    for (int i = 0; i < 4; i++) {
        wx[i] = symCatmullWeight(float(i - 1) - f.x);
        wy[i] = symCatmullWeight(float(i - 1) - f.y);
    }
    ivec2 maxPx = sz - ivec2(1);
    vec4 sum = vec4(0.0);
    vec4 lo = vec4(1e30);
    vec4 hi = vec4(-1e30);
    for (int j = 0; j < 4; j++) {
        int cy = clamp(base.y + j - 1, 0, maxPx.y);
        for (int i = 0; i < 4; i++) {
            int cx = clamp(base.x + i - 1, 0, maxPx.x);
            vec4 s = texelFetch(data, ivec2(cx, cy), 0);
            sum += s * (wx[i] * wy[j]);
            if ((i == 1 || i == 2) && (j == 1 || j == 2)) {
                lo = min(lo, s);
                hi = max(hi, s);
            }
        }
    }
    return clamp(sum, lo, hi);
}

vec4 getTexData(sampler2D sampler, vec2 uv){
    return symSampleBicubicClamped(sampler, uv);
}

void main () {
      
    vec3 pnt = vec3(vUv, 0.);
    int inDomain = 0;
    int refcount = 0;
    float scale = 1.;
    int groupOffset = 0;
    vec4 origValue = texture(uSource, 0.5*pnt.xy+vec2(0.5,0.5));
    
    iToFundamentalDomainSampler(pnt, uGroupData, groupOffset, inDomain, refcount, scale, uIterations);
    //tunnelPoint(pnt);
    
    vec4 symValue = getTexData(uSource, 0.5*pnt.xy+vec2(0.5,0.5));
    // map point into [0,1] range         
    outColor = mix(origValue, symValue, uSymMix);
    
}
`;