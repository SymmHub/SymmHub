/*
  tests/sympix/sprites_and_zbuffer.mjs — Verification for:
    - Stage 1: Universal PatternImageArray (initialCount, legacy upgrade, RGBA8 budget)
    - Stage 2: SymPixSprites math, content-key caching, lazy R8 height array,
               VisualizationImage sprite path/usesPatternBuffer, automatic fallback
               on bent pose / useCrown, and setExportScale sprite scaling
    - Stage 3: Per-image depth, heightScale, heightMap painting, duplication,
               legacy preset defaults, and unified Undo/Redo of height strokes
*/

import assert from 'node:assert/strict';

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const listeners = new Map();
const fakeEl = (tag = 'div') => ({
    tagName: String(tag).toUpperCase(),
    style: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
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
    SymPixSprites,
    computeSpriteMarginFrac,
    computeSpriteBox,
    spriteContentKey,
    spriteHeightKey,
    computeExportResolution,
} = await import('../../apps/sympix/js/modules.js');
const { VisualizationImage } = await import('../../lib/symhublib/symhublib.js');

const waitTask = () => new Promise(resolve => setTimeout(resolve, 15));
const approx = (a, b, eps = 1e-6, msg = '') => {
    assert.ok(Math.abs(a - b) <= eps, `${msg} expected ${b} ± ${eps}, got ${a}`);
};

// Minimal valid 1x1 PNG data URL (grayscale byte)
const SAMPLE_HEIGHT_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const SAMPLE_HEIGHT_PNG_2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

// ═════════════════════════════════════════════════════════════════════════════
//  1. Stage 1: Universal PatternImageArray initialCount, upgrade & RGBA8 budget
// ═════════════════════════════════════════════════════════════════════════════
{
    const arr1 = PatternImageArray({ initialCount: 1 });
    assert.equal(arr1.getImages().length, 1, 'initialCount: 1 creates single-image array');
    assert.equal(arr1.isSpritesEnabled(), true, 'sprites enabled by default');
    assert.equal(arr1.getSpriteResolution(), '1024');

    const arrDefault = PatternImageArray();
    assert.equal(arrDefault.getImages().length, 2, 'default PatternImageArray keeps 2 images');

    // Legacy flat single-image preset auto-upgrades cleanly into 1-image array
    arrDefault.setParamsMap({ centerX: 0.3, centerY: -0.2, scale: 1.4, angle: 20, transparency: 0.25 }, true);
    assert.equal(arrDefault.getImages().length, 1);
    assert.deepEqual(arrDefault.getImages()[0].getTransform(), { centerX: 0.3, centerY: -0.2, scale: 1.4, angle: 20 });
    approx(arrDefault.getImages()[0].getTransparency(), 0.25);
    assert.equal(arrDefault.isSpritesEnabled(), true);

    // 4 B/texel RGBA8 export budget supports 8 images at 4096 under 512 MiB
    assert.equal(computeExportResolution(1024, 4, { maxSide: 4096, count: 8 }), 4096);
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Stage 2: SymPixSprites math, caching, fallback, export scaling, VisImage
// ═════════════════════════════════════════════════════════════════════════════
{
    // Margin formula
    approx(computeSpriteMarginFrac(512), 16 / 512);
    approx(computeSpriteMarginFrac(1024), 32 / 1024);

    // Unrotated sprite box math
    const m = computeSpriteMarginFrac(1024);
    const b0 = computeSpriteBox({ centerX: 0.5, centerY: -0.25, scale: 1, angle: 0 },
                                { centerX: 1, centerY: 2, scale: 0.5, angle: 0 }, m);
    approx(b0.box.cx, 1.25);
    approx(b0.box.cy, 1.875);
    approx(b0.worldScale, 0.5);
    approx(b0.box.half, 0.5 / (1 - m));
    approx(b0.relScale, 1 - m);

    // 45° rotated box expands by sqrt(2), and relScale is invariant to scale & center
    const b45a = computeSpriteBox({ centerX: 0, centerY: 0, scale: 1, angle: 45 },
                                  { centerX: 0, centerY: 0, scale: 0.5, angle: 0 }, 0);
    const b45b = computeSpriteBox({ centerX: 3, centerY: -7, scale: 2.5, angle: 15 },
                                  { centerX: -2, centerY: 4, scale: 0.8, angle: 30 }, 0);
    approx(b45a.box.half, 0.5 * Math.SQRT2);
    approx(b45a.relScale, 1 / Math.SQRT2);
    approx(b45b.relScale, 1 / Math.SQRT2, 1e-6, 'relScale depends only on total angle and margin');

    // Content cache key invariance to translate/scale/opacity/depth
    const baseSpec = {
        texVersion: 2, flipX: false, flipY: false, negative: false, useOKLCH: false,
        hueShift: 0, satMult: 1, lightOffset: 0, contrastMult: 1, hasHeight: true, heightVersion: 3,
    };
    assert.equal(spriteContentKey(baseSpec, 30), spriteContentKey(baseSpec, 390), 'angle mod 360 matches');
    assert.notEqual(spriteContentKey(baseSpec, 30), spriteContentKey(baseSpec, 35), 'angle change invalidates');
    assert.notEqual(spriteContentKey(baseSpec, 30), spriteContentKey({ ...baseSpec, flipX: true }, 30));
    assert.notEqual(spriteContentKey(baseSpec, 30), spriteContentKey({ ...baseSpec, hueShift: 0.2 }, 30));
    assert.equal(spriteHeightKey({ ...baseSpec, hasHeight: false }, 30), '');
    assert.notEqual(spriteHeightKey(baseSpec, 30), spriteHeightKey({ ...baseSpec, heightVersion: 4 }, 30));

    // SymPixSprites headless update + lazy R8 height texture tracking (mock GL)
    let texAllocCount = 0;
    const allocFormats = [];
    const mockGl = {
        TEXTURE_2D_ARRAY: 1, RGBA8: 2, RGBA: 3, R8: 4, RED: 5, R16F: 6,
        UNSIGNED_BYTE: 7, HALF_FLOAT: 8, LINEAR: 9, CLAMP_TO_EDGE: 10,
        TEXTURE_MIN_FILTER: 11, TEXTURE_MAG_FILTER: 12, TEXTURE_WRAP_S: 13, TEXTURE_WRAP_T: 14,
        UNPACK_ALIGNMENT: 15, FRAMEBUFFER: 16, COLOR_ATTACHMENT0: 17, BLEND: 18, COLOR_BUFFER_BIT: 19,
        createTexture: () => ({ id: ++texAllocCount }),
        deleteTexture() {},
        bindTexture() {},
        texImage3D(_t, _l, intFmt) { allocFormats.push(intFmt); },
        texSubImage3D() {},
        texParameteri() {},
        pixelStorei() {},
        createFramebuffer: () => ({}),
        deleteFramebuffer() {},
        bindFramebuffer() {},
        framebufferTextureLayer() {},
        viewport() {},
        disable() {},
        clearColor() {},
        clear() {},
        generateMipmap() {},
    };
    const spriteSet = SymPixSprites({ gl: mockGl, size: 512 });
    spriteSet.update([
        { id: 'a', names: ['a'], transform: { centerX: 0, centerY: 0, scale: 1, angle: 0 }, opacity: 0.8, depth: 0.1, heightScale: 0, hasHeight: false },
    ], { centerX: 0, centerY: 0, scale: 0.5, angle: 0 });
    const d1 = spriteSet.getData();
    assert.equal(d1.sprites.length, 1);
    assert.equal(d1.sprites[0].id, 'a');
    approx(d1.sprites[0].opacity, 0.8);
    approx(d1.sprites[0].depth, 0.1);
    assert.equal(d1.sprites[0].heightScale, 0);
    // Only RGBA8 array allocated so far (plus 1x1 R8 noHeights sentinel on getData)
    assert.equal(allocFormats.filter(f => f === mockGl.RGBA8).length, 1);

    // Enabling a height map lazily allocates full-size R8 height array
    spriteSet.update([
        { id: 'a', names: ['a'], transform: { centerX: 0, centerY: 0, scale: 1, angle: 0 }, opacity: 0.8, depth: 0.1, heightScale: 0.5, hasHeight: true, heightVersion: 1 },
    ], { centerX: 0, centerY: 0, scale: 0.5, angle: 0 });
    const d2 = spriteSet.getData();
    approx(d2.sprites[0].heightScale, 0.5);
    assert.ok(allocFormats.filter(f => f === mockGl.R8).length >= 2, 'full R8 height array allocated lazily');

    spriteSet.setSize(1024);
    assert.equal(spriteSet.getSize(), 1024);
    spriteSet.free();

    // Automatic sprite fallback on PatternImageArray (bend, useCrown, sprites=false)
    const arr = PatternImageArray({ initialCount: 2 });
    arr.getParams();
    assert.equal(arr.usesSprites(), true);

    arr.getPatternData({ patternTransConfig: { centerX: 0, centerY: 0, scale: 0.5, angle: 0, bendX: 0.2, bendY: 0 } });
    assert.equal(arr.usesSprites(), false, 'Möbius bend falls back to folded buffer');

    arr.getPatternData({ patternTransConfig: { centerX: 0, centerY: 0, scale: 0.5, angle: 0, bendX: 0, bendY: 0 } });
    assert.equal(arr.usesSprites(), true, 'clearing bend re-enables sprites');

    arr.getImages()[0].getParams().useCrown.setValue(true);
    assert.equal(arr.usesSprites(), false, 'per-image useCrown falls back to folded buffer');
    arr.getImages()[0].getParams().useCrown.setValue(false);
    assert.equal(arr.usesSprites(), true);

    arr.setSpritesEnabled(false);
    assert.equal(arr.usesSprites(), false, 'manual sprites toggle disables sprites');
    arr.setSpritesEnabled(true);
    assert.equal(arr.usesSprites(), true);

    // setExportScale scales spriteSize along with resolution & textureSize, and restores cleanly
    arr.setExportScale(2);
    assert.ok(arr.getBufferSizes().every(s => s.resolution === 2048 && s.textureSize === 1024 && s.spriteSize === 2048));
    arr.setExportScale(1);
    assert.ok(arr.getBufferSizes().every(s => s.resolution === 1024 && s.textureSize === 512 && s.spriteSize === 1024));

    // VisualizationImage exposes usesPatternBuffer() and sprite program requirements
    const vi = VisualizationImage({ config: { enabled: true, useCrown: true } });
    assert.equal(typeof vi.usesPatternBuffer, 'function');
    assert.equal(vi.usesPatternBuffer(), true);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Stage 3: Per-image Z-depth, heightMap painting, duplication & Undo/Redo
// ═════════════════════════════════════════════════════════════════════════════
{
    // Standalone PatternImage depth & heightMap undo/redo
    const img = PatternImage();
    assert.equal(img.getDepth(), 0);
    assert.equal(img.getHeightScale(), 0);
    assert.equal(img.hasHeightMap(), false);
    assert.equal(img.getHeightMap(), null);

    const panelParams = img.getPanelParams({ onPaintDepth: () => {} });
    assert.ok('depth' in panelParams);
    assert.ok('heightScale' in panelParams);
    assert.ok('_paintDepthBtn' in panelParams);

    img.setDepth(0.25);
    assert.equal(img.getDepth(), 0.25);

    img.setHeightMap(SAMPLE_HEIGHT_PNG, { autoScale: true, recordUndo: true });
    await waitTask();
    assert.equal(img.hasHeightMap(), true);
    assert.equal(img.getHeightMap(), SAMPLE_HEIGHT_PNG);
    assert.ok(img.getHeightScale() > 0, 'autoScale sets a positive heightScale on first paint');
    assert.equal(img.getSpriteSpec().hasHeight, true);
    assert.equal(img.canUndo(), true);

    // Second stroke
    img.setHeightMap(SAMPLE_HEIGHT_PNG_2, { autoScale: false, recordUndo: true });
    await waitTask();
    assert.equal(img.getHeightMap(), SAMPLE_HEIGHT_PNG_2);

    // Undo second stroke -> back to first stroke
    img.undo();
    assert.equal(img.getHeightMap(), SAMPLE_HEIGHT_PNG);
    // Undo first stroke -> back to null heightMap
    img.undo();
    assert.equal(img.hasHeightMap(), false);
    // Redo -> restores first stroke
    img.redo();
    assert.equal(img.getHeightMap(), SAMPLE_HEIGHT_PNG);

    // Legacy preset load clears depth/heightScale/heightMap
    img.setParamsMap({ centerX: 0, centerY: 0, scale: 1, angle: 0 }, true);
    assert.equal(img.getDepth(), 0);
    assert.equal(img.getHeightScale(), 0);
    assert.equal(img.hasHeightMap(), false);

    // PatternImageArray: child heightMap undo/redo + duplicateImage preserves heightMap
    const arr = PatternImageArray({ initialCount: 1 });
    arr.getParams();
    const child = arr.getImages()[0];
    assert.equal(arr.canUndo(), false);

    child.setHeightMap(SAMPLE_HEIGHT_PNG, { autoScale: true, recordUndo: true });
    await waitTask();
    assert.equal(child.getHeightMap(), SAMPLE_HEIGHT_PNG);
    assert.equal(arr.canUndo(), true);

    arr.undo();
    assert.equal(arr.getImages()[0].hasHeightMap(), false, 'PatternImageArray undo reverts painted heightMap');
    arr.redo();
    assert.equal(arr.getImages()[0].getHeightMap(), SAMPLE_HEIGHT_PNG, 'PatternImageArray redo restores painted heightMap');

    // Duplicating an image preserves its painted heightMap
    const copy = arr.duplicateImage(0);
    assert.ok(copy);
    assert.equal(copy.getHeightMap(), SAMPLE_HEIGHT_PNG, 'duplicateImage copies painted heightMap');
}

console.log('sprites_and_zbuffer: OK');
