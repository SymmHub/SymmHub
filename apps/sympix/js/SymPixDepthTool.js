//
//  SymPixDepthTool.js — Dedicated on-canvas Z-height brush tool ('Depth Paint', key Z)
//
//  Interaction model (strictly separated selection vs painting):
//    - Click on any visible shape copy  -> selects the topmost visible copy according to
//                                          the GPU depth/height/tilt/layer sorting order
//                                          (without painting any dab).
//    - Drag (mouse, touch, or pen)      -> paints Z-height live onto ONLY the locked
//                                          selected copy, re-rendering on every drag move
//                                          and never switching copies mid-stroke or on hover.
//    - Click empty space                -> deselects; drag empty space pans the view.
//

import {
    iPoint,
    CrownCalculator,
    fastFoldToITransform,
    poseToWorld,
    poseToPattern,
    newGeometry,
    brushDab,
    brushStroke,
    gradientFill,
    invertField,
    fillField,
} from './modules.js';

const TORADIANS = Math.PI / 180;
const MAX_FOLD_ITERS = 200;
const COPY_GRID_RADIUS = 7;
const COPY_MAX_TILES = 16;
const BRUSH_STORAGE_KEY = 'sympix_depth_brush';
const CIRCLE_SEGS = 32;
// Press moving less than CLICK_PX canvas pixels is a click (select), else a drag (paint)
const CLICK_PX = 4;

const HELP = 'click any visible copy to select it; drag to paint Z-height live on the selected copy ' +
             '(mouse, touch, or pen); [ / ] changes brush size; Escape cancels stroke; Space+drag pans';

const S = 'fill="none" stroke="#303030" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const svg = (body, vb = '0 0 24 24') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}">${body}</svg>`;
const svgDataUri = (markup) => 'data:image/svg+xml;utf8,' + encodeURIComponent(markup);

// Left ToolPalette button icon: diagonal paintbrush + small vertical double-ended arrow on right side
const TOOL_ICON = svgDataUri(svg(
    // Diagonal brush handle + ferrule + pointed bristle tip
    `<path d="M21.5 4 L24.5 7 L14 17.5 L11 14.5 Z" fill="#ffffff" stroke="#202020" stroke-width="1.8" stroke-linejoin="round"/>` +
    `<path d="M11 14.5 L14 17.5 L11.8 19.7 L8.8 16.7 Z" fill="#b8b8b8" stroke="#202020" stroke-width="1.5" stroke-linejoin="round"/>` +
    `<path d="M8.8 16.7 L11.8 19.7 C11 22.8 8.4 25.4 3.8 26.8 C5.1 22.2 6.4 19.2 8.8 16.7 Z" fill="#202020" stroke="#202020" stroke-width="1.2" stroke-linejoin="round"/>` +
    // Small vertical double-ended Z arrow on the right side
    `<line x1="25.5" y1="14.5" x2="25.5" y2="27.5" stroke="#202020" stroke-width="2" stroke-linecap="round"/>` +
    `<path d="M22.2 18 L25.5 14 L28.8 18" fill="none" stroke="#202020" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="M22.2 24 L25.5 28 L28.8 24" fill="none" stroke="#202020" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
    '0 0 32 32',
));

const ICONS = {
    // Raise: small horizontal segment crossed by a vertical UP arrow
    raise:    svg(`<line x1="5" y1="13" x2="19" y2="13" ${S}/><path d="M12 20 V4 M7.5 8.5 L12 4 L16.5 8.5" ${S}/>`),
    // Lower: small horizontal segment crossed by a vertical DOWN arrow
    lower:    svg(`<line x1="5" y1="11" x2="19" y2="11" ${S}/><path d="M12 4 V20 M7.5 15.5 L12 20 L16.5 15.5" ${S}/>`),
    level:    svg(`<path d="M3 18 C6 18 7 10 9 10 H15 C17 10 18 18 21 18" ${S}/><path d="M6 6 H18" fill="none" stroke="#303030" stroke-width="1.2" stroke-dasharray="2 2"/>`),
    smooth:   svg(`<path d="M3 15 L6 9 L9 16 L12 8 L15 15 L18 10 L21 14" fill="none" stroke="#9a9a9a" stroke-width="1.2"/><path d="M3 13 C8 11 16 11 21 12" ${S}/>`),
    gradient: svg(`<defs><linearGradient id="spzgr"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#303030"/></linearGradient></defs><rect x="3" y="6" width="18" height="12" fill="url(#spzgr)" stroke="#303030" stroke-width="1.2"/>`),
    masked:   svg(`<path d="M12 3 C7 9 5 12 5 15 A7 7 0 0 0 19 15 C19 12 17 9 12 3 Z" ${S}/><path d="M9 15 A3 3 0 0 0 12 18" ${S}/>`),
    invert:   svg(`<path d="M3 16 C8 16 8 8 12 8 C16 8 16 16 21 16" ${S}/><path d="M3 8 C8 8 8 16 12 16 C16 16 16 8 21 8" fill="none" stroke="#9a9a9a" stroke-width="1.2"/>`),
    clear:    svg(`<path d="M3 17 H21" ${S}/><path d="M7 13 L17 3 M17 13 L7 3" fill="none" stroke="#9a9a9a" stroke-width="1.4" stroke-linecap="round"/>`),
    window:   svg(`<rect x="3" y="4" width="18" height="16" rx="1.5" ${S}/><line x1="3" y1="8.5" x2="21" y2="8.5" ${S}/><path d="M7 16 C9 16 10 11 12 11 C14 11 15 16 17 16" ${S}/>`),
};

const BRUSH_MODES = [
    { value: 'raise',    icon: ICONS.raise,    title: 'Raise: lift Z-height under the brush' },
    { value: 'lower',    icon: ICONS.lower,    title: 'Lower: lower Z-height under the brush' },
    { value: 'level',    icon: ICONS.level,    title: 'Level: move Z-height toward the target level' },
    { value: 'smooth',   icon: ICONS.smooth,   title: 'Smooth: feather and average Z-height under the brush' },
    { value: 'gradient', icon: ICONS.gradient, title: 'Gradient: drag a live Z-height ramp from 0 to level' },
];

const DEFAULT_BRUSH = {
    tool:     'raise',
    radius:   28,
    strength: 0.15,
    softness: 0.5,
    level:    0.5,
    masked:   true,
};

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
 *
 * @param {object} par
 * @param {() => Array}  par.getImages          enabled PatternImage objects (bottom-to-top)
 * @param {() => string} par.getSelectedId      active image id (or null)
 * @param {(id) => void} par.setSelectedId      select an image id
 * @param {() => object} par.getGroup           world-space symmetry Group (or null)
 * @param {() => object} par.getPatternTransformConfig  SymRenderer patternTransConfig
 * @param {() => Array}  [par.getVisLayers]     visualization layers (for color-symmetry & depth-sort picking)
 * @param {() => void}   par.repaint            schedule immediate screen re-render
 * @param {() => void}   [par.propertiesChanged] refresh PropertyBar UI
 * @param {() => Function} [par.getOpenDepthEditor] optional getter for opening the floating ImageChannelEditor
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

    const mBrush = { ...DEFAULT_BRUSH };
    try {
        if (typeof window !== 'undefined' && window.localStorage) {
            const saved = JSON.parse(window.localStorage.getItem(BRUSH_STORAGE_KEY) || '{}');
            if (saved && typeof saved === 'object') Object.assign(mBrush, saved);
        }
    } catch (_e) { /* ignore storage errors */ }

    const saveBrush = () => {
        try {
            if (typeof window !== 'undefined' && window.localStorage) {
                window.localStorage.setItem(BRUSH_STORAGE_KEY, JSON.stringify(mBrush));
            }
        } catch (_e) { /* ignore storage errors */ }
    };

    let mActive = false;
    // Locked selected shape copy: ONLY changed by an explicit click or image-list selection, NEVER by hover or drag!
    let mSelectedCopy = null;  // { img, id, frame, frameInv } | null
    let mPending = null;       // { downWpnt, downCanvas, pointerType, pressure } while < CLICK_PX
    let mEmptyPress = null;    // { canvas } when pressing empty background (click clears selection, drag pans)
    let mStroke = null;        // active live paint drag on mSelectedCopy
    let mHoverWpnt = null;     // cursor world point for brush-circle preview only
    let mCopyGroup = null;
    const mCrowns = new Map();

    // ── Image & symmetry-copy resolution ─────────────────────────────────────

    function enabledImages() {
        return (mGetImages() || []).filter(img => img && img.getTransform && (!img.isEnabled || img.isEnabled()));
    }

    function currentGroup() {
        const g = mGetGroup();
        if (g !== mCopyGroup) {
            mCopyGroup = g;
            mCrowns.clear();
            if (mSelectedCopy) {
                mSelectedCopy = { img: mSelectedCopy.img, id: mSelectedCopy.id, frame: null, frameInv: null };
            }
        }
        return g;
    }

    /**
     * Resolve the currently locked selected copy, keeping it synced if the user
     * switched images from the Pattern panel LayerList or PropertyBar dropdown.
     */
    function resolveSelectedCopy() {
        currentGroup();
        const list = enabledImages();
        if (!list.length) {
            mSelectedCopy = null;
            return null;
        }
        const hostId = mGetSelectedId();
        if (mSelectedCopy) {
            const stillPresent = list.includes(mSelectedCopy.img);
            const curId = mSelectedCopy.img.getId ? mSelectedCopy.img.getId() : mSelectedCopy.id;
            if (!stillPresent) {
                mSelectedCopy = null;
            } else if (hostId && hostId !== curId) {
                const match = list.find(im => im.getId && im.getId() === hostId);
                mSelectedCopy = match ? { img: match, id: hostId, frame: null, frameInv: null } : null;
            } else {
                mSelectedCopy.id = curId;
            }
        }
        return mSelectedCopy;
    }

    function activeImage() {
        const sel = resolveSelectedCopy();
        if (sel) return sel.img;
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
        return views.reverse(); // topmost visualization layer first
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

    function worldToFieldPt(wpnt, img, frame, field) {
        const c = img.getTransform();
        const ptc = mGetPtc();
        const u = worldToImageU(wpnt, frame, c, ptc);
        if (!u) return null;
        const { flipX, flipY } = getFlipsOf(img);
        return imageUToField(u, field.width, field.height, flipX, flipY);
    }

    function isInsideCopy(wpnt, copy, padU = 0) {
        if (!wpnt || !copy || !copy.img) return false;
        const u = worldToImageU(wpnt, copy.frame, copy.img.getTransform(), mGetPtc());
        const lim = 1 + padU;
        return !!(u && u[0] >= -lim && u[0] <= lim && u[1] >= -lim && u[1] <= lim);
    }

    /**
     * Pick the single TOPMOST VISIBLE shape copy at world point `wpnt`, matching
     * the exact compositing & depth-sorting order of `colorImageSprites.glsl.mjs`:
     *   - Skips transparent pixels via `img.hitAlpha(u)`.
     *   - Respects visualization layers (topmost layer first, coset masks, crown toggle, unfolded).
     *   - When depth-sorting is active (tilt, any non-zero `depth`, or any active height map),
     *     ranks by exact GPU Z = dot(tilt, qWorld) + depth + heightScale * height(u),
     *     breaking ties by sprite draw order (larger index on top).
     *   - Otherwise ranks by sprite draw order (larger index on top), and within a sprite by
     *     closest world distance from qWorld to the sprite's world center (`-dot(dc, dc)`).
     */
    function pickTopmostVisibleCopy(wpnt) {
        const list = enabledImages();
        if (!wpnt || !list.length) return null;
        const group = currentGroup();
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
                        img,
                        id,
                        frame,
                        frameInv: frame ? frame.getInverse() : null,
                        order:    i,
                        z,
                        worldDist2,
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

                // When no view describes copies (fallback), check original copy directly too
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
            // Topmost visualization layer that shows a visible shape wins (matches DrawingEditor.hitSeen)
            for (const view of views) {
                const winner = evaluateView(view);
                if (winner) return winner;
            }
            return null;
        }
        return evaluateView(null);
    }

    // ── Painting & whole-field commands ──────────────────────────────────────

    function brushOptions(mask, pressure = 1) {
        const p = (Number.isFinite(pressure) && pressure > 0) ? Math.min(1, pressure) : 1;
        return {
            mode:     mBrush.tool,
            radius:   mBrush.radius,
            strength: mBrush.strength * p,
            softness: mBrush.softness,
            level:    mBrush.level,
            mask:     mBrush.masked ? mask : null,
        };
    }

    function runWholeFieldCommand(fn) {
        const img = activeImage();
        if (!img || !img.getLiveHeightField || !img.updateLiveHeightField || !img.commitLiveHeightField) return;
        const field = img.getLiveHeightField();
        const mask = (mBrush.masked && img.getLiveAlphaMask) ? img.getLiveAlphaMask(field.width, field.height) : null;
        const box = fn(field, mask);
        img.updateLiveHeightField(field, box, { autoScale: true });
        img.commitLiveHeightField({ recordUndo: true });
        mPropertiesChanged();
        mRepaint();
    }

    function beginStrokeOnSelected(startWpnt, currentWpnt, pressure = 1) {
        const copy = resolveSelectedCopy();
        if (!copy || !copy.img.getLiveHeightField || !copy.img.updateLiveHeightField) return false;
        const img = copy.img;
        const field = img.getLiveHeightField();
        const mask = img.getLiveAlphaMask ? img.getLiveAlphaMask(field.width, field.height) : null;
        const fromPt = worldToFieldPt(startWpnt, img, copy.frame, field);
        const curPt = worldToFieldPt(currentWpnt, img, copy.frame, field);
        if (!fromPt || !curPt) return false;

        mStroke = {
            img,
            frame:    copy.frame,
            frameInv: copy.frameInv,
            field,
            mask,
            preData:  field.data.slice(),
            lastPt:   fromPt,
            fromPt,
            toPt:     curPt,
            painted:  false,
        };

        if (mBrush.tool === 'gradient') {
            if (Math.hypot(curPt[0] - fromPt[0], curPt[1] - fromPt[1]) > 1) {
                const box = gradientFill(field, fromPt, curPt, 0, mBrush.level, mBrush.masked ? mask : null);
                mStroke.painted = true;
                img.updateLiveHeightField(field, box, { autoScale: true });
            }
        } else {
            const opt = brushOptions(mask, pressure);
            const b0 = brushDab(field, fromPt[0], fromPt[1], opt);
            const b1 = brushStroke(field, fromPt, curPt, opt);
            mStroke.lastPt = curPt;
            const box = (b0 && b1)
                ? [Math.min(b0[0], b1[0]), Math.min(b0[1], b1[1]), Math.max(b0[2], b1[2]), Math.max(b0[3], b1[3])]
                : (b0 || b1);
            if (box) {
                mStroke.painted = true;
                img.updateLiveHeightField(field, box, { autoScale: true });
            }
        }
        mRepaint();
        return true;
    }

    function continueStroke(e) {
        if (!mStroke || !e.wpnt) return;
        if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
            endStroke(false);
            return;
        }
        const { img, frame, field, mask } = mStroke;
        const fPt = worldToFieldPt(e.wpnt, img, frame, field);
        mHoverWpnt = e.wpnt;
        if (!fPt) {
            mRepaint();
            return;
        }

        if (mBrush.tool === 'gradient') {
            mStroke.toPt = fPt;
            if (Math.hypot(fPt[0] - mStroke.fromPt[0], fPt[1] - mStroke.fromPt[1]) > 1) {
                field.data.set(mStroke.preData);
                const box = gradientFill(field, mStroke.fromPt, fPt, 0, mBrush.level, mBrush.masked ? mask : null);
                mStroke.painted = true;
                img.updateLiveHeightField(field, box, { autoScale: true });
            }
        } else {
            const pressure = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 1;
            const box = brushStroke(field, mStroke.lastPt, fPt, brushOptions(mask, pressure));
            mStroke.lastPt = fPt;
            if (box) {
                mStroke.painted = true;
                img.updateLiveHeightField(field, box, { autoScale: true });
            }
        }

        mRepaint();
        e.preventDefault();
        e.isConsumed = true;
    }

    function endStroke(cancelled = false) {
        if (!mStroke) return false;
        const stroke = mStroke;
        mStroke = null;
        if (cancelled) {
            stroke.field.data.set(stroke.preData);
            stroke.img.updateLiveHeightField(stroke.field, null, { autoScale: false });
        } else if (stroke.painted && stroke.img.commitLiveHeightField) {
            stroke.img.commitLiveHeightField({ recordUndo: true });
            mPropertiesChanged();
        }
        mRepaint();
        return true;
    }

    function finishPendingAsClick() {
        const pending = mPending;
        mPending = null;
        if (!pending) return;
        const hit = pickTopmostVisibleCopy(pending.downWpnt);
        if (hit) {
            mSelectedCopy = hit;
            if (hit.id && hit.id !== mGetSelectedId()) {
                mSetSelectedId(hit.id);
            }
        } else {
            mSelectedCopy = null;
        }
        mPropertiesChanged();
        mRepaint();
    }

    // ── Event & key handlers ─────────────────────────────────────────────────

    function handleEvent(e) {
        if (!e || e.type === 'wheel') return;
        switch (e.type) {
            case 'pointerdown': {
                if (!(e.pointerType === 'touch' || e.pointerType === 'pen' || (e.buttons & 1) || e.button === 0)) break;
                if (mStroke || !e.wpnt || e.wpntExact === false) break;
                mHoverWpnt = e.wpnt;
                mEmptyPress = null;

                const selCopy = resolveSelectedCopy();
                let onSelCopy = false;
                if (selCopy) {
                    const field = selCopy.img.getLiveHeightField ? selCopy.img.getLiveHeightField() : null;
                    const ts = field ? Math.max(field.width, field.height) : 512;
                    const padU = (mBrush.tool === 'gradient') ? 0.1 : Math.min(0.6, (2 * mBrush.radius) / ts);
                    onSelCopy = isInsideCopy(e.wpnt, selCopy, padU);
                }
                const onAnyVisible = onSelCopy || !!pickTopmostVisibleCopy(e.wpnt);

                if (onAnyVisible) {
                    mPending = {
                        downWpnt:    e.wpnt,
                        downCanvas:  [e.canvasX ?? 0, e.canvasY ?? 0],
                        pointerType: e.pointerType,
                        pressure:    (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : 1,
                    };
                    e.preventDefault();
                    e.isConsumed = true;
                } else {
                    // Empty background: leave unconsumed so dragging pans; a plain click clears selection
                    mEmptyPress = { canvas: [e.canvasX ?? 0, e.canvasY ?? 0] };
                }
                break;
            }
            case 'pointermove':
                if (e.wpnt) mHoverWpnt = e.wpnt;
                if (mStroke) {
                    continueStroke(e);
                } else if (mPending) {
                    if (e.pointerType === 'mouse' && !(e.buttons & 1)) {
                        finishPendingAsClick();
                        break;
                    }
                    const cx = e.canvasX ?? 0, cy = e.canvasY ?? 0;
                    const movedPx = Math.hypot(cx - mPending.downCanvas[0], cy - mPending.downCanvas[1]);
                    if (movedPx >= CLICK_PX && e.wpnt) {
                        const p = mPending;
                        mPending = null;
                        const pressure = (e.pointerType === 'pen' && e.pressure > 0) ? e.pressure : p.pressure;
                        beginStrokeOnSelected(p.downWpnt, e.wpnt, pressure);
                    }
                    e.preventDefault();
                    e.isConsumed = true;
                } else if (e.wpnt) {
                    // Pure hover: move brush ring only, NEVER change mSelectedCopy!
                    mRepaint();
                }
                break;
            case 'pointerup':
                if (mStroke) {
                    endStroke(false);
                    e.preventDefault();
                    e.isConsumed = true;
                } else if (mPending) {
                    finishPendingAsClick();
                    e.preventDefault();
                    e.isConsumed = true;
                } else if (mEmptyPress) {
                    const cx = e.canvasX ?? 0, cy = e.canvasY ?? 0;
                    const movedPx = Math.hypot(cx - mEmptyPress.canvas[0], cy - mEmptyPress.canvas[1]);
                    mEmptyPress = null;
                    if (movedPx < CLICK_PX && mSelectedCopy) {
                        mSelectedCopy = null;
                        mPropertiesChanged();
                        mRepaint();
                    }
                }
                break;
            case 'pointercancel':
                mPending = null;
                mEmptyPress = null;
                if (mStroke) {
                    endStroke(true);
                    e.isConsumed = true;
                }
                break;
            case 'pointerleave':
            case 'pointerout':
                if (!mStroke && !mPending && mHoverWpnt) {
                    mHoverWpnt = null;
                    mRepaint();
                }
                break;
        }
    }

    function handleKey(e) {
        if (!e || e.type !== 'keydown') return;
        if (e.key === 'Escape') {
            if (mStroke) {
                endStroke(true);
                e.isConsumed = true;
                return;
            }
            if (mPending) {
                mPending = null;
                e.isConsumed = true;
                return;
            }
            if (mSelectedCopy) {
                mSelectedCopy = null;
                mPropertiesChanged();
                mRepaint();
                e.isConsumed = true;
                return;
            }
        }
        if (e.key === '[') {
            mBrush.radius = Math.max(1, Math.round(mBrush.radius / 1.25));
            saveBrush();
            mPropertiesChanged();
            mRepaint();
            e.isConsumed = true;
        } else if (e.key === ']') {
            mBrush.radius = Math.min(256, Math.round(mBrush.radius * 1.25));
            saveBrush();
            mPropertiesChanged();
            mRepaint();
            e.isConsumed = true;
        }
    }

    // ── Overlay geometry (GPU EditingOverlay + 2D fallback) ──────────────────

    function buildCopyOutline(img, frameInv, perEdge = 10) {
        const c = img.getTransform();
        const ptc = mGetPtc();
        const corners = [[-1, 1], [1, 1], [1, -1], [-1, -1]];
        const pts = [];
        for (let e = 0; e < 4; e++) {
            const a = corners[e], b = corners[(e + 1) % 4];
            for (let i = 0; i < perEdge; i++) {
                const k = i / perEdge;
                const w = imageUToWorld([a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])], frameInv, c, ptc);
                if (!w || !Number.isFinite(w[0]) || !Number.isFinite(w[1])) return null;
                pts.push(w);
            }
        }
        return pts;
    }

    function buildBrushCircle(wpnt, img, frame, frameInv, radiusFieldPx) {
        const field = img.getLiveHeightField ? img.getLiveHeightField() : null;
        const ts = field ? Math.max(field.width, field.height) : 512;
        const rU = (2 * radiusFieldPx) / ts;
        const c = img.getTransform();
        const ptc = mGetPtc();
        const u0 = worldToImageU(wpnt, frame, c, ptc);
        if (!u0) return null;
        const pts = [];
        for (let i = 0; i < CIRCLE_SEGS; i++) {
            const th = (2 * Math.PI * i) / CIRCLE_SEGS;
            const w = imageUToWorld([u0[0] + rU * Math.cos(th), u0[1] + rU * Math.sin(th)], frameInv, c, ptc);
            if (!w || !Number.isFinite(w[0]) || !Number.isFinite(w[1])) return null;
            pts.push(w);
        }
        return pts;
    }

    function getOverlayGeometry() {
        const geo = newGeometry();
        if (!mActive) return geo;

        const selCopy = mStroke
            ? { img: mStroke.img, frame: mStroke.frame, frameInv: mStroke.frameInv }
            : resolveSelectedCopy();

        // Dashed outline locked strictly on the selected copy (NEVER follows mouse hover)
        if (selCopy) {
            const boxPts = buildCopyOutline(selCopy.img, selCopy.frameInv, 10);
            if (boxPts) {
                geo.polylines.push({
                    points: boxPts, closed: true,
                    width: 1.3, color: [0, 0, 0, 0.85], dash: 6, gap: 4,
                    halo: [1, 1, 1, 0.85], haloWidth: 3.2,
                });
            }
        }

        // Gradient live drag line
        if (mStroke && mBrush.tool === 'gradient' && mStroke.fromPt && mStroke.toPt) {
            const { img, frameInv, field } = mStroke;
            const c = img.getTransform();
            const ptc = mGetPtc();
            const { flipX, flipY } = getFlipsOf(img);
            const uA = fieldToImageU(mStroke.fromPt[0], mStroke.fromPt[1], field.width, field.height, flipX, flipY);
            const uB = fieldToImageU(mStroke.toPt[0], mStroke.toPt[1], field.width, field.height, flipX, flipY);
            const wA = imageUToWorld(uA, frameInv, c, ptc);
            const wB = imageUToWorld(uB, frameInv, c, ptc);
            if (wA && wB && Number.isFinite(wA[0]) && Number.isFinite(wB[0])) {
                geo.polylines.push({
                    points: [wA, wB], closed: false,
                    width: 1.5, color: [0, 0, 0, 0.9],
                    halo: [1, 1, 1, 0.9], haloWidth: 3.5,
                });
            }
            return geo;
        }

        // Live brush ring around cursor, sized in the selected copy's conformal coordinates
        if (mHoverWpnt && selCopy && mBrush.tool !== 'gradient') {
            const outer = buildBrushCircle(mHoverWpnt, selCopy.img, selCopy.frame, selCopy.frameInv, mBrush.radius);
            if (outer) {
                geo.polylines.push({
                    points: outer, closed: true,
                    width: 1.3, color: [0, 0, 0, 0.9],
                    halo: [1, 1, 1, 0.85], haloWidth: 3,
                });
            }
            const coreR = mBrush.radius * (1 - mBrush.softness);
            if (coreR > 1.5 && coreR < mBrush.radius - 1.5) {
                const inner = buildBrushCircle(mHoverWpnt, selCopy.img, selCopy.frame, selCopy.frameInv, coreR);
                if (inner) {
                    geo.polylines.push({
                        points: inner, closed: true,
                        width: 1.0, color: [0, 0, 0, 0.7], dash: 4, gap: 4,
                        halo: [1, 1, 1, 0.6], haloWidth: 2,
                    });
                }
            }
        }
        return geo;
    }

    function renderUI(ctx, canvasTransform) {
        if (!ctx || !canvasTransform || !mActive) return;
        const geo = getOverlayGeometry();
        for (const pl of geo.polylines) {
            if (!pl.points || pl.points.length < 2) continue;
            const scr = pl.points.map(w => canvasTransform.world2screen(w));
            const trace = () => {
                ctx.beginPath();
                ctx.moveTo(scr[0][0], scr[0][1]);
                for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i][0], scr[i][1]);
                if (pl.closed) ctx.closePath();
            };
            ctx.save();
            ctx.setLineDash(pl.dash ? [pl.dash, pl.gap || pl.dash] : []);
            if (pl.halo) {
                trace();
                ctx.lineWidth = pl.haloWidth || 3;
                ctx.strokeStyle = 'rgba(255,255,255,0.85)';
                ctx.stroke();
            }
            trace();
            ctx.lineWidth = pl.width || 1.2;
            ctx.strokeStyle = 'rgba(0,0,0,0.85)';
            ctx.stroke();
            ctx.restore();
        }
    }

    // ── PropertyBar toolbar controls ─────────────────────────────────────────

    const setBrushVal = (key) => (v) => {
        mBrush[key] = v;
        saveBrush();
        mPropertiesChanged();
        mRepaint();
    };

    function getProperties() {
        const controls = [
            {
                kind:    'choice',
                label:   'image',
                title:   'Selected image whose Z-height map is painted',
                visible: () => enabledImages().length > 1,
                options: () => enabledImages().map((img, i) => {
                    const id = img.getId ? img.getId() : `image_${i}`;
                    return { value: id, label: id };
                }),
                get: () => {
                    const img = activeImage();
                    return img && img.getId ? img.getId() : '';
                },
                set: (v) => {
                    if (v) {
                        const match = enabledImages().find(im => im.getId && im.getId() === v);
                        mSelectedCopy = match ? { img: match, id: v, frame: null, frameInv: null } : null;
                        mSetSelectedId(v);
                    }
                    mPropertiesChanged();
                    mRepaint();
                },
            },
            {
                kind: 'group',
                title: 'depth brush mode',
                controls: [
                    { kind: 'iconChoice', title: 'Z-height brush mode', options: BRUSH_MODES, get: () => mBrush.tool, set: setBrushVal('tool') },
                ],
            },
            {
                kind: 'group',
                title: 'brush settings',
                controls: [
                    {
                        kind: 'number', label: 'size',
                        title: 'Brush radius in height-map pixels ([ and ] adjust)',
                        min: 1, max: 256, step: 1, digits: 0, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.radius,
                        set: setBrushVal('radius'),
                    },
                    {
                        kind: 'number', label: 'strength',
                        title: 'Brush strength per dab (0 to 1)',
                        min: 0.01, max: 1, step: 0.01, digits: 2, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.strength,
                        set: setBrushVal('strength'),
                    },
                    {
                        kind: 'number', label: 'soft',
                        title: 'Brush softness (0 hard, 1 soft from center)',
                        min: 0, max: 1, step: 0.05, digits: 2, width: 4,
                        visible: () => mBrush.tool !== 'gradient',
                        get: () => mBrush.softness,
                        set: setBrushVal('softness'),
                    },
                    {
                        kind: 'number', label: 'level',
                        title: 'Target height for Level brush or Gradient end (0 to 1)',
                        min: 0, max: 1, step: 0.05, digits: 2, width: 4,
                        visible: () => mBrush.tool === 'level' || mBrush.tool === 'gradient',
                        get: () => mBrush.level,
                        set: setBrushVal('level'),
                    },
                    {
                        kind: 'toggle', icon: ICONS.masked,
                        title: 'Only on image: scale paint by image opacity (skip transparent background)',
                        get: () => mBrush.masked,
                        set: setBrushVal('masked'),
                    },
                ],
            },
            {
                kind: 'group',
                title: 'Z range and offset',
                controls: [
                    {
                        kind: 'number', label: 'range',
                        title: 'Height range in world units (how far painted white lifts pixels in depth sort)',
                        min: 0, max: 10, step: 0.05, digits: 2, width: 5,
                        get: () => { const img = activeImage(); return img && img.getHeightScale ? img.getHeightScale() : 0; },
                        set: (v) => { const img = activeImage(); if (img && img.setHeightScale) { img.setHeightScale(v); mRepaint(); } },
                    },
                    {
                        kind: 'number', label: 'Z',
                        title: 'Base Z depth offset of the active image in world units',
                        min: -10, max: 10, step: 0.05, digits: 2, width: 5,
                        get: () => { const img = activeImage(); return img && img.getDepth ? img.getDepth() : 0; },
                        set: (v) => { const img = activeImage(); if (img && img.setDepth) { img.setDepth(v); mRepaint(); } },
                    },
                ],
            },
            {
                kind: 'group',
                title: 'height map actions',
                controls: [
                    {
                        kind: 'button', icon: ICONS.invert,
                        title: 'Invert Z-height map (high becomes low)',
                        action: () => runWholeFieldCommand((f, mask) => invertField(f, mask)),
                    },
                    {
                        kind: 'button', icon: ICONS.clear,
                        title: 'Clear Z-height map to 0',
                        action: () => runWholeFieldCommand((f) => fillField(f, 0)),
                    },
                    {
                        kind: 'button', icon: ICONS.window,
                        title: 'Open floating Depth Map editor window (syncs live with canvas painting)',
                        visible: () => !!mGetOpenDepthEditor(),
                        action: () => {
                            const fn = mGetOpenDepthEditor();
                            if (fn) fn(activeImage());
                        },
                    },
                ],
            },
            { kind: 'hint' },
        ];
        return controls;
    }

    function getContextMenu() {
        const items = BRUSH_MODES.map(m => ({
            label:   (mBrush.tool === m.value ? '\u2713 ' : '') + m.value[0].toUpperCase() + m.value.slice(1),
            action:  () => setBrushVal('tool')(m.value),
        }));
        items.push(
            { separator: true },
            { label: 'Invert Z-height', action: () => runWholeFieldCommand((f, mask) => invertField(f, mask)) },
            { label: 'Clear Z-height',  action: () => runWholeFieldCommand((f) => fillField(f, 0)) },
        );
        const openEd = mGetOpenDepthEditor();
        if (openEd) {
            items.push({ separator: true }, { label: 'Open Depth Window\u2026', action: () => openEd(activeImage()) });
        }
        return items;
    }

    return {
        name:       'depthPaint',
        label:      'Depth Paint',
        key:        'Z',
        icon:       TOOL_ICON,
        group:      'edit',
        help:       HELP,
        cursor:     'crosshair',
        getProperties,
        getContextMenu,
        handleEvent,
        handleKey,
        getOverlayGeometry,
        renderUI,
        setActive:  (on) => {
            mActive = !!on;
            if (on) {
                const sel = resolveSelectedCopy();
                if (!sel) {
                    const img = activeImage();
                    if (img) {
                        mSelectedCopy = { img, id: img.getId ? img.getId() : '', frame: null, frameInv: null };
                    }
                }
            } else {
                if (mStroke) endStroke(false);
                mPending = null;
                mEmptyPress = null;
                mHoverWpnt = null;
            }
            mRepaint();
        },
        // Helpers for tests
        getBrush:        () => ({ ...mBrush }),
        setBrush:        (vals) => { Object.assign(mBrush, vals); saveBrush(); mPropertiesChanged(); mRepaint(); },
        isStroking:      () => !!mStroke,
        getSelectedCopy: () => {
            const s = resolveSelectedCopy();
            return s ? { id: s.id, isCopy: !!s.frame } : null;
        },
        pickTopmostAt:   (wpnt) => {
            const h = pickTopmostVisibleCopy(wpnt);
            return h ? { id: h.id, isCopy: !!h.frame, z: h.z } : null;
        },
    };
}
