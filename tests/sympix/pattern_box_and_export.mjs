/*
  tests/sympix/pattern_box_and_export.mjs — Phase 4 verification for SymPix:
    1. PatternTransformHandler: Escape revert (box + image), pointercancel revert,
       Escape deselect image -> box, Shift axis-lock translate, Shift 15° turn-only,
       Alt scale-only, Shift pivot snap, live mid-drag modifier toggle, dblclick cleanup
    2. PatternBoxTool: target-aware PropertyBar (Pattern Box vs PatternImageArray images),
       dynamic choice options, Flip X/Y toggles, bidirectional selection sync,
       and right-click getContextMenu actions
    3. Selectable buffer resolution & setExportScale on PatternImage, PatternImageArray,
       TextureFile, and computeExportResolution limits
*/

import assert from 'node:assert/strict';

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const listeners = new Map();
const fakeEl = (tag = 'div') => {
    const children = [];
    const el = {
        tagName: String(tag).toUpperCase(),
        style: {},
        children,
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild(ch) { children.push(ch); return ch; },
        insertBefore(ch) { children.unshift(ch); return ch; },
        append(...nodes) { children.push(...nodes); },
        replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
        insertAdjacentHTML() {},
        remove() {},
        addEventListener() {},
        removeEventListener() {},
        setAttribute() {},
        removeAttribute() {},
        blur() {},
        firstChild: null,
        firstElementChild: null,
        value: '',
        textContent: '',
    };
    return el;
};
const fakeHead = fakeEl('head');
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    innerWidth: 1280,
    localStorage: globalThis.localStorage,
    location: { search: '', hash: '', pathname: '/apps/sympix/sympix_wp.html' },
    addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
        for (const fn of listeners.get(evt.type) || []) fn(evt);
    },
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: (tag) => (tag === 'head' ? [fakeHead] : []),
    head: fakeHead,
    body: fakeEl('body'),
};
globalThis.Image = class FakeImage {
    addEventListener(type, fn) { if (type === 'load') this._onLoad = fn; }
    removeEventListener() {}
    set src(v) { this._src = v; if (this._onLoad) queueMicrotask(() => this._onLoad()); }
    get src() { return this._src; }
};

const {
    PatternImage,
    PatternImageArray,
    computeExportResolution,
    GroupMakerFactory,
} = await import('../../apps/sympix/js/modules.js');
const { PatternTransformHandler } = await import('../../lib/symhublib/PatternTransformHandler.js');
const { PatternTransformRenderer } = await import('../../lib/symhublib/PatternTransformRenderer.js');
const { PatternBoxTool } = await import('../../lib/symhublib/tools/PatternBoxTool.js');
const { createPropertyBar } = await import('../../lib/uilib/PropertyBar.js');

const approx = (a, b, eps = 1e-6, msg = '') => {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b} ± ${eps}, got ${a}`);
};

const makeEvt = (type, wpnt, extra = {}) => ({
    type,
    wpnt,
    canvasX: wpnt[0] * 100,
    canvasY: wpnt[1] * 100,
    buttons: type === 'pointerup' ? 0 : 1,
    pointerType: 'mouse',
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    preventDefault() {},
    stopPropagation() {},
    ...extra,
});

// ═════════════════════════════════════════════════════════════════════════════
//  1. PatternTransformHandler: Escape revert, Shift/Alt constraints, dblclick
// ═════════════════════════════════════════════════════════════════════════════
{
    const cfg = { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false };
    let imgState = { centerX: 0.2, centerY: 0.1, scale: 0.5, angle: 10 };
    const imgTarget = {
        id: 'img1',
        get: () => ({ ...imgState }),
        set: (t) => { imgState = { ...imgState, ...t }; },
    };
    const selectedLog = [];
    const handler = PatternTransformHandler({
        config: cfg,
        onChanged: () => {},
        scaleAt: () => 0.01, // 1 world unit = 100 px (HANDLE_PX = 12 => 0.12 world units)
        getImageTransforms: () => [imgTarget],
        onSelect: (id) => selectedLog.push(id),
    });

    // 1a. Pattern Box translate + Shift axis lock + Escape revert
    handler.handleEvent(makeEvt('pointerdown', [-0.6, -0.6])); // inside box, outside img1
    assert.equal(handler.isDragging(), true);
    // Horizontal dominant with Shift => Y stays 0
    handler.handleEvent(makeEvt('pointermove', [0.2, -0.3], { shiftKey: true }));
    approx(cfg.centerX, 0.8, 1e-5, 'Shift axis-lock X');
    approx(cfg.centerY, 0,   1e-5, 'Shift axis-lock locks Y to 0');

    // Escape reverts Pattern Box drag cleanly
    const esc = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(esc);
    assert.equal(esc.isConsumed, true);
    assert.equal(handler.isDragging(), false);
    approx(cfg.centerX, 0, 1e-9, 'Escape restored centerX');
    approx(cfg.centerY, 0, 1e-9, 'Escape restored centerY');

    // 1b. Pattern Box corner rotateScale: Shift = 15° turn only, Alt = scale only
    // Corner at [1, 1] (45° from pivot [0,0], radius sqrt(2))
    handler.handleEvent(makeEvt('pointerdown', [1, 1]));
    // Move to angle ~68° (delta ~23° -> snaps total angle from 0° to 15° or 30°; 23° rounds to 15° or 30° -> 23/15 = 1.533 -> 30°!)
    const rBig = 2.5;
    const rad = (45 + 23) * Math.PI / 180;
    handler.handleEvent(makeEvt('pointermove', [rBig * Math.cos(rad), rBig * Math.sin(rad)], { shiftKey: true }));
    approx(cfg.angle, 30, 1e-4, 'Shift snaps box angle to 15° step');
    approx(cfg.scale, 1,  1e-4, 'Shift locks box scale');

    // Live modifier switch mid-drag to Alt (scale only, angle locked to 0)
    handler.handleKey({ type: 'keydown', key: 'Alt', shiftKey: false, altKey: true });
    approx(cfg.angle, 0, 1e-4, 'Alt locks box angle to start angle');
    approx(cfg.scale, rBig / Math.SQRT2, 1e-4, 'Alt updates box scale only');

    // pointercancel reverts drag cleanly
    handler.handleEvent(makeEvt('pointercancel', [1, 1]));
    assert.equal(handler.isDragging(), false);
    approx(cfg.angle, 0, 1e-9);
    approx(cfg.scale, 1, 1e-9);

    // 1c. Pivot drag with Shift snaps to 0.5 grid; double-click on pivot resets to [0, 0]
    handler.handleEvent(makeEvt('pointerdown', [0, 0])); // on pivot
    handler.handleEvent(makeEvt('pointermove', [0.62, -0.88], { shiftKey: true }));
    approx(cfg.pivotX, 0.5, 1e-6, 'Shift snaps pivotX to 0.5');
    approx(cfg.pivotY, -1.0, 1e-6, 'Shift snaps pivotY to -1.0');
    handler.handleEvent(makeEvt('pointerup', [0.62, -0.88]));

    // Double-click away from pivot: does NOT leave debug markers
    handler.handleEvent(makeEvt('dblclick', [-0.7, 0.7]));
    assert.equal(handler.getDoubleClickPoint(), null);
    assert.equal(handler.getFundDomainTransform(), null);
    approx(cfg.pivotX, 0.5, 1e-6, 'dblclick elsewhere keeps pivot');

    // Double-click ON pivot resets pivot to [0, 0]
    handler.handleEvent(makeEvt('dblclick', [0.5, -1.0]));
    approx(cfg.pivotX, 0, 1e-6, 'dblclick on pivot resets pivotX');
    approx(cfg.pivotY, 0, 1e-6, 'dblclick on pivot resets pivotY');

    // 1d. Image translate + Shift axis lock + Escape revert + image pivot + Escape deselect
    handler.selectImage('img1');
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'img1' });
    // Grab slightly off the center pivot [0.2, 0.1] to translate img1
    handler.handleEvent(makeEvt('pointerdown', [0.35, 0.1])); // inside img1, away from center pivot
    handler.handleEvent(makeEvt('pointermove', [0.40, 0.6], { shiftKey: true })); // vertical dominant
    approx(imgState.centerX, 0.2, 1e-5, 'Shift locks image X on vertical drag');
    approx(imgState.centerY, 0.6, 1e-5, 'Shift moves image Y on vertical drag');

    // Escape during image drag reverts image transform, keeps selection
    const escImg = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(escImg);
    assert.equal(escImg.isConsumed, true);
    approx(imgState.centerX, 0.2, 1e-9);
    approx(imgState.centerY, 0.1, 1e-9);
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'img1' });

    // Image pivot: drag with Shift snap, Escape revert, Ctrl+click, rotate+scale about off-center pivot, Alt/dblclick reset
    assert.deepEqual(handler.getImagePivot('img1'), [0, 0]);
    handler.handleEvent(makeEvt('pointerdown', [0.2, 0.1])); // right on img1's pivot
    handler.handleEvent(makeEvt('pointermove', [-0.35, -0.45], { shiftKey: true })); // snaps to [-1, -1]
    approx(handler.getImagePivot('img1')[0], -1, 1e-6, 'Shift snaps image pivot X to -1');
    approx(handler.getImagePivot('img1')[1], -1, 1e-6, 'Shift snaps image pivot Y to -1');
    // Escape cancels pivot drag back to [0, 0]
    handler.handleKey({ type: 'keydown', key: 'Escape', isConsumed: false });
    assert.deepEqual(handler.getImagePivot('img1'), [0, 0], 'Escape reverts image pivot drag');

    // Set image pivot at bottom-left corner [-1, -1] via drag + release, then rotate+scale via opposite corner [1, 1]
    imgState = { centerX: 0.2, centerY: 0.1, scale: 0.5, angle: 0 };
    handler.handleEvent(makeEvt('pointerdown', [0.2, 0.1])); // center pivot
    handler.handleEvent(makeEvt('pointermove', [-0.3, -0.4], { shiftKey: true })); // corner [-1, -1] at (-0.3, -0.4)
    handler.handleEvent(makeEvt('pointerup', [-0.3, -0.4]));
    assert.deepEqual(handler.getImagePivot('img1'), [-1, -1], 'image pivot committed at corner [-1, -1]');
    assert.equal(handler.hasCustomPivot(), true);

    // Opposite corner [1, 1] is at (0.7, 0.6); drag it to (0.7, -0.4) -> 45° CW rotation about (-0.3, -0.4), distance 1.0 vs sqrt(2)
    handler.handleEvent(makeEvt('pointerdown', [0.7, 0.6]));
    handler.handleEvent(makeEvt('pointermove', [0.7, -0.4]));
    handler.handleEvent(makeEvt('pointerup', [0.7, -0.4]));
    const pivAfter = handler.getImageOutlines(4).find(o => o.selected).pivot;
    approx(pivAfter[0], -0.3, 1e-5, 'image pivot X stayed pinned during rotate/scale');
    approx(pivAfter[1], -0.4, 1e-5, 'image pivot Y stayed pinned during rotate/scale');
    const c1After = handler.getImageOutlines(4).find(o => o.selected).corners[1]; // corner [1, 1]
    approx(c1After[0], 0.7, 1e-5, 'grabbed corner X followed pointer about off-center pivot');
    approx(c1After[1], -0.4, 1e-5, 'grabbed corner Y followed pointer about off-center pivot');

    // Alt+click on image pivot resets it to [0, 0]
    handler.handleEvent(makeEvt('pointerdown', [-0.3, -0.4], { altKey: true }));
    assert.deepEqual(handler.getImagePivot('img1'), [0, 0], 'Alt+click resets image pivot');
    assert.equal(handler.hasCustomPivot(), false);

    // Ctrl+click sets image pivot, double-click on pivot resets it
    handler.handleEvent(makeEvt('pointerdown', [0.0, 0.0], { ctrlKey: true }));
    assert.equal(handler.hasCustomPivot(), true, 'Ctrl+click sets image pivot');
    const customPivW = handler.getImageOutlines(4).find(o => o.selected).pivot;
    approx(customPivW[0], 0, 1e-5, 'Ctrl+click placed image pivot X at clicked point');
    approx(customPivW[1], 0, 1e-5, 'Ctrl+click placed image pivot Y at clicked point');
    handler.handleEvent(makeEvt('dblclick', customPivW));
    assert.deepEqual(handler.getImagePivot('img1'), [0, 0], 'double-click on image pivot resets it');

    // Second Escape (not dragging) deselects image back to Pattern Box
    const escDesel = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(escDesel);
    assert.equal(escDesel.isConsumed, true);
    assert.deepEqual(handler.getSelection(), { kind: 'pattern' });
}

// ═════════════════════════════════════════════════════════════════════════════
//  1b. Selecting & dragging ANY symmetry copy (mirror, far, hyperbolic, color, alpha)
// ═════════════════════════════════════════════════════════════════════════════
{
    const { iPoint } = await import('../../lib/invlib/invlib.js');

    // Real wallpaper group *442 (square fundamental domain with mirror walls)
    const gmf = GroupMakerFactory({ defaultName: 'Wallpaper' });
    const gm = gmf.getObject('Wallpaper');
    const wpParams = gm.getParams();
    if (wpParams.type) wpParams.type.setValue('*442');
    const group = gm.getGroup();
    assert.ok(group && typeof group.toFundDomain === 'function', 'real *442 group created');

    // Pick a point strictly inside the actual fundamental domain of *442
    // and reflect it across a domain mirror to get an exact mirror-reflected copy
    const revTrs = group.getReverseITransforms();
    assert.ok(revTrs.length > 0, '*442 has domain generators');
    const fdSplanes = group.getFundDomain();
    // Sample a point inside the FD by folding (0.17, 0.09)
    const seedFold = group.toFundDomain({ pnt: iPoint([0.17, 0.09]), maxIterations: 200 });
    const origCenter = [seedFold.pnt.v[0], seedFold.pnt.v[1]];

    const cfg = { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false };
    let imgState = { centerX: origCenter[0], centerY: origCenter[1], scale: 0.08, angle: 0 };
    const imgTarget = {
        id: 'motif',
        get: () => ({ ...imgState }),
        set: (t) => { imgState = { ...imgState, ...t }; },
    };

    let handler = null;
    handler = PatternTransformHandler({
        config: cfg,
        onChanged: () => {},
        scaleAt: () => 0.005, // 200 px per world unit
        getGroup: () => group,
        getImageTransforms: () => [imgTarget],
        // Simulate SymRenderer echoing selectionChanged back to PatternBoxTool
        onSelect: (id) => { if (handler) handler.selectImage(id, { silent: true }); },
    });

    // Compute exact mirror-reflected copy center across the first domain generator
    const gen0Inv = revTrs[0].getInverse();
    const mPnt = gen0Inv.transform(iPoint(origCenter));
    const mirrorCopyPt = [mPnt.v[0], mPnt.v[1]];
    assert.ok(Math.hypot(mirrorCopyPt[0] - origCenter[0], mirrorCopyPt[1] - origCenter[1]) > 1e-3, 'mirror copy differs from original');

    const cands = handler.candidatesAtWorld(mirrorCopyPt);
    assert.ok(cands.includes('motif'), 'hits mirror-reflected copy of motif');

    // Simulate StudioUI initial state where motif is selected (original copy)
    handler.selectImage('motif');
    assert.equal(handler.isCopySelected(), false, 'original copy selected initially');

    // Press & drag that mirror-reflected copy immediately switches highlight to that copy
    handler.handleEvent(makeEvt('pointerdown', mirrorCopyPt, { canvasX: mirrorCopyPt[0] * 200, canvasY: mirrorCopyPt[1] * 200 }));
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'motif' }, 'keeps motif selected on mirror copy');
    assert.equal(handler.isCopySelected(), true, 'switches to mirror copy and preserves copy selection after host echo');

    // Outlines draw the selected highlight box directly over the mirror copy
    const outlines = handler.getImageOutlines(4);
    const selOutline = outlines.find(o => o.selected);
    assert.ok(selOutline, 'selected outline exists');
    const meanX = selOutline.corners.reduce((s, p) => s + p[0], 0) / 4;
    const meanY = selOutline.corners.reduce((s, p) => s + p[1], 0) / 4;
    approx(meanX, mirrorCopyPt[0], 1e-3, 'selected highlight box X matches clicked mirror copy');
    approx(meanY, mirrorCopyPt[1], 1e-3, 'selected highlight box Y matches clicked mirror copy');

    // PatternTransformRenderer renders ONLY the edited copy's frame + pivot + 4 corners (no extra Pattern Box)
    const renderer = PatternTransformRenderer({ config: cfg, handler });
    const copyOverlay = renderer.getOverlayGeometry();
    assert.equal(copyOverlay.polylines.length, 1, 'only the currently edited copy frame is drawn');
    assert.equal(copyOverlay.points.filter(p => p.kind === 'cross').length, 2, 'edited copy pivot crosshair is drawn');
    assert.equal(copyOverlay.points.filter(p => p.kind === 'disc').length, 12, '4 corner handles (8 discs) + pivot ring/dot (4 discs)');
    const copyPiv = selOutline.pivot;
    approx(copyPiv[0], mirrorCopyPt[0], 1e-3, 'edited copy pivot X is on the clicked mirror copy');
    approx(copyPiv[1], mirrorCopyPt[1], 1e-3, 'edited copy pivot Y is on the clicked mirror copy');

    // Drag the mirror copy by (+0.04, +0.02) in world coordinates; check that the mirror
    // image of the moved original center lands right at mirrorCopyPt + (0.04, 0.02)!
    const draggedPt = [mirrorCopyPt[0] + 0.04, mirrorCopyPt[1] + 0.02];
    handler.handleEvent(makeEvt('pointermove', draggedPt, { canvasX: draggedPt[0] * 200, canvasY: draggedPt[1] * 200 }));
    const movedCopy = gen0Inv.transform(iPoint([imgState.centerX, imgState.centerY]));
    approx(movedCopy.v[0], draggedPt[0], 1e-3, 'mirror copy center X tracks cursor 1:1');
    approx(movedCopy.v[1], draggedPt[1], 1e-3, 'mirror copy center Y tracks cursor 1:1');
    handler.handleEvent(makeEvt('pointerup', draggedPt, { canvasX: draggedPt[0] * 200, canvasY: draggedPt[1] * 200 }));

    // Grab a corner handle of the selected mirror copy and scale 2x (Alt = scale only)
    const updatedOutlines = handler.getImageOutlines(4);
    const copyCorner = updatedOutlines.find(o => o.selected).corners[0];
    const scaleBefore = imgState.scale;
    handler.handleEvent(makeEvt('pointerdown', copyCorner, { canvasX: copyCorner[0] * 200, canvasY: copyCorner[1] * 200 }));
    const pulled = [draggedPt[0] + 2 * (copyCorner[0] - draggedPt[0]), draggedPt[1] + 2 * (copyCorner[1] - draggedPt[1])];
    handler.handleEvent(makeEvt('pointermove', pulled, { canvasX: pulled[0] * 200, canvasY: pulled[1] * 200, altKey: true }));
    approx(imgState.scale, scaleBefore * 2, 1e-3, 'corner drag on mirror copy scales motif 2x');
    // Escape reverts the copy corner drag cleanly
    const escCopy = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(escCopy);
    assert.equal(escCopy.isConsumed, true);
    approx(imgState.scale, scaleBefore, 1e-6, 'Escape reverts mirror-copy corner drag');

    // Move the mirror copy's pivot to one of its corners, then rotate/scale from the opposite corner:
    // the mirror copy's pivot must stay pinned on screen and the grabbed corner must follow the cursor!
    const mirOutBefore = handler.getImageOutlines(4).find(o => o.selected);
    const mirAnchorCorner = mirOutBefore.corners[2]; // corner [1, -1]
    const mirOppCorner = mirOutBefore.corners[0];    // corner [-1, 1]
    handler.setPivotWorld(mirAnchorCorner);
    const mirGoal = [mirOppCorner[0] + 0.03, mirOppCorner[1] + 0.02];
    handler.handleEvent(makeEvt('pointerdown', mirOppCorner, { canvasX: mirOppCorner[0] * 200, canvasY: mirOppCorner[1] * 200 }));
    handler.handleEvent(makeEvt('pointermove', mirGoal, { canvasX: mirGoal[0] * 200, canvasY: mirGoal[1] * 200 }));
    handler.handleEvent(makeEvt('pointerup', mirGoal, { canvasX: mirGoal[0] * 200, canvasY: mirGoal[1] * 200 }));
    const mirOutAfter = handler.getImageOutlines(4).find(o => o.selected);
    approx(mirOutAfter.pivot[0], mirAnchorCorner[0], 1e-4, 'mirror copy pivot X stays pinned during rotate/scale');
    approx(mirOutAfter.pivot[1], mirAnchorCorner[1], 1e-4, 'mirror copy pivot Y stays pinned during rotate/scale');
    approx(mirOutAfter.corners[0][0], mirGoal[0], 1e-4, 'mirror copy grabbed corner X tracks cursor about off-center pivot');
    approx(mirOutAfter.corners[0][1], mirGoal[1], 1e-4, 'mirror copy grabbed corner Y tracks cursor about off-center pivot');
    handler.resetPivot();

    // Deselect back to Pattern Box, then press & drag a FAR copy OUTSIDE [-1, 1]^2
    handler.selectImage(null);
    assert.deepEqual(handler.getSelection(), { kind: 'pattern' });
    // Pick a far point outside [-1, 1]^2, fold it to the FD, and apply its inverse to imgState's center
    // so farPt is guaranteed to be an exact symmetry copy of imgState outside [-1, 1]^2.
    const probeFar = group.toFundDomain({ pnt: iPoint([2.35, 1.65]), maxIterations: 200 });
    const farFromFD = probeFar.transform.getInverse();
    const farRes = farFromFD.transform(iPoint([imgState.centerX, imgState.centerY]));
    const farPt = [farRes.v[0], farRes.v[1]];
    assert.ok(Math.max(Math.abs(farPt[0]), Math.abs(farPt[1])) > 1.05, 'found far copy outside pattern box');
    assert.ok(handler.candidatesAtWorld(farPt).includes('motif'), 'hits far symmetry copy outside pattern box');
    handler.handleEvent(makeEvt('pointerdown', farPt, { canvasX: farPt[0] * 200, canvasY: farPt[1] * 200 }));
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'motif' }, 'dragging far copy from Pattern Box selects motif immediately');
    assert.equal(handler.isCopySelected(), true, 'far copy selected');
    handler.handleEvent(makeEvt('pointerup', farPt, { canvasX: farPt[0] * 200, canvasY: farPt[1] * 200 }));

    // Hyperbolic KLM group (2, 3, 7): select & drag a hyperbolic copy inside the Poincaré disk
    const hypMaker = GroupMakerFactory({ defaultName: 'KLM' }).getObject('KLM');
    const hypGroup = hypMaker.getGroup();
    const hypRev = hypGroup.getReverseITransforms();
    const hypSeed = hypGroup.toFundDomain({ pnt: iPoint([0.08, 0.04]), maxIterations: 200 });
    const hypOrig = [hypSeed.pnt.v[0], hypSeed.pnt.v[1]];
    let hypState = { centerX: hypOrig[0], centerY: hypOrig[1], scale: 0.06, angle: 0 };
    const hypImg = { id: 'hyp', get: () => ({ ...hypState }), set: (t) => { hypState = { ...hypState, ...t }; } };
    const hypHandler = PatternTransformHandler({
        config: { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false },
        onChanged: () => {},
        scaleAt: () => 0.002,
        getGroup: () => hypGroup,
        getImageTransforms: () => [hypImg],
    });
    hypHandler.selectImage('hyp');
    const hypGenInv = hypRev[hypRev.length - 1].getInverse();
    const hypCopyRes = hypGenInv.transform(iPoint(hypOrig));
    const hypCopyPt = [hypCopyRes.v[0], hypCopyRes.v[1]];
    assert.ok(hypHandler.candidatesAtWorld(hypCopyPt).includes('hyp'), 'hits hyperbolic symmetry copy');
    hypHandler.handleEvent(makeEvt('pointerdown', hypCopyPt, { canvasX: hypCopyPt[0] * 500, canvasY: hypCopyPt[1] * 500 }));
    assert.equal(hypHandler.isCopySelected(), true, 'selects hyperbolic copy');
    const hypGoal = [hypCopyPt[0] + 0.015, hypCopyPt[1] - 0.01];
    hypHandler.handleEvent(makeEvt('pointermove', hypGoal, { canvasX: hypGoal[0] * 500, canvasY: hypGoal[1] * 500 }));
    const hypMoved = hypGenInv.transform(iPoint([hypState.centerX, hypState.centerY]));
    approx(hypMoved.v[0], hypGoal[0], 1e-3, 'hyperbolic copy X tracks cursor 1:1');
    approx(hypMoved.v[1], hypGoal[1], 1e-3, 'hyperbolic copy Y tracks cursor 1:1');
    hypHandler.handleEvent(makeEvt('pointerup', hypGoal, { canvasX: hypGoal[0] * 500, canvasY: hypGoal[1] * 500 }));

    // Color-symmetry & alpha-mask click-through picking:
    // Two overlapping sprites at exact same position; coset 0 shows im1, coset 1 shows im2,
    // and top sprite with transparent alpha lets clicks pass through to opaque sprite behind.
    const alphaTop = {
        id: 'top',
        get: () => ({ centerX: 0, centerY: 0, scale: 0.5, angle: 0 }),
        set: () => {},
        hitAlpha: (u) => u[0] > 0, // left half transparent, right half opaque
    };
    const alphaBot = {
        id: 'bot',
        get: () => ({ centerX: 0, centerY: 0, scale: 0.5, angle: 0 }),
        set: () => {},
        hitAlpha: () => true,
    };
    const alphaHandler = PatternTransformHandler({
        config: { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false },
        onChanged: () => {},
        scaleAt: () => 0.01,
        getImageTransforms: () => [alphaBot, alphaTop],
    });
    assert.equal(alphaHandler.candidatesAtWorld([0.2, 0])[0], 'top', 'opaque region hits top sprite');
    assert.equal(alphaHandler.candidatesAtWorld([-0.2, 0])[0], 'bot', 'transparent region clicks through to bottom sprite');

    // Color-symmetry view: im1 shown only on even fold parity (coset 0), im2 on odd (coset 1).
    // Place both motifs strictly inside the *442 triangle FD (x >= 0, y >= 0, x + y <= 0.25).
    const fdPt = [0.08, 0.05];
    const fdMirRes = gen0Inv.transform(iPoint(fdPt));
    const fdMirPt = [fdMirRes.v[0], fdMirRes.v[1]];
    const colorLayer = {
        enabled: true,
        describeCopies: () => ({
            sprites: true,
            entries: [['im1'], ['im2']],
            opacity: 1,
            useCrown: true,
            tilt: null,
            spriteCopyColor: (sides, tileWord, sp) => {
                const parity = (sides.length + (tileWord ? tileWord.length : 0)) % 2;
                if (sp.id === 'im1') return parity === 0 ? 0 : -1;
                if (sp.id === 'im2') return parity === 1 ? 1 : -1;
                return -1;
            },
        }),
    };
    const colorTargets = [
        { id: 'im1', get: () => ({ centerX: fdPt[0], centerY: fdPt[1], scale: 0.025, angle: 0 }), set: () => {} },
        { id: 'im2', get: () => ({ centerX: fdPt[0], centerY: fdPt[1], scale: 0.025, angle: 0 }), set: () => {} },
    ];
    const colorHandler = PatternTransformHandler({
        config: { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false },
        onChanged: () => {},
        scaleAt: () => 0.005,
        getGroup: () => group,
        getVisLayers: () => [colorLayer],
        getImageTransforms: () => colorTargets,
    });
    assert.equal(colorHandler.candidatesAtWorld(fdPt)[0], 'im1', 'color symmetry FD (coset 0) picks im1');
    assert.equal(colorHandler.candidatesAtWorld(fdMirPt)[0], 'im2', 'color symmetry mirror tile (coset 1) picks im2');

    // explicitBoxOnly (SymPix behavior): clicking empty space (even inside [-1, 1]^2)
    // clears selection to 'none' with ZERO boxes drawn — Pattern Box only appears if explicitly selected.
    let expState = { centerX: 0.4, centerY: 0.4, scale: 0.15, angle: 0 };
    const expImg = { id: 'sprite1', get: () => ({ ...expState }), set: (t) => { expState = { ...expState, ...t }; } };
    const expCfg = { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: false };
    const expHandler = PatternTransformHandler({
        config: expCfg,
        onChanged: () => {},
        scaleAt: () => 0.01,
        getImageTransforms: () => [expImg],
        explicitBoxOnly: true,
    });
    const expRenderer = PatternTransformRenderer({ config: expCfg, handler: expHandler });
    assert.deepEqual(expHandler.getSelection(), { kind: 'none' }, 'starts with no box drawn in explicitBoxOnly mode');
    assert.equal(expRenderer.getOverlayGeometry().polylines.length, 0, 'no Pattern Box drawn when nothing selected');
    assert.equal(expRenderer.getOverlayGeometry().points.length, 0, 'no handles drawn when nothing selected');

    // Click inside sprite -> selects sprite and shows only its frame + pivot + corners
    expHandler.handleEvent(makeEvt('pointerdown', [0.45, 0.4]));
    expHandler.handleEvent(makeEvt('pointerup', [0.45, 0.4]));
    assert.deepEqual(expHandler.getSelection(), { kind: 'image', id: 'sprite1' });
    assert.equal(expRenderer.getOverlayGeometry().polylines.length, 1);

    // Click empty space INSIDE [-1, 1]^2 (away from sprite) -> clears to 'none', NO Pattern Box, unconsumed for pan
    const emptyInside = makeEvt('pointerdown', [-0.6, -0.6]);
    expHandler.handleEvent(emptyInside);
    assert.deepEqual(expHandler.getSelection(), { kind: 'none' }, 'empty click inside [-1,1]^2 deselects without showing Pattern Box');
    assert.equal(emptyInside.isConsumed, undefined, 'empty click is left unconsumed so navigator can pan');
    assert.equal(expRenderer.getOverlayGeometry().polylines.length, 0, 'Pattern Box NOT displayed after clicking empty space');

    // Click empty space OUTSIDE [-1, 1]^2 -> also keeps 'none' and NO Pattern Box
    expHandler.selectImage('sprite1');
    const emptyOutside = makeEvt('pointerdown', [2.5, 2.5]);
    expHandler.handleEvent(emptyOutside);
    assert.deepEqual(expHandler.getSelection(), { kind: 'none' }, 'empty click outside [-1,1]^2 clears to none');
    assert.equal(expRenderer.getOverlayGeometry().polylines.length, 0, 'Pattern Box NOT displayed');

    // Dragging a sprite directly from 'none' immediately selects & moves it
    expHandler.handleEvent(makeEvt('pointerdown', [0.45, 0.4]));
    expHandler.handleEvent(makeEvt('pointermove', [0.55, 0.4]));
    expHandler.handleEvent(makeEvt('pointerup', [0.55, 0.4]));
    assert.deepEqual(expHandler.getSelection(), { kind: 'image', id: 'sprite1' });
    approx(expState.centerX, 0.5, 1e-5, 'sprite dragged directly from none selection');

    // Explicitly selecting Pattern Box displays it; Escape hides it again
    expHandler.selectPatternBox();
    assert.deepEqual(expHandler.getSelection(), { kind: 'pattern' });
    assert.equal(expRenderer.getOverlayGeometry().polylines.length, 1, 'explicit Pattern Box selection displays its frame');
    expHandler.handleKey({ type: 'keydown', key: 'Escape', isConsumed: false });
    assert.deepEqual(expHandler.getSelection(), { kind: 'none' }, 'Escape hides explicitly selected Pattern Box');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. PatternBoxTool: target-aware PropertyBar, dynamic choice, context menu
// ═════════════════════════════════════════════════════════════════════════════
{
    const arr = PatternImageArray();
    arr.getParams();
    const id0 = arr.getImages()[0].getId();
    const id1 = arr.getImages()[1].getId();

    const ptc = { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0.2, pivotY: 0, bendX: 0.1, bendY: 0, geometric: true };
    const hostListeners = new Map();
    let changedCount = 0;
    const host = {
        canvas: { overlay: fakeEl('canvas') },
        canvasTransform: { getPixelSize: () => 0.01 },
        view: {
            toWorld: ([cx, cy]) => ({ pnt: [cx / 100, cy / 100], exact: true }),
            scaleAt: () => 0.01,
        },
        getGroup: () => null,
        addEventListener(type, fn) {
            if (!hostListeners.has(type)) hostListeners.set(type, []);
            hostListeners.get(type).push(fn);
        },
        patternBox: {
            getConfig: () => ptc,
            changed: () => { changedCount++; },
            canBend: () => true,
            imageTransforms: () => arr.getImageTransforms(),
            getSelectedImage: () => arr.getSelectedId(),
            onSelectImage: (id) => arr.setSelectedId(id),
        },
    };
    const fireHost = (type, payload) => (hostListeners.get(type) || []).forEach(fn => fn(payload));
    arr.addEventListener('selectionChanged', (e) => fireHost('patternSelectionChanged', { id: e.id }));

    const tool = PatternBoxTool(host, { skin: { icons: {}, images: {}, cursors: {} } });
    tool.setActive(true);

    const props = tool.getProperties();
    const targetCtrl = props.find(c => c.kind === 'choice');
    const centreGroup = props.find(c => c.kind === 'group' && c.title === 'centre');
    const sizeGroup = props.find(c => c.kind === 'group' && c.title === 'size and turn');
    const xCtrl = centreGroup.controls.find(c => c.key === 'centerX');
    const scaleCtrl = sizeGroup.controls.find(c => c.key === 'scale');
    const geomCtrl = props.find(c => c.kind === 'toggle' && c.title.includes('geometry'));
    const flipXCtrl = props.find(c => c.kind === 'toggle' && c.title.includes('horizontally'));
    const flipYCtrl = props.find(c => c.kind === 'toggle' && c.title.includes('vertically'));

    assert.equal(targetCtrl.visible(), true);
    // With no pre-selected image, PatternBoxTool starts at 'none' (no Pattern Box popup)
    assert.equal(targetCtrl.get(), '__none__');
    assert.deepEqual(targetCtrl.options().map(o => o.value), ['__none__', '', id0, id1]);
    assert.equal(centreGroup.visible(), false);
    assert.equal(geomCtrl.visible(), false);
    assert.equal(flipXCtrl.visible(), false);

    // Explicitly choosing Pattern Box activates Pattern Box controls
    targetCtrl.set('');
    assert.equal(targetCtrl.get(), '');
    assert.deepEqual(targetCtrl.options().map(o => o.value), ['', id0, id1]);
    assert.equal(centreGroup.visible(), true);
    assert.equal(geomCtrl.visible(), true);
    assert.equal(flipXCtrl.visible(), false);
    xCtrl.set(0.45);
    approx(ptc.centerX, 0.45, 1e-9);
    approx(arr.getImages()[0].getTransform().centerX, 0, 1e-9);

    // Switch target to id0 via PropertyBar dropdown
    targetCtrl.set(id0);
    assert.equal(arr.getSelectedId(), id0);
    assert.equal(geomCtrl.visible(), false);
    assert.equal(flipXCtrl.visible(), true);
    assert.equal(flipYCtrl.visible(), true);

    xCtrl.set(-0.3);
    scaleCtrl.set(1.5);
    approx(arr.getImages()[0].getTransform().centerX, -0.3, 1e-9);
    approx(arr.getImages()[0].getTransform().scale, 1.5, 1e-9);
    approx(ptc.centerX, 0.45, 1e-9, 'editing image leaves Pattern Box untouched');

    // Flip X toggle edits image flipX
    assert.equal(flipXCtrl.get(), false);
    flipXCtrl.set(true);
    assert.equal(flipXCtrl.get(), true);
    assert.equal(arr.getImages()[0].getParams().transform.flipX.getValue(), true);

    // Bidirectional sync from LayerList -> PatternBoxTool
    arr.setSelectedId(id1);
    fireHost('patternSelectionChanged', { id: id1 });
    assert.equal(targetCtrl.get(), id1);

    // Dynamic choice options update when image is renamed (verified via PropertyBar too)
    arr.renameImage(1, 'petal');
    assert.deepEqual(targetCtrl.options().map(o => o.label), ['Pattern Box', id0, 'petal']);

    const barContainer = fakeEl('div');
    const bar = createPropertyBar({ container: barContainer, hint: false });
    bar.setControls([targetCtrl]);
    const selectEl = barContainer.children[0].children[0].children[0].children[1];
    assert.equal(selectEl.tagName, 'SELECT');
    assert.equal(selectEl.children.length, 3);
    arr.addImage();
    bar.refresh();
    assert.equal(selectEl.children.length, 4, 'PropertyBar dynamic choice updates on refresh()');

    // Right-click context menu over canvas
    const menuItems = tool.getContextMenu({ canvasX: 0, canvasY: 0 });
    const labels = menuItems.filter(it => !it.separator).map(it => it.label);
    assert.ok(labels.includes('Select Pattern Box'));
    assert.ok(labels.includes('Set pivot here'));
    assert.ok(labels.includes('Reset bend'));
    assert.ok(labels.includes('Reset pattern box'));

    // Invoking Reset bend clears bendX/bendY
    const resetBendItem = menuItems.find(it => it.label === 'Reset bend');
    resetBendItem.action();
    approx(ptc.bendX, 0, 1e-9);
    approx(ptc.bendY, 0, 1e-9);

    // Invoking Reset pattern box resets box transform
    const resetBoxItem = menuItems.find(it => it.label === 'Reset pattern box');
    resetBoxItem.action();
    approx(ptc.centerX, 0, 1e-9);
    approx(ptc.pivotX, 0, 1e-9);
    assert.ok(changedCount > 0);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Selectable buffer resolution & setExportScale
// ═════════════════════════════════════════════════════════════════════════════
{
    // Pure export resolution math
    assert.equal(computeExportResolution(1024, 1), 1024);
    assert.equal(computeExportResolution(1024, 2, { maxSide: 4096, count: 1 }), 2048);
    assert.equal(computeExportResolution(1024, 8, { maxSide: 4096, count: 1 }), 4096, 'respects GPU maxSide');
    assert.equal(computeExportResolution(1024, 4, { maxSide: 4096, count: 8, budget: 128 * 1024 * 1024 }), 2048, 'clamps cleanly by memory budget');
    assert.equal(computeExportResolution(1024, 4, { maxSide: 8192, count: 16, budget: 32 * 1024 * 1024 }), 1024,
        'never shrinks below nominal when budget is tight');

    // Standalone PatternImage resolution & export scaling
    const img = PatternImage();
    assert.deepEqual(img.getBufferSizes(), { resolution: 1024, textureSize: 512 });

    img.getParams().resolution.setValue('2048');
    assert.equal(img.getBufferSizes().resolution, 2048);

    // Legacy preset without resolution restores default 1024
    img.setParamsMap({ centerX: 0.1 }, true);
    assert.equal(img.getBufferSizes().resolution, 1024);

    // setExportScale(2) upscales both FBO resolution and TextureFile upload size, restores on 1
    img.setExportScale(2, { maxSide: 4096 });
    assert.deepEqual(img.getBufferSizes(), { resolution: 2048, textureSize: 1024 });

    img.setExportScale(1);
    assert.deepEqual(img.getBufferSizes(), { resolution: 1024, textureSize: 512 });

    // PatternImageArray forwards setExportScale to all children & restores
    const arr = PatternImageArray();
    arr.getParams();
    assert.equal(arr.getBufferSizes().length, 2);
    assert.ok(arr.getBufferSizes().every(s => s.resolution === 1024 && s.textureSize === 512));

    arr.setExportScale(3);
    assert.ok(arr.getBufferSizes().every(s => s.resolution === 3072 && s.textureSize === 1536));

    arr.setExportScale(1);
    assert.ok(arr.getBufferSizes().every(s => s.resolution === 1024 && s.textureSize === 512));
}

console.log('pattern_box_and_export: OK');
