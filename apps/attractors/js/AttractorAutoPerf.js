//
//  AttractorAutoPerf.js
//
//  Automatic hardware-adaptive iteration performance controller for SymChaos.
//
//  Separates final visual quality (targetPoints = batchSize * maxBatchCount)
//  from execution strategy (useGPU, batchSize, maxBatchCount, iterPerFrame):
//   - 'auto':            Auto-selects GPU vs CPU + batchSize + maxBatchCount + live iterPerFrame
//   - 'auto (CPU 64-bit)': Forces double-precision Float64 CPU iteration while auto-tuning
//                          batchSize, maxBatchCount, and live iterPerFrame
//   - 'manual':          Passes through explicit user/preset settings unchanged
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
const PROFILE_VERSION = 1;

// Frame-budget constants (VSync-aware for 60Hz+ displays, strictly below RenderQuality's 45 ms scaler)
const TARGET_FRAME_MS       = 16;
const RAMP_UP_BELOW_MS      = 19.5; // Hitting 60+ FPS VSync with headroom
const RAMP_UP_MAX_CPU_MS    = 11;
const STEP_DOWN_ABOVE_MS    = 24;   // Missed 60Hz VSync frame -> back off immediately
const STEP_DOWN_CPU_MS      = 15;
const SEVERE_STALL_MS       = 65;
const MAX_VALID_GAP_MS      = 250;
const GESTURE_COOLDOWN_MS   = 140;
const SLOW_GPU_PTS_PER_MS   = 150;
const MIN_TARGET_POINTS     = 500_000;
const DEFAULT_TARGET_POINTS = 10_000_000;

const GPU_TIER_DEFAULTS = {
    discrete:   { batchSize: 131_072, startIpf: 2, maxIpf: 32 },
    unknown:    { batchSize:  65_536, startIpf: 1, maxIpf: 24 },
    integrated: { batchSize:  65_536, startIpf: 1, maxIpf: 16 },
    mobile:     { batchSize:  32_768, startIpf: 1, maxIpf:  8 },
    software:   { batchSize:  16_384, startIpf: 1, maxIpf:  4 },
};

const CPU_TIER_DEFAULTS = {
    discrete:   { batchSize: 16_384, startIpf: 1, maxIpf: 12 },
    unknown:    { batchSize: 16_384, startIpf: 1, maxIpf: 10 },
    integrated: { batchSize: 16_384, startIpf: 1, maxIpf:  8 },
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

function roundToMultiple(val, step, minVal, maxVal) {
    const clamped = Math.max(minVal, Math.min(maxVal, val));
    return Math.max(minVal, Math.min(maxVal, Math.round(clamped / step) * step));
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
        maxVertexTexUnits,
        maxTextureSize,
        fboReady,
        gpuCapable,
        gpuDenyReason,
        signature,
    };
}

/**
 * Estimate relative per-point cost multiplier for the current attractor/symmetry workload.
 */
export function computeWorkloadCost(workload = {}, useGPU = true) {
    let cost = 1.0;
    if (workload.symmetryEnabled) {
        const iterFactor = Math.max(1, (workload.symmetryMaxIter || 5) / 5);
        cost *= useGPU ? (1.35 * Math.sqrt(iterFactor)) : (2.1 * iterFactor);
    }
    if (useGPU && workload.useCrown) {
        cost *= 2.2;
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
 * Compute initial execution parameters (useGPU, batchSize, maxBatchCount, iterPerFrame)
 * for an Auto or Auto (CPU 64-bit) run without changing target visual quality.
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

    const minBatch = useGPU ? 8_192 : 4_096;
    const maxBatch = useGPU ? 262_144 : 65_536;
    const roundStep = useGPU ? 4_096 : 1_024;
    const penalty = useGPU
        ? (profile?.gpuBatchPenalty || 1)
        : (profile?.cpuBatchPenalty || 1);

    const learnedPtsPerMs = useGPU ? profile?.gpuPtsPerMs : profile?.cpuPtsPerMs;

    let batchSize;
    if (Number.isFinite(learnedPtsPerMs) && learnedPtsPerMs > 0) {
        // Aim for ~5 ms per single batch so preview frame 0 stays snappy and iterPerFrame scales cleanly
        const ideal = (learnedPtsPerMs * 5.0 * penalty) / Math.sqrt(workloadCost);
        batchSize = roundToMultiple(ideal, roundStep, minBatch, maxBatch);
    } else {
        const base = (tierCfg.batchSize * penalty) / Math.sqrt(workloadCost);
        batchSize = roundToMultiple(base, roundStep, minBatch, maxBatch);
    }

    // Never pick a batchSize larger than targetPoints itself
    if (batchSize > resolvedTarget) {
        batchSize = Math.max(1024, resolvedTarget);
    }

    const maxBatchCount = Math.max(1, Math.ceil(resolvedTarget / batchSize));

    let steadyStartIpf = tierCfg.startIpf;
    if (Number.isFinite(learnedPtsPerMs) && learnedPtsPerMs > 0) {
        const estBatchMs = (batchSize * Math.sqrt(workloadCost)) / learnedPtsPerMs;
        if (estBatchMs > 0) {
            steadyStartIpf = Math.max(1, Math.min(tierCfg.maxIpf, Math.round((TARGET_FRAME_MS * 0.7) / estBatchMs)));
        }
    }

    return {
        useGPU,
        engineReason,
        tier,
        batchSize,
        maxBatchCount,
        startIpf: Math.min(maxBatchCount, steadyStartIpf),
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
            version: PROFILE_VERSION,
            signature,
            gpuPtsPerMs:     profile.gpuPtsPerMs || 0,
            cpuPtsPerMs:     profile.cpuPtsPerMs || 0,
            gpuBatchPenalty: profile.gpuBatchPenalty || 1,
            cpuBatchPenalty: profile.cpuBatchPenalty || 1,
            gpuSlowFallback: !!profile.gpuSlowFallback,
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

    // Per-run dynamic loop state (VSync-aware AIMD controller)
    let mPlan = null;
    let mCurrentIpf = 1;
    let mCeilingIpf = 0; // 0 = no ceiling hit yet in this run
    let mGoodStreak = 0;
    let mRunFrameIndex = 0;
    let mLastFrameStart = 0;
    let mLastInteractionAt = 0;
    let mEmaMs = 0;
    let mEmaPtsPerMs = 0;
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
        // Treat freshly triggered restart as interactive for frame 0 instant preview
        if (now - mLastInteractionAt < GESTURE_COOLDOWN_MS) {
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

    function recordFrame({
        batchesDone = 1,
        batchSize = 16384,
        cpuWorkMs = 0,
        now = performance.now(),
        hidden = false,
    } = {}) {
        const result = {
            shouldFallbackToCPU: false,
            nextIpf: mCurrentIpf,
        };
        if (!mPlan || batchesDone <= 0) return result;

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

        const hasWall = wallMs > 0;
        const effectiveMs = hasWall ? Math.max(cpuWorkMs, wallMs) : cpuWorkMs;
        if (!Number.isFinite(effectiveMs) || effectiveMs <= 0) return result;

        // Smooth frame-time EMA (only when we have a real wall interval or synchronous CPU timing)
        const canMeasure = !mPlan.useGPU || hasWall;
        if (canMeasure) {
            mEmaMs = (mEmaMs === 0) ? effectiveMs : (mEmaMs * 0.75 + effectiveMs * 0.25);
        }

        const ptsDone = batchesDone * batchSize;
        const denomMs = mPlan.useGPU ? Math.max(4.0, effectiveMs) : Math.max(0.5, effectiveMs);
        const instPtsPerMs = ptsDone / denomMs;
        if (mRunFrameIndex >= 2 && canMeasure) {
            mEmaPtsPerMs = (mEmaPtsPerMs === 0) ? instPtsPerMs : (mEmaPtsPerMs * 0.75 + instPtsPerMs * 0.25);
        }

        // VSync-aware AIMD frame-budget control:
        //  - Back off immediately when wall-clock frame time exceeds 24 ms or CPU exceeds 15 ms,
        //    locking a soft ceiling to prevent 60Hz oscillation.
        //  - Ramp up smoothly while locked at 60+ FPS (effectiveMs <= 19.5 ms and cpuWorkMs <= 11 ms).
        if (effectiveMs > STEP_DOWN_ABOVE_MS || cpuWorkMs > STEP_DOWN_CPU_MS) {
            mGoodStreak = 0;
            const worst = Math.max(effectiveMs, cpuWorkMs);
            if (mCurrentIpf > 1) {
                const prevCap = Math.max(1, mCurrentIpf - 1);
                mCeilingIpf = mCeilingIpf > 0 ? Math.min(mCeilingIpf, prevCap) : prevCap;
            }
            const scaled = Math.max(1, Math.floor(mCurrentIpf * (TARGET_FRAME_MS / worst)));
            mCurrentIpf = mCeilingIpf > 0 ? Math.min(mCeilingIpf, scaled) : scaled;
        } else if (mRunFrameIndex >= 2 && effectiveMs <= RAMP_UP_BELOW_MS && cpuWorkMs <= RAMP_UP_MAX_CPU_MS) {
            mGoodStreak++;
            if (mCeilingIpf === 0) {
                // Slow-start phase: ramp quickly to saturate the 60 FPS frame budget
                mCurrentIpf = Math.min(mPlan.maxIpf, Math.max(mCurrentIpf + 1, Math.round(mCurrentIpf * 1.5)));
            } else if (mCurrentIpf < mCeilingIpf) {
                mCurrentIpf = Math.min(mCeilingIpf, mCurrentIpf + 1);
            } else if (mGoodStreak >= 6 && mCurrentIpf < mPlan.maxIpf) {
                // Gently probe +1 above previous ceiling after 6 clean 60 FPS frames
                mGoodStreak = 0;
                mCeilingIpf = 0;
                mCurrentIpf = Math.min(mPlan.maxIpf, mCurrentIpf + 1);
            }
        } else {
            mGoodStreak = 0;
        }

        // Track sustained severe stalls even at 1 batch/frame -> reduce batchSize on next run
        if (mRunFrameIndex >= 2 && mCurrentIpf === 1 && effectiveMs > SEVERE_STALL_MS) {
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

        // Detect pathologically slow masked GPU (e.g. privacy-masked software rasterizer)
        if (mMode === PERF_MODE_AUTO && mPlan.useGPU && mRunFrameIndex >= 3 && instPtsPerMs < SLOW_GPU_PTS_PER_MS) {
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

        // Periodically persist learned steady-state throughput for instant tuning on future loads
        if (mRunFrameIndex >= 3 && canMeasure && mEmaPtsPerMs > 0) {
            const key = mPlan.useGPU ? 'gpuPtsPerMs' : 'cpuPtsPerMs';
            mProfile[key] = mProfile[key]
                ? (mProfile[key] * 0.7 + mEmaPtsPerMs * 0.3)
                : mEmaPtsPerMs;
            mPersistCounter++;
            if (mPersistCounter >= 8) {
                mPersistCounter = 0;
                saveProfile(storage, mCaps.signature, mProfile);
            }
        }

        result.nextIpf = mCurrentIpf;
        return result;
    }

    function resetProfile() {
        mProfile = {};
        mEmaMs = 0;
        mEmaPtsPerMs = 0;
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
        return {
            mode:          mMode,
            quality:       mQuality,
            tier:          mCaps.tier,
            gpuCapable:    mCaps.gpuCapable,
            useGPU,
            engineLabel,
            engineReason:  mPlan?.engineReason || mCaps.gpuDenyReason || mCaps.tier,
            batchSize:     mPlan?.batchSize || 0,
            maxBatchCount: mPlan?.maxBatchCount || 0,
            iterPerFrame:  mCurrentIpf,
            targetPoints:  mPlan?.targetPoints || 0,
            emaMs:         mEmaMs,
            ptsPerSec:     mEmaPtsPerMs * 1000,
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
        recordFrame,
        resetProfile,
        getTelemetry,
    };
}
