/*
  tests/symsim/phase3_and_4.mjs — Phase 3 + Phase 4 verification for SymSim:
    1. DataPlot: pointer events, direct click/drag pick, preset snap, Shift/Right-drag pan, wheel deltaY, resetView, plotType
    2. Gray-Scott & Ginzburg-Landau getBrushInfo() & PipelineManager delegation
    3. DataPlotPanel.extractSliceCurves: raw (U, V) and polar (|ψ|, arg/π) curves & min/max stats
    4. DrawTool & PickTool: PDE-aware PropertyBar, presets, [ / ] radius hotkeys, context menus, blurValue shader wiring
    5. VisualizationColormap / Bumpmap / Texmap: getPanelParams() & computeDataSourceRange()
    6. ColormapEditor: reverseColormapIntervals(), no blocking alert/prompt, dark-mode SVG currentColor & no duplicate append
*/

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// ── Minimal browser/DOM shims for Node execution ─────────────────────────────
const winListeners = new Map();
function makeFakeEl(tag = 'div') {
    const evs = new Map();
    const classes = new Set();
    const el = {
        tagName: tag.toUpperCase(),
        style: { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; } },
        classList: {
            add(...xs) { xs.forEach(x => classes.add(x)); },
            remove(...xs) { xs.forEach(x => classes.delete(x)); },
            toggle(x, f) { if (f === undefined) { if (classes.has(x)) classes.delete(x); else classes.add(x); } else if (f) classes.add(x); else classes.delete(x); },
            contains: (x) => classes.has(x),
        },
        children: [],
        appendChild(c) { this.children.push(c); return c; },
        append(...cs) { cs.forEach(c => this.children.push(c)); },
        insertBefore(c) { this.children.unshift(c); return c; },
        replaceChildren(...cs) { this.children = [...cs]; },
        remove() {},
        addEventListener(type, fn) {
            if (!evs.has(type)) evs.set(type, new Set());
            evs.get(type).add(fn);
        },
        removeEventListener(type, fn) { evs.get(type)?.delete(fn); },
        dispatchEvent(evt) {
            for (const fn of evs.get(evt.type) || []) fn(evt);
        },
        setAttribute() {},
        getAttribute: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }),
        getContext: () => ({
            save() {}, restore() {}, clearRect() {}, fillRect() {}, strokeRect() {},
            beginPath() {}, moveTo() {}, lineTo() {}, arc() {}, stroke() {}, fill() {},
            fillText() {}, measureText: (s) => ({ width: (s || '').length * 7 }),
            scale() {}, translate() {}, rotate() {}, setLineDash() {}, rect() {}, clip() {},
            roundRect() {}, createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
            putImageData() {}, drawImage() {},
        }),
        width: 300,
        height: 200,
        clientWidth: 300,
        clientHeight: 200,
        offsetWidth: 300,
        offsetHeight: 200,
        firstChild: null,
        setPointerCapture() {},
        releasePointerCapture() {},
    };
    return el;
}

const fakeHead = makeFakeEl('head');
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
    localStorage: globalThis.localStorage,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    location: { search: '', hash: '', pathname: '/apps/symsim/gray_scott/symsim_gray_scott_wp.html' },
    addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, new Set());
        winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatchEvent(evt) { for (const fn of winListeners.get(evt.type) || []) fn(evt); },
};
globalThis.document = {
    createElement: makeFakeEl,
    createTextNode: (t) => ({ nodeValue: t }),
    getElementById: () => null,
    getElementsByTagName: (tag) => (tag === 'head' ? [fakeHead] : []),
    head: fakeHead,
    body: makeFakeEl('body'),
    documentElement: makeFakeEl('html'),
};
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

const {
    createDataPlot,
    DataPlotPanel,
    PipelineManager,
    DrawingToolRenderer,
    VisualizationColormap,
    computeDataSourceRange,
    drawGridAndRuler,
} = await import('../../lib/symhublib/symhublib.js');
const { VisualizationBumpmap } = await import('../../lib/symhublib/VisualizationBumpmap.js');
const { VisualizationTexmap }  = await import('../../lib/symhublib/VisualizationTexmap.js');
const { DrawTool, PickTool }   = await import('../../lib/symhublib/tools/PaintTools.js');
const { reverseColormapIntervals, setTheme } = await import('../../lib/uilib/uilib.js');
const { drawDotShader }        = await import('../../lib/shaders/drawDotShader.glsl.mjs');
const { drawSegmentShader }    = await import('../../lib/shaders/drawSegmentShader.glsl.mjs');
const { GrayScottWorker }      = await import('../../apps/symsim/gray_scott/js/modules.js');
const { makeGSWorkerFactory }  = await import('../../apps/symsim/gray_scott/js/gray_scott_app.js');
const { GinzburgLandauWorker } = await import('../../apps/symsim/ginzburg_landau/js/modules.js');

// ═════════════════════════════════════════════════════════════════════════════
//  1. DataPlot: Direct Click/Drag Pick, Preset Snap, Pan, Wheel, Theme, plotType
// ═════════════════════════════════════════════════════════════════════════════
{
    const presets = [
        { x: 0.06, y: 0.06, name: 'Alpha Spot' },
        { x: 0.04, y: 0.08, name: 'Beta Stripe' },
    ];
    const picks = [];
    const plot = createDataPlot({
        floating: true,
        plotName: 'Test Phase Map',
        bounds: { xmin: 0, xmax: 0.1, ymin: 0, ymax: 0.16 },
        plotType: 1,
        pickMode: true,
        axisLabels: { x: 'k', y: 'F', xDigits: 5, yDigits: 5, order: 'yx' },
        getPresets: () => presets,
        getActiveLabel: () => 'Alpha Spot',
        onPick: (wpnt, snapped) => picks.push({ wpnt: [...wpnt], snapped }),
    });

    // plotType param exists (fixed potType typo)
    assert.ok(plot.getParams().plotType, 'DataPlot exposes plotType (not potType)');
    assert.equal(plot.getParams().potType, undefined);

    plot.setVisible(true);
    plot.setPlotData([0.06, 0.06, 0.04, 0.08], 0);
    plot.setPlotData([0.06, 0.06], 1);

    const canvas = plot.getCanvas();
    const tr = plot.getTransform();

    // 1a. Left-click directly on preset dot snaps to preset without needing Ctrl
    const ps = [0, 0];
    tr.transform([0.06, 0.06], ps);
    canvas.dispatchEvent({
        type: 'pointerdown', button: 0, pointerType: 'mouse', pointerId: 1,
        offsetX: ps[0] + 2, offsetY: ps[1] - 1, preventDefault() {},
    });
    assert.equal(picks.length, 1);
    assert.equal(picks[0].snapped?.name, 'Alpha Spot');
    assert.deepEqual(picks[0].wpnt, [0.06, 0.06]);

    // 1b. Dragging away (>3px) emits continuous un-snapped coordinates
    canvas.dispatchEvent({
        type: 'pointermove', button: 0, buttons: 1, pointerType: 'mouse', pointerId: 1,
        offsetX: ps[0] + 40, offsetY: ps[1] - 25, preventDefault() {},
    });
    assert.equal(picks.length, 2);
    assert.equal(picks[1].snapped, null);
    canvas.dispatchEvent({
        type: 'pointerup', button: 0, pointerType: 'mouse', pointerId: 1,
        offsetX: ps[0] + 40, offsetY: ps[1] - 25,
    });

    // 1c. Right-drag pans view without emitting a pick
    const prevPicks = picks.length;
    const prevCX = plot.getParams().viewbox.centerX.getValue();
    canvas.dispatchEvent({
        type: 'pointerdown', button: 2, pointerType: 'mouse', pointerId: 2,
        offsetX: 100, offsetY: 100, preventDefault() {},
    });
    canvas.dispatchEvent({
        type: 'pointermove', button: 2, buttons: 2, pointerType: 'mouse', pointerId: 2,
        offsetX: 140, offsetY: 120, preventDefault() {},
    });
    canvas.dispatchEvent({
        type: 'pointerup', button: 2, pointerType: 'mouse', pointerId: 2,
        offsetX: 140, offsetY: 120,
    });
    assert.equal(picks.length, prevPicks, 'Right-drag pan must not trigger pick');
    assert.notEqual(plot.getParams().viewbox.centerX.getValue(), prevCX, 'Right-drag pan updates centerX');

    // 1d. Standard wheel deltaY zooms and calls preventDefault()
    let wheelPrevented = false;
    canvas.dispatchEvent({
        type: 'wheel', deltaY: -120, deltaMode: 0,
        offsetX: 150, offsetY: 100,
        preventDefault() { wheelPrevented = true; },
    });
    assert.equal(wheelPrevented, true);
    assert.ok(plot.getParams().viewbox.zoom.getValue() > 1, 'Wheel up zooms in');

    // 1e. resetView restores pan & zoom to defaults
    plot.resetView();
    assert.equal(plot.getParams().viewbox.zoom.getValue(), 1);
    assert.equal(plot.getParams().viewbox.centerX.getValue(), 0);
    assert.equal(plot.getParams().viewbox.centerY.getValue(), 0);

    // 1f. Theme-aware GridAndRuler & DataPlot redraw in both light & dark themes without error
    setTheme('dark');
    plot.redraw();
    drawGridAndRuler(canvas.getContext('2d'), canvas, { canvasTransform: plot.getTransform() });
    setTheme('light');
    plot.redraw();
}

// ═════════════════════════════════════════════════════════════════════════════
//  2. Gray-Scott & Ginzburg-Landau getBrushInfo() & PipelineManager Delegation
// ═════════════════════════════════════════════════════════════════════════════
{
    const gs = GrayScottWorker();
    const gsInfo = gs.getBrushInfo();
    assert.equal(gsInfo.channels, 2);
    assert.deepEqual(gsInfo.labels, ['U', 'V']);
    assert.ok(gsInfo.presets.length >= 3);
    const eqPreset = gsInfo.presets.find(p => /Equilibrium/i.test(p.label));
    assert.ok(eqPreset && typeof eqPreset.values === 'function');
    const eqVals = eqPreset.values();
    assert.equal(eqVals.length, 4);
    assert.ok(eqVals[0] >= 0 && eqVals[0] <= 1 && eqVals[1] >= 0 && eqVals[1] <= 1);

    const gl = GinzburgLandauWorker();
    const glInfo = gl.getBrushInfo();
    assert.equal(glInfo.channels, 2);
    assert.deepEqual(glInfo.labels, ['Re', 'Im']);
    assert.ok(glInfo.presets.length >= 3);

    // PipelineManager delegates getBrushInfo() to active simulation worker
    const pm = PipelineManager({
        gridSize: 512,
        workerFactory: makeGSWorkerFactory,
        defaultWorkers: (f) => [
            f.getObject('GrayScottInitializer'),
            f.getObject('GrayScottWorker'),
            f.getObject('SymmetrizationWorker'),
        ],
    });
    assert.deepEqual(pm.getBrushInfo().labels, ['U', 'V']);
}

// ═════════════════════════════════════════════════════════════════════════════
//  3. DataPlotPanel.extractSliceCurves: Raw & Polar Modes + Min/Max Stats
// ═════════════════════════════════════════════════════════════════════════════
{
    // 3 texels: (1, 0), (0, 1), (-1, 0)
    const row = new Float32Array([
        1,  0, 0, 1,
        0,  1, 0, 1,
       -1,  0, 0, 1,
    ]);
    const raw = DataPlotPanel.extractSliceCurves(row, 0);
    assert.deepEqual(raw.plotA, [-1, 1, 0, 0, 1, -1]);
    assert.deepEqual(raw.plotB, [-1, 0, 0, 1, 1, 0]);
    assert.deepEqual(raw.statsA, { min: -1, max: 1 });
    assert.deepEqual(raw.statsB, { min: 0,  max: 1 });

    const polar = DataPlotPanel.extractSliceCurves(row, 1);
    assert.ok(Math.abs(polar.statsA.min - 1) < 1e-6 && Math.abs(polar.statsA.max - 1) < 1e-6, 'modulus = 1');
    assert.ok(Math.abs(polar.plotB[1] - 0)   < 1e-6, 'arg(1,0)/pi = 0');
    assert.ok(Math.abs(polar.plotB[3] - 0.5) < 1e-6, 'arg(0,1)/pi = 0.5');
    assert.ok(Math.abs(polar.plotB[5] - 1)   < 1e-6, 'arg(-1,0)/pi = 1');

    // DataPlotPanel.create(host) must not crash if host.getPattern() hits TDZ before 'start'
    const hostEvs = new Map();
    let ready = false;
    const panelRes = DataPlotPanel.create({
        getPattern() {
            if (!ready) throw new ReferenceError("Cannot access 'mPattern' before initialization");
            return { getBrushInfo: () => ({ channels: 2, labels: ['Re', 'Im'] }) };
        },
        addParams() {},
        scheduleRepaint() {},
        addEventListener(type, fn) { hostEvs.set(type, fn); },
    });
    assert.ok(panelRes && panelRes.plot);
    ready = true;
    hostEvs.get('start')?.();
}

// ═════════════════════════════════════════════════════════════════════════════
//  4. DrawTool, PickTool, DrawingToolRenderer & Brush Shaders
// ═════════════════════════════════════════════════════════════════════════════
{
    // 4a. Shaders actively use blurValue
    assert.ok(/clamp\s*\(\s*blurValue/.test(drawDotShader), 'drawDotShader uses blurValue');
    assert.ok(/clamp\s*\(\s*blurValue/.test(drawSegmentShader), 'drawSegmentShader uses blurValue');

    // 4b. Headless host & DrawingToolRenderer for DrawTool / PickTool
    let barRefreshes = 0;
    let hintRefreshes = 0;
    let repaints = 0;
    let activeToolName = 'draw';
    let simRunning = false;

    const fakeGL = {
        COLOR_ATTACHMENT0: 0x8CE0,
        FRAMEBUFFER: 0x8D40,
        RGBA: 0x1908,
        FLOAT: 0x1406,
        bindFramebuffer() {},
        readPixels(_x, _y, _w, _h, _fmt, _type, out) {
            out[0] = 0.65; out[1] = 0.22; out[2] = 0; out[3] = 1;
        },
    };
    const fakeSim = {
        getPatternData: () => ({ getMainBuffer: () => ({ width: 64, height: 64, read: { fbo: {} } }) }),
        getBrushInfo: () => ({
            channels: 2,
            labels: ['U', 'V'],
            strengthLabel: 'Strength',
            presets: [{ label: 'Seed (0.5, 0.25)', values: [0.5, 0.25, 0, 1] }],
        }),
    };
    const drawRenderer = DrawingToolRenderer({
        gl: fakeGL,
        simulation: fakeSim,
        repainter: { scheduleRepaint() { repaints++; } },
    });

    const host = {
        getDrawingRenderer: () => drawRenderer,
        getPattern:         () => fakeSim,
        getGLContext:       () => ({ gl: fakeGL }),
        canAnimate:         () => true,
        isRunning:          () => simRunning,
        toggleRun:          () => { simRunning = !simRunning; },
        setTool:            (name) => { activeToolName = name; },
        refreshToolBar:     () => { barRefreshes++; },
        refreshToolHint:    () => { hintRefreshes++; },
        scheduleRepaint:    () => { repaints++; },
        canvasToPattern:    (p) => [p[0] / 100, p[1] / 100],
        canvasTransform:    { invTransform: (s, out) => { out[0] = s[0] / 100; out[1] = s[1] / 100; return out; }, transform: (w, out) => { out[0] = w[0] * 100; out[1] = w[1] * 100; return out; } },
        patternTransform:   { invTransform: (w, out) => { out[0] = w[0]; out[1] = w[1]; return out; }, transform: (s, out) => { out[0] = s[0]; out[1] = s[1]; return out; } },
    };

    const drawTool = DrawTool(host, { skin: { images: {}, cursors: {} } });
    drawTool.setActive(true);

    // PropertyBar hides unused B for 2-channel PDE buffer and exposes Presets menu
    const drawProps = drawTool.getProperties();
    const channelGroup = drawProps.find(c => c.kind === 'group');
    assert.deepEqual(channelGroup.controls.map(c => c.label), ['U', 'V', 'Strength']);
    const presetMenu = drawProps.find(c => c.kind === 'menu');
    assert.ok(presetMenu, 'DrawTool includes Presets menu');
    presetMenu.items()[0].action();
    assert.equal(drawRenderer.getParams().brushR.getValue(), 0.5);
    assert.equal(drawRenderer.getParams().brushG.getValue(), 0.25);

    // [ and ] hotkeys adjust brush radius
    const r0 = drawRenderer.getParams().brushRadius.getValue();
    const evUp = { type: 'keydown', code: 'BracketRight', key: ']', isConsumed: false };
    drawTool.handleKey(evUp);
    assert.equal(evUp.isConsumed, true);
    assert.ok(drawRenderer.getParams().brushRadius.getValue() > r0);

    const r1 = drawRenderer.getParams().brushRadius.getValue();
    const evDown = { type: 'keydown', code: 'BracketLeft', key: '[', isConsumed: false };
    drawTool.handleKey(evDown);
    assert.equal(evDown.isConsumed, true);
    assert.ok(drawRenderer.getParams().brushRadius.getValue() < r1);

    // Context menu includes Symmetry, Presets, Pick, Run/Pause
    const ctxItems = drawTool.getContextMenu();
    assert.ok(ctxItems.some(i => /Paint Symmetrically/i.test(i.label || '')));
    assert.ok(ctxItems.some(i => /Seed/i.test(i.label || '')));
    assert.ok(ctxItems.some(i => /Switch to Pick/i.test(i.label || '')));

    // PickTool PropertyBar & pick callback
    const pickTool = PickTool(host, { skin: { images: {}, cursors: {} } });
    pickTool.setActive(true);
    const pickProps = pickTool.getProperties();
    const readoutCtrl = pickProps.find(c => c.kind === 'label');
    const useInDrawBtn = pickProps.find(c => c.kind === 'button');
    assert.ok(readoutCtrl && typeof readoutCtrl.text === 'function');
    assert.ok(useInDrawBtn);

    const picked = drawRenderer.pickValue([0.1, 0.2]);
    assert.ok(picked && Math.abs(picked.values[0] - 0.65) < 1e-6 && Math.abs(picked.values[1] - 0.22) < 1e-6);
    assert.ok(readoutCtrl.text().includes('Picked: U = 0.6500, V = 0.2200'));
    assert.ok(barRefreshes >= 1);
    useInDrawBtn.action();
    assert.equal(activeToolName, 'draw');
}

// ═════════════════════════════════════════════════════════════════════════════
//  5. Visualization Layers: getPanelParams() & computeDataSourceRange()
// ═════════════════════════════════════════════════════════════════════════════
{
    const buf = new Float32Array([
        0.2, -0.5,
        0.8,  0.6,
       -0.4,  0.0,
    ]);
    assert.deepEqual(computeDataSourceRange(buf, 'u', 2),      { min: -0.4, max: 0.8 });
    assert.deepEqual(computeDataSourceRange(buf, 'v', 2),      { min: -0.5, max: 0.6 });
    assert.deepEqual(computeDataSourceRange(buf, 'abs(u)', 2), { min: 0.2,  max: 0.8 });
    assert.deepEqual(computeDataSourceRange(buf, 'abs(v)', 2), { min: 0,    max: 0.6 });
    const modRange = computeDataSourceRange(buf, 'mod(uv)', 2);
    assert.ok(Math.abs(modRange.min - 0.4) < 1e-5 && Math.abs(modRange.max - 1.0) < 1e-5);
    const argRange = computeDataSourceRange(buf, 'arg(uv)', 2);
    assert.ok(argRange.min >= -1 && argRange.max <= 1 && argRange.max > argRange.min);

    // Flat buffer gets safe non-degenerate padding
    const flat = computeDataSourceRange(new Float32Array([0.5, 0.5, 0.5, 0.5]), 'u', 2);
    assert.ok(flat.max > flat.min);

    // All three visualization layers expose getPanelParams() while preserving getParams() keys
    const cm = VisualizationColormap();
    assert.ok(cm.getParams().minValue && cm.getParams().maxValue && cm.getParams().cmBanding);
    const cmPanel = cm.getPanelParams();
    assert.ok(cmPanel._rangeRow && cmPanel._previewStrip && cmPanel._samplingFolder);

    // Helper to verify Param.createUI applies tooltip to its DOM row
    const getControlTooltip = (param) => {
        let rowTitle = '';
        const fakeCtrl = {
            domElement: {
                title: '',
                parentElement: { set title(v) { rowTitle = v; }, get title() { return rowTitle; } },
                querySelector: () => null,
                addEventListener() {},
            },
            __li: {
                set title(v) { rowTitle = v; },
                get title() { return rowTitle; },
                setAttribute(k, v) { if (k === 'title') rowTitle = v; },
            },
            name() { return this; },
            onChange() { return this; },
            onFinishChange() { return this; },
            listen() { return this; },
            updateDisplay() {},
        };
        const fakeGui = { add: () => fakeCtrl };
        param.createUI(fakeGui);
        return rowTitle || fakeCtrl.domElement.title;
    };

    const bm = VisualizationBumpmap();
    assert.ok(bm.getParams().bumpHeight && bm.getParams().bumpSmooth && bm.getParams().dataSource);
    assert.equal(bm.getParams().dataSource.getValue(), 'u');
    bm.getParams().dataSource.setValue('mod(uv)');
    assert.equal(bm.getParams().dataSource.getValue(), 'mod(uv)');
    assert.ok(getControlTooltip(bm.getParams().dataSource), 'Bumpmap dataSource should attach tooltip');
    assert.ok(getControlTooltip(bm.getParams().bumpHeight), 'Bumpmap bumpHeight should attach tooltip');
    const bmPanel = bm.getPanelParams();
    assert.ok(bmPanel.dataSource && bmPanel._rangeRow && bmPanel.bumpHeight && bmPanel.bumpSmooth);

    // Bumpmap Fold G-Buffer program spec & shader source checks
    const bmShader = readFileSync(resolve(ROOT, 'lib/shaders/bufferToScreenBumpmap.glsl.mjs'), 'utf8');
    assert.ok(bmShader.includes('USE_FOLD_GBUFFER'), 'bumpmap shader must support USE_FOLD_GBUFFER');
    assert.ok(bmShader.includes('uDataSource') && bmShader.includes('getDataSouceValue'), 'bumpmap shader must honor uDataSource');

    // Tooltips on Colormap & Texmap
    assert.ok(getControlTooltip(cm.getParams().dataSource), 'Colormap dataSource should attach tooltip');
    assert.ok(getControlTooltip(cm.getParams().colormap), 'Colormap palette should attach tooltip');
    assert.ok(getControlTooltip(cm.getParams().cmBanding), 'Colormap banding should attach tooltip');
    const tm = VisualizationTexmap();
    assert.ok(tm.getParams().transform && tm.getParams().minValue);
    assert.ok(getControlTooltip(tm.getParams().minValue), 'Texmap minValue should attach tooltip');
    const tmPanel = tm.getPanelParams();
    assert.ok(tmPanel._rangeRow && tmPanel._xfmFolder && tmPanel.scale && tmPanel.texCenterX);
}

// ═════════════════════════════════════════════════════════════════════════════
//  6. ColormapEditor: Reverse Intervals + Source Cleanliness Audit
// ═════════════════════════════════════════════════════════════════════════════
{
    const ivs = [
        { x0: 0.0, x1: 0.3, color0: [1, 0, 0, 1], color1: [0, 1, 0, 1] },
        { x0: 0.3, x1: 1.0, color0: [0, 1, 0, 1], color1: [0, 0, 1, 1] },
    ];
    const rev = reverseColormapIntervals(ivs);
    assert.equal(rev.length, 2);
    assert.deepEqual(rev[0], { x0: 0.0, x1: 0.7, color0: [0, 0, 1, 1], color1: [0, 1, 0, 1] });
    assert.deepEqual(rev[1], { x0: 0.7, x1: 1.0, color0: [0, 1, 0, 1], color1: [1, 0, 0, 1] });

    // Reversing twice restores original intervals
    assert.deepEqual(reverseColormapIntervals(rev), ivs);

    // ColormapEditor.js source checks: no blocking alert/prompt, no hardcoded #222222 SVG stroke, no duplicate append
    const cmSrc = readFileSync(resolve(ROOT, 'lib/uilib/ColormapEditor.js'), 'utf8');
    assert.equal(/(?<!\.)\balert\s*\(/.test(cmSrc), false, 'ColormapEditor must not call window.alert()');
    assert.equal(/(?<!\.)\bprompt\s*\(/.test(cmSrc), false, 'ColormapEditor must not call window.prompt()');
    assert.equal(cmSrc.includes('stroke="#222222"'), false, 'ColormapEditor SVGs must use stroke="currentColor"');
    assert.equal(cmSrc.includes("backgroundFill: '#e8e8e8ff'"), false, 'ColormapEditor ruler must use theme-aware colors');
    const appendMatches = cmSrc.match(/colEnd\.appendChild\(x1Controller\.domElement\)/g) || [];
    assert.equal(appendMatches.length, 1, 'colEnd.appendChild(x1Controller.domElement) must appear once');
}

console.log('tests/symsim/phase3_and_4.mjs: ALL PASSED');
