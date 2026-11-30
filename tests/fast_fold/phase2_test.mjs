/*
  tests/fast_fold/phase2_test.mjs — comprehensive Node.js differential tests
  for Phase 2 Fast Folding (Hyperbolic / Fuchsian 2-Ring + UHP + Parabolic Cusps
  + High-Order Elliptic Cones + Color Permutations + Subgroup Classes).

  Run: node tests/fast_fold/phase2_test.mjs
*/

import {
    Group_KLM,
    Group_KLMN,
    Group_KLx,
    Group_22222,
    Group_s22222,
    Group_s222222,
    Group_5splanes,
    Group_6splanes,
    Group_ON,
    Group_Grandma,
    FAST_MODE_NONE,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    AXIS_ELLIPTIC,
    AXIS_PARABOLIC,
    buildFastFoldPlan,
    standardFoldPoint,
    fastFoldPoint,
    foldWordPerm,
    strToPermutations,
    sidePermutations,
    buildSubgroupDomain,
    subgroupDomainTable,
    makeDirichletGroup,
    selectDirichletSides,
} from '../../lib/grouplib/grouplib.js';
import { WallPaperGroup_General } from '../../lib/orbilib/WallPaperGroup_General.js';
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import { DataPacking, Group, iPoint } from '../../lib/invlib/invlib.js';
import { transformGroup } from '../../lib/symhublib/sym_utils.js';
import {
    packFastFoldFloatData,
    packFastFoldPerms,
    packSubgroupFastPerms,
} from '../../lib/symhublib/FastFoldPacking.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (cond) {
        passed++;
    } else {
        failed++;
        console.error('FAIL:', msg);
    }
}

const origLog = console.log;
function quiet(fn) {
    console.log = () => {};
    try { return fn(); }
    finally { console.log = origLog; }
}

function makeRng(seed = 20261130) {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
    };
}
const rand = makeRng();

function permsEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function minWallDist(group, p) {
    let best = Infinity;
    for (const sp of group.getFundDomain()) {
        const v = sp.v;
        const d = sp.type === 1
            ? Math.abs(Math.hypot(p[0] - v[0], p[1] - v[1]) - Math.abs(v[3]))
            : Math.abs(p[0] * v[0] + p[1] * v[1] - v[3]);
        if (d < best) best = d;
    }
    return best;
}

function comparePoints(group, plan, pts, {
    label = '',
    sidePerms = null,
    useOrbit = true,
    subNext = null,
    maxStdIter = 2000,
    tolPos = 1e-4,
    tolScale = 1e-4,
} = {}) {
    let checked = 0, stdSteps = 0, fastSteps = 0;
    let firstErr = null;
    for (const p of pts) {
        const std = standardFoldPoint(group, p, maxStdIter);
        if (!std.inDomain) continue;
        // Skip points landing right on a fundamental-domain wall (boundary ambiguity)
        if (minWallDist(group, std.p) < 1e-4 * (1 + Math.hypot(std.p[0], std.p[1]))) continue;

        const fast = fastFoldPoint(group, p, { plan, sidePerms, useOrbit, subNext, maxResidualSteps: 96 });
        checked++;
        stdSteps += std.steps;
        fastSteps += fast.steps;

        if (!fast.inDomain) {
            firstErr = firstErr || `${label}: fast !inDomain for p=(${p[0].toFixed(5)},${p[1].toFixed(5)}), stdSteps=${std.steps}, fastSteps=${fast.steps}`;
            continue;
        }
        const dp = Math.hypot(std.p[0] - fast.p[0], std.p[1] - fast.p[1]);
        const ds = Math.abs(std.scale - fast.scale) / Math.max(1e-9, Math.abs(std.scale));
        if (dp > tolPos * (1 + Math.hypot(std.p[0], std.p[1])) || ds > tolScale) {
            firstErr = firstErr || `${label}: p mismatch dp=${dp.toExponential(2)} ds=${ds.toExponential(2)} at (${p[0].toFixed(5)},${p[1].toFixed(5)})`;
            continue;
        }
        if (sidePerms) {
            const stdPerm = foldWordPerm(std.word, sidePerms, useOrbit);
            if (!permsEqual(stdPerm, fast.perm)) {
                firstErr = firstErr || `${label}: perm mismatch (useOrbit=${useOrbit}) std=${stdPerm} fast=${fast.perm} at (${p[0].toFixed(5)},${p[1].toFixed(5)})`;
            }
        }
        if (subNext) {
            let stdCls = 0;
            for (const g of std.word) stdCls = subNext[stdCls][g];
            if (stdCls !== fast.cls) {
                firstErr = firstErr || `${label}: subgroup cls mismatch std=${stdCls} fast=${fast.cls}`;
            }
        }
    }
    assert(checked > 0 && !firstErr, firstErr || `${label}: no valid sample points`);
    return { checked, avgStd: stdSteps / Math.max(1, checked), avgFast: fastSteps / Math.max(1, checked) };
}

function sampleDiskPoints(n, { c = [0, 0], r = 1, includeExterior = true, maxD = 12 } = {}) {
    const pts = [];
    for (let i = 0; i < n; i++) {
        const th = rand() * 2 * Math.PI;
        const D = 0.5 + rand() * (maxD - 0.5);
        const rad = Math.tanh(0.5 * D);
        const ext = includeExterior && (i % 4 === 0);
        const rr = ext ? (r / Math.max(0.25, rad)) : (r * rad);
        pts.push([c[0] + rr * Math.cos(th), c[1] + rr * Math.sin(th)]);
    }
    return pts;
}

function sampleUhpPoints(n, { includeLower = true } = {}) {
    const pts = [];
    for (let i = 0; i < n; i++) {
        const x = (rand() - 0.5) * 4.0;
        const y = Math.exp(-0.2 - rand() * 7.0); // 0.0007 .. 0.82
        const sgn = (includeLower && i % 4 === 0) ? -1 : 1;
        pts.push([x, sgn * y]);
    }
    return pts;
}

// ── 1. Group_KLM Hyperbolic (compact, hasR, cusps, high-order cones, transforms) ──
console.log('1. Testing Group_KLM hyperbolic variants (+ hasR, cusps, high-order, transforms, perms, subgroups)...');
{
    const klmCases = [
        { name: '*237',      params: { K: 2, L: 3, M: 7, s: true },             wantHasR: false, minAxes: 0 },
        { name: '237 t0',    params: { K: 2, L: 3, M: 7, s: false, type: '0' }, wantHasR: false, minAxes: 0 },
        { name: '237 t1',    params: { K: 2, L: 3, M: 7, s: false, type: '1' }, wantHasR: false, minAxes: 0 },
        { name: '237 t2',    params: { K: 2, L: 3, M: 7, s: false, type: '2' }, wantHasR: false, minAxes: 0 },
        { name: '*238',      params: { K: 2, L: 3, M: 8, s: true },             wantHasR: false, minAxes: 1 },
        { name: '*245',      params: { K: 2, L: 4, M: 5, s: true },             wantHasR: false, minAxes: 0 },
        { name: '*237 hasR', params: { K: 2, L: 3, M: 7, s: true, hasR: true }, wantHasR: true,  minAxes: 0 },
        { name: '237 hasR',  params: { K: 2, L: 3, M: 7, s: false, hasR: true },wantHasR: true,  minAxes: 0 },
        { name: '*23inf',    params: { K: 2, L: 3, M: 1, s: true },             wantHasR: false, minAxes: 1, wantParabolic: true },
        { name: '23inf',     params: { K: 2, L: 3, M: 1, s: false },            wantHasR: false, minAxes: 1, wantParabolic: true },
        { name: '*inf^3',    params: { K: 1, L: 1, M: 1, s: true },             wantHasR: false, minAxes: 3, wantParabolic: true },
        { name: '*2,3,19',   params: { K: 2, L: 3, M: 19, s: true },            wantHasR: false, minAxes: 1, wantElliptic: 19 },
    ];

    let totStd = 0, totFast = 0, cnt = 0;
    for (const tc of klmCases) {
        const maker = quiet(() => { const m = new Group_KLM(); m.setParamsMap(tc.params); return m; });
        const g = quiet(() => maker.getGroup());
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_HYPERBOLIC_RING, `KLM ${tc.name}: expected HYPERBOLIC_RING, got ${plan.mode}`);
        assert(plan.hyperbolic.modelKind === 'disk', `KLM ${tc.name}: expected disk model`);
        assert((plan.hyperbolic.hasRSideIdx >= 0) === tc.wantHasR, `KLM ${tc.name}: hasRSideIdx=${plan.hyperbolic.hasRSideIdx}`);
        assert(plan.axes.length >= tc.minAxes, `KLM ${tc.name}: expected >= ${tc.minAxes} axes, got ${plan.axes.length}`);
        if (tc.wantParabolic) {
            assert(plan.axes.some(a => a.kind === AXIS_PARABOLIC), `KLM ${tc.name}: expected parabolic axis`);
        }
        if (tc.wantElliptic) {
            assert(plan.axes.some(a => a.kind === AXIS_ELLIPTIC && a.order === tc.wantElliptic), `KLM ${tc.name}: expected order-${tc.wantElliptic} elliptic axis`);
        }

        // Verify float packing + DataPacking round-trip
        const packedFloat = packFastFoldFloatData(plan);
        assert(packedFloat && packedFloat.length > 0 && packedFloat.length % 4 === 0, `KLM ${tc.name}: packed float valid`);
        const packedGroup = DataPacking.packGroupToArray(g, packedFloat);
        assert(packedGroup[6] > 0 && packedGroup.length / 4 < 4096, `KLM ${tc.name}: DataPacking fastOffset > 0 & width < 4096`);

        const pts = sampleDiskPoints(80, { includeExterior: true, maxD: 12 });

        // Test with real non-abelian subgroup color permutations (when presentation available and not hasR)
        const pres = (!tc.wantHasR && typeof maker.getPresentation === 'function') ? quiet(() => maker.getPresentation()) : null;
        const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 8 }).subgroups : [];
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;

        if (testSub) {
            const genPerms = strToPermutations(testSub.cosets);
            for (const useOrbit of [true, false]) {
                const sidePerms = sidePermutations(g, genPerms, useOrbit);
                const packedP = packFastFoldPerms(plan, sidePerms, useOrbit);
                assert(packedP.valid, `KLM ${tc.name}: packFastFoldPerms valid (orbit=${useOrbit})`);
                let subNext = null;
                if (useOrbit && tc.name === '*237') {
                    const subDom = buildSubgroupDomain({ group: g, cosets: testSub.cosets });
                    subNext = subgroupDomainTable(subDom).next;
                    assert(packSubgroupFastPerms(plan, subNext).valid, `KLM ${tc.name}: packSubgroupFastPerms valid`);
                }
                const st = comparePoints(g, plan, pts, {
                    label: `KLM ${tc.name} (orbit=${useOrbit}, idx=${testSub.index})`,
                    sidePerms,
                    useOrbit,
                    subNext,
                });
                if (useOrbit) { totStd += st.avgStd; totFast += st.avgFast; cnt++; }
            }
        } else {
            const st = comparePoints(g, plan, pts, { label: `KLM ${tc.name}` });
            totStd += st.avgStd; totFast += st.avgFast; cnt++;
        }
    }
    console.log(`   KLM avg steps (D <= 12): std=${(totStd/cnt).toFixed(1)} -> fast=${(totFast/cnt).toFixed(2)} (${(totStd/totFast).toFixed(1)}x fewer steps)`);

    // Deep parabolic cusp stress test on KLM *23inf (hundreds to 1000+ legacy steps!)
    const gInf = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 1, s: true }); return m.getGroup(); });
    const planInf = buildFastFoldPlan(gInf);
    const cuspPts = [];
    for (let i = 0; i < 40; i++) {
        // u = 1/(z - i) with large horizontal offset Re(u) in [-400, 400] and Im(u) in [0.6, 5.0]
        const rx = (rand() < 0.5 ? 1 : -1) * (15 + rand() * 350);
        const iy = 0.65 + rand() * 3.5;
        const u2 = rx * rx + iy * iy;
        cuspPts.push([rx / u2, 1.0 - iy / u2]);
    }
    const stCusp = comparePoints(gInf, planInf, cuspPts, { label: 'KLM *23inf deep cusps', maxStdIter: 5000 });
    assert(stCusp.avgFast < 10, `KLM *23inf deep cusps: expected avgFast < 10, got ${stCusp.avgFast.toFixed(2)}`);
    console.log(`   KLM *23inf deep cusps:   std=${stCusp.avgStd.toFixed(1)} -> fast=${stCusp.avgFast.toFixed(2)} (${(stCusp.avgStd/stCusp.avgFast).toFixed(1)}x fewer steps)`);

    // Transformed (shifted, rotated, scaled) KLM *237
    const g237 = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 7, s: true }); return m.getGroup(); });
    const gXform = transformGroup(g237, { translation: [1.4, -0.8], rotation: 0.77, scale: 1.8 });
    const planX = buildFastFoldPlan(gXform);
    assert(planX.mode === FAST_MODE_HYPERBOLIC_RING, `Transformed KLM *237: expected HYPERBOLIC_RING`);
    const ptsX = sampleDiskPoints(60, { c: [1.4, -0.8], r: 1.8, includeExterior: true, maxD: 11 });
    comparePoints(gXform, planX, ptsX, { label: 'Transformed KLM *237' });

    // DirichletDomain of hyperbolic *237 with color permutations
    const base = iPoint([0.12, 0.08, 0, 0]);
    const sel = selectDirichletSides(g237, { base });
    if (sel && sel.words && sel.words.length > 0) {
        const gDir = makeDirichletGroup(g237, { base, words: sel.words });
        const dirPlan = buildFastFoldPlan(gDir);
        assert(dirPlan.mode === FAST_MODE_HYPERBOLIC_RING, `Dirichlet *237: expected HYPERBOLIC_RING, got ${dirPlan.mode}`);
        const maker237 = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 7, s: true }); return m; });
        const pres = quiet(() => maker237.getPresentation());
        const sub = subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 8 }).subgroups.at(-1);
        const genPerms = strToPermutations(sub.cosets);
        for (const useOrbit of [true, false]) {
            const sidePerms = sidePermutations(gDir, genPerms, useOrbit);
            assert(packFastFoldPerms(dirPlan, sidePerms, useOrbit).valid, `Dirichlet *237: packFastFoldPerms valid (orbit=${useOrbit})`);
            comparePoints(gDir, dirPlan, sampleDiskPoints(50, { maxD: 11 }), {
                label: `Dirichlet *237 (orbit=${useOrbit})`,
                sidePerms,
                useOrbit,
            });
        }
    }
}

// ── 2. All Other Fuchsian Makers (Disk & UHP / Half-Plane + Twisted + Grandma 3,3) ──
console.log('2. Testing Disk & UHP Fuchsian groups (KLMN, KLx, 22222, s22222, s222222, 5/6splanes, ON, Grandma 3,3)...');
{
    const fuchsianCases = [
        { name: 'KLMN disk',       kind: 'disk',      fn: () => { const m = new Group_KLMN(); m.setParamsMap({ uhp: false }); return m; } },
        { name: 'KLMN uhp',        kind: 'halfplane', fn: () => { const m = new Group_KLMN(); m.setParamsMap({ uhp: true }); return m; } },
        { name: 'KLx disk',        kind: 'disk',      fn: () => { const m = new Group_KLx(); m.setParamsMap({ uhp: false }); return m; } },
        { name: 'KLx uhp',         kind: 'halfplane', fn: () => { const m = new Group_KLx(); m.setParamsMap({ uhp: true }); return m; } },
        { name: '22222 disk',      kind: 'disk',      fn: () => { const m = new Group_22222(); m.setParamsMap({ uhp: false }); return m; } },
        { name: '22222 twisted',   kind: 'disk',      fn: () => { const m = new Group_22222(); m.setParamsMap({ uhp: false, T0: 0.15 }); return m; } },
        { name: '22222 uhp',       kind: 'halfplane', fn: () => { const m = new Group_22222(); m.setParamsMap({ uhp: true }); return m; } },
        { name: 's22222 disk',     kind: 'disk',      fn: () => { const m = new Group_s22222(); m.setParamsMap({ uhp: false }); return m; } },
        { name: 's22222 uhp',      kind: 'halfplane', fn: () => { const m = new Group_s22222(); m.setParamsMap({ uhp: true }); return m; } },
        { name: 's222222 uhp',     kind: 'halfplane', fn: () => { const m = new Group_s222222(); m.setParamsMap({ uhp: true }); return m; } },
        { name: '5splanes',        kind: 'halfplane', fn: () => new Group_5splanes() },
        { name: '6splanes',        kind: 'halfplane', fn: () => new Group_6splanes() },
        { name: 'ON',              kind: 'disk',      fn: () => new Group_ON() },
        { name: 'Grandma (3,3)',   kind: 'disk',      fn: () => { const m = new Group_Grandma(); m.setParamsMap({ ta_re: 3, ta_im: 0, tb_re: 3, tb_im: 0 }); return m; }, wantAxes: 2 },
    ];

    for (const tc of fuchsianCases) {
        const maker = quiet(tc.fn);
        const g = quiet(() => maker.getGroup());
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_HYPERBOLIC_RING, `${tc.name}: expected HYPERBOLIC_RING, got ${plan.mode}`);
        assert(plan.hyperbolic.modelKind === tc.kind, `${tc.name}: expected ${tc.kind}, got ${plan.hyperbolic.modelKind}`);
        if (tc.wantAxes) {
            assert(plan.axes.length >= tc.wantAxes, `${tc.name}: expected >= ${tc.wantAxes} axes, got ${plan.axes.length}`);
        }
        const pts = tc.kind === 'disk'
            ? sampleDiskPoints(70, { includeExterior: true, maxD: 11 })
            : sampleUhpPoints(70, { includeLower: true });

        const pres = (typeof maker.getPresentation === 'function') ? quiet(() => maker.getPresentation()) : null;
        const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 6 }).subgroups : [];
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;
        if (testSub) {
            const genPerms = strToPermutations(testSub.cosets);
            const sidePerms = sidePermutations(g, genPerms, true);
            assert(packFastFoldPerms(plan, sidePerms, true).valid, `${tc.name}: packFastFoldPerms valid`);
            comparePoints(g, plan, pts, { label: tc.name, sidePerms, useOrbit: true });
        } else {
            comparePoints(g, plan, pts, { label: tc.name });
        }

        // Also test rotated + translated UHP half-plane (non-horizontal absolute line!)
        if (tc.name === '22222 uhp') {
            const gRotUhp = transformGroup(g, { translation: [0.7, -0.4], rotation: 0.9, scale: 1.5 });
            const planRot = buildFastFoldPlan(gRotUhp);
            assert(planRot.mode === FAST_MODE_HYPERBOLIC_RING && planRot.hyperbolic.modelKind === 'halfplane',
                `Rotated/shifted UHP 22222: expected halfplane HYPERBOLIC_RING, got mode=${planRot.mode}`);
            const rotPts = pts.map(([x, y]) => {
                const c = Math.cos(0.9), s = Math.sin(0.9);
                return [0.7 + 1.5 * (c * x - s * y), -0.4 + 1.5 * (s * x + c * y)];
            });
            comparePoints(gRotUhp, planRot, rotPts, { label: 'Rotated/shifted UHP 22222' });
        }
    }
}

// ── 3. Hyperbolic Group_Orbifold (convex AND bounded-wall fundDomainWalls!) ──
console.log('3. Testing hyperbolic orbifolds (convex & bounded-wall fundDomainWalls)...');
{
    const symStub = { init(){}, setShift(){}, render(){ return []; }, getUniforms(u){ return u; }, handleEvent(){} };
    const mockCtrl = () => { const c = { setValue: () => c, onChange: () => c, updateDisplay: () => c, name: () => c }; return c; };
    const mockFolder = () => ({ add: mockCtrl, addFolder: mockFolder, removeFolder(){}, open(){}, close(){}, gpname: mockCtrl() });
    const makeOrbGroup = (name) => quiet(() => {
        const wg = new WallPaperGroup_General({ symmetryUI: symStub, patternMaker: null });
        wg.paramGui = mockFolder();
        wg.paramGuiFolder = null;
        wg.guiParams = { name };
        if (!wg.updateTheGroup()) return null;
        wg.updateTheGroupGeometry();
        const fd = wg.FD;
        if (!fd || !fd.s || !fd.s.length) return null;
        return new Group({
            s: fd.s.map(side => side[0]),
            t: fd.t,
            walls: fd.s,
        });
    });

    for (const orb of ['*237', '237', '*2223', '2223', '*238', 'oo', '2xo', '23o', '33333']) {
        const g = makeOrbGroup(orb);
        assert(!!g, `Orbifold ${orb}: built group`);
        if (!g) continue;
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_HYPERBOLIC_RING, `Orbifold ${orb}: expected HYPERBOLIC_RING, got ${plan.mode}`);
        comparePoints(g, plan, sampleDiskPoints(60, { includeExterior: false, maxD: 11 }), { label: `Orbifold ${orb}` });
    }
}

// ── 4. Bent / Quasi-Fuchsian Kleinian groups MUST NOT misclassify as hyperbolic ──
console.log('4. Testing non-Fuchsian bent Kleinian groups route to KLEINIAN_HYBRID (not HYPERBOLIC_RING)...');
{
    const nonFuchsian = [
        ['22222 bent',   () => { const m = new Group_22222(); m.setParamsMap({ uhp: false, A3: 20 }); return m.getGroup(); }],
        ['s22222 bent',  () => { const m = new Group_s22222(); m.setParamsMap({ uhp: false, A2: 25 }); return m.getGroup(); }],
        ['Grandma QF',   () => { const m = new Group_Grandma(); m.setParamsMap({ ta_re: 2.0, ta_im: 0.4, tb_re: 2.0, tb_im: 0.0 }); return m.getGroup(); }],
    ];
    for (const [name, fn] of nonFuchsian) {
        const g = quiet(fn);
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `${name}: expected KLEINIAN_HYBRID, got ${plan.mode}`);
    }
}

// ── 5. Non-homomorphic hand-typed permutation rejection on hyperbolic groups ──
console.log('5. Testing non-homomorphic permutation rejection on hyperbolic groups...');
{
    // *237 has a^2 = b^2 = c^2 = 1 and (a*b)^2 = 1. Give a 3-cycle for 'a' (violates a^2 = 1)!
    const g237 = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 7, s: true }); return m.getGroup(); });
    const plan237 = buildFastFoldPlan(g237);
    const badPerms237 = [
        [1, 2, 0], // order 3, violates a^2 = id!
        [1, 0, 2],
        [0, 2, 1],
    ];
    assert(packFastFoldPerms(plan237, badPerms237, true).valid === false, 'Non-involution *237 perms must be rejected (orbit)');
    assert(packFastFoldPerms(plan237, badPerms237, false).valid === false, 'Non-involution *237 perms must be rejected (coset)');

    // Give involutions that violate (a*c)^7 = 1 (e.g. a=(0 1), b=(0 1), c=(1 2) => a*c has order 3, not dividing 7!)
    const badRel237 = [
        [1, 0, 2],
        [1, 0, 2],
        [0, 2, 1],
    ];
    assert(packFastFoldPerms(plan237, badRel237, true).valid === false, 'Relator-violating *237 perms must be rejected');

    // *2,3,19 has order-19 elliptic axis: give involutions whose product has order 3 (3 does not divide 19)!
    const g19 = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 19, s: true }); return m.getGroup(); });
    const plan19 = buildFastFoldPlan(g19);
    const badPerms19 = [
        [0, 1, 2],
        [1, 0, 2],
        [0, 2, 1],
    ];
    assert(packFastFoldPerms(plan19, badPerms19, true).valid === false, 'Order-violating *2,3,19 perms must be rejected');
}

console.log(`\nPhase 2 Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
