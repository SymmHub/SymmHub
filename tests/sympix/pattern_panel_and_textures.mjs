/*
  tests/sympix/pattern_panel_and_textures.mjs — Phase 3 verification for SymPix:
    1. PatternImage panel layout, enabled toggle, legacy preset compat, reset helpers, transparency bounds
    2. PatternImageArray CRUD (add/duplicate with custom bytes/remove/move/rename validation),
       hidden-image filtering in getImageTransforms, and atomic multi-image import undo/redo
    3. TextureFile shared browser pure helpers (flattenTextureTree, getTextureCategories,
       filterTextureEntries) and getPanelParams({ hideBrowse })
    4. SymPixPatternPanel drop/paste classification helpers (isPresetFile, isImageDropFile,
       hasImageDropCandidate, extractPastedImageFiles)
*/

import assert from 'node:assert/strict';

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const listeners = new Map();
const fakeEl = () => ({
    style: {},
    classList: { add() {}, remove() {}, toggle() {} },
    appendChild() {},
    insertBefore() {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    firstChild: null,
    firstElementChild: null,
});
const fakeHead = fakeEl();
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
    body: fakeEl(),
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
    isPresetFile,
    isImageDropFile,
    hasImageDropCandidate,
    extractPastedImageFiles,
} = await import('../../apps/sympix/js/modules.js');
const {
    TextureFile,
    Textures,
    flattenTextureTree,
    getTextureCategories,
    filterTextureEntries,
} = await import('../../lib/symhublib/symhublib.js');
const { textures: Tex2 } = await import('../../apps/sympix/res/textures.js');

const waitTask = () => new Promise(resolve => setTimeout(resolve, 15));

async function asUserGesture(fn) {
    globalThis.window.dispatchEvent({ type: 'pointerdown', buttons: 1 });
    fn();
    globalThis.window.dispatchEvent({ type: 'pointerup', buttons: 0 });
    await waitTask();
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. PatternImage: enabled, transparency clamping, resets, getPanelParams
// ═════════════════════════════════════════════════════════════════════════════
{
    const img = PatternImage();
    assert.equal(img.isEnabled(), true, 'PatternImage defaults to enabled');

    img.setEnabled(false);
    assert.equal(img.isEnabled(), false);

    // Loading a legacy preset without an 'enabled' field restores enabled = true
    img.setParamsMap({ centerX: 0.25, centerY: -0.5, scale: 2, angle: 30 }, true);
    assert.equal(img.isEnabled(), true, 'legacy preset without enabled defaults to visible');
    assert.deepEqual(img.getTransform(), { centerX: 0.25, centerY: -0.5, scale: 2, angle: 30 });

    // Transparency bounds clamping
    img.setTransparency(-0.4);
    assert.equal(img.getTransparency(), 0);
    img.setTransparency(1.8);
    assert.equal(img.getTransparency(), 1);
    img.setTransparency(0.35);
    assert.equal(img.getTransparency(), 0.35);

    // Transform & Adjust resets
    const p = img.getParams();
    p.transform.flipX.setValue(true);
    p.transform.flipY.setValue(true);
    img.resetFlips();
    assert.equal(p.transform.flipX.getValue(), false);
    assert.equal(p.transform.flipY.getValue(), false);
    assert.equal(img.getTransform().scale, 2, 'resetFlips keeps scale/center/angle');

    img.resetTransform();
    assert.deepEqual(img.getTransform(), { centerX: 0, centerY: 0, scale: 1, angle: 0 });

    p.adjust.negative.setValue(true);
    p.adjust.useOKLCH.setValue(true);
    p.adjust.hueShift.setValue(0.4);
    p.adjust.satMult.setValue(2.5);
    p.adjust.lightOffset.setValue(-0.3);
    p.adjust.contrastMult.setValue(1.8);
    img.resetAdjust();
    assert.equal(p.adjust.negative.getValue(), false);
    assert.equal(p.adjust.useOKLCH.getValue(), false);
    assert.equal(p.adjust.hueShift.getValue(), 0);
    assert.equal(p.adjust.satMult.getValue(), 1);
    assert.equal(p.adjust.lightOffset.getValue(), 0);
    assert.equal(p.adjust.contrastMult.getValue(), 1);

    // getPanelParams options vs getParams() serialization preservation
    const fullPanel = img.getPanelParams();
    assert.ok('id' in fullPanel, 'default getPanelParams includes id (ClassicUI compat)');
    assert.ok('enabled' in fullPanel, 'default getPanelParams includes enabled');
    assert.ok('selectBtn' in fullPanel, 'default getPanelParams includes Browse… button');
    assert.ok('transparency' in fullPanel);

    const studioSingle = img.getPanelParams({ showId: false, showEnabled: false, hideBrowse: true });
    assert.equal('id' in studioSingle, false);
    assert.equal('enabled' in studioSingle, false);
    assert.equal('selectBtn' in studioSingle, false);
    assert.ok('transparency' in studioSingle);
    assert.ok('texName' in studioSingle && 'image' in studioSingle);

    const studioMulti = img.getPanelParams({
        showId: false, showEnabled: false, showTransparency: false, hideBrowse: true,
    });
    assert.equal('transparency' in studioMulti, false);

    // JSON serialization keys remain strictly backward compatible
    const saved = img.getValue();
    assert.equal(saved.className, 'PatternImage');
    assert.ok('id' in saved.params);
    assert.ok('transparency' in saved.params);
    assert.ok('transform' in saved.params);
    assert.ok('texture' in saved.params);
    assert.ok('adjust' in saved.params);

    // Texture display name (built-in vs Custom filename)
    assert.ok(img.getTextureName().length > 0);
    img.loadImageBytes(new Uint8Array([137, 80, 78, 71]), 'flower.png');
    assert.equal(img.getTextureName(), 'flower.png');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. PatternImageArray: CRUD, rename validation, hidden transforms, multi-drop undo
// ═════════════════════════════════════════════════════════════════════════════
{
    const arr = PatternImageArray();
    arr.getParams(); // initialize params & undo recorder
    const renames = [];
    arr.addEventListener('componentRenamed', (e) => renames.push([e.from, e.to]));

    assert.equal(arr.getImages().length, 2);
    const id0 = arr.getImages()[0].getId();
    const id1 = arr.getImages()[1].getId();

    // Hidden images are omitted from getImageTransforms()
    assert.equal(arr.getImageTransforms().length, 2);
    arr.getImages()[0].setEnabled(false);
    assert.deepEqual(arr.getImageTransforms().map(t => t.id), [id1]);
    arr.getImages()[0].setEnabled(true);
    assert.equal(arr.getImageTransforms().length, 2);

    // Rename validation (imageListNameProblem + uniqueness)
    assert.ok(arr.renameImage(0, ''), 'rejects empty name');
    assert.ok(arr.renameImage(0, 'a+b'), 'rejects "+" in name');
    assert.ok(arr.renameImage(0, '-'), 'rejects "-" empty-coset token');
    assert.ok(arr.renameImage(0, 'bad name'), 'rejects whitespace in name');
    assert.ok(arr.renameImage(0, id1), 'rejects duplicate sibling name');
    assert.equal(arr.renameImage(0, 'hero'), null, 'accepts valid unique name');
    assert.equal(arr.getImages()[0].getId(), 'hero');
    assert.deepEqual(renames, [[id0, 'hero']]);

    // Duplicate preserves custom image bytes & selects copy
    const customBytes = new Uint8Array([1, 2, 3, 4, 5]);
    arr.loadImageBytes(customBytes, 'custom.png', 'hero');
    await asUserGesture(() => {
        const copy = arr.duplicateImage(0);
        assert.ok(copy);
        assert.equal(arr.getSelectedId(), copy.getId());
    });
    assert.equal(arr.getImages().length, 3);
    assert.deepEqual(Array.from(arr.getImages()[1].getCustomImage().bytes), [1, 2, 3, 4, 5]);
    assert.equal(arr.getImages()[1].getCustomImage().name, 'custom.png');

    // Move & remove (enforces minLayers = 1)
    const movedId = arr.getImages()[1].getId();
    arr.moveImage(1, 2);
    assert.equal(arr.getImages()[2].getId(), movedId);

    assert.equal(arr.removeImage(2), true);
    assert.equal(arr.getImages().length, 2);
    assert.equal(arr.removeImage(1), true);
    assert.equal(arr.getImages().length, 1);
    assert.equal(arr.removeImage(0), false, 'refuses to remove the last remaining image');

    // Atomic multi-file append + undo/redo in one step
    arr.setParamsMap(arr.getParams().images.getValue ? { images: arr.getParams().images.getValue() } : {}, true);
    const countBefore = arr.getImages().length;
    assert.equal(arr.canUndo(), false);

    const added = arr.addImagesFromBytes([
        { bytes: new Uint8Array([10, 20, 30]), name: 'a.png' },
        { bytes: new Uint8Array([40, 50, 60]), name: 'b.png' },
    ]);
    await waitTask();
    assert.equal(added.length, 2);
    assert.equal(arr.getImages().length, countBefore + 2);
    assert.equal(arr.getSelectedId(), added[1].getId());
    assert.equal(arr.canUndo(), true);

    arr.undo();
    assert.equal(arr.getImages().length, countBefore, 'single undo reverts entire multi-image drop');

    arr.redo();
    assert.equal(arr.getImages().length, countBefore + 2, 'single redo restores both dropped images');
    const lastImg = arr.getImages()[arr.getImages().length - 1];
    assert.deepEqual(Array.from(lastImg.getCustomImage().bytes), [40, 50, 60]);
    assert.equal(lastImg.getCustomImage().name, 'b.png');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. TextureFile search & category browser helpers + getPanelParams
// ═════════════════════════════════════════════════════════════════════════════
{
    const sampleTree = [
        { name: 'Haeckel',            items: Textures.t2 },
        { name: 'Haeckel Challenger', items: Tex2.haeckel_challenger },
        { name: 'Haeckel Kunst',      items: Tex2.haeckel_kunst },
        { name: 'Misc',               items: Tex2.misc },
        { name: 'Arrows',             items: Tex2.arrow },
        { name: 'Latin',              items: Tex2.latin },
        { name: 'Greek',              items: Tex2.greek },
        { name: 'Cyrillic',           items: Tex2.cyrillic },
    ];

    const flat = flattenTextureTree(sampleTree);
    assert.ok(flat.length >= 200, `expected 200+ built-in SymPix textures, got ${flat.length}`);

    const cats = getTextureCategories(sampleTree);
    assert.equal(cats.length, 9, 'All + 8 categories');
    assert.equal(cats[0].name, 'All');
    assert.equal(cats[0].count, flat.length);
    assert.equal(cats.slice(1).reduce((s, c) => s + c.count, 0), flat.length);

    // Flat texInfo produces no category tabs
    assert.deepEqual(getTextureCategories([{ name: 'one', path: 'one.png' }]), []);

    // Category filter
    const arrows = filterTextureEntries(sampleTree, { category: 'Arrows' });
    assert.equal(arrows.length, Tex2.arrow.length);
    assert.ok(arrows.every(e => e.category === 'Arrows'));

    // Multi-token case-insensitive search across name and category trail
    const kunstMatches = filterTextureEntries(sampleTree, { category: 'All', query: 'KUNST 01' });
    assert.ok(kunstMatches.length >= 1);
    assert.ok(kunstMatches.every(e => e.category === 'Haeckel Kunst'));

    // Search scoped to a category
    const greekAlpha = filterTextureEntries(sampleTree, { category: 'Greek', query: 'alpha' });
    assert.ok(greekAlpha.length >= 1);
    assert.equal(filterTextureEntries(sampleTree, { category: 'Arrows', query: 'alpha' }).length, 0);

    // TextureFile.getPanelParams({ hideBrowse: true }) omits selectBtn without affecting getParams()
    const tf = new TextureFile({ texInfo: sampleTree });
    assert.ok('selectBtn' in tf.getParams());
    assert.ok('selectBtn' in tf.getPanelParams({ hideBrowse: false }));
    assert.equal('selectBtn' in tf.getPanelParams({ hideBrowse: true }), false);
    assert.ok('texName' in tf.getPanelParams({ hideBrowse: true }));
    assert.ok('image' in tf.getPanelParams({ hideBrowse: true }));
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. SymPixPatternPanel drop & clipboard paste helpers
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(isPresetFile({ name: 'foo.json' }), true);
    assert.equal(isPresetFile({ name: 'foo.json.png' }), true);
    assert.equal(isPresetFile({ name: 'foo.JSON.BIN' }), true);
    assert.equal(isPresetFile({ name: 'photo.png' }), false);

    assert.equal(isImageDropFile({ name: 'photo.png', type: 'image/png' }), true);
    assert.equal(isImageDropFile({ name: 'photo.JPG', type: '' }), true);
    assert.equal(isImageDropFile({ name: 'preset.json.png', type: 'image/png' }), false, 'rejects .json.png companion');
    assert.equal(isImageDropFile({ name: 'preset.json', type: 'application/json' }), false);
    assert.equal(isImageDropFile({ name: 'readme.txt', type: 'text/plain' }), false);

    // hasImageDropCandidate
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        items: [{ kind: 'file', type: 'image/png' }],
    }), true);
    assert.equal(hasImageDropCandidate({
        types: ['Files', 'text/html'],
        items: [{ kind: 'file', type: 'image/png' }],
    }), false, 'rejects internal webpage HTML drag');
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        items: [{ kind: 'file', type: 'application/json' }, { kind: 'file', type: 'image/png' }],
    }), false, 'rejects preset bundle containing JSON');
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        items: [{ kind: 'file', type: 'application/octet-stream' }],
    }), false, 'rejects .json.bin companion');
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        items: [{ kind: 'file', type: 'text/plain' }],
    }), false, 'rejects non-image typed file');
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        files: [{ name: 'doc.json.png', type: 'image/png' }],
    }), false, 'rejects .json.png when files list is exposed');
    assert.equal(hasImageDropCandidate({
        types: ['Files'],
        files: [{ name: 'tile.webp', type: 'image/webp' }],
    }), true);

    // extractPastedImageFiles
    const pastedImg = { name: '', type: 'image/png' };
    const pastedTxt = { name: 'note.txt', type: 'text/plain' };
    const pastedCompanion = { name: 'scene.json.png', type: 'image/png' };
    const extracted = extractPastedImageFiles({
        items: [
            { kind: 'string', getAsFile: () => null },
            { kind: 'file', getAsFile: () => pastedTxt },
            { kind: 'file', getAsFile: () => pastedCompanion },
            { kind: 'file', getAsFile: () => pastedImg },
        ],
    });
    assert.deepEqual(extracted, [pastedImg]);

    const fromFiles = extractPastedImageFiles({
        files: [pastedTxt, { name: 'clip.jpg', type: 'image/jpeg' }],
    });
    assert.equal(fromFiles.length, 1);
    assert.equal(fromFiles[0].name, 'clip.jpg');
}

console.log('pattern_panel_and_textures: OK');
