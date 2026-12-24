/**
 * GLBrushTool.js
 *
 * Interactive color-class & spiral-vortex brush tool for Coupled Multi-Component
 * Ginzburg-Landau (registered via PipelineManager's createUITool hook as
 * 'pattern.glBrush', shortcut 'D').
 *
 * Features when subgroup color symmetry is active (`colorMode === 'subgroup'`):
 *   - Live color-class swatch strip (1..8 quick buttons, dropdown for N > 8)
 *   - Digit keys 1..9 select screen color class 0..8
 *   - Auto toggle cycles color class automatically on each stroke
 *   - Carve (exclusive) toggle attenuates competing color layers under the brush
 *   - Vortex toggle switches between constant complex stamps (+1, +i, -1, -i)
 *     and quantized spiral vortex seeds (twist +-1 / +-2, radial wave)
 *   - Clicking/dragging in ANY non-home tile folds through
 *     GinzburgLandauContext.splatColorLayer() so the chosen screen color always
 *     appears directly under the cursor (plus crown neighbors across walls)
 *   - Random Seeds (B) injects one well-separated vortex/patch seed per class
 *   - Full Undo/Redo integration via beginBufferEdit / markBufferDirty / endBufferEdit
 */

import { hexToColor } from './modules.js';

const RADIUS_MIN   = 0.02;
const RADIUS_MAX   = 0.55;
const RADIUS_STEP  = 1.25;
const MAX_SWATCHES = 8;

const ICON_GL_BRUSH = new URL('../css/icon_gl_brush.svg', import.meta.url).pathname;

const PHASE_PRESETS = [
    { value: '1,0',  label: '+1',  vec: [1, 0]  },
    { value: '0,1',  label: '+i',  vec: [0, 1]  },
    { value: '-1,0', label: '-1',  vec: [-1, 0] },
    { value: '0,-1', label: '-i',  vec: [0, -1] },
];

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function clampRadius(r) {
    return Number(clamp(Number(r) || 0.12, RADIUS_MIN, RADIUS_MAX).toFixed(4));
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

function parsePhaseValue(key) {
    const hit = PHASE_PRESETS.find(p => p.value === key);
    return hit ? hit.vec : [1, 0];
}

/**
 * Create the interactive GLBrushTool bound to SymRenderer + GinzburgLandauContext.
 */
export function createGLBrushTool(host = {}) {
    const simCtx = host.simContext || null;

    const mConfig = {
        layerIndex:     0,
        autoCycleClass: false,
        vortexMode:     true,
        vortexTwist:    1,       // +1 | -1 | +2 | -2
        vortexWave:     5.0,
        phaseValue:     '1,0',   // used when vortexMode === false
        radius:         0.12,
        strength:       0.9,
        exclusive:      true,
    };

    let mDown        = false;
    let mLastSim     = null;
    let mHoverCanvas = null;
    let mHoverSim    = null;
    let mStrokeCount = 0;

    function getColorSym() {
        if (!simCtx) return null;
        const active = (typeof simCtx.isAnyColorSymActive === 'function')
            ? simCtx.isAnyColorSymActive()
            : (typeof simCtx.isColorSymActive === 'function' && simCtx.isColorSymActive());
        if (!active) return null;
        return simCtx.getColorSymState ? simCtx.getColorSymState() : null;
    }

    function activeLayerIndex() {
        const cs = getColorSym();
        if (!cs || cs.n < 2) return 0;
        return ((mConfig.layerIndex | 0) % cs.n + cs.n) % cs.n;
    }

    function classHex(idx) {
        const style = simCtx?.getColorStyle?.();
        if (style && Array.isArray(style.paletteHex) && style.paletteHex[idx]) {
            return style.paletteHex[idx];
        }
        const cs = getColorSym();
        if (cs && Array.isArray(cs.paletteHex) && cs.paletteHex[idx]) {
            return cs.paletteHex[idx];
        }
        return '#38bdf8';
    }

    function selectClass(idx, notify = true) {
        const cs = getColorSym();
        const raw = Math.max(0, Math.round(idx || 0));
        const clamped = (cs && cs.n > 0) ? ((raw % cs.n) + cs.n) % cs.n : raw;
        mConfig.layerIndex = clamped;
        mConfig.autoCycleClass = false;
        simCtx?.setActiveClass?.(clamped);
        if (notify) {
            host.propertiesChanged?.();
            host.repaint?.();
        }
    }

    if (simCtx && typeof simCtx.setOnClassChange === 'function') {
        simCtx.setOnClassChange((cls) => {
            const next = Math.max(0, Math.round(cls || 0));
            if (next !== mConfig.layerIndex) {
                mConfig.layerIndex = next;
                host.propertiesChanged?.();
                host.repaint?.();
            }
        });
    }

    function stampAt(simPt) {
        if (!simCtx || typeof simCtx.splatColorLayer !== 'function') return false;
        const ok = simCtx.splatColorLayer({
            point:       [simPt[0], simPt[1]],
            layerIndex:  activeLayerIndex(),
            radius:      mConfig.radius,
            strength:    mConfig.strength,
            vortexMode:  mConfig.vortexMode,
            vortexTwist: mConfig.vortexTwist,
            vortexWave:  mConfig.vortexWave,
            value:       parsePhaseValue(mConfig.phaseValue),
            exclusive:   mConfig.exclusive,
        });
        if (ok) {
            simCtx.markBufferDirty?.();
            simCtx.notifyImageChanged?.();
            host.repaint?.();
        }
        return ok;
    }

    function runRandomSeeds() {
        const cs = getColorSym();
        if (!cs || !simCtx || typeof simCtx.splatColorLayer !== 'function') return;
        const bounds = (typeof simCtx.getDomainBounds === 'function')
            ? simCtx.getDomainBounds()
            : { center: [0, 0], radius: 0.45 };

        simCtx.beginBufferEdit?.('GL random seeds');
        mStrokeCount++;
        const n = cs.n;
        const cx = bounds.center[0] || 0;
        const cy = bounds.center[1] || 0;
        const domR = bounds.radius || 0.45;
        const seedPhase = mStrokeCount * 1.17;
        const golden = 2.3999632297;

        for (let k = 0; k < n; k++) {
            const rr = domR * (0.22 + 0.52 * Math.sqrt((k + 0.5) / n));
            const ang = k * golden + seedPhase;
            const px = cx + rr * Math.cos(ang);
            const py = cy + rr * Math.sin(ang);
            simCtx.splatColorLayer({
                point:       [px, py],
                layerIndex:  k,
                radius:      clampRadius(Math.max(mConfig.radius, domR * 0.28)),
                strength:    clamp(mConfig.strength, 0.3, 1.0),
                vortexMode:  mConfig.vortexMode,
                vortexTwist: (k % 2 === 0) ? Math.abs(mConfig.vortexTwist || 1) : -Math.abs(mConfig.vortexTwist || 1),
                vortexWave:  mConfig.vortexWave,
                value:       parsePhaseValue(mConfig.phaseValue),
                exclusive:   mConfig.exclusive,
            });
        }
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        simCtx.notifyImageChanged?.();
        host.repaint?.();
    }

    function clearLayersAction() {
        if (!getColorSym() || !simCtx || typeof simCtx.clearColorLayers !== 'function') return;
        simCtx.beginBufferEdit?.('GL clear color layers');
        simCtx.clearColorLayers();
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        simCtx.notifyImageChanged?.();
        host.repaint?.();
    }

    function endStroke() {
        if (!mDown) return;
        simCtx?.endBufferEdit?.();
        mDown = false;
        mLastSim = null;
    }

    function buildColorClassSwatchControls() {
        const swatches = [];
        for (let i = 0; i < MAX_SWATCHES; i++) {
            const idx = i;
            swatches.push({
                kind:      'button',
                title:     `Paint color class ${idx + 1} (key ${idx + 1})`,
                visible:   () => {
                    const cs = getColorSym();
                    return !!(cs && cs.n <= MAX_SWATCHES && idx < cs.n);
                },
                image:     () => {
                    const cs = getColorSym();
                    if (!cs || idx >= cs.n) return null;
                    const sel = !mConfig.autoCycleClass && activeLayerIndex() === idx;
                    return buildSwatchDataUri(classHex(idx), String(idx + 1), sel);
                },
                imageSize: [22, 22],
                action:    () => selectClass(idx, true),
            });
        }
        return swatches;
    }

    function getProperties() {
        return [
            {
                kind:    'toggle',
                text:    'Vortex',
                title:   'Stamp quantized spiral vortex seeds instead of flat phase blobs',
                visible: () => !!getColorSym(),
                get:     () => !!mConfig.vortexMode,
                set:     (v) => { mConfig.vortexMode = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:    'choice',
                label:   'charge',
                title:   'Topological winding charge of stamped vortices',
                visible: () => !!(getColorSym() && mConfig.vortexMode),
                options: [
                    { value: 1,  label: '+1' },
                    { value: -1, label: '-1' },
                    { value: 2,  label: '+2' },
                    { value: -2, label: '-2' },
                ],
                get: () => mConfig.vortexTwist,
                set: (v) => { mConfig.vortexTwist = Number(v) || 1; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:    'number',
                label:   'wave',
                title:   'Radial spiral wavenumber of stamped vortices',
                visible: () => !!(getColorSym() && mConfig.vortexMode),
                min:     0,
                max:     16,
                step:    0.5,
                width:   4,
                get:     () => mConfig.vortexWave,
                set:     (v) => { mConfig.vortexWave = clamp(Number(v) || 0, 0, 16); },
            },
            {
                kind:    'choice',
                label:   'phase',
                title:   'Complex value stamped when Vortex mode is off',
                visible: () => !!(getColorSym() && !mConfig.vortexMode),
                options: PHASE_PRESETS.map(p => ({ value: p.value, label: p.label })),
                get:     () => mConfig.phaseValue,
                set:     (v) => { mConfig.phaseValue = String(v); host.propertiesChanged?.(); },
            },
            { kind: 'separator' },
            {
                kind:    'number',
                label:   'radius',
                title:   'Brush world radius ([ / ] to resize)',
                min:     RADIUS_MIN,
                max:     RADIUS_MAX,
                step:    0.01,
                width:   5,
                get:     () => mConfig.radius,
                set:     (v) => { mConfig.radius = clampRadius(v); host.repaint?.(); },
            },
            {
                kind:    'number',
                label:   'strength',
                title:   'Stamp blend strength (0..1)',
                min:     0.05,
                max:     1.0,
                step:    0.05,
                width:   4,
                get:     () => mConfig.strength,
                set:     (v) => { mConfig.strength = clamp(Number(v) || 0.9, 0.05, 1.0); },
            },
            { kind: 'separator' },
            {
                kind:    'toggle',
                text:    'Auto',
                title:   'Automatically cycle to the next color class on each stroke',
                visible: () => !!getColorSym(),
                get:     () => !!mConfig.autoCycleClass,
                set:     (v) => { mConfig.autoCycleClass = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:     'group',
                title:    'Color class swatches (keys 1-8)',
                controls: buildColorClassSwatchControls(),
            },
            {
                kind:    'choice',
                label:   'class',
                title:   'Active color class to paint (keys 1-9)',
                visible: () => {
                    const cs = getColorSym();
                    return !!(cs && cs.n > MAX_SWATCHES);
                },
                options: () => {
                    const cs = getColorSym();
                    const n = cs ? cs.n : 0;
                    return Array.from({ length: n }, (_, i) => ({
                        value: i,
                        label: `Class ${i + 1}`,
                    }));
                },
                get: () => activeLayerIndex(),
                set: (v) => selectClass(Number(v) || 0, true),
            },
            {
                kind:    'toggle',
                text:    'Carve',
                title:   'Exclusive paint: suppress competing color classes under the brush (multi-layer subgroup mode)',
                visible: () => {
                    const cs = getColorSym();
                    return !!(cs && cs.mode !== 'phase-twist');
                },
                get:     () => !!mConfig.exclusive,
                set:     (v) => { mConfig.exclusive = !!v; host.propertiesChanged?.(); },
            },
            { kind: 'separator' },
            {
                kind:    'button',
                text:    'Random Seeds',
                title:   'Stamp one vortex/patch seed per color class inside F (B)',
                visible: () => !!getColorSym(),
                action:  runRandomSeeds,
            },
            {
                kind:    'button',
                text:    'Clear',
                title:   'Clear all color wave layers to zero',
                visible: () => !!getColorSym(),
                action:  clearLayersAction,
            },
            { kind: 'hint' },
        ];
    }

    function getContextMenu() {
        const cs = getColorSym();
        if (!cs) {
            return [{ label: 'Enable Color Sym (subgroup or phase-twist) to paint', action: () => {} }];
        }
        const items = [
            {
                label:   'Vortex Seed Mode',
                checked: !!mConfig.vortexMode,
                action:  () => { mConfig.vortexMode = !mConfig.vortexMode; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                label:   'Flip Vortex Charge',
                action:  () => { mConfig.vortexTwist = -(mConfig.vortexTwist || 1); host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                label:   'Auto-Cycle Color Class',
                checked: !!mConfig.autoCycleClass,
                action:  () => { mConfig.autoCycleClass = !mConfig.autoCycleClass; host.propertiesChanged?.(); },
            },
            {
                label:   'Exclusive Carve Other Classes',
                checked: !!mConfig.exclusive,
                action:  () => { mConfig.exclusive = !mConfig.exclusive; host.propertiesChanged?.(); },
            },
            { separator: true },
        ];
        const shown = Math.min(cs.n, 9);
        for (let i = 0; i < shown; i++) {
            const idx = i;
            items.push({
                label:   `Paint Class ${idx + 1} (${idx + 1})`,
                checked: !mConfig.autoCycleClass && activeLayerIndex() === idx,
                action:  () => selectClass(idx, true),
            });
        }
        items.push(
            { separator: true },
            { label: 'Random Seeds (B)', action: runRandomSeeds },
            { label: 'Clear Layers',     action: clearLayersAction },
        );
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
        const accent = cs ? classHex(activeLayerIndex()) : '#94a3b8';

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 1.3 * dpr;
        ctx.strokeStyle = cs ? accent : 'rgba(255,255,255,0.65)';
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();
        ctx.setLineDash([]);

        if (cs && mConfig.vortexMode) {
            // Draw small spiral direction glyph inside the brush cursor
            const sgn = mConfig.vortexTwist < 0 ? -1 : 1;
            const arms = Math.min(2, Math.abs(mConfig.vortexTwist || 1));
            ctx.beginPath();
            for (let a = 0; a < arms; a++) {
                const base = a * Math.PI;
                for (let t = 0; t <= 16; t++) {
                    const u = t / 16;
                    const rad = rPx * 0.62 * u;
                    const ang = base + sgn * u * Math.PI * 1.45;
                    const px = cx + rad * Math.cos(ang);
                    const py = cy + rad * Math.sin(ang);
                    if (t === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                }
            }
            ctx.lineWidth = 1.3 * dpr;
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
            ctx.stroke();
        }

        // Center dot showing active class color
        ctx.beginPath();
        ctx.arc(cx, cy, 3.6 * dpr, 0, 2 * Math.PI);
        ctx.fillStyle = accent;
        ctx.fill();
        ctx.lineWidth = 1.1 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.78)';
        ctx.stroke();
        ctx.restore();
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
        if (e.code === 'KeyB' || e.key === 'b' || e.key === 'B') {
            if (getColorSym()) {
                runRandomSeeds();
                e.isConsumed = true;
            }
            return;
        }
        if (e.code === 'KeyV' || e.key === 'v' || e.key === 'V') {
            if (getColorSym()) {
                mConfig.vortexMode = !mConfig.vortexMode;
                host.propertiesChanged?.();
                host.repaint?.();
                e.isConsumed = true;
            }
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
        if (e.type === 'pointerout' || e.type === 'pointerleave') {
            endStroke();
            if (mHoverCanvas) {
                mHoverCanvas = null;
                mHoverSim = null;
                host.repaint?.();
            }
            return;
        }

        const simPnt = e.simPnt || e.wpnt;
        if (Number.isFinite(e.canvasX) && Number.isFinite(e.canvasY) && simPnt) {
            mHoverCanvas = [e.canvasX, e.canvasY];
            mHoverSim = [simPnt[0], simPnt[1]];
        }

        if (!getColorSym()) {
            if (e.type === 'pointermove') host.repaint?.();
            return;
        }

        switch (e.type) {
        case 'pointerdown': {
            if (e.pointerType !== 'touch' && !(e.buttons & 1)) return;
            if (!simPnt || !simCtx) return;
            e.preventDefault?.();
            e.isConsumed = true;

            if (mConfig.autoCycleClass) {
                const cs = getColorSym();
                if (cs && cs.n >= 2) {
                    mConfig.layerIndex = (activeLayerIndex() + 1) % cs.n;
                    simCtx.setActiveClass?.(mConfig.layerIndex);
                    host.propertiesChanged?.();
                }
            }
            simCtx.beginBufferEdit?.('GL color brush');
            mDown = true;
            mLastSim = [simPnt[0], simPnt[1]];
            stampAt(mLastSim);
            break;
        }
        case 'pointermove': {
            const dragging = mDown && (e.pointerType === 'touch' || (e.buttons & 1));
            if (!dragging) {
                if (mDown) endStroke();
                else host.repaint?.();
                return;
            }
            if (!simPnt || !simCtx) return;
            e.preventDefault?.();
            e.isConsumed = true;

            const prev = mLastSim || [simPnt[0], simPnt[1]];
            const dist = Math.hypot(simPnt[0] - prev[0], simPnt[1] - prev[1]);
            const minStep = Math.max(0.012, mConfig.radius * 0.25);
            if (dist < minStep) return;

            mLastSim = [simPnt[0], simPnt[1]];
            stampAt(mLastSim);
            break;
        }
        case 'pointerup':
        case 'pointercancel': {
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
        name:   'glBrush',
        label:  'Color / Vortex Brush',
        key:    'D',
        icon:   ICON_GL_BRUSH,
        group:  'pattern',
        help:   'click/drag stamps active color class or spiral vortex symmetrically; [ / ] resizes; 1-9 picks class; V toggles vortex; B random seeds; enable color sym = subgroup or phase-twist first',
        cursor: 'crosshair',
        getProperties,
        getContextMenu,
        handleKey,
        handleEvent,
        renderUI,
        getConfig:     () => ({ ...mConfig }),
        setLayerIndex: (idx) => selectClass(idx, false),
        setVortexMode: (on) => { mConfig.vortexMode = !!on; },
        setExclusive:  (on) => { mConfig.exclusive = !!on; },
        setAutoCycle:  (on) => { mConfig.autoCycleClass = !!on; },
        runRandomSeeds,
        clearLayers:   clearLayersAction,
        setActive: (on) => {
            if (!on) {
                endStroke();
                mHoverCanvas = null;
                mHoverSim = null;
            }
        },
    };
}
