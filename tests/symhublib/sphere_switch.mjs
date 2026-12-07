/*
  The user's switch of the sphere view keeps the view (docs/navigation_modes_plan.md,
  outside the repository, section 3.5 and phase 3; InversiveNavigator.switchSphereView):
  on, the tiling point at the canvas centre and the scale there stay (the camera's pan and
  zoom go into the Moebius transform, the camera shows the whole globe, its turn kept);
  off, the same (the camera at the view plane point the centre showed, the scale the mean
  of the globe map's two); on, off, on gives back the first on; far out the centre is
  folded home by the group first; one undo step a switch; setSphereView stays as it was.

  Run:
    node tests/symhublib/sphere_switch.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { iSphere, iPoint, CrownCalculator } = await import('../../lib/symhublib/modules.js');
const { Group_WP, Group_KLM } = await import('../../lib/grouplib/grouplib.js');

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

const W = 800, H = 500;
const C = [W/2, H/2];
function makeNav({ mode = 'screen', group = WP, sphere = false, itrans = [], cam = [0, 0, 1, 0] } = {}) {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    const switched = [];
    nav.init({ canvas, groupMaker: { getGroup: () => group }, onViewSwitched: (b, a) => switched.push([b, a]) });
    nav.setParamsMap({
        mode, modesVersion: 2,
        options: { animation: false },
        euclidean: { centerX: cam[0], centerY: cam[1], zoom: cam[2], angle: cam[3], aspect: H / W },
        inversive: { enabled: itrans.length > 0 || sphere, itrans, pole: 'infinity', poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: sphere },
    }, true);
    nav.switched = switched;
    return nav;
}
const world = (nav, s) => { const r = nav.screenToWorld(s); return r ? r.pnt : null; };
// the derivative of the pixel-to-world map at the pixel s, by central differences: [d/dx, d/dy]
function jacobian(nav, s, h = 1) {
    const d = (a, b) => [(b[0] - a[0])/(2*h), (b[1] - a[1])/(2*h)];
    return [d(world(nav, [s[0] - h, s[1]]), world(nav, [s[0] + h, s[1]])),
            d(world(nav, [s[0], s[1] - h]), world(nav, [s[0], s[1] + h]))];
}
const det = (J) => J[0][0]*J[1][1] - J[0][1]*J[1][0];
function sameJacobian(A, B, rel) {
    const n = Math.hypot(A[0][0], A[0][1], A[1][0], A[1][1]);
    return [0, 1].every(i => [0, 1].every(j => Math.abs(A[i][j] - B[i][j]) <= rel*n));
}
const camera = (nav) => { const ct = nav.canvasTransform; return [...ct.getCenter(), ct.getZoom()[0], ct.getAngle()]; };
const FIT = 0.9*Math.min(1, H/W);

// 1. on: the centre's tiling point and the scale there, a wallpaper and a hyperbolic group with M
for (const [name, group, itrans] of [['wallpaper', WP, []], ['wallpaper, M an inversion', WP, [iSphere([1.5, 0.5, 0, 1])]],
                                     ['hyperbolic', HYP, [iSphere([0.2, -0.3, 0, 0.9])]]]) {
    const nav = makeNav({ group, itrans, cam: [0.37, -0.21, 2.5, 20] });
    const w0 = world(nav, C), J0 = jacobian(nav, C);
    const angle = nav.canvasTransform.getAngle();
    check(nav.switchSphereView(true) === true, `${name}: switched on`);
    const w1 = world(nav, C), J1 = jacobian(nav, C);
    check(nav.getSphereView(), `${name}: the sphere view is on`);
    check(nearPnt(w1, w0, 1e-9), `${name}: on keeps the centre's tiling point ${fmt(w0)}: ${fmt(w1)}`);
    check(sameJacobian(J0, J1, 1e-4), `${name}: on keeps the scale and turn at the centre (${JSON.stringify(J0)} / ${JSON.stringify(J1)})`);
    const cam = camera(nav);
    check(nearPnt(cam, [0, 0], 0) && near(cam[2], FIT, 1e-12) && near(cam[3], angle, 1e-12),
          `${name}: the camera shows the whole globe, its turn kept: ${cam}`);
    check(nav.switched.length === 1, `${name}: one undo step`);
}

// 2. off: the same at the centre of the globe and away from it
for (const d of [[0, 0], [0.3, 0.2], [-0.55, 0.6]]) {
    const nav = makeNav({ sphere: true, itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [d[0], d[1], 1.7, -35] });
    const w0 = world(nav, C), J0 = jacobian(nav, C, 0.25);
    const it0 = JSON.stringify(nav.config.inversive.itrans);
    nav.switchSphereView(false);
    const w1 = world(nav, C), J1 = jacobian(nav, C, 0.25);
    check(!nav.getSphereView(), 'off');
    check(JSON.stringify(nav.config.inversive.itrans) === it0, `off at ${d}: M stays`);
    check(nearPnt(w1, w0, 1e-9), `off at ${d}: the centre's tiling point ${fmt(w0)}: ${fmt(w1)}`);
    if (d[0] === 0 && d[1] === 0) {
        check(sameJacobian(J0, J1, 1e-4), 'off at the globe\'s centre: the scale and turn kept');
    } else {
        check(near(det(J1)/det(J0), 1, 1e-4), `off at ${d}: the area scale kept (${(det(J1)/det(J0)).toFixed(7)})`);
    }
    check(near(camera(nav)[3], -35*Math.PI/180, 1e-12), `off at ${d}: the turn kept`);
}

// 3. on, off, on gives back the first on; off, on, off the same picture
{
    const nav = makeNav({ group: HYP, itrans: [iSphere([0.2, -0.3, 0, 0.9])], cam: [0.1, 0.05, 1.8, 10] });
    nav.switchSphereView(true);
    const cam1 = camera(nav), it1 = JSON.stringify(nav.config.inversive.itrans);
    const pts = [[300, 200], [420, 260], [500, 300], C].map(s => world(nav, s));
    nav.switchSphereView(false);
    nav.switchSphereView(true);
    check(camera(nav).every((x, i) => near(x, cam1[i], 1e-12)), `on, off, on: the camera of the first on: ${camera(nav)} / ${cam1}`);
    const again = [[300, 200], [420, 260], [500, 300], C].map(s => world(nav, s));
    check(again.every((p, i) => nearPnt(p, pts[i], 1e-9)), 'on, off, on: the same picture as the first on');
    check(JSON.stringify(nav.config.inversive.itrans) === it1, 'on, off, on: M of the first on (the second on adds nothing)');
    const plane = makeNav({ group: HYP, itrans: [iSphere([0.2, -0.3, 0, 0.9])], cam: [0.1, 0.05, 1.8, 10] });
    const w0 = world(plane, C), J0 = jacobian(plane, C);
    plane.switchSphereView(true);
    plane.switchSphereView(false);
    check(nearPnt(world(plane, C), w0, 1e-9) && sameJacobian(J0, jacobian(plane, C), 1e-9),
          'off, on, off: the same picture at the centre (the pan and zoom now in M)');
}

// 4. the undo step: before and after set back exactly
{
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    nav.switchSphereView(true);
    const [before, after] = nav.switched[0];
    const pts = (n) => [[300, 200], [420, 260], C].map(s => world(n, s));
    const on = pts(nav);
    nav.applySwitchState(before);
    check(!nav.getSphereView() && camera(nav).every((x, i) => near(x, [0.37, -0.21, 2.5, 20*Math.PI/180][i], 1e-12)),
          `undo: the plane and its camera back: ${camera(nav)}`);
    check(JSON.stringify(nav.config.inversive.itrans) === JSON.stringify(before.itrans), 'undo: M back');
    nav.applySwitchState(after);
    check(nav.getSphereView() && pts(nav).every((p, i) => nearPnt(p, on[i], 1e-12)), 'redo: the globe as after the switch');
    check(nav.switched.length === 1, 'undo and redo make no steps of their own');
    check(nav.switchSphereView(true) === false && nav.switched.length === 1, 'switching to the display there is does nothing');
}

// 5. far out: the centre folded home by the group first, M without huge numbers
{
    const nav = makeNav({ cam: [5000.3, -3000.2, 3, 0] });
    const w0 = world(nav, C);
    nav.switchSphereView(true);
    const T = nav.config.inversive.itrans;
    const biggest = Math.max(...T.map(s => Math.max(...s.v.map(Math.abs))));
    check(biggest < 100, `far out: M's mirrors stay small (largest number ${biggest.toFixed(3)})`);
    const w1 = world(nav, C);
    check(Math.hypot(w1[0], w1[1]) < 10, `far out: the centre's tiling point is near home: ${fmt(w1)}`);
    const home = (p) => { const f = CrownCalculator.foldHome(WP, iPoint([p[0], p[1]])); return [f.pnt.v[0], f.pnt.v[1]]; };
    check(nearPnt(home(w0), home(w1), 1e-6), `far out: the same point of the tiling: ${fmt(home(w0))} ${fmt(home(w1))}`);
    // near home no fold: the tiling point itself
    const nearHome = makeNav({ cam: [3.3, 1.2, 3, 0] });
    const n0 = world(nearHome, C);
    nearHome.switchSphereView(true);
    check(nearPnt(world(nearHome, C), n0, 1e-9), 'near home: no fold, the same tiling point');
}

// 6. setSphereView (scripts, documents) leaves the camera and M as they are
{
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    const cam = camera(nav), it = JSON.stringify(nav.config.inversive.itrans);
    nav.setSphereView(true);
    check(camera(nav).every((x, i) => near(x, cam[i], 0)) && JSON.stringify(nav.config.inversive.itrans) === it,
          'setSphereView: the camera and M as they were');
    check(nav.switched.length === 0, 'setSphereView: no undo step');
}

// 7. the screen mode without the Moebius transform: the switch turns it on
{
    const nav = makeNav({ cam: [0.2, 0.1, 1.5, 0] });
    check(!nav.config.inversive.enabled, 'the screen mode, the Moebius transform off');
    const w0 = world(nav, C);
    nav.switchSphereView(true);
    check(nav.config.inversive.enabled && nearPnt(world(nav, C), w0, 1e-9), 'on: the Moebius transform on, the centre kept');
    check(nav.getMode() === 'screen', 'the mode stays');
}

// 8. the document view (home) and the place back returns go along with the switch: the
//    frame's centre point and its scale there kept, its turn and aspect too; on the
//    globe's back or larger than the globe, the whole globe; in the same undo step
const docView = (nav) => nav.getDocumentView().view.euclidean;
const inFrame = (nav, f) => nav.withView(nav.getDocumentView(), 'contain', f);
const setFrame = (nav, [cx, cy, zoom, angle], aspect) =>
    nav.setDocumentView({ view: { euclidean: { centerX: cx, centerY: cy, zoom, angle } }, aspect });
{
    // home where the canvas is: the whole globe, as the camera
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    setFrame(nav, [0.37, -0.21, 2.5, 20], H/W);
    nav.switchSphereView(true);
    const e = docView(nav);
    check(near(e.centerX, 0, 1e-12) && near(e.centerY, 0, 1e-12) && near(e.zoom, FIT, 1e-12) && e.angle === 20,
          `home at the canvas: on, the whole globe, its turn kept: ${JSON.stringify(e)}`);
}
for (const [name, group, itrans, frame, aspect] of [
        ['wallpaper', WP, [], [0.45, -0.1, 6, 30], 0.75],
        ['wallpaper, M an inversion', WP, [iSphere([1.5, 0.5, 0, 1])], [0.2, -0.35, 4, -10], 1],
        ['hyperbolic', HYP, [iSphere([0.2, -0.3, 0, 0.9])], [0.5, -0.3, 9, 0], 1.4]]) {
    const nav = makeNav({ group, itrans, cam: [0.37, -0.21, 2.5, 20] });
    setFrame(nav, frame, aspect);
    const w0 = inFrame(nav, () => world(nav, C)), J0 = inFrame(nav, () => jacobian(nav, C, 0.25));
    nav.switchSphereView(true);
    const e1 = docView(nav);
    const w1 = inFrame(nav, () => world(nav, C)), J1 = inFrame(nav, () => jacobian(nav, C, 0.25));
    check(Math.hypot(e1.centerX, e1.centerY) < 1 && e1.zoom > 0.9*Math.min(1, aspect), `${name}: on, a frame on the globe: ${JSON.stringify(e1)}`);
    check(nearPnt(w1, w0, 1e-9), `${name}: on keeps the frame's centre point ${fmt(w0)}: ${fmt(w1)}`);
    check(near(det(J1)/det(J0), 1, 1e-4), `${name}: on keeps the frame's area scale (${(det(J1)/det(J0)).toFixed(7)})`);
    check(e1.angle === frame[3] && nav.getDocumentView().aspect === aspect, `${name}: on keeps the frame's turn and aspect`);
    nav.switchSphereView(false);
    const w2 = inFrame(nav, () => world(nav, C)), J2 = inFrame(nav, () => jacobian(nav, C, 0.25));
    check(nearPnt(w2, w0, 1e-9) && sameJacobian(J0, J2, 1e-6), `${name}: on, off: the frame shows what it showed`);
}
{
    // on the globe's back, larger than the globe: the whole globe
    const back = makeNav({ cam: [0.37, -0.21, 2.5, 20] });
    setFrame(back, [3, 2, 5, 15], 0.8);
    back.switchSphereView(true);
    const e = docView(back);
    check(e.centerX === 0 && e.centerY === 0 && near(e.zoom, 0.9*0.8, 1e-12) && e.angle === 15,
          `a frame on the globe's back: the whole globe: ${JSON.stringify(e)}`);
    const big = makeNav({ cam: [0.37, -0.21, 2.5, 20] });
    setFrame(big, [0.37, -0.21, 0.2, 0], 1);
    big.switchSphereView(true);
    const b = docView(big);
    check(b.centerX === 0 && b.centerY === 0 && near(b.zoom, 0.9, 1e-12), `a frame larger than the globe: the whole globe: ${JSON.stringify(b)}`);
    // off: a frame off the globe's disk goes to its centre, the scale at it
    back.switchSphereView(false);
    setFrame(back, [0, 0, FIT, 0], H/W);
    back.switchSphereView(true);
    setFrame(back, [1.2, 0.3, 2, 0], H/W);
    back.switchSphereView(false);
    const o = docView(back);
    check(o.centerX === 0 && o.centerY === 0 && near(o.zoom, 4, 1e-12), `off, a frame off the globe: its centre: ${JSON.stringify(o)}`);
}
{
    // the undo step sets the document view back and forth
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    setFrame(nav, [0.45, -0.1, 6, 30], 0.75);
    const dv0 = JSON.stringify(nav.getDocumentView());
    nav.switchSphereView(true);
    const dv1 = JSON.stringify(nav.getDocumentView());
    const [before, after] = nav.switched[0];
    check(dv1 !== dv0, 'on moves the document view');
    nav.applySwitchState(before);
    check(JSON.stringify(nav.getDocumentView()) === dv0, 'undo: the document view back');
    nav.applySwitchState(after);
    check(JSON.stringify(nav.getDocumentView()) === dv1, 'redo: the document view moved again');
}
{
    // back: the detail left by home, on the globe after the switch and back on the plane after off
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    setFrame(nav, [0, 0, 0.5, 0], 1);
    const wd = world(nav, C), Jd = jacobian(nav, C);
    nav.goHome();
    const wh = world(nav, C), Jh = jacobian(nav, C);
    const prev = JSON.stringify(nav.mPrevView);
    check(nav.hasPreviousView(), 'home keeps the detail for back');
    nav.switchSphereView(true);
    check(nav.hasPreviousView(), 'on: back kept');
    const [before] = nav.switched[0];
    nav.goToPreviousView();
    check(nav.getSphereView() && nearPnt(world(nav, C), wd, 1e-9) && near(det(jacobian(nav, C))/det(Jd), 1, 1e-4),
          'on, back: the detail on the globe');
    nav.switchSphereView(false);
    nav.goToPreviousView();
    check(!nav.getSphereView() && nearPnt(world(nav, C), wh, 1e-9) && sameJacobian(Jh, jacobian(nav, C), 1e-6),
          'off, back: home on the plane as it was');
    nav.applySwitchState(before);
    check(JSON.stringify(nav.mPrevView) === prev, 'undo: the place back returns set back');
    // a place with another M is dropped on (S maps the view plane of the M switched)
    const other = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    other.mPrevView = { euclidean: { centerX: 0, centerY: 0, zoom: 1, angle: 0 }, inversive: { itrans: [], anchored: null } };
    other.switchSphereView(true);
    check(!other.hasPreviousView(), 'on: a place with another M dropped');
}

console.log(`sphere_switch: ${checks} checks, ${failed} failed`);
if (failed) process.exitCode = 1;
