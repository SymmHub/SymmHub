export const sdf2d = 
/*glsl*/`
//
// 2d signed distance functions 
// https://iquilezles.org/articles/distfunctions2d/
//

//   
//  signed distance to line segment [a,b]
//
float sdSegment( in vec2 p, in vec2 a, in vec2 b )
{
    vec2 pa = p-a, ba = b-a;
    float h = clamp( dot(pa,ba)/dot(ba,ba), 0.0, 1.0 );
    return length( pa - ba*h );
}

//
//  signed distance to disk 
//
float sdDisk( in vec2 p, in vec2 center, in float radius )
{
    p -= center;
    return sqrt(dot(p,p))-radius;
    
}

//
//  distance to point a
//
float sdPoint(vec2 p, vec2 a){
  
  return length(p-a);
  
}


//
//  exact signed distance to rounded box with half-extents b and corner radius r
//
float sdRoundedBox( in vec2 p, in vec2 b, in float r )
{
    b = max(b, vec2(1e-5));
    float rr = clamp(r, 0.0, min(b.x, b.y));
    vec2 q = abs(p) - b + rr;
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - rr;
}

//
//  exact signed distance to ellipse with semi-axes ab
//  (guards the circle limit ab.x == ab.y and exact origin sign)
//
float sdEllipse( in vec2 p, in vec2 ab )
{
    ab = max(ab, vec2(1e-5));
    if (abs(ab.x - ab.y) <= 1e-4 * max(ab.x, ab.y)) {
        return length(p) - 0.5 * (ab.x + ab.y);
    }
    p = abs(p);
    float insideSign = (dot(p / ab, p / ab) < 1.0) ? -1.0 : 1.0;
    if (p.x > p.y) { p = p.yx; ab = ab.yx; }
    float l = ab.y * ab.y - ab.x * ab.x;
    float m = ab.x * p.x / l;  float m2 = m * m;
    float n = ab.y * p.y / l;  float n2 = n * n;
    float c = (m2 + n2 - 1.0) / 3.0;  float c3 = c * c * c;
    float q = c3 + m2 * n2 * 2.0;
    float d = c3 + m2 * n2;
    float g = m + m * n2;
    float co;
    if (d < 0.0) {
        float h = acos(clamp(q / c3, -1.0, 1.0)) / 3.0;
        float s = cos(h);
        float t = sin(h) * sqrt(3.0);
        float rx = sqrt(max(0.0, -c * (s + t + 2.0) + m2));
        float ry = sqrt(max(0.0, -c * (s - t + 2.0) + m2));
        co = (ry + sign(l) * rx + abs(g) / max(rx * ry, 1e-12) - m) / 2.0;
    } else {
        float h = 2.0 * m * n * sqrt(max(0.0, d));
        float s = sign(q + h) * pow(abs(q + h), 1.0 / 3.0);
        float u = sign(q - h) * pow(abs(q - h), 1.0 / 3.0);
        float rx = -s - u - c * 4.0 + 2.0 * m2;
        float ry = (s - u) * sqrt(3.0);
        float rm = sqrt(max(1e-12, rx * rx + ry * ry));
        co = (ry / sqrt(max(1e-12, rm - rx)) + 2.0 * g / rm - m) / 2.0;
    }
    vec2 r = ab * vec2(co, sqrt(max(0.0, 1.0 - co * co)));
    return length(r - p) * insideSign;
}

//
//  exact signed distance to regular n-gon with circumradius r (n >= 3)
//
float sdRegularPolygon( in vec2 p, in float r, in float n )
{
    r = max(r, 1e-5);
    n = max(3.0, floor(n + 0.5));
    float an = 3.14159265359 / n;
    float apothem = r * cos(an);
    if (dot(p, p) < 1e-12) return -apothem;
    float en = 2.0 * an;
    float bn = mod(atan(p.y, p.x) + an, en) - an;
    vec2 q = length(p) * vec2(cos(bn), abs(sin(bn)));
    float halfSide = r * sin(an);
    vec2 d = vec2(q.x - apothem, max(q.y - halfSide, 0.0));
    return (d.x < 0.0) ? d.x : length(d);
}

//
//   linear step 
//
#ifndef SYMHUB_LINEARSTEP
#define SYMHUB_LINEARSTEP
float linearstep(float edge0, float edge1, float x)
{
    return  clamp((x - edge0) / (edge1 - edge0), 0.0, 1.0);
}
#endif

//
//  convert signed distance to density 
//
float sd2dens(float distance, float blur){	

	return 1.-smoothstep(-blur,blur, distance);
  
}
/*glsl*/`;
