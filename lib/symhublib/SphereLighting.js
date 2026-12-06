//
//  SphereLighting - the light sources of the sphere view (docs/sphere_interior_plan.md,
//  phase 2; outside the repository): the params' defaults, the lights' directions and
//  colours as the composite shader takes them (lib/shaders/sphereLighting.glsl.mjs,
//  drawn by SphereInterior.light) and the shading written on the CPU, the shader's twin,
//  for the tests and the pane checks. No GL here.
//
//  The canvas point p of the unit disk is the sphere point (p, z), z = sqrt(1 - |p|^2),
//  so the normal needs no geometry: (p, z) outward on the front, (-p, z) on the back's
//  inner face, the one the viewer sees through the holes.
//
//  The lights are fixed to the viewer (D5): a light's direction is given in the screen's
//  axes (x right, y up, z toward the viewer) by its azimuth (degrees counterclockwise
//  from the right) and elevation (degrees from the canvas's plane toward the viewer). The
//  sphere point p is in the view's axes, the screen's turned back by the canvas's angle,
//  so the directions are turned back the same way (sphereLightUniforms).
//
//  The model, Blinn-Phong on premultiplied colour c, the viewer at z = +infinity:
//      rgb = c.rgb*(ambient + sum light_i*max(n.L_i, 0))
//          + c.a*specular*sum light_i*max(n.H_i, 0)^shininess      (where n.L_i > 0)
//  kept to rgb <= c.a, so that a highlight shows only where there is material and the
//  colour stays premultiplied.
//

export const SPHERE_LIGHTING_DEFAULTS = Object.freeze({
    enabled:    false,
    ambient:    0.3,
    specular:   0.3,
    shininess:  32,
    light1: Object.freeze({ enabled: true,  azimuth: 135, elevation: 45, color: '#ffffff', intensity: 0.85 }),
    light2: Object.freeze({ enabled: false, azimuth: -45, elevation: 15, color: '#ffffff', intensity: 0.3 }),
});

export const SPHERE_LIGHT_KEYS = ['light1', 'light2'];

//
//  a fresh lighting object with the defaults where l has no value (l may be missing,
//  or saved before a key was there)
//
export function sphereLightingFilled(l){
    const d = SPHERE_LIGHTING_DEFAULTS;
    l = (l && typeof l === 'object') ? l : {};
    const out = { ...d, ...l };
    for (const k of SPHERE_LIGHT_KEYS) {
        const li = (l[k] && typeof l[k] === 'object') ? l[k] : {};
        out[k] = { ...d[k], ...li };
    }
    return out;
}

//
//  a colour as the params keep it ('#rgb', '#rrggbb', [r, g, b] 0..255, {r, g, b}
//  0..255) to [r, g, b] in 0..1; white when it cannot be read
//
export function colorToRgb(c){
    if (typeof c === 'string') {
        let s = c.trim().replace(/^#/, '');
        if (/^[0-9a-f]{3}$/i.test(s)) s = s.split('').map(x => x + x).join('');
        if (/^[0-9a-f]{6}$/i.test(s)) {
            const v = parseInt(s, 16);
            return [((v >> 16) & 255)/255, ((v >> 8) & 255)/255, (v & 255)/255];
        }
        return [1, 1, 1];
    }
    if (Array.isArray(c) && c.length >= 3) return c.slice(0, 3).map(x => clamp01(Number(x)/255));
    if (c && typeof c === 'object' && 'r' in c) return [c.r, c.g, c.b].map(x => clamp01(Number(x)/255));
    return [1, 1, 1];
}

function clamp01(x){
    return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 1;
}

function num(x, def, lo = -Infinity, hi = Infinity){
    x = Number(x);
    return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def;
}

//
//  the unit vector toward a light, in the screen's axes, from its azimuth and elevation
//  (degrees)
//
export function lightDirection(azimuth, elevation){
    const a = num(azimuth, 0)*Math.PI/180, e = num(elevation, 0, -90, 90)*Math.PI/180;
    return [Math.cos(e)*Math.cos(a), Math.cos(e)*Math.sin(a), Math.sin(e)];
}

//
//  the lighting to draw, from the params (a lighting object as the navigator keeps it):
//  {ambient, specular, shininess, lights: [{dir, color}]}, the lights on and not black,
//  dir in the screen's axes, color its colour times its intensity
//
export function sphereLightingState(l){
    l = sphereLightingFilled(l);
    const lights = [];
    for (const k of SPHERE_LIGHT_KEYS) {
        const li = l[k];
        const k1 = num(li.intensity, 0, 0, 10);
        if (li.enabled === false || k1 <= 0) continue;
        lights.push({ dir: lightDirection(li.azimuth, li.elevation), color: colorToRgb(li.color).map(x => x*k1) });
    }
    return {
        ambient:   num(l.ambient, SPHERE_LIGHTING_DEFAULTS.ambient, 0, 10),
        specular:  num(l.specular, SPHERE_LIGHTING_DEFAULTS.specular, 0, 10),
        // pow(0, 0) is undefined in GLSL
        shininess: num(l.shininess, SPHERE_LIGHTING_DEFAULTS.shininess, 1, 1000),
        lights,
    };
}

//
//  the composite shader's light uniforms from a lighting state; rotation: the canvas's
//  turn (radians, the uniform u_rotation), by which the screen's axes are turned from the
//  view's, which the sphere point p is in (canvasVertexShader: p = centre + R(-rotation) v)
//
export function sphereLightUniforms(state, rotation = 0){
    const c = Math.cos(rotation || 0), s = Math.sin(rotation || 0);
    const uni = {
        uLightAmbient:   state.ambient,
        uLightSpecular:  state.specular,
        uLightShininess: state.shininess,
    };
    for (let i = 0; i < 2; i++) {
        const li = state.lights[i];
        const d = li ? li.dir : [0, 0, 1];
        uni['uLightDir' + i] = [c*d[0] + s*d[1], -s*d[0] + c*d[1], d[2]];
        uni['uLightColor' + i] = li ? li.color.slice() : [0, 0, 0];
    }
    return uni;
}

//
//  the shader's shade(c, n), the light on a premultiplied colour c = [r, g, b, a] whose
//  surface has the unit normal n (view's axes), for the uniforms uni
//
export function shadeSphere(c, n, uni){
    const diff = [uni.uLightAmbient, uni.uLightAmbient, uni.uLightAmbient];
    const spec = [0, 0, 0];
    for (let i = 0; i < 2; i++) {
        const L = uni['uLightDir' + i], col = uni['uLightColor' + i];
        const d = n[0]*L[0] + n[1]*L[1] + n[2]*L[2];
        if (d <= 0) continue;
        const h = [L[0], L[1], L[2] + 1];
        const hl = Math.hypot(h[0], h[1], h[2]);
        const nh = Math.max(0, (n[0]*h[0] + n[1]*h[1] + n[2]*h[2])/hl);
        const sp = Math.pow(nh, uni.uLightShininess);
        for (let j = 0; j < 3; j++) { diff[j] += col[j]*d; spec[j] += col[j]*sp; }
    }
    const out = [0, 0, 0, c[3]];
    for (let j = 0; j < 3; j++) out[j] = Math.min(c[3], c[j]*diff[j] + c[3]*uni.uLightSpecular*spec[j]);
    return out;
}

//
//  the composite's pixel (the shader's main, inside the disk): front F and back B as
//  the passes left them (premultiplied), p the sphere point, cov the limb's coverage,
//  ground the background (premultiplied), darkness the interior's
//
export function sphereLitPixel(F, B, p, uni, ground, darkness = 0, cov = 1){
    const pp = p[0]*p[0] + p[1]*p[1];
    if (pp >= 1) {
        return [0, 1, 2, 3].map(j => F[j] + (1 - F[3])*ground[j]);
    }
    const z = Math.sqrt(1 - pp);
    const f = shadeSphere(F, [p[0], p[1], z], uni).map(x => x*cov);
    const b = shadeSphere(B, [-p[0], -p[1], z], uni).map(x => x*cov);
    const k = 1 - darkness;
    const under = [0, 1, 2, 3].map(j => (j < 3 ? b[j]*k : b[j]) + (1 - b[3])*ground[j]);
    return [0, 1, 2, 3].map(j => f[j] + (1 - f[3])*under[j]);
}
