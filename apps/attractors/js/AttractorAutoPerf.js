//
//  AttractorAutoPerf.js
//
//  Automatic hardware-adaptive iteration performance controller for SymChaos.
//
//  Separates final visual quality (targetPoints = batchSize * maxBatchCount)
//  from execution strategy (useGPU, batchSize, maxBatchCount, iterPerFrame):
//   - 'auto':              Auto-selects GPU vs CPU + stable batchSize + live iterPerFrame
//   - 'auto (CPU 64-bit)': Forces double-precision Float64 CPU iteration while auto-tuning
//                          batchSize, maxBatchCount, and live iterPerFrame
//   - 'manual':            Passes through explicit user/preset settings unchanged
//
//  Uses non-blocking EXT_disjoint_timer_query_webgl2 GPU timing when available
//  (with automatic adaptive-VSync wall-clock fallback on browsers without timer queries)
//  so fast GPUs saturate the per-frame budget without stalling the UI or collapsing
//  batchSize under VSync pacing.
//

import {
    collectWebGLInfo,
    detectDeviceTier,
} from './modules.js';

export const PERF_MODE_AUTO     = 'auto';
export const PERF_MODE_AUTO_CPU = 'auto (CPU 64-bit)';
export const PERF_MODE_MANUAL   = 'manual';

export const PERF_MODES = [
    PERF_MODE_AUTO,
    PERF_MODE_AUTO_CPU,
    PERF_MODE_MANUAL,
];

export const QUALITY_PRESETS = [
    'Preset',
    'Fast (2M)',
    'Standard (10M)',
    'High (25M)',
    'Ultra (60M)',
];

export const QUALITY_POINTS = {
    'Fast (2M)':      2_000_000,
    'Standard (10M)': 10_000_000,
    'High (25M)':     25_000_000,
    'Ultra (60M)':    60_000_000,
};

export const MODE_STORAGE_KEY    = 'symchaos_perf_mode_v1';
export const PROFILE_STORAGE_KEY = 'symchaos_perf_profile_v1';
const PROFILE_VERSION = 2;

// Frame-budget constants (keep interactive frames responsive and well below RenderQuality's 45 ms scaler)
const TARGET_FRAME_MS       = 16;
const GPU_TARGET_MS         = 9.0;  // target GPU iterator work per frame when timer query is available
const GPU_RAMP_UP_MS        = 7.5;
const GPU_STEP_DOWN_MS      = 12.5;
const CPU_TARGET_MS         = 9.0;  // target synchronous JS work per frame in CPU 64-bit mode
const CPU_RAMP_UP_MS        = 7.5;
const CPU_STEP_DOWN_MS      = 12.5;
const RAMP_UP_BELOW_MS      = 19.5; // hitting 60+ FPS VSync with headroom
const RAMP_UP_MAX_CPU_MS    = 10.5;
const STEP_DOWN_ABOVE_MS    = 24;   // missed 60Hz VSync frame -> back off immediately
const STEP_DOWN_CPU_MS      = 14;
const SEVERE_STALL_MS       = 65;
const MAX_VALID_GAP_MS      = 3000; // catch real 300-1500 ms stalls; only skip suspended/background pauses
const GESTURE_COOLDOWN_MS   = 120;
const SLOW_GPU_PTS_PER_MS   = 150;
const SLOW_GPU_MIN_MS       = 40;
const MIN_TARGET_POINTS     = 500_000;
const DEFAULT_TARGET_POINTS = 10_000_000;

const GPU_TIER_DEFAULTS = {
    discrete:   { batchSize: 131_072, startIpf: 4, maxIpf: 32 },
    unknown:    { batchSize: 131_072, startIpf: 2, maxIpf: 32 },
    integrated: { batchSize:  65_536, startIpf: 2, maxIpf: 24 },
    mobile:     { batchSize:  32_768, startIpf: 1, maxIpf: 12 },
    software:   { batchSize:  16_384, startIpf: 1, maxIpf:  4 },
};

const CPU_TIER_DEFAULTS = {
    discrete:   { batchSize: 16_384, startIpf: 2, maxIpf: 16 },
    unknown:    { batchSize: 16_384, startIpf: 2, maxIpf: 12 },
    integrated: { batchSize: 16_384, startIpf: 1, maxIpf: 10 },
    mobile:     { batchSize:  8_192, startIpf: 1, maxIpf:  6 },
    software:   { batchSize: 16_384, startIpf: 1, maxIpf:  8 },
};

export function isAutoPerfMode(mode) {
    return mode === PERF_MODE_AUTO || mode === PERF_MODE_AUTO_CPU;
}

export function isCpuOnlyAutoMode(mode) {
    return mode === PERF_MODE_AUTO_CPU;
}

export function normalizePerfMode(val) {
    if (PERF_MODES.includes(val)) return val;
    if (val === 'auto-cpu' || val === 'cpu') return PERF_MODE_AUTO_CPU;
    if (val === 'manual') return PERF_MODE_MANUAL;
    return PERF_MODE_AUTO;
}

export function normalizeQualityPreset(val) {
    if (QUALITY_PRESETS.includes(val)) return val;
    return 'Preset';
}

export function resolveTargetPoints(qualityPreset, presetTargetPoints = DEFAULT_TARGET_POINTS) {
    if (qualityPreset && qualityPreset in QUALITY_POINTS) {
        return QUALITY_POINTS[qualityPreset];
    }
    const n = Number(presetTargetPoints);
    if (Number.isFinite(n) && n >= MIN_TARGET_POINTS) {
        return Math.round(n);
    }
    return DEFAULT_TARGET_POINTS;
}

/**
 * Snap to the nearest power of 2 within [minVal, maxVal].
 * Keeps GPU pointsData FBO dimensions stable across runs so initBuffers()
 * doesn't reallocate textures or regenerate qrand2 seed clouds on every restart.
 */
function snapPow2(val, minVal, maxVal) {
    const clamped = Math.max(minVal, Math.min(maxVal, val));
    const exp = Math.round(Math.log2(Math.max(1, clamped)));
    const snapped = Math.pow(2, exp);
    return Math.max(minVal, Math.min(maxVal, snapped));
}

/**
 * Tiny non-intrusive RGBA32F FBO completeness smoke test.
 */
function testRgba32fFbo(gl) {
    if (!gl || typeof gl.createTexture !== 'function' || typeof gl.createFramebuffer !== 'function') {
        return false;
    }
    let prevTex = null;
    let prevFbo = null;
    let tex = null;
    let fbo = null;
    try {
        prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
        prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);

        tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 4, 0, gl.RGBA, gl.FLOAT, null);

        fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
        const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
        return status === gl.FRAMEBUFFER_COMPLETE;
    } catch (_) {
        return false;
    } finally {
        try {
            gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
            gl.bindTexture(gl.TEXTURE_2D, prevTex);
            if (fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo);
            if (tex && gl.deleteTexture) gl.deleteTexture(tex);
        } catch (_) { /* ignore */ }
    }
}

/**
 * Inspect WebGL2 capabilities and device tier for GPU vs CPU iterator eligibility.
 */
export function probeHardwareCapabilities(gl, env = {}) {
    const tierInfo = detectDeviceTier(gl, env);
    const glInfo = collectWebGLInfo(gl);

    const isWebGL2 = env.isWebGL2 !== undefined
        ? !!env.isWebGL2
        : glInfo.webglVersion === 'WebGL 2.0';

    const colorBufferFloat = env.colorBufferFloat !== undefined
        ? !!env.colorBufferFloat
        : !!glInfo.colorBufferFloat;

    let floatBlend = false;
    if (env.floatBlend !== undefined) {
        floatBlend = !!env.floatBlend;
    } else if (gl && typeof gl.getExtension === 'function') {
        try { floatBlend = !!gl.getExtension('EXT_float_blend'); } catch (_) { floatBlend = false; }
    }

    let timerQuery = false;
    if (env.timerQuery !== undefined) {
        timerQuery = !!env.timerQuery;
    } else if (gl && typeof gl.getExtension === 'function') {
        try { timerQuery = !!gl.getExtension('EXT_disjoint_timer_query_webgl2'); } catch (_) { timerQuery = false; }
    }

    let maxVertexTexUnits = 0;
    if (env.maxVertexTexUnits !== undefined) {
        maxVertexTexUnits = Number(env.maxVertexTexUnits) || 0;
    } else if (gl && typeof gl.getParameter === 'function') {
        try { maxVertexTexUnits = Number(gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS)) || 0; } catch (_) { maxVertexTexUnits = 0; }
    }

    const maxTextureSize = env.maxTextureSize !== undefined
        ? (Number(env.maxTextureSize) || 0)
        : (glInfo.maxTextureSize || 0);

    const fboReady = env.fboReady !== undefined
        ? !!env.fboReady
        : (gl ? testRgba32fFbo(gl) : false);

    let gpuDenyReason = '';
    if (!gl && env.isWebGL2 === undefined) {
        gpuDenyReason = 'no WebGL2 context';
    } else if (!isWebGL2) {
        gpuDenyReason = 'WebGL2 required';
    } else if (!colorBufferFloat) {
        gpuDenyReason = 'missing EXT_color_buffer_float';
    } else if (!floatBlend) {
        gpuDenyReason = 'missing EXT_float_blend';
    } else if (maxVertexTexUnits < 3) {
        gpuDenyReason = 'insufficient vertex texture units';
    } else if (maxTextureSize < 1024) {
        gpuDenyReason = 'small max texture size';
    } else if (!fboReady) {
        gpuDenyReason = 'RGBA32F framebuffer unsupported';
    }

    const gpuCapable = gpuDenyReason === '';
    const signature = `${tierInfo.tier}|${tierInfo.renderer || 'unknown'}`;

    return {
        tier: tierInfo.tier,
        renderer: tierInfo.renderer || '',
        vendor: tierInfo.vendor || '',
        tierReason: tierInfo.reason || '',
        isWebGL2,
        colorBufferFloat,
        floatBlend,
        timerQuery,
        maxVertexTexUnits,
        maxTextureSize,
        fboReady,
        gpuCapable,
        gpuDenyReason,
        signature,
    };
}

/** the workload smooths the map on the orbifold (workload.smooth a mode, the points folded) */
function smoothingOn(workload) {
    return !!(workload && workload.symmetryEnabled && workload.smooth && workload.smooth !== 'off');
}

/**
 * Estimate relative per-point cost multiplier for the current attractor/symmetry workload.
 */
export function computeWorkloadCost(workload = {}, useGPU = true) {
    let cost = 1.0;
    if (workload.symmetryEnabled) {
        const iterFactor = Math.max(1, (workload.symmetryMaxIter || 5) / 5);
        cost *= useGPU ? (1.35 * Math.sqrt(iterFactor)) : (1.85 * Math.sqrt(iterFactor));
    }
    // the crown of copies (AttractorCrown.js), with the points folded: on the GPU a draw of a
    // vertex for 4 points, about 0.11 ms per million points against 0.45 ms for the rest of a
    // batch; on the CPU the copies of the points near F's sides, about 14 % of a batch's time
    // (measured 2026-12-13, docs/symchaos_crown_plan.md)
    if (workload.useCrown && workload.symmetryEnabled) {
        cost *= useGPU ? 1.25 : 1.15;
    }
    // the smoothing on the orbifold (SmoothCopies.js): the map at 1.1 to 2 copies of a point
    // for widths 0.03 to 0.25 of F's radius, and the copies found by their sides; on the GPU
    // a batch of a million points took 0.73 to 0.89 ms against 0.63 to 0.67 without (wallpaper,
    // KLM and spherical presets, measured 2026-12-13, docs/symchaos_smooth_attractor_plan.md)
    // shortest folds every copy's image and walks to its nearest copy: a batch of a million
    // points 0.93 to 1.69 ms on the GPU, about twice mean's work on the CPU
    if (smoothingOn(workload)) {
        if (workload.smooth === 'shortest') cost *= useGPU ? 2.0 : 3.0;
        else cost *= useGPU ? 1.3 : 1.5;
    }
    const ps = Number(workload.pointSize) || 1;
    if (ps > 1.5) {
        cost *= Math.min(4.0, Math.pow(ps / 1.5, 1.5));
    }
    const bw = Number(workload.bufferWidth) || 1000;
    if (bw > 1000) {
        cost *= Math.min(3.0, Math.pow(bw / 1000, 1.2));
    }
    return Math.max(0.5, cost);
}

/**
 * Compute initial execution parameters (useGPU, batchSize, maxBatchCount, startIpf, maxIpf)
 * for an Auto or Auto (CPU 64-bit) run without changing target visual quality.
 *
 * Invariant: batchSize is anchored to the hardware tier (power-of-2) and is NEVER shrunk
 * below tier baseline by VSync-capped throughput readings — only workloadCost or sustained
 * severe stall penalties (>65 ms at 1 batch/frame) reduce batchSize.
 */
export function planAutoRun({
    caps,
    profile = null,
    mode = PERF_MODE_AUTO,
    workload = {},
    targetPoints = DEFAULT_TARGET_POINTS,
}) {
    const resolvedTarget = Math.max(MIN_TARGET_POINTS, Math.round(targetPoints || DEFAULT_TARGET_POINTS));
    const tier = caps?.tier || 'unknown';

    let useGPU = false;
    let engineReason = '';

    if (isCpuOnlyAutoMode(mode)) {
        useGPU = false;
        engineReason = 'CPU 64-bit (double precision)';
    } else if (!caps || !caps.gpuCapable) {
        useGPU = false;
        engineReason = caps?.gpuDenyReason || 'GPU unavailable';
    } else if (tier === 'software') {
        useGPU = false;
        engineReason = 'software WebGL renderer';
    } else if (profile && profile.gpuSlowFallback) {
        useGPU = false;
        engineReason = 'CPU faster on this device';
    } else {
        useGPU = true;
        engineReason = `${tier} GPU`;
    }

    const workloadCost = computeWorkloadCost(workload, useGPU);
    const tierCfg = useGPU
        ? (GPU_TIER_DEFAULTS[tier] || GPU_TIER_DEFAULTS.unknown)
        : (CPU_TIER_DEFAULTS[tier] || CPU_TIER_DEFAULTS.unknown);

    const minBatch = useGPU ? 16_384 : 4_096;
    const maxBatch = useGPU ? 262_144 : 32_768;
    const penalty = useGPU
        ? (profile?.gpuBatchPenalty || 1)
        : (profile?.cpuBatchPenalty || 1);

    // Anchor batchSize to tier baseline adjusted for workload & real stall penalties
    const tierBase = (tierCfg.batchSize * penalty) / Math.sqrt(workloadCost);
    let batchSize = snapPow2(tierBase, minBatch, maxBatch);

    // Allow verified fast hardware to promote batchSize UP (never down!)
    if (useGPU && penalty >= 1 && Number.isFinite(profile?.gpuComputePtsPerMs) && profile.gpuComputePtsPerMs > 0) {
        const effRate = profile.gpuComputePtsPerMs / workloadCost;
        // If a single 262k batch takes <= ~2.5 ms on GPU, promote to 262k for minimal draw overhead
        if (effRate * 2.5 >= 262_144) {
            batchSize = Math.max(batchSize, 262_144);
        }
    } else if (!useGPU && penalty >= 1 && Number.isFinite(profile?.cpuPtsPerMs) && profile.cpuPtsPerMs > 0) {
        const effRate = profile.cpuPtsPerMs / workloadCost;
        // If 32k points takes <= ~3 ms on CPU, promote to 32k
        if (effRate * 3.0 >= 32_768) {
            batchSize = Math.max(batchSize, 32_768);
        }
    }

    // Never pick a batchSize larger than targetPoints itself
    if (batchSize > resolvedTarget) {
        batchSize = Math.max(1024, resolvedTarget);
    }

    const maxBatchCount = Math.max(1, Math.ceil(resolvedTarget / batchSize));

    let steadyStartIpf = tierCfg.startIpf;
    if (useGPU && Number.isFinite(profile?.gpuComputePtsPerMs) && profile.gpuComputePtsPerMs > 0) {
        const estBatchMs = (batchSize * workloadCost) / profile.gpuComputePtsPerMs;
        if (estBatchMs > 0) {
            steadyStartIpf = Math.max(1, Math.min(tierCfg.maxIpf, Math.round(GPU_TARGET_MS / estBatchMs)));
        }
    } else if (!useGPU && Number.isFinite(profile?.cpuPtsPerMs) && profile.cpuPtsPerMs > 0) {
        const estBatchMs = (batchSize * workloadCost) / profile.cpuPtsPerMs;
        if (estBatchMs > 0) {
            steadyStartIpf = Math.max(1, Math.min(tierCfg.maxIpf, Math.floor(CPU_TARGET_MS / estBatchMs)));
        }
    } else if (penalty < 1) {
        steadyStartIpf = 1;
    }

    return {
        useGPU,
        engineReason,
        tier,
        batchSize,
        maxBatchCount,
        startIpf: Math.min(maxBatchCount, Math.max(1, steadyStartIpf)),
        maxIpf:   tierCfg.maxIpf,
        targetPoints: resolvedTarget,
        workloadCost,
    };
}

function getStorage(customStorage) {
    if (customStorage) return customStorage;
    try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (_) {
        return null;
    }
}

function loadSavedMode(storage) {
    try {
        if (!storage) return PERF_MODE_AUTO;
        const raw = storage.getItem(MODE_STORAGE_KEY);
        return raw ? normalizePerfMode(raw) : PERF_MODE_AUTO;
    } catch (_) {
        return PERF_MODE_AUTO;
    }
}

function saveMode(storage, mode) {
    try {
        if (storage) storage.setItem(MODE_STORAGE_KEY, mode);
    } catch (_) { /* ignore */ }
}

function loadSavedProfile(storage, signature) {
    try {
        if (!storage) return {};
        const raw = storage.getItem(PROFILE_STORAGE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.version !== PROFILE_VERSION || parsed.signature !== signature) {
            return {};
        }
        return parsed;
    } catch (_) {
        return {};
    }
}

function saveProfile(storage, signature, profile) {
    try {
        if (!storage) return;
        storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify({
            version:            PROFILE_VERSION,
            signature,
            gpuComputePtsPerMs: profile.gpuComputePtsPerMs || 0,
            cpuPtsPerMs:        profile.cpuPtsPerMs || 0,
            gpuBatchPenalty:    profile.gpuBatchPenalty || 1,
            cpuBatchPenalty:    profile.cpuBatchPenalty || 1,
            gpuSlowFallback:    !!profile.gpuSlowFallback,
        }));
    } catch (_) { /* ignore */ }
}

/**
 * Stateful closed-loop Auto Performance Controller attached to an IteratedAttractor instance.
 */
export function createAutoPerfController(options = {}) {
    const storage = getStorage(options.storage);
    const env = options.env || {};

    let mCaps = probeHardwareCapabilities(options.gl || null, env);
    let mMode = options.initialMode !== undefined ? normalizePerfMode(options.initialMode) : loadSavedMode(storage);
    let mQuality = normalizeQualityPreset(options.initialQuality || 'Preset');
    let mProfile = loadSavedProfile(storage, mCaps.signature);

    // Display VSync cadence baseline (16.7 ms for 60Hz; adapts to 120Hz or 30Hz webviews safely)
    let mBaseFrameMs = 16.7;

    // Per-run dynamic loop state (GPU-timer + VSync-aware AIMD controller)
    let mPlan = null;
    let mCurrentIpf = 1;
    let mCeilingIpf = 0; // 0 = no ceiling hit yet in this run
    let mGoodStreak = 0;
    let mRunFrameIndex = 0;
    let mLastFrameStart = 0;
    let mLastInteractionAt = 0;
    let mEmaMs = 0;
    let mEmaPtsPerMs = 0;
    let mRunWallPts = 0;
    let mRunWallMs = 0;
    let mLastCpuMs = 0;
    let mLastGpuMs = 0;
    let mLastGpuPerBatchMs = 0;
    let mGpuComputePtsPerMs = 0;
    let mCpuComputePtsPerMs = 0;
    let mStallStreak = 0;
    let mSlowGpuStreak = 0;
    let mPersistCounter = 0;

    function reProbe(gl) {
        mCaps = probeHardwareCapabilities(gl || null, env);
        mProfile = loadSavedProfile(storage, mCaps.signature);
        return mCaps;
    }

    function setMode(mode) {
        const next = normalizePerfMode(mode);
        mMode = next;
        saveMode(storage, next);
        return mMode;
    }

    function setQuality(quality) {
        mQuality = normalizeQualityPreset(quality);
        return mQuality;
    }

    function markInteraction(now = performance.now()) {
        mLastInteractionAt = now;
    }

    function beginRun({ workload = {}, presetTargetPoints = DEFAULT_TARGET_POINTS, now = performance.now() } = {}) {
        const targetPoints = resolveTargetPoints(mQuality, presetTargetPoints);
        const prevUseGPU = mPlan ? mPlan.useGPU : null;
        mPlan = planAutoRun({
            caps: mCaps,
            profile: mProfile,
            mode: mMode,
            workload,
            targetPoints,
        });
        mCurrentIpf = mPlan.startIpf;
        mCeilingIpf = 0;
        mGoodStreak = 0;
        mRunFrameIndex = 0;
        mLastFrameStart = 0;
        mStallStreak = 0;
        mSlowGpuStreak = 0;
        mEmaMs = 0;
        mEmaPtsPerMs = 0;
        mRunWallPts = 0;
        mRunWallMs = 0;
        mLastCpuMs = 0;
        mLastGpuMs = 0;
        mLastGpuPerBatchMs = 0;
        if (prevUseGPU !== null && prevUseGPU !== mPlan.useGPU) {
            mGpuComputePtsPerMs = 0;
            mCpuComputePtsPerMs = 0;
        }
        // Only clamp startIpf to 1 if an actual pointer gesture is actively in cooldown
        if (mLastInteractionAt > 0 && (now - mLastInteractionAt) < GESTURE_COOLDOWN_MS) {
            mCurrentIpf = 1;
        }
        return mPlan;
    }

    function getNextFrameSteps({ remainingBatches = 1, isInteracting = false, now = performance.now() } = {}) {
        const rem = Math.max(1, remainingBatches | 0);
        if (!mPlan) return 1;
        if (mRunFrameIndex === 0) return 1;
        if (isInteracting || (mLastInteractionAt > 0 && (now - mLastInteractionAt) < GESTURE_COOLDOWN_MS)) {
            return 1;
        }
        return Math.max(1, Math.min(rem, mCurrentIpf, mPlan.maxIpf));
    }

    /**
     * Feed non-blocking hardware GPU duration (from EXT_disjoint_timer_query_webgl2)
     * for a completed iterator updateHistogram() call.
     */
    function recordGpuTime({ gpuMs = 0, batchesDone = 1, batchSize = 0 } = {}) {
        if (!mPlan || !mPlan.useGPU) return;
        if (!Number.isFinite(gpuMs) || gpuMs <= 0 || batchesDone <= 0) return;
        const bs = batchSize || mPlan.batchSize || 0;
        if (bs <= 0) return;

        mLastGpuMs = gpuMs;
        const perBatch = gpuMs / batchesDone;
        mLastGpuPerBatchMs = mLastGpuPerBatchMs > 0
            ? (mLastGpuPerBatchMs * 0.6 + perBatch * 0.4)
            : perBatch;

        // If hardware GPU timing proves our soft ceiling still has plenty of GPU headroom,
        // clear any premature pre-timer VSync ceiling so the GPU can saturate cleanly.
        if (mCeilingIpf > 0 && (mLastGpuPerBatchMs * mCeilingIpf) < GPU_RAMP_UP_MS) {
            mCeilingIpf = 0;
        }

        const instComputePtsPerMs = (batchesDone * bs) / Math.max(0.05, gpuMs);
        mGpuComputePtsPerMs = mGpuComputePtsPerMs > 0
            ? (mGpuComputePtsPerMs * 0.7 + instComputePtsPerMs * 0.3)
            : instComputePtsPerMs;

        // Persist workload-normalized GPU compute speed so future runs pick optimal batchSize & startIpf immediately
        const normRate = mGpuComputePtsPerMs * (mPlan.workloadCost || 1);
        mProfile.gpuComputePtsPerMs = mProfile.gpuComputePtsPerMs > 0
            ? (mProfile.gpuComputePtsPerMs * 0.7 + normRate * 0.3)
            : normRate;
        mPersistCounter++;
        if (mPersistCounter >= 4) {
            mPersistCounter = 0;
            saveProfile(storage, mCaps.signature, mProfile);
        }
    }

    function recordFrame({
        batchesDone = 1,
        batchSize = 16384,
        cpuWorkMs = 0,
        gpuWorkMs = 0,
        now = performance.now(),
        hidden = false,
        throttled = false,
    } = {}) {
        const result = {
            shouldFallbackToCPU: false,
            nextIpf: mCurrentIpf,
        };
        if (!mPlan || batchesDone <= 0) return result;

        if (Number.isFinite(gpuWorkMs) && gpuWorkMs > 0 && mPlan.useGPU) {
            recordGpuTime({ gpuMs: gpuWorkMs, batchesDone, batchSize });
        }

        const frameIdxBefore = mRunFrameIndex;
        let wallMs = 0;
        if (mLastFrameStart > 0 && !hidden) {
            const dt = now - mLastFrameStart;
            if (dt > 0 && dt < MAX_VALID_GAP_MS) {
                wallMs = dt;
            }
        }
        mLastFrameStart = now;
        mRunFrameIndex++;

        if (hidden) return result;

        mLastCpuMs = Number.isFinite(cpuWorkMs) ? cpuWorkMs : 0;

        const hasWall = wallMs > 0;
        const effectiveMs = hasWall ? Math.max(cpuWorkMs, wallMs) : cpuWorkMs;
        if (!Number.isFinite(effectiveMs) || effectiveMs <= 0) return result;

        const hasGpuTimer = mPlan.useGPU && mLastGpuPerBatchMs > 0;
        const estGpuMs = hasGpuTimer ? (mLastGpuPerBatchMs * batchesDone) : 0;

        // Adapt baseline VSync cadence safely:
        //  - Fast decay downward when display delivers 60Hz/120Hz (<= 20 ms)
        //  - Only adapt upward toward 30Hz (28-38 ms) when compute is PROVEN light (via GPU timer)
        if (hasWall && wallMs >= 6 && wallMs <= 20) {
            mBaseFrameMs = mBaseFrameMs * 0.7 + wallMs * 0.3;
        } else if (hasWall && wallMs >= 26 && wallMs <= 38 && hasGpuTimer && estGpuMs <= 6.0 && cpuWorkMs <= 4.0) {
            mBaseFrameMs = mBaseFrameMs * 0.5 + wallMs * 0.5;
        }

        // Honest wall-clock frame-time & throughput telemetry
        // (GPU requires a real wall interval so async draw calls never inflate Frame 0)
        const canMeasureWall = !mPlan.useGPU || hasWall;
        if (canMeasureWall) {
            mEmaMs = (mEmaMs === 0) ? effectiveMs : (mEmaMs * 0.75 + effectiveMs * 0.25);
        }

        const ptsDone = batchesDone * batchSize;
        if (hasWall) {
            mRunWallPts += ptsDone;
            mRunWallMs += wallMs;
            const instWallPtsPerMs = ptsDone / Math.max(1.0, effectiveMs);
            mEmaPtsPerMs = (mEmaPtsPerMs === 0)
                ? instWallPtsPerMs
                : (mEmaPtsPerMs * 0.65 + instWallPtsPerMs * 0.35);
        } else if (!mPlan.useGPU && mRunFrameIndex >= 2 && cpuWorkMs > 0) {
            // CPU fallback on headless/unit tests without wall gap yet
            const instCpuPtsPerMs = ptsDone / Math.max(0.5, cpuWorkMs);
            mEmaPtsPerMs = (mEmaPtsPerMs === 0)
                ? instCpuPtsPerMs
                : (mEmaPtsPerMs * 0.65 + instCpuPtsPerMs * 0.35);
        }

        // Learn true synchronous CPU throughput (normalized by workloadCost) for CPU 64-bit planning
        if (!mPlan.useGPU && mRunFrameIndex >= 2 && !throttled && cpuWorkMs >= 0.25) {
            const instCpuCompute = ptsDone / cpuWorkMs;
            mCpuComputePtsPerMs = mCpuComputePtsPerMs > 0
                ? (mCpuComputePtsPerMs * 0.7 + instCpuCompute * 0.3)
                : instCpuCompute;
            const normCpu = mCpuComputePtsPerMs * (mPlan.workloadCost || 1);
            mProfile.cpuPtsPerMs = mProfile.cpuPtsPerMs > 0
                ? (mProfile.cpuPtsPerMs * 0.7 + normCpu * 0.3)
                : normCpu;
            mPersistCounter++;
            if (mPersistCounter >= 6) {
                mPersistCounter = 0;
                saveProfile(storage, mCaps.signature, mProfile);
            }
        }

        // Determine frame-budget status (step-down vs ramp-up)
        const isWarmupFrame = frameIdxBefore === 0;
        const isThrottledFrame = throttled || isWarmupFrame;

        const wallStepDown = Math.max(STEP_DOWN_ABOVE_MS, mBaseFrameMs * (hasGpuTimer ? 1.65 : 1.45));
        const wallRampUp   = Math.max(RAMP_UP_BELOW_MS,   mBaseFrameMs * 1.22);

        let overBudget = false;
        let hasHeadroom = false;
        let targetScale = 1.75;

        if (!mPlan.useGPU) {
            // CPU 64-bit: regulate primarily by exact synchronous cpuWorkMs so UI never janks
            overBudget = cpuWorkMs > CPU_STEP_DOWN_MS || (hasWall && wallMs > Math.max(36, mBaseFrameMs * 1.65));
            hasHeadroom = cpuWorkMs <= CPU_RAMP_UP_MS && (!hasWall || wallMs <= wallRampUp);
            if (cpuWorkMs > 0.2) {
                targetScale = Math.min(2.0, CPU_TARGET_MS / cpuWorkMs);
            }
        } else if (hasGpuTimer) {
            // GPU with hardware timer query: regulate directly against 9 ms GPU budget (immune to 30Hz/60Hz VSync)
            overBudget = estGpuMs > GPU_STEP_DOWN_MS
                || cpuWorkMs > STEP_DOWN_CPU_MS
                || (hasWall && wallMs > Math.max(42, wallStepDown));
            hasHeadroom = estGpuMs <= GPU_RAMP_UP_MS
                && cpuWorkMs <= RAMP_UP_MAX_CPU_MS
                && (!hasWall || wallMs <= Math.max(38, mBaseFrameMs * 1.25));
            if (estGpuMs > 0.1) {
                targetScale = Math.min(2.0, GPU_TARGET_MS / estGpuMs);
            }
        } else {
            // GPU without timer query (e.g. Firefox): VSync-aware wall-clock AIMD
            overBudget = (hasWall && wallMs > wallStepDown) || cpuWorkMs > STEP_DOWN_CPU_MS;
            hasHeadroom = hasWall && wallMs <= wallRampUp && cpuWorkMs <= RAMP_UP_MAX_CPU_MS;
        }

        if (overBudget) {
            mGoodStreak = 0;
            if (mCurrentIpf > 1) {
                const prevCap = Math.max(1, mCurrentIpf - 1);
                mCeilingIpf = mCeilingIpf > 0 ? Math.min(mCeilingIpf, prevCap) : prevCap;
            }
            let ratio;
            if (!mPlan.useGPU && cpuWorkMs > CPU_STEP_DOWN_MS) {
                ratio = CPU_TARGET_MS / cpuWorkMs;
            } else if (hasGpuTimer && estGpuMs > GPU_STEP_DOWN_MS) {
                ratio = GPU_TARGET_MS / estGpuMs;
            } else {
                const worst = Math.max(effectiveMs, cpuWorkMs);
                ratio = TARGET_FRAME_MS / worst;
            }
            const scaled = Math.max(1, Math.floor(mCurrentIpf * ratio));
            mCurrentIpf = mCeilingIpf > 0 ? Math.min(mCeilingIpf, scaled) : scaled;
        } else if (!isThrottledFrame && hasHeadroom && batchesDone >= mCurrentIpf) {
            // Only ramp up when we actually ran the planned batch count (never ramp during 1-batch throttling!)
            mGoodStreak++;
            if (mCeilingIpf === 0) {
                const desired = Math.max(mCurrentIpf + 1, Math.round(mCurrentIpf * Math.max(1.25, targetScale)));
                mCurrentIpf = Math.min(mPlan.maxIpf, desired);
            } else if (mCurrentIpf < mCeilingIpf) {
                mCurrentIpf = Math.min(mCeilingIpf, mCurrentIpf + 1);
            } else if (mGoodStreak >= 6 && mCurrentIpf < mPlan.maxIpf) {
                mGoodStreak = 0;
                mCeilingIpf = 0;
                mCurrentIpf = Math.min(mPlan.maxIpf, mCurrentIpf + 1);
            }
        } else if (!isThrottledFrame) {
            mGoodStreak = 0;
        }

        // Track sustained severe stalls even at 1 batch/frame -> reduce batchSize on next run
        const severeFrameMs = hasGpuTimer ? Math.max(estGpuMs, cpuWorkMs) : effectiveMs;
        if (mRunFrameIndex >= 2 && mCurrentIpf === 1 && severeFrameMs > SEVERE_STALL_MS) {
            mStallStreak++;
            if (mStallStreak >= 3) {
                mStallStreak = 0;
                if (mPlan.useGPU) {
                    mProfile.gpuBatchPenalty = Math.max(0.125, (mProfile.gpuBatchPenalty || 1) * 0.5);
                } else {
                    mProfile.cpuBatchPenalty = Math.max(0.25, (mProfile.cpuBatchPenalty || 1) * 0.5);
                }
                saveProfile(storage, mCaps.signature, mProfile);
            }
        } else {
            mStallStreak = 0;
        }

        // Detect pathologically slow masked GPU (e.g. privacy-masked software rasterizer):
        // ONLY count frames that are genuinely slow (> 40 ms), never fast VSync frames.
        const slowCheckMs = hasGpuTimer ? Math.max(estGpuMs, effectiveMs) : effectiveMs;
        const slowInstPtsPerMs = ptsDone / Math.max(1.0, slowCheckMs);
        if (mMode === PERF_MODE_AUTO && mPlan.useGPU && mRunFrameIndex >= 3
            && slowCheckMs >= SLOW_GPU_MIN_MS && slowInstPtsPerMs < SLOW_GPU_PTS_PER_MS) {
            mSlowGpuStreak++;
            if (mSlowGpuStreak >= 4) {
                mSlowGpuStreak = 0;
                mProfile.gpuSlowFallback = true;
                saveProfile(storage, mCaps.signature, mProfile);
                result.shouldFallbackToCPU = true;
            }
        } else {
            mSlowGpuStreak = 0;
        }

        result.nextIpf = mCurrentIpf;
        return result;
    }

    function resetProfile() {
        mProfile = {};
        mBaseFrameMs = 16.7;
        mEmaMs = 0;
        mEmaPtsPerMs = 0;
        mRunWallPts = 0;
        mRunWallMs = 0;
        mLastCpuMs = 0;
        mLastGpuMs = 0;
        mLastGpuPerBatchMs = 0;
        mGpuComputePtsPerMs = 0;
        mCpuComputePtsPerMs = 0;
        mStallStreak = 0;
        mSlowGpuStreak = 0;
        try {
            if (storage) storage.removeItem(PROFILE_STORAGE_KEY);
        } catch (_) { /* ignore */ }
    }

    function getTelemetry() {
        const useGPU = mPlan ? mPlan.useGPU : (mMode === PERF_MODE_AUTO && mCaps.gpuCapable && mCaps.tier !== 'software');
        const engineLabel = useGPU
            ? `GPU (${mCaps.tier})`
            : (isCpuOnlyAutoMode(mMode) ? 'CPU 64-bit' : 'CPU');
        const wallPtsPerSec = (mRunWallMs > 0 && mRunWallPts > 0)
            ? (mRunWallPts / mRunWallMs) * 1000
            : (mEmaPtsPerMs * 1000);
        const computePtsPerSec = useGPU
            ? (mGpuComputePtsPerMs * 1000)
            : (mCpuComputePtsPerMs * 1000);
        return {
            mode:             mMode,
            quality:          mQuality,
            tier:             mCaps.tier,
            gpuCapable:       mCaps.gpuCapable,
            useGPU,
            engineLabel,
            engineReason:     mPlan?.engineReason || mCaps.gpuDenyReason || mCaps.tier,
            batchSize:        mPlan?.batchSize || 0,
            maxBatchCount:    mPlan?.maxBatchCount || 0,
            iterPerFrame:     mCurrentIpf,
            targetPoints:     mPlan?.targetPoints || 0,
            emaMs:            mEmaMs,
            ptsPerSec:        wallPtsPerSec,
            computePtsPerSec,
            lastGpuMs:        mLastGpuMs,
            lastCpuMs:        mLastCpuMs,
            hasGpuTimer:      mCaps.timerQuery && mLastGpuPerBatchMs > 0,
        };
    }

    return {
        reProbe,
        getCapabilities: () => mCaps,
        getMode:         () => mMode,
        setMode,
        getQuality:      () => mQuality,
        setQuality,
        markInteraction,
        beginRun,
        getNextFrameSteps,
        recordGpuTime,
        recordFrame,
        resetProfile,
        getTelemetry,
    };
}
