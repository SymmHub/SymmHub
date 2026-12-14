/*
  tests/grouplib/orbifold_field.mjs — the orbifold field attractor's library
  (lib/grouplib/OrbifoldField.js, BumpField.js; docs/symchaos_orbifold_field_plan.md).

    node tests/grouplib/orbifold_field.mjs

    1. the group data: the 17 wallpaper groups (Group_WP's frames: the point group's order, the
       lattice's cell, F's area); the 7 friezes (rank 1, the axis, the window's area); rosettes
       (rank 0, the centre; no waves past order 64); hyperbolic and spherical groups (F's area
       in the metric is the orbifold's, -2 pi chi); a group of no such kind gets the square torus
    2. the waves: equivariant, v(gx) = A_g v(x), for every side map g, several seeds,
       frequencies and morphs, on the wallpaper groups, the friezes and rosettes; continuous
       across the cell (the strip) where they are reduced; the derivative's RMS is amp (the
       scale since 2026-12-14), the field's RMS amp·ℓ with the first version's scale
    3. the multipliers: the table of each wallpaper group is the one worked out in
       docs/symchaos_smooth_families_assessment.md, the friezes' and rosettes' the plan's
       (section 9.3); every map of a table carries the images of a point to images of its image;
       a frieze's or rosette's squeeze contracts across the axis or toward the centre; an
       unknown or failing multiplier gives the plain map (substituted)
    4. the GPU: the shaders' steps ported to JS and run on the uniforms (float32, as the GPU
       gets them) are orbifoldFieldMap (waves: wallpaper, frieze, rosette) and bumpFieldMap
       (bumps: the plane, the disk, the sphere); OF_MAX_WAVES and OB_MAX_POINTS the library's
    5. the bumps: continuous across every side of F (a point just inside and its twin just
       across, folded, map to one point of the orbifold) on wallpaper groups, friezes, rosettes,
       hyperbolic and spherical groups; at most OB_MAX_POINTS orbit points; the derivative's
       RMS over F is amp; a hyperbolic step stays in the disk
    6. the probe and the search: the attractor's search (searchChaoticMap, 120 probes at most,
       amp bisected, a frieze's or rosette's squeeze drawn, a hit inside the window with a
       margin and confirmed by a second probe) finds a chaotic map on every wallpaper group for
       every multiplier (an expansion by 3, √5 or √7 on p1, pg, p2, pm, p3 rarely missed), on the friezes and rosettes, and with bumps on every kind; a contraction is not
       chaotic (side 'cycle'); a very large field is past the window ('flat')
*/

import assert from 'node:assert/strict';

const G = await import('../../lib/grouplib/grouplib.js');
const { Group } = await import('../../lib/invlib/invlib.js');
const { ShaderFragments } = await import('../../lib/shaders/shaders.js');
const quiet = (fn) => { const l = console.log, w = console.warn, i = console.info; console.log = console.warn = console.info = () => {}; try { return fn(); } finally { console.log = l; console.warn = w; console.info = i; } };

// a seeded random (mulberry32)
function seeded(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// orbifold notation -> (IUC name, the point group's order)
const WP = {
    'O': ['p1', 1], 'XX': ['pg', 2], '*X': ['cm', 2], '**': ['pm', 2], '2222': ['p2', 2],
    '22X': ['pgg', 4], '22*': ['pmg', 4], '*2222': ['pmm', 4], '2*22': ['cmm', 4],
    '442': ['p4', 4], '4*2': ['p4g', 8], '*442': ['p4m', 8],
    '333': ['p3', 3], '3*3': ['p31m', 6], '*333': ['p3m1', 6], '632': ['p6', 6], '*632': ['p6m', 12],
};
// the friezes: the point group's order and the multipliers (plan 9.3)
const FRIEZES = {
    '*22∞': [4, 'x|c + v|-x|2x|-2x|3x|stretch'], '22∞': [2, 'x|c + v|-x|2x|-2x|3x|stretch'],
    '2*∞': [4, 'x|-x|3x'], '∞*': [2, 'x|c + v|-x|2x|-2x|3x|stretch'], '*∞∞': [2, 'x|c + v|-x|2x|-2x|3x|stretch'],
    '∞x': [2, 'x|-x|3x'], '∞∞': [1, 'x|c + v|-x|2x|-2x|3x|stretch'],
};
// rosettes: [type, n] -> the multipliers (the isometries that normalise it, and c + v)
const ROSETTES = [
    [['*n', 2], 'x|c + v|-x|ix'], [['*n', 3], 'x|c + v|-x|ωx'], [['*n', 5], 'x|c + v|-x'], [['*n', 6], 'x|c + v|-x|ix|ωx'],
    [['n', 2], 'x|c + v|-x|ix|ωx'], [['n', 7], 'x|c + v|-x|ix|ωx'], [['n', 12], 'x|c + v|-x|ix|ωx'],
];
// hyperbolic and spherical groups: their orbifold's area, -2 pi chi
const area237 = (k, l, m, mirror) => (mirror ? Math.PI : 2 * Math.PI) * Math.abs(1 - 1/k - 1/l - 1/m);
const CURVED = [
    ['Group_KLM', { K: 2, L: 3, M: 7 }, 'hyperbolic', area237(2, 3, 7, false)],
    ['Group_KLM', { K: 2, L: 4, M: 5, s: true }, 'hyperbolic', area237(2, 4, 5, true)],
    ['Group_KLM', { K: 4, L: 4, M: 4 }, 'hyperbolic', area237(4, 4, 4, false)],
    ['Group_KLM', { K: 2, L: 3, M: 5 }, 'spherical', 4 * Math.PI / 60],
    ['Group_Spherical', { type: '*532', n: 2 }, 'spherical', 4 * Math.PI / 120],
    ['Group_Spherical', { type: '332', n: 2 }, 'spherical', 4 * Math.PI / 12],
    ['Group_Spherical', { type: '2*n', n: 4 }, 'spherical', 4 * Math.PI / 16],
];

const make = (cls, params) => {
    const g0 = quiet(() => new G[cls](params).getGroup());
    return (g0 instanceof Group) ? g0 : new Group(g0);
};
const DATA = new Map();
for (const type of Object.keys(WP)) DATA.set(type, G.orbifoldGroupData(make('Group_WP', { type })));
const FDATA = new Map();
for (const type of Object.keys(FRIEZES)) FDATA.set(type, G.orbifoldGroupData(make('Group_Frieze', { type })));
const RDATA = ROSETTES.map(([[type, n]]) => G.orbifoldGroupData(make('Group_Rosette', { type, n })));
const CDATA = CURVED.map(([cls, p]) => G.orbifoldGroupData(make(cls, p)));

const tot = { groups: 0, checks: 0, maps: 0, gpu: 0, seams: 0 };
const apply = (g, x, y) => [g.A[0] * x + g.A[1] * y + g.t[0], g.A[2] * x + g.A[3] * y + g.t[1]];
const fName = (p) => JSON.stringify(p).replace(/"/g, '');
// a random point of the region a group's field is looked at: about o, or the window of F
function randomPoint(D, rnd, spread = 1.5) {
    if (D.rank === 1) {
        const { p, u, n } = D.axis, s = spread * D.cell * (2 * rnd() - 1), a = D.window.h * (2 * rnd() - 1);
        return [p[0] + s * u[0] + a * n[0], p[1] + s * u[1] + a * n[1]];
    }
    if (D.rank === 0) {
        const r = D.window.h * Math.sqrt(rnd()), th = 2 * Math.PI * rnd();
        return [D.centre[0] + r * Math.cos(th), D.centre[1] + r * Math.sin(th)];
    }
    return [D.origin[0] + (rnd() - 0.5) * 2 * spread * D.cell, D.origin[1] + (rnd() - 0.5) * 2 * spread * D.cell];
}
// the translation (x, y) is in L (a frieze's Z t, a rosette's 0): the residue's length
function latticeResidue(D, x, y) {
    if (D.rank === 0) return Math.hypot(x, y);
    const q0 = D.Bi[0] * x + D.Bi[1] * y, q1 = D.Bi[2] * x + D.Bi[3] * y;
    const e0 = q0 - Math.round(q0), e1 = D.rank === 1 ? q1 : q1 - Math.round(q1);
    return Math.hypot(D.B[0] * e0 + D.B[1] * e1, D.B[2] * e0 + D.B[3] * e1);
}
// the RMS of the Jacobian (Frobenius) of a field over points with weights
function jacobianRMS(field, pts, eta) {
    const a = [0, 0], b = [0, 0], c = [0, 0], d = [0, 0];
    let s = 0, w = 0;
    for (const [x, y, wt = 1] of pts) {
        field(x + eta, y, a); field(x - eta, y, b); field(x, y + eta, c); field(x, y - eta, d);
        const j = [(a[0] - b[0]) / (2 * eta), (c[0] - d[0]) / (2 * eta), (a[1] - b[1]) / (2 * eta), (c[1] - d[1]) / (2 * eta)];
        s += wt * (j[0] ** 2 + j[1] ** 2 + j[2] ** 2 + j[3] ** 2); w += wt;
    }
    return Math.sqrt(s / w);
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. the group data
// ═════════════════════════════════════════════════════════════════════════════
for (const [type, [iuc, order]] of Object.entries(WP)) {
    const D = DATA.get(type);
    assert.ok(D.euclidean && D.orbifold && D.kind === 'wallpaper' && D.rank === 2, `${iuc}: a wallpaper group`);
    assert.equal(D.order, order, `${iuc}: |G/L|`);
    assert.equal(D.reps.length, order);
    assert.ok(D.cell > 0 && Math.abs(D.areaF * order - D.cell * D.cell) < 1e-9 * D.cell * D.cell, `${iuc}: F's area is the cell's / |G/L|`);
    // B and its inverse
    const [a, b, c, d] = D.B, [e, f, g, h] = D.Bi;
    assert.ok(Math.abs(a * e + b * g - 1) < 1e-12 && Math.abs(a * f + b * h) < 1e-12 && Math.abs(c * e + d * g) < 1e-12 && Math.abs(c * f + d * h - 1) < 1e-12, `${iuc}: B⁻¹`);
    // the identity is a rep, every det ±1
    assert.ok(D.reps.some(r => Math.abs(r.A[0] - 1) + Math.abs(r.A[1]) + Math.abs(r.A[2]) + Math.abs(r.A[3] - 1) < 1e-12), `${iuc}: the identity`);
    for (const r of D.reps) assert.ok(Math.abs(Math.abs(r.det) - 1) < 1e-12, `${iuc}: an isometry`);
    tot.groups++;
}
for (const [type, [order]] of Object.entries(FRIEZES)) {
    const D = FDATA.get(type);
    assert.ok(D.euclidean && D.kind === 'frieze' && D.rank === 1 && D.wavesOK, `${type}: a frieze`);
    assert.equal(D.order, order, `${type}: the point group's order`);
    assert.deepEqual(D.periodic, [1, 0]);
    // the axis: along t, every element keeps it (the frames put it on y = 0 where it is fixed)
    const t = [D.B[0], D.B[2]];
    assert.ok(Math.abs(t[0] * D.axis.n[0] + t[1] * D.axis.n[1]) < 1e-12 && Math.abs(Math.hypot(...t) - D.cell) < 1e-12, `${type}: the axis along t`);
    for (const r of D.reps) {
        const q = apply(r, D.axis.p[0], D.axis.p[1]);
        assert.ok(Math.abs((q[0] - D.axis.p[0]) * D.axis.n[0] + (q[1] - D.axis.p[1]) * D.axis.n[1]) < 1e-9, `${type}: the axis kept`);
    }
    assert.ok(Math.abs(D.areaF - 2 * D.cell * D.cell / order) < 1e-12, `${type}: the window's area`);
    const W = G.ofWindowSamples(D);
    assert.ok(W && Math.abs(W.areaChart / D.areaF - 1) < 0.08, `${type}: the window's samples (${W && (W.areaChart / D.areaF).toFixed(3)})`);
    tot.groups++;
}
ROSETTES.forEach(([[type, n]], k) => {
    const D = RDATA[k];
    assert.ok(D.euclidean && D.kind === 'rosette' && D.rank === 0 && D.wavesOK, `${type} ${n}: a rosette`);
    assert.equal(D.order, type === 'n' ? n : 2 * n, `${type} ${n}: its order`);
    assert.ok(Math.hypot(...D.centre) < 1e-9, `${type} ${n}: the centre`);
    const W = G.ofWindowSamples(D);
    assert.ok(W && Math.abs(W.areaChart / D.areaF - 1) < 0.08, `${type} ${n}: the window's samples (${W && (W.areaChart / D.areaF).toFixed(3)})`);
    tot.groups++;
});
{
    const D = G.orbifoldGroupData(make('Group_Rosette', { type: '*n', n: 40 }));
    assert.ok(D.kind === 'rosette' && D.order === 80 && !D.wavesOK, '*40: no waves past order 64');
    assert.equal(G.makeOrbifoldField(D, { seed: 3 }).n, 0);
}
CURVED.forEach(([cls, p, kind, area], k) => {
    const D = CDATA[k];
    assert.ok(D.curved && D.orbifold && !D.euclidean && D.kind === kind && !D.wavesOK, `${cls} ${fName(p)}: ${kind}`);
    assert.equal(D.geometry, kind === 'hyperbolic' ? 1 : 2);
    assert.ok(Math.abs(D.areaF / area - 1) < 0.04, `${cls} ${fName(p)}: F's area in the metric ${D.areaF.toFixed(4)} ~ ${area.toFixed(4)}`);
    assert.deepEqual([...G.multiplierTable(D).keys()], [G.OF_IDENTITY], 'a curved group: the identity only');
    tot.groups++;
});
{
    const D = G.orbifoldGroupData(null);
    assert.ok(!D.euclidean && !D.orbifold && D.kind === 'none');
    assert.equal(D.order, 1);
    assert.deepEqual([...G.multiplierTable(D).keys()], [G.OF_IDENTITY], 'the torus: the identity only');
    const F = G.makeOrbifoldField(D, { seed: 3, multiplier: '-x' });
    assert.ok(F.substituted && F.multiplier === G.OF_IDENTITY, 'the torus: no multiplier');
    // periodic on the unit square
    const p = [0, 0], q = [0, 0];
    G.orbifoldFieldAt(F, 0.3, 0.7, p); G.orbifoldFieldAt(F, 1.3, -0.3, q);
    assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-12, 'the torus: periodic');
    assert.equal(G.makeBumpField(D, { seed: 3 }), null, 'the torus: no bumps');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. the waves
// ═════════════════════════════════════════════════════════════════════════════
function equivariance(D, F, rnd, label, count = 60) {
    const a = [0, 0], b = [0, 0];
    let worst = 0, vmax = 0;
    for (let k = 0; k < count; k++) {
        const [x, y] = randomPoint(D, rnd);
        G.orbifoldFieldAt(F, x, y, a);
        vmax = Math.max(vmax, Math.hypot(a[0], a[1]));
        for (const g of D.gens) {
            const [gx, gy] = apply(g, x, y);
            G.orbifoldFieldAt(F, gx, gy, b);
            const ex = g.A[0] * a[0] + g.A[1] * a[1], ey = g.A[2] * a[0] + g.A[3] * a[1];
            worst = Math.max(worst, Math.hypot(b[0] - ex, b[1] - ey));
            tot.checks++;
        }
    }
    assert.ok(vmax > 0 && worst <= 1e-9 * vmax, `${label}: v(gx) = A v(x) (${(worst / vmax).toExponential(1)})`);
    return vmax;
}
{
    const rnd = seeded(11);
    const a = [0, 0], b = [0, 0];
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type);
        for (const [seed, freq, morph] of [[1, 1, 0], [6, 2, 0], [17, 2, 0.4], [123, 3, 0.9], [9, 4, 0]]) {
            const amp = 3, curl = 0.5;
            const F = G.makeOrbifoldField(D, { seed, freq, morph, amp, curl });
            assert.ok(F.n > 0 && F.n <= G.OF_MAX_WAVES, `${iuc} seed ${seed} freq ${freq}: ${F.n} waves`);
            const vmax = equivariance(D, F, rnd, `${iuc} seed ${seed} freq ${freq} morph ${morph}`);
            // the derivative's RMS over a cell: amp when curl mixes two unit parts at right angles
            // on average (orthogonal in L² only on average: allow 30%)
            const pts = [];
            for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) {
                const u = (i + 0.5) / 24, w = (j + 0.5) / 24;
                pts.push([D.origin[0] + D.B[0] * u + D.B[1] * w, D.origin[1] + D.B[2] * u + D.B[3] * w]);
            }
            const want = amp * Math.sqrt(curl * curl + (1 - curl) * (1 - curl));
            const rms = jacobianRMS((x, y, o) => G.orbifoldFieldAt(F, x, y, o), pts, 1e-5 * D.cell);
            assert.ok(rms > 0.7 * want && rms < 1.3 * want, `${iuc} seed ${seed} freq ${freq}: the derivative's RMS ${rms.toFixed(3)} ~ ${want.toFixed(3)}`);
            // the first version's scale: the field's RMS amp·ℓ
            if (freq <= 2) {
                const Fg = G.makeOrbifoldField(D, { seed, freq, morph, amp: 0.3, curl, scale: G.OF_SCALE_GRADIENT });
                let ms = 0;
                for (const [x, y] of pts) { G.orbifoldFieldAt(Fg, x, y, a); ms += a[0] * a[0] + a[1] * a[1]; }
                const rmsg = Math.sqrt(ms / pts.length), wantg = 0.3 * D.cell * Math.sqrt(curl * curl + (1 - curl) * (1 - curl));
                assert.ok(rmsg > 0.7 * wantg && rmsg < 1.3 * wantg, `${iuc} seed ${seed}: the gradient scale's RMS ${rmsg.toFixed(4)} ~ ${wantg.toFixed(4)}`);
            }
            // continuous across the cell where it is reduced mod L
            for (const s of [[1, 0], [0, 1]]) {
                const x0 = D.origin[0] + 0.37 * D.B[s[1]], y0 = D.origin[1] + 0.37 * D.B[2 + s[1]];
                const e = 1e-7 * D.cell, dx = D.B[s[0]] * e, dy = D.B[2 + s[0]] * e;
                G.orbifoldFieldAt(F, x0 - dx, y0 - dy, a); G.orbifoldFieldAt(F, x0 + dx, y0 + dy, b);
                assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4 * vmax, `${iuc}: continuous across the cell's side`);
            }
        }
    }
    // friezes and rosettes: waves of their own
    for (const [type] of Object.entries(FRIEZES)) {
        const D = FDATA.get(type);
        for (const [seed, freq, morph] of [[1, 1, 0], [6, 2, 0.3], [41, 4, 0]]) {
            const F = G.makeOrbifoldField(D, { seed, freq, morph, amp: 3, curl: 0.5 });
            assert.ok(F.n > 0 && F.n <= G.OF_MAX_WAVES, `${type} seed ${seed}: ${F.n} waves`);
            const vmax = equivariance(D, F, rnd, `${type} seed ${seed} freq ${freq}`);
            // periodic along t, continuous where reduced
            const [x0, y0] = randomPoint(D, rnd), t = [D.B[0], D.B[2]];
            G.orbifoldFieldAt(F, x0, y0, a); G.orbifoldFieldAt(F, x0 + 3 * t[0], y0 + 3 * t[1], b);
            assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 * vmax, `${type}: periodic along t`);
        }
    }
    ROSETTES.forEach(([[type, n]], k) => {
        const D = RDATA[k];
        for (const [seed, freq] of [[2, 1], [33, 3]]) {
            const F = G.makeOrbifoldField(D, { seed, freq, amp: 3, curl: 0.5 });
            assert.ok(F.n > 0 && F.n <= G.OF_MAX_WAVES, `${type} ${n} seed ${seed}: ${F.n} waves`);
            equivariance(D, F, rnd, `${type} ${n} seed ${seed}`);
        }
    });
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. the multipliers
// ═════════════════════════════════════════════════════════════════════════════
const ALL = Object.keys(WP);
const EXPECTED = {
    'x': ALL,
    'c + v': ALL.filter(t => !['XX', '22X', '22*', '4*2'].includes(t)),
    '-x': ALL,
    '2x': ALL.filter(t => !['XX', '22X', '22*', '4*2'].includes(t)),
    '-2x': ALL.filter(t => !['XX', '22X', '22*', '4*2'].includes(t)),
    '3x': ALL,
    'ix': ['O', '22X', '*2222', '2*22', '442', '4*2', '*442'],
    '(1+i)x': ['O', '442', '*442'],
    '(2+i)x': ['O', '442'],
    'ωx': ['333', '3*3', '*333', '632', '*632'],
    '(1-ω)x': ['333', '632', '*632'],
    '(3+ω)x': ['333', '632'],
    'stretch': ['O', '2222', 'XX', '**', '22*', '*2222'],
    'cat': ['O', '2222'],
};
assert.deepEqual(Object.keys(EXPECTED).sort(), G.OF_MULTIPLIERS.map(m => m.name ?? m).sort(), 'every multiplier has its row');
// every map of the table: F(gx) = h F(x) for some h of G (a rep composed with a translation of L)
function carriesImages(D, F, rnd, label, count = 20) {
    const pa = [0, 0], pb = [0, 0];
    for (let k = 0; k < count; k++) {
        const [x, y] = randomPoint(D, rnd, 1);
        G.orbifoldFieldMap(F, x, y, pa);
        const g = D.gens[Math.floor(rnd() * D.gens.length)];
        const [gx, gy] = apply(g, x, y);
        G.orbifoldFieldMap(F, gx, gy, pb);
        let best = Infinity;
        for (const r of D.reps) {
            const [hx, hy] = apply(r, pa[0], pa[1]);
            best = Math.min(best, latticeResidue(D, pb[0] - hx, pb[1] - hy));
        }
        assert.ok(best < 1e-9 * D.cell, `${label}: F(gx) is an image of F(x) (${best.toExponential(1)})`);
        tot.maps++;
    }
}
{
    const rnd = seeded(5);
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type);
        const table = G.multiplierTable(D);
        const want = Object.keys(EXPECTED).filter(m => EXPECTED[m].includes(type)).sort();
        assert.deepEqual([...table.keys()].sort(), want, `${iuc}: the multipliers`);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 4, freq: 2, amp: 2, curl: 0.5, multiplier: name, table });
            assert.ok(!F.substituted && F.multiplier === name, `${iuc} ${name}: used`);
            carriesImages(D, F, rnd, `${iuc} ${name}`);
        }
        // a multiplier that does not pass: the plain map
        const fails = G.OF_MULTIPLIERS.map(m => m.name ?? m).find(m => !table.has(m));
        if (fails) {
            const F = G.makeOrbifoldField(D, { seed: 4, multiplier: fails, table });
            assert.ok(F.substituted && F.multiplier === G.OF_IDENTITY, `${iuc} ${fails}: substituted`);
        }
    }
    const F = G.makeOrbifoldField(DATA.get('O'), { seed: 4, multiplier: 'no such map' });
    assert.ok(F.substituted && F.multiplier === G.OF_IDENTITY, 'an unknown multiplier: substituted');
    // friezes and rosettes: their tables, the maps carry images, the squeeze
    for (const [type, [, names]] of Object.entries(FRIEZES)) {
        const D = FDATA.get(type), table = G.multiplierTable(D);
        assert.equal([...table.keys()].join('|'), names, `${type}: the multipliers`);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 4, freq: 2, amp: 2, curl: 0.5, multiplier: name, table, squeeze: 0.7 });
            carriesImages(D, F, rnd, `${type} ${name}`);
        }
        const I = G.makeOrbifoldField(D, { seed: 4, table, squeeze: 0.7 });
        const { u, n } = D.axis, Lu = [I.L[0] * u[0] + I.L[1] * u[1], I.L[2] * u[0] + I.L[3] * u[1]], Ln = [I.L[0] * n[0] + I.L[1] * n[1], I.L[2] * n[0] + I.L[3] * n[1]];
        assert.ok(Math.hypot(Lu[0] - u[0], Lu[1] - u[1]) < 1e-12 && Math.hypot(Ln[0] - 0.7 * n[0], Ln[1] - 0.7 * n[1]) < 1e-12, `${type}: the squeeze across the axis`);
        assert.deepEqual(I.K, [1, 0, 0, 1], `${type}: the field not squeezed`);
    }
    ROSETTES.forEach(([[type, n], names], k) => {
        const D = RDATA[k], table = G.multiplierTable(D);
        assert.equal([...table.keys()].join('|'), names, `${type} ${n}: the multipliers`);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 4, freq: 2, amp: 2, curl: 0.5, multiplier: name, table, squeeze: 0.6 });
            carriesImages(D, F, rnd, `${type} ${n} ${name}`);
            if (name === 'c + v') assert.deepEqual(F.L, [0, 0, 0, 0], 'c + v: no squeeze');
            else if (name === G.OF_IDENTITY) assert.deepEqual(F.L, [0.6, 0, 0, 0.6], `${type} ${n}: the squeeze toward the centre`);
        }
    });
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the GPU
// ═════════════════════════════════════════════════════════════════════════════
const f32 = Math.fround;
const mv = (m, v) => [f32(f32(m[0] * v[0]) + f32(m[2] * v[1])), f32(f32(m[1] * v[0]) + f32(m[3] * v[1]))];
{
    const glsl = ShaderFragments.orbifoldField;
    assert.ok(typeof glsl === 'string' && glsl.includes('vec2 ofMap(vec2 z)'), 'the chunk is registered');
    assert.equal(Number(glsl.match(/#define OF_MAX_WAVES (\d+)/)[1]), G.OF_MAX_WAVES, 'OF_MAX_WAVES');
    function ofMap(u, z) {
        const q = mv(u.uOfLatInv, [f32(z[0] - u.uOfOrigin[0]), f32(z[1] - u.uOfOrigin[1])]);
        const r = mv(u.uOfLat, [f32(q[0] - u.uOfPeriodic[0] * Math.floor(q[0])), f32(q[1] - u.uOfPeriodic[1] * Math.floor(q[1]))]);
        let v = [0, 0];
        for (let i = 0; i < G.OF_MAX_WAVES; i++) {
            if (i >= u.uOfWaveCount) break;
            const W = u.uOfWave.subarray(8 * i, 8 * i + 4), P = u.uOfWave.subarray(8 * i + 4, 8 * i + 6);
            const th = f32(f32(W[0] * r[0]) + f32(W[1] * r[1]));
            const c = f32(Math.cos(th)), s = f32(Math.sin(th));
            v = [f32(v[0] + f32(W[2] * c) + f32(P[0] * s)), f32(v[1] + f32(W[3] * c) + f32(P[1] * s))];
        }
        const Lz = mv(u.uOfL, [f32(z[0] - u.uOfC[0]), f32(z[1] - u.uOfC[1])]), Kv = mv(u.uOfK, v);
        return [f32(u.uOfC[0] + Lz[0] + Kv[0]), f32(u.uOfC[1] + Lz[1] + Kv[1])];
    }
    const rnd = seeded(9);
    const out = [0, 0];
    const cases = [...['O', '22X', '*2222', '442', '*442', '333', '*632'].map(t => [WP[t][0], DATA.get(t)]),
        ...['*22∞', '∞x', '22∞'].map(t => [t, FDATA.get(t)]), ['*6', RDATA[3]], ['7', RDATA[5]]];
    for (const [label, D] of cases) {
        const table = G.multiplierTable(D);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 21, freq: 3, amp: 3, curl: 0.3, multiplier: name, table, squeeze: 0.7 });
            const u = G.orbifoldFieldUniforms(F);
            assert.ok(u.uOfWave instanceof Float32Array && u.uOfWave.length === 8 * G.OF_MAX_WAVES, 'uOfWave');
            assert.equal(u.uOfWaveCount, F.n);
            assert.deepEqual(u.uOfPeriodic, D.periodic);
            for (const k of ['uOfLat', 'uOfLatInv', 'uOfL', 'uOfK']) assert.ok(u[k] instanceof Float32Array && u[k].length === 4, k);
            let worst = 0;
            for (let k = 0; k < 30; k++) {
                const z = randomPoint(D, rnd, 1);
                const g = ofMap(u, z);
                G.orbifoldFieldMap(F, z[0], z[1], out);
                worst = Math.max(worst, Math.hypot(g[0] - out[0], g[1] - out[1]));
                tot.gpu++;
            }
            assert.ok(worst < 2e-5 * D.cell, `${label} ${name}: the shader's step (${(worst / D.cell).toExponential(1)})`);
        }
    }
}
{
    const glsl = ShaderFragments.orbifoldBumps;
    assert.ok(typeof glsl === 'string' && glsl.includes('vec2 obMap(vec2 z)'), 'the bumps chunk is registered');
    assert.equal(Number(glsl.match(/#define OB_MAX_POINTS (\d+)/)[1]), G.OB_MAX_POINTS, 'OB_MAX_POINTS');
    // obMap ported: float32 throughout
    const cMul = (a, b) => [f32(f32(a[0] * b[0]) - f32(a[1] * b[1])), f32(f32(a[0] * b[1]) + f32(a[1] * b[0]))];
    const cDiv = (a, b) => { const d = f32(f32(b[0] * b[0]) + f32(b[1] * b[1])); return [f32(f32(f32(a[0] * b[0]) + f32(a[1] * b[1])) / d), f32(f32(f32(a[1] * b[0]) - f32(a[0] * b[1])) / d)]; };
    function obField(U, u) {
        const u2 = f32(u[0] * u[0] + u[1] * u[1]), sg = U.uObGeometry === 1 ? -1 : 1;
        let ga = [0, 0], gb = [0, 0];
        for (let i = 0; i < U.uObCount; i++) {
            const q = U.uObPoint.subarray(4 * i, 4 * i + 4);
            const d = [f32(u[0] - q[0]), f32(u[1] - q[1])], e2 = f32(d[0] * d[0] + d[1] * d[1]);
            let delta, grad;
            if (U.uObGeometry === 0) { delta = e2; grad = [2 * d[0], 2 * d[1]]; }
            else {
                const A = f32(1 + sg * u2), B = f32(1 + sg * f32(q[0] * q[0] + q[1] * q[1]));
                delta = f32(e2 / f32(A * B));
                grad = [0, 1].map(j => f32(f32(2 * A * d[j] - sg * 2 * e2 * u[j]) / f32(A * A * B)));
            }
            const t = f32(delta / U.uObDeltaR);
            if (t < 1) {
                const w = f32(-3 * (1 - t) * (1 - t) / U.uObDeltaR);
                ga = [f32(ga[0] + q[2] * w * grad[0]), f32(ga[1] + q[2] * w * grad[1])];
                gb = [f32(gb[0] + q[3] * w * grad[0]), f32(gb[1] + q[3] * w * grad[1])];
            }
        }
        const lam = U.uObGeometry === 0 ? 1 : f32(2 / Math.max(1 + sg * u2, 1e-12));
        return [f32((U.uObKa * ga[0] - U.uObKb * gb[1]) / (lam * lam)), f32((U.uObKa * ga[1] + U.uObKb * gb[0]) / (lam * lam))];
    }
    function obExp(U, u, v) {
        const s = U.uObGeometry === 1 ? -1 : 1;
        const w = [f32(v[0] / (1 + s * (u[0] * u[0] + u[1] * u[1]))), f32(v[1] / (1 + s * (u[0] * u[0] + u[1] * u[1])))];
        const wl = Math.hypot(...w);
        if (wl < 1e-30) return u;
        const rho = U.uObGeometry === 1 ? Math.tanh(wl) : Math.tan(Math.min(wl, 1.5));
        const z = [f32(rho * w[0] / wl), f32(rho * w[1] / wl)];
        const ubar = [u[0], -u[1]], m = cMul(ubar, z);
        return cDiv([z[0] + u[0], z[1] + u[1]], [1 - s * m[0], -s * m[1]]);
    }
    function obMap(U, z) {
        let u = [f32((z[0] - U.uObChart[0]) / U.uObChart[2]), f32((z[1] - U.uObChart[1]) / U.uObChart[2])];
        if (U.uObGeometry === 1) { const r2 = u[0] * u[0] + u[1] * u[1]; if (r2 >= 1) u = [u[0] / (r2 * 1.0000001), u[1] / (r2 * 1.0000001)]; }
        let v = obField(U, u);
        if (U.uObGeometry === 0) {
            v = [v[0] * U.uObChart[2], v[1] * U.uObChart[2]];
            const Lz = mv(U.uObL, [f32(z[0] - U.uObC[0]), f32(z[1] - U.uObC[1])]), Kv = mv(U.uObK, v);
            return [f32(U.uObC[0] + Lz[0] + Kv[0]), f32(U.uObC[1] + Lz[1] + Kv[1])];
        }
        const e = obExp(U, u, v);
        return [f32(U.uObChart[0] + U.uObChart[2] * e[0]), f32(U.uObChart[1] + U.uObChart[2] * e[1])];
    }
    const rnd = seeded(19);
    const out = [0, 0];
    const cases = [['p4', DATA.get('442'), '2x'], ['p6m', DATA.get('*632'), 'x'], ['*22∞', FDATA.get('*22∞'), '-x'], ['*6', RDATA[3], 'ix'],
        ...CURVED.map(([cls, p], k) => [`${cls} ${fName(p)}`, CDATA[k], 'x'])];
    for (const [label, D, name] of cases) {
        const B = G.makeBumpField(D, { seed: 8, freq: 2, amp: 4, curl: 0.4, multiplier: name, squeeze: 0.7 });
        assert.ok(B && B.n > 0 && B.n <= G.OB_MAX_POINTS && !B.substituted, `${label}: bumps (${B && B.n} points)`);
        const U = G.bumpFieldUniforms(B);
        assert.ok(U.uObPoint instanceof Float32Array && U.uObPoint.length === 4 * G.OB_MAX_POINTS && U.uObCount === B.n, 'uObPoint');
        const W = G.ofWindowSamples(D);
        let worst = 0;
        for (let k = 0; k < 40; k++) {
            const p = W.pts[Math.floor(rnd() * W.pts.length)];
            const g = obMap(U, [p[0], p[1]]);
            G.bumpFieldMap(B, p[0], p[1], out);
            worst = Math.max(worst, Math.hypot(g[0] - out[0], g[1] - out[1]));
            tot.gpu++;
        }
        assert.ok(worst < 5e-5 * D.cell, `${label}: the bumps shader's step (${(worst / D.cell).toExponential(1)})`);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the bumps
// ═════════════════════════════════════════════════════════════════════════════
{
    const rnd = seeded(23);
    // x just inside F, y just across a side, folded: f(x) and f(y_F) are one point of the orbifold
    function seams(D, map, label) {
        const W = G.ofWindowSamples(D);
        let worst = 0, n = 0;
        for (let k = 0; k < 150; k++) {
            const s = W.pts[Math.floor(rnd() * W.pts.length)], th = 2 * Math.PI * rnd();
            let x = [s[0], s[1]], y = null;
            for (let t = 0; t < 400 && !y; t++) {
                const q = [x[0] + 0.02 * W.h * Math.cos(th), x[1] + 0.02 * W.h * Math.sin(th)];
                const f = G.standardFoldPoint(D.sides, q, 1);
                if (!f.inDomain || f.steps > 0) y = q; else x = q;
            }
            if (!y || !G.ofInWindow(D, y[0], y[1])) continue;
            for (let it = 0; it < 40; it++) {
                const mid = [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2], f = G.standardFoldPoint(D.sides, mid, 1);
                if (f.inDomain && f.steps === 0) x = mid; else y = mid;
            }
            const yF = G.ofFoldInto(D, y[0], y[1]);
            if (!yF.ok) continue;
            const a = map(x[0], x[1], [0, 0]), b = map(yF.x, yF.y, [0, 0]);
            const fa = G.ofFoldInto(D, a[0], a[1]), fb = G.ofFoldInto(D, b[0], b[1]);
            let d = Math.hypot(fa.x - fb.x, fa.y - fb.y);
            if (d > 1e-6 * D.cell) for (const sm of D.sideMaps) for (const mm of [sm, G.sideMapInverse(sm)]) {
                const q = G.sideMapApply(mm, fb.x, fb.y, [0, 0]);
                d = Math.min(d, Math.hypot(fa.x - q[0], fa.y - q[1]));
            }
            worst = Math.max(worst, d); n++; tot.seams++;
        }
        assert.ok(n > 20 && worst < 1e-5 * D.cell, `${label}: continuous across the sides (${n} pairs, ${(worst / D.cell).toExponential(1)})`);
    }
    const cases = [['p4', DATA.get('442')], ['pgg', DATA.get('22X')], ['p6m', DATA.get('*632')],
        ...['*22∞', '2*∞', '∞x', '∞∞'].map(t => [t, FDATA.get(t)]), ['*6', RDATA[3]], ['7', RDATA[5]],
        ['n 40', G.orbifoldGroupData(make('Group_Rosette', { type: 'n', n: 40 }))],
        ...CURVED.map(([cls, p], k) => [`${cls} ${fName(p)}`, CDATA[k]])];
    for (const [label, D] of cases) {
        const table = G.multiplierTable(D);
        for (const name of [...table.keys()].filter(m => table.get(m).across > 0).slice(0, 3)) {
            for (const [seed, freq] of [[3, 1], [11, 3]]) {
                const B = G.makeBumpField(D, { seed, freq, amp: 4, curl: 0.4, multiplier: name, table });
                assert.ok(B && B.n > 0 && B.n <= G.OB_MAX_POINTS, `${label}: at most OB_MAX_POINTS orbit points (${B && B.n})`);
                seams(D, (x, y, o) => G.bumpFieldMap(B, x, y, o), `${label} ${name} seed ${seed} freq ${freq}`);
            }
        }
        // the derivative's RMS over F (metric weights): amp
        const B = G.makeBumpField(D, { seed: 5, amp: 4, curl: 0, table });
        const W = G.ofWindowSamples(D);
        const pts = W.pts.filter((p, i) => i % Math.max(1, Math.floor(W.pts.length / 200)) === 0)
            .map(p => [(p[0] - D.chartC[0]) / D.chartS, (p[1] - D.chartC[1]) / D.chartS, p[2]]);
        const rms = jacobianRMS((x, y, o) => G.bumpFieldAtChart(B, x, y, o), pts, 1e-5);
        assert.ok(Math.abs(rms / 4 - 1) < 0.1, `${label}: the bumps' derivative RMS ${rms.toFixed(3)} ~ 4`);
        // c + v does not run with bumps
        if (table.has('c + v')) assert.ok(G.makeBumpField(D, { seed: 5, multiplier: 'c + v', table }).substituted, `${label}: c + v substituted`);
    }
    // a hyperbolic step stays in the disk
    const D = CDATA[0], B = G.makeBumpField(D, { seed: 2, amp: 30, curl: 0.5 }), W = G.ofWindowSamples(D), o = [0, 0];
    for (const p of W.pts) {
        G.bumpFieldMap(B, p[0], p[1], o);
        const u = [(o[0] - D.chartC[0]) / D.chartS, (o[1] - D.chartC[1]) / D.chartS];
        assert.ok(Math.hypot(...u) < 1, 'the geodesic step stays in the disk');
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. the probe and the search
// ═════════════════════════════════════════════════════════════════════════════
function searchOn(D, table, multiplier, rnd, { bumps = false, freq = 1 } = {}) {
    const { amp, curl } = G.multiplierSearchRange(multiplier);
    const ent = table.get(multiplier);
    const squeezes = D.rank < 2 && ent.across > 0;
    return G.searchChaoticMap(
        (P) => {
            const F = bumps ? G.makeBumpField(D, { ...P, multiplier, table }) : G.makeOrbifoldField(D, { ...P, multiplier, table });
            return G.probeOrbifoldMap(D, bumps ? (x, y, out) => G.bumpFieldMap(F, x, y, out) : (x, y, out) => G.orbifoldFieldMap(F, x, y, out), { random: rnd });
        },
        () => ({ seed: 1 + Math.floor(rnd() * 99999), amp: amp[0], curl: curl[0] + (curl[1] - curl[0]) * rnd(), freq, morph: 0,
                 squeeze: squeezes ? (0.5 + 0.45 * rnd()) / Math.max(1, ent.across) : 1 }),
        { tries: 120, ampRange: amp, lyap0: ent.lyap0, random: rnd });
}
{
    // the search of the attractor (attractor_orbifold_field.js: randomize, fitToGroup,
    // searchChaoticMap): a seed and a curl drawn from the multiplier's range, amp bisected in
    // its range toward the window; at most 120 probes. No one set of parameters is chaotic on
    // every group (the plan, section 6): the search finds one on each, for each multiplier
    // the group allows, for several seeds of the random; an expansion by 3, √5 or √7 on a
    // group with few folds (p1, pg, p2, pm, p3) may rarely be missed (the best is kept). A hit
    // has a margin inside the window and passes a second probe (chaoticWithMargin, confirm)
    const HARD = ['3x', '(2+i)x', '(3+ω)x'];
    let searches = 0, probes = 0, most = 0, missed = 0;
    for (const rs of [77, 1, 2, 3]) {
        const rnd = seeded(rs);
        for (const [type, [iuc]] of Object.entries(WP)) {
            const D = DATA.get(type), table = G.multiplierTable(D);
            for (const multiplier of table.keys()) {
                const { amp } = G.multiplierSearchRange(multiplier);
                const res = searchOn(D, table, multiplier, rnd);
                if (!res.found) {
                    assert.ok(HARD.includes(multiplier) && D.order <= 3, `${iuc} ${multiplier} (random ${rs}): the search finds a chaotic map`);
                    missed++;
                }
                assert.ok(res.params.amp >= amp[0] && res.params.amp <= amp[1], 'amp in its range');
                searches++; probes += res.probes; most = Math.max(most, res.probes);
            }
        }
    }
    assert.ok(missed <= 5, `${missed} searches missed`);
    console.log(`the search, wallpaper waves: ${searches} searches (groups × multipliers × 4), chaotic after ${(probes / searches).toFixed(1)} probes on average, ${most} at most, ${missed} missed`);
    // friezes, rosettes, and the bumps on every kind
    let s2 = 0, p2 = 0, m2 = 0;
    const rnd = seeded(31);
    const runs = [];
    for (const [type] of Object.entries(FRIEZES)) {
        const D = FDATA.get(type), table = G.multiplierTable(D);
        for (const m of table.keys()) runs.push([`${type} ${m}`, D, table, m, false]);
        runs.push([`${type} bumps`, D, table, G.OF_IDENTITY, true]);
    }
    ROSETTES.forEach(([[type, n]], k) => {
        const D = RDATA[k], table = G.multiplierTable(D);
        for (const m of table.keys()) runs.push([`${type} ${n} ${m}`, D, table, m, false]);
        runs.push([`${type} ${n} bumps`, D, table, G.OF_IDENTITY, true]);
    });
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type), table = G.multiplierTable(D);
        for (const m of [G.OF_IDENTITY, '-x', '2x'].filter(m => table.has(m))) runs.push([`${iuc} bumps ${m}`, D, table, m, true]);
    }
    CURVED.forEach(([cls, p], k) => runs.push([`${cls} ${fName(p)} bumps`, CDATA[k], G.multiplierTable(CDATA[k]), G.OF_IDENTITY, true]));
    for (const [label, D, table, m, bumps] of runs) {
        for (const freq of [1, 3]) {
            const res = searchOn(D, table, m, rnd, { bumps, freq });
            if (!res.found) m2++;
            s2++; p2 += res.probes;
            assert.ok(res.found || m2 <= 2, `${label} freq ${freq}: the search finds a chaotic map`);
        }
    }
    console.log(`the search, friezes, rosettes and bumps: ${s2} searches, chaotic after ${(p2 / s2).toFixed(1)} probes on average, ${m2} missed`);
    // a locked amp: proposals only, the best kept
    {
        const D = DATA.get('22*'), rnd = seeded(4);
        const res = G.searchChaoticMap(
            (P) => { const F = G.makeOrbifoldField(D, P); return G.probeOrbifoldMap(D, (x, y, out) => G.orbifoldFieldMap(F, x, y, out), { random: rnd }); },
            () => ({ seed: 1 + Math.floor(rnd() * 99999), amp: 0.02, curl: rnd() }),
            { tries: 5, random: rnd });
        assert.ok(!res.found && res.probes === 5 && res.params.amp === 0.02 && res.probe.side === 'cycle', 'a tiny field: cycles, the best kept');
    }
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type);
        // a contraction to a point: not chaotic
        const c = G.probeOrbifoldMap(D, (x, y, out) => { out[0] = D.origin[0] + 0.5 * (x - D.origin[0]); out[1] = D.origin[1] + 0.5 * (y - D.origin[1]); return out; }, { random: seeded(2) });
        assert.ok(!c.chaotic && c.lyap < 0 && c.side === 'cycle', `${iuc}: a contraction (lyap ${c.lyap.toFixed(2)})`);
        // a very large field: past the window
        const L = G.makeOrbifoldField(D, { seed: 6, amp: 80, curl: 0.5 });
        const l = G.probeOrbifoldMap(D, (x, y, out) => G.orbifoldFieldMap(L, x, y, out), { random: seeded(3) });
        assert.ok(!l.chaotic && l.side === 'flat', `${iuc}: amp 80 is past the window (cover ${l.cover.toFixed(2)}, lyap ${l.lyap.toFixed(2)})`);
    }
}

console.log(`groups: ${tot.groups}; equivariance: ${tot.checks} checks; multipliers: ${tot.maps} images; the shaders' steps: ${tot.gpu} points; seams: ${tot.seams} pairs`);
console.log('orbifold_field: all passed');
