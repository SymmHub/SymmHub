/*
  Touch by the mode and Explore's buttons (docs/navigation_modes_plan.md, outside the
  repository, phase 4, F7 and F8):
  - in the Orientation tool the two-finger drag is the mode's drag of the fingers'
    middle and the pinch the mode's zoom about it (the euclidean and inversive modes;
    the hyperbolic and spherical geometries have no zoom: the camera's), the same on
    the plane and on the globe; the screen mode, and every mode in the other tools,
    move the camera alone. In every case the tiling point under the fingers' first
    middle ends under their last;
  - each mode keeps its figure: euclidean and inversive (O at the tiling's infinity)
    the tiling's infinity, hyperbolic the group's absolute, spherical the antipodal map;
  - Explore (SimpleUI.exploreNavButtons): the screen mode and the group's own mode,
    each pressed when it is the navigator's, the sphere view's toggle beside them,
    pressed when the globe shows, neither setting the other.

    node tests/symhublib/navigation_touch.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { frameImage, frameImageOfInfinity, frameToModel, iSphere, iTransformU4, SimpleUI } =
    await import('../../lib/symhublib/modules.js');
const { Group_WP, Group_KLM, Group_Spherical } = await import('../../lib/grouplib/grouplib.js');

let failed = 0, checks = 0;
function check(ok, what) {
    checks++;
    if (!ok) {
        failed++;
        console.log('FAILED: ' + what);
    }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearPnt = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);
const fmt = (p) => p ? `(${p[0].toFixed(9)}, ${p[1].toFixed(9)})` : 'null';

const WP = new Group_WP({ type: '632' }).getGroup();
const HYP = new Group_KLM({ K: 2, L: 3, M: 7 }).getGroup();
const SPH = new Group_Spherical({ type: '432' }).getGroup();

const W = 800, H = 500;
function makeNav({ mode = 'screen', group = WP, sphere = false } = {}) {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, groupMaker: { getGroup: () => group } });
    nav.setParamsMap({
        mode, modesVersion: 2,
        options: { animation: false },
        euclidean: { centerX: 0, centerY: 0, zoom: sphere ? 0.8 : 1, angle: 0, aspect: H / W },
        inversive: { enabled: mode !== 'screen' || sphere, itrans: [], pole: 'infinity', poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: sphere },
    }, true);
    nav.documentLoaded();
    return nav;
}
const world = (nav, s) => { const r = nav.screenToWorld(s); return r ? r.pnt : null; };
const camera = (nav) => [...nav.canvasTransform.getCenter(), nav.canvasTransform.getZoom()[0]];
const sameCamera = (a, b) => a.every((x, i) => near(x, b[i], 1e-12));
const itrans = (nav) => nav.config.inversive.itrans.slice();

//
//  two fingers: their middle from m0 to m1 in n steps, their distance growing by factor
//  over the gesture; SymRenderer's calls, in its order (the pan of the middle, then the
//  zoom about the new middle); tool: the Orientation tool's (navigatorTool) or another's
//
function twoFingers(nav, m0, m1, factor, tool, n = 6) {
    nav.onPinchStart();
    let prev = m0;
    for (let i = 1; i <= n; i++) {
        const m = [m0[0] + (m1[0] - m0[0])*i/n, m0[1] + (m1[1] - m0[1])*i/n];
        nav.onPinchPan(m[0] - prev[0], m[1] - prev[1], prev[0], prev[1], m[0], m[1], tool);
        if (factor !== 1) nav.onPinchZoom(Math.pow(factor, 1/n), m[0], m[1], tool);
        prev = m;
    }
    nav.onPinchEnd();
}

// the view plane's map S = M' M^-1 the gesture made (M before, M' after), at the view plane point v
const viewStep = (T0, T1, v) => frameImage(T1, T0.length ? frameToModel(T0, v) : v);
const antipode = (v) => { const r = v[0]*v[0] + v[1]*v[1]; return [-v[0]/r, -v[1]/r]; };
const absolute = (T) => iTransformU4(T, iSphere([0, 0, 0, 1])).v.slice(0, 4);

const M0 = [372, 238], M1 = [431, 266];
const GROUPS = { screen: WP, euclidean: WP, inversive: WP, hyperbolic: HYP, spherical: SPH };

// 1. the Orientation tool: the mode's two-finger drag and pinch, on the plane and the globe
for (const sphere of [false, true]) {
    const where = sphere ? 'on the globe' : 'on the plane';
    for (const mode of ['screen', 'euclidean', 'inversive', 'hyperbolic', 'spherical']) {
        const nav = makeNav({ mode, group: GROUPS[mode], sphere });
        const c0 = camera(nav), T0 = itrans(nav), w0 = world(nav, M0);
        twoFingers(nav, M0, M1, 1.35, true);
        const T1 = itrans(nav);
        const name = `${mode} ${where}`;
        check(nearPnt(world(nav, M1), w0, 1e-8), `${name}: the point under the fingers follows them ${fmt(w0)}: ${fmt(world(nav, M1))}`);
        if (mode === 'screen') {
            check(JSON.stringify(T1) === JSON.stringify(T0) && !sameCamera(camera(nav), c0),
                  `${name}: the camera moves, the Moebius transform stays`);
            continue;
        }
        check(T1.length > T0.length, `${name}: the Moebius transform moves`);
        if (mode === 'euclidean' || mode === 'inversive') {
            check(sameCamera(camera(nav), c0), `${name}: the camera stays (the pinch zooms the tiling)`);
            check(frameImageOfInfinity(T1) === null, `${name}: the tiling's infinity stays the view plane's`);
        } else {
            // the camera's zoom alone: its centre where it was in pixels' terms, its zoom by the pinch
            check(near(camera(nav)[2]/c0[2], 1.35, 1e-9), `${name}: the pinch is the camera's zoom (${(camera(nav)[2]/c0[2]).toFixed(9)})`);
        }
        if (mode === 'hyperbolic') {
            const a0 = absolute(T0), a1 = absolute(T1);
            check(a0.every((x, i) => near(x, a1[i], 1e-9)), `${name}: the absolute stays (${a0} -> ${a1})`);
        }
        if (mode === 'spherical') {
            const ok = [[0.3, -0.2], [-0.7, 0.45], [1.6, 0.9]].every(v =>
                nearPnt(viewStep(T0, T1, antipode(v)), antipode(viewStep(T0, T1, v)), 1e-9));
            check(ok, `${name}: the turn keeps the antipodal map`);
        }
    }
}

// 2. the other tools: the camera's, in every mode, M as it is
for (const sphere of [false, true]) {
    for (const mode of ['euclidean', 'inversive', 'hyperbolic', 'spherical']) {
        const nav = makeNav({ mode, group: GROUPS[mode], sphere });
        const c0 = camera(nav), T0 = JSON.stringify(itrans(nav)), w0 = world(nav, M0);
        twoFingers(nav, M0, M1, 0.8, false);
        const name = `${mode} ${sphere ? 'on the globe' : 'on the plane'}, an editing tool`;
        check(JSON.stringify(itrans(nav)) === T0 && !sameCamera(camera(nav), c0), `${name}: the camera moves, M stays`);
        check(nearPnt(world(nav, M1), w0, 1e-8), `${name}: the point under the fingers follows them`);
    }
}

// 3. a two-finger drag alone in the euclidean mode on the globe: the tiling slides over it,
//    the globe's picture stays where it is on the canvas (the camera untouched)
{
    const nav = makeNav({ mode: 'euclidean', sphere: true });
    const c0 = camera(nav), w0 = world(nav, M0);
    twoFingers(nav, M0, M1, 1, true);
    check(sameCamera(camera(nav), c0) && nearPnt(world(nav, M1), w0, 1e-9),
          'euclidean on the globe: the two-finger drag slides the tiling, the camera stays');
}

// 4. Explore's buttons: sphere view toggle only for spherical groups (axial / polyhedral)
{
    const B = SimpleUI.exploreNavButtons;
    check(typeof B === 'function', 'SimpleUI.exploreNavButtons');
    const shownOf = (r) => Object.keys(r.shown).filter(k => r.shown[k]).sort().join(',');
    const pressedOf = (r) => Object.keys(r.pressed).filter(k => r.pressed[k]).sort().join(',');
    for (const geo of ['euclidean', 'hyperbolic']) {
        const r = B({ geo, sphere: false });
        check(shownOf(r) === '', `${geo} group: no extra nav buttons shown: ${shownOf(r)}`);
        check(pressedOf(r) === '', `${geo} group: nothing pressed: ${pressedOf(r)}`);
    }
    const sphOff = B({ geo: 'spherical', sphere: false });
    check(shownOf(sphOff) === 'nav_globe', `spherical group: only sphere view toggle shown: ${shownOf(sphOff)}`);
    check(pressedOf(sphOff) === '', `spherical group, flat view: toggle not pressed: ${pressedOf(sphOff)}`);
    const sphOn = B({ geo: 'spherical', sphere: true });
    check(shownOf(sphOn) === 'nav_globe' && pressedOf(sphOn) === 'nav_globe',
          `spherical group, sphere view: toggle shown and pressed: ${shownOf(sphOn)} / ${pressedOf(sphOn)}`);
    const none = B({ geo: 'spherical', sphere: true, canSphere: false });
    check(shownOf(none) === '' && pressedOf(none) === '', `no sphere view capability: nothing shown: ${shownOf(none)}`);
    check(SimpleUI.exploreGeometryFor({ groupType: 'Wallpaper' }) === 'euclidean'
          && SimpleUI.exploreGeometryFor({ groupType: 'Frieze' }) === 'euclidean'
          && SimpleUI.exploreGeometryFor({ groupType: 'Rosette' }) === 'euclidean'
          && SimpleUI.exploreGeometryFor({ groupType: 'Spherical' }) === 'spherical'
          && SimpleUI.exploreGeometryFor({ groupKind: 'hyperbolic' }) === 'hyperbolic',
          'the group\'s geometry for Explore');
}

// 5. the globe toggle and the mode buttons act on their own: the switch keeps the mode,
//    a mode keeps the display (what Explore's buttons call)
{
    const nav = makeNav({ mode: 'euclidean' });
    nav.switchSphereView(true);
    check(nav.getSphereView() && nav.getMode() === 'euclidean', 'the globe toggle on: the mode stays');
    nav.setMode('screen');
    check(nav.getSphereView(), 'a mode chosen on the globe: the globe stays');
    nav.switchSphereView(false);
    check(!nav.getSphereView() && nav.getMode() === 'screen', 'the globe toggle off: the mode stays');
}

console.log(`navigation_touch: ${checks} checks, ${failed} failed`);
if (failed) process.exitCode = 1;
