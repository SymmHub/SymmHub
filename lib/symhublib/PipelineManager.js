/**
 * PipelineManager.js
 *
 * Generic GPU processing pipeline manager for SymRenderer.
 *
 * Manages an ordered list of Workers and provides:
 *   - Listeners (`addListener`, `removeListener`) & `getWorkerKinds()` for PipelinePanel
 *   - Deferred initialization + `getRequiredPrograms()` for async parallel shader compile
 *   - Configurable `gridSize` ('64' | '128' | '256' | '512' | '1024' | '2048')
 *   - Live step telemetry (`getStatusText()`) & `restart()` (initialize + reset)
 *   - Unified workspace Undo/Redo (`pushUndo`, `undo`, `redo`, `getToolboxCommands`)
 *     covering worker list CRUD, worker params, pipeline settings, and a bounded
 *     RG32F buffer snapshot ring buffer for `initSimulation()` and `Draw` strokes.
 */

import {
    ObjArray,
    ParamObjArray,
    ParamFunc,
    ParamGroup,
    ParamCustom,
    ParamChoice,
    ParamInt,
    ParamBool,
    EventDispatcher,
    UndoStack,
    createParamListUndo,
    createParamValueUndo,
    setParamValues,
    createDoubleFBO,
    DataPacking,
    ShaderFragments as SF,
    initFragments,
    programBuilder,
    poseResampleMatrix,
    scaleWorkersForGridResize,
    fa2str,
    str2fa,
    saveBufferData,
    loadBufferData,
    makePatternData,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'PipelineManager';
const GRID_SIZES = ['64', '128', '256', '512', '1024', '2048'];
const MAX_BUFFER_UNDO = 6;

const fragResampleVS = { obj: SF, id: 'canvasVertexShader' };
const fragResampleIsplane = { obj: SF, id: 'isplane' };
const fragResampleInv = { obj: SF, id: 'inversiveSampler' };
const fragResampleBody = { obj: SF, id: 'gridResampleShader' };
const RESAMPLE_FRAGS = [fragResampleVS, fragResampleIsplane, fragResampleInv, fragResampleBody];
const Resample_programs = programBuilder({
    gridResample: {
        name: 'GridResample',
        vs:   { frags: [fragResampleVS] },
        fs:   { frags: [fragResampleIsplane, fragResampleInv, fragResampleBody] },
    },
    gridResampleArray: {
        name:    'GridResampleArray',
        defines: '#define RESAMPLE_ARRAY 1\n',
        vs:      { frags: [fragResampleVS] },
        fs:      { frags: [fragResampleIsplane, fragResampleInv, fragResampleBody] },
    },
}, /* compileAll = */ false);

const ICON_UNDO = new URL('./ui/res/btn_undo.svg', import.meta.url).pathname;
const ICON_REDO = new URL('./ui/res/btn_redo.svg', import.meta.url).pathname;

function parseGridSize(val, fallback = 512) {
    const n = parseInt(val, 10);
    return (Number.isFinite(n) && n >= 16 && n <= 4096) ? n : fallback;
}

function disposeFBO(gl, fbo) {
    if (!gl || !fbo) return;
    try {
        if (fbo.texture && gl.deleteTexture) gl.deleteTexture(fbo.texture);
        if (fbo.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo.fbo);
    } catch (_) { /* ignore */ }
}

function disposeDoubleFBO(gl, dbl) {
    if (!gl || !dbl) return;
    disposeFBO(gl, dbl.read);
    disposeFBO(gl, dbl.write);
}

function resolveBufferSpec(glCtx, formatName = 'RG32F') {
    const gl = glCtx && glCtx.gl;
    const ext = glCtx && glCtx.ext;
    if (formatName === 'RGBA16F') {
        return {
            internalFormat: gl ? gl.RGBA16F : 0,
            format:         gl ? gl.RGBA : 0,
            type:           gl ? gl.HALF_FLOAT : 0,
            components:     4,
            filtering:      gl ? gl.LINEAR : 0,
        };
    }
    if (formatName === 'RGBA32F') {
        // Fall back to RGBA16F (guaranteed linearly filterable in WebGL2 core) when OES_texture_float_linear is absent.
        const useHalf = !!(ext && ext.supportLinearFiltering === false && gl && gl.RGBA16F && gl.HALF_FLOAT);
        return {
            internalFormat: gl ? (useHalf ? gl.RGBA16F : gl.RGBA32F) : 0,
            format:         gl ? gl.RGBA : 0,
            type:           gl ? (useHalf ? gl.HALF_FLOAT : gl.FLOAT) : 0,
            components:     4,
            filtering:      gl ? gl.LINEAR : 0,
        };
    }
    return {
        internalFormat: gl ? gl.RG32F : 0,
        format:         gl ? gl.RG : 0,
        type:           gl ? gl.FLOAT : 0,
        components:     2,
        filtering:      gl ? gl.LINEAR : 0,
    };
}

// ── PipelineManager ───────────────────────────────────────────────────────────

function PipelineManager(options = {}) {

    let mGLCtx      = null;
    let mBuffer     = null;   // shared primary DoubleFBO (RG32F by default, or RGBA32F/RGBA16F)
    let mBufferSpec = null;
    let mResampleGroupSampler = null;
    let mGroup      = null;
    let mGroupTables = null;
    let mNeedsInit  = false;
    let mStepCount  = 0;

    const mBufferFormatName = options.bufferFormat || 'RG32F';
    let mSimContext = null;

    const mEventDispatcher = new EventDispatcher();
    const mListeners       = new Set();
    const mFlushers        = new Set();
    let mOnUndoSelect      = null;

    // Inside a change the manager makes itself, and inside a document load
    let mOwn     = 0;
    let mLoading = 0;
    function own(fn) { mOwn++; try { return fn(); } finally { mOwn--; } }

    const initialGridSize = parseGridSize(options.gridSize ?? 512, 512);
    const mConfig = {
        enabled:       options.enabled       ?? true,
        stepsPerFrame: options.stepsPerFrame ?? 1,
        gridSize:      initialGridSize,
        saveSimData:   options.saveSimData   ?? true,
    };

    // Optional hooks for headless tests
    const mBufferIO = options.bufferIO || null;

    // ── Unified workspace Undo/Redo stack ─────────────────────────────────────

    const mUndoStack = UndoStack({
        onChange: () => {
            mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself });
        },
    });
    let mListUndo = null;
    let mPipeUndo = null;

    // Bounded ring buffer of live RG32F buffer undo entries (strictly caps RAM)
    const mBufferUndoEntries = [];
    let mPendingBufferEdit = null;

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

    // ── Notifications ─────────────────────────────────────────────────────────

    function addListener(fn)    { mListeners.add(fn); }
    function removeListener(fn) { mListeners.delete(fn); }

    function notify(extra = {}) {
        const info = { system: mOwn > 0, load: mLoading > 0, ...extra };
        for (const fn of mListeners) fn(info);
    }

    function onWorkerChanged() {
        if (mListUndo) mListUndo.changed(mOwn > 0, mLoading > 0);
        notify();
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
    }

    function onPipelineSettingChanged() {
        if (mPipeUndo) mPipeUndo.changed(mOwn > 0, mLoading > 0);
        notify();
    }

    // ── Worker factory with automatic unique id & change wiring ───────────────

    const workerFactoryFn = options.workerFactory;
    if (!workerFactoryFn) throw new Error(`${MYNAME}: options.workerFactory is required`);

    let mWorkerArray = null;

    function makeUniqueWorkerId(baseId, excludeWorker = null) {
        const clean = String(baseId || 'worker').trim() || 'worker';
        const existing = mWorkerArray ? mWorkerArray.getChildren() : [];
        const taken = new Set(
            existing
                .filter(w => w !== excludeWorker)
                .map(w => (w && w.getId ? w.getId() : ''))
                .filter(Boolean)
        );
        if (!taken.has(clean)) return clean;
        let n = 2;
        while (taken.has(`${clean} ${n}`)) n++;
        return `${clean} ${n}`;
    }

    function wireWorker(worker) {
        if (!worker) return worker;
        if (typeof worker.setId === 'function') {
            const curId = worker.getId ? worker.getId() : (worker.getName ? worker.getName() : '');
            const unique = makeUniqueWorkerId(curId, worker);
            if (unique !== curId) worker.setId(unique);
        }
        if (typeof worker.setOnChange === 'function') {
            worker.setOnChange(onWorkerChanged);
        }
        if (mGLCtx && typeof worker.init === 'function' && !worker.__pmInited) {
            worker.init(mGLCtx, mSimContext);
            worker.__pmInited = true;
        }
        if (mGroupTables && typeof worker.setGroupTables === 'function') {
            worker.setGroupTables(mGroupTables);
        }
        if (mGroup && typeof worker.setGroup === 'function') {
            worker.setGroup(mGroup);
        }
        return worker;
    }

    if (typeof options.createContext === 'function') {
        mSimContext = options.createContext({
            getGLCtx:           () => mGLCtx,
            getBuffer:          () => mBuffer,
            getGroup:           () => mGroup,
            getGroupTables:     () => mGroupTables,
            getWorkers:         () => (mWorkerArray ? mWorkerArray.getChildren() : []),
            isLoading:          () => mLoading > 0,
            applySymmetry:      (which, opt) => applySymmetry(which, opt),
            requestReinit:      () => {
                if (mLoading > 0 || !mGLCtx || !mBuffer) {
                    mNeedsInit = true;
                } else {
                    initSimulation({ recordUndo: false });
                }
            },
            notifyImageChanged: () => mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself }),
            notifyToolUIChanged: () => mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself }),
            notifyUserChange:   () => onWorkerChanged(),
            beginBufferEdit:    (label) => beginBufferEdit(label),
            markBufferDirty:    () => markBufferDirty(),
            endBufferEdit:      () => endBufferEdit(),
        });
    }

    const mRawFactory = workerFactoryFn(
        () => mGLCtx,
        () => mBuffer,
        () => mGroup,
        () => (mWorkerArray ? mWorkerArray.getChildren() : []),
        () => mSimContext,
    );

    const mFactory = {
        getNames:       () => mRawFactory.getNames(),
        getDefaultName: () => mRawFactory.getDefaultName(),
        getLabel:       (name) => (mRawFactory.getLabel ? mRawFactory.getLabel(name) : name),
        getObject:      (className) => {
            const w = mRawFactory.getObject(className);
            if (w && mGLCtx) w.__pmInited = true; // raw factory already calls init(ctx) when ctx exists
            return wireWorker(w);
        },
        getDefaultObject: () => {
            const w = mRawFactory.getDefaultObject();
            if (w && mGLCtx) w.__pmInited = true;
            return wireWorker(w);
        },
    };

    mWorkerArray = ObjArray({
        id:       'workers',
        children: [],
        factory:  mFactory,
    });

    const initialWorkers = typeof options.defaultWorkers === 'function'
        ? options.defaultWorkers(mFactory)
        : (options.defaultWorkers ?? []);

    for (const w of initialWorkers) {
        if (!w) continue;
        mWorkerArray.addChild(w);
        wireWorker(w);
    }

    const mWorkerHolder = { workers: mWorkerArray };
    let mParams = null;

    // ── Buffer allocation & snapshots ─────────────────────────────────────────

    function allocateBuffer(size) {
        if (!mGLCtx) return;
        const gl = mGLCtx.gl;
        if (mBuffer && mBuffer.width === size && mBuffer.height === size) return;
        const spec = resolveBufferSpec(mGLCtx, mBufferFormatName);
        mBufferSpec = spec;
        const old = mBuffer;
        mBuffer = createDoubleFBO(gl, size, size, spec.internalFormat, spec.format, spec.type, spec.filtering);
        if (mBuffer) mBuffer.internalFormat = spec.internalFormat;
        if (old) disposeDoubleFBO(gl, old);
    }

    const IDENTITY_POSE = { centerX: 0, centerY: 0, scale: 1, angle: 0, bendX: 0, bendY: 0 };

    function onGridSizeChanged() {
        const size = parseGridSize(mConfig.gridSize, 512);
        if (mConfig.gridSize !== size) {
            mConfig.gridSize = size;
            if (mParams?.gridSize?.updateDisplay) mParams.gridSize.updateDisplay();
        }
        if (mGLCtx && (!mBuffer || mBuffer.width !== size || mBuffer.height !== size)) {
            const oldSize = mBuffer ? mBuffer.width : size;
            if (mLoading === 0 && mOwn === 0 && mBuffer && oldSize !== size) {
                const ok = resampleToPose({
                    oldPose:    IDENTITY_POSE,
                    newPose:    IDENTITY_POSE,
                    newSize:    size,
                    oldGroup:   null,
                    recordUndo: false,
                    label:      'grid resize',
                });
                if (!ok) {
                    allocateBuffer(size);
                    if (mSimContext && typeof mSimContext.onResize === 'function') {
                        mSimContext.onResize(mBuffer);
                    }
                    mStepCount = 0;
                    mNeedsInit = false;
                    _runInitialize();
                }
                own(() => {
                    scaleWorkersForGridResize({
                        pattern:  myself,
                        oldSize,
                        newSize:  size,
                        oldGroup: mGroup,
                        relaxDt:  true,
                    });
                });
                mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
            } else {
                allocateBuffer(size);
                if (mSimContext && typeof mSimContext.onResize === 'function') {
                    mSimContext.onResize(mBuffer);
                }
                mStepCount = 0;
                if (mLoading > 0) {
                    mNeedsInit = true;
                } else {
                    mNeedsInit = false;
                    _runInitialize();
                }
                mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
            }
        }
        onPipelineSettingChanged();
    }

    function _readBuffer() {
        if (mBufferIO && mBufferIO.read) return mBufferIO.read();
        if (!mGLCtx || !mBuffer) return null;
        const gl   = mGLCtx.gl;
        const spec = mBufferSpec || resolveBufferSpec(mGLCtx, mBufferFormatName);
        const w    = mBuffer.width, h = mBuffer.height;
        const fa   = new Float32Array(spec.components * w * h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mBuffer.read.fbo);
        gl.readPixels(0, 0, w, h, spec.format, gl.FLOAT, fa);
        return fa;
    }

    function _writeBuffer(fa, width, height) {
        if (mBufferIO && mBufferIO.write) {
            mBufferIO.write(fa, width, height);
            return;
        }
        if (!mGLCtx || !mBuffer) return;
        const gl = mGLCtx.gl;
        if (width && height && (width !== mBuffer.width || height !== mBuffer.height)) {
            allocateBuffer(width);
            if (mSimContext && typeof mSimContext.onResize === 'function') {
                mSimContext.onResize(mBuffer);
            }
            mConfig.gridSize = width;
            if (mParams?.gridSize?.updateDisplay) mParams.gridSize.updateDisplay();
        }
        const spec = mBufferSpec || resolveBufferSpec(mGLCtx, mBufferFormatName);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        mBuffer.read.attach(0);
        gl.texImage2D(gl.TEXTURE_2D, 0, spec.internalFormat, width, height, 0, spec.format, gl.FLOAT, fa);
        mBuffer.write.attach(0);
        gl.texImage2D(gl.TEXTURE_2D, 0, spec.internalFormat, width, height, 0, spec.format, gl.FLOAT, fa);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    }

    function captureBufferSnapshot() {
        const aux = (mSimContext && typeof mSimContext.captureAuxSnapshot === 'function')
            ? mSimContext.captureAuxSnapshot()
            : null;
        if (mBufferIO && mBufferIO.read) {
            const raw = mBufferIO.read();
            if (!raw) return null;
            const size = parseGridSize(mConfig.gridSize, 512);
            return {
                width:     mBufferIO.width  || size,
                height:    mBufferIO.height || size,
                stepCount: mStepCount,
                data:      new Float32Array(raw),
                aux,
            };
        }
        if (!mGLCtx || !mBuffer) return null;
        ensureInitialized();
        const data = _readBuffer();
        if (!data) return null;
        return {
            width:     mBuffer.width,
            height:    mBuffer.height,
            stepCount: mStepCount,
            data,
            aux,
        };
    }

    function restoreBufferSnapshot(snap) {
        if (!snap || !snap.data) return;
        mNeedsInit = false;
        _writeBuffer(snap.data, snap.width, snap.height);
        if (snap.aux !== undefined && snap.aux !== null && mSimContext && typeof mSimContext.restoreAuxSnapshot === 'function') {
            mSimContext.restoreAuxSnapshot(snap.aux);
        }
        mStepCount = snap.stepCount ?? 0;
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
        notify();
    }

    function pushBufferUndo(label, before, after) {
        if (!before || !after || !before.data || !after.data) return;
        const record = { before, after };
        mBufferUndoEntries.push(record);
        while (mBufferUndoEntries.length > MAX_BUFFER_UNDO) {
            const evicted = mBufferUndoEntries.shift();
            if (evicted.before) { evicted.before.data = null; evicted.before.aux = null; }
            if (evicted.after)  { evicted.after.data  = null; evicted.after.aux  = null; }
        }
        pushUndo({
            label,
            undo: () => { if (record.before && record.before.data) restoreBufferSnapshot(record.before); },
            redo: () => { if (record.after  && record.after.data)  restoreBufferSnapshot(record.after);  },
        });
    }

    function beginBufferEdit(label = 'draw stroke') {
        if (mPendingBufferEdit) return;
        const before = captureBufferSnapshot();
        if (!before) return;
        mPendingBufferEdit = { label, before, dirty: false };
    }

    function markBufferDirty() {
        if (mPendingBufferEdit) mPendingBufferEdit.dirty = true;
    }

    function endBufferEdit() {
        const pending = mPendingBufferEdit;
        mPendingBufferEdit = null;
        if (!pending || !pending.dirty) return;
        const after = captureBufferSnapshot();
        if (after) pushBufferUndo(pending.label, pending.before, after);
    }

    // ── params & undo watchers ────────────────────────────────────────────────

    function setupUndoWatchers() {
        if (mListUndo || !mParams) return;

        mListUndo = createParamListUndo({
            param:     () => mParams.workers,
            push:      pushUndo,
            label:     'pipeline',
            onApplied: (obj) => {
                if (mOnUndoSelect && obj) mOnUndoSelect(obj);
                notify();
                mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
            },
        });
        mFlushers.add(() => mListUndo.flush());

        mPipeUndo = createParamValueUndo({
            getValue: () => ({
                enabled:       !!mConfig.enabled,
                stepsPerFrame: mConfig.stepsPerFrame,
                gridSize:      mConfig.gridSize,
            }),
            setValue: (part) => {
                own(() => {
                    if ('enabled' in part)       mParams.enabled.setValue(part.enabled);
                    if ('stepsPerFrame' in part) mParams.stepsPerFrame.setValue(part.stepsPerFrame);
                    if ('gridSize' in part)      mParams.gridSize.setValue(part.gridSize);
                });
            },
            push:      pushUndo,
            label:     'pipeline',
            onApplied: () => {
                notify();
                mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
            },
        });
        mFlushers.add(() => mPipeUndo.flush());
    }

    function makeParams() {
        return ParamGroup({
            name: 'pipeline',
            params: {
                enabled:        ParamBool({   obj: mConfig, key: 'enabled',       name: 'enabled',      tooltip: 'Run pipeline simulation steps', onChange: onPipelineSettingChanged }),
                initSimulation: ParamFunc({   func: () => initSimulation(),       name: 'Initialize',   tooltip: 'Initialize simulation buffers' }),
                singleStep:     ParamFunc({   func: onSingleStep,                 name: 'Single step',  tooltip: 'Advance one pipeline pass' }),
                stepsPerFrame:  ParamInt({    obj: mConfig, key: 'stepsPerFrame', name: 'passes/frame', min: 0, max: 10000, tooltip: 'Pipeline passes per frame', onChange: onPipelineSettingChanged }),
                gridSize:       ParamInt({    obj: mConfig, key: 'gridSize',      min: 16, max: 4096, step: 1, name: 'grid size', tooltip: 'Simulation texture resolution (any integer 16–4096; resamples & scales physics parameters)', onFinishChange: onGridSizeChanged }),
                saveSimData:    ParamBool({   obj: mConfig, key: 'saveSimData',   name: 'save sim data', serializable: false, tooltip: 'Include GPU simulation buffers (.json.bin) when saving; turn off for lightweight presets' }),
                workers: ParamObjArray({
                    obj:      mWorkerHolder,
                    key:      'workers',
                    name:     'workers',
                    factory:  mFactory,
                    onChange: () => {
                        for (const w of mWorkerArray.getChildren()) {
                            if (typeof w.setOnChange === 'function') w.setOnChange(onWorkerChanged);
                        }
                        if (mListUndo) mListUndo.changed(mOwn > 0, mLoading > 0);
                        notify();
                        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
                    },
                }),
                buffer: ParamCustom({
                    getValue: getBufferData,
                    setValue: setBufferData,
                }),
                ...(mSimContext && typeof mSimContext.getAuxBufferData === 'function' ? {
                    auxBuffers: ParamCustom({
                        getValue: () => {
                            if (!mConfig.saveSimData) return undefined;
                            ensureInitialized();
                            return mSimContext.getAuxBufferData();
                        },
                        setValue: (data) => { if (data && typeof mSimContext.setAuxBufferData === 'function') mSimContext.setAuxBufferData(data); },
                    }),
                } : {}),
            },
        });
    }

    function getParams() {
        if (!mParams) {
            mParams = makeParams();
            setupUndoWatchers();
        }
        return mParams;
    }

    function setParamsMap(par, initialize = false) {
        if (!par) return;
        const params = getParams();
        mLoading++;
        try {
            own(() => {
                // Coerce legacy string gridSize (e.g. "512") to integer
                const incoming = (par.gridSize !== undefined)
                    ? { ...par, gridSize: parseGridSize(par.gridSize, 512) }
                    : par;
                params.setValue(incoming, initialize);
                for (const w of mWorkerArray.getChildren()) {
                    if (typeof w.setOnChange === 'function') w.setOnChange(onWorkerChanged);
                    if (mGroupTables && typeof w.setGroupTables === 'function') w.setGroupTables(mGroupTables);
                    if (mGroup && typeof w.setGroup === 'function') w.setGroup(mGroup);
                }
            });
            mStepCount = 0;
            if (par.buffer) {
                mNeedsInit = false;
            } else if (par.workers) {
                mNeedsInit = true;
            }
            if (mListUndo) {
                mListUndo.changed(true, !!initialize);
                mListUndo.rebase();
            }
            if (mPipeUndo) {
                mPipeUndo.changed(true, !!initialize);
                mPipeUndo.rebase();
            }
            if (initialize) {
                mUndoStack.clear();
                mBufferUndoEntries.length = 0;
            }
            own(() => notify({ load: !!initialize }));
        } finally {
            mLoading--;
        }
    }

    // ── lifecycle ─────────────────────────────────────────────────────────────

    function init(glCtx) {
        if (DEBUG) console.log(`${MYNAME}.init()`);
        mGLCtx = glCtx;

        const size = parseGridSize(mConfig.gridSize, 512);
        allocateBuffer(size);

        if (mSimContext && typeof mSimContext.init === 'function') {
            mSimContext.init(glCtx, mBuffer);
        }
        if (mGroupTables && mSimContext && typeof mSimContext.setGroupTables === 'function') {
            mSimContext.setGroupTables(mGroupTables);
        }
        if (mGroup && mSimContext && typeof mSimContext.setGroup === 'function') {
            mSimContext.setGroup(mGroup);
        }

        for (const worker of mWorkerArray.getChildren()) {
            if (typeof worker.init === 'function') {
                worker.init(glCtx, mSimContext);
                worker.__pmInited = true;
            }
            if (mGroupTables && typeof worker.setGroupTables === 'function') {
                worker.setGroupTables(mGroupTables);
            }
            if (mGroup && typeof worker.setGroup === 'function') {
                worker.setGroup(mGroup);
            }
        }

        getParams();

        // Defer shader execution until async shader compilation finishes (or first use)
        mNeedsInit = true;
    }

    function getRequiredPrograms(ctx = {}) {
        const specs = [];
        const pCtx = { ...ctx, needsInit: mNeedsInit };
        for (const worker of mWorkerArray.getChildren()) {
            if (worker && typeof worker.getRequiredPrograms === 'function') {
                const list = worker.getRequiredPrograms(pCtx);
                if (Array.isArray(list)) specs.push(...list);
            }
        }
        return specs;
    }

    function ensureInitialized() {
        if (!mNeedsInit || !mBuffer || !mGLCtx) return;
        mNeedsInit = false;
        _runInitialize();
    }

    // ── processing ────────────────────────────────────────────────────────────

    function countPassSteps() {
        let total = 0;
        for (const w of mWorkerArray.getChildren()) {
            if (w && w.enabled !== false && typeof w.getStepsCount === 'function') {
                total += Math.max(0, w.getStepsCount() || 0);
            }
        }
        return total || 1;
    }

    function process(time) {
        if (!mConfig.enabled) return;
        ensureInitialized();
        const perPass = countPassSteps();
        for (let s = 0; s < mConfig.stepsPerFrame; s++) {
            for (const worker of mWorkerArray.getChildren()) {
                worker.process(mBuffer, time, mSimContext);
            }
            mStepCount += perPass;
        }
    }

    function doStep() {
        process(0);
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
    }

    function onSingleStep() {
        ensureInitialized();
        for (const worker of mWorkerArray.getChildren()) {
            worker.process(mBuffer, 0, mSimContext);
        }
        mStepCount += countPassSteps();
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
        notify();
    }

    // ── initialisation & restart ──────────────────────────────────────────────

    function _runInitialize() {
        if (mSimContext && typeof mSimContext.beforeInitialize === 'function') {
            mSimContext.beforeInitialize(mBuffer);
        }
        for (const worker of mWorkerArray.getChildren()) {
            if (typeof worker.initialize === 'function') {
                worker.initialize(mBuffer, mSimContext);
            }
        }
    }

    function initSimulation(opt = {}) {
        if (DEBUG) console.log(`${MYNAME}.initSimulation()`);
        const recordUndo = opt.recordUndo !== false;
        const label = opt.label || 'simulation: initialize';
        const before = recordUndo ? captureBufferSnapshot() : null;
        mNeedsInit = false;
        _runInitialize();
        mStepCount = 0;
        const after = recordUndo ? captureBufferSnapshot() : null;
        if (before && after) pushBufferUndo(label, before, after);
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
        notify();
    }

    function restart() {
        initSimulation({ recordUndo: true, label: 'simulation: restart' });
    }

    // ── group ─────────────────────────────────────────────────────────────────

    function setGroupTables(tables) {
        mGroupTables = tables;
        if (mSimContext && typeof mSimContext.setGroupTables === 'function') {
            mSimContext.setGroupTables(tables);
        }
        for (const worker of mWorkerArray.getChildren()) {
            if (typeof worker.setGroupTables === 'function') {
                worker.setGroupTables(tables);
            }
        }
    }

    function onPresentationChanged(info) {
        if (mSimContext && typeof mSimContext.onPresentationChanged === 'function') {
            mSimContext.onPresentationChanged(info);
        }
        for (const worker of mWorkerArray.getChildren()) {
            if (typeof worker.onPresentationChanged === 'function') {
                worker.onPresentationChanged(info);
            }
        }
    }

    function setGroup(group) {
        mGroup = group;
        if (mSimContext && typeof mSimContext.setGroup === 'function') {
            mSimContext.setGroup(group);
        }
        for (const worker of mWorkerArray.getChildren()) {
            if (typeof worker.setGroup === 'function') {
                worker.setGroup(group);
            }
        }
    }

    function getGroup() {
        return mGroup;
    }

    function applySymmetry(which, opt = {}) {
        if (!mBuffer || mLoading > 0) return;
        ensureInitialized();
        for (const worker of mWorkerArray.getChildren()) {
            const name = typeof worker.getClassName === 'function' ? worker.getClassName()
                       : (typeof worker.getName === 'function' ? worker.getName() : '');
            if (/Symmetrization/i.test(String(name)) && typeof worker.process === 'function') {
                worker.process(mBuffer, 0, mSimContext, which, opt);
            }
        }
        if (!opt || !opt.silent) {
            mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
        }
    }

    function runResamplePass({ source, isArray = false, srcLayer = 0, target, width, height, map, hasGroup = false, isVector = false, foldIterations = 24 }) {
        if (!mGLCtx || !mGLCtx.gl || !source || !target || !map) return false;
        const gl = mGLCtx.gl;
        initFragments(RESAMPLE_FRAGS);
        if (!mResampleGroupSampler) {
            mResampleGroupSampler = DataPacking.createGroupDataSampler(gl);
        }
        const progName = isArray ? 'gridResampleArray' : 'gridResample';
        const prog = Resample_programs.getProgram(gl, progName);
        if (!prog) return false;

        gl.disable(gl.BLEND);
        gl.viewport(0, 0, width, height);
        prog.bind();
        prog.setUniforms({
            u_aspect:        1.0,
            u_scale:         1.0,
            u_rotation:      0.0,
            u_center:        [0.0, 0.0],
            uMapA:           map.a,
            uMapB:           map.b,
            uMapC:           map.c,
            uMapD:           map.d,
            uHasGroup:       !!hasGroup,
            uGroupData:      mResampleGroupSampler,
            uFoldIterations: foldIterations | 0,
            uIsVector:       !!isVector,
            ...(isArray ? { tSourceArray: source, uSrcLayer: srcLayer | 0 } : { tSource: source }),
        });
        prog.blit(target);
        return true;
    }

    function resampleToPose({
        oldPose,
        newPose,
        newSize = null,
        oldGroup = null,
        foldIterations = 24,
        recordUndo = true,
        label = 'grid auto-fit',
    } = {}) {
        if (!mGLCtx || !mGLCtx.gl || !mBuffer || !oldPose || !newPose) return false;
        ensureInitialized();
        const gl = mGLCtx.gl;
        const spec = mBufferSpec || resolveBufferSpec(mGLCtx, mBufferFormatName);
        const targetSize = parseGridSize(newSize ?? mBuffer.width, mBuffer.width);
        const map = poseResampleMatrix(oldPose, newPose);
        const before = recordUndo ? captureBufferSnapshot() : null;

        initFragments(RESAMPLE_FRAGS);
        if (!mResampleGroupSampler) {
            mResampleGroupSampler = DataPacking.createGroupDataSampler(gl);
        }
        const foldGroup = oldGroup || mGroup;
        const hasGroup = !!(foldGroup && typeof foldGroup.getFundDomain === 'function' && foldGroup.getFundDomain().length > 0);
        if (hasGroup) {
            DataPacking.packGroupToSampler(gl, mResampleGroupSampler, foldGroup);
        }

        const srcBuffer = mBuffer;
        const dstBuffer = createDoubleFBO(gl, targetSize, targetSize, spec.internalFormat, spec.format, spec.type, spec.filtering);
        if (!dstBuffer) return false;
        dstBuffer.internalFormat = spec.internalFormat;

        const okRead = runResamplePass({
            source: srcBuffer.read,
            target: dstBuffer.read,
            width:  targetSize,
            height: targetSize,
            map,
            hasGroup,
            foldIterations,
        });
        const okWrite = okRead && runResamplePass({
            source: srcBuffer.read,
            target: dstBuffer.write,
            width:  targetSize,
            height: targetSize,
            map,
            hasGroup,
            foldIterations,
        });
        if (!okRead || !okWrite) {
            disposeDoubleFBO(gl, dstBuffer);
            return false;
        }

        if (mSimContext && typeof mSimContext.resamplePose === 'function') {
            mSimContext.resamplePose({
                map,
                newSize: targetSize,
                hasGroup,
                foldIterations,
                runResample: runResamplePass,
            });
        }

        mBuffer = dstBuffer;
        disposeDoubleFBO(gl, srcBuffer);
        mConfig.gridSize = targetSize;
        if (mParams?.gridSize?.updateDisplay) mParams.gridSize.updateDisplay();
        if (mSimContext && typeof mSimContext.onResize === 'function') {
            mSimContext.onResize(mBuffer);
        }

        const after = recordUndo ? captureBufferSnapshot() : null;
        if (before && after) pushBufferUndo(label, before, after);
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
        notify();
        return true;
    }

    // ── buffer save / load ────────────────────────────────────────────────────

    function _getLegacyData()     { return fa2str(_readBuffer()); }
    function _setLegacyData(data) { _writeBuffer(str2fa(data.buffer), data.width, data.height); }

    function getBufferData() {
        if (!mConfig.saveSimData || !mBuffer) return undefined;
        ensureInitialized();
        const spec = mBufferSpec || resolveBufferSpec(mGLCtx, mBufferFormatName);
        return saveBufferData({
            name:          `${MYNAME}.simData`,
            width:         mBuffer.width,
            height:        mBuffer.height,
            components:    spec.components,
            useBinary:     true,
            readData:      _readBuffer,
            getLegacyData: _getLegacyData,
        });
    }

    function setBufferData(data) {
        if (!data || (!mBuffer && !mBufferIO)) return;
        mNeedsInit = false;
        mStepCount = 0;
        loadBufferData(data, {
            name:        MYNAME,
            writeData:   _writeBuffer,
            writeLegacy: _setLegacyData,
        });
    }

    // ── pattern data & status telemetry ───────────────────────────────────────

    function getPatternData() {
        ensureInitialized();
        if (mSimContext && typeof mSimContext.getPatternData === 'function') {
            return mSimContext.getPatternData(mBuffer);
        }
        return makePatternData({ mainBuffer: mBuffer });
    }

    function getStatusText() {
        const size = mBuffer ? mBuffer.width : parseGridSize(mConfig.gridSize, 512);
        const parts = [`${size}\u00B2`];
        if (mSimContext && typeof mSimContext.getStatusSuffix === 'function') {
            const extra = mSimContext.getStatusSuffix();
            if (extra) parts.push(extra);
        }
        if (mStepCount > 0) parts.push(`step ${mStepCount.toLocaleString()}`);
        return parts.join(' \u00B7 ');
    }

    function getWorkerKinds() {
        return mFactory.getNames().map(name => ({
            name,
            label: mFactory.getLabel ? mFactory.getLabel(name) : name,
        }));
    }

    function getBrushInfo() {
        for (const w of mWorkerArray.getChildren()) {
            if (w && typeof w.getBrushInfo === 'function') {
                const info = w.getBrushInfo();
                if (info) return info;
            }
        }
        return null;
    }

    function getQuickActions() {
        const actions = [];
        for (const w of mWorkerArray.getChildren()) {
            if (w && typeof w.getQuickActions === 'function') {
                const list = w.getQuickActions();
                if (Array.isArray(list)) actions.push(...list);
            }
        }
        return actions;
    }

    // ── events ────────────────────────────────────────────────────────────────

    function addEventListener(evtType, listener) {
        mEventDispatcher.addEventListener(evtType, listener);
    }

    function removeEventListener(evtType, listener) {
        mEventDispatcher.removeEventListener(evtType, listener);
    }

    function emitEvent(evt) {
        mEventDispatcher.dispatchEvent(evt);
    }

    function dispose(glOverride = null) {
        const gl = glOverride || (mGLCtx && mGLCtx.gl) || null;
        if (mSimContext && typeof mSimContext.dispose === 'function') {
            try { mSimContext.dispose(gl); } catch (_) { /* ignore */ }
        }
        if (mWorkerArray) {
            for (const w of mWorkerArray.getChildren()) {
                if (w && typeof w.dispose === 'function') {
                    try { w.dispose(gl); } catch (_) { /* ignore */ }
                }
            }
        }
        if (gl) {
            disposeDoubleFBO(gl, mBuffer);
            if (mResampleGroupSampler && gl.deleteTexture) {
                try { gl.deleteTexture(mResampleGroupSampler); } catch (_) { /* ignore */ }
            }
        }
        mBuffer = null;
        mResampleGroupSampler = null;
        mBufferUndoEntries.length = 0;
        mPendingBufferEdit = null;
        mListeners.clear();
        mFlushers.clear();
        mGLCtx = null;
    }

    // ── public API ────────────────────────────────────────────────────────────

    const myself = {
        init,
        dispose,
        getRequiredPrograms,
        getName:            () => MYNAME,
        getClassName:       () => MYNAME,
        getParams,
        setParamsMap,
        addEventListener,
        removeEventListener,
        emitEvent,
        addListener,
        removeListener,
        notifyUserChange:   onWorkerChanged,
        setGroup,
        setGroupTables,
        onPresentationChanged,
        getGroup,
        applySymmetry,
        initSimulation,
        restart,
        doStep,
        singleStep:         onSingleStep,
        getWorkers:         () => mWorkerArray.getChildren(),
        getWorkerKinds,
        getBrushInfo,
        getQuickActions,
        getStepCount:       () => mStepCount,
        getGridSize:        () => (mBuffer ? mBuffer.width : parseGridSize(mConfig.gridSize, 512)),
        getGridSizes:       () => GRID_SIZES.map(v => parseInt(v, 10)),
        resampleToPose,
        getBufferFormat:    () => mBufferFormatName,
        getSimContext:      () => mSimContext,
        setColorStyleGetter: (fn) => { mSimContext?.setColorStyleGetter?.(fn); },
        getFieldSpecs: () => {
            if (mSimContext && typeof mSimContext.getFieldSpecs === 'function') {
                return mSimContext.getFieldSpecs(mBuffer);
            }
            const pd = getPatternData();
            return (pd && typeof pd.getFields === 'function') ? pd.getFields() : [];
        },
        usesFluidColorLayers:   () => !!(mSimContext && typeof mSimContext.getFluidColorLayers === 'function' && mSimContext.isColorSymActive && mSimContext.isColorSymActive()),
        usesComplexColorLayers: () => !!(mSimContext && typeof mSimContext.getComplexColorLayers === 'function' && (
            (typeof mSimContext.isPhaseTwistActive === 'function' && mSimContext.isPhaseTwistActive())
            || (!(typeof mSimContext.getFluidColorLayers === 'function' && mSimContext.isColorSymActive && mSimContext.isColorSymActive())
                && (mSimContext.isAnyColorSymActive ? mSimContext.isAnyColorSymActive() : (mSimContext.isColorSymActive && mSimContext.isColorSymActive())))
        )),
        getComplexColorMode: () => {
            if (!mSimContext) return null;
            if (typeof mSimContext.isPhaseTwistActive === 'function' && mSimContext.isPhaseTwistActive()) return 'phase-twist';
            if (mSimContext.isColorSymActive && mSimContext.isColorSymActive()) return 'subgroup';
            return null;
        },
        getStatusText,
        getPatternData,
        ...(mSimContext && typeof mSimContext.getComponentTree === 'function'
            ? { getComponentTree: () => mSimContext.getComponentTree() }
            : {}),
        ...(typeof options.createUITool === 'function'
            ? { createUITool: (host) => options.createUITool({ ...host, pipeline: myself, simContext: mSimContext }) }
            : (mSimContext && typeof mSimContext.createUITool === 'function'
                ? { createUITool: (host) => mSimContext.createUITool({ ...host, pipeline: myself, simContext: mSimContext }) }
                : {})),
        // buffer edit undo hooks for DrawingToolRenderer
        beginBufferEdit,
        markBufferDirty,
        endBufferEdit,
        // unified workspace undo/redo
        pushUndo,
        undo,
        redo,
        canUndo:            () => mUndoStack.canUndo(),
        canRedo:            () => mUndoStack.canRedo(),
        undoLabel:          () => mUndoStack.undoLabel(),
        redoLabel:          () => mUndoStack.redoLabel(),
        clearUndo:          () => { mUndoStack.clear(); mBufferUndoEntries.length = 0; },
        addUndoFlush:       (fn) => { if (typeof fn === 'function') mFlushers.add(fn); },
        setOnUndoSelect:    (fn) => { mOnUndoSelect = fn; },
        getToolboxCommands,
        canAnimate:         true,
        canBend:            () => true,
    };

    return myself;

} // PipelineManager


/**
 * Creates a patternCreator-compatible object for SymRenderer.
 */
function makePipelineManagerCreator(options) {
    return {
        create:       () => PipelineManager(options),
        getName:      () => MYNAME,
        getClassName: () => MYNAME,
    };
}

export { PipelineManager, makePipelineManagerCreator, GRID_SIZES, MAX_BUFFER_UNDO };
