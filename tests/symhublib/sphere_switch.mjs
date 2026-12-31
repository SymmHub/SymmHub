/*
  The user's switch of the sphere view works strictly in world coordinates
  (InversiveNavigator.switchSphereView):
  - inversive.itrans, the document view, and the back place are never modified.
  - With identity itrans, world (±1, 0) map to (±1, 0, 0) on the unit sphere and
    back to (±1, 0) in 2D.
  - On: the 2D camera is remembered and the unit globe is fitted to the canvas
    (centre 0, zoom = 0.9 * min(1, H / W)), keeping the camera angle.
  - Off: the remembered 2D camera is restored (or left unchanged when the view
    started in sphere view).
  - One undo step per switch; setSphereView leaves the camera untouched.

  Run:
    node tests/symhublib/sphere_switch.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { iSphere } = await import('../../lib/symhublib/modules.js');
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
const SPH225 = new Group_Spherical({ type: '22n', n: 5, subtype: 0, centered: false }).getGroup();

const W = 800, H = 500;
const C = [W / 2, H / 2];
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
const camera = (nav) => { const ct = nav.canvasTransform; return [...ct.getCenter(), ct.getZoom()[0], ct.getAngle()]; };
const FIT = 0.9 * Math.min(1, H / W);

// 1. on/off leaves itrans untouched and restores the 2D camera exactly
for (const [name, group, itrans] of [
    ['wallpaper', WP, []],
    ['wallpaper, M an inversion', WP, [iSphere([1.5, 0.5, 0, 1])]],
    ['hyperbolic', HYP, [iSphere([0.2, -0.3, 0, 0.9])]],
    ['spherical 225', SPH225, []],
]) {
    const nav = makeNav({ group, itrans, cam: [0.37, -0.21, 2.5, 20] });
    const cam0 = camera(nav);
    const it0 = JSON.stringify(nav.config.inversive.itrans);
    check(nav.switchSphereView(true) === true, `${name}: switched on`);
    check(nav.getSphereView(), `${name}: sphere view is on`);
    check(JSON.stringify(nav.config.inversive.itrans) === it0, `${name}: on leaves itrans untouched`);
    const camOn = camera(nav);
    check(nearPnt(camOn, [0, 0], 0) && near(camOn[2], FIT, 1e-12) && near(camOn[3], cam0[3], 1e-12),
          `${name}: camera fits the whole unit globe with angle kept: ${camOn}`);
    check(nav.switched.length === 1, `${name}: one undo step`);

    check(nav.switchSphereView(false) === true, `${name}: switched off`);
    check(!nav.getSphereView(), `${name}: sphere view is off`);
    check(JSON.stringify(nav.config.inversive.itrans) === it0, `${name}: off leaves itrans untouched`);
    check(camera(nav).every((x, i) => near(x, cam0[i], 1e-12)),
          `${name}: off restores the exact 2D camera: ${camera(nav)} vs ${cam0}`);
}

// 2. world-coordinate mapping: (±1, 0) <-> (±1, 0, 0) on the unit sphere, and repeated ON/OFF stays exact
{
    const nav = makeNav({ mode: 'spherical', group: SPH225, cam: [0, 0, 1, 0] });
    nav.switchSphereView(true);
    check(nearPnt(nav.tilingToView([-1, 0]), [-1, 0], 1e-12), 'on: (-1, 0) stays at (-1, 0) in view plane');
    check(nearPnt(nav.tilingToView([1, 0]), [1, 0], 1e-12), 'on: (1, 0) stays at (1, 0) in view plane');
    const sRight = nav.worldToScreen([1, 0]);
    const sLeft = nav.worldToScreen([-1, 0]);
    check(nearPnt(nav.canvasTransform.screen2world(sRight), [1, 0], 1e-12), 'on: (1, 0) sits at disk rim (+1, 0) -> (1, 0, 0)');
    check(nearPnt(nav.canvasTransform.screen2world(sLeft), [-1, 0], 1e-12), 'on: (-1, 0) sits at disk rim (-1, 0) -> (-1, 0, 0)');
    const wCenter = world(nav, C);
    check(nearPnt(wCenter, [0, 0], 1e-12), `on: canvas centre shows (0, 0) -> (0, 0, 1): ${fmt(wCenter)}`);

    nav.switchSphereView(false);
    check(nav.config.inversive.itrans.length === 0, 'off: itrans remains empty');
    check(nearPnt(nav.tilingToView([-1, 0]), [-1, 0], 1e-12) && nearPnt(nav.tilingToView([1, 0]), [1, 0], 1e-12),
          'off: poles remain at exact (±1, 0)');
    check(near(camera(nav)[2], 1, 1e-12), 'off: zoom restored to 1');

    // second toggle round-trip also leaves poles at exact (±1, 0)
    nav.switchSphereView(true);
    nav.switchSphereView(false);
    check(nav.config.inversive.itrans.length === 0 && nearPnt(nav.tilingToView([1, 0]), [1, 0], 1e-12),
          'repeated ON/OFF leaves world coordinates unchanged');
}

// 3. starting in sphere view: switching off leaves camera and itrans as-is
{
    const nav = makeNav({ sphere: true, itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.3, 0.2, 1.7, -35] });
    const cam0 = camera(nav);
    const it0 = JSON.stringify(nav.config.inversive.itrans);
    nav.switchSphereView(false);
    check(!nav.getSphereView(), 'started on sphere: switched off');
    check(JSON.stringify(nav.config.inversive.itrans) === it0, 'started on sphere: itrans unchanged');
    check(camera(nav).every((x, i) => near(x, cam0[i], 1e-12)), 'started on sphere: camera unchanged when no saved 2D camera');
}

// 4. undo and redo restore sphere flag, inversive.enabled, camera, and savedPlaneCam
{
    const nav = makeNav({ mode: 'screen', itrans: [], cam: [0.37, -0.21, 2.5, 20] });
    const cam0 = camera(nav);
    check(!nav.config.inversive.enabled, 'screen mode starts with inversive disabled');
    nav.switchSphereView(true);
    const [before, after] = nav.switched[0];
    nav.applySwitchState(before);
    check(!nav.getSphereView() && !nav.config.inversive.enabled && camera(nav).every((x, i) => near(x, cam0[i], 1e-12)),
          `undo: restores plane view, inversive.enabled, and camera: ${camera(nav)}`);
    nav.applySwitchState(after);
    check(nav.getSphereView() && nav.config.inversive.enabled && near(camera(nav)[2], FIT, 1e-12),
          'redo: restores sphere view, inversive.enabled, and fitted camera');
    nav.switchSphereView(false);
    check(camera(nav).every((x, i) => near(x, cam0[i], 1e-12)),
          'after redo, switching off still restores saved 2D camera');
    check(nav.switchSphereView(false) === false, 'switching to current state is a no-op');
}

// 5. document view (home) and back place are never modified by switching sphere view
{
    const nav = makeNav({ mode: 'spherical', group: SPH225, cam: [0.1, -0.2, 1.4, 15] });
    nav.setDocumentView({ view: { euclidean: { centerX: 0.45, centerY: -0.1, zoom: 6, angle: 30 } }, aspect: 0.75 });
    const dv0 = JSON.stringify(nav.getDocumentView());
    nav.mPrevView = { euclidean: { centerX: -0.2, centerY: 0.3, zoom: 2, angle: 5 }, inversive: { itrans: [], anchored: null } };
    const prev0 = JSON.stringify(nav.mPrevView);
    nav.switchSphereView(true);
    check(JSON.stringify(nav.getDocumentView()) === dv0, 'on: document view untouched');
    check(JSON.stringify(nav.mPrevView) === prev0, 'on: back place untouched');
    nav.switchSphereView(false);
    check(JSON.stringify(nav.getDocumentView()) === dv0, 'off: document view untouched');
    check(JSON.stringify(nav.mPrevView) === prev0, 'off: back place untouched');
}

// 6. documentLoaded clears any previously saved 2D camera
{
    const nav = makeNav({ mode: 'spherical', group: SPH225, cam: [0.2, 0.3, 2.2, 10] });
    nav.switchSphereView(true);
    nav.setParamsMap({
        mode: 'spherical', modesVersion: 2,
        euclidean: { centerX: 0, centerY: 0, zoom: 0.8, angle: 0, aspect: H / W },
        inversive: { enabled: true, itrans: [], pole: 'infinity', poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: true },
    }, true);
    nav.documentLoaded([W, H]);
    nav.switchSphereView(false);
    check(nearPnt(camera(nav), [0, 0], 1e-12) && near(camera(nav)[2], 0.8, 1e-12),
          `documentLoaded clears savedPlaneCam so off keeps the new doc's camera: ${camera(nav)}`);
}

// 7. setSphereView (scripts, documents) leaves the camera and M untouched
{
    const nav = makeNav({ itrans: [iSphere([1.5, 0.5, 0, 1])], cam: [0.37, -0.21, 2.5, 20] });
    const cam = camera(nav), it = JSON.stringify(nav.config.inversive.itrans);
    nav.setSphereView(true);
    check(camera(nav).every((x, i) => near(x, cam[i], 0)) && JSON.stringify(nav.config.inversive.itrans) === it,
          'setSphereView: camera and M untouched');
    check(nav.switched.length === 0, 'setSphereView: no undo step');
}

console.log(`sphere_switch: ${checks} checks, ${failed} failed`);
if (failed) process.exitCode = 1;
