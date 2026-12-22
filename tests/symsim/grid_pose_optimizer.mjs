/**
 * tests/symsim/grid_pose_optimizer.mjs — Verification for Phase 1 + Phase 2:
 *   1. Exact Möbius invariance of OrbifoldFrame conformal metrics (hyperbolic disk,
 *      half-plane UHP, spherical S^2) under PatternPose scale & bend, plus
 *      metricScale scaling gain without moving the horizon circle, and exact
 *      Cayley equivalence between disk and UHP metrics.
 *   2. Gray-Scott GrayScottWorker bent-group metric wiring (setGroup, orbifold
 *      uniforms, legacy flat preservation) and shader compilation check.
 *   3. Navier-Stokes Kleinian (Kulkarni-Pinkall) metric support in ns_common +
 *      FluidContext texture cache + NavierStokesWorker uniform binding.
 *   4. GridPoseOptimizer: exact finite-difference derivative check for
 *      analyzeGridPose, plus optimizeGridPose across Wallpaper, Poincaré disk,
 *      off-center disk, Poincaré UHP, bent Kleinian (KLMN & 5splanes), and S^2.
 *
 * Run with:
 *   node tests/symsim/grid_pose_optimizer.mjs
 */

import assert from 'node:assert/strict';

// Minimal DOM shim for importing symhublib / apps in Node
const fakeEl = () => ({
    style: { setProperty() {}, getPropertyValue: () => '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    appendChild() {},
    insertBefore() {},
    replaceChildren() {},
    remove() {},
    addEventListener() {},
    removeEventListener() {},
    setAttribute() {},
    getAttribute: () => null,
    querySelector: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }),
    getContext: () => ({
        save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
        beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
        fillText() {}, measureText: () => ({ width: 10 }), scale() {}, translate() {},
        setLineDash() {}, rect() {}, clip() {},
    }),
    firstChild: null,
    children: [],
});
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { search: '', hash: '', pathname: '/' },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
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
    Group_KLx,
    Group_KLMN,
    Group_5splanes,
    Group_Spherical,
} = await import('../../lib/grouplib/grouplib.js');

const {
    METRIC_MODES,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_HYPERBOLIC,
    METRIC_KIND_HALFPLANE,
    METRIC_KIND_SPHERICAL,
    METRIC_KIND_KLEINIAN,
    resolveMetricParams,
    evalConformalMetric,
    poseMatrix,
    poseInverseTransform,
    poseToPattern,
    sampleFundamentalDomain,
    analyzeGridPose,
    optimizeGridPose,
    recommendGridResolution,
    scaleWorkersForGridResize,
    poseResampleMatrix,
    posesMatch,
    formatGridStats,
    PipelineManager,
} = await import('../../lib/symhublib/symhublib.js');

const { ShaderFragments } = await import('../../lib/shaders/shaders.js');

const {
    mobiusApply,
    mobiusInverse,
} = await import('../../lib/invlib/invlib.js');

const {
    GrayScottWorker,
    GrayScottUpgradeData,
    GS_programs,
    gsFragments,
    initFragments: initGsFragments,
} = await import('../../apps/symsim/gray_scott/js/modules.js');

const {
    createFluidContext,
    NavierStokesWorker,
    NS_programs,
    nsFragments,
    initFragments: initNsFragments,
} = await import('../../apps/symsim/navier_stokes/js/modules.js');

const origLog = console.log;
const origWarn = console.warn;
const quiet = (fn) => {
    console.log = () => {};
    console.warn = () => {};
    try { return fn(); } finally { console.log = origLog; console.warn = origWarn; }
};

function approx(a, b, eps = 1e-6, msg = '') {
    assert.ok(Math.abs(a - b) <= eps, `${msg}: got ${a}, expected ${b} (diff ${Math.abs(a - b)})`);
}

function makeMockWebGL2() {
    let nextId = 1;
    const drawLog = [];
    const uploaded = [];
    let currentProg = null;
    let currentTex = null;
    const gl = {
        TEXTURE_2D: 0x0DE1, TEXTURE_2D_ARRAY: 0x8C1A, TEXTURE0: 0x84C0,
        TEXTURE_MIN_FILTER: 0x2801, TEXTURE_MAG_FILTER: 0x2800,
        TEXTURE_WRAP_S: 0x2802, TEXTURE_WRAP_T: 0x2803,
        CLAMP_TO_EDGE: 0x812F, LINEAR: 0x2601, NEAREST: 0x2600,
        RGBA: 0x1908, RG: 0x8227, RED: 0x1903,
        RGBA32F: 0x8814, RGBA16F: 0x881A, RG32F: 0x8230, RG16F: 0x822F,
        R32F: 0x822E, R16F: 0x822D, FLOAT: 0x1406, HALF_FLOAT: 0x140B,
        FRAMEBUFFER: 0x8D40, DRAW_FRAMEBUFFER: 0x8CA9, COLOR_ATTACHMENT0: 0x8CE0,
        COLOR_BUFFER_BIT: 0x4000, BLEND: 0x0BE2,
        ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893, STATIC_DRAW: 0x88E4,
        TRIANGLES: 0x0004, UNSIGNED_SHORT: 0x1403,
        VERTEX_SHADER: 0x8B31, FRAGMENT_SHADER: 0x8B30,
        COMPILE_STATUS: 0x8B81, LINK_STATUS: 0x8B82, ACTIVE_UNIFORMS: 0x8B86,
        UNPACK_FLIP_Y_WEBGL: 0x9240,
        FLOAT_VEC2: 0x8B50, FLOAT_VEC3: 0x8B51, FLOAT_VEC4: 0x8B52,
        INT: 0x1404, BOOL: 0x8B56, SAMPLER_2D: 0x8B5E,
        getExtension: () => ({}),
        createTexture: () => ({ __id: nextId++ }),
        deleteTexture() {}, activeTexture() {},
        bindTexture(_t, tex) { currentTex = tex; },
        texParameteri() {}, pixelStorei() {},
        getParameter: () => false,
        texImage2D(_t, _l, intFmt, w, h, _b, fmt, type, data) {
            uploaded.push({ tex: currentTex, intFmt, w, h, fmt, type, data });
        },
        createFramebuffer: () => ({ __id: nextId++ }),
        deleteFramebuffer() {}, bindFramebuffer() {}, framebufferTexture2D() {}, drawBuffers() {},
        createBuffer: () => ({}), bindBuffer() {}, bufferData() {},
        vertexAttribPointer() {}, enableVertexAttribArray() {},
        viewport() {}, clearColor() {}, clear() {}, disable() {}, enable() {},
        createShader: (type) => ({ __id: nextId++, type, source: '' }),
        shaderSource: (sh, src) => { sh.source = src; },
        compileShader() {}, getShaderParameter: () => true, getShaderInfoLog: () => '',
        createProgram: () => ({ __id: nextId++, shaders: [], uniforms: [], uniformValues: {} }),
        attachShader: (p, sh) => { p.shaders.push(sh); },
        linkProgram: (p) => {
            const seen = new Set();
            const re = /\buniform\s+(float|int|bool|vec2|vec3|vec4|sampler2D|sampler2DArray)\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/g;
            for (const sh of p.shaders) {
                let m;
                while ((m = re.exec(sh.source)) !== null) {
                    const [, typ, name] = m;
                    if (seen.has(name)) continue;
                    seen.add(name);
                    const glType = typ === 'float' ? gl.FLOAT
                        : typ === 'int' ? gl.INT
                        : typ === 'bool' ? gl.BOOL
                        : typ === 'vec2' ? gl.FLOAT_VEC2
                        : typ === 'vec3' ? gl.FLOAT_VEC3
                        : typ === 'vec4' ? gl.FLOAT_VEC4
                        : typ === 'sampler2DArray' ? 0x8DC1
                        : gl.SAMPLER_2D;
                    p.uniforms.push({ name, size: 1, type: glType });
                }
            }
        },
        getProgramParameter: (p, pn) => pn === gl.LINK_STATUS ? true : (pn === gl.ACTIVE_UNIFORMS ? p.uniforms.length : 0),
        getProgramInfoLog: () => '', deleteProgram() {},
        getActiveUniform: (p, i) => p.uniforms[i],
        getUniformLocation: (p, name) => ({ p, name }),
        useProgram: (p) => { currentProg = p; },
        uniform1f: (l, v) => { if (l) l.p.uniformValues[l.name] = v; },
        uniform1i: (l, v) => { if (l) l.p.uniformValues[l.name] = v; },
        uniform2f: (l, x, y) => { if (l) l.p.uniformValues[l.name] = [x, y]; },
        uniform2fv: (l, v) => { if (l) l.p.uniformValues[l.name] = Array.from(v); },
        uniform3fv: (l, v) => { if (l) l.p.uniformValues[l.name] = Array.from(v); },
        uniform4fv: (l, v) => { if (l) l.p.uniformValues[l.name] = Array.from(v); },
        drawElements() {
            const fs = currentProg?.shaders?.find(s => s.type === gl.FRAGMENT_SHADER);
            drawLog.push({ fsSource: fs?.source || '', uniforms: currentProg ? { ...currentProg.uniformValues } : {} });
        },
        readPixels(_x, _y, w, h, fmt, _t, out) {
            const c = fmt === gl.RGBA ? 4 : (fmt === gl.RG ? 2 : 1);
            for (let i = 0; i < w * h * c; i++) out[i] = 0;
        },
        __drawLog: drawLog,
        __uploaded: uploaded,
    };
    return { gl, ext: { supportLinearFiltering: true } };
}

function derivAbsInvPose(pose, w) {
    const eps = 1e-6;
    const pxp = poseToPattern(pose, [w[0] + eps, w[1]]);
    const pxm = poseToPattern(pose, [w[0] - eps, w[1]]);
    return Math.hypot((pxp[0] - pxm[0]) / (2 * eps), (pxp[1] - pxm[1]) / (2 * eps));
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. Möbius Metric Invariance (H^2 disk, UHP, S^2) & metricScale Horizon Check
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.ok(METRIC_MODES.includes('kleinian'));

    // 1a. Hyperbolic disk under scale + rotation + translation + Möbius bend
    const gH = quiet(() => new Group_KLM({ K: 2, L: 3, M: 7, s: true }).getGroup());
    const mpW = resolveMetricParams(gH, 'auto', 1.0);
    assert.equal(mpW.kind, METRIC_KIND_HYPERBOLIC);

    const poses = [
        { centerX: 0.1, centerY: -0.05, scale: 0.4, angle: 25, bendX: 0, bendY: 0 },
        { centerX: 0.0, centerY: 0.0, scale: 2.3, angle: -40, bendX: 0.25, bendY: -0.15 },
        { centerX: 0.2, centerY: 0.1, scale: 0.7, angle: 12, bendX: -0.35, bendY: 0.2 },
    ];
    for (const pose of poses) {
        const gP = gH.clone();
        gP.applyTransform(poseInverseTransform(pose));
        const mpP = resolveMetricParams(gP, 'auto', 1.0);
        assert.equal(mpP.kind, METRIC_KIND_HYPERBOLIC);
        for (const w of [[0.05, 0.08], [-0.25, 0.17], [0.31, -0.22]]) {
            const p = poseToPattern(pose, w);
            const muW = evalConformalMetric(mpW, w).mu;
            const muP = evalConformalMetric(mpP, p).mu;
            const dInv = derivAbsInvPose(pose, w);
            approx(muP, muW * dInv, 1e-4, `H2 Möbius invariance for pose ${JSON.stringify(pose)} at ${w}`);
        }
    }

    // 1b. metricScale scales gain without moving horizon circle
    const mp1 = resolveMetricParams(gH, 'hyperbolic', 1.0);
    const mp3 = resolveMetricParams(gH, 'hyperbolic', 3.0);
    approx(mp3.radius, mp1.radius, 1e-9, 'metricScale must NOT shift hyperbolic horizon radius');
    approx(evalConformalMetric(mp3, [0.2, -0.1]).mu, 3.0 * evalConformalMetric(mp1, [0.2, -0.1]).mu, 1e-9,
        'metricScale must scale mu linearly');

    // 1c. UHP -> Poincaré disk Cayley transform invariance (exact match!)
    const gUHP = quiet(() => new Group_KLx().getGroup());
    const mpUHP = resolveMetricParams(gUHP, 'auto', 1.0);
    assert.equal(mpUHP.kind, METRIC_KIND_HALFPLANE);
    const cayleyPose = { centerX: 0, centerY: 1, scale: 2, angle: 90, bendX: 1, bendY: 0 };
    const gDiskFromUHP = gUHP.clone();
    gDiskFromUHP.applyTransform(poseInverseTransform(cayleyPose));
    const mpDisk = resolveMetricParams(gDiskFromUHP, 'auto', 1.0);
    assert.equal(mpDisk.kind, METRIC_KIND_HYPERBOLIC);
    for (const w of [[0.1, 0.6], [-0.3, 1.2], [0.4, 2.0]]) {
        const p = poseToPattern(cayleyPose, w);
        const muW = evalConformalMetric(mpUHP, w).mu;
        const muP = evalConformalMetric(mpDisk, p).mu;
        const dInv = derivAbsInvPose(cayleyPose, w);
        approx(muP, muW * dInv, 1e-4, `UHP -> Disk Cayley invariance at ${w}`);
    }

    // 1d. Spherical S^2 invariance under scale & bend
    const gS = quiet(() => new Group_Spherical({ type: '*532' }).getGroup());
    const mpSW = resolveMetricParams(gS, 'auto', 1.0);
    assert.equal(mpSW.kind, METRIC_KIND_SPHERICAL);
    const sPose = { centerX: 0.15, centerY: -0.2, scale: 1.6, angle: 30, bendX: 0.2, bendY: -0.1 };
    const gSP = gS.clone();
    gSP.applyTransform(poseInverseTransform(sPose));
    const mpSP = resolveMetricParams(gSP, 'auto', 1.0);
    assert.equal(mpSP.kind, METRIC_KIND_SPHERICAL);
    for (const w of [[0.1, 0.2], [-0.3, 0.4], [0.5, -0.2]]) {
        const p = poseToPattern(sPose, w);
        const muW = evalConformalMetric(mpSW, w).mu;
        const muP = evalConformalMetric(mpSP, p).mu;
        const dInv = derivAbsInvPose(sPose, w);
        approx(muP, muW * dInv, 1e-4, `S2 Möbius invariance at ${w}`);
    }

    console.log('  1. PASS  Möbius metric invariance (H2 disk, Cayley UHP->disk, S2) & metricScale separation');
}

const sharedGLCtx = makeMockWebGL2();

// ═════════════════════════════════════════════════════════════════════════════
//  2. Gray-Scott Bent-Group Metric Wiring & Shader Compilation
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCtx = sharedGLCtx;
    initGsFragments(gsFragments);
    const gsProg = GS_programs.getProgram(glCtx.gl, 'gsSimulation');
    const fs = gsProg.program.shaders.find(s => s.type === glCtx.gl.FRAGMENT_SHADER);
    assert.ok(fs.source.includes('GS_METRIC_KLEINIAN'), 'grayScottShader must support Kleinian metric');
    assert.ok(fs.source.includes('uMetricGain'), 'grayScottShader must declare uMetricGain');
    assert.ok(fs.source.includes('uUseOrbifoldMetric'), 'grayScottShader must declare uUseOrbifoldMetric');

    const gsWorker = GrayScottWorker({ useHMetric: false, stepsCount: 1 });
    gsWorker.init(glCtx);
    const fakeBuf = {
        width: 64, height: 64,
        read: { attach: () => 0 }, write: {},
        swap() {},
    };

    // Legacy flat mode stays non-orbifold
    gsWorker.process(fakeBuf, 0);
    let lastDraw = glCtx.gl.__drawLog[glCtx.gl.__drawLog.length - 1];
    assert.equal(lastDraw.uniforms.uUseOrbifoldMetric, false);

    // Turning on useHMetric with a bent hyperbolic group follows mTransGroup!
    const gH = quiet(() => new Group_KLM({ K: 4, L: 4, M: 4 }).getGroup());
    const bendPose = { centerX: 0.2, centerY: -0.1, scale: 0.8, angle: 0, bendX: 0.3, bendY: 0 };
    const gBent = gH.clone();
    gBent.applyTransform(poseInverseTransform(bendPose));
    gsWorker.setGroup(gBent);
    gsWorker.getParams().useHMetric.setValue(true);
    gsWorker.process(fakeBuf, 0);
    lastDraw = glCtx.gl.__drawLog[glCtx.gl.__drawLog.length - 1];
    assert.equal(lastDraw.uniforms.uUseOrbifoldMetric, true);
    assert.equal(lastDraw.uniforms.uMetricKind, METRIC_KIND_HYPERBOLIC);
    const expectedCenter = resolveMetricParams(gBent, 'auto', 1.0).center;
    approx(lastDraw.uniforms.uMetricCenter[0], expectedCenter[0], 1e-6, 'GS metric center tracks bent group');
    approx(lastDraw.uniforms.uMetricCenter[1], expectedCenter[1], 1e-6, 'GS metric center tracks bent group');

    // Explicit Kleinian mode uploads KP texture cleanly
    const gKleinian = quiet(() => {
        const m = new Group_KLMN();
        Object.assign(m.params, { K: 2, L: 3, M: 2, N: 2, aspect: 0.5, twist: 0.15, bend: 0.25, uhp: false });
        return m.getGroup();
    });
    gsWorker.setGroup(gKleinian);
    gsWorker.getParams().metric.setValue('kleinian');
    const uploadsBefore = glCtx.gl.__uploaded.length;
    gsWorker.process(fakeBuf, 0);
    assert.ok(glCtx.gl.__uploaded.length > uploadsBefore, 'GS Kleinian mode must upload KP metric texture');
    lastDraw = glCtx.gl.__drawLog[glCtx.gl.__drawLog.length - 1];
    assert.equal(lastDraw.uniforms.uMetricKind, METRIC_KIND_KLEINIAN);

    // Legacy Gray-Scott KLMN preset upgrade preserves unbent H-metric so scale=2.1 presets do not collapse
    const presetDoc = {
        params: {
            symmetry: {
                group: { params: { s: false, type: '0', K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.68, bend: 0, uhp: false } },
            },
            pattern: {
                patternParams: {
                    className: 'Gray-Scott',
                    params: {
                        simParams: { feedCoeff: 0.0811404, killCoeff: 0.0608848, stepsCount: 361, deltaT: 0.8, useHMetric: true, HMetricScale: 1 },
                        simInit: { initType: 'clear 10' },
                        simSymmetry: { useSym: true, symMix: 1, symIterations: 10 },
                    },
                },
            },
        },
    };
    GrayScottUpgradeData.upgrade(presetDoc);
    const gsChild = presetDoc.params.pattern.patternParams.params.workers.params.children.find(w => w.className === 'GrayScottWorker');
    assert.equal(gsChild.params.metric, 'legacy', 'Legacy useHMetric Gray-Scott preset must upgrade to metric="legacy"');
    const gsLegacyWorker = GrayScottWorker({ ...gsChild.params, stepsCount: 1 });
    gsLegacyWorker.init(glCtx);
    gsLegacyWorker.setGroup(gBent);
    gsLegacyWorker.process(fakeBuf, 0);
    lastDraw = glCtx.gl.__drawLog[glCtx.gl.__drawLog.length - 1];
    assert.equal(lastDraw.uniforms.uUseOrbifoldMetric, false, 'metric="legacy" must use legacy unbent H-metric branch');
    assert.equal(lastDraw.uniforms.useHMetric, true);

    // Auto metric on bent Kleinian group must select METRIC_KIND_KLEINIAN (KP texture), not unit-disk fallback
    const autoKlMp = resolveMetricParams(gKleinian, 'auto', 0.6);
    assert.equal(autoKlMp.kind, METRIC_KIND_KLEINIAN, 'resolveMetricParams(auto) must select kleinian for bent Kleinian group');
    const gsAutoKl = GrayScottWorker({ useHMetric: true, metric: 'auto', HMetricScale: 0.6, stepsCount: 1 });
    gsAutoKl.init(glCtx);
    gsAutoKl.setGroup(gKleinian);
    const uploadsAutoBefore = glCtx.gl.__uploaded.length;
    gsAutoKl.process(fakeBuf, 0);
    assert.ok(glCtx.gl.__uploaded.length > uploadsAutoBefore, 'GS auto metric on bent Kleinian group must upload KP texture');
    lastDraw = glCtx.gl.__drawLog[glCtx.gl.__drawLog.length - 1];
    assert.equal(lastDraw.uniforms.uMetricKind, METRIC_KIND_KLEINIAN, 'GS auto metric on bent Kleinian group must stay kleinian');

    // Long PDE bursts interleave silent symmetrization when SymmetrizationWorker (mix=1) is enabled
    const gsBurst = GrayScottWorker({ useHMetric: true, metric: 'auto', stepsCount: 60 });
    gsBurst.init(glCtx);
    gsBurst.setGroup(gBent);
    let symCalls = 0;
    const symWorkerOn = { enabled: true, getClassName: () => 'SymmetrizationWorker', getParams: () => ({ symMix: { getValue: () => 1 } }) };
    const simCtxOn = { getWorkers: () => [symWorkerOn], applySymmetry: (_w, opt) => { assert.equal(opt?.silent, true); symCalls++; } };
    gsBurst.process(fakeBuf, 0, simCtxOn);
    assert.equal(symCalls, 2, '60 GS steps should interleave silent symmetrization at steps 24 and 48');
    symCalls = 0;
    const symWorkerPartial = { enabled: true, getClassName: () => 'SymmetrizationWorker', getParams: () => ({ symMix: { getValue: () => 0.5 } }) };
    gsBurst.process(fakeBuf, 0, { ...simCtxOn, getWorkers: () => [symWorkerPartial] });
    assert.equal(symCalls, 0, 'Partial symMix < 0.99 must not over-symmetrize inside GS loop');

    // KLMN(3,2,2,2) sampleFundamentalDomain must exclude reflected exterior corners outside unit disk
    const gKlmnPreset = quiet(() => new Group_KLMN(presetDoc.params.symmetry.group.params).getGroup());
    const sKlmn = sampleFundamentalDomain(gKlmnPreset, { metricMode: 'auto' });
    assert.ok(sKlmn.corners.every(p => Math.hypot(p[0], p[1]) <= 1.001),
        `KLMN(3,2,2,2) corners must stay inside unit disk, got max r=${Math.max(...sKlmn.corners.map(p => Math.hypot(p[0], p[1])))}`);

    console.log('  2. PASS  Gray-Scott bent-group metric wiring, legacy preset preservation & Kleinian KP texture');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Navier-Stokes Kleinian (KP) Metric Support
// ═════════════════════════════════════════════════════════════════════════════
{
    const glCtx = sharedGLCtx;
    initNsFragments(nsFragments);
    const nsAdv = NS_programs.getProgram(glCtx.gl, 'nsAdvection');
    const fs = nsAdv.program.shaders.find(s => s.type === glCtx.gl.FRAGMENT_SHADER);
    assert.ok(fs.source.includes('NS_METRIC_KLEINIAN'), 'ns_common must declare NS_METRIC_KLEINIAN');
    assert.ok(fs.source.includes('uMetricGain'), 'ns_common must declare uMetricGain');
    assert.ok(fs.source.includes('uMetricTex'), 'ns_common must declare uMetricTex');

    const fakeMain = {
        width: 64, height: 64,
        read: { fbo: glCtx.gl.createFramebuffer(), texture: glCtx.gl.createTexture(), attach: () => 0 },
        write: { fbo: glCtx.gl.createFramebuffer(), texture: glCtx.gl.createTexture(), attach: () => 0 },
        swap() { const t = this.read; this.read = this.write; this.write = t; },
    };
    const ctx = createFluidContext({ getBuffer: () => fakeMain, getWorkers: () => [] }, { simResolution: 32 });
    const nsWorker = NavierStokesWorker({ simResolution: '32', pressureIterations: 2, metric: 'kleinian', metricScale: 1.2 });
    const gKleinian = quiet(() => {
        const m = new Group_KLMN();
        Object.assign(m.params, { K: 2, L: 3, M: 2, N: 2, aspect: 0.5, twist: 0.15, bend: 0.25, uhp: false });
        return m.getGroup();
    });
    ctx.init(glCtx, fakeMain);
    ctx.setGroup(gKleinian);
    nsWorker.init(glCtx, ctx);
    nsWorker.setGroup(gKleinian);

    const uploadsBefore = glCtx.gl.__uploaded.length;
    nsWorker.process(fakeMain, 0, ctx);
    assert.ok(glCtx.gl.__uploaded.length > uploadsBefore, 'NS Kleinian mode must bake and upload KP metric texture');
    const lastAdv = [...glCtx.gl.__drawLog].reverse().find(d => d.fsSource.includes('nsSampleMetricTex'));
    assert.ok(lastAdv, 'NS step must execute shader with nsSampleMetricTex');
    assert.equal(lastAdv.uniforms.uMetricKind, METRIC_KIND_KLEINIAN);
    approx(lastAdv.uniforms.uMetricGain, 1.2, 1e-6, 'NS uMetricGain tracks metricScale');

    console.log('  3. PASS  Navier-Stokes Kleinian KP metric texture, uMetricGain & shader compilation');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. GridPoseOptimizer: All Geometries & Exact Diagnostics
// ═════════════════════════════════════════════════════════════════════════════
{
    // 4a. Wallpaper: bend == 0, kappa == 1, fitsWithHalo
    const gWP = quiet(() => new Group_WP({ type: '*632', a: 0.5 }).getGroup());
    const rWP = optimizeGridPose({ worldGroup: gWP, metricMode: 'auto' });
    assert.ok(rWP && rWP.pose);
    approx(rWP.pose.bendX, 0, 1e-6, 'WP optimal bendX');
    approx(rWP.pose.bendY, 0, 1e-6, 'WP optimal bendY');
    approx(rWP.stats.kappa, 1.0, 1e-6, 'WP kappa');
    assert.equal(rWP.stats.fitsWithHalo, true, 'WP must fit inside box with halo');
    assert.ok(rWP.stats.fillFactor > 0.25, `WP fillFactor unexpectedly low: ${rWP.stats.fillFactor}`);

    // 4b. Poincaré disk (2,3,7) & off-center bent disk
    const gKLM = quiet(() => new Group_KLM({ K: 2, L: 3, M: 7, s: true }).getGroup());
    const rKLM = optimizeGridPose({ worldGroup: gKLM, metricMode: 'auto' });
    assert.ok(rKLM && rKLM.pose);
    assert.equal(rKLM.stats.fitsWithHalo, true, 'KLM(2,3,7) must fit with halo');
    assert.ok(rKLM.stats.kappa < 1.1, `KLM(2,3,7) kappa should be near 1, got ${rKLM.stats.kappa}`);

    // Shift KLM(4,4,4) off-center inside a Poincaré disk via Möbius map -> optimizer must recover bend & reduce kappa!
    const gOff = quiet(() => {
        const g = new Group_KLM({ K: 4, L: 4, M: 4, s: false }).getGroup();
        const shift = { centerX: 0, centerY: 0, scale: 1, angle: 0, bendX: 0.55, bendY: 0.0 };
        const out = g.clone();
        out.applyTransform(poseInverseTransform(shift));
        return out;
    });
    const rOff = optimizeGridPose({ worldGroup: gOff, metricMode: 'auto' });
    assert.ok(rOff && rOff.pose && rOff.unbentStats);
    assert.ok(rOff.stats.kappa <= rOff.unbentStats.kappa * 1.001, 'Off-center H2 disk kappa must not worsen');
    assert.equal(rOff.stats.fitsWithHalo, true, 'Off-center H2 disk must fit with halo');

    // 4c. Poincaré UHP (Group_KLx and unbent KLMN uhp:true) -> Cayley-type bend improves kappa!
    const gKLx = quiet(() => new Group_KLx().getGroup());
    const rKLx = optimizeGridPose({ worldGroup: gKLx, metricMode: 'auto' });
    assert.ok(rKLx && rKLx.pose && rKLx.unbentStats);
    assert.equal(rKLx.stats.metricKind, 'halfplane');
    assert.equal(rKLx.stats.fitsWithHalo, true, 'KLx UHP must fit with halo');
    assert.ok(Math.hypot(rKLx.pose.bendX, rKLx.pose.bendY) > 0.05, 'UHP optimal pose should apply nonzero Cayley bend');
    assert.ok(rKLx.stats.kappa < rKLx.unbentStats.kappa * 0.9,
        `UHP Cayley bend should dramatically reduce kappa (unbent=${rKLx.unbentStats.kappa.toFixed(2)}, opt=${rKLx.stats.kappa.toFixed(2)})`);

    const gKLMNUhp = quiet(() => new Group_KLMN({ uhp: true, bend: 0 }).getGroup());
    const rUhp = optimizeGridPose({ worldGroup: gKLMNUhp, metricMode: 'auto' });
    assert.ok(rUhp && rUhp.pose && rUhp.unbentStats);
    assert.equal(rUhp.stats.fitsWithHalo, true, 'KLMN UHP must fit with halo');
    assert.ok(rUhp.stats.kappa <= rUhp.unbentStats.kappa, 'KLMN UHP optimal kappa <= unbent');

    // 4d. Bent Kleinian (KLMN bend: 0.25, twist: 0.15)
    const gBent = quiet(() => {
        const m = new Group_KLMN();
        Object.assign(m.params, { K: 2, L: 3, M: 2, N: 2, aspect: 0.5, twist: 0.15, bend: 0.25, uhp: false });
        return m.getGroup();
    });
    const rBent = optimizeGridPose({ worldGroup: gBent, metricMode: 'kleinian' });
    assert.ok(rBent && rBent.pose && rBent.unbentStats);
    assert.equal(rBent.stats.metricKind, 'kleinian');
    assert.equal(rBent.stats.fitsWithHalo, true, 'Bent Kleinian KLMN must fit with halo');
    assert.ok(rBent.stats.kappa < rBent.unbentStats.kappa * 0.85,
        `Bent Kleinian optimal kappa should improve significantly (${rBent.unbentStats.kappa.toFixed(2)} -> ${rBent.stats.kappa.toFixed(2)})`);

    // 4e. 5splanes s5 bent Kleinian
    const g5sp = quiet(() => {
        const m = new Group_5splanes();
        Object.assign(m.params, { n13: 3, n23: 3, n14: 2, n24: 2, a3: 14, n35: 3, use_n35: true, a4: 150, n45: 2, use_n45: false, r1: 0.57, r2: 1, uhp: true, s1: true, s2: true, s3: true, s4: true, s5: true });
        return m.getGroup();
    });
    const r5sp = optimizeGridPose({ worldGroup: g5sp, metricMode: 'kleinian' });
    assert.ok(r5sp && r5sp.pose && r5sp.stats.fitsBox, '5splanes s5 optimal pose must fit inside box');
    assert.ok(r5sp.stats.kappa < r5sp.unbentStats.kappa * 0.75,
        `5splanes s5 optimal kappa should improve significantly (${r5sp.unbentStats.kappa.toFixed(2)} -> ${r5sp.stats.kappa.toFixed(2)})`);

    // 4f. Spherical *532
    const gSph = quiet(() => new Group_Spherical({ type: '*532' }).getGroup());
    const rSph = optimizeGridPose({ worldGroup: gSph, metricMode: 'auto' });
    assert.ok(rSph && rSph.pose && rSph.stats.fitsWithHalo, 'Spherical *532 must fit with halo');
    assert.ok(rSph.stats.kappa <= rSph.unbentStats.kappa * 1.001, 'Spherical *532 kappa <= unbent');

    // 4g. formatGridStats smoke
    const str = formatGridStats(rKLx.stats);
    assert.ok(str.includes('\u03BA=') && str.includes('stiff') && str.includes('fill'));

    console.log(
        `  4. PASS  GridPoseOptimizer:`
        + ` WP k=${rWP.stats.kappa.toFixed(2)} fill=${Math.round(rWP.stats.fillFactor * 100)}%,`
        + ` KLM(2,3,7) k=${rKLM.stats.kappa.toFixed(3)},`
        + ` OffH2 ${rOff.unbentStats.kappa.toFixed(2)}->${rOff.stats.kappa.toFixed(2)},`
        + ` KLx UHP ${rKLx.unbentStats.kappa.toFixed(2)}->${rKLx.stats.kappa.toFixed(2)},`
        + ` BentKLMN ${rBent.unbentStats.kappa.toFixed(2)}->${rBent.stats.kappa.toFixed(2)},`
        + ` 5sp ${r5sp.unbentStats.kappa.toFixed(2)}->${r5sp.stats.kappa.toFixed(2)},`
        + ` Sph ${rSph.unbentStats.kappa.toFixed(2)}->${rSph.stats.kappa.toFixed(2)}`
    );
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Grid Resolution Recommendation, Resample Matrix & Shader Compilation
// ═════════════════════════════════════════════════════════════════════════════
{
    assert.ok(typeof ShaderFragments.gridResampleShader === 'string' && ShaderFragments.gridResampleShader.includes('grSampleBicubicClamped'));
    assert.ok(ShaderFragments.gridResampleShader.includes('RESAMPLE_ARRAY'));
    assert.ok(ShaderFragments.gridResampleShader.includes('uIsVector'));

    const gKlmn = quiet(() => {
        const m = new Group_KLMN();
        Object.assign(m.params, { s: false, K: 3, L: 2, M: 2, N: 2, twist: 0, aspect: 0.68, bend: 0, uhp: false });
        return m.getGroup();
    });
    const oldPose = { centerX: 0, centerY: 0, scale: 2.1, angle: 0, bendX: 0, bendY: 0 };
    const opt = optimizeGridPose({ worldGroup: gKlmn, metricMode: 'auto', oldPose, gridSize: 512 });
    assert.ok(opt && opt.oldStats && opt.resolution, 'optimizeGridPose should return oldStats and resolution');
    assert.equal(opt.resolution.newSize, 128, 'scale=2.1 KLMN(3,2,2,2) from 512^2 should drop cleanly to 128^2 (minAutoSize floor)');
    assert.ok(opt.stats.maxCoord <= 1 - 10 / 64 + 1e-4, `128^2 auto-fit must keep >=10px halo margin, got maxCoord=${opt.stats.maxCoord}`);
    assert.ok(opt.resolution.precisionGain > 2.0, `expected >2x precision gain, got ${opt.resolution.precisionGain}`);
    assert.ok(opt.resolution.totalSpeedup > 25.0, `expected >25x efficiency gain, got ${opt.resolution.totalSpeedup}`);

    // Clipping tight oldPose steps up (capped at 1024 when starting at 512)
    const up = recommendGridResolution({ oldStats: { muMin: 3.0, stiffness: 1.5 }, newStats: { muMin: 0.5, stiffness: 1.2 }, oldSize: 512 });
    assert.equal(up.newSize, 1024, 'automatic upsize from 512 should cap at 1024');

    // Multiple-of-16 alignment (no forced power-of-2 jump 256 -> 512)
    const m16 = recommendGridResolution({ oldStats: { muMin: 1.0, stiffness: 1.0 }, newStats: { muMin: 1.4, stiffness: 1.0 }, oldSize: 512 });
    assert.equal(m16.newSize, 368, 'nReq=365.7 should round up to multiple-of-16 (368)');
    assert.equal(m16.newSize % 16, 0);
    const m16Exact = recommendGridResolution({ oldStats: { muMin: 1.0, stiffness: 1.0 }, newStats: { muMin: 1.6, stiffness: 1.0 }, oldSize: 512 });
    assert.equal(m16Exact.newSize, 320, 'nReq=320 should stay 320');

    // scaleWorkersForGridResize: exact physical invariance & reversible dt/steps across 256 -> 384 -> 512 -> 256
    const mkParam = (val) => { let v = val; return { getValue: () => v, setValue: (x) => { v = x; } }; };
    const wp = {
        useHMetric:   mkParam(false),
        metric:       mkParam('auto'),
        metricScale:  mkParam(1.0),
        HMetricScale: mkParam(1.0),
        DiffR:        mkParam(0.2097),
        DiffG:        mkParam(0.105),
        alphaDisp:    mkParam(0.0),
        useLaplas9:   mkParam(true),
        deltaT:       mkParam(0.8),
        stepsCount:   mkParam(8),
    };
    const spf = mkParam(1);
    const fakePattern = { getParams: () => ({ stepsPerFrame: spf }) };
    const fakeGS = { getClassName: () => 'GrayScottWorker', getParams: () => wp };
    // 256 -> 384 (r = 1.5) with real Group_WP & Group_KLM (exercises resolveMetricParams/analyzeGridPose)
    const gWP = quiet(() => { const m = new Group_WP(); m.params.type = '333'; return m.getGroup(); });
    scaleWorkersForGridResize({ pattern: fakePattern, workers: [fakeGS], oldSize: 256, newSize: 384, oldGroup: gWP });
    approx(wp.metricScale.getValue(), 1.5, 1e-9, 'metricScale 256->384');
    assert.ok(wp.deltaT.getValue() < 0.8 && wp.stepsCount.getValue() > 8, 'dt clamps & steps rise on 256->384');
    const physTime384 = spf.getValue() * wp.stepsCount.getValue() * wp.deltaT.getValue();
    approx(physTime384, 6.4, 0.35, 'physical time per frame preserved 256->384');
    // 384 -> 512 (total r = 2.0)
    scaleWorkersForGridResize({ pattern: fakePattern, workers: [fakeGS], oldSize: 384, newSize: 512, oldGroup: gWP });
    approx(wp.metricScale.getValue(), 2.0, 1e-9, 'metricScale 384->512');
    const physTime512 = spf.getValue() * wp.stepsCount.getValue() * wp.deltaT.getValue();
    approx(physTime512, 6.4, 0.35, 'physical time per frame preserved 384->512');
    // 512 -> 256 (round-trip back to original!)
    scaleWorkersForGridResize({ pattern: fakePattern, workers: [fakeGS], oldSize: 512, newSize: 256, oldGroup: gWP });
    approx(wp.metricScale.getValue(), 1.0, 1e-9, 'metricScale round-trip 512->256');
    approx(wp.deltaT.getValue(), 0.8, 1e-9, 'deltaT relaxes cleanly back to 0.8 on 512->256');
    assert.equal(wp.stepsCount.getValue(), 8, 'stepsCount relaxes cleanly back to 8 on 512->256');
    assert.equal(spf.getValue(), 1, 'stepsPerFrame returns to 1');
    // Non-Euclidean oldGroup path (exercises analyzeGridPose inside resolveMuMax)
    const gDisk = quiet(() => { const m = new Group_KLM(); Object.assign(m.params, { K: 4, L: 4, M: 4 }); return m.getGroup(); });
    scaleWorkersForGridResize({ pattern: fakePattern, workers: [fakeGS], oldSize: 256, newSize: 320, oldGroup: gDisk });
    approx(wp.metricScale.getValue(), 320 / 256, 1e-9, 'metricScale non-Euclidean 256->320');

    // Regression: Euclidean auto-fit (wp_2222_2color_mazes: 512 -> 192 with pose.scale 1.0 -> ~0.3628)
    // must multiply metricScale by oldPose.scale / newPose.scale and use muMax=1.0 for CFL (not newStats.muMax).
    const g2222 = quiet(() => new Group_WP({ type: '2222', a: 0.65, b: 0.65, c: 0, angle_a: 0, angle_b: 90 }).getGroup());
    const idPose = { centerX: 0, centerY: 0, scale: 1, angle: 0, bendX: 0, bendY: 0 };
    const opt2222 = optimizeGridPose({ worldGroup: g2222, metricMode: 'auto', oldPose: idPose, gridSize: 512, gridSizes: null, gridAlign: 16, minAutoSize: 128 });
    assert.equal(opt2222.resolution.newSize, 192, 'wp_2222_2color_mazes auto-fit should pick 192');
    const wpMaze = {
        useHMetric:   mkParam(false),
        metric:       mkParam('auto'),
        metricScale:  mkParam(1.0),
        HMetricScale: mkParam(1.0),
        DiffR:        mkParam(0.2097),
        DiffG:        mkParam(0.105),
        alphaDisp:    mkParam(0.0),
        useLaplas9:   mkParam(true),
        deltaT:       mkParam(0.8),
        stepsCount:   mkParam(8),
    };
    const fakeMazeGS = { getClassName: () => 'GrayScottWorker', getParams: () => wpMaze };
    scaleWorkersForGridResize({
        pattern: { getParams: () => ({ stepsPerFrame: mkParam(1) }) },
        workers: [fakeMazeGS],
        oldSize: 512,
        newSize: opt2222.resolution.newSize,
        oldPose: idPose,
        newPose: opt2222.pose,
        oldGroup: g2222,
        oldStats: opt2222.oldStats,
        newStats: opt2222.stats,
    });
    approx((wpMaze.metricScale.getValue() * opt2222.pose.scale) / 192, 1.0 / 512, 1e-9, 'wp_2222_2color_mazes world diffusion invariance');
    assert.ok(wpMaze.metricScale.getValue() > 1.0, `Expected metricScale > 1 on wp_2222_2color_mazes auto-fit, got ${wpMaze.metricScale.getValue()}`);
    approx(wpMaze.deltaT.getValue(), 0.8, 1e-9, 'wp_2222_2color_mazes deltaT must not be over-clamped by newStats.muMax');
    assert.equal(wpMaze.stepsCount.getValue(), 8, 'wp_2222_2color_mazes stepsCount should remain 8');

    // Same-size Euclidean pose zoom (e.g. oldSize === newSize === 192, pose.scale 1.0 -> 0.5) must still scale metricScale
    wpMaze.metricScale.setValue(1.0);
    scaleWorkersForGridResize({
        pattern: { getParams: () => ({ stepsPerFrame: mkParam(1) }) },
        workers: [fakeMazeGS],
        oldSize: 192,
        newSize: 192,
        oldPose: idPose,
        newPose: { ...idPose, scale: 0.5 },
        oldGroup: g2222,
    });
    approx(wpMaze.metricScale.getValue(), 2.0, 1e-9, 'same-size Euclidean pose zoom doubles metricScale');

    // Tolerance test: exact boundary & idempotency
    const same = recommendGridResolution({ oldStats: { muMin: 1.2, stiffness: 1.4 }, newStats: { muMin: 1.2, stiffness: 1.4 }, oldSize: 512 });
    assert.equal(same.newSize, 512);
    assert.equal(posesMatch(oldPose, { ...oldPose, angle: 360 }), true);
    assert.equal(posesMatch(oldPose, opt.pose), false);

    // Exact Möbius composition check: M = P_old^-1 o P_new
    const m = poseResampleMatrix(oldPose, opt.pose);
    for (const pNew of [[0, 0], [0.4, -0.3], [-0.7, 0.5]]) {
        const mapped = mobiusApply([[m.a, m.b], [m.c, m.d]], pNew);
        const w = mobiusApply(poseMatrix(opt.pose), pNew);
        const expected = poseToPattern(oldPose, w);
        approx(mapped[0], expected[0], 1e-6, 'poseResampleMatrix x');
        approx(mapped[1], expected[1], 1e-6, 'poseResampleMatrix y');
    }

    // PipelineManager.resampleToPose smoke check (mock WebGL2)
    const { ObjectFactory } = await import('../../lib/uilib/uilib.js');
    const pm = PipelineManager({
        workerFactory: () => ObjectFactory({ infoArray: [] }),
        bufferFormat: 'RG32F',
        gridSize: 512,
    });
    pm.init(sharedGLCtx);
    pm.setGroup(gKlmn);
    const ok = pm.resampleToPose({ oldPose, newPose: opt.pose, newSize: 128, oldGroup: gKlmn, recordUndo: true });
    assert.equal(ok, true, 'PipelineManager.resampleToPose should succeed');
    assert.equal(pm.getGridSize(), 128, 'PipelineManager gridSize should update to 128');
    const lastResample = sharedGLCtx.gl.__drawLog[sharedGLCtx.gl.__drawLog.length - 1];
    assert.ok(lastResample && Array.isArray(lastResample.uniforms.uMapA), 'gridResample should bind uMapA');
    assert.equal(lastResample.uniforms.uHasGroup, true, 'gridResample should fold using oldGroup');

    // Regression check: gridResampleArray (isArray=true path used by multi-layer color-symmetry contexts)
    let arrCalled = false;
    const pmArr = PipelineManager({
        workerFactory: () => ObjectFactory({ infoArray: [] }),
        bufferFormat: 'RG32F',
        gridSize: 64,
        createContext: () => ({
            resamplePose({ runResample, newSize, map }) {
                const dummyTarget = { fbo: {}, width: newSize, height: newSize };
                arrCalled = runResample({
                    source: { __id: 999 },
                    isArray: true,
                    srcLayer: 0,
                    target: dummyTarget,
                    width: newSize,
                    height: newSize,
                    map,
                    hasGroup: false,
                    isVector: false,
                });
            },
        }),
    });
    pmArr.init(sharedGLCtx);
    pmArr.setGroup(gKlmn);
    const okArr = pmArr.resampleToPose({ oldPose, newPose: opt.pose, newSize: 32, oldGroup: gKlmn, recordUndo: false });
    assert.equal(okArr, true, 'PipelineManager.resampleToPose with array context should succeed');
    assert.equal(arrCalled, true, 'gridResampleArray should compile and run cleanly with #define RESAMPLE_ARRAY 1');
    const arrResample = sharedGLCtx.gl.__drawLog[sharedGLCtx.gl.__drawLog.length - 1];
    assert.equal(arrResample.uniforms.uSrcLayer, 0, 'gridResampleArray should bind uSrcLayer');

    console.log(`  5. PASS  Grid resolution (${opt.resolution.oldSize}²->${opt.resolution.newSize}², ${opt.resolution.precisionGain.toFixed(1)}x finer, ${opt.resolution.totalSpeedup.toFixed(1)}x eff), poseResampleMatrix, gridResample & gridResampleArray`);
}

console.log('ALL PHASE 1+2 GRID POSE & METRIC INVARIANCE TESTS PASSED!');
