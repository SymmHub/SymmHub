/*
  tests/symhublib/perm24_fold_state.mjs — Phase 2 tests:
    1. createPerm24FoldState: generatorPerms & sidePerms paths, Dirichlet expansion,
       lazy inverse perms, side/generator names, ViewAnchor integration, fast-fold
       texture caching & invalidation across (gl, group, plan, perms, useOrbit), and
       headless (gl = null) operation
    2. DensityLayers Dirichlet source-group fallback vs Dirichlet-built class table:
       bit-for-bit identical uPermData and no double-expansion
    3. SubgroupDomain Dirichlet expansion (cosetTableProblems + buildSubgroupDomain +
       subgroupDomainTable + subgroupFold) on wallpaper Dirichlet domains (442, 632),
       hyperbolic *237 Dirichlet domain, and Group_Grandma (8-sided Dirichlet domain
       whose carrier dirichletSource has overlapping isometric circles)
    4. End-to-end agreement on Dirichlet domains: Color Images / Color Tiles ===
       AttractorColorSym / DensityLayers / OverlaySymmetry (subgroupFold) across
       both readings (useOrbit = false and true) and all placements s = 0..n-1
*/

const storage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage = globalThis.localStorage || storage;
globalThis.window = globalThis.window || { addEventListener() {}, localStorage: storage };

import { Group, ITransform, iPoint } from '../../lib/invlib/invlib.js';
import {
    Group_WP,
    Group_Grandma,
    groupPresentation,
    dirichletBase,
    selectDirichletSides,
    makeDirichletGroup,
    buildSubgroupDomain,
    subgroupDomainTable,
    cosetTableProblems,
    buildFastFoldPlan,
    fastFoldPoint,
    makeViewAnchor,
    composePerms,
    invertPerm,
    strToPermutations,
    cosetsToFoldPerms,
    sidePermutations,
} from '../../lib/grouplib/modules.js';
import { subgroupFold } from '../../lib/grouplib/SubgroupDomain.js';
import { makeHyperbolicTriangle } from '../../lib/grouplib/Group_KLM.js';
import { subgroupsData } from '../../lib/sublib/src/sublib.js';
import {
    createPerm24FoldState,
    packSidePerms,
    packPerm,
    layerSidePerms,
    layerCellsRead,
    VisualizationColorSym,
    VisualizationColorTiles,
    createDensityLayers,
} from '../../lib/symhublib/modules.js';
import {
    createAttractorColorSym,
    placedCosets,
    placementSwap,
    COLOR_RULE_LAST_FOLD,
    COLOR_RULE_SUBGROUP_DOMAIN,
} from '../../apps/attractors/js/AttractorColorSym.js';

const quiet = (fn) => {
    const { log, warn } = console;
    console.log = console.warn = () => {};
    try { return fn(); } finally { console.log = log; console.warn = warn; }
};

let failures = 0;
function check(ok, msg) {
    if (!ok) {
        failures++;
        console.log('  FAIL:', msg);
    }
    return ok;
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function makeMockGL() {
    let texturesCreated = 0;
    let uploads = 0;
    const gl = {
        TEXTURE_2D: 0x0DE1,
        RGBA: 0x1908,
        RGBA_INTEGER: 0x8D99,
        RGBA32UI: 0x8D70,
        RGBA32F: 0x8814,
        UNSIGNED_INT: 0x1405,
        FLOAT: 0x1406,
        NEAREST: 0x2600,
        CLAMP_TO_EDGE: 0x812F,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802,
        TEXTURE_WRAP_T: 0x2803,
        UNPACK_ALIGNMENT: 0x0CF5,
        TEXTURE_BINDING_2D: 0x8069,
        createTexture: () => ({ id: ++texturesCreated }),
        bindTexture() {},
        texParameteri() {},
        pixelStorei() {},
        texImage2D() { uploads++; },
        getParameter: () => null,
        get texturesCreated() { return texturesCreated; },
        get uploads() { return uploads; },
    };
    return gl;
}

function makeDirichlet(group, bx, by, depth = 2) {
    const base = dirichletBase({ baseX: bx, baseY: by });
    const res = quiet(() => selectDirichletSides(group, { base, depth, minScale: 0.01, maxIterations: 200 }));
    check(res.unpaired === 0 && res.ungenerated === 0, `dirichlet domain valid (${res.words.length} sides)`);
    return quiet(() => makeDirichletGroup(group, { base, words: res.sides.map(s => s.word) }));
}

// ── 1. createPerm24FoldState unit tests ──────────────────────────────────────

console.log('1. Perm24FoldState: generatorPerms, sidePerms, caching, anchor, headless');
{
    const g442 = quiet(() => new Group_WP({ type: '442' }).getGroup());
    const dg442 = makeDirichlet(g442, 0.13, 0.21);
    const cosetsStr = 'adebc bdace cadbe';
    const cosPerms = cosetsToFoldPerms(cosetsStr, false);
    const orbPerms = cosetsToFoldPerms(cosetsStr, true);

    const gl1 = makeMockGL();
    const gl2 = makeMockGL();
    const state = createPerm24FoldState();
    const plan = quiet(() => buildFastFoldPlan(dg442));

    // 1a. Headless prepare (gl = null)
    const head = state.prepare({
        gl: null, group: dg442, generatorPerms: cosPerms, permSize: 5, useOrbit: false,
    });
    const wantSideCos = sidePermutations(dg442, cosPerms, false);
    check(same(Array.from(head.uPermData), Array.from(packSidePerms(wantSideCos))), 'headless uPermData matches sidePermutations');
    check(head.uPermSize === 5 && head.uUseOrbit === false, 'headless uPermSize & uUseOrbit');
    check(head.uFastPermEnabled === false && head.uFastPermData === null, 'headless fast perm disabled');
    check(same(state.getSidePerms(), wantSideCos), 'getSidePerms() expanded for Dirichlet');
    check(same(state.getInvSidePerms(), wantSideCos.map(invertPerm)), 'getInvSidePerms() lazy exact inverse');
    check(same(state.getSideNames(), dg442.getGenNames()), 'getSideNames() is Dirichlet side names');
    check(same(state.getGeneratorNames(), dg442.dirichletSideNames), 'getGeneratorNames() is dirichletSideNames');

    // 1b. GL caching & invalidation
    const u1 = state.prepare({
        gl: gl1, group: dg442, fastFoldPlan: plan, generatorPerms: cosPerms, permSize: 5, useOrbit: false,
    });
    check(gl1.texturesCreated === 1, 'creates 1 fast-perm texture');
    const uploadsAfter1 = gl1.uploads;
    // Same inputs -> cache hit, 0 new uploads or textures
    const u1b = state.prepare({
        gl: gl1, group: dg442, fastFoldPlan: plan, generatorPerms: cosPerms, permSize: 5, useOrbit: false,
    });
    check(gl1.texturesCreated === 1 && gl1.uploads === uploadsAfter1, 'repeat prepare hits cache (0 re-uploads)');
    check(u1b.uPermData === u1.uPermData && u1b.uFastPermData === u1.uFastPermData, 'reuses cached buffers');

    // Toggle useOrbit -> recomputes sidePerms & fast-fold data
    const uOrb = state.prepare({
        gl: gl1, group: dg442, fastFoldPlan: plan, generatorPerms: orbPerms, permSize: 5, useOrbit: true,
    });
    const wantSideOrb = sidePermutations(dg442, orbPerms, true);
    check(same(Array.from(uOrb.uPermData), Array.from(packSidePerms(wantSideOrb))), 'useOrbit=true uPermData matches sidePermutations');
    check(uOrb.uUseOrbit === true, 'useOrbit flag propagated');

    // Switch GL context -> allocates texture on new GL context
    const uGl2 = state.prepare({
        gl: gl2, group: dg442, fastFoldPlan: plan, generatorPerms: orbPerms, permSize: 5, useOrbit: true,
    });
    check(gl2.texturesCreated === 1 && uGl2.uFastPermData !== uOrb.uFastPermData, 'GL context change reallocates texture');

    // 1c. invalidate(fallbackPerms) updates getSidePerms/getInvSidePerms immediately before next prepare
    state.invalidate(cosPerms);
    check(same(state.getSidePerms(), cosPerms), 'invalidate(fallback) sets fallback sidePerms');
    check(same(state.getInvSidePerms(), cosPerms.map(invertPerm)), 'invalidate(fallback) resets lazy invSidePerms');

    // 1d. ViewAnchor integration
    const anchor = makeViewAnchor();
    anchor.update({ group: g442, refPoint: [2.35, -1.75], enabled: true, maxSteps: 1e6, budgetMs: Infinity });
    const stA = createPerm24FoldState();
    for (const useOrbit of [false, true]) {
        const gp = cosetsToFoldPerms(cosetsStr, useOrbit);
        const uA = stA.prepare({ gl: null, group: g442, anchor, generatorPerms: gp, permSize: 5, useOrbit });
        const expectedAnchor = anchor.foldPermutation({}, gp, useOrbit);
        check(expectedAnchor !== null, `anchor foldPermutation non-null (useOrbit=${useOrbit})`);
        check(same(Array.from(uA.uAnchorPerm), Array.from(packPerm(expectedAnchor || []))),
            `uAnchorPerm matches anchor.foldPermutation (useOrbit=${useOrbit})`);
    }
}

// ── 2. DensityLayers sidePerms vs Dirichlet source-group expansion ───────────

console.log('2. Perm24FoldState sidePerms vs Dirichlet source-group expansion');
{
    const g442 = quiet(() => new Group_WP({ type: '442' }).getGroup());
    const dg442 = makeDirichlet(g442, 0.13, 0.21);
    const cosetsStr = 'adebc bdace cadbe';

    const domSrc = quiet(() => buildSubgroupDomain({ group: g442, cosets: cosetsStr }));
    const nextSrc = subgroupDomainTable(domSrc).next;
    const domDir = quiet(() => buildSubgroupDomain({ group: dg442, cosets: cosetsStr }));
    const nextDir = subgroupDomainTable(domDir).next;

    check(nextSrc[0].length === g442.getFundDomain().length, 'source domain table has source side count');
    check(nextDir[0].length === dg442.getFundDomain().length, 'Dirichlet domain table has Dirichlet side count');

    const stDir = createPerm24FoldState();
    const stSrcFallback = createPerm24FoldState();
    const stColorImg = createPerm24FoldState();

    const uDir = stDir.prepare({
        gl: null, group: dg442, sidePerms: layerSidePerms(nextDir), permSize: 5, useOrbit: true,
    });
    const uFallback = stSrcFallback.prepare({
        gl: null, group: dg442, generatorPerms: layerSidePerms(nextSrc), permSize: 5, useOrbit: true,
    });
    const uColorImg = stColorImg.prepare({
        gl: null, group: dg442, generatorPerms: cosetsToFoldPerms(cosetsStr, true), permSize: 5, useOrbit: true,
    });

    check(same(Array.from(uDir.uPermData), Array.from(uColorImg.uPermData)),
        'Dirichlet SubgroupDomain class table uPermData === Color Images orbits uPermData');
    check(same(Array.from(uFallback.uPermData), Array.from(uDir.uPermData)),
        'Source class table expanded via generatorPerms === Dirichlet class table uPermData');

    // Verify DensityLayers.render() gracefully rejects invalid/oversized groups and doesn't crash
    const dl = createDensityLayers();
    check(dl.render(null, { group: dg442 }, { n: 5, next: nextDir, texture: {} }) === false,
        'DensityLayers.render returns false without GL');
}

// ── 3 & 4. SubgroupDomain + AttractorColorSym + Color Images on Dirichlet ────

console.log('3. SubgroupDomain & AttractorColorSym on Dirichlet domains (442, 632, *237, Grandma)');
{
    const identity = (n) => Array.from({ length: n }, (_, c) => c);

    // 3a. Wallpaper 442 & 632 Dirichlet domains: all index 2..5 subgroups (442) and 2..4 (632)
    for (const [type, bx, by, maxIndex] of [['442', 0.13, 0.21, 5], ['632', 0.11, 0.043, 4]]) {
        const g0 = quiet(() => new Group_WP({ type }).getGroup());
        // Place the Dirichlet base inside g0's fundamental domain so the identity tile of dg
        // shares the identity tile of g0 (making H_s-membership directly comparable at T_h(base))
        const inG0 = g0.toFundDomain({ pnt: iPoint([bx, by, 0, 0]), maxIterations: 400 }).pnt;
        const dg = makeDirichlet(g0, inG0.v[0], inG0.v[1]);
        const pres = groupPresentation(g0);
        const data = quiet(() => subgroupsData({ name: type, gens: pres.gens, relators: pres.relators, maxIndex }));
        const subs = data.subgroups.filter(s => s.index >= 2);

        // Negative checks on cosetTableProblems for Dirichlet group
        check(cosetTableProblems({ group: dg, cosets: 'ab ba' }).length > 0,
            `${type} Dirichlet: rejects wrong generator count`);
        check(cosetTableProblems({ group: dg, cosets: 'aa ab ab' }).length > 0,
            `${type} Dirichlet: rejects non-bijection`);
        check(cosetTableProblems({ group: dg, cosets: 'bca cab abc' }).length > 0,
            `${type} Dirichlet: rejects relator violation`);

        const planDg = quiet(() => buildFastFoldPlan(dg));
        const attSym = createAttractorColorSym();
        const ci = VisualizationColorSym();
        const ct = VisualizationColorTiles();

        // Sample points: images of dirichletBase under short words of g0
        const basePt = dg.dirichletBase;
        const g0Trans = g0.getTransforms();
        const samplePts = [basePt];
        for (let i = 0; i < g0Trans.length; i++) {
            const t1 = new ITransform(g0Trans[i].slice());
            const p1 = t1.transform(basePt);
            samplePts.push(p1);
            for (let j = 0; j < g0Trans.length; j++) {
                const t2 = new ITransform(g0Trans[j].slice());
                samplePts.push(t2.transform(p1));
            }
        }

        let checkedCases = 0;
        for (const sub of subs) {
            const n = sub.index;
            check(cosetTableProblems({ group: dg, cosets: sub.cosets }).length === 0,
                `${type} ${sub.subgroup} Dirichlet: cosetTableProblems === []`);

            for (let s = 0; s < n; s++) {
                const placed = placedCosets(sub.cosets, s);
                check(cosetTableProblems({ group: dg, cosets: placed }).length === 0,
                    `${type} ${sub.subgroup} s=${s} Dirichlet: placed cosetTableProblems === []`);

                const dom0 = quiet(() => buildSubgroupDomain({ group: g0, cosets: placed }));
                const domD = quiet(() => buildSubgroupDomain({ group: dg, cosets: placed }));
                const tab0 = subgroupDomainTable(dom0);
                const tabD = subgroupDomainTable(domD);
                check(tabD.n === n && tabD.m === dg.getFundDomain().length,
                    `${type} ${sub.subgroup} s=${s} Dirichlet: table shape ${n}x${dg.getFundDomain().length}`);

                // AttractorColorSym accepts the Dirichlet group directly for both rules & readings
                for (const rule of [COLOR_RULE_LAST_FOLD, COLOR_RULE_SUBGROUP_DOMAIN]) {
                    for (const useOrbit of [false, true]) {
                        const st = attSym.update(
                            { colorRule: rule, cosets: sub.cosets, permIndex: s, useOrbit, lastFolds: 1 },
                            dg,
                            { width: 64 }
                        );
                        check(st !== null && st.n === n && st.m === dg.getFundDomain().length,
                            `${type} ${sub.subgroup} s=${s} ${rule} orb=${useOrbit}: AttractorColorSym works on Dirichlet`);
                    }
                }

                // Compare Color Images, Color Tiles, DensityLayers, and OverlaySymmetry (subgroupFold)
                // on every sampled point T_h(dirichletBase)
                const spOrb = layerSidePerms(tabD.next);
                ci.setParamsMap({ cosets: sub.cosets, useOrbit: false, permIndex: s }, false);
                ct.setParamsMap({ cosets: sub.cosets, useOrbit: false, permIndex: s }, false);
                const foldSideCos = sidePermutations(dg, ci.getFoldPerms(), false);
                check(same(ci.getFoldPerms(), ct.getFoldPerms()), `${type} ${sub.subgroup}: CI === CT fold perms`);

                ci.getParams().useOrbit.setValue(true);
                const foldSideOrb = sidePermutations(dg, ci.getFoldPerms(), true);

                const swap = placementSwap(n, s);
                for (const pt of samplePts) {
                    const xy = [pt.v[0], pt.v[1]];
                    const f0 = subgroupFold({ group: g0, table: tab0, pnt: pt });
                    const fD = subgroupFold({ group: dg, table: tabD, pnt: pt });
                    if (!f0.inDomain || !fD.inDomain) continue;

                    // 1. OverlaySymmetry / subgroupFold: H_s-tile membership matches source group!
                    check((fD.cls === 0) === (f0.cls === 0),
                        `${type} ${sub.subgroup} s=${s}: Dirichlet subgroupFold H_s-membership matches G0`);

                    // 2. DensityLayers (fastFoldPoint with spOrb, useOrbit=true) vs Color Images (cosets & orbits)
                    const ffD = fastFoldPoint(dg, xy, { plan: planDg, sidePerms: spOrb, useOrbit: true });
                    const ffCos = fastFoldPoint(dg, xy, { plan: planDg, sidePerms: foldSideCos, useOrbit: false });
                    const ffOrb = fastFoldPoint(dg, xy, { plan: planDg, sidePerms: foldSideOrb, useOrbit: true });
                    if (!ffD.inDomain || !ffCos.inDomain || !ffOrb.inDomain) continue;

                    // Single-motif colour in DensityLayers (by cosets & by orbits):
                    const cellsCos = layerCellsRead(ffD.perm, n, s, false);
                    const cellsOrb = layerCellsRead(ffD.perm, n, s, true);
                    const dlCosColor = cellsCos.findIndex(k => k === 0);
                    const dlOrbColor = cellsOrb.findIndex(k => (k % n) === swap[Math.floor(k / n)]);
                    const ciCosColor = ffCos.perm[s];
                    const ciOrbColor = ffOrb.perm[s];

                    check(dlCosColor === ciCosColor,
                        `${type} ${sub.subgroup} s=${s}: Dirichlet DensityLayers cosets (${dlCosColor}) === Color Images (${ciCosColor})`);
                    check(dlOrbColor === ciOrbColor,
                        `${type} ${sub.subgroup} s=${s}: Dirichlet DensityLayers orbits (${dlOrbColor}) === Color Images (${ciOrbColor})`);
                    check((ciCosColor === s) === (fD.cls === 0) && (ciOrbColor === s) === (fD.cls === 0),
                        `${type} ${sub.subgroup} s=${s}: colour s marks H_s tiles identically across all renderers`);
                }
                checkedCases++;
            }
        }
        console.log(`   ${type} Dirichlet (${dg.getFundDomain().length} sides): ${checkedCases} subgroup×placement cases verified`);
    }

    // 3b. Hyperbolic *237 Dirichlet domain (largest subgroup of index <= 7)
    {
        const s237 = quiet(() => makeHyperbolicTriangle(Math.PI / 2, Math.PI / 3, Math.PI / 7));
        const g237 = new Group({ s: s237, t: s237.map(sp => [sp]) });
        const dg237 = makeDirichlet(g237, 0.07, 0.11);
        const pres237 = { gens: 'a b c', relators: 'a^2, b^2, c^2, (a*b)^2, (a*c)^3, (b*c)^7' };
        const data237 = quiet(() => subgroupsData({ name: '*237', ...pres237, maxIndex: 7 }));
        const sub7 = data237.subgroups.filter(e => e.index >= 2).slice(-1)[0];
        check(!!sub7 && sub7.index >= 2, `*237 has subgroup of index >= 2 (got ${sub7?.index})`);
        check(cosetTableProblems({ group: dg237, cosets: sub7.cosets }).length === 0,
            '*237 Dirichlet: cosetTableProblems === []');
        const dom237 = quiet(() => buildSubgroupDomain({ group: dg237, cosets: sub7.cosets }));
        const tab237 = subgroupDomainTable(dom237);
        check(tab237.n === sub7.index && tab237.m === dg237.getFundDomain().length,
            `*237 Dirichlet: domain built (${tab237.n} classes, ${tab237.m} sides)`);
        const att237 = createAttractorColorSym();
        const st237 = att237.update({ colorRule: COLOR_RULE_LAST_FOLD, cosets: sub7.cosets, permIndex: 0, useOrbit: false }, dg237, { width: 64 });
        check(st237 !== null && st237.n === sub7.index && st237.m === dg237.getFundDomain().length,
            '*237 Dirichlet: AttractorColorSym works');
        console.log(`   *237 Dirichlet (${dg237.getFundDomain().length} sides): index-${sub7.index} subgroup verified`);
    }

    // 3c. Group_Grandma (8-sided Dirichlet domain; carrier dirichletSource has overlapping circles)
    {
        const gm = new Group_Grandma();
        const dg = quiet(() => gm.getGroup());
        const pres = gm.getPresentation();
        check(Array.isArray(dg.dirichletWords) && dg.dirichletWords.length > 4,
            `Group_Grandma default Dirichlet domain has >4 sides (got ${dg.dirichletWords?.length})`);
        check(dg.dirichletSideNames.length === 4, 'Group_Grandma dirichletSideNames has 4 carrier sides');

        const data = quiet(() => subgroupsData({ name: 'Grandma', gens: pres.gens, relators: pres.relators, maxIndex: 3 }));
        const subs = data.subgroups.filter(s => s.index >= 2).slice(0, 6);
        check(subs.length > 0, 'Group_Grandma has index 2..3 subgroups');

        // Rejects invalid carrier permutations (wrong count or non-inverse pair a*A != id)
        check(cosetTableProblems({ group: dg, cosets: 'ba ba' }).length > 0,
            'Group_Grandma: rejects 2 permutations for 4 carrier generators');
        check(cosetTableProblems({ group: dg, cosets: 'bca bca abc abc' }).length > 0,
            'Group_Grandma: rejects a*A != id via Dirichlet presentation');

        const attGm = createAttractorColorSym();
        for (const sub of subs) {
            check(cosetTableProblems({ group: dg, cosets: sub.cosets }).length === 0,
                `Group_Grandma ${sub.subgroup}: cosetTableProblems === [] (without explicit presentation)`);
            const dom = quiet(() => buildSubgroupDomain({ group: dg, cosets: sub.cosets, convex: false }));
            const tab = subgroupDomainTable(dom);
            check(tab.n === sub.index && tab.m === dg.getFundDomain().length,
                `Group_Grandma ${sub.subgroup}: domain built (${tab.n}x${tab.m})`);
            const st = attGm.update(
                { colorRule: COLOR_RULE_LAST_FOLD, cosets: sub.cosets, permIndex: 0, useOrbit: false },
                dg,
                { width: 64 }
            );
            check(st !== null && st.n === sub.index && st.m === dg.getFundDomain().length,
                `Group_Grandma ${sub.subgroup}: AttractorColorSym succeeds on 8-sided Dirichlet domain`);

            // Perm24FoldState with generatorPerms (orbits) === Perm24FoldState with sidePerms(tab.next)
            const uGen = createPerm24FoldState().prepare({
                gl: null, group: dg, generatorPerms: cosetsToFoldPerms(sub.cosets, true), permSize: sub.index, useOrbit: true,
            });
            const uTab = createPerm24FoldState().prepare({
                gl: null, group: dg, sidePerms: layerSidePerms(tab.next), permSize: sub.index, useOrbit: true,
            });
            check(same(Array.from(uGen.uPermData), Array.from(uTab.uPermData)),
                `Group_Grandma ${sub.subgroup}: Perm24FoldState generatorPerms === class-table sidePerms`);
        }
        console.log(`   Group_Grandma Dirichlet (${dg.getFundDomain().length} sides): ${subs.length} subgroups verified`);
    }
}

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED');
if (failures) process.exitCode = 1;
