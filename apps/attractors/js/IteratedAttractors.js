import {
    EventDispatcher,
    createDoubleFBO,
    AttractorsFactory,
    AttPrograms,
    ParamFloat,
    ParamBool,
    ParamObj,
    ParamGroup,
    ParamFunc,
    ParamInt,
    ParamChoice,
    ParamString,
    ParamColor,
    UndoStack,
    createParamValueUndo,
    getParamValues,
    setParamValues,
    TORADIANS,
    cDiv,
    cMul,
    cAdd,
    cSub,
    cPolar,
    cAbs,
    cArg,
    IteratorCPU,
    IteratorGPU,
    ParamsAnimator,
    printBufferData,
    DataPacking,
    PointShapes,
    ColoringTypes,
    upgradeAttractorParams,
    createAttractorTransformTool,
    makePatternData,
    PERF_MODE_AUTO,
    PERF_MODE_AUTO_CPU,
    PERF_MODE_MANUAL,
    PERF_MODES,
    QUALITY_PRESETS,
    isAutoPerfMode,
    isCpuOnlyAutoMode,
    normalizePerfMode,
    normalizeQualityPreset,
    resolveTargetPoints,
    createAutoPerfController,
    normalizeGroupTransform,
    composeBoxWithGroupTransform,
    worldBoxToLocalBox,
    convertLegacyAttTransToGroup,
    isVisualSymmetryEnabled,
    computeAutoPatternBox,
    COLOR_RULE_OFF,
    COLOR_RULES,
    MAX_LAYERS,
    COLOR_MAX_LAST_FOLDS,
    COLOR_SYMMETRY_DEFAULTS,
    COLOR_COLORING_DEFAULTS,
    colorRuleOf,
    cosetsIndex,
    placementOf,
    createAttractorColorSym,
    withColorDefaults,
    upgradeClassColoringPatch,
    normalizeClassMask,
    defaultClassPaletteParams,
    inksOf,
    normalizePaperColor,
    paperColorRGBA,
    ColorTiles,
    makeSubgroupChooser,
    layerGrid,
    layerUniforms,
    densityToneUniforms,
    DENSITY_COLORINGS,
    DENSITY_COLORING_PALETTE,
    DENSITY_INKS,
    DENSITY_INKS_OFF,
    DENSITY_INKS_MIX,
    fieldSpecFromDensityLayers,
    fieldSpecFromBufferComponent,
    createAttractorCrown,
    crownFilterReach,
    CROWN_DEFAULT_FILTER_REACH,
    SMOOTH_OFF,
    SMOOTH_MODES,
    SMOOTH_MIN_WIDTH,
    SMOOTH_MAX_WIDTH,
    SMOOTH_DEFAULT_WIDTH,
    smoothModeOf,
    smoothWidthOf,
    makeSmoothPlan,
} from './modules.js';

const MYNAME = 'IteratedAttractor';
const DEBUG = false;

const ICON_UNDO = new URL('../../../lib/symhublib/ui/res/btn_undo.svg', import.meta.url).pathname;
const ICON_REDO = new URL('../../../lib/symhublib/ui/res/btn_redo.svg', import.meta.url).pathname;

const MAX_HISTORY = 40;
const STARRED_STORAGE_KEY = 'symchaos_starred_v1';

// the keys of the coloring that change the picture only (no restart); the colouring of the
// classes is of the picture too (DensityLayers.js), and so are its inks and their paper
const TONE_KEYS = new Set(['gamma', 'contrast', 'brightness', 'saturation', 'dynamicRange', 'invert',
                           'classColoring', 'classPalette', 'classMask', 'classColors', 'classInks', 'paperColor']);
// those of them that colour the classes
const CLASS_COLOR_KEYS = new Set(['classColoring', 'classPalette', 'classMask', 'classColors', 'classInks', 'paperColor']);
// the keys of the symmetry that change the chooser's lists only (no restart)
const SYMMETRY_LIST_KEYS = new Set(['maxIndex']);

// the map made smooth on the orbifold (grouplib SmoothCopies.js,
// docs/symchaos_smooth_attractor_plan.md): off, or how the copies of a point near the paired
// sides of F are mixed, and the width of the band as a part of F's radius. A document
// without the keys is smoothing off.
export const SMOOTH_DEFAULTS = Object.freeze({ smooth: SMOOTH_OFF, smoothWidth: SMOOTH_DEFAULT_WIDTH });

/** the values of a document with the smoothing's keys it lacks set to their defaults */
export function withSmoothDefaults(values) {
    if (!values || typeof values !== 'object') return values;
    const sym = (values.symmetry && typeof values.symmetry === 'object') ? values.symmetry : {};
    return {
        ...values,
        symmetry: {
            ...sym,
            smooth:      smoothModeOf(sym.smooth ?? SMOOTH_DEFAULTS.smooth),
            smoothWidth: smoothWidthOf(sym.smoothWidth ?? SMOOTH_DEFAULTS.smoothWidth),
        },
    };
}

const TONE_PRESETS = {
    default: {
        gamma: 2.2, contrast: 1.0, brightness: 0.3, saturation: 0.8, dynamicRange: 0.1, invert: false,
    },
    highContrast: {
        gamma: 2.0, contrast: 1.8, brightness: 0.25, saturation: 1.1, dynamicRange: 0.12, invert: false,
    },
    softPastel: {
        gamma: 2.4, contrast: 0.75, brightness: 0.45, saturation: 0.55, dynamicRange: 0.18, invert: false,
    },
    darkGlow: {
        gamma: 2.2, contrast: 1.4, brightness: 0.35, saturation: 1.15, dynamicRange: 0.14, invert: true,
    },
};

const ITER_UNDO_KEYS_BASE = [
    'bufferWidth', 'accumulate', 'startCount', 'seed',
    'cloudCenterX', 'cloudCenterY', 'cloudSizeX', 'cloudSizeY',
    'accumThreshold',
];
const ITER_UNDO_KEYS_MANUAL = [
    ...ITER_UNDO_KEYS_BASE,
    'useGPU', 'iterPerFrame', 'batchSize', 'maxBatchCount',
];

function formatPointCount(n) {
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
    return String(Math.round(n));
}

function summarizeAttParams(attType, paramsObj) {
    if (!paramsObj || typeof paramsObj !== 'object') return attType;
    const nums = Object.entries(paramsObj)
        .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
        .slice(0, 4)
        .map(([k, v]) => `${k}=${v.toFixed(2)}`);
    return nums.length ? `${attType} (${nums.join(', ')})` : attType;
}

function clonePlain(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function loadStarredStorage() {
    try {
        if (typeof localStorage === 'undefined') return [];
        const raw = localStorage.getItem(STARRED_STORAGE_KEY);
        if (!raw) return [];
        const arr = JSON.parse(raw);
        return Array.isArray(arr) ? arr.filter(x => x && x.attType && x.params) : [];
    } catch (_) {
        return [];
    }
}

function saveStarredStorage(list) {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(STARRED_STORAGE_KEY, JSON.stringify(list.slice(0, 50)));
    } catch (_) { /* ignore storage quota errors */ }
}

function IteratedAttractor() {

    const mEventDispatcher = new EventDispatcher();
    const mListeners = new Set();
    const mFlushers = new Set();

    let mOwn = 0;
    let mLoading = 0;
    let mSyncingRun = false;
    let mPendingUndoLabel = null;

    function own(fn) {
        mOwn++;
        try { return fn(); } finally { mOwn--; }
    }

    // for an attractor that steps in the group's coordinates: is a change of its parameters the
    // user's (no load, no undo, not the engine's own)
    const ATT_GROUP_OPTIONS = { userEdit: () => mOwn === 0 && mLoading === 0 };
    const ATT_GROUP_OPTIONS_CANONICAL = { ...ATT_GROUP_OPTIONS, canonical: true };

    function addEventListener(evtType, listener) {
        if (DEBUG) console.log(`${MYNAME}.addEventListener()`, evtType);
        mEventDispatcher.addEventListener(evtType, listener);
    }

    function removeEventListener(evtType, listener) {
        mEventDispatcher.removeEventListener(evtType, listener);
    }

    function emitEvent(evt) {
        mEventDispatcher.dispatchEvent(evt);
    }

    function addListener(fn) { mListeners.add(fn); }
    function removeListener(fn) { mListeners.delete(fn); }

    function notifyUI(info = {}) {
        for (const fn of mListeners) {
            try { fn(info); } catch (_) { /* ignore */ }
        }
    }

    // ── Unified Undo/Redo Hub ────────────────────────────────────────────────

    const mUndoStack = UndoStack({
        onChange: () => {
            mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself });
            notifyUI({ reason: 'undo' });
        },
    });
    let mParamUndo = null;

    function flushAllUndo() {
        for (const fn of mFlushers) {
            try { fn(); } catch (_) { /* ignore */ }
        }
    }

    function pushUndo(entry) {
        return mUndoStack.push(entry);
    }

    function undo() {
        flushAllUndo();
        return mUndoStack.undo();
    }

    function redo() {
        flushAllUndo();
        return mUndoStack.redo();
    }

    function getToolboxCommands() {
        return [
            {
                name:     'undo',
                icon:     ICON_UNDO,
                title:    'undo (Ctrl+Z)',
                getTitle: () => {
                    const lbl = mUndoStack.undoLabel();
                    return lbl ? `undo: ${lbl} (Ctrl+Z)` : 'undo (Ctrl+Z)';
                },
                action:   () => undo(),
                enabled:  () => mUndoStack.canUndo(),
            },
            {
                name:     'redo',
                icon:     ICON_REDO,
                title:    'redo (Ctrl+Y)',
                getTitle: () => {
                    const lbl = mUndoStack.redoLabel();
                    return lbl ? `redo: ${lbl} (Ctrl+Y)` : 'redo (Ctrl+Y)';
                },
                action:   () => redo(),
                enabled:  () => mUndoStack.canRedo(),
            },
        ];
    }

    // ── Configuration State ──────────────────────────────────────────────────

    const mConfig = {
        iterations: {
            perfMode:       PERF_MODE_AUTO,
            quality:        'Preset',
            useGPU:         false,
            isRunning:      true,
            accumulate:     true,
            startCount:     15,
            seed:           12345,
            cloudCenterX:   0.0,
            cloudCenterY:   0.0,
            cloudSizeX:     2.0,
            cloudSizeY:     2.0,
            batchSize:      100000,
            iterPerFrame:   1,
            maxBatchCount:  100,
            avgDist:        0,
            batchCount:     0,
            accumThreshold: 1000,
            printTime:      false,
        },
        attTrans: {
            autoFitBox: true,
            absolute:   true,
            centerX:    0,
            centerY:    0,
            scale:      1,
            angle:      0,
        },
        bufTrans: {
            centerX:     0,
            centerY:     0,
            scale:       1,
            angle:       0,
            transScale:  [1, 0],
            transCenter: [0, 1],
        },
        coloring: {
            gamma:        2.2,
            contrast:     1,
            brightness:   0.3,
            saturation:   0.8,
            dynamicRange: 0.1,
            invert:       false,
            coloringType: ColoringTypes.getDefault(),
            colorSpeed:   1,
            colorPhase:   0,
            pointSize:    1,
            colorSign:    1.0,
            jitter:       1.25,
            pointsAA:     false,
            pointShape:   PointShapes.getDefault(),
            // the colours of the classes with colour symmetry: a colour per class, or the
            // points' colours turned by c/n (DensityLayers.js); the colours set by hand,
            // colour symmetry: palette (ColorTiles) or hue shift; per-colour visibility mask;
            // inks: off (the tone), mix, print or light (docs/symchaos_inks_plan.md)
            classColoring: COLOR_COLORING_DEFAULTS.classColoring,
            classMask:     COLOR_COLORING_DEFAULTS.classMask,
            classInks:     COLOR_COLORING_DEFAULTS.classInks,
            paperColor:    COLOR_COLORING_DEFAULTS.paperColor,
        },
        symmetry: {
            enabled:        false,
            maxIter:        5,
            // the crown of copies (AttractorCrown.js), on unless turned off: a new key, so the
            // documents saved before it (useCrown false, with a shell) open with it on
            crown:          true,
            // colour symmetry (AttractorColorSym.js): the rule, how far the chooser lists the
            // subgroups, the subgroup's coset permutations
            colorRule:      COLOR_SYMMETRY_DEFAULTS.colorRule,
            maxIndex:       COLOR_SYMMETRY_DEFAULTS.maxIndex,
            cosets:         COLOR_SYMMETRY_DEFAULTS.cosets,
            // the placement of the subgroup (the class of F, plan 17), and the colouring by
            // the orbits of the subgroup instead of its cosets
            permIndex:      COLOR_SYMMETRY_DEFAULTS.permIndex,
            useOrbit:       COLOR_SYMMETRY_DEFAULTS.useOrbit,
            // the folds the rule 'last fold' looks back (plan 18): 1, the last one
            lastFolds:      COLOR_SYMMETRY_DEFAULTS.lastFolds,
            // the smoothing on the orbifold: the mix of the copies, the band's width
            smooth:         SMOOTH_DEFAULTS.smooth,
            smoothWidth:    SMOOTH_DEFAULTS.smoothWidth,
        },
        state: {
            histogram:         null,
            layers:            null,   // the grid of the histogram's cells (AttractorColorSym.layerGrid)
            group:             null,
            attType:           null,
            attractor:         null,
            attCreator:        null,
            attAnimator:       null,
            renderedBuffer:    null,
            bufferWidth:       1000,
            oldBufferWidth:    0,
            needToClear:       true,
            needToRender:      true,
            singleStepPending: false,
            totalCount:        0,
        },
    };

    let mParams = null;
    let myself = null;
    let mGL = null;

    let mIteratorGPU = null;
    let mIteratorCPU = null;
    let mIterator = null;
    // colour symmetry: the class of the points (AttractorColorSym.js), and its status line
    const mColorSym = createAttractorColorSym();
    const mColorStatus = { status: COLOR_RULE_OFF };
    // its state of the last restart (null: the plain fold): the class table of the cells
    let mColorState = null;
    // Optional Phase 5 visual-style delegation to VisualizationField
    let mGetColorStyle = null;
    let mOnColorStateChange = null;
    // what the panel was told of it last: the status, the count of the classes, the rule
    const mColorShown = { status: COLOR_RULE_OFF, n: 0, rule: COLOR_RULE_OFF };
    // shared ColorTiles palette (built-in & user palettes, randomize, copy/paste, per-slot alpha & mask eyes)
    const mColorTiles = ColorTiles({
        defaultPalette: 'spectrum',
        saveCount:      false,
        getAlpha:       () => 1.0,
        getColorMask:   () => mConfig.coloring.classMask,
        mask: {
            get: () => mConfig.coloring.classMask,
            set: (text) => setClassMask(text),
        },
        extraMenuItems: () => {
            const n = mColorState ? mColorState.n : 0;
            if (n !== 2) return [];
            return [{
                label:  'Black and white on grey',
                title:  'class 0 black and class 1 white, as inks that mix on a grey paper',
                action: () => setInksBlackWhite(),
            }];
        },
        onChange: (final = true) => {
            if (final !== false) recordParamChange();
            onRerender();
            notifyUI({ reason: 'classColors' });
        },
    });
    // the crown of copies (AttractorCrown.js), and how far the filters of the layers that show
    // the pattern read beyond a texel (the last render's visualization layers)
    const mCrown = createAttractorCrown();
    let mCrownFilter = CROWN_DEFAULT_FILTER_REACH;
    // the smoothing of the map on the orbifold of the last restart (SmoothCopies.js), null: off
    let mSmoothPlan = null;
    // the renderer's table of subgroups (setGroupTables) and the chooser of the subgroup
    let mGroupTables = null;
    let mChooser = null;
    let mMaxTextureSize = 16384;
    let mAutoPerf = null;
    let mPresetTargetPoints = 10_000_000;
    let mPointerHeld = false;
    let mPointerBound = false;
    let mNeedsFullRestartAfterDrag = false;
    let mSteppedThisFrame = false;

    // Auto-fit pattern box & group-relative transform state
    let mGroupTransform = { translationX: 0, translationY: 0, rotation: 0, scale: 1 };
    let mCanonicalGroup = null;
    // the group syncAttractorGroup last gave the attractor
    let mAttractorGroupSent = undefined;
    let mCanonicalGroupSig = '';
    let mCachedFdInfo = null;
    let mLocalBox0 = null;
    let mAutoBoxMode = 'bounded-fd';
    let mAutoFdCenter = [0, 0];
    let mAutoFdRadius = 1;
    let mAutoBoxDirty = true;
    let mLastVisualSym = null;
    let mLastAppliedTransGroupSig = '';

    function computeGroupSignature(group) {
        if (!group) return 'none';
        const parts = [];
        const pushSplane = (sp) => {
            if (!sp || !sp.v) return;
            const v = sp.v;
            parts.push(`${sp.type}:${Math.round(v[0] * 1e6)},${Math.round(v[1] * 1e6)},${Math.round(v[2] * 1e6)},${Math.round(v[3] * 1e6)}`);
        };
        const fd = typeof group.getFundDomain === 'function' ? group.getFundDomain() : null;
        if (fd) {
            parts.push('FD');
            for (let i = 0; i < fd.length; i++) pushSplane(fd[i]);
        }
        const rev = typeof group.getReverseITransforms === 'function' ? group.getReverseITransforms() : null;
        if (rev) {
            parts.push('TR');
            for (let i = 0; i < rev.length; i++) {
                const tr = rev[i];
                const ref = tr && (typeof tr.getRef === 'function' ? tr.getRef() : tr.ref);
                parts.push('|');
                if (ref) {
                    for (let j = 0; j < ref.length; j++) pushSplane(ref[j]);
                }
            }
        }
        return parts.join(';');
    }

    function sameBox(a, b, eps = 1e-6) {
        if (!a || !b) return false;
        let da = Math.abs((a.angle || 0) - (b.angle || 0)) % 360;
        if (da > 180) da = 360 - da;
        return Math.abs((a.centerX || 0) - (b.centerX || 0)) <= eps
            && Math.abs((a.centerY || 0) - (b.centerY || 0)) <= eps
            && Math.abs((a.scale   || 1) - (b.scale   || 1)) <= eps
            && da <= eps * 100;
    }

    // Non-blocking hardware GPU timer (EXT_disjoint_timer_query_webgl2) for AutoPerf
    let mGpuTimerExt = null;
    const mGpuTimerPending = [];
    const mGpuTimerFree = [];
    let mGpuTimerRunId = 0;

    // Honest wall-clock throughput tracking for Manual mode telemetry
    let mManualLastTs = 0;
    let mManualWallPts = 0;
    let mManualWallMs = 0;

    function initGpuTimer(gl) {
        mGpuTimerExt = null;
        mGpuTimerPending.length = 0;
        mGpuTimerFree.length = 0;
        if (gl && typeof gl.getExtension === 'function' && typeof gl.createQuery === 'function') {
            try {
                mGpuTimerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2') || null;
            } catch (_) {
                mGpuTimerExt = null;
            }
        }
    }

    function pollGpuTimer() {
        const gl = mGL;
        const ext = mGpuTimerExt;
        if (!gl || !ext || mGpuTimerPending.length === 0) return;
        let disjoint = false;
        try { disjoint = !!gl.getParameter(ext.GPU_DISJOINT_EXT); } catch (_) { disjoint = true; }
        let k = 0;
        for (; k < mGpuTimerPending.length; k++) {
            const p = mGpuTimerPending[k];
            let avail = false;
            try { avail = !!gl.getQueryParameter(p.query, gl.QUERY_RESULT_AVAILABLE); } catch (_) { avail = false; }
            if (!avail) break;
            if (!disjoint && p.runId === mGpuTimerRunId && mAutoPerf) {
                try {
                    const ns = gl.getQueryParameter(p.query, gl.QUERY_RESULT);
                    if (Number.isFinite(ns) && ns > 0) {
                        mAutoPerf.recordGpuTime({
                            gpuMs: ns / 1e6,
                            batchesDone: p.batchesDone,
                            batchSize: p.batchSize,
                        });
                    }
                } catch (_) { /* ignore */ }
            }
            mGpuTimerFree.push(p.query);
        }
        if (k > 0) mGpuTimerPending.splice(0, k);
        while (mGpuTimerPending.length > 32) {
            mGpuTimerFree.push(mGpuTimerPending.shift().query);
        }
    }

    function beginGpuTimerQuery() {
        const gl = mGL;
        const ext = mGpuTimerExt;
        if (!gl || !ext) return null;
        try {
            // Clear disjoint flag before starting and verify no nested query is active
            gl.getParameter(ext.GPU_DISJOINT_EXT);
            const q = mGpuTimerFree.pop() || gl.createQuery();
            gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
            return q;
        } catch (_) {
            return null;
        }
    }

    function endGpuTimerQuery(query, batchesDone, batchSize) {
        const gl = mGL;
        const ext = mGpuTimerExt;
        if (!gl || !ext || !query) return;
        try {
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            if (batchesDone > 0) {
                mGpuTimerPending.push({ query, batchesDone, batchSize, runId: mGpuTimerRunId });
            } else {
                mGpuTimerFree.push(query);
            }
        } catch (_) {
            mGpuTimerFree.push(query);
        }
    }

    function finishPointerDrag() {
        mPointerHeld = false;
        if (mNeedsFullRestartAfterDrag) {
            mNeedsFullRestartAfterDrag = false;
            onRestart();
        }
    }

    function isInteractiveDragTarget(target) {
        if (!target) return false;
        const tag = target.tagName;
        if (tag === 'CANVAS') return true;
        if (tag === 'INPUT' && target.type === 'range') return true;
        if (target.closest && target.closest('.slider, .dg .c')) return true;
        return false;
    }

    function onPointerDown(e) {
        if (!isInteractiveDragTarget(e?.target)) return;
        mPointerHeld = true;
        if (mAutoPerf) mAutoPerf.markInteraction();
    }

    function bindPointerTracker() {
        if (mPointerBound || typeof window === 'undefined' || !window.addEventListener) return;
        mPointerBound = true;
        window.addEventListener('pointerdown', onPointerDown, { passive: true, capture: true });
        window.addEventListener('pointerup', finishPointerDrag, { passive: true, capture: true });
        window.addEventListener('pointercancel', finishPointerDrag, { passive: true, capture: true });
    }

    function dispose(glOverride = null) {
        const gl = glOverride || mGL;
        if (mPointerBound && typeof window !== 'undefined' && window.removeEventListener) {
            window.removeEventListener('pointerdown', onPointerDown, { capture: true });
            window.removeEventListener('pointerup', finishPointerDrag, { capture: true });
            window.removeEventListener('pointercancel', finishPointerDrag, { capture: true });
            mPointerBound = false;
        }
        try { mIteratorCPU?.dispose?.(gl); } catch (_) { /* ignore */ }
        try { mIteratorGPU?.dispose?.(gl); } catch (_) { /* ignore */ }
        try { mColorSym?.dispose?.(gl); } catch (_) { /* ignore */ }
        try { mCrown?.dispose?.(gl); } catch (_) { /* ignore */ }
        if (gl) {
            disposeDoubleFBO(gl, mConfig.state.renderedBuffer);
            disposeDoubleFBO(gl, mConfig.state.histogram);
            if (mConfig.state.groupSampler && gl.deleteTexture) {
                try { gl.deleteTexture(mConfig.state.groupSampler); } catch (_) { /* ignore */ }
            }
            if (gl.deleteQuery) {
                for (const p of mGpuTimerPending) {
                    try { if (p?.query) gl.deleteQuery(p.query); } catch (_) { /* ignore */ }
                }
                for (const q of mGpuTimerFree) {
                    try { if (q) gl.deleteQuery(q); } catch (_) { /* ignore */ }
                }
            }
        }
        mGpuTimerPending.length = 0;
        mGpuTimerFree.length = 0;
        mGpuTimerExt = null;
        mConfig.state.renderedBuffer = null;
        mConfig.state.histogram = null;
        mConfig.state.groupSampler = null;
        mConfig.iterations.isRunning = false;
        mListeners.clear();
        mFlushers.clear();
        mGL = null;
    }

    function currentWorkload() {
        return {
            symmetryEnabled: !!mConfig.symmetry.enabled,
            symmetryMaxIter: mConfig.symmetry.maxIter || 5,
            useCrown:        !!mConfig.symmetry.crown,
            // the smoothing on the orbifold (the GPU's and the CPU's)
            smooth:          smoothActive() ? mConfig.symmetry.smooth : SMOOTH_OFF,
            smoothWidth:     mConfig.symmetry.smoothWidth,
            pointSize:       mConfig.coloring.pointSize || 1,
            bufferWidth:     mConfig.state.bufferWidth || 1000,
        };
    }

    function applyAutoPlan({ preserveProgress = false } = {}) {
        if (!mAutoPerf || !isAutoPerfMode(mConfig.iterations.perfMode)) return null;
        const it = mConfig.iterations;
        const plan = mAutoPerf.beginRun({
            workload: currentWorkload(),
            presetTargetPoints: mPresetTargetPoints,
        });

        const sameEngineAndBatch = preserveProgress
            && it.useGPU === plan.useGPU
            && it.batchSize === plan.batchSize
            && plan.maxBatchCount >= (it.batchCount || 0);

        own(() => {
            it.useGPU        = plan.useGPU;
            it.batchSize     = plan.batchSize;
            it.maxBatchCount = plan.maxBatchCount;
            it.iterPerFrame  = plan.startIpf;
            if (mParams?.iterations) {
                mParams.iterations.useGPU?.updateDisplay();
                mParams.iterations.batchSize?.updateDisplay();
                mParams.iterations.maxBatchCount?.updateDisplay();
                mParams.iterations.iterPerFrame?.updateDisplay();
            }
        });

        if (sameEngineAndBatch) {
            if (it.batchCount < it.maxBatchCount) {
                it.isRunning = true;
                mConfig.state.needToRender = true;
                mParams?.iterations?.isRunning?.updateDisplay();
                dispatchRunChanged(true);
                scheduleRepaint();
            }
        }
        return { plan, preserved: sameEngineAndBatch };
    }

    // ── Parameter Locks, Exploration History & Starred Favorites ─────────────

    const mLockedParams = new Set();
    let mHistory = [];
    let mHistoryIndex = -1;
    let mStarred = loadStarredStorage();

    function captureAttractorEntry() {
        const { state } = mConfig;
        if (!state.attractor) return null;
        const p = getParamValues(state.attractor.getParams());
        return {
            attType: state.attType,
            params:  clonePlain(p),
            label:   summarizeAttParams(state.attType, p),
        };
    }

    function sameAttractorEntry(a, b) {
        if (!a || !b) return false;
        return a.attType === b.attType && JSON.stringify(a.params) === JSON.stringify(b.params);
    }

    function recordHistoryEntry() {
        const entry = captureAttractorEntry();
        if (!entry) return;
        if (mHistoryIndex >= 0 && sameAttractorEntry(mHistory[mHistoryIndex], entry)) return;
        if (mHistoryIndex < mHistory.length - 1) {
            mHistory = mHistory.slice(0, mHistoryIndex + 1);
        }
        mHistory.push({ ...entry, ts: Date.now() });
        if (mHistory.length > MAX_HISTORY) {
            mHistory.shift();
        }
        mHistoryIndex = mHistory.length - 1;
        notifyUI({ reason: 'history' });
    }

    function applyAttractorEntry(entry, label = 'history') {
        if (!entry || !entry.attType) return false;
        withUndoStep(label, () => {
            if (mConfig.state.attType !== entry.attType) {
                mParams.attType.setValue(entry.attType);
            }
            if (entry.params && mConfig.state.attractor) {
                setParamValues(mConfig.state.attractor.getParams(), entry.params, false);
            }
            onRestart();
        });
        notifyUI({ reason: 'history' });
        return true;
    }

    function isParamLocked(key) { return mLockedParams.has(key); }

    function setParamLocked(key, locked) {
        if (locked) mLockedParams.add(key);
        else mLockedParams.delete(key);
        notifyUI({ reason: 'locks' });
    }

    function toggleParamLock(key) {
        setParamLocked(key, !mLockedParams.has(key));
        return mLockedParams.has(key);
    }

    function clearParamLocks() {
        if (mLockedParams.size === 0) return;
        mLockedParams.clear();
        notifyUI({ reason: 'locks' });
    }

    function pruneLocksForCurrentAttractor() {
        const names = new Set(mConfig.state.attractor?.getParamNames?.() || []);
        for (const k of [...mLockedParams]) {
            if (!names.has(k)) mLockedParams.delete(k);
        }
    }

    function isCurrentStarred() {
        const cur = captureAttractorEntry();
        return !!cur && mStarred.some(s => sameAttractorEntry(s, cur));
    }

    function toggleStar() {
        const cur = captureAttractorEntry();
        if (!cur) return false;
        const idx = mStarred.findIndex(s => sameAttractorEntry(s, cur));
        if (idx >= 0) {
            mStarred.splice(idx, 1);
            saveStarredStorage(mStarred);
            notifyUI({ reason: 'starred' });
            return false;
        }
        mStarred.unshift({ ...cur, id: `star_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` });
        if (mStarred.length > 50) mStarred.length = 50;
        saveStarredStorage(mStarred);
        notifyUI({ reason: 'starred' });
        return true;
    }

    function removeStarred(id) {
        const idx = mStarred.findIndex(s => s.id === id);
        if (idx < 0) return false;
        mStarred.splice(idx, 1);
        saveStarredStorage(mStarred);
        notifyUI({ reason: 'starred' });
        return true;
    }

    // ── Undo Snapshot & Restore ──────────────────────────────────────────────

    function getUndoSnapshot() {
        const iterFull = mParams.iterations.getValue();
        const iterClean = {};
        const keys = isAutoPerfMode(mConfig.iterations.perfMode)
            ? ITER_UNDO_KEYS_BASE
            : ITER_UNDO_KEYS_MANUAL;
        for (const k of keys) {
            if (k in iterFull) iterClean[k] = iterFull[k];
        }
        return {
            attType:    mParams.attType.getValue(),
            attractor:  mParams.attractor.getValue(),
            attTrans:   mParams.attTrans.getValue(),
            coloring:   mParams.coloring.getValue(),
            symmetry:   mParams.symmetry.getValue(),
            iterations: iterClean,
            animation:  mParams.animation.getValue(),
        };
    }

    function describeUndoOps(ops) {
        if (mPendingUndoLabel) {
            const lbl = mPendingUndoLabel;
            mPendingUndoLabel = null;
            return lbl;
        }
        if (!ops || !ops.length) return 'change';
        const roots = [...new Set(ops.map(o => o.path[0]))];
        if (roots.includes('attType')) {
            const op = ops.find(o => o.path[0] === 'attType');
            return op ? `type: ${op.after}` : 'attractor type';
        }
        if (roots.length === 1) {
            switch (roots[0]) {
                case 'attractor':  return `${mConfig.state.attType || 'attractor'} params`;
                case 'attTrans':   return 'attractor transform';
                case 'symmetry':   return 'orbit symmetry';
                case 'iterations': return 'iterations';
                case 'animation':  return 'animation';
                case 'coloring': {
                    const subKeys = ops.map(o => o.path[1]).filter(Boolean);
                    if (subKeys.length > 0 && subKeys.every(k => CLASS_COLOR_KEYS.has(k))) return 'class colors';
                    const allTone = subKeys.length > 0 && subKeys.every(k => TONE_KEYS.has(k));
                    return allTone ? 'tone mapping' : 'point coloring';
                }
            }
        }
        return roots.slice(0, 2).join(', ');
    }

    function applyUndoPart(part) {
        if (!part || typeof part !== 'object') return;
        let needsRestart = false;

        own(() => {
            // Switch attractor type before applying attractor params
            if ('attType' in part) {
                mParams.attType.setValue(part.attType);
                needsRestart = true;
            }
            if ('attractor' in part) {
                mParams.attractor.setValue(part.attractor, false);
                needsRestart = true;
            }
            if ('attTrans' in part) {
                mParams.attTrans.setValue(part.attTrans, false);
                needsRestart = true;
            }
            if ('iterations' in part) {
                mParams.iterations.setValue(part.iterations, false);
                needsRestart = true;
            }
            if ('symmetry' in part) {
                mParams.symmetry.setValue(part.symmetry, false);
                // the max index changes the chooser's lists only
                if (Object.keys(part.symmetry || {}).some(k => !SYMMETRY_LIST_KEYS.has(k))) {
                    needsRestart = true;
                }
            }
            if ('animation' in part) {
                mParams.animation.setValue(part.animation, false);
                needsRestart = true;
            }
            if ('coloring' in part) {
                mParams.coloring.setValue(part.coloring, false);
                const colKeys = Object.keys(part.coloring || {});
                if (colKeys.some(k => !TONE_KEYS.has(k))) {
                    needsRestart = true;
                }
            }
        });

        if (needsRestart) onRestart();
        else onRerender();
        const restored = captureAttractorEntry();
        if (restored) {
            const matchIdx = mHistory.findIndex(h => sameAttractorEntry(h, restored));
            if (matchIdx >= 0) mHistoryIndex = matchIdx;
        }
        notifyUI({ reason: 'undoApply' });
    }

    function recordParamChange(system = false, load = false) {
        if (mParamUndo) mParamUndo.changed(system || mOwn > 0, load || mLoading > 0);
    }

    function withUndoStep(label, fn) {
        if (mParamUndo) mParamUndo.flush();
        mPendingUndoLabel = label;
        const result = fn();
        if (mParamUndo) {
            mParamUndo.step();
            mParamUndo.flush();
        }
        mPendingUndoLabel = null;
        return result;
    }

    // ── Initialization & Group Handling ──────────────────────────────────────

    function needsAutoBoxUpdate(visLayers) {
        if (!mConfig.attTrans.autoFitBox) return false;
        const visSym = isVisualSymmetryEnabled(visLayers);
        if (visSym !== mLastVisualSym) return true;
        return mAutoBoxDirty;
    }

    function computeAutoPatternBoxHook({ canonicalGroup = null, groupTransform = null, visLayers = null } = {}) {
        if (!mConfig.attTrans.autoFitBox) {
            mAutoBoxMode = 'manual';
            return null;
        }
        if (groupTransform) {
            mGroupTransform = normalizeGroupTransform(groupTransform);
        }
        const grp = canonicalGroup || mCanonicalGroup;
        const sig = computeGroupSignature(grp);
        if (sig !== mCanonicalGroupSig) {
            mCanonicalGroup = grp;
            mCanonicalGroupSig = sig;
            mCachedFdInfo = null;
        }

        const visualSymmetry = isVisualSymmetryEnabled(visLayers);
        mLastVisualSym = visualSymmetry;

        const res = computeAutoPatternBox({
            canonicalGroup: mCanonicalGroup,
            groupTransform: mGroupTransform,
            visualSymmetry,
            orbitSymmetry:  mConfig.symmetry,
            attractor:      mConfig.state.attractor,
            attTrans:       mConfig.attTrans,
            coloring:       mConfig.coloring,
            bufferWidth:    mConfig.state.bufferWidth,
            cloudCenterX:   mConfig.iterations.cloudCenterX,
            cloudCenterY:   mConfig.iterations.cloudCenterY,
            cachedFdInfo:   visualSymmetry || mConfig.symmetry.enabled ? mCachedFdInfo : null,
        });

        if (res.fdInfo && (visualSymmetry || mConfig.symmetry.enabled)) {
            mCachedFdInfo = res.fdInfo;
        }
        const prevMode = mAutoBoxMode;
        mAutoBoxMode  = res.mode;
        mAutoFdCenter = res.fdCenter;
        mAutoFdRadius = res.fdRadius;
        mAutoBoxDirty = false;
        if (prevMode !== mAutoBoxMode) {
            notifyUI({ reason: 'autoBox' });
        }
        return res.worldBox;
    }

    function setGroup(group, meta = null) {
        const { state, bufTrans, attTrans } = mConfig;
        state.group = group;
        // the chooser reads the table of the group: none while it is calculated
        if (mChooser) mChooser.onGroupChanged();

        if (meta && meta.groupTransform) {
            mGroupTransform = normalizeGroupTransform(meta.groupTransform);
        }
        if (meta && meta.canonicalGroup) {
            const sig = computeGroupSignature(meta.canonicalGroup);
            if (sig !== mCanonicalGroupSig) {
                mCanonicalGroup = meta.canonicalGroup;
                mCanonicalGroupSig = sig;
                mCachedFdInfo = null;
                mAutoBoxDirty = true;
            }
        }

        const transSig = computeGroupSignature(group);
        let localChanged = true;
        if (attTrans.autoFitBox && meta && meta.ptc) {
            const nextLocal = worldBoxToLocalBox(meta.ptc, mGroupTransform);
            bufTrans.centerX = meta.ptc.centerX;
            bufTrans.centerY = meta.ptc.centerY;
            bufTrans.scale   = meta.ptc.scale;
            bufTrans.angle   = meta.ptc.angle;
            if (mLocalBox0 && sameBox(nextLocal, mLocalBox0, 1e-5) && transSig === mLastAppliedTransGroupSig) {
                // Only world group transform Tg moved — group-local FD and box B0 are invariant!
                localChanged = false;
            }
            mLocalBox0 = nextLocal;
        } else if (meta && meta.ptc) {
            mLocalBox0 = worldBoxToLocalBox(meta.ptc, mGroupTransform);
        }
        mLastAppliedTransGroupSig = transSig;
        // after the canonical group and the box: the attractor may take the group in its maker's coordinates
        syncAttractorGroup();

        if (localChanged) {
            if (mGL && state.groupSampler && group) {
                DataPacking.packGroupToSampler(mGL, state.groupSampler, group);
            }
            onRestart();
        }
    }

    function init(glContext) {
        mGL = glContext ? glContext.gl : null;
        const gl = mGL;
        const { state } = mConfig;

        state.attCreator = AttractorsFactory();
        state.attType = state.attCreator.getDefaultName();
        state.attractor = state.attCreator.getObject(state.attType);
        state.attractor.addEventListener('attractorChanged', onAttractorChanged);
        state.attAnimator = ParamsAnimator({
            count: 5,
            onChange: onAnimatorChanged,
            paramSource: state.attractor,
        });

        if (gl) {
            state.groupSampler = DataPacking.createGroupDataSampler(gl);
            initGpuTimer(gl);
            mMaxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || mMaxTextureSize;
        }
        mColorSym.init(gl);
        mCrown.init(gl);

        mAutoPerf = createAutoPerfController({ gl });
        mConfig.iterations.perfMode = mAutoPerf.getMode();
        mConfig.iterations.quality  = mAutoPerf.getQuality();
        bindPointerTracker();

        mParams = makeParams(mConfig);
        if (isAutoPerfMode(mConfig.iterations.perfMode)) {
            applyAutoPlan();
        }

        mParamUndo = createParamValueUndo({
            getValue:  getUndoSnapshot,
            setValue:  applyUndoPart,
            push:      (entry) => pushUndo(entry),
            label:     '',
            describe:  describeUndoOps,
            onApplied: () => {
                mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself });
                notifyUI({ reason: 'undoApply' });
            },
        });
        mFlushers.add(() => { if (mParamUndo) mParamUndo.flush(); });

        if (!mIteratorCPU) mIteratorCPU = IteratorCPU();
        if (!mIteratorGPU) mIteratorGPU = IteratorGPU();

        if (gl) {
            initBuffers();
            initIterators();
        }

        recordHistoryEntry();
    }

    function initIterators() {
        mIteratorCPU.init(mGL, mConfig);
        mIteratorGPU.init(mGL, mConfig);
    }

    function initBuffers() {
        const { state } = mConfig;
        const gl = mGL;
        if (!gl) return;
        const w = Math.max(64, Math.min(4096, state.bufferWidth | 0));
        state.bufferWidth = w;
        state.renderedBuffer = createImageBuffer(gl, w);
        // one cell until the restart lays out the cells of the classes (ensureHistogramLayout)
        disposeDoubleFBO(gl, state.histogram);
        state.layers = layerGrid({ n: 1, width: w });
        state.histogram = createHistogramBuffer(gl, w, w);
        state.oldBufferWidth = w;
        state.needToClear = true;
        state.needToRender = true;
    }

    // ── Playback & Convergence Lifecycle ─────────────────────────────────────

    function dispatchRunChanged(running) {
        if (mSyncingRun) return;
        mSyncingRun = true;
        try {
            mEventDispatcher.dispatchEvent({ type: 'runChanged', running: !!running, target: myself });
        } finally {
            mSyncingRun = false;
        }
    }

    function setRunning(running) {
        const want = !!running;
        const it = mConfig.iterations;
        const { state } = mConfig;
        const converged = (it.batchCount || 0) >= Math.max(1, it.maxBatchCount || 1);

        if (want) {
            if (converged && !state.attAnimator.enabled) {
                state.needToClear = true;
                it.batchCount = 0;
                if (mParams?.iterations?.batchCount) mParams.iterations.batchCount.updateDisplay();
            }
            it.isRunning = true;
            state.needToRender = true;
        } else {
            it.isRunning = false;
            if (!state.singleStepPending) state.needToRender = false;
        }
        if (mParams?.iterations?.isRunning) mParams.iterations.isRunning.updateDisplay();
        notifyUI({ reason: 'run' });
        if (want) scheduleRepaint();
    }

    function isConverged() {
        const it = mConfig.iterations;
        return (it.batchCount || 0) >= Math.max(1, it.maxBatchCount || 1);
    }

    /** the GPU iterates */
    function gpuRunning() {
        return !!mConfig.iterations.useGPU && mIterator !== mIteratorCPU;
    }

    /**
     * the map is smoothed on the orbifold: a mode other than off while the points are folded
     * (by the rule 'subgroup domain' on the subgroup's orbifold: SmoothCopies.smoothCellPoint)
     */
    function smoothActive() {
        const sym = mConfig.symmetry;
        if (smoothModeOf(sym.smooth) === SMOOTH_OFF) return false;
        // a map of the orbifold already (the Orbifold Field on a group it knows): nothing to smooth
        if (attractorIsOrbifoldMap()) return false;
        const rule = colorRuleOf(sym);
        return !!(sym.enabled || rule !== COLOR_RULE_OFF);
    }

    /**
     * an attractor that steps in the group's coordinates (the Orbifold Field) hears of the group
     * in its maker's coordinates (the canonical group, with canonical: true) and of the transform
     * from its coordinates to them (bufTrans.canonScale, canonCenter, read as they are when the
     * map runs). The canonical group stays while the pattern box moves the group the points fold
     * by (state.group, the box's coordinates): a map made for it does not follow the box, which
     * the box is fitted to (a frieze's, a rosette's). With no canonical group: state.group and
     * bufTrans.transScale, transCenter
     */
    function syncAttractorGroup() {
        const att = mConfig.state.attractor;
        if (!att || typeof att.setGroupContext !== 'function') return;
        const canon = mConfig.state.group && mCanonicalGroup ? mCanonicalGroup : null;
        const group = canon || mConfig.state.group || null;
        att.setGroupContext(group, mConfig.bufTrans, canon ? ATT_GROUP_OPTIONS_CANONICAL : ATT_GROUP_OPTIONS);
        // another group for the attractor (not a refit of the box: the canonical group is one
        // object while the group is unchanged): the panel's formula names it
        if (group !== mAttractorGroupSent) {
            mAttractorGroupSent = group;
            notifyUI({ reason: 'attGroup' });
        }
    }

    /** the attractor's map is a map of the orbifold of the group already */
    function attractorIsOrbifoldMap() {
        const att = mConfig.state.attractor;
        return !!(att && typeof att.isOrbifoldMap === 'function' && att.isOrbifoldMap());
    }

    function restartIterator() {
        if (DEBUG) console.log(`${MYNAME}.restartIterator()`);
        mGpuTimerRunId++;
        mManualLastTs = 0;
        mManualWallPts = 0;
        mManualWallMs = 0;
        if (mAutoPerf && isAutoPerfMode(mConfig.iterations.perfMode)) {
            applyAutoPlan();
        }
        const { state } = mConfig;
        syncAttractorGroup();
        // the subgroup's domain from the group the points are folded by (null: the plain fold),
        // and the histogram's cells, one a class
        const colorSym = mColorSym.update(mConfig.symmetry, state.group, {
            width:          state.bufferWidth,
            maxTextureSize: mMaxTextureSize,
        });
        mColorState = colorSym;
        if (typeof mOnColorStateChange === 'function') mOnColorStateChange(colorSym);
        updateColorStatus();
        ensureHistogramLayout(colorSym ? colorSym.grid : layerGrid({ n: 1, width: state.bufferWidth }));
        // the crown of the group the points fold by, its copies' cells of the colour's classes
        const crownOn = !!mConfig.symmetry.crown && !!state.group && mCrown.update(state.group, colorSym);
        // the smoothing of the map on the orbifold (SmoothCopies.js), of the group the points fold by
        mSmoothPlan = smoothActive() ? makeSmoothPlan(state.group, {
            mode:  mConfig.symmetry.smooth,
            width: mConfig.symmetry.smoothWidth,
            cells: !!(colorSym && colorSym.moveToCell),
        }) : null;
        if (mSmoothPlan && (mSmoothPlan.problem || mSmoothPlan.note)) {
            console.info(`${MYNAME}: smoothing: ${mSmoothPlan.problem || mSmoothPlan.note}`);
        }
        const smoothing = !!(mSmoothPlan && !mSmoothPlan.problem && mSmoothPlan.paired > 0);
        const iterParams = {
            histogram:    state.histogram,
            layers:       state.layers,
            attractor:    state.attractor,
            groupSampler: state.groupSampler,
            group:        state.group,
            coloring:     mConfig.coloring,
            iterations:   mConfig.iterations,
            bufTrans:     mConfig.bufTrans,
            symmetry:     mConfig.symmetry,
            colorSym,
            crown:        crownOn ? mCrown : null,
            crownFilter:  () => mCrownFilter,
            smooth:       smoothing ? mSmoothPlan : null,
        };

        // a group whose sides or pairings are no maps of the plane smooths on the CPU only
        const cpuOnly = smoothing && !mSmoothPlan.gpu;
        mIterator = (mConfig.iterations.useGPU && !cpuOnly) ? mIteratorGPU : mIteratorCPU;
        mConfig.iterations.batchCount = 0;
        if (mParams?.iterations?.batchCount) mParams.iterations.batchCount.updateDisplay();
        if (mIterator) mIterator.restart(iterParams);
    }

    /** the histogram with the cells of the grid: a new pair when its size changes (cleared) */
    function ensureHistogramLayout(grid) {
        const { state } = mConfig;
        const gl = mGL;
        state.layers = grid;
        const h = state.histogram;
        if (!gl || (h && h.width === grid.texWidth && h.height === grid.texHeight)) return;
        disposeDoubleFBO(gl, h);
        state.histogram = createHistogramBuffer(gl, grid.texWidth, grid.texHeight);
        clearHistogram(gl, state.histogram.read);
        clearHistogram(gl, state.histogram.write);
    }

    function clearHistogram(gl, buffer) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.fbo);
        gl.disable(gl.BLEND);
        gl.clearColor(0.0, 0.0, 0.0, 0.0);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    function render(arg) {
        if (DEBUG) console.log(`${MYNAME}.render()`, arg);
        mSteppedThisFrame = false;
        const { state } = mConfig;
        if (state.attAnimator && state.attAnimator.enabled) {
            own(() => {
                state.attAnimator.setTime(arg.animationTime);
                const values = state.attAnimator.getValues();
                state.attractor.setParamValues(values);
            });
        }
    }

    function getSimBuffer(options) {
        // the crown's reach follows the filters of the layers that show the pattern
        if (options && Array.isArray(options.visLayers)) mCrownFilter = crownFilterReach(options.visLayers);
        if (options && options.patternTransConfig) {
            const bufTrans = mConfig.bufTrans;
            const patTrans = options.patternTransConfig;

            if (patTrans.centerX !== bufTrans.centerX ||
                patTrans.centerY !== bufTrans.centerY ||
                patTrans.scale   !== bufTrans.scale   ||
                patTrans.angle   !== bufTrans.angle) {
                const prevLocal = mLocalBox0;
                const nextLocal = worldBoxToLocalBox(patTrans, mGroupTransform);
                bufTrans.centerX = patTrans.centerX;
                bufTrans.centerY = patTrans.centerY;
                bufTrans.scale   = patTrans.scale;
                bufTrans.angle   = patTrans.angle;
                mLocalBox0 = nextLocal;
                const onlyGroupMoved = !!(mConfig.attTrans.autoFitBox && prevLocal && sameBox(prevLocal, nextLocal, 1e-5));
                if (!onlyGroupMoved) {
                    if (mPointerHeld && mAutoPerf) mAutoPerf.markInteraction();
                    mSteppedThisFrame = false;
                    mConfig.state.needToRender = true;
                    mConfig.state.needToClear  = true;
                    if (!mConfig.iterations.isRunning) {
                        mConfig.iterations.isRunning = true;
                        if (mParams?.iterations?.isRunning) mParams.iterations.isRunning.updateDisplay();
                        dispatchRunChanged(true);
                    }
                }
            }
        }

        if (mConfig.state.oldBufferWidth !== mConfig.state.bufferWidth) {
            mSteppedThisFrame = false;
            initBuffers();
        }

        if (mConfig.state.needToRender && !mSteppedThisFrame) {
            renderBuffer(options);
        }

        const stillWorking = mConfig.iterations.isRunning && (
            !isConverged() || !!mConfig.state.attAnimator?.enabled
        );
        if (stillWorking) {
            scheduleRepaint();
        }
        return mConfig.state.renderedBuffer;
    }

    function getFields(buf) {
        const fields = [];
        const dens = getDensityLayers();
        if (dens) {
            const spec = fieldSpecFromDensityLayers(dens, 'density_layers');
            if (spec) {
                if (typeof mGetColorStyle === 'function') {
                    spec.styleHint = { ...(spec.styleHint || {}), source: 'layer' };
                }
                fields.push(spec);
            }
        }
        const main = buf || mConfig.state.renderedBuffer;
        if (main) {
            fields.push(fieldSpecFromBufferComponent('attractor', main, {
                label:         'Attractor (RGBA)',
                kind:          'rgba',
                channels:      [0, 1, 2, 3],
                channelLabels: ['R', 'G', 'B', 'A'],
                domain:        'unit_01',
                defaultRange:  [0, 1],
            }));
        }
        return fields;
    }

    function getPatternData(options) {
        const mainBuffer = getSimBuffer(options);
        return makePatternData({
            mainBuffer,
            getDensityLayers,
            getFields: () => getFields(mainBuffer),
        });
    }

    /** the numbers of the tone mapping for the grid of the histogram (densityTone.glsl.mjs) */
    function toneOf(grid) {
        const { state, coloring } = mConfig;
        const { gamma, contrast, brightness, saturation, dynamicRange, invert } = coloring;
        return {
            scale: Math.max(1e-9, state.totalCount / (grid.cell * grid.cell)),
            gamma,
            contrast,
            brightness,
            saturation,
            dynamicRange,
            invert,
        };
    }

    /** are there cells of the classes to draw in colour (getDensityLayers)? */
    function usesDensityLayers() {
        const grid = mConfig.state.layers;
        const cs = mColorState;
        return !!(cs && grid && cs.n > 1 && grid.n === (cs.orbits ? cs.n * cs.n : cs.n) && mConfig.state.histogram);
    }

    /**
     * the cells of the classes for the colour picture (DensityLayers.js), null with colour
     * off: the histogram, its grid, the class table, the tone, the colouring, the placement
     * and the orbits (n x n cells), the inks and their paper
     */
    function getDensityLayers() {
        if (!usesDensityLayers()) return null;
        const { state, coloring } = mConfig;
        const grid = state.layers;
        const n = mColorState.n;
        const ext = (typeof mGetColorStyle === 'function') ? mGetColorStyle(n, mColorState) : null;
        if (ext) {
            const extInks = ext.inks === 'tone' ? DENSITY_INKS_OFF : inksOf(ext.inks);
            return {
                texture:          state.histogram.read,
                n,
                cols:             grid.cols,
                rows:             grid.rows,
                cell:             grid.cell,
                pitch:            grid.pitch,
                next:             mColorState.next,
                tone:             toneOf(grid),
                hasExternalStyle: true,
                coloring:         DENSITY_COLORINGS.includes(ext.classColoring) ? ext.classColoring : DENSITY_COLORING_PALETTE,
                colors:           Array.isArray(ext.colors) ? ext.colors : null,
                mask:             normalizeClassMask(ext.mask),
                alphas:           ext.alphas || null,
                placement:        mColorState.placement,
                orbits:           mColorState.orbits,
                inks:             extInks,
                paper:            Array.isArray(ext.paper) ? ext.paper : [1, 1, 1, 0],
            };
        }
        mColorTiles.setCount(n);
        const raw = mColorTiles.getColors();
        const colors = Array.from({ length: n }, (_, c) => [raw[4 * c], raw[4 * c + 1], raw[4 * c + 2]]);
        return {
            texture:   state.histogram.read,
            n,
            cols:      grid.cols,
            rows:      grid.rows,
            cell:      grid.cell,
            pitch:     grid.pitch,
            next:      mColorState.next,
            tone:      toneOf(grid),
            coloring:  DENSITY_COLORINGS.includes(coloring.classColoring) ? coloring.classColoring : DENSITY_COLORING_PALETTE,
            colors,
            mask:      normalizeClassMask(coloring.classMask),
            alphas:    mColorTiles.getAlphas(n),
            placement: mColorState.placement,
            orbits:    mColorState.orbits,
            inks:      inksOf(coloring.classInks),
            paper:     paperColorRGBA(coloring.paperColor),
        };
    }

    // ── the colours of the classes, for the panel's swatches ─────────────────

    /**
     * what the panel shows of the colour symmetry: is it on, the rule, the classes of the last
     * restart (0: none drawn), the colouring, their swatches [{color, opacity, alpha, marked, shown}],
     * the mask, the inks and the paper ('#rrggbbaa')
     */
    function getColorClasses() {
        const { symmetry, coloring } = mConfig;
        const n = mColorState ? mColorState.n : 0;
        const rule = colorRuleOf(symmetry);
        return {
            on:       rule !== COLOR_RULE_OFF,
            rule,
            n,
            coloring: DENSITY_COLORINGS.includes(coloring.classColoring) ? coloring.classColoring : DENSITY_COLORING_PALETTE,
            items:    n > 0 ? mColorTiles.getStripItems(n) : [],
            mask:     normalizeClassMask(coloring.classMask),
            inks:     inksOf(coloring.classInks),
            paper:    normalizePaperColor(coloring.paperColor),
        };
    }

    /**
     * the colour of class c, '#rrggbb' ('' or none: its palette colour); final: the user's
     * edit ends here, an undo step (the picker's drag repaints only)
     */
    function setClassColor(c, hex, final = true) {
        mColorTiles.setEditedColor(c, hex, false);
        if (final) recordParamChange();
        onRerender();
        notifyUI({ reason: 'classColors' });
    }

    /** every class back to its palette colour and full opacity */
    function resetClassColors() {
        mColorTiles.resetEdited();
    }

    /** set the per-colour visibility mask ('0' hides class c, '' shows all) */
    function setClassMask(mask) {
        const norm = normalizeClassMask(mask);
        if (mParams?.coloring?.classMask) {
            mParams.coloring.classMask.setValue(norm);
        } else {
            mConfig.coloring.classMask = norm;
            mColorTiles.refresh();
            onUserToneParam();
        }
    }

    /**
     * two classes as Field's two-colour pictures: class 0 black and class 1 white, inks that
     * mix on a grey paper; one undo step
     */
    function setInksBlackWhite() {
        withUndoStep('black and white on grey', () => {
            const col = mConfig.coloring;
            mColorTiles.applyRecipe({
                ...mColorTiles.getRecipe(),
                edited: { 0: '#000000', 1: '#ffffff' },
                alphas: {},
            });
            col.classInks = DENSITY_INKS_MIX;
            col.paperColor = '#808080ff';
            for (const k of ['classInks', 'paperColor']) {
                if (mParams?.coloring?.[k]) mParams.coloring[k].updateDisplay();
            }
            onRerender();
        });
        notifyUI({ reason: 'classColors' });
    }

    /** the renderer's table of subgroups of the group drawn (SubgroupTables.js), after init */
    function setGroupTables(tables) {
        mGroupTables = tables || null;
        if (mChooser) mChooser.onGroupChanged();
    }

    /** the renderer's message: the table of the group is ready, or there is none */
    function onPresentationChanged() {
        if (mChooser) mChooser.onPresentationChanged();
        notifyUI({ reason: 'colorSym' });
    }

    function renderBuffer(options = {}) {
        const gl = mGL;
        if (!gl) return;
        const { state, iterations } = mConfig;

        // Collect any completed async GPU timer queries from previous frames
        pollGpuTimer();

        if (state.attAnimator && state.attAnimator.enabled && state.attAnimator.isModified) {
            own(() => {
                const values = state.attAnimator.getValues();
                state.attractor.setParamValues(values);
            });
        }

        if (state.needToClear) {
            clearHistogram(gl, state.histogram.write);
            state.histogram.swap();
            clearHistogram(gl, state.histogram.write);
            restartIterator();
            state.needToClear = false;
            state.totalCount = 0;
        }

        initAttTransforms();

        const wantStep = !!state.singleStepPending;
        const wantInitial = state.totalCount === 0;
        const wantAccum = iterations.isRunning && iterations.batchCount < iterations.maxBatchCount;

        if (wantStep || wantInitial || wantAccum) {
            // Prevent redundant stepping if getPatternData() is invoked again synchronously in the same frame
            mSteppedThisFrame = true;
            if (typeof queueMicrotask === 'function') {
                queueMicrotask(() => { mSteppedThisFrame = false; });
            } else {
                Promise.resolve().then(() => { mSteppedThisFrame = false; });
            }

            const autoActive = !!(mAutoPerf && isAutoPerfMode(iterations.perfMode));
            const isCpuDragPreview = !!(
                mPointerHeld &&
                !iterations.useGPU &&
                autoActive &&
                !wantStep &&
                state.totalCount === 0
            );
            let stepsOverride;
            if (autoActive && !wantStep) {
                const remaining = Math.max(1, iterations.maxBatchCount - iterations.batchCount);
                stepsOverride = mAutoPerf.getNextFrameSteps({
                    remainingBatches: remaining,
                    isInteracting: mPointerHeld,
                });
                iterations.iterPerFrame = stepsOverride;
            }

            // Time steady-state GPU iteration batches asynchronously (skip warmup frame 0 and TimingPanel active)
            const canTimeGpu = !!(
                autoActive &&
                iterations.useGPU &&
                !wantInitial &&
                !wantStep &&
                !isCpuDragPreview &&
                !options?.gpuTimerBusy
            );
            const gpuQuery = canTimeGpu ? beginGpuTimerQuery() : null;

            const start = performance.now();
            const batchesDone = mIterator.updateHistogram({
                singleStep: wantStep,
                stepsOverride,
                preview: isCpuDragPreview,
            }) || 0;
            const cpuWorkMs = performance.now() - start;

            if (gpuQuery) {
                endGpuTimerQuery(gpuQuery, batchesDone, iterations.batchSize);
            }

            if (isCpuDragPreview) {
                mNeedsFullRestartAfterDrag = true;
            }

            if (iterations.printTime) {
                console.log(`updateHistogram() time: ${cpuWorkMs.toFixed(4)} ms (${batchesDone} batches)`);
            }
            state.totalCount = mIterator.getPointsCount();
            mParams.iterations.batchCount.updateDisplay();
            mParams.iterations.avgDist.updateDisplay();

            const hidden = typeof document !== 'undefined' && !!document.hidden;
            if (autoActive && !wantStep && !isCpuDragPreview && batchesDone > 0) {
                const fb = mAutoPerf.recordFrame({
                    batchesDone,
                    batchSize: iterations.batchSize,
                    cpuWorkMs,
                    hidden,
                    throttled: mPointerHeld,
                });
                if (fb.shouldFallbackToCPU) {
                    onRestart();
                    return;
                }
            } else if (!autoActive && !wantStep && batchesDone > 0 && !hidden) {
                const nowTs = performance.now();
                if (mManualLastTs > 0) {
                    const dt = nowTs - mManualLastTs;
                    if (dt > 0 && dt < 3000) {
                        mManualWallPts += batchesDone * iterations.batchSize;
                        mManualWallMs += dt;
                    }
                }
                mManualLastTs = nowTs;
            }

            if (wantStep) {
                state.singleStepPending = false;
                state.needToRender = false;
            } else if (!iterations.isRunning) {
                state.needToRender = false;
            } else if (iterations.batchCount >= iterations.maxBatchCount && !state.attAnimator.enabled) {
                state.needToRender = false;
                iterations.isRunning = false;
                mParams.iterations.isRunning.updateDisplay();
                dispatchRunChanged(false);
                notifyUI({ reason: 'converged' });
            }
        } else if (!state.attAnimator.enabled) {
            state.needToRender = false;
            if (iterations.isRunning && iterations.batchCount >= iterations.maxBatchCount) {
                iterations.isRunning = false;
                mParams.iterations.isRunning.updateDisplay();
                dispatchRunChanged(false);
                notifyUI({ reason: 'converged' });
            }
        }

        // Blit histogram with current tone mapping into renderedBuffer
        const buffer = state.renderedBuffer.read;
        const histRenderer = AttPrograms.getProgram(gl, 'histogramRenderer');
        gl.viewport(0, 0, buffer.width, buffer.height);

        histRenderer.bind();
        // the plain picture: the sum of the cells (one cell with colour off), at the cell's texels
        const grid = state.layers || layerGrid({ n: 1, width: state.bufferWidth });
        histRenderer.setUniforms(layerUniforms(grid));
        // the tone mapping is the library's, which the colour picture takes too (DensityLayers.js)
        histRenderer.setUniforms({
            src:          state.histogram.read,
            ...densityToneUniforms(toneOf(grid)),
        });
        gl.disable(gl.BLEND);
        histRenderer.blit(buffer);
    }

    function initAttTransforms() {
        const cfg = mConfig;
        const attTrans = cfg.attTrans;
        const attScale = cPolar(attTrans.scale, attTrans.angle * TORADIANS);
        const attCenter = [attTrans.centerX, attTrans.centerY];

        const bufTrans = cfg.bufTrans;
        const bufCenter = [bufTrans.centerX, bufTrans.centerY];
        const bufScale = cPolar(bufTrans.scale, bufTrans.angle * TORADIANS);

        let transScale = attScale;
        let transCenter = attCenter;
        // the box in the group's maker coordinates (canonical): z_canonical = loc (z_box)
        const loc = mLocalBox0 || worldBoxToLocalBox(bufTrans, mGroupTransform);
        if (attTrans.autoFitBox) {
            // Group-relative mode: attTrans (A0) and localBox (B0) both live in canonical group space G0.
            // B^-1 ∘ A = (Tg ∘ B0)^-1 ∘ (Tg ∘ A0) = B0^-1 ∘ A0.
            const locScale = cPolar(loc.scale, loc.angle * TORADIANS);
            const locCenter = [loc.centerX, loc.centerY];
            transScale = cDiv(attScale, locScale);
            transCenter = cDiv(cSub(attCenter, locCenter), locScale);
        } else if (attTrans.absolute) {
            transScale = cDiv(attScale, bufScale);
            transCenter = cDiv(cSub(attCenter, bufCenter), bufScale);
        }

        cfg.bufTrans.transScale  = transScale;
        cfg.bufTrans.transCenter = transCenter;
        // the attractor's coordinates to the canonical ones (the attractors that step in the
        // group's): with the box fitted, attTrans lives there already, and is taken as it is (the
        // box's round trip would add float noise, which a chaotic map makes a new picture of, and
        // the box fitted to it a new box)
        if (attTrans.autoFitBox) {
            cfg.bufTrans.canonScale  = attScale;
            cfg.bufTrans.canonCenter = attCenter;
        } else {
            const locS = cPolar(loc.scale, loc.angle * TORADIANS);
            cfg.bufTrans.canonScale  = cMul(locS, transScale);
            cfg.bufTrans.canonCenter = cAdd(cMul(locS, transCenter), [loc.centerX, loc.centerY]);
        }
    }

    function informListeners() {
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
    }

    function scheduleRepaint() {
        informListeners();
    }

    function onAnimatorChanged() {
        recordParamChange();
        mConfig.state.needToRender = true;
        if (mConfig.state.attAnimator.enabled && !mConfig.iterations.isRunning) {
            mConfig.iterations.isRunning = true;
            if (mParams?.iterations?.isRunning) mParams.iterations.isRunning.updateDisplay();
            dispatchRunChanged(true);
        }
        informListeners();
        notifyUI({ reason: 'animator' });
    }

    function onAttractorChanged() {
        recordParamChange();
        onRestart();
        notifyUI({ reason: 'attractor' });
    }

    function singleStep() {
        const it = mConfig.iterations;
        if (it.isRunning) {
            it.isRunning = false;
            if (mParams?.iterations?.isRunning) mParams.iterations.isRunning.updateDisplay();
            dispatchRunChanged(false);
        }
        mConfig.state.singleStepPending = true;
        mConfig.state.needToRender = true;
        scheduleRepaint();
        notifyUI({ reason: 'step' });
    }

    function onPrintHistogram() {
        if (mGL && mConfig.state.histogram) {
            printBufferData(mGL, mConfig.state.histogram.read);
        }
    }

    function onPrintBuffer() {
        if (mGL && mConfig.state.renderedBuffer) {
            printBufferData(mGL, mConfig.state.renderedBuffer.read);
        }
    }

    function onConvertTransformAbs2Rel() {
        withUndoStep('convert abs \u2194 rel', () => {
            const { attTrans, bufTrans } = mConfig;
            const Sa = cPolar(attTrans.scale, attTrans.angle * TORADIANS);
            const Ca = [attTrans.centerX, attTrans.centerY];
            const Sb = cPolar(bufTrans.scale, bufTrans.angle * TORADIANS);
            const Cb = [bufTrans.centerX, bufTrans.centerY];

            attTrans.absolute = !attTrans.absolute;
            let sa, ca;
            if (attTrans.absolute) {
                sa = cMul(Sb, Sa);
                ca = cAdd(cMul(Sb, Ca), Cb);
            } else {
                sa = cDiv(Sa, Sb);
                ca = cDiv(cSub(Ca, Cb), Sb);
            }
            attTrans.centerX = ca[0];
            attTrans.centerY = ca[1];
            attTrans.scale = cAbs(sa);
            attTrans.angle = cArg(sa) / TORADIANS;

            const par = mParams.attTrans;
            par.centerX.updateDisplay();
            par.centerY.updateDisplay();
            par.scale.updateDisplay();
            par.angle.updateDisplay();
            par.absolute.updateDisplay();

            onRestart();
        });
        notifyUI({ reason: 'attTrans' });
    }

    function onAutoFitBoxChanged() {
        const t = mConfig.attTrans;
        if (mOwn === 0 && mLoading === 0) {
            // Keep visual placement seamless when switching between auto-fit (group-relative) and manual
            if (t.autoFitBox) {
                const next = convertLegacyAttTransToGroup({
                    attTrans:         t,
                    patternTransform: mConfig.bufTrans,
                    groupTransform:   mGroupTransform,
                });
                t.absolute = true;
                t.centerX = next.centerX;
                t.centerY = next.centerY;
                t.scale   = next.scale;
                t.angle   = next.angle;
            } else {
                const world = composeBoxWithGroupTransform(t, mGroupTransform);
                t.absolute = true;
                t.centerX = world.centerX;
                t.centerY = world.centerY;
                t.scale   = world.scale;
                t.angle   = world.angle;
                mAutoBoxMode = 'manual';
            }
            const par = mParams?.attTrans;
            if (par) {
                par.absolute?.updateDisplay();
                par.centerX?.updateDisplay();
                par.centerY?.updateDisplay();
                par.scale?.updateDisplay();
                par.angle?.updateDisplay();
            }
        }
        mAutoBoxDirty = true;
        recordParamChange();
        onRestart();
        notifyUI({ reason: 'autoBox' });
    }

    function setAttTrans(patch, { fromTool = false } = {}) {
        const t = mConfig.attTrans;
        let changed = false;
        for (const k of ['autoFitBox', 'absolute', 'centerX', 'centerY', 'scale', 'angle']) {
            if (k in patch && patch[k] !== t[k]) {
                t[k] = patch[k];
                if (mParams?.attTrans?.[k]) mParams.attTrans[k].updateDisplay();
                changed = true;
            }
        }
        if (!changed) return;
        if (fromTool && mAutoPerf) mAutoPerf.markInteraction();
        recordParamChange(false);
        if (!fromTool && mParamUndo) mParamUndo.step();
        onRestart();
        notifyUI({ reason: 'attTrans' });
    }

    function resetAttTrans() {
        withUndoStep('reset attractor transform', () => {
            const t = mConfig.attTrans;
            if (t.autoFitBox && mAutoBoxMode === 'bounded-fd') {
                t.centerX = mAutoFdCenter[0];
                t.centerY = mAutoFdCenter[1];
                t.scale   = Math.max(0.01, Math.min(20, mAutoFdRadius * 0.45));
                t.angle   = 0;
            } else {
                t.centerX = 0;
                t.centerY = 0;
                t.scale   = 0.35;
                t.angle   = 0;
            }
            for (const k of ['centerX', 'centerY', 'scale', 'angle']) {
                mParams.attTrans[k].updateDisplay();
            }
            onRestart();
        });
        notifyUI({ reason: 'attTrans' });
    }

    function centerAttTrans() {
        withUndoStep('center attractor', () => {
            const target = (mConfig.attTrans.autoFitBox && mAutoBoxMode === 'bounded-fd')
                ? mAutoFdCenter
                : [0, 0];
            mConfig.attTrans.centerX = target[0];
            mConfig.attTrans.centerY = target[1];
            mParams.attTrans.centerX.updateDisplay();
            mParams.attTrans.centerY.updateDisplay();
            onRestart();
        });
        notifyUI({ reason: 'attTrans' });
    }

    function fitAttTransToDomain() {
        withUndoStep('fit attractor to domain', () => {
            const t = mConfig.attTrans;
            t.centerX = mAutoFdCenter[0];
            t.centerY = mAutoFdCenter[1];
            t.scale   = Math.max(0.01, Math.min(20, mAutoFdRadius * 0.45));
            t.angle   = 0;
            for (const k of ['centerX', 'centerY', 'scale', 'angle']) {
                mParams.attTrans[k].updateDisplay();
            }
            onRestart();
        });
        notifyUI({ reason: 'attTrans' });
    }

    function applyTonePreset(presetId = 'default') {
        const preset = TONE_PRESETS[presetId] || TONE_PRESETS.default;
        withUndoStep(`tone: ${presetId}`, () => {
            Object.assign(mConfig.coloring, preset);
            for (const k of Object.keys(preset)) {
                if (mParams.coloring[k]) mParams.coloring[k].updateDisplay();
            }
            onRerender();
        });
        notifyUI({ reason: 'coloring' });
    }

    function randomize() {
        const att = mConfig.state.attractor;
        if (!att) return false;
        let ok = false;
        withUndoStep(`randomize ${mConfig.state.attType}`, () => {
            if (typeof att.randomize === 'function') {
                ok = att.randomize(mLockedParams);
            } else {
                const rnd = att.getParams?.()?.random;
                if (rnd && rnd.call) { rnd.call(); ok = true; }
            }
        });
        if (ok) recordHistoryEntry();
        return ok;
    }

    function mutate(strength) {
        const att = mConfig.state.attractor;
        if (!att || typeof att.mutate !== 'function') return false;
        let ok = false;
        withUndoStep(`mutate ${mConfig.state.attType}`, () => {
            ok = att.mutate(strength, mLockedParams);
        });
        if (ok) recordHistoryEntry();
        return ok;
    }

    function resetAttractor() {
        const att = mConfig.state.attractor;
        if (!att || typeof att.resetDefaults !== 'function') return;
        withUndoStep(`reset ${mConfig.state.attType}`, () => {
            att.resetDefaults();
        });
        recordHistoryEntry();
    }

    // ── Parameter Tree ───────────────────────────────────────────────────────

    function makeParams(cfg) {
        if (DEBUG) console.log(`${MYNAME}.makeParams()`);
        const { state } = cfg;
        return {
            attType:    ParamChoice({ obj: state, key: 'attType', name: 'attractor', choice: state.attCreator.getNames(), onChange: onAttTypeChanged }),
            attractor:  ParamObj({ name: 'attractor params', obj: state.attractor }),
            animation:  ParamObj({ name: 'attractor animation', obj: state.attAnimator }),
            attTrans:   makeAttTransParams(cfg.attTrans, onUserRestartParam),
            iterations: makeIterationsParams(cfg.iterations, onUserRestartParam),
            symmetry:   makeSymmetryParams(cfg.symmetry, onUserRestartParam),
            coloring:   makeColoringParams(cfg.coloring),
        };
    }

    function makeColoringParams(ccfg) {
        const onc = onUserToneParam;
        const onres = onUserRestartParam;

        const coloringTypeParam = ParamChoice({
            obj: ccfg,
            key: 'coloringType',
            name: 'mode',
            choice: ColoringTypes.getNames(),
            onChange: onres,
        });
        const origColoringSet = coloringTypeParam.setValue;
        coloringTypeParam.setValue = (v) => origColoringSet(ColoringTypes.normalize(v));

        const pointsAAParam = ParamBool({
            obj: ccfg,
            key: 'pointsAA',
            name: 'anti-alias',
            onChange: onres,
        });
        const origAASet = pointsAAParam.setValue;
        pointsAAParam.setValue = (v) => origAASet(Boolean(v));

        return ParamGroup({
            name: 'coloring',
            params: {
                gamma:        ParamFloat({ obj: ccfg, key: 'gamma',        min: 0.2,   max: 5.0,   step: 0.01,  onChange: onc }),
                contrast:     ParamFloat({ obj: ccfg, key: 'contrast',     min: 0.0,   max: 5.0,   step: 0.01,  onChange: onc }),
                brightness:   ParamFloat({ obj: ccfg, key: 'brightness',   min: -2.0,  max: 2.0,   step: 0.01,  onChange: onc }),
                saturation:   ParamFloat({ obj: ccfg, key: 'saturation',   min: 0.0,   max: 3.0,   step: 0.01,  onChange: onc }),
                dynamicRange: ParamFloat({ obj: ccfg, key: 'dynamicRange', name: 'dynamic range', min: 0.005, max: 2.0, step: 0.005, onChange: onc }),
                invert:       ParamBool({  obj: ccfg, key: 'invert',       onChange: onc }),

                coloringType: coloringTypeParam,
                colorSpeed:   ParamFloat({ obj: ccfg, key: 'colorSpeed',   name: 'color speed', min: 0.0,   max: 5.0,   step: 0.01, onChange: onres }),
                colorPhase:   ParamFloat({ obj: ccfg, key: 'colorPhase',   name: 'color phase', min: -6.3,  max: 6.3,   step: 0.01, onChange: onres }),
                pointSize:    ParamFloat({ obj: ccfg, key: 'pointSize',    name: 'point size',  min: 0.25,  max: 20.0,  step: 0.1,  onChange: onres }),
                colorSign:    ParamFloat({ obj: ccfg, key: 'colorSign',    name: 'color sign',  min: -2.0,  max: 2.0,   step: 0.01, onChange: onres }),
                jitter:       ParamFloat({ obj: ccfg, key: 'jitter',       min: 0.0,   max: 5.0,   step: 0.05, onChange: onres }),
                pointsAA:     pointsAAParam,
                pointShape:   ParamChoice({ obj: ccfg, key: 'pointShape',  name: 'point shape', choice: PointShapes.getNames(), onChange: onres }),
                // the colours of the classes with colour symmetry (the picture only):
                // shared ColorTiles palette, per-colour mask, inks and paper
                classColoring: ParamChoice({ obj: ccfg, key: 'classColoring', name: 'colors', choice: DENSITY_COLORINGS, onChange: onc }),
                classPalette:  ParamObj({ name: 'palette', obj: mColorTiles }),
                classMask:     makeClassMaskParam(ccfg, onc),
                classInks:     makeInksParam(ccfg, onc),
                paperColor:    makePaperColorParam(ccfg, onc),
            },
        });
    }

    /** the per-colour visibility mask: '0' hides class c, '' shows all */
    function makeClassMaskParam(ccfg, onChange) {
        ccfg.classMask = normalizeClassMask(ccfg.classMask);
        const param = ParamString({ obj: ccfg, key: 'classMask', name: 'mask', onChange: () => {
            ccfg.classMask = normalizeClassMask(ccfg.classMask);
            param.updateDisplay();
            mColorTiles.refresh();
            onChange();
        } });
        const set = param.setValue;
        param.setValue = (v) => set(normalizeClassMask(v));
        return param;
    }

    /** the inks: one of DENSITY_INKS, 'off' for any other value a document has */
    function makeInksParam(ccfg, onChange) {
        const param = ParamChoice({ obj: ccfg, key: 'classInks', name: 'inks', choice: DENSITY_INKS, onChange });
        const set = param.setValue;
        param.setValue = (v) => set(inksOf(v));
        return param;
    }

    /** the paper under the inks, '#rrggbbaa' (dat.gui's colour with its alpha) */
    function makePaperColorParam(ccfg, onChange) {
        ccfg.paperColor = normalizePaperColor(ccfg.paperColor);
        const param = ParamColor({ obj: ccfg, key: 'paperColor', name: 'paper', onChange });
        const set = param.setValue;
        param.setValue = (v) => set(normalizePaperColor(v));
        return param;
    }

    function makeAttTransParams(tcfg, onc) {
        return ParamGroup({
            name: 'attractor transform',
            params: {
                autoFitBox: ParamBool({  obj: tcfg, key: 'autoFitBox', name: 'auto-fit box', onChange: onAutoFitBoxChanged }),
                absolute:   ParamBool({  obj: tcfg, key: 'absolute', onChange: onc }),
                abs2rel:    ParamFunc({  func: onConvertTransformAbs2Rel, name: 'abs\u2194rel' }),
                centerX:    ParamFloat({ obj: tcfg, key: 'centerX', min: -20, max: 20, step: 0.001, onChange: onc }),
                centerY:    ParamFloat({ obj: tcfg, key: 'centerY', min: -20, max: 20, step: 0.001, onChange: onc }),
                scale:      ParamFloat({ obj: tcfg, key: 'scale',   min: 0.001, max: 20, step: 0.001, onChange: onc }),
                angle:      ParamFloat({ obj: tcfg, key: 'angle',   name: 'angle (deg)', min: -360, max: 360, step: 0.1, onChange: onc }),
            },
        });
    }

    function makeIterationsParams(icfg, onc) {
        const sconfig = mConfig.state;
        const onRunToggle = () => {
            const want = !!icfg.isRunning;
            setRunning(want);
            dispatchRunChanged(want);
        };
        const onPerfModeChange = () => {
            const norm = normalizePerfMode(icfg.perfMode);
            icfg.perfMode = norm;
            if (mAutoPerf) mAutoPerf.setMode(norm);
            if (isAutoPerfMode(norm)) {
                applyAutoPlan();
            }
            onRestart();
            notifyUI({ reason: 'perfMode' });
        };
        const onQualityChange = () => {
            const norm = normalizeQualityPreset(icfg.quality);
            icfg.quality = norm;
            if (mAutoPerf) mAutoPerf.setQuality(norm);
            if (isAutoPerfMode(icfg.perfMode)) {
                const res = applyAutoPlan({ preserveProgress: true });
                if (!res || !res.preserved) onRestart();
            }
            notifyUI({ reason: 'perfMode' });
        };
        const onMaxBatchChange = () => {
            recordParamChange();
            if (icfg.batchCount < icfg.maxBatchCount) {
                icfg.isRunning = true;
                mConfig.state.needToRender = true;
                dispatchRunChanged(true);
                scheduleRepaint();
            }
            notifyUI({ reason: 'iterations' });
        };
        const onManualBatchSizeChange = () => {
            onc();
        };

        return ParamGroup({
            name: 'iterations',
            params: {
                perfMode:       ParamChoice({ obj: icfg,   key: 'perfMode',       name: 'mode',            choice: PERF_MODES,      serializable: false, onChange: onPerfModeChange }),
                quality:        ParamChoice({ obj: icfg,   key: 'quality',        name: 'quality',         choice: QUALITY_PRESETS, serializable: false, onChange: onQualityChange }),
                bufferWidth:    ParamInt({   obj: sconfig, key: 'bufferWidth',    name: 'buffer width',    min: 128,  max: 4096,    onChange: onc }),
                useGPU:         ParamBool({  obj: icfg,    key: 'useGPU',         name: 'GPU',             onChange: onc }),
                isRunning:      ParamBool({  obj: icfg,    key: 'isRunning',      name: 'running',         onChange: onRunToggle }),
                accumulate:     ParamBool({  obj: icfg,    key: 'accumulate',     onChange: onc }),
                startCount:     ParamInt({   obj: icfg,    key: 'startCount',     name: 'warmup steps',    min: 0,    max: 500,     onChange: onc }),
                seed:           ParamInt({   obj: icfg,    key: 'seed',           min: 0,    max: 1000000, onChange: onc }),
                cloudCenterX:   ParamFloat({ obj: icfg,    key: 'cloudCenterX',   name: 'cloud X',         min: -10,  max: 10,  step: 0.01, onChange: onc }),
                cloudCenterY:   ParamFloat({ obj: icfg,    key: 'cloudCenterY',   name: 'cloud Y',         min: -10,  max: 10,  step: 0.01, onChange: onc }),
                cloudSizeX:     ParamFloat({ obj: icfg,    key: 'cloudSizeX',     name: 'cloud W',         min: 0.01, max: 20,  step: 0.01, onChange: onc }),
                cloudSizeY:     ParamFloat({ obj: icfg,    key: 'cloudSizeY',     name: 'cloud H',         min: 0.01, max: 20,  step: 0.01, onChange: onc }),
                iterPerFrame:   ParamInt({   obj: icfg,    key: 'iterPerFrame',   name: 'batches / frame', min: 1,    max: 100,     onChange: onc }),
                batchSize:      ParamInt({   obj: icfg,    key: 'batchSize',      name: 'batch size',      min: 100,  max: 1000000, onChange: onManualBatchSizeChange }),
                maxBatchCount:  ParamInt({   obj: icfg,    key: 'maxBatchCount',  name: 'max batches',     min: 1,    max: 10000,   onChange: onMaxBatchChange }),
                batchCount:     ParamInt({   obj: icfg,    key: 'batchCount',     name: 'batches',         readOnly: true }),
                accumThreshold: ParamFloat({ obj: icfg,    key: 'accumThreshold', name: 'density cap',     min: 1,    max: 100000, step: 1, onChange: onc }),
                avgDist:        ParamFloat({ obj: icfg,    key: 'avgDist',        name: 'avg dist' }),
                makeStep:       ParamFunc({  func: singleStep,       name: 'Single step' }),
                printHist:      ParamFunc({  func: onPrintHistogram, name: 'Print Histogram!' }),
                printBufer:     ParamFunc({  func: onPrintBuffer,    name: 'Print Buffer!' }),
                printTime:      ParamBool({  obj: icfg,    key: 'printTime' }),
            },
        });
    }

    function makeSymmetryParams(cfg, onchange) {
        let enabledParam = null;
        const colorOn = () => colorRuleOf(cfg) !== COLOR_RULE_OFF;
        // colour on folds: the fold switch is set with the rule; the chooser lists the
        // subgroups of the group while colour is on
        const onColorRule = () => {
            if (colorOn() && !cfg.enabled) {
                cfg.enabled = true;
                if (enabledParam) enabledParam.updateDisplay();
            }
            if (colorOn()) mChooser.syncTable();
            onchange();
        };
        // the subgroup, chosen from the table of subgroups of the group drawn as an overlay
        // item chooses its own (SubgroupChooser.js); other cosets restart the points while
        // colour is on, the max index changes the lists only
        mChooser = makeSubgroupChooser({
            config: cfg,
            getGroupTables: () => mGroupTables,
            isActive: colorOn,
            onCosetsChanged: (differs) => {
                if (!differs) return;
                if (colorOn()) onchange();
                else onUserListParam();
            },
            onMaxIndexChanged: onUserListParam,
            maxMaxIndex: MAX_LAYERS,
            names: { maxIndex: 'max index', index: 'index', subgroup: 'subgroup', cosets: 'cosets' },
        });
        const chooser = mChooser.params;
        // the placement and the orbits restart the points while colour is on
        const onColorParam = () => (colorOn() ? onchange() : onUserListParam());
        enabledParam = ParamBool({ obj: cfg, key: 'enabled', name: 'fold orbit', onChange: onchange });
        return ParamGroup({
            name: 'symmetry',
            params: {
                enabled:        enabledParam,
                maxIter:        ParamInt({   obj: cfg, key: 'maxIter',        name: 'max fold iter', min: 1, max: 100, onChange: onchange }),
                crown:          ParamBool({  obj: cfg, key: 'crown',          name: 'crown',         onChange: onchange }),
                // colour symmetry (AttractorColorSym.js): the rule, the chooser of the subgroup
                // (the index and the subgroup are not saved, the max index and the cosets are)
                colorRule:      ParamChoice({ obj: cfg, key: 'colorRule', name: 'color', choice: COLOR_RULES, onChange: onColorRule }),
                maxIndex:       chooser.maxIndex,
                index:          chooser.index,
                subgroup:       chooser.subgroup,
                cosets:         chooser.cosets,
                // SymPix's two parameters of the colouring (plan 17): the class of F, from 0
                // to the index less one (a larger value is taken modulo the index), and the
                // orbits of the subgroup instead of its cosets
                permIndex:      ParamInt({  obj: cfg, key: 'permIndex', name: 'placement', min: 0, max: MAX_LAYERS - 1, onChange: onColorParam }),
                useOrbit:       ParamBool({ obj: cfg, key: 'useOrbit',  name: 'orbits',    onChange: onColorParam }),
                // the rule 'last fold': the class of a hit walked by its last k folds (plan 18)
                lastFolds:      ParamInt({  obj: cfg, key: 'lastFolds', name: 'last folds', min: 1, max: COLOR_MAX_LAST_FOLDS, onChange: onColorParam }),
                // the map smoothed on the orbifold near the paired sides of F (SmoothCopies.js)
                smooth:         ParamChoice({ obj: cfg, key: 'smooth', name: 'smooth', choice: SMOOTH_MODES, onChange: onchange }),
                smoothWidth:    ParamFloat({ obj: cfg, key: 'smoothWidth', name: 'width', min: SMOOTH_MIN_WIDTH, max: SMOOTH_MAX_WIDTH, step: 0.001, onChange: onchange }),
                colorStatus:    ParamString({ obj: mColorStatus, key: 'status', name: 'status', readOnly: true, serializable: false }),
            },
        });
    }

    /** the status line of the colour symmetry, after the iterator's restart; the panel hears of a change */
    function updateColorStatus() {
        mColorStatus.status = mColorSym.status();
        if (mParams?.symmetry?.colorStatus) mParams.symmetry.colorStatus.updateDisplay();
        // the placement goes to the index less one: a larger value is the one it is taken
        // as (modulo the index), set quietly (the same picture)
        const cfg = mConfig.symmetry;
        const index = cosetsIndex(cfg.cosets);
        const placement = mParams?.symmetry?.permIndex;
        if (placement && index > 0) {
            cfg.permIndex = placementOf(cfg, index);
            placement.setMax(index - 1);
            placement.updateDisplay();
        }
        // the panel hears of a new status, number of classes or rule (its rows follow the rule)
        const n = mColorState ? mColorState.n : 0;
        if (n > 1) mColorTiles.setCount(n);
        const rule = colorRuleOf(cfg);
        if (mColorShown.status !== mColorStatus.status || mColorShown.n !== n || mColorShown.rule !== rule) {
            mColorShown.status = mColorStatus.status;
            mColorShown.n = n;
            mColorShown.rule = rule;
            notifyUI({ reason: 'colorSym' });
        }
    }

    function onAttTypeChanged() {
        if (DEBUG) console.log(`${MYNAME}.onAttTypeChanged()`, mConfig.state.attType);
        const { state } = mConfig;
        const newAtt = state.attCreator.getObject(mConfig.state.attType);

        mParams.attractor.replaceObj(newAtt);
        state.attractor = newAtt;
        state.attAnimator.setParamSource(newAtt);
        state.attractor.addEventListener('attractorChanged', onAttractorChanged);
        syncAttractorGroup();
        // a user's switch (no load, no undo): an attractor that steps in the group's coordinates
        // looks for chaotic parameters on this group, its defaults suiting one frame of a group only
        if (mOwn === 0 && mLoading === 0 && typeof newAtt.fitToGroup === 'function') newAtt.fitToGroup();
        pruneLocksForCurrentAttractor();
        recordParamChange();
        onRestart();
        if (mOwn === 0 && mLoading === 0) {
            recordHistoryEntry();
        }
        notifyUI({ reason: 'attType' });
    }

    function onUserToneParam() {
        recordParamChange();
        onRerender();
        notifyUI({ reason: 'coloring' });
    }

    function onUserRestartParam() {
        recordParamChange();
        onRestart();
        notifyUI({ reason: 'param' });
    }

    /** a value which changes neither the points nor the picture (the chooser's lists) */
    function onUserListParam() {
        recordParamChange();
        notifyUI({ reason: 'param' });
    }

    function onRerender() {
        mSteppedThisFrame = false;
        mConfig.state.needToRender = true;
        scheduleRepaint();
    }

    function onRestart() {
        mAutoBoxDirty = true;
        mSteppedThisFrame = false;
        mConfig.state.needToRender = true;
        mConfig.state.needToClear = true;
        mConfig.state.singleStepPending = false;
        mConfig.iterations.isRunning = true;
        if (mParams?.iterations?.isRunning) mParams.iterations.isRunning.updateDisplay();
        dispatchRunChanged(true);
        scheduleRepaint();
    }

    function setParamsMap(pmap, initialize = false) {
        if (DEBUG) console.log(`${MYNAME}.setParamsMap()`, pmap, initialize);
        const upgraded = upgradeAttractorParams(pmap);
        // a document is the whole state: the colour keys it does not have are colour off, the
        // smoothing's keys it does not have smoothing off
        const values = initialize
            ? withSmoothDefaults(withColorDefaults(upgraded))
            : upgradeClassColoringPatch(upgraded);

        mLoading++;
        own(() => {
            setParamValues(mParams, values, initialize);

            // Capture preset's intended target sample budget (batchSize * maxBatchCount)
            const bs = mConfig.iterations.batchSize || 100000;
            const mb = mConfig.iterations.maxBatchCount || 100;
            mPresetTargetPoints = Math.max(500_000, Math.round(bs * mb));

            // If in Auto or Auto (CPU 64-bit) mode, override execution knobs with hardware-optimal plan
            if (mAutoPerf && isAutoPerfMode(mConfig.iterations.perfMode)) {
                applyAutoPlan();
            }

            // Reset live counters on document load so presets always converge cleanly
            mConfig.iterations.batchCount = 0;
            if (mParams?.iterations?.batchCount) mParams.iterations.batchCount.updateDisplay();
            mConfig.state.needToClear = true;
            mConfig.state.needToRender = true;
            mConfig.state.singleStepPending = false;
            mConfig.state.totalCount = 0;
            mAutoBoxDirty = true;
            pruneLocksForCurrentAttractor();
        });
        mLoading--;

        if (initialize) {
            mUndoStack.clear();
            if (mParamUndo) {
                mParamUndo.changed(true, true);
                mParamUndo.flush();
            }
            mHistory = [];
            mHistoryIndex = -1;
            recordHistoryEntry();
        } else if (mParamUndo) {
            mParamUndo.changed(true, false);
            mParamUndo.flush();
        }

        if (mConfig.iterations.isRunning) {
            dispatchRunChanged(true);
        }
        scheduleRepaint();
        notifyUI({ reason: 'load' });
    }

    function createUITool(ctx) {
        return [createAttractorTransformTool(myself, ctx)];
    }

    function getStatusText() {
        const it = mConfig.iterations;
        if (!it || !it.maxBatchCount) return '';
        const bc = it.batchCount || 0;
        const max = Math.max(1, it.maxBatchCount);
        const pts = formatPointCount(mConfig.state.totalCount);
        const engTag = gpuRunning() ? 'GPU' : (isCpuOnlyAutoMode(it.perfMode) ? 'CPU64' : 'CPU');
        if (mConfig.state.attAnimator?.enabled && it.isRunning) {
            return `Anim ${Math.round((mConfig.state.attAnimator.getParams().fraction.getValue() || 0) * 100)}%`;
        }
        if (bc >= max) {
            return `${engTag} \u00B7 ${pts} pts`;
        }
        if (!it.isRunning) {
            return `Paused ${bc}/${max}`;
        }
        return `${engTag} \u00B7 ${bc}/${max} \u00B7 ${pts} pts`;
    }

    function setPerfMode(mode) {
        const norm = normalizePerfMode(mode);
        mConfig.iterations.perfMode = norm;
        if (mAutoPerf) mAutoPerf.setMode(norm);
        if (mParams?.iterations?.perfMode) mParams.iterations.perfMode.updateDisplay();
        if (isAutoPerfMode(norm)) {
            applyAutoPlan();
        }
        onRestart();
        notifyUI({ reason: 'perfMode' });
        return norm;
    }

    function setQualityPreset(quality) {
        const norm = normalizeQualityPreset(quality);
        mConfig.iterations.quality = norm;
        if (mAutoPerf) mAutoPerf.setQuality(norm);
        if (mParams?.iterations?.quality) mParams.iterations.quality.updateDisplay();
        if (isAutoPerfMode(mConfig.iterations.perfMode)) {
            const res = applyAutoPlan({ preserveProgress: true });
            if (!res || !res.preserved) onRestart();
        }
        notifyUI({ reason: 'perfMode' });
        return norm;
    }

    function resetPerfProfile() {
        if (!mAutoPerf) return;
        mAutoPerf.resetProfile();
        mAutoPerf.reProbe(mGL);
        if (isAutoPerfMode(mConfig.iterations.perfMode)) {
            applyAutoPlan();
            onRestart();
        }
        notifyUI({ reason: 'perfMode' });
    }

    function getPerfTelemetry() {
        const it = mConfig.iterations;
        const auto = isAutoPerfMode(it.perfMode);
        const base = mAutoPerf ? mAutoPerf.getTelemetry() : {
            mode: it.perfMode,
            quality: it.quality,
            tier: 'unknown',
            gpuCapable: false,
            useGPU: !!it.useGPU,
            engineLabel: it.useGPU ? 'GPU' : 'CPU',
            engineReason: '',
            targetPoints: mPresetTargetPoints,
            emaMs: 0,
            ptsPerSec: 0,
            computePtsPerSec: 0,
            lastGpuMs: 0,
            lastCpuMs: 0,
            hasGpuTimer: false,
        };
        const manualPtsPerSec = (mManualWallMs > 0 && mManualWallPts > 0)
            ? (mManualWallPts / mManualWallMs) * 1000
            : 0;
        const engineLabel = auto
            ? base.engineLabel
            : (gpuRunning() ? `GPU (${base.tier})` : (it.useGPU ? 'CPU 64-bit (smoothing)' : 'CPU 64-bit'));
        return {
            ...base,
            mode:          it.perfMode,
            quality:       it.quality,
            useGPU:        !!it.useGPU,
            engineLabel,
            batchSize:     it.batchSize,
            maxBatchCount: it.maxBatchCount,
            iterPerFrame:  auto ? base.iterPerFrame : it.iterPerFrame,
            ptsPerSec:     auto ? base.ptsPerSec : manualPtsPerSec,
            computePtsPerSec: auto ? base.computePtsPerSec : 0,
            targetPoints:  auto
                ? resolveTargetPoints(it.quality, mPresetTargetPoints)
                : (it.batchSize * it.maxBatchCount),
        };
    }

    myself = {
        getName:          () => MYNAME,
        getClassName:     () => MYNAME,
        addEventListener,
        removeEventListener,
        emitEvent,
        addListener,
        removeListener,
        setGroup,
        init,
        dispose,
        getParams:        () => mParams,
        getAttractor:     () => mConfig.state.attractor,
        getAttType:       () => mConfig.state.attType,
        getAttTransConfig: () => mConfig.attTrans,
        getGroupTransform: () => ({ ...mGroupTransform }),
        isAutoFitBoxEnabled: () => !!mConfig.attTrans.autoFitBox,
        getAutoBoxInfo: () => ({
            enabled:  !!mConfig.attTrans.autoFitBox,
            mode:     mConfig.attTrans.autoFitBox ? mAutoBoxMode : 'manual',
            localBox: mLocalBox0 ? { ...mLocalBox0 } : null,
            fdCenter: [...mAutoFdCenter],
            fdRadius: mAutoFdRadius,
        }),
        needsAutoBoxUpdate,
        computeAutoPatternBox: computeAutoPatternBoxHook,
        setAttTrans,
        resetAttTrans,
        centerAttTrans,
        fitAttTransToDomain,
        convertAttTransAbsRel: onConvertTransformAbs2Rel,
        applyTonePreset,
        render,
        getSimBuffer,
        getPatternData,
        getFieldSpecs:    () => getFields(mConfig.state.renderedBuffer),
        usesDensityLayers,
        setParamsMap,

        // colour symmetry: the renderer's table of subgroups, the colours of the classes
        setGroupTables,
        onPresentationChanged,
        getSubgroupChooser: () => mChooser,
        getColorTiles:      () => mColorTiles,
        getColorClasses,
        setClassColor,
        resetClassColors,
        setClassMask,
        setInksBlackWhite,
        createUITool,

        // Playback & stepping
        setRunning,
        singleStep,
        restart:          () => onRestart(),
        isRunning:        () => !!mConfig.iterations.isRunning,
        isConverged,
        getProgress:      () => ({
            batchCount:    mConfig.iterations.batchCount || 0,
            maxBatchCount: mConfig.iterations.maxBatchCount || 1,
            totalCount:    mConfig.state.totalCount || 0,
            isRunning:     !!mConfig.iterations.isRunning,
            isConverged:   isConverged(),
            isAnimating:   !!mConfig.state.attAnimator?.enabled,
            perf:          getPerfTelemetry(),
        }),
        getPerfTelemetry,
        setPerfMode,
        setQualityPreset,
        resetPerfProfile,
        getAutoPerf:      () => mAutoPerf,
        getStatusText,
        getImageLabel: () => 'Attractor',
        get canAnimate() { return true; },

        // Exploration: randomize, mutate, reset, locks, history, starred
        randomize,
        mutate,
        resetAttractor,
        isParamLocked,
        setParamLocked,
        toggleParamLock,
        clearParamLocks,
        getLockedParams:  () => [...mLockedParams],
        getHistory:       () => mHistory.slice(),
        getHistoryIndex:  () => mHistoryIndex,
        canHistoryBack:   () => mHistoryIndex > 0,
        canHistoryForward: () => mHistoryIndex >= 0 && mHistoryIndex < mHistory.length - 1,
        historyBack:      () => {
            if (mHistoryIndex <= 0) return false;
            mHistoryIndex--;
            return applyAttractorEntry(mHistory[mHistoryIndex], 'previous attractor');
        },
        historyForward:   () => {
            if (mHistoryIndex < 0 || mHistoryIndex >= mHistory.length - 1) return false;
            mHistoryIndex++;
            return applyAttractorEntry(mHistory[mHistoryIndex], 'next attractor');
        },
        selectHistory:    (idx) => {
            if (idx < 0 || idx >= mHistory.length) return false;
            mHistoryIndex = idx;
            return applyAttractorEntry(mHistory[idx], 'history attractor');
        },
        isCurrentStarred,
        toggleStar,
        getStarred:       () => mStarred.slice(),
        applyStarred:     (id) => {
            const entry = mStarred.find(s => s.id === id);
            if (!entry) return false;
            const ok = applyAttractorEntry(entry, 'starred attractor');
            if (ok) recordHistoryEntry();
            return ok;
        },
        removeStarred,

        // Unified Undo/Redo interface (consumed by SymRenderer, SymmetryUndo, TopBarPart)
        pushUndo,
        undo,
        redo,
        canUndo:          () => mUndoStack.canUndo(),
        canRedo:          () => mUndoStack.canRedo(),
        undoLabel:        () => mUndoStack.undoLabel(),
        redoLabel:        () => mUndoStack.redoLabel(),
        addUndoFlush:     (fn) => { if (typeof fn === 'function') mFlushers.add(fn); },
        setColorStyleGetter:   (fn) => { mGetColorStyle = fn || null; },
        setOnColorStateChange: (fn) => { mOnColorStateChange = fn || null; },
        getToolboxCommands,
    };
    return myself;
}

function createHistogramBuffer(gl, width, height = width) {
    const filtering = gl.NEAREST;
    const format = gl.RGBA, intFormat = gl.RGBA32F, texType = gl.FLOAT;
    return createDoubleFBO(gl, width, height, intFormat, format, texType, filtering);
}

/** frees the textures and framebuffers of a pair from createDoubleFBO */
function disposeDoubleFBO(gl, dbl) {
    if (!gl || !dbl) return;
    for (const fbo of [dbl.read, dbl.write]) {
        if (!fbo) continue;
        for (const t of (fbo.textures || [fbo.texture])) if (t) gl.deleteTexture(t);
        if (fbo.fbo) gl.deleteFramebuffer(fbo.fbo);
    }
}

function createImageBuffer(gl, width) {
    const filtering = gl.LINEAR;
    const format = gl.RGBA, intFormat = gl.RGBA32F, texType = gl.FLOAT;
    return createDoubleFBO(gl, width, width, intFormat, format, texType, filtering);
}

const IteratedAttractorCreator = {
    create:       () => IteratedAttractor(),
    getName:      () => `${MYNAME}-factory`,
    getClassName: () => MYNAME,
};

export { IteratedAttractorCreator };
