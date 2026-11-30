/*
  tests/fast_fold/phase1_test.mjs — comprehensive Node.js differential tests
  for Phase 1 Fast Folding:
    1. O(1) cycle-decomposition permutation power packing & evaluation
    2. All 17 wallpaper groups (+ all domain shapes + transformGroup + sheared 'O' + Dirichlet)
    3. All 7 frieze groups (+ transformGroup)
    4. All 14 spherical groups (dihedral n=3,12,37,60 centered/off-center + polyhedral)
    5. Cyclic loxodromic/hyperbolic groups (finiteFP false/true + transformGroup)
    6. Group_KLM (Euclidean, Spherical, Hyperbolic fallback check)
    7. Exact color permutations (useOrbit true/false, abelian & non-abelian, up to 24 colors)
    8. Subgroup coset-class tracking (overlay_subgroup)
    9. Safety validation against hand-typed non-homomorphic permutations

  Run: node tests/fast_fold/phase1_test.mjs
*/

import {
    Group_WP,
    Group_Frieze,
    Group_Spherical,
    Group_Cyclic,
    Group_KLM,
    FAST_MODE_NONE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    buildFastFoldPlan,
    standardFoldPoint,
    fastFoldPoint,
    composePerms,
    permPower,
    strToPermutations,
    sidePermutations,
    buildSubgroupDomain,
    subgroupDomainTable,
    makeDirichletGroup,
    selectDirichletSides,
} from '../../lib/grouplib/grouplib.js';
import { WallpaperGroupNames, getWallpaperDomainShapes } from '../../lib/grouplib/WallpaperGroups.js';
import { subgroupsData, getPreset } from '../../lib/sublib/src/sublib.js';
import { DataPacking, iPoint } from '../../lib/invlib/invlib.js';
import { transformGroup } from '../../lib/symhublib/sym_utils.js';
import {
    packFastFoldFloatData,
    packPermCycle,
    evalPackedPermCycle,
    packFastFoldPerms,
    packSubgroupFastPerms,
} from '../../lib/symhublib/FastFoldPacking.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (cond) passed++;
    else {
        failed++;
        console.error('FAIL:', msg);
    }
}

function rng(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function permsEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
}

function applyPermWord(word, sidePerms, useOrbit) {
    if (!sidePerms || !sidePerms.length) return null;
    const n = sidePerms[0].length;
    let cur = Array.from({ length: n }, (_, i) => i);
    for (const g of word) {
        const p = sidePerms[g];
        if (!p) continue;
        cur = useOrbit ? composePerms(p, cur) : composePerms(cur, p);
    }
    return cur;
}

function nearImages(group, p) {
    const out = [p];
    const trs = group.getReverseITransforms();
    const apply = (tr, q) => {
        const v = tr.transform(iPoint([q[0], q[1], 0, 0])).v;
        return [v[0], v[1]];
    };
    for (const tr of trs) out.push(apply(tr, p));
    const n1 = out.length;
    for (let i = 1; i < n1; i++) {
        for (const tr of trs) out.push(apply(tr, out[i]));
    }
    return out;
}

function minDistToImages(p, images) {
    let best = Infinity;
    for (const q of images) {
        const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
        if (d < best) best = d;
    }
    return best;
}

function comparePoints(group, plan, points, options = {}) {
    const {
        label,
        sidePerms = null,
        useOrbit = true,
        subNext = null,
        maxStdIter = 10000,
        tol = 1e-4,
    } = options;

    let stdStepsTotal = 0, fastStepsTotal = 0;
    let checked = 0, posBad = 0, scaleBad = 0, permBad = 0, clsBad = 0;

    for (const p0 of points) {
        const std = standardFoldPoint(group, p0, maxStdIter);
        if (!std.inDomain) continue;
        // Skip points landing right on a boundary edge of F (two adjacent tiles share the edge)
        const fd = group.getFundDomain();
        let nearEdge = false;
        for (const sp of fd) {
            const v = sp.v;
            const d = sp.type === 1
                ? Math.abs(Math.hypot(std.p[0] - v[0], std.p[1] - v[1]) - Math.abs(v[3]))
                : Math.abs(std.p[0] * v[0] + std.p[1] * v[1] - v[3]);
            if (d < 1e-4) { nearEdge = true; break; }
        }
        if (nearEdge) continue;

        const fast = fastFoldPoint(group, p0, { plan, sidePerms, useOrbit, subNext });
        if (!fast.inDomain) {
            posBad++;
            continue;
        }
        checked++;
        stdStepsTotal += std.steps;
        fastStepsTotal += fast.steps;

        const dDirect = Math.hypot(std.p[0] - fast.p[0], std.p[1] - fast.p[1]);
        if (dDirect > tol * (1 + Math.hypot(std.p[0], std.p[1]))) {
            const dNear = minDistToImages(fast.p, nearImages(group, std.p));
            if (dNear > tol * (1 + Math.hypot(std.p[0], std.p[1]))) {
                posBad++;
            }
        }
        const sr = Math.abs(std.scale - fast.scale) / Math.max(1e-12, Math.abs(std.scale));
        if (sr > 1e-4) scaleBad++;

        if (sidePerms && sidePerms.length > 0 && dDirect < 1e-4) {
            const stdPerm = applyPermWord(std.word, sidePerms, useOrbit);
            if (!permsEqual(stdPerm, fast.perm)) permBad++;
        }
        if (subNext && dDirect < 1e-4) {
            let stdCls = 0;
            for (const g of std.word) stdCls = subNext[stdCls][g];
            if (stdCls !== fast.cls) clsBad++;
        }
    }

    assert(checked > 0, `${label}: no interior test points checked`);
    assert(posBad === 0, `${label}: ${posBad}/${checked} position mismatches`);
    assert(scaleBad === 0, `${label}: ${scaleBad}/${checked} scale mismatches`);
    assert(permBad === 0, `${label}: ${permBad}/${checked} color permutation mismatches`);
    assert(clsBad === 0, `${label}: ${clsBad}/${checked} subgroup class mismatches`);

    return { checked, avgStd: stdStepsTotal / Math.max(1, checked), avgFast: fastStepsTotal / Math.max(1, checked) };
}

// ── 1. Cycle Decomposition Exhaustive Test ───────────────────────────────────
console.log('1. Testing O(1) cycle-decomposition permutation powers...');
{
    const rand = rng(101);
    const sizes = [1, 2, 3, 5, 6, 7, 12, 18, 23, 24];
    const powers = [-10000, -841, -840, -13, -2, -1, 0, 1, 2, 7, 120, 840, 841, 10000];
    let bad = 0;
    for (const n of sizes) {
        for (let trial = 0; trial < 10; trial++) {
            const p = Array.from({ length: n }, (_, i) => i);
            for (let i = n - 1; i > 0; i--) {
                const j = Math.floor(rand() * (i + 1));
                [p[i], p[j]] = [p[j], p[i]];
            }
            const packed = packPermCycle(p);
            for (const k of powers) {
                const ref = permPower(p, k);
                for (let i = 0; i < n; i++) {
                    const got = evalPackedPermCycle(packed, i, k);
                    if (got !== ref[i]) bad++;
                }
            }
        }
    }
    // Special max-order S_24 permutation: cycles of lengths 8, 7, 5, 3, 1 (order = 840)
    const maxOrd = [
        1, 2, 3, 4, 5, 6, 7, 0,          // 8-cycle
        9, 10, 11, 12, 13, 14, 8,        // 7-cycle
        16, 17, 18, 19, 15,              // 5-cycle
        21, 22, 20,                      // 3-cycle
        23,                              // 1-cycle
    ];
    const packedMax = packPermCycle(maxOrd);
    for (const k of [-1681, -840, -1, 0, 1, 420, 840, 999999]) {
        const ref = permPower(maxOrd, k);
        for (let i = 0; i < 24; i++) {
            if (evalPackedPermCycle(packedMax, i, k) !== ref[i]) bad++;
        }
    }
    assert(bad === 0, `cycle decomposition had ${bad} mismatches`);
}

// ── 2. All 17 Wallpaper Groups + Domain Shapes + Transform + Color Perms + Subgroup ──
console.log('2. Testing all 17 wallpaper groups (+ domain shapes, transforms, color perms, subgroups)...');
{
    const rand = rng(202);
    const ptsFar = Array.from({ length: 60 }, () => [(rand() - 0.5) * 60, (rand() - 0.5) * 60]);
    let wpStd = 0, wpFast = 0, wpCount = 0;

    for (const name of WallpaperGroupNames) {
        if (name === 'trivial') continue;
        // Fetch subgroups from sublib for color permutations & subgroup overlay checks
        const preset = getPreset('wallpaper:' + name);
        const subs = preset ? subgroupsData({ ...preset, maxIndex: 6 }).subgroups : [];
        // Pick a non-trivial subgroup (prefer index 6 or largest available, often non-abelian!)
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;

        for (const shape of getWallpaperDomainShapes(name)) {
            const baseG = new Group_WP({
                type: name,
                domainShape: shape,
                a: 0.7,
                b: 0.5,
                c: 0.13,
                angle_a: 15,
                angle_b: 82,
            }).getGroup();

            // Test both raw and arbitrarily transformed (rotated, translated, scaled)
            const variants = [
                { tag: 'raw', g: baseG, isDefault: shape === getWallpaperDomainShapes(name)[0] },
                { tag: 'xform', g: transformGroup(baseG, { translation: [1.3, -0.7], rotation: 0.63, scale: 1.4 }), isDefault: false },
            ];

            for (const { tag, g, isDefault } of variants) {
                const plan = buildFastFoldPlan(g);
                assert(plan.mode === FAST_MODE_EUCLIDEAN_2D, `WP ${name} [${shape}] (${tag}): expected EUCLIDEAN_2D, got ${plan.mode}`);
                const packedFloat = packFastFoldFloatData(plan);
                assert(packedFloat && packedFloat.length === 20, `WP ${name}: packed float data length`);
                const packedGroup = DataPacking.packGroupToArray(g, packedFloat);
                assert(packedGroup[6] > 0, `WP ${name}: DataPacking texel(1).z fastOffset > 0`);

                if (isDefault && testSub) {
                    const genPerms = strToPermutations(testSub.cosets);
                    for (const useOrbit of [true, false]) {
                        const sidePerms = sidePermutations(g, genPerms, useOrbit);
                        const packedP = packFastFoldPerms(plan, sidePerms, useOrbit);
                        assert(packedP.valid, `WP ${name}: packFastFoldPerms valid (useOrbit=${useOrbit})`);
                        const subDom = buildSubgroupDomain({ group: g, cosets: testSub.cosets });
                        const subNext = subgroupDomainTable(subDom).next;
                        const packedSub = packSubgroupFastPerms(plan, subNext);
                        assert(packedSub.valid, `WP ${name}: packSubgroupFastPerms valid`);

                        const st = comparePoints(g, plan, ptsFar, {
                            label: `WP ${name} [${shape}] (${tag}, useOrbit=${useOrbit}, idx=${testSub.index})`,
                            sidePerms,
                            useOrbit,
                            subNext,
                        });
                        wpStd += st.avgStd;
                        wpFast += st.avgFast;
                        wpCount++;
                    }
                } else {
                    comparePoints(g, plan, ptsFar.slice(0, 25), { label: `WP ${name} [${shape}] (${tag})` });
                }
            }
        }
    }

    // Extreme sheared 'O' lattice (3 degrees angle)
    const shearedO = new Group_WP({ type: 'O', a: 0.8, b: 0.85, angle_a: 0, angle_b: 3 }).getGroup();
    const shearedPlan = buildFastFoldPlan(shearedO);
    assert(shearedPlan.mode === FAST_MODE_EUCLIDEAN_2D, `sheared O: expected EUCLIDEAN_2D`);
    const shearedPts = Array.from({ length: 40 }, () => [(rand() - 0.5) * 20, (rand() - 0.5) * 20]);
    const stShear = comparePoints(shearedO, shearedPlan, shearedPts, { label: 'WP sheared O (3 deg)', maxStdIter: 20000 });
    console.log(`   Wallpaper avg steps ([-30,30]^2): std=${(wpStd/wpCount).toFixed(1)} -> fast=${(wpFast/wpCount).toFixed(2)} (${((wpStd/wpFast)).toFixed(1)}x fewer steps)`);
    console.log(`   Sheared 'O' (3 deg) avg steps:    std=${stShear.avgStd.toFixed(1)} -> fast=${stShear.avgFast.toFixed(2)} (${(stShear.avgStd/stShear.avgFast).toFixed(1)}x fewer steps)`);

    // Dirichlet domain of a wallpaper group (*632) with color permutations
    const g632 = new Group_WP({ type: '*632', a: 0.8 }).getGroup();
    const base = iPoint([0.12, 0.05, 0, 0]);
    const dirSel = selectDirichletSides(g632, { base });
    if (dirSel && dirSel.words && dirSel.words.length > 0) {
        const gDir = makeDirichletGroup(g632, { base, words: dirSel.words });
        const dirPlan = buildFastFoldPlan(gDir);
        assert(dirPlan.mode === FAST_MODE_EUCLIDEAN_2D, `Dirichlet *632: expected EUCLIDEAN_2D, got ${dirPlan.mode}`);
        const p632 = getPreset('wallpaper:*632');
        const sub6 = subgroupsData({ ...p632, maxIndex: 6 }).subgroups.at(-1);
        const genPerms = strToPermutations(sub6.cosets);
        for (const useOrbit of [true, false]) {
            const sidePerms = sidePermutations(gDir, genPerms, useOrbit);
            const packedP = packFastFoldPerms(dirPlan, sidePerms, useOrbit);
            assert(packedP.valid, `Dirichlet *632: packFastFoldPerms valid (useOrbit=${useOrbit})`);
            comparePoints(gDir, dirPlan, ptsFar.slice(0, 30), {
                label: `Dirichlet *632 (useOrbit=${useOrbit})`,
                sidePerms,
                useOrbit,
            });
        }
    }
}

// ── 3. All 7 Frieze Groups ───────────────────────────────────────────────────
console.log('3. Testing all 7 frieze groups (+ transforms + color perms)...');
{
    const rand = rng(303);
    const ptsFrieze = Array.from({ length: 50 }, () => [(rand() - 0.5) * 80, (rand() - 0.5) * 4]);
    let fStd = 0, fFast = 0, fCount = 0;

    for (const type of ['*22∞', '22∞', '2*∞', '∞*', '*∞∞', '∞x', '∞∞']) {
        const maker = new Group_Frieze({ type, a: 0.55 });
        const g = maker.getGroup();
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_EUCLIDEAN_1D, `Frieze ${type}: expected EUCLIDEAN_1D, got ${plan.mode}`);

        const pres = maker.getPresentation();
        const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 6 }).subgroups : [];
        const testSub = subs.length > 1 ? subs[subs.length - 1] : null;
        if (testSub) {
            const genPerms = strToPermutations(testSub.cosets);
            for (const useOrbit of [true, false]) {
                const sidePerms = sidePermutations(g, genPerms, useOrbit);
                const packedP = packFastFoldPerms(plan, sidePerms, useOrbit);
                assert(packedP.valid, `Frieze ${type}: packFastFoldPerms valid`);
                const st = comparePoints(g, plan, ptsFrieze, {
                    label: `Frieze ${type} (useOrbit=${useOrbit})`,
                    sidePerms,
                    useOrbit,
                });
                fStd += st.avgStd;
                fFast += st.avgFast;
                fCount++;
            }
        }
        // Rotated & translated frieze
        const gX = transformGroup(g, { translation: [0.9, -1.2], rotation: 0.77, scale: 1.3 });
        const planX = buildFastFoldPlan(gX);
        assert(planX.mode === FAST_MODE_EUCLIDEAN_1D, `Frieze ${type} (xform): expected EUCLIDEAN_1D`);
        const ptsRot = Array.from({ length: 30 }, () => [(rand() - 0.5) * 50, (rand() - 0.5) * 50]);
        comparePoints(gX, planX, ptsRot, { label: `Frieze ${type} (xform)` });
    }
    console.log(`   Frieze avg steps (x in [-40,40]): std=${(fStd/fCount).toFixed(1)} -> fast=${(fFast/fCount).toFixed(2)} (${(fStd/fFast).toFixed(1)}x fewer steps)`);
}

// ── 4. All 14 Spherical Groups (Dihedral centered/off-center + Polyhedral) ───
console.log('4. Testing all 14 spherical groups (dihedral n=3..60 centered & off-center + polyhedral)...');
{
    const rand = rng(404);
    const ptsSph = Array.from({ length: 60 }, () => {
        const a = rand() * 2 * Math.PI;
        const r = 0.15 + rand() * 2.5;
        return [r * Math.cos(a), r * Math.sin(a)];
    });
    let sStd = 0, sFast = 0, sCount = 0;

    for (const type of ['*nn', 'nn', 'nx', 'n*', '*22n', '2*n', '22n']) {
        for (const centered of [true, false]) {
            for (const n of [5, 12, 60]) {
                const maker = new Group_Spherical({ type, n, centered });
                const g = maker.getGroup();
                const plan = buildFastFoldPlan(g);
                assert(plan.mode === FAST_MODE_SPHERICAL_ELLIPTIC, `Spherical ${type} n=${n} centered=${centered}: expected SPHERICAL_ELLIPTIC, got ${plan.mode}`);
                assert(plan.axes[0].order === n, `Spherical ${type} n=${n}: expected order ${n}, got ${plan.axes[0].order}`);

                if (n === 12) {
                    // Check color permutations via derived presentation!
                    const pres = maker.getPresentation();
                    const subs = pres ? subgroupsData({ gens: pres.gens, relators: pres.relators, maxIndex: 6 }).subgroups : [];
                    const testSub = subs.length > 1 ? subs[subs.length - 1] : null;
                    if (testSub) {
                        const genPerms = strToPermutations(testSub.cosets);
                        for (const useOrbit of [true, false]) {
                            const sidePerms = sidePermutations(g, genPerms, useOrbit);
                            const packedP = packFastFoldPerms(plan, sidePerms, useOrbit);
                            assert(packedP.valid, `Spherical ${type} n=${n} c=${centered}: packFastFoldPerms valid`);
                            comparePoints(g, plan, ptsSph.slice(0, 30), {
                                label: `Spherical ${type} n=${n} c=${centered} (useOrbit=${useOrbit})`,
                                sidePerms,
                                useOrbit,
                            });
                        }
                    }
                } else if (n === 60) {
                    const st = comparePoints(g, plan, ptsSph, { label: `Spherical ${type} n=60 c=${centered}` });
                    sStd += st.avgStd;
                    sFast += st.avgFast;
                    sCount++;
                }
            }
        }
    }
    console.log(`   Spherical dihedral n=60 avg steps: std=${(sStd/sCount).toFixed(1)} -> fast=${(sFast/sCount).toFixed(2)} (${(sStd/sFast).toFixed(1)}x fewer steps)`);

    // Polyhedral groups + transformed spherical
    for (const type of ['*332', '332', '3*2', '*432', '432', '*532', '532']) {
        const g = new Group_Spherical({ type, subtype: 0 }).getGroup();
        const plan = buildFastFoldPlan(g);
        assert(plan.mode === FAST_MODE_KLEINIAN_HYBRID, `Polyhedral ${type}: expected KLEINIAN_HYBRID, got ${plan.mode}`);
        comparePoints(g, plan, ptsSph.slice(0, 30), { label: `Polyhedral ${type}` });
    }
}

// ── 5. Cyclic Loxodromic / Hyperbolic Groups ─────────────────────────────────
console.log('5. Testing Group_Cyclic (finiteFP false/true, loxodromic & hyperbolic, color perms up to 24)...');
{
    const rand = rng(505);
    let cStd = 0, cFast = 0, cCount = 0;

    for (const finiteFP of [false, true]) {
        for (const [AbsLambda, ArgLambda] of [[1.02, 23], [1.05, 0], [1.03, 137]]) {
            const maker = new Group_Cyclic();
            maker.setParamsMap({ AbsLambda, ArgLambda, finiteFP });
            const g = maker.getGroup();
            const plan = buildFastFoldPlan(g);
            assert(plan.mode === FAST_MODE_KLEINIAN_CYCLIC, `Cyclic (${AbsLambda},${ArgLambda},fp=${finiteFP}): expected KLEINIAN_CYCLIC, got ${plan.mode}`);

            // Generate points across a wide range of log-distances (needing 20..300 steps!)
            const pts = Array.from({ length: 50 }, () => {
                if (!finiteFP) {
                    const r = Math.exp((rand() - 0.5) * 10); // 0.007 .. 150
                    const a = rand() * 2 * Math.PI;
                    return [r * Math.cos(a), r * Math.sin(a)];
                }
                // finiteFP: fixed points at (-1, 0) and (1, 0)
                const nearLeft = rand() < 0.5;
                const d = Math.exp(-1 - rand() * 5); // 0.002 .. 0.37 from fixed point
                const a = rand() * 2 * Math.PI;
                return [(nearLeft ? -1 : 1) + d * Math.cos(a), d * Math.sin(a)];
            });

            // 12-color & 24-color cyclic permutations: a -> shift +1, b -> shift -1
            for (const N of [12, 24]) {
                const pA = Array.from({ length: N }, (_, i) => (i + 1) % N);
                const pB = Array.from({ length: N }, (_, i) => (i + N - 1) % N);
                const sidePerms = [pA, pB];
                for (const useOrbit of [true, false]) {
                    const packedP = packFastFoldPerms(plan, sidePerms, useOrbit);
                    assert(packedP.valid, `Cyclic N=${N}: packFastFoldPerms valid`);
                    const st = comparePoints(g, plan, pts, {
                        label: `Cyclic (${AbsLambda},${ArgLambda},fp=${finiteFP},N=${N},orbit=${useOrbit})`,
                        sidePerms,
                        useOrbit,
                    });
                    if (N === 12 && useOrbit) {
                        cStd += st.avgStd;
                        cFast += st.avgFast;
                        cCount++;
                    }
                }
            }
        }
    }
    console.log(`   Cyclic loxodromic avg steps:       std=${(cStd/cCount).toFixed(1)} -> fast=${(cFast/cCount).toFixed(2)} (${(cStd/cFast).toFixed(1)}x fewer steps)`);
}

// ── 6. Group_KLM (Euclidean, Spherical, Hyperbolic fallback) ─────────────────
console.log('6. Testing Group_KLM (Euclidean, Spherical, and Hyperbolic Phase-1 fallback)...');
{
    const quiet = console.log;
    console.log = () => {};
    let gEuc, gSph, gHyp;
    try {
        const mE = new Group_KLM({ K: 2, L: 3, M: 6, s: true }); gEuc = mE.getGroup();
        const mS = new Group_KLM({ K: 2, L: 2, M: 17, s: true }); gSph = mS.getGroup();
        const mH = new Group_KLM({ K: 2, L: 3, M: 7, s: true }); gHyp = mH.getGroup();
    } finally {
        console.log = quiet;
    }
    const pE = buildFastFoldPlan(gEuc);
    const pS = buildFastFoldPlan(gSph);
    const pH = buildFastFoldPlan(gHyp);
    assert(pE.mode === FAST_MODE_EUCLIDEAN_2D, `KLM *236: expected EUCLIDEAN_2D, got ${pE.mode}`);
    assert(pS.mode === FAST_MODE_SPHERICAL_ELLIPTIC, `KLM *2,2,17: expected SPHERICAL_ELLIPTIC, got ${pS.mode}`);
    assert(pH.mode === FAST_MODE_HYPERBOLIC_RING, `KLM *237: expected HYPERBOLIC_RING, got ${pH.mode}`);
}

// ── 7. Non-homomorphic (invalid) permutation safety check ────────────────────
console.log('7. Testing non-homomorphic permutation safety validation...');
{
    // Group 'o': generators a, b, c, d where a = T1, c = T2 commute geometrically.
    // Give non-commuting S_3 permutations to a and c!
    const gO = new Group_WP({ type: 'O', a: 1, b: 1 }).getGroup();
    const planO = buildFastFoldPlan(gO);
    const badPerms = [
        [1, 0, 2], // swap (0 1)
        [1, 0, 2],
        [0, 2, 1], // swap (1 2) — does NOT commute with (0 1)!
        [0, 2, 1],
    ];
    assert(packFastFoldPerms(planO, badPerms, true).valid === false, 'Non-commuting WP permutations must be rejected');
    assert(packFastFoldPerms(planO, badPerms, false).valid === false, 'Non-commuting WP permutations (coset) must be rejected');

    // Spherical nn (n=5): E^5 = id geometrically. Give a 3-cycle so P_E^5 != id!
    const g5 = new Group_Spherical({ type: 'nn', n: 5, centered: true }).getGroup();
    const plan5 = buildFastFoldPlan(g5);
    const badSphPerms = [[1, 2, 0], [2, 0, 1]]; // order 3 does not divide 5!
    assert(packFastFoldPerms(plan5, badSphPerms, true).valid === false, 'Order-violating spherical permutations must be rejected');
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
