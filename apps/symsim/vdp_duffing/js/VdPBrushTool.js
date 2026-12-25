/**
 * VdPBrushTool.js
 *
 * Interactive displacement (u) and/or velocity (v) perturbation brush for
 * diffusively coupled Van der Pol & Duffing oscillators
 * (registered as 'pattern.vdpBrush', shortcut 'D').
 *
 * Features:
 *   - Modes: 'both' (u + v kick), 'displacement' (u only), 'velocity' (v only)
 *   - Color-class swatches (keys 1..9) in 'subgroup', polarity (+1 / -1) in 'signed-z2'
 *   - Exclusive (attenuate competing layers), Erase (E), Auto-cycle, Random Kicks (B), Clear
 *   - Full Undo/Redo (including deterministic simulation clock t)
 *   - Explicit wheel / Ctrl+scroll passthrough to InversiveNavigator
 */

import { hexToColor } from './modules.js';

const RADIUS_MIN   = 0.015;
const RADIUS_MAX   = 0.35;
const RADIUS_STEP  = 1.25;
const MAX_SWATCHES = 8;

const ICON_VDP_BRUSH = new URL('../css/icon_vdp_brush.svg', import.meta.url).pathname;

function clampRadius(r) {
    return Number(Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, r)).toFixed(4));
}

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function contrastingTextColor(hex) {
    const c = hexToColor(hex || '#888888');
    const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    return lum > 0.56 ? '#111827' : '#ffffff';
}

function buildSwatchDataUri(hex, label, selected) {
    const bg = (hex && /^#[0-9a-fA-F]{6}/.test(hex)) ? hex.slice(0, 7) : '#38bdf8';
    const fg = contrastingTextColor(bg);
    const stroke = selected ? '#ffffff' : 'rgba(0,0,0,0.42)';
    const sw = selected ? 2.4 : 1.1;
    const outer = selected
        ? '<rect x="0.8" y="0.8" width="20.4" height="20.4" rx="4.2" fill="none" stroke="#0284c7" stroke-width="1.6"/>'
        : '';
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22">` +
        `<rect x="1.5" y="1.5" width="19" height="19" rx="3.5" fill="${bg}" stroke="${stroke}" stroke-width="${sw}"/>` +
        outer +
        `<text x="11" y="15" text-anchor="middle" font-family="system-ui,sans-serif" font-size="11.5" font-weight="700" fill="${fg}">${label}</text>` +
        `</svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function createVdPBrushTool(host = {}) {
    const simCtx = host.simContext || null;

    const mConfig = {
        symmetry:       true,
        paintMode:      'both', // 'both' | 'displacement' | 'velocity'
        radius:         0.08,
        strength:       0.90,
        targetU:        1.5,
        targetV:        0.9,
        layerIndex:     0,
        autoCycleClass: false,
        exclusive:      true,
        eraseMode:      false,
    };

    let mDown        = false;
    let mHoverCanvas = null;
    let mHoverSim    = null;
    let mStrokeCount = 0;

    function getColorSym() {
        return simCtx?.isAnyColorSymActive?.() ? simCtx.getColorSymState() : null;
    }

    function isSubgroup() {
        const cs = getColorSym();
        return !!(cs && cs.mode === 'subgroup');
    }

    function isSignedZ2() {
        const cs = getColorSym();
        return !!(cs && cs.mode === 'signed-z2');
    }

    function activeLayerIndex() {
        const cs = getColorSym();
        if (!cs) return 0;
        const n = cs.n;
        return ((mConfig.layerIndex | 0) % n + n) % n;
    }

    function classHex(idx) {
        const st = simCtx?.getColorStyle?.();
        const hex = st?.paletteHex?.[idx];
        return (typeof hex === 'string' && /^#[0-9a-fA-F]{6}/.test(hex)) ? hex.slice(0, 7) : '#38bdf8';
    }

    function selectClass(idx, disableAuto = true) {
        const cs = getColorSym();
        if (!cs) return;
        mConfig.layerIndex = ((idx | 0) % cs.n + cs.n) % cs.n;
        if (disableAuto) mConfig.autoCycleClass = false;
        mConfig.eraseMode = false;
        simCtx?.setActiveClass?.(mConfig.layerIndex);
        host.propertiesChanged?.();
        host.repaint?.();
    }

    if (simCtx?.setOnClassChange) {
        simCtx.setOnClassChange((k) => {
            mConfig.layerIndex = k | 0;
            mConfig.autoCycleClass = false;
            mConfig.eraseMode = false;
            host.propertiesChanged?.();
            host.repaint?.();
        });
    }

    function stampAt(pt) {
        if (!simCtx?.splatColorLayer) return;
        const paintU = mConfig.paintMode === 'both' || mConfig.paintMode === 'displacement';
        const paintV = mConfig.paintMode === 'both' || mConfig.paintMode === 'velocity';
        simCtx.splatColorLayer({
            point:      pt,
            radius:     mConfig.radius,
            strength:   mConfig.strength,
            targetU:    mConfig.targetU,
            targetV:    mConfig.targetV,
            paintU,
            paintV,
            layerIndex: activeLayerIndex(),
            exclusive:  mConfig.exclusive,
            eraseMode:  mConfig.eraseMode,
            symmetry:   mConfig.symmetry,
        });
        host.notifyChanged?.();
        host.repaint?.();
    }

    function runUndoable(label, fn) {
        if (!simCtx) return;
        simCtx.beginBufferEdit?.(label);
        fn();
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        host.notifyChanged?.();
        host.repaint?.();
    }

    function runRandomKicks() {
        const cs = getColorSym();
        const b = simCtx?.getDomainBounds ? simCtx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        runUndoable('random oscillator kicks', () => {
            const n = cs ? cs.n : 1;
            const rSeed = Math.max(0.04, Math.min(0.13, b.radius * 0.28));
            const count = Math.max(3, n);
            for (let k = 0; k < count; k++) {
                const ang = (2 * Math.PI * k) / count + Math.random() * 0.6;
                const dist = b.radius * (0.20 + 0.42 * Math.random());
                const pt = [b.center[0] + dist * Math.cos(ang), b.center[1] + dist * Math.sin(ang)];
                simCtx.splatColorLayer?.({
                    point:      pt,
                    radius:     rSeed,
                    strength:   0.95,
                    targetU:    (Math.random() > 0.5 ? 1 : -1) * (1.1 + 0.8 * Math.random()),
                    targetV:    (Math.random() * 2 - 1) * 1.6,
                    paintU:     true,
                    paintV:     true,
                    layerIndex: k % n,
                    exclusive:  isSubgroup(),
                    eraseMode:  false,
                    symmetry:   true,
                });
            }
        });
    }

    function clearAction() {
        runUndoable('clear oscillators', () => {
            simCtx?.clearColorLayers?.();
        });
    }

    function endStroke() {
        if (!mDown) return;
        mDown = false;
        simCtx?.markBufferDirty?.();
        simCtx?.endBufferEdit?.();
    }

    function buildColorClassSwatchControls() {
        const controls = [];
        for (let i = 0; i < MAX_SWATCHES; i++) {
            const idx = i;
            controls.push({
                kind:      'button',
                text:      '',
                title:     `Kick layer ${idx + 1} / sign (key ${idx + 1})`,
                visible:   () => {
                    const cs = getColorSym();
                    return !!(cs && idx < cs.n && cs.n <= MAX_SWATCHES);
                },
                active:    () => {
                    const cs = getColorSym();
                    return !!(cs && !mConfig.eraseMode && !mConfig.autoCycleClass && activeLayerIndex() === idx);
                },
                image:     () => {
                    const cs = getColorSym();
                    if (!cs || idx >= cs.n) return null;
                    const label = isSignedZ2() ? (idx === 0 ? '+' : '-') : String(idx + 1);
                    const sel = !mConfig.eraseMode && !mConfig.autoCycleClass && activeLayerIndex() === idx;
                    return buildSwatchDataUri(classHex(idx), label, sel);
                },
                imageSize: [22, 22],
                action:    () => selectClass(idx, true),
            });
        }
        return controls;
    }

    function getProperties() {
        return [
            {
                kind:    'choice',
                label:   'mode',
                title:   'Kick both displacement (u) and velocity (v), u only, or v only',
                options: [
                    { value: 'both',         label: 'u + v' },
                    { value: 'displacement', label: 'u only' },
                    { value: 'velocity',     label: 'v only' },
                ],
                get: () => mConfig.paintMode,
                set: (v) => { mConfig.paintMode = v; host.propertiesChanged?.(); },
            },
            {
                kind:    'number',
                label:   'radius',
                title:   'Brush world radius ([ / ] to resize)',
                min:     RADIUS_MIN,
                max:     RADIUS_MAX,
                step:    0.005,
                width:   5,
                get:     () => mConfig.radius,
                set:     (v) => { mConfig.radius = clampRadius(v); host.repaint?.(); },
            },
            {
                kind:    'number',
                label:   'strength',
                title:   'Brush blend strength (0..1)',
                min:     0.05,
                max:     1.0,
                step:    0.05,
                width:   4,
                get:     () => mConfig.strength,
                set:     (v) => { mConfig.strength = clamp(Number(v) || 0.9, 0.05, 1.0); },
            },
            {
                kind:    'number',
                label:   'u',
                title:   'Target displacement kick u',
                visible: () => !mConfig.eraseMode && mConfig.paintMode !== 'velocity',
                min:     -2.5,
                max:     2.5,
                step:    0.1,
                width:   4,
                get:     () => mConfig.targetU,
                set:     (v) => { mConfig.targetU = clamp(Number(v) || 0, -2.5, 2.5); },
            },
            {
                kind:    'number',
                label:   'v',
                title:   'Target velocity kick v = du/dt',
                visible: () => !mConfig.eraseMode && mConfig.paintMode !== 'displacement',
                min:     -4.0,
                max:     4.0,
                step:    0.1,
                width:   4,
                get:     () => mConfig.targetV,
                set:     (v) => { mConfig.targetV = clamp(Number(v) || 0, -4.0, 4.0); },
            },
            { kind: 'separator' },
            {
                kind:    'toggle',
                text:    'Auto',
                title:   'Cycle active oscillator color class on each stroke',
                visible: () => isSubgroup(),
                get:     () => !!mConfig.autoCycleClass,
                set:     (v) => { mConfig.autoCycleClass = !!v; mConfig.eraseMode = false; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:     'group',
                title:    'Oscillator class swatches (keys 1-8)',
                controls: buildColorClassSwatchControls(),
            },
            {
                kind:    'choice',
                label:   'layer',
                title:   'Active oscillator layer (keys 1-9)',
                visible: () => {
                    const cs = getColorSym();
                    return !!(cs && cs.mode === 'subgroup' && cs.n > MAX_SWATCHES);
                },
                options: () => {
                    const cs = getColorSym();
                    return Array.from({ length: cs ? cs.n : 0 }, (_, i) => ({ value: i, label: `Layer ${i + 1}` }));
                },
                get: () => activeLayerIndex(),
                set: (v) => selectClass(Number(v) || 0, true),
            },
            {
                kind:    'toggle',
                text:    'Excl',
                title:   'Damp competing color layers while kicking the active layer',
                visible: () => isSubgroup() && !mConfig.eraseMode,
                get:     () => !!mConfig.exclusive,
                set:     (v) => { mConfig.exclusive = !!v; host.propertiesChanged?.(); },
            },
            {
                kind:    'toggle',
                text:    'Erase',
                title:   'Damp (u, v) toward 0 (key E)',
                get:     () => !!mConfig.eraseMode,
                set:     (v) => { mConfig.eraseMode = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            { kind: 'separator' },
            {
                kind:   'button',
                text:   'Random Kicks',
                title:  'Apply random oscillator kicks inside F (key B)',
                action: runRandomKicks,
            },
            {
                kind:   'button',
                text:   'Clear',
                title:  'Reset (u, v) to 0',
                action: clearAction,
            },
            { kind: 'hint' },
        ];
    }

    function getContextMenu() {
        return [
            { label: 'Kick u + v', checked: mConfig.paintMode === 'both',         action: () => { mConfig.paintMode = 'both'; host.propertiesChanged?.(); } },
            { label: 'Kick u only', checked: mConfig.paintMode === 'displacement', action: () => { mConfig.paintMode = 'displacement'; host.propertiesChanged?.(); } },
            { label: 'Kick v only', checked: mConfig.paintMode === 'velocity',     action: () => { mConfig.paintMode = 'velocity'; host.propertiesChanged?.(); } },
            { separator: true },
            { label: 'Random Kicks (B)', action: runRandomKicks },
            { label: 'Clear Oscillators', action: clearAction },
        ];
    }

    function computeScreenRadius(simPnt, radius, canvasTransform) {
        if (!simPnt || !(radius > 0)) return 0;
        const pt = host.patternTransform;
        if (pt?.transform && canvasTransform?.transform) {
            const w0 = [0, 0], wx = [0, 0], wy = [0, 0];
            const c0 = [0, 0], cx = [0, 0], cy = [0, 0];
            pt.transform(simPnt, w0);
            pt.transform([simPnt[0] + radius, simPnt[1]], wx);
            pt.transform([simPnt[0], simPnt[1] + radius], wy);
            canvasTransform.transform(w0, c0);
            canvasTransform.transform(wx, cx);
            canvasTransform.transform(wy, cy);
            const avg = 0.5 * (Math.hypot(cx[0] - c0[0], cx[1] - c0[1]) + Math.hypot(cy[0] - c0[0], cy[1] - c0[1]));
            if (Number.isFinite(avg) && avg > 0) return avg;
        }
        return 0;
    }

    function renderUI(ctx, canvasTransform) {
        if (!ctx || !mHoverCanvas || !mHoverSim) return;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const pxRadius = computeScreenRadius(mHoverSim, mConfig.radius, canvasTransform);
        if (!Number.isFinite(pxRadius) || pxRadius < 1) return;
        const [cx, cy] = mHoverCanvas;
        const color = mConfig.eraseMode
            ? '#ef4444'
            : (getColorSym() ? classHex(activeLayerIndex()) : '#38bdf8');
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, pxRadius, 0, Math.PI * 2);
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, pxRadius, 0, Math.PI * 2);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.3 * dpr;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(cx, cy, 3.6 * dpr, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.lineWidth = 1.1 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.78)';
        ctx.stroke();
        ctx.restore();
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown' || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === '[') {
            mConfig.radius = clampRadius(mConfig.radius / RADIUS_STEP);
            host.propertiesChanged?.();
            host.repaint?.();
            e.isConsumed = true;
            return;
        }
        if (e.key === ']') {
            mConfig.radius = clampRadius(mConfig.radius * RADIUS_STEP);
            host.propertiesChanged?.();
            host.repaint?.();
            e.isConsumed = true;
            return;
        }
        if (e.code === 'KeyE' || e.key === 'e' || e.key === 'E') {
            mConfig.eraseMode = !mConfig.eraseMode;
            host.propertiesChanged?.();
            host.repaint?.();
            e.isConsumed = true;
            return;
        }
        if (e.code === 'KeyB' || e.key === 'b' || e.key === 'B') {
            runRandomKicks();
            e.isConsumed = true;
            return;
        }
        const cs = getColorSym();
        if (cs && cs.n >= 2) {
            const m = /^Digit([1-9])$/.exec(e.code || '') || /^([1-9])$/.exec(e.key || '');
            if (m) {
                const idx = parseInt(m[1], 10) - 1;
                if (idx >= 0 && idx < cs.n) {
                    selectClass(idx, true);
                    e.isConsumed = true;
                }
            }
        }
    }

    function handleEvent(e) {
        if (!e) return;
        // Explicit passthrough: never consume wheel / Ctrl+scroll so InversiveNavigator zooms smoothly.
        if (e.type === 'wheel') return;
        if (e.type === 'keydown') { handleKey(e); return; }

        if (e.type === 'pointerout' || e.type === 'pointerleave' || e.type === 'mouseleave') {
            endStroke();
            if (mHoverCanvas) {
                mHoverCanvas = null;
                mHoverSim = null;
                host.repaint?.();
            }
            return;
        }

        const simPnt = e.simPnt || e.wpnt || e.patternPnt || null;
        if (Number.isFinite(e.canvasX) && Number.isFinite(e.canvasY) && simPnt) {
            mHoverCanvas = [e.canvasX, e.canvasY];
            mHoverSim = [simPnt[0], simPnt[1]];
        }

        switch (e.type) {
        case 'pointerdown':
        case 'mousedown': {
            if (e.pointerType !== 'touch' && e.type === 'pointerdown' && !(e.buttons & 1)) return;
            if (e.type === 'mousedown' && e.button !== 0) return;
            if (!simPnt || !simCtx) return;
            e.preventDefault?.();
            e.isConsumed = true;

            const cs = getColorSym();
            if (cs && isSubgroup() && mConfig.autoCycleClass && !mConfig.eraseMode) {
                mConfig.layerIndex = mStrokeCount % cs.n;
                mStrokeCount++;
                simCtx.setActiveClass?.(mConfig.layerIndex);
                host.propertiesChanged?.();
            }
            simCtx.beginBufferEdit?.('oscillator kick');
            mDown = true;
            stampAt([simPnt[0], simPnt[1]]);
            break;
        }
        case 'pointermove':
        case 'mousemove': {
            const dragging = mDown && (e.pointerType === 'touch' || e.type === 'mousemove' || (e.buttons & 1));
            if (!dragging) {
                if (mDown) endStroke();
                else host.repaint?.();
                return;
            }
            if (!simPnt || !simCtx) return;
            e.preventDefault?.();
            e.isConsumed = true;
            stampAt([simPnt[0], simPnt[1]]);
            break;
        }
        case 'pointerup':
        case 'pointercancel':
        case 'mouseup': {
            if (mDown) {
                e.isConsumed = true;
                endStroke();
            }
            break;
        }
        default:
            break;
        }
    }

    return {
        name:   'vdpBrush',
        label:  'Oscillator Brush',
        key:    'D',
        icon:   ICON_VDP_BRUSH,
        group:  'pattern',
        help:   'drag kicks displacement (u) and/or velocity (v); [ / ] resizes; 1-9 picks class; E erases; B kicks; wheel/Ctrl+scroll zooms',
        cursor: 'crosshair',
        getProperties,
        getContextMenu,
        renderUI,
        handleEvent,
        handleKey,
        setActive: (on) => {
            if (!on) {
                endStroke();
                mHoverCanvas = null;
                mHoverSim = null;
            }
        },
        getConfig:     () => ({ ...mConfig }),
        setConfig:     (patch) => { Object.assign(mConfig, patch || {}); },
        setLayerIndex: (idx) => selectClass(idx, false),
        setExclusive:  (on) => { mConfig.exclusive = !!on; },
        setEraseMode:  (on) => { mConfig.eraseMode = !!on; },
        setAutoCycle:  (on) => { mConfig.autoCycleClass = !!on; },
        refreshProperties: () => { host.propertiesChanged?.(); },
        runRandomKicks,
        clear:         clearAction,
        _actions:      { runRandomKicks, clearAction, selectClass },
    };
}
