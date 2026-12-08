/*
  The inversive mode's pole O as a point of the tiling's plane (docs/navigation_modes_plan.md,
  outside the repository, section 3.4 and phase 2): its three kinds (the tiling's infinity, a
  placed point, the pointer's antipode), the moves keeping it in both displays, O at the
  tiling's infinity making the euclidean mode's moves, the placed pole moving with the tiling
  under the other modes, its mark (front, back, dragged), and old files whose placed pole was
  a point of the view plane.

  Run:
    node tests/symhublib/navigation_pole.mjs
*/

const storage = { getItem: () => null, setItem(){}, removeItem(){} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener(){}, localStorage: storage };

const { InversiveNavigator, POLE_KINDS } = await import('../../lib/symhublib/InversiveNavigator.js');
const { iSphere, frameImageOfInfinity, frameImage, frameToModel } = await import('../../lib/symhublib/modules.js');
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
const INVERSION = iSphere([1.5, 0.5, 0, 1]);

const W = 800, H = 500;
function makeNav({ mode = 'inversive', group = WP, sphere = false, itrans = [], inv = { pole: 'infinity', poleX: 0, poleY: 0 } } = {}) {
    const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, groupMaker: { getGroup: () => group } });
    nav.setParamsMap({
        mode, modesVersion: 2,
        options: { animation: false },
        euclidean: { centerX: 0, centerY: 0, zoom: sphere ? 0.8 : 1, angle: 0, aspect: H / W },
        inversive: { enabled: true, itrans, anchored: null, ...inv },
        spherical: { enabled: sphere },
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
// the inversive mode's gestures: drag, wheel, Shift+wheel, Ctrl+wheel, Ctrl+Shift+wheel
function gestures(nav) {
    drag(nav, [380, 240], [420, 262]);
    nav.onWheel(wheel(0, -100, [450, 220]));
    nav.onWheel(wheel(0, 80, [350, 280], { shift: true }));
    nav.onWheel(wheel(0, -100, [430, 230], { ctrl: true }));
    nav.onWheel(wheel(0, -60, [370, 270], { ctrl: true, shift: true }));
}
const world = (nav, s) => { const r = nav.screenToWorld(s); return r ? r.pnt : null; };
const itrans = (nav) => nav.config.inversive.itrans;

// 1. the kinds, the default, the API
{
    check(JSON.stringify(POLE_KINDS) === JSON.stringify(['infinity', 'point', 'antipode']), `the kinds: ${POLE_KINDS}`);
    const nav = makeNav();
    check(nav.getPoleKind() === 'infinity' && nav.getPole() === null, 'the default: the tiling\'s infinity, no placed point');
    const saved = nav.getParamsMap().inversive;
    check(saved.pole === 'infinity' && !('poleSet' in saved), `written: pole ${saved.pole}, no poleSet`);
    nav.setPoleKind('antipode');
    check(nav.getPoleKind() === 'antipode' && nav.getPole() === null, 'the antipode kind');
    nav.setPole([0.25, -0.5]);
    check(nav.getPoleKind() === 'point' && nearPnt(nav.getPole(), [0.25, -0.5], 0), 'setPole places it');
    nav.setPole(null);
    check(nav.getPoleKind() === 'infinity', 'setPole(null): the tiling\'s infinity');
    nav.setPoleKind('nonsense');
    check(nav.getPoleKind() === 'infinity', 'an unknown kind changes nothing');
}

// 2. placed at the canvas centre's tiling point, in both displays, M an inversion
for (const sphere of [false, true]) {
    const nav = makeNav({ sphere, itrans: [INVERSION] });
    nav.setPoleKind('point');
    const c = world(nav, [W/2, H/2]);
    check(nav.getPoleKind() === 'point' && nearPnt(nav.getPole(), c, 1e-9),
          `${sphere ? 'sphere' : 'plane'}: the pole placed at the centre's tiling point ${fmt(c)}: ${fmt(nav.getPole())}`);
}

// 3. each kind's moves keep O, in both displays
for (const sphere of [false, true]) {
    const where = sphere ? 'sphere' : 'plane';
    // the tiling's infinity, moved to a finite point by M
    {
        const nav = makeNav({ sphere, itrans: [INVERSION] });
        const o = nav.movePole([0.1, 0.2]);
        check(nearPnt(o, [1.5, 0.5], 1e-12), `${where}: O at the tiling's infinity is M(inf) ${fmt(o)}`);
        gestures(nav);
        check(itrans(nav).length > 1, `${where}: the gestures moved M`);
        check(nearPnt(frameImageOfInfinity(itrans(nav)), [1.5, 0.5], 1e-8),
              `${where}: the moves keep the tiling's infinity at (1.5, 0.5): ${fmt(frameImageOfInfinity(itrans(nav)))}`);
    }
    // a placed point
    {
        const nav = makeNav({ sphere, itrans: [INVERSION] });
        const w0 = world(nav, [470, 205]);
        nav.setPole(w0);
        const v0 = nav.tilingToView(w0);
        gestures(nav);
        check(nearPnt(nav.getPole(), w0, 0), `${where}: the placed pole stays the same point of the tiling`);
        check(nearPnt(frameImage(itrans(nav), w0), v0, 1e-8),
              `${where}: the moves keep the placed pole where it shows, ${fmt(v0)}: ${fmt(frameImage(itrans(nav), w0))}`);
    }
    // the pointer's antipode: a wheel step about the pointer p fixes -p/|p|^2
    {
        const nav = makeNav({ sphere, itrans: [INVERSION], inv: { pole: 'antipode', poleX: 0, poleY: 0 } });
        const s = [450, 220];
        const p = nav.planePnt(s);
        const pp = p[0]*p[0] + p[1]*p[1];
        const a = [-p[0]/pp, -p[1]/pp];
        check(nearPnt(nav.movePole(p), a, 1e-12), `${where}: the antipode of the pointer ${fmt(a)}`);
        const wa = frameToModel(itrans(nav), a), wp = frameToModel(itrans(nav), p);
        nav.onWheel(wheel(0, -100, s));
        check(itrans(nav).length > 1, `${where}: the wheel moved M`);
        check(nearPnt(frameImage(itrans(nav), wa), a, 1e-8) && nearPnt(frameImage(itrans(nav), wp), p, 1e-8),
              `${where}: the step fixes the pointer and its antipode`);
    }
}

// 4. O at the tiling's infinity makes the euclidean mode's moves (a wallpaper, M an inversion)
for (const sphere of [false, true]) {
    const euc = makeNav({ mode: 'euclidean', sphere, itrans: [INVERSION] });
    const inv = makeNav({ mode: 'inversive', sphere, itrans: [INVERSION] });
    for (const nav of [euc, inv]) {
        drag(nav, [380, 240], [420, 262]);
        nav.onWheel(wheel(0, -100, [430, 230], { ctrl: true }));
        nav.onWheel(wheel(0, -60, [370, 270], { ctrl: true, shift: true }));
    }
    let worst = 0;
    for (const s of [[300, 200], [420, 260], [500, 300], [400, 250]]) {
        const a = world(euc, s), b = world(inv, s);
        worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
    }
    check(worst < 1e-9, `${sphere ? 'sphere' : 'plane'}: drag, Ctrl+wheel and Ctrl+Shift+wheel the same as the euclidean mode's (${worst.toExponential(2)})`);
}

// 5. a placed pole moves with the tiling under the other modes, its mark on its tiling point
for (const sphere of [false, true]) {
    const where = sphere ? 'sphere' : 'plane';
    const nav = makeNav({ mode: 'hyperbolic', group: HYP, sphere });
    const w0 = world(nav, [430, 230]);
    nav.setPole(w0);
    const v0 = nav.tilingToView(w0);
    drag(nav, [380, 240], [420, 262]);
    nav.onWheel(wheel(0, -60, [450, 220]));
    const v1 = nav.tilingToView(w0);
    check(!nearPnt(v0, v1, 1e-6), `${where}: the hyperbolic moves carry the pole along with the tiling ${fmt(v0)} -> ${fmt(v1)}`);
    nav.setMode('inversive');
    const m = nav.poleMark();
    check(!!m && !m.back, `${where}: the placed pole's mark shows${sphere ? ' on the front' : ''}`);
    check(m && nearPnt(world(nav, m.s), w0, 1e-7), `${where}: the mark sits on the pole's tiling point: ${fmt(m && world(nav, m.s))} ${fmt(w0)}`);
}

// 6. the mark: the tiling's infinity, the back of the sphere, what can be dragged
{
    const plane = makeNav();
    check(plane.poleMark() === null, 'the plane, M the identity: the tiling\'s infinity has no mark');
    const moved = makeNav({ itrans: [INVERSION] });
    const m = moved.poleMark();
    check(!!m && nearPnt(m.s, moved.canvasTransform.world2screen([1.5, 0.5]), 1e-9),
          'the plane, M an inversion: the mark of the tiling\'s infinity at M(inf)');
    check(moved.poleScreen() === null, 'the tiling\'s infinity is not dragged by its mark');
    const sph = makeNav({ sphere: true });
    const b = sph.poleMark();
    check(!!b && b.back && nearPnt(b.s, sph.canvasTransform.world2screen([0, 0]), 1e-9),
          'the sphere, M the identity: the tiling\'s infinity at the back\'s centre');
    const far = makeNav({ sphere: true });
    far.setPole([3, 1]);
    const fb = far.poleMark();
    check(!!fb && fb.back && far.poleScreen() === null, 'a placed pole beyond the unit circle: on the back, not dragged there');
    const anti = makeNav({ inv: { pole: 'antipode', poleX: 0, poleY: 0 } });
    check(anti.poleMark() === null && !anti.showsPole(), 'the antipode: no mark');
    const ctx = { calls: 0, fills: [], save(){}, restore(){}, setLineDash(){}, beginPath(){}, arc(){ this.calls++; }, stroke(){},
                  fill(){ this.fills.push(this.fillStyle); }, moveTo(){}, lineTo(){}, strokeText(){}, fillText(){ this.calls++; } };
    moved.renderPole(ctx);
    check(ctx.calls >= 3, 'the mark is drawn');
    check(ctx.fills.length > 0 && /^#fff(fff)?$/i.test(ctx.fills[0]), "the mark's inside is filled opaque white");
}

// 6b. the finger cursor over a pole that can be dragged
{
    const hover = (at, opts = {}) => ({ ...pointer('pointermove', at, opts), buttons: 0 });
    const nav = makeNav({ itrans: [INVERSION] });
    nav.setPole(world(nav, [430, 230]));
    const s = nav.poleScreen();
    const on = hover(s);
    nav.onPointerMove(on);
    check(on.frameCursor === 'pointer', 'over the placed pole: the finger cursor');
    const edge = hover([s[0] + 6, s[1] - 5]);
    nav.onPointerMove(edge);
    check(edge.frameCursor === 'pointer', "near the mark's edge: the finger cursor");
    const off = hover([s[0] + 60, s[1] + 60]);
    nav.onPointerMove(off);
    check(off.frameCursor !== 'pointer', 'off the mark: not the finger cursor');
    const other = hover(s, { nt: false });
    nav.onPointerMove(other);
    check(other.frameCursor !== 'pointer', 'a tool that does not navigate: not the finger cursor');
    const down = pointer('pointerdown', s);
    nav.onPointerDown(down);
    check(down.isConsumed === true && down.frameCursor === 'pointer', 'a press on the mark keeps the finger cursor');
    const mv = pointer('pointermove', [s[0] + 20, s[1] + 10]);
    nav.onPointerMove(mv);
    check(mv.frameCursor === 'pointer', 'dragging the mark: the finger cursor');
    nav.onPointerUp(pointer('pointerup', [s[0] + 20, s[1] + 10]));
    const inf = makeNav({ itrans: [INVERSION] });
    const at = inf.poleMark().s;
    const ih = hover(at);
    inf.onPointerMove(ih);
    check(ih.frameCursor !== 'pointer', "the tiling's infinity, not dragged: not the finger cursor");
}

// 7. dragging the placed pole's mark, in both displays
for (const sphere of [false, true]) {
    const where = sphere ? 'sphere' : 'plane';
    const nav = makeNav({ sphere, itrans: [INVERSION] });
    nav.setPole(world(nav, [430, 230]));
    const s0 = nav.poleScreen();
    const down = pointer('pointerdown', s0);
    nav.onPointerDown(down);
    check(down.isConsumed === true, `${where}: a press on the mark takes it`);
    const itBefore = JSON.stringify(itrans(nav));
    const s1 = [s0[0] + 40, s0[1] + 25];
    nav.onPointerMove(pointer('pointermove', s1));
    nav.onPointerUp(pointer('pointerup', s1));
    check(nearPnt(nav.getPole(), world(nav, s1), 1e-7), `${where}: the pole goes to the tiling point under the pointer`);
    check(JSON.stringify(itrans(nav)) === itBefore, `${where}: the drag of the mark leaves M as it is`);
}

// 8. files: the old pole in the view plane, the new one kept
{
    const load = (inv, sphere = false, initialize = true) => {
        const canvas = { width: W, height: H, clientWidth: W, clientHeight: H };
        const nav = new InversiveNavigator({});
        nav.init({ canvas, groupMaker: { getGroup: () => WP } });
        nav.setParamsMap({ mode: 'inversive', modesVersion: 2, euclidean: { centerX: 0, centerY: 0, zoom: 1, angle: 0 },
                           inversive: inv, spherical: { enabled: sphere } }, initialize);
        return nav;
    };
    const none = load({ enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0 });
    check(none.getPoleKind() === 'infinity', 'an old file without a placed pole, the plane: the tiling\'s infinity');
    const noneSph = load({ enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0 }, true);
    check(noneSph.getPoleKind() === 'antipode', 'an old file without a placed pole, the sphere: the pointer\'s antipode, as it navigated');
    const before = load({ enabled: true, itrans: [] });
    check(before.getPoleKind() === 'infinity', 'a file from before the pole: the tiling\'s infinity');
    const placed = load({ enabled: true, itrans: [INVERSION], poleSet: true, poleX: 0.3, poleY: 0.2 });
    check(placed.getPoleKind() === 'point' && nearPnt(placed.tilingToView(placed.getPole()), [0.3, 0.2], 1e-12),
          `an old placed pole (a view plane point) becomes the tiling's point showing there: ${fmt(placed.getPole())}`);
    check(!('poleSet' in placed.getParamsMap().inversive), 'and is written without poleSet');
    const fresh = load({ enabled: true, itrans: [INVERSION], pole: 'point', poleX: 0.3, poleY: 0.2 });
    check(nearPnt(fresh.getPole(), [0.3, 0.2], 0), 'a file with the pole in the tiling keeps it as it is');
    const back = load(fresh.getParamsMap().inversive);
    check(back.getPoleKind() === 'point' && nearPnt(back.getPole(), [0.3, 0.2], 0), 'written and read back');
    fresh.setParamsMap({ inversive: { itrans: [] } });
    check(fresh.getPoleKind() === 'point' && nearPnt(fresh.getPole(), [0.3, 0.2], 0),
          'a partial map without the pole leaves it as it is');
}

// 9. the help line names the pole
{
    check(/the tiling's infinity/.test(makeNav().gestureHint(true)), 'the hint: O at the tiling\'s infinity');
    const p = makeNav(); p.setPole([0.1, 0.1]);
    check(/drag its mark/.test(p.gestureHint(true)), 'the hint: a placed pole');
    check(/antipode/.test(makeNav({ inv: { pole: 'antipode', poleX: 0, poleY: 0 } }).gestureHint(true)), 'the hint: the antipode');
}

console.log(`navigation_pole: ${checks} checks, ${failed} failed`);
if (failed) process.exitCode = 1;
