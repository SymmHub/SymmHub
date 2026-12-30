/**
 * PatternTransformHandler.js
 *
 * Mouse/pointer gesture handler for interactively translating, rotating,
 * and scaling the pattern transform.
 *
 * The transform is a pose (PatternPose.js): the box [-1, 1]^2 placed in the
 * world by the similarity of its centre, scale and angle, bent by the Möbius
 * map of bendX, bendY. A drag composes the pose of the drag's start with a
 * motion, so every drag is path independent and a drag back restores the
 * transform:
 *
 *   translate    the pose moves as a shape of the select tool does: the pivot
 *                is the anchor of the move and the grabbed point follows the
 *                pointer (GeometryMotions.anchoredMoveTo), in the geometry of
 *                the group at the pivot (grouplib localGeometry: the plane,
 *                the hyperbolic plane, the sphere, a Kleinian group's maximal
 *                disk) when the pattern can take a bent placement
 *                (params.canBend) and the transform's `geometric` is on; else
 *                in the plane, a plain translation as before.
 *                Shift locks translation to the horizontal or vertical axis.
 *   rotateScale  the turn and scaling about the pivot by the pointer's turn
 *                and distance ratio in the pivot's chart (similarityAbout).
 *                Shift: turn only in 15° steps; Alt: scale only; Shift+Alt:
 *                scale + 15° angle snap.
 *   pivot        the pivot dragged, kept in the box's coordinates (Shift snaps
 *                to center / edge midpoints / corners; double-click resets to 0)
 *   Ctrl+click   the pivot put at the click
 *   Escape       during a drag, restores the start transform; otherwise returns
 *                selection from an image back to the pattern box
 *
 * A pattern of several images (sympix's PatternImageArray) gives the places
 * of its images through params.getImageTransforms(): [{id, get, set}], the
 * shown ones only; get() is {centerX, centerY, scale, angle}, the image's
 * square in the pattern box (half side scale, turned by angle degrees). The
 * pattern box is selected at first, so a drag inside it moves it as before. A
 * click (no drag) on the selection selects the next thing under the pointer:
 * the images from the topmost down, then the box again; a press on an image
 * away from the selection selects the topmost image there. The selected image
 * moves with the body and turns and scales about its centre with its corners,
 * in the coordinates of the pattern box (the pose carries it to the world, bent
 * with the box); the box keeps its own corners and pivot.
 *
 * The pivot and the corners are found by the distance in pixels between the
 * pointer's world point and theirs, by the view's scale at the pointer
 * (params.scaleAt(canvasPnt): world units per pixel there, the local scale under
 * a projection of the view), so the handles are where the picture shows them.
 */

import {
    sqrt,
    iPoint,
    CrownCalculator,
    fastFoldToITransform,
    mobiusApply,
    mobiusCompose,
    canonicalChart,
    anchoredMoveTo,
    similarityAbout,
    localGeometry,
    poseMatrix,
    poseConfig,
    poseToWorld,
    poseToPattern,
    TORADIANS,
    TODEGREE,
} from './modules.js';

const DEBUG = false;
const PLANE = { kind: 'euclidean' };
// the geometries of the group at the last points asked for (a drag asks for its pivot on every move)
const GEOMETRIES_KEPT = 32;
// the reach of the pivot and the corner handles, screen pixels
const HANDLE_PX = 12;
// a press that moves less than this many pixels is a click
const CLICK_PX = 3;
// angle snap increment when Shift is held during rotation (degrees)
const TURN_STEP_DEG = 15;
// symmetry-copy hit-testing bounds (matching VisualizationColorSym / DrawingEditor)
const MAX_FOLD_ITERS = 200;
const COPY_GRID_RADIUS = 7;
const COPY_MAX_TILES = 16;

function applyITransform(t, p) {
    if (!t || !p) return p;
    const r = t.transform(iPoint([p[0], p[1]]));
    return [r.v[0], r.v[1]];
}

function composeITransforms(a, b) {
    if (!a) return b ? b.getCopy() : null;
    if (!b) return a.getCopy();
    const r = a.getCopy();
    r.concat(b);
    return r;
}

function isIdentityTransform(t, p) {
    if (!t) return true;
    const p0 = applyITransform(t, p);
    if (Math.hypot(p0[0] - p[0], p0[1] - p[1]) > 1e-6) return false;
    const px = [p[0] + 0.05, p[1]];
    const py = [p[0], p[1] + 0.05];
    const qx = applyITransform(t, px);
    const qy = applyITransform(t, py);
    return Math.hypot(qx[0] - px[0], qx[1] - px[1]) < 1e-5
        && Math.hypot(qy[0] - py[0], qy[1] - py[1]) < 1e-5;
}

function sameCopy(hit, selId, selFrame, wpnt) {
    if (hit.id !== selId) return false;
    if (hit.id === null) return true;
    if (!hit.frame && !selFrame) return true;
    if (!hit.frame || !selFrame) return false;
    const qa = applyITransform(hit.frame, wpnt);
    const qb = applyITransform(selFrame, wpnt);
    if (Math.hypot(qa[0] - qb[0], qa[1] - qb[1]) > 1e-5) return false;
    const probe = [wpnt[0] + 0.05, wpnt[1] + 0.03];
    const pa = applyITransform(hit.frame, probe);
    const pb = applyITransform(selFrame, probe);
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 1e-4;
}

/**
 * The domain side indices a fold word crossed, in order (matching Orbits.js
 * and VisualizationColorSym's color permutation accumulator). Returns null
 * when the word cannot be parsed against the group's reverse transforms.
 */
function foldSides(group, word) {
    if (!group || !word) return [];
    const trs = group.getReverseITransforms ? group.getReverseITransforms() : null;
    if (!trs) return null;
    const words = trs.map(t => (t && t.getWord && t.getWord()) || '');
    const sides = [];
    for (let i = 0; i < word.length; ) {
        let g = -1;
        for (let k = 0; k < words.length; k++) {
            if (words[k] && word.startsWith(words[k], i) && (g < 0 || words[k].length > words[g].length)) g = k;
        }
        if (g < 0) return null;
        sides.push(g);
        i += words[g].length;
    }
    return sides;
}

function viewListsId(entries, id) {
    if (!Array.isArray(entries) || !entries.length) return true;
    for (const coset of entries) {
        if (Array.isArray(coset) && coset.includes(id)) return true;
    }
    return false;
}

function PatternTransformHandler(params) {

    const mConfig = params.config;
    const mOnChanged = params.onChanged;
    const mCanvasTransform = params.canvasTransform;
    const mOverlay = params.overlay;
    const mCursorMove = params.cursorMove || 'move';
    const mCursorTransform = params.cursorTransform || 'pointer';
    const mCanBend = params.canBend || (() => false);
    // world units per canvas pixel at a canvas point: the view's local scale, else the canvas transform's
    const mScaleAt = params.scaleAt || ((cpnt) => (mCanvasTransform && mCanvasTransform.getPixelSize) ? mCanvasTransform.getPixelSize() : 1);
    // the places of the pattern's images: [{id, get, set}] or null
    const mGetImageTransforms = params.getImageTransforms || (() => null);
    const mOnSelect = params.onSelect || null;
    // when true and images exist, Pattern Box is only shown/interactive when explicitly selected
    const mExplicitBoxOnly = !!params.explicitBoxOnly;

    let mOldPointer = null;         // the pointer at the drag's start (world)
    let mLastPointer = null;        // the pointer at the last drag move (world)
    let mStartConfig = null;        // exact snapshot of mConfig at drag start (for Escape revert)
    let mStartPose = null;          // the pose at the drag's start, a Möbius matrix
    let mStartPivot = null;         // the pivot in the world at the drag's start
    let mAnchorGuess = null;        // the pivot's place found for the last pointer position
    let mIsDragging = false;
    let mDragMode = null; // can be 'translate', 'rotateScale', 'pivot', or null
    // the geometries of the group at points (localGeometry), and the group they belong to
    let mGeometryGroup = null;
    const mGeometries = new Map();
    // cached crown copies per image id for symmetry-copy picking (cleared on group change)
    let mCopyGroup = null;
    const mImageCrowns = new Map();
    // the selected image's id, null: none or pattern box (controlled by mBoxSelected when explicitBoxOnly);
    // mSelectedFrame maps clicked copy world -> original world
    let mSelectedId = null;
    let mBoxSelected = !mExplicitBoxOnly;
    let mSelectedFrame = null;
    let mSelectedFrameInv = null;
    let mImageTarget = null;        // the image a drag moves
    let mDragFrame = null;          // clicked copy world -> original image world for the active drag
    let mStartImage = null;         // its place at the drag's start
    let mStartImagePivot = null;    // its image-local pivot at the drag's start (for Escape revert)
    const mImagePivots = new Map(); // image id -> [px, py] in image-local coords ([-1, 1]^2, [0, 0] = center)
    let mClickCycles = false;       // the press was on the selected image: a click selects the next one
    let mDidDrag = false;

    // -- the images of the pattern ----------------------------------------------

    function imageTargets() {
        const list = mGetImageTransforms();
        return Array.isArray(list) ? list : [];
    }

    function findImage(id) {
        if (id === null) return null;
        return imageTargets().find(t => t.id === id) || null;
    }

    function explicitBoxActive() {
        return mExplicitBoxOnly && imageTargets().length > 0;
    }

    function getImagePivot(id) {
        const p = id ? mImagePivots.get(id) : null;
        return p ? [p[0], p[1]] : [0, 0];
    }

    function setImagePivot(id, u) {
        if (!id || !u || !Number.isFinite(u[0]) || !Number.isFinite(u[1])) return;
        if (Math.abs(u[0]) < 1e-12 && Math.abs(u[1]) < 1e-12) {
            mImagePivots.delete(id);
        } else {
            mImagePivots.set(id, [u[0], u[1]]);
        }
    }

    function imagePivotWorld(c, id, frameInv) {
        return applyITransform(frameInv, patternToWorld(imageToPattern(c, getImagePivot(id))));
    }

    /** a point u of the square [-1, 1]^2 in the pattern box, by the image's place c */
    function imageToPattern(c, u) {
        const a = (c.angle || 0) * TORADIANS, s = (c.scale === undefined) ? 1 : c.scale;
        const ca = Math.cos(a), sa = Math.sin(a);
        return [(c.centerX || 0) + s * (ca * u[0] - sa * u[1]), (c.centerY || 0) + s * (sa * u[0] + ca * u[1])];
    }

    /** a point p of the pattern box in the image's square */
    function patternToImage(c, p) {
        const a = (c.angle || 0) * TORADIANS, s = ((c.scale === undefined) ? 1 : c.scale) || 1.e-9;
        const ca = Math.cos(a), sa = Math.sin(a);
        const dx = p[0] - (c.centerX || 0), dy = p[1] - (c.centerY || 0);
        return [(ca * dx + sa * dy) / s, (-sa * dx + ca * dy) / s];
    }

    function insideSquare(u) {
        return u[0] >= -1 && u[0] <= 1 && u[1] >= -1 && u[1] <= 1;
    }

    function currentGroup() {
        const g = (typeof params.getGroup === 'function') ? params.getGroup() : null;
        if (g !== mCopyGroup) {
            mCopyGroup = g;
            mImageCrowns.clear();
            mSelectedFrame = null;
            mSelectedFrameInv = null;
        }
        return g;
    }

    function foldWorldPoint(group, wpnt) {
        if (!group || !wpnt) return null;
        const extract = (res) => {
            if (!res || !res.pnt || !res.transform) return null;
            const word = (res.word !== undefined && res.word !== null)
                ? res.word
                : (res.transform.getWord ? res.transform.getWord() : '');
            return { pnt: [res.pnt.v[0], res.pnt.v[1]], transform: res.transform, word };
        };
        try {
            if (typeof group.getFundDomain === 'function' && typeof group.getSplanes === 'function') {
                const res = extract(fastFoldToITransform(group, iPoint([wpnt[0], wpnt[1]]), { maxIterations: MAX_FOLD_ITERS, lazyPlan: true }));
                if (res) return res;
            }
        } catch (_e) { /* fall through to toFundDomain */ }
        if (typeof group.toFundDomain === 'function') {
            return extract(group.toFundDomain({ pnt: iPoint([wpnt[0], wpnt[1]]), maxIterations: MAX_FOLD_ITERS }));
        }
        return null;
    }

    /** Enabled visualization layers that describe visible copies (topmost first). */
    function shownViews() {
        const layers = (typeof params.getVisLayers === 'function') ? params.getVisLayers() : null;
        if (!Array.isArray(layers) || !layers.length) return [];
        const views = [];
        for (const vl of layers) {
            if (!vl || !vl.enabled || !vl.describeCopies) continue;
            const view = vl.describeCopies();
            if (view && view.opacity > 0) views.push(view);
        }
        return views.reverse();
    }

    function imageWorldBox(c) {
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const u of corners) {
            const w = patternToWorld(imageToPattern(c, u));
            if (w[0] < x0) x0 = w[0];
            if (w[0] > x1) x1 = w[0];
            if (w[1] < y0) y0 = w[1];
            if (w[1] > y1) y1 = w[1];
        }
        return {
            cx:   0.5 * (x0 + x1),
            cy:   0.5 * (y0 + y1),
            half: Math.max(1e-6, 0.5 * Math.max(x1 - x0, y1 - y0)),
        };
    }

    function crownCopiesFor(group, t, c) {
        if (!group || typeof group.toFundDomain !== 'function') return [];
        const box = imageWorldBox(c);
        const key = `${box.cx.toFixed(5)} ${box.cy.toFixed(5)} ${box.half.toFixed(5)}`;
        let entry = mImageCrowns.get(t.id);
        if (!entry || entry.key !== key) {
            let rev = [];
            try {
                rev = CrownCalculator.calculate(
                    group,
                    { centerX: box.cx, centerY: box.cy, scale: box.half, angle: 0 },
                    { gridRadius: COPY_GRID_RADIUS, maxCount: COPY_MAX_TILES },
                );
            } catch (_e) {
                rev = [];
            }
            const copies = rev.slice(0, COPY_MAX_TILES).map(tr => ({ toFD: tr, fromFD: tr.getInverse() }));
            entry = { key, copies };
            mImageCrowns.set(t.id, entry);
        }
        return entry.copies;
    }

    /**
     * All visible image copies (original and symmetry-folded copies) under world point wpnt,
     * front-most first (respecting alpha masks, color-symmetry cosets/masks, crown mode, and
     * depth/tilt sorting when visualization layers describe copies), followed by the pattern
     * box (`{ id: null, frame: null, frameInv: null }`) when inside [-1, 1]^2.
     */
    function copyCandidatesAtWorld(wpnt) {
        if (!wpnt) return [];
        const tpnt = worldToPattern(wpnt);
        const targets = imageTargets();
        const group = currentGroup();
        const views = shownViews();
        const allUnfolded = views.length > 0 && views.every(v => v.unfolded);
        const folded = (!allUnfolded && group && targets.length) ? foldWorldPoint(group, wpnt) : null;
        const sides = (folded && group) ? foldSides(group, folded.word) : null;
        const hits = [];

        const pushUnique = (list, candidate) => {
            if (list.some(h => sameCopy(h, candidate.id, candidate.frame, wpnt))) return;
            list.push(candidate);
        };

        const hitsTargetAt = (t, u) => insideSquare(u) && (!t.hitAlpha || t.hitAlpha(u));
        const anyTargetDepth = targets.some(t =>
            (t.getDepth && t.getDepth() !== 0)
            || (t.hasHeightMap && t.hasHeightMap() && t.getHeightScale && t.getHeightScale() > 0)
        );
        const heightOf = (t, u) => (t.getHeightAt ? t.getHeightAt(u) : 0);

        if (views.length > 0 && targets.length > 0) {
            for (const view of views) {
                const viewHits = [];
                const anyDepth = !!view.tilt || anyTargetDepth;
                for (let i = targets.length - 1; i >= 0; i--) {
                    const t = targets[i];
                    if (!viewListsId(view.entries, t.id)) continue;
                    const opacity = t.getOpacity ? t.getOpacity() : 1;
                    if (!(opacity > 0)) continue;
                    const c = t.get();
                    const baseDepth = t.getDepth ? t.getDepth() : 0;

                    if (view.unfolded || !folded) {
                        if (view.clippedToBox && !insideSquare(tpnt)) continue;
                        const uOrig = patternToImage(c, tpnt);
                        if (hitsTargetAt(t, uOrig)) {
                            const d = (view.tilt ? view.tilt[0] * wpnt[0] + view.tilt[1] * wpnt[1] : 0) + baseDepth + heightOf(t, uOrig);
                            pushUnique(viewHits, {
                                id: t.id, frame: null, frameInv: null,
                                dist2: uOrig[0] * uOrig[0] + uOrig[1] * uOrig[1],
                                depth: d, order: i,
                            });
                        }
                        continue;
                    }

                    const sp = { id: t.id, layerId: t.id, names: [t.id], opacity, slot: 0, word: '' };
                    const allCopies = crownCopiesFor(group, t, c);
                    const copies = view.useCrown === false
                        ? allCopies.filter(cp => !cp.toFD || !cp.toFD.getWord || cp.toFD.getWord() === '')
                        : allCopies;
                    for (const copy of copies) {
                        const qWorld = applyITransform(copy.fromFD, folded.pnt);
                        const u = patternToImage(c, worldToPattern(qWorld));
                        if (!hitsTargetAt(t, u)) continue;
                        const tileWord = (copy.fromFD && copy.fromFD.getWord) ? copy.fromFD.getWord() : '';
                        if (sides && view.spriteCopyColor && view.spriteCopyColor(sides, tileWord, sp) < 0) continue;
                        const rawFrame = composeITransforms(folded.transform, copy.fromFD);
                        const isIdent = isIdentityTransform(rawFrame, wpnt);
                        const frame = isIdent ? null : rawFrame;
                        const d = (view.tilt ? view.tilt[0] * qWorld[0] + view.tilt[1] * qWorld[1] : 0) + baseDepth + heightOf(t, u);
                        pushUnique(viewHits, {
                            id:       t.id,
                            frame,
                            frameInv: frame ? frame.getInverse() : null,
                            dist2:    u[0] * u[0] + u[1] * u[1],
                            depth:    d,
                            order:    i,
                        });
                    }
                }
                viewHits.sort((a, b) => {
                    if (anyDepth && Math.abs(b.depth - a.depth) > 1e-7) return b.depth - a.depth;
                    if (a.order !== b.order) return b.order - a.order;
                    return a.dist2 - b.dist2;
                });
                for (const h of viewHits) pushUnique(hits, h);
            }
        } else {
            const anyDepth = anyTargetDepth;
            for (let i = targets.length - 1; i >= 0; i--) {
                const t = targets[i];
                const opacity = t.getOpacity ? t.getOpacity() : 1;
                if (!(opacity > 0)) continue;
                const c = t.get();
                const baseDepth = t.getDepth ? t.getDepth() : 0;
                const imageHits = [];

                // 1. Original copy (identity frame)
                const uOrig = patternToImage(c, tpnt);
                if (hitsTargetAt(t, uOrig)) {
                    imageHits.push({
                        id:       t.id,
                        frame:    null,
                        frameInv: null,
                        dist2:    uOrig[0] * uOrig[0] + uOrig[1] * uOrig[1],
                        depth:    baseDepth + heightOf(t, uOrig),
                        order:    i,
                    });
                }

                // 2. Any symmetry copy overlapping wpnt via group fold + image crown tiles
                if (folded) {
                    const copies = crownCopiesFor(group, t, c);
                    for (const copy of copies) {
                        const qWorld = applyITransform(copy.fromFD, folded.pnt);
                        const u = patternToImage(c, worldToPattern(qWorld));
                        if (!hitsTargetAt(t, u)) continue;
                        const frame = composeITransforms(folded.transform, copy.fromFD);
                        if (isIdentityTransform(frame, wpnt)) {
                            if (!imageHits.some(h => h.frame === null)) {
                                imageHits.push({
                                    id: t.id, frame: null, frameInv: null,
                                    dist2: u[0] * u[0] + u[1] * u[1],
                                    depth: baseDepth + heightOf(t, u), order: i,
                                });
                            }
                            continue;
                        }
                        if (imageHits.some(h => sameCopy(h, t.id, frame, wpnt))) continue;
                        imageHits.push({
                            id:       t.id,
                            frame,
                            frameInv: frame.getInverse(),
                            dist2:    u[0] * u[0] + u[1] * u[1],
                            depth:    baseDepth + heightOf(t, u),
                            order:    i,
                        });
                    }
                }

                imageHits.sort((a, b) => a.dist2 - b.dist2);
                hits.push(...imageHits);
            }
            if (anyDepth) {
                hits.sort((a, b) => (Math.abs(b.depth - a.depth) > 1e-7 ? b.depth - a.depth : 0) || (b.order - a.order) || (a.dist2 - b.dist2));
            }
        }

        if (insideSquare(tpnt) && (!explicitBoxActive() || mBoxSelected)) {
            hits.push({ id: null, frame: null, frameInv: null, dist2: 0, depth: -Infinity, order: -1 });
        }
        return hits;
    }

    /**
     * the outlines of the shown images in the world (a bent box bends them too):
     * [{id, selected, outline, corners}], perEdge points to an edge from a corner round.
     * When a symmetry copy of an image is selected, its solid frame and corner handles
     * are drawn directly on that clicked copy.
     */
    function getImageOutlines(perEdge = 12) {
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        currentGroup(); // clear stale copy frame if group changed
        const out = [];
        for (const t of imageTargets()) {
            const c = t.get();
            const isSel = (t.id === mSelectedId);
            const build = (frameInv) => {
                const outline = [];
                for (let e = 0; e < 4; e++) {
                    const a = corners[e], b = corners[(e + 1) % 4];
                    for (let i = 0; i < perEdge; i++) {
                        const k = i / perEdge;
                        const w = patternToWorld(imageToPattern(c, [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]));
                        const m = applyITransform(frameInv, w);
                        if (!Number.isFinite(m[0]) || !Number.isFinite(m[1])) return null;
                        outline.push(m);
                    }
                }
                const piv = applyITransform(frameInv, patternToWorld(imageToPattern(c, getImagePivot(t.id))));
                const center = applyITransform(frameInv, patternToWorld(imageToPattern(c, [0, 0])));
                const pivot = (Number.isFinite(piv[0]) && Number.isFinite(piv[1])) ? piv : center;
                return { outline, corners: [0, 1, 2, 3].map(i => outline[i * perEdge]), pivot };
            };
            if (isSel && mSelectedFrameInv) {
                const origGeo = build(null);
                const copyGeo = build(mSelectedFrameInv);
                if (origGeo) out.push({ id: t.id, selected: !copyGeo, ...origGeo });
                if (copyGeo) out.push({ id: t.id, selected: true,     ...copyGeo });
            } else {
                const origGeo = build(null);
                if (origGeo) out.push({ id: t.id, selected: isSel, ...origGeo });
            }
        }
        return out;
    }

    /** the selection: {kind: 'image', id}, {kind: 'pattern'}, or {kind: 'none'} */
    function getSelection() {
        if (findImage(mSelectedId)) return { kind: 'image', id: mSelectedId };
        if (explicitBoxActive() && !mBoxSelected) return { kind: 'none' };
        return { kind: 'pattern' };
    }

    function isCopySelected() {
        return !!(findImage(mSelectedId) && mSelectedFrame);
    }

    function select(id, { frame = null, frameInv = null, box = false, silent = false } = {}) {
        const nextId = (id && findImage(id)) ? id : null;
        const nextBox = nextId ? false : (explicitBoxActive() ? !!box : true);
        const nextFrame = nextId ? frame : null;
        const nextFrameInv = nextId ? (frameInv || (nextFrame ? nextFrame.getInverse() : null)) : null;
        if (nextId === mSelectedId && nextFrame === mSelectedFrame && nextBox === mBoxSelected) return;
        const idChanged = (nextId !== mSelectedId);
        mSelectedId = nextId;
        mBoxSelected = nextBox;
        mSelectedFrame = nextFrame;
        mSelectedFrameInv = nextFrameInv;
        if (!silent && idChanged && mOnSelect) mOnSelect(mSelectedId);
        onChanged();
    }

    function snapAngleDeg(deg) {
        const snapped = Math.round(deg / TURN_STEP_DEG) * TURN_STEP_DEG;
        return ((snapped + 180) % 360 + 360) % 360 - 180;
    }

    function snapPivot(p) {
        const snapAxis = (v) => {
            const clamped = Math.max(-1, Math.min(1, v));
            return Math.round(clamped * 2) / 2;
        };
        return [snapAxis(p[0]), snapAxis(p[1])];
    }

    /** the image moved in the pattern box by the pointer's move (mapped back from clicked copy if any) */
    function applyImageTranslation(currentP, mods = {}) {
        let targetW = currentP;
        if (mods.shiftKey && mOldPointer) {
            const dxW = currentP[0] - mOldPointer[0];
            const dyW = currentP[1] - mOldPointer[1];
            targetW = (Math.abs(dxW) >= Math.abs(dyW))
                ? [currentP[0], mOldPointer[1]]
                : [mOldPointer[0], currentP[1]];
        }
        const a = worldToPattern(applyITransform(mDragFrame, mOldPointer));
        const b = worldToPattern(applyITransform(mDragFrame, targetW));
        if (!Number.isFinite(a[0]) || !Number.isFinite(a[1]) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) return;
        mImageTarget.set({ centerX: (mStartImage.centerX || 0) + b[0] - a[0], centerY: (mStartImage.centerY || 0) + b[1] - a[1] });
    }

    /** the image turned and scaled about its pivot (mapped back from clicked copy if any) */
    function applyImageRotationAndScale(currentP, mods = {}) {
        const pivU = getImagePivot(mImageTarget.id);
        const pivP = imageToPattern(mStartImage, pivU);
        const o = worldToPattern(applyITransform(mDragFrame, mOldPointer));
        const q = worldToPattern(applyITransform(mDragFrame, currentP));
        if (!Number.isFinite(o[0]) || !Number.isFinite(o[1]) || !Number.isFinite(q[0]) || !Number.isFinite(q[1])) return;
        const u = [o[0] - pivP[0], o[1] - pivP[1]], v = [q[0] - pivP[0], q[1] - pivP[1]];
        const ru = Math.hypot(u[0], u[1]), rv = Math.hypot(v[0], v[1]);
        if (ru < 1.e-9 || rv < 1.e-9) return;
        const startAngle = mStartImage.angle || 0;
        const startScale = (mStartImage.scale === undefined) ? 1 : mStartImage.scale;
        const turnOnly = !!mods.shiftKey && !mods.altKey;
        const scaleOnly = !!mods.altKey && !mods.shiftKey;
        let angle = startAngle;
        if (!scaleOnly) {
            const raw = startAngle + TODEGREE * Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]);
            angle = mods.shiftKey ? snapAngleDeg(raw) : (((raw + 180) % 360 + 360) % 360 - 180);
        }
        const scale = turnOnly ? startScale : (startScale * rv / ru);
        if (pivU[0] === 0 && pivU[1] === 0) {
            mImageTarget.set({ angle, scale });
            return;
        }
        const rad = angle * TORADIANS;
        const ca = Math.cos(rad), sa = Math.sin(rad);
        const centerX = pivP[0] - scale * (ca * pivU[0] - sa * pivU[1]);
        const centerY = pivP[1] - scale * (sa * pivU[0] + ca * pivU[1]);
        mImageTarget.set({ centerX, centerY, angle, scale });
    }

    function worldToPattern(wpnt) {
        if (!wpnt) return [0, 0];
        return poseToPattern(mConfig, wpnt);
    }

    function patternToWorld(ppnt) {
        return poseToWorld(mConfig, ppnt);
    }

    /** do the drags move in the geometry of the group: the pattern takes a bent placement and the transform says so */
    function geometric() {
        return mCanBend() && mConfig.geometric !== false;
    }

    /**
     * the geometry of the group at a world point: the group's absolute, or a
     * Kleinian group's maximal disk there; the plane without a group, without
     * a geometry, or when the drags are the plane's
     */
    function geometryAt(w) {
        if (!geometric()) return PLANE;
        const group = (typeof params.getGroup === 'function') ? params.getGroup() : null;
        if (!group) return PLANE;
        if (group !== mGeometryGroup) { mGeometryGroup = group; mGeometries.clear(); }
        const key = w[0] + ' ' + w[1];
        const kept = mGeometries.get(key);
        if (kept) {
            mGeometries.delete(key);
            mGeometries.set(key, kept);
            return kept;
        }
        const g = localGeometry(group, w);
        const out = (g && g.kind !== 'kleinian') ? g : PLANE;
        if (mGeometries.size >= GEOMETRIES_KEPT) mGeometries.delete(mGeometries.keys().next().value);
        mGeometries.set(key, out);
        return out;
    }

    /** the drag's start: the pose and the pivot's place in the world; the image and copy frame a drag moves, if any */
    function startDrag(mode, wpnt, image = null, frame = null) {
        mDragMode = mode;
        mOldPointer = wpnt;
        mLastPointer = wpnt;
        mIsDragging = true;
        mDidDrag = false;
        mImageTarget = image;
        mDragFrame = image ? frame : null;
        mStartImage = image ? { ...image.get() } : null;
        mStartImagePivot = image ? getImagePivot(image.id) : null;
        mStartConfig = {
            centerX: mConfig.centerX,
            centerY: mConfig.centerY,
            scale:   mConfig.scale,
            angle:   mConfig.angle,
            pivotX:  mConfig.pivotX,
            pivotY:  mConfig.pivotY,
            bendX:   mConfig.bendX,
            bendY:   mConfig.bendY,
        };
        mStartPose = poseMatrix(mConfig);
        mStartPivot = patternToWorld([mConfig.pivotX || 0, mConfig.pivotY || 0]);
        mAnchorGuess = null;
    }

    /** the config takes the pose: the motion M after the pose of the drag's start */
    function setPose(M) {
        const cfg = poseConfig(mobiusCompose(M, mStartPose), mConfig);
        if (!cfg) return;
        Object.assign(mConfig, cfg);
    }

    /**
     * the turn and scaling about the pivot: by the pointer's turn about it and
     * its distance ratio, in the canonical chart of the pivot (the plane's
     * similarity about the pivot when the drags are the plane's)
     */
    function applyRotationAndScale(currentP, mods = {}) {
        const geom = geometryAt(mStartPivot);
        const s = canonicalChart(geom, mStartPivot);
        const u = mobiusApply(s, mOldPointer), v = mobiusApply(s, currentP);
        const uu = u[0]*u[0] + u[1]*u[1];
        if (uu < 1.e-18 || Math.hypot(v[0], v[1]) < 1.e-9) return;
        // the factor v/u
        let factor = [(v[0]*u[0] + v[1]*u[1])/uu, (v[1]*u[0] - v[0]*u[1])/uu];
        const turnOnly = !!mods.shiftKey && !mods.altKey;
        const scaleOnly = !!mods.altKey && !mods.shiftKey;
        const r = Math.hypot(factor[0], factor[1]);
        if (scaleOnly) {
            factor = [r, 0];
        } else if (mods.shiftKey) {
            const startAngle = mStartConfig ? (mStartConfig.angle || 0) : 0;
            const deltaDeg = Math.atan2(factor[1], factor[0]) * TODEGREE;
            const snappedTotal = Math.round((startAngle + deltaDeg) / TURN_STEP_DEG) * TURN_STEP_DEG;
            const snappedDelta = (snappedTotal - startAngle) * TORADIANS;
            const mag = turnOnly ? 1 : r;
            factor = [mag * Math.cos(snappedDelta), mag * Math.sin(snappedDelta)];
        }
        setPose(similarityAbout(geom, mStartPivot, factor));
    }

    /** the move of the pose: the pivot its anchor, the grabbed point following the pointer */
    function applyTranslation(currentP, mods = {}) {
        let targetP = currentP;
        if (mods.shiftKey && mOldPointer) {
            const dx = currentP[0] - mOldPointer[0];
            const dy = currentP[1] - mOldPointer[1];
            targetP = (Math.abs(dx) >= Math.abs(dy))
                ? [currentP[0], mOldPointer[1]]
                : [mOldPointer[0], currentP[1]];
        }
        const r = anchoredMoveTo(geometryAt(mStartPivot), mStartPivot, mOldPointer, targetP, geometryAt, mAnchorGuess);
        mAnchorGuess = r.anchor;
        setPose(r.m);
    }

    function applyDragAt(currentPointer, mods) {
        if (mImageTarget) {
            if (mDragMode === 'rotateScale') applyImageRotationAndScale(currentPointer, mods);
            else if (mDragMode === 'pivot') {
                const q = worldToPattern(applyITransform(mDragFrame, currentPointer));
                if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return;
                const u = patternToImage(mStartImage, q);
                setImagePivot(mImageTarget.id, mods.shiftKey ? snapPivot(u) : u);
            } else applyImageTranslation(currentPointer, mods);
        } else if (mDragMode === 'rotateScale') {
            applyRotationAndScale(currentPointer, mods);
        } else if (mDragMode === 'pivot') {
            const p = worldToPattern(currentPointer);
            const pt = mods.shiftKey ? snapPivot(p) : p;
            mConfig.pivotX = pt[0];
            mConfig.pivotY = pt[1];
        } else if (mDragMode === 'translate') {
            applyTranslation(currentPointer, mods);
        }
        onChanged();
    }

    function onChanged() {
        if (mOnChanged) {
            mOnChanged();
        }
    }

    function changePivot(patternPoint) {
        mConfig.pivotX = patternPoint[0];
        mConfig.pivotY = patternPoint[1];
        onChanged();
    }

    /** pixels between the world points a and b at the canvas point cpnt */
    function pxDistance(a, b, cpnt) {
        const s = mScaleAt(cpnt) || 1;
        return sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1])) / s;
    }

    /** canvas pixels per CSS pixel */
    function cssK() {
        return (mOverlay && mOverlay.clientWidth > 0 && mOverlay.width > 0) ? mOverlay.width / mOverlay.clientWidth : 1;
    }

    /** true when pointer is within `tol` pixels of any edge of the Pattern Box outline */
    function isNearPatternBoxEdge(wpnt, cpnt, tol) {
        if (!wpnt || !cpnt) return false;
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        const segs = 8;
        const s = mScaleAt(cpnt) || 1;
        const maxDist = tol * s;
        for (let e = 0; e < 4; e++) {
            const a = corners[e], b = corners[(e + 1) % 4];
            let prev = patternToWorld(a);
            for (let i = 1; i <= segs; i++) {
                const k = i / segs;
                const cur = patternToWorld([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]);
                const vx = cur[0] - prev[0], vy = cur[1] - prev[1];
                const len2 = vx * vx + vy * vy;
                let t = 0;
                if (len2 > 1e-18) {
                    t = Math.max(0, Math.min(1, ((wpnt[0] - prev[0]) * vx + (wpnt[1] - prev[1]) * vy) / len2));
                }
                const dx = wpnt[0] - (prev[0] + t * vx);
                const dy = wpnt[1] - (prev[1] + t * vy);
                if (dx * dx + dy * dy <= maxDist * maxDist) return true;
                prev = cur;
            }
        }
        return false;
    }

    /** the handle under the pointer (its world point wpnt at the canvas point cpnt): edited copy's corners when an image is selected, else pattern box pivot & corners */
    function getInteractionTarget(wpnt, cpnt, isTouch = false) {
        if (!wpnt) return null;
        const tol = isTouch ? Math.max(HANDLE_PX, Math.round(22 * cssK())) : HANDLE_PX;
        const cornersPattern = [
            [-1, 1], [1, 1], [1, -1], [-1, -1]
        ];

        // 1. When an image copy is selected, check its pivot first, then its 4 corners
        //    (the pattern box frame, pivot, and corners are hidden).
        currentGroup();
        const image = findImage(mSelectedId);
        if (image) {
            const c = image.get();
            const cornersW = cornersPattern.map(u => applyITransform(mSelectedFrameInv, patternToWorld(imageToPattern(c, u))));
            const pivU = getImagePivot(image.id);
            const pivW = imagePivotWorld(c, image.id, mSelectedFrameInv);
            if (Number.isFinite(pivW[0]) && Number.isFinite(pivW[1])) {
                let pivTol = tol;
                if (pivU[0] === 0 && pivU[1] === 0) {
                    const minCornerPx = Math.min(...cornersW.map(cw => pxDistance(pivW, cw, cpnt)));
                    if (Number.isFinite(minCornerPx)) pivTol = Math.min(tol, Math.max(5, 0.35 * minCornerPx));
                }
                if (pxDistance(wpnt, pivW, cpnt) <= pivTol) {
                    return { mode: 'pivot', image, frame: mSelectedFrame };
                }
            }
            for (const cw of cornersW) {
                if (pxDistance(wpnt, cw, cpnt) <= tol) {
                    return { mode: 'rotateScale', image, frame: mSelectedFrame };
                }
            }
            return null;
        }

        // 2. If nothing is selected (explicitBoxOnly mode), no Pattern Box handles are active
        if (explicitBoxActive() && !mBoxSelected) {
            return null;
        }

        // 3. Pattern box is selected: check its pivot point first, then its 4 corners
        const pivotWorld = patternToWorld([mConfig.pivotX || 0, mConfig.pivotY || 0]);
        if (pxDistance(wpnt, pivotWorld, cpnt) <= tol) {
            return { mode: 'pivot' };
        }
        for (const p of cornersPattern) {
            if (pxDistance(wpnt, patternToWorld(p), cpnt) <= tol) {
                return { mode: 'rotateScale' };
            }
        }

        return null;
    }

    function checkCloseToPoint(evt) {
        if (!mOverlay || evt.canvasX === undefined || evt.canvasY === undefined) return;
        const target = getInteractionTarget(evt.wpnt, [evt.canvasX, evt.canvasY]);
        if (target) {
            mOverlay.style.cursor = 'pointer';
            return;
        }

        // Check if over the pattern box border or inside any image copy / pattern box
        if (evt.wpnt) {
            const cpnt = [evt.canvasX, evt.canvasY];
            const edgeTol = 6 * cssK();
            if (isNearPatternBoxEdge(evt.wpnt, cpnt, edgeTol) || copyCandidatesAtWorld(evt.wpnt).length) {
                mOverlay.style.cursor = Array.isArray(mCursorTransform) ? mCursorTransform.join(', ') : mCursorTransform;
                return;
            }
        }

        // Default cursor (outside pattern box and handles)
        mOverlay.style.cursor = Array.isArray(mCursorMove) ? mCursorMove.join(', ') : mCursorMove;
    }

    function onPointerDown(evt) {
        if (mIsDragging) return;
        if (evt.pointerType === 'touch' || (evt.buttons & 1)) { // Left-click or touch
            if (evt.wpnt && evt.canvasX !== undefined && evt.canvasY !== undefined) {
                const checkRes = getInteractionTarget(evt.wpnt, [evt.canvasX, evt.canvasY], evt.pointerType === 'touch');
                mClickCycles = false;
                if (checkRes) {
                    if (checkRes.mode === 'pivot' && evt.altKey) {
                        if (checkRes.image) {
                            setImagePivot(checkRes.image.id, [0, 0]);
                            onChanged();
                        } else {
                            changePivot([0, 0]);
                        }
                        evt.preventDefault();
                        evt.isConsumed = true;
                        return;
                    }
                    startDrag(checkRes.mode, evt.wpnt, checkRes.image || null, checkRes.frame || null);
                    evt.preventDefault();
                    evt.isConsumed = true;
                } else {
                    const tpnt = worldToPattern(evt.wpnt);
                    if(DEBUG) console.log(`PatternTransformHandler pointerdown - world coordinates: [${evt.wpnt[0].toFixed(4)}, ${evt.wpnt[1].toFixed(4)}], pattern coordinates: [${tpnt[0].toFixed(4)}, ${tpnt[1].toFixed(4)}]`);
                    if (evt.ctrlKey) {
                        if (findImage(mSelectedId) || !explicitBoxActive() || mBoxSelected) {
                            setPivotWorld(evt.wpnt);
                            evt.preventDefault();
                            evt.isConsumed = true;
                        }
                    } else {
                        // Deterministic selection & dragging:
                        //   1. Pressing the Pattern Box border (even from slightly outside or when an image
                        //      is selected) selects and drags the outer Pattern Box.
                        //   2. Pressing directly on an image selects and drags the topmost visible image
                        //      under the pointer (plain click without dragging cycles overlapping targets).
                        //   3. Pressing empty space inside the Pattern Box selects and drags the Pattern Box.
                        const hits = copyCandidatesAtWorld(evt.wpnt);
                        const sel = getSelection();
                        const cpnt = [evt.canvasX, evt.canvasY];
                        const edgeTol = evt.pointerType === 'touch' ? Math.max(HANDLE_PX, Math.round(16 * cssK())) : 6 * cssK();
                        const onBoxEdge = isNearPatternBoxEdge(evt.wpnt, cpnt, edgeTol);
                        if (onBoxEdge) {
                            mClickCycles = false;
                            if (sel.kind !== 'pattern') {
                                select(null, { frame: null, frameInv: null, box: true });
                            }
                            startDrag('translate', evt.wpnt, null, null);
                            evt.preventDefault();
                            evt.isConsumed = true;
                        } else if (hits.length) {
                            const top = hits[0];
                            const curId = sel.kind === 'image' ? sel.id : (sel.kind === 'pattern' ? null : undefined);
                            const curFrame = (sel.kind === 'image') ? mSelectedFrame : null;
                            const isTopCurrent = (curId !== undefined) && sameCopy(top, curId, curFrame, evt.wpnt);
                            mClickCycles = hits.length > 1 && isTopCurrent;
                            if (!isTopCurrent) {
                                select(top.id, { frame: top.frame, frameInv: top.frameInv, box: top.id === null });
                            }
                            const img = findImage(mSelectedId);
                            startDrag('translate', evt.wpnt, img, img ? mSelectedFrame : null);
                            evt.preventDefault();
                            evt.isConsumed = true;
                        } else {
                            select(null, { box: false });
                        }
                    }
                }
            }
        }
    }

    function setPivotWorld(wpnt) {
        if (!wpnt) return;
        currentGroup();
        const image = findImage(mSelectedId);
        if (image) {
            const q = worldToPattern(applyITransform(mSelectedFrame, wpnt));
            if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) return;
            setImagePivot(image.id, patternToImage(image.get(), q));
            onChanged();
        } else {
            changePivot(worldToPattern(wpnt));
        }
    }

    function resetActivePivot() {
        const image = findImage(mSelectedId);
        if (image) {
            setImagePivot(image.id, [0, 0]);
            onChanged();
        } else {
            changePivot([0, 0]);
        }
    }

    function hasCustomPivot() {
        const image = findImage(mSelectedId);
        if (image) {
            const p = getImagePivot(image.id);
            return !!(p[0] || p[1]);
        }
        return !!(mConfig.pivotX || mConfig.pivotY);
    }

    function endDrag() {
        mImageTarget = null;
        mDragFrame = null;
        mStartImage = null;
        mStartImagePivot = null;
        mStartConfig = null;
        mIsDragging = false;
        mDragMode = null;
        mOldPointer = null;
        mLastPointer = null;
        mStartPose = null;
        mStartPivot = null;
        mAnchorGuess = null;
    }

    /** Cancel an active drag and restore the exact pre-drag transform (Escape / pointercancel). */
    function cancelDrag() {
        if (!mIsDragging) return false;
        const mode = mDragMode;
        const imgTarget = mImageTarget;
        const startImg = mStartImage;
        const startImgPivot = mStartImagePivot;
        const startCfg = mStartConfig;
        mClickCycles = false;
        endDrag();
        if (imgTarget && mode === 'pivot' && startImgPivot) {
            setImagePivot(imgTarget.id, startImgPivot);
        } else if (imgTarget && startImg) {
            imgTarget.set(startImg);
        } else if (startCfg) {
            Object.assign(mConfig, startCfg);
        }
        onChanged();
        return true;
    }

    function onPointerMove(evt) {
        if (mIsDragging && mOldPointer && evt.wpnt) {
            if (evt.pointerType !== 'touch' && !(evt.buttons & 1)) {
                endDrag();
                checkCloseToPoint(evt);
                return;
            }
            const currentPointer = evt.wpnt;

            // a press that has not left its place yet is still a click
            if (!mDidDrag) {
                const cpnt = (evt.canvasX !== undefined) ? [evt.canvasX, evt.canvasY] : null;
                if (cpnt && pxDistance(mOldPointer, currentPointer, cpnt) < CLICK_PX) {
                    evt.preventDefault();
                    evt.isConsumed = true;
                    return;
                }
            }
            mDidDrag = true;
            mClickCycles = false;
            mLastPointer = currentPointer;
            // every move from the drag's start: the drag is path independent
            applyDragAt(currentPointer, { shiftKey: !!evt.shiftKey, altKey: !!evt.altKey });

            evt.preventDefault();
            evt.isConsumed = true;
        } else if (!mIsDragging) {
            checkCloseToPoint(evt);
        }
    }

    function onPointerUp(evt) {
        if (mIsDragging) {
            // a click on the selected copy: cycle to the next overlapping copy/image/box under the pointer
            if (!mDidDrag && mClickCycles && mOldPointer) {
                const hits = copyCandidatesAtWorld(mOldPointer);
                const curId = findImage(mSelectedId) ? mSelectedId : null;
                const curFrame = curId ? mSelectedFrame : null;
                const i = hits.findIndex(h => sameCopy(h, curId, curFrame, mOldPointer));
                if (i >= 0) {
                    const next = hits[(i + 1) % hits.length];
                    select(next.id, { frame: next.frame, frameInv: next.frameInv, box: next.id === null });
                }
            }
            mClickCycles = false;
            endDrag();
            checkCloseToPoint(evt);
            evt.preventDefault();
            evt.isConsumed = true;
        }
    }

    function onPointerLeave(evt) {
        if (!mIsDragging && mOverlay) {
            mOverlay.style.cursor = Array.isArray(mCursorMove) ? mCursorMove.join(', ') : mCursorMove;
        }
    }

    function onDoubleClick(evt) {
        if (!evt.wpnt || evt.canvasX === undefined || evt.canvasY === undefined) return;
        const target = getInteractionTarget(evt.wpnt, [evt.canvasX, evt.canvasY]);
        if (target && target.mode === 'pivot') {
            if (target.image) {
                setImagePivot(target.image.id, [0, 0]);
                onChanged();
            } else {
                changePivot([0, 0]);
            }
            evt.preventDefault();
            evt.isConsumed = true;
        }
    }

    function handleKey(evt) {
        if (!evt) return;
        if (evt.type === 'keydown' && evt.key === 'Escape') {
            if (cancelDrag()) {
                evt.isConsumed = true;
                return;
            }
            if (mSelectedId !== null || (explicitBoxActive() && mBoxSelected)) {
                select(null, { box: false });
                evt.isConsumed = true;
                return;
            }
        }
        // Pressing or releasing Shift / Alt mid-drag updates the active constraint live
        if (mIsDragging && mDidDrag && mLastPointer && (evt.key === 'Shift' || evt.key === 'Alt')) {
            applyDragAt(mLastPointer, { shiftKey: !!evt.shiftKey, altKey: !!evt.altKey });
        }
    }

    function handleEvent(evt) {
        if (evt.type === 'wheel') {
            return;
        }

        switch (evt.type) {
            case 'pointerdown':
                onPointerDown(evt);
                break;

            case 'pointermove':
                onPointerMove(evt);
                break;

            case 'pointerup':
                onPointerUp(evt);
                break;

            case 'pointercancel':
                if (cancelDrag()) {
                    evt.isConsumed = true;
                }
                break;

            case 'pointerleave':
            case 'pointerout':
                onPointerLeave(evt);
                break;

            case 'dblclick':
                onDoubleClick(evt);
                break;
        }
    }

    return {
        handleEvent: handleEvent,
        handleKey:   handleKey,
        cancelDrag:  cancelDrag,
        isDragging:  () => mIsDragging,
        // kept as null stubs for backward compatibility
        getFundDomainTransform: () => null,
        getDoubleClickPoint: () => null,
        getDoubleClickImage: () => null,
        // the pose's maps, for the renderer and the tests
        patternToWorld,
        worldToPattern,
        isGeometric: geometric,
        // the images of the pattern, for the renderer, context menu, and tests
        getSelection,
        isCopySelected,
        getImageOutlines,
        candidatesAtWorld: (wpnt) => {
            const seen = new Set();
            const ids = [];
            for (const h of copyCandidatesAtWorld(wpnt)) {
                if (!seen.has(h.id)) { seen.add(h.id); ids.push(h.id); }
            }
            return ids;
        },
        selectCopyAtWorld: (wpnt, id = null) => {
            const hits = copyCandidatesAtWorld(wpnt);
            const match = (id !== null) ? hits.find(h => h.id === id) : hits[0];
            if (match) {
                select(match.id, { frame: match.frame, frameInv: match.frameInv, box: match.id === null });
                return true;
            }
            return false;
        },
        setPivotWorld,
        resetPivot:        resetActivePivot,
        resetImagePivot:   (id) => { if (id) { setImagePivot(id, [0, 0]); onChanged(); } },
        getImagePivot,
        hasCustomPivot,
        selectNone:        ({ silent = false } = {}) => {
            select(null, { frame: null, frameInv: null, box: false, silent });
        },
        selectPatternBox:  ({ silent = false } = {}) => {
            select(null, { frame: null, frameInv: null, box: true, silent });
        },
        selectImage:       (id, { silent = false } = {}) => {
            const next = (id && findImage(id)) ? id : null;
            // Keep the active symmetry-copy frame when the host echoes back the same id
            if (silent && next === mSelectedId) return;
            select(next, { frame: null, frameInv: null, box: !next && !explicitBoxActive(), silent });
        },
    };
}

export {
    PatternTransformHandler
};
