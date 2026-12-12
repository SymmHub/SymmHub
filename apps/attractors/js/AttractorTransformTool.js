//
//  AttractorTransformTool.js
//
//  Direct-manipulation canvas tool (key: A) for positioning, scaling, and
//  rotating the chaotic attractor transform (`attTrans`) directly on the canvas,
//  with a contextual PropertyBar and right-click context menu.
//
//  Coordinate spaces:
//   - attTrans.autoFitBox === true:  canonical group space G0 (mapped via Tg <-> world e.wpnt)
//   - attTrans.autoFitBox === false & absolute === true:  world space (e.wpnt)
//   - attTrans.autoFitBox === false & absolute === false: pattern buffer space (e.simPnt)
//

import {
    TORADIANS,
    cAdd,
    cSub,
    cMul,
    cDiv,
    cPolar,
    worldPointToGroup,
    groupPointToWorld,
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
        getGroupTransform,
        view,
        repaint,
        propertiesChanged,
    } = ctx;

    let mHover = null;   // null | { kind: 'center' | 'corner' | 'body', index?: number }
    let mDrag  = null;   // active drag state

    function getAttTrans() {
        return pattern.getAttTransConfig();
    }

    function getGroupTrans() {
        if (typeof getGroupTransform === 'function') return getGroupTransform();
        if (typeof pattern.getGroupTransform === 'function') return pattern.getGroupTransform();
        return null;
    }

    function workPointFromEvent(e) {
        const t = getAttTrans();
        if (t.autoFitBox) {
            return e.wpnt ? worldPointToGroup(e.wpnt, getGroupTrans()) : e.wpnt;
        }
        return t.absolute ? e.wpnt : e.simPnt;
    }

    function attToWork(pAtt, t = getAttTrans()) {
        const s = cPolar(t.scale, t.angle * TORADIANS);
        return cAdd(cMul(s, pAtt), [t.centerX, t.centerY]);
    }

    function workToAtt(pWork, t = getAttTrans()) {
        const s = cPolar(Math.max(1e-9, t.scale), t.angle * TORADIANS);
        return cDiv(cSub(pWork, [t.centerX, t.centerY]), s);
    }

    function attToWorld(pAtt, t = getAttTrans()) {
        const w = attToWork(pAtt, t);
        if (t.autoFitBox) {
            return groupPointToWorld(w, getGroupTrans());
        }
        if (!t.absolute) {
            const out = [0, 0];
            patternTransform.transform(w, out);
            return out;
        }
        return w;
    }

    function attToCanvas(pAtt, t = getAttTrans()) {
        const world = attToWorld(pAtt, t);
        return view.shownAt ? view.shownAt(world) : view.toCanvas(world);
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

        // 1. Corner handles (visible on front side of sphere / viewport)
        for (let i = 0; i < CORNERS.length; i++) {
            const p = attToCanvas(CORNERS[i]);
            if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
            const dx = cx - p[0], dy = cy - p[1];
            if (dx * dx + dy * dy <= r2) {
                return { kind: 'corner', index: i };
            }
        }

        // 2. Center crosshair handle
        const c = attToCanvas([0, 0]);
        if (c && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
            const dx = cx - c[0], dy = cy - c[1];
            if (dx * dx + dy * dy <= r2) {
                return { kind: 'center' };
            }
        }

        // 3. Strictly inside the [-FRAME_R, FRAME_R]^2 attractor frame (reject empty space off-sphere)
        if (e.wpntExact === false) return null;
        const pWork = workPointFromEvent(e);
        if (!pWork || !Number.isFinite(pWork[0]) || !Number.isFinite(pWork[1])) return null;
        const t = getAttTrans();
        const pAtt = workToAtt(pWork, t);
        if (!Number.isFinite(pAtt[0]) || !Number.isFinite(pAtt[1])) return null;
        if (Math.abs(pAtt[0]) <= FRAME_R && Math.abs(pAtt[1]) <= FRAME_R) {
            return { kind: 'body' };
        }

        return null;
    }

    function updateCursor(hit) {
        if (!canvas || !canvas.style) return;
        if (mDrag) {
            canvas.style.cursor = mDrag.kind === 'corner' ? 'grabbing' : 'move';
            return;
        }
        if (!hit) {
            canvas.style.cursor = '';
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
                const hit = hitTest(e);
                if (!hit) return;
                const pWork = workPointFromEvent(e);
                if (!pWork || !Number.isFinite(pWork[0]) || !Number.isFinite(pWork[1])) return;
                const t = getAttTrans();
                const start = {
                    autoFitBox: t.autoFitBox,
                    absolute:   t.absolute,
                    centerX:    t.centerX,
                    centerY:    t.centerY,
                    scale:      t.scale,
                    angle:      t.angle,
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

        // Sample all 4 edges as visible runs (avoids straight chords across back of sphere)
        const runs = [];
        let curRun = null;
        for (let i = 0; i < 4; i++) {
            const a = CORNERS[i];
            const b = CORNERS[(i + 1) % 4];
            for (let s = 0; s <= EDGE_SAMPLES; s++) {
                const u = s / EDGE_SAMPLES;
                const p = attToCanvas([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], t);
                if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
                    if (!curRun) { curRun = [p]; runs.push(curRun); }
                    else curRun.push(p);
                } else {
                    curRun = null;
                }
            }
        }

        ctx2d.save();

        // Outer halo + dashed accent frame
        if (runs.length > 0) {
            const traceRuns = () => {
                ctx2d.beginPath();
                for (const run of runs) {
                    if (run.length < 2) continue;
                    ctx2d.moveTo(run[0][0], run[0][1]);
                    for (let i = 1; i < run.length; i++) ctx2d.lineTo(run[i][0], run[i][1]);
                }
            };

            traceRuns();
            ctx2d.lineWidth = 3;
            ctx2d.strokeStyle = halo;
            ctx2d.setLineDash([]);
            ctx2d.stroke();

            traceRuns();
            ctx2d.lineWidth = 1.5;
            ctx2d.strokeStyle = accent;
            ctx2d.setLineDash([6, 4]);
            ctx2d.stroke();
            ctx2d.setLineDash([]);
        }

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
                : (t.autoFitBox ? 'Attractor' : `Attractor (${t.absolute ? 'abs' : 'rel'})`);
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
        const autoFit = !!t.autoFitBox;
        const items = [
            { label: 'Randomize attractor (R)', action: () => pattern.randomize() },
            { label: 'Mutate attractor (N)',    action: () => pattern.mutate() },
            { separator: true },
        ];
        if (autoFit) {
            items.push(
                {
                    label: 'Center on domain',
                    action: () => { pattern.centerAttTrans(); if (propertiesChanged) propertiesChanged(); },
                },
                {
                    label: 'Fit attractor to domain',
                    action: () => {
                        if (pattern.fitAttTransToDomain) pattern.fitAttTransToDomain();
                        else pattern.resetAttTrans();
                        if (propertiesChanged) propertiesChanged();
                    },
                },
            );
        } else {
            items.push(
                {
                    label: 'Center at origin',
                    disabled: !t.centerX && !t.centerY,
                    action: () => { pattern.centerAttTrans(); if (propertiesChanged) propertiesChanged(); },
                },
                {
                    label: t.absolute ? 'Convert to relative (to Pattern Box)' : 'Convert to absolute (world)',
                    action: () => { pattern.convertAttTransAbsRel(); if (propertiesChanged) propertiesChanged(); },
                },
            );
        }
        items.push(
            {
                label: 'Reset attractor transform',
                action: () => { pattern.resetAttTrans(); if (propertiesChanged) propertiesChanged(); },
            },
            { separator: true },
            { label: 'Restart accumulation (Shift+R)', action: () => pattern.restart() },
        );
        return items;
    }

    function getProperties() {
        const t = getAttTrans();
        const autoFit = !!t.autoFitBox;
        const num = (key, label, title, min, max, step, width) => ({
            kind: 'number', key, label, title, min, max, step, width,
            get: () => getAttTrans()[key],
            set: (v) => {
                pattern.setAttTrans({ [key]: v });
                if (propertiesChanged) propertiesChanged();
            },
        });
        const props = [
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
                    num('centerX', 'x', 'Attractor center X (relative to symmetry group)', -20, 20, 0.01, 6),
                    num('centerY', 'y', 'Attractor center Y (relative to symmetry group)', -20, 20, 0.01, 6),
                    num('scale',   'scale', 'Attractor scale (relative to symmetry group)', 0.001, 20, 0.005, 6),
                    num('angle',   'angle', 'Attractor rotation in degrees', -360, 360, 0.5, 6),
                ],
            },
            { kind: 'separator' },
        ];
        if (autoFit) {
            props.push({
                kind: 'button',
                text: 'Fit FD',
                title: 'Center and scale the attractor to the symmetry group fundamental domain',
                action: () => {
                    if (pattern.fitAttTransToDomain) pattern.fitAttTransToDomain();
                    else pattern.resetAttTrans();
                    if (propertiesChanged) propertiesChanged();
                },
            });
        } else {
            props.push(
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
            );
        }
        props.push({
            kind: 'menu',
            icon: ICON_MENU,
            title: 'Attractor transform actions',
            items: buildActionsMenu,
        });
        return props;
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
