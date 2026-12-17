/*
  tests/symsim/orbifold_frame_and_multibuffer.mjs — Phase 2 verification:
    1. OrbifoldFrame tangent-frame folding (Q^T Q = I, exact match to finite-difference
       Jacobian Dg(p) = scale * Q) across all 17 wallpaper groups, spherical groups,
       and hyperbolic KLM groups.
    2. Exact 2222 half-turn sign flip (matching v2/frag/sym_2222_VelocityShader.glsl)
       and mirror wall free-slip normal reflection.
    3. Hyperbolic & spherical isometry scale identity: mu(p0) / mu(p) == |Dg(p)|,
       proving physical velocity v = u / mu transforms by pure orthogonal Q^T.
    4. Conformal metric (resolveMetricParams, evalConformalMetric, gradMu FD check)
       and exact length-preserving geodesic parallel-transport rotation.
    5. GLSL inversiveFrame.glsl.mjs registry & structural checks.
    6. Multi-buffer PipelineManager (RGBA32F + RGBA16F fallback, simContext hooks,
       named components, auxiliary undo snapshots, applySymmetry(which), createUITool)
       + VisualizationColormap / VisualizationBumpmap bufferSource selection.
*/

import assert from 'node:assert/strict';

// Minimal DOM shim for importing symhublib in Node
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
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    location: { search: '', hash: '', pathname: '/' },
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
    Group_WP,
    Group_KLM,
    Group_Spherical,
} = await import('../../lib/grouplib/grouplib.js');

const { iPoint } = await import('../../lib/invlib/invlib.js');
const { ShaderFragments } = await import('../../lib/shaders/shaders.js');
const { ObjectFactory } = await import('../../lib/uilib/uilib.js');

const {
    PipelineManager,
    makeMultiComponentPatternData,
    VisualizationColormap,
    VisualizationBumpmap,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_HYPERBOLIC,
    METRIC_KIND_SPHERICAL,
    detFrame2D,
    pushforwardVector,
    pullbackVector,
    transformWithFrame,
    foldPointWithFrame,
    resolveMetricParams,
    evalConformalMetric,
    geodesicRotateVelocity,
} = await import('../../lib/symhublib/symhublib.js');

// Helper: assert Q is orthogonal (Q^T Q == I) and matches finite-difference Jacobian of transform
function verifyFrameAgainstFD(transform, p, framed, tol = 1e-6, label = '') {
    const Q = framed.Q;
    // Q^T Q == I
    const c00 = Q[0] * Q[0] + Q[1] * Q[1];
    const c11 = Q[2] * Q[2] + Q[3] * Q[3];
    const c01 = Q[0] * Q[2] + Q[1] * Q[3];
    assert.ok(Math.abs(c00 - 1) < 1e-11, `${label}: |Q[:,0]|^2 = ${c00}`);
    assert.ok(Math.abs(c11 - 1) < 1e-11, `${label}: |Q[:,1]|^2 = ${c11}`);
    assert.ok(Math.abs(c01) < 1e-11,     `${label}: Q[:,0].Q[:,1] = ${c01}`);

    const det = detFrame2D(Q);
    const expectedDet = (framed.refcount % 2 === 0) ? 1 : -1;
    assert.ok(Math.abs(det - expectedDet) < 1e-11, `${label}: det=${det}, expected=${expectedDet}`);

    // Pushforward / pullback round-trip
    const v = [0.73, -0.41];
    const rt = pullbackVector(Q, pushforwardVector(Q, v));
    assert.ok(Math.hypot(rt[0] - v[0], rt[1] - v[1]) < 1e-12, `${label}: Q^T Q v != v`);

    // Finite-difference Jacobian of the exact same ITransform
    const eps = 1e-6;
    const pxp = transform.transform(iPoint([p[0] + eps, p[1], 0, 0])).v;
    const pxm = transform.transform(iPoint([p[0] - eps, p[1], 0, 0])).v;
    const pyp = transform.transform(iPoint([p[0], p[1] + eps, 0, 0])).v;
    const pym = transform.transform(iPoint([p[0], p[1] - eps, 0, 0])).v;

    const j00 = (pxp[0] - pxm[0]) / (2 * eps);
    const j10 = (pxp[1] - pxm[1]) / (2 * eps);
    const j01 = (pyp[0] - pym[0]) / (2 * eps);
    const j11 = (pyp[1] - pym[1]) / (2 * eps);

    const s = framed.scale;
    const err = Math.max(
        Math.abs(s * Q[0] - j00),
        Math.abs(s * Q[1] - j10),
        Math.abs(s * Q[2] - j01),
        Math.abs(s * Q[3] - j11),
    );
    assert.ok(err < tol, `${label}: Jacobian mismatch err=${err} (s*Q=[${(s*Q[0]).toFixed(5)},${(s*Q[1]).toFixed(5)},${(s*Q[2]).toFixed(5)},${(s*Q[3]).toFixed(5)}] vs FD=[${j00.toFixed(5)},${j10.toFixed(5)},${j01.toFixed(5)},${j11.toFixed(5)}])`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. All 17 Wallpaper Groups — Exact Frame & Jacobian Verification
// ═════════════════════════════════════════════════════════════════════════════
{
    const WP_TYPES = [
        'o', '2222', '*2222', '22*', '22x', '**', '*x', 'xx', '2*22',
        '*442', '442', '4*2', '*333', '333', '3*3', '*632', '632',
    ];
    const testPoints = [
        [0.13, 0.27], [-0.41, 0.33], [0.62, -0.58], [-0.77, -0.64],
        [0.85, 0.44], [-0.22, 0.91], [0.05, -0.83], [0.47, 0.19],
    ];

    let totalChecked = 0;
    for (const type of WP_TYPES) {
        const gm = new Group_WP({ type, a: 0.5, b: 0.5, s: 0.5 });
        const group = gm.getGroup();
        const metric = resolveMetricParams(group, 'auto');
        assert.equal(metric.kind, METRIC_KIND_EUCLIDEAN, `WP ${type} should auto-detect euclidean`);

        for (const p of testPoints) {
            const framed = foldPointWithFrame(group, p, 80);
            assert.equal(framed.inDomain, true, `WP ${type} at (${p}) should fold into FD`);
            assert.ok(Math.abs(framed.scale - 1) < 1e-11, `WP ${type} Euclidean scale must be 1`);
            verifyFrameAgainstFD(framed.transform, p, framed, 1e-6, `WP:${type}@(${p})`);
            totalChecked++;
        }
    }

    // Specific check: 2222 half-turn generator flips velocity sign (-I)
    {
        const group = new Group_WP({ type: '2222', a: 0.5, b: 0.5 }).getGroup();
        const revTrs = group.getReverseITransforms();
        let foundHalfTurn = false;
        for (const tr of revTrs) {
            const f = transformWithFrame(tr, [0.17, 0.23]);
            if (Math.abs(f.Q[0] + 1) < 1e-10 && Math.abs(f.Q[3] + 1) < 1e-10
                && Math.abs(f.Q[1]) < 1e-10 && Math.abs(f.Q[2]) < 1e-10) {
                foundHalfTurn = true;
                const pulled = pullbackVector(f.Q, [1.5, -2.25]);
                assert.ok(Math.hypot(pulled[0] + 1.5, pulled[1] - 2.25) < 1e-12);
            }
        }
        assert.ok(foundHalfTurn, '2222 must have a half-turn generator with Q = -I');
    }

    // Specific check: mirror generator in *632 reflects normal component and preserves tangent
    {
        const group = new Group_WP({ type: '*632', a: 0.5 }).getGroup();
        const fd = group.getFundDomain();
        const revTrs = group.getReverseITransforms();
        let checkedMirrors = 0;
        for (let i = 0; i < fd.length; i++) {
            const sp = fd[i];
            const f = transformWithFrame(revTrs[i], [0.11, 0.07]);
            if (Math.abs(f.det + 1) < 1e-10) {
                const n = [sp.v[0], sp.v[1]];
                const nLen = Math.hypot(n[0], n[1]);
                const nHat = [n[0] / nLen, n[1] / nLen];
                const tHat = [-nHat[1], nHat[0]];
                const pn = pullbackVector(f.Q, nHat);
                const pt = pullbackVector(f.Q, tHat);
                assert.ok(Math.hypot(pn[0] + nHat[0], pn[1] + nHat[1]) < 1e-11, '*632 mirror must negate normal');
                assert.ok(Math.hypot(pt[0] - tHat[0], pt[1] - tHat[1]) < 1e-11, '*632 mirror must preserve tangent');
                checkedMirrors++;
            }
        }
        assert.ok(checkedMirrors >= 3, '*632 should have 3 reflection mirror sides');
    }

    console.log(`  verified ${totalChecked} points across all ${WP_TYPES.length} wallpaper groups`);
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Hyperbolic KLM & Spherical Groups — Curved Inversions + Isometry Identity
// ═════════════════════════════════════════════════════════════════════════════
{
    // Hyperbolic KLM groups
    const klmCases = [
        { K: 2, L: 3, M: 7, s: false },
        { K: 2, L: 3, M: 7, s: true },
        { K: 3, L: 4, M: 4, s: true },
    ];
    const diskPoints = [[0.25, 0.15], [-0.4, 0.35], [0.55, -0.45], [-0.62, -0.31], [0.12, -0.71]];

    for (const cfg of klmCases) {
        const group = new Group_KLM(cfg).getGroup();
        const metric = resolveMetricParams(group, 'auto');
        assert.equal(metric.kind, METRIC_KIND_HYPERBOLIC, `KLM(${cfg.K},${cfg.L},${cfg.M}) must auto-detect hyperbolic`);

        for (const p of diskPoints) {
            const framed = foldPointWithFrame(group, p, 120);
            assert.equal(framed.inDomain, true, `KLM(${cfg.K},${cfg.L},${cfg.M}) at (${p}) should fold into FD`);
            verifyFrameAgainstFD(framed.transform, p, framed, 1e-5, `KLM(${cfg.K},${cfg.L},${cfg.M})@(${p})`);

            // Exact hyperbolic isometry scale identity: mu(p0) / mu(p) == |Dg(p)| == scale
            const mP  = evalConformalMetric(metric, p);
            const mP0 = evalConformalMetric(metric, framed.pnt);
            const ratio = mP0.mu / mP.mu;
            assert.ok(Math.abs(ratio - framed.scale) / framed.scale < 1e-7,
                `H2 isometry identity failed: mu(p0)/mu(p)=${ratio} vs scale=${framed.scale}`);
        }
    }

    // Spherical groups
    const sphCases = [
        { type: '*532' },
        { type: '432' },
        { type: '*332' },
    ];
    const sphPoints = [[0.21, 0.34], [-0.65, 0.42], [1.15, -0.72], [-0.33, -1.25]];

    for (const cfg of sphCases) {
        const group = new Group_Spherical(cfg).getGroup();
        const metric = resolveMetricParams(group, 'auto');
        assert.equal(metric.kind, METRIC_KIND_SPHERICAL, `Spherical ${cfg.type} must auto-detect spherical`);

        for (const p of sphPoints) {
            const framed = foldPointWithFrame(group, p, 120);
            assert.equal(framed.inDomain, true, `Spherical ${cfg.type} at (${p}) should fold into FD`);
            verifyFrameAgainstFD(framed.transform, p, framed, 1e-5, `SPH:${cfg.type}@(${p})`);

            // Exact spherical isometry scale identity: mu(p0) / mu(p) == |Dg(p)| == scale
            const mP  = evalConformalMetric(metric, p);
            const mP0 = evalConformalMetric(metric, framed.pnt);
            const ratio = mP0.mu / mP.mu;
            assert.ok(Math.abs(ratio - framed.scale) / framed.scale < 1e-7,
                `S2 isometry identity failed: mu(p0)/mu(p)=${ratio} vs scale=${framed.scale}`);
        }
    }

    console.log('  verified hyperbolic KLM and spherical tangent-frame & isometry identities');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Conformal Metric Gradients & Geodesic Parallel-Transport Rotation
// ═════════════════════════════════════════════════════════════════════════════
{
    const eps = 1e-6;
    for (const [label, mp] of [
        ['euclidean',  { kind: METRIC_KIND_EUCLIDEAN,  center: [0, 0], radius: 1, minMu: 0.05 }],
        ['hyperbolic', { kind: METRIC_KIND_HYPERBOLIC, center: [0.1, -0.05], radius: 1.2, minMu: 0.05 }],
        ['spherical',  { kind: METRIC_KIND_SPHERICAL,  center: [-0.08, 0.12], radius: 0.9, minMu: 0.05 }],
    ]) {
        const p = [0.23, 0.31];
        const m = evalConformalMetric(mp, p);
        const mxp = evalConformalMetric(mp, [p[0] + eps, p[1]]).mu;
        const mxm = evalConformalMetric(mp, [p[0] - eps, p[1]]).mu;
        const myp = evalConformalMetric(mp, [p[0], p[1] + eps]).mu;
        const mym = evalConformalMetric(mp, [p[0], p[1] - eps]).mu;
        assert.ok(Math.abs(m.gradMu[0] - (mxp - mxm) / (2 * eps)) < 1e-7, `${label} dmu/dx mismatch`);
        assert.ok(Math.abs(m.gradMu[1] - (myp - mym) / (2 * eps)) < 1e-7, `${label} dmu/dy mismatch`);
    }

    // Geodesic bending direction & exact speed conservation
    const v0 = [1.0, 0.0];
    // H2 at (0, 0.5): geodesic moving right curves UPWARD (vy > 0) toward Poincaré disk rim
    const mH = evalConformalMetric({ kind: METRIC_KIND_HYPERBOLIC, center: [0, 0], radius: 1, minMu: 0.05 }, [0, 0.5]);
    const vH = geodesicRotateVelocity(v0, mH.gradMu, 0.05);
    assert.ok(vH[1] > 0.01, `H2 geodesic must curve upward toward rim, got vy=${vH[1]}`);
    assert.ok(Math.abs(Math.hypot(vH[0], vH[1]) - 1.0) < 1e-14, 'H2 geodesic rotation must conserve |v|');

    // S2 at (0, 0.5): great circle moving right curves DOWNWARD (vy < 0) toward origin
    const mS = evalConformalMetric({ kind: METRIC_KIND_SPHERICAL, center: [0, 0], radius: 1, minMu: 0.05 }, [0, 0.5]);
    const vS = geodesicRotateVelocity(v0, mS.gradMu, 0.05);
    assert.ok(vS[1] < -0.01, `S2 geodesic must curve downward toward origin, got vy=${vS[1]}`);
    assert.ok(Math.abs(Math.hypot(vS[0], vS[1]) - 1.0) < 1e-14, 'S2 geodesic rotation must conserve |v|');

    // E2: zero rotation
    const vE = geodesicRotateVelocity([0.6, -0.8], [0, 0], 0.1);
    assert.deepEqual(vE, [0.6, -0.8]);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. GLSL inversiveFrame Fragment Registry Check
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.equal(typeof ShaderFragments.inversiveFrame, 'string');
    assert.ok(ShaderFragments.inversiveFrame.includes('void iReflectFrame('));
    assert.ok(ShaderFragments.inversiveFrame.includes('void iToFundamentalDomainFrame('));
    assert.ok(ShaderFragments.inversiveFrame.includes('FAST_MODE_EUCLIDEAN_2D'));
    assert.ok(ShaderFragments.inversiveFrame.includes('alreadyInside'));
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Multi-Buffer PipelineManager + Visualization Buffer Selection
// ═════════════════════════════════════════════════════════════════════════════
{
    // Mock WebGL2 context verifying RGBA32F -> RGBA16F fallback and multi-buffer hooks
    function makeMockGL(supportLinearFloat = true) {
        const createdTex = [];
        return {
            gl: {
                RGBA32F: 0x8814, RGBA16F: 0x881A, RG32F: 0x8230, RGBA8: 0x8058,
                RGBA: 0x1908, RG: 0x8227,
                FLOAT: 0x1406, HALF_FLOAT: 0x140B, UNSIGNED_BYTE: 0x1401,
                LINEAR: 0x2601, NEAREST: 0x2600, LINEAR_MIPMAP_LINEAR: 0x2703, CLAMP_TO_EDGE: 0x812F,
                TEXTURE_2D: 0x0DE1, TEXTURE0: 0x84C0, FRAMEBUFFER: 0x8D40, COLOR_ATTACHMENT0: 0x8CE0,
                TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
                TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
                UNPACK_FLIP_Y_WEBGL: 0x9240,
                getExtension: (name) => (name === 'OES_texture_float_linear' ? (supportLinearFloat ? {} : null) : {}),
                createTexture: () => ({ id: createdTex.length }),
                createFramebuffer: () => ({}),
                bindTexture() {},
                bindFramebuffer() {},
                activeTexture() {},
                texParameteri() {},
                texImage2D(_t, _l, intFmt, w, h, _b, fmt, type) {
                    createdTex.push({ intFmt, w, h, fmt, type });
                },
                framebufferTexture2D() {},
                viewport() {},
                clear() {},
                pixelStorei() {},
                deleteTexture() {},
                deleteFramebuffer() {},
                readPixels(_x, _y, w, h, fmt, _t, out) {
                    const stride = (fmt === 0x1908) ? 4 : 2;
                    for (let i = 0; i < w * h * stride; i++) out[i] = 0.25;
                },
            },
            ext: { supportLinearFiltering: supportLinearFloat },
            createdTex,
        };
    }

    let auxValue = 1;
    const symCalls = [];
    const velBuf = { width: 16, height: 16, read: { fbo: {}, texture: 'velTex' }, write: {} };
    const vortBuf = { width: 16, height: 16, read: { fbo: {}, texture: 'vortTex' }, write: {} };
    let toolCreatedWith = null;

    const pm = PipelineManager({
        gridSize: 16,
        bufferFormat: 'RGBA32F',
        createContext: (api) => ({
            init(glCtx, mainBuf) { this.inited = !!(glCtx && mainBuf); },
            getPatternData: (mainBuf) => makeMultiComponentPatternData({
                components: [
                    { name: 'dye',       buffer: mainBuf },
                    { name: 'velocity',  buffer: velBuf },
                    { name: 'vorticity', buffer: vortBuf },
                ],
            }),
            getComponentTree: () => [
                { id: 'dye',       kind: 'buffer', children: [] },
                { id: 'velocity',  kind: 'buffer', children: [] },
                { id: 'vorticity', kind: 'buffer', children: [] },
            ],
            captureAuxSnapshot: () => ({ auxValue }),
            restoreAuxSnapshot: (s) => { auxValue = s.auxValue; },
            getStatusSuffix:    () => 'vel 16\u00B2',
            getApi:             () => api,
        }),
        createUITool: (args) => { toolCreatedWith = args; return { name: 'splat' }; },
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimContext) => ObjectFactory({
            defaultName: 'MockSim',
            infoArray: [
                {
                    name: 'MockSim',
                    label: 'Mock Sim',
                    creator: () => ({
                        init(_ctx, simCtx) { this.gotSimCtx = !!simCtx; },
                        initialize(_buf, simCtx) { this.initSimCtx = !!simCtx; auxValue = 42; },
                        process(_buf, _t, simCtx) { this.procSimCtx = !!simCtx; auxValue += 1; },
                        getQuickActions: () => [{ id: 'splat', label: 'Splats', action: () => {} }],
                        getClassName: () => 'MockSim',
                        getId: () => 'MockSim',
                        setId() {},
                        getParams: () => ({}),
                    }),
                },
                {
                    name: 'MockSymmetrization',
                    label: 'Mock Sym',
                    creator: () => ({
                        process(_buf, _t, _simCtx, which) { symCalls.push(which ?? 'all'); },
                        getClassName: () => 'MockSymmetrization',
                        getId: () => 'MockSymmetrization',
                        setId() {},
                        getParams: () => ({}),
                    }),
                },
            ],
        }),
        defaultWorkers: (f) => [f.getObject('MockSim'), f.getObject('MockSymmetrization')],
    });

    // Test RGBA16F fallback when OES_texture_float_linear is absent
    const mockNoLinear = makeMockGL(false);
    pm.init(mockNoLinear);
    assert.equal(mockNoLinear.createdTex[0].intFmt, mockNoLinear.gl.RGBA16F, 'RGBA32F should fall back to RGBA16F without float linear filtering');
    assert.equal(pm.getBufferFormat(), 'RGBA32F');
    assert.equal(pm.getSimContext().inited, true);

    // Component tree & multi-component PatternData
    const tree = pm.getComponentTree();
    assert.deepEqual(tree.map(n => n.id), ['dye', 'velocity', 'vorticity']);
    const pd = pm.getPatternData();
    assert.equal(pd.getComponentBuffer('velocity'), velBuf);
    assert.equal(pd.getComponentBuffer('vorticity'), vortBuf);
    assert.equal(pm.getWorkers()[0].initSimCtx, true);

    // Quick actions & status suffix
    assert.equal(pm.getQuickActions().length, 1);
    assert.ok(pm.getStatusText().includes('16\u00B2 \u00B7 vel 16\u00B2'));

    // Selective applySymmetry(which)
    pm.applySymmetry('pressure');
    assert.deepEqual(symCalls, ['pressure']);

    // Multi-buffer undo snapshots capture & restore aux state
    auxValue = 10;
    pm.beginBufferEdit('fluid splat');
    auxValue = 99;
    pm.markBufferDirty();
    pm.endBufferEdit();
    assert.equal(auxValue, 99);
    pm.undo();
    assert.equal(auxValue, 10, 'undo must restore aux snapshot');
    pm.redo();
    assert.equal(auxValue, 99, 'redo must restore aux snapshot');

    // createUITool forwarding
    const tool = pm.createUITool({ hostTag: 'ok' });
    assert.equal(tool.name, 'splat');
    assert.equal(toolCreatedWith.pipeline, pm);
    assert.equal(toolCreatedWith.simContext, pm.getSimContext());

    // VisualizationColormap & VisualizationBumpmap bufferSource panel behavior
    const singleCm = VisualizationColormap();
    assert.equal('bufferSource' in singleCm.getPanelParams(), false, 'single-buffer Colormap hides bufferSource');
    const singleBm = VisualizationBumpmap();
    assert.equal('bufferSource' in singleBm.getPanelParams(), false, 'single-buffer Bumpmap hides bufferSource');

    const compSource = { getTree: () => tree };
    const multiCm = VisualizationColormap({ config: { bufferSource: 'vorticity' } });
    multiCm.init({ glCtx: makeMockGL(true), onChange: () => {}, components: compSource });
    assert.equal('bufferSource' in multiCm.getPanelParams(), true, 'multi-buffer Colormap exposes bufferSource');
    assert.equal(multiCm.getParams().bufferSource.getValue(), 'vorticity');

    const multiBm = VisualizationBumpmap({ config: { bufferSource: 'velocity' } });
    multiBm.init({ glCtx: makeMockGL(true), onChange: () => {}, components: compSource });
    assert.equal('bufferSource' in multiBm.getPanelParams(), true, 'multi-buffer Bumpmap exposes bufferSource');
    assert.equal(multiBm.getParams().bufferSource.getValue(), 'velocity');
}

console.log('tests/symsim/orbifold_frame_and_multibuffer.mjs: ALL PASSED');
