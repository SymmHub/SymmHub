import {
    getParam,
    isDefined,
    BoxTransform,
    drawGridAndRuler,
    resizeCanvas,
    getPixelRatio,
    getResolvedTheme,
    onThemeChange,
    ParamInt,
    ParamFunc,
    ParamFloat,
    ParamGroup,
    createParamUI,
    createInternalWindow,
    TW as twgl,
}
from './modules.js';

const DEBUG = false;

const WHEEL_NORM = 120;
const STYLE_ID = 'dataplot-ui-style';

const LIGHT_CURVES = ['#c81e1e', '#15803d', '#1d4ed8'];
const DARK_CURVES  = ['#f87171', '#4ade80', '#60a5fa'];
const LIGHT_POINTS = ['#d92b2b', '#16a34a', '#2563eb'];
const DARK_POINTS  = ['#f87171', '#22c55e', '#60a5fa'];

const MY_NAME = 'DataPlot';

const CSS = `
.dataplot-root {
    display: flex; flex-direction: column; width: 100%; height: 100%;
    overflow: hidden; background: var(--bg-panel, #f9f9f9);
    color: var(--text-primary, #222); font: 11.5px/1.3 var(--font-sans, Verdana, sans-serif);
}
.dataplot-bar {
    flex: 0 0 auto; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    padding: 4px 6px; background: var(--bg-input, #f0f2f5);
    border-bottom: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.14));
}
.dataplot-bar__left {
    flex: 1 1 auto; min-width: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dataplot-bar__right {
    flex: 0 0 auto; display: inline-flex; align-items: center; gap: 3px;
}
.dataplot-readout {
    font-variant-numeric: tabular-nums; font-size: 11px; color: var(--text-primary, #222);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dataplot-pill {
    display: inline-block; padding: 1px 6px; border-radius: 999px;
    background: var(--bg-active, #bae6fd); color: var(--text-primary, #111);
    font-weight: 600; font-size: 10.5px; max-width: 150px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.dataplot-btn {
    height: 22px; min-width: 22px; padding: 0 6px; box-sizing: border-box;
    border: 1px solid var(--border-strong, rgba(0, 0, 0, 0.25)); border-radius: 3px;
    background: var(--bg-elevated, #fff); color: var(--text-primary, #222);
    font: 600 11px/1 var(--font-sans, Verdana, sans-serif); cursor: pointer;
}
.dataplot-btn:hover { background: var(--bg-hover, #e6e8ec); border-color: var(--accent, #0284c7); }
.dataplot-btn--active {
    background: var(--bg-active, #bae6fd); border-color: var(--accent, #0284c7);
    color: var(--text-primary, #111);
}
.dataplot-stage {
    flex: 1 1 auto; min-height: 0; position: relative; overflow: hidden;
}
.dataplot-stage canvas.dataPlot {
    width: 100%; height: 100%; display: block; touch-action: none;
}
.dataplot-footer {
    flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 3px 7px; font-size: 10.5px; font-variant-numeric: tabular-nums;
    background: var(--bg-input, #f0f2f5); color: var(--text-secondary, #555);
    border-top: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.14));
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.dataplot-range {
    width: 84px; accent-color: var(--accent, #0284c7); vertical-align: middle; cursor: pointer;
}
.dataplot-legend {
    display: inline-flex; align-items: center; gap: 8px; font-size: 11px;
    font-variant-numeric: tabular-nums;
}
.dataplot-legend__item { display: inline-flex; align-items: center; gap: 4px; }
.dataplot-legend__dot {
    width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: 0 0 auto;
}
`;

function ensureStyle() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

function isDarkTheme() {
    try {
        return typeof getResolvedTheme === 'function' && getResolvedTheme() === 'dark';
    } catch (_) {
        return false;
    }
}

function resolveCanvasBg() {
    if (typeof window !== 'undefined' && window.getComputedStyle && typeof document !== 'undefined' && document.documentElement) {
        try {
            const v = window.getComputedStyle(document.documentElement).getPropertyValue('--bg-panel').trim();
            if (v) return v;
        } catch (_) { /* ignore */ }
    }
    return isDarkTheme() ? '#1e222a' : '#f7f8fa';
}

function fmtCoord(v, digits = 4) {
    if (!Number.isFinite(v)) return '—';
    return v.toFixed(digits);
}

/**
 * Interactive 2D plot window (used for PDE phase diagrams and 1D buffer slice plots).
 *
 * Options:
 *   floating            boolean — wrap inside an InternalWindow
 *   plotName            string  — window title
 *   storageId           string  — localStorage persistence key
 *   left/top/bottom/width/height — initial geometry
 *   bounds              { xmin, xmax, ymin, ymax }
 *   plotType            0 = line curves, 1 = scatter points (slot 0 presets, slot 1 active target)
 *   pickMode            boolean — true: left-click/drag picks, right/middle/Shift/Space-drag pans
 *   axisLabels          { x, y, xDigits, yDigits } — formatted axis labels for readout & tooltips
 *   getPresets          () => [{ x, y, name }] — preset points for hover tooltip & click snapping
 *   getActiveLabel      () => string — current active preset label displayed in the header pill
 *   onPick              (wpnt, snappedPreset) => void — direct pick callback (in addition to eventHandler)
 *   eventHandler        { handleEvent(e) } — legacy / custom event listener
 *   onBuildToolbar      (container) => void — inject custom controls into the slim top bar
 *   backgroundImagePath string — optional background map image URL
 */
export function createDataPlot(params = {}) {

    if (DEBUG) console.log('createDataPlot()');
    ensureStyle();

    let mCanvas = params.canvas;
    if (!mCanvas) {
        mCanvas = document.createElement('canvas');
        mCanvas.className = 'dataPlot';
    }
    if (mCanvas.style) mCanvas.style.touchAction = 'none';

    const config = {
        visible: false,
        plotType: 0,
        xmin: -1.3,
        xmax: 1.3,
        ymin: -0.2,
        ymax: 1.1,
        height: 20,
        width: 50,
        left: 1,
        bottom: 0,
        centerX: 0,
        centerY: 0,
        zoom: 1,
    };

    const mPickMode     = !!params.pickMode;
    const mAxisLabels   = params.axisLabels || null;
    let mGetPresets     = typeof params.getPresets === 'function' ? params.getPresets : null;
    let mGetActiveLabel = typeof params.getActiveLabel === 'function' ? params.getActiveLabel : null;
    const mOnPick       = typeof params.onPick === 'function' ? params.onPick : null;
    const mFloating     = !!params.floating;
    const plotName      = getParam(params.plotName, 'unnamed plot');

    const parentRepaint      = getParam(params.repainter, () => {});
    const eventHandler       = params.eventHandler || null;
    const onVisibilityChange = typeof params.onVisibilityChange === 'function' ? params.onVisibilityChange : null;

    // apply caller dimensions/position before building the floating window
    config.left     = getParam(params.left, config.left);
    config.width    = getParam(params.width, config.width);
    config.height   = getParam(params.height, config.height);
    config.bottom   = getParam(params.bottom, config.bottom);
    config.plotType = getParam(params.plotType, config.plotType);
    config.visible  = getParam(params.visible, config.visible);

    const mParams = makeParams();

    let mWindow       = null;
    let mReady        = false;
    let mBarLeft      = null;
    let mActivePill   = null;
    let mActiveCoords = null;
    let mFooterEl     = null;
    let mFooterLeft   = null;
    let mFooterRight  = null;
    let mCustomFooter = '';

    // Hover & drag state
    let mHoveredPreset = null;
    let mHoverWorld    = null;
    let mDragMode      = null;   // 'pick' | 'pan' | null
    let mDownPreset    = null;
    let mDownScreenX   = 0;
    let mDownScreenY   = 0;
    let mOldCanvasX    = 0;
    let mOldCanvasY    = 0;
    let mSpaceHeld     = false;

    if (mFloating) {
        const toCss = (val, unit = '%') => {
            if (typeof val === 'number') return val + unit;
            const s = String(val).trim();
            return /^-?\d+(\.\d+)?$/.test(s) ? (s + unit) : s;
        };
        const numH = parseFloat(config.height) || 40;
        const numB = parseFloat(config.bottom) || 2;
        const topCss = isDefined(params.top)
            ? toCss(params.top)
            : Math.max(8, 100 - numH - numB) + '%';

        mWindow = createInternalWindow({
            width:     toCss(config.width),
            height:    toCss(config.height),
            left:      toCss(config.left),
            top:       topCss,
            title:     plotName,
            canClose:  true,
            canResize: true,
            onResize:  onResize,
            onClose:   (_win, visible) => {
                config.visible = !!visible;
                if (visible && mReady) {
                    ensureWindowOnScreen();
                    redraw();
                    if (onVisibilityChange) onVisibilityChange(true);
                } else if (onVisibilityChange) {
                    onVisibilityChange(false);
                }
            },
            storageId: params.storageId,
        });

        const interior = mWindow.interior;
        interior.style.overflowY = 'hidden';
        interior.style.overflowX = 'hidden';

        const root = document.createElement('div');
        root.className = 'dataplot-root';

        // Slim top bar (readout or custom controls + Zoom/Reset view)
        const bar = document.createElement('div');
        bar.className = 'dataplot-bar';
        mBarLeft = document.createElement('div');
        mBarLeft.className = 'dataplot-bar__left';

        if (typeof params.onBuildToolbar === 'function') {
            params.onBuildToolbar(mBarLeft);
        } else if (mPickMode) {
            mActivePill = document.createElement('span');
            mActivePill.className = 'dataplot-pill';
            mActivePill.style.display = 'none';
            mActiveCoords = document.createElement('span');
            mActiveCoords.className = 'dataplot-readout';
            mBarLeft.appendChild(mActivePill);
            mBarLeft.appendChild(mActiveCoords);
        }

        const barRight = document.createElement('div');
        barRight.className = 'dataplot-bar__right';

        const makeSmallBtn = (text, title, onClick) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'dataplot-btn';
            b.textContent = text;
            b.title = title;
            b.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
            b.addEventListener('click', onClick);
            return b;
        };

        barRight.appendChild(makeSmallBtn('\u2212', 'Zoom out', () => zoomBy(1 / 1.35)));
        barRight.appendChild(makeSmallBtn('+',      'Zoom in',  () => zoomBy(1.35)));
        barRight.appendChild(makeSmallBtn('Reset',  'Reset plot pan and zoom', () => resetView()));

        bar.appendChild(mBarLeft);
        bar.appendChild(barRight);
        root.appendChild(bar);

        const stage = document.createElement('div');
        stage.className = 'dataplot-stage';
        mCanvas.style.width = '100%';
        mCanvas.style.height = '100%';
        stage.appendChild(mCanvas);
        root.appendChild(stage);

        if (mPickMode || params.showFooter) {
            mFooterEl = document.createElement('div');
            mFooterEl.className = 'dataplot-footer';
            mFooterLeft = document.createElement('span');
            mFooterRight = document.createElement('span');
            mFooterEl.appendChild(mFooterLeft);
            mFooterEl.appendChild(mFooterRight);
            root.appendChild(mFooterEl);
        }

        interior.appendChild(root);
    } else if (typeof document !== 'undefined' && document.body) {
        document.body.appendChild(mCanvas);
    }

    let backgroundImage = null;
    if (isDefined(params.backgroundImagePath) && twgl && twgl.loadImage) {
        backgroundImage = twgl.loadImage(params.backgroundImagePath, false, imageLoaded);
    }

    if (params.bounds) {
        setPlotBounds(params.bounds);
    }

    const context = mCanvas.getContext ? mCanvas.getContext('2d') : null;
    const plotData = [[]];
    let gNeedRepaint = true;
    let canvasTransform = getCanvasTransform();

    initEventHandler();

    if (typeof onThemeChange === 'function') {
        onThemeChange(() => {
            if (config.visible && mReady) drawPlot();
        });
    }

    mReady = true;
    updateReadouts();
    onVisible();

    // ── Params (serializable; preserves legacy potType compatibility) ────────

    function makeParams() {
        const plotTypeParam = ParamInt({
            obj: config,
            key: 'plotType',
            name: 'plotType',
            onChange: redraw,
        });
        return {
            showPlot: ParamFunc({
                name: 'show plot',
                func: onShowPlot,
            }),
            plotType: plotTypeParam,
            viewport: ParamGroup({
                name: 'viewport',
                params: {
                    xmin: ParamFloat({ obj: config, key: 'xmin', onChange: redraw }),
                    xmax: ParamFloat({ obj: config, key: 'xmax', onChange: redraw }),
                    ymin: ParamFloat({ obj: config, key: 'ymin', onChange: redraw }),
                    ymax: ParamFloat({ obj: config, key: 'ymax', onChange: redraw }),
                },
            }),
            viewbox: ParamGroup({
                name: 'viewbox',
                params: {
                    width:   ParamFloat({ obj: config, key: 'width',   name: 'plot width',  onChange: redraw }),
                    height:  ParamFloat({ obj: config, key: 'height',  name: 'plot height', onChange: redraw }),
                    left:    ParamFloat({ obj: config, key: 'left',    name: 'plot left',   onChange: redraw }),
                    bottom:  ParamFloat({ obj: config, key: 'bottom',  name: 'plot bottom', onChange: redraw }),
                    centerX: ParamFloat({ obj: config, key: 'centerX', name: 'center X',    onChange: redraw }),
                    centerY: ParamFloat({ obj: config, key: 'centerY', name: 'center Y',    onChange: redraw }),
                    zoom:    ParamFloat({ obj: config, key: 'zoom',    name: 'zoom',        onChange: redraw }),
                },
            }),
        };
    }

    // ── Formatting & Preset Hit-Testing ──────────────────────────────────────

    function formatPair(x, y) {
        const xl = mAxisLabels?.x || 'x';
        const yl = mAxisLabels?.y || 'y';
        const xd = mAxisLabels?.xDigits ?? 4;
        const yd = mAxisLabels?.yDigits ?? 4;
        if (mAxisLabels?.order === 'yx') {
            return `${yl} = ${fmtCoord(y, yd)}, ${xl} = ${fmtCoord(x, xd)}`;
        }
        return `${xl} = ${fmtCoord(x, xd)}, ${yl} = ${fmtCoord(y, yd)}`;
    }

    function updateReadouts() {
        if (mActiveCoords) {
            const active = plotData[1];
            if (active && active.length >= 2) {
                mActiveCoords.textContent = formatPair(active[0], active[1]);
            } else {
                mActiveCoords.textContent = '';
            }
        }
        if (mActivePill) {
            const lbl = mGetActiveLabel ? mGetActiveLabel() : '';
            if (lbl) {
                mActivePill.textContent = lbl;
                mActivePill.title = lbl;
                mActivePill.style.display = '';
            } else {
                mActivePill.style.display = 'none';
            }
        }
        if (mFooterLeft && mFooterRight) {
            if (mCustomFooter) {
                mFooterLeft.textContent = mCustomFooter;
                mFooterRight.textContent = '';
            } else if (mHoveredPreset) {
                mFooterLeft.textContent = `${mHoveredPreset.name}  (${formatPair(mHoveredPreset.x, mHoveredPreset.y)})`;
                mFooterRight.textContent = 'Click to select';
            } else if (mHoverWorld) {
                mFooterLeft.textContent = formatPair(mHoverWorld[0], mHoverWorld[1]);
                mFooterRight.textContent = mPickMode ? 'Drag: pick · Shift/Right-drag: pan' : 'Drag: pan · Wheel: zoom';
            } else {
                mFooterLeft.textContent = mPickMode
                    ? 'Click / drag to pick · Right or Shift+drag to pan · Wheel to zoom'
                    : 'Drag to pan · Wheel to zoom';
                mFooterRight.textContent = '';
            }
        }
    }

    function findNearestPreset(canvasX, canvasY, maxCssPx = 10) {
        if (!mGetPresets) return null;
        const presets = mGetPresets();
        if (!Array.isArray(presets) || !presets.length) return null;
        const dpr = getPixelRatio() || 1;
        const maxDistSq = (maxCssPx * dpr) ** 2;
        const ps = [0, 0];
        let best = null;
        let bestDistSq = maxDistSq;
        for (const p of presets) {
            if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
            canvasTransform.transform([p.x, p.y], ps);
            const dx = ps[0] - canvasX;
            const dy = ps[1] - canvasY;
            const d2 = dx * dx + dy * dy;
            if (d2 <= bestDistSq) {
                bestDistSq = d2;
                best = p;
            }
        }
        return best;
    }

    function updateCursor() {
        if (!mCanvas || !mCanvas.style) return;
        if (mDragMode === 'pan' || mSpaceHeld) {
            mCanvas.style.cursor = mDragMode === 'pan' ? 'grabbing' : 'grab';
        } else if (mPickMode) {
            mCanvas.style.cursor = mHoveredPreset ? 'pointer' : 'crosshair';
        } else {
            mCanvas.style.cursor = 'grab';
        }
    }

    // ── Pointer & Wheel Event Handling ───────────────────────────────────────

    function eventToCanvasCoords(e) {
        const dpr = getPixelRatio() || 1;
        if (typeof e.offsetX === 'number' && typeof e.offsetY === 'number' && Number.isFinite(e.offsetX)) {
            return [e.offsetX * dpr, e.offsetY * dpr];
        }
        const rect = mCanvas.getBoundingClientRect ? mCanvas.getBoundingClientRect() : { left: 0, top: 0 };
        const cx = ((e.clientX ?? 0) - rect.left) * dpr;
        const cy = ((e.clientY ?? 0) - rect.top) * dpr;
        return [cx, cy];
    }

    function emitPick(e, wpnt, snappedPreset) {
        if (mOnPick) {
            mOnPick(wpnt, snappedPreset);
        }
        if (eventHandler && typeof eventHandler.handleEvent === 'function') {
            e.wpnt = wpnt;
            e.isPick = true;
            e.snappedPreset = snappedPreset || null;
            eventHandler.handleEvent(e);
        }
        updateReadouts();
    }

    function wantsPan(e) {
        if (!mPickMode) return true;
        return e.button === 1 || e.button === 2 || !!e.shiftKey || mSpaceHeld;
    }

    function initEventHandler() {
        if (!mCanvas || !mCanvas.addEventListener) return;

        mCanvas.addEventListener('pointerdown', (e) => {
            const [cx, cy] = eventToCanvasCoords(e);
            const wpnt = canvas2world([cx, cy]);
            e.canvasX = cx;
            e.canvasY = cy;
            e.wpnt = wpnt;

            mOldCanvasX = cx;
            mOldCanvasY = cy;
            mDownScreenX = cx;
            mDownScreenY = cy;

            if (mCanvas.setPointerCapture && e.pointerId !== undefined) {
                try { mCanvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
            }

            if (wantsPan(e)) {
                mDragMode = 'pan';
                e.preventDefault();
                updateCursor();
                return;
            }

            if (mPickMode && (e.pointerType === 'touch' || e.button === 0)) {
                mDragMode = 'pick';
                e.preventDefault();
                const hitPx = e.pointerType === 'touch' ? 18 : 11;
                const hit = findNearestPreset(cx, cy, hitPx);
                mDownPreset = hit;
                mHoveredPreset = hit;
                mHoverWorld = hit ? [hit.x, hit.y] : wpnt;
                emitPick(e, hit ? [hit.x, hit.y] : wpnt, hit);
                drawPlot();
                updateCursor();
            }
        });

        mCanvas.addEventListener('pointermove', (e) => {
            const [cx, cy] = eventToCanvasCoords(e);
            const wpnt = canvas2world([cx, cy]);
            e.canvasX = cx;
            e.canvasY = cy;
            e.wpnt = wpnt;

            if (mDragMode === 'pan') {
                e.preventDefault();
                const res = canvasTransform.translate(cx - mOldCanvasX, cy - mOldCanvasY);
                mOldCanvasX = cx;
                mOldCanvasY = cy;
                updateTransform(res);
                drawPlot();
                return;
            }

            if (mDragMode === 'pick') {
                e.preventDefault();
                const dpr = getPixelRatio() || 1;
                const movedSq = (cx - mDownScreenX) ** 2 + (cy - mDownScreenY) ** 2;
                // If user started on a preset dot and hasn't dragged past 3px, keep snap
                if (mDownPreset && movedSq <= (3 * dpr) ** 2) return;
                mDownPreset = null;
                mHoveredPreset = null;
                mHoverWorld = wpnt;
                emitPick(e, wpnt, null);
                drawPlot();
                return;
            }

            // Hover inspection
            mHoverWorld = wpnt;
            const prevHover = mHoveredPreset;
            mHoveredPreset = mPickMode ? findNearestPreset(cx, cy, 10) : null;
            updateReadouts();
            updateCursor();
            if (prevHover !== mHoveredPreset) drawPlot();
        });

        const endDrag = (e) => {
            if (mDragMode && mCanvas.releasePointerCapture && e.pointerId !== undefined) {
                try { mCanvas.releasePointerCapture(e.pointerId); } catch (_) { /* ignore */ }
            }
            const [cx, cy] = eventToCanvasCoords(e);
            e.canvasX = cx;
            e.canvasY = cy;
            e.wpnt = canvas2world([cx, cy]);
            mDragMode = null;
            mDownPreset = null;
            updateCursor();
            if (eventHandler && typeof eventHandler.handleEvent === 'function') {
                eventHandler.handleEvent(e);
            }
        };

        mCanvas.addEventListener('pointerup', endDrag);
        mCanvas.addEventListener('pointercancel', endDrag);
        mCanvas.addEventListener('pointerleave', () => {
            if (mDragMode) return;
            const had = !!(mHoveredPreset || mHoverWorld);
            mHoveredPreset = null;
            mHoverWorld = null;
            updateReadouts();
            updateCursor();
            if (had) drawPlot();
        });

        mCanvas.addEventListener('wheel', (e) => {
            const [cx, cy] = eventToCanvasCoords(e);
            e.canvasX = cx;
            e.canvasY = cy;
            e.wpnt = canvas2world([cx, cy]);
            onWheel(e);
        }, { passive: false });

        // Prevent native context menu on phase map right-drag pan
        mCanvas.addEventListener('contextmenu', (e) => {
            if (mPickMode) e.preventDefault();
        });

        if (typeof window !== 'undefined' && window.addEventListener) {
            window.addEventListener('keydown', (e) => {
                if (e.code === 'Space' && config.visible) { mSpaceHeld = true; updateCursor(); }
            });
            window.addEventListener('keyup', (e) => {
                if (e.code === 'Space') { mSpaceHeld = false; updateCursor(); }
            });
        }
    }

    function onWheel(e) {
        if (e.preventDefault) e.preventDefault();
        let raw;
        if (Number.isFinite(e.deltaY) && e.deltaY !== 0) {
            const mult = e.deltaMode === 1 ? 32 : (e.deltaMode === 2 ? 240 : 1);
            raw = -e.deltaY * mult;
        } else if (isDefined(e.wheelDelta)) {
            raw = e.wheelDelta;
        } else {
            return;
        }
        const zoomFactor = Math.exp(0.12 * (raw / WHEEL_NORM));
        const res = canvasTransform.appendZoom(zoomFactor, e.canvasX, e.canvasY);
        updateTransform(res);
        drawPlot();
    }

    function zoomBy(factor) {
        if (!Number.isFinite(factor) || factor <= 0) return;
        const cx = (mCanvas.width || 200) * 0.5;
        const cy = (mCanvas.height || 200) * 0.5;
        const res = canvasTransform.appendZoom(factor, cx, cy);
        updateTransform(res);
        drawPlot();
    }

    function resetView() {
        config.zoom = 1;
        config.centerX = 0;
        config.centerY = 0;
        if (mParams.viewbox) {
            mParams.viewbox.zoom?.updateDisplay?.();
            mParams.viewbox.centerX?.updateDisplay?.();
            mParams.viewbox.centerY?.updateDisplay?.();
        }
        drawPlot();
    }

    function updateTransform(data) {
        config.zoom    = data.zoom;
        config.centerX = data.centerX;
        config.centerY = data.centerY;

        if (mParams.viewbox) {
            mParams.viewbox.zoom?.updateDisplay?.();
            mParams.viewbox.centerX?.updateDisplay?.();
            mParams.viewbox.centerY?.updateDisplay?.();
        }
    }

    function canvas2world(cpnt) {
        const wpnt = [0, 0];
        canvasTransform.invTransform(cpnt, wpnt);
        return wpnt;
    }

    function initGUI(gui) {
        console.warn('DataPlot.initGUI(gui) should not be called');
        createParamUI(gui, mParams);
    }

    function onResize() {
        redraw();
    }

    function ensureWindowOnScreen() {
        if (!mFloating || !mWindow || !mWindow.wnd || typeof window === 'undefined') return;
        const wnd = mWindow.wnd;
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        if (!vw || !vh) return;
        const rect = wnd.getBoundingClientRect ? wnd.getBoundingClientRect() : null;
        if (!rect || !rect.height) return;
        const maxW = Math.max(240, vw - 24);
        const maxH = Math.max(180, vh - 64);
        let w = rect.width;
        let h = rect.height;
        if (w > maxW) { w = maxW; wnd.style.width = Math.round(w) + 'px'; }
        if (h > maxH) { h = maxH; wnd.style.height = Math.round(h) + 'px'; }
        // Pull window up if its bottom half would be clipped below the viewport
        if (rect.top + Math.min(h, 160) > vh - 28 || rect.top < 36) {
            const targetTop = Math.max(48, Math.min(rect.top, vh - h - 32));
            wnd.style.top = Math.round(targetTop) + 'px';
        }
        if (rect.left + w > vw - 8) {
            wnd.style.left = Math.max(8, Math.round(vw - w - 12)) + 'px';
        }
    }

    function onVisible() {
        if (mFloating && mWindow) {
            mWindow.setVisible(config.visible);
            if (config.visible) ensureWindowOnScreen();
        } else if (mCanvas && mCanvas.style) {
            mCanvas.style.visibility = config.visible ? 'visible' : 'hidden';
        }
        redraw();
        if (config.visible && mReady && onVisibilityChange) {
            onVisibilityChange(true);
        }
    }

    function onShowPlot() {
        config.visible = true;
        onVisible();
    }

    function setVisible(value) {
        config.visible = !!value;
        onVisible();
    }

    function isVisible() {
        return !!config.visible;
    }

    function imageLoaded() {
        if (DEBUG) console.log('background image loaded: ', backgroundImage);
        if (config.visible && mReady) redraw();
    }

    function getCanvasTransform() {
        const wBox = {
            xmin: config.xmin,
            xmax: config.xmax,
            ymin: config.ymin,
            ymax: config.ymax,
        };
        const sBox = {
            xmin: 0,
            xmax: mCanvas.width || 300,
            ymin: mCanvas.height || 200,
            ymax: 0,
        };
        return BoxTransform({
            wBox,
            sBox,
            centerX: config.centerX,
            centerY: config.centerY,
            zoom:    config.zoom,
        });
    }

    function redraw() {
        if (!mReady) return;
        moveCanvas();
        drawPlot();
    }

    function moveCanvas() {
        if (!mFloating && typeof window !== 'undefined') {
            const iwidth  = window.innerWidth || 800;
            const iheight = window.innerHeight || 600;
            const width  = Math.floor(iwidth  * config.width  / 100);
            const height = Math.floor(iheight * config.height / 100);
            const left   = Math.floor(iwidth  * config.left   / 100);
            const bottom = Math.floor(iheight * config.bottom / 100);
            mCanvas.style.height = height + 'px';
            mCanvas.style.width  = width  + 'px';
            mCanvas.style.left   = left   + 'px';
            mCanvas.style.bottom = bottom + 'px';
        }
        if (typeof resizeCanvas === 'function') resizeCanvas(mCanvas);
    }

    function drawPlot() {
        if (!config.visible || !context) return;

        const dark = isDarkTheme();
        const dpr = getPixelRatio() || 1;
        const w = mCanvas.width || 0;
        const h = mCanvas.height || 0;

        context.clearRect(0, 0, w, h);
        context.fillStyle = resolveCanvasBg();
        context.fillRect(0, 0, w, h);

        canvasTransform = getCanvasTransform();

        if (backgroundImage && backgroundImage.complete !== false && backgroundImage.width > 0) {
            const pnt1 = canvasTransform.world2screen([config.xmin, config.ymax]);
            const pnt2 = canvasTransform.world2screen([config.xmax, config.ymin]);
            context.drawImage(backgroundImage, pnt1[0], pnt1[1], pnt2[0] - pnt1[0], pnt2[1] - pnt1[1]);
        }

        drawGridAndRuler(context, mCanvas, {
            canvasTransform,
        });

        const curvePalette = dark ? DARK_CURVES : LIGHT_CURVES;
        const pointPalette = dark ? DARK_POINTS : LIGHT_POINTS;

        for (let i = 0; i < plotData.length; i++) {
            const data = plotData[i];
            if (!isDefined(data) || data == null || !data.length) continue;
            if (config.plotType === 1) {
                if (i === 1) {
                    drawActiveTarget(context, canvasTransform, data, pointPalette[1], dpr, dark);
                } else {
                    drawPointPlot(context, canvasTransform, data, pointPalette[i % pointPalette.length], dpr, dark);
                }
            } else {
                drawLinearPlot(context, canvasTransform, data, curvePalette[i % curvePalette.length], dpr);
            }
        }

        // Hovered preset halo + floating label tooltip
        if (mHoveredPreset) {
            drawHoveredPreset(context, canvasTransform, mHoveredPreset, formatPair(mHoveredPreset.x, mHoveredPreset.y), w, h, dpr, dark);
        }
    }

    function setPlotData(data, dataSlot = 0) {
        plotData[dataSlot] = data;
        updateReadouts();
        redraw();
        scheduleRepaint();
    }

    function scheduleRepaint() {
        gNeedRepaint = true;
        parentRepaint();
    }

    function setPlotBounds(bounds) {
        if (!bounds) return;
        config.xmin = bounds.xmin;
        config.xmax = bounds.xmax;
        config.ymin = bounds.ymin;
        config.ymax = bounds.ymax;
    }

    function repaint() {
        if (gNeedRepaint) {
            drawPlot();
            gNeedRepaint = false;
        }
    }

    function setFooterText(text) {
        mCustomFooter = text || '';
        updateReadouts();
    }

    function getParams() {
        return mParams;
    }

    function dispose() {
        config.visible = false;
        if (mWindow) {
            try { mWindow.setVisible?.(false); } catch (_) { /* ignore */ }
            const el = mWindow.wnd || mWindow.getElement?.();
            if (el && el.parentNode) el.parentNode.removeChild(el);
            mWindow = null;
        }
        mCanvas = null;
        mReady = false;
    }

    return {
        setVisible,
        isVisible,
        dispose,
        repaint,
        redraw,
        resetView,
        zoomBy,
        initGUI,
        setPlotData,
        setPlotBounds,
        setFooterText,
        setPresets:       (fn) => { mGetPresets = fn; },
        setActiveLabel:   (fn) => { mGetActiveLabel = typeof fn === 'function' ? fn : () => fn; updateReadouts(); },
        findNearestPreset,
        getWindow:        () => mWindow,
        getCanvas:        () => mCanvas,
        getTransform:     () => canvasTransform,
        getParams,
        getClassName:     () => MY_NAME,
    };
} // createDataPlot

function drawLinearPlot(ctx, trans, data, color, dpr = 1) {
    const count = Math.floor(data.length / 2);
    if (count < 2) return;

    ctx.save();
    ctx.beginPath();
    ctx.lineWidth = Math.max(1.5, 2 * dpr);
    ctx.strokeStyle = color;
    ctx.lineJoin = 'round';
    const ps = [0, 0];
    const pw = [data[0], data[1]];
    trans.transform(pw, ps);
    ctx.moveTo(ps[0], ps[1]);
    for (let i = 1; i < count; i++) {
        pw[0] = data[2 * i];
        pw[1] = data[2 * i + 1];
        trans.transform(pw, ps);
        ctx.lineTo(ps[0], ps[1]);
    }
    ctx.stroke();
    ctx.restore();
}

function drawPointPlot(ctx, trans, data, color, dpr = 1, dark = false) {
    const count = Math.floor(data.length / 2);
    if (count < 1) return;

    ctx.save();
    ctx.lineWidth = Math.max(1, 1.2 * dpr);
    ctx.fillStyle = color;
    ctx.strokeStyle = dark ? '#0f172a' : '#111827';
    const ps = [0, 0];
    const pw = [0, 0];
    const radius = 4.8 * dpr;
    for (let i = 0; i < count; i++) {
        pw[0] = data[2 * i];
        pw[1] = data[2 * i + 1];
        trans.transform(pw, ps);
        ctx.beginPath();
        ctx.arc(ps[0], ps[1], radius, 0, 2 * Math.PI);
        ctx.fill();
        ctx.stroke();
    }
    ctx.restore();
}

/** High-contrast target crosshair + ring for the active (F, k) or (α, β) point (slot 1). */
function drawActiveTarget(ctx, trans, data, color, dpr = 1, dark = false) {
    if (data.length < 2) return;
    const ps = [0, 0];
    trans.transform([data[0], data[1]], ps);
    const x = ps[0], y = ps[1];
    const arm = 13 * dpr;
    const ring = 7.5 * dpr;
    const core = 4.5 * dpr;

    ctx.save();
    // Crosshair outer contrast stroke
    ctx.lineWidth = 3 * dpr;
    ctx.strokeStyle = dark ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.moveTo(x - arm, y); ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm); ctx.lineTo(x, y + arm);
    ctx.stroke();

    // Crosshair inner crisp line
    ctx.lineWidth = 1.4 * dpr;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(x - arm, y); ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm); ctx.lineTo(x, y + arm);
    ctx.stroke();

    // Halo ring
    ctx.beginPath();
    ctx.arc(x, y, ring, 0, 2 * Math.PI);
    ctx.lineWidth = 2.2 * dpr;
    ctx.strokeStyle = dark ? '#ffffff' : '#111827';
    ctx.stroke();

    // Filled core dot
    ctx.beginPath();
    ctx.arc(x, y, core, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 1.2 * dpr;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();
}

/** Hover halo + clamped floating tooltip pill for a hovered preset dot. */
function drawHoveredPreset(ctx, trans, preset, coordsText, canvasW, canvasH, dpr = 1, dark = false) {
    const ps = [0, 0];
    trans.transform([preset.x, preset.y], ps);
    const x = ps[0], y = ps[1];

    ctx.save();
    // Golden highlight ring around hovered preset dot
    ctx.beginPath();
    ctx.arc(x, y, 8.5 * dpr, 0, 2 * Math.PI);
    ctx.lineWidth = 2.4 * dpr;
    ctx.strokeStyle = '#f59e0b';
    ctx.stroke();

    // Tooltip pill
    const line1 = preset.name || 'Preset';
    const line2 = coordsText || '';
    const fontPx = Math.round(11.5 * dpr);
    const subPx  = Math.round(10 * dpr);
    const padX   = 8 * dpr;
    const padY   = 5 * dpr;

    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const w1 = ctx.measureText ? ctx.measureText(line1).width : line1.length * fontPx * 0.55;
    ctx.font = `${subPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    const w2 = line2 && ctx.measureText ? ctx.measureText(line2).width : 0;

    const boxW = Math.max(w1, w2) + padX * 2;
    const boxH = (line2 ? (fontPx + subPx + 4 * dpr) : fontPx) + padY * 2;

    let bx = x + 12 * dpr;
    let by = y - boxH - 8 * dpr;
    if (bx + boxW > canvasW - 6 * dpr) bx = x - boxW - 12 * dpr;
    if (bx < 6 * dpr) bx = 6 * dpr;
    if (by < 6 * dpr) by = y + 12 * dpr;
    if (by + boxH > canvasH - 6 * dpr) by = Math.max(6 * dpr, canvasH - boxH - 6 * dpr);

    ctx.fillStyle   = dark ? 'rgba(17, 24, 39, 0.94)' : 'rgba(255, 255, 255, 0.96)';
    ctx.strokeStyle = dark ? 'rgba(148, 163, 184, 0.5)' : 'rgba(15, 23, 42, 0.28)';
    ctx.lineWidth   = Math.max(1, dpr);
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 5 * dpr);
    else ctx.rect(bx, by, boxW, boxH);
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = dark ? '#f8fafc' : '#0f172a';
    ctx.font = `600 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.fillText(line1, bx + padX, by + padY);
    if (line2) {
        ctx.fillStyle = dark ? '#94a3b8' : '#475569';
        ctx.font = `${subPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillText(line2, bx + padX, by + padY + fontPx + 3 * dpr);
    }
    ctx.restore();
}

export function makeSamplePlotData(xmin, xmax, count) {
    const dx = (xmax - xmin) / count;
    const data = [];
    const f = 100.0;
    const eps = 0.000001;
    for (let i = 0; i < count; i++) {
        const x = xmin + dx * i;
        const xf = (x - 0.12) * f;
        const y = (Math.abs(xf) > eps) ? Math.sin(xf) / xf : 1.0;
        data.push(x, y);
    }
    return data;
}
