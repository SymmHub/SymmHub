/*
  tests of the sphere view's lights (docs/sphere_interior_plan.md, phase 2; outside the
  repository): lib/symhublib/SphereLighting.js (the lights' directions and the shading,
  the composite shader's CPU twin), the shader's uniforms (lib/shaders/sphereLighting.glsl.mjs)
  and the navigator's params (lib/symhublib/InversiveNavigator.js)

    node tests/symhublib/sphere_lighting.mjs

  1. the colours and the directions: '#rgb', '#rrggbb', arrays and {r, g, b}; a light's
     direction is a unit vector, azimuth counterclockwise from the right, elevation toward
     the viewer
  2. the canvas's turn: the lights are fixed to the viewer, so with the canvas turned by t
     a light at azimuth a is, in the view's axes, the light at azimuth a - t unturned
  3. the shading: no light, the colour times the ambient; a light behind the surface adds
     nothing; the highlight where the normal is halfway between the light and the viewer;
     a transparent pixel stays transparent (no highlight on nothing); the colour stays
     premultiplied (rgb <= a); the back's inner face (-p, z) lit like the front turned
  4. the composite: with ambient 1, no light, no highlight and the limb's coverage 1 it is
     phase 1's, front over darker back over the background; off the disk the front over
     the background, unlit
  5. the shader declares the uniforms sphereLightUniforms gives, and its shade() is
     written as shadeSphere
  6. the navigator: the lights off by default; sphereLighting() null without the sphere
     view or with the lights off; a document saved before the lights opens with them off
     whatever the last one had; a document's lights, partly saved, take the defaults for
     the rest; saved with the document
*/

globalThis.window = globalThis.window || { addEventListener(){}, localStorage: { getItem: () => null, setItem(){} } };

const L = await import('../../lib/symhublib/SphereLighting.js');
const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { getParamValues } = await import('../../lib/uilib/uilib.js');
const { sphereLighting: shaderSource } = await import('../../lib/shaders/sphereLighting.glsl.mjs');

let failed = 0, checks = 0;
function check(ok, what){
    checks++;
    if (ok) return;
    failed++;
    console.log('FAILED:', what);
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps*(1 + Math.abs(a) + Math.abs(b));
const nearV = (a, b, eps = 1e-9) => a.length === b.length && a.every((x, i) => near(x, b[i], eps));
const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const norm = (a) => { const l = Math.hypot(...a); return a.map(x => x/l); };

// 1 ───────────────────────────────────────────────────────────────────────────
{
    check(nearV(L.colorToRgb('#ffffff'), [1, 1, 1]), 'white');
    check(nearV(L.colorToRgb('#f80'), [1, 136/255, 0]), '#rgb');
    check(nearV(L.colorToRgb('#336699'), [0x33/255, 0x66/255, 0x99/255]), '#rrggbb');
    check(nearV(L.colorToRgb([255, 0, 51]), [1, 0, 0.2]), 'an array 0..255');
    check(nearV(L.colorToRgb({ r: 0, g: 255, b: 0 }), [0, 1, 0]), '{r, g, b}');
    check(nearV(L.colorToRgb('nonsense'), [1, 1, 1]), 'white for what cannot be read');

    check(nearV(L.lightDirection(0, 0), [1, 0, 0]), 'azimuth 0: the right');
    check(nearV(L.lightDirection(90, 0), [0, 1, 0]), 'azimuth 90: up');
    check(nearV(L.lightDirection(37, 90), [0, 0, 1]), 'elevation 90: the viewer');
    for (let i = 0; i < 50; i++) {
        const a = Math.random()*360 - 180, e = Math.random()*180 - 90;
        const d = L.lightDirection(a, e);
        check(near(Math.hypot(...d), 1) && near(d[2], Math.sin(e*Math.PI/180)) &&
              near(Math.atan2(d[1], d[0]), Math.atan2(Math.sin(a*Math.PI/180), Math.cos(a*Math.PI/180))) || Math.abs(e) > 89.999,
              `a unit direction at azimuth ${a}, elevation ${e}`);
    }
}

// 2 ───────────────────────────────────────────────────────────────────────────
{
    for (let i = 0; i < 50; i++) {
        const a = Math.random()*360 - 180, e = Math.random()*170 - 85, t = Math.random()*2*Math.PI - Math.PI;
        const lit = { enabled: true, light1: { azimuth: a, elevation: e, intensity: 1 } };
        const turned = L.sphereLightUniforms(L.sphereLightingState(lit), t);
        const plain = L.sphereLightUniforms(L.sphereLightingState({ ...lit, light1: { azimuth: a - t*180/Math.PI, elevation: e, intensity: 1 } }), 0);
        check(nearV(turned.uLightDir0, plain.uLightDir0, 1e-9), `the canvas turned by ${t}: the light turned back`);
    }
    // the second light off: black, so it adds nothing
    const u = L.sphereLightUniforms(L.sphereLightingState({}), 0);
    check(nearV(u.uLightColor1, [0, 0, 0]), 'a light off is black');
    check(nearV(u.uLightColor0, [0.85, 0.85, 0.85]), 'the default light: white times 0.85');
    // an intensity 0 is a light off; the shininess kept at 1 at least (pow(0, 0))
    const s = L.sphereLightingState({ shininess: 0, light1: { intensity: 0 }, light2: { enabled: true } });
    check(s.lights.length === 1 && s.shininess === 1, `a black light left out, shininess at least 1: ${JSON.stringify(s)}`);
}

// 3 ───────────────────────────────────────────────────────────────────────────
{
    const uniFor = (lit, t = 0) => L.sphereLightUniforms(L.sphereLightingState(lit), t);
    const c = [0.3, 0.2, 0.1, 0.5];
    const n = norm([0.2, -0.3, 0.8]);

    // no light: the colour times the ambient
    const amb = uniFor({ ambient: 0.7, light1: { enabled: false } });
    check(nearV(L.shadeSphere(c, n, amb), [0.21, 0.14, 0.07, 0.5]), 'no light: the ambient alone');

    // a light behind the surface adds nothing
    const behind = uniFor({ ambient: 0.4, specular: 1, light1: { azimuth: 0, elevation: -60, intensity: 1 } });
    const nb = [Math.cos(Math.PI/3), 0, Math.sin(Math.PI/3)];      // n.L = cos(120 deg) < 0
    check(dot(nb, behind.uLightDir0) < 0 && nearV(L.shadeSphere(c, nb, behind), [0.12, 0.08, 0.04, 0.5]), 'a light behind adds nothing');

    // the diffuse term: n.L times the light's colour
    const one = uniFor({ ambient: 0, specular: 0, light1: { azimuth: 30, elevation: 40, color: '#ff8000', intensity: 0.5 } });
    const d = dot(n, one.uLightDir0);
    const got = L.shadeSphere([0.4, 0.4, 0.4, 1], n, one);
    check(nearV(got, [0.4*0.5*d, 0.4*0.5*(128/255)*d, 0, 1]), `the diffuse term: ${got}`);

    // the highlight: largest where n is halfway between the light and the viewer
    const hl = uniFor({ ambient: 0, specular: 1, shininess: 20, light1: { azimuth: 160, elevation: 30, intensity: 1 } });
    const h = norm([hl.uLightDir0[0], hl.uLightDir0[1], hl.uLightDir0[2] + 1]);
    const dark = [0, 0, 0, 1];
    const atH = L.shadeSphere(dark, h, hl)[0];
    check(near(atH, 1), `the highlight is the light's colour at the halfway normal: ${atH}`);
    for (let i = 0; i < 30; i++) {
        const m = norm([h[0] + (Math.random() - 0.5)*0.4, h[1] + (Math.random() - 0.5)*0.4, h[2] + (Math.random() - 0.5)*0.4]);
        check(L.shadeSphere(dark, m, hl)[0] <= atH + 1e-12, 'the highlight smaller off the halfway normal');
    }
    // nothing stays nothing, the colour stays premultiplied
    check(nearV(L.shadeSphere([0, 0, 0, 0], h, hl), [0, 0, 0, 0]), 'no highlight on a transparent pixel');
    const bright = uniFor({ ambient: 2, specular: 2, light1: { azimuth: 0, elevation: 90, intensity: 2 } });
    const sat = L.shadeSphere([0.3, 0.1, 0.25, 0.3], [0, 0, 1], bright);
    check(sat.slice(0, 3).every(x => x <= 0.3 + 1e-12) && sat[3] === 0.3, `rgb kept at most a: ${sat}`);

    // the back's inner face at p lit as the front at -p: the normal (-p, z)
    const two = uniFor({ ambient: 0.2, specular: 0.5, light1: { azimuth: 135, elevation: 45, intensity: 0.9 },
                         light2: { enabled: true, azimuth: -30, elevation: 10, intensity: 0.4, color: '#88aaff' } });
    for (let i = 0; i < 30; i++) {
        const p = [Math.random()*1.4 - 0.7, Math.random()*1.4 - 0.7];
        const z = Math.sqrt(1 - p[0]*p[0] - p[1]*p[1]);
        const col = [Math.random()*0.5, Math.random()*0.5, Math.random()*0.5, 0.5 + Math.random()*0.5];
        const g = [0.1, 0.2, 0.3, 1];
        // B alone (F transparent): the back's lit colour at p
        const back = L.sphereLitPixel([0, 0, 0, 0], col, p, two, [0, 0, 0, 0], 0);
        const frontAtMinusP = L.sphereLitPixel(col, [0, 0, 0, 0], [-p[0], -p[1]], two, [0, 0, 0, 0], 0);
        check(nearV(back, frontAtMinusP, 1e-12) && near(z, Math.sqrt(1 - p[0]*p[0] - p[1]*p[1])), 'the back at p lit as the front at -p');
        void g;
    }
}

// 4 ───────────────────────────────────────────────────────────────────────────
{
    const flat = L.sphereLightUniforms(L.sphereLightingState({ ambient: 1, specular: 0, light1: { enabled: false } }), 0.7);
    for (let i = 0; i < 100; i++) {
        const F = (() => { const a = Math.random(); return [Math.random()*a, Math.random()*a, Math.random()*a, a]; })();
        const B = (() => { const a = Math.random(); return [Math.random()*a, Math.random()*a, Math.random()*a, a]; })();
        const G = [0.2, 0.3, 0.4, 1];
        const dk = Math.random();
        const r = Math.random()*0.999, t = Math.random()*2*Math.PI;
        const p = [r*Math.cos(t), r*Math.sin(t)];
        const lit = L.sphereLitPixel(F, B, p, flat, G, dk);
        // phase 1: back.rgb*(1 - d) + ground*(1 - back.a) under the front
        const under = [0, 1, 2, 3].map(j => (j < 3 ? B[j]*(1 - dk) : B[j]) + (1 - B[3])*G[j]);
        const phase1 = [0, 1, 2, 3].map(j => F[j] + (1 - F[3])*under[j]);
        check(nearV(lit, phase1, 1e-12), 'ambient 1, no light: phase 1\'s composite');
        // off the disk: the front over the background, unlit, no back
        const off = L.sphereLitPixel(F, B, [1.2*Math.cos(t), 1.2*Math.sin(t)], flat, G, dk);
        check(nearV(off, [0, 1, 2, 3].map(j => F[j] + (1 - F[3])*G[j]), 1e-12), 'off the disk: the front over the background');
    }
}

// 5 ───────────────────────────────────────────────────────────────────────────
{
    const u = L.sphereLightUniforms(L.sphereLightingState({}), 0);
    for (const name of Object.keys(u))
        check(new RegExp(`uniform\\s+\\w+\\s+${name}\\s*;`).test(shaderSource), `the shader declares ${name}`);
    for (const name of ['uSphereFront', 'uSphereBackSide', 'uSphereHasBack', 'uSphereGround', 'uSphereDarkness'])
        check(new RegExp(`uniform\\s+\\w+\\s+${name}\\s*;`).test(shaderSource), `the shader declares ${name}`);
    // its terms as shadeSphere has them
    check(/c\.rgb\*diff \+ c\.a\*uLightSpecular\*spec/.test(shaderSource) && /min\(rgb, vec3\(c\.a\)\)/.test(shaderSource) &&
          /normalize\(L \+ vec3\(0\., 0\., 1\.\)\)/.test(shaderSource) && /shade\(B, vec3\(-p, z\)\)/.test(shaderSource),
          'the shader\'s shade() as shadeSphere');
}

// 6 ───────────────────────────────────────────────────────────────────────────
{
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, onChanged(){} });
    const params = nav.getParams();
    const load = (spherical) => nav.setParamsMap({ mode: 'hyperbolic', inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0 }, spherical }, true);

    check(nav.getSphereLighting() === false, 'the lights off by default');
    check(nav.sphereLighting() === null, 'no lighting without the sphere view');
    nav.setSphereView(true);
    check(nav.sphereLighting() === null, 'no lighting with the lights off');
    nav.setSphereLighting(true);
    const st = nav.sphereLighting();
    check(st && st.lights.length === 1 && near(st.ambient, 0.3) && near(st.shininess, 32), `the default lighting: ${JSON.stringify(st)}`);
    nav.setSphereView(false);
    check(nav.sphereLighting() === null && nav.getSphereLighting() === true, 'the sphere view off: no lighting, the switch kept');
    nav.setSphereView(true);

    // saved with the document
    params.spherical.lighting.light2.enabled.setValue(true);
    params.spherical.lighting.light2.color.setValue('#ff0000');
    params.spherical.lighting.ambient.setValue(0.5);
    const saved = JSON.parse(JSON.stringify(getParamValues(params))).spherical;
    check(saved.lighting && saved.lighting.enabled === true && near(saved.lighting.ambient, 0.5) &&
          saved.lighting.light2.enabled === true && saved.lighting.light2.color === '#ff0000',
          `the lights saved with the document: ${JSON.stringify(saved.lighting)}`);
    const st2 = nav.sphereLighting();
    check(st2.lights.length === 2 && nearV(st2.lights[1].color, [0.3, 0, 0]), 'the second light red times 0.3');

    // a document saved before the lights: off, the defaults, whatever the last one had
    load({ enabled: true, interior: true, interiorDarkness: 0.3 });
    check(nav.getSphereLighting() === false && nav.sphereLighting() === null, 'a document saved before the lights opens with them off');
    nav.setSphereLighting(true);
    const st3 = nav.sphereLighting();
    check(st3.lights.length === 1 && near(st3.ambient, 0.3), `and with the default lights: ${JSON.stringify(st3)}`);

    // a document's lights, part of them saved: the rest from the defaults
    load({ enabled: true, lighting: { enabled: true, ambient: 0.1, light1: { azimuth: 10 } } });
    const st4 = nav.sphereLighting();
    const d10 = L.lightDirection(10, 45);
    check(st4 && near(st4.ambient, 0.1) && near(st4.specular, 0.3) && st4.lights.length === 1 && nearV(st4.lights[0].dir, d10) &&
          nearV(st4.lights[0].color, [0.85, 0.85, 0.85]), `a document's lights, the rest from the defaults: ${JSON.stringify(st4)}`);
    const again = JSON.parse(JSON.stringify(getParamValues(params))).spherical.lighting;
    check(again.light2 && again.light2.enabled === false && again.light1.elevation === 45, `the defaults saved too: ${JSON.stringify(again)}`);
}

console.log(`${checks - failed} of ${checks} checks passed`);
if (failed) process.exit(1);
