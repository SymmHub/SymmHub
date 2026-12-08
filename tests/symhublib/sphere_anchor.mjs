/*
  Infinite pan on the sphere view (docs/navigation_modes_plan.md, outside the
  repository, phase 5): the view anchor's step 1b after the sphere step. The sphere step
  is no Moebius map, so the map composed in double starts after it, centred at the front
  point of the view's centre (ViewChain.js sphereViewFrame); the shaders take the pixel's
  offset through the sphere step (sphereViewOffset, the same formula as applyAnchor's in
  inversiveSampler.glsl.mjs); the back by the chain centred at a plane point. The view's
  centre through Moebius maps by their matrices (centredViewMap), exact far out. The
  navigator anchors with the sphere view and in the euclidean mode but for Euclidean
  groups (anchorable), and the sphere switch keeps the anchored view.

  Run:
    node tests/symhublib/sphere_anchor.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { iSphere, iPlane, viewChainToWorld, viewChainMirrors, sphereViewFrame, sphereViewOffset } = await import('../../lib/symhublib/modules.js');
const { sphereStep } = await import('../../lib/symhublib/ViewChain.js');
const { Group_WP, Group_KLM, makeViewAnchor, centredViewMap } = await import('../../lib/grouplib/grouplib.js');
const { groupGeometry } = await import('../../lib/grouplib/GroupGeometry.js');
const { ShaderFragments: shaders } = await import('../../lib/shaders/modules.js');

let failed = 0, checks = 0;
function check(ok, what) {
    checks++;
    if (!ok) {
        failed++;
        console.log('FAILED: ' + what);
    }
}
const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const fmt = (p) => p ? `(${p.map(x => x.toPrecision(12)).join(', ')})` : 'null';

// the shaders' centred form q + w'/(A + B w'), w' = conj(w) when anti
function centred(m, w){
    const v = m.anti ? [w[0], -w[1]] : w;
    const [A0, A1, B0, B1] = m.AB;
    const d = [A0 + B0*v[0] - B1*v[1], A1 + B0*v[1] + B1*v[0]];
    const dd = d[0]*d[0] + d[1]*d[1];
    return [m.q[0] + (v[0]*d[0] + v[1]*d[1])/dd, m.q[1] + (v[1]*d[0] - v[0]*d[1])/dd];
}

const MIRRORS = [iSphere([0.2, -0.3, 0, 0.9]), iSphere([1.4, 0.6, 0, 1.1]), iPlane([0.6, 0.8, 0, 0.15])];
const SPHERE_CHAIN = { sphere: true, moebius: MIRRORS, steps: [] };

// 1. the frame: the centre on the sphere, its front point, the view's part of the plane
{
    check(sphereViewFrame({ sphere: false, moebius: MIRRORS, steps: [] }, [0.1, 0.2], 0.3) === null, 'no frame without the sphere');
    const f = sphereViewFrame(SPHERE_CHAIN, [0.3, -0.2], 0.25);
    check(f && f.plane.sphere === false && f.mirrors && f.mirrors.length === 3, 'the chain after the sphere step, Moebius maps alone');
    check(dist(f.c, [0.3, -0.2]) === 0 && dist(f.shift, [0, 0]) === 0, 'a centre on the sphere stays');
    check(Math.abs(f.s - Math.sqrt(1 - 0.13)) < 1e-15, 'its s');
    check(dist(f.front, sphereStep([0.3, -0.2])) < 1e-16, 'its front point');
    let inside = true;
    for (let k = 0; k < 400; k++) {
        const a = 2.399963*k, r = 0.25*Math.sqrt(k/400);
        const V = sphereStep([0.3 + r*Math.cos(a), -0.2 + r*Math.sin(a)]);
        if (!(dist(V, f.disk.c) <= f.disk.r)) inside = false;
    }
    check(inside && f.disk.r < 0.6, `the view's disk holds the front points of the canvas round the centre (r ${f.disk.r.toFixed(4)})`);
    const g = sphereViewFrame(SPHERE_CHAIN, [0.5, 0.4], 0.6);
    check(dist(g.disk.c, [0, 0]) === 0 && g.disk.r === 1, 'a canvas reaching the rim: the whole unit disk');
    const off = sphereViewFrame(SPHERE_CHAIN, [1.2, 0.5], 0.3);
    const rho = Math.hypot(off.c[0], off.c[1]);
    check(rho < 1 && rho > 0.99999 && Math.abs(off.c[0]*0.5 - off.c[1]*1.2) < 1e-15, `a centre off the sphere is taken onto it along its ray: ${fmt(off.c)}`);
    check(dist([off.c[0] + off.shift[0], off.c[1] + off.shift[1]], [1.2, 0.5]) < 1e-15, 'the shift back to the camera\'s centre');
}

// 2. the pixel's offset through the sphere step: the difference of the front points, without
//    the difference of near numbers (a tiny offset keeps its digits)
{
    let worst = 0;
    for (const c of [[0, 0], [0.3, -0.2], [-0.7, 0.5], [0.99, 0.05]]) {
        const f = sphereViewFrame(SPHERE_CHAIN, c, 0);
        for (const v of [[1e-3, 2e-3], [0.004, -0.007], [-0.003, 0.001]]) {
            const w = sphereViewOffset(f, v);
            const d = sphereStep([c[0] + v[0], c[1] + v[1]]);
            const V0 = sphereStep(c);
            worst = Math.max(worst, dist(w, [d[0] - V0[0], d[1] - V0[1]]));
        }
    }
    check(worst < 1e-14, `the offset is the difference of the front points (${worst.toExponential(2)})`);
    // tiny offsets: the derivative, J v = v/(1 + s) + c (c.v)/(s (1 + s)^2)
    let rel = 0;
    for (const c of [[0.3, -0.2], [-0.7, 0.5], [0.95, 0.2]]) {
        const f = sphereViewFrame(SPHERE_CHAIN, c, 0);
        const s = Math.sqrt(1 - c[0]*c[0] - c[1]*c[1]);
        for (const v of [[1e-11, 3e-12], [-2e-12, 5e-12]]) {
            const cv = c[0]*v[0] + c[1]*v[1];
            const J = [v[0]/(1 + s) + c[0]*cv/(s*(1 + s)**2), v[1]/(1 + s) + c[1]*cv/(s*(1 + s)**2)];
            rel = Math.max(rel, dist(sphereViewOffset(f, v), J)/Math.hypot(J[0], J[1]));
        }
    }
    check(rel < 1e-9, `a tiny offset keeps its digits (relative ${rel.toExponential(2)})`);
    const f = sphereViewFrame(SPHERE_CHAIN, [1.2, 0.5], 0);
    const v = [-0.35, -0.15];
    const w = sphereViewOffset(f, v);
    const d = sphereStep([0.85, 0.35]), V0 = sphereStep(f.c);
    check(dist(w, [d[0] - V0[0], d[1] - V0[1]]) < 1e-12, 'a centre off the sphere: the offset from the moved centre');
    check(sphereViewOffset(f, [0.5, 0]) === null, 'a pixel off the sphere: none');
}

// 3. the composed map after the sphere step is the chain, front and back
{
    let worst = 0, worstBack = 0;
    for (const c of [[0, 0], [0.3, -0.2], [-0.6, 0.45]]) {
        const f = sphereViewFrame(SPHERE_CHAIN, c, 0.2);
        const front = centredViewMap(f.front, f.mirrors);
        const back = centredViewMap([0, 0], f.mirrors);
        for (const v of [[0.01, 0.02], [-0.1, 0.05], [0.15, -0.12]]) {
            const d = [c[0] + v[0], c[1] + v[1]];
            const want = viewChainToWorld(SPHERE_CHAIN, d).pnt;
            worst = Math.max(worst, dist(centred(front, sphereViewOffset(f, v)), want));
            const wantBack = viewChainToWorld(SPHERE_CHAIN, d, { back: true }).pnt;
            worstBack = Math.max(worstBack, dist(centred(back, sphereStep(d, true)), wantBack)/Math.max(1, Math.hypot(...wantBack)));
        }
    }
    check(worst < 1e-12, `the front: the map at the offset is the chain's world point (${worst.toExponential(2)})`);
    check(worstBack < 1e-12, `the back: the map at the back point is the chain's (${worstBack.toExponential(2)})`);
}

// 4. far out: a Euclidean pan by T on the sphere, the centre's world point and the
//    pixels' exact in double, the anchor's element taken out exactly
{
    for (const T of [[9000009, 7794236.7], [2.7e9, 2.3e9], [3e10, -1e10]]) {
        const mirrors = [iPlane([1, 0, 0, 0]), iPlane([1, 0, 0, -T[0]/2]), iPlane([0, 1, 0, 0]), iPlane([0, 1, 0, -T[1]/2])];
        const chain = { sphere: true, moebius: mirrors.slice().reverse(), steps: [] };
        const f = sphereViewFrame(chain, [0.2, 0.1], 0.3);
        const m = centredViewMap(f.front, f.mirrors);
        const exact = [f.front[0] + T[0], f.front[1] + T[1]];
        check(dist(m.q, exact) <= 1e-15*Math.hypot(...T) + 1e-9, `T ${T[0].toExponential(1)}: the centre's world point by the matrices ${fmt(m.q)}`);
        // the anchor: a translation by the lattice point near the centre, composed in double
        const L = [Math.round(exact[0]), Math.round(exact[1])];
        const a = { m: [[1, 0], [-L[0], -L[1]], [0, 0], [1, 0]], anti: false };
        const ma = centredViewMap(f.front, f.mirrors, a);
        const v = [3e-4, -2e-4], w = sphereViewOffset(f, v);
        const got = centred(ma, w);
        const want = [exact[0] - L[0] + w[0], exact[1] - L[1] + w[1]];
        check(dist(got, want) < 1e-6 && dist(ma.q, [exact[0] - L[0], exact[1] - L[1]]) < 1e-6,
              `T ${T[0].toExponential(1)}: anchored, the pixel's world point near F in small numbers ${fmt(got)}`);
    }
}

// 5. the shaders: the globals the sphere step sets, the uniforms SymRenderer sets
{
    const vo = shaders.viewOffset, ps = shaders.projection, is = shaders.inversiveSampler;
    const has = (src, s) => typeof src === 'string' && src.includes(s);
    check(['gSphereView', 'gSphereBack', 'gSpherePnt', 'gSphereScale'].every(g => has(vo, `${g} =`) || has(vo, g)), 'viewOffset declares the sphere step\'s globals');
    check(['uAnchorViewSphere;', 'uAnchorViewSphereC;', 'uAnchorViewSphereShift;', 'uAnchorViewBack;', 'uAnchorViewBackP;',
           'uAnchorViewBackQ;', 'uAnchorViewBackAB;', 'uAnchorViewBackAnti;', 'vec2 sphereViewOffset(vec2 v, vec3 cs, vec2 shift)'].every(s => has(is, s)),
          'inversiveSampler declares the uniforms and sphereViewOffset');
    check(has(ps, 'gSpherePnt = p;') && has(ps, 'gSphereScale = s;'), 'the sphere step and its reset scale set the globals');
}

// the navigator
const WP = new Group_WP({ type: '632' }).getGroup();
const HYP = new Group_KLM({ K: 2, L: 3, M: 7 }).getGroup();
const W = 800, H = 500;
const C = [W/2, H/2];
function makeNav({ mode = 'hyperbolic', group = HYP, sphere = false, itrans = [], cam = [0, 0, 1, 0], infinite = true } = {}) {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    const switched = [];
    nav.init({ canvas, groupMaker: { getGroup: () => group }, onViewSwitched: (b, a) => switched.push([b, a]) });
    nav.setParamsMap({
        mode, modesVersion: 2,
        options: { animation: false, infinite },
        euclidean: { centerX: cam[0], centerY: cam[1], zoom: cam[2], angle: cam[3], aspect: H / W },
        inversive: { enabled: true, itrans, pole: 'infinity', poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: sphere },
    }, true);
    nav.switched = switched;
    return nav;
}
const world = (nav, s) => { const r = nav.screenToWorld(s); return r ? r.pnt : null; };

// 6. what is anchored
{
    check(groupGeometry(WP).kind === 'euclidean' && groupGeometry(HYP).kind === 'hyperbolic', 'the groups\' geometries');
    check(makeNav({ sphere: true }).anchorable(), 'the hyperbolic mode on the sphere: anchored');
    check(makeNav({ sphere: false }).anchorable(), 'the hyperbolic mode on the plane: anchored');
    check(!makeNav({ sphere: true, infinite: false }).anchorable(), 'infinite pan off: not anchored');
    check(makeNav({ mode: 'euclidean', sphere: true }).anchorable(), 'the euclidean mode of a hyperbolic group on the sphere: anchored');
    check(!makeNav({ mode: 'euclidean', group: WP, sphere: true }).anchorable() && !makeNav({ mode: 'euclidean', group: WP }).anchorable(),
          'the euclidean mode of a wallpaper group: not anchored (its far pans folded at once, unanchored)');
    check(makeNav({ mode: 'inversive', group: WP, sphere: true }).anchorable(), 'the inversive mode of a wallpaper group on the sphere: anchored');
    check(!makeNav({ mode: 'screen', sphere: true }).anchorable(), 'the screen mode: not anchored');
}

// 7. anchored far out on the sphere (SymRenderer.updateViewAnchor's frame: the centre's front
//    point through the anchored chain after the sphere step), the sphere switch keeps it
{
    const nav = makeNav({ sphere: true, cam: [0, 0, 0.45, 0] });
    const anchor = makeViewAnchor();
    const frame = () => {
        nav.anchorFrame(anchor, HYP);
        const chain = nav.anchoredChain(true), c = nav.canvasTransform.getCenter();
        const f = sphereViewFrame(chain, c, 0.5);
        const m = f ? centredViewMap(f.front, f.mirrors) : centredViewMap(c, viewChainMirrors(chain));
        anchor.update({ group: HYP, refPoint: m ? m.q : null, enabled: true, anchored: true, maxSteps: 1e6, budgetMs: Infinity });
        nav.absorbAnchorSteps(anchor);
    };
    const step = (d, ang) => {
        const t = Math.tanh(d/4), c = (1 + t*t)/(2*t), r = (1 - t*t)/(2*t);
        return [iPlane([Math.cos(ang), Math.sin(ang), 0, 0]), iSphere([c*Math.cos(ang), c*Math.sin(ang), 0, r])];
    };
    frame();
    let qMax = 0, transMax = 0;
    for (let i = 0; i < 160; i++) {
        nav.appendMotion(step(0.5, 0.3));
        frame();
        const f = sphereViewFrame(nav.anchoredChain(true), nav.canvasTransform.getCenter(), 0.5);
        qMax = Math.max(qMax, Math.hypot(...centredViewMap(f.front, f.mirrors).q));
        transMax = Math.max(transMax, nav.mAnch.trans.length);
    }
    const word = nav.mAnch.word.slice();
    check(nav.getSphereView() && word.length > 100, `80 units out on the sphere the view is anchored, a word of ${word.length}`);
    check(qMax < 0.95, `the anchored centre stays in the disk near F (|q| at most ${qMax.toFixed(4)})`);
    check(transMax <= 8, `the anchored transform stays short (${transMax} mirrors at most)`);
    // the switch off and on: the anchored view kept, the centre's anchored point too
    const w0 = world(nav, C);
    check(nav.switchSphereView(false) && nav.mAnch && nav.mAnch.word.join() === word.join(), 'off: the anchored view and its word kept');
    frame();
    const w1 = world(nav, C);
    check(dist(w1, w0) < 1e-9, `off: the centre's point kept ${fmt(w0)} / ${fmt(w1)}`);
    check(nav.switchSphereView(true) && nav.mAnch && nav.mAnch.word.join() === word.join(), 'on: the anchored view and its word kept');
    frame();
    const w2 = world(nav, C);
    check(dist(w2, w0) < 1e-9, `on: the centre's point kept ${fmt(w2)}`);
    check(nav.switched.length === 2, 'one undo step a switch');
    // undo of the last switch: the anchored view of before it
    nav.applySwitchState(nav.switched[1][0]);
    frame();
    check(!nav.getSphereView() && nav.mAnch && nav.mAnch.word.join() === word.join() && dist(world(nav, C), w0) < 1e-9,
          'undo: off again, the same anchored view');
}

// 8. the tools' pointer far out where the view is not anchored (the screen mode, a wallpaper's
//    euclidean mode): the world point under a pixel and back, exact (the inversive library's
//    point reflections, not through H4: 0.8 units off at 1e6 before)
{
    for (const sphere of [false, true]) {
        for (const t of [1e6, 9e6, 3e10]) {
            const T = [t, 0.866*t];
            const itrans = [iPlane([1, 0, 0, 0]), iPlane([1, 0, 0, -T[0]/2]), iPlane([0, 1, 0, 0]), iPlane([0, 1, 0, -T[1]/2])];
            const nav = makeNav({ mode: 'screen', group: WP, sphere, itrans, cam: sphere ? [0.1, 0.05, 1.5, 0] : [0.4, 0.3, 1.5, 0] });
            const s = [C[0] + 37, C[1] - 21];
            const w = world(nav, s);
            const p = nav.canvasTransform.screen2world(s);
            const v = sphere ? sphereStep(p) : p;
            const want = [v[0] + T[0], v[1] + T[1]];
            const sb = nav.worldToScreenPlace(w, s);
            const tag = `${sphere ? 'globe' : 'plane'} at ${t}`;
            // a few roundings of the world's coordinates, in pixels
            const tol = 1e-6 + 8e-16*t/(nav.canvasTransform.getPixelSize()*(sphere ? 0.5 : 1));
            check(w && dist(w, want) <= 1e-15*t + 1e-9, `${tag}: the pixel's world point ${fmt(w)} against ${fmt(want)}`);
            check(sb && dist(sb.pnt, s) < tol, `${tag}: back to the pixel (${sb ? dist(sb.pnt, s).toExponential(2) : 'none'} px, ${tol.toExponential(2)})`);
            if (!sphere) check(dist(nav.worldToScreen(w), s) < tol, `${tag}: worldToScreen back to the pixel`);
        }
    }
}

console.log(`sphere_anchor: ${checks} checks, ${failed} failed`);
if (failed) process.exitCode = 1;
