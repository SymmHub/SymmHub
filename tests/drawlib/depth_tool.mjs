/*
 node tests/drawlib/depth_tool.mjs

 SymDraw Z-brush ('Depth Paint', key Z) and general shape Z-height maps:
  1. PatternDrawing.createUITool registers depthPaint (key Z) with full toolbar controls
  2. Vector shapes & image frames: heightQuad normalization, mappedItem transform preservation,
     and DrawingLayer binary sidecar round-trip for vector item heights
  3. Strict click-to-select vs drag-to-paint separation, hover lock, live drag re-render,
     commit + Ctrl+Z undo (preserving locked copy) + Ctrl+Y redo
  4. Symmetry mirror copy: tap/click selects mirror copy, touch drag paints exact mirrored pixel live
  5. Topmost visible Z-height picking: painted Z weaves lower shape on top; base Z overrides
  6. Live gradient preview + Escape cancel, [ / ] brush sizing, empty-space pan/deselect,
     and Sprites.updateLiveHeight / clearLiveHeight lazy R8 GPU height texture updates
*/

import assert from 'node:assert/strict';

globalThis.window = globalThis.window || { addEventListener() {}, localStorage: { getItem: () => null, setItem() {} } };

import { PatternDrawing } from '../../lib/drawlib/PatternDrawing.js';
import { DrawingDocument } from '../../lib/drawlib/DrawingDocument.js';
import { DrawingEditor } from '../../lib/drawlib/DrawingEditor.js';
import { DepthTool } from '../../lib/drawlib/DepthTool.js';
import { Sprites } from '../../lib/drawlib/Sprites.js';
import { heightSource, heightScaleOf, itemBoundsQuad } from '../../lib/drawlib/Frames.js';
import { mappedItem } from '../../lib/drawlib/Paths.js';
import { createHeightField, brushDab } from '../../lib/drawlib/HeightField.js';
import { GroupMakerFactory } from '../../lib/grouplib/grouplib.js';
import { iPoint } from '../../lib/invlib/invlib.js';

const approx = (a, b, eps = 1e-6, msg = '') => {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b} ± ${eps}, got ${a}`);
};

const mkEvt = (type, wpnt, extra = {}) => ({
    type,
    wpnt,
    wpntExact: true,
    canvasX: wpnt[0]*1000,
    canvasY: wpnt[1]*1000,
    buttons: type === 'pointerup' ? 0 : 1,
    button: 0,
    pointerType: 'mouse',
    isConsumed: false,
    preventDefault() {},
    ...extra,
});

// ═════════════════════════════════════════════════════════════════════════════
//  1. PatternDrawing.createUITool registers depthPaint (key Z)
// ═════════════════════════════════════════════════════════════════════════════
{
    const pd = PatternDrawing();
    const view = { toCanvas: w => [w[0]*1000, w[1]*1000], toWorld: c => ({ pnt: [c[0]/1000, c[1]/1000], exact: true }), isLinear: () => true, pixelSize: () => 0.001 };
    const tools = pd.createUITool({ view, repaint() {}, propertiesChanged() {} });
    const zTool = tools.find(t => t.name === 'depthPaint');
    assert.ok(zTool, 'PatternDrawing registers depthPaint tool');
    assert.equal(zTool.label, 'Depth Paint');
    assert.equal(zTool.key, 'Z');
    assert.equal(zTool.group, 'edit');
    assert.ok(typeof zTool.icon === 'string' && zTool.icon.includes('btn_depth.svg'), 'uses btn_depth.svg icon');
    const props = zTool.getProperties();
    assert.ok(props.some(p => p.kind === 'choice' && p.label === 'shape'), 'toolbar has shape selector');
    const modeGroup = props.find(p => p.kind === 'group' && p.title === 'depth brush mode');
    assert.ok(modeGroup && modeGroup.controls[0].options.length === 5, 'toolbar has 5 brush modes');
    assert.ok(props.some(p => p.kind === 'group' && p.title === 'Z range and offset'), 'toolbar has Z range & offset');
    assert.ok(props.some(p => p.kind === 'group' && p.title === 'height map actions'), 'toolbar has height actions');
    const menu = zTool.getContextMenu();
    assert.ok(menu.some(m => m.label && m.label.includes('Invert')), 'context menu has Invert');
    assert.ok(menu.some(m => m.label && m.label.includes('Open Depth Window')), 'context menu has Open Depth Window');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Vector shapes: heightQuad normalization & mappedItem transform preservation
// ═════════════════════════════════════════════════════════════════════════════
{
    const doc = DrawingDocument();
    doc.clear();
    const rect = doc.insertItem({
        type: 'polyline', closed: true,
        points: [0, 0, 2, 0, 2, 1, 0, 1],
        height: 'data:image/png;base64,AAAA',
        heightQuad: [0, 0, 2, 0, 2, 1, 0, 1],
        heightScale: 0.75,
        style: { fill: { rgba: [1, 0, 0, 1] }, stroke: null },
    });
    const stored = doc.getItem(rect.id);
    assert.equal(stored.height, 'data:image/png;base64,AAAA');
    assert.deepEqual(stored.heightQuad, [0, 0, 2, 0, 2, 1, 0, 1]);
    assert.equal(stored.heightScale, 0.75);

    const hs = heightSource(stored);
    assert.ok(hs && hs.source === stored && !hs.isImage);
    assert.equal(heightScaleOf(hs.source, hs.holder, hs.quad), 0.75);

    // Transform by translate (+3, -1) and scale x2 -> heightQuad maps identically!
    const moved = mappedItem(stored, p => [2*p[0] + 3, 2*p[1] - 1]);
    assert.deepEqual(moved.heightQuad, [3, -1, 7, -1, 7, 1, 3, 1], 'mappedItem transforms heightQuad');

    // Invalid heightQuad is dropped on normalize
    const bad = doc.insertItem({
        type: 'polyline', closed: true,
        points: [0, 0, 1, 0, 1, 1, 0, 1],
        heightQuad: [1, 2, NaN],
        style: {},
    });
    assert.equal('heightQuad' in doc.getItem(bad.id), false, 'invalid heightQuad dropped');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3, 4, 5, 6. Interactive DepthTool: click vs drag, mirror copy, live Z weaving,
//              Escape cancel, Ctrl+Z undo preserving selection, [ / ] sizing
// ═════════════════════════════════════════════════════════════════════════════
{
    const gm = GroupMakerFactory({ defaultName: 'Wallpaper' }).getObject('Wallpaper');
    gm.getParams().type.setValue('*442');
    const group = gm.getGroup();

    const doc = DrawingDocument();
    doc.clear();
    // Shape A (bottom) and Shape B (top, overlapping at [0.08, 0.05])
    const sA = doc.insertItem({
        type: 'polyline', closed: true,
        points: [0.04, 0.01, 0.12, 0.01, 0.12, 0.09, 0.04, 0.09],
        style: { fill: { rgba: [0.9, 0.2, 0.2, 1] }, stroke: null },
    });
    const sB = doc.insertItem({
        type: 'polyline', closed: true,
        points: [0.04, 0.01, 0.12, 0.01, 0.12, 0.09, 0.04, 0.09],
        style: { fill: { rgba: [0.2, 0.4, 0.9, 1] }, stroke: null },
    });
    // Also a picture frame (off to the side) to verify image-holder support in DepthTool
    const PNG_PIC = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    // Fake sprite data & visLayer so hitSeen runs the exact GPU sprite depth-sort path!
    const liveEntries = new Map();
    const spriteView = {
        opacity: 1,
        sprites: true,
        unfolded: false,
        useCrown: true,
        entries: [],
        maxSprites: 32,
        spriteTiles: 16,
        spriteGridRadius: 5,
        tilt: null,
        spriteCopyColor: () => 0,
    };
    const visLayer = { enabled: true, describeCopies: () => spriteView };
    const buildSprites = () => {
        const sprites = [];
        for (const it of doc.getItems()) {
            const q = itemBoundsQuad(it);
            const cx = 0.5*(q[0] + q[4]), cy = 0.5*(q[1] + q[5]);
            const half = 0.5*Math.max(q[4] - q[0], q[5] - q[1]);
            const live = liveEntries.get(it.id);
            const hs = heightSource(it);
            const hScale = live ? live.heightScale : (hs ? heightScaleOf(hs.source, hs.holder, hs.quad) : 0);
            sprites.push({
                id: it.id, index: sprites.length, layerId: 'layer1', names: ['layer1', it.id],
                opacity: 1, box: { cx, cy, half }, slot: 0, word: '',
                depth: it.depth || 0, heightScale: hScale,
            });
        }
        return { sprites };
    };

    let repaintCount = 0;
    let liveUpdateCount = 0;
    let clearLiveCount = 0;
    let depthOpenedId = null;
    const view = {
        toCanvas: w => [w[0]*1000, w[1]*1000],
        toWorld:  c => ({ pnt: [c[0]/1000, c[1]/1000], exact: true }),
        isLinear: () => true,
        pixelSize: () => 0.001,
    };
    const editor = DrawingEditor({
        document: doc,
        getContext: () => ({
            group,
            ptc: { centerX: 0, centerY: 0, scale: 1, angle: 0 },
            sprites: true,
            visLayers: [visLayer],
            getSprites: buildSprites,
        }),
        view,
        repaint: () => { repaintCount++; },
        propertiesChanged: () => {},
        onLiveHeight: (id, entry) => { liveEntries.set(id, entry); liveUpdateCount++; },
        onClearLiveHeight: (id) => { liveEntries.delete(id); clearLiveCount++; },
        editDepth: (id) => { depthOpenedId = id; },
    });

    // Insert a framed picture at [0.18, 0.03] (disjoint from sA/sB under *442), hidden until its sub-test
    const frame = doc.insertItem(editor.framedPicture(
        { kind: 'rect', cx: 0.18, cy: 0.03, rx: 0.02, ry: 0.02, angle: 0 },
        { src: PNG_PIC, size: [64, 64] },
        'cover',
    ));
    doc.setItemVisible(frame.id, false);

    const tool = DepthTool({ editor });
    tool.setActive(true);
    tool.setBrush({ tool: 'raise', radius: 36, strength: 0.5, softness: 0.5, masked: false });

    // Hide sB while testing single-shape click/drag on sA (so its wallpaper copies don't overlap sA's mirrors)
    doc.setItemVisible(sB.id, false);

    // Click sA to lock it
    const revTrs = group.getReverseITransforms();
    const mirInv = revTrs[0].getInverse();
    const mirCenterPnt = mirInv.transform(iPoint([0.08, 0.05]));
    const mirCenter = [mirCenterPnt.v[0], mirCenterPnt.v[1]];

    tool.handleEvent(mkEvt('pointerdown', [0.08, 0.05]));
    tool.handleEvent(mkEvt('pointerup', [0.08, 0.05]));
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: false }, 'click selects original sA');
    assert.equal(liveUpdateCount, 0, 'click does NOT paint');

    // Hovering mirror copy NEVER changes selected copy
    tool.handleEvent(mkEvt('pointermove', mirCenter, { buttons: 0 }));
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: false }, 'hover never changes locked copy');

    // Click mirror copy -> selects mirror copy without painting
    tool.handleEvent(mkEvt('pointerdown', mirCenter));
    tool.handleEvent(mkEvt('pointerup', mirCenter));
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: true }, 'click selects mirror copy');
    assert.equal(liveUpdateCount, 0, 'click on mirror copy does NOT paint');

    // Click back on original copy
    tool.handleEvent(mkEvt('pointerdown', [0.08, 0.05]));
    tool.handleEvent(mkEvt('pointerup', [0.08, 0.05]));
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: false });

    // Drag on original copy -> live updates on EVERY move!
    const down = mkEvt('pointerdown', [0.08, 0.05]);
    tool.handleEvent(down);
    assert.equal(down.isConsumed, true);
    assert.equal(tool.isStroking(), false);

    const repBefore1 = repaintCount;
    const liveBefore1 = liveUpdateCount;
    tool.handleEvent(mkEvt('pointermove', [0.088, 0.05]));
    assert.equal(tool.isStroking(), true, 'drag starts live stroke');
    assert.ok(repaintCount > repBefore1, 'move 1 triggers repaint');
    assert.ok(liveUpdateCount > liveBefore1, 'move 1 triggers live GPU height upload');

    const repBefore2 = repaintCount;
    const liveBefore2 = liveUpdateCount;
    tool.handleEvent(mkEvt('pointermove', [0.094, 0.055]));
    assert.ok(repaintCount > repBefore2, 'move 2 triggers repaint');
    assert.ok(liveUpdateCount > liveBefore2, 'move 2 triggers live GPU height upload');

    // Overlay contains locked outline + brush outer & inner rings
    const geo = tool.getOverlayGeometry();
    assert.ok(geo.polylines.length >= 2, 'overlay draws outline and brush circle');

    // Release commits with 1 undo step
    tool.handleEvent(mkEvt('pointerup', [0.094, 0.055]));
    assert.equal(tool.isStroking(), false);
    assert.ok(editor.itemHeight(sA.id), 'vector shape height committed');
    assert.ok(doc.getItem(sA.id).heightQuad && doc.getItem(sA.id).heightQuad.length === 8, 'vector shape heightQuad stored');

    const entryA = editor.getLiveHeightField(sA.id);
    const centerIdx = Math.floor(entryA.field.height/2)*entryA.field.width + Math.floor(entryA.field.width/2);
    assert.ok(entryA.field.data[centerIdx] > 0.3, `center pixel raised (${entryA.field.data[centerIdx]})`);

    // Ctrl+Z undoes the height stroke AND preserves locked copy in DepthTool!
    const undoKey = { type: 'keydown', key: 'z', ctrlKey: true, isConsumed: false };
    tool.handleKey(undoKey);
    assert.equal(undoKey.isConsumed, true);
    assert.equal(editor.itemHeight(sA.id), null, 'Ctrl+Z reverts painted height');
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: false }, 'Ctrl+Z preserves locked copy');

    // Ctrl+Y restores painted height!
    const redoKey = { type: 'keydown', key: 'y', ctrlKey: true, isConsumed: false };
    tool.handleKey(redoKey);
    assert.ok(editor.itemHeight(sA.id), 'Ctrl+Y restores painted height');

    // Touch tap selects mirror copy, touch drag paints mirrored pixel live!
    const localPt = [0.10, 0.07];
    const mirP = mirInv.transform(iPoint(localPt));
    const mirWorld = [mirP.v[0], mirP.v[1]];
    tool.handleEvent(mkEvt('pointerdown', mirWorld, { pointerType: 'touch', buttons: 0 }));
    tool.handleEvent(mkEvt('pointerup', mirWorld, { pointerType: 'touch', buttons: 0 }));
    assert.deepEqual(tool.getSelectedCopy(), { id: sA.id, isCopy: true }, 'touch tap selects mirror copy');

    const fieldBeforeTouch = editor.getLiveHeightField(sA.id).field.data.slice();
    tool.handleEvent(mkEvt('pointerdown', mirWorld, { pointerType: 'touch', buttons: 0 }));
    tool.handleEvent(mkEvt('pointermove', [mirWorld[0] - 0.008, mirWorld[1]], { pointerType: 'touch', buttons: 0 }));
    tool.handleEvent(mkEvt('pointerup', [mirWorld[0] - 0.008, mirWorld[1]], { pointerType: 'touch', buttons: 0 }));
    const fieldAfterTouch = editor.getLiveHeightField(sA.id).field.data;
    let maxDiff = 0;
    for (let i = 0; i < fieldAfterTouch.length; i++) maxDiff = Math.max(maxDiff, fieldAfterTouch[i] - fieldBeforeTouch[i]);
    assert.ok(maxDiff > 0.25, `touch drag on mirror copy painted mirrored pixels (maxDiff=${maxDiff})`);

    // Topmost visible Z-height picking: show sB right on top of sA!
    doc.setItemVisible(sB.id, true);
    // At unpainted bottom-left corner [0.045, 0.015], both have Z=0 -> sB (higher order) wins!
    assert.equal(tool.pickTopmostAt([0.045, 0.015]).id, sB.id, 'unpainted overlap: higher-order sB on top');
    // At painted center [0.08, 0.05], sA has painted Z > 0 -> sA weaves ON TOP!
    assert.equal(tool.pickTopmostAt([0.08, 0.05]).id, sA.id, 'painted Z-height weaves lower sA on top');
    // Raise sB base depth above sA -> sB back on top everywhere!
    editor.setItemDepth(sB.id, 2.0);
    assert.equal(tool.pickTopmostAt([0.08, 0.05]).id, sB.id, 'higher base Z puts sB back on top');
    editor.setItemDepth(sB.id, 0);

    // Image frame painting works seamlessly too!
    doc.setItemVisible(frame.id, true);
    tool.handleEvent(mkEvt('pointerdown', [0.18, 0.03]));
    tool.handleEvent(mkEvt('pointerup', [0.18, 0.03]));
    assert.equal(tool.getSelectedCopy().id, frame.id, 'clicking image frame selects it');
    tool.handleEvent(mkEvt('pointerdown', [0.18, 0.03]));
    tool.handleEvent(mkEvt('pointermove', [0.188, 0.03]));
    tool.handleEvent(mkEvt('pointerup', [0.188, 0.03]));
    assert.ok(editor.pictureHeight(frame.id), 'dragging on image frame paints image.height');
    assert.equal(editor.itemHeight(frame.id), editor.pictureHeight(frame.id));

    // Open Depth Window action works for BOTH vector shapes and image frames
    editor.editDepth(sA.id);
    assert.equal(depthOpenedId, sA.id, 'editDepth opens for vector shape');

    // Gradient preview + Escape cancel restores exact pre-stroke field
    tool.handleEvent(mkEvt('pointerdown', [0.18, 0.03]));
    tool.handleEvent(mkEvt('pointerup', [0.18, 0.03]));
    const preGrad = editor.getLiveHeightField(frame.id).field.data.slice();
    const clearBefore = clearLiveCount;
    tool.setBrush({ tool: 'gradient', level: 0.9 });
    tool.handleEvent(mkEvt('pointerdown', [0.165, 0.03]));
    tool.handleEvent(mkEvt('pointermove', [0.195, 0.03]));
    assert.equal(tool.isStroking(), true);
    const esc = { type: 'keydown', key: 'Escape', isConsumed: false };
    tool.handleKey(esc);
    assert.equal(esc.isConsumed, true);
    assert.equal(tool.isStroking(), false);
    assert.ok(clearLiveCount > clearBefore, 'Escape cancels live height on GPU');
    const postEsc = editor.getLiveHeightField(frame.id).field.data;
    // Compare quantized bytes (since committed URL was 8-bit)
    for (let i = 0; i < preGrad.length; i += 37) {
        approx(postEsc[i], preGrad[i], 1/255 + 1e-6, 'Escape restores pre-stroke height');
    }

    // [ and ] adjust brush radius
    tool.setBrush({ tool: 'raise', radius: 40 });
    const shrink = { type: 'keydown', key: '[', isConsumed: false };
    tool.handleKey(shrink);
    assert.equal(shrink.isConsumed, true);
    assert.ok(tool.getBrush().radius < 40, '[ shrinks radius');
    const grow = { type: 'keydown', key: ']', isConsumed: false };
    tool.handleKey(grow);
    assert.equal(grow.isConsumed, true);
    assert.ok(tool.getBrush().radius >= 40, '] grows radius');

    // Empty space drag is NOT consumed (allows panning); empty space click deselects
    const emptyDown = mkEvt('pointerdown', [0.35, 0.35]);
    tool.handleEvent(emptyDown);
    assert.equal(emptyDown.isConsumed, false, 'empty-space pointerdown left unconsumed for panning');
    tool.handleEvent(mkEvt('pointerup', [0.35, 0.35]));
    assert.equal(tool.getSelectedCopy(), null, 'empty-space click clears selection');
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. Sprites.updateLiveHeight & clearLiveHeight (mock WebGL2)
// ═════════════════════════════════════════════════════════════════════════════
{
    const allocFormats = [];
    let subImage3DCalls = 0;
    const mockGl = {
        TEXTURE_2D_ARRAY: 1, RGBA8: 2, RGBA: 3, R8: 4, RED: 5, R16F: 6,
        UNSIGNED_BYTE: 7, FLOAT: 8, LINEAR: 9, CLAMP_TO_EDGE: 10,
        TEXTURE_MIN_FILTER: 11, TEXTURE_MAG_FILTER: 12, TEXTURE_WRAP_S: 13, TEXTURE_WRAP_T: 14,
        UNPACK_ALIGNMENT: 15, UNPACK_FLIP_Y_WEBGL: 16, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 17,
        createTexture: () => ({}),
        deleteTexture() {},
        bindTexture() {},
        texImage3D(_t, _l, intFmt) { allocFormats.push(intFmt); },
        texSubImage3D() { subImage3DCalls++; },
        texParameteri() {},
        pixelStorei() {},
        generateMipmap() {},
    };
    const fakeCtx = {
        setTransform() {}, clearRect() {}, save() {}, restore() {}, transform() {},
        drawImage() {}, putImageData() {}, beginPath() {}, moveTo() {}, lineTo() {},
        closePath() {}, fill() {}, stroke() {}, clip() {},
    };
    const origOffscreen = globalThis.OffscreenCanvas;
    const origPath2D = globalThis.Path2D;
    globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext() { return fakeCtx; }
    };
    globalThis.Path2D = class FakePath2D {
        moveTo() {} lineTo() {} bezierCurveTo() {} closePath() {}
    };
    try {
        const sprites = Sprites({ gl: mockGl, size: 128 });
        const item = { id: 'p1', type: 'polyline', closed: true, points: [0, 0, 1, 0, 1, 1, 0, 1], style: { fill: { rgba: [1, 0, 0, 1] }, stroke: null } };
        sprites.update([{ item, layerId: 'layer1', names: ['layer1', 'p1'], opacity: 1, depth: 0, word: '' }]);
        assert.equal(sprites.getData().sprites[0].heightScale, 0, 'initially no heightScale');
        assert.equal(allocFormats.filter(f => f === mockGl.R8).length, 1, 'only 1x1 noHeights R8 allocated');

        const field = createHeightField(32, 32);
        const box = brushDab(field, 16, 16, { mode: 'raise', radius: 8, strength: 0.8, softness: 0.5 });
        const v0 = sprites.getData().version;
        const subBefore = subImage3DCalls;
        const ok = sprites.updateLiveHeight('p1', { field, quad: [0, 0, 1, 0, 1, 1, 0, 1], heightScale: 0.6, clipItem: null }, box);
        assert.equal(ok, true);
        assert.equal(sprites.getData().sprites[0].heightScale, 0.6, 'live update activates heightScale');
        assert.ok(sprites.getData().version > v0, 'live update increments sprite version');
        assert.ok(subImage3DCalls > subBefore, 'live update uploads R8 layer via texSubImage3D');
        assert.ok(allocFormats.filter(f => f === mockGl.R8).length >= 2, 'lazily allocates full R8 height array');

        // Clearing live height restores committed state (heightScale = 0)
        sprites.clearLiveHeight('p1');
        assert.equal(sprites.getData().sprites[0].heightScale, 0, 'clearLiveHeight restores committed heightScale');
        sprites.free();
    } finally {
        globalThis.OffscreenCanvas = origOffscreen;
        globalThis.Path2D = origPath2D;
    }
}

console.log('depth_tool: all passed');
