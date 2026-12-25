/**
 * CHNSSplatTool.js
 *
 * Combined interactive fluid stirring + multi-phase droplet painting tool for
 * Cahn-Hilliard–Navier-Stokes (registered as 'pattern.chnsSplat', shortcut 'D').
 *
 * Features:
 *   - Modes: 'both' (stir + drop phase), 'velocity' (stir only), 'phase' (paint only)
 *   - Color-class swatches (keys 1..9), Auto-cycle, Carve (exclusive), Erase (E)
 *   - Radius [ / ], Random Seeds (B), Clear Vel, Clear
 *   - Exact orbifold tangent-frame pullback for velocity & subgroup-inverse
 *     layer selection for phase painting in any non-home tile
 */

import { hexToColor } from './modules.js';

const RADIUS_MIN   = 0.008;
const RADIUS_MAX   = 0.35;
const RADIUS_STEP  = 1.25;
const MAX_SPEED    = 14.0;
const MAX_SWATCHES = 8;

const ICON_CHNS_SPLAT = new URL('../css/icon_chns_splat.svg', import.meta.url).pathname;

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

export function createCHNSSplatTool(host = {}) {
    const simCtx = host.simContext || null;

    const mConfig = {
        symmetry:       true,
        mode:           'both',   // 'both' | 'velocity' | 'phase'
        radius:         0.065,
        force:          14.0,
        strength:       0.92,
        brushVal:       1.0,
        layerIndex:     0,
        autoCycleClass: false,
        exclusive:      true,
        eraseMode:      false,
    };

    let mDown        = false;
    let mLastSim     = null;
    let mHoverCanvas = null;
    let mHoverSim    = null;
    let mStrokeCount = 0;

    function getColorSym() {
        return (simCtx?.isColorSymActive?.()) ? simCtx.getColorSymState() : null;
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

    function stampAt(pA, pB, vx, vy) {
        if (!simCtx?.splat) return;
        simCtx.splat({
            pointA:     pA,
            pointB:     pB,
            vx,
            vy,
            mode:       mConfig.mode,
            radius:     mConfig.radius,
            strength:   mConfig.strength,
            brushVal:   mConfig.brushVal,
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

    function runRandomSeeds() {
        const cs = getColorSym();
        if (!cs) return;
        const b = simCtx.getDomainBounds ? simCtx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        runUndoable('random phase droplets', () => {
            const n = cs.n;
            const rSeed = Math.max(0.035, Math.min(0.11, b.radius * 0.24));
            for (let k = 0; k < n; k++) {
                const ang = (2 * Math.PI * k) / n + Math.random() * 0.7;
                const dist = b.radius * (0.28 + 0.35 * Math.random());
                const pt = [b.center[0] + dist * Math.cos(ang), b.center[1] + dist * Math.sin(ang)];
                simCtx.splat({
                    pointA:     pt,
                    pointB:     pt,
                    mode:       'phase',
                    radius:     rSeed,
                    strength:   0.98,
                    brushVal:   1.0,
                    layerIndex: k,
                    exclusive:  true,
                    eraseMode:  false,
                    symmetry:   true,
                    applySym:   k === n - 1,
                });
            }
        });
    }

    function clearPhaseAction() {
        runUndoable('clear phase', () => {
            simCtx.clearPhase?.();
            simCtx.applySymmetry?.(getColorSym() ? 'layers' : 'scalar', { silent: true });
            simCtx.syncPreviewBuffer?.();
        });
    }

    function clearVelAction() {
        runUndoable('clear velocity', () => {
            simCtx.clearVelocity?.();
            simCtx.clearPressure?.();
        });
    }

    function buildColorClassSwatchControls() {
        const controls = [];
        for (let i = 0; i < MAX_SWATCHES; i++) {
            const idx = i;
            controls.push({
                kind:      'button',
                text:      String(idx + 1),
                title:     () => `Paint Phase ${idx + 1} (key ${idx + 1})`,
                visible:   () => {
                    const cs = getColorSym();
                    return !!(cs && idx < cs.n && cs.n <= MAX_SWATCHES);
                },
                active:    () => {
                    const cs = getColorSym();
                    return !!(cs && !mConfig.autoCycleClass && !mConfig.eraseMode && activeLayerIndex() === idx);
                },
                image:     () => {
                    const cs = getColorSym();
                    if (!cs || idx >= cs.n) return null;
                    const sel = !mConfig.autoCycleClass && !mConfig.eraseMode && activeLayerIndex() === idx;
                    return buildSwatchDataUri(classHex(idx), String(idx + 1), sel);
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
                title:   'Affect both fluid velocity & phase, velocity only, or phase only',
                options: [
                    { value: 'both',     label: 'Stir + Phase' },
                    { value: 'velocity', label: 'Stir Only' },
                    { value: 'phase',    label: 'Phase Only' },
                ],
                get: () => mConfig.mode,
                set: (v) => { mConfig.mode = v; host.propertiesChanged?.(); },
            },
            {
                kind:  'number',
                label: 'radius',
                title: 'Brush world radius ([ / ] to resize)',
                min:   RADIUS_MIN,
                max:   RADIUS_MAX,
                step:  0.005,
                width: 5,
                get:   () => mConfig.radius,
                set:   (v) => { mConfig.radius = clampRadius(v); host.repaint?.(); },
            },
            {
                kind:    'number',
                label:   'force',
                title:   'Velocity stir impulse strength',
                visible: () => mConfig.mode !== 'phase',
                min:     0.5,
                max:     40.0,
                step:    0.5,
                width:   4,
                get:     () => mConfig.force,
                set:     (v) => { mConfig.force = clamp(Number(v) || 14.0, 0.5, 40.0); },
            },
            {
                kind:    'number',
                label:   'strength',
                title:   'Phase stamp blend strength (0..1)',
                visible: () => mConfig.mode !== 'velocity',
                min:     0.05,
                max:     1.0,
                step:    0.05,
                width:   4,
                get:     () => mConfig.strength,
                set:     (v) => { mConfig.strength = clamp(Number(v) || 0.92, 0.05, 1.0); },
            },
            { kind: 'separator' },
            {
                kind:    'toggle',
                text:    'Auto',
                title:   'Auto-cycle phase class on each stroke',
                visible: () => !!(getColorSym() && mConfig.mode !== 'velocity'),
                get:     () => !!mConfig.autoCycleClass,
                set:     (v) => { mConfig.autoCycleClass = !!v; mConfig.eraseMode = false; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:     'group',
                title:    'Phase swatches (keys 1-8)',
                controls: buildColorClassSwatchControls(),
            },
            {
                kind:    'choice',
                label:   'phase',
                title:   'Active phase to paint (keys 1-9)',
                visible: () => {
                    const cs = getColorSym();
                    return !!(cs && cs.n > MAX_SWATCHES && mConfig.mode !== 'velocity');
                },
                options: () => {
                    const cs = getColorSym();
                    return Array.from({ length: cs ? cs.n : 0 }, (_, i) => ({ value: i, label: `Phase ${i + 1}` }));
                },
                get: () => activeLayerIndex(),
                set: (v) => selectClass(Number(v) || 0, true),
            },
            {
                kind:    'toggle',
                text:    'Carve',
                title:   'Suppress competing phases under brush',
                visible: () => !!(getColorSym() && mConfig.mode !== 'velocity' && !mConfig.eraseMode),
                get:     () => !!mConfig.exclusive,
                set:     (v) => { mConfig.exclusive = !!v; host.propertiesChanged?.(); },
            },
            {
                kind:    'toggle',
                text:    'Erase',
                title:   'Erase phase concentration to 0 (key E)',
                visible: () => mConfig.mode !== 'velocity',
                get:     () => !!mConfig.eraseMode,
                set:     (v) => { mConfig.eraseMode = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            { kind: 'separator' },
            {
                kind:    'button',
                text:    'Random Drops',
                title:   'Stamp random pure droplets inside F (B)',
                visible: () => !!getColorSym(),
                action:  runRandomSeeds,
            },
            {
                kind:   'button',
                text:   'Clear Vel',
                title:  'Zero velocity and pressure fields',
                action: clearVelAction,
            },
            {
                kind:   'button',
                text:   'Clear Phase',
                title:  'Clear phase concentrations to 0',
                action: clearPhaseAction,
            },
            { kind: 'hint' },
        ];
    }

    function getContextMenu() {
        const cs = getColorSym();
        const items = [
            { label: 'Stir + Phase', checked: mConfig.mode === 'both',     action: () => { mConfig.mode = 'both'; host.propertiesChanged?.(); } },
            { label: 'Stir Only',    checked: mConfig.mode === 'velocity', action: () => { mConfig.mode = 'velocity'; host.propertiesChanged?.(); } },
            { label: 'Phase Only',   checked: mConfig.mode === 'phase',    action: () => { mConfig.mode = 'phase'; host.propertiesChanged?.(); } },
            { separator: true },
        ];
        if (cs) {
            for (let i = 0; i < Math.min(cs.n, 9); i++) {
                const idx = i;
                items.push({
                    label:   `Paint Phase ${idx + 1} (${idx + 1})`,
                    checked: !mConfig.autoCycleClass && !mConfig.eraseMode && activeLayerIndex() === idx,
                    action:  () => selectClass(idx, true),
                });
            }
            items.push({ separator: true }, { label: 'Random Drops (B)', action: runRandomSeeds });
        }
        items.push({ label: 'Clear Vel', action: clearVelAction }, { label: 'Clear Phase', action: clearPhaseAction });
        return items;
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
        const cs = getColorSym();
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const rPx = computeScreenRadius(mHoverSim, mConfig.radius, canvasTransform);
        if (rPx < 1) return;
        const [cx, cy] = mHoverCanvas;
        const accent = (mConfig.mode === 'velocity')
            ? '#38bdf8'
            : (mConfig.eraseMode ? '#e2e8f0' : (cs ? classHex(activeLayerIndex()) : '#38bdf8'));

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 1.3 * dpr;
        ctx.strokeStyle = accent;
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(cx, cy, 3.6 * dpr, 0, 2 * Math.PI);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.lineWidth = 1.1 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.78)';
        ctx.stroke();
        ctx.restore();
    }

    function endStroke() {
        if (!mDown) return;
        mDown = false;
        mLastSim = null;
        simCtx?.markBufferDirty?.();
        simCtx?.endBufferEdit?.();
        host.notifyChanged?.();
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown' || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === 'BracketLeft' || e.key === '[') {
            mConfig.radius = clampRadius(mConfig.radius / RADIUS_STEP);
            host.propertiesChanged?.();
            host.repaint?.();
            e.isConsumed = true;
            return;
        }
        if (e.code === 'BracketRight' || e.key === ']') {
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
            if (getColorSym()) { runRandomSeeds(); e.isConsumed = true; }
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
            if (cs && mConfig.autoCycleClass && !mConfig.eraseMode) {
                mConfig.layerIndex = mStrokeCount % cs.n;
                mStrokeCount++;
                simCtx.setActiveClass?.(mConfig.layerIndex);
                host.propertiesChanged?.();
            }
            simCtx.beginBufferEdit?.('CH-NS stir & phase splat');
            mDown = true;
            mLastSim = [simPnt[0], simPnt[1]];
            stampAt(mLastSim, mLastSim, 0, 0);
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

            const prev = mLastSim || [simPnt[0], simPnt[1]];
            const dx = simPnt[0] - prev[0];
            const dy = simPnt[1] - prev[1];
            const dist = Math.hypot(dx, dy);
            if (dist < 1e-4) return;
            let vx = dx * mConfig.force;
            let vy = dy * mConfig.force;
            const spd = Math.hypot(vx, vy);
            if (spd > MAX_SPEED) {
                const s = MAX_SPEED / spd;
                vx *= s;
                vy *= s;
            }
            stampAt(prev, [simPnt[0], simPnt[1]], vx, vy);
            mLastSim = [simPnt[0], simPnt[1]];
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
        name:   'chnsSplat',
        label:  'Stir & Phase',
        key:    'D',
        icon:   ICON_CHNS_SPLAT,
        group:  'pattern',
        help:   'drag stirs incompressible flow & paints immiscible phases; [ / ] resizes; 1-9 picks phase; E erases; B drops; P runs/pauses',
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
        runRandomSeeds,
        clearPhase:    clearPhaseAction,
        clearVelocity: clearVelAction,
        _actions:      { runRandomSeeds, clearPhaseAction, clearVelAction, selectClass },
    };
}
