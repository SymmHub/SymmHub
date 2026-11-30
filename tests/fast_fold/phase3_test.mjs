/*
  tests/fast_fold/phase3_test.mjs — comprehensive Node.js differential tests
  for Phase 3 Fast Folding (Kleinian & Polyhedral Spherical Hybrid: 32x32x2
  quadtree foldDisk atlas + safe loxodromic/parabolic/translation side triggers
  + direct 2x2 Mobius side pairings + color permutations & subgroup classes).

  Run: node tests/fast_fold/phase3_test.mjs
*/

import {
    Group_Spherical,
    Group_Grandma,
    Group_Maskit2,
    Group_22222,
    Group_s22222,
    Group_KLx,
    FAST_MODE_KLEINIAN_HYBRID,
    AXIS_LOXODROMIC,
    AXIS_PARABOLIC,
    AXIS_TRANSLATION,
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
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import { DataPacking, iPoint } from '../../lib/invlib/invlib.js';
import { transformGroup } from '../../lib/symhublib/sym_utils.js';
import {
    packFastFoldFloatData,
    packFastFoldPerms,
    packSubgroupFastPerms,
} from '../../lib/symhublib/FastFoldPacking.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (cond) passed++;
    else { failed++; console.error('FAIL:', msg); }
}

const origLog = console.log;
function quiet(fn) {
    console.log = () => {};
    try { return fn(); }
    finally { console.log = origLog; }
}

function makeRng(seed = 20261201) {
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
    maxStdIter = 1500,
    tolPos = 1e-4,
    tolScale = 1e-4,
} = {}) {
    let checked = 0, stdSteps = 0, fastSteps = 0;
    let firstErr = null;
    for (const p of pts) {
        const std = standardFoldPoint(group, p, maxStdIter);
        if (!std.inDomain) continue;
        if (minWallDist(group, std.p) < 1e-4 * (1 + Math.hypot(std.p[0], std.p[1]))) continue;

        const fast = fastFoldPoint(group, p, { plan, sidePerms, useOrbit, subNext });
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
            firstErr = firstErr || `${label}: mismatch dp=${dp.toExponential(2)} ds=${ds.toExponential(2)} at (${p[0].toFixed(5)},${p[1].toFixed(5)})`;
            continue;
        }
        if (sidePerms) {
            const stdPerm = foldWordPerm(std.word, sidePerms, useOrbit);
            if (!permsEqual(stdPerm, fast.perm)) {
                firstErr = firstErr || `${label}: perm mismatch (orbit=${useOrbit}) std=${stdPerm} fast=${fast.perm}`;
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

function checkPacking(g, plan, label) {
    const packedFloat = packFastFoldFloatData(plan);
    assert(packedFloat && packedFloat.length > 0 && packedFloat.length % 4 === 0, `${label}: packFastFoldFloatData valid`);
    const packedGroup = DataPacking.packGroupToArray(g, packedFloat);
    const width = packedGroup.length / 4;
    assert(packedGroup[6] > 0 && width < 4096, `${label}: DataPacking fastOffset=${packedGroup[6]}, width=${width} < 4096`);
}

// ── 1. All 7 Polyhedral Spherical Groups (32x32x2 atlas + perms + subgroups + transform + Dirichlet) ──
console.log('1. Testing all 7 polyhedral spherical groups (*332..532) with 32x32x2 atlas, color perms & subgroups...');
{
    const pts = Array.from({ length: 120 }, () => {
        const a = rand() * 2 * Math.PI;
        const r = Math.tan(rand() * 1.45); // covers whole sphere south & north hemispheres!
        return [r * Math.cos(a), r * Math.sin(a)];
    });
    let totStd = 0, totFast = 0, cnt = 0;

    for (const type of ['*332', '332', '3*2', '*432', '432', '*532', '532']) {
        const maker = new Group_Spherical({ type, subtype: 0 });
        const g = maker.getGroup();
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `Polyhedral ${type}: expected KLEINIAN_HYBRID, got ${plan.mode}`);
        assert(plan.hybrid.atlasSize === 32, `Polyhedral ${type}: expected 32x32x2 atlas`);
        assert(plan.hybrid.filledCells > 1000, `Polyhedral ${type}: filledCells=${plan.hybrid.filledCells}`);
        checkPacking(g, plan, `Polyhedral ${type}`);

        const pres = maker.getPresentation();
        const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 12 }).subgroups : [];
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;
        if (testSub) {
            const genPerms = strToPermutations(testSub.cosets);
            for (const useOrbit of [true, false]) {
                const sidePerms = sidePermutations(g, genPerms, useOrbit);
                // Note: sublib cosets define a right coset action (exact homomorphism in coset
                // mode; in orbit mode non-palindromic relators like 3*2's a*c*d=c may reverse
                // order, in which case packFastFoldPerms safely rejects them).
                if (!useOrbit) {
                    assert(packFastFoldPerms(plan, sidePerms, useOrbit).valid, `Polyhedral ${type}: packFastFoldPerms valid (coset)`);
                }
                let subNext = null;
                if (useOrbit && (type === '*532' || type === '532')) {
                    const subDom = buildSubgroupDomain({ group: g, cosets: testSub.cosets });
                    subNext = subgroupDomainTable(subDom).next;
                    assert(packSubgroupFastPerms(plan, subNext).valid, `Polyhedral ${type}: packSubgroupFastPerms valid`);
                }
                const st = comparePoints(g, plan, pts, {
                    label: `Polyhedral ${type} (orbit=${useOrbit}, idx=${testSub.index})`,
                    sidePerms,
                    useOrbit,
                    subNext,
                });
                if (!useOrbit) { totStd += st.avgStd; totFast += st.avgFast; cnt++; }
            }
        } else {
            const st = comparePoints(g, plan, pts, { label: `Polyhedral ${type}` });
            totStd += st.avgStd; totFast += st.avgFast; cnt++;
        }
    }
    console.log(`   Polyhedral spherical avg steps: std=${(totStd/cnt).toFixed(2)} -> fast=${(totFast/cnt).toFixed(2)} (${(totStd/totFast).toFixed(1)}x fewer steps)`);

    // Transformed polyhedral *532
    const g532 = new Group_Spherical({ type: '*532' }).getGroup();
    const gX = transformGroup(g532, { translation: [0.8, -0.5], rotation: 0.7, scale: 1.6 });
    const planX = buildFastFoldPlan(gX);
    assert(planX.mode === FAST_MODE_KLEINIAN_HYBRID, `Transformed *532: expected KLEINIAN_HYBRID`);
    comparePoints(gX, planX, pts.map(([x, y]) => [0.8 + 1.6 * x, -0.5 + 1.6 * y]), { label: 'Transformed *532' });
}

// ── 2. Group_Grandma Kleinian (Double Spirals, Isometric Spirals, Cusps, Quasi-Fuchsian) ──
console.log('2. Testing Group_Grandma Kleinian variants (spirals, double spirals, cusp, QF, color perms)...');
{
    const grandmaCases = [
        { name: 'Grandma 2-spiral',    params: { ta_re: 1.87, ta_im: 0.1, tb_re: 1.87, tb_im: -0.1 }, minTrig: 4 },
        { name: 'Grandma iso spiral',  params: { ta_re: 1.91, ta_im: 0.05, tb_re: 3.0, tb_im: 0.0, domain: 'isometric circles' }, minTrig: 2, deepSpiral: true },
        { name: 'Grandma cusp (2,3)',  params: { ta_re: 2.0, ta_im: 0.0, tb_re: 3.0, tb_im: 0.0 }, minTrig: 2 },
        { name: 'Grandma QF (2.2+.3i)',params: { ta_re: 2.2, ta_im: 0.3, tb_re: 2.2, tb_im: 0.0 }, minTrig: 2 },
    ];

    for (const tc of grandmaCases) {
        const g = quiet(() => { const m = new Group_Grandma(); m.setParamsMap(tc.params); return m.getGroup(); });
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `${tc.name}: expected KLEINIAN_HYBRID, got ${plan.mode}`);
        assert(plan.hybrid.triggers.length >= tc.minTrig, `${tc.name}: expected >= ${tc.minTrig} triggers, got ${plan.hybrid.triggers.length}`);
        checkPacking(g, plan, tc.name);

        // Sample general points + deep points around trigger fixed points
        const pts = [];
        for (let i = 0; i < 80; i++) {
            const th = rand() * 2 * Math.PI;
            const r = 0.05 + rand() * 2.5;
            pts.push([plan.hybrid.c0[0] + r * Math.cos(th), plan.hybrid.c0[1] + r * Math.sin(th)]);
        }
        const loxTrig = plan.hybrid.triggers.find(t => t.kind === AXIS_LOXODROMIC);
        if (loxTrig) {
            for (let i = 0; i < 40; i++) {
                const th = rand() * 2 * Math.PI;
                const r = Math.exp(-1.2 - rand() * 6.0);
                pts.push([loxTrig.z1[0] + r * Math.cos(th), loxTrig.z1[1] + r * Math.sin(th)]);
            }
        }

        // Valid 6-color non-abelian S_6 homomorphism of free group F_2 via sidePermutations!
        const pA = [1, 2, 3, 4, 5, 0], pAi = [5, 0, 1, 2, 3, 4];
        const pB = [2, 0, 1, 5, 3, 4], pBi = [1, 2, 0, 4, 5, 3];
        const genByName = { a: pA, A: pAi, b: pB, B: pBi };
        const sideNames = g.dirichletSideNames || ['a', 'A', 'b', 'B'];
        const genPerms = sideNames.map(n => genByName[n]);
        if (genPerms.every(Boolean)) {
            for (const useOrbit of [true, false]) {
                const sidePerms = sidePermutations(g, genPerms, useOrbit);
                assert(packFastFoldPerms(plan, sidePerms, useOrbit).valid, `${tc.name}: packFastFoldPerms valid (orbit=${useOrbit})`);
                const st = comparePoints(g, plan, pts, { label: `${tc.name} (orbit=${useOrbit})`, sidePerms, useOrbit });
                if (tc.deepSpiral && useOrbit) {
                    console.log(`   Grandma iso spiral (incl. deep z1): std=${st.avgStd.toFixed(1)} -> fast=${st.avgFast.toFixed(2)} (${(st.avgStd/st.avgFast).toFixed(1)}x fewer steps)`);
                }
            }
        } else {
            comparePoints(g, plan, pts, { label: tc.name });
        }
    }
}

// ── 3. Group_Maskit2 (Parabolic Translation at inf + Parabolic at 0 + Handle) ──
console.log('3. Testing Group_Maskit2 (parabolic translation + finite parabolic cusp + color perms)...');
{
    const g = quiet(() => new Group_Maskit2().getGroup());
    const plan = buildFastFoldPlan(g);
    assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `Maskit2: expected KLEINIAN_HYBRID, got ${plan.mode}`);
    assert(plan.hybrid.triggers.some(t => t.kind === AXIS_TRANSLATION), `Maskit2: expected AXIS_TRANSLATION trigger`);
    assert(plan.hybrid.triggers.some(t => t.kind === AXIS_PARABOLIC), `Maskit2: expected AXIS_PARABOLIC trigger`);
    checkPacking(g, plan, 'Maskit2');

    // Far horizontal strip + near-0 parabolic cusp + middle strip
    const pts = [];
    for (let i = 0; i < 40; i++) pts.push([(rand() - 0.5) * 200, 0.7 + rand() * 1.1]);
    for (let i = 0; i < 40; i++) pts.push([(rand() - 0.5) * 0.06, -0.002 - rand() * 0.02]);
    for (let i = 0; i < 40; i++) pts.push([(rand() - 0.5) * 4, -1.5 + rand() * 5.0]);

    // Non-abelian 6-color F_3 homomorphism via sidePermutations (a, A, b, B, c, C)
    const genMap = {
        a: [1, 2, 3, 4, 5, 0], A: [5, 0, 1, 2, 3, 4],
        b: [1, 0, 3, 2, 5, 4], B: [1, 0, 3, 2, 5, 4],
        c: [2, 1, 0, 4, 3, 5], C: [2, 1, 0, 4, 3, 5],
    };
    const genPermsM = g.dirichletSideNames.map(n => genMap[n]);
    for (const useOrbit of [true, false]) {
        const sidePerms = sidePermutations(g, genPermsM, useOrbit);
        assert(packFastFoldPerms(plan, sidePerms, useOrbit).valid, `Maskit2: packFastFoldPerms valid (orbit=${useOrbit})`);
        const st = comparePoints(g, plan, pts, { label: `Maskit2 (orbit=${useOrbit})`, sidePerms, useOrbit });
        if (useOrbit) {
            console.log(`   Maskit2 strip+cusp avg steps:       std=${st.avgStd.toFixed(1)} -> fast=${st.avgFast.toFixed(2)} (${(st.avgStd/st.avgFast).toFixed(1)}x fewer steps)`);
        }
    }
}

// ── 4. Bent Kleinian Groups (22222 bent, s22222 bent, KLx bent) ──
console.log('4. Testing bent Kleinian groups (22222, s22222, KLx + color perms)...');
{
    const bentCases = [
        ['22222 bent 20',  () => { const m = new Group_22222();  m.setParamsMap({ uhp: false, A3: 20 }); return m; }],
        ['s22222 bent 25', () => { const m = new Group_s22222(); m.setParamsMap({ uhp: false, A2: 25 }); return m; }],
        ['KLx bent 20',    () => { const m = new Group_KLx();    m.setParamsMap({ uhp: false, bend: 20 }); return m; }],
    ];
    for (const [name, fn] of bentCases) {
        const maker = quiet(fn);
        const g = quiet(() => maker.getGroup());
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `${name}: expected KLEINIAN_HYBRID, got ${plan.mode}`);
        checkPacking(g, plan, name);

        const pts = Array.from({ length: 90 }, () => {
            const th = rand() * 2 * Math.PI;
            const r = 0.05 + rand() * 2.5;
            return [r * Math.cos(th), r * Math.sin(th)];
        });

        const pres = (typeof maker.getPresentation === 'function') ? quiet(() => maker.getPresentation()) : null;
        const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 6 }).subgroups : [];
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;
        if (testSub) {
            const genPerms = strToPermutations(testSub.cosets);
            for (const useOrbit of [true, false]) {
                const sidePerms = sidePermutations(g, genPerms, useOrbit);
                assert(packFastFoldPerms(plan, sidePerms, useOrbit).valid, `${name}: packFastFoldPerms valid (orbit=${useOrbit})`);
                comparePoints(g, plan, pts, { label: `${name} (orbit=${useOrbit})`, sidePerms, useOrbit });
            }
        } else {
            comparePoints(g, plan, pts, { label: name });
        }
    }
}

// ── 5. Non-homomorphic permutation rejection on Phase 3 hybrid groups ──
console.log('5. Testing non-homomorphic permutation rejection on Phase 3 hybrid groups...');
{
    const g532 = new Group_Spherical({ type: '*532' }).getGroup();
    const plan532 = buildFastFoldPlan(g532);
    // *532 has a^2 = b^2 = c^2 = 1; give 3-cycle for side 0 -> must be rejected!
    const badPerms = [[1, 2, 0], [1, 0, 2], [0, 2, 1]];
    assert(packFastFoldPerms(plan532, badPerms, true).valid === false, 'Non-involution *532 perms must be rejected');
    assert(packFastFoldPerms(plan532, badPerms, false).valid === false, 'Non-involution *532 perms (coset) must be rejected');
}

console.log(`\nPhase 3 Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
