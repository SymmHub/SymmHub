/*
  tests/attractors/color_symmetry_layout.mjs — SymChaos colour symmetry, phase B of
  docs/symchaos_color_symmetry_plan.md: the histogram as a grid of cells, a cell for each
  class of the points (AttractorColorSym.layerGrid).

    1. one cell is the plain histogram: the buffer's width, no gutter, no limit
    2. the grid of n cells: columns and rows, the cells inside the texture and apart by the
       gutter, the memory and the texture size under their limits, the width narrowed only
       when it must be and then the largest that fits; the plan's table (5.3)
    3. the arithmetic of the accumulator's vertex shader, in JS: a hit of the pattern box
       lands in the cell of its class at the texel the cap reads, with one cell exactly as
       the plain histogram; the renderer's texel of a pixel
    4. the uniforms, the status text, the error when nothing fits
    5. AttractorColorSym gives the grid with the state, the status says it, too many
       classes are refused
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
    GroupMakerFactory,
    createAttractorColorSym,
    COLOR_RULE_LAST_FOLD,
    MAX_LAYERS,
    LAYER_GUTTER,
    LAYER_MEMORY_LIMIT,
    layerGrid,
    layerCellOrigin,
    layerUniforms,
    layerGridText,
} = await import('../../apps/attractors/js/modules.js');

const { Group } = await import('../../lib/invlib/invlib.js');
const { groupPresentation } = await import('../../lib/grouplib/GroupPresentation.js');
const { subgroupsData } = await import('../../lib/sublib/src/sublib.js');

const BYTES = 32;    // RGBA32F, the read and the write copy
const f32 = Math.fround;
let checks = 0;

/** the size of the texture of a grid of cols x rows cells of width c */
const texOf = (cols, rows, c, g) => [cols * c + (cols - 1) * g, rows * c + (rows - 1) * g];

// ═════════════════════════════════════════════════════════════════════════════
//  1. one cell
// ═════════════════════════════════════════════════════════════════════════════
for (const width of [64, 128, 500, 1000, 2048, 4096]) {
    const g = layerGrid({ n: 1, width });
    assert.deepEqual(g, { n: 1, sum: 1, cols: 1, rows: 1, cell: width, gutter: 0, pitch: width,
        texWidth: width, texHeight: width, bytes: BYTES * width * width, narrowed: false }, `one cell of ${width}`);
    // no limit for the plain histogram: it is what it always was
    assert.equal(layerGrid({ n: 1, width, memoryLimit: 1, maxTextureSize: 16 }).cell, width);
    checks++;
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. n cells
// ═════════════════════════════════════════════════════════════════════════════
for (const maxTextureSize of [16384, 4096, 2048]) {
    for (const width of [128, 512, 1000, 2048, 4096]) {
        for (let n = 2; n <= MAX_LAYERS; n++) {
            const g = layerGrid({ n, width, maxTextureSize });
            const label = `n ${n}, width ${width}, max texture ${maxTextureSize}`;
            assert.equal(g.n, n);
            assert.equal(g.cols, Math.ceil(Math.sqrt(n)), `${label}: columns`);
            assert.ok(g.cols * g.rows >= n && g.cols * (g.rows - 1) < n, `${label}: rows`);
            assert.equal(g.gutter, LAYER_GUTTER);
            assert.equal(g.pitch, g.cell + g.gutter);
            const [tw, th] = texOf(g.cols, g.rows, g.cell, g.gutter);
            assert.equal(g.texWidth, tw, `${label}: texture width`);
            assert.equal(g.texHeight, th, `${label}: texture height`);
            assert.equal(g.bytes, BYTES * tw * th);
            assert.ok(g.bytes <= LAYER_MEMORY_LIMIT, `${label}: ${g.bytes} bytes`);
            assert.ok(tw <= maxTextureSize && th <= maxTextureSize, `${label}: ${tw} x ${th}`);
            assert.ok(g.cell <= width && g.cell >= 16, `${label}: cell ${g.cell}`);
            assert.equal(g.narrowed, g.cell < width);
            if (g.narrowed) {
                // the largest that fits: a texel more and one of the limits is passed
                const [w1, h1] = texOf(g.cols, g.rows, g.cell + 1, g.gutter);
                assert.ok(BYTES * w1 * h1 > LAYER_MEMORY_LIMIT || w1 > maxTextureSize || h1 > maxTextureSize,
                    `${label}: cell ${g.cell} is not the largest that fits`);
            }
            // the cells: inside the texture, a gutter apart
            const org = [];
            for (let c = 0; c < n; c++) {
                const o = layerCellOrigin(g, c);
                assert.deepEqual(o, [(c % g.cols) * g.pitch, Math.floor(c / g.cols) * g.pitch]);
                assert.ok(o[0] >= 0 && o[1] >= 0 && o[0] + g.cell <= tw && o[1] + g.cell <= th, `${label}: cell ${c} outside the texture`);
                for (const p of org) {
                    const dx = Math.abs(o[0] - p[0]), dy = Math.abs(o[1] - p[1]);
                    assert.ok(dx >= g.pitch || dy >= g.pitch, `${label}: cells ${c} and another overlap or touch`);
                }
                org.push(o);
            }
            checks++;
        }
    }
}

// the plan's table (5.3), with the gutter: the grid and the width of a cell of 1000 under 256 MB
const table = [];
for (const n of [2, 3, 4, 5, 6, 7, 9, 10, 12, 13, 16, 20, 24]) {
    const g = layerGrid({ n, width: 1000 });
    // the largest width that fits, by counting down
    let c = 1000;
    const fits = w => { const [a, b] = texOf(g.cols, g.rows, w, LAYER_GUTTER); return BYTES * a * b <= LAYER_MEMORY_LIMIT; };
    while (!fits(c)) c--;
    assert.equal(g.cell, c, `n ${n}: cell ${g.cell}, counted ${c}`);
    table.push(`${n}: ${g.cols} x ${g.rows} of ${g.cell}${g.narrowed ? ' (narrowed)' : ''}, ${(g.bytes / 1e6).toFixed(0)} MB`);
}
assert.deepEqual([2, 4, 6].map(n => { const g = layerGrid({ n, width: 1000 }); return [g.cols, g.rows, g.cell]; }),
    [[2, 1, 1000], [2, 2, 1000], [3, 2, 1000]], 'two to six classes keep cells of 1000');
assert.ok(layerGrid({ n: 7, width: 1000 }).narrowed && layerGrid({ n: 9, width: 1000 }).cell === 926, 'nine classes: cells of 926');
checks++;

// ═════════════════════════════════════════════════════════════════════════════
//  3. the shader's arithmetic, in single precision
// ═════════════════════════════════════════════════════════════════════════════
/**
  accumulator.glsl.mjs for a hit at the box point (x, y) of class cls:
  null when dropped (outside the box), else the texel the cap reads in the cell and the
  hit's position in the texture's texels
*/
function shaderHit(grid, x, y, cls) {
    const res = [grid.texWidth, grid.texHeight];
    const ph = [f32(0.5 * f32(x + 1)), f32(0.5 * f32(y + 1))];
    if (grid.n === 1) {
        return { texel: [Math.trunc(f32(ph[0] * res[0])), Math.trunc(f32(ph[1] * res[1]))], pos: [f32(ph[0] * res[0]), f32(ph[1] * res[1])] };
    }
    if (Math.abs(x) > 1 || Math.abs(y) > 1) return null;
    if (cls < 0 || cls >= grid.n) cls = 0;
    const t = [Math.min(Math.trunc(f32(ph[0] * grid.cell)), grid.cell - 1), Math.min(Math.trunc(f32(ph[1] * grid.cell)), grid.cell - 1)];
    const o = layerCellOrigin(grid, cls);
    const pos = [f32(o[0] + f32(ph[0] * grid.cell)), f32(o[1] + f32(ph[1] * grid.cell))];
    return { texel: [o[0] + t[0], o[1] + t[1]], cellTexel: t, pos };
}

let mSeed = 4711;
const rnd = () => { mSeed = (mSeed * 1103515245 + 12345) & 0x7fffffff; return mSeed / 0x7fffffff; };
// a hit whose place in the texture, the cell's origin added in single precision, rounds across
// a texel's edge: drawn a texel beside the one the cap reads (the rasterizer's own rounding
// makes such cases with one cell too)
let edgeHits = 0, cellHits = 0, boxEdgeHits = 0;
for (const [n, width] of [[1, 1000], [2, 1000], [4, 1000], [7, 1000], [12, 512], [24, 2048]]) {
    const g = layerGrid({ n, width });
    for (let k = 0; k < 20000; k++) {
        // mostly in the box, some on its edges and outside
        const u = rnd();
        const x = u < 0.05 ? (rnd() < 0.5 ? -1 : 1) : (u < 0.1 ? 2.4 * rnd() - 1.2 : f32(2 * rnd() - 1));
        const y = f32(2 * rnd() - 1);
        const cls = Math.floor(rnd() * n);
        const h = shaderHit(g, x, y, cls);
        if (n === 1) {
            // the plain histogram: the texel and the position of before
            const ph = [f32(0.5 * f32(x + 1)), f32(0.5 * f32(y + 1))];
            assert.deepEqual(h.texel, [Math.trunc(f32(ph[0] * width)), Math.trunc(f32(ph[1] * width))]);
            continue;
        }
        if (Math.abs(x) > 1) { assert.equal(h, null, 'a hit outside the box is dropped'); continue; }
        const o = layerCellOrigin(g, cls);
        // the texel the cap reads is in the cell of the class, and the hit is drawn there
        assert.ok(h.texel[0] >= o[0] && h.texel[0] < o[0] + g.cell && h.texel[1] >= o[1] && h.texel[1] < o[1] + g.cell, `n ${n}: texel out of its cell`);
        assert.ok(h.pos[0] >= o[0] && h.pos[0] <= o[0] + g.cell && h.pos[1] >= o[1] && h.pos[1] <= o[1] + g.cell, `n ${n}: position out of its cell`);
        // the pixel the point covers is the texel the cap reads, but at a texel's edge
        const px = [Math.floor(h.pos[0]), Math.floor(h.pos[1])];
        if (Math.abs(x) === 1 || Math.abs(y) === 1) {
            // on the box's edge: the far edge is drawn beside the cell, as one cell clips it
            boxEdgeHits++;
            continue;
        }
        cellHits++;
        if (px[0] !== h.texel[0] || px[1] !== h.texel[1]) {
            const u = [f32(0.5 * f32(x + 1)) * g.cell, f32(0.5 * f32(y + 1)) * g.cell];
            const atEdge = u.some(v => Math.abs(v - Math.round(v)) < 1e-3);
            assert.ok(atEdge && Math.abs(px[0] - h.texel[0]) <= 1 && Math.abs(px[1] - h.texel[1]) <= 1,
                `n ${n}: the pixel drawn ${px} is not the texel read ${h.texel}, and not at an edge`);
            edgeHits++;
        }
        // the same box point in every class: the same texel of the cell
        const h0 = shaderHit(g, x, y, 0);
        assert.deepEqual(h.cellTexel, h0.cellTexel);
    }
    // a class out of range (a point not folded yet) goes to class 0
    if (n > 1) assert.deepEqual(shaderHit(g, 0.3, -0.2, n + 5).texel, shaderHit(g, 0.3, -0.2, 0).texel);
    // the renderer's texel of a pixel centre of a buffer of `width`: the cell's texel when not narrowed
    for (let i = 0; i < width; i += Math.max(1, width >> 6)) {
        const tc = f32(f32(i + 0.5) / width);
        const t = Math.min(Math.max(Math.trunc(f32(tc * g.cell)), 0), g.cell - 1);
        if (!g.narrowed) assert.equal(t, i, `n ${n}: pixel ${i} reads texel ${t}`);
        else assert.ok(Math.abs(t - i * g.cell / width) <= 1);
    }
    checks++;
}
assert.ok(edgeHits <= 0.002 * cellHits, `${edgeHits} of ${cellHits} hits drawn a texel beside the one read`);

// ═════════════════════════════════════════════════════════════════════════════
//  4. the uniforms, the text, the error
// ═════════════════════════════════════════════════════════════════════════════
{
    const g = layerGrid({ n: 4, width: 1000 });
    assert.deepEqual(layerUniforms(g), { uLayerCount: 4, uLayerSum: 4, uLayerCols: 2, uLayerCell: [1000, 1000], uLayerPitch: [1024, 1024] });
    assert.deepEqual(layerUniforms(layerGrid({ n: 1, width: 700 })), { uLayerCount: 1, uLayerSum: 1, uLayerCols: 1, uLayerCell: [700, 700], uLayerPitch: [700, 700] });
    assert.equal(layerGridText(g), '2 x 2 cells of 1000, 131 MB');
    assert.equal(layerGridText(layerGrid({ n: 9, width: 1000 })), '3 x 3 cells of 926 (memory), 256 MB');
    assert.throws(() => layerGrid({ n: 24, width: 1000, maxTextureSize: 64 }), /no room for 24 cells/);
    // a smaller limit narrows more
    assert.ok(layerGrid({ n: 4, width: 1000, memoryLimit: 32e6 }).cell < 500);
    checks++;
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the colour state gives the grid
// ═════════════════════════════════════════════════════════════════════════════
{
    const wp = GroupMakerFactory().getObject('Wallpaper');
    wp.getParams().type.setValue('*442');
    const gg = wp.getGroup();
    const group = (gg instanceof Group) ? gg : new Group(gg);
    const pres = groupPresentation(group);
    const sub = subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex: 4 }).subgroups.find(s => s.index === 4);
    assert.ok(sub, '*442 has a subgroup of index 4');
    const cs = createAttractorColorSym();
    cs.init(null);
    const cfg = { colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets };
    const st = cs.update(cfg, group, { width: 1000 });
    assert.ok(st && st.grid, 'the state has the grid');
    assert.deepEqual([st.grid.n, st.grid.cols, st.grid.rows, st.grid.cell], [4, 2, 2, 1000]);
    assert.match(cs.status(), /^index 4(, its domain not convex)?, 2 x 2 cells of 1000, 131 MB$/);
    const wide = cs.update(cfg, group, { width: 4096 });
    assert.ok(wide.grid.narrowed && wide.grid.bytes <= LAYER_MEMORY_LIMIT, 'a wide buffer narrows the cells');
    assert.match(cs.status(), /\(memory\)/);
    const small = cs.update(cfg, group, { width: 4096, maxTextureSize: 2048 });
    assert.ok(small.grid.texWidth <= 2048 && small.grid.texHeight <= 2048, 'the GL texture size');
    assert.equal(cs.update(cfg, group, { width: 1000, maxLayers: 3 }), null, 'more classes than the layers hold');
    assert.equal(cs.status(), 'no layers: index 4, at most 3');
    assert.ok(cs.update(cfg, group, { width: 1000 }), 'and back');
    checks++;
}

console.log('the grid at cells of 1000 under 256 MB:\n  ' + table.join('\n  '));
console.log(`hits inside the box: ${cellHits}, drawn a texel beside the one the cap reads (at a texel's edge): ${edgeHits}; on the box's edge: ${boxEdgeHits}`);
console.log(`color_symmetry_layout: ${checks} groups of checks, ALL PASSED`);
