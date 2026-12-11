//
//  AttractorTransformTool.js
//
//  Direct-manipulation canvas tool (key: A) for positioning, scaling, and
//  rotating the chaotic attractor transform (`attTrans`) directly on the canvas,
//  with a contextual PropertyBar and right-click context menu.
//
//  Coordinate spaces:
//   - attTrans.absolute === true:  works directly in world space (e.wpnt)
//   - attTrans.absolute === false: works in pattern buffer space (e.simPnt)
//

import {
    TORADIANS,
    cAdd,
    cMul,
    cPolar,
} from './modules.js';

const FRAME_R = 2.0; // Attractor coordinate reference box [-2, 2]^2
const EDGE_SAMPLES = 8;

const ICON_ATTRACTOR = new URL('../css/btn_attractor.svg', import.meta.url).pathname;

const ICON_MENU =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';

const HELP =
    'drag to move attractor (Shift: axis lock); drag corners to rotate & scale ' +
    '(Shift: 15\u00B0 rotate only, Alt: scale only, Escape: cancel); ' +
    'R: randomize, N: mutate; right-click for actions';

const CORNERS = [
    [-FRAME_R, -FRAME_R],
    [ FRAME_R, -FRAME_R],
    [ FRAME_R,  FRAME_R],
    [-FRAME_R,  FRAME_R],
];

function isDarkTheme() {
    if (typeof document === 'undefined') return false;
    return document.documentElement?.dataset?.theme === 'dark';
}

function normalizeDeg(deg) {
    let a = ((deg + 180) % 360 + 360) % 360 - 180;
    if (a === -180) a = 180;
    return a;
}

export function createAttractorTransformTool(pattern, ctx) {
    const {
        canvas,
        patternTransform,
        view,
        repaint,
        propertiesChanged,
    } = ctx;

    let mHover = null;   // null | { kind: 'center' | 'corner' | 'body', index?: number }
    let mDrag  = null;   // active drag state

    function getAttTrans() {
        return pattern.getAttTransConfig();
    }

    function workPointFromEvent(e) {
        const t = getAttTrans();
        return t.absolute ? e.wpnt : e.simPnt;
    }

    function attToWork(pAtt, t = getAttTrans()) {
        const s = cPolar(t.scale, t.angle * TORADIANS);
        return cAdd(cMul(s, pAtt), [t.centerX, t.centerY]);
    }

    function attToCanvas(pAtt, t = getAttTrans()) {
        const w = attToWork(pAtt, t);
        let world = w;
        if (!t.absolute) {
            const out = [0, 0];
            patternTransform.transform(w, out);
            world = out;
        }
        return view.toCanvas(world);
    }

    function getCanvasCoords(e) {
        return [e.canvasX, e.canvasY];
    }

    function hitRadius(e) {
        return (e && e.pointerType === 'touch') ? 22 : 13;
    }

    function hitTest(e) {
        if (!view || !view.toCanvas) return null;
        const [cx, cy] = getCanvasCoords(e);
        if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
        const r = hitRadius(e);
        const r2 = r * r;

        for (let i = 0; i < CORNERS.length; i++) {
            const p = attToCanvas(CORNERS[i]);
            if (!p) continue;
            const dx = cx - p[0], dy = cy - p[1];
            if (dx * dx + dy * dy <= r2) {
                return { kind: 'corner', index: i };
            }
        }

        const c = attToCanvas([0, 0]);
        if (c) {
            const dx = cx - c[0], dy = cy - c[1];
            if (dx * dx + dy * dy <= r2) {
                return { kind: 'center' };
            }
        }

        return { kind: 'body' };
    }

    function updateCursor(hit) {
        if (!canvas || !canvas.style) return;
        if (mDrag) {
            canvas.style.cursor = mDrag.kind === 'corner' ? 'grabbing' : 'move';
            return;
        }
        if (!hit) {
            canvas.style.cursor = 'move';
            return;
        }
        if (hit.kind === 'corner') canvas.style.cursor = 'nesw-resize';
        else canvas.style.cursor = 'move';
    }

    function commitTransform(next) {
        pattern.setAttTrans(next, { fromTool: true });
        if (propertiesChanged) propertiesChanged();
        if (repaint) repaint();
    }

    function handleEvent(e) {
        if (!e) return;
        switch (e.type) {
            case 'pointerdown': {
                if (e.button !== undefined && e.button !== 0) return;
                const pWork = workPointFromEvent(e);
                if (!pWork || !Number.isFinite(pWork[0]) || !Number.isFinite(pWork[1])) return;
                const hit = hitTest(e) || { kind: 'body' };
                const t = getAttTrans();
                const start = {
                    absolute: t.absolute,
                    centerX:  t.centerX,
                    centerY:  t.centerY,
                    scale:    t.scale,
                    angle:    t.angle,
                };
                const vx = pWork[0] - start.centerX;
                const vy = pWork[1] - start.centerY;
                mDrag = {
                    kind:      hit.kind,
                    index:     hit.index,
                    pointerId: e.pointerId,
                    start,
                    startWork: [pWork[0], pWork[1]],
                    startDist: Math.max(1e-6, Math.hypot(vx, vy)),
                    startAng:  Math.atan2(vy, vx),
                };
                if (canvas && canvas.setPointerCapture && e.pointerId !== undefined) {
                    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
                }
                updateCursor(hit);
                e.isConsumed = true;
                if (repaint) repaint();
                break;
            }

            case 'pointermove': {
                if (!mDrag) {
                    const hit = hitTest(e);
                    const changed = (hit?.kind !== mHover?.kind) || (hit?.index !== mHover?.index);
                    mHover = hit;
                    updateCursor(hit);
                    if (changed && repaint) repaint();
                    return;
                }
                const pWork = workPointFromEvent(e);
                if (!pWork || !Number.isFinite(pWork[0]) || !Number.isFinite(pWork[1])) return;
                const { start } = mDrag;

                if (mDrag.kind === 'corner') {
                    const vx = pWork[0] - start.centerX;
                    const vy = pWork[1] - start.centerY;
                    const dist = Math.max(1e-6, Math.hypot(vx, vy));
                    const ang = Math.atan2(vy, vx);
                    const dDeg = (ang - mDrag.startAng) / TORADIANS;

                    let nextScale = start.scale;
                    let nextAngle = start.angle;

                    if (e.shiftKey && !e.altKey) {
                        // Rotate only in 15° increments
                        nextAngle = normalizeDeg(Math.round((start.angle + dDeg) / 15) * 15);
                    } else if (e.altKey && !e.shiftKey) {
                        // Scale only
                        nextScale = Math.max(0.001, Math.min(50, start.scale * (dist / mDrag.startDist)));
                    } else {
                        nextScale = Math.max(0.001, Math.min(50, start.scale * (dist / mDrag.startDist)));
                        nextAngle = normalizeDeg(start.angle + dDeg);
                    }
                    commitTransform({ scale: nextScale, angle: nextAngle });
                } else {
                    let dx = pWork[0] - mDrag.startWork[0];
                    let dy = pWork[1] - mDrag.startWork[1];
                    if (e.shiftKey) {
                        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
                        else dx = 0;
                    }
                    commitTransform({
                        centerX: start.centerX + dx,
                        centerY: start.centerY + dy,
                    });
                }
                e.isConsumed = true;
                break;
            }

            case 'pointerup':
            case 'pointercancel': {
                if (!mDrag) return;
                if (canvas && canvas.releasePointerCapture && mDrag.pointerId !== undefined) {
                    try { canvas.releasePointerCapture(mDrag.pointerId); } catch (_) { /* ignore */ }
                }
                mDrag = null;
                updateCursor(mHover);
                e.isConsumed = true;
                if (repaint) repaint();
                break;
            }
        }
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown') return;
        if (e.code === 'Escape' && mDrag) {
            const { start } = mDrag;
            mDrag = null;
            commitTransform(start);
            updateCursor(mHover);
            e.isConsumed = true;
        }
    }

    function renderUI(ctx2d) {
        if (!ctx2d || !view || !view.toCanvas) return;
        const t = getAttTrans();
        const dark = isDarkTheme();
        const accent = dark ? '#58a6ff' : '#0969da';
        const halo   = dark ? 'rgba(13, 17, 23, 0.78)' : 'rgba(255, 255, 255, 0.85)';

        // Sample all 4 edges so the frame follows curved conformal / sphere views
        const poly = [];
        for (let i = 0; i < 4; i++) {
            const a = CORNERS[i];
            const b = CORNERS[(i + 1) % 4];
            for (let s = 0; s < EDGE_SAMPLES; s++) {
                const u = s / EDGE_SAMPLES;
                const p = attToCanvas([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], t);
                if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) poly.push(p);
            }
        }
        if (poly.length < 4) return;

        ctx2d.save();

        // Outer halo + dashed accent frame
        ctx2d.beginPath();
        ctx2d.moveTo(poly[0][0], poly[0][1]);
        for (let i = 1; i < poly.length; i++) ctx2d.lineTo(poly[i][0], poly[i][1]);
        ctx2d.closePath();

        ctx2d.lineWidth = 3;
        ctx2d.strokeStyle = halo;
        ctx2d.setLineDash([]);
        ctx2d.stroke();

        ctx2d.lineWidth = 1.5;
        ctx2d.strokeStyle = accent;
        ctx2d.setLineDash([6, 4]);
        ctx2d.stroke();
        ctx2d.setLineDash([]);

        // Center crosshair
        const center = attToCanvas([0, 0], t);
        if (center && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
            const activeCenter = mDrag?.kind === 'center' || mHover?.kind === 'center';
            const arm = activeCenter ? 10 : 8;
            ctx2d.beginPath();
            ctx2d.moveTo(center[0] - arm, center[1]);
            ctx2d.lineTo(center[0] + arm, center[1]);
            ctx2d.moveTo(center[0], center[1] - arm);
            ctx2d.lineTo(center[0], center[1] + arm);
            ctx2d.lineWidth = 3.2;
            ctx2d.strokeStyle = halo;
            ctx2d.stroke();
            ctx2d.lineWidth = 1.5;
            ctx2d.strokeStyle = accent;
            ctx2d.stroke();

            ctx2d.beginPath();
            ctx2d.arc(center[0], center[1], activeCenter ? 4.5 : 3.2, 0, Math.PI * 2);
            ctx2d.fillStyle = activeCenter ? accent : halo;
            ctx2d.fill();
            ctx2d.lineWidth = 1.5;
            ctx2d.strokeStyle = accent;
            ctx2d.stroke();
        }

        // 4 corner handles
        for (let i = 0; i < CORNERS.length; i++) {
            const p = attToCanvas(CORNERS[i], t);
            if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
            const active = (mDrag?.kind === 'corner' && mDrag.index === i)
                || (!mDrag && mHover?.kind === 'corner' && mHover.index === i);
            const r = active ? 6 : 4.5;
            ctx2d.beginPath();
            ctx2d.arc(p[0], p[1], r, 0, Math.PI * 2);
            ctx2d.fillStyle = active ? accent : halo;
            ctx2d.fill();
            ctx2d.lineWidth = 1.8;
            ctx2d.strokeStyle = accent;
            ctx2d.stroke();
        }

        // Subtle label pill near top-left corner or center during drag
        const anchor = attToCanvas(CORNERS[3], t) || center;
        if (anchor && Number.isFinite(anchor[0]) && Number.isFinite(anchor[1])) {
            const label = mDrag
                ? (mDrag.kind === 'corner'
                    ? `scale ${t.scale.toFixed(3)} \u00B7 ${t.angle.toFixed(1)}\u00B0`
                    : `(${t.centerX.toFixed(3)}, ${t.centerY.toFixed(3)})`)
                : `Attractor (${t.absolute ? 'abs' : 'rel'})`;
            ctx2d.font = '11px system-ui, -apple-system, sans-serif';
            const padX = 6;
            const tw = ctx2d.measureText(label).width;
            const bx = anchor[0] + 10;
            const by = anchor[1] - 24;
            ctx2d.fillStyle = dark ? 'rgba(22, 27, 34, 0.86)' : 'rgba(255, 255, 255, 0.9)';
            ctx2d.strokeStyle = accent;
            ctx2d.lineWidth = 1;
            ctx2d.beginPath();
            ctx2d.roundRect ? ctx2d.roundRect(bx, by, tw + padX * 2, 18, 4) : ctx2d.rect(bx, by, tw + padX * 2, 18);
            ctx2d.fill();
            ctx2d.stroke();
            ctx2d.fillStyle = dark ? '#e6edf3' : '#1f2328';
            ctx2d.fillText(label, bx + padX, by + 13);
        }

        ctx2d.restore();
    }

    function buildActionsMenu() {
        const t = getAttTrans();
        return [
            { label: 'Randomize attractor (R)', action: () => pattern.randomize() },
            { label: 'Mutate attractor (N)',    action: () => pattern.mutate() },
            { separator: true },
            {
                label: 'Center at origin',
                disabled: !t.centerX && !t.centerY,
                action: () => { pattern.centerAttTrans(); if (propertiesChanged) propertiesChanged(); },
            },
            {
                label: t.absolute ? 'Convert to relative (to Pattern Box)' : 'Convert to absolute (world)',
                action: () => { pattern.convertAttTransAbsRel(); if (propertiesChanged) propertiesChanged(); },
            },
            {
                label: 'Reset attractor transform',
                action: () => { pattern.resetAttTrans(); if (propertiesChanged) propertiesChanged(); },
            },
            { separator: true },
            { label: 'Restart accumulation (Shift+R)', action: () => pattern.restart() },
        ];
    }

    function getProperties() {
        const num = (key, label, title, min, max, step, width) => ({
            kind: 'number', key, label, title, min, max, step, width,
            get: () => getAttTrans()[key],
            set: (v) => {
                pattern.setAttTrans({ [key]: v });
                if (propertiesChanged) propertiesChanged();
            },
        });
        return [
            {
                kind: 'button',
                text: 'Randomize',
                title: 'Generate random unlocked attractor parameters (R)',
                action: () => pattern.randomize(),
            },
            {
                kind: 'button',
                text: 'Mutate',
                title: 'Slightly perturb unlocked attractor parameters (N)',
                action: () => pattern.mutate(),
            },
            { kind: 'separator' },
            {
                kind: 'group',
                controls: [
                    num('centerX', 'x', 'Attractor center X', -20, 20, 0.01, 6),
                    num('centerY', 'y', 'Attractor center Y', -20, 20, 0.01, 6),
                    num('scale',   'scale', 'Attractor scale', 0.001, 20, 0.005, 6),
                    num('angle',   'angle', 'Attractor rotation (degrees)', -360, 360, 0.5, 6),
                ],
            },
            { kind: 'separator' },
            {
                kind: 'toggle',
                text: 'Abs',
                title: 'Keep attractor transform in world coordinates (unchecked: relative to Pattern Box)',
                get: () => !!getAttTrans().absolute,
                set: (v) => {
                    pattern.setAttTrans({ absolute: !!v });
                    if (propertiesChanged) propertiesChanged();
                },
            },
            {
                kind: 'button',
                text: 'abs\u2194rel',
                title: 'Convert between absolute and relative coordinates without moving the attractor',
                action: () => {
                    pattern.convertAttTransAbsRel();
                    if (propertiesChanged) propertiesChanged();
                },
            },
            {
                kind: 'menu',
                icon: ICON_MENU,
                title: 'Attractor transform actions',
                items: buildActionsMenu,
            },
        ];
    }

    function getContextMenu() {
        return buildActionsMenu();
    }

    function setActive(on) {
        if (!on) {
            mDrag = null;
            mHover = null;
        }
        updateCursor(mHover);
        if (repaint) repaint();
    }

    return {
        name:           'attractorTransform',
        label:          'Attractor',
        key:            'A',
        icon:           ICON_ATTRACTOR,
        group:          'pattern',
        help:           HELP,
        getHint:        () => HELP,
        handleEvent,
        handleKey,
        renderUI,
        getProperties,
        getContextMenu,
        setActive,
    };
}
