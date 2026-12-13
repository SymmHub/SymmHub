/*
  tests/attractors/auto_fit_box.mjs — Verification suite for SymChaos Auto-Fit Pattern Box
  & Single Group-Relative Attractor Transform:
    1. Bounded FDs: Wallpaper (all 17 types), Spherical (polyhedral & bounded dihedral),
       KLM (Euclidean, Spherical, Hyperbolic Poincaré disk with hasR true & false) —
       every FD boundary point strictly inside [-1, 1]^2 (zero cropping), crown padding respected.
    2. Oriented minimum enclosing square efficiency on skinny domains.
    3. Unbounded FDs: all 7 Frieze types and centered dihedral Spherical (*nn, nn, nx) —
       detected as 'unbounded-fd', encloses bounded walls + folded attractor reach cleanly.
    4. No-symmetry mode: useSymmetry=false (even with hidden Wallpaper 2222) and Wallpaper trivial —
       detected as 'attractor-bounds', never crops to the hidden FD.
    5. Group transform Tg rigidity & invariance:
       - worldBox = Tg ∘ localBox covers transformed FD identically
       - B^-1 ∘ A = B0^-1 ∘ A0 invariant to Tg
       - IteratedAttractor.setGroup() does NOT clear/restart when only Tg moves
    6. Lossless legacy preset migration (AttractorUpgradeData.upgrade) for both absolute & relative
       presets and non-identity symmetry.transform.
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
    AttractorsFactory,
    IteratedAttractorCreator,
    AttractorUpgradeData,
    GroupMakerFactory,
    TORADIANS,
    cMul,
    cDiv,
    cAdd,
    cSub,
    cPolar,
    analyzeFundDomain,
    fitOrientedSquare,
    computeAutoPatternBox,
    composeBoxWithGroupTransform,
    worldBoxToLocalBox,
    groupPointToWorld,
    worldPointToGroup,
    probeAttractorPoints,
} = await import('../../apps/attractors/js/modules.js');

const { transformGroup } = await import('../../lib/symhublib/sym_utils.js');
const { poseInverseTransform } = await import('../../lib/symhublib/PatternPose.js');

function mapIntoBox(box, p) {
    const s = cPolar(box.scale, box.angle * TORADIANS);
    return cDiv(cSub(p, [box.centerX, box.centerY]), s);
}

function assertAllPointsInBox(box, pts, label, maxCoord = 0.999) {
    assert.ok(pts.length > 0, `${label}: expected non-empty points`);
    for (let i = 0; i < pts.length; i++) {
        const q = mapIntoBox(box, pts[i]);
        assert.ok(
            Math.abs(q[0]) <= maxCoord && Math.abs(q[1]) <= maxCoord,
            `${label}: point #${i} (${pts[i][0].toFixed(4)}, ${pts[i][1].toFixed(4)}) fell outside box -> q=(${q[0].toFixed(4)}, ${q[1].toFixed(4)})`,
        );
    }
}

const gmf = GroupMakerFactory();
const clifford = AttractorsFactory().getObject('Clifford');

// ═════════════════════════════════════════════════════════════════════════════
//  1. Bounded FDs: Wallpaper (all 17), Spherical, KLM (Euc, Sph, Hyp)
// ═════════════════════════════════════════════════════════════════════════════
{
    // All 17 nontrivial Wallpaper types
    const wpMaker = gmf.getObject('Wallpaper');
    const wpTypes = [
        '*442', '442', '4*2', '*632', '632', '3*3', '*333', '333',
        '*2222', '2222', '2*22', '22*', '**', '*X', '22X', 'XX', 'O',
    ];
    assert.equal(wpTypes.length, 17);

    for (const type of wpTypes) {
        wpMaker.getParams().type.setValue(type);
        const grp = wpMaker.getGroup();
        const fdInfo = analyzeFundDomain(grp);
        assert.equal(fdInfo.kind, 'bounded', `Wallpaper ${type} must be bounded`);

        const res = computeAutoPatternBox({
            canonicalGroup: grp,
            visualSymmetry: true,
            attractor:      clifford,
            attTrans:       { centerX: 0, centerY: 0, scale: 0.3, angle: 0 },
        });
        assert.equal(res.mode, 'bounded-fd', `Wallpaper ${type}: expected bounded-fd`);
        assertAllPointsInBox(res.localBox, fdInfo.points, `Wallpaper ${type}`);
    }

    // Spherical polyhedral & bounded dihedral
    const sphMaker = gmf.getObject('Spherical');
    for (const type of ['*332', '332', '*432', '432', '*532', '532', '*22n', '2*n', '22n', 'n*']) {
        sphMaker.getParams().type.setValue(type);
        sphMaker.getParams().centered.setValue(true);
        const grp = sphMaker.getGroup();
        const fdInfo = analyzeFundDomain(grp);
        assert.equal(fdInfo.kind, 'bounded', `Spherical ${type} (centered) must be bounded`);
        const res = computeAutoPatternBox({ canonicalGroup: grp, visualSymmetry: true, attractor: clifford });
        assert.equal(res.mode, 'bounded-fd', `Spherical ${type}`);
        assertAllPointsInBox(res.localBox, fdInfo.points, `Spherical ${type}`);
    }

    // KLM: Euclidean (*333, *244, *236), Spherical (*233, *235), Hyperbolic (*237, *238, *2320)
    const klmMaker = gmf.getObject('KLM');
    const klmCases = [
        { K: 3, L: 3, M: 3, hasR: false, label: 'KLM Euclidean 333' },
        { K: 2, L: 4, M: 4, hasR: false, label: 'KLM Euclidean 244' },
        { K: 2, L: 3, M: 5, hasR: false, label: 'KLM Spherical 235' },
        { K: 2, L: 3, M: 7, hasR: false, label: 'KLM Hyperbolic 237 (hasR=false)' },
        { K: 2, L: 3, M: 7, hasR: true,  label: 'KLM Hyperbolic 237 (hasR=true)' },
        { K: 2, L: 3, M: 20, hasR: true, label: 'KLM Ideal 23inf (hasR=true)' },
    ];
    for (const c of klmCases) {
        klmMaker.getParams().K.setValue(c.K);
        klmMaker.getParams().L.setValue(c.L);
        klmMaker.getParams().M.setValue(c.M);
        klmMaker.getParams().hasR.setValue(c.hasR);
        const grp = klmMaker.getGroup();
        const fdInfo = analyzeFundDomain(grp);
        assert.equal(fdInfo.kind, 'bounded', `${c.label} must be bounded (clipped to Poincaré disk if hyperbolic)`);
        const res = computeAutoPatternBox({ canonicalGroup: grp, visualSymmetry: true, attractor: clifford });
        assert.equal(res.mode, 'bounded-fd', c.label);
        assertAllPointsInBox(res.localBox, fdInfo.points, c.label);
        if (c.K === 2 && c.L === 3 && c.M === 7) {
            // Hyperbolic (2,3,7) triangle is small (~radius 0.3): auto-fit must tighten scale well below 0.5
            assert.ok(res.localBox.scale < 0.45, `${c.label}: expected tight scale < 0.45, got ${res.localBox.scale}`);
        }
    }

    // The crown of copies (AttractorCrown.js) reaches a few texels beyond F, within the box's
    // pad: it does not grow the box (the old crown's shell did, by its thickness)
    klmMaker.getParams().K.setValue(2); klmMaker.getParams().L.setValue(3); klmMaker.getParams().M.setValue(7);
    const grp237 = klmMaker.getGroup();
    const noCrown = computeAutoPatternBox({
        canonicalGroup: grp237, visualSymmetry: true,
        orbitSymmetry: { enabled: true, crown: false },
    });
    const withCrown = computeAutoPatternBox({
        canonicalGroup: grp237, visualSymmetry: true,
        orbitSymmetry: { enabled: true, crown: true, useCrown: true, shellThickness: 0.08 },
    });
    assert.equal(withCrown.localBox.scale, noCrown.localBox.scale, 'the crown does not grow the box');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Oriented Square Resolution Efficiency
// ═════════════════════════════════════════════════════════════════════════════
{
    // A thin horizontal strip [-2, 2] x [-0.1, 0.1] fits ~1.36x tighter when rotated 45° onto the square diagonal
    const thinStrip = [[-2, -0.1], [2, -0.1], [2, 0.1], [-2, 0.1]];
    const axisBox = fitOrientedSquare(thinStrip, { allowRotate: false, relPad: 0, pointSize: 0 });
    const rotBox  = fitOrientedSquare(thinStrip, { allowRotate: true,  relPad: 0, pointSize: 0 });
    assert.ok(rotBox.scale < axisBox.scale * 0.80, `expected diagonal square to beat axis-aligned: rot=${rotBox.scale}, axis=${axisBox.scale}`);
    assertAllPointsInBox(rotBox, thinStrip, 'thinStrip oriented', 1.0 + 1e-6);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Unbounded FDs: All 7 Frieze Types & Centered Dihedral Spherical
// ═════════════════════════════════════════════════════════════════════════════
{
    const friezeMaker = gmf.getObject('Frieze');
    const friezeTypes = ['*22∞', '22∞', '2*∞', '∞*', '*∞∞', '∞x', '∞∞'];
    assert.equal(friezeTypes.length, 7);

    const attTrans = { centerX: 0.2, centerY: 0.3, scale: 0.4, angle: 0 };
    for (const type of friezeTypes) {
        friezeMaker.getParams().type.setValue(type);
        const grp = friezeMaker.getGroup();
        const fdInfo = analyzeFundDomain(grp);
        assert.equal(fdInfo.kind, 'unbounded', `Frieze ${type} must be classified as unbounded`);

        const res = computeAutoPatternBox({
            canonicalGroup: grp,
            visualSymmetry: true,
            orbitSymmetry:  { enabled: true, maxIter: 10 },
            attractor:      clifford,
            attTrans,
        });
        assert.equal(res.mode, 'unbounded-fd', `Frieze ${type}: expected unbounded-fd`);
        assert.ok(res.localBox.scale > 0.1 && res.localBox.scale < 15, `Frieze ${type}: finite reasonable scale (${res.localBox.scale})`);

        const sampled = probeAttractorPoints({
            attractor: clifford, attTrans, group: grp, foldMode: 'orbit', maxIter: 10,
        });
        assertAllPointsInBox(res.localBox, sampled, `Frieze ${type} folded attractor`);
    }

    // Centered spherical *nn, nn, nx (infinite wedge)
    const sphMaker = gmf.getObject('Spherical');
    for (const type of ['*nn', 'nn', 'nx']) {
        sphMaker.getParams().type.setValue(type);
        sphMaker.getParams().centered.setValue(true);
        const grp = sphMaker.getGroup();
        const fdInfo = analyzeFundDomain(grp);
        assert.equal(fdInfo.kind, 'unbounded', `Spherical ${type} (centered) must be unbounded`);
        const res = computeAutoPatternBox({
            canonicalGroup: grp,
            visualSymmetry: true,
            orbitSymmetry:  { enabled: true, maxIter: 10 },
            attractor:      clifford,
            attTrans,
        });
        assert.equal(res.mode, 'unbounded-fd', `Spherical ${type}`);
        assert.ok(Number.isFinite(res.localBox.scale) && res.localBox.scale > 0.1 && res.localBox.scale < 20);
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. No-Symmetry Mode (useSymmetry=false with hidden Wallpaper 2222, & trivial)
// ═════════════════════════════════════════════════════════════════════════════
{
    const wpMaker = gmf.getObject('Wallpaper');
    wpMaker.getParams().type.setValue('2222');
    wpMaker.getParams().a.setValue(0.4);
    wpMaker.getParams().b.setValue(0.5);
    const hiddenGrp = wpMaker.getGroup();

    const attTrans = { centerX: 0, centerY: 0, scale: 0.8, angle: 0 };
    // Simulate att_nosym: hidden Wallpaper 2222, visualSymmetry = false, orbitSymmetry = false
    const resNoSym = computeAutoPatternBox({
        canonicalGroup: hiddenGrp,
        visualSymmetry: false,
        orbitSymmetry:  { enabled: false },
        attractor:      clifford,
        attTrans,
    });
    assert.equal(resNoSym.mode, 'attractor-bounds');
    // Unfolded Clifford at scale 0.8 spans roughly [-1.6, 1.6] — much larger than 0.4 x 0.5 hidden FD!
    assert.ok(resNoSym.localBox.scale > 1.0, `nosym box must fit full attractor, not hidden 0.4x0.5 FD (got scale=${resNoSym.localBox.scale})`);
    const rawPts = probeAttractorPoints({ attractor: clifford, attTrans, foldMode: 'none' });
    assertAllPointsInBox(resNoSym.localBox, rawPts, 'No-symmetry unfolded Clifford');

    // Wallpaper 'trivial' with visualSymmetry=true also falls back to attractor-bounds
    wpMaker.getParams().type.setValue('trivial');
    const trivialGrp = wpMaker.getGroup();
    const resTrivial = computeAutoPatternBox({
        canonicalGroup: trivialGrp,
        visualSymmetry: true,
        attractor:      clifford,
        attTrans,
    });
    assert.equal(resTrivial.mode, 'attractor-bounds');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Group Transform Tg Rigidity & Zero-Restart Invariance
// ═════════════════════════════════════════════════════════════════════════════
{
    const wpMaker = gmf.getObject('Wallpaper');
    wpMaker.getParams().type.setValue('*632');
    const g0 = wpMaker.getGroup();
    const fd0 = analyzeFundDomain(g0);

    const pat = IteratedAttractorCreator.create();
    pat.init(null);
    pat.setAttTrans({ autoFitBox: true, centerX: 0.25, centerY: 0.15, scale: 0.3, angle: 12 });

    const tg1 = { translationX: 0, translationY: 0, rotation: 0, scale: 1 };
    const box1 = pat.computeAutoPatternBox({ canonicalGroup: g0, groupTransform: tg1, visLayers: [] });
    const g1 = transformGroup(g0, { translation: [0, 0], rotation: 0, scale: 1 });
    const tg1Trans = g1.clone();
    tg1Trans.applyTransform(poseInverseTransform(box1));
    pat.setGroup(tg1Trans, { ptc: box1, groupTransform: tg1, canonicalGroup: g0 });

    // Simulate that accumulation has started (clear the pending restart flag via restart counter check)
    let restarts = 0;
    pat.addEventListener('imageChanged', () => { restarts++; });

    // Now move, rotate, and scale the entire group via Tg2!
    const tg2 = { translationX: 1.35, translationY: -0.72, rotation: 37, scale: 1.8 };
    const box2 = pat.computeAutoPatternBox({ canonicalGroup: g0, groupTransform: tg2, visLayers: [] });
    const g2 = transformGroup(g0, {
        translation: [tg2.translationX, tg2.translationY],
        rotation:    tg2.rotation * TORADIANS,
        scale:       tg2.scale,
    });
    const tg2Trans = g2.clone();
    tg2Trans.applyTransform(poseInverseTransform(box2));

    // Verify transformed FD points still lie strictly inside world box2
    const worldFdPts = fd0.points.map(p => groupPointToWorld(p, tg2));
    assertAllPointsInBox(box2, worldFdPts, 'Tg2 transformed FD in world box2');

    // Verify local box B0 = Tg^-1 ∘ B is invariant
    const loc1 = worldBoxToLocalBox(box1, tg1);
    const loc2 = worldBoxToLocalBox(box2, tg2);
    assert.ok(Math.abs(loc1.centerX - loc2.centerX) < 1e-9);
    assert.ok(Math.abs(loc1.centerY - loc2.centerY) < 1e-9);
    assert.ok(Math.abs(loc1.scale   - loc2.scale)   < 1e-9);
    assert.ok(Math.abs(loc1.angle   - loc2.angle)   < 1e-7);

    // Verify setGroup() sees invariant group-local FD and does NOT trigger a restart!
    restarts = 0;
    pat.setGroup(tg2Trans, { ptc: box2, groupTransform: tg2, canonicalGroup: g0 });
    assert.equal(restarts, 0, 'moving/rotating/scaling the symmetry group Tg must NOT clear/restart histogram');
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. Lossless Legacy Preset Migration (absolute & relative, with non-identity Tg)
// ═════════════════════════════════════════════════════════════════════════════
{
    const testCases = [
        {
            name: 'relative legacy (absolute: false)',
            oldAtt: { absolute: false, centerX: -0.25, centerY: 0.4, scale: 0.3, angle: 25 },
            oldBox: { centerX: 0.6, centerY: -0.3, scale: 1.4, angle: -18 },
            gt:     { translationX: 0.5, translationY: -0.2, rotation: 40, scale: 1.25 },
        },
        {
            name: 'absolute legacy (absolute: true)',
            oldAtt: { absolute: true, centerX: 0.7, centerY: -0.5, scale: 0.45, angle: -33 },
            oldBox: { centerX: 0.1, centerY: 0.2, scale: 0.8, angle: 15 },
            gt:     { translationX: -0.4, translationY: 0.8, rotation: -65, scale: 0.75 },
        },
    ];

    for (const tc of testCases) {
        const doc = {
            params: {
                pattern: {
                    patternParams: {
                        attType:  'Clifford',
                        attTrans: { ...tc.oldAtt },
                    },
                    patternTransform: { ...tc.oldBox },
                },
                symmetry: {
                    transform: { ...tc.gt },
                },
            },
        };
        AttractorUpgradeData.upgrade(doc);
        const newAt = doc.params.pattern.patternParams.attTrans;
        assert.equal(newAt.autoFitBox, true, `${tc.name}: autoFitBox must be true`);

        // Verify world image of sample attractor points matches old pipeline identically
        const testPts = [[0, 0], [1, 0], [0, 1], [-1.3, 0.7]];
        for (const pAtt of testPts) {
            // Old world point:
            const Sa = cPolar(tc.oldAtt.scale, tc.oldAtt.angle * TORADIANS);
            let oldWorld = cAdd(cMul(Sa, pAtt), [tc.oldAtt.centerX, tc.oldAtt.centerY]);
            if (!tc.oldAtt.absolute) {
                const Sb = cPolar(tc.oldBox.scale, tc.oldBox.angle * TORADIANS);
                oldWorld = cAdd(cMul(Sb, oldWorld), [tc.oldBox.centerX, tc.oldBox.centerY]);
            }
            // New world point: Tg(A0(pAtt))
            const Sn = cPolar(newAt.scale, newAt.angle * TORADIANS);
            const newGroup = cAdd(cMul(Sn, pAtt), [newAt.centerX, newAt.centerY]);
            const newWorld = groupPointToWorld(newGroup, tc.gt);

            assert.ok(Math.abs(oldWorld[0] - newWorld[0]) < 1e-10, `${tc.name}: X mismatch`);
            assert.ok(Math.abs(oldWorld[1] - newWorld[1]) < 1e-10, `${tc.name}: Y mismatch`);
        }

        // Idempotency: upgrading a second time preserves exact coordinates
        const snap = { ...newAt };
        AttractorUpgradeData.upgrade(doc);
        const again = doc.params.pattern.patternParams.attTrans;
        assert.ok(Math.abs(again.centerX - snap.centerX) < 1e-12);
        assert.ok(Math.abs(again.centerY - snap.centerY) < 1e-12);
        assert.ok(Math.abs(again.scale   - snap.scale)   < 1e-12);
        assert.ok(Math.abs(again.angle   - snap.angle)   < 1e-10);
    }
}

console.log('auto_fit_box: ALL PASSED');
