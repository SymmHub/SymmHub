/*
  tests/grouplib/orbifold_field.mjs — the orbifold field attractor's library
  (lib/grouplib/OrbifoldField.js, docs/symchaos_orbifold_field_plan.md).

    node tests/grouplib/orbifold_field.mjs

    1. the group data of the 17 wallpaper groups (Group_WP's frames): the point group's order,
       the lattice's cell, F's area; a group that is not a wallpaper group gets the square torus
    2. the field is equivariant, v(gx) = A_g v(x), for every side map g, several seeds,
       frequencies and morphs, and continuous across the cell where the field is reduced mod L;
       it has waves, at most OF_MAX_WAVES; ∇a and J∇b are scaled to RMS amp·ℓ together
    3. the multipliers: the table of each group is the one worked out in
       docs/symchaos_smooth_families_assessment.md; every map of the table carries the images
       of a point to images of its image (F(gx) and F(x) fold to one point); an unknown or
       failing multiplier gives the plain map z + v (substituted)
    4. the GPU: the shader's step ported to JS and run on the uniforms (float32, as the GPU
       gets them) is orbifoldFieldMap; the GLSL's OF_MAX_WAVES is the library's
    5. the probe and the search: the attractor's search (searchChaoticMap, 120 probes at most,
       amp bisected) finds a chaotic map on every group, for every multiplier of its table
       (an expansion by 3 or √5 on p1, pg, p2, pm rarely missed);
       a contraction is not chaotic (side 'cycle'); a large field (amp 3) is past the window (it covers F or its
       exponent is above the window's)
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
const groupOf = (type) => {
    const g0 = quiet(() => new G.Group_WP({ type }).getGroup());
    return (g0 instanceof Group) ? g0 : new Group(g0);
};
const DATA = new Map();
for (const type of Object.keys(WP)) DATA.set(type, G.orbifoldGroupData(groupOf(type)));

const tot = { groups: 0, checks: 0, maps: 0, gpu: 0 };
const apply = (g, x, y) => [g.A[0] * x + g.A[1] * y + g.t[0], g.A[2] * x + g.A[3] * y + g.t[1]];

// ═════════════════════════════════════════════════════════════════════════════
//  1. the group data
// ═════════════════════════════════════════════════════════════════════════════
for (const [type, [iuc, order]] of Object.entries(WP)) {
    const D = DATA.get(type);
    assert.ok(D.euclidean, `${iuc}: a wallpaper group`);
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
{
    const D = G.orbifoldGroupData(null);
    assert.equal(D.euclidean, false);
    assert.equal(D.order, 1);
    assert.deepEqual([...G.multiplierTable(D).keys()], [G.OF_IDENTITY], 'the torus: the identity only');
    const F = G.makeOrbifoldField(D, { seed: 3, multiplier: '-x' });
    assert.ok(F.substituted && F.multiplier === G.OF_IDENTITY, 'the torus: no multiplier');
    // periodic on the unit square
    const p = [0, 0], q = [0, 0];
    G.orbifoldFieldAt(F, 0.3, 0.7, p); G.orbifoldFieldAt(F, 1.3, -0.3, q);
    assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-12, 'the torus: periodic');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. the field
// ═════════════════════════════════════════════════════════════════════════════
{
    const rnd = seeded(11);
    const a = [0, 0], b = [0, 0];
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type);
        for (const [seed, freq, morph] of [[1, 1, 0], [6, 2, 0], [17, 2, 0.4], [123, 3, 0.9], [9, 4, 0]]) {
            const amp = 0.3, curl = 0.5;
            const F = G.makeOrbifoldField(D, { seed, freq, morph, amp, curl });
            assert.ok(F.n > 0 && F.n <= G.OF_MAX_WAVES, `${iuc} seed ${seed} freq ${freq}: ${F.n} waves`);
            let worst = 0, vmax = 0, ms = 0, N = 0;
            for (let k = 0; k < 60; k++) {
                const x = D.origin[0] + (rnd() - 0.5) * 3 * D.cell, y = D.origin[1] + (rnd() - 0.5) * 3 * D.cell;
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
            assert.ok(worst <= 1e-9 * vmax, `${iuc} seed ${seed} freq ${freq} morph ${morph}: v(gx) = A v(x) (${(worst / vmax).toExponential(1)})`);
            // RMS over a cell: amp·ℓ when curl mixes two unit fields at right angles on average
            // (the two parts are orthogonal in L² only on average: allow 30%)
            for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
                const u = (i + 0.5) / 40, w = (j + 0.5) / 40;
                const x = D.origin[0] + D.B[0] * u + D.B[1] * w, y = D.origin[1] + D.B[2] * u + D.B[3] * w;
                G.orbifoldFieldAt(F, x, y, a); ms += a[0] * a[0] + a[1] * a[1]; N++;
            }
            const rms = Math.sqrt(ms / N), want = amp * D.cell * Math.sqrt(curl * curl + (1 - curl) * (1 - curl));
            assert.ok(rms > 0.7 * want && rms < 1.3 * want, `${iuc} seed ${seed}: RMS ${rms.toFixed(4)} ~ ${want.toFixed(4)}`);
            // continuous across the cell where it is reduced mod L
            for (const s of [[1, 0], [0, 1]]) {
                const x0 = D.origin[0] + 0.37 * D.B[s[1]], y0 = D.origin[1] + 0.37 * D.B[2 + s[1]];
                const e = 1e-7 * D.cell, dx = D.B[s[0]] * e, dy = D.B[2 + s[0]] * e;
                G.orbifoldFieldAt(F, x0 - dx, y0 - dy, a); G.orbifoldFieldAt(F, x0 + dx, y0 + dy, b);
                assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4 * vmax, `${iuc}: continuous across the cell's side`);
            }
        }
    }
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
{
    const rnd = seeded(5);
    const pa = [0, 0], pb = [0, 0];
    for (const [type, [iuc]] of Object.entries(WP)) {
        const D = DATA.get(type);
        const table = G.multiplierTable(D);
        const want = Object.keys(EXPECTED).filter(m => EXPECTED[m].includes(type)).sort();
        assert.deepEqual([...table.keys()].sort(), want, `${iuc}: the multipliers`);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 4, freq: 2, amp: 0.2, curl: 0.5, multiplier: name, table });
            assert.ok(!F.substituted && F.multiplier === name, `${iuc} ${name}: used`);
            // F(gx) ~ F(x): the same point of the orbifold
            for (let k = 0; k < 20; k++) {
                const x = D.origin[0] + (rnd() - 0.5) * 2 * D.cell, y = D.origin[1] + (rnd() - 0.5) * 2 * D.cell;
                G.orbifoldFieldMap(F, x, y, pa);
                const g = D.gens[Math.floor(rnd() * D.gens.length)];
                const [gx, gy] = apply(g, x, y);
                G.orbifoldFieldMap(F, gx, gy, pb);
                // F(gx) = h F(x) for some h of G: an element is a rep composed with a translation of L
                let best = Infinity;
                for (const r of D.reps) {
                    const [hx, hy] = apply(r, pa[0], pa[1]);
                    const dx = pb[0] - hx, dy = pb[1] - hy;
                    const q0 = D.Bi[0] * dx + D.Bi[1] * dy, q1 = D.Bi[2] * dx + D.Bi[3] * dy;
                    const e0 = q0 - Math.round(q0), e1 = q1 - Math.round(q1);
                    best = Math.min(best, Math.hypot(D.B[0] * e0 + D.B[1] * e1, D.B[2] * e0 + D.B[3] * e1));
                }
                assert.ok(best < 1e-9 * D.cell, `${iuc} ${name}: F(gx) is an image of F(x) (${best.toExponential(1)})`);
                tot.maps++;
            }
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
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the GPU
// ═════════════════════════════════════════════════════════════════════════════
{
    const glsl = ShaderFragments.orbifoldField;
    assert.ok(typeof glsl === 'string' && glsl.includes('vec2 ofMap(vec2 z)'), 'the chunk is registered');
    assert.equal(Number(glsl.match(/#define OF_MAX_WAVES (\d+)/)[1]), G.OF_MAX_WAVES, 'OF_MAX_WAVES');
    const f32 = Math.fround;
    const mv = (m, v) => [f32(f32(m[0] * v[0]) + f32(m[2] * v[1])), f32(f32(m[1] * v[0]) + f32(m[3] * v[1]))];
    const fract = (x) => f32(x - Math.floor(x));
    function ofMap(u, z) {
        const q = mv(u.uOfLatInv, [f32(z[0] - u.uOfOrigin[0]), f32(z[1] - u.uOfOrigin[1])]);
        const r = mv(u.uOfLat, [fract(q[0]), fract(q[1])]);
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
    for (const type of ['O', '22X', '*2222', '442', '*442', '333', '*632']) {
        const D = DATA.get(type), table = G.multiplierTable(D);
        for (const name of table.keys()) {
            const F = G.makeOrbifoldField(D, { seed: 21, freq: 3, amp: 0.4, curl: 0.3, multiplier: name, table });
            const u = G.orbifoldFieldUniforms(F);
            assert.ok(u.uOfWave instanceof Float32Array && u.uOfWave.length === 8 * G.OF_MAX_WAVES, 'uOfWave');
            assert.equal(u.uOfWaveCount, F.n);
            for (const k of ['uOfLat', 'uOfLatInv', 'uOfL', 'uOfK']) assert.ok(u[k] instanceof Float32Array && u[k].length === 4, k);
            let worst = 0;
            for (let k = 0; k < 30; k++) {
                const z = [D.origin[0] + (rnd() - 0.5) * 2 * D.cell, D.origin[1] + (rnd() - 0.5) * 2 * D.cell];
                const g = ofMap(u, z);
                G.orbifoldFieldMap(F, z[0], z[1], out);
                worst = Math.max(worst, Math.hypot(g[0] - out[0], g[1] - out[1]));
                tot.gpu++;
            }
            assert.ok(worst < 2e-5 * D.cell, `${WP[type][0]} ${name}: the shader's step (${(worst / D.cell).toExponential(1)})`);
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the probe
// ═════════════════════════════════════════════════════════════════════════════
{
    // the search of the attractor (attractor_orbifold_field.js: randomize, fitToGroup,
    // searchChaoticMap): a seed and a curl drawn from the multiplier's range, amp bisected in
    // its range toward the window; at most 120 probes. No one set of parameters is chaotic on
    // every group (the plan, section 6): the search finds one on each, for each multiplier
    // the group allows, for several seeds of the random; an expansion by 3 or √5 on a group
    // with few folds (p1, pg, p2, pm) may rarely be missed (the best is kept)
    const SEARCH_TRIES = 120, HARD = ['3x', '(2+i)x'];
    let searches = 0, probes = 0, most = 0, missed = 0;
    for (const rs of [77, 1, 2, 3]) {
        const rnd = seeded(rs);
        for (const [type, [iuc]] of Object.entries(WP)) {
            const D = DATA.get(type), table = G.multiplierTable(D);
            for (const multiplier of table.keys()) {
                const { amp, curl } = G.multiplierSearchRange(multiplier);
                const res = G.searchChaoticMap(
                    (P) => { const F = G.makeOrbifoldField(D, { ...P, multiplier, table }); return G.probeOrbifoldMap(D, (x, y, out) => G.orbifoldFieldMap(F, x, y, out), { random: rnd }); },
                    () => ({ seed: 1 + Math.floor(rnd() * 99999), amp: amp[0], curl: curl[0] + (curl[1] - curl[0]) * rnd(), freq: 1, morph: 0 }),
                    { tries: SEARCH_TRIES, ampRange: amp, lyap0: table.get(multiplier).lyap0, random: rnd });
                if (!res.found) {
                    assert.ok(HARD.includes(multiplier) && D.order <= 2, `${iuc} ${multiplier} (random ${rs}): the search finds a chaotic map`);
                    missed++;
                }
                assert.ok(res.params.amp >= amp[0] && res.params.amp <= amp[1], 'amp in its range');
                searches++; probes += res.probes; most = Math.max(most, res.probes);
            }
        }
    }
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
        // a large field: past the window
        const L = G.makeOrbifoldField(D, { seed: 6, amp: 3, curl: 0.5 });
        const l = G.probeOrbifoldMap(D, (x, y, out) => G.orbifoldFieldMap(L, x, y, out), { random: seeded(3) });
        assert.ok(!l.chaotic && l.side === 'flat', `${iuc}: amp 3 is past the window (cover ${l.cover.toFixed(2)}, lyap ${l.lyap.toFixed(2)})`);
    }
    assert.ok(missed <= 2, `${missed} searches missed`);
    console.log(`the search: ${searches} searches (groups × multipliers × 4), chaotic after ${(probes / searches).toFixed(1)} probes on average, ${most} at most, ${missed} missed`);
}

console.log(`groups: ${tot.groups}; equivariance: ${tot.checks} checks; multipliers: ${tot.maps} images; the shader's step: ${tot.gpu} points`);
console.log('orbifold_field: all passed');
