/*
  The navigation modes free of the display (docs/navigation_modes_plan.md, outside
  the repository, phase 1 and section 8): the screen mode moves the camera alone,
  the euclidean, hyperbolic, spherical and inversive modes move the Moebius
  transform, the same in the plane and on the sphere; the mode's gestures are the
  plain ones in the Orientation tool and the Alt ones in the others (D1 b); old
  files' 'euclidean' is the screen mode (D10); the euclidean mode keeps the
  tiling's infinity.

    node tests/symhublib/navigation_modes.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator, NAVIGATION_MODES } = await import('../../lib/symhublib/InversiveNavigator.js');
const { frameImageOfInfinity, iSphere, iPlane, iTransformU4 } = await import('../../lib/symhublib/modules.js');
const { Group_WP, Group_KLM, Group_Spherical } = await import('../../lib/grouplib/grouplib.js');
const { transformGroup } = await import('../../lib/symhublib/modules.js');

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
function makeNav({ mode = 'screen', group = WP, sphere = false, itrans = [], modesVersion = 2, more = {} } = {}) {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, groupMaker: { getGroup: () => group } });
    nav.setParamsMap({
        mode, modesVersion,
        options: { animation: false },
        euclidean: { centerX: 0, centerY: 0, zoom: sphere ? 0.8 : 1, angle: 0, aspect: H / W },
        inversive: { enabled: mode !== 'screen' || itrans.length > 0 || sphere, itrans, poleSet: false, poleX: 0, poleY: 0, anchored: null },
        spherical: { enabled: sphere },
        ...more,
    }, true);
    nav.documentLoaded();
    return nav;
}

function wheel(dx, dy, at, opts = {}) {
    return { type: 'wheel', deltaX: dx, deltaY: dy, deltaMode: 0, canvasX: at[0], canvasY: at[1],
             ctrlKey: !!opts.ctrl, shiftKey: !!opts.shift, altKey: !!opts.alt, metaKey: false,
             navigatorTool: opts.nt !== false, preventDefault(){} };
}
function pointer(type, at, opts = {}) {
    return { type, canvasX: at[0], canvasY: at[1], button: 0, buttons: type === 'pointerup' ? 0 : 1,
             pointerType: 'mouse', altKey: !!opts.alt, ctrlKey: false, shiftKey: false, metaKey: false,
             navigatorTool: opts.nt !== false, preventDefault(){} };
}
function drag(nav, s0, s1, opts = {}) {
    nav.onPointerDown(pointer('pointerdown', s0, opts));
    const n = 8;
    for (let i = 1; i <= n; i++)
        nav.onPointerMove(pointer('pointermove', [s0[0] + (s1[0] - s0[0])*i/n, s0[1] + (s1[1] - s0[1])*i/n], opts));
    nav.onPointerUp(pointer('pointerup', s1, opts));
}
const world = (nav, s) => { const r = nav.screenToWorld(s); return r ? r.pnt : null; };
const camera = (nav) => [...nav.canvasTransform.getCenter(), nav.canvasTransform.getZoom()[0]];
const sameCamera = (a, b) => a.every((x, i) => near(x, b[i], 1e-12));
const itransLength = (nav) => nav.config.inversive.itrans.length;

// 1. the modes, the default, the files
{
    check(JSON.stringify(NAVIGATION_MODES) === JSON.stringify(['screen', 'euclidean', 'hyperbolic', 'spherical', 'inversive']),
          `the modes: ${NAVIGATION_MODES}`);
    check(new InversiveNavigator({}).config.mode === 'screen', 'a new navigator is in the screen mode');
    const old = makeNav({ mode: 'euclidean', modesVersion: null });
    check(old.getMode() === 'screen', `an old file's 'euclidean' (the canvas alone) is the screen mode: ${old.getMode()}`);
    const now = makeNav({ mode: 'euclidean' });
    check(now.getMode() === 'euclidean', 'a file written with the screen mode keeps its euclidean');
    const saved = now.getParamsMap();
    check(saved.mode === 'euclidean' && saved.modesVersion === 2, `written: mode ${saved.mode}, modesVersion ${saved.modesVersion}`);
    const again = makeNav({ mode: saved.mode, modesVersion: saved.modesVersion });
    check(again.getMode() === 'euclidean', 'and read back as euclidean');
}

// 2. the mode from the group, for a document saved without one (D10, D8)
{
    const fromGroup = (group, sphere) => {
        const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
        const nav = new InversiveNavigator({});
        nav.init({ canvas, groupMaker: { getGroup: () => group } });
        nav.setParamsMap({ euclidean: { centerX: 0, centerY: 0, zoom: 1, angle: 0 },
                           inversive: { enabled: sphere, itrans: [], poleSet: false, poleX: 0, poleY: 0 },
                           spherical: { enabled: sphere } }, true);
        nav.modeFromGroup();
        return nav.getMode();
    };
    check(fromGroup(WP, false) === 'screen', 'a wallpaper saved without a mode: screen');
    check(fromGroup(WP, true) === 'spherical', 'a wallpaper on the sphere saved without a mode: spherical, as it navigated');
    check(fromGroup(HYP, false) === 'hyperbolic', 'a hyperbolic group saved without a mode: hyperbolic');
    check(fromGroup(HYP, true) === 'spherical', 'a hyperbolic group on the sphere saved without a mode: spherical, as it navigated');
}

// 3. the geometry is the mode's, in either display
for (const mode of NAVIGATION_MODES) {
    const plane = makeNav({ mode }).getGeometry();
    const sphere = makeNav({ mode, sphere: true }).getGeometry();
    check(plane === sphere, `${mode}: the same geometry in the plane (${plane}) and on the sphere (${sphere})`);
    check(plane === (mode === 'screen' ? null : mode), `${mode}: the geometry ${plane}`);
}

// 4. the routing (D1 b): the same in either display
{
    const at = [400, 250];
    const table = (nav) => {
        const out = {};
        for (const nt of [true, false]) for (const alt of [false, true])
            for (const [name, o] of [['wheel', {}], ['ctrl', { ctrl: true }], ['ctrlShift', { ctrl: true, shift: true }]]) {
                const e = wheel(0, 10, at, { nt, alt, ...o });
                out[`${name}${nt ? '' : '-tool'}${alt ? '-alt' : ''}`] = nav.getWheelAction(e) + '/' + nav.movesGeometry(e);
            }
        return out;
    };
    const expect = {
        screen:     { wheel: 'scroll', ctrl: 'zoom', ctrlShift: 'turnCanvas' },
        euclidean:  { wheel: 'move', ctrl: 'zoomGeometry', ctrlShift: 'rotate' },
        hyperbolic: { wheel: 'move', ctrl: 'zoom', ctrlShift: 'rotate' },
        inversive:  { wheel: 'move', ctrl: 'zoomGeometry', ctrlShift: 'rotate' },
    };
    for (const mode of ['screen', 'euclidean', 'hyperbolic', 'spherical', 'inversive']) {
        const tp = table(makeNav({ mode, group: mode === 'hyperbolic' ? HYP : WP }));
        const ts = table(makeNav({ mode, group: mode === 'hyperbolic' ? HYP : WP, sphere: true }));
        check(JSON.stringify(tp) === JSON.stringify(ts), `${mode}: the gestures do the same in the plane and on the sphere\n  ${JSON.stringify(tp)}\n  ${JSON.stringify(ts)}`);
        const e = expect[mode === 'spherical' ? 'hyperbolic' : mode];
        // the Orientation tool: plain = the mode's; the other tools: Alt = the mode's
        check(tp.wheel.startsWith(e.wheel + '/') && tp['wheel-tool-alt'].startsWith(e.wheel + '/'),
              `${mode}: wheel ${tp.wheel}, an editing tool's Alt+wheel ${tp['wheel-tool-alt']}`);
        check(tp['wheel-tool'].startsWith('scroll/') && tp['wheel-alt'].startsWith('scroll/'),
              `${mode}: an editing tool's wheel and the Orientation tool's Alt+wheel scroll the canvas`);
        check(tp.ctrl.startsWith(e.ctrl + '/') && tp['ctrl-tool-alt'].startsWith(mode === 'hyperbolic' || mode === 'spherical' ? 'focus/' : e.ctrl + '/'),
              `${mode}: Ctrl+wheel ${tp.ctrl}, an editing tool's Ctrl+Alt+wheel ${tp['ctrl-tool-alt']}`);
        check(tp['ctrl-tool'].startsWith('zoom/'), `${mode}: an editing tool's Ctrl+wheel zooms the canvas: ${tp['ctrl-tool']}`);
        check(tp.ctrlShift.startsWith(e.ctrlShift + '/') && tp['ctrlShift-tool'].startsWith('turnCanvas/'),
              `${mode}: Ctrl+Shift+wheel ${tp.ctrlShift}, an editing tool's ${tp['ctrlShift-tool']}`);
    }
    // Space+drag and the middle drag come unmarked (not the Orientation tool's): the canvas
    const nav = makeNav({ mode: 'hyperbolic', group: HYP, sphere: true });
    check(!nav.movesGeometry({ navigatorTool: false, altKey: false }), 'on the sphere Space+drag moves the canvas, not the geometry');
}

// 5. the screen mode moves the camera alone, in either display
for (const sphere of [false, true]) {
    const nav = makeNav({ mode: 'screen', sphere });
    const it0 = JSON.stringify(nav.config.inversive.itrans), c0 = camera(nav);
    drag(nav, [300, 200], [360, 240]);
    nav.onWheel(wheel(0, 50, [420, 260]));
    nav.onWheel(wheel(0, -80, [420, 260], { ctrl: true }));
    check(JSON.stringify(nav.config.inversive.itrans) === it0, `screen mode (${sphere ? 'sphere' : 'plane'}): the Moebius transform stays`);
    check(!sameCamera(camera(nav), c0), `screen mode (${sphere ? 'sphere' : 'plane'}): the camera moved`);
}

// 6. the euclidean mode moves the tiling, the camera stays; its infinity stays (a wallpaper)
for (const sphere of [false, true]) {
    const tag = sphere ? 'sphere' : 'plane';
    const nav = makeNav({ mode: 'euclidean', sphere });
    const c0 = camera(nav);
    // a drag: the tiling point under the press is under the release
    const s0 = [380, 240], s1 = [430, 270];
    const w0 = world(nav, s0);
    drag(nav, s0, s1);
    check(nearPnt(world(nav, s1), w0, 1e-9), `euclidean (${tag}): the point follows the drag ${fmt(world(nav, s1))} vs ${fmt(w0)}`);
    check(sameCamera(camera(nav), c0) && itransLength(nav) > 0, `euclidean (${tag}): the camera stays, the Moebius transform moved`);
    check(nav.euclideanPole() === null, `euclidean (${tag}): the tiling's infinity stays at infinity after a drag: ${fmt(nav.euclideanPole())}`);
    // Ctrl+wheel: the zoom of the tiling at the pointer
    const p = [450, 220], q = [470, 220];
    const wp = world(nav, p), dq0 = Math.hypot(world(nav, q)[0] - wp[0], world(nav, q)[1] - wp[1]);
    nav.onWheel(wheel(0, -100, p, { ctrl: true }));
    const dq1 = Math.hypot(world(nav, q)[0] - wp[0], world(nav, q)[1] - wp[1]);
    check(nearPnt(world(nav, p), wp, 1e-9), `euclidean (${tag}): Ctrl+wheel keeps the point under the pointer ${fmt(world(nav, p))} vs ${fmt(wp)}`);
    check(dq1 < 0.9*dq0, `euclidean (${tag}): Ctrl+wheel up zooms the tiling in (${dq0.toExponential(3)} -> ${dq1.toExponential(3)})`);
    check(sameCamera(camera(nav), c0) && nav.euclideanPole() === null, `euclidean (${tag}): after the zoom the camera and infinity stay`);
    // Ctrl+Shift+wheel: the turn about the pointer
    nav.onWheel(wheel(0, -60, p, { ctrl: true, shift: true }));
    check(nearPnt(world(nav, p), wp, 1e-9), `euclidean (${tag}): Ctrl+Shift+wheel turns about the pointer`);
    // the wheel: the point at the canvas centre goes the scroll's step
    const c = nav.canvasTransform.world2screen(nav.canvasTransform.getCenter());
    const wc = world(nav, c);
    nav.onWheel(wheel(0, 30, p));
    check(nearPnt(world(nav, [c[0], c[1] - 30]), wc, 1e-9), `euclidean (${tag}): the wheel scrolls the tiling (the centre's point up the step)`);
    // in an editing tool the same gestures move the canvas
    const it = JSON.stringify(nav.config.inversive.itrans);
    nav.onWheel(wheel(0, -100, p, { ctrl: true, nt: false }));
    check(JSON.stringify(nav.config.inversive.itrans) === it && !sameCamera(camera(nav), c0),
          `euclidean (${tag}): an editing tool's Ctrl+wheel zooms the canvas, not the tiling`);
    // phase 5: the euclidean mode's moves are in M, anchored but for a Euclidean group's (the
    // screen mode's are the camera's)
    const kind = nav.groupAbsolute() ? nav.groupAbsolute().kind : null;
    check(nav.anchorable() === (kind !== 'euclidean'), `euclidean (${tag}): anchorable unless the group is Euclidean (${kind})`);
    nav.setMode('screen');
    check(!nav.anchorable(), `euclidean (${tag}): the screen mode is not anchorable`);
    nav.setMode('euclidean');
}

// 7. the euclidean mode with a Moebius transform that moves infinity: that point stays
{
    const inversion = iSphere([1.5, 0.5, 0, 1]);
    const nav = makeNav({ mode: 'euclidean', itrans: [inversion] });
    const o = nav.euclideanPole();
    check(nearPnt(o, [1.5, 0.5], 1e-12), `the tiling's infinity under the inversion: ${fmt(o)}`);
    drag(nav, [380, 240], [420, 260]);
    nav.onWheel(wheel(0, -100, [450, 220], { ctrl: true }));
    nav.onWheel(wheel(0, -60, [450, 220], { ctrl: true, shift: true }));
    check(nearPnt(nav.euclideanPole(), o, 1e-9), `the euclidean moves keep the tiling's infinity at ${fmt(o)}: ${fmt(nav.euclideanPole())}`);
    // a group of another geometry: the view plane's infinity
    const hyp = makeNav({ mode: 'euclidean', group: HYP, itrans: [inversion] });
    check(hyp.euclideanPole() === null, 'a hyperbolic group: the euclidean mode keeps the view plane\'s infinity');
    const s0 = [380, 240], s1 = [420, 260], w0 = world(hyp, s0);
    drag(hyp, s0, s1);
    check(nearPnt(world(hyp, s1), w0, 1e-9), 'and the point follows the drag');
    hyp.onWheel(wheel(0, -100, [450, 220], { ctrl: true }));
    // the moves S after M: S = M' M^-1 (the inversion is its own inverse) keeps the view plane's infinity
    check(frameImageOfInfinity([inversion, ...hyp.config.inversive.itrans]) === null,
          'and its moves are similarities of the view plane: they keep its infinity');
}

// 8. the hyperbolic mode on the sphere moves the hyperbolic plane (it turned the globe before)
{
    const nav = makeNav({ mode: 'hyperbolic', group: HYP, sphere: true });
    const absolute = () => {
        const s = iTransformU4(nav.config.inversive.itrans, iSphere([0, 0, 0, 1]));
        return s.v.slice(0, 4);
    };
    const a0 = absolute();
    nav.onWheel(wheel(0, 40, [420, 260]));
    nav.onWheel(wheel(25, 0, [420, 260]));
    drag(nav, [390, 245], [410, 230]);
    const a1 = absolute();
    check(itransLength(nav) > 0, 'hyperbolic on the sphere: the gestures moved the Moebius transform');
    check(a0.every((x, i) => near(x, a1[i], 1e-9)), `hyperbolic on the sphere: the absolute stays (${a0} -> ${a1})`);
    // the wheel's move takes the centre's point the step: forward and back is the identity
    const w0 = world(nav, [400, 250]);
    nav.onWheel(wheel(0, 40, [500, 300]));
    nav.onWheel(wheel(0, -40, [500, 300]));
    check(nearPnt(world(nav, [400, 250]), w0, 1e-8), 'hyperbolic on the sphere: the wheel forward and back gives back the view');
}

// 9. the pinch: the mode's in the Orientation tool, the screen's in the others
{
    const nav = makeNav({ mode: 'euclidean' });
    const c0 = camera(nav), mid = [430, 260];
    const wm = world(nav, mid);
    nav.onPinchZoom(1.4, mid[0], mid[1], true);
    check(sameCamera(camera(nav), c0) && itransLength(nav) > 0 && nearPnt(world(nav, mid), wm, 1e-9),
          'euclidean: the Orientation tool\'s pinch zooms the tiling about the fingers\' middle');
    const s1 = [450, 280];
    nav.onPinchPan(20, 20, mid[0], mid[1], s1[0], s1[1], true);
    check(nearPnt(world(nav, s1), wm, 1e-9), 'euclidean: the Orientation tool\'s two-finger pan drags the tiling');
    const it = JSON.stringify(nav.config.inversive.itrans);
    nav.onPinchZoom(1.4, mid[0], mid[1], false);
    nav.onPinchPan(10, 0, mid[0], mid[1], mid[0] + 10, mid[1], false);
    check(JSON.stringify(nav.config.inversive.itrans) === it && !sameCamera(camera(nav), c0),
          'euclidean: an editing tool\'s pinch moves the canvas');
}

// 10. the image of infinity
{
    check(frameImageOfInfinity([]) === null, 'no mirrors: infinity');
    check(nearPnt(frameImageOfInfinity([iSphere([1, 2, 0, 1])]), [1, 2]), 'an inversion: its centre');
    check(frameImageOfInfinity([iSphere([1, 2, 0, 1]), iSphere([1, 2, 0, 3])]) === null, 'a dilation: infinity');
    check(frameImageOfInfinity([iPlane([1, 0, 0, 0.5]), iPlane([0, 1, 0, 2])]) === null, 'a turn by lines: infinity');
    check(nearPnt(frameImageOfInfinity([iSphere([0, 0, 0, 1]), iPlane([1, 0, 0, 1])]), [2, 0]), 'an inversion, then a reflection: the centre reflected');
}

// 11. the help line
{
    check(/screen pan and zoom/.test(makeNav({ mode: 'screen' }).gestureHint(true)), 'the screen mode\'s hint');
    check(/Euclidean moves of the tiling/.test(makeNav({ mode: 'euclidean' }).gestureHint(true)), 'the euclidean mode\'s hint');
    check(/Alt\+drag/.test(makeNav({ mode: 'hyperbolic', group: HYP, sphere: true }).gestureHint(false)),
          'an editing tool\'s hint on the sphere: Alt makes the mode\'s moves');
}

// 12. spherical group in sphere view turns the rendered unit globe rigidly (no inversive warp)
{
    const SPH = transformGroup(
        new Group_Spherical({ type: 'n*', n: 6, subtype: 0, centered: true }).getGroup(),
        { translation: [0, 0], rotation: 0, scale: 0.56 },
    );
    const plane = makeNav({ mode: 'spherical', group: SPH, sphere: false });
    check(!!plane.modelFrame('spherical'), 'scaled spherical group in 2D view keeps group modelFrame');

    const nav = makeNav({ mode: 'screen', group: SPH, sphere: false });
    nav.canvasTransform.setCenter([-0.006288854165528083, -0.008588264495129732]);
    nav.canvasTransform.setZoom(1.5158566734927192);
    nav.config.inversive.enabled = false;
    nav.modeFromGroup();
    nav.switchSphereView(true);
    check(nav.getMode() === 'spherical' && nav.getSphereView(), 'scaled spherical sample switches into spherical mode on sphere view');
    check(nav.modelFrame('spherical') === null, 'sphere view returns null modelFrame for spherical moves');

    // Measure globe-space rigidity: map a set of pre-drag view-plane points (including
    // equator points and finite antipodal pairs) to world coordinates, drag twice, then
    // verify every pairwise dot product on the unit sphere S^2 is preserved.
    const toS2 = (v) => {
        if (!v) return [0, 0, -1];
        const rr = v[0] * v[0] + v[1] * v[1];
        const d = 1 + rr;
        return [2 * v[0] / d, 2 * v[1] / d, (1 - rr) / d];
    };
    const sampleV = [
        [0, 0],
        [1, 0], [-1, 0],
        [0, 1], [0, -1],
        [0.3, 0.4], [-1.2, -1.6],
    ];
    const sampleW = sampleV.map(v => nav.viewToTiling(v));
    const sBefore = sampleV.map(toS2);

    drag(nav, [400, 250], [650, 250]);
    drag(nav, [400, 120], [580, 180]);
    const sAfter = sampleW.map(w => toS2(nav.tilingToView(w)));
    let maxDotErr = 0;
    for (let i = 0; i < sBefore.length; i++) {
        for (let j = i + 1; j < sBefore.length; j++) {
            const d0 = sBefore[i][0] * sBefore[j][0] + sBefore[i][1] * sBefore[j][1] + sBefore[i][2] * sBefore[j][2];
            const d1 = sAfter[i][0] * sAfter[j][0] + sAfter[i][1] * sAfter[j][1] + sAfter[i][2] * sAfter[j][2];
            maxDotErr = Math.max(maxDotErr, Math.abs(d1 - d0));
        }
    }
    check(maxDotErr < 1e-8, `sphere view drag is a rigid SO(3) rotation of the unit globe (max dot err ${maxDotErr})`);
}

console.log(`navigation_modes: ${checks} checks, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
