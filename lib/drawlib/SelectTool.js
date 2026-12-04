//
//  SelectTool - selects, moves, transforms and groups whole items on any of
//  their copies; the node tool (NodeTool.js) edits their nodes and a
//  shape's numbers, on the same selection
//
//    click an item (any copy)   select it, with the frame of that copy; a
//                               selected item clicked on another copy moves
//                               its box there
//    Shift+click                add to or remove from the selection
//    drag                       move the selection: the pivot is the point
//                               that moves (the state of the pose), the
//                               grabbed point follows the pointer, so drags
//                               grabbed anywhere compose by their pivots and a
//                               loop of them changes nothing
//    the transform box          a dashed box round the selection with eight
//                               handles: drag one to scale about the pivot,
//                               a corner both ways, a side one way (Ctrl:
//                               the same both ways); a click on the
//                               selection turns them round: a corner then
//                               rotates about the pivot (Ctrl: 15 degree
//                               steps) and a side shears; Shift: about the
//                               handle opposite instead of the pivot
//    the pivot (a circled cross) the box's centre until dragged, and fixed
//                               there once a handle is used or the selection
//                               is moved: it snaps to the box's handles, the
//                               vertices of all copies, mirrors and cone
//                               points; a single item keeps its pivot (saved
//                               with it, moved with it); Alt+click puts it
//                               back at the centre
//    Ctrl+C, Ctrl+X, Ctrl+V     copy, cut, paste at the pointer (the system clipboard,
//                               through the browser's events); Ctrl+Alt+V paste in place
//    Ctrl+D                     duplicate
//    Ctrl+G, Ctrl+Shift+G       group the selection, take groups apart; a
//                               group is picked as a whole, a double click
//                               edits inside it
//    PageUp, PageDown           raise, lower (Ctrl: to the top, the bottom;
//                               Home, End too; Shift: to the layer above or
//                               below, hidden or locked too)
//    a tile (Tiles.js)          stays where the domain puts it
//    Alt+drag inside a frame    moves its picture inside it, the frame
//                               staying (PictureDrag.js; Reset in the node
//                               tool's picture controls places it again)
//    double click a closed item edit inside it, an image's or an SVG's frame
//                               too: new items go into it, its items are
//                               picked, and the same inside those; Escape, a
//                               click outside it or Leave in the bar steps out
//                               (a double click on nothing, a level)
//    Delete, Backspace          remove the selection
//    arrows (Shift: x10)        nudge the selection by a pixel
//    Ctrl+A                     select all, Escape: nothing
//    right click                the menu of the commands on the selection
//                               (DrawingCommands.js); the item under the
//                               pointer is selected first
//    Ctrl+Shift+C               the selected polylines and shapes to paths
//                               (To path; To polyline beside it in the bar)
//    Ctrl+Z, Ctrl+Y             undo, redo
//
//  A drag maps the pointer through the frame of each item's copy, so the item
//  moves under the pointer on that copy whatever the map of the group is. The
//  moves, turns and scalings are motions of the group's geometry (the editor's
//  moveMap, similarityMap, chartAt: the hyperbolic plane's or the sphere's where
//  the group is one of those, the plane's otherwise), so a shape keeps its size
//  in the metric wherever it is dragged, its copies keep theirs, and a drag round
//  a loop changes nothing (with the incremental setting the drag is a path of
//  geodesic steps instead, and a loop turns the shape by the area it encloses).
//

import {
    mappedAxes,
    itemCentre,
    drawTransformFrame,
    drawTransformPivot,
    drawTransformCorners,
    drawTransformSquares,
    snapProperty,
    geometryProperty,
    incrementalProperty,
    keepInCellProperty,
    DrawingCommands,
    opacityProperty,
    boxProperties,
    itemCopy,
    frameAxes,
    PictureDrag,
    containerProperties,
    convertProperties,
    tileTranslated,
} from './modules.js';

const ICON = new URL('./res/btn_select.svg', import.meta.url).pathname;
// what the tool does, in its tooltip and the property bar's hint
const HELP = 'click any copy, Shift adds, drag moves; the box\'s corners turn and scale about the pivot (Ctrl: 15 degree steps), its sides stretch and shear (Ctrl: stretch only, Alt: shear only), Shift works about the opposite handle; the box turns with the shape, Alt+click on a handle puts it straight; the pivot drags and snaps, Alt+click resets it; Alt+drag inside a frame moves its picture; double click a frame or group: edit inside it (Escape or a click outside leaves); Delete removes, arrows nudge, Ctrl+C/V/D copy, paste, duplicate, PageUp/PageDown raise, lower, Shift+PageUp/PageDown to the layer above, below; the node tool (N) edits nodes and a shape\'s numbers';
const BOX_HANDLE_PX = 10;   // reach of the transform box's handles and pivot (drawn 7 px wide)
const DRAG_PX = 2;          // a press moving less is a click
const BOX_MARGIN_PX = 12;   // the transform box stands this far outside the selection
const ANGLE_STEP = Math.PI/12;  // Ctrl: 15 degree steps of a rotation
const MIN_SCALE = 1e-3;

function SelectTool(par) {

    const mEditor = par.editor;
    const mView = mEditor.view;
    const mDoc = mEditor.document;
    const mRepaint = mEditor.repaint;

    let mDrag = null;
    // Alt+drag inside a frame: its picture
    const mPictureDrag = PictureDrag(mEditor);
    let mSnapTarget = null;
    let mPivot = null;             // the pivot moved off the box's centre: {key (the selection it belongs to), world}
    let mAxes = null;              // the box's axes turned by a transform of several items: {key, axes [ux, uy, vx, vy]} (seen world)
    // the seen world changed (the navigator's tools' world: an anchor step): the pivot and
    // axes kept for several items go with it (told before the selection's frames change)
    if (mEditor.onToolWorldChange) mEditor.onToolWorldChange(map => {
        if (mAxes) {
            const tb = transformBox();
            mAxes = { key: mAxes.key, axes: mappedAxes(map, tb ? tb.centre : (mPivot ? mPivot.world : [0, 0]), mAxes.axes) };
        }
        if (mPivot) mPivot = { key: mPivot.key, world: map(mPivot.world) };
    });

    function selectionKey(){
        return mEditor.getSelection().map(s => s.id).join(',');
    }

    const WORLD_AXES = [1, 0, 0, 1];
    const isWorldAxes = (a) => Math.abs(a[0] - 1) < 1e-9 && Math.abs(a[1]) < 1e-9 && Math.abs(a[2]) < 1e-9 && Math.abs(a[3] - 1) < 1e-9;

    /**
     * the box's axes in the seen world, [ux, uy, vx, vy]: the ones the
     * transforms of this selection turned, else a single item's own
     * (kept with it, in its coordinates, carried onto the copy it was
     * picked on through that copy's frame); a frame without its own
     * takes its picture's (Frames.frameAxes), so the box turns with the
     * picture however it was turned: the rotate and flip commands, a move
     * in a curved geometry, the symmetry of the copy picked; else the world's
     */
    /** world units per canvas pixel at the world point (the view's scale there), else the view's */
    function pixelSizeAtWorld(w){
        const c = mView.toCanvas(w);
        const s = (mView.scaleAt && c && Number.isFinite(c[0]) && Number.isFinite(c[1])) ? mView.scaleAt(c) : NaN;
        return (Number.isFinite(s) && s > 0) ? s : mView.pixelSize();
    }

    function boxAxes(){
        if (mAxes && mAxes.key === selectionKey()) return mAxes.axes;
        const sel = mEditor.getSelection();
        if (sel.length === 1) {
            const item = mDoc.getItem(sel[0].id);
            const axes = item && (item.axes || frameAxes(item));
            if (axes) return mappedAxes(w => mEditor.mapWorld(sel[0].frameInv, w), item.pivot || itemCentre(item), axes);
        }
        return WORLD_AXES;
    }

    /**
     * the transform box of the selection as seen: the box round the
     * outlines along its axes, BOX_MARGIN_PX outside them, with its
     * corners 0..3 from the bottom left counterclockwise (in the axes'
     * sense) and its eight handles, corners then the sides bottom, right,
     * top, left, each with the point opposite it (its anchor), and the
     * pivot of the transforms (the centre unless it was moved); during a
     * handle's drag the box the drag started from, mapped along with the
     * selection; null without a selection
     */
    function transformBox(){
        if (mDrag && mDrag.kind === 'transform' && mDrag.map) return mappedBox(mDrag.box, mDrag.map);
        const axes = boxAxes();
        const b = mEditor.selectionBox(axes);
        if (!b) return null;
        const W = (x, y) => [x*axes[0] + y*axes[2], x*axes[1] + y*axes[3]];
        // the margin in pixels at the box (the world's pixel size at its centre): with
        // the view's one pixel size, a copy seen far out in a hyperbolic view (tiny in
        // the world) got a margin of hundreds of pixels there, a box past the absolute
        const m = BOX_MARGIN_PX*pixelSizeAtWorld(W(0.5*(b[0] + b[2]), 0.5*(b[1] + b[3])));
        const x0 = b[0] - m, y0 = b[1] - m, x1 = b[2] + m, y1 = b[3] + m;
        const cx = 0.5*(x0 + x1), cy = 0.5*(y0 + y1);
        const centre = W(cx, cy);
        // the pivot: the one being dragged, else a single item's own (kept
        // with it, in its coordinates), else the centre itself (the same array)
        let pivot = centre;
        const sel = mEditor.getSelection();
        if (mPivot && mPivot.key === selectionKey()) pivot = mPivot.world;
        else if (sel.length === 1) {
            const item = mDoc.getItem(sel[0].id);
            if (item && item.pivot) pivot = mEditor.mapWorld(sel[0].frameInv, item.pivot);
        }
        const corners = [W(x0, y0), W(x1, y0), W(x1, y1), W(x0, y1)];
        const handles = [
            { i: 0, kind: 'corner', world: corners[0], anchor: corners[2] },
            { i: 1, kind: 'corner', world: corners[1], anchor: corners[3] },
            { i: 2, kind: 'corner', world: corners[2], anchor: corners[0] },
            { i: 3, kind: 'corner', world: corners[3], anchor: corners[1] },
            { i: 4, kind: 'side', axis: 'y', world: W(cx, y0), anchor: W(cx, y1) },
            { i: 5, kind: 'side', axis: 'x', world: W(x1, cy), anchor: W(x0, cy) },
            { i: 6, kind: 'side', axis: 'y', world: W(cx, y1), anchor: W(cx, y0) },
            { i: 7, kind: 'side', axis: 'x', world: W(x0, cy), anchor: W(x1, cy) },
        ];
        return { box: [x0, y0, x1, y1], axes, corners, centre, pivot, handles };
    }

    /** the box carried along by a map of the seen world: its corners, handles, centre, pivot and axes */
    function mappedBox(box, map){
        return { ...box,
                 corners: box.corners.map(map),
                 handles: box.handles.map(h => ({ ...h, world: map(h.world), anchor: map(h.anchor) })),
                 centre:  map(box.centre),
                 pivot:   map(box.pivot),
                 axes:    mappedAxes(map, box.pivot, box.axes) };
    }

    /** the pivot being dragged written into a single selected item, in its own coordinates; one undo step */
    function commitPivot(){
        const sel = mEditor.getSelection();
        if (sel.length !== 1 || !mPivot) return;
        const item = mDoc.getItem(sel[0].id);
        if (!item || item.tile) return;
        const before = itemsMap([item.id]);
        const after = new Map([[item.id, { ...item, pivot: mEditor.mapWorld(sel[0].frame, mPivot.world) }]]);
        mEditor.applyReplace(after);
        mEditor.pushReplace('pivot', before, after);
        mPivot = null;
    }

    /**
     * after a handle's drag: the pivot and the axes the box has now (the
     * pivot stays unless Shift anchored the drag elsewhere, the axes turn
     * with the selection) kept with a single selected item in its own
     * coordinates (after: the drag's items, the item's entry replaced),
     * else with the selection
     */
    function storeBoxIn(after){
        const key = selectionKey(), map = mDrag.map, box = mDrag.box;
        const pivot = map(mPivot && mPivot.key === key ? mPivot.world : box.pivot);
        const axes = mappedAxes(map, box.pivot, box.axes);
        const sel = mEditor.getSelection();
        const item = sel.length === 1 ? after.get(sel[0].id) : null;
        if (!item || item.tile) {
            mPivot = { key, world: pivot };
            mAxes = { key, axes };
            return;
        }
        const own = mappedAxes(w => mEditor.mapWorld(sel[0].frame, w), map(box.centre), axes);
        after.set(sel[0].id, { ...item, pivot: mEditor.mapWorld(sel[0].frame, pivot), axes: isWorldAxes(own) ? undefined : own });
        mEditor.applyReplace(after);
        mPivot = null;
        mAxes = null;
    }

    /** the box straight again (the world's axes): a single item loses its own; one undo step */
    function resetAxes(){
        mAxes = null;
        const sel = mEditor.getSelection();
        if (sel.length !== 1) { mRepaint(); return; }
        const item = mDoc.getItem(sel[0].id);
        if (!item || !item.axes) { mRepaint(); return; }
        const before = itemsMap([item.id]);
        const after = new Map([[item.id, { ...item, axes: undefined }]]);
        mEditor.applyReplace(after);
        mEditor.pushReplace('box', before, after);
        mRepaint();
    }

    /** the pivot back at the centre: a single item loses its own; one undo step */
    function resetPivot(){
        mPivot = null;
        const sel = mEditor.getSelection();
        if (sel.length !== 1) { mRepaint(); return; }
        const item = mDoc.getItem(sel[0].id);
        if (!item || !item.pivot) { mRepaint(); return; }
        const before = itemsMap([item.id]);
        const after = new Map([[item.id, { ...item, pivot: undefined }]]);
        mEditor.applyReplace(after);
        mEditor.pushReplace('pivot', before, after);
        mRepaint();
    }

    /** is the pivot's marker under the canvas point */
    function pivotUnder(e, tb){
        return mEditor.pxDistance(tb.pivot, e.wpnt, [e.canvasX, e.canvasY]) <= mEditor.hitTolerance(BOX_HANDLE_PX, e);
    }

    /**
     * where a dragged pivot snaps: the box's handles and centre within
     * BOX_HANDLE_PX, else the vertices of all copies, mirrors and cone points
     * (the editor's snap); {wpnt, kind} or null
     */
    function pivotSnap(w, canvas, tb, e = null){
        let best = null, bestD = mEditor.hitTolerance(BOX_HANDLE_PX, e);
        for (const p of [...tb.handles.map(h => h.world), tb.centre]) {
            const d = mEditor.pxDistance(p, w, canvas);
            if (d <= bestD) { bestD = d; best = { wpnt: p, kind: 'box' }; }
        }
        return best || mEditor.snap(w, null, canvas, e);
    }

    /** the transform handle under the pointer (its world point, pixels by the view's scale there), with the box: {handle, box} or null */
    function transformHandleUnder(e){
        const tb = transformBox();
        if (!tb) return null;
        let best = null, bestD = mEditor.hitTolerance(BOX_HANDLE_PX, e);
        for (const h of tb.handles) {
            const d = mEditor.pxDistance(h.world, e.wpnt, [e.canvasX, e.canvasY]);
            if (d <= bestD) { bestD = d; best = h; }
        }
        return best ? { handle: best, box: tb } : null;
    }

    /**
     * the map of the seen world a drag of a transform handle to the pointer
     * at p stands for, every one about the pivot, which stays put (Shift:
     * about the handle's anchor, the point opposite it), the handle
     * following the pointer as in the pattern transform tool: a corner
     * turns and scales alike both ways (Ctrl: the turn in 15 degree steps,
     * so a drag along the pivot's ray scales only); a side stretches across
     * itself and shears along itself, in the box's axes (Ctrl: the stretch
     * only, Alt: the shear only)
     */
    function transformMap(drag, p, e){
        const h = drag.handle;
        const pivot = e.shiftKey ? h.anchor : drag.box.pivot;
        const clamp = (s) => Math.abs(s) < MIN_SCALE ? (s < 0 ? -MIN_SCALE : MIN_SCALE) : s;
        // in the canonical chart of the pivot (the geometry's model with the
        // pivot at the origin and no turn) the formulas are the plane's; in
        // the plane the chart is the shift of the pivot to the origin
        const chart = mEditor.chartAt(pivot);
        const hl = chart.toChart(h.world), pl = chart.toChart(p);
        if (h.kind === 'corner') {
            const r0 = Math.hypot(hl[0], hl[1]), r1 = Math.hypot(pl[0], pl[1]);
            if (r0 < 1e-12 || r1 < 1e-12) return q => q;
            let a = Math.atan2(pl[1], pl[0]) - Math.atan2(hl[1], hl[0]);
            if (e.ctrlKey) a = Math.round(a/ANGLE_STEP)*ANGLE_STEP;
            const s = Math.max(r1/r0, MIN_SCALE);
            return mEditor.similarityMap(pivot, [s*Math.cos(a), s*Math.sin(a)]);
        }
        // a side, in the box's axes about the pivot (the chart keeps the
        // directions at the pivot): n is the coordinate across it, t the one
        // along it; the line through the pivot along the side stays
        const [ux, uy, vx, vy] = drag.box.axes;
        const det = ux*vy - uy*vx;
        const local = (z) => [(vy*z[0] - vx*z[1])/det, (ux*z[1] - uy*z[0])/det];
        const n = h.axis === 'x' ? 0 : 1, t = 1 - n;
        const hc = local(hl), pc = local(pl);
        const d = hc[n];
        if (Math.abs(d) < 1e-12) return q => q;
        const s = e.altKey ? 1 : clamp(pc[n]/d);
        const k = e.ctrlKey ? 0 : (pc[t] - hc[t])/d;
        return q => {
            const l = local(chart.toChart(q)), r = [0, 0];
            r[n] = s*l[n];
            r[t] = l[t] + k*l[n];
            return chart.fromChart([r[0]*ux + r[1]*vx, r[0]*uy + r[1]*vy]);
        };
    }

    function itemsMap(ids){
        return new Map(ids.map(id => [id, itemCopy(mDoc.getItem(id))]).filter(e => e[1]));
    }

    /**
     * the items of a move drag as the move maps them: a single item without a
     * pivot gets the drag's anchor as its pivot (in its own coordinates), so
     * that the move carries it exactly and the item keeps it from now on, as
     * it keeps the pivot of a transform; the drag's `before` stays as it was
     * for the undo step
     */
    function movedSource(before, anchor){
        const sel = mEditor.getSelection();
        if (sel.length !== 1) return before;
        const item = before.get(sel[0].id);
        if (!item || item.tile || item.pivot) return before;
        return new Map([[item.id, { ...item, pivot: mEditor.mapWorld(sel[0].frame, anchor) }]]);
    }

    /**
     * every selected item moved by the move of the pose whose state sits at
     * the drag's anchor (the selection's pivot as seen at the drag's start),
     * the point grabbed at w0 following the pointer w1 (the editor's
     * anchoredMoveMap), mapped through its frame, the stroke widths following
     * the local scale; a tile stays on the domain. Returns {after, map, anchor}
     */
    function moveSelection(drag, w1, guard){
        const { map, anchor } = mEditor.anchoredMoveMap(drag.anchor, drag.w0, w1, drag.anchorNow || null);
        const after = mEditor.transformedSelection(drag.source, map, true, true);
        if (guard && !mEditor.fitsCell(after)) return null;
        if (after.size) mEditor.applyReplace(after);
        return { after, map, anchor };
    }

    /**
     * the incremental move (the tool's `incremental` setting): every selected
     * item carried by the small geodesic step from the pointer's last position
     * to w1 after the steps so far (the editor's incrementalMoveMap), so the
     * shape is parallel transported along the pointer's path and a loop turns it
     * by the area it encloses; the anchor goes with it. Returns {after, map, anchor}
     */
    function stepSelection(drag, w1, guard){
        const { map, m } = mEditor.incrementalMoveMap(drag.prev, w1, drag.m);
        const after = mEditor.transformedSelection(drag.source, map, true, true);
        // a step out of the cell is not taken: the next one starts from the last taken
        if (guard && !mEditor.fitsCell(after)) return null;
        drag.prev = w1;
        drag.m = m;
        if (after.size) mEditor.applyReplace(after);
        return { after, map, anchor: map(drag.anchor) };
    }

    function handleEvent(e){
        if (!e.wpnt) return;
        const canvas = [e.canvasX, e.canvasY];
        switch (e.type) {
        case 'pointerdown': {
            if (e.button !== 0) break;
            e.preventDefault();
            e.isConsumed = true;
            // the pivot: dragged, or put back at the centre with Alt
            const tb = transformBox();
            if (tb && pivotUnder(e, tb)) {
                if (e.altKey) { resetPivot(); break; }
                mDrag = { kind: 'pivot', box: tb, prevPivot: mPivot, canvas, moved: false };
                break;
            }
            // a handle of the transform box (Alt: the box put straight); the pivot is fixed where it is from now on
            const th = transformHandleUnder(e);
            if (th) {
                if (e.altKey) { resetAxes(); break; }
                const prevPivot = mPivot;
                if (!(mPivot && mPivot.key === selectionKey())) mPivot = { key: selectionKey(), world: th.box.pivot };
                mDrag = { kind: 'transform', handle: th.handle, box: th.box, prevPivot,
                          before: itemsMap(mEditor.getSelection().map(s => s.id)), canvas, moved: false };
                break;
            }
            // outside the item edited inside: out of it, and the press picks what is there
            mEditor.leaveContainersOutside(e.wpnt);
            // Alt inside a frame: its picture moves in it
            if (mPictureDrag.press(e)) break;
            const hit = mEditor.hitTest(e.wpnt, canvas, mEditor.pickTolerance(e));
            if (hit) {
                const entry = { id: hit.item.id, frame: hit.frame, frameInv: hit.frameInv };
                const wasSelected = mEditor.isSelected(entry.id);
                if (e.shiftKey) {
                    const sel = mEditor.getSelection();
                    mEditor.setSelection(wasSelected ? sel.filter(s => s.id !== entry.id) : [...sel, entry]);
                } else if (!wasSelected) {
                    mEditor.setSelection([entry]);
                } else {
                    // a selected item clicked on this or another copy: it is
                    // edited on that copy, the rest of the selection stays
                    mEditor.setSelection(mEditor.getSelection().map(s => s.id === entry.id ? entry : s));
                }
                // the move's anchor is the selection's pivot as seen (a single
                // item's own, the selection's, else the box's centre): the state
                // of the pose, carried exactly by the move; several items share
                // it from now on
                const box = transformBox();
                const anchor = box ? [box.pivot[0], box.pivot[1]] : [e.wpnt[0], e.wpnt[1]];
                const before = itemsMap(mEditor.getSelection().map(s => s.id));
                const prevPivot = mPivot;
                // prev and m: the pointer's last position and the steps so far of an incremental move
                mDrag = { kind: 'move', w0: e.wpnt, prev: e.wpnt, m: null, prevPivot, before, source: movedSource(before, anchor), anchor, canvas, moved: false };
                if (box && mEditor.getSelection().length > 1 && !(mPivot && mPivot.key === selectionKey())) mPivot = { key: selectionKey(), world: anchor };
            } else if (!e.shiftKey) {
                mEditor.clearSelection();
            }
            break;
        }
        case 'pointermove':
            if (mPictureDrag.move(e)) { e.isConsumed = true; break; }
            if (!mDrag || (e.pointerType !== 'touch' && !(e.buttons & 1))) break;
            e.isConsumed = true;
            if (!mDrag.moved && Math.hypot(canvas[0] - mDrag.canvas[0], canvas[1] - mDrag.canvas[1]) < mEditor.dragTolerance(DRAG_PX, e)) break;
            mDrag.moved = true;
            if (mDrag.kind === 'transform') {
                mDrag.map = transformMap(mDrag, e.wpnt, e);
                mDrag.after = mEditor.transformedSelection(mDrag.before, mDrag.map);
                mEditor.applyReplace(mDrag.after);
            } else if (mDrag.kind === 'pivot') {
                const target = pivotSnap(e.wpnt, canvas, mDrag.box, e);
                mSnapTarget = target;
                mPivot = { key: selectionKey(), world: target ? target.wpnt : [e.wpnt[0], e.wpnt[1]] };
            } else {
                // the pointer stays in the model the drag started in (off the rim of a hyperbolic
                // disk); the move is direct, or a path of steps with the incremental setting
                const w1 = mEditor.clampToGeometry(mDrag.w0, e.wpnt);
                const cfg = mEditor.getStyleConfig();
                // null: the move would take the shape out of its cell (keepInCell), it stays where it was
                const moved = cfg.incremental ? stepSelection(mDrag, w1, cfg.keepInCell) : moveSelection(mDrag, w1, cfg.keepInCell);
                if (moved) {
                    mDrag.after = moved.after;
                    mDrag.moveMap = moved.map;
                    mDrag.anchorNow = moved.anchor;
                }
            }
            mRepaint();
            break;
        case 'pointerup':
            if (mPictureDrag.release()) { e.isConsumed = true; break; }
            if (!mDrag) break;
            e.isConsumed = true;
            // a dragged pivot is kept with a single item, as are the pivot and the axes of a transform's box
            if (mDrag.kind === 'pivot' && mDrag.moved) commitPivot();
            if (mDrag.kind === 'transform' && mDrag.moved && mDrag.after) storeBoxIn(mDrag.after);
            if (mDrag.moved && mDrag.after && mDrag.after.size) {
                const changed = new Map();
                for (const [id, it] of mDrag.after) {
                    const prev = mDrag.before.get(id);
                    if (!prev || !it.tile || !prev.points || !it.points
                        || prev.points.length !== it.points.length
                        || prev.points.some((x, i) => Math.abs(x - it.points[i]) > 1.e-15)) changed.set(id, it);
                }
                if (changed.size) {
                    const label = mDrag.kind === 'transform' ? (mDrag.handle.kind === 'corner' ? 'rotate' : 'stretch') : 'move';
                    mEditor.pushReplace(label, new Map([...mDrag.before].filter(([id]) => changed.has(id))), changed);
                }
            }
            // the selection's pivot goes where the move took the anchor (a single item's pivot went with the item)
            if (mDrag.kind === 'move' && mDrag.moved && mDrag.anchorNow && mPivot && mPivot.key === selectionKey()) {
                mPivot.world = [mDrag.anchorNow[0], mDrag.anchorNow[1]];
            }
            mDrag = null;
            mSnapTarget = null;
            mRepaint();
            break;
        case 'pointercancel':
            if (mPictureDrag.isActive()) { mPictureDrag.cancel(); e.isConsumed = true; break; }
            if (!mDrag) break;
            if (mDrag.moved && mDrag.before && mDrag.after) mEditor.applyReplace(mDrag.before);
            if ('prevPivot' in mDrag) mPivot = mDrag.prevPivot;
            mDrag = null;
            mSnapTarget = null;
            e.isConsumed = true;
            mRepaint();
            break;
        case 'dblclick': {
            // a closed item or a group: edit inside it; nothing: a step out
            const hit = mEditor.hitTest(e.wpnt, canvas, mEditor.pickTolerance(e));
            if (hit) mEditor.enterContainer(hit.item.id, hit.frame, hit.frameInv);
            else mEditor.leaveContainer();
            e.preventDefault();
            e.isConsumed = true;
            break;
        }
        default:
            break;
        }
    }

    function nudge(dx, dy){
        const sel = mEditor.getSelection();
        if (!sel.length) return;
        const ids = sel.map(s => s.id);
        const before = itemsMap(ids);
        const after = new Map();
        for (const s of sel) {
            const item = before.get(s.id);
            if (!item) continue;
            // a pixel at the item's centre, on its copy: the move of the pose by it
            const c0 = mView.toCanvas(mEditor.mapWorld(s.frameInv, itemCentre(item)));
            const w0 = mView.toWorld(c0).pnt, w1 = mView.toWorld([c0[0] + dx, c0[1] + dy]).pnt;
            if (item.tile) {
                const p0 = mEditor.mapWorld(s.frame, w0), p1 = mEditor.mapWorld(s.frame, w1);
                const moved = tileTranslated(item, [p1[0] - p0[0], p1[1] - p0[1]], mEditor.pairingMap);
                if (moved && moved !== item) {
                    const a = item.points, b = moved.points;
                    if (a.length !== b.length || a.some((x, i) => Math.abs(x - b[i]) > 1.e-15)) after.set(s.id, moved);
                }
                continue;
            }
            after.set(s.id, mEditor.mappedOnCopy(item, s, mEditor.moveMap(w0, w1), true));
        }
        if (!after.size) return;
        mEditor.applyReplace(after);
        mEditor.pushReplace('nudge', new Map([...before].filter(([id]) => after.has(id))), after, 'nudge');
    }

    function handleKey(e){
        if (e.type !== 'keydown') return;
        if (mEditor.handleCommonKey(e)) { e.isConsumed = true; return; }
        const ctrl = e.ctrlKey || e.metaKey;
        const step = e.shiftKey ? 10 : 1;
        switch (e.key) {
        case 'Delete':
        case 'Backspace':
            mEditor.removeItems(mEditor.getSelection().map(s => s.id));
            e.isConsumed = true;
            break;
        case 'Escape':
            // out of the item edited inside first (its selection with it), else the selection dropped
            if (mEditor.getContainer()) mEditor.leaveContainer(); else mEditor.clearSelection();
            e.isConsumed = true;
            break;
        case 'PageUp':
            if (e.shiftKey) mEditor.moveSelectionToLayer(+1);
            else mEditor.reorderSelection(ctrl ? 'top' : 'up');
            e.isConsumed = true;
            break;
        case 'PageDown':
            if (e.shiftKey) mEditor.moveSelectionToLayer(-1);
            else mEditor.reorderSelection(ctrl ? 'bottom' : 'down');
            e.isConsumed = true;
            break;
        case 'Home':     mEditor.reorderSelection('top'); e.isConsumed = true; break;
        case 'End':      mEditor.reorderSelection('bottom'); e.isConsumed = true; break;
        // Ctrl+C, Ctrl+X and Ctrl+V are left to the browser: its copy, cut and
        // paste events reach the system clipboard (DrawingEditor's clipboard)
        case 'd': case 'D':
            if (ctrl && mEditor.getSelection().length) { mEditor.duplicateSelection(); e.isConsumed = true; }
            break;
        case 'g': case 'G':
            if (ctrl && mEditor.getSelection().length) { if (e.shiftKey) mEditor.ungroupSelection(); else mEditor.groupSelection(); e.isConsumed = true; }
            break;
        case 'ArrowLeft':  nudge(-step, 0); e.isConsumed = true; break;
        case 'ArrowRight': nudge(step, 0); e.isConsumed = true; break;
        case 'ArrowUp':    nudge(0, -step); e.isConsumed = true; break;
        case 'ArrowDown':  nudge(0, step); e.isConsumed = true; break;
        case 'a':
        case 'A':
            if (ctrl) {
                mEditor.setSelection(mDoc.getEditableItems().map(it => ({ id: it.id, frame: null, frameInv: null })));
                e.isConsumed = true;
            }
            break;
        default: break;
        }
    }

    //
    //  the selection on the copies it was picked on, its transform box and
    //  the snap target of the pivot
    //
    /**
     * the transform box and its handles, drawn as the pattern transform
     * tool's: a solid frame (white under black, seen on any background),
     * black discs at the corners (turn and scale), black squares at the
     * sides (stretch and shear), the pivot a ringed dot with crosshairs
     */
    function drawTransformBox(ctx){
        const tb = transformBox();
        if (!tb) return;
        const corners = tb.corners.map(w => mView.toCanvas(w));
        const sides = tb.handles.filter(h => h.kind === 'side').map(h => mView.toCanvas(h.world));
        drawTransformFrame(ctx, corners);
        const c = mView.toCanvas(tb.pivot);
        drawTransformPivot(ctx, c[0], c[1]);
        drawTransformCorners(ctx, corners);
        drawTransformSquares(ctx, sides);
    }

    /** the same as geometry in world coordinates, for the GPU pass */
    function getOverlayGeometry(){
        const geo = mEditor.newGeometry();
        mEditor.containerGeometry(geo);
        const tb = transformBox();
        if (tb) mEditor.transformBoxGeometry(geo, tb.corners, tb.handles.filter(h => h.kind === 'side').map(h => h.world), tb.pivot);
        for (const sel of mEditor.getSelection()) {
            const item = mDoc.getItem(sel.id);
            if (item) mEditor.outlineGeometry(geo, mEditor.itemWorldPath(item, sel.frameInv));
        }
        mPictureDrag.geometry(geo);
        mEditor.snapGeometry(geo, mSnapTarget);
        return geo;
    }

    function renderUI(ctx){
        mEditor.drawContainer(ctx);
        drawTransformBox(ctx);
        for (const sel of mEditor.getSelection()) {
            const item = mDoc.getItem(sel.id);
            if (item) mEditor.drawOutline(ctx, mEditor.itemCanvasPath(item, sel.frameInv));
        }
        mPictureDrag.draw(ctx);
        mEditor.drawSnap(ctx, mSnapTarget);
    }

    // the commands on the selection, as buttons and menus of the property bar
    const mCommands = DrawingCommands(mEditor);

    /** the menu of a right click: the shape under the pointer is selected
     *  first, unless it is already, then the commands on the selection */
    function getContextMenu(e){
        const hit = e.wpnt ? mEditor.hitTest(e.wpnt, [e.canvasX, e.canvasY], mEditor.pickTolerance(e)) : null;
        if (hit && !mEditor.isSelected(hit.item.id)) mEditor.setSelection([{ id: hit.item.id, frame: hit.frame, frameInv: hit.frameInv }]);
        // a paste from this menu goes where the right click was
        return mCommands.menuItems(['group', 'ungroup', 'selectionAsFill', 'release', 'replaceImage', '-', 'flipH', 'flipV', 'rotateLeft', 'rotateRight', 'normalize',
                                    '-', 'raise', 'lower', 'toTop', 'toBottom', 'toLayerAbove', 'toLayerBelow',
                                    '-', 'duplicate', 'cut', 'copy', 'paste', 'pasteInPlace', 'delete', '-', 'toPath', 'toPolyline', '-', 'selectAll'],
                                   { at: e.wpnt || null });
    }

    /** the property bar, in groups that wrap into rows: snap, the moves in
     *  the geometry and the menus; while items are selected grouping, flips
     *  and turns, the order (a shape's own numbers are the node tool's, the
     *  style the style panel's) */
    function getProperties(){
        const sel = { visible: mCommands.anySelected };
        const b = (id) => mCommands.button(id);
        return [
            containerProperties(mEditor),
            { kind: 'group', controls: [
                { kind: 'menu', icon: mCommands.icon('menu'), title: 'duplicate, cut, copy, paste, delete, select all, fit, normalize, the outlines as geodesics or plain, the selection as a fill, release, replace an image',
                  items: () => mCommands.menuItems(['duplicate', 'cut', 'copy', 'paste', 'pasteInPlace', '-', 'delete', 'selectAll', '-', 'fitToView', 'fitToCell', 'normalize', '-', 'toGeodesic', 'toEuclidean',
                                                    '-', 'selectionAsFill', 'release', 'replaceImage']) },
                { ...b('delete'), ...sel },
                { kind: 'menu', icon: mCommands.icon('align'), title: 'align and spread, as seen on their copies', ...sel,
                  items: () => mCommands.menuItems(['alignLeft', 'alignCentre', 'alignRight', '-', 'alignTop', 'alignMiddle', 'alignBottom',
                                                    '-', 'spreadH', 'spreadV']) },
            ] },
            { kind: 'group', controls: [
                snapProperty(mEditor),
                geometryProperty(mEditor),
                incrementalProperty(mEditor),
                keepInCellProperty(mEditor),
            ] },
            { kind: 'group', ...sel, controls: [opacityProperty(mEditor)] },
            { kind: 'group', title: 'box: its centre, width and height; the shapes brought home', ...sel,
              controls: [...boxProperties(mEditor, boxAxes).map(c => ({ ...c, ...sel })), b('normalize')] },
            { kind: 'group', title: 'group', ...sel, controls: [b('group'), b('ungroup')] },
            { kind: 'group', title: 'flip and turn', ...sel, controls: [b('flipH'), b('flipV'), b('rotateLeft'), b('rotateRight')] },
            { kind: 'group', title: 'order', ...sel, controls: [b('raise'), b('lower'), b('toTop'), b('toBottom'), b('toLayerAbove'), b('toLayerBelow')] },
            convertProperties(mCommands, sel),
        ];
    }

    return {
        name:      'select',
        label:     'Select',
        key:       'V',
        group:     'edit',
        title:     'select: ' + HELP,
        help:      HELP,
        icon:      ICON,
        cursor:    'default',
        handleEvent,
        handleKey,
        renderUI,
        getOverlayGeometry,
        getProperties,
        getContextMenu,
        // the node tool's picked node is not this tool's
        setActive: (active) => { if (active) mEditor.setSelectedVertex(null); else { mDrag = null; mSnapTarget = null; mPictureDrag.cancel(); } },
        // the transform box's state, for tests
        getTransformBox: transformBox,
    };

} // function SelectTool()

export { SelectTool };
