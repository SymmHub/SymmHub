/*
  The document view's frame on the canvas (lib/symhublib/DocumentFrame.js), its corners
  dragged through the navigator's pointer events in the Orientation tool: the frame
  resizes about its centre (docs/navigation_modes_plan.md, outside the repository,
  section 17).

  1. a corner dragged: the centre and the angle stay, the corner goes to the pointer,
     the opposite corner to its mirror through the centre, every corner the same
  2. Shift: the frame's shape kept, the centre too
  3. dragged past the centre: the sides stop at their least, the centre stays
  4. a gesture is one undo step; the cursor is the corner's resize cursor

  Run:
    node tests/symhublib/document_frame.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');
const { frameCorners, frameSize, FRAME_CORNERS } = await import('../../lib/symhublib/modules.js');
const { Group_WP } = await import('../../lib/grouplib/grouplib.js');

let failed = 0, checks = 0;
function check(ok, what) {
    checks++;
    if (!ok) {
        failed++;
        console.log('FAILED: ' + what);
    }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;
const nearP = (p, q, eps = 1e-9) => !!p && !!q && near(p[0], q[0], eps) && near(p[1], q[1], eps);

const WP = new Group_WP({ type: '632' }).getGroup();
const W = 800, H = 500;
const FRAME = { centerX: 0.3, centerY: -0.2, zoom: 2.5, angle: 20 }, ASPECT = 0.6;

function makeNav() {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, groupMaker: { getGroup: () => WP } });
    nav.setParamsMap({
        mode: 'screen', modesVersion: 2,
        options: { animation: false },
        euclidean: { centerX: 0, centerY: 0, zoom: 1, angle: 0, aspect: H / W },
        inversive: { enabled: true, itrans: [], anchored: null, pole: 'infinity', poleX: 0, poleY: 0 },
        spherical: { enabled: false },
    }, true);
    nav.documentLoaded();
    const dv = nav.getDocumentView();
    nav.setDocumentView({ view: { ...dv.view, euclidean: { ...dv.view.euclidean, ...FRAME } }, aspect: ASPECT });
    nav.setFrameShown(true, false);
    nav.undoSteps = 0;
    nav.onDocumentViewSet = () => { nav.undoSteps++; };
    return nav;
}

function pointer(type, at, opts = {}) {
    return { type, canvasX: at[0], canvasY: at[1], button: 0, buttons: type === 'pointerup' ? 0 : 1,
             pointerType: 'mouse', altKey: false, ctrlKey: false, shiftKey: !!opts.shift, metaKey: false,
             navigatorTool: true, preventDefault(){} };
}
function drag(nav, s0, s1, opts = {}) {
    const down = pointer('pointerdown', s0, opts);
    nav.onPointerDown(down);
    let last = null;
    const n = 6;
    for (let i = 1; i <= n; i++) {
        last = pointer('pointermove', [s0[0] + (s1[0] - s0[0])*i/n, s0[1] + (s1[1] - s0[1])*i/n], opts);
        nav.onPointerMove(last);
    }
    nav.onPointerUp(pointer('pointerup', s1, opts));
    return { down, last };
}
const frameOf = (nav) => { const dv = nav.getDocumentView(); return { e: dv.view.euclidean, aspect: dv.aspect }; };

// 1. every corner dragged out and in: the centre stays, the corner at the pointer
for (let i = 0; i < 4; i++) {
    for (const [du, dv] of [[30, 18], [-12, -7]]) {
        const nav = makeNav();
        const T = nav.canvasTransform;
        const f0 = frameOf(nav);
        const [w0, h0] = frameSize(f0.e, f0.aspect);
        const s0 = T.world2screen(frameCorners(f0.e, f0.aspect)[i]);
        // outward along the corner's diagonal on screen, (du, dv) pixels
        const c0 = T.world2screen([FRAME.centerX, FRAME.centerY]);
        const dx = Math.sign(s0[0] - c0[0]), dy = Math.sign(s0[1] - c0[1]);
        const s1 = [s0[0] + dx*du, s0[1] + dy*dv];
        const { down, last } = drag(nav, s0, s1);
        const f = frameOf(nav);
        const where = `corner ${FRAME_CORNERS[i]}, by (${du}, ${dv})`;
        check(down.isConsumed === true, `${where}: the press is the frame's`);
        check(f.e.centerX === FRAME.centerX && f.e.centerY === FRAME.centerY && f.e.angle === FRAME.angle,
              `${where}: the centre and the angle stay`);
        const corners = frameCorners(f.e, f.aspect);
        const p = T.screen2world(s1);
        check(nearP(corners[i], p, 1e-12), `${where}: the corner at the pointer`);
        check(nearP(corners[(i + 2) % 4], [2*FRAME.centerX - p[0], 2*FRAME.centerY - p[1]], 1e-12),
              `${where}: the opposite corner mirrored through the centre`);
        const [w, h] = frameSize(f.e, f.aspect);
        check(du > 0 ? (w > w0 && h > h0) : (w < w0 && h < h0), `${where}: both sides grow or shrink`);
        check(nav.undoSteps === 1, `${where}: one undo step`);
        check(/resize$/.test(last.frameCursor), `${where}: the resize cursor while dragging`);
    }
}

// 2. Shift: the shape and the centre kept
{
    const nav = makeNav();
    const T = nav.canvasTransform;
    const f0 = frameOf(nav);
    const s0 = T.world2screen(frameCorners(f0.e, f0.aspect)[2]);
    drag(nav, s0, [s0[0] + 40, s0[1] - 5], { shift: true });
    const f = frameOf(nav);
    check(near(f.aspect, ASPECT, 1e-12), 'Shift: the shape kept');
    check(f.e.centerX === FRAME.centerX && f.e.centerY === FRAME.centerY, 'Shift: the centre kept');
    check(frameSize(f.e, f.aspect)[0] > frameSize(f0.e, f0.aspect)[0], 'Shift: the frame larger');
}

// 3. past the centre: the least sides, the centre kept
{
    const nav = makeNav();
    const T = nav.canvasTransform;
    const f0 = frameOf(nav);
    const s0 = T.world2screen(frameCorners(f0.e, f0.aspect)[1]);
    const c0 = T.world2screen([FRAME.centerX, FRAME.centerY]);
    drag(nav, s0, [2*c0[0] - s0[0], 2*c0[1] - s0[1]]);
    const f = frameOf(nav);
    const [w, h] = frameSize(f.e, f.aspect);
    const minSide = 8*T.getPixelSize();
    check(near(w, minSide, 1e-9) && near(h, minSide, 1e-9), `past the centre: stopped at the least sides (${w}, ${h}, ${minSide})`);
    check(f.e.centerX === FRAME.centerX && f.e.centerY === FRAME.centerY, 'past the centre: the centre kept');
}

if (failed) {
    console.log(`document_frame: ${checks} checks, ${failed} failed`);
    process.exit(1);
}
console.log(`document_frame: ${checks} checks, 0 failed`);
