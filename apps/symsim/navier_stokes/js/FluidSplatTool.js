/**
 * FluidSplatTool.js
 *
 * Interactive orbifold fluid stirring & dye splatting tool for SymRenderer
 * (registered via PipelineManager's createUITool hook as 'pattern.splat',
 * shortcut 'D').
 *
 * Supports BOTH:
 *   - Plain mode: Rainbow hue cycling or custom hex color
 *   - Phase 6A Subgroup Color-Symmetry mode:
 *       * Live color-class swatch strip (1..8 quick buttons, or dropdown for N > 8)
 *       * Digit keys 1..9 select screen color class 0..8
 *       * Auto toggle cycles color class automatically on each stroke
 *       * Carve (exclusive) toggle attenuates competing color layers under the stroke
 *       * Painting in any non-home tile stamps the exact subgroup-inverse home layer
 *         so the user sees their chosen color directly under the cursor!
 *       * PickTool (K) syncs dominant clicked class straight back to FluidSplatTool.
 */

import {
    HSVtoRGB,
    hexToColor,
} from './modules.js';

const RADIUS_MIN   = 0.005;
const RADIUS_MAX   = 0.4;
const RADIUS_STEP  = 1.25;
const MAX_SPEED    = 14.0;
const MAX_SWATCHES = 8;

const ICON_FLUID_SPLAT = new URL('../css/icon_splat.svg', import.meta.url).pathname;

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

/**
 * Create the interactive FluidSplatTool bound to SymRenderer + FluidContext.
 */
export function createFluidSplatTool(host = {}) {
    const simCtx = host.simContext || null;

    const mConfig = {
        symmetry:       true,
        mode:           'both',   // 'both' | 'velocity' | 'dye'
        shape:          'gauss',  // 'gauss' | 'disk' | 'ring'
        radius:         0.06,
        force:          18.0,
        alpha:          0.85,
        colorful:       true,
        color:          '#ff3366',
        ringAspect:     0.5,
        layerIndex:     0,        // Phase 6A screen color class index (0..N-1)
        autoCycleClass: false,    // auto-advance color class on each stroke
        exclusive:      false,    // carve competing layers when painting
    };

    let mDown               = false;
    let mMoved              = false;
    let mLastSim            = null;
    let mHoverCanvas        = null;
    let mHoverSim           = null;
    let mLastCanvasTransform = null;
    let mDragHandle         = null; // { worker, kind: 'origin' | 'aim' }
    let mHoverHandle        = null; // { worker, kind: 'origin' | 'aim' }
    let mHue                = 0.08;
    let mStrokeCount        = 0;

    const AIM_HANDLE_LEN_SIM = 0.14;

    function getEmitterHandles() {
        const workers = (host.pipeline && typeof host.pipeline.getWorkers === 'function')
            ? host.pipeline.getWorkers()
            : [];
        const out = [];
        for (let i = 0; i < workers.length; i++) {
            const w = workers[i];
            if (!w || typeof w.getHandleInfo !== 'function') continue;
            const info = w.getHandleInfo();
            if (!info || !info.enabled || !info.showHandles || !info.hasOrigin) continue;
            out.push({ worker: w, info });
        }
        return out;
    }

    function simToCanvas(simPt, canvasTransform) {
        const ct = canvasTransform || mLastCanvasTransform;
        if (!ct || typeof ct.transform !== 'function') return null;
        const pt = host.patternTransform;
        const w = [simPt[0], simPt[1]];
        if (pt && typeof pt.transform === 'function') pt.transform(simPt, w);
        const c = [0, 0];
        ct.transform(w, c);
        return (Number.isFinite(c[0]) && Number.isFinite(c[1])) ? c : null;
    }

    function emitterAccentColor(info) {
        const cs = getColorSym();
        if (cs && info.colorClass && info.colorClass !== 'cycle') {
            const parsed = parseInt(info.colorClass, 10);
            if (Number.isFinite(parsed) && parsed >= 1) {
                return classHex(((parsed - 1) % cs.n + cs.n) % cs.n);
            }
        }
        return info.color || '#38bdf8';
    }

    function hitTestEmitterHandle(canvasX, canvasY, simPnt) {
        const handles = getEmitterHandles();
        if (handles.length === 0) return null;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;
        const aimHitR = 11 * dpr;
        const origHitR = 12 * dpr;

        // Test aim tip handles first so dragging aim never accidentally grabs origin
        for (let i = handles.length - 1; i >= 0; i--) {
            const { worker, info } = handles[i];
            if (!info.isAimable) continue;
            const rad = (info.aimAngle * Math.PI) / 180;
            const tipSim = [info.x + Math.cos(rad) * AIM_HANDLE_LEN_SIM, info.y + Math.sin(rad) * AIM_HANDLE_LEN_SIM];
            const tipC = simToCanvas(tipSim);
            if (tipC && Number.isFinite(canvasX) && Number.isFinite(canvasY)) {
                if (Math.hypot(canvasX - tipC[0], canvasY - tipC[1]) <= aimHitR) {
                    return { worker, kind: 'aim' };
                }
            } else if (simPnt && Math.hypot(simPnt[0] - tipSim[0], simPnt[1] - tipSim[1]) <= 0.04) {
                return { worker, kind: 'aim' };
            }
        }
        for (let i = handles.length - 1; i >= 0; i--) {
            const { worker, info } = handles[i];
            const origC = simToCanvas([info.x, info.y]);
            if (origC && Number.isFinite(canvasX) && Number.isFinite(canvasY)) {
                if (Math.hypot(canvasX - origC[0], canvasY - origC[1]) <= origHitR) {
                    return { worker, kind: 'origin' };
                }
            } else if (simPnt && Math.hypot(simPnt[0] - info.x, simPnt[1] - info.y) <= 0.045) {
                return { worker, kind: 'origin' };
            }
        }
        return null;
    }

    function getColorSym() {
        if (!simCtx || typeof simCtx.isColorSymActive !== 'function' || !simCtx.isColorSymActive()) {
            return null;
        }
        return simCtx.getColorSymState ? simCtx.getColorSymState() : null;
    }

    function activeLayerIndex() {
        const cs = getColorSym();
        if (!cs || cs.n < 2) return 0;
        return ((mConfig.layerIndex | 0) % cs.n + cs.n) % cs.n;
    }

    function selectClass(idx, notify = true) {
        const cs = getColorSym();
        const raw = Math.max(0, Math.round(idx || 0));
        const clamped = (cs && cs.n > 0) ? ((raw % cs.n) + cs.n) % cs.n : raw;
        mConfig.layerIndex = clamped;
        mConfig.autoCycleClass = false;
        if (notify) {
            host.propertiesChanged?.();
            host.repaint?.();
        }
    }

    // Sync PickTool dominant-class selection back into FluidSplatTool
    if (simCtx && typeof simCtx.setOnPaintClassChange === 'function') {
        simCtx.setOnPaintClassChange((cls) => {
            mConfig.layerIndex = Math.max(0, Math.round(cls || 0));
            mConfig.autoCycleClass = false;
            host.propertiesChanged?.();
            host.repaint?.();
        });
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

    function resolvePremultColor(hueOverride = null) {
        const a = clamp(mConfig.alpha, 0, 1);
        if (mConfig.colorful) {
            const h = ((((hueOverride ?? mHue) % 1) + 1) % 1);
            const rgb = HSVtoRGB(h, 0.9, 0.96);
            return [rgb.r * a, rgb.g * a, rgb.b * a, a];
        }
        const rgb = hexToColor(mConfig.color || '#ff3366');
        return [rgb.r * a, rgb.g * a, rgb.b * a, a];
    }

    function resolvePreviewCssColor() {
        const cs = getColorSym();
        if (cs) {
            return classHex(activeLayerIndex());
        }
        if (mConfig.colorful) {
            const rgb = HSVtoRGB(((mHue % 1) + 1) % 1, 0.9, 0.96);
            return `rgb(${Math.round(rgb.r * 255)}, ${Math.round(rgb.g * 255)}, ${Math.round(rgb.b * 255)})`;
        }
        return mConfig.color || '#ff3366';
    }

    function runRandomSplats() {
        if (!simCtx || typeof simCtx.splat !== 'function') return;
        simCtx.beginBufferEdit?.('random splats');
        const cs = getColorSym();
        const nLayers = cs ? cs.n : 1;
        const count = Math.max(5, nLayers);
        const golden = 0.61803398875;
        mStrokeCount++;
        const baseHue = (mHue + 0.27) % 1;
        mHue = (baseHue + 0.31) % 1;

        for (let i = 0; i < count; i++) {
            const seedA = Math.sin((mStrokeCount * 13.7 + i * 7.3) * 12.9898) * 43758.5453;
            const u1 = seedA - Math.floor(seedA);
            const seedB = Math.sin((mStrokeCount * 29.1 + i * 19.7) * 78.233) * 43758.5453;
            const u2 = seedB - Math.floor(seedB);

            const ang = (i + 0.3 + 0.5 * u1) * (2 * Math.PI / count);
            const r = 0.12 + 0.50 * Math.sqrt((i + 0.5) / count);
            const dir = ang + (0.7 + 1.6 * u2) * (i % 2 === 0 ? 1 : -1);
            const spd = clamp(mConfig.force * 0.16, 0.5, 8.0);
            const hue = (baseHue + i * golden) % 1;

            simCtx.splat({
                pointA:         [Math.cos(ang) * r, Math.sin(ang) * r],
                vx:             Math.cos(dir) * spd,
                vy:             Math.sin(dir) * spd,
                color:          resolvePremultColor(hue),
                alpha:          mConfig.alpha,
                radius:         clampRadius(mConfig.radius * (0.85 + 0.4 * u2)),
                shape:          mConfig.shape,
                ringAspect:     mConfig.ringAspect,
                mode:           mConfig.mode,
                symmetry:       mConfig.symmetry,
                applySym:   false,
                layerIndex: cs ? (i % nLayers) : 0,
                exclusive:  mConfig.exclusive,
            });
        }
        if (mConfig.symmetry) simCtx.applySymmetry?.('all', { silent: true });
        else if (cs) simCtx.syncPreviewComposite?.();
        simCtx.computeCurl?.();
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        simCtx.notifyImageChanged?.();
        host.repaint?.();
    }

    function clearDyeAction() {
        if (!simCtx) return;
        simCtx.beginBufferEdit?.('clear dye');
        simCtx.clearDye?.();
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        simCtx.notifyImageChanged?.();
        host.repaint?.();
    }

    function clearVelAction() {
        if (!simCtx) return;
        simCtx.beginBufferEdit?.('clear velocity');
        simCtx.clearVelocity?.();
        simCtx.clearPressure?.();
        simCtx.markBufferDirty?.();
        simCtx.endBufferEdit?.();
        simCtx.notifyImageChanged?.();
        host.repaint?.();
    }

    function endStroke() {
        if (!mDown) return;
        if (!mMoved && mLastSim && mConfig.mode === 'velocity' && simCtx) {
            const ang = (mStrokeCount * 1.1) % (2 * Math.PI);
            const spd = clamp(mConfig.force * 0.15, 0.5, 6.0);
            simCtx.splat({
                pointA:     mLastSim,
                vx:         Math.cos(ang) * spd,
                vy:         Math.sin(ang) * spd,
                radius:     mConfig.radius,
                shape:      mConfig.shape,
                ringAspect: mConfig.ringAspect,
                mode:       'velocity',
                symmetry:   mConfig.symmetry,
                applySym:   true,
                layerIndex: activeLayerIndex(),
            });
            simCtx.computeCurl?.();
            simCtx.markBufferDirty?.();
            host.repaint?.();
        }
        simCtx?.endBufferEdit?.();
        mDown = false;
        mMoved = false;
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
                kind:  'toggle',
                text:  'Sym',
                title: 'Fold splats symmetrically across the orbifold',
                get:   () => !!mConfig.symmetry,
                set:   (v) => { mConfig.symmetry = !!v; host.propertiesChanged?.(); },
            },
            { kind: 'separator' },
            {
                kind:    'choice',
                label:   'mode',
                title:   'Inject dye + velocity, velocity only, or dye only',
                options: [
                    { value: 'both',     label: 'Dye + Vel' },
                    { value: 'velocity', label: 'Velocity'  },
                    { value: 'dye',      label: 'Dye'       },
                ],
                get: () => mConfig.mode,
                set: (v) => { mConfig.mode = v; host.propertiesChanged?.(); },
            },
            {
                kind:    'choice',
                label:   'shape',
                title:   'Splat radial falloff profile',
                options: [
                    { value: 'gauss', label: 'Gauss' },
                    { value: 'disk',  label: 'Disk'  },
                    { value: 'ring',  label: 'Ring'  },
                ],
                get: () => mConfig.shape,
                set: (v) => { mConfig.shape = v; host.repaint?.(); },
            },
            { kind: 'separator' },
            {
                kind:   'number',
                label:  'radius',
                title:  'Splat world radius ([ / ] to resize)',
                min:    RADIUS_MIN,
                max:    RADIUS_MAX,
                step:   0.005,
                digits: 4,
                width:  5,
                get:    () => mConfig.radius,
                set:    (v) => { mConfig.radius = clampRadius(v); host.repaint?.(); },
            },
            {
                kind:   'number',
                label:  'force',
                title:  'Velocity drag strength multiplier',
                min:    0,
                max:    60,
                step:   0.1,
                digits: 3,
                width:  5,
                get:    () => mConfig.force,
                set:    (v) => { mConfig.force = clamp(Number(v) || 0, 0, 60); },
            },
            {
                kind:   'number',
                label:  'alpha',
                title:  'Dye opacity strength (0..1)',
                min:    0.0,
                max:    1.0,
                step:   0.01,
                digits: 3,
                width:  4,
                get:    () => mConfig.alpha,
                set:    (v) => { mConfig.alpha = clamp(Number(v) || 0, 0.0, 1.0); },
            },
            { kind: 'separator' },
            // ── Plain-mode dye color controls (hidden when color sym is active) ──
            {
                kind:    'toggle',
                text:    'Rainbow',
                title:   'Cycle rainbow hues automatically along strokes',
                visible: () => !getColorSym(),
                get:     () => !!mConfig.colorful,
                set:     (v) => { mConfig.colorful = !!v; host.propertiesChanged?.(); host.repaint?.(); },
            },
            {
                kind:    'color',
                title:   'Fixed dye color (turns off Rainbow when edited)',
                visible: () => !getColorSym(),
                get:     () => mConfig.color,
                set:     (v) => { mConfig.color = v; mConfig.colorful = false; host.propertiesChanged?.(); host.repaint?.(); },
            },
            // ── Phase 6A subgroup color-class controls (shown when color sym is active) ──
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
                kind:      'button',
                title:     'Active color class swatch (click to cycle)',
                visible:   () => {
                    const cs = getColorSym();
                    return !!(cs && cs.n > MAX_SWATCHES);
                },
                image:     () => {
                    const cs = getColorSym();
                    if (!cs) return null;
                    const idx = activeLayerIndex();
                    return buildSwatchDataUri(classHex(idx), String(idx + 1), true);
                },
                imageSize: [22, 22],
                action:    () => {
                    const cs = getColorSym();
                    if (!cs) return;
                    selectClass((activeLayerIndex() + 1) % cs.n, true);
                },
            },
            {
                kind:    'toggle',
                text:    'Carve',
                title:   'Exclusive paint: carve competing color classes under the brush',
                visible: () => !!getColorSym(),
                get:     () => !!mConfig.exclusive,
                set:     (v) => { mConfig.exclusive = !!v; host.propertiesChanged?.(); },
            },
            { kind: 'separator' },
            {
                kind:   'button',
                text:   'Random Splats',
                title:  'Inject a burst of symmetric colorful splats (B)',
                action: runRandomSplats,
            },
            {
                kind:   'button',
                text:   'Clear Dye',
                title:  'Clear dye buffer while keeping velocity',
                action: clearDyeAction,
            },
            {
                kind:   'button',
                text:   'Clear Vel',
                title:  'Clear velocity & pressure while keeping dye',
                action: clearVelAction,
            },
            { kind: 'hint' },
        ];
    }

    function getContextMenu() {
        const cs = getColorSym();
        const items = [
            {
                label:   'Symmetric Splat',
                checked: !!mConfig.symmetry,
                action:  () => { mConfig.symmetry = !mConfig.symmetry; host.propertiesChanged?.(); },
            },
        ];

        if (cs) {
            items.push(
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
            );
            const shown = Math.min(cs.n, 9);
            for (let i = 0; i < shown; i++) {
                const idx = i;
                items.push({
                    label:   `Paint Class ${idx + 1} (${idx + 1})`,
                    checked: !mConfig.autoCycleClass && activeLayerIndex() === idx,
                    action:  () => selectClass(idx, true),
                });
            }
        } else {
            items.push({
                label:   'Rainbow Hues',
                checked: !!mConfig.colorful,
                action:  () => { mConfig.colorful = !mConfig.colorful; host.propertiesChanged?.(); host.repaint?.(); },
            });
        }

        items.push(
            { separator: true },
            {
                label:   'Mode: Dye + Velocity',
                checked: mConfig.mode === 'both',
                action:  () => { mConfig.mode = 'both'; host.propertiesChanged?.(); },
            },
            {
                label:   'Mode: Velocity Only',
                checked: mConfig.mode === 'velocity',
                action:  () => { mConfig.mode = 'velocity'; host.propertiesChanged?.(); },
            },
            {
                label:   'Mode: Dye Only',
                checked: mConfig.mode === 'dye',
                action:  () => { mConfig.mode = 'dye'; host.propertiesChanged?.(); },
            },
            { separator: true },
            { label: 'Random Splats (B)', action: runRandomSplats },
            { label: 'Clear Dye',         action: clearDyeAction  },
            { label: 'Clear Velocity',    action: clearVelAction  },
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
            const rx = Math.hypot(cx[0] - c0[0], cx[1] - c0[1]);
            const ry = Math.hypot(cy[0] - c0[0], cy[1] - c0[1]);
            const avg = 0.5 * (rx + ry);
            if (Number.isFinite(avg) && avg > 0) return avg;
        }
        return 0;
    }

    function renderEmitterHandles(ctx, canvasTransform, dpr) {
        const handles = getEmitterHandles();
        if (handles.length === 0) return;

        ctx.save();
        for (let i = 0; i < handles.length; i++) {
            const { worker, info } = handles[i];
            const origC = simToCanvas([info.x, info.y], canvasTransform);
            if (!origC) continue;
            const [ox, oy] = origC;
            const accent = emitterAccentColor(info);
            const isOrigHot = (mDragHandle?.worker === worker && mDragHandle.kind === 'origin')
                           || (mHoverHandle?.worker === worker && mHoverHandle.kind === 'origin');
            const isAimHot  = (mDragHandle?.worker === worker && mDragHandle.kind === 'aim')
                           || (mHoverHandle?.worker === worker && mHoverHandle.kind === 'aim');

            // Subtle orbit/wander extent guide ring
            if (!info.isAimable && info.orbitRadius > 0.01) {
                const rGuide = computeScreenRadius([info.x, info.y], info.orbitRadius, canvasTransform);
                if (rGuide >= 4 * dpr) {
                    ctx.beginPath();
                    ctx.arc(ox, oy, rGuide, 0, 2 * Math.PI);
                    ctx.lineWidth = 1.1 * dpr;
                    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
                    ctx.setLineDash([4 * dpr, 4 * dpr]);
                    ctx.stroke();
                    ctx.setLineDash([]);
                }
            }

            // Aim arrow + sweep cone for custom nozzle
            if (info.isAimable) {
                const rad = (info.aimAngle * Math.PI) / 180;
                const tipC = simToCanvas(
                    [info.x + Math.cos(rad) * AIM_HANDLE_LEN_SIM, info.y + Math.sin(rad) * AIM_HANDLE_LEN_SIM],
                    canvasTransform
                );
                if (info.aimSweep > 1) {
                    const sweepRad = (info.aimSweep * Math.PI) / 180;
                    for (const sign of [-1, 1]) {
                        const rEdge = rad + sign * sweepRad;
                        const edgeC = simToCanvas(
                            [info.x + Math.cos(rEdge) * AIM_HANDLE_LEN_SIM * 0.9, info.y + Math.sin(rEdge) * AIM_HANDLE_LEN_SIM * 0.9],
                            canvasTransform
                        );
                        if (edgeC) {
                            ctx.beginPath();
                            ctx.moveTo(ox, oy);
                            ctx.lineTo(edgeC[0], edgeC[1]);
                            ctx.lineWidth = 1.0 * dpr;
                            ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
                            ctx.setLineDash([3 * dpr, 3 * dpr]);
                            ctx.stroke();
                            ctx.setLineDash([]);
                        }
                    }
                }
                if (tipC) {
                    ctx.beginPath();
                    ctx.moveTo(ox, oy);
                    ctx.lineTo(tipC[0], tipC[1]);
                    ctx.lineWidth = 3.0 * dpr;
                    ctx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
                    ctx.stroke();

                    ctx.beginPath();
                    ctx.moveTo(ox, oy);
                    ctx.lineTo(tipC[0], tipC[1]);
                    ctx.lineWidth = 1.5 * dpr;
                    ctx.strokeStyle = isAimHot ? '#ffffff' : accent;
                    ctx.stroke();

                    // Draggable aim tip knob
                    ctx.beginPath();
                    ctx.arc(tipC[0], tipC[1], (isAimHot ? 5.8 : 4.5) * dpr, 0, 2 * Math.PI);
                    ctx.fillStyle = isAimHot ? '#ffffff' : accent;
                    ctx.fill();
                    ctx.lineWidth = 1.4 * dpr;
                    ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
                    ctx.stroke();
                }
            }

            // Draggable origin handle ring + center dot
            ctx.beginPath();
            ctx.arc(ox, oy, (isOrigHot ? 8.2 : 6.8) * dpr, 0, 2 * Math.PI);
            ctx.fillStyle = 'rgba(10, 14, 23, 0.72)';
            ctx.fill();
            ctx.lineWidth = (isOrigHot ? 2.4 : 1.8) * dpr;
            ctx.strokeStyle = isOrigHot ? '#ffffff' : accent;
            ctx.stroke();

            ctx.beginPath();
            ctx.arc(ox, oy, 2.3 * dpr, 0, 2 * Math.PI);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
        }
        ctx.restore();
    }

    function renderUI(ctx, canvasTransform) {
        if (!ctx) return;
        mLastCanvasTransform = canvasTransform || mLastCanvasTransform;
        const dpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

        renderEmitterHandles(ctx, canvasTransform, dpr);

        if (mDragHandle || !mHoverCanvas || !mHoverSim) return;
        const rPx = computeScreenRadius(mHoverSim, mConfig.radius, canvasTransform);
        if (rPx < 1) return;

        const [cx, cy] = mHoverCanvas;

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 2.4 * dpr;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(cx, cy, rPx, 0, 2 * Math.PI);
        ctx.lineWidth = 1.2 * dpr;
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.setLineDash([4 * dpr, 3 * dpr]);
        ctx.stroke();

        if (mConfig.shape === 'ring') {
            const innerPx = rPx * clamp(1 - mConfig.ringAspect, 0.15, 0.9);
            if (innerPx >= 2 * dpr) {
                ctx.beginPath();
                ctx.arc(cx, cy, innerPx, 0, 2 * Math.PI);
                ctx.lineWidth = 1.1 * dpr;
                ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
                ctx.setLineDash([2 * dpr, 3 * dpr]);
                ctx.stroke();
            }
        }

        // Center indicator dot: live active color-class swatch when color sym is ON
        if (mConfig.mode !== 'velocity') {
            ctx.beginPath();
            ctx.arc(cx, cy, 3.6 * dpr, 0, 2 * Math.PI);
            ctx.fillStyle = resolvePreviewCssColor();
            ctx.fill();
            ctx.lineWidth = 1.1 * dpr;
            ctx.setLineDash([]);
            ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
            ctx.stroke();
        }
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
            runRandomSplats();
            e.isConsumed = true;
            return;
        }
        // Digit keys 1..9 select screen color class 0..8 when subgroup color symmetry is active
        const cs = getColorSym();
        if (cs && cs.n >= 2) {
            const digitMatch = /^Digit([1-9])$/.exec(e.code || '') || /^([1-9])$/.exec(e.key || '');
            if (digitMatch) {
                const idx = parseInt(digitMatch[1], 10) - 1;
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
            mDragHandle = null;
            mHoverHandle = null;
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

        switch (e.type) {
        case 'pointerdown': {
            if (e.pointerType !== 'touch' && !(e.buttons & 1)) return;
            if (!simPnt || !simCtx) return;

            // Grab emitter nozzle origin or aim handle if clicked
            const hit = hitTestEmitterHandle(e.canvasX, e.canvasY, simPnt);
            if (hit) {
                mDragHandle = hit;
                mHoverHandle = hit;
                e.preventDefault?.();
                e.isConsumed = true;
                host.repaint?.();
                return;
            }

            e.preventDefault?.();
            e.isConsumed = true;

            mStrokeCount++;
            const cs = getColorSym();
            if (cs && mConfig.autoCycleClass) {
                mConfig.layerIndex = (activeLayerIndex() + 1) % cs.n;
                host.propertiesChanged?.();
            } else if (!cs && mConfig.colorful) {
                mHue = (mHue + 0.21 + 0.09 * (mStrokeCount % 3)) % 1;
            }
            simCtx.beginBufferEdit?.('fluid splat');
            mDown = true;
            mMoved = false;
            mLastSim = [simPnt[0], simPnt[1]];

            if (mConfig.mode !== 'velocity') {
                simCtx.splat({
                    pointA:     mLastSim,
                    vx:         0,
                    vy:         0,
                    color:      resolvePremultColor(),
                    alpha:      mConfig.alpha,
                    radius:     mConfig.radius,
                    shape:      mConfig.shape,
                    ringAspect: mConfig.ringAspect,
                    mode:       'dye',
                    symmetry:   mConfig.symmetry,
                    applySym:   true,
                    layerIndex: activeLayerIndex(),
                    exclusive:  mConfig.exclusive,
                });
                simCtx.markBufferDirty?.();
                host.repaint?.();
            }
            break;
        }
        case 'pointermove': {
            if (mDragHandle) {
                const held = (e.pointerType === 'touch' || (e.buttons & 1));
                if (!held) {
                    mDragHandle = null;
                    host.repaint?.();
                    return;
                }
                if (simPnt) {
                    e.preventDefault?.();
                    e.isConsumed = true;
                    if (mDragHandle.kind === 'origin') {
                        mDragHandle.worker.setOrigin?.(simPnt[0], simPnt[1]);
                    } else if (mDragHandle.kind === 'aim') {
                        const info = mDragHandle.worker.getHandleInfo?.();
                        if (info) {
                            const deg = Math.atan2(simPnt[1] - info.y, simPnt[0] - info.x) * (180 / Math.PI);
                            mDragHandle.worker.setAimAngle?.(deg);
                        }
                    }
                    host.repaint?.();
                }
                return;
            }

            const dragging = mDown && (e.pointerType === 'touch' || (e.buttons & 1));
            if (!dragging) {
                mHoverHandle = hitTestEmitterHandle(e.canvasX, e.canvasY, simPnt);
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

            if (!getColorSym() && mConfig.colorful) {
                mHue = (mHue + dist * 0.22) % 1;
            }

            simCtx.splat({
                pointA:     prev,
                pointB:     [simPnt[0], simPnt[1]],
                vx,
                vy,
                color:      resolvePremultColor(),
                alpha:      mConfig.alpha,
                radius:     mConfig.radius,
                shape:      mConfig.shape,
                ringAspect: mConfig.ringAspect,
                mode:       mConfig.mode,
                symmetry:   mConfig.symmetry,
                applySym:   true,
                layerIndex: activeLayerIndex(),
                exclusive:  mConfig.exclusive,
            });
            simCtx.computeCurl?.();
            simCtx.markBufferDirty?.();
            mLastSim = [simPnt[0], simPnt[1]];
            mMoved = true;
            host.repaint?.();
            break;
        }
        case 'pointerup':
        case 'pointercancel': {
            if (mDragHandle) {
                e.isConsumed = true;
                mDragHandle = null;
                host.repaint?.();
                break;
            }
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
        name:   'splat',
        label:  'Fluid Splat',
        key:    'D',
        icon:   ICON_FLUID_SPLAT,
        group:  'pattern',
        help:   'drag stirs fluid & paints dye symmetrically; [ / ] resizes brush; 1-9 picks color class; B random splats; Space+drag pans; P runs/pauses',
        cursor: 'crosshair',
        getProperties,
        getContextMenu,
        handleKey,
        handleEvent,
        renderUI,
        getConfig:       () => ({ ...mConfig }),
        setLayerIndex:   (idx) => selectClass(idx, false),
        setExclusive:    (on) => { mConfig.exclusive = !!on; },
        setAutoCycle:    (on) => { mConfig.autoCycleClass = !!on; },
        runRandomSplats,
        clearDye:        clearDyeAction,
        clearVelocity:   clearVelAction,
        setActive: (on) => {
            if (!on) {
                endStroke();
                mDragHandle = null;
                mHoverHandle = null;
                mHoverCanvas = null;
                mHoverSim = null;
            }
        },
    };
}
