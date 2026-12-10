//
//  DepthPaintCore.js — Shared on-canvas Z-height brush tool engine ('Depth Paint', key Z)
//  used by both SymDraw (lib/drawlib/DepthTool.js) and SymPix (apps/sympix/js/SymPixDepthTool.js).
//
//  Interaction model (strictly separated selection vs painting):
//    - Click on any visible shape copy  -> selects the topmost visible copy according to
//                                          the GPU depth/height/tilt/layer sorting order
//                                          (without painting any dab).
//    - Drag (mouse, touch, or pen)      -> paints Z-height live onto ONLY the locked
//                                          selected copy, uploading directly to GPU on
//                                          every drag move and never switching copies
//                                          mid-stroke or on hover.
//    - Click empty space                -> deselects; drag empty space pans the view.
//

import {
    newGeometry,
    brushDab,
    brushStroke,
    gradientFill,
    invertField,
    fillField,
} from './modules.js';

const CIRCLE_SEGS = 32;
const GRAD_LINE_SEGS = 16;
// Press moving less than CLICK_PX canvas pixels is a click (select), else a drag (paint)
const CLICK_PX = 4;

const HELP = 'click any visible copy to select it; drag to paint Z-height live on the selected copy ' +
             '(mouse, touch, or pen); [ / ] changes brush size; Escape cancels stroke; Space+drag pans';

const S = 'fill="none" stroke="#303030" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const svg = (body, vb = '0 0 24 24') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
const svgDataUri = (markup) => 'data:image/svg+xml;utf8,' + encodeURIComponent(markup);

// Shared diagonal paintbrush + vertical double-ended Z arrow icon as data URI
const DEPTH_TOOL_ICON_DATA_URI = svgDataUri(svg(
    `<path d="M21.5 4 L24.5 7 L14 17.5 L11 14.5 Z" fill="#ffffff" stroke="#202020" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<path d="M11 14.5 L14 17.5 L11.8 19.7 L8.8 16.7 Z" fill="#b8b8b8" stroke="#202020" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<path d="M8.8 16.7 L11.8 19.7 C11 22.8 8.4 25.4 3.8 26.8 C5.1 22.2 6.4 19.2 8.8 16.7 Z" fill="#202020" stroke="#202020" stroke-width="1.2" stroke-linejoin="round"/>` +
    `<line x1="25.5" y1="14.5" x2="25.5" y2="27.5" stroke="#202020" stroke-width="2" stroke-linecap="round"/>` +
    `<path d="M22.2 18 L25.5 14 L28.8 18" fill="none" stroke="#202020" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M22.2 24 L25.5 28 L28.8 24" fill="none" stroke="#202020" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    '0 0 32 32',
));

const ICONS = {
    raise:    svg(`<line x1="5" y1="13" x2="19" y2="13" ${S}/><path d="M12 20 V4 M7.5 8.5 L12 4 L16.5 8.5" ${S}/>`),
    lower:    svg(`<line x1="5" y1="11" x2="19" y2="11" ${S}/><path d="M12 4 V20 M7.5 15.5 L12 20 L16.5 15.5" ${S}/>`),
    level:    svg(`<path d="M3 18 C6 18 7 10 9 10 H15 C17 10 18 18 21 18" ${S}/><path d="M6 6 H18" fill="none" stroke="#303030" stroke-width="1.2" stroke-dasharray="2 2"/>`),
    smooth:   svg(`<path d="M3 15 L6 9 L9 16 L12 8 L15 15 L18 10 L21 14" fill="none" stroke="#9a9a9a" stroke-width="1.2"/><path d="M3 13 C8 11 16 11 21 12" ${S}/>`),
    gradient: svg(`<defs><linearGradient id="dpzgr"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#303030"/></linearGradient></defs><rect x="3" y="6" width="18" height="12" fill="url(#dpzgr)" stroke="#303030" stroke-width="1.2"/>`),
    masked:   svg(`<path d="M12 3 C7 9 5 12 5 15 A7 7 0 0 0 19 15 C19 12 17 9 12 3 Z" ${S}/><path d="M9 15 A3 3 0 0 0 12 18" ${S}/>`),
    invert:   svg(`<path d="M3 16 C8 16 8 8 12 8 C16 8 16 16 21 16" ${S}/><path d="M3 8 C8 8 8 16 12 16 C16 16 16 8 21 8" fill="none" stroke="#9a9a9a" stroke-width="1.2"/>`),
    clear:    svg(`<path d="M3 17 H21" ${S}/><path d="M7 13 L17 3 M17 13 L7 3" fill="none" stroke="#9a9a9a" stroke-width="1.4" stroke-linecap="round"/>`),
    window:   svg(`<rect x="3" y="4" width="18" height="16" rx="1.5" ${S}/><line x1="3" y1="8.5" x2="21" y2="8.5" ${S}/><path d="M7 16 C9 16 10 11 12 11 C14 11 15 16 17 16" ${S}/>`),
};

const BRUSH_MODES = [
    { value: 'raise',    icon: ICONS.raise,    title: 'Raise: lift Z-height under the brush' },
    { value: 'lower',    icon: ICONS.lower,    title: 'Lower: lower Z-height under the brush' },
    { value: 'level',    icon: ICONS.level,    title: 'Level: move Z-height toward the target level' },
    { value: 'smooth',   icon: ICONS.smooth,   title: 'Smooth: feather and average Z-height under the brush' },
    { value: 'gradient', icon: ICONS.gradient, title: 'Gradient: drag a live Z-height ramp from 0 to level' },
];

const DEFAULT_BRUSH = {
    tool:     'raise',
    radius:   28,
    strength: 0.15,
    softness: 0.5,
    level:    0.5,
    masked:   true,
};

/**
 * Create a unified on-canvas Z-height painting tool backed by an app adapter.
 *
 * @param {object} adapter
 * @param {string}   [adapter.storageKey]        localStorage key for persisted brush settings
 * @param {string}   [adapter.icon]              tool palette icon URL or data URI
 * @param {string}   [adapter.targetLabel]       PropertyBar selector label ('shape' or 'image')
 * @param {string}   [adapter.targetTitle]       PropertyBar selector tooltip
 * @param {string}   [adapter.maskedTitle]       tooltip for "Only on shape/image" toggle
 * @param {object}   [adapter.rangeConfig]       { min, max, step, digits } for range spinner
 * @param {object}   [adapter.depthConfig]       { min, max, step, digits } for Z spinner
 * @param {boolean}  [adapter.includeHint]       append { kind: 'hint' } to PropertyBar
 * @param {Array}    [adapter.extraProperties]   additional PropertyBar controls
 * @param {Function} adapter.repaint             schedule immediate screen re-render
 * @param {Function} [adapter.propertiesChanged] refresh PropertyBar UI
 * @param {Function} adapter.listTargets         () => [{ id, label }]
 * @param {Function} adapter.resolveSelectedCopy (current) => resolvedCopy | null
 * @param {Function} adapter.selectTargetById    (id) => copy | null
 * @param {Function} adapter.onSelectCopy        (copy | null) => void
 * @param {Function} [adapter.getDefaultCopy]    () => copy | null (called on setActive(true))
 * @param {Function} adapter.getActiveId         (selectedCopy) => id | null
 * @param {Function} adapter.pickTopmostAt       (wpnt, canvasPt, event) => copy | null
 * @param {Function} adapter.isInsideCopy        (wpnt, copy, brush) => boolean
 * @param {Function} adapter.getFieldContext     (copyOrId) => { id, field, mask, toField(wpnt), fromField(fx, fy) } | null
 * @param {Function} adapter.updateLive          (id, field, dirtyBox, opts) => void
 * @param {Function} adapter.commitLive          (id, opts) => void
 * @param {Function} adapter.cancelLive          (id, field, preData) => void
 * @param {Function} adapter.getHeightScale      (id) => number
 * @param {Function} adapter.setHeightScale      (id, v) => void
 * @param {Function} adapter.getDepth            (id) => number
 * @param {Function} adapter.setDepth            (id, v) => void
 * @param {Function} [adapter.canOpenDepthWindow] (id) => boolean
 * @param {Function} [adapter.openDepthWindow]   (id) => void
 * @param {Function} adapter.buildCopyOutline    (geo, copy) => void
 * @param {Function} adapter.toCanvas            (w, canvasTransform) => [cx, cy]
 * @param {Function} [adapter.onKeyDown]         (e, api) => boolean
 * @param {Function} [adapter.onActivate]        (on) => void
 * @param {Function} [adapter.onWorldChange]     (cb: (map, H) => void) => void
 * @param {Function} [adapter.carryCopy]         (copy, H) => copy
 * @param {Function} [adapter.describeCopy]      (copy) => object
 */
function createDepthPaintTool(adapter) {

    const mRepaint = adapter.repaint || (() => {});
    const mPropertiesChanged = adapter.propertiesChanged || (() => {});
    const storageKey = adapter.storageKey || 'symhub_depth_brush';
    const rangeCfg = adapter.rangeConfig || { min: 0.001, max: 100, step: 0.01, digits: 3 };
    const depthCfg = adapter.depthConfig || { min: -100, max: 100, step: 0.01, digits: 3 };

    const mBrush = { ...DEFAULT_BRUSH };
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            const saved = JSON.parse(window.localStorage.getItem(storageKey) || '{}');
            if (saved && typeof saved === 'object') Object.assign(mBrush, saved);
        }
    } catch (_e) { /* ignore storage errors */ }

    const saveBrush = () => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(storageKey, JSON.stringify(mBrush));
            }
        } catch (_e) { /* ignore storage errors */ }
    };

    let mActive = false;
    // Locked selected shape copy: ONLY changed by an explicit click or host selection, NEVER by hover or drag!
    let mSelectedCopy = null;
    let mPending = null;       // { downWpnt, downCanvas, pointerType, pressure, event } while < CLICK_PX
    let mEmptyPress = null;    // { canvas } when pressing empty background (click clears, drag pans)
    let mStroke = null;        // active live paint drag on mSelectedCopy
    let mHoverWpnt = null;     // cursor world point for brush-circle preview only

    if (adapter.onWorldChange) {
        adapter.onWorldChange((map, H) => {
            if (mHoverWpnt && map) mHoverWpnt = map(mHoverWpnt);
            if (H && mSelectedCopy && adapter.carryCopy) {
                mSelectedCopy = adapter.carryCopy(mSelectedCopy, H);
            }
        });
    }

    function resolveSelected() {
        mSelectedCopy = adapter.resolveSelectedCopy(mSelectedCopy);
        return mSelectedCopy;
    }

    function selectCopy(copy) {
        mSelectedCopy = copy || null;
        if (adapter.onSelectCopy) adapter.onSelectCopy(mSelectedCopy);
    }

    function activeId() {
        return adapter.getActiveId(resolveSelected());
    }

    // ── Painting & whole-field commands ──────────────────────────────────────

    function brushOptions(mask, pressure = 1) {
        const p = (Number.isFinite(pressure) && pressure > 0) ? Math.min(1, pressure) : 1;
        return {
            mode:     mBrush.tool,
            radius:   mBrush.radius,
            strength: mBrush.strength*p,
            softness: mBrush.softness,
            level:    mBrush.level,
            mask:     mBrush.masked ? mask : null,
        };
    }

    function runWholeFieldCommand(fn) {
        const id = activeId();
        if (!id) return;
        const ctx = adapter.getFieldContext(id);
        if (!ctx || !ctx.field) return;
        const box = fn(ctx.field, mBrush.masked ? ctx.mask : null);
        adapter.updateLive(ctx.id, ctx.field, box, { autoScale: true });
        adapter.commitLive(ctx.id, { recordUndo: true });
        mPropertiesChanged();
        mRepaint();
    }

    function beginStrokeOnSelected(startWpnt, currentWpnt, pressure = 1) {
        const copy = resolveSelected();
        if (!copy) return false;
        const ctx = adapter.getFieldContext(copy);
        if (!ctx || !ctx.field) return false;
        const fromPt = ctx.toField(startWpnt);
        const curPt = ctx.toField(currentWpnt);
        if (!fromPt || !curPt) return false;

        mStroke = {
            id:        ctx.id,
            copy,
            field:     ctx.field,
            mask:      ctx.mask || null,
            toField:   ctx.toField,
            fromField: ctx.fromField,
            preData:   ctx.field.data.slice(),
            lastPt:    fromPt,
            fromPt,
            toPt:      curPt,
            painted:   false,
        };

        if (mBrush.tool === 'gradient') {
            if (Math.hypot(curPt[0] - fromPt[0], curPt[1] - fromPt[1]) > 1) {
                const box = gradientFill(ctx.field, fromPt, curPt, 0, mBrush.level, mBrush.masked ? ctx.mask : null);
                mStroke.painted = true;
                adapter.updateLive(ctx.id, ctx.field, box, { autoScale: true });
            }
        } else {
            const opt = brushOptions(ctx.mask, pressure);
            const b0 = brushDab(ctx.field, fromPt[0], fromPt[1], opt);
            const b1 = brushStroke(ctx.field, fromPt, curPt, opt);
            mStroke.lastPt = curPt;
            const box = (b0 && b1)
                ? [Math.min(b0[0], b1[0]), Math.min(b0[1], b1[1]), Math.max(b0[2], b1[2]), Math.max(b0[3], b1[3])]
                : (b0 || b1);
            if (box) {
                mStroke.painted = true;
                adapter.updateLive(ctx.id, ctx.field, box, { autoScale: true });
            }
        }
        mRepaint();
        return true;
    }

    function continueStroke(e) {
        if (!mStroke || !e.wpnt) return;
        if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
            endStroke(false);
            return;
        }
        const { id, field, mask, toField } = mStroke;
        const fPt = toField(e.wpnt);
        mHoverWpnt = e.wpnt;
        if (!fPt) {
            mRepaint();
            return;
        }

        if (mBrush.tool === 'gradient') {
            mStroke.toPt = fPt;
            if (Math.hypot(fPt[0] - mStroke.fromPt[0], fPt[1] - mStroke.fromPt[1]) > 1) {
                field.data.set(mStroke.preData);
                const box = gradientFill(field, mStroke.fromPt, fPt, 0, mBrush.level, mBrush.masked ? mask : null);
                mStroke.painted = true;
                adapter.updateLive(id, field, box, { autoScale: true });
            }
        } else {
            const pressure = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 1;
            const box = brushStroke(field, mStroke.lastPt, fPt, brushOptions(mask, pressure));
            mStroke.lastPt = fPt;
            if (box) {
                mStroke.painted = true;
                adapter.updateLive(id, field, box, { autoScale: true });
            }
        }

        mRepaint();
        if (e.preventDefault) e.preventDefault();
        e.isConsumed = true;
    }

    function endStroke(cancelled = false) {
        if (!mStroke) return false;
        const stroke = mStroke;
        mStroke = null;
        if (cancelled) {
            stroke.field.data.set(stroke.preData);
            adapter.cancelLive(stroke.id, stroke.field, stroke.preData);
        } else if (stroke.painted) {
            adapter.commitLive(stroke.id, { recordUndo: true });
            mPropertiesChanged();
        }
        mRepaint();
        return true;
    }

    function finishPendingAsClick() {
        const pending = mPending;
        mPending = null;
        if (!pending) return;
        const hit = adapter.pickTopmostAt(pending.downWpnt, pending.downCanvas, pending.event);
        selectCopy(hit);
        mPropertiesChanged();
        mRepaint();
    }

    // ── Event & key handlers ─────────────────────────────────────────────────

    function handleEvent(e) {
        if (!e || e.type === 'wheel') return;
        switch (e.type) {
            case 'pointerdown': {
                if (!(e.pointerType === 'touch' || e.pointerType === 'pen' || (e.buttons & 1) || e.button === 0)) break;
                if (mStroke || !e.wpnt || e.wpntExact === false) break;
                mHoverWpnt = e.wpnt;
                mEmptyPress = null;

                const selCopy = resolveSelected();
                const onSelCopy = selCopy ? !!adapter.isInsideCopy(e.wpnt, selCopy, mBrush) : false;
                const canvasPt = (e.canvasX !== undefined && e.canvasY !== undefined) ? [e.canvasX, e.canvasY] : null;
                const onAnyVisible = onSelCopy || !!adapter.pickTopmostAt(e.wpnt, canvasPt, e);

                if (onAnyVisible) {
                    mPending = {
                        downWpnt:    e.wpnt,
                        downCanvas:  canvasPt || [0, 0],
                        pointerType: e.pointerType,
                        pressure:    (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 1,
                        event:       e,
                    };
                    if (e.preventDefault) e.preventDefault();
                    e.isConsumed = true;
                } else {
                    // Empty background: leave unconsumed so dragging pans; plain click clears selection
                    mEmptyPress = { canvas: canvasPt || [0, 0] };
                }
                break;
            }
            case 'pointermove':
                if (e.wpnt) mHoverWpnt = e.wpnt;
                if (mStroke) {
                    continueStroke(e);
                } else if (mPending) {
                    if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
                        finishPendingAsClick();
                        break;
                    }
                    const cx = e.canvasX ?? 0, cy = e.canvasY ?? 0;
                    const movedPx = Math.hypot(cx - mPending.downCanvas[0], cy - mPending.downCanvas[1]);
                    if (movedPx >= CLICK_PX && e.wpnt) {
                        const p = mPending;
                        mPending = null;
                        const pressure = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : p.pressure;
                        beginStrokeOnSelected(p.downWpnt, e.wpnt, pressure);
                    }
                    if (e.preventDefault) e.preventDefault();
                    e.isConsumed = true;
                } else if (e.wpnt) {
                    // Pure hover: move brush ring only, NEVER change mSelectedCopy!
                    mRepaint();
                }
                break;
            case 'pointerup':
                if (mStroke) {
                    endStroke(false);
                    if (e.preventDefault) e.preventDefault();
                    e.isConsumed = true;
                } else if (mPending) {
                    finishPendingAsClick();
                    if (e.preventDefault) e.preventDefault();
                    e.isConsumed = true;
                } else if (mEmptyPress) {
                    const cx = e.canvasX ?? 0, cy = e.canvasY ?? 0;
                    const movedPx = Math.hypot(cx - mEmptyPress.canvas[0], cy - mEmptyPress.canvas[1]);
                    mEmptyPress = null;
                    if (movedPx < CLICK_PX && resolveSelected()) {
                        selectCopy(null);
                        mPropertiesChanged();
                        mRepaint();
                    }
                }
                break;
            case 'pointercancel':
                mPending = null;
                mEmptyPress = null;
                if (mStroke) {
                    endStroke(true);
                    e.isConsumed = true;
                }
                break;
            case 'pointerleave':
            case 'pointerout':
                if (!mStroke && !mPending && mHoverWpnt) {
                    mHoverWpnt = null;
                    mRepaint();
                }
                break;
            default:
                break;
        }
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown') return;
        if (adapter.onKeyDown) {
            const handled = adapter.onKeyDown(e, {
                endStroke,
                resolveSelected,
                selectCopy,
                isStroking: () => !!mStroke,
            });
            if (handled) {
                e.isConsumed = true;
                return;
            }
        }
        if (e.key === 'Escape') {
            if (mStroke) {
                endStroke(true);
                e.isConsumed = true;
                return;
            }
            if (mPending) {
                mPending = null;
                e.isConsumed = true;
                return;
            }
            if (resolveSelected()) {
                selectCopy(null);
                mPropertiesChanged();
                mRepaint();
                e.isConsumed = true;
                return;
            }
        }
        if (e.key === '[') {
            mBrush.radius = Math.max(1, Math.round(mBrush.radius/1.25));
            saveBrush();
            mPropertiesChanged();
            mRepaint();
            e.isConsumed = true;
        } else if (e.key === ']') {
            mBrush.radius = Math.min(256, Math.round(mBrush.radius*1.25));
            saveBrush();
            mPropertiesChanged();
            mRepaint();
            e.isConsumed = true;
        }
    }

    // ── Overlay geometry (GPU EditingOverlay + 2D fallback) ──────────────────

    function buildBrushCircle(wpnt, ctx, radiusFieldPx) {
        const f0 = ctx.toField(wpnt);
        if (!f0) return null;
        const pts = [];
        for (let i = 0; i < CIRCLE_SEGS; i++) {
            const th = (2*Math.PI*i)/CIRCLE_SEGS;
            const w = ctx.fromField(f0[0] + radiusFieldPx*Math.cos(th), f0[1] + radiusFieldPx*Math.sin(th));
            if (!w || !Number.isFinite(w[0]) || !Number.isFinite(w[1])) return null;
            pts.push(w);
        }
        return pts;
    }

    function getOverlayGeometry() {
        const geo = newGeometry();
        if (!mActive) return geo;

        const selCopy = mStroke ? mStroke.copy : resolveSelected();

        // Dashed outline locked strictly on the selected copy (NEVER follows hover)
        if (selCopy && adapter.buildCopyOutline) {
            adapter.buildCopyOutline(geo, selCopy);
        }

        // Gradient live drag line (subdivided for curved/hyperbolic projections)
        if (mStroke && mBrush.tool === 'gradient' && mStroke.fromPt && mStroke.toPt) {
            const pts = [];
            for (let i = 0; i <= GRAD_LINE_SEGS; i++) {
                const t = i/GRAD_LINE_SEGS;
                const fx = mStroke.fromPt[0] + t*(mStroke.toPt[0] - mStroke.fromPt[0]);
                const fy = mStroke.fromPt[1] + t*(mStroke.toPt[1] - mStroke.fromPt[1]);
                const w = mStroke.fromField(fx, fy);
                if (w && Number.isFinite(w[0]) && Number.isFinite(w[1])) pts.push(w);
            }
            if (pts.length >= 2) {
                geo.polylines.push({
                    points: pts, closed: false,
                    width: 1.5, color: [0, 0, 0, 0.9],
                    halo: [1, 1, 1, 0.9], haloWidth: 3.5,
                });
            }
            return geo;
        }

        // Live conformal brush ring around cursor in the selected copy's coordinates
        if (mHoverWpnt && selCopy && mBrush.tool !== 'gradient') {
            const ctx = mStroke || adapter.getFieldContext(selCopy);
            if (ctx) {
                const outer = buildBrushCircle(mHoverWpnt, ctx, mBrush.radius);
                if (outer) {
                    geo.polylines.push({
                        points: outer, closed: true,
                        width: 1.3, color: [0, 0, 0, 0.9],
                        halo: [1, 1, 1, 0.85], haloWidth: 3,
                    });
                }
                const coreR = mBrush.radius*(1 - mBrush.softness);
                if (coreR > 1.5 && coreR < mBrush.radius - 1.5) {
                    const inner = buildBrushCircle(mHoverWpnt, ctx, coreR);
                    if (inner) {
                        geo.polylines.push({
                            points: inner, closed: true,
                            width: 1.0, color: [0, 0, 0, 0.7], dash: 4, gap: 4,
                            halo: [1, 1, 1, 0.6], haloWidth: 2,
                        });
                    }
                }
            }
        }
        return geo;
    }

    function renderUI(ctx, canvasTransform) {
        if (!ctx || !mActive) return;
        const geo = getOverlayGeometry();
        for (const pl of geo.polylines) {
            if (!pl.points || pl.points.length < 2) continue;
            const scr = pl.points.map(w => adapter.toCanvas(w, canvasTransform));
            const trace = () => {
                ctx.beginPath();
                ctx.moveTo(scr[0][0], scr[0][1]);
                for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i][0], scr[i][1]);
                if (pl.closed) ctx.closePath();
            };
            ctx.save();
            ctx.setLineDash(pl.dash ? [pl.dash, pl.gap || pl.dash] : []);
            if (pl.halo) {
                trace();
                ctx.lineWidth = pl.haloWidth || 3;
                ctx.strokeStyle = 'rgba(255,255,255,0.85)';
                ctx.stroke();
            }
            trace();
            ctx.lineWidth = pl.width || 1.2;
            ctx.strokeStyle = 'rgba(0,0,0,0.85)';
            ctx.stroke();
            ctx.restore();
        }
    }

    // ── PropertyBar toolbar controls ─────────────────────────────────────────

    const setBrushVal = (key) => (v) => {
        mBrush[key] = v;
        saveBrush();
        mPropertiesChanged();
        mRepaint();
    };

    const canOpenWindow = () => {
        const id = activeId();
        return !!id && !!adapter.canOpenDepthWindow && !!adapter.canOpenDepthWindow(id);
    };

    function getProperties() {
        const targetLabel = adapter.targetLabel || 'shape';
        const controls = [
            {
                kind:    'choice',
                label:   targetLabel,
                title:   adapter.targetTitle || `Selected ${targetLabel} whose Z-height map is painted`,
                visible: () => adapter.listTargets().length > 1,
                options: () => adapter.listTargets().map(t => ({ value: t.id, label: t.label ?? t.id })),
                get: () => activeId() || '',
                set: (v) => {
                    if (v) {
                        const copy = adapter.selectTargetById(v);
                        if (copy) selectCopy(copy);
                        mPropertiesChanged();
                        mRepaint();
                    }
                },
            },
            {
                kind: 'group',
                title: 'depth brush mode',
                controls: [
                    { kind: 'iconChoice', title: 'Z-height brush mode', options: BRUSH_MODES, get: () => mBrush.tool, set: setBrushVal('tool') },
                ],
            },
            {
                kind: 'group',
                title: 'brush settings',
                controls: [
                    {
                        kind: 'number', label: 'size',
                        title: 'Brush radius in height-map pixels ([ and ] adjust)',
                        min: 1, max: 256, step: 1, digits: 0, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.radius,
                        set: setBrushVal('radius'),
                    },
                    {
                        kind: 'number', label: 'strength',
                        title: 'Brush strength per dab (0 to 1)',
                        min: 0.01, max: 1, step: 0.01, digits: 2, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.strength,
                        set: setBrushVal('strength'),
                    },
                    {
                        kind: 'number', label: 'soft',
                        title: 'Brush softness (0 hard, 1 soft from center)',
                        min: 0, max: 1, step: 0.05, digits: 2, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.softness,
                        set: setBrushVal('softness'),
                    },
                    {
                        kind: 'number', label: 'level',
                        title: 'Target height for Level brush or Gradient end (0 to 1)',
                        min: 0, max: 1, step: 0.05, digits: 2, width: 4,
                        visible: () => mBrush.tool === 'level' || mBrush.tool === 'gradient',
                        get: () => mBrush.level,
                        set: setBrushVal('level'),
                    },
                    {
                        kind: 'toggle', icon: ICONS.masked,
                        title: adapter.maskedTitle || `Only on ${targetLabel}: scale paint by opacity (skip transparent background)`,
                        get: () => mBrush.masked,
                        set: setBrushVal('masked'),
                    },
                ],
            },
            {
                kind: 'group',
                title: 'Z range and offset',
                controls: [
                    {
                        kind: 'number', label: 'range',
                        title: 'Height range in world units (how far painted white lifts pixels in depth sort)',
                        min: rangeCfg.min, max: rangeCfg.max, step: rangeCfg.step, digits: rangeCfg.digits, width: 5,
                        get: () => { const id = activeId(); return id ? (adapter.getHeightScale(id) || 0) : 0; },
                        set: (v) => { const id = activeId(); if (id) { adapter.setHeightScale(id, v); mRepaint(); } },
                    },
                    {
                        kind: 'number', label: 'Z',
                        title: `Base Z depth offset of the active ${targetLabel} in world units`,
                        min: depthCfg.min, max: depthCfg.max, step: depthCfg.step, digits: depthCfg.digits, width: 5,
                        get: () => { const id = activeId(); return id ? (adapter.getDepth(id) || 0) : 0; },
                        set: (v) => { const id = activeId(); if (id) { adapter.setDepth(id, v); mRepaint(); } },
                    },
                ],
            },
            {
                kind: 'group',
                title: 'height map actions',
                controls: [
                    {
                        kind: 'button', icon: ICONS.invert,
                        title: 'Invert Z-height map (high becomes low)',
                        action: () => runWholeFieldCommand((f, mask) => invertField(f, mask)),
                    },
                    {
                        kind: 'button', icon: ICONS.clear,
                        title: 'Clear Z-height map to 0',
                        action: () => runWholeFieldCommand((f) => fillField(f, 0)),
                    },
                    {
                        kind: 'button', icon: ICONS.window,
                        title: 'Open floating Depth Map editor window (syncs live with canvas painting)',
                        visible: canOpenWindow,
                        action: () => { const id = activeId(); if (id && adapter.openDepthWindow) adapter.openDepthWindow(id); },
                    },
                ],
            },
        ];
        if (adapter.extraProperties) controls.push(...adapter.extraProperties);
        if (adapter.includeHint) controls.push({ kind: 'hint' });
        return controls;
    }

    function getContextMenu() {
        const items = BRUSH_MODES.map(m => ({
            label:  (mBrush.tool === m.value ? '\u2713 ' : '') + m.value[0].toUpperCase() + m.value.slice(1),
            action: () => setBrushVal('tool')(m.value),
        }));
        items.push(
            { separator: true },
            { label: 'Invert Z-height', action: () => runWholeFieldCommand((f, mask) => invertField(f, mask)) },
            { label: 'Clear Z-height',  action: () => runWholeFieldCommand((f) => fillField(f, 0)) },
        );
        if (canOpenWindow()) {
            items.push(
                { separator: true },
                {
                    label: 'Open Depth Window\u2026',
                    action: () => { const id = activeId(); if (id && adapter.openDepthWindow) adapter.openDepthWindow(id); },
                },
            );
        }
        return items;
    }

    const fmtCopy = (c) => {
        if (!c) return null;
        return adapter.describeCopy ? adapter.describeCopy(c) : { id: c.id, isCopy: !!c.frame };
    };

    return {
        name:       'depthPaint',
        label:      'Depth Paint',
        key:        'Z',
        group:      'edit',
        title:      adapter.title ?? ('depth paint: ' + HELP),
        help:       HELP,
        icon:       adapter.icon || DEPTH_TOOL_ICON_DATA_URI,
        cursor:     'crosshair',
        handleEvent,
        handleKey,
        renderUI,
        getOverlayGeometry,
        getProperties,
        getContextMenu,
        setActive:  (on) => {
            mActive = !!on;
            if (adapter.onActivate) adapter.onActivate(mActive);
            if (on) {
                if (!resolveSelected() && adapter.getDefaultCopy) {
                    const def = adapter.getDefaultCopy();
                    if (def) selectCopy(def);
                }
            } else {
                if (mStroke) endStroke(false);
                mPending = null;
                mEmptyPress = null;
                mHoverWpnt = null;
            }
            mRepaint();
        },
        // Helpers for tests
        getBrush:        () => ({ ...mBrush }),
        setBrush:        (vals) => { Object.assign(mBrush, vals); saveBrush(); mPropertiesChanged(); mRepaint(); },
        isStroking:      () => !!mStroke,
        getSelectedCopy: () => {
            const s = resolveSelected();
            return s ? { id: s.id, isCopy: !!s.frame } : null;
        },
        pickTopmostAt:   (wpnt, canvasPt = null) => fmtCopy(adapter.pickTopmostAt(wpnt, canvasPt, null)),
    };
}

export {
    createDepthPaintTool,
    DEPTH_TOOL_ICON_DATA_URI,
};
