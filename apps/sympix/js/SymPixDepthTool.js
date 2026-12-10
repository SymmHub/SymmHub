//
//  SymPixDepthTool.js — SymPix adapter for the shared on-canvas Z-height brush tool
//  (lib/drawlib/DepthPaintCore.js via lib/drawlib/drawlib.js).
//

import {
    iPoint,
    CrownCalculator,
    fastFoldToITransform,
    poseToWorld,
    poseToPattern,
    createDepthPaintTool,
} from './modules.js';

const TORADIANS = Math.PI / 180;
const MAX_FOLD_ITERS = 200;
const COPY_GRID_RADIUS = 7;
const COPY_MAX_TILES = 16;

function applyITransform(t, p) {
    if (!t || !p) return p;
    const r = t.transform(iPoint([p[0], p[1]]));
    return [r.v[0], r.v[1]];
}

function composeITransforms(a, b) {
    if (!a) return b ? b.getCopy() : null;
    if (!b) return a.getCopy();
    const r = a.getCopy();
    r.concat(b);
    return r;
}

function isIdentityTransform(t, p) {
    if (!t) return true;
    const p0 = applyITransform(t, p);
    if (Math.hypot(p0[0] - p[0], p0[1] - p[1]) > 1e-6) return false;
    const px = [p[0] + 0.05, p[1]];
    const py = [p[0], p[1] + 0.05];
    const qx = applyITransform(t, px);
    const qy = applyITransform(t, py);
    return Math.hypot(qx[0] - px[0], qx[1] - px[1]) < 1e-5
        && Math.hypot(qy[0] - py[0], qy[1] - py[1]) < 1e-5;
}

function sameFrameAt(a, b, wpnt) {
    if (!a && !b) return true;
    if (!a || !b) return false;
    const qa = applyITransform(a, wpnt);
    const qb = applyITransform(b, wpnt);
    if (Math.hypot(qa[0] - qb[0], qa[1] - qb[1]) > 1e-5) return false;
    const probe = [wpnt[0] + 0.05, wpnt[1] + 0.03];
    const pa = applyITransform(a, probe);
    const pb = applyITransform(b, probe);
    return Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 1e-4;
}

function foldSides(group, word) {
    if (!group || !word) return [];
    const trs = group.getReverseITransforms ? group.getReverseITransforms() : null;
    if (!trs) return null;
    const words = trs.map(t => (t && t.getWord && t.getWord()) || '');
    const sides = [];
    for (let i = 0; i < word.length; ) {
        let g = -1;
        for (let k = 0; k < words.length; k++) {
            if (words[k] && word.startsWith(words[k], i) && (g < 0 || words[k].length > words[g].length)) g = k;
        }
        if (g < 0) return null;
        sides.push(g);
        i += words[g].length;
    }
    return sides;
}

function viewListsId(entries, id) {
    if (!Array.isArray(entries) || !entries.length) return true;
    for (const coset of entries) {
        if (Array.isArray(coset) && coset.includes(id)) return true;
    }
    return false;
}

function imageToPattern(c, u) {
    const a = (c.angle || 0) * TORADIANS;
    const s = (c.scale === undefined) ? 1 : c.scale;
    const ca = Math.cos(a), sa = Math.sin(a);
    return [
        (c.centerX || 0) + s * (ca * u[0] - sa * u[1]),
        (c.centerY || 0) + s * (sa * u[0] + ca * u[1]),
    ];
}

function patternToImage(c, p) {
    const a = (c.angle || 0) * TORADIANS;
    const s = ((c.scale === undefined) ? 1 : c.scale) || 1e-9;
    const ca = Math.cos(a), sa = Math.sin(a);
    const dx = p[0] - (c.centerX || 0), dy = p[1] - (c.centerY || 0);
    return [(ca * dx + sa * dy) / s, (-sa * dx + ca * dy) / s];
}

/** Map image-local u in [-1, 1]^2 (taking flipX/flipY into account) to HeightField pixel coords [fx, fy]. */
export function imageUToField(u, fw, fh, flipX = false, flipY = false) {
    const sx = flipX ? (0.5 - 0.5 * u[0]) : (0.5 + 0.5 * u[0]);
    const sy = flipY ? (0.5 + 0.5 * u[1]) : (0.5 - 0.5 * u[1]);
    const ts = Math.max(fw, fh);
    return [(sx - 0.5) * ts + 0.5 * fw, (sy - 0.5) * ts + 0.5 * fh];
}

/** Inverse of imageUToField: map HeightField pixel coords [fx, fy] back to image-local u in [-1, 1]^2. */
export function fieldToImageU(fx, fy, fw, fh, flipX = false, flipY = false) {
    const ts = Math.max(fw, fh);
    const sx = (fx - 0.5 * fw) / ts + 0.5;
    const sy = (fy - 0.5 * fh) / ts + 0.5;
    return [flipX ? (1 - 2 * sx) : (2 * sx - 1), flipY ? (2 * sy - 1) : (1 - 2 * sy)];
}

/**
 * Create the SymPix on-canvas Z-height painting tool.
 */
export function createSymPixDepthTool(par) {

    const mGetImages = par.getImages || (() => []);
    const mGetSelectedId = par.getSelectedId || (() => null);
    const mSetSelectedId = par.setSelectedId || (() => {});
    const mGetGroup = par.getGroup || (() => null);
    const mGetPtc = par.getPatternTransformConfig || (() => ({ centerX: 0, centerY: 0, scale: 1, angle: 0, bendX: 0, bendY: 0 }));
    const mGetVisLayers = par.getVisLayers || (() => []);
    const mRepaint = par.repaint || (() => {});
    const mPropertiesChanged = par.propertiesChanged || (() => {});
    const mGetOpenDepthEditor = (typeof par.getOpenDepthEditor === 'function')
        ? par.getOpenDepthEditor
        : () => par.openDepthEditor || null;

    let mCopyGroup = null;
    const mCrowns = new Map();

    // ── Image & symmetry-copy resolution ─────────────────────────────────────

    function enabledImages() {
        return (mGetImages() || []).filter(img => img && img.getTransform && (!img.isEnabled || img.isEnabled()));
    }

    function imageById(id) {
        if (!id) return null;
        return enabledImages().find(im => im.getId && im.getId() === id) || null;
    }

    function syncGroup(selectedCopy) {
        const g = mGetGroup();
        if (g !== mCopyGroup) {
            mCopyGroup = g;
            mCrowns.clear();
            if (selectedCopy) {
                return { img: selectedCopy.img, id: selectedCopy.id, frame: null, frameInv: null };
            }
        }
        return selectedCopy;
    }

    function resolveSelectedCopy(current) {
        let copy = syncGroup(current);
        const list = enabledImages();
        if (!list.length) return null;
        const hostId = mGetSelectedId();
        if (copy) {
            const stillPresent = list.includes(copy.img);
            const curId = copy.img.getId ? copy.img.getId() : copy.id;
            if (!stillPresent) {
                copy = null;
            } else if (hostId && hostId !== curId) {
                const match = list.find(im => im.getId && im.getId() === hostId);
                copy = match ? { img: match, id: hostId, frame: null, frameInv: null } : null;
            } else {
                copy.id = curId;
            }
        }
        return copy;
    }

    function activeImage(sel) {
        if (sel && sel.img) return sel.img;
        const list = enabledImages();
        if (!list.length) return null;
        const id = mGetSelectedId();
        return (id && list.find(img => img.getId && img.getId() === id)) || list[0];
    }

    function foldWorldPoint(group, wpnt) {
        if (!group || !wpnt) return null;
        const extract = (res) => {
            if (!res || !res.pnt || !res.transform) return null;
            const word = (res.word !== undefined && res.word !== null)
                ? res.word
                : (res.transform.getWord ? res.transform.getWord() : '');
            return { pnt: [res.pnt.v[0], res.pnt.v[1]], transform: res.transform, word };
        };
        try {
            if (typeof group.getFundDomain === 'function' && typeof group.getSplanes === 'function') {
                const res = extract(fastFoldToITransform(group, iPoint([wpnt[0], wpnt[1]]), { maxIterations: MAX_FOLD_ITERS, lazyPlan: true }));
                if (res) return res;
            }
        } catch (_e) { /* fallback */ }
        if (typeof group.toFundDomain === 'function') {
            return extract(group.toFundDomain({ pnt: iPoint([wpnt[0], wpnt[1]]), maxIterations: MAX_FOLD_ITERS }));
        }
        return null;
    }

    function imageWorldBox(c, ptc) {
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (const u of corners) {
            const w = poseToWorld(ptc, imageToPattern(c, u));
            if (w[0] < x0) x0 = w[0];
            if (w[0] > x1) x1 = w[0];
            if (w[1] < y0) y0 = w[1];
            if (w[1] > y1) y1 = w[1];
        }
        return {
            cx:   0.5 * (x0 + x1),
            cy:   0.5 * (y0 + y1),
            half: Math.max(1e-6, 0.5 * Math.max(x1 - x0, y1 - y0)),
        };
    }

    function crownCopiesFor(group, img, c, ptc) {
        if (!group || typeof group.toFundDomain !== 'function') return [];
        const box = imageWorldBox(c, ptc);
        const id = img.getId ? img.getId() : '';
        const key = `${box.cx.toFixed(5)} ${box.cy.toFixed(5)} ${box.half.toFixed(5)}`;
        let entry = mCrowns.get(id);
        if (!entry || entry.key !== key) {
            let rev = [];
            try {
                rev = CrownCalculator.calculate(
                    group,
                    { centerX: box.cx, centerY: box.cy, scale: box.half, angle: 0 },
                    { gridRadius: COPY_GRID_RADIUS, maxCount: COPY_MAX_TILES },
                );
            } catch (_e) {
                rev = [];
            }
            entry = { key, copies: rev.slice(0, COPY_MAX_TILES).map(tr => ({ toFD: tr, fromFD: tr.getInverse() })) };
            mCrowns.set(id, entry);
        }
        return entry.copies;
    }

    function shownViews() {
        const layers = mGetVisLayers();
        if (!Array.isArray(layers) || !layers.length) return [];
        const views = [];
        for (const vl of layers) {
            if (!vl || !vl.enabled || !vl.describeCopies) continue;
            const view = vl.describeCopies();
            if (view && view.opacity > 0) views.push(view);
        }
        return views.reverse();
    }

    function worldToImageU(wpnt, frame, c, ptc) {
        const qWorld = applyITransform(frame, wpnt);
        if (!qWorld || !Number.isFinite(qWorld[0]) || !Number.isFinite(qWorld[1])) return null;
        const pPat = poseToPattern(ptc, qWorld);
        if (!Number.isFinite(pPat[0]) || !Number.isFinite(pPat[1])) return null;
        return patternToImage(c, pPat);
    }

    function imageUToWorld(u, frameInv, c, ptc) {
        const w = poseToWorld(ptc, imageToPattern(c, u));
        return applyITransform(frameInv, w);
    }

    function getFlipsOf(img) {
        if (img && img.getFlips) return img.getFlips();
        const tr = img?.getParams?.()?.transform;
        return {
            flipX: !!(tr && tr.flipX && tr.flipX.getValue()),
            flipY: !!(tr && tr.flipY && tr.flipY.getValue()),
        };
    }

    function pickTopmostVisibleCopy(wpnt) {
        const list = enabledImages();
        if (!wpnt || !list.length) return null;
        syncGroup(null);
        const group = mCopyGroup;
        const ptc = mGetPtc();
        const views = shownViews();
        const allUnfolded = views.length > 0 && views.every(v => v.unfolded);
        const folded = (!allUnfolded && group) ? foldWorldPoint(group, wpnt) : null;
        const sides = (folded && group) ? foldSides(group, folded.word) : null;

        const inside = (u) => u && u[0] >= -1 && u[0] <= 1 && u[1] >= -1 && u[1] <= 1;
        const anyDepthOrHeight = list.some(im =>
            (im.getDepth && im.getDepth() !== 0)
            || (im.hasHeightMap && im.hasHeightMap() && im.getHeightScale && im.getHeightScale() > 0)
        );

        const sortAndPick = (hits, depthSorted) => {
            if (!hits.length) return null;
            hits.sort((a, b) => {
                if (depthSorted) {
                    if (Math.abs(b.z - a.z) > 1e-7) return b.z - a.z;
                    if (b.order !== a.order) return b.order - a.order;
                    return a.worldDist2 - b.worldDist2;
                }
                if (b.order !== a.order) return b.order - a.order;
                return a.worldDist2 - b.worldDist2;
            });
            return hits[0];
        };

        const evaluateView = (view) => {
            const hits = [];
            const tilt = view ? view.tilt : null;
            const depthSorted = !!tilt || anyDepthOrHeight;
            const pushUnique = (cand) => {
                if (hits.some(h => h.img === cand.img && sameFrameAt(h.frame, cand.frame, wpnt))) return;
                hits.push(cand);
            };

            for (let i = 0; i < list.length; i++) {
                const img = list[i];
                const id = img.getId ? img.getId() : `image_${i}`;
                if (view && !viewListsId(view.entries, id)) continue;
                const opacity = img.getTransparency ? Math.max(0, Math.min(1, 1 - img.getTransparency())) : 1;
                if (!(opacity > 0)) continue;

                const c = img.getTransform();
                const box = imageWorldBox(c, ptc);
                const baseDepth = img.getDepth ? img.getDepth() : 0;

                const makeHit = (qWorld, u, frame) => {
                    const dx = qWorld[0] - box.cx;
                    const dy = qWorld[1] - box.cy;
                    const worldDist2 = dx * dx + dy * dy;
                    let z;
                    if (depthSorted) {
                        const h = img.sampleHeightAt ? img.sampleHeightAt(u) : 0;
                        z = (tilt ? tilt[0] * qWorld[0] + tilt[1] * qWorld[1] : 0) + baseDepth + h;
                    } else {
                        z = -worldDist2;
                    }
                    return {
                        img, id, frame,
                        frameInv: frame ? frame.getInverse() : null,
                        order: i, z, worldDist2,
                    };
                };

                if ((view && view.unfolded) || !folded) {
                    const uOrig = worldToImageU(wpnt, null, c, ptc);
                    if (inside(uOrig) && (!img.hitAlpha || img.hitAlpha(uOrig))) {
                        pushUnique(makeHit(wpnt, uOrig, null));
                    }
                    continue;
                }

                const sp = { id, layerId: id, names: [id], opacity, slot: 0, word: '' };
                const allCopies = crownCopiesFor(group, img, c, ptc);
                const copies = (view && view.useCrown === false)
                    ? allCopies.filter(cp => !cp.toFD || !cp.toFD.getWord || cp.toFD.getWord() === '')
                    : allCopies;

                if (!view) {
                    const uOrig = worldToImageU(wpnt, null, c, ptc);
                    if (inside(uOrig) && (!img.hitAlpha || img.hitAlpha(uOrig))) {
                        pushUnique(makeHit(wpnt, uOrig, null));
                    }
                }

                for (const copy of copies) {
                    const qWorld = applyITransform(copy.fromFD, folded.pnt);
                    const u = patternToImage(c, poseToPattern(ptc, qWorld));
                    if (!inside(u)) continue;
                    if (img.hitAlpha && !img.hitAlpha(u)) continue;
                    if (view && sides && view.spriteCopyColor) {
                        const tileWord = (copy.fromFD && copy.fromFD.getWord) ? copy.fromFD.getWord() : '';
                        if (view.spriteCopyColor(sides, tileWord, sp) < 0) continue;
                    }
                    const rawFrame = composeITransforms(folded.transform, copy.fromFD);
                    const frame = isIdentityTransform(rawFrame, wpnt) ? null : rawFrame;
                    pushUnique(makeHit(qWorld, u, frame));
                }
            }
            return sortAndPick(hits, depthSorted);
        };

        if (views.length > 0) {
            for (const view of views) {
                const winner = evaluateView(view);
                if (winner) return winner;
            }
            return null;
        }
        return evaluateView(null);
    }

    function buildCopyOutline(geo, copy) {
        if (!copy || !copy.img) return;
        const c = copy.img.getTransform();
        const ptc = mGetPtc();
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        const perEdge = 10;
        const pts = [];
        for (let e = 0; e < 4; e++) {
            const a = corners[e], b = corners[(e + 1) % 4];
            for (let i = 0; i < perEdge; i++) {
                const k = i / perEdge;
                const w = imageUToWorld([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])], copy.frameInv, c, ptc);
                if (!w || !Number.isFinite(w[0]) || !Number.isFinite(w[1])) return;
                pts.push(w);
            }
        }
        geo.polylines.push({
            points: pts, closed: true,
            width: 1.3, color: [0, 0, 0, 0.85], dash: 6, gap: 4,
            halo: [1, 1, 1, 0.85], haloWidth: 3.2,
        });
    }

    function getFieldContext(copyOrId) {
        const isObj = copyOrId && typeof copyOrId === 'object';
        const img = isObj ? copyOrId.img : imageById(copyOrId);
        const frame = isObj ? copyOrId.frame : null;
        const frameInv = isObj ? copyOrId.frameInv : null;
        if (!img || !img.getLiveHeightField || !img.updateLiveHeightField) return null;
        const field = img.getLiveHeightField();
        const mask = img.getLiveAlphaMask ? img.getLiveAlphaMask(field.width, field.height) : null;
        const id = img.getId ? img.getId() : (isObj ? copyOrId.id : copyOrId);
        return {
            id,
            field,
            mask,
            toField: (wpnt) => {
                const u = worldToImageU(wpnt, frame, img.getTransform(), mGetPtc());
                if (!u) return null;
                const { flipX, flipY } = getFlipsOf(img);
                return imageUToField(u, field.width, field.height, flipX, flipY);
            },
            fromField: (fx, fy) => {
                const { flipX, flipY } = getFlipsOf(img);
                const u = fieldToImageU(fx, fy, field.width, field.height, flipX, flipY);
                return imageUToWorld(u, frameInv, img.getTransform(), mGetPtc());
            },
        };
    }

    return createDepthPaintTool({
        storageKey:        'sympix_depth_brush',
        targetLabel:       'image',
        targetTitle:       'Selected image whose Z-height map is painted',
        maskedTitle:       'Only on image: scale paint by image opacity (skip transparent background)',
        rangeConfig:       { min: 0, max: 10, step: 0.05, digits: 2 },
        depthConfig:       { min: -10, max: 10, step: 0.05, digits: 2 },
        includeHint:       true,
        repaint:           mRepaint,
        propertiesChanged: mPropertiesChanged,
        listTargets: () => enabledImages().map((img, i) => {
            const id = img.getId ? img.getId() : `image_${i}`;
            return { id, label: id };
        }),
        resolveSelectedCopy,
        selectTargetById: (id) => {
            const img = imageById(id);
            return img ? { img, id, frame: null, frameInv: null } : null;
        },
        onSelectCopy: (copy) => {
            if (copy && copy.id && copy.id !== mGetSelectedId()) {
                mSetSelectedId(copy.id);
            }
        },
        getDefaultCopy: () => {
            const img = activeImage(null);
            return img ? { img, id: img.getId ? img.getId() : '', frame: null, frameInv: null } : null;
        },
        getActiveId: (sel) => {
            const img = activeImage(sel);
            return img && img.getId ? img.getId() : null;
        },
        pickTopmostAt: (wpnt) => pickTopmostVisibleCopy(wpnt),
        isInsideCopy: (wpnt, copy, brush) => {
            if (!wpnt || !copy || !copy.img) return false;
            const field = copy.img.getLiveHeightField ? copy.img.getLiveHeightField() : null;
            const ts = field ? Math.max(field.width, field.height) : 512;
            const padU = (brush.tool === 'gradient') ? 0.1 : Math.min(0.6, (2 * brush.radius) / ts);
            const u = worldToImageU(wpnt, copy.frame, copy.img.getTransform(), mGetPtc());
            const lim = 1 + padU;
            return !!(u && u[0] >= -lim && u[0] <= lim && u[1] >= -lim && u[1] <= lim);
        },
        getFieldContext,
        updateLive: (id, field, dirtyBox, opts) => {
            const img = imageById(id);
            if (img && img.updateLiveHeightField) img.updateLiveHeightField(field, dirtyBox, opts);
        },
        commitLive: (id, opts) => {
            const img = imageById(id);
            if (img && img.commitLiveHeightField) img.commitLiveHeightField(opts);
        },
        cancelLive: (id, field) => {
            const img = imageById(id);
            if (img && img.updateLiveHeightField) img.updateLiveHeightField(field, null, { autoScale: false });
        },
        getHeightScale:     (id) => { const img = imageById(id); return (img && img.getHeightScale) ? img.getHeightScale() : 0; },
        setHeightScale:     (id, v) => { const img = imageById(id); if (img && img.setHeightScale) img.setHeightScale(v); },
        getDepth:           (id) => { const img = imageById(id); return (img && img.getDepth) ? img.getDepth() : 0; },
        setDepth:           (id, v) => { const img = imageById(id); if (img && img.setDepth) img.setDepth(v); },
        canOpenDepthWindow: () => !!mGetOpenDepthEditor(),
        openDepthWindow:    (id) => { const fn = mGetOpenDepthEditor(); if (fn) fn(imageById(id) || activeImage(null)); },
        buildCopyOutline,
        toCanvas: (w, canvasTransform) => canvasTransform.world2screen(w),
        describeCopy: (c) => ({ id: c.id, isCopy: !!c.frame, ...(c.z !== undefined ? { z: c.z } : {}) }),
    });
}
