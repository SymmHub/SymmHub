/*
  picking in the sphere view (docs/sphere_interior_plan.md, phase 4's first step; outside
  the repository): only what is on the front of the sphere is picked, and nothing off its
  disk. lib/drawlib/DrawingEditor.js (hitTest, itemsInBand) through a view that has the
  sphere view's maps, lib/symhublib/InversiveNavigator.js sphereRimPoint (the tools'
  pointer off the disk, SymRenderer.setPatternToolPoints)

    node tests/drawlib/sphere_picking.mjs

  The view here is the sphere's alone (no Moebius transform): the canvas point p of the
  unit disk shows the front point p/(1 + z); off the disk toWorld gives the point as it is
  with exact false, as ViewChain.viewChainToWorld does; a world point w is shown at
  2w/(1 + |w|^2) when |w| <= 1 (the front) and nowhere when |w| > 1 (the back), where
  toCanvas still gives that place, seen through the sphere.

  1. a press on a front shape picks it
  2. a press off the disk picks nothing, though the point as it is lies in a shape on the
     back (the bug: the Select tool took that shape and dragged it)
  3. a press on the disk where the front shows nothing picks nothing, though the back
     point there (seen through the hole) lies in a shape
  4. a band over the whole disk takes the front shape and not the back one
  5. the navigator: off the disk the rim's point nearest the pointer, |w| = 1 without a
     Moebius transform; null on the disk and without the sphere view
*/

import { DrawingDocument } from '../../lib/drawlib/DrawingDocument.js';
import { DrawingEditor } from '../../lib/drawlib/DrawingEditor.js';

globalThis.window = globalThis.window || { addEventListener(){}, localStorage: { getItem: () => null, setItem(){} } };

const { InversiveNavigator } = await import('../../lib/symhublib/InversiveNavigator.js');

let failed = 0, checks = 0;
function check(ok, what){
    checks++;
    if (!ok) { failed++; console.log('FAILED: ' + what); }
}

const square = (id, cx, cy, h) => ({ type: 'polyline', closed: true, id,
    points: [cx - h, cy - h, cx + h, cy - h, cx + h, cy + h, cx - h, cy + h],
    style: { stroke: null, fill: { rgba: [0, 0, 1, 1] } } });

// the sphere view's maps, the canvas in world units (no canvas transform)
const front = (p) => { const z = Math.sqrt(1 - p[0]*p[0] - p[1]*p[1]); return [p[0]/(1 + z), p[1]/(1 + z)]; };
const back = (p) => { const pp = p[0]*p[0] + p[1]*p[1], z = Math.sqrt(1 - pp); return [p[0]*(1 + z)/pp, p[1]*(1 + z)/pp]; };
const place = (w) => { const ww = w[0]*w[0] + w[1]*w[1]; return [2*w[0]/(1 + ww), 2*w[1]/(1 + ww)]; };
const sphereView = {
    toWorld:  (c) => (c[0]*c[0] + c[1]*c[1] < 1) ? { pnt: front(c), exact: true } : { pnt: [c[0], c[1]], exact: false },
    toCanvas: (w) => place(w),
    shownAt:  (w) => (w[0]*w[0] + w[1]*w[1] <= 1) ? place(w) : null,
    isLinear: () => false,
    pixelSize: () => 0.001,
    scaleAt:  () => 0.001,
};

const doc = DrawingDocument();
doc.clear();
const editor = DrawingEditor({
    document: doc,
    getContext: () => ({ group: null, ptc: { centerX: 0, centerY: 0, scale: 1, angle: 0 }, sprites: false, visLayers: [] }),
    view: sphereView,
});
// on the front, about the sphere's centre; on the back, about the plane point 1.5 (its
// place seen through the sphere: 2*1.5/(1 + 2.25) = 0.923 on the canvas)
doc.insertItem(square('front', 0, 0, 0.2));
doc.insertItem(square('back', 1.5, 0, 0.3));
const pick = (c) => { const hit = editor.hitTest(sphereView.toWorld(c).pnt, c, 0); return hit ? hit.item.id : null; };

// 1 ───────────────────────────────────────────────────────────────────────────
check(pick([0.1, 0.05]) === 'front', 'a press on the front shape picks it');
check(pick([-0.5, 0.3]) === null, 'a press on the front\'s empty part picks nothing');

// 2 ───────────────────────────────────────────────────────────────────────────
{
    const c = [1.5, 0];
    check(!sphereView.toWorld(c).exact, 'the press is off the disk');
    // the point as it is lies in the back shape: picked before the change
    check(editor.hitTest(c, null, 0) && editor.hitTest(c, null, 0).item.id === 'back', 'the point as it is lies in the back shape');
    check(pick(c) === null, 'a press off the disk picks nothing');
    for (const c2 of [[1.01, 0], [0, -1.3], [-2, 2], [1.4, 0.2]]) check(pick(c2) === null, `nothing picked off the disk at ${c2}`);
}

// 3 ───────────────────────────────────────────────────────────────────────────
{
    const c = place([1.5, 0]);
    const b = back(c);
    check(Math.abs(b[0] - 1.5) < 1e-12 && Math.abs(b[1]) < 1e-12, `the back point there is in the back shape: ${b}`);
    check(pick(c) === null, 'the inside seen through a hole is not picked');
}

// 4 ───────────────────────────────────────────────────────────────────────────
{
    const found = editor.itemsInBand([-1, -1], [1, 1]).map(s => s.id).sort().join(' ');
    check(found === 'front', `a band over the disk takes the front shape alone: '${found}'`);
    // the back shape's places seen through the sphere are in the band: taken before the change
    const seen = [1.2, 1.8].map(x => sphereView.toCanvas([x, 0]));
    check(seen.every(c => Math.abs(c[0]) <= 1 && Math.abs(c[1]) <= 1), 'the back shape seen through the sphere lies in the band');
}

// 5 ───────────────────────────────────────────────────────────────────────────
{
    const canvas = { width: 800, height: 500, clientWidth: 800, clientHeight: 500 };
    const nav = new InversiveNavigator({});
    nav.init({ canvas, onChanged(){} });
    nav.setParamsMap({ mode: 'hyperbolic', inversive: { enabled: true, itrans: [], poleSet: false, poleX: 0, poleY: 0 },
                       euclidean: { centerX: 0, centerY: 0, zoom: 1, angle: 0 } }, true);
    const corner = [0, 0];
    check(nav.sphereRimPoint(corner) === null, 'no rim point without the sphere view');
    nav.setSphereView(true);
    const p = nav.canvasTransform.screen2world(corner);
    check(Math.hypot(p[0], p[1]) > 1, `the canvas corner is off the disk: ${p}`);
    check(nav.screenToWorld(corner).exact === false, 'the view shows nothing there');
    const w = nav.sphereRimPoint(corner);
    const r = Math.hypot(p[0], p[1]);
    check(w && Math.abs(Math.hypot(w[0], w[1]) - 1) < 1e-4 && Math.abs(w[0] - p[0]/r) < 1e-4 && Math.abs(w[1] - p[1]/r) < 1e-4,
          `the rim's point nearest the pointer: ${w}, toward ${[p[0]/r, p[1]/r]}`);
    const mid = [400, 250];
    check(nav.sphereRimPoint(mid) === null, 'none on the disk');
    // with a Moebius transform: the rim point is the front's point next to the rim
    nav.setParamsMap({ inversive: { enabled: true, itrans: [{ v: [0.3, -0.2, 0, 0.9], type: 1 }], poleSet: false, poleX: 0, poleY: 0 } });
    const w2 = nav.sphereRimPoint(corner);
    const k = (1 - 1e-6)/r;
    const inner = nav.screenToWorld(nav.canvasTransform.world2screen([p[0]*k, p[1]*k]));
    check(w2 && inner.exact && Math.hypot(w2[0] - inner.pnt[0], w2[1] - inner.pnt[1]) < 1e-2,
          `with a Moebius transform the rim point is the front's next to the rim: ${w2} ${inner.pnt}`);
}

console.log(`${checks - failed} of ${checks} checks passed`);
if (failed) process.exit(1);
