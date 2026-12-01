import assert from 'node:assert/strict';
import {
    ColorTransition,
    evaluateCustomSplane,
    evaluateAnalyticalSdf,
    evaluateDocSdf,
    sdRoundedBox2D,
    sdEllipse2D,
    sdRegularPolygon2D,
    TRANS_FIELD_IDENTITY,
    TRANS_FIELD_PLANE,
    TRANS_FIELD_BOX,
    TRANS_FIELD_ELLIPSE,
    TRANS_FIELD_POLYGON,
    TRANS_FIELD_DOMAIN,
    TRANS_FIELD_TEX_2D,
    TRANS_FIELD_SPRITE_SELF,
} from '../../lib/symhublib/ColorTransition.js';
import { Group_WP, Group_KLM } from '../../lib/grouplib/grouplib.js';
import { SPLANE_PLANE, SPLANE_SPHERE } from '../../lib/invlib/invlib.js';
import { getParamValues, setParamValues } from '../../lib/uilib/param.js';

const SPLANE_IDENTITY = 0;

function near(a, b, eps = 1e-6) {
    assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (diff=${Math.abs(a - b)})`);
}

// 1. evaluateCustomSplane — Line interpolation & normal normalization
{
    const cfg = { lineP0X: -2, lineP0Y: 1, lineP1X: 4, lineP1Y: 5, lineNx: 3, lineNy: 4 };
    const s0 = evaluateCustomSplane(0, 'line', cfg);
    const sm = evaluateCustomSplane(0.5, 'line', cfg);
    const s1 = evaluateCustomSplane(1, 'line', cfg);

    assert.equal(s0.type, SPLANE_PLANE);
    near(s0.data[0], 0.6);
    near(s0.data[1], 0.8);
    // Point P0=(-2,1) lies exactly on line at t=0: dot(n, P0) - d = 0
    near(s0.data[0] * (-2) + s0.data[1] * 1 - s0.data[3], 0);
    // Midpoint (1, 3) lies exactly on line at t=0.5
    near(sm.data[0] * 1 + sm.data[1] * 3 - sm.data[3], 0);
    // Final point P1=(4,5) lies exactly on line at t=1
    near(s1.data[0] * 4 + s1.data[1] * 5 - s1.data[3], 0);

    // Zero normal falls back cleanly to (1, 0)
    const sz = evaluateCustomSplane(0.5, 'line', { ...cfg, lineNx: 0, lineNy: 0 });
    near(sz.data[0], 1);
    near(sz.data[1], 0);
    near(sz.data[3], 1); // midpoint X = (-2 + 4)/2 = 1
}

// 2. evaluateCustomSplane — Circle center & radius interpolation + zero-radius guard
{
    const cfg = { circleC0X: -1, circleC0Y: 2, circleC1X: 3, circleC1Y: -2, circleR0: 0, circleR1: 2 };
    const s0 = evaluateCustomSplane(0, 'circle', cfg);
    const sm = evaluateCustomSplane(0.5, 'circle', cfg);
    const s1 = evaluateCustomSplane(1, 'circle', cfg);

    // r=0 emits SPLANE_IDENTITY (strictly outside everywhere, never inverting)
    assert.equal(s0.type, SPLANE_IDENTITY);
    assert.equal(sm.type, SPLANE_SPHERE);
    near(sm.data[0], 1);   // cx = (-1+3)/2
    near(sm.data[1], 0);   // cy = (2-2)/2
    near(sm.data[3], 1);   // r = 1
    assert.equal(s1.type, SPLANE_SPHERE);
    near(s1.data[0], 3);
    near(s1.data[1], -2);
    near(s1.data[3], 2);
}

// 3. ColorTransition params, auto-enabling custom on edit, and document restore guard
{
    const ct = ColorTransition({ allowShape: true });
    const params = ct.getParams();
    assert.ok(params.splaneParams, 'splaneParams subfolder must exist');

    // Line rows visible initially, circle rows hidden
    assert.equal(params.splaneParams.rowLineP0.isVisible(), true);
    assert.equal(params.splaneParams.rowCirC0.isVisible(), false);

    // Switching splane to 'circle' swaps row visibility
    params.splane.setValue('circle');
    assert.equal(params.splaneParams.rowLineP0.isVisible(), false);
    assert.equal(params.splaneParams.rowCirC0.isVisible(), true);
    assert.equal(params.splaneParams.rowCirR0.isVisible(), true);
    assert.equal(params.splaneParams.rowCirR1.isVisible(), true);
    // Changing splane kind does not force custom=true
    assert.equal(params.splaneParams.custom.getValue(), false);

    // Editing a circle splane param interactively auto-enables custom=true
    params.splaneParams.circleC0X.setValue(-0.4);
    params.splaneParams.circleC1X.setValue(0.6);
    params.splaneParams.circleR0.setValue(0.2);
    params.splaneParams.circleR1.setValue(0.8);
    assert.equal(params.splaneParams.custom.getValue(), true);

    params.mode.setValue('domain');
    params.progress.setValue(0.5);
    const group = new Group_WP({ type: '*632' }).getGroup();
    const uni = ct.getUniforms({ group, navigatorUni: { u_center: [0, 0], u_scale: 1.5, u_aspect: 1 } }, { permSize: 3 });
    assert.equal(uni.uMixEnabled, true);
    assert.equal(uni.uMixSpace, 2); // domain
    assert.equal(uni.uMixSplaneType, SPLANE_SPHERE);
    near(uni.uMixSplaneData[0], 0.1); // (-0.4 + 0.6) / 2
    near(uni.uMixSplaneData[3], 0.5); // (0.2 + 0.8) / 2

    // Saving and restoring with custom=false preserves custom=false (restoring guard!)
    params.splaneParams.custom.setValue(false);
    const saved = getParamValues(params);
    assert.equal(saved.splaneParams.custom, false);
    assert.equal(saved.splaneParams.circleR1, 0.8);

    const ct2 = ColorTransition({ allowShape: true });
    setParamValues(ct2.getParams(), saved);
    assert.equal(ct2.getParams().splaneParams.custom.getValue(), false, 'document restore must keep custom=false');
    assert.equal(ct2.getParams().splaneParams.circleR1.getValue(), 0.8);

    // fitToBounds fills line & circle endpoints from the domain bounds and enables custom
    ct2.getUniforms({ group, navigatorUni: { u_center: [0, 0], u_scale: 1.5, u_aspect: 1 } }, { permSize: 3 });
    ct2.fitToBounds();
    assert.equal(ct2.getParams().splaneParams.custom.getValue(), true);
    assert.ok(ct2.getParams().splaneParams.circleR1.getValue() > 0.1);
    assert.ok(ct2.getParams().splaneParams.lineP1X.getValue() > ct2.getParams().splaneParams.lineP0X.getValue());
}

// 4. Analytical 2D SDF math checks (box, ellipse, regular polygon)
{
    // Rounded box
    near(sdRoundedBox2D(0, 0, 1.0, 0.5, 0.0), -0.5);
    near(sdRoundedBox2D(0, 0, 1.0, 0.5, 0.25), -0.5);
    near(sdRoundedBox2D(1.0, 0.0, 1.0, 0.5, 0.0), 0.0);
    near(sdRoundedBox2D(2.0, 0.5, 1.0, 0.5, 0.0), 1.0);
    near(sdRoundedBox2D(2.0, 1.5, 1.0, 0.5, 0.0), Math.SQRT2);
    // Pill/circle limit (rx == ry == r)
    near(sdRoundedBox2D(0.6, 0.8, 1.0, 1.0, 1.0), 0.0);

    // Ellipse (horizontal, vertical, circle limit, exact origin sign)
    near(sdEllipse2D(0, 0, 1.0, 0.5), -0.5);
    near(sdEllipse2D(0, 0, 0.5, 1.0), -0.5);
    near(sdEllipse2D(0, 0, 0.8, 0.8), -0.8);
    near(sdEllipse2D(1.0, 0.0, 1.0, 0.5), 0.0, 1e-5);
    near(sdEllipse2D(0.0, 0.5, 1.0, 0.5), 0.0, 1e-5);
    near(sdEllipse2D(2.0, 0.0, 1.0, 0.5), 1.0, 1e-5);
    near(sdEllipse2D(0.0, 1.5, 1.0, 0.5), 1.0, 1e-5);
    assert.ok(sdEllipse2D(0.3, 0.1, 1.0, 0.5) < 0, 'interior ellipse point must be negative');
    assert.ok(sdEllipse2D(0.9, 0.4, 1.0, 0.5) > 0, 'exterior ellipse point must be positive');

    // Regular polygon (square n=4, hexagon n=6, triangle n=3)
    const sqR = Math.SQRT2; // apothem = 1.0
    near(sdRegularPolygon2D(0, 0, sqR, 4), -1.0);
    near(sdRegularPolygon2D(1, 0, sqR, 4), 0.0);
    near(sdRegularPolygon2D(1, 1, sqR, 4), 0.0);
    near(sdRegularPolygon2D(2, 1, sqR, 4), 1.0);
    near(sdRegularPolygon2D(2, 2, sqR, 4), Math.SQRT2);
    near(sdRegularPolygon2D(0, 0, 1.0, 6), -Math.cos(Math.PI / 6));
    near(sdRegularPolygon2D(0, 0, 1.0, 3), -0.5);
}

// 5. evaluateAnalyticalSdf — threshold sweep across [dMin, 0] ('interior') and [dMin, dMax] ('full')
{
    const b = { box: [-1.5, -1.5, 1.5, 1.5], radius: 2.12 };

    // Box interior range
    const b0 = evaluateAnalyticalSdf(0, 'box', { center: [0, 0], rx: 1.0, ry: 0.5, round: 0.2, range: 'interior', spaceBounds: b });
    const bm = evaluateAnalyticalSdf(0.5, 'box', { center: [0, 0], rx: 1.0, ry: 0.5, round: 0.2, range: 'interior', spaceBounds: b });
    const b1 = evaluateAnalyticalSdf(1, 'box', { center: [0, 0], rx: 1.0, ry: 0.5, round: 0.2, range: 'interior', spaceBounds: b });
    assert.equal(b0.type, TRANS_FIELD_IDENTITY, 't=0 emits identity (100% outside)');
    assert.equal(bm.type, TRANS_FIELD_BOX);
    near(bm.dMin, -0.5);
    near(bm.fieldB[2], 0.1);   // roundR = 0.2 * min(1.0, 0.5) = 0.1
    near(bm.fieldB[3], -0.25); // midpoint of [-0.5, 0]
    assert.equal(b1.type, TRANS_FIELD_BOX);
    near(b1.fieldB[3], 0.0);   // exact shape boundary at t=1 in interior mode

    // Polygon full range crosses 0 and finishes all-inside at t=1
    const pMid = evaluateAnalyticalSdf(0.5, 'polygon', { center: [0, 0], radius: 0.6, sides: 6, range: 'full', spaceBounds: b });
    const pEnd = evaluateAnalyticalSdf(1.0, 'polygon', { center: [0, 0], radius: 0.6, sides: 6, range: 'full', spaceBounds: b });
    assert.equal(pMid.type, TRANS_FIELD_POLYGON);
    near(pMid.dMin, -0.6 * Math.cos(Math.PI / 6));
    assert.ok(pMid.dMax > 0.8, 'full range dMax must reach viewport corners');
    assert.equal(pEnd.type, TRANS_FIELD_PLANE, 'full range at t=1 emits all-inside plane');
    assert.ok(pEnd.data[3] > 1e3);

    // Domain interior SDF in domain mode finishes all-inside at t=1 (zero tile seam)
    const wpGroup = new Group_WP({ type: '*632' }).getGroup();
    const dHalf = evaluateAnalyticalSdf(0.5, 'domain', { range: 'interior', domainBounds: { inradius: 0.2 }, isDomainMode: true, group: wpGroup });
    const dFull = evaluateAnalyticalSdf(1.0, 'domain', { range: 'interior', domainBounds: { inradius: 0.2 }, isDomainMode: true, group: wpGroup });
    assert.equal(dHalf.type, TRANS_FIELD_DOMAIN);
    near(dHalf.fieldB[3], -0.1);
    assert.equal(dFull.type, TRANS_FIELD_PLANE, 'domain-in-domain at t=1 finishes cleanly');
}

// 6. ColorTransition UI visibility & uniform routing for analytical SDFs (Euclidean & Hyperbolic)
{
    const ct = ColorTransition({ allowShape: true });
    const params = ct.getParams();
    const sp = params.splaneParams;

    // Box visibility
    params.splane.setValue('box');
    assert.equal(sp.rowLineP0.isVisible(), false);
    assert.equal(sp.rowCirC0.isVisible(), false);
    assert.equal(sp.rowSdfRange.isVisible(), true);
    assert.equal(sp.rowSdfCenter.isVisible(), true);
    assert.equal(sp.rowSdfSize.isVisible(), true);
    assert.equal(sp.rowSdfRound.isVisible(), true);
    assert.equal(sp.rowSdfRadius.isVisible(), false);
    assert.equal(sp.rowSdfSides.isVisible(), false);

    // Editing round / range keeps custom=false (auto-fit still active)
    sp.sdfRound.setValue(0.35);
    sp.sdfRange.setValue('full');
    assert.equal(sp.custom.getValue(), false);

    // Ellipse visibility
    params.splane.setValue('ellipse');
    assert.equal(sp.rowSdfSize.isVisible(), true);
    assert.equal(sp.rowSdfRound.isVisible(), false);
    assert.equal(sp.rowSdfSides.isVisible(), false);

    // Polygon visibility
    params.splane.setValue('polygon');
    assert.equal(sp.rowSdfSize.isVisible(), false);
    assert.equal(sp.rowSdfRadius.isVisible(), true);
    assert.equal(sp.rowSdfSides.isVisible(), true);
    sp.sdfSides.setValue(5);
    assert.equal(sp.custom.getValue(), false);
    // Editing radius auto-enables custom
    sp.sdfRadius.setValue(0.9);
    assert.equal(sp.custom.getValue(), true);

    // Domain SDF visibility
    params.splane.setValue('domain');
    assert.equal(sp.rowSdfRange.isVisible(), true);
    assert.equal(sp.rowSdfCenter.isVisible(), false);
    assert.equal(sp.rowSdfRadius.isVisible(), false);

    // Verify uniforms for polygon in curtain, domain in domain (hyperbolic *237), and ellipse in clip
    const wpGroup = new Group_WP({ type: '*632' }).getGroup();
    const hypGroup = new Group_KLM({ K: 2, L: 3, M: 7 }).getGroup();
    const nav = { u_center: [0, 0], u_scale: 1.5, u_aspect: 1 };

    params.mode.setValue('curtain');
    params.splane.setValue('polygon');
    sp.sdfRange.setValue('interior');
    params.angle.setValue(90);
    params.progress.setValue(0.5);
    const uPoly = ct.getUniforms({ group: wpGroup, navigatorUni: nav }, { permSize: 3 });
    assert.equal(uPoly.uMixEnabled, true);
    assert.equal(uPoly.uMixSplaneType, TRANS_FIELD_POLYGON);
    near(uPoly.uMixSplaneData[2], 0.9);
    near(uPoly.uMixSplaneData[3], 5);
    near(uPoly.uMixFieldB[0], 0, 1e-6);  // cos(90°)
    near(uPoly.uMixFieldB[1], 1, 1e-6);  // sin(90°)
    near(uPoly.uMixFieldB[3], -0.45 * Math.cos(Math.PI / 5));

    params.mode.setValue('domain');
    params.splane.setValue('domain');
    params.progress.setValue(0.5);
    const uHypDom = ct.getUniforms({ group: hypGroup, navigatorUni: nav }, { permSize: 8 });
    assert.equal(uHypDom.uMixSpace, 2);
    assert.equal(uHypDom.uMixSplaneType, TRANS_FIELD_DOMAIN);
    assert.ok(uHypDom.uMixFieldB[3] < 0, 'hyperbolic FD interior threshold at t=0.5 must be negative');

    params.mode.setValue('clip');
    params.splane.setValue('ellipse');
    params.progress.setValue(0.5);
    const uClip = ct.getUniforms({ group: wpGroup, navigatorUni: nav }, { permSize: 3 });
    assert.equal(uClip.uClipEnabled, true);
    assert.equal(uClip.uClipSplaneType, TRANS_FIELD_ELLIPSE);
    assert.ok(uClip.uClipFieldB[3] < 0);
}

// 7. evaluateDocSdf & ColorTransition 'self' / 'doc shape' wiring & rename tracking
{
    const mockEntry = { cx: 0.2, cy: -0.1, half: 0.5, minVal: -0.3, maxVal: 0.4, empty: false, texture: { _mockTex: true } };
    const spaceBounds = { box: [-1.5, -1.5, 1.5, 1.5], radius: 2.12 };

    // Empty / invalid SDF entry emits TRANS_FIELD_IDENTITY safely
    assert.equal(evaluateDocSdf(0.5, null, { spaceBounds }).type, TRANS_FIELD_IDENTITY);
    assert.equal(evaluateDocSdf(0.5, { ...mockEntry, empty: true }, { spaceBounds }).type, TRANS_FIELD_IDENTITY);

    // Interior sweep in world coords (fitToSpace = false)
    const d0 = evaluateDocSdf(0, mockEntry, { range: 'interior', spaceBounds, fitToSpace: false });
    const dm = evaluateDocSdf(0.5, mockEntry, { range: 'interior', spaceBounds, fitToSpace: false });
    const d1 = evaluateDocSdf(1, mockEntry, { range: 'interior', spaceBounds, fitToSpace: false });
    assert.equal(d0.type, TRANS_FIELD_IDENTITY);
    assert.equal(dm.type, TRANS_FIELD_TEX_2D);
    near(dm.data[0], 0.2);
    near(dm.data[1], -0.1);
    near(dm.data[2], 0.5);
    near(dm.data[3], 1.0); // distScale = 1
    near(dm.fieldB[3], -0.15);
    assert.equal(d1.type, TRANS_FIELD_TEX_2D);
    near(d1.fieldB[3], 0.0);

    // Full range scales up past 0 and finishes all-inside at t=1
    const dFullEnd = evaluateDocSdf(1, mockEntry, { range: 'full', spaceBounds, fitToSpace: true });
    assert.equal(dFullEnd.type, TRANS_FIELD_PLANE);
    assert.ok(dFullEnd.dMax > 0.5);

    // ColorTransition UI visibility, auto-pick, rename tracking, and uniforms for 'doc shape' and 'self'
    const ct = ColorTransition({ allowShape: true });
    const params = ct.getParams();
    const sp = params.splaneParams;
    let tree = [{ id: 'layer1', kind: 'layer', children: [{ id: 'star1', kind: 'star', children: [] }, { id: 'tri1', kind: 'polygon', children: [] }] }];
    ct.setComponents({ getTree: () => tree, getSelectedIds: () => ['tri1'] });

    // Switching to 'doc shape' auto-picks selected item 'tri1' and toggles rows
    params.splane.setValue('doc shape');
    assert.equal(sp.docShape.getValue(), 'tri1');
    assert.equal(sp.rowDocShape.isVisible(), true);
    assert.equal(sp.rowDocOpts.isVisible(), true);
    assert.equal(sp.rowSdfRange.isVisible(), true);
    assert.equal(sp.rowSdfRes.isVisible(), true);
    assert.equal(sp.rowSdfNorm.isVisible(), false);
    assert.equal(sp.rowSdfCenter.isVisible(), false);

    // Component rename follows docShape cleanly
    tree = [{ id: 'layer1', kind: 'layer', children: [{ id: 'star1', kind: 'star', children: [] }, { id: 'maskTri', kind: 'polygon', children: [] }] }];
    ct.onComponentRenamed('tri1', 'maskTri');
    assert.equal(sp.docShape.getValue(), 'maskTri');

    // Uniforms for 'doc shape' pull from patternData.getShapeSdf()
    const wpGroup = new Group_WP({ type: '*632' }).getGroup();
    const nav = { u_center: [0, 0], u_scale: 1.5, u_aspect: 1 };
    params.mode.setValue('curtain');
    params.progress.setValue(0.5);
    let requestedId = null;
    const uDoc = ct.getUniforms({
        group: wpGroup,
        navigatorUni: nav,
        patternData: { getShapeSdf: (id) => { requestedId = id; return mockEntry; } },
    }, { permSize: 3 });
    assert.equal(requestedId, 'maskTri');
    assert.equal(uDoc.uMixSplaneType, TRANS_FIELD_TEX_2D);
    assert.equal(uDoc.uTransSdfTex, mockEntry.texture);
    near(uDoc.uMixFieldB[3], -0.15);

    // Switching to 'self' shows normalize + sdf size rows and emits TRANS_FIELD_SPRITE_SELF
    params.splane.setValue('self');
    assert.equal(ct.usesSpriteSelfSdf(), true);
    assert.equal(sp.rowSdfNorm.isVisible(), true);
    assert.equal(sp.rowSdfRes.isVisible(), true);
    assert.equal(sp.rowDocShape.isVisible(), false);
    assert.equal(sp.rowSdfRange.isVisible(), false);

    params.mode.setValue('shape');
    params.progress.setValue(0.4);
    const uSelfNorm = ct.getUniforms({ group: wpGroup, navigatorUni: nav }, { permSize: 3, hasSpriteSdf: true, spriteSdfGlobalMin: -0.2 });
    assert.equal(uSelfNorm.uMixSplaneType, TRANS_FIELD_SPRITE_SELF);
    near(uSelfNorm.uMixFieldB[0], 1.0); // normalize = true
    near(uSelfNorm.uMixFieldB[1], 0.4); // progress t

    params.progress.setValue(0);
    const uSelf0 = ct.getUniforms({ group: wpGroup, navigatorUni: nav }, { permSize: 3, hasSpriteSdf: true });
    assert.equal(uSelf0.uMixSplaneType, TRANS_FIELD_IDENTITY);

    params.progress.setValue(1);
    const uSelf1 = ct.getUniforms({ group: wpGroup, navigatorUni: nav }, { permSize: 3, hasSpriteSdf: true });
    assert.equal(uSelf1.uMixSplaneType, TRANS_FIELD_PLANE);

    // 8. mode='shape' alignment at progress=1: doc shape compensates for padFrac & analytical shapes fit full sprite content
    const paddedEntry = {
        cx: 0.27, cy: 0.43,
        box: [0.27 - 0.05, 0.43 - 0.05, 0.27 + 0.05, 0.43 + 0.05], // rawHalf = 0.05
        half: 0.05 * 1.16, // padFrac = 0.08
        minVal: -0.05, maxVal: 0.03, empty: false, texture: { _mockTex: true },
    };
    const shapeSpace = { box: [-1, -1, 1, 1], incenter: [0, 0], radius: 1.42 };
    const marginFrac = 32 / 1024;
    const dShape1 = evaluateDocSdf(1.0, paddedEntry, { range: 'interior', spaceBounds: shapeSpace, mode: 'shape', shapeMarginFrac: marginFrac });
    assert.equal(dShape1.type, TRANS_FIELD_TEX_2D);
    // Unpadded shape half (0.05) must map exactly to sprite content half (1 - marginFrac)
    const expectedDistScale = (1 - marginFrac) / 0.05;
    near(dShape1.data[3], expectedDistScale, 1e-6);
    near(dShape1.data[2], paddedEntry.half * expectedDistScale, 1e-6);
    near(dShape1.fieldB[3], 0.0);

    // Analytical ellipse / box / polygon in mode='shape' fit symmetrically to (1 - marginFrac)
    const ctShape = ColorTransition({ allowShape: true });
    const ps = ctShape.getParams();
    ps.mode.setValue('shape');
    ps.splane.setValue('ellipse');
    ps.progress.setValue(1.0);
    const uEll = ctShape.getUniforms({ group: wpGroup, navigatorUni: nav }, { shapeHalf: 1.0, shapeMarginFrac: marginFrac, permSize: 3 });
    assert.equal(uEll.uMixSplaneType, TRANS_FIELD_ELLIPSE);
    near(uEll.uMixSplaneData[2], 1 - marginFrac, 1e-6);
    near(uEll.uMixSplaneData[3], 1 - marginFrac, 1e-6);
    near(uEll.uMixFieldB[3], 0.0);
}

console.log('All ColorTransition splane, analytical SDF & shape SDF checks passed!');
