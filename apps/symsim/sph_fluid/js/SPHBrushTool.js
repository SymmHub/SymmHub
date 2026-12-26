/**
 * SPHBrushTool.js
 *
 * Interactive symmetric particle-jet / droplet / stir / erase brush tool for
 * Grid-Clustered Multi-Species SPH Fluid (registered as 'pattern.sphBrush',
 * shortcut 'D'). Matches SymRenderer's exact tool contract (`handleEvent`,
 * `handleKey`, `renderUI`, `getContextMenu`, `setActive`, `getProperties`),
 * letting Ctrl+wheel zoom pass through to InversiveNavigator untouched.
 *
 * Replaces the prototype's overwriting KEY_W emitter with non-overwriting
 * Clusterize injection, exact Q^T tangent pullback, subgroup species
 * selection across non-home tiles, and full Undo/Redo.
 */

import { hexToColor } from './modules.js';

const RADIUS_MIN   = 0.015;
const RADIUS_MAX   = 0.35;
const RADIUS_STEP  = 1.25;
const MAX_SPEED    = 2.0;
const MAX_SWATCHES = 8;

const ICON_SPH_BRUSH = new URL('../css/icon_sph_brush.svg', import.meta.url).pathname;

function clampRadius(r) {
    return Number(Math.max(RADIUS_MIN, Math.min(RADIUS_MAX, r)).toFixed(4));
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

export function createSPHBrushTool(host = {}) {
    const simCtx = host.simContext || null;

    const mConfig = {
        symmetry:       true,
        mode:           'droplet',   // 'droplet' | 'jet' | 'stir' | 'erase'
        radius:         0.08,
        intensity:      1.35,
        jetSpeed:       1.4,
        layerIndex:     0,
        autoCycleClass: false,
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
        if (mConfig.mode === 'erase') mConfig.mode = 'droplet';
        simCtx?.setActiveClass?.(mConfig.layerIndex);
        host.propertiesChanged?.();
        host.repaint?.();
    }

    if (simCtx?.setOnClassChange) {
        simCtx.setOnClassChange((k) => {
            mConfig.layerIndex = k | 0;
            mConfig.autoCycleClass = false;
            if (mConfig.mode === 'erase') mConfig.mode = 'droplet';
            host.propertiesChanged?.();
            host.repaint?.();
        });
    }

    function stampAt(pA, pB, vx, vy) {
        if (!simCtx?.brush) return;
        simCtx.brush({
            mode:       mConfig.mode,
            pointA:     pA,
            pointB:     pB,
            vx,
            vy,
            radius:     mConfig.radius,
            intensity:  mConfig.intensity,
            layerIndex: activeLayerIndex(),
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
        const n = cs ? cs.n : 1;
        const b = simCtx?.getDomainBounds ? simCtx.getDomainBounds() : { center: [0, 0], radius: 0.45 };
        runUndoable('random SPH droplets', () => {
            const rSeed = Math.max(0.04, Math.min(0.12, b.radius * 0.25));
            const count = Math.max(3, n);
            for (let k = 0; k < count; k++) {
                const ang = (2 * Math.PI * k) / count + Math.random() * 0.65;
                const dist = b.radius * (0.25 + 0.38 * Math.random());
                const pt = [b.center[0] + dist * Math.cos(ang), b.center[1] + dist * Math.sin(ang)];
                simCtx.brush({
                    mode:       'droplet',
                    pointA:     pt,
                    pointB:     pt,
                    vx:         -0.4 * Math.sin(ang),
                    vy:         0.4 * Math.cos(ang),
                    radius:     rSeed,
                    intensity:  1.6,
                    layerIndex: k % n,
                    symmetry:   true,
                    applySym:   k === count - 1,
                });
            }
        });
    }

    function clearAction() {
        runUndoable('clear SPH particles', () => {
            simCtx?.clearParticles?.();
        });
    }

    function buildColorClassSwatchControls() {
        const controls = [];
        for (let i = 0; i < MAX_SWATCHES; i++) {
            const idx = i;
            controls.push({
                kind:      'button',
                text:      String(idx + 1),
                title:     () => `Inject Species ${idx + 1} (key ${idx + 1})`,
                visible:   () => {
                    const cs = getColorSym();
                    return !!(cs && idx < cs.n && cs.n <= MAX_SWATCHES);
                },
                active:    () => !!(getColorSym() && !mConfig.autoCycleClass && mConfig.mode !== 'erase' && activeLayerIndex() === idx),
                image:     () => {
                    const cs = getColorSym();
                    if (!cs || idx >= cs.n) return null;
                    const sel = !mConfig.autoCycleClass && mConfig.mode !== 'erase' && activeLayerIndex() === idx;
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
                title:   'Inject droplets/jets (non-overwriting), stir velocities, or erase particles',
                options: [
                    { value: 'droplet', label: 'Droplet' },
                    { value: 'jet',     label: 'Jet' },
                    { value: 'stir',    label: 'Stir' },
                    { value: 'erase',   label: 'Erase' },
                ],
                get: () => mConfig.mode,
                set: (v) => { mConfig.mode = v; host.propertiesChanged?.(); host.repaint?.(); },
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
                set:   (v) => { mConfig.radius = clampRadius(Number(v) || 0.08); host.repaint?.(); },
            },
            {
                kind:    'number',
                label:   'mass',
                title:   'Injection intensity / stir force',
                visible: () => mConfig.mode !== 'erase',
                min:     0.1,
                max:     4.0,
                step:    0.1,
                width:   4,
                get:     () => mConfig.intensity,
                set:     (v) => { mConfig.intensity = Math.max(0.1, Math.min(4.0, Number(v) || 1.35)); },
            },
            {
                kind:    'number',
                label:   'jet',
                title:   'Jet speed multiplier along stroke drag',
                visible: () => mConfig.mode === 'jet' || mConfig.mode === 'stir',
                min:     0.2,
                max:     3.0,
                step:    0.1,
                width:   4,
                get:     () => mConfig.jetSpeed,
                set:     (v) => { mConfig.jetSpeed = Math.max(0.2, Math.min(3.0, Number(v) || 1.4)); },
            },
            { kind: 'separator' },
            {
                kind:  'toggle',
                text:  'Sym',
                title: 'Fold brush & velocity into fundamental domain F',
                get:   () => !!mConfig.symmetry,
                set:   (v) => { mConfig.symmetry = !!v; host.propertiesChanged?.(); },
            },
            {
                kind:    'toggle',
                text:    'Auto',
                title:   'Auto-cycle species on each stroke',
                visible: () => !!(getColorSym() && mConfig.mode !== 'erase'),
                get:     () => !!mConfig.autoCycleClass,
                set:     (v) => { mConfig.autoCycleClass = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:     'group',
                title:    'Species swatches (keys 1-8)',
                controls: buildColorClassSwatchControls(),
            },
            {
                kind:    'choice',
                label:   'species',
                title:   'Active species to inject (keys 1-9)',
                visible: () => {
                    const cs = getColorSym();
                    return !!(cs && cs.n > MAX_SWATCHES && mConfig.mode !== 'erase');
                },
                options: () => {
                    const cs = getColorSym();
                    return Array.from({ length: cs ? cs.n : 0 }, (_, i) => ({ value: i, label: `Species ${i + 1}` }));
                },
                get: () => activeLayerIndex(),
                set: (v) => selectClass(Number(v) || 0, true),
            },
            { kind: 'separator' },
            {
                kind:   'button',
                text:   'Random Drops',
                title:  'Inject random symmetric species droplets inside F (B)',
                action: runRandomSeeds,
            },
            {
                kind:   'button',
                text:   'Clear',
                title:  'Clear all particles (Undoable)',
                action: clearAction,
            },
            { kind: 'hint' },
        ];
    }

    function getContextMenu() {
        const cs = getColorSym();
        const items = [
            { label: 'Droplet', checked: mConfig.mode === 'droplet', action: () => { mConfig.mode = 'droplet'; host.propertiesChanged?.(); } },
            { label: 'Jet',     checked: mConfig.mode === 'jet',     action: () => { mConfig.mode = 'jet';     host.propertiesChanged?.(); } },
            { label: 'Stir',    checked: mConfig.mode === 'stir',    action: () => { mConfig.mode = 'stir';    host.propertiesChanged?.(); } },
            { label: 'Erase',   checked: mConfig.mode === 'erase',   action: () => { mConfig.mode = 'erase';   host.propertiesChanged?.(); } },
            { separator: true },
        ];
        if (cs) {
            for (let i = 0; i < Math.min(cs.n, 9); i++) {
                const idx = i;
                items.push({
                    label:   `Species ${idx + 1} (${idx + 1})`,
                    checked: !mConfig.autoCycleClass && mConfig.mode !== 'erase' && activeLayerIndex() === idx,
                    action:  () => selectClass(idx, true),
                });
            }
            items.push({ separator: true });
        }
        items.push({ label: 'Random Drops (B)', action: runRandomSeeds }, { label: 'Clear Particles', action: clearAction });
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
        const accent = (mConfig.mode === 'stir')
            ? '#38bdf8'
            : (mConfig.mode === 'erase' ? '#ef4444' : (cs ? classHex(activeLayerIndex()) : '#38bdf8'));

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
            mConfig.mode = (mConfig.mode === 'erase') ? 'droplet' : 'erase';
            host.propertiesChanged?.();
            host.repaint?.();
            e.isConsumed = true;
            return;
        }
        if (e.code === 'KeyB' || e.key === 'b' || e.key === 'B') {
            runRandomSeeds();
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
            if (cs && mConfig.autoCycleClass && mConfig.mode !== 'erase') {
                mConfig.layerIndex = mStrokeCount % cs.n;
                mStrokeCount++;
                simCtx.setActiveClass?.(mConfig.layerIndex);
                host.propertiesChanged?.();
            }
            simCtx.beginBufferEdit?.(`SPH ${mConfig.mode} stroke`);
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
            let vx = dx * 18.0 * mConfig.jetSpeed;
            let vy = dy * 18.0 * mConfig.jetSpeed;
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
        name:   'sphBrush',
        label:  'SPH Brush',
        key:    'D',
        icon:   ICON_SPH_BRUSH,
        group:  'pattern',
        help:   'drag injects droplets/jets or stirs SPH particles; [ / ] resizes; 1-9 picks species; E erases; B drops; P runs/pauses',
        cursor: 'crosshair',
        getProperties,
        getContextMenu,
        renderUI,
        handleEvent,
        handleKey,
        refreshProperties: () => host.propertiesChanged?.(),
        setActive: (on) => {
            if (!on) {
                endStroke();
                mHoverCanvas = null;
                mHoverSim = null;
            }
        },
        getConfig:      () => ({ ...mConfig }),
        setConfig:      (patch) => { Object.assign(mConfig, patch || {}); },
        setLayerIndex:  (idx) => selectClass(idx, false),
        setAutoCycle:   (on) => { mConfig.autoCycleClass = !!on; },
        getStrokeCount: () => mStrokeCount,
        runRandomSeeds,
        clearParticles: clearAction,
        _actions:       { runRandomSeeds, clearAction, selectClass },
    };
}
