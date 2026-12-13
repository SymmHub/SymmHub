/*
  tests/attractors/auto_perf.mjs — Comprehensive verification for SymChaos Auto Performance Mode:
    1. WebGL2 capability gating (EXT_color_buffer_float, EXT_float_blend, VTF units, software tier)
    2. Hardware tier profiling, workload scaling (symmetry/crown/pointSize), and 'auto (CPU 64-bit)'
    3. Closed-loop VSync-aware AIMD frame-budget controller:
       - Frame 0 & gesture throttling (1 batch)
       - 60Hz VSync ramp-up without overshooting remaining batches
       - Immediate step-down & ceiling lock on slow frames
       - Sustained severe stall -> batch penalty
       - Masked slow GPU -> automatic CPU fallback & resetProfile()
    4. IteratedAttractor integration:
       - Legacy preset load preserves targetPoints (10M) while applying hardware auto plan
       - Switching auto <-> auto (CPU 64-bit) <-> manual + localStorage persistence
       - Quality upgrades preserve progress without clearing histogram
       - Auto tuning never pollutes UndoStack
       - All 100 published presets maintain quality invariance in auto & auto (CPU 64-bit)
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function makeStorage() {
    const map = new Map();
    return {
        getItem:    (k) => (map.has(k) ? map.get(k) : null),
        setItem:    (k, v) => map.set(k, String(v)),
        removeItem: (k) => map.delete(k),
        _map:       map,
    };
}

globalThis.localStorage = makeStorage();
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
    hidden: false,
};

const { SymRendererUpgradeData } = await import('../../lib/symhublib/SymRendererUpgradeData.js');
const {
    PERF_MODE_AUTO,
    PERF_MODE_AUTO_CPU,
    PERF_MODE_MANUAL,
    QUALITY_POINTS,
    probeHardwareCapabilities,
    planAutoRun,
    createAutoPerfController,
    AttractorUpgradeData,
    IteratedAttractorCreator,
} = await import('../../apps/attractors/js/modules.js');

const DISCRETE_GPU_ENV = {
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)',
    vendor: 'Google Inc. (NVIDIA)',
    isWebGL2: true,
    colorBufferFloat: true,
    floatBlend: true,
    maxVertexTexUnits: 16,
    maxTextureSize: 16384,
    fboReady: true,
};

const INTEGRATED_GPU_ENV = {
    renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)',
    vendor: 'Intel',
    isWebGL2: true,
    colorBufferFloat: true,
    floatBlend: true,
    maxVertexTexUnits: 16,
    maxTextureSize: 16384,
    fboReady: true,
};

const SOFTWARE_ENV = {
    renderer: 'Google SwiftShader',
    vendor: 'Google',
    isWebGL2: true,
    colorBufferFloat: true,
    floatBlend: true,
    maxVertexTexUnits: 16,
    maxTextureSize: 8192,
    fboReady: true,
};

// ═════════════════════════════════════════════════════════════════════════════
//  1. Capability Gating & Tier Detection
// ═════════════════════════════════════════════════════════════════════════════
{
    const discrete = probeHardwareCapabilities(null, DISCRETE_GPU_ENV);
    assert.equal(discrete.tier, 'discrete');
    assert.equal(discrete.gpuCapable, true);
    assert.equal(discrete.gpuDenyReason, '');

    const noFloatBlend = probeHardwareCapabilities(null, { ...DISCRETE_GPU_ENV, floatBlend: false });
    assert.equal(noFloatBlend.gpuCapable, false);
    assert.ok(noFloatBlend.gpuDenyReason.includes('EXT_float_blend'));

    const noColorFloat = probeHardwareCapabilities(null, { ...DISCRETE_GPU_ENV, colorBufferFloat: false });
    assert.equal(noColorFloat.gpuCapable, false);
    assert.ok(noColorFloat.gpuDenyReason.includes('EXT_color_buffer_float'));

    const lowVtf = probeHardwareCapabilities(null, { ...DISCRETE_GPU_ENV, maxVertexTexUnits: 2 });
    assert.equal(lowVtf.gpuCapable, false);

    const sw = probeHardwareCapabilities(null, SOFTWARE_ENV);
    assert.equal(sw.tier, 'software');
    const swPlan = planAutoRun({ caps: sw, mode: PERF_MODE_AUTO, targetPoints: 10_000_000 });
    assert.equal(swPlan.useGPU, false, 'software WebGL renderer must automatically choose CPU');
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Auto GPU vs Auto (CPU 64-bit) & Workload Scaling
// ═════════════════════════════════════════════════════════════════════════════
{
    const caps = probeHardwareCapabilities(null, DISCRETE_GPU_ENV);

    const gpuPlan = planAutoRun({ caps, mode: PERF_MODE_AUTO, targetPoints: 10_000_000 });
    assert.equal(gpuPlan.useGPU, true);
    assert.equal(gpuPlan.batchSize, 131_072);
    assert.equal(gpuPlan.maxBatchCount, Math.ceil(10_000_000 / 131_072));
    assert.ok(gpuPlan.batchSize * gpuPlan.maxBatchCount >= 10_000_000);

    // CPU 64-bit forces CPU even on RTX discrete GPU, while keeping auto batchSize & maxBatchCount
    const cpu64Plan = planAutoRun({ caps, mode: PERF_MODE_AUTO_CPU, targetPoints: 10_000_000 });
    assert.equal(cpu64Plan.useGPU, false);
    assert.ok(cpu64Plan.engineReason.includes('64-bit'));
    assert.equal(cpu64Plan.batchSize, 16_384);
    assert.equal(cpu64Plan.maxBatchCount, Math.ceil(10_000_000 / 16_384));
    assert.ok(cpu64Plan.batchSize * cpu64Plan.maxBatchCount >= 10_000_000);

    // Heavy symmetry + crown scales batchSize down while preserving targetPoints
    const heavyPlan = planAutoRun({
        caps,
        mode: PERF_MODE_AUTO,
        workload: { symmetryEnabled: true, symmetryMaxIter: 10, useCrown: true, pointSize: 3, bufferWidth: 1000 },
        targetPoints: 10_000_000,
    });
    assert.ok(heavyPlan.batchSize < gpuPlan.batchSize, 'heavy symmetry/crown/pointSize should reduce batchSize');
    assert.ok(heavyPlan.batchSize * heavyPlan.maxBatchCount >= 10_000_000, 'targetPoints must be preserved');

    // Integrated GPU uses smaller initial batchSize and maxIpf than discrete
    const iCaps = probeHardwareCapabilities(null, INTEGRATED_GPU_ENV);
    const iPlan = planAutoRun({ caps: iCaps, mode: PERF_MODE_AUTO, targetPoints: 10_000_000 });
    assert.equal(iPlan.useGPU, true);
    assert.ok(iPlan.batchSize < gpuPlan.batchSize);
    assert.ok(iPlan.maxIpf < gpuPlan.maxIpf);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Closed-Loop VSync-Aware AIMD Frame-Budget Controller
// ═════════════════════════════════════════════════════════════════════════════
{
    const store = makeStorage();
    const ctrl = createAutoPerfController({ env: DISCRETE_GPU_ENV, storage: store });
    assert.equal(ctrl.getMode(), PERF_MODE_AUTO);

    const plan = ctrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    assert.equal(plan.useGPU, true);

    // Frame 0 is always 1 batch (instant preview)
    assert.equal(ctrl.getNextFrameSteps({ remainingBatches: 77, now: 1000 }), 1);

    // Active pointer interaction clamps to 1 batch; first GPU frame without wallMs must not inflate ptsPerSec
    ctrl.recordFrame({ batchesDone: 1, batchSize: plan.batchSize, cpuWorkMs: 0.2, now: 1000 });
    assert.equal(ctrl.getTelemetry().ptsPerSec, 0, 'first GPU frame without wallMs must not record inflated async throughput');
    assert.equal(ctrl.getNextFrameSteps({ remainingBatches: 76, isInteracting: true, now: 1016 }), 1);

    // Sustained 60Hz VSync frames (16.6 ms wall, 1.5 ms CPU) must ramp iterPerFrame up smoothly!
    let t = 1016;
    ctrl.recordFrame({ batchesDone: 1, batchSize: plan.batchSize, cpuWorkMs: 1.5, now: t });
    t += 16.6;
    const stepsAfterWarmup = ctrl.getNextFrameSteps({ remainingBatches: 75, now: t });
    assert.ok(stepsAfterWarmup >= 2, `expected ramp-up on 60Hz VSync, got ${stepsAfterWarmup}`);

    ctrl.recordFrame({ batchesDone: stepsAfterWarmup, batchSize: plan.batchSize, cpuWorkMs: 2.0, now: t });
    t += 16.6;
    const stepsRamped = ctrl.getNextFrameSteps({ remainingBatches: 70, now: t });
    assert.ok(stepsRamped > stepsAfterWarmup, `expected continued ramp-up (${stepsRamped} > ${stepsAfterWarmup})`);

    // Never overshoots remainingBatches
    assert.equal(ctrl.getNextFrameSteps({ remainingBatches: 2, now: t }), 2);

    // Missed VSync frame (36 ms) backs off immediately & locks soft ceiling
    ctrl.recordFrame({ batchesDone: stepsRamped, batchSize: plan.batchSize, cpuWorkMs: 3.0, now: t + 36 });
    const afterBackoff = ctrl.getNextFrameSteps({ remainingBatches: 50, now: t + 52 });
    assert.ok(afterBackoff < stepsRamped, `expected immediate step-down (${afterBackoff} < ${stepsRamped})`);

    // Masked slow GPU (e.g. privacy-masked SwiftShader) triggers automatic CPU fallback after 4 steady frames
    const slowStore = makeStorage();
    const maskedCtrl = createAutoPerfController({
        env: { ...DISCRETE_GPU_ENV, renderer: 'Mozilla', vendor: 'Mozilla' },
        storage: slowStore,
    });
    const mPlan = maskedCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    assert.equal(mPlan.useGPU, true);
    let fellBack = false;
    let mt = 1000;
    for (let i = 0; i < 8; i++) {
        // 8,192 pts in 120 ms = ~68 pts/ms (< 150 threshold) and genuinely slow (> 40 ms)
        const fb = maskedCtrl.recordFrame({ batchesDone: 1, batchSize: 8192, cpuWorkMs: 120, now: mt });
        mt += 120;
        if (fb.shouldFallbackToCPU) { fellBack = true; break; }
    }
    assert.equal(fellBack, true, 'pathologically slow GPU must trigger automatic CPU fallback');

    const nextPlan = maskedCtrl.beginRun({ targetPoints: 10_000_000, now: mt + 500 });
    assert.equal(nextPlan.useGPU, false, 'subsequent runs must use persisted CPU fallback');

    maskedCtrl.resetProfile();
    const afterResetPlan = maskedCtrl.beginRun({ targetPoints: 10_000_000, now: mt + 600 });
    assert.equal(afterResetPlan.useGPU, true, 'resetProfile must clear GPU fallback');
}

// ═════════════════════════════════════════════════════════════════════════════
//  3b. Regression Tests: No batchSize Death Spiral, GPU Timer on 30Hz,
//      Throttled Ramp Guard, Legacy v1 Invalidation & Cross-Engine Isolation
// ═════════════════════════════════════════════════════════════════════════════
{
    // (a) Legacy v1 corrupted profile (tiny gpuPtsPerMs + false gpuSlowFallback) must be ignored
    const legacyStore = makeStorage();
    const caps = probeHardwareCapabilities(null, DISCRETE_GPU_ENV);
    legacyStore.setItem('symchaos_perf_profile_v1', JSON.stringify({
        version: 1,
        signature: caps.signature,
        gpuPtsPerMs: 1200,
        gpuSlowFallback: true,
    }));
    const freshCtrl = createAutoPerfController({ env: DISCRETE_GPU_ENV, storage: legacyStore });
    const freshPlan = freshCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    assert.equal(freshPlan.useGPU, true, 'v1 corrupted gpuSlowFallback must be invalidated by PROFILE_VERSION=2');
    assert.equal(freshPlan.batchSize, 131_072, 'v1 collapsed gpuPtsPerMs must not shrink batchSize');

    // (b) Multi-restart VSync frames must NEVER shrink GPU batchSize (no death spiral)
    let rt = 1000;
    for (let run = 0; run < 6; run++) {
        const p = freshCtrl.beginRun({ targetPoints: 10_000_000, now: rt });
        assert.ok(p.batchSize >= 131_072, `run ${run}: batchSize must stay >= 131072, got ${p.batchSize}`);
        for (let f = 0; f < 6; f++) {
            freshCtrl.recordFrame({ batchesDone: 1, batchSize: p.batchSize, cpuWorkMs: 0.4, now: rt });
            rt += 16.7;
        }
        rt += 500;
    }

    // (c) Fast GPU timer (EXT_disjoint_timer_query_webgl2) on a 30Hz (33.3 ms) display ramps UP
    //     and promotes batchSize to 262,144 on the next run instead of crushing ipf to 1!
    const gpuTimerStore = makeStorage();
    const gpuTimerCtrl = createAutoPerfController({
        env: { ...DISCRETE_GPU_ENV, timerQuery: true },
        storage: gpuTimerStore,
    });
    const gp1 = gpuTimerCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    assert.equal(gp1.batchSize, 131_072);
    let gt = 1000;
    // Frame 0 warmup
    gpuTimerCtrl.recordFrame({ batchesDone: 1, batchSize: gp1.batchSize, cpuWorkMs: 0.2, now: gt });
    gt += 33.3;
    // Frame 1: 4 batches took only 1.2 ms GPU on RTX 5080, 33.3 ms VSync interval
    gpuTimerCtrl.recordGpuTime({ gpuMs: 1.2, batchesDone: 4, batchSize: gp1.batchSize });
    gpuTimerCtrl.recordFrame({ batchesDone: 4, batchSize: gp1.batchSize, cpuWorkMs: 0.2, now: gt });
    const ipfAfterGpuTimer = gpuTimerCtrl.getNextFrameSteps({ remainingBatches: 70, now: gt + 33.3 });
    assert.ok(ipfAfterGpuTimer > 4, `fast GPU timer on 30Hz VSync must ramp ipf above 4, got ${ipfAfterGpuTimer}`);

    // Feed a few more fast GPU samples so profile persists and promotes batchSize -> 262,144
    for (let i = 0; i < 4; i++) {
        gt += 33.3;
        gpuTimerCtrl.recordGpuTime({ gpuMs: 2.0, batchesDone: 8, batchSize: gp1.batchSize });
        gpuTimerCtrl.recordFrame({ batchesDone: 8, batchSize: gp1.batchSize, cpuWorkMs: 0.2, now: gt });
    }
    const gp2 = gpuTimerCtrl.beginRun({ targetPoints: 10_000_000, now: gt + 200 });
    assert.equal(gp2.batchSize, 262_144, 'verified fast GPU (>100M/s) should promote batchSize to 262,144');
    assert.ok(gp2.startIpf >= 4, `fast GPU should start with high startIpf, got ${gp2.startIpf}`);

    // (d) Throttled gesture frames must NOT secretly ramp mCurrentIpf up to maxIpf
    const throttleCtrl = createAutoPerfController({ env: DISCRETE_GPU_ENV, storage: makeStorage() });
    const tp = throttleCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    const initialIpf = tp.startIpf;
    let tt = 1000;
    for (let i = 0; i < 10; i++) {
        throttleCtrl.recordFrame({ batchesDone: 1, batchSize: tp.batchSize, cpuWorkMs: 0.2, now: tt, throttled: true });
        tt += 16.6;
    }
    assert.equal(throttleCtrl.getNextFrameSteps({ remainingBatches: 50, isInteracting: false, now: tt + 500 }),
        initialIpf, 'throttled 1-batch frames must not silently ramp mCurrentIpf');

    // (e) Real 400 ms stall (> old 250 ms cap) must NOT be ignored — must step down immediately
    const stallCtrl = createAutoPerfController({ env: DISCRETE_GPU_ENV, storage: makeStorage() });
    const sp = stallCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    stallCtrl.recordFrame({ batchesDone: 1, batchSize: sp.batchSize, cpuWorkMs: 0.5, now: 1000 });
    stallCtrl.recordFrame({ batchesDone: 4, batchSize: sp.batchSize, cpuWorkMs: 1.0, now: 1400 }); // 400 ms stall!
    assert.equal(stallCtrl.getNextFrameSteps({ remainingBatches: 50, now: 1416 }), 1,
        '400 ms frame stall must be caught (not dropped by MAX_VALID_GAP_MS) and step down to 1');

    // (f) Cross-engine isolation: switching Auto CPU64 -> Auto GPU resets per-run telemetry cleanly
    const switchCtrl = createAutoPerfController({ env: DISCRETE_GPU_ENV, storage: makeStorage() });
    switchCtrl.setMode(PERF_MODE_AUTO_CPU);
    const cp = switchCtrl.beginRun({ targetPoints: 10_000_000, now: 1000 });
    switchCtrl.recordFrame({ batchesDone: 1, batchSize: cp.batchSize, cpuWorkMs: 4.0, now: 1000 });
    switchCtrl.recordFrame({ batchesDone: 2, batchSize: cp.batchSize, cpuWorkMs: 8.0, now: 1016.7 });
    assert.ok(switchCtrl.getTelemetry().ptsPerSec > 0);
    switchCtrl.setMode(PERF_MODE_AUTO);
    const gpAfterCpu = switchCtrl.beginRun({ targetPoints: 10_000_000, now: 1200 });
    assert.equal(gpAfterCpu.useGPU, true);
    assert.equal(switchCtrl.getTelemetry().ptsPerSec, 0, 'switching CPU64 -> GPU must reset stale CPU ptsPerSec');
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. IteratedAttractor Integration & Mode Switching
// ═════════════════════════════════════════════════════════════════════════════
{
    globalThis.localStorage = makeStorage();
    const pat = IteratedAttractorCreator.create();
    pat.init(null);

    const p = pat.getParams();
    assert.equal(p.iterations.perfMode.getValue(), PERF_MODE_AUTO);

    // Load a 10M-point legacy preset (batchSize=10000, maxBatchCount=1000)
    pat.setParamsMap({
        attractor: { className: 'CliffordAttractor-class', params: { a: -1.1, b: 1.4, c: -0.9, d: 1.2 } },
        iterations: { startCount: 15, seed: 12345, iterPerBatch: 1, batchSize: 10000, maxBatchCount: 1000, batchCount: 1000 },
        symmetry: { enabled: true, iterations: 5 },
    }, true);

    assert.equal(pat.canUndo(), false, 'auto plan during load must not pollute undo stack');
    const telAuto = pat.getPerfTelemetry();
    assert.equal(telAuto.targetPoints, 10_000_000, 'Preset quality must preserve 10M target points');
    assert.ok(telAuto.batchSize * telAuto.maxBatchCount >= 10_000_000);

    // Switch to 'auto (CPU 64-bit)' -> forces CPU, preserves auto targetPoints, persists mode
    pat.setPerfMode(PERF_MODE_AUTO_CPU);
    assert.equal(p.iterations.useGPU.getValue(), false);
    assert.equal(pat.getPerfTelemetry().mode, PERF_MODE_AUTO_CPU);
    assert.equal(pat.canUndo(), false, 'switching perfMode must not pollute undo stack');

    // Upgrade quality from Preset (10M) -> High (25M) preserves existing batchCount
    p.iterations.batchCount.setValue(42);
    pat.setQualityPreset('High (25M)');
    assert.equal(pat.getPerfTelemetry().targetPoints, QUALITY_POINTS['High (25M)']);
    assert.equal(p.iterations.batchCount.getValue(), 42, 'upgrading quality must preserve accumulated progress');

    // Switch to Manual mode -> honors explicit settings verbatim
    pat.setPerfMode(PERF_MODE_MANUAL);
    p.iterations.batchSize.setValue(12345);
    p.iterations.maxBatchCount.setValue(77);
    p.iterations.iterPerFrame.setValue(4);
    assert.equal(p.iterations.batchSize.getValue(), 12345);
    assert.equal(p.iterations.maxBatchCount.getValue(), 77);
    assert.equal(p.iterations.iterPerFrame.getValue(), 4);
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. All 110 Published Presets Quality Invariance (Auto GPU & Auto CPU 64-bit)
// ═════════════════════════════════════════════════════════════════════════════
{
    const manifests = [
        { js: 'apps/attractors/js/presets_nosym.js',     dir: 'apps/attractors/presets/nosym' },
        { js: 'apps/attractors/js/presets_wp.js',        dir: 'apps/attractors/presets/wp' },
        { js: 'apps/attractors/js/presets_frieze.js',    dir: 'apps/attractors/presets/frieze' },
        { js: 'apps/attractors/js/presets_spherical.js', dir: 'apps/attractors/presets/spherical' },
        { js: 'apps/attractors/js/presets_klm.js',       dir: 'apps/attractors/presets/klm' },
        { js: 'apps/attractors/js/presets_color.js',     dir: 'apps/attractors/presets/color' },
    ];

    const caps = probeHardwareCapabilities(null, DISCRETE_GPU_ENV);
    let checked = 0;
    const origWarn = console.warn;
    try {
        console.warn = () => {};
        for (const m of manifests) {
            const mod = await import(new URL('../../' + m.js, import.meta.url));
            const names = String(mod.presets || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            for (const name of names) {
                const parsed = JSON.parse(readFileSync(join(ROOT, m.dir, name), 'utf8'));
                SymRendererUpgradeData(parsed, {});
                AttractorUpgradeData.upgrade(parsed);
                const pp = parsed.params.pattern.patternParams;
                const it = pp.iterations || {};
                const sym = pp.symmetry || {};
                const target = (it.batchSize || 100000) * (it.maxBatchCount || 100);
                const workload = {
                    symmetryEnabled: !!sym.enabled,
                    symmetryMaxIter: sym.maxIter || 5,
                    useCrown: sym.crown !== false,   // the crown is on unless turned off (AttractorCrown.js)
                    pointSize: pp.coloring?.pointSize || 1,
                    bufferWidth: it.bufferWidth || 1000,
                };
                for (const mode of [PERF_MODE_AUTO, PERF_MODE_AUTO_CPU]) {
                    const plan = planAutoRun({ caps, mode, workload, targetPoints: target });
                    assert.ok(plan.batchSize * plan.maxBatchCount >= target, `${name} (${mode}): lost target points`);
                    assert.equal(plan.useGPU, mode === PERF_MODE_AUTO);
                }
                checked++;
            }
        }
    } finally {
        console.warn = origWarn;
    }
    assert.equal(checked, 110);
}

console.log('auto_perf: ALL PASSED (capabilities, AIMD, CPU 64-bit, GPU fallback, 110 presets)');
