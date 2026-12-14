/*
  tests/attractors/engine_undo_and_tools.mjs — Unit & integration tests for SymChaos:
    1. All 6 attractors: formula, paramNames, chaotic Randomize/Mutate respecting locks,
       FieldIcons 5-param animation, Mandelbrot 4-mode CPU & GPU parity
    2. IteratedAttractor: legacy preset upgrade via setParamsMap, pointsAA bool & named
       coloringType, playback/convergence/singleStep/runChanged sync
    3. Unified Undo/Redo: Randomize, Mutate, Tone preset (instant rerender), abs<->rel,
       attractor type switching, getToolboxCommands()
    4. Exploration History & Starred Favorites (back/forward/select/star/unstar)
    5. Direct canvas AttractorTransformTool: absolute & relative drags, Shift axis-lock,
       corner scale/rotate (Shift 15° snap, Alt scale-only), Escape cancel, PropertyBar
*/

import assert from 'node:assert/strict';

const storageMap = new Map();
globalThis.localStorage = {
    getItem:    (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem:    (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
};
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    insertBefore() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    firstChild: null,
});
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/apps/attractors/att_wp.html' },
    addEventListener() {},
    removeEventListener() {},
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: () => [fakeEl()],
    head: fakeEl(),
    body: fakeEl(),
    documentElement: fakeEl(),
};

const {
    AttractorsFactory,
    IteratedAttractorCreator,
    MandelbrotTypes,
    ColoringTypes,
} = await import('../../apps/attractors/js/modules.js');

// ═════════════════════════════════════════════════════════════════════════════
//  1. All 7 Attractors: Formulas, Locks, Randomize/Mutate, FieldIcons & Mandelbrot
// ═════════════════════════════════════════════════════════════════════════════
{
    const factory = AttractorsFactory();
    const names = factory.getNames();
    assert.deepEqual(names, ['Clifford', 'DeJong', 'Conradi', 'Field Icons', 'Mandelbrot', 'Tinkerbell', 'Orbifold Field']);

    for (const name of names) {
        const att = factory.getObject(name);
        assert.ok(att.getFormula().length > 5, `${name}: formula missing`);
        const pnames = att.getParamNames();
        assert.ok(pnames.length >= 2, `${name}: paramNames missing`);

        // Lock first param, randomize unlocked params, ensure locked param stays untouched
        const lockedKey = pnames[0];
        const beforeLocked = att.getParams()[lockedKey].getValue();
        const locked = new Set([lockedKey]);
        att.randomize(locked);
        assert.equal(att.getParams()[lockedKey].getValue(), beforeLocked, `${name}: locked param changed during randomize`);

        // Mutate also respects lock
        att.mutate(0.05, locked);
        assert.equal(att.getParams()[lockedKey].getValue(), beforeLocked, `${name}: locked param changed during mutate`);

        // CPU iteration produces finite numbers on defaults
        att.resetDefaults();
        const p0 = { x: 0.15, y: -0.2 };
        const p1 = { x: 0, y: 0 };
        att.cpuIteratePoint(p0, p1);
        assert.ok(Number.isFinite(p1.x) && Number.isFinite(p1.y), `${name}: non-finite CPU iteration`);
    }

    // Field Icons animates all 5 params a..e
    const fi = factory.getObject('Field Icons');
    assert.deepEqual(fi.getParamNames(), ['a', 'b', 'c', 'd', 'e']);
    fi.setParamValues([1.1, -0.5, 0.2, 0.3, 0.4]);
    assert.equal(fi.getParams().a.getValue(), 1.1);
    assert.equal(fi.getParams().c.getValue(), 0.2);
    assert.equal(fi.getParams().d.getValue(), 0.3);
    assert.equal(fi.getParams().e.getValue(), 0.4);

    // Mandelbrot supports named types + legacy integers 0..3 on CPU & GPU uniforms
    const mb = factory.getObject('Mandelbrot');
    mb.getParams().a.setValue(0.5);
    mb.getParams().b.setValue(-0.25);
    mb.getParams().type.setValue(3); // legacy integer -> 'Shift'
    assert.equal(mb.getParams().type.getValue(), 'Shift');
    assert.equal(mb.getUniforms().u_type, 3);
    const out = { x: 0, y: 0 };
    mb.cpuIteratePoint({ x: 1, y: 2 }, out);
    assert.equal(out.x, 1.5);
    assert.equal(out.y, 1.75);

    mb.getParams().type.setValue('Scale');
    assert.equal(mb.getUniforms().u_type, 2);
    mb.cpuIteratePoint({ x: 2, y: 0 }, out);
    assert.equal(out.x, 1.0);
    assert.equal(out.y, -0.5);
    assert.equal(MandelbrotTypes.getNames().length, 4);
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. IteratedAttractor: Legacy Upgrade, Playback, Single Step, Undo/Redo
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = IteratedAttractorCreator.create();
    pat.init(null); // headless init (no WebGL context required for state/undo/tool tests)

    const runEvents = [];
    pat.addEventListener('runChanged', (e) => runEvents.push(!!e.running));

    // Switch to manual mode to assert verbatim legacy iterPerBatch -> iterPerFrame restoration
    pat.setPerfMode('manual');

    // Legacy preset load upgrades top-level coloring, symmetry.iterations, iterPerBatch, histWidth
    pat.setParamsMap({
        attractor: { className: 'CliffordAttractor-class', params: { a: -1.2, b: 1.5, c: -0.9, d: 1.1 } },
        iterations: { startCount: 10, seed: 777, iterPerBatch: 2, batchSize: 10000, maxBatchCount: 50, batchCount: 50 },
        symmetry: { enabled: true, iterations: 7 },
        isRunning: true,
        accumulate: true,
        gamma: 1.8,
        contrast: 1.6,
        brightness: 0.15,
        saturation: 0.4,
        dynamicRange: 0.12,
        invert: true,
        coloringType: 2,
        pointsAA: 1,
        histWidth: 8,
        histCenterX: 1,
        histCenterY: -2,
    }, true);

    const p = pat.getParams();
    assert.equal(p.attType.getValue(), 'Clifford');
    assert.equal(p.attractor.getValue().params.a, -1.2);
    assert.equal(p.coloring.gamma.getValue(), 1.8);
    assert.equal(p.coloring.contrast.getValue(), 1.6);
    assert.equal(p.coloring.invert.getValue(), true);
    assert.equal(p.coloring.coloringType.getValue(), ColoringTypes.normalize(2));
    assert.equal(p.coloring.pointsAA.getValue(), true);
    assert.equal(p.symmetry.maxIter.getValue(), 7);
    assert.equal(p.iterations.iterPerFrame.getValue(), 2);
    assert.equal(p.iterations.batchCount.getValue(), 0, 'batchCount resets to 0 on preset load');
    assert.equal(p.attTrans.absolute.getValue(), false);
    assert.equal(p.attTrans.scale.getValue(), 0.25);
    assert.equal(p.attTrans.centerX.getValue(), -0.25);
    assert.equal(p.attTrans.centerY.getValue(), 0.5);
    assert.equal(pat.canUndo(), false, 'document load must start with clean undo stack');

    // Playback & Single Step
    pat.setRunning(false);
    assert.equal(pat.isRunning(), false);
    pat.setRunning(true);
    assert.equal(pat.isRunning(), true);
    pat.singleStep();
    assert.equal(pat.isRunning(), false, 'singleStep pauses continuous running');
    pat.restart();
    assert.equal(pat.isRunning(), true, 'restart resumes running');
    assert.ok(runEvents.includes(false) && runEvents.includes(true));

    // Undo / Redo across Randomize, Mutate, Tone preset, abs<->rel, and attType
    const aBefore = p.attractor.getValue().params.a;
    pat.randomize();
    assert.equal(pat.canUndo(), true);
    assert.ok(pat.undoLabel().includes('randomize'), `unexpected undo label: ${pat.undoLabel()}`);
    const aAfterRnd = p.attractor.getValue().params.a;

    pat.undo();
    assert.equal(p.attractor.getValue().params.a, aBefore, 'undo must restore pre-randomize params');
    assert.equal(pat.canRedo(), true);

    pat.redo();
    assert.equal(p.attractor.getValue().params.a, aAfterRnd, 'redo must reapply randomized params');

    // Tone preset undo
    const gammaBefore = p.coloring.gamma.getValue();
    pat.applyTonePreset('softPastel');
    assert.equal(p.coloring.gamma.getValue(), 2.4);
    assert.equal(p.coloring.invert.getValue(), false);
    pat.undo();
    assert.equal(p.coloring.gamma.getValue(), gammaBefore);
    assert.equal(p.coloring.invert.getValue(), true);

    // abs <-> rel conversion undo
    const absBefore = p.attTrans.absolute.getValue();
    const cxBefore = p.attTrans.centerX.getValue();
    pat.convertAttTransAbsRel();
    assert.equal(p.attTrans.absolute.getValue(), !absBefore);
    pat.undo();
    assert.equal(p.attTrans.absolute.getValue(), absBefore);
    assert.ok(Math.abs(p.attTrans.centerX.getValue() - cxBefore) < 1e-9);

    // Toolbox commands expose Undo & Redo
    const cmds = pat.getToolboxCommands();
    assert.equal(cmds.length, 2);
    assert.equal(cmds[0].name, 'undo');
    assert.equal(cmds[1].name, 'redo');
    assert.equal(cmds[0].enabled(), true);
    assert.equal(cmds[1].enabled(), true);

    // Exploration History & Starred Favorites
    assert.ok(pat.getHistory().length >= 2);
    assert.equal(pat.canHistoryBack(), true);
    const histIdx = pat.getHistoryIndex();
    assert.equal(pat.historyBack(), true);
    assert.equal(pat.getHistoryIndex(), histIdx - 1);
    assert.equal(pat.canHistoryForward(), true);
    assert.equal(pat.historyForward(), true);
    assert.equal(pat.getHistoryIndex(), histIdx);

    assert.equal(pat.isCurrentStarred(), false);
    assert.equal(pat.toggleStar(), true);
    assert.equal(pat.isCurrentStarred(), true);
    assert.equal(pat.getStarred().length, 1);
    const starId = pat.getStarred()[0].id;
    pat.randomize();
    assert.equal(pat.isCurrentStarred(), false);
    assert.equal(pat.applyStarred(starId), true);
    assert.equal(pat.isCurrentStarred(), true);
    assert.equal(pat.removeStarred(starId), true);
    assert.equal(pat.getStarred().length, 0);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Direct Canvas AttractorTransformTool
// ═════════════════════════════════════════════════════════════════════════════
{
    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    pat.setAttTrans({ absolute: true, centerX: 0, centerY: 0, scale: 0.5, angle: 0 });

    let repaints = 0;
    let propRefresh = 0;
    // Group-relative drag with non-identity group transform (rotate 90°, scale 2, translate (1, 0)):
    // Tg(p) = 2 * R(90°) * (p + (1, 0)) => world (0, 2) maps to group (0, 0), world (-2, 4) maps to group (1, 1)
    let mockGt = { translationX: 0, translationY: 0, rotation: 0, scale: 1 };
    const tool = pat.createUITool({
        canvas: { style: {}, setPointerCapture() {}, releasePointerCapture() {} },
        patternTransform: { transform: (p, out) => { out[0] = p[0] * 2; out[1] = p[1] * 2; } },
        getGroupTransform: () => mockGt,
        view: { toCanvas: (w) => [200 + w[0] * 100, 200 - w[1] * 100] },
        repaint: () => { repaints++; },
        propertiesChanged: () => { propRefresh++; },
    })[0];

    assert.equal(tool.name, 'attractorTransform');
    assert.equal(tool.key, 'A');
    assert.equal(tool.label, 'Attractor');
    assert.ok(tool.getProperties().length >= 5);
    assert.ok(tool.getContextMenu().length >= 5);

    // Clicking outside the [-2, 2]^2 frame (scale 0.5 -> world [-1, 1]^2) must NOT start a drag or consume event
    const outsideEvt = { type: 'pointerdown', button: 0, pointerId: 90, canvasX: 450, canvasY: 200, wpnt: [2.5, 0], wpntExact: true, simPnt: [1.25, 0] };
    tool.handleEvent(outsideEvt);
    assert.equal(outsideEvt.isConsumed, undefined, 'click outside attractor frame must not consume pointerdown');
    tool.handleEvent({ type: 'pointermove', pointerId: 90, canvasX: 500, canvasY: 200, wpnt: [3.0, 0], wpntExact: true, simPnt: [1.5, 0] });
    assert.equal(pat.getAttTransConfig().centerX, 0, 'drag started outside frame must not move attractor');

    // Clicking empty space off-sphere (wpntExact === false, even if rim-clamped wpnt is inside frame) must NOT drag
    const offSphereEvt = { type: 'pointerdown', button: 0, pointerId: 91, canvasX: 50, canvasY: 50, wpnt: [0.2, 0.2], wpntExact: false, simPnt: [0.1, 0.1] };
    tool.handleEvent(offSphereEvt);
    assert.equal(offSphereEvt.isConsumed, undefined, 'off-sphere empty space click must not consume pointerdown');
    tool.handleEvent({ type: 'pointermove', pointerId: 91, canvasX: 80, canvasY: 50, wpnt: [0.5, 0.2], wpntExact: false, simPnt: [0.25, 0.1] });
    assert.equal(pat.getAttTransConfig().centerX, 0, 'off-sphere drag must not move attractor');

    // Body drag in group-relative mode (identity Tg) with Shift axis lock
    tool.handleEvent({ type: 'pointerdown', button: 0, pointerId: 1, canvasX: 200, canvasY: 200, wpnt: [0, 0], simPnt: [0, 0] });
    tool.handleEvent({ type: 'pointermove', pointerId: 1, shiftKey: true, canvasX: 260, canvasY: 190, wpnt: [0.6, 0.1], simPnt: [0.3, 0.05] });
    assert.ok(Math.abs(pat.getAttTransConfig().centerX - 0.6) < 1e-6);
    assert.equal(pat.getAttTransConfig().centerY, 0, 'Shift drag must axis-lock Y to 0');

    // Escape cancels drag back to start
    tool.handleKey({ type: 'keydown', code: 'Escape' });
    assert.equal(pat.getAttTransConfig().centerX, 0);
    assert.equal(pat.getAttTransConfig().centerY, 0);

    // Body drag under rotated/scaled group transform Tg: world delta (0, 2) => group delta (1, 0)
    mockGt = { translationX: 0, translationY: 0, rotation: 90, scale: 2 };
    tool.handleEvent({ type: 'pointerdown', button: 0, pointerId: 11, canvasX: 200, canvasY: 200, wpnt: [0, 0], simPnt: [0, 0] });
    tool.handleEvent({ type: 'pointermove', pointerId: 11, canvasX: 200, canvasY: 0, wpnt: [0, 2], simPnt: [0, 0] });
    tool.handleEvent({ type: 'pointerup', pointerId: 11 });
    assert.ok(Math.abs(pat.getAttTransConfig().centerX - 1.0) < 1e-6, 'group-relative drag must inverse-transform world delta by Tg');
    assert.ok(Math.abs(pat.getAttTransConfig().centerY) < 1e-6);
    mockGt = { translationX: 0, translationY: 0, rotation: 0, scale: 1 };
    pat.setAttTrans({ centerX: 0, centerY: 0, scale: 0.5, angle: 0 });

    // Corner drag: corner 1 is (+2, -2) * 0.5 = (+1, -1) -> canvas (300, 300)
    tool.handleEvent({ type: 'pointerdown', button: 0, pointerId: 2, canvasX: 300, canvasY: 300, wpnt: [1, -1], simPnt: [0.5, -0.5] });
    // Drag with Alt (scale only) to double distance (2, -2)
    tool.handleEvent({ type: 'pointermove', pointerId: 2, altKey: true, canvasX: 400, canvasY: 400, wpnt: [2, -2], simPnt: [1, -1] });
    assert.ok(Math.abs(pat.getAttTransConfig().scale - 1.0) < 1e-6, 'Alt corner drag must scale cleanly');
    assert.equal(pat.getAttTransConfig().angle, 0, 'Alt corner drag must preserve angle');

    // Drag with Shift (15° rotate only)
    tool.handleEvent({ type: 'pointermove', pointerId: 2, shiftKey: true, canvasX: 300, canvasY: 100, wpnt: [1, 1], simPnt: [0.5, 0.5] });
    assert.ok(Math.abs(pat.getAttTransConfig().scale - 0.5) < 1e-6, 'Shift corner drag must preserve start scale');
    assert.ok(Math.abs(pat.getAttTransConfig().angle - 90) < 1e-6, 'Shift corner drag must snap angle to 90°');
    tool.handleEvent({ type: 'pointerup', pointerId: 2 });

    // Legacy manual relative mode (autoFitBox: false, absolute: false) drags use e.simPnt
    pat.setAttTrans({ autoFitBox: false, absolute: false, centerX: 0, centerY: 0, scale: 0.5, angle: 0 });
    tool.handleEvent({ type: 'pointerdown', button: 0, pointerId: 3, canvasX: 200, canvasY: 200, wpnt: [0, 0], simPnt: [0, 0] });
    tool.handleEvent({ type: 'pointermove', pointerId: 3, canvasX: 250, canvasY: 200, wpnt: [0.5, 0], simPnt: [0.25, -0.1] });
    tool.handleEvent({ type: 'pointerup', pointerId: 3 });
    assert.ok(Math.abs(pat.getAttTransConfig().centerX - 0.25) < 1e-6, 'manual relative mode must drag in simPnt space');
    assert.ok(Math.abs(pat.getAttTransConfig().centerY - (-0.1)) < 1e-6);
    assert.ok(repaints > 0 && propRefresh > 0);
}

console.log('engine_undo_and_tools: ALL PASSED');
