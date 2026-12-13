/*
  tests/symhublib/density_layers.mjs — the colour picture of density layers
  (lib/symhublib/DensityLayers.js; SymChaos's colour symmetry, phase C of
  docs/symchaos_color_symmetry_plan.md)

    node tests/symhublib/density_layers.mjs

  1. the permutations of the sides from the class table (layerSidePerms), composed along a
     fold as orbits (fastFoldPoint, the CPU twin of the fold buffer), give for every class c
     the class a fold started in c ends in: perm[c] is the cell colour c reads (the plan's
     2.3 as a repository test); the fold with permutations folds the point as the plain fold
  2. the colour symmetry of the permutations: g = the inverse of the pairing transform of
     side i takes p to q, and the colours at q are those at p permuted by g:
     perm_q[c] = perm_p[next[c][i]]
  3. the shader's inverse of a packed permutation (layersInverse) on the bits, in JS
  4. the palette: n hues of the cosine palette, each the one before turned by 1/n of the
     circle about the grey axis (the shader's hueTurn): the hue shift and the palette agree
  5. the uniforms (densityLayersUniforms, densityToneUniforms) and the shaders' names for them
  6. densityLayersProblem, the pattern data's getDensityLayers, SymChaos's parameter

  Wallpaper, frieze, spherical groups and the hyperbolic *237, their subgroups of small index
  from the catalogue (sublib).
*/

import assert from 'node:assert/strict';

import { Group_WP, Group_Frieze, Group_Spherical, buildFastFoldPlan, fastFoldPoint } from '../../lib/grouplib/grouplib.js';
import { makeHyperbolicTriangle } from '../../lib/grouplib/Group_KLM.js';
import { Group, iPoint } from '../../lib/invlib/invlib.js';
import { buildSubgroupDomain, subgroupDomainTable } from '../../lib/grouplib/SubgroupDomain.js';
import { groupPresentation } from '../../lib/grouplib/GroupPresentation.js';
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import {
    layerSidePerms,
    defaultLayerColors,
    densityLayersUniforms,
    densityToneUniforms,
    densityLayersProblem,
    DENSITY_COLORINGS,
    DENSITY_COLORING_PALETTE,
    DENSITY_COLORING_HUE_SHIFT,
    makePatternData,
    packPerm,
    MAX_COLORS_COUNT,
} from '../../lib/symhublib/symhublib.js';
import { ShaderFragments } from '../../lib/shaders/shaders.js';

const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};

let mSeed = 20261213;
function rnd() { mSeed = (Math.imul(mSeed, 1664525) + 1013904223) >>> 0; return mSeed / 4294967296; }

const MAX_FOLD = 2000;
const SAMPLES = 24;

/** the subgroups of index 2 .. maxIndex of the catalogue, at most `each` of an index */
function subgroupsOf(group, maxIndex, each = 3, presentation = null) {
    const pres = presentation || groupPresentation(group);
    const data = quiet(() => subgroupsData({ name: 'g', gens: pres.gens, relators: pres.relators, maxIndex }));
    const out = [];
    for (let index = 2; index <= maxIndex; index++) out.push(...data.subgroups.filter(s => s.index === index).slice(0, each));
    return out;
}

const CASES = [];
for (const type of ['*442', '442', '632', '3*3', '2222', '22*'])
    CASES.push({ label: `wallpaper ${type}`, make: () => new Group_WP({ type }).getGroup(), radius: 1.5, maxIndex: 4 });
for (const type of ['*22∞', '2*∞', '∞*', '∞x'])
    CASES.push({ label: `frieze ${type}`, make: () => new Group_Frieze({ type, a: 0.5 }).getGroup(), radius: 1.5, maxIndex: 4 });
for (const type of ['332', '432'])
    CASES.push({ label: `spherical ${type}`, make: () => new Group_Spherical({ type, subtype: 0 }).getGroup(), radius: 2.5, maxIndex: 4 });
{
    // the reflection group *237: sides s0, s1 meet at PI/2, s0, s2 at PI/3, s1, s2 at PI/7
    const s = quiet(() => makeHyperbolicTriangle(Math.PI / 2, Math.PI / 3, Math.PI / 7));
    CASES.push({ label: 'hyperbolic *237', make: () => new Group({ s, t: s.map(sp => [sp]) }), radius: 0.85, maxIndex: 7,
                 presentation: { gens: 'a b c', relators: 'a^2, b^2, c^2, (a*b)^2, (a*c)^3, (b*c)^7' } });
}

const tot = { groups: 0, subgroups: 0, points: 0, classes: 0, symmetry: 0, symmetrySkipped: 0 };

// ═════════════════════════════════════════════════════════════════════════════
//  1 and 2. the permutations of the fold against the classes, and their symmetry
// ═════════════════════════════════════════════════════════════════════════════
for (const c of CASES) {
    const g0 = quiet(c.make);
    const group = (g0 instanceof Group) ? g0 : new Group(g0);
    const m = group.getFundDomain().length;
    const plan = quiet(() => buildFastFoldPlan(group));
    const subs = subgroupsOf(group, c.maxIndex, 3, c.presentation);
    assert.ok(subs.length > 0, `${c.label}: no subgroups`);
    tot.groups++;
    const tInv = group.getReverseITransforms();
    for (const sub of subs) {
        const domain = quiet(() => buildSubgroupDomain({ group, cosets: sub.cosets }));
        const next = subgroupDomainTable(domain).next;
        const n = next.length;
        const label = `${c.label} ${sub.subgroup || sub.cosets} (index ${n})`;
        tot.subgroups++;

        const sidePerms = layerSidePerms(next);
        assert.equal(sidePerms.length, m, `${label}: a permutation a side`);
        for (let i = 0; i < m; i++) {
            assert.equal(sidePerms[i].length, n);
            for (let k = 0; k < n; k++) assert.equal(sidePerms[i][k], next[k][i], `${label}: side ${i} class ${k}`);
            assert.equal(new Set(sidePerms[i]).size, n, `${label}: side ${i} is a permutation`);
        }
        assert.equal(densityLayersProblem({ n, next, texture: {} }, m), '', `${label}: the layers fit the group`);

        const foldPerm = (xy) => fastFoldPoint(group, xy, { plan, sidePerms, useOrbit: true, maxResidualSteps: MAX_FOLD });
        for (let k = 0; k < SAMPLES; k++) {
            const a = 2 * Math.PI * rnd(), r = c.radius * Math.sqrt(rnd());
            const p = [r * Math.cos(a), r * Math.sin(a)];
            const f = foldPerm(p);
            if (!f.inDomain) continue;
            tot.points++;
            // the plain fold folds the point the same way
            const plain = fastFoldPoint(group, p, { plan, maxResidualSteps: MAX_FOLD });
            assert.ok(plain.inDomain && Math.hypot(plain.p[0] - f.p[0], plain.p[1] - f.p[1]) < 1e-12,
                `${label}: the fold with permutations moves the point elsewhere`);
            // 1. perm[c]: the class a fold started in class c ends in
            for (let cls = 0; cls < n; cls++) {
                const fc = fastFoldPoint(group, p, { plan, subNext: next, initClass: cls, maxResidualSteps: MAX_FOLD });
                assert.equal(f.perm[cls], fc.cls, `${label}: point ${k}: colour ${cls} reads cell ${f.perm[cls]}, the fold started in ${cls} ends in ${fc.cls}`);
                tot.classes++;
            }
            // 2. the colour symmetry: q = t_i^-1 (p), perm_q[c] = perm_p[next[c][i]]
            for (let i = 0; i < m; i++) {
                const qp = tInv[i].inverseTransform(iPoint([p[0], p[1], 0, 0]));
                const q = [qp.v[0], qp.v[1]];
                if (!Number.isFinite(q[0]) || !Number.isFinite(q[1])) continue;
                const fq = foldPerm(q);
                // the same point of F (not on a side of a tile, where the folds may part)
                if (!fq.inDomain || Math.hypot(fq.p[0] - f.p[0], fq.p[1] - f.p[1]) > 1e-9) { tot.symmetrySkipped++; continue; }
                for (let cls = 0; cls < n; cls++) {
                    assert.equal(fq.perm[cls], f.perm[next[cls][i]],
                        `${label}: point ${k}, side ${i}: colour ${cls} at q reads cell ${fq.perm[cls]}, colour ${next[cls][i]} at p reads ${f.perm[next[cls][i]]}`);
                }
                tot.symmetry++;
            }
        }
    }
}
assert.ok(tot.points > 500 && tot.symmetry > 1000, `too few points tried: ${JSON.stringify(tot)}`);
console.log(`  1, 2: ${tot.groups} groups, ${tot.subgroups} subgroups, ${tot.points} points, ${tot.classes} classes `
    + `read as the fold started there; colour symmetry under the side transforms ${tot.symmetry} times (${tot.symmetrySkipped} on sides, skipped)`);

// ═════════════════════════════════════════════════════════════════════════════
//  3. the shader's inverse of a packed permutation (densityLayers.glsl.mjs layersInverse)
// ═════════════════════════════════════════════════════════════════════════════
{
    // get_perm_val of permutations24.glsl.mjs
    const getPermVal = (perm, i) => {
        const comp = Math.floor(i / 6);
        const shift = (i - comp * 6) * 5;
        return (perm[comp] >>> shift) & 0x1f;
    };
    // layersInverse, the same arithmetic on 32-bit words
    const layersInverse = (perm, n) => {
        const inv = new Uint32Array(4);
        for (let c = 0; c < n; c++) {
            const j = getPermVal(perm, c);
            const comp = Math.floor(j / 6);
            inv[comp] = (inv[comp] | (c << ((j - comp * 6) * 5))) >>> 0;
        }
        return inv;
    };
    let tried = 0;
    for (const n of [2, 3, 4, 5, 6, 7, 11, 12, 13, 17, 23, 24]) {
        for (let k = 0; k < 20; k++) {
            const p = Array.from({ length: n }, (_, i) => i);
            for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
            const inv = layersInverse(packPerm(p), n);
            for (let c = 0; c < n; c++) assert.equal(getPermVal(inv, p[c]), c, `n ${n}: the inverse of ${p}`);
            tried++;
        }
    }
    console.log(`  3: the inverse of ${tried} packed permutations of 2 to ${MAX_COLORS_COUNT} classes`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the palette and the hue shift
// ═════════════════════════════════════════════════════════════════════════════
{
    // the shader's hueTurn: rgb turned by a about the grey axis
    const hueTurn = (rgb, a) => {
        const k = 1 / Math.sqrt(3);
        const cs = Math.cos(a), sn = Math.sin(a);
        const kx = [k * (rgb[2] - rgb[1]), k * (rgb[0] - rgb[2]), k * (rgb[1] - rgb[0])];   // cross(k, rgb)
        const kd = k * (rgb[0] + rgb[1] + rgb[2]);
        return rgb.map((v, i) => v * cs + kx[i] * sn + k * kd * (1 - cs));
    };
    // SymChaos's points' colours (coloring_hue)
    const colorHue = t => [0.5 + 0.5 * Math.cos(2 * Math.PI * t), 0.5 + 0.5 * Math.cos(2 * Math.PI * (t - 1 / 3)), 0.5 + 0.5 * Math.cos(2 * Math.PI * (t - 2 / 3))];
    for (const n of [2, 3, 4, 6, 7, 24]) {
        const cols = defaultLayerColors(n);
        assert.equal(cols.length, n);
        for (let c = 0; c < n; c++) {
            const want = colorHue(c / n);
            for (let i = 0; i < 3; i++) assert.ok(Math.abs(cols[c][i] - want[i]) < 1e-12, `palette ${n}: colour ${c}`);
            // the next colour is this one turned by 1/n of the circle, as the hue shift turns class c
            const turned = hueTurn(cols[c], 2 * Math.PI / n);
            const nextCol = cols[(c + 1) % n];
            for (let i = 0; i < 3; i++) assert.ok(Math.abs(turned[i] - nextCol[i]) < 1e-12, `palette ${n}: colour ${c} turned is not colour ${c + 1}`);
        }
    }
    // the hue shift of any point's colour: colour t turned by d is colour t + d
    for (let k = 0; k < 50; k++) {
        const t = rnd(), d = rnd();
        const a = hueTurn(colorHue(t), 2 * Math.PI * d), b = colorHue(t + d);
        for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-12, 'hueTurn moves along the points\' colours');
    }
    // the shader's hueTurn is the one above
    const src = ShaderFragments.densityLayers;
    assert.match(src, /vec3 hueTurn\(vec3 rgb, float a\)\{[^}]*const vec3 k = vec3\(0\.5773502691896258\);[^}]*return rgb \* cs \+ cross\(k, rgb\) \* sn \+ k \* \(dot\(k, rgb\) \* \(1\. - cs\)\);/,
        'the shader turns the hue about the grey axis');
    console.log('  4: the palette is the points\' colours at n equal steps of hue, each step the hue shift\'s turn');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the uniforms and the shaders' names for them
// ═════════════════════════════════════════════════════════════════════════════
{
    const tone = { scale: 12.5, contrast: 1.1, brightness: 0.3, gamma: 2.2, saturation: 0.8, dynamicRange: 0.1, invert: true };
    const tu = densityToneUniforms(tone);
    assert.deepEqual(tu, { uToneScale: 12.5, uToneBrightness: 0.3, uToneContrast: 1.1, uToneGamma: 2.2,
                           uToneSaturation: 0.8, uToneDynamicRange: 0.1, uToneInvert: true });
    const next = [[1, 0, 2], [0, 2, 1], [2, 1, 0]];
    const tex = { texture: 'tex' };
    const lu = densityLayersUniforms({ texture: tex, n: 3, cols: 2, rows: 2, cell: 1000, pitch: 1024, next, tone, coloring: DENSITY_COLORING_PALETTE });
    assert.equal(lu.uLayers, tex);
    assert.equal(lu.uLayerCount, 3);
    assert.equal(lu.uLayerCols, 2);
    assert.equal(lu.uLayerCell, 1000);
    assert.equal(lu.uLayerPitch, 1024);
    assert.equal(lu.uLayerHueShift, false);
    assert.equal(lu.uLayerColors.length, 3 * MAX_COLORS_COUNT);
    const def = defaultLayerColors(3);
    for (let c = 0; c < 3; c++) for (let i = 0; i < 3; i++) assert.ok(Math.abs(lu.uLayerColors[3 * c + i] - def[c][i]) < 1e-6);
    for (let k = 9; k < lu.uLayerColors.length; k++) assert.equal(lu.uLayerColors[k], 0);
    for (const [k, v] of Object.entries(tu)) assert.equal(lu[k], v, `the tone's ${k}`);
    const own = densityLayersUniforms({ texture: tex, n: 2, cols: 2, rows: 1, cell: 10, pitch: 34, next: [[1], [0]], tone,
        coloring: DENSITY_COLORING_HUE_SHIFT, colors: [[1, 0, 0], [0, 0, 1]] });
    assert.equal(own.uLayerHueShift, true);
    assert.deepEqual(Array.from(own.uLayerColors.slice(0, 6)), [1, 0, 0, 0, 0, 1]);
    assert.deepEqual(DENSITY_COLORINGS, ['palette', 'hue shift']);

    // every uniform the JS sets is declared, with its type, in the shaders
    const uniformsOf = (src) => new Map([...src.matchAll(/uniform\s+(?:highp\s+)?(\w+)\s+(\w+)(\[[^\]]+\])?\s*;/g)].map(m => [m[2], m[1]]));
    const toneU = uniformsOf(ShaderFragments.densityTone);
    const layerU = uniformsOf(ShaderFragments.densityLayers);
    const types = { uToneScale: 'float', uToneBrightness: 'float', uToneContrast: 'float', uToneGamma: 'float', uToneSaturation: 'float',
                    uToneDynamicRange: 'float', uToneInvert: 'bool', uLayers: 'sampler2D', uLayerCount: 'int', uLayerCols: 'int',
                    uLayerCell: 'int', uLayerPitch: 'int', uLayerHueShift: 'bool', uLayerColors: 'vec3',
                    uLayerOrbits: 'bool', uLayerHome: 'int' };
    for (const k of Object.keys(lu)) {
        const t = toneU.get(k) || layerU.get(k);
        assert.equal(t, types[k], `the shaders declare ${k} as ${types[k]}, not ${t}`);
    }
    assert.match(ShaderFragments.densityLayers, /uniform vec3 uLayerColors\[MAX_COLORS_COUNT\];/);
    // SymChaos's plain picture takes the same tone mapping (no tone uniforms of its own)
    const { draw_hist_frag } = await import('../../apps/attractors/js/shaders/draw_hist_frag.glsl.mjs');
    assert.match(draw_hist_frag, /outColor = densityTone\(state\.r, state\.gba\);/);
    for (const old of ['brightness', 'contrast', 'gamma', 'scale', 'saturation', 'dynamicRange', 'invert'])
        assert.ok(!new RegExp(`uniform\\s+\\w+\\s+${old}\\s*;`).test(draw_hist_frag), `draw_hist_frag still declares ${old}`);
    console.log(`  5: the uniforms of the cells, the palette and the tone, ${Object.keys(lu).length} names as the shaders declare them`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. what fits, the pattern data, SymChaos's parameter
// ═════════════════════════════════════════════════════════════════════════════
{
    const good = { n: 2, next: [[1, 0], [0, 1]], texture: {} };
    assert.equal(densityLayersProblem(good, 2), '');
    assert.match(densityLayersProblem(null, 2), /no layers/);
    assert.match(densityLayersProblem({ ...good, n: 1, next: [[0, 0]] }, 2), /classes/);
    assert.match(densityLayersProblem({ n: 25, next: Array.from({ length: 25 }, () => [0]), texture: {} }, 1), /classes/);
    assert.match(densityLayersProblem(good, 3), /sides/);
    assert.match(densityLayersProblem({ ...good, next: [[1, 2], [0, 1]] }, 2), /out of range/);
    assert.match(densityLayersProblem({ ...good, texture: null }, 2), /texture/);
    assert.match(densityLayersProblem({ n: 2, next: Array.from({ length: 2 }, () => new Array(33).fill(0)), texture: {} }, 33), /sides/);

    const plain = makePatternData({ mainBuffer: { read: 'r' } });
    assert.equal(plain.getDensityLayers, undefined, 'no layers without the getter');
    assert.equal(plain.getMainBuffer().read, 'r');
    const getter = () => good;
    const withLayers = makePatternData({ mainBuffer: { read: 'r' }, getDensityLayers: getter });
    assert.equal(withLayers.getDensityLayers, getter);
    console.log('  6: the problems of layers that do not fit, the pattern data\'s getter');
}

console.log('density_layers: all passed');
