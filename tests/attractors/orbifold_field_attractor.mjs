/*
  tests/attractors/orbifold_field_attractor.mjs — the Orbifold Field attractor
  (apps/attractors/js/attractor_orbifold_field.js; docs/symchaos_orbifold_field_plan.md 9).

    node tests/attractors/orbifold_field_attractor.mjs

    1. the field that runs: waves on a wallpaper group, a frieze, a rosette; bumps where
       chosen; bumps on a hyperbolic or spherical group whatever is chosen; waves on the torus
    2. G1: the user's change of multiplier or field makes the map chaotic on the group; a
       load's (no user edit) keeps the values it brings
    3. G3: Defaults is chaotic on the group
    4. the CPU step in the attractor's coordinates is the group's map under bufTrans: its
       transScale, transCenter (the box's coordinates), or canonScale, canonCenter when the
       engine gives the canonical group (canonical: true; the box then moves nothing)
    5. a document of the first version (no 'scale') keeps its look: the upgrade gives it the
       gradient's scale; a document with the key keeps it
    6. the engine tells its listeners (the panel's formula) when the attractor gets another
       group ('attGroup'), not when the same group is set again (a refit of the box)
*/

import assert from 'node:assert/strict';

// the search and the probe draw from Math.random: seeded, the test is repeatable (mulberry32)
{
    let a = 20261214 >>> 0;
    Math.random = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const quiet = (fn) => { const l = console.log, w = console.warn, i = console.info; console.log = console.warn = console.info = () => {}; try { return fn(); } finally { console.log = l; console.warn = w; console.info = i; } };
const G = await import('../../lib/grouplib/grouplib.js');
const { Group } = await import('../../lib/invlib/invlib.js');
const { OrbifoldFieldAttractor, upgradeAttractorParams } = await import('../../apps/attractors/js/modules.js');

const make = (cls, params) => {
    const g0 = quiet(() => new G[cls](params).getGroup());
    return (g0 instanceof Group) ? g0 : new Group(g0);
};
const P4 = make('Group_WP', { type: '442' });
const PGG = make('Group_WP', { type: '22X' });
const FRIEZE = make('Group_Frieze', { type: '*22∞' });
const ROSETTE = make('Group_Rosette', { type: '*n', n: 6 });
const KLM = make('Group_KLM', { K: 2, L: 3, M: 7 });
const SPH = make('Group_Spherical', { type: '*532', n: 2 });

function attractor(group, userEdit = false) {
    const att = OrbifoldFieldAttractor();
    let edit = userEdit;
    att.setGroupContext(group, null, { userEdit: () => edit });
    return { att, p: att.getParams(), setEdit: (v) => { edit = v; } };
}
const value = (p, k) => p[k].getValue();
// chaotic by 2 probes of 3 (a probe's orbits start at random)
const chaotic = (att) => [0, 1, 2].filter(() => att.probe().chaotic).length >= 2;

// ═════════════════════════════════════════════════════════════════════════════
//  1. the field that runs
// ═════════════════════════════════════════════════════════════════════════════
{
    for (const g of [P4, FRIEZE, ROSETTE]) {
        const { att, p } = attractor(g);
        assert.equal(att.fieldKind(), 'waves');
        assert.ok(att.isOrbifoldMap(), 'a map of the orbifold');
        p.field.setValue('bumps');
        assert.equal(att.fieldKind(), 'bumps', 'bumps where chosen');
        assert.ok(att.getFormula().includes('bumps'), att.getFormula());
    }
    for (const g of [KLM, SPH]) {
        const { att, p } = attractor(g);
        assert.equal(value(p, 'field'), 'waves');
        assert.equal(att.fieldKind(), 'bumps', 'a curved group: bumps');
        assert.ok(att.getFormula().startsWith('z′ = exp_z(v(z))') && att.getFormula().includes('no waves for this group'), att.getFormula());
        p.multiplier.setValue('-x');
        assert.ok(att.getFormula().includes('-x does not pass here'), 'a curved group: the identity');
    }
    // the multiplier menu follows the field (bumps: no c + v)
    {
        const r = attractor(ROSETTE);
        let shown = null;
        r.p.multiplier.updateChoices = ((orig) => (list) => { shown = list.slice(); return orig(list); })(r.p.multiplier.updateChoices);
        r.p.field.setValue('waves');
        assert.ok(shown.includes('c + v'), `waves: ${shown}`);
        r.p.field.setValue('bumps');
        assert.ok(!shown.includes('c + v') && shown.includes('-x'), `bumps: ${shown}`);
    }
    const { att } = attractor(null);
    assert.equal(att.fieldKind(), 'waves');
    assert.ok(!att.isOrbifoldMap(), 'the torus: no group');
    // a frieze's squeeze shows in the formula
    const f = attractor(FRIEZE);
    f.p.squeeze.setValue(0.6);
    assert.ok(f.att.getFormula().includes('S squeezes by 0.6 toward the axis'), f.att.getFormula());
    const r = attractor(ROSETTE);
    assert.ok(r.att.getFormula().includes('toward the centre'), r.att.getFormula());
    assert.ok(!attractor(P4).att.getFormula().includes('squeezes'), 'no squeeze on a wallpaper group');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. G1: a change of multiplier or field
// ═════════════════════════════════════════════════════════════════════════════
{
    for (const [g, m] of [[P4, '2x'], [PGG, '-x'], [FRIEZE, '-x'], [ROSETTE, 'ix']]) {
        const { att, p } = attractor(g, true);
        p.amp.setValue(0.05);     // a tiny field: a cycle
        assert.ok(!att.probe().chaotic);
        p.multiplier.setValue(m);
        assert.equal(value(p, 'multiplier'), m);
        assert.ok(chaotic(att), `the user's ${m}: chaotic (amp ${value(p, 'amp')})`);
        assert.equal(value(p, 'scale'), 'derivative');
        p.amp.setValue(0.05);
        p.field.setValue('bumps');
        assert.ok(chaotic(att), `the user's bumps with ${m}: chaotic (amp ${value(p, 'amp')})`);
    }
    // a load's change: the values it brings
    const { att, p } = attractor(P4, false);
    p.amp.setValue(0.05);
    p.multiplier.setValue('2x');
    assert.equal(value(p, 'amp'), 0.05, 'a load keeps amp');
    assert.ok(!att.probe().chaotic);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. G3: Defaults
// ═════════════════════════════════════════════════════════════════════════════
for (const g of [P4, PGG, FRIEZE, ROSETTE, KLM, SPH]) {
    const { att, p } = attractor(g);
    p.amp.setValue(0.01);
    att.resetDefaults();
    assert.equal(value(p, 'multiplier'), 'x');
    assert.equal(value(p, 'field'), att.fieldKind(), 'the row shows the field that runs');
    assert.ok(chaotic(att), `Defaults on ${g === KLM ? '237' : g === SPH ? '*532' : 'a group'}: chaotic`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. the CPU step under bufTrans
// ═════════════════════════════════════════════════════════════════════════════
for (const [g, canonical] of [[P4, false], [FRIEZE, false], [KLM, false], [FRIEZE, true], [ROSETTE, true]]) {
    const att = OrbifoldFieldAttractor();
    const trans = { transScale: [0.6, 0.8], transCenter: [0.3, -0.2], canonScale: [0.9, -0.3], canonCenter: [-0.1, 0.4] };
    att.setGroupContext(g, trans, { userEdit: () => false, canonical });
    att.resetDefaults();
    const s = canonical ? trans.canonScale : trans.transScale, c = canonical ? trans.canonCenter : trans.transCenter, out = [0, 0], q = { x: 0, y: 0 };
    for (const p of [{ x: 0.1, y: 0.2 }, { x: -0.3, y: 0.05 }]) {
        att.cpuIteratePoint(p, q);
        const z = [s[0] * p.x - s[1] * p.y + c[0], s[0] * p.y + s[1] * p.x + c[1]];
        att.groupMap(z[0], z[1], out);
        const w = [s[0] * q.x - s[1] * q.y + c[0], s[0] * q.y + s[1] * q.x + c[1]];
        assert.ok(Math.hypot(w[0] - out[0], w[1] - out[1]) < 1e-12, 'the CPU step is the group map under bufTrans');
    }
    const u = att.getUniforms();
    assert.deepEqual(u.uOfTransScale, s);
    assert.ok(g === KLM ? 'uObPoint' in u : 'uOfWave' in u, 'the uniforms of the field that runs');
    // the box moves (transScale, transCenter change): a canonical map stays
    if (canonical) {
        const before = att.groupMap(0.2, 0.1, [0, 0]);
        trans.transScale = [2, 1]; trans.transCenter = [5, 5];
        const p = { x: 0.1, y: 0.2 };
        att.cpuIteratePoint(p, q);
        const z = [s[0] * p.x - s[1] * p.y + c[0], s[0] * p.y + s[1] * p.x + c[1]];
        att.groupMap(z[0], z[1], out);
        const w = [s[0] * q.x - s[1] * q.y + c[0], s[0] * q.y + s[1] * q.x + c[1]];
        assert.ok(Math.hypot(w[0] - out[0], w[1] - out[1]) < 1e-12, 'canonical: the box moves nothing');
        const after = att.groupMap(0.2, 0.1, [0, 0]);
        assert.deepEqual(after, before);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. the first version's documents
// ═════════════════════════════════════════════════════════════════════════════
{
    const old = upgradeAttractorParams({ attType: 'Orbifold Field', attractor: { params: { multiplier: 'x', seed: 6779, amp: 0.192, curl: 1, morph: 0.5962, freq: 3 } } });
    assert.equal(old.attractor.params.scale, 'gradient', 'no scale: the gradient');
    assert.equal(old.attractor.params.amp, 0.192);
    const cur = upgradeAttractorParams({ attType: 'Orbifold Field', attractor: { params: { amp: 4, scale: 'derivative' } } });
    assert.equal(cur.attractor.params.scale, 'derivative', 'a scale kept');
    const other = upgradeAttractorParams({ attType: 'Clifford', attractor: { params: { a: 1 } } });
    assert.ok(!('scale' in other.attractor.params), 'another attractor: no scale');
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. the engine's 'attGroup': the panel's formula follows the group
// ═════════════════════════════════════════════════════════════════════════════
{
    // a headless engine (tests/attractors/engine_undo_and_tools.mjs's stand-ins)
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
    const fakeEl = () => ({ style: { setProperty() {}, getPropertyValue: () => '' }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        appendChild() {}, insertBefore() {}, addEventListener() {}, removeEventListener() {}, setAttribute() {}, firstChild: null });
    globalThis.window = { localStorage: globalThis.localStorage, devicePixelRatio: 1, location: { search: '', hash: '', pathname: '/apps/attractors/att_wp.html' }, addEventListener() {}, removeEventListener() {} };
    globalThis.document = { createElement: fakeEl, createTextNode: (t) => ({ nodeValue: t }), getElementById: () => null, getElementsByTagName: () => [fakeEl()], head: fakeEl(), body: fakeEl(), documentElement: fakeEl() };
    const { IteratedAttractorCreator } = await import('../../apps/attractors/js/modules.js');

    const pat = quiet(() => { const e = IteratedAttractorCreator.create(); e.init(null); return e; });
    quiet(() => pat.getParams().attType.setValue('Orbifold Field'));
    const reasons = [];
    pat.addListener((info) => reasons.push(info && info.reason));
    const groupEvents = () => reasons.filter(r => r === 'attGroup').length;
    const formula = () => pat.getAttractor().getFormula();

    quiet(() => pat.setGroup(P4));
    assert.equal(groupEvents(), 1, 'a new group: attGroup');
    assert.match(formula(), /on wallpaper/);
    quiet(() => pat.setGroup(P4));
    assert.equal(groupEvents(), 1, 'the same group again: no attGroup');
    quiet(() => pat.setGroup(SPH));
    assert.equal(groupEvents(), 2, 'another group: attGroup');
    assert.match(formula(), /on spherical/, 'the formula names the group the panel is told of');
    // a change of a parameter: 'attractor' (the panel's formula follows it too)
    const n = reasons.length;
    quiet(() => pat.getAttractor().getParams().amp.setValue(5));
    assert.ok(reasons.slice(n).includes('attractor'), 'a parameter change: attractor');
}

console.log('orbifold_field_attractor: all passed');
