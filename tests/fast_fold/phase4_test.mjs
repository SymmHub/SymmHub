/**
 * Phase 4 CPU Fast-Folding Tests & Speedup Benchmarks:
 *   1. mobiusPowerMap exactness (det=1, matches applyAxisPower across all 4 axis kinds)
 *   2. fastFoldCompressed & fastFoldToITransform across all 6 modes + Dirichlet domains + bounded walls
 *   3. In-place group.applyTransform() cache invalidation
 *   4. ViewAnchor compressed prefix jumps (exact map, O(1) foldPermutation / foldClass,
 *      cycle-detecting foldState, pole-safe disk jumps, straddling disk guard)
 *   5. CrownCalculator.foldHome, CrownCalculator.calculate (far box), DirichletDomain.dirichletCellAt,
 *      drawlib Folder/Orbits, and CPU attractor batch folding
 *   6. Measured CPU speedups (legacy step-by-step vs Phase 4 fast folding)
 *
 * Run with:
 *   node tests/fast_fold/phase4_test.mjs
 */

import fs from 'node:fs';
import {
    iPoint,
    ITransform,
    U4,
    Group,
    getMatrixMobius,
} from '../../lib/invlib/invlib.js';
import {
    Group_WP,
    Group_Frieze,
    Group_Spherical,
    Group_KLM,
    Group_KLMN,
    Group_Cyclic,
    Group_Grandma,
    Group_Maskit2,
    Group_22222,
    Group_KLx,
    makeDirichletGroup,
    dirichletBase,
    dirichletCellAt,
    parseWords,
    strToPermutations,
    sidePermutations,
    buildSubgroupDomain,
    subgroupDomainTable,
    makeViewAnchor,
    FAST_MODE_NONE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    buildFastFoldPlan,
    hasCachedFastFoldPlan,
    standardFoldPoint,
    fastFoldPoint,
    fastFoldCompressed,
    fastFoldToITransform,
    applyAxisPower,
    mobiusPowerMap,
    foldWordPerm,
} from '../../lib/grouplib/grouplib.js';
import { WallPaperGroup_General } from '../../lib/orbilib/orbilib.js';
import { subgroupsData, getPreset } from '../../lib/sublib/src/sublib.js';
import { CrownCalculator } from '../../lib/symhublib/symhublib.js';
import { foldPoint, foldHome, foldItems } from '../../lib/drawlib/modules.js';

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

function quiet(fn) {
    const orig = console.log;
    console.log = () => {};
    try { return fn(); } finally { console.log = orig; }
}

const cMul = (a, b) => [a[0]*b[0] - a[1]*b[1], a[0]*b[1] + a[1]*b[0]];
const cAdd = (a, b) => [a[0] + b[0], a[1] + b[1]];
const cSub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cDiv = (a, b) => {
    const d = b[0]*b[0] + b[1]*b[1];
    return [(a[0]*b[0] + a[1]*b[1]) / d, (a[1]*b[0] - a[0]*b[1]) / d];
};
const cAbs = (a) => Math.hypot(a[0], a[1]);

function applyMat2(gm, p) {
    const z = gm.reversing ? [p[0], -p[1]] : [p[0], p[1]];
    const [[a, b], [c, d]] = gm.m;
    return cDiv(cAdd(cMul(a, z), b), cAdd(cMul(c, z), d));
}

function applyMap2(T, p) {
    const z = T.anti ? [p[0], -p[1]] : [p[0], p[1]];
    const [a, b, c, d] = T.m;
    return cDiv(cAdd(cMul(a, z), b), cAdd(cMul(c, z), d));
}

function inFundDomainU4(group, pnt) {
    const fd = group.getFundDomain();
    const walls = typeof group.getFundDomainWalls === 'function' ? group.getFundDomainWalls() : null;
    for (let i = 0; i < fd.length; i++) {
        if (U4.sigDistanceSP(fd[i], pnt) > 1e-8 && Group.withinWallBounds(walls && walls[i], pnt)) {
            return false;
        }
    }
    return true;
}

function samePerm(a, b) {
    return a && b && a.length === b.length && a.every((v, i) => v === b[i]);
}

function makeOrbGroup(name) {
    const symStub = { init(){}, setShift(){}, render(){ return []; }, getUniforms(u){ return u; }, handleEvent(){} };
    const mockCtrl = () => { const c = { setValue: () => c, onChange: () => c, updateDisplay: () => c, name: () => c }; return c; };
    const mockFolder = () => ({ add: mockCtrl, addFolder: mockFolder, removeFolder(){}, open(){}, close(){}, gpname: mockCtrl() });
    return quiet(() => {
        const wg = new WallPaperGroup_General({ symmetryUI: symStub, patternMaker: null });
        wg.paramGui = mockFolder();
        wg.paramGuiFolder = null;
        wg.guiParams = { name };
        if (!wg.updateTheGroup()) return null;
        wg.updateTheGroupGeometry();
        const fd = wg.FD;
        if (!fd || !fd.s || !fd.s.length) return null;
        return new Group({ s: fd.s.map(side => side[0]), t: fd.t, walls: fd.s });
    });
}

function loadWp632Dirichlet() {
    const doc = JSON.parse(fs.readFileSync(new URL('../../apps/symdraw/presets/wp/par_632-3-colors-2.json', import.meta.url), 'utf8'));
    const sym = doc.params.symmetry;
    return quiet(() => {
        const maker = new Group_WP();
        if (maker._setParamsMap) maker._setParamsMap(sym.group.params);
        else { Object.assign(maker.params, sym.group.params); if (maker.state) maker.state.paramChanged = true; }
        const g = maker.getGroup();
        const dg = makeDirichletGroup(g, { base: dirichletBase(sym.dirichlet), words: parseWords(sym.dirichlet.words) });
        const m = JSON.stringify(doc.params).match(/"permutations":"([^"]+)"[^}]*?"useOrbit":(true|false)/);
        const genPerms = strToPermutations(m[1]);
        const useOrbit = m[2] === 'true';
        const sidePerms = sidePermutations(dg, genPerms, useOrbit);
        return { group: dg, sidePerms, genPerms, useOrbit };
    });
}

// ── 1. mobiusPowerMap exactness (det = 1, matches applyAxisPower) ─────────────
console.log('1. Testing mobiusPowerMap exactness across all 4 axis types...');
{
    const axisGroups = [
        ['Sph *22n n=12 off-center', () => new Group_Spherical({ type: '*22n', n: 12, centered: false }).getGroup()],
        ['Sph *22n n=12 centered',   () => new Group_Spherical({ type: '*22n', n: 12, centered: true }).getGroup()],
        ['Cyclic lox finiteFP=false',() => { const m = new Group_Cyclic(); m.setParamsMap({ AbsLambda: 1.05, ArgLambda: 23, finiteFP: false }); return m.getGroup(); }],
        ['Cyclic lox finiteFP=true', () => { const m = new Group_Cyclic(); m.setParamsMap({ AbsLambda: 1.05, ArgLambda: 23, finiteFP: true }); return m.getGroup(); }],
        ['Hyp *23inf parabolic',     () => quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 10000 }); return m.getGroup(); })],
        ['Maskit2 trans+parab',      () => quiet(() => new Group_Maskit2().getGroup())],
    ];
    const testPts = [[0.23, 0.41], [-0.57, 0.31], [1.13, -0.77]];
    for (const [name, mk] of axisGroups) {
        const g = mk();
        const plan = buildFastFoldPlan(g);
        const axes = (plan.axes && plan.axes.length) ? plan.axes : (plan.hybrid ? plan.hybrid.triggers : []);
        assert(axes.length > 0, `${name}: has at least 1 axis`);
        for (const ax of axes) {
            for (const k of [-17, -1, 1, 7, 25]) {
                const T = mobiusPowerMap(ax, k);
                assert(!!T, `${name} k=${k}: mobiusPowerMap non-null`);
                if (!T) continue;
                const mScale = Math.max(1, ...T.m.map(cAbs));
                const det = cSub(cMul(T.m[0], T.m[3]), cMul(T.m[1], T.m[2]));
                if (mScale < 1e6) {
                    assert(Math.hypot(det[0] - 1, det[1]) < 1e-9 * mScale * mScale, `${name} k=${k}: det=1 (got ${det})`);
                }
                for (const pt of testPts) {
                    const p1 = applyAxisPower(ax, pt, 1, k).p;
                    const p2 = applyMat2({ m: [[T.m[0], T.m[1]], [T.m[2], T.m[3]]], reversing: T.anti }, pt);
                    const err = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]) / (1 + Math.hypot(p1[0], p1[1]));
                    assert(err < 1e-10, `${name} k=${k}: mobiusPowerMap matches applyAxisPower (${err})`);
                }
            }
        }
    }
}

// ── 2. fastFoldCompressed & fastFoldToITransform across all 6 modes ───────────
console.log('2. Testing fastFoldCompressed & fastFoldToITransform across all 6 modes + Dirichlet + bounded walls...');
{
    const wp632D = loadWp632Dirichlet();
    assert(buildFastFoldPlan(wp632D.group).mode === FAST_MODE_EUCLIDEAN_2D, 'WP *632 Dirichlet recognized as EUCLIDEAN_2D');

    const orbOo = makeOrbGroup('oo');

    const cases = [
        { name: 'WP *632 Dirichlet far', group: wp632D.group, mode: FAST_MODE_EUCLIDEAN_2D, pt: [83123.4, -51234.7], checkWord: false },
        { name: 'WP *632 Dirichlet mid', group: wp632D.group, mode: FAST_MODE_EUCLIDEAN_2D, pt: [14.3, -9.7], checkWord: true },
        { name: 'WP sheared O',          group: new Group_WP({ type: 'o', a: 1.0, b: 1.0, alpha: 3 * Math.PI / 180 }).getGroup(), mode: FAST_MODE_EUCLIDEAN_2D, pt: [12.3, -7.8], checkWord: true },
        { name: 'Frieze ∞x far',         group: new Group_Frieze({ type: '∞x', a: 0.5 }).getGroup(), mode: FAST_MODE_EUCLIDEAN_1D, pt: [2500.3, 0.7], checkWord: true },
        { name: 'Sph *22n n=60 off',     group: new Group_Spherical({ type: '*22n', n: 60, centered: false }).getGroup(), mode: FAST_MODE_SPHERICAL_ELLIPTIC, pt: [-1.2, 0.8], checkWord: true },
        { name: 'Cyclic lox finiteFP',   group: (() => { const m = new Group_Cyclic(); m.setParamsMap({ AbsLambda: 1.02, ArgLambda: 23, finiteFP: true }); return m.getGroup(); })(), mode: FAST_MODE_KLEINIAN_CYCLIC, pt: [1.0 + 1e-4, 2e-4], checkWord: true },
        { name: 'Hyp *237 d=12',         group: quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 7 }); return m.getGroup(); }), mode: FAST_MODE_HYPERBOLIC_RING, pt: [Math.tanh(6)*0.8, Math.tanh(6)*0.6], checkWord: true },
        { name: 'Hyp *23inf deep cusp',  group: quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 10000 }); return m.getGroup(); }), mode: FAST_MODE_HYPERBOLIC_RING, pt: [0.9995, 0.0002], checkWord: true },
        { name: 'Hyp KLMN UHP',          group: quiet(() => new Group_KLMN().getGroup()), mode: FAST_MODE_HYPERBOLIC_RING, pt: [0.35, 0.004], checkWord: true },
        { name: 'Orbifold oo walls',     group: orbOo, mode: FAST_MODE_HYPERBOLIC_RING, pt: [Math.tanh(2.5)*0.6, Math.tanh(2.5)*0.8], checkWord: true },
        { name: 'Sph *532 polyhedral',   group: quiet(() => new Group_Spherical({ type: '*532' }).getGroup()), mode: FAST_MODE_KLEINIAN_HYBRID, pt: [-2.3, 1.7], checkWord: true },
        { name: 'Grandma 2-spiral',      group: quiet(() => { const m = new Group_Grandma(); m.setParamsMap({ ta_re: 1.87, ta_im: 0.1, tb_re: 1.87, tb_im: -0.1 }); return m.getGroup(); }), mode: FAST_MODE_KLEINIAN_HYBRID, pt: [0.179, -0.074], checkWord: true },
        { name: 'Maskit2 strip+cusp',    group: quiet(() => new Group_Maskit2().getGroup()), mode: FAST_MODE_KLEINIAN_HYBRID, pt: [41.3, 1.2], checkWord: true },
        { name: 'Bent KLx 20deg',        group: quiet(() => { const m = new Group_KLx(); m.setParamsMap({ bend: 20 }); return m.getGroup(); }), mode: FAST_MODE_KLEINIAN_HYBRID, pt: [-0.85, 0.25], checkWord: true },
    ];

    for (const tc of cases) {
        const plan = buildFastFoldPlan(tc.group);
        assert(plan.mode === tc.mode, `${tc.name}: expected mode ${tc.mode}, got ${plan.mode}`);
        const pU4 = iPoint([tc.pt[0], tc.pt[1], 0, 0]);
        const res = fastFoldToITransform(tc.group, pU4, { plan });
        assert(res.inDomain, `${tc.name}: fastFoldToITransform inDomain`);
        assert(inFundDomainU4(tc.group, res.pnt), `${tc.name}: res.pnt strictly inside F`);
        assert(res.transform.ref.length <= 5, `${tc.name}: compact ITransform (${res.transform.ref.length} <= 5 refs)`);
        const gm = getMatrixMobius(res.transform.ref);
        const mapped = applyMat2(gm, tc.pt);
        const err = Math.hypot(mapped[0] - res.pnt.v[0], mapped[1] - res.pnt.v[1]);
        assert(err < 1e-8, `${tc.name}: synthesized ITransform maps pt -> res.pnt (${err})`);
        if (tc.checkWord) {
            assert(res.word.length > 0, `${tc.name}: non-empty exact word`);
            // Verify word maps pt -> res.pnt via group's side reverse transforms (for moderate word lengths)
            if (res.word.length <= 2000) {
                const revMap = new Map();
                for (const t of tc.group.getReverseITransforms()) revMap.set(t.getWord(), getMatrixMobius(t.ref));
                let cur = tc.pt.slice();
                let okParse = true;
                for (let i = 0; i < res.word.length; ) {
                    let matched = null;
                    for (const [k, gmS] of revMap) {
                        if (k && res.word.startsWith(k, i) && (!matched || k.length > matched[0].length)) matched = [k, gmS];
                    }
                    if (!matched) { okParse = false; break; }
                    cur = applyMat2(matched[1], cur);
                    i += matched[0].length;
                }
                assert(okParse, `${tc.name}: word parses into reverse side words`);
                const wErr = Math.hypot(cur[0] - res.pnt.v[0], cur[1] - res.pnt.v[1]);
                assert(wErr < 1e-6, `${tc.name}: word reproduces res.pnt (${wErr})`);
            }
        }
    }

    // Hyperbolic absolute (limit-set) point must NOT falsely fold into F
    {
        const gKlmn = quiet(() => new Group_KLMN().getGroup());
        const rLim = fastFoldToITransform(gKlmn, iPoint([0.2371, 0, 0, 0]));
        assert(!rLim.inDomain, 'Hyp KLMN absolute point [0.2371, 0] stays inDomain=false');
    }
}

// ── 3. In-place group.applyTransform() cache invalidation ─────────────────────
console.log('3. Testing in-place group.applyTransform() plan cache invalidation...');
{
    const g = new Group_WP({ type: '*632' }).getGroup();
    const p1 = buildFastFoldPlan(g);
    assert(hasCachedFastFoldPlan(g), 'plan cached on group');
    g.applyTransform(ITransform.getTranslation([3.7, -2.1]));
    assert(!hasCachedFastFoldPlan(g), 'in-place applyTransform invalidates cached plan');
    const p2 = buildFastFoldPlan(g);
    assert(p2 !== p1 && p2.mode === FAST_MODE_EUCLIDEAN_2D, 'rebuilt plan after applyTransform');
    const pt = [103.7, -52.1];
    const r = fastFoldToITransform(g, iPoint([pt[0], pt[1], 0, 0]));
    assert(r.inDomain && inFundDomainU4(g, r.pnt), 'folded point valid after applyTransform');
}

// ── 4. ViewAnchor compressed prefix jumps (exactness, O(1) perm/class, disk safety) ──
console.log('4. Testing ViewAnchor compressed prefix jumps, O(1) perm/class, and disk safety...');
{
    const wp632D = loadWp632Dirichlet();
    const a = makeViewAnchor();
    const far = [250000.17, -180000.43];
    const t0 = performance.now();
    a.update({ group: wp632D.group, refPoint: far, enabled: true, budgetMs: 6 });
    const dt = performance.now() - t0;
    assert(!a.isPending(), `ViewAnchor far jump completes in 1 frame (${dt.toFixed(2)} ms)`);
    const cw = a.getCompressedWord();
    assert(cw.prefix.length >= 1 && cw.prefix.length <= 2, `ViewAnchor compressed prefix has ${cw.prefix.length} ops`);
    assert(cw.tail.length <= 12, `ViewAnchor short tail (${cw.tail.length} <= 12)`);
    assert(cw.expandedLength > 100000, `ViewAnchor expandedLength=${cw.expandedLength}`);
    const mapped = a.mapPoint(far);
    assert(inFundDomainU4(wp632D.group, iPoint([mapped[0], mapped[1], 0, 0])), 'ViewAnchor maps far point into F');

    // O(1) foldPermutation (both orbit and coset) & cycle-detecting foldState match exact word
    for (const useOrbit of [true, false]) {
        const sp = sidePermutations(wp632D.group, wp632D.genPerms, useOrbit);
        const pFast = a.foldPermutation({}, sp, useOrbit);
        let stepCalls = 0;
        const pState = a.foldState({}, Array.from({ length: sp[0].length }, (_, i) => i), (cur, g) => {
            stepCalls++;
            return useOrbit ? cur.map(c => sp[g][c]) : sp[g].map(x => cur[x]);
        });
        assert(samePerm(pFast, pState), `ViewAnchor foldPermutation === foldState (useOrbit=${useOrbit})`);
        assert(stepCalls < 200, `ViewAnchor foldState cycle-detected (${stepCalls} calls for ${cw.expandedLength} letters)`);
    }

    // O(1) foldClass (subgroup overlay) on wallpaper *632
    {
        const maker = new Group_WP({ type: '*632' });
        const g = maker.getGroup();
        const preset = getPreset('wallpaper:*632');
        const sub = subgroupsData({ ...preset, maxIndex: 12 }).subgroups.at(-1);
        const subDom = buildSubgroupDomain({ group: g, cosets: sub.cosets });
        const next = subgroupDomainTable(subDom).next;
        const anc = makeViewAnchor();
        const pTest = [47.31, -31.89];
        anc.update({ group: g, refPoint: pTest, enabled: true, budgetMs: 6 });
        assert(!anc.isPending(), 'ViewAnchor subgroup far jump in 1 frame');
        const clsFast = anc.foldClass({}, next);
        const truth = fastFoldPoint(g, pTest, { subNext: next });
        assert(clsFast === truth.cls, `ViewAnchor foldClass (${clsFast}) === truth (${truth.cls})`);
    }

    // Deep hyperbolic cusp (*23inf) & zoomed-in disk safety
    {
        const gCusp = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 10000 }); return m.getGroup(); });
        const pCusp = [0.9995, 0.0002]; // ~1426 steps!
        const anc = makeViewAnchor();
        anc.update({ group: gCusp, refPoint: pCusp, viewDisk: { c: pCusp, r: 1e-5 }, enabled: true, budgetMs: 6 });
        assert(!anc.isPending(), 'ViewAnchor *23inf deep cusp zoomed disk in 1 frame');
        const mp = anc.mapPoint(pCusp);
        assert(inFundDomainU4(gCusp, iPoint([mp[0], mp[1], 0, 0])), 'ViewAnchor *23inf deep cusp maps into F');

        // Zoom out so disk straddles F -> must stay/reset to identity!
        anc.update({ group: gCusp, refPoint: [0.1, 0.05], viewDisk: { c: [0.1, 0.05], r: 0.9 }, enabled: true, budgetMs: 6 });
        assert(anc.getWord().length === 0, 'ViewAnchor resets to identity when non-Euclidean viewDisk straddles F');
    }

    // Deep Cyclic loxodromic spiral
    {
        const gCyc = (() => { const m = new Group_Cyclic(); m.setParamsMap({ AbsLambda: 1.02, ArgLambda: 23, finiteFP: true }); return m.getGroup(); })();
        const pSpi = [1.0 + 1e-5, 2e-5];
        const anc = makeViewAnchor();
        anc.update({ group: gCyc, refPoint: pSpi, enabled: true, budgetMs: 6 });
        assert(!anc.isPending(), 'ViewAnchor Cyclic deep spiral in 1 frame');
        const mp = anc.mapPoint(pSpi);
        assert(inFundDomainU4(gCyc, iPoint([mp[0], mp[1], 0, 0])), 'ViewAnchor Cyclic deep spiral maps into F');
    }
}

// ── 5. CrownCalculator, DirichletDomain, and drawlib integration ──────────────
console.log('5. Testing CrownCalculator.foldHome, CrownCalculator.calculate (far box), dirichletCellAt, drawlib...');
{
    const gWp = new Group_WP({ type: '*632' }).getGroup();
    const farPt = iPoint([5000.31, -3200.17, 0, 0]);
    const fh = CrownCalculator.foldHome(gWp, farPt, 20000);
    assert(fh.inDomain && fh.transform && fh.transform.ref.length <= 5, 'CrownCalculator.foldHome far WP succeeds with <=5 refs');
    assert(inFundDomainU4(gWp, fh.pnt), 'CrownCalculator.foldHome far WP lands in F');

    // CrownCalculator.calculate on a box 5000 units away!
    const crown = CrownCalculator.calculate(gWp, { centerX: 5000.3, centerY: -3200.2, scale: 0.3, angle: 15 }, { gridRadius: 5, maxCount: 24 });
    assert(crown.length > 0, `CrownCalculator.calculate far box found ${crown.length} tiles`);

    // DirichletDomain.dirichletCellAt on far Maskit2 strip (was slow before)
    const gM2 = quiet(() => new Group_Maskit2().getGroup());
    const baseM2 = iPoint([0.13, 0.85, 0, 0]);
    const cellM2 = dirichletCellAt(gM2, baseM2, [24.3, 1.1], 5000);
    assert(!!cellM2 && cellM2.word.length > 0, `dirichletCellAt Maskit2 far strip found word len=${cellM2?.word.length}`);

    // drawlib foldHome, foldPoint, foldItems on far coordinates
    const dfh = foldHome(gWp, [12000.3, -8400.7]);
    assert(dfh.inDomain && inFundDomainU4(gWp, iPoint([dfh.pnt[0], dfh.pnt[1], 0, 0])), 'drawlib foldHome far WP succeeds');
    const dfp = foldPoint(gWp, [500.3, -300.7]);
    assert(inFundDomainU4(gWp, iPoint([dfp.pnt[0], dfp.pnt[1], 0, 0])), 'drawlib foldPoint far WP succeeds');
    const items = [{ id: 1, points: [500.2, -300.6, 500.4, -300.8], style: { stroke: true, strokeWidth: 0.02 } }];
    const grouped = foldItems(items, gWp, { centerX: 0, centerY: 0, scale: 1, angle: 0 });
    assert(grouped.length === 1 && grouped[0].transform.ref.length <= 5, 'drawlib foldItems produces compact <=5-ref transform');
}

// ── 6. Measured CPU Speedup Benchmarks (Legacy step-by-step vs Phase 4) ───────
console.log('\n6. CPU Speedup Benchmarks (Legacy step-by-step vs Phase 4 Fast Folding):');

function legacyFoldHome(group, p, maxSteps = 20000) {
    let total = null, pnt = p;
    for (let done = 0; done < maxSteps; done += 200) {
        const res = group.toFundDomain({ pnt, maxIterations: Math.min(200, maxSteps - done) });
        if (res.transform && res.transform.getLength()) {
            total = total ? total.concat(res.transform) : res.transform.getCopy();
            total.doFactorization();
        }
        pnt = res.pnt;
        if (res.inDomain) return { transform: total, pnt, inDomain: true };
    }
    return { transform: total, pnt, inDomain: false };
}

function bench(label, fnLegacy, fnFast, runs = 10) {
    // Warmup
    fnLegacy();
    fnFast();
    const t0 = performance.now();
    let resLeg;
    for (let i = 0; i < runs; i++) resLeg = fnLegacy();
    const legMs = (performance.now() - t0) / runs;
    const t1 = performance.now();
    let resFast;
    for (let i = 0; i < runs; i++) resFast = fnFast();
    const fastMs = (performance.now() - t1) / runs;
    const speedup = legMs / Math.max(fastMs, 1e-4);
    console.log(`   ${label.padEnd(42)} | legacy ${legMs.toFixed(3).padStart(8)} ms -> fast ${fastMs.toFixed(3).padStart(7)} ms (${speedup.toFixed(1).padStart(7)}x)`);
    return { legMs, fastMs, speedup, resLeg, resFast };
}

{
    // A. ViewAnchor far jump (WP *632 Dirichlet at (83000, -51000) + foldPermutation)
    const wp632D = loadWp632Dirichlet();
    buildFastFoldPlan(wp632D.group);
    const farPt = [83000.1234, -51000.2345];
    const ancWp = makeViewAnchor();
    ancWp.update({ group: wp632D.group, refPoint: [0.1, 0.1], enabled: true }); // warm mSides & mPlan
    bench('ViewAnchor jump WP *632 Dir (83k,-51k)',
        () => {
            const r = standardFoldPoint(wp632D.group, farPt, 600000);
            foldWordPerm(r.word, wp632D.sidePerms, wp632D.useOrbit);
        },
        () => {
            ancWp.reset();
            ancWp.update({ group: wp632D.group, refPoint: farPt, enabled: true, budgetMs: 6 });
            ancWp.foldPermutation({}, wp632D.sidePerms, wp632D.useOrbit);
        },
        5
    );

    // B. ViewAnchor deep cusp (Hyp *23inf, ~1426 steps)
    const gCusp = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 10000 }); return m.getGroup(); });
    buildFastFoldPlan(gCusp);
    const cuspPt = [0.9995, 0.0002];
    const ancCusp = makeViewAnchor();
    ancCusp.update({ group: gCusp, refPoint: [0.1, 0.05], enabled: true }); // warm mSides & mPlan
    bench('ViewAnchor jump Hyp *23inf cusp',
        () => standardFoldPoint(gCusp, cuspPt, 5000),
        () => {
            ancCusp.reset();
            ancCusp.update({ group: gCusp, refPoint: cuspPt, enabled: true, budgetMs: 6 });
        },
        30
    );

    // B2. DirichletDomain.dirichletCellAt (Maskit2 far strip x=80)
    const gM2 = quiet(() => new Group_Maskit2().getGroup());
    buildFastFoldPlan(gM2);
    const baseM2 = iPoint([0.13, 0.85, 0, 0]);
    const farM2 = [80.3, 1.1];
    bench('dirichletCellAt Maskit2 strip (x=80)',
        () => {
            gM2.toFundDomain({ pnt: iPoint([0.13, 0.85, 0, 0]), maxIterations: 5000 });
            gM2.toFundDomain({ pnt: iPoint([farM2[0], farM2[1], 0, 0]), maxIterations: 5000 });
        },
        () => {
            fastFoldToITransform(gM2, baseM2, { maxIterations: 5000 });
            fastFoldToITransform(gM2, iPoint([farM2[0], farM2[1], 0, 0]), { maxIterations: 5000 });
        },
        30
    );

    // C. CrownCalculator.foldHome far WP (2000 units)
    const gWp = new Group_WP({ type: '*632' }).getGroup();
    buildFastFoldPlan(gWp);
    const pWp = iPoint([2000.3, -1500.7, 0, 0]);
    bench('CrownCalculator.foldHome WP (2k,-1.5k)',
        () => legacyFoldHome(gWp, pWp, 20000),
        () => CrownCalculator.foldHome(gWp, pWp, 20000),
        5
    );

    // D. CrownCalculator.foldHome Hyp *23inf cusp
    const pCuspU4 = iPoint([0.9995, 0.0002, 0, 0]);
    bench('CrownCalculator.foldHome Hyp *23inf cusp',
        () => legacyFoldHome(gCusp, pCuspU4, 20000),
        () => CrownCalculator.foldHome(gCusp, pCuspU4, 20000),
        10
    );

    // E. CrownCalculator.foldHome Cyclic lox spiral (|λ|=1.02, ~580 turns)
    const gCyc = (() => { const m = new Group_Cyclic(); m.setParamsMap({ AbsLambda: 1.02, ArgLambda: 23, finiteFP: true }); return m.getGroup(); })();
    buildFastFoldPlan(gCyc);
    const pCycU4 = iPoint([1.0 + 1e-5, 2e-5, 0, 0]);
    bench('CrownCalculator.foldHome Cyclic spiral',
        () => legacyFoldHome(gCyc, pCycU4, 20000),
        () => CrownCalculator.foldHome(gCyc, pCycU4, 20000),
        10
    );

    // F. CPU Attractor batch folding (2,000 points) across geometry classes
    let seed = 42;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

    const gShear = new Group_WP({ type: 'o', a: 1.0, b: 1.0, alpha: 3 * Math.PI / 180 }).getGroup();
    const pShear = buildFastFoldPlan(gShear);
    const ptsShear = Array.from({ length: 1000 }, () => [(rand() - 0.5) * 20, (rand() - 0.5) * 20]);
    bench('CPU Attractor 1k pts: WP sheared O (3deg)',
        () => { for (const q of ptsShear) gShear.toFundDomain({ pnt: iPoint([q[0], q[1], 0, 0]), maxIterations: 800 }); },
        () => { for (const q of ptsShear) fastFoldPoint(gShear, q, { plan: pShear }); },
        3
    );

    const g237 = quiet(() => { const m = new Group_KLM(); m.setParamsMap({ K: 2, L: 3, M: 7 }); return m.getGroup(); });
    const p237 = buildFastFoldPlan(g237);
    const pts237 = Array.from({ length: 1000 }, () => {
        const th = rand() * 2 * Math.PI, r = Math.tanh((2 + rand() * 4) / 2);
        return [r * Math.cos(th), r * Math.sin(th)];
    });
    bench('CPU Attractor 1k pts: Hyp *237 (D=2..6)',
        () => { for (const q of pts237) g237.toFundDomain({ pnt: iPoint([q[0], q[1], 0, 0]), maxIterations: 200 }); },
        () => { for (const q of pts237) fastFoldPoint(g237, q, { plan: p237 }); },
        3
    );

    const gSph60 = new Group_Spherical({ type: '*22n', n: 60, centered: false }).getGroup();
    const pSph60 = buildFastFoldPlan(gSph60);
    const ptsSph = Array.from({ length: 1000 }, () => {
        const th = rand() * 2 * Math.PI, r = 0.2 + rand() * 1.5;
        return [r * Math.cos(th), r * Math.sin(th)];
    });
    bench('CPU Attractor 1k pts: Sph *22n (n=60)',
        () => { for (const q of ptsSph) gSph60.toFundDomain({ pnt: iPoint([q[0], q[1], 0, 0]), maxIterations: 200 }); },
        () => { for (const q of ptsSph) fastFoldPoint(gSph60, q, { plan: pSph60 }); },
        3
    );

    const g532 = quiet(() => new Group_Spherical({ type: '*532' }).getGroup());
    const p532 = buildFastFoldPlan(g532);
    bench('CPU Attractor 1k pts: Sph *532 (32x32x2)',
        () => { for (const q of ptsSph) g532.toFundDomain({ pnt: iPoint([q[0], q[1], 0, 0]), maxIterations: 200 }); },
        () => { for (const q of ptsSph) fastFoldPoint(g532, q, { plan: p532 }); },
        5
    );
}

console.log(`\nPhase 4 Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
