import {
    DrawingToolHandler,
} from '../modules.js';

//
//  Draw and Pick: paint perturbations into the simulation buffer and inspect /
//  sample values under the pointer.
//  - DrawTool: PDE-aware PropertyBar (channel labels, Strength, quick brush
//    presets, [ / ] radius shortcuts, live brush circle preview on 2D overlay,
//    right-click context menu, Ctrl+click eyedropper, undoable strokes).
//  - PickTool: Live PropertyBar readout of sampled values (U, V or Re, Im,
//    |ψ|, arg), live hover values in StatusBar, "Use in Draw (D)" action,
//    and right-click context menu.
//

const RADIUS_MIN  = 0.001;
const RADIUS_MAX  = 1.0;
const RADIUS_STEP = 1.25;

function clampRadius(r) {
    return Number(Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, r)).toFixed(4));
}

function getBrushInfo(host) {
    const pattern = host.getPattern ? host.getPattern() : null;
    if (pattern && typeof pattern.getBrushInfo === 'function') {
        return pattern.getBrushInfo();
    }
    return null;
}

function applyPresetValues(p, preset) {
    const vals = typeof preset.values === 'function' ? preset.values() : preset.values;
    if (!Array.isArray(vals)) return;
    if (vals.length >= 1 && Number.isFinite(vals[0])) p.brushR.setValue(vals[0]);
    if (vals.length >= 2 && Number.isFinite(vals[1])) p.brushG.setValue(vals[1]);
    if (vals.length >= 3 && Number.isFinite(vals[2])) p.brushB.setValue(vals[2]);
    if (vals.length >= 4 && Number.isFinite(vals[3])) p.brushA.setValue(vals[3]);
}

function formatSampleReadout(vals, info, sample = null) {
    if (!vals || vals.length < 2) return '';
    if (info && typeof info.formatSample === 'function') {
        return info.formatSample(vals, sample);
    }
    const labels = (info && Array.isArray(info.labels) && info.labels.length >= 2)
        ? info.labels : ['R', 'G'];
    const u = vals[0], v = vals[1];
    const mod = Math.hypot(u, v);
    const arg = Math.atan2(v, u) / Math.PI;
    return `${labels[0]} = ${u.toFixed(4)}, ${labels[1]} = ${v.toFixed(4)}  (|\u03C8| = ${mod.toFixed(3)}, arg = ${arg.toFixed(2)}\u03C0)`;
}

//  the drawing tool: click paints a dot, drag paints a stroke in pattern space
function DrawTool(host, options = {}) {

    const skin = options.skin || {};
    let mHandler     = null;
    let mHoverCanvas = null; // [canvasX, canvasY]
    let mHoverSim    = null; // [simX, simY]

    function buildPresetItems() {
        const info = getBrushInfo(host);
        if (!info || !Array.isArray(info.presets) || !info.presets.length) return [];
        const p = host.getDrawingRenderer().getParams();
        return info.presets.map(preset => ({
            label:  preset.label,
            action: () => {
                applyPresetValues(p, preset);
                host.refreshToolBar?.();
                host.scheduleRepaint?.();
            },
        }));
    }

    function getProperties() {
        const renderer = host.getDrawingRenderer();
        const p = () => renderer.getParams();
        const info = getBrushInfo(host);
        const isTwoCh = !!(info && info.channels === 2);
        const lbl0 = (info && info.labels && info.labels[0]) || 'R';
        const lbl1 = (info && info.labels && info.labels[1]) || 'G';
        const strLbl = (info && info.strengthLabel) || 'A';

        const channelControls = [
            { kind: 'number', label: lbl0, title: `Brush ${lbl0} (channel 0)`, min: -10, max: 10, step: 0.05, width: 5,
              get: () => p().brushR.getValue(), set: (v) => p().brushR.setValue(v) },
            { kind: 'number', label: lbl1, title: `Brush ${lbl1} (channel 1)`, min: -10, max: 10, step: 0.05, width: 5,
              get: () => p().brushG.getValue(), set: (v) => p().brushG.setValue(v) },
        ];
        if (!isTwoCh) {
            channelControls.push(
                { kind: 'number', label: 'B', title: 'Brush B (channel 2)', min: -10, max: 10, step: 0.05, width: 5,
                  get: () => p().brushB.getValue(), set: (v) => p().brushB.setValue(v) },
            );
        }
        channelControls.push(
            { kind: 'number', label: strLbl, title: 'Brush blend strength (0..1)', min: 0, max: 1, step: 0.05, width: 4,
              get: () => p().brushA.getValue(), set: (v) => p().brushA.setValue(v) },
        );

        const controls = [
            { kind: 'toggle', text: 'Sym', title: 'Paint symmetrically across the group',
              get: () => !!p().symmetry.getValue(), set: (v) => p().symmetry.setValue(!!v) },
            { kind: 'separator' },
            { kind: 'number', label: 'radius', title: 'Brush radius ([ / ] to resize)', min: RADIUS_MIN, max: RADIUS_MAX, step: 0.005, width: 6,
              get: () => p().brushRadius.getValue(), set: (v) => { p().brushRadius.setValue(v); host.scheduleRepaint?.(); } },
            { kind: 'number', label: 'blur', title: 'Brush edge softness (0 = crisp, 1 = soft)', min: 0, max: 1, step: 0.02, width: 4,
              get: () => p().brushBlur.getValue(), set: (v) => { p().brushBlur.setValue(v); host.scheduleRepaint?.(); } },
            { kind: 'separator' },
            { kind: 'group', title: isTwoCh ? `Brush values (${lbl0}, ${lbl1})` : 'Brush values (RGBA)', controls: channelControls },
        ];

        if (info && Array.isArray(info.presets) && info.presets.length > 0) {
            controls.push(
                { kind: 'separator' },
                { kind: 'menu', text: 'Presets \u25BE', title: 'Quick PDE brush value presets', items: buildPresetItems },
            );
        }

        controls.push(
            { kind: 'separator' },
            { kind: 'button', text: 'Draw Dot', title: 'Stamp a dot at the current brush (x, y)',
              action: () => {
                  const glCtx = host.getGLContext();
                  if (glCtx) renderer.init({ gl: glCtx.gl });
                  if (renderer.beginStroke) renderer.beginStroke('draw dot');
                  renderer.drawDot([p().brushX.getValue(), p().brushY.getValue()]);
                  if (renderer.endStroke) renderer.endStroke();
              } },
            { kind: 'hint' },
        );

        return controls;
    }

    function getContextMenu() {
        const renderer = host.getDrawingRenderer();
        const p = renderer.getParams();
        const pattern = host.getPattern ? host.getPattern() : null;
        const items = [
            {
                label:   'Paint Symmetrically',
                checked: !!p.symmetry.getValue(),
                action:  () => { p.symmetry.setValue(!p.symmetry.getValue()); host.refreshToolBar?.(); },
            },
        ];

        const presets = buildPresetItems();
        if (presets.length) {
            items.push({ separator: true });
            items.push({ label: 'Brush Presets', disabled: true });
            items.push(...presets);
        }

        items.push({ separator: true });
        items.push({
            label:  'Switch to Pick (K)',
            action: () => host.setTool?.('pick', true),
        });

        if (host.canAnimate && host.canAnimate()) {
            items.push({ separator: true });
            items.push({
                label:  host.isRunning?.() ? 'Pause Simulation (P)' : 'Run Simulation (P)',
                action: () => host.toggleRun?.(),
            });
            if (pattern && typeof pattern.singleStep === 'function') {
                items.push({
                    label:  'Single Step (.)',
                    action: () => { pattern.singleStep(); host.scheduleRepaint?.(); },
                });
            }
            if (pattern && typeof pattern.initSimulation === 'function') {
                items.push({
                    label:  'Initialize Buffer (Shift+I)',
                    action: () => host.initSimulation?.(),
                });
            }
        }
        return items;
    }

    function computeScreenRadius(simPnt, radius, canvasTransform) {
        if (!simPnt || !Number.isFinite(radius) || radius <= 0) return 0;
        const pt = host.patternTransform;
        if (pt && pt.transform && canvasTransform && canvasTransform.transform) {
            const w0 = [0, 0], wx = [0, 0], wy = [0, 0];
            const c0 = [0, 0], cx = [0, 0], cy = [0, 0];
            pt.transform(simPnt, w0);
            pt.transform([simPnt[0] + radius, simPnt[1]], wx);
            pt.transform([simPnt[0], simPnt[1] + radius], wy);
            canvasTransform.transform(w0, c0);
            canvasTransform.transform(wx, cx);
            canvasTransform.transform(wy, cy);
            const rx = Math.hypot(cx[0] - c0[0], cx[1] - c0[1]);
            const ry = Math.hypot(cy[0] - c0[0], cy[1] - c0[1]);
            const avg = 0.5 * (rx + ry);
            if (Number.isFinite(avg) && avg > 0) return avg;
        }
        return 0;
    }

    function renderUI(ctx, canvasTransform) {
        if (!ctx || !mHoverCanvas || !mHoverSim) return;
        const renderer = host.getDrawingRenderer();
        const p = renderer.getParams();
        const rSim = p.brushRadius.getValue();
        const blur = Math.max(0, Math.min(1, p.brushBlur.getValue()));
        const rPx = computeScreenRadius(mHoverSim, rSim, canvasTransform);
        if (rPx < 1) return;

        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const [cx, cy] = mHoverCanvas;

        ctx.save();
        // Outer dark contrast ring
        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.stroke();

        // Inner bright dashed ring
        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 1.2 * dpr;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();

        // Inner solid-core ring when brush blur > 0
        if (blur > 0.05 && blur < 0.98) {
            const innerPx = rPx * (1 - blur);
            if (innerPx >= 2 * dpr) {
                ctx.beginPath();
                ctx.arc(cx, cy, innerPx, 0, 2 * Math.PI);
                ctx.lineWidth = 1 * dpr;
                ctx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
                ctx.setLineDash([2 * dpr, 3 * dpr]);
                ctx.stroke();
            }
        }
        ctx.restore();
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown' || e.ctrlKey || e.metaKey || e.altKey) return;
        const p = host.getDrawingRenderer().getParams();
        if (e.code === 'BracketLeft' || e.key === '[') {
            const next = clampRadius(p.brushRadius.getValue() / RADIUS_STEP);
            p.brushRadius.setValue(next);
            host.refreshToolBar?.();
            host.scheduleRepaint?.();
            e.isConsumed = true;
        } else if (e.code === 'BracketRight' || e.key === ']') {
            const next = clampRadius(p.brushRadius.getValue() * RADIUS_STEP);
            p.brushRadius.setValue(next);
            host.refreshToolBar?.();
            host.scheduleRepaint?.();
            e.isConsumed = true;
        }
    }

    return {
        name:   'draw',
        label:  'Draw',
        key:    'D',
        icon:   skin.images?.draw,
        group:  'view',
        help:   'click paints a dot, drag paints a stroke; [ / ] resizes brush; Ctrl+click picks value; right-click for presets; Space+drag pans',
        cursor: skin.cursors?.draw || 'crosshair',
        getProperties,
        getContextMenu,
        handleKey,
        renderUI,
        setActive: (on) => {
            if (!on) {
                mHoverCanvas = null;
                mHoverSim = null;
                return;
            }
            const renderer = host.getDrawingRenderer();
            const glCtx = host.getGLContext();
            if (glCtx) renderer.init({ gl: glCtx.gl });
            if (renderer.setOnPick) {
                renderer.setOnPick(() => {
                    const last = renderer.getLastPick ? renderer.getLastPick() : null;
                    const info = getBrushInfo(host);
                    if (info && typeof info.onPick === 'function' && last) {
                        info.onPick(last);
                    }
                    host.refreshToolBar?.();
                    host.refreshToolHint?.();
                });
            }
            mHandler = DrawingToolHandler({ renderer, getToolName: () => 'draw' });
        },
        handleEvent: (e) => {
            if (e.type === 'pointerout' || e.type === 'pointerleave') {
                if (mHoverCanvas) {
                    mHoverCanvas = null;
                    mHoverSim = null;
                    host.scheduleRepaint?.();
                }
                if (mHandler) mHandler.handleEvent(e);
                return;
            }
            // world-space coordinate so the navigator (zoom / pan) works as a fallback
            const wpnt = [0, 0];
            host.canvasTransform.invTransform([e.canvasX, e.canvasY], wpnt);
            e.wpnt = wpnt;
            // pattern-space coordinate for the drawing itself
            const simPnt = [0, 0];
            host.patternTransform.invTransform(wpnt, simPnt);
            e.simPnt = simPnt;

            if (e.type === 'pointermove' || e.type === 'pointerdown') {
                mHoverCanvas = [e.canvasX, e.canvasY];
                mHoverSim = simPnt;
                if (e.type === 'pointermove' && !(e.buttons & 1)) {
                    host.scheduleRepaint?.();
                }
            }
            if (mHandler) mHandler.handleEvent(e);
        },
    };
}

//  the eyedropper: inspect and pick pattern values under the pointer
function PickTool(host, options = {}) {

    const skin = options.skin || {};
    let mHandler     = null;
    let mHoverSample = null;
    let mLastHoverMs = 0;

    function getProperties() {
        const renderer = host.getDrawingRenderer();
        const p = () => renderer.getParams();
        const info = getBrushInfo(host);
        const lbl0 = (info && info.labels && info.labels[0]) || 'R';
        const lbl1 = (info && info.labels && info.labels[1]) || 'G';

        const drawTarget = (info && info.drawToolName) || 'draw';
        const drawLabel  = (info && info.drawToolLabel) || 'Use in Draw (D)';

        return [
            { kind: 'toggle', text: 'Sym', title: 'Sample in fundamental domain (symmetric)',
              get: () => !!p().symmetry.getValue(), set: (v) => p().symmetry.setValue(!!v) },
            { kind: 'separator' },
            {
                kind:  'label',
                title: 'Last picked buffer value',
                text:  () => {
                    const last = renderer.getLastPick ? renderer.getLastPick() : null;
                    const vals = last ? last.values : [p().brushR.getValue(), p().brushG.getValue(), p().brushB.getValue(), p().brushA.getValue()];
                    const prefix = last ? 'Picked: ' : 'Brush: ';
                    return prefix + formatSampleReadout(vals, info, last);
                },
            },
            { kind: 'separator' },
            {
                kind:   'button',
                text:   drawLabel,
                title:  'Switch to paint/stir tool (D)',
                action: () => host.setTool?.(drawTarget, true),
            },
            { kind: 'hint' },
        ];
    }

    function getHint() {
        const info = getBrushInfo(host);
        if (mHoverSample && mHoverSample.values) {
            return `Hover: ${formatSampleReadout(mHoverSample.values, info, mHoverSample)}  \u2014  click to pick; Space+drag pans`;
        }
        return 'click picks the buffer value under the pointer; Space+drag pans';
    }

    function getContextMenu() {
        const renderer = host.getDrawingRenderer();
        const p = renderer.getParams();
        const info = getBrushInfo(host);
        const drawTarget = (info && info.drawToolName) || 'draw';
        const drawLabel  = (info && info.drawToolLabel) || 'Use in Draw (D)';
        return [
            {
                label:  drawLabel,
                action: () => host.setTool?.(drawTarget, true),
            },
            {
                label:   'Sample Symmetrically',
                checked: !!p.symmetry.getValue(),
                action:  () => { p.symmetry.setValue(!p.symmetry.getValue()); host.refreshToolBar?.(); },
            },
        ];
    }

    return {
        name:   'pick',
        label:  'Pick',
        key:    'K',
        icon:   skin.images?.pick,
        group:  'view',
        help:   'click picks the buffer value under the pointer; Space+drag pans',
        cursor: skin.cursors?.pick || 'crosshair',
        getProperties,
        getHint,
        getContextMenu,
        setActive: (on) => {
            if (!on) {
                mHoverSample = null;
                return;
            }
            const renderer = host.getDrawingRenderer();
            const glCtx = host.getGLContext();
            if (glCtx) renderer.init({ gl: glCtx.gl });
            if (renderer.setOnPick) {
                renderer.setOnPick(() => {
                    const last = renderer.getLastPick ? renderer.getLastPick() : null;
                    const info = getBrushInfo(host);
                    if (info && typeof info.onPick === 'function' && last) {
                        info.onPick(last);
                    }
                    host.refreshToolBar?.();
                    host.refreshToolHint?.();
                });
            }
            if (!mHandler) {
                mHandler = DrawingToolHandler({ renderer, getToolName: () => 'pick' });
            }
        },
        handleEvent: (e) => {
            if (e.type === 'pointerout' || e.type === 'pointerleave') {
                if (mHoverSample) {
                    mHoverSample = null;
                    host.refreshToolHint?.();
                }
                if (mHandler) mHandler.handleEvent(e);
                return;
            }
            // point in pattern space
            e.wpnt = host.canvasToPattern([e.canvasX, e.canvasY]);

            if (e.type === 'pointermove' && !(e.buttons & 1)) {
                const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
                if (now - mLastHoverMs >= 50) {
                    mLastHoverMs = now;
                    const renderer = host.getDrawingRenderer();
                    if (renderer.sampleValue) {
                        mHoverSample = renderer.sampleValue(e.wpnt);
                        host.refreshToolHint?.();
                    }
                }
            }
            if (mHandler) mHandler.handleEvent(e);
        },
    };
}

export {
    DrawTool,
    PickTool,
};
