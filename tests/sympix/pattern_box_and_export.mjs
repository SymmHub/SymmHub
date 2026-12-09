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
} = await import('../../apps/sympix/js/modules.js');
const { PatternTransformHandler } = await import('../../lib/symhublib/PatternTransformHandler.js');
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

    // 1d. Image translate + Shift axis lock + Escape revert + Escape deselect
    handler.selectImage('img1');
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'img1' });
    handler.handleEvent(makeEvt('pointerdown', [0.2, 0.1])); // inside img1
    handler.handleEvent(makeEvt('pointermove', [0.25, 0.6], { shiftKey: true })); // vertical dominant
    approx(imgState.centerX, 0.2, 1e-5, 'Shift locks image X on vertical drag');
    approx(imgState.centerY, 0.6, 1e-5, 'Shift moves image Y on vertical drag');

    // Escape during image drag reverts image transform, keeps selection
    const escImg = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(escImg);
    assert.equal(escImg.isConsumed, true);
    approx(imgState.centerX, 0.2, 1e-9);
    approx(imgState.centerY, 0.1, 1e-9);
    assert.deepEqual(handler.getSelection(), { kind: 'image', id: 'img1' });

    // Second Escape (not dragging) deselects image back to Pattern Box
    const escDesel = { type: 'keydown', key: 'Escape', isConsumed: false };
    handler.handleKey(escDesel);
    assert.equal(escDesel.isConsumed, true);
    assert.deepEqual(handler.getSelection(), { kind: 'pattern' });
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
    assert.deepEqual(targetCtrl.options().map(o => o.value), ['', id0, id1]);

    // Initially targeting Pattern Box
    assert.equal(targetCtrl.get(), '');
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
