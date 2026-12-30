import {
    PatternTransformHandler,
    PatternTransformRenderer,
    parseComponentRef,
    inferLayerProducerId,
} from '../modules.js';

//
//  The Pattern box tool: moves, turns and scales the pattern's box or any
//  shown image of a multi-image pattern (PatternImageArray).
//  - Target-aware PropertyBar: switches live between Pattern Box and individual
//    image transforms (x, y, scale, angle, in-geometry or Flip X/Y, Reset menu).
//  - Pointer constraints: Shift+drag axis-locks move; Shift+corner turns in 15°
//    steps; Alt+corner scales only; Escape cancels a drag or deselects image.
//  - Right-click (and touch long-press) context menu for selection, pivot, and resets.
//

const HELP = 'click or drag any copy to move (Shift: axis lock); drag corners to rotate & scale about pivot ' +
             '(Shift: 15° rotate only, Alt: scale only, Escape: cancel); drag pivot (Shift: snap, Alt/double-click: reset); ' +
             'Ctrl+click sets pivot; right-click for actions';

const ICON_FLIP_X =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round">' +
    '<line x1="12" y1="3" x2="12" y2="21" stroke-dasharray="2 2"/>' +
    '<polygon points="9,7 4,12 9,17" fill="currentColor"/>' +
    '<polygon points="15,7 20,12 15,17"/>' +
    '</svg>';

const ICON_FLIP_Y =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
    'stroke-linecap="round" stroke-linejoin="round">' +
    '<line x1="3" y1="12" x2="21" y2="12" stroke-dasharray="2 2"/>' +
    '<polygon points="7,9 12,4 17,9" fill="currentColor"/>' +
    '<polygon points="7,15 12,20 17,15"/>' +
    '</svg>';

const ICON_MENU_FALLBACK =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';

function PatternBoxTool(host, options = {}) {

    const skin = options.skin || {};
    const box = host.patternBox;
    const getPM = () => (host.getPatternManager ? host.getPatternManager() : null);
    let mHandler = null;
    let mRenderer = null;

    function activeVisLayers() {
        const vis = host.getVisualization ? host.getVisualization() : null;
        const layers = (vis && vis.getLayers) ? vis.getLayers() : [];
        const pm = getPM();
        const activeSlot = box.getActiveSlot ? box.getActiveSlot() : (pm ? pm.getActiveSlot() : null);
        if (!activeSlot) return layers;
        const pid = activeSlot.id;
        const out = [];
        for (const vl of layers) {
            if (!vl || !vl.enabled || !vl.describeCopies) continue;
            const srcCfg = vl.getSourceConfig ? vl.getSourceConfig() : {};
            const layerPid = inferLayerProducerId(srcCfg);
            if (layerPid && layerPid !== pid) continue;
            out.push({
                ...vl,
                describeCopies: () => {
                    const view = vl.describeCopies();
                    if (!view || !Array.isArray(view.entries)) return view;
                    const stripped = view.entries.map(group =>
                        Array.isArray(group)
                            ? group.map(tok => {
                                const p = parseComponentRef(tok);
                                if (!p.producerId) return p.componentId;
                                return p.producerId === pid ? p.componentId : null;
                            }).filter(Boolean)
                            : group
                    ).filter(g => !Array.isArray(g) || g.length > 0);
                    return { ...view, entries: stripped };
                },
            });
        }
        return out;
    }

    function imageTargets() {
        const list = box.imageTransforms ? box.imageTransforms() : null;
        return Array.isArray(list) ? list : [];
    }

    function activeKind() {
        if (mHandler) {
            const sel = mHandler.getSelection();
            return sel ? sel.kind : 'pattern';
        }
        return activeImageId() ? 'image' : (imageTargets().length > 0 ? 'none' : 'pattern');
    }

    function activeImageId() {
        if (mHandler) {
            const sel = mHandler.getSelection();
            return sel && sel.kind === 'image' ? sel.id : null;
        }
        const id = box.getSelectedImage ? box.getSelectedImage() : null;
        return imageTargets().some(t => t.id === id) ? id : null;
    }

    function activeImage() {
        const id = activeImageId();
        if (!id) return null;
        return imageTargets().find(t => t.id === id) || null;
    }

    function selectTarget(id, { box: wantBox = false } = {}) {
        if (id === '__none__') {
            if (mHandler && mHandler.selectNone) mHandler.selectNone();
            return;
        }
        const next = (id && imageTargets().some(t => t.id === id)) ? id : null;
        if (mHandler) {
            if (next) mHandler.selectImage(next);
            else if (wantBox && mHandler.selectPatternBox) mHandler.selectPatternBox();
            else if (mHandler.selectNone) mHandler.selectNone();
            else mHandler.selectImage(null);
        } else {
            if (box.onSelectImage) box.onSelectImage(next);
            box.changed();
        }
    }

    function syncFromHost(id) {
        if (!mHandler) return;
        const next = (id !== undefined) ? id : (box.getSelectedImage ? box.getSelectedImage() : null);
        if (next && imageTargets().some(t => t.id === next)) {
            mHandler.selectImage(next, { silent: true });
        } else if (mHandler.getSelection().kind === 'image' && mHandler.selectNone) {
            mHandler.selectNone({ silent: true });
        }
    }

    if (host.addEventListener) {
        host.addEventListener('patternSelectionChanged', (e) => {
            syncFromHost(e ? e.id : null);
        });
        host.addEventListener('activeProducerChanged', () => {
            if (!mHandler) return;
            const sel = mHandler.getSelection();
            if (sel && sel.kind === 'image' && !findValidImage(sel.id)) {
                mHandler.selectPatternBox?.({ silent: true });
            } else if (sel && sel.kind === 'none' && (getPM()?.getSlotCount?.() || 0) > 1) {
                mHandler.selectPatternBox?.({ silent: true });
            }
        });
    }

    function findValidImage(id) {
        return !!id && imageTargets().some(t => t.id === id);
    }

    function trueChain() {
        return (activeKind() === 'pattern' && host.view && host.view.trueChain) ? host.view.trueChain() : null;
    }

    function make() {
        if (!mHandler) {
            mHandler = PatternTransformHandler({
                config: box.getConfig(),
                onChanged: box.changed,
                canvasTransform: host.canvasTransform,
                overlay: host.canvas.overlay,
                cursorMove: skin.cursors?.move,
                cursorTransform: skin.cursors?.patternTransform,
                getGroup: host.getGroup,
                getVisLayers: activeVisLayers,
                canBend: box.canBend,
                scaleAt: (cpnt) => host.view.scaleAt(cpnt, trueChain()),
                getImageTransforms: box.imageTransforms,
                onSelect:           box.onSelectImage,
                explicitBoxOnly:    true,
            });
        }
        if (!mRenderer) {
            mRenderer = PatternTransformRenderer({
                config: box.getConfig(),
                handler: mHandler,
            });
        }
    }

    // ── Reset helpers ────────────────────────────────────────────────────────

    function resetBox() {
        const ptc = box.getConfig();
        ptc.centerX = 0;
        ptc.centerY = 0;
        ptc.scale = 1;
        ptc.angle = 0;
        ptc.pivotX = 0;
        ptc.pivotY = 0;
        ptc.bendX = 0;
        ptc.bendY = 0;
        box.changed();
    }

    function centerBoxAtOrigin() {
        const ptc = box.getConfig();
        ptc.centerX = 0;
        ptc.centerY = 0;
        box.changed();
    }

    function resetBend() {
        const ptc = box.getConfig();
        ptc.bendX = 0;
        ptc.bendY = 0;
        box.changed();
    }

    function hasCustomPivot() {
        if (mHandler && mHandler.hasCustomPivot) return mHandler.hasCustomPivot();
        const ptc = box.getConfig();
        return !!(ptc.pivotX || ptc.pivotY);
    }

    function resetPivot() {
        if (mHandler && mHandler.resetPivot) {
            mHandler.resetPivot();
            return;
        }
        const ptc = box.getConfig();
        ptc.pivotX = 0;
        ptc.pivotY = 0;
        box.changed();
    }

    function resetImage(img) {
        if (!img) return;
        if (img.reset) img.reset();
        else img.set({ centerX: 0, centerY: 0, scale: 1, angle: 0 });
        if (mHandler && mHandler.resetImagePivot) mHandler.resetImagePivot(img.id);
        box.changed();
    }

    function buildActionsMenu(imgOverride = undefined) {
        const ptc = box.getConfig();
        const targets = imageTargets();
        const img = (imgOverride !== undefined) ? imgOverride : activeImage();
        const items = [];

        if (img) {
            items.push({ label: `Reset ${img.id}`, title: 'Reset image center, scale, angle, and flips', action: () => resetImage(img) });
            if (img.getFlips && img.setFlips) {
                const fl = img.getFlips();
                items.push(
                    { label: fl.flipX ? 'Unflip horizontally' : 'Flip horizontally', action: () => { img.setFlips({ flipX: !fl.flipX }); box.changed(); } },
                    { label: fl.flipY ? 'Unflip vertically'   : 'Flip vertically',   action: () => { img.setFlips({ flipY: !fl.flipY }); box.changed(); } },
                );
            }
            items.push({ separator: true });
            items.push({ label: 'Select Pattern Box', action: () => selectTarget(null, { box: true }) });
        } else if (targets.length > 0) {
            for (const t of targets) {
                items.push({ label: `Select ${t.id}`, action: () => selectTarget(t.id) });
            }
            if (activeKind() === 'none') {
                items.push({ label: 'Select Pattern Box', action: () => selectTarget(null, { box: true }) });
            }
            items.push({ separator: true });
        }

        items.push(
            { label: 'Center box at origin', disabled: !ptc.centerX && !ptc.centerY, action: centerBoxAtOrigin },
            { label: 'Reset pivot',          disabled: !hasCustomPivot(),            action: resetPivot },
        );
        if (box.canBend()) {
            items.push({ label: 'Reset bend', disabled: !ptc.bendX && !ptc.bendY, action: resetBend });
        }
        items.push({ label: 'Reset pattern box', action: resetBox });
        return items;
    }

    // ── PropertyBar ──────────────────────────────────────────────────────────

    function getProperties() {
        const ptc = box.getConfig();
        const getVal = (key) => {
            const img = activeImage();
            return img ? img.get()[key] : ptc[key];
        };
        const setVal = (key, v) => {
            const img = activeImage();
            if (img) {
                img.set({ [key]: v });
                box.changed();
            } else {
                ptc[key] = v;
                box.changed();
            }
        };
        const num = (key, label, title, min, max, step, width) => ({
            kind: 'number', key, label, title, min, max, step, width,
            get: () => getVal(key),
            set: (v) => setVal(key, v),
        });

        const controls = [
            {
                kind: 'choice',
                label: 'producer',
                title: 'Choose which pattern producer this transform frame edits (own box or shared scene box)',
                visible: () => (getPM()?.getSlotCount?.() || 0) > 1,
                options: () => (getPM()?.getSlots?.() || []).map(s => ({
                    value: s.id,
                    label: s.transformMode === 'own' ? `${s.id} (own)` : `${s.id} (shared)`,
                })),
                get: () => getPM()?.getActiveId?.() || '',
                set: (id) => {
                    const pm = getPM();
                    if (!pm || !id || id === pm.getActiveId?.()) return;
                    pm.setActiveSlot(id);
                    selectTarget(null, { box: true });
                },
            },
            {
                kind: 'choice',
                label: 'target',
                title: 'Edit an individual pattern image or the Pattern Box',
                visible: () => imageTargets().length > 0,
                options: () => [
                    ...(activeKind() === 'none' ? [{ value: '__none__', label: 'None' }] : []),
                    { value: '', label: 'Pattern Box' },
                    ...imageTargets().map(t => ({ value: t.id, label: t.id })),
                ],
                get: () => {
                    const k = activeKind();
                    if (k === 'image') return activeImageId() || '';
                    return k === 'none' ? '__none__' : '';
                },
                set: (v) => {
                    if (v === '__none__') selectTarget('__none__');
                    else if (v === '') selectTarget(null, { box: true });
                    else selectTarget(v);
                },
            },
            { kind: 'group', title: 'centre', visible: () => activeKind() !== 'none', controls: [
                num('centerX', 'x', 'centre X of the active target', -10, 10, 0.001, 6),
                num('centerY', 'y', 'centre Y of the active target', -10, 10, 0.001, 6),
            ] },
            { kind: 'group', title: 'size and turn', visible: () => activeKind() !== 'none', controls: [
                num('scale', 'scale', 'size of the active target', 0.0001, 100, 0.001, 6),
                num('angle', 'angle', 'turn of the active target, degrees', -360, 360, 0.1, 5),
            ] },
        ];

        if (box.canBend()) {
            controls.push({
                kind: 'toggle',
                icon: skin.icons?.geometry,
                visible: () => activeKind() === 'pattern',
                title: 'move, turn and scale the pattern in the geometry of the group (the hyperbolic plane, the sphere, ' +
                       'the local disks of a Kleinian group): the picture keeps its size in the pattern and bends; ' +
                       'off: in the plane, as before',
                get: () => ptc.geometric !== false,
                set: (v) => { ptc.geometric = v; box.changed(); },
            });
        }

        controls.push(
            {
                kind: 'toggle',
                icon: ICON_FLIP_X,
                visible: () => !!(activeImage() && activeImage().getFlips),
                title: 'Flip selected image horizontally',
                get: () => !!(activeImage()?.getFlips?.().flipX),
                set: (v) => { const img = activeImage(); if (img?.setFlips) { img.setFlips({ flipX: !!v }); box.changed(); } },
            },
            {
                kind: 'toggle',
                icon: ICON_FLIP_Y,
                visible: () => !!(activeImage() && activeImage().getFlips),
                title: 'Flip selected image vertically',
                get: () => !!(activeImage()?.getFlips?.().flipY),
                set: (v) => { const img = activeImage(); if (img?.setFlips) { img.setFlips({ flipY: !!v }); box.changed(); } },
            },
            {
                kind: 'menu',
                icon: skin.icons?.menu || ICON_MENU_FALLBACK,
                title: 'Pattern box & image transform actions',
                items: () => buildActionsMenu(),
            },
            { kind: 'hint' },
        );

        return controls;
    }

    // ── Canvas right-click / long-press context menu ─────────────────────────

    function getContextMenu(e) {
        make();
        const wpnt = (e && Number.isFinite(e.canvasX) && Number.isFinite(e.canvasY) && host.view)
            ? host.view.toWorld([e.canvasX, e.canvasY], trueChain()).pnt
            : (e ? e.wpnt : null);

        const cands = wpnt && mHandler.candidatesAtWorld ? mHandler.candidatesAtWorld(wpnt) : [];
        const imgUnderId = cands.find(id => id !== null) || null;
        const curImg = activeImage();
        const ptc = box.getConfig();
        const items = [];

        if (imgUnderId && imgUnderId !== activeImageId()) {
            items.push({
                label: `Select ${imgUnderId}`,
                action: () => {
                    if (wpnt && mHandler.selectCopyAtWorld && mHandler.selectCopyAtWorld(wpnt, imgUnderId)) return;
                    selectTarget(imgUnderId);
                },
            });
        }
        if (activeKind() !== 'pattern') {
            items.push({ label: 'Select Pattern Box', action: () => selectTarget(null, { box: true }) });
        }
        if (items.length) items.push({ separator: true });

        const targetImg = curImg || (imgUnderId ? imageTargets().find(t => t.id === imgUnderId) : null);
        if (targetImg) {
            items.push({ label: `Reset ${targetImg.id}`, action: () => resetImage(targetImg) });
            if (targetImg.getFlips && targetImg.setFlips) {
                const fl = targetImg.getFlips();
                items.push(
                    { label: fl.flipX ? `Unflip ${targetImg.id} horizontally` : `Flip ${targetImg.id} horizontally`,
                      action: () => { targetImg.setFlips({ flipX: !fl.flipX }); box.changed(); } },
                    { label: fl.flipY ? `Unflip ${targetImg.id} vertically`   : `Flip ${targetImg.id} vertically`,
                      action: () => { targetImg.setFlips({ flipY: !fl.flipY }); box.changed(); } },
                );
            }
            items.push({ separator: true });
        }

        if (wpnt && mHandler.setPivotWorld && activeKind() !== 'none') {
            items.push({ label: 'Set pivot here', action: () => mHandler.setPivotWorld(wpnt) });
        }
        items.push(
            { label: 'Reset pivot',          disabled: !hasCustomPivot(),            action: resetPivot },
            { label: 'Center box at origin', disabled: !ptc.centerX && !ptc.centerY, action: centerBoxAtOrigin },
        );
        if (box.canBend()) {
            items.push({ label: 'Reset bend', disabled: !ptc.bendX && !ptc.bendY, action: resetBend });
        }
        items.push({ label: 'Reset pattern box', action: resetBox });
        return items;
    }

    return {
        name:  'patternTransform',
        label: 'Pattern box',
        key:   'M',
        icon:  skin.images?.patternTransform,
        group: 'view',
        help:  HELP,
        cursor: skin.cursors?.move || 'move',
        getProperties,
        getContextMenu,
        setActive: (on) => {
            if (on) {
                make();
                syncFromHost();
                if (mHandler && mHandler.getSelection()?.kind === 'none' && (getPM()?.getSlotCount?.() || 0) > 1) {
                    mHandler.selectPatternBox?.({ silent: true });
                }
            } else if (mHandler) {
                mHandler.cancelDrag();
            }
        },
        handleEvent: (e) => {
            make();
            e.wpnt = host.view.toWorld([e.canvasX, e.canvasY], trueChain()).pnt;
            mHandler.handleEvent(e);
        },
        handleKey: (e) => {
            if (mHandler) mHandler.handleKey(e);
        },
        // the pattern box lives in the un-folded true world (not the anchored copy A.trans)
        usesTrueWorld: () => activeKind() === 'pattern',
        // the box, drawn by the GPU pass through the view's chain or on the 2D canvas
        getOverlayGeometry: () => mRenderer ? mRenderer.getOverlayGeometry() : null,
        renderUI: (ctx, canvasTransform) => { if (mRenderer) mRenderer.renderUI(ctx, canvasTransform); },
    };
}

export {
    PatternBoxTool,
};
