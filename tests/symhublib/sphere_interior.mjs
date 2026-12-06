/*
  tests of the sphere view's interior (docs/sphere_interior_plan.md, phase 1; outside the
  repository): the back of the sphere seen through the picture's holes, a little darker.
  The shader's makeSphericalProjection (lib/shaders/projection_v2.glsl.mjs) and its CPU
  twin (lib/symhublib/ViewChain.js sphereStep, viewChainToWorld with {back}), the
  navigator's params and uniforms (lib/symhublib/InversiveNavigator.js)

    node tests/symhublib/sphere_interior.mjs

  1. the back point: the front point inverted in the unit circle, p/(1 - z) in its stable
     form p(1 + z)/|p|^2; lifted back to the sphere it is (p, -z), the far point of the
     pixel's ray; none at the back's centre (the plane's infinity) and none off the disk
  2. the scale (world units per canvas unit) the shader gives, written here as the
     shader has it: the map's largest stretch, the radial one, on both sides; the front's
     is 1/(z(1 + z)), half of the 1/z the sphere view had before at the centre; the
     overlays' reset scale (sphereResetScale) is |w|^2 on the back, the back's scale over
     the front's
  3. the chain on the CPU: with {back} the back point goes through the navigation's
     mirrors as the front's does; without it the front, as before
  4. the navigator: u_sphereBack false in every uniforms; the interior to draw (null
     without the sphere view or with the interior off); a document saved before the
     interior opens with it on, one with it off keeps it off; the darkness kept in [0, 1];
     both saved with the document
*/

globalThis.window = globalThis.window || { addEventListener(){}, localStorage: { getItem: () => null, setItem(){} } };

const { iSphere, iPlane, iPoint, iReflectU4 } = await import('../../lib/invlib/invlib.js');
const { sphereStep, viewChainToWorld } = await import('../../lib/symhublib/ViewChain.js');
const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { getParamValues } = await import('../../lib/uilib/uilib.js');

let failed = 0, checks = 0;
function check(ok, what){
    checks++;
    if (ok) return;
    failed++;
    console.log('FAILED:', what);
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps*(1 + Math.abs(a) + Math.abs(b));
const nearPt = (p, q, eps = 1e-9) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= eps*(1 + Math.hypot(q[0], q[1]));
const fmt = p => p ? '(' + p.map(x => x.toPrecision(8)).join(', ') + ')' : String(p);

// random points of the disk, away from its centre and rim
let seed = 12345;
const rnd = () => { seed = (seed*1103515245 + 12345) % 2147483648; return seed/2147483648; };
const POINTS = [];
for (let i = 0; i < 200; i++) {
    const r = 0.02 + 0.96*Math.sqrt(rnd()), a = 2*Math.PI*rnd();
    POINTS.push([r*Math.cos(a), r*Math.sin(a)]);
}

// makeSphericalProjection as the shader has it (lib/shaders/projection_v2.glsl.mjs)
function shaderSphere(p, back){
    let pp = p[0]*p[0] + p[1]*p[1];
    const sdist = Math.sqrt(pp) - 1;
    if (sdist > 0) return { sdist, p, scale: 1 };
    const z = Math.sqrt(1 - pp);
    let q = p;
    let f;
    if (back) {
        if (pp < 1e-14) { q = [1e-7, 0]; pp = 1e-14; }
        f = (1 + z)/pp;
    } else {
        f = 1/(1 + z);
    }
    return { sdist, p: [q[0]*f, q[1]*f], scale: f/z };
}

// the stereographic projection from the south pole the other way: a plane point to its sphere point
const lift = (w) => { const ww = w[0]*w[0] + w[1]*w[1]; return [2*w[0]/(1 + ww), 2*w[1]/(1 + ww), (1 - ww)/(1 + ww)]; };

// 1 ───────────────────────────────────────────────────────────────────────────
{
    let worst = 0, bad = null;
    for (const p of POINTS) {
        const f = sphereStep(p), b = sphereStep(p, true);
        const ff = f[0]*f[0] + f[1]*f[1];
        const inv = [f[0]/ff, f[1]/ff];
        const z = Math.sqrt(1 - p[0]*p[0] - p[1]*p[1]);
        const plain = [p[0]/(1 - z), p[1]/(1 - z)];
        const e = Math.max(Math.hypot(b[0] - inv[0], b[1] - inv[1])/Math.hypot(inv[0], inv[1]),
                           Math.hypot(b[0] - plain[0], b[1] - plain[1])/Math.hypot(plain[0], plain[1]));
        if (e > worst) { worst = e; bad = p; }
        const s = lift(b);
        check(near(s[0], p[0]) && near(s[1], p[1]) && near(s[2], -z), `the back point lifts to (p, -z) at ${fmt(p)}: ${fmt(s)}`);
        const sf = lift(f);
        check(near(sf[0], p[0]) && near(sf[1], p[1]) && near(sf[2], z), `the front point lifts to (p, z) at ${fmt(p)}: ${fmt(sf)}`);
        const g = shaderSphere(p, true);
        check(g.sdist <= 0 && nearPt(g.p, b, 1e-12), `the shader's back point is the CPU's at ${fmt(p)}: ${fmt(g.p)} ${fmt(b)}`);
        const h = shaderSphere(p, false);
        check(h.sdist <= 0 && nearPt(h.p, f, 1e-12), `the shader's front point is the CPU's at ${fmt(p)}`);
    }
    check(worst < 1e-12, `the back point is the front point inverted in the unit circle and p/(1 - z): worst ${worst} at ${fmt(bad)}`);
    check(sphereStep([0, 0], true) === null, 'no back point at the centre (the plane\'s infinity)');
    check(sphereStep([0.8, 0.7], true) === null && sphereStep([0.8, 0.7]) === null, 'no point off the disk');
    const c = shaderSphere([0, 0], true);
    check(c.sdist <= 0 && Math.hypot(c.p[0], c.p[1]) > 1e6, `the shader puts the back's centre far out: ${fmt(c.p)}`);
    // near the centre the stable form keeps its digits (p/(1 - z) loses them)
    const t = [1e-5, 2e-5], tb = sphereStep(t, true), tf = sphereStep(t);
    const tff = tf[0]*tf[0] + tf[1]*tf[1];
    check(nearPt(tb, [tf[0]/tff, tf[1]/tff], 1e-12), `the back point near the centre: ${fmt(tb)}`);
}

// 2 ───────────────────────────────────────────────────────────────────────────
{
    const H = 1e-6;
    let worst = 0, bad = null;
    for (const back of [false, true]) {
        for (const p of POINTS) {
            const r = Math.hypot(p[0], p[1]);
            if (r > 0.97) continue;         // the stretch grows without bound at the rim
            const u = [p[0]/r, p[1]/r], v = [-u[1], u[0]];
            const at = (d, s) => sphereStep([p[0] + s*d[0], p[1] + s*d[1]], back);
            const stretch = (d) => { const a = at(d, -H), b = at(d, H); return Math.hypot(b[0] - a[0], b[1] - a[1])/(2*H); };
            const radial = stretch(u), tangential = stretch(v);
            const g = shaderSphere(p, back);
            const e = Math.abs(g.scale - radial)/radial;
            if (e > worst) { worst = e; bad = [back, p, g.scale, radial]; }
            check(tangential <= radial*(1 + 1e-6), `the radial stretch is the largest (${back ? 'back' : 'front'}) at ${fmt(p)}`);
        }
    }
    check(worst < 1e-5, `the shader's scale is the radial stretch on both sides: worst ${worst} ${JSON.stringify(bad)}`);
    check(near(shaderSphere([0, 0], false).scale, 0.5), 'the front\'s scale at the centre is 1/2');
    const p = [0.6, 0], z = 0.8;
    check(near(shaderSphere(p, false).scale, 1/(z*(1 + z))), 'the front\'s scale is 1/(z(1 + z))');
    check(near(shaderSphere(p, true).scale, (1 + z)/(z*0.36)), 'the back\'s scale is (1 + z)/(z |p|^2)');
    // sphereResetScale: the overlays leave the sphere's stretch out; on the back the
    // inversion's stays, |w|^2 at the back point, the ratio of the back's scale to the front's
    let worstReset = 0;
    for (const q of POINTS) {
        const b = shaderSphere(q, true), f = shaderSphere(q, false);
        const reset = b.p[0]*b.p[0] + b.p[1]*b.p[1];
        worstReset = Math.max(worstReset, Math.abs(reset - b.scale/f.scale)/reset);
    }
    check(worstReset < 1e-12, `the back's reset scale |w|^2 is the back's scale over the front's: worst ${worstReset}`);
}

// 3 ───────────────────────────────────────────────────────────────────────────
{
    const mirrors = JSON.parse(JSON.stringify([iSphere([0.4, 0.1, 0, 1.3]), iPlane([0.6, 0.8, 0, 0.05])]));
    const reflect = (q) => { let ip = iPoint([q[0], q[1], 0, 0]); for (const m of mirrors) ip = iReflectU4(m, ip); return [ip.v[0], ip.v[1]]; };
    const chain = { sphere: true, moebius: mirrors, steps: [] };
    for (const p of POINTS.slice(0, 40)) {
        const b = viewChainToWorld(chain, p, { back: true });
        check(b.exact && nearPt(b.pnt, reflect(sphereStep(p, true)), 1e-9), `the back point through the mirrors at ${fmt(p)}: ${fmt(b.pnt)}`);
        const f = viewChainToWorld(chain, p);
        check(f.exact && nearPt(f.pnt, reflect(sphereStep(p)), 1e-9), `the front point through the mirrors at ${fmt(p)}`);
        const ff = viewChainToWorld(chain, p, { back: false });
        check(nearPt(ff.pnt, f.pnt, 0), 'back: false is the front');
    }
    check(!viewChainToWorld(chain, [0, 0], { back: true }).exact, 'the back\'s centre has no world point');
    check(!viewChainToWorld(chain, [0.9, 0.9], { back: true }).exact, 'off the sphere no world point, back or front');
    const flat = viewChainToWorld({ sphere: false, moebius: mirrors, steps: [] }, [0.3, 0.2], { back: true });
    check(flat.exact && nearPt(flat.pnt, reflect([0.3, 0.2]), 1e-12), 'without the sphere back changes nothing');
}

// 4 ───────────────────────────────────────────────────────────────────────────
{
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, onChanged(){} });
    const params = nav.getParams();
    const load = (spherical) => nav.setParamsMap({ mode: 'hyperbolic', inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0 }, spherical }, true);

    check(nav.getUniforms({}, 0).u_sphereBack === false, 'u_sphereBack is false in the uniforms');
    check(nav.sphereInterior() === null, 'no interior without the sphere view');
    nav.setSphereView(true);
    const i0 = nav.sphereInterior();
    check(i0 && near(i0.darkness, 0.3), `the interior on by default, darkness 0.3: ${JSON.stringify(i0)}`);
    const u = nav.getUniforms({ u_sphereBack: true }, 0);
    check(u.u_sphereBack === false && u.u_sphericalProjectionEnabled === true, 'every uniforms say the front again');

    nav.setSphereInterior(false);
    check(nav.sphereInterior() === null && nav.getSphereInterior() === false, 'the interior off');
    nav.setSphereInterior(true);
    nav.setSphereDarkness(1.7);
    check(nav.getSphereDarkness() === 1, 'the darkness kept at most 1');
    nav.setSphereDarkness(-0.2);
    check(nav.getSphereDarkness() === 0, 'the darkness kept at least 0');
    nav.setSphereDarkness(0.45);
    const saved = JSON.parse(JSON.stringify(getParamValues(params))).spherical;
    check(saved.enabled === true && saved.interior === true && near(saved.interiorDarkness, 0.45),
          `the interior and its darkness saved with the document: ${JSON.stringify(saved)}`);

    // a document saved before the interior: on, darkness 0.3, whatever the last document had
    nav.setSphereInterior(false);
    load({ enabled: true });
    check(nav.getSphereInterior() === true && near(nav.getSphereDarkness(), 0.3), 'a document saved before the interior opens with it on');
    // one saved with it off keeps it off, with its darkness
    load({ enabled: true, interior: false, interiorDarkness: 0.6 });
    check(nav.getSphereInterior() === false && near(nav.getSphereDarkness(), 0.6) && nav.sphereInterior() === null,
          'a document with the interior off keeps it off');
    load({ enabled: false, interior: true, interiorDarkness: 0.2 });
    check(nav.sphereInterior() === null, 'no interior with the sphere view off');
}

console.log(`${checks - failed} of ${checks} checks passed`);
if (failed) process.exit(1);
