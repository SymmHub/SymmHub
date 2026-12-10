//
//  DepthTool.js — SymDraw adapter for the shared on-canvas Z-height brush tool
//  (DepthPaintCore.js). Supports BOTH image frames/fills AND vector shapes/paths/tiles.
//

import {
    createDepthPaintTool,
    composeTransforms,
    quadUV,
    handleDepthKey,
} from './modules.js';

const ICON = new URL('./res/btn_depth.svg', import.meta.url).pathname;
const COPY_OUTLINE_STYLE = {
    width: 1.3,
    color: [0, 0, 0, 0.85],
    dash: 6,
    gap: 4,
    halo: [1, 1, 1, 0.85],
    haloWidth: 3.2,
};

function DepthTool(par) {

    const mEditor = par.editor;
    const mView = mEditor.view;
    const mDoc = mEditor.document;

    // ── Paintable items & selection sync ─────────────────────────────────────

    function paintableItems() {
        const out = [];
        const add = (item) => {
            if (!item || item.visible === false) return;
            if (item.type === 'group') {
                for (const c of item.children || []) add(c);
            } else if (mEditor.heightTargetOf(item.id)) {
                out.push(item);
            }
        };
        for (const layer of mDoc.getLayers()) {
            if (!layer.isVisible() || layer.isLocked()) continue;
            for (const item of layer.getItems()) add(item);
        }
        return out;
    }

    function firstPaintableIn(item) {
        if (!item || item.visible === false) return null;
        if (item.type === 'group') {
            for (const c of (item.children || []).slice().reverse()) {
                const found = firstPaintableIn(c);
                if (found) return found;
            }
            return null;
        }
        return mEditor.heightTargetOf(item.id) ? item : null;
    }

    function isEditableTarget(id) {
        if (!id || !mEditor.heightTargetOf(id)) return false;
        const at = mDoc.findItem(id);
        return !!(at && !at.layer.isLocked() && mDoc.isItemShown(id));
    }

    function resolveSelectedCopy(current) {
        let copy = (current && isEditableTarget(current.id)) ? current : null;
        const sel = mEditor.getSelection();
        if (sel.length > 0) {
            const s0 = sel[0];
            if (!copy || (s0.id !== copy.id && s0.id !== copy.pickId)) {
                if (isEditableTarget(s0.id)) {
                    copy = { id: s0.id, pickId: s0.id, frame: s0.frame || null, frameInv: s0.frameInv || null, syncedWithSelection: true };
                } else {
                    const member = firstPaintableIn(mDoc.getItem(s0.id));
                    if (member && isEditableTarget(member.id)) {
                        copy = { id: member.id, pickId: s0.id, frame: s0.frame || null, frameInv: s0.frameInv || null, syncedWithSelection: true };
                    }
                }
            }
        } else if (copy && copy.syncedWithSelection) {
            copy = null;
        }
        return copy;
    }

    function onSelectCopy(copy) {
        if (!copy) {
            mEditor.clearSelection();
            return;
        }
        copy.syncedWithSelection = true;
        mEditor.getLiveHeightField(copy.id);
        mEditor.setSelection([{
            id:       copy.pickId || copy.id,
            frame:    copy.frame || null,
            frameInv: copy.frameInv || null,
        }]);
    }

    // ── Coordinate transforms & picking ──────────────────────────────────────

    function worldToFieldPt(wpnt, frame, quad, field) {
        if (!wpnt || !quad || !field) return null;
        const p = mEditor.mapWorld(frame, wpnt);
        if (!p || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
        const uv = quadUV(p, quad);
        if (!uv || !Number.isFinite(uv.u) || !Number.isFinite(uv.v)) return null;
        return [uv.u*field.width, uv.v*field.height];
    }

    function fieldToWorld(fx, fy, frameInv, quad, field) {
        if (!quad || !field || !(field.width > 0 && field.height > 0)) return null;
        const u = fx/field.width;
        const v = fy/field.height;
        const p = [
            quad[6] + u*(quad[4] - quad[6]) + v*(quad[0] - quad[6]),
            quad[7] + u*(quad[5] - quad[7]) + v*(quad[1] - quad[7]),
        ];
        const w = mEditor.mapWorld(frameInv, p);
        return (w && Number.isFinite(w[0]) && Number.isFinite(w[1])) ? w : null;
    }

    function isIdentityFrame(frame, at = [0, 0]) {
        if (!frame) return true;
        const p0 = mEditor.mapWorld(frame, at);
        if (!p0 || Math.hypot(p0[0] - at[0], p0[1] - at[1]) > 1e-6) return false;
        const px = [at[0] + 0.05, at[1]];
        const py = [at[0], at[1] + 0.05];
        const qx = mEditor.mapWorld(frame, px);
        const qy = mEditor.mapWorld(frame, py);
        return Math.hypot(qx[0] - px[0], qx[1] - px[1]) < 1e-5
            && Math.hypot(qy[0] - py[0], qy[1] - py[1]) < 1e-5;
    }

    function pickTopmostAt(wpnt, canvasPt = null, e = null) {
        if (!wpnt) return null;
        const hit = mEditor.hitTest(wpnt, canvasPt, mEditor.pickTolerance(e));
        if (!hit) return null;
        const spriteItem = (hit.holder && hit.holder.type !== 'group') ? hit.holder : firstPaintableIn(hit.item);
        if (!spriteItem || !isEditableTarget(spriteItem.id)) return null;
        const isId = isIdentityFrame(hit.frame, wpnt);
        return {
            id:       spriteItem.id,
            pickId:   hit.item.id,
            frame:    isId ? null : hit.frame,
            frameInv: isId ? null : hit.frameInv,
        };
    }

    function getFieldContext(copyOrId) {
        const isObj = copyOrId && typeof copyOrId === 'object';
        const id = isObj ? copyOrId.id : copyOrId;
        const frame = isObj ? copyOrId.frame : null;
        const frameInv = isObj ? copyOrId.frameInv : null;
        if (!id) return null;
        const entry = mEditor.getLiveHeightField(id);
        if (!entry || !entry.field || !entry.quad) return null;
        const { field, quad } = entry;
        return {
            id,
            field,
            mask:      mEditor.getLiveAlphaMask(id, field.width, field.height),
            toField:   (wpnt) => worldToFieldPt(wpnt, frame, quad, field),
            fromField: (fx, fy) => fieldToWorld(fx, fy, frameInv, quad, field),
        };
    }

    return createDepthPaintTool({
        storageKey:   'symdraw_depth_brush',
        icon:         ICON,
        targetLabel:  'shape',
        targetTitle:  'Selected shape whose Z-height map is painted',
        maskedTitle:  'Only on shape: scale paint by shape/image opacity (skip transparent background)',
        rangeConfig:  { min: 0.001, max: 100, step: 0.01, digits: 3 },
        depthConfig:  { min: -100, max: 100, step: 0.01, digits: 3 },
        includeHint:  false,
        extraProperties: [{
            kind:    'label',
            text:    'heights show with sprites on',
            title:   'the colour layers sort by Z-heights only while sprites are on (in Pattern Settings)',
            visible: () => !mEditor.maps().ctx.sprites,
        }],
        repaint:           mEditor.repaint,
        propertiesChanged: mEditor.propertiesChanged,
        listTargets:       () => paintableItems().map(it => ({ id: it.id, label: it.id })),
        resolveSelectedCopy,
        selectTargetById:  (id) => (isEditableTarget(id) ? { id, pickId: id, frame: null, frameInv: null } : null),
        onSelectCopy,
        getDefaultCopy: () => {
            const list = paintableItems();
            if (!list.length) return null;
            const id = list[list.length - 1].id;
            return { id, pickId: id, frame: null, frameInv: null };
        },
        getActiveId: (sel) => {
            if (sel) return sel.id;
            const list = paintableItems();
            return list.length ? list[list.length - 1].id : null;
        },
        pickTopmostAt,
        isInsideCopy: (wpnt, copy, brush) => {
            const entry = mEditor.getLiveHeightField(copy.id);
            if (!entry || !entry.field || !entry.quad) return false;
            const fPt = worldToFieldPt(wpnt, copy.frame, entry.quad, entry.field);
            if (!fPt) return false;
            const padPx = (brush.tool === 'gradient') ? 24 : Math.max(brush.radius, 12);
            return fPt[0] >= -padPx && fPt[0] <= entry.field.width + padPx
                && fPt[1] >= -padPx && fPt[1] <= entry.field.height + padPx;
        },
        getFieldContext,
        updateLive: (id, field, dirtyBox) => mEditor.updateLiveHeight(id, field, dirtyBox),
        commitLive: (id, opts) => mEditor.commitLiveHeight(id, opts),
        cancelLive: (id) => mEditor.cancelLiveHeight(id),
        getHeightScale:     (id) => mEditor.itemHeightScale(id) || 0,
        setHeightScale:     (id, v) => mEditor.setItemHeightScale(id, v),
        getDepth:           (id) => mEditor.itemDepth(id),
        setDepth:           (id, v) => mEditor.setItemDepth(id, v, { mergeKey: 'depth' }),
        canOpenDepthWindow: (id) => mEditor.canEditDepth(id),
        openDepthWindow:    (id) => mEditor.editDepth(id),
        buildCopyOutline: (geo, copy) => {
            const item = mDoc.getItem(copy.id);
            if (item) mEditor.outlineGeometry(geo, mEditor.itemWorldPath(item, copy.frameInv), COPY_OUTLINE_STYLE);
        },
        toCanvas: (w) => mView.toCanvas(w),
        onActivate: (on) => { if (on) mEditor.setSelectedVertex(null); },
        onWorldChange: mEditor.onToolWorldChange,
        carryCopy: (copy, H) => {
            const Hinv = H.getInverse();
            return {
                ...copy,
                frame:    composeTransforms(Hinv, copy.frame),
                frameInv: composeTransforms(copy.frameInv, H),
            };
        },
        onKeyDown: (e, api) => {
            const ctrl = e.ctrlKey || e.metaKey;
            const k = e.key ? e.key.toLowerCase() : '';
            // Preserve the locked copy across Ctrl+Z / Ctrl+Y so undoing a brush stroke doesn't drop the copy
            if (ctrl && (k === 'z' || k === 'y')) {
                if (api.isStroking()) api.endStroke(true);
                const cur = api.resolveSelected();
                const saved = cur ? { ...cur } : null;
                if (mEditor.handleCommonKey(e)) {
                    if (saved && isEditableTarget(saved.id)) api.selectCopy(saved);
                    else api.selectCopy(null);
                    if (mEditor.propertiesChanged) mEditor.propertiesChanged();
                    mEditor.repaint();
                    return true;
                }
            }
            if (mEditor.handleCommonKey(e)) return true;
            if (handleDepthKey(mEditor, e)) return true;
            return false;
        },
    });
}

export { DepthTool };
