/*
  tests/symsim/pipeline_and_undo.mjs — Phase 1 + Phase 2 verification for SymSim:
    1. PipelineManager worker CRUD, unique IDs, listeners, getWorkerKinds, getRequiredPrograms, status telemetry
    2. PipelineManager unified UndoStack: worker list, worker params, pipeline settings, doc load, SymmetryUndo
    3. Bounded RG32F buffer snapshot ring buffer (initSimulation, restart, Draw strokes, eviction at MAX_BUFFER_UNDO)
    4. PipelinePanel helpers (pipelineNodes, pipelineListIndex)
    5. Gray-Scott & Ginzburg-Landau presets, bounds, aliases, and GrayScottInitializer feed/kill sync
    6. GrayScottUpgradeData & GinzburgLandauUpgradeData backward compatibility
    7. SymSim HTML/CSS/boot-loader/legacy-cleanup repository integrity checks
*/

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const listeners = new Map();
const fakeEl = () => ({
    style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; } },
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
    clientWidth: 300,
    clientHeight: 200,
    offsetWidth: 300,
    offsetHeight: 200,
    firstChild: null,
    children: [],
});
const fakeHead = fakeEl();
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { search: '', hash: '', pathname: '/apps/symsim/gray_scott/symsim_gray_scott_wp.html' },
    addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
    },
    dispatchEvent(evt) {
        for (const fn of listeners.get(evt.type) || []) fn(evt);
    },
};
globalThis.document = {
    createElement: fakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: (tag) => (tag === 'head' ? [fakeHead] : []),
    head: fakeHead,
    body: fakeEl(),
    documentElement: fakeEl(),
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

const {
    PipelineManager,
    MAX_BUFFER_UNDO,
    GRID_SIZES,
    pipelineNodes,
    pipelineListIndex,
    SymmetrizationWorker,
    MaskWorker,
} = await import('../../lib/symhublib/symhublib.js');

const {
    ObjectFactory,
    ParamBool,
    ParamFloat,
    ParamString,
    ParamInt,
} = await import('../../lib/uilib/uilib.js');

const {
    GrayScottPresets,
    GrayScottWorker,
    GrayScottInitializer,
    GrayScottUpgradeData,
} = await import('../../apps/symsim/gray_scott/js/modules.js');
const { makeGSWorkerFactory } = await import('../../apps/symsim/gray_scott/js/gray_scott_app.js');

const {
    GinzburgLandauPresets,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    GinzburgLandauUpgradeData,
} = await import('../../apps/symsim/ginzburg_landau/js/modules.js');
const { makeGLWorkerFactory } = await import('../../apps/symsim/ginzburg_landau/js/ginzburg_landau_app.js');

const waitTask = () => new Promise(resolve => setTimeout(resolve, 15));

async function asUserGesture(fn) {
    globalThis.window.dispatchEvent({ type: 'pointerdown', buttons: 1 });
    fn();
    globalThis.window.dispatchEvent({ type: 'pointerup', buttons: 0 });
    await waitTask();
}

// ── Headless fake worker + fake RG32F buffer IO ──────────────────────────────
function makeFakeWorker(className, defaultId, opts = {}) {
    const cfg = { enabled: opts.enabled ?? true, gain: opts.gain ?? 1.0, stepsCount: opts.stepsCount ?? 4 };
    const idRef = { id: opts.id ?? defaultId };
    let onChange = null;
    let onIdChange = null;
    let params = null;
    const initFill = opts.initFill ?? 0.25;

    function notify() { if (onChange) onChange(); }

    function getParams() {
        if (!params) {
            params = {
                id:         ParamString({ obj: idRef, key: 'id', name: 'id', onChange: () => { if (onIdChange) onIdChange(); notify(); } }),
                enabled:    ParamBool({ obj: cfg, key: 'enabled', name: 'enabled', onChange: notify }),
                gain:       ParamFloat({ obj: cfg, key: 'gain', min: 0, max: 10, step: 0.1, onChange: notify }),
                stepsCount: ParamInt({ obj: cfg, key: 'stepsCount', min: 1, max: 100, onChange: notify }),
            };
        }
        return params;
    }

    return {
        init() {},
        getRequiredPrograms(ctx = {}) {
            if (!cfg.enabled) return [];
            if (opts.isInit) return ctx.needsInit ? [{ builder: { isCompiled: () => false }, name: 'initProg', label: 'Init' }] : [];
            return [{ builder: { isCompiled: () => false }, name: className + '_prog', label: className }];
        },
        initialize(buf) {
            if (!cfg.enabled || !opts.isInit) return;
            if (opts.onInitialize) opts.onInitialize(cfg.gain, initFill);
        },
        process() {
            if (!cfg.enabled || opts.isInit) return;
            if (opts.onProcess) opts.onProcess(cfg.gain);
        },
        getStepsCount: () => (opts.isInit ? 0 : cfg.stepsCount),
        getId:         () => idRef.id,
        setId:         (id) => { idRef.id = id; },
        setOnIdChange: (fn) => { onIdChange = fn; },
        setOnChange:   (fn) => { onChange = fn; },
        getName:       () => idRef.id,
        getClassName:  () => className,
        getParams,
        get enabled()  { return !!cfg.enabled; },
    };
}

function makeHeadlessPipeline(extraOpts = {}) {
    let bufData = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]); // 2x2 RG32F
    let initCalls = 0;

    const bufferIO = {
        width:  2,
        height: 2,
        read:   () => bufData,
        write:  (fa) => { bufData = new Float32Array(fa); },
    };

    const workerFactory = () => ObjectFactory({
        defaultName: 'SimWorker',
        infoArray: [
            {
                name: 'InitWorker',
                label: 'Fake Init',
                creator: () => makeFakeWorker('InitWorker', 'Init', {
                    isInit: true,
                    onInitialize: (gain) => {
                        initCalls++;
                        bufData.fill(initCalls * 10 + gain);
                    },
                }),
            },
            {
                name: 'SimWorker',
                label: 'Fake Sim',
                creator: () => makeFakeWorker('SimWorker', 'Sim', {
                    stepsCount: 6,
                    onProcess: (gain) => {
                        bufData[0] += gain;
                    },
                }),
            },
            {
                name: 'SymWorker',
                label: 'Fake Sym',
                creator: () => makeFakeWorker('SymWorker', 'Sym', { stepsCount: 0 }),
            },
        ],
    });

    const pm = PipelineManager({
        gridSize: 512,
        bufferIO,
        workerFactory,
        defaultWorkers: (f) => [
            f.getObject('InitWorker'),
            f.getObject('SimWorker'),
            f.getObject('SymWorker'),
        ],
        ...extraOpts,
    });

    return {
        pm,
        getBuf: () => bufData,
        setBuf: (arr) => { bufData = new Float32Array(arr); },
        getInitCalls: () => initCalls,
    };
}

// ═════════════════════════════════════════════════════════════════════════════
//  1. PipelineManager: Worker CRUD, Listeners, Telemetry, Async Shader Specs
// ═════════════════════════════════════════════════════════════════════════════
{
    const { pm } = makeHeadlessPipeline();
    assert.deepEqual(GRID_SIZES, ['64', '128', '256', '512', '1024', '2048']);
    assert.equal(MAX_BUFFER_UNDO, 6);
    assert.equal(pm.getWorkers().length, 3);
    assert.deepEqual(pm.getWorkers().map(w => w.getId()), ['Init', 'Sim', 'Sym']);

    // getWorkerKinds returns all factory entries
    const kinds = pm.getWorkerKinds();
    assert.deepEqual(kinds.map(k => k.name), ['InitWorker', 'SimWorker', 'SymWorker']);
    assert.deepEqual(kinds.map(k => k.label), ['Fake Init', 'Fake Sim', 'Fake Sym']);

    // getRequiredPrograms reflects enabled workers & needsInit flag
    const reqInit = pm.getRequiredPrograms({ needsInit: true });
    // Before init() is called, mNeedsInit is false so InitWorker does not emit unless needsInit is set in pm
    assert.ok(reqInit.some(s => s.name === 'SimWorker_prog'));

    // Status text starts with grid size and updates after singleStep/doStep
    assert.equal(pm.getStatusText(), '512\u00B2');
    pm.singleStep();
    assert.equal(pm.getStepCount(), 6);
    assert.ok(pm.getStatusText().includes('512\u00B2') && pm.getStatusText().includes('step 6'));

    pm.doStep();
    assert.equal(pm.getStepCount(), 12);

    // Listener receives notifications on worker param edits
    let listenerCalls = 0;
    const listener = () => { listenerCalls++; };
    pm.addListener(listener);
    pm.getWorkers()[1].getParams().gain.setValue(2.5);
    assert.ok(listenerCalls >= 1);
    pm.removeListener(listener);
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. PipelineManager Unified UndoStack (Worker List, Params, Settings, Load)
// ═════════════════════════════════════════════════════════════════════════════
{
    const { pm } = makeHeadlessPipeline();
    const params = pm.getParams();
    let undoEvents = 0;
    let selectedByUndo = null;
    pm.addEventListener('undoChanged', () => { undoEvents++; });
    pm.setOnUndoSelect((obj) => { selectedByUndo = obj; });

    assert.equal(pm.canUndo(), false);
    assert.equal(pm.canRedo(), false);

    // Toolbox commands reflect live undo/redo availability
    const cmds = pm.getToolboxCommands();
    assert.deepEqual(cmds.map(c => c.name), ['undo', 'redo']);
    assert.equal(cmds[0].enabled(), false);
    assert.equal(cmds[1].enabled(), false);

    // 2a. Edit worker parameter -> undo -> redo
    const sim = pm.getWorkers()[1];
    await asUserGesture(() => {
        sim.getParams().gain.setValue(3.5);
    });
    assert.equal(pm.canUndo(), true);
    assert.ok(undoEvents > 0);
    assert.equal(cmds[0].enabled(), true);
    assert.ok(cmds[0].getTitle().includes('undo:'));

    pm.undo();
    assert.equal(pm.getWorkers()[1].getParams().gain.getValue(), 1.0);
    assert.equal(pm.canRedo(), true);
    assert.equal(selectedByUndo, pm.getWorkers()[1]);

    pm.redo();
    assert.equal(pm.getWorkers()[1].getParams().gain.getValue(), 3.5);

    // 2b. Add worker -> unique ID guaranteed -> undo removes it -> redo restores it
    await asUserGesture(() => {
        params.workers.addChild('SimWorker', 2);
    });
    assert.equal(pm.getWorkers().length, 4);
    assert.equal(pm.getWorkers()[2].getId(), 'Sim 2');

    pm.undo();
    assert.equal(pm.getWorkers().length, 3);
    pm.redo();
    assert.equal(pm.getWorkers().length, 4);
    assert.equal(pm.getWorkers()[2].getId(), 'Sim 2');

    // 2c. Move worker -> undo restores order
    await asUserGesture(() => {
        params.workers.moveChildTo(2, 1);
    });
    assert.deepEqual(pm.getWorkers().map(w => w.getId()), ['Init', 'Sim 2', 'Sim', 'Sym']);

    pm.undo();
    assert.deepEqual(pm.getWorkers().map(w => w.getId()), ['Init', 'Sim', 'Sim 2', 'Sym']);

    // 2d. Rename worker -> undo restores old name
    await asUserGesture(() => {
        params.workers.setChildId(2, 'SecondarySim');
    });
    assert.equal(pm.getWorkers()[2].getId(), 'SecondarySim');
    pm.undo();
    assert.equal(pm.getWorkers()[2].getId(), 'Sim 2');

    // 2e. Pipeline setting change (stepsPerFrame, gridSize) -> undo -> redo
    await asUserGesture(() => {
        params.stepsPerFrame.setValue(4);
    });
    assert.equal(params.stepsPerFrame.getValue(), 4);
    pm.undo();
    assert.equal(params.stepsPerFrame.getValue(), 1);
    pm.redo();
    assert.equal(params.stepsPerFrame.getValue(), 4);

    await asUserGesture(() => {
        params.gridSize.setValue('1024');
    });
    assert.equal(params.gridSize.getValue(), 1024);
    assert.equal(pm.getGridSize(), 1024);
    pm.undo();
    assert.equal(params.gridSize.getValue(), 512);

    // Arbitrary non-POT integer gridSize (e.g. 300) supported directly
    await asUserGesture(() => {
        params.gridSize.setValue(300);
    });
    assert.equal(params.gridSize.getValue(), 300);
    assert.equal(pm.getGridSize(), 300);
    pm.undo();
    assert.equal(params.gridSize.getValue(), 512);

    // 2f. External pushUndo & addUndoFlush
    let flushed = 0;
    let extVal = 0;
    pm.addUndoFlush(() => { flushed++; });
    pm.pushUndo({
        label: 'external edit',
        undo: () => { extVal = 0; },
        redo: () => { extVal = 99; },
    });
    extVal = 99;
    pm.undo();
    assert.equal(extVal, 0);
    assert.ok(flushed >= 1);
    pm.redo();
    assert.equal(extVal, 99);

    // 2g. Document load (initialize = true) clears undo history cleanly
    const snapshot = params.getValue();
    pm.setParamsMap(snapshot, true);
    assert.equal(pm.canUndo(), false);
    assert.equal(pm.canRedo(), false);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. Bounded RG32F Buffer Snapshot Ring Buffer (Init, Restart, Draw, Eviction)
// ═════════════════════════════════════════════════════════════════════════════
{
    const { pm, getBuf, setBuf } = makeHeadlessPipeline();
    pm.getParams();

    // 3a. initSimulation() captures before/after buffer & step count
    setBuf([1, 2, 3, 4, 5, 6, 7, 8]);
    pm.singleStep(); // stepCount -> 6, buf[0] -> 2
    assert.equal(pm.getStepCount(), 6);
    const beforeInit = Array.from(getBuf());

    pm.initSimulation();
    assert.equal(pm.getStepCount(), 0);
    assert.equal(pm.undoLabel(), 'simulation: initialize');
    const afterInit = Array.from(getBuf());
    assert.notDeepEqual(afterInit, beforeInit);

    pm.undo();
    assert.deepEqual(Array.from(getBuf()), beforeInit);
    assert.equal(pm.getStepCount(), 6);

    pm.redo();
    assert.deepEqual(Array.from(getBuf()), afterInit);
    assert.equal(pm.getStepCount(), 0);

    // 3b. restart() captures 'simulation: restart'
    pm.singleStep();
    const beforeRestart = Array.from(getBuf());
    pm.restart();
    assert.equal(pm.undoLabel(), 'simulation: restart');
    assert.equal(pm.getStepCount(), 0);
    pm.undo();
    assert.deepEqual(Array.from(getBuf()), beforeRestart);
    assert.equal(pm.getStepCount(), 6);

    // 3c. Draw stroke beginBufferEdit / markBufferDirty / endBufferEdit
    const beforeDraw = Array.from(getBuf());
    pm.beginBufferEdit('draw stroke');
    // Unmodified stroke does NOT push an undo entry
    pm.endBufferEdit();
    assert.equal(pm.undoLabel(), 'simulation: initialize'); // still previous entry

    pm.beginBufferEdit('draw stroke');
    const painted = Array.from(beforeDraw);
    painted[3] = 42.5;
    setBuf(painted);
    pm.markBufferDirty();
    pm.endBufferEdit();

    assert.equal(pm.undoLabel(), 'draw stroke');
    pm.undo();
    assert.deepEqual(Array.from(getBuf()), beforeDraw);
    pm.redo();
    assert.deepEqual(Array.from(getBuf()), painted);

    // 3d. Ring-buffer eviction beyond MAX_BUFFER_UNDO (6)
    pm.clearUndo();
    const states = [];
    setBuf([0, 0, 0, 0, 0, 0, 0, 0]);
    states.push(Array.from(getBuf()));

    const totalStrokes = MAX_BUFFER_UNDO + 3; // 9 strokes -> oldest 3 evicted, newest 6 kept
    for (let k = 1; k <= totalStrokes; k++) {
        pm.beginBufferEdit(`stroke ${k}`);
        setBuf([k, k, k, k, k, k, k, k]);
        pm.markBufferDirty();
        pm.endBufferEdit();
        states.push(Array.from(getBuf()));
    }

    // Undoing the newest MAX_BUFFER_UNDO strokes restores exact snapshots
    for (let step = 0; step < MAX_BUFFER_UNDO; step++) {
        pm.undo();
        const expectedIdx = totalStrokes - 1 - step;
        assert.deepEqual(Array.from(getBuf()), states[expectedIdx],
            `undo step ${step + 1} should restore state ${expectedIdx}`);
    }

    // Undoing past MAX_BUFFER_UNDO does NOT crash (evicted snapshots are no-ops)
    const frozenState = Array.from(getBuf());
    pm.undo();
    pm.undo();
    assert.deepEqual(Array.from(getBuf()), frozenState);
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. PipelinePanel Helpers (pipelineNodes & pipelineListIndex)
// ═════════════════════════════════════════════════════════════════════════════
{
    const { pm } = makeHeadlessPipeline();
    const workers = pm.getWorkers();
    const keyOf = (w) => 'k_' + w.getId();

    const nodes = pipelineNodes(pm, keyOf, keyOf(workers[1]));
    // LayerList renders bottom-to-top, so index 0 (Init) is LAST in nodes (top of UI)
    assert.deepEqual(nodes.map(n => n.name), ['Sym', 'Sim', 'Init']);
    assert.equal(nodes[1].active, true);
    assert.equal(nodes[0].dimmed, undefined);

    // Whole-pipeline disabled dims all rows
    pm.getParams().enabled.setValue(false);
    const dimmedNodes = pipelineNodes(pm, keyOf, keyOf(workers[1]));
    assert.ok(dimmedNodes.every(n => n.dimmed === true));

    // pipelineListIndex converts bottom-first LayerList index back to execution index
    assert.equal(pipelineListIndex(3, 2), 0); // top row -> index 0
    assert.equal(pipelineListIndex(3, 1), 1);
    assert.equal(pipelineListIndex(3, 0), 2); // bottom row -> index 2
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Gray-Scott & Ginzburg-Landau Presets, Ranges, and Feed/Kill Sync
// ═════════════════════════════════════════════════════════════════════════════
{
    // Gray-Scott presets: unique names & legacy aliases resolve
    const gsNames = GrayScottPresets.names;
    assert.ok(Array.isArray(gsNames) && gsNames.length > 20);
    assert.equal(new Set(gsNames).size, gsNames.length, 'Gray-Scott preset names must be unique');
    assert.ok(!gsNames.some(n => /lengh|Equilibrioum|mases|\*zeta\)/i.test(n)), 'Gray-Scott preset typos fixed');
    assert.ok(GrayScottPresets['The U-Skate (variable lengh)'], 'legacy alias "The U-Skate (variable lengh)" resolves');
    assert.ok(GrayScottPresets['Equilibrioum 4'], 'legacy alias "Equilibrioum 4" resolves');
    assert.ok(GrayScottPresets['super resonant mases (theta)'], 'legacy alias "super resonant mases (theta)" resolves');
    assert.ok(GrayScottPresets['Pulsating solitons *zeta)'], 'legacy alias "Pulsating solitons *zeta)" resolves');

    // Ginzburg-Landau presets: unique names, all alpha/beta inside [-0.5, 3.0], and inside diagram bounds
    const glNames = GinzburgLandauPresets.names;
    const glBounds = GinzburgLandauPresets.getBounds();
    assert.ok(Array.isArray(glNames) && glNames.length >= 12);
    assert.equal(new Set(glNames).size, glNames.length, 'Ginzburg-Landau preset names must be unique');
    for (const name of glNames) {
        const p = GinzburgLandauPresets[name].params;
        assert.ok(p.alpha >= -0.5 && p.alpha <= 3.0, `GL preset ${name} alpha=${p.alpha} in [-0.5, 3.0]`);
        assert.ok(p.beta  >= -0.5 && p.beta  <= 3.0, `GL preset ${name} beta=${p.beta} in [-0.5, 3.0]`);
        assert.ok(p.alpha >= glBounds.xmin && p.alpha <= glBounds.xmax, `GL preset ${name} alpha inside diagram bounds`);
        assert.ok(p.beta  >= glBounds.ymin && p.beta  <= glBounds.ymax, `GL preset ${name} beta inside diagram bounds`);
    }

    // GinzburgLandauWorker preset selector updates alpha & beta cleanly
    const glWorker = GinzburgLandauWorker();
    const glParams = glWorker.getParams();
    assert.ok(glParams.preset, 'GinzburgLandauWorker exposes preset ParamChoice');
    assert.ok(glParams.Da && glParams.Db, 'GinzburgLandauWorker exposes Da and Db');
    glParams.preset.setValue(glNames[3]);
    const targetPreset = GinzburgLandauPresets[glNames[3]].params;
    assert.equal(glParams.alpha.getValue(), targetPreset.alpha);
    assert.equal(glParams.beta.getValue(), targetPreset.beta);

    // GinzburgLandauInitializer exposes clearValue & sym noise support
    const glInit = GinzburgLandauInitializer();
    const glInitParams = glInit.getParams();
    assert.ok(glInitParams.clearValue, 'GinzburgLandauInitializer exposes clearValue');
    assert.ok(glInitParams.enabled, 'GinzburgLandauInitializer exposes enabled');
    glInitParams.initType.setValue('sym noise');
    glInit.setGroup({ getFieldData: () => ({}) });
    const glInitSpecs = glInit.getRequiredPrograms({ needsInit: true });
    assert.equal(glInitSpecs.length, 1);
    assert.equal(glInitSpecs[0].name, 'symNoise');

    // GrayScottInitializer feed/kill sync via makeGSWorkerFactory
    const gsPm = PipelineManager({
        gridSize: 512,
        workerFactory: makeGSWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GrayScottInitializer'),
            f.getObject('GrayScottWorker'),
            f.getObject('SymmetrizationWorker'),
        ],
    });
    const [gsInit, gsSim, gsSym] = gsPm.getWorkers();
    assert.equal(gsInit.getClassName(), 'GrayScottInitializer');
    assert.equal(gsSim.getClassName(), 'GrayScottWorker');
    assert.equal(gsSym.getClassName(), 'SymmetrizationWorker');

    // Changing GrayScottWorker feed/kill updates GrayScottInitializer effective (F, k) when syncFeedKill=true
    gsSim.getParams().feedCoeff.setValue(0.039);
    gsSim.getParams().killCoeff.setValue(0.058);
    assert.deepEqual(gsInit.getEffectiveFeedKill(), [0.039, 0.058]);

    // Turning off syncFeedKill uses initializer's own override values
    gsInit.getParams().syncFeedKill.setValue(false);
    gsInit.getParams().feedCoeff.setValue(0.051);
    gsInit.getParams().killCoeff.setValue(0.064);
    assert.deepEqual(gsInit.getEffectiveFeedKill(), [0.051, 0.064]);

    // Ginzburg-Landau pipeline factory also builds valid default workers
    const glPm = PipelineManager({
        gridSize: 512,
        workerFactory: makeGLWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GinzburgLandauInitializer'),
            f.getObject('GinzburgLandauWorker'),
            f.getObject('SymmetrizationWorker'),
        ],
    });
    assert.deepEqual(
        glPm.getWorkers().map(w => w.getClassName()),
        ['GinzburgLandauInitializer', 'GinzburgLandauWorker', 'SymmetrizationWorker'],
    );

    // MaskWorker & SymmetrizationWorker expose id, enabled, getPanelParams, getRequiredPrograms
    const mask = MaskWorker({ enabled: true });
    assert.equal(mask.getId(), 'Mask');
    assert.equal(mask.getRequiredPrograms().length, 1);
    assert.ok(mask.getPanelParams().maskType);
    const symW = SymmetrizationWorker({ enabled: true });
    assert.equal(symW.getId(), 'Symmetrization');
    assert.equal(symW.getRequiredPrograms().length, 1);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. GrayScottUpgradeData & GinzburgLandauUpgradeData Backward Compatibility
// ═════════════════════════════════════════════════════════════════════════════
{
    // 6a. Gray-Scott named old format
    const gsOld = {
        params: {
            pattern: {
                patternParams: {
                    className: 'Gray-Scott',
                    params: {
                        simParams: { feedCoeff: 0.042, killCoeff: 0.061, stepsCount: 12, buffer: { width: 512, height: 512, buffer: 'AA==' } },
                        simInit: { initType: 'noise', initParams: { noiseCell: 0.35 } },
                        simSymmetry: { useSym: true, symMix: 0.75, symIterations: 3 },
                    },
                },
            },
        },
    };
    GrayScottUpgradeData.upgrade(gsOld);
    const ppGS = gsOld.params.pattern.patternParams;
    assert.equal(ppGS.className, 'PipelineManager');
    assert.deepEqual(ppGS.params.buffer, { width: 512, height: 512, buffer: 'AA==' });
    assert.equal(ppGS.params.workers.params.children.length, 3);
    assert.equal(ppGS.params.workers.params.children[0].params.noiseParams.noiseCell, 0.35);
    assert.equal(ppGS.params.workers.params.children[1].params.feedCoeff, 0.042);
    assert.equal(ppGS.params.workers.params.children[2].params.enabled, true);

    // Idempotent when already PipelineManager
    const snapshotGS = JSON.stringify(gsOld);
    GrayScottUpgradeData.upgrade(gsOld);
    assert.equal(JSON.stringify(gsOld), snapshotGS);

    // 6b. Gray-Scott flat format
    const gsFlat = {
        params: {
            pattern: {
                patternParams: {
                    simParams: { feedCoeff: 0.03, killCoeff: 0.055 },
                    simInit: { initType: 'uniform' },
                    simSymmetry: { useSym: false },
                },
            },
        },
    };
    GrayScottUpgradeData.upgrade(gsFlat);
    assert.equal(gsFlat.params.pattern.patternParams.className, 'PipelineManager');
    assert.equal(gsFlat.params.pattern.patternParams.params.workers.params.children[0].params.initType, 'uniform');

    // 6c. Ginzburg-Landau named + flat formats
    const glOld = {
        params: {
            pattern: {
                patternParams: {
                    className: 'Ginzburg-Landau',
                    params: {
                        simParams: { alpha: 1.5, beta: -0.25, Da: 1.0, Db: 1.0, buffer: { width: 512, height: 512, buffer: 'BB==' } },
                        simInit: { initType: 'sym noise' },
                        clearValue: { value0: 0.5, value1: -0.5 },
                        simpleNoise: { noiseForce: 0.8, noiseOffset: -0.4, noiseCell: 6 },
                        simmetry: { useSym: true, symMix: 0.9, symIterations: 4 },
                    },
                },
            },
        },
    };
    GinzburgLandauUpgradeData.upgrade(glOld);
    const ppGL = glOld.params.pattern.patternParams;
    assert.equal(ppGL.className, 'PipelineManager');
    assert.deepEqual(ppGL.params.buffer, { width: 512, height: 512, buffer: 'BB==' });
    assert.equal(ppGL.params.workers.params.children[0].params.initType, 'sym noise');
    assert.deepEqual(ppGL.params.workers.params.children[0].params.clearValue, { value0: 0.5, value1: -0.5 });
    assert.equal(ppGL.params.workers.params.children[1].params.alpha, 1.5);
    assert.equal(ppGL.params.workers.params.children[2].params.symIterations, 4);

    // Idempotent when already PipelineManager
    const snapshotGL = JSON.stringify(glOld);
    GinzburgLandauUpgradeData.upgrade(glOld);
    assert.equal(JSON.stringify(glOld), snapshotGL);
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. SymSim HTML / CSS / Boot Loader / Legacy Cleanup Integrity
// ═════════════════════════════════════════════════════════════════════════════
{
    function walk(dir, out = []) {
        for (const name of readdirSync(dir)) {
            if (name === 'local' || name === 'presets') continue;
            const full = join(dir, name);
            if (statSync(full).isDirectory()) walk(full, out);
            else out.push(full);
        }
        return out;
    }

    const symsimDir = join(ROOT, 'apps/symsim');
    const allFiles = walk(symsimDir);

    // Legacy deleted files stay gone
    for (const dead of [
        'apps/symsim/gray_scott/js/gray_scott_simulation.js',
        'apps/symsim/gray_scott/js/SimControlPanel.js',
        'apps/symsim/gray_scott/symsim_gray_scott_general.html',
        'apps/symsim/ginzburg_landau/js/ginzburg_landau_simulation.js',
        'apps/symsim/ginzburg_landau/js/SimControlPanel.js',
        'apps/symsim/ginzburg_landau/symsim_ginzburg_landau_general.html',
    ]) {
        assert.equal(existsSync(join(ROOT, dead)), false, `Dead legacy file must not exist: ${dead}`);
    }

    // Shared thumbnails.css delegates to root css/thumbnails.css
    const thumbCss = readFileSync(join(symsimDir, 'css/thumbnails.css'), 'utf8');
    assert.ok(thumbCss.includes('../../../css/thumbnails.css'), 'apps/symsim/css/thumbnails.css imports root thumbnails.css');
    assert.equal(existsSync(join(symsimDir, 'css/boot-loader.css')), true, 'apps/symsim/css/boot-loader.css exists');

    // Verify all published HTML pages under apps/symsim (excluding local/ scratch dirs)
    // (1 root + 12 gray_scott + 11 ginzburg_landau + 3 navier_stokes = 27)
    const htmlFiles = allFiles.filter(f => f.endsWith('.html'));
    assert.equal(htmlFiles.length, 27, `Expected 27 published SymSim HTML pages, found ${htmlFiles.length}`);

    for (const file of htmlFiles) {
        const html = readFileSync(file, 'utf8');
        const rel = file.slice(ROOT.length + 1).replace(/\\/g, '/');

        assert.ok(/<html\b[^>]*\blang="en"/i.test(html), `${rel}: missing lang="en"`);
        assert.ok(/<meta\b[^>]*name="viewport"/i.test(html), `${rel}: missing viewport meta`);

        const iconMatch = html.match(/<link\b[^>]*rel="icon"[^>]*>/i);
        assert.ok(iconMatch, `${rel}: missing favicon link`);
        assert.ok(/type="image\/svg\+xml"/i.test(iconMatch[0]), `${rel}: favicon must use type="image/svg+xml"`);
        const hrefMatch = iconMatch[0].match(/href="([^"]+)"/i);
        assert.ok(hrefMatch, `${rel}: favicon missing href`);
        const iconPath = resolve(dirname(file), hrefMatch[1]);
        assert.equal(existsSync(iconPath), true, `${rel}: favicon target missing: ${hrefMatch[1]}`);

        // Active simulation app pages (not index.html and not *_thumb_*.html) must have boot loader
        const isAppPage = !rel.endsWith('/index.html') && !rel.includes('_thumb_');
        if (isAppPage) {
            assert.ok(html.includes('id="sym-boot-loader"'), `${rel}: missing #sym-boot-loader`);
            assert.ok(html.includes('../css/boot-loader.css'), `${rel}: missing ../css/boot-loader.css`);
        }
    }
}

// ═════════════════════════════════════════════════════════════════════════════
//  7. PipelineManager saveSimData toggle (default ON, transient across preset loads)
// ═════════════════════════════════════════════════════════════════════════════
{
    let auxCalls = 0;
    const fakeSimCtx = {
        getAuxBufferData: () => { auxCalls++; return { velocity: { width: 4, height: 4 } }; },
        setAuxBufferData: () => {},
    };
    const { pm } = makeHeadlessPipeline({
        createContext: () => fakeSimCtx,
    });
    const params = pm.getParams();

    // Defaults to ON and serializes buffer + auxBuffers (saveSimData itself is non-serializable)
    assert.equal(params.saveSimData.getValue(), true, 'saveSimData must default to true');
    assert.equal(params.saveSimData.serializable, false, 'saveSimData must be non-serializable so it persists across preset loads');

    const withData = JSON.parse(JSON.stringify(params.getValue()));
    assert.equal('saveSimData' in withData, false, 'saveSimData key must not pollute saved JSON');
    assert.ok('auxBuffers' in withData && withData.auxBuffers !== null, 'auxBuffers serialized when saveSimData=true');
    assert.equal(auxCalls, 1);

    // Turning OFF omits both buffer and auxBuffers completely from JSON and makes zero aux reads
    params.saveSimData.setValue(false);
    auxCalls = 0;
    const withoutData = JSON.parse(JSON.stringify(params.getValue()));
    assert.equal('buffer' in withoutData, false, 'buffer must be omitted from JSON when saveSimData=false');
    assert.equal('auxBuffers' in withoutData, false, 'auxBuffers must be omitted from JSON when saveSimData=false');
    assert.equal(auxCalls, 0, 'getAuxBufferData must not be called when saveSimData=false');

    // Loading a preset (initialize=true) must NOT reset saveSimData back to true
    pm.setParamsMap({ enabled: true, stepsPerFrame: 2, gridSize: '512' }, true);
    assert.equal(params.saveSimData.getValue(), false, 'saveSimData=false must persist across preset loads');
}

console.log('tests/symsim/pipeline_and_undo.mjs: ALL PASSED');
