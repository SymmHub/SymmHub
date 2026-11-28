import assert from 'node:assert/strict';
import { ColorTransition, evaluateCustomSplane } from '../../lib/symhublib/ColorTransition.js';
import { Group_WP } from '../../lib/grouplib/grouplib.js';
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

console.log('All ColorTransition splane params checks passed!');
