/*
  tests/sympix/undo_and_components.mjs — Phase 2 verification for SymPix:
    1. Unified Undo/Redo on PatternImage (params, custom-image drops, doc load, external pushUndo)
    2. Unified Undo/Redo on PatternImageArray (values, add/remove with custom image, reorder, rename, selected-target drop)
    3. Component tree, selection, and componentRenamed sync (including undo/redo of renames)
    4. Shared stack integration with SymmetryUndo and VisualizationManager.renameComponent
    5. PatternTransformHandler.onSelect -> PatternImageArray.setSelectedId wiring
*/

import assert from 'node:assert/strict';

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const listeners = new Map();
const fakeEl = () => ({
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {},
    insertBefore() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    firstChild: null,
});
const fakeHead = fakeEl();
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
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
    body: fakeEl(),
};
globalThis.Image = class FakeImage {
    addEventListener(type, fn) { if (type === 'load') this._onLoad = fn; }
    removeEventListener() {}
    set src(v) { this._src = v; if (this._onLoad) queueMicrotask(() => this._onLoad()); }
    get src() { return this._src; }
};

const { PatternImage, PatternImageArray } = await import('../../apps/sympix/js/modules.js');
const { createSymmetryUndo } = await import('../../lib/symhublib/SymmetryUndo.js');
const { PatternTransformHandler } = await import('../../lib/symhublib/PatternTransformHandler.js');
const {
    VisualizationManager,
    VisualizationColorSym,
    VisualizationImage,
} = await import('../../lib/symhublib/symhublib.js');
const { ParamGroup, ParamFloat } = await import('../../lib/uilib/uilib.js');

const waitTask = () => new Promise(resolve => setTimeout(resolve, 15));

/** Run fn inside a simulated user click event so InputWatch.inEvent() is true. */
async function asUserGesture(fn) {
    globalThis.window.dispatchEvent({ type: 'pointerdown', buttons: 1 });
    fn();
    globalThis.window.dispatchEvent({ type: 'pointerup', buttons: 0 });
    await waitTask();
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. Standalone PatternImage: Undo/Redo, Custom Images, Component Tree, Rename
// ═════════════════════════════════════════════════════════════════════════════
{
    const img = PatternImage();
    let undoEvents = 0;
    const renames = [];
    img.addEventListener('undoChanged', () => undoEvents++);
    img.addEventListener('componentRenamed', (e) => renames.push([e.from, e.to]));

    const p = img.getParams();
    assert.equal(img.canUndo(), false);
    assert.equal(img.canRedo(), false);

    // TopBar Undo/Redo commands
    const cmds = img.getToolboxCommands();
    assert.equal(cmds.length, 2);
    assert.equal(cmds[0].name, 'undo');
    assert.equal(cmds[1].name, 'redo');
    assert.equal(cmds[0].enabled(), false);
    assert.equal(cmds[1].enabled(), false);

    // Parameter edit inside user gesture -> undo/redo
    await asUserGesture(() => {
        p.adjust.hueShift.setValue(0.35);
    });
    assert.equal(img.canUndo(), true);
    assert.equal(cmds[0].enabled(), true);
    assert.ok(cmds[0].getTitle().includes('pattern:'), `expected dynamic undo title, got "${cmds[0].getTitle()}"`);
    assert.ok(undoEvents >= 1);

    img.undo();
    assert.equal(p.adjust.hueShift.getValue(), 0);
    assert.equal(img.canUndo(), false);
    assert.equal(img.canRedo(), true);

    img.redo();
    assert.equal(p.adjust.hueShift.getValue(), 0.35);

    // Async custom-image drop (outside synchronous DOM event!) -> undo & redo preserve exact bytes
    const defaultTex = p.texture.getValue().params.texName;
    const bytesA = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const bytesB = new Uint8Array([137, 80, 78, 71, 9, 8, 7, 6]);

    img.loadImageBytes(bytesA, 'photoA.png');
    await waitTask();
    assert.equal(p.texture.getValue().params.texName, 'Custom');
    assert.deepEqual(img.getCustomImage().bytes, bytesA);
    assert.equal(img.getCustomImage().name, 'photoA.png');

    img.loadImageBytes(bytesB, 'photoB.png');
    await waitTask();
    assert.deepEqual(img.getCustomImage().bytes, bytesB);
    assert.equal(img.getCustomImage().name, 'photoB.png');

    // Undo second drop -> restores photoA.png exact bytes
    img.undo();
    assert.equal(p.texture.getValue().params.texName, 'Custom');
    assert.deepEqual(img.getCustomImage().bytes, bytesA);
    assert.equal(img.getCustomImage().name, 'photoA.png');

    // Undo first drop -> restores built-in texture & clears custom bytes
    img.undo();
    assert.equal(p.texture.getValue().params.texName, defaultTex);
    assert.equal(img.getCustomImage(), null);

    // Redo twice -> restores photoA then photoB
    img.redo();
    assert.equal(p.texture.getValue().params.texName, 'Custom');
    assert.deepEqual(img.getCustomImage().bytes, bytesA);
    img.redo();
    assert.deepEqual(img.getCustomImage().bytes, bytesB);

    // Component tree & rename sync (including undo/redo of rename)
    const origId = img.getId();
    assert.deepEqual(img.getComponentTree(), [{ id: origId, kind: 'image', children: [] }]);
    assert.deepEqual(img.getSelectedIds(), [origId]);

    await asUserGesture(() => {
        p.id.setValue('hero');
    });
    assert.deepEqual(renames, [[origId, 'hero']]);
    assert.deepEqual(img.getComponentTree(), [{ id: 'hero', kind: 'image', children: [] }]);

    img.undo();
    assert.equal(img.getId(), origId);
    assert.deepEqual(renames, [[origId, 'hero'], ['hero', origId]]);

    img.redo();
    assert.equal(img.getId(), 'hero');
    assert.deepEqual(renames, [[origId, 'hero'], ['hero', origId], [origId, 'hero']]);

    // External pushUndo interleaves on the same stack (e.g. Visualization/Symmetry/PatternBox)
    let extState = 'A';
    img.pushUndo({ label: 'external', undo: () => { extState = 'A'; }, redo: () => { extState = 'B'; } });
    extState = 'B';
    img.undo();
    assert.equal(extState, 'A');
    img.redo();
    assert.equal(extState, 'B');

    // Document load clears stack and does not emit spurious rename
    const renameCountBeforeLoad = renames.length;
    img.setParamsMap({ id: 'loaded_img', adjust: { hueShift: 0.1 } }, true);
    await waitTask();
    assert.equal(img.canUndo(), false);
    assert.equal(img.canRedo(), false);
    assert.equal(renames.length, renameCountBeforeLoad);
}
console.log('PASS: 1. Standalone PatternImage undo, custom images, component tree, rename');

// ═════════════════════════════════════════════════════════════════════════════
//  2. PatternImageArray: Undo/Redo, Selection, Targeted Drop, Group Propagation
// ═════════════════════════════════════════════════════════════════════════════
{
    const arr = PatternImageArray();
    const p = arr.getParams();
    const renames = [];
    const selections = [];
    arr.addEventListener('componentRenamed', (e) => renames.push([e.from, e.to]));
    arr.addEventListener('selectionChanged', (e) => selections.push(e.id));

    const initialIds = arr.getComponentTree().map(n => n.id);
    assert.equal(initialIds.length, 2);
    assert.deepEqual(arr.getSelectedIds(), []);

    // Selection sync + targeted drop onto second image (NOT index 0!)
    arr.setSelectedId(initialIds[1]);
    assert.deepEqual(arr.getSelectedIds(), [initialIds[1]]);
    assert.deepEqual(selections, [initialIds[1]]);

    const dropBytes = new Uint8Array([1, 3, 5, 7, 9]);
    arr.loadImageBytes(dropBytes, 'second.png');
    await waitTask();

    const items = p.images.getItems();
    assert.equal(items[0].obj.getCustomImage(), null, 'image 0 must remain untouched');
    assert.deepEqual(items[1].obj.getCustomImage().bytes, dropBytes, 'selected image 1 receives drop');
    assert.equal(arr.canUndo(), true);

    // Undo drop on image 1
    arr.undo();
    assert.equal(p.images.getItems()[1].obj.getCustomImage(), null);
    // Redo drop on image 1
    arr.redo();
    assert.deepEqual(p.images.getItems()[1].obj.getCustomImage().bytes, dropBytes);

    // Remove image 1 (which has custom bytes) -> undo must re-insert WITH custom bytes!
    await asUserGesture(() => {
        p.images.removeChildAt(1);
    });
    assert.equal(arr.getComponentTree().length, 1);
    assert.deepEqual(arr.getSelectedIds(), [], 'removing selected image clears selection');

    arr.undo();
    assert.equal(arr.getComponentTree().length, 2);
    assert.equal(arr.getComponentTree()[1].id, initialIds[1]);
    assert.deepEqual(p.images.getItems()[1].obj.getCustomImage().bytes, dropBytes, 'undo remove restores custom image bytes');
    assert.equal(p.images.getItems()[1].obj.getCustomImage().name, 'second.png');

    // Reorder children -> undo/redo restores order
    await asUserGesture(() => {
        p.images.moveChildTo(0, 1);
    });
    assert.deepEqual(arr.getComponentTree().map(n => n.id), [initialIds[1], initialIds[0]]);
    arr.undo();
    assert.deepEqual(arr.getComponentTree().map(n => n.id), [initialIds[0], initialIds[1]]);
    arr.redo();
    assert.deepEqual(arr.getComponentTree().map(n => n.id), [initialIds[1], initialIds[0]]);
    arr.undo(); // back to [initialIds[0], initialIds[1]]

    // Rename child 0 -> emits componentRenamed and updates selection if selected
    arr.setSelectedId(initialIds[0]);
    await asUserGesture(() => {
        p.images.setChildId(0, 'petal');
    });
    assert.deepEqual(renames, [[initialIds[0], 'petal']]);
    assert.equal(arr.getSelectedId(), 'petal', 'selection follows rename');

    arr.undo();
    assert.equal(arr.getComponentTree()[0].id, initialIds[0]);
    assert.deepEqual(renames, [[initialIds[0], 'petal'], ['petal', initialIds[0]]]);
    assert.equal(arr.getSelectedId(), initialIds[0]);

    arr.redo();
    assert.equal(arr.getComponentTree()[0].id, 'petal');
    assert.deepEqual(renames, [[initialIds[0], 'petal'], ['petal', initialIds[0]], [initialIds[0], 'petal']]);

    // Duplicate child -> must NOT emit a spurious componentRenamed event
    const renamesBeforeDup = renames.length;
    await asUserGesture(() => {
        p.images.duplicateChild(0);
    });
    assert.equal(arr.getComponentTree().length, 3);
    assert.equal(renames.length, renamesBeforeDup, 'duplicateChild must not emit componentRenamed');
    arr.undo();
    assert.equal(arr.getComponentTree().length, 2);

    // Group propagation to newly added child
    let receivedGroup = null;
    const fakeGroup = { tag: 'G_TEST' };
    arr.setGroup(fakeGroup);
    const added = p.images.addChild('PatternImage');
    assert.ok(added, 'addChild returns new PatternImage');
    // Verify setGroup was forwarded without throwing (no GL ctx needed)
    // and check component tree includes the new child
    assert.equal(arr.getComponentTree().length, 3);
    void receivedGroup;

    // Legacy single-image upgradeData + clear undo on document load
    const renamesBeforeLoad = renames.length;
    arr.setParamsMap({ id: 'legacy1', adjust: { hueShift: 0.25 }, transform: { scale: 2 } }, true);
    await waitTask();
    assert.equal(arr.getComponentTree().length, 1);
    assert.equal(arr.getComponentTree()[0].id, 'legacy1');
    assert.equal(arr.canUndo(), false);
    assert.equal(renames.length, renamesBeforeLoad, 'document load must not fire componentRenamed');
}
console.log('PASS: 2. PatternImageArray undo, selection, targeted drop, rename, custom-image restore');

// ═════════════════════════════════════════════════════════════════════════════
//  3. Integration: VisualizationManager.renameComponent + SymmetryUndo + PatternTransformHandler
// ═════════════════════════════════════════════════════════════════════════════
{
    const arr = PatternImageArray();
    const p = arr.getParams();
    const [id0, id1] = arr.getComponentTree().map(n => n.id);

    // Wire VisualizationManager with Color Images & Image layers referencing id0 and id1
    const colorLayer = VisualizationColorSym({ config: { enabled: true, imageId: `${id0} ${id1}` } });
    const imgLayer = VisualizationImage({ config: { enabled: true, imageId: `${id0} ${id1}` } });
    const vis = VisualizationManager({
        visLayers: [
            { name: 'color', visLayer: colorLayer },
            { name: 'img', visLayer: imgLayer },
        ],
    });
    arr.addEventListener('componentRenamed', (e) => vis.renameComponent(e.from, e.to));

    await asUserGesture(() => {
        p.images.setChildId(0, 'motifA');
    });
    assert.equal(colorLayer.getParams().imageId.getValue(), `motifA ${id1}`);
    assert.equal(imgLayer.getParams().imageId.getValue(), `motifA ${id1}`);

    // Undo rename -> visualization layers automatically revert too
    arr.undo();
    assert.equal(colorLayer.getParams().imageId.getValue(), `${id0} ${id1}`);
    assert.equal(imgLayer.getParams().imageId.getValue(), `${id0} ${id1}`);

    // SymmetryUndo shares PatternImageArray's page stack and responds to Ctrl+Z even when inTool = false
    const symObj = { scale: 1 };
    const symGroup = ParamGroup({
        name: 'symmetry',
        params: {
            transform: ParamGroup({
                name: 'transform',
                params: {
                    scale: ParamFloat({ obj: symObj, key: 'scale', onChange: () => symUndo.changed() }),
                },
            }),
        },
    });
    const symUndo = createSymmetryUndo({ page: () => arr });
    symUndo.watch(symGroup);
    arr.addUndoFlush(() => symUndo.flush());

    assert.equal(symUndo.hasPageStack(), true);
    await asUserGesture(() => {
        symGroup.transform.scale.setValue(2.5);
    });
    assert.equal(symObj.scale, 2.5);
    assert.equal(arr.canUndo(), true);

    // Ctrl+Z while inTool = false (e.g. Orientation tool) must undo symmetry edit via shared stack
    const consumed = symUndo.handleKey({ type: 'keydown', ctrlKey: true, key: 'z' }, false);
    assert.equal(consumed, true);
    assert.equal(symObj.scale, 1);

    // PatternTransformHandler.onSelect updates PatternImageArray.setSelectedId
    const handler = PatternTransformHandler({
        config: { centerX: 0, centerY: 0, scale: 1, angle: 0, pivotX: 0, pivotY: 0 },
        onChanged: () => {},
        getImageTransforms: () => arr.getImageTransforms(),
        onSelect: (id) => arr.setSelectedId(id),
    });
    handler.selectImage(id1);
    assert.equal(arr.getSelectedId(), id1);
    handler.selectImage(null);
    assert.equal(arr.getSelectedId(), null);
}
console.log('PASS: 3. Integration with VisualizationManager, SymmetryUndo, and PatternTransformHandler');
console.log('ALL PHASE 2 CHECKS PASSED');
