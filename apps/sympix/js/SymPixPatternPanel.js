//
//  SymPixPatternPanel.js: dedicated Pattern inspector tab for SymPix in StudioUI / WorkspaceUI.
//  - Multi-image patterns (PatternImageArray): SymDraw-style LayerList (eye, inline rename,
//    texture subtitle, opacity, drag-reorder, +/-/Duplicate/Delete, context menu) paired with
//    a cached ParamPanel for the active image, bidirectionally synced with PatternBoxTool.
//  - Single-image patterns (PatternImage): flat, compact ParamUiRow / ParamUiFolder layout
//    without redundant wrapper folders or duplicate Browse buttons.
//  - Quick-action bar: "Browse Textures…" + "Open Image…" (native file picker), OS canvas
//    drag-and-drop (targeted to active image, or appending on multi-file / Shift+drop),
//    and Ctrl+V / Cmd+V clipboard image paste.
//

import {
    DatGUI,
    createInternalWindow,
    createParamUI,
    createLayerList,
    createParamPanel,
    createImageChannelEditor,
    ParamUiFolder,
    ParamUiRow,
    pickLocalFiles,
    hasOsFiles,
    extractDroppedFiles,
    isTextTarget,
} from './modules.js';

const PRESET_FILE_RE = /\.json(\.png|\.bin)?$/i;
const IMAGE_EXT_RE   = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;

/** True when a file is a SymHub preset JSON or one of its .json.png / .json.bin companions. */
export function isPresetFile(file) {
    return !!(file && typeof file.name === 'string' && PRESET_FILE_RE.test(file.name));
}

/** True when a File is a loadable image and not a preset companion (.json.png). */
export function isImageDropFile(file) {
    if (!file || typeof file.name !== 'string') return false;
    if (isPresetFile(file)) return false;
    return (typeof file.type === 'string' && file.type.startsWith('image/')) || IMAGE_EXT_RE.test(file.name);
}

/**
 * True when a DragEvent's DataTransfer looks like OS image file(s) rather than
 * preset documents (.json / .json.bin) or non-image files.
 */
export function hasImageDropCandidate(dt) {
    if (!hasOsFiles(dt)) return false;

    const files = dt.files ? Array.from(dt.files) : [];
    if (files.length > 0) {
        if (files.some(isPresetFile)) return false;
        return files.some(isImageDropFile);
    }

    if (dt.items && dt.items.length > 0) {
        const items = Array.from(dt.items).filter(it => it.kind === 'file');
        if (items.length === 0) return false;
        if (items.some(it => it.type === 'application/json' || it.type === 'application/octet-stream')) {
            return false;
        }
        const typed = items.filter(it => !!it.type);
        if (typed.length === items.length && !typed.some(it => it.type.startsWith('image/'))) {
            return false;
        }
    }
    return true;
}

/** Extract pasted image File objects from a ClipboardEvent's clipboardData. */
export function extractPastedImageFiles(clipboardData) {
    if (!clipboardData) return [];
    const out = [];
    const seen = new Set();

    const pushFile = (file) => {
        if (!file || seen.has(file)) return;
        const hasName = typeof file.name === 'string' && file.name.length > 0;
        const isImg = (typeof file.type === 'string' && file.type.startsWith('image/'))
            || (hasName && !isPresetFile(file) && IMAGE_EXT_RE.test(file.name));
        if (!isImg) return;
        if (hasName && isPresetFile(file)) return;
        seen.add(file);
        out.push(file);
    };

    if (clipboardData.items) {
        for (const item of Array.from(clipboardData.items)) {
            if (item.kind !== 'file') continue;
            const file = item.getAsFile ? item.getAsFile() : null;
            if (file) pushFile(file);
        }
    }
    if (out.length === 0 && clipboardData.files) {
        for (const file of Array.from(clipboardData.files)) {
            pushFile(file);
        }
    }
    return out;
}

function defaultPasteName(file, index = 0) {
    if (file && file.name) return file.name;
    const subtype = (file?.type?.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
    return index > 0 ? `pasted-image-${index + 1}.${subtype}` : `pasted-image.${subtype}`;
}

/**
 * Wrap SymRenderer's patternTransform ParamGroup inside a compact closed
 * "pattern box" folder with Reset / Reset bend / Reset pivot commands.
 */
function buildPatternBoxParams(ptParam) {
    if (!ptParam) return {};
    const resetBox = () => {
        ptParam.centerX?.setValue(0);
        ptParam.centerY?.setValue(0);
        ptParam.scale?.setValue(1);
        ptParam.angle?.setValue(0);
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetBend = () => {
        ptParam.bendX?.setValue(0);
        ptParam.bendY?.setValue(0);
    };
    const resetPivot = () => {
        ptParam.pivotX?.setValue(0);
        ptParam.pivotY?.setValue(0);
    };

    const folder = ParamUiFolder({ name: 'pattern box', open: false });
    const out = { _patternBoxFolder: folder };

    const modeRow = ParamUiRow({
        name: 'box',
        menu: () => [
            { label: 'Reset pattern box', title: 'Reset center, scale, angle, pivot, and bend', action: resetBox },
            { label: 'Reset bend',        title: 'Clear Möbius bend (bend X, bend Y)',          action: resetBend },
            { label: 'Reset pivot',       title: 'Reset pivot to (0, 0)',                       action: resetPivot },
        ],
        menuTooltip: 'Pattern box commands',
    });
    out._patternBoxModeRow = folder.contain(modeRow);
    if (ptParam.geometric) {
        out.geometric = folder.contain(modeRow.contain(ptParam.geometric, {
            label: 'in geometry',
            tooltip: 'Move pattern box in the symmetry group geometry',
        }));
    }
    if (ptParam.centerX) out.centerX = folder.contain(ptParam.centerX);
    if (ptParam.centerY) out.centerY = folder.contain(ptParam.centerY);
    if (ptParam.scale)   out.scale   = folder.contain(ptParam.scale);
    if (ptParam.angle)   out.angle   = folder.contain(ptParam.angle);

    if (ptParam.pivotX || ptParam.pivotY) {
        const pivotRow = ParamUiRow({ name: 'pivot', tooltip: 'Pivot (X, Y) for rotation and scaling' });
        out._patternBoxPivotRow = folder.contain(pivotRow);
        if (ptParam.pivotX) out.pivotX = folder.contain(pivotRow.contain(ptParam.pivotX, { tooltip: 'Pivot X' }));
        if (ptParam.pivotY) out.pivotY = folder.contain(pivotRow.contain(ptParam.pivotY, { tooltip: 'Pivot Y' }));
    }

    if (ptParam.bendX) out.bendX = folder.contain(ptParam.bendX);
    if (ptParam.bendY) out.bendY = folder.contain(ptParam.bendY);

    return out;
}

function buildSpriteSettingsParams(pattern) {
    const p = pattern && pattern.getParams ? pattern.getParams() : null;
    if (!p || !p.spriteResolution) return {};
    const folder = ParamUiFolder({ name: 'rendering', open: false });
    return {
        _renderingFolder: folder,
        spriteResolution: folder.contain(p.spriteResolution),
    };
}

async function readFilesAsEntries(files) {
    const entries = [];
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const buf = await file.arrayBuffer();
        entries.push({ bytes: new Uint8Array(buf), name: defaultPasteName(file, i) });
    }
    return entries;
}

export function createSymPixPatternPanel(host) {
    const pattern  = host.getPattern();
    const patParam = host.getParams().pattern;
    const isMulti  = !!(pattern && typeof pattern.getImages === 'function');

    // Load one or more image files into the pattern (replacing active image for a single
    // file unless forceAppend is set, or appending all files in PatternImageArray).
    async function importImageFiles(files, { targetId = null, forceAppend = false } = {}) {
        const valid = (files || []).filter(f => f && !isPresetFile(f));
        if (!valid.length || !pattern) return;
        try {
            const entries = await readFilesAsEntries(valid);
            if (!entries.length) return;
            if (isMulti && (forceAppend || entries.length > 1) && pattern.addImagesFromBytes) {
                pattern.addImagesFromBytes(entries);
            } else if (pattern.loadImageBytes) {
                pattern.loadImageBytes(entries[0].bytes, entries[0].name, targetId);
            }
            host.scheduleRepaint();
        } catch (err) {
            console.error('SymPix import image failed:', err);
        }
    }

    async function pickAndLoadImages({ targetId = null, multiple = isMulti } = {}) {
        const files = await pickLocalFiles({ accept: 'image/*', multiple });
        if (!files.length) return;
        await importImageFiles(files, { targetId, forceAppend: multiple && files.length > 1 });
    }

    // ── Z-Buffer / Height-Channel Depth Editor (shared floating window) ──────
    let mDepthEditor = null;
    let mDepthEditorTarget = null;
    let mLastSyncedChannel = undefined;

    function getActivePatternImage() {
        if (!pattern) return null;
        if (isMulti) {
            const list = pattern.getImages();
            if (!list.length) return null;
            const selId = pattern.getSelectedId ? pattern.getSelectedId() : null;
            return list.find(img => img.getId && img.getId() === selId) || list[0];
        }
        return pattern;
    }

    async function openDepthEditor(img) {
        const target = img || getActivePatternImage();
        if (!target || !target.getSourceUrl || !target.setHeightMap) return;
        const picture = target.getSourceUrl();
        if (!picture) return;

        if (!mDepthEditor) {
            mDepthEditor = createImageChannelEditor({
                title:     'Depth Map (Z)',
                storageId: host.storageKey('depth_editor'),
            });
        }
        mDepthEditorTarget = target;
        mLastSyncedChannel = target.getHeightMap();

        await mDepthEditor.open({
            title:   `Depth Map \u2014 ${target.getId ? target.getId() : 'image'}`,
            picture,
            channel: mLastSyncedChannel,
            onLiveField: (field, box) => {
                if (target.updateLiveHeightField) {
                    target.updateLiveHeightField(field, box, { autoScale: true });
                    host.scheduleRepaint();
                }
            },
            onStroke: (url) => {
                mLastSyncedChannel = url;
                const liveUpdated = !!target.updateLiveHeightField;
                target.setHeightMap(url, { autoScale: !!url, recordUndo: true, skipUpload: liveUpdated && !!url });
                host.scheduleRepaint();
            },
            undo: pattern && pattern.undo ? () => {
                pattern.undo();
                if (mDepthEditorTarget) {
                    mLastSyncedChannel = mDepthEditorTarget.getHeightMap();
                    mDepthEditor.setChannel(mLastSyncedChannel);
                }
                host.scheduleRepaint();
            } : null,
            redo: pattern && pattern.redo ? () => {
                pattern.redo();
                if (mDepthEditorTarget) {
                    mLastSyncedChannel = mDepthEditorTarget.getHeightMap();
                    mDepthEditor.setChannel(mLastSyncedChannel);
                }
                host.scheduleRepaint();
            } : null,
            controls: [
                {
                    kind: 'number',
                    label: 'range',
                    title: 'Height range in world units (how far painted white lifts pixels in depth sort)',
                    min: 0, max: 10, step: 0.05, width: 5,
                    get: () => target.getHeightScale(),
                    set: (v) => { target.setHeightScale(v); host.scheduleRepaint(); },
                },
                {
                    kind: 'number',
                    label: 'Z',
                    title: 'Base Z depth offset of this image in world units',
                    min: -10, max: 10, step: 0.05, width: 5,
                    get: () => target.getDepth(),
                    set: (v) => { target.setDepth(v); host.scheduleRepaint(); },
                },
            ],
        });
    }

    function syncDepthEditorChannel() {
        if (!mDepthEditor || !mDepthEditorTarget) return;
        if (isMulti && !pattern.getImages().includes(mDepthEditorTarget)) {
            mDepthEditor.close();
            mDepthEditorTarget = null;
            mLastSyncedChannel = undefined;
            return;
        }
        const cur = mDepthEditorTarget.getHeightMap ? mDepthEditorTarget.getHeightMap() : null;
        if (cur !== mLastSyncedChannel) {
            mLastSyncedChannel = cur;
            mDepthEditor.setChannel(cur);
        }
    }

    function onLiveHeightEvent(e) {
        if (!e || !e.live || !e.heightField || !mDepthEditor || !mDepthEditor.isOpen() || !mDepthEditorTarget) return;
        const src = e.source || e.target;
        if (src === mDepthEditorTarget && mDepthEditor.syncLiveField) {
            mDepthEditor.syncLiveField(e.heightField, e.dirtyBox || null);
        }
    }

    if (pattern && pattern.setOpenDepthEditor) {
        pattern.setOpenDepthEditor(openDepthEditor);
    }

    // ── Top quick-action bar ─────────────────────────────────────────────────
    const bar = document.createElement('div');
    bar.className = 'studio-panel-bar';
    bar.style.flex = '0 0 auto';

    if (pattern && pattern.browseTexture) {
        const browseBtn = document.createElement('button');
        browseBtn.type = 'button';
        browseBtn.className = 'studio-panel-btn studio-panel-btn--primary';
        browseBtn.textContent = 'Browse Textures\u2026';
        browseBtn.title = 'Open the built-in texture library browser';
        browseBtn.addEventListener('pointerdown', (e) => e.preventDefault());
        browseBtn.addEventListener('click', () => pattern.browseTexture());
        bar.appendChild(browseBtn);
    }

    if (pattern && pattern.loadImageBytes) {
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'studio-panel-btn';
        openBtn.textContent = 'Open Image\u2026';
        openBtn.title = isMulti
            ? 'Open local image file(s) (select multiple to add images)'
            : 'Open a local image file from disk';
        openBtn.addEventListener('pointerdown', (e) => e.preventDefault());
        openBtn.addEventListener('click', () => pickAndLoadImages({ multiple: isMulti }));
        bar.appendChild(openBtn);
    }

    if (pattern) {
        const depthBtn = document.createElement('button');
        depthBtn.type = 'button';
        depthBtn.className = 'studio-panel-btn';
        depthBtn.textContent = 'Paint Depth\u2026';
        depthBtn.title = 'Paint a Z-buffer height map to weave overlapping copies over and under each other';
        depthBtn.addEventListener('pointerdown', (e) => e.preventDefault());
        depthBtn.addEventListener('click', () => openDepthEditor());
        bar.appendChild(depthBtn);
    }

    const hint = document.createElement('div');
    hint.className = 'studio-panel-hint';
    hint.textContent = isMulti
        ? 'Drop or paste (Ctrl+V) images onto the canvas. Multi-drop or Shift+drop adds images.'
        : 'Drop or paste (Ctrl+V) an image onto the canvas to tile it.';
    bar.appendChild(hint);

    let win = null;

    if (isMulti) {
        // ── Multi-image Pattern Panel: LayerList + ParamPanel + Pattern Box ──
        let mNextKey = 1;
        const mKeys = new WeakMap();
        const keyOf = (img) => {
            if (!mKeys.has(img)) mKeys.set(img, 'img_' + (mNextKey++));
            return mKeys.get(img);
        };

        const images = () => pattern.getImages();
        const findByKey = (key) => {
            const list = images();
            for (let i = 0; i < list.length; i++) {
                if (keyOf(list[i]) === key) return { img: list[i], index: i };
            }
            return null;
        };

        let mSelected = null;
        let mKnown = new Set();
        let mSyncQueued = false;
        let mPanel = null;
        let mList = null;

        function imagePanelParams(img) {
            if (img.getPanelParams) {
                return img.getPanelParams({
                    showId:           false,
                    showEnabled:      false,
                    showTransparency: false,
                    hideBrowse:       true,
                    onPaintDepth:     openDepthEditor,
                });
            }
            return img.getParams();
        }

        function keepSelection() {
            const list = images();
            if (!list.length) {
                mSelected = null;
                return;
            }
            // Prefer pattern's own selected id if set (e.g. from PatternBoxTool or undo/redo)
            const patSel = pattern.getSelectedId ? pattern.getSelectedId() : null;
            if (patSel) {
                const match = list.find(img => img.getId && img.getId() === patSel);
                if (match) {
                    mSelected = keyOf(match);
                    return;
                }
            }
            if (mSelected && findByKey(mSelected)) return;
            mSelected = keyOf(list[0]);
            if (pattern.setSelectedId && list[0].getId) {
                pattern.setSelectedId(list[0].getId());
            }
        }

        function syncPanels() {
            const now = new Set();
            for (const img of images()) {
                now.add(img);
                if (!mPanel.has(img)) mPanel.prepare(img, () => imagePanelParams(img));
            }
            for (const old of mKnown) {
                if (!now.has(old)) mPanel.forget(old);
            }
            mKnown = now;
        }

        function showSettings() {
            const at = findByKey(mSelected);
            if (!at) {
                mPanel.clear({ note: 'No pattern images — click + to add one.' });
                return;
            }
            const img = at.img;
            mPanel.show(img, () => imagePanelParams(img), {
                title: img.getId ? img.getId() : 'image',
                kind:  img.getTextureName ? img.getTextureName() : '',
            });
        }

        function selectKey(key) {
            const at = findByKey(key);
            if (!at) return;
            mSelected = key;
            if (pattern.setSelectedId && at.img.getId) {
                pattern.setSelectedId(at.img.getId());
            }
            showSettings();
            if (mList) mList.refresh();
        }

        function syncFromPattern() {
            keepSelection();
            syncPanels();
            showSettings();
            if (mList) mList.refresh();
            syncDepthEditorChannel();
        }

        function scheduleSync() {
            if (mSyncQueued) return;
            mSyncQueued = true;
            queueMicrotask(() => {
                mSyncQueued = false;
                syncFromPattern();
            });
        }

        mList = createLayerList({
            title:     'pattern',
            storageId: host.storageKey('pattern_window'),
            width:     '320px',
            height:    '540px',
            left:      'calc(100% - 340px)',
            top:       '80px',
            detail:    true,
            minLayers: 1,
            noun:      'image',
            eyeTitles: ['visible (click to hide)', 'hidden (click to show)'],
            getLayers: () => images().map(img => {
                const texName = img.getTextureName ? img.getTextureName() : '';
                const hasZ = (img.hasHeightMap && img.hasHeightMap()) || (img.getDepth && img.getDepth() !== 0);
                return {
                    id:      keyOf(img),
                    name:    img.getId ? img.getId() : 'image',
                    kind:    hasZ ? (texName ? `${texName} \u00b7 Z` : 'Z') : texName,
                    visible: img.isEnabled ? img.isEnabled() : true,
                    opacity: img.getTransparency
                        ? Math.round((1 - Math.max(0, Math.min(1, img.getTransparency()))) * 100) / 100
                        : 1,
                    active:  keyOf(img) === mSelected,
                };
            }),
            onActivate: (key) => selectKey(key),
            onVisible: (key, visible) => {
                const at = findByKey(key);
                if (!at || !at.img.setEnabled) return;
                at.img.setEnabled(visible);
                host.scheduleRepaint();
            },
            onOpacity: (key, opacity) => {
                const at = findByKey(key);
                if (!at || !at.img.setTransparency) return;
                at.img.setTransparency(1 - opacity);
                host.scheduleRepaint();
            },
            onRename: (key, name) => {
                const at = findByKey(key);
                if (!at) return 'Image not found';
                const err = pattern.renameImage(at.index, name);
                if (!err) scheduleSync();
                return err;
            },
            onAdd: (where) => {
                const at = findByKey(mSelected);
                const list = images();
                const idx = at ? (where === 'below' ? at.index : at.index + 1) : list.length;
                const added = pattern.addImage(idx);
                if (added) {
                    mSelected = keyOf(added);
                    syncFromPattern();
                    host.scheduleRepaint();
                }
            },
            onDuplicate: (key) => {
                const at = findByKey(key);
                if (!at) return;
                const copy = pattern.duplicateImage(at.index);
                if (copy) {
                    mSelected = keyOf(copy);
                    syncFromPattern();
                    host.scheduleRepaint();
                }
            },
            onRemove: (key) => {
                const at = findByKey(key);
                if (!at) return;
                if (pattern.removeImage(at.index)) {
                    syncFromPattern();
                    host.scheduleRepaint();
                }
            },
            onMove: (from, to) => {
                pattern.moveImage(from, to);
                syncFromPattern();
                host.scheduleRepaint();
            },
            layerMenu: (key) => {
                const at = findByKey(key);
                if (!at) return [];
                const img = at.img;
                const id = img.getId ? img.getId() : null;
                return [
                    { label: 'Browse Textures\u2026', action: () => pattern.browseTexture(id) },
                    { label: 'Open Image\u2026',      action: () => pickAndLoadImages({ targetId: id, multiple: false }) },
                    { label: 'Paint Depth (Z)\u2026', action: () => openDepthEditor(img) },
                    { label: 'Clear Depth Map',       disabled: !(img.hasHeightMap && img.hasHeightMap()), action: () => { img.setHeightMap?.(null, { recordUndo: true }); host.scheduleRepaint(); } },
                    { separator: true },
                    { label: 'Reset Transform',    action: () => { img.resetTransform?.(); host.scheduleRepaint(); } },
                    { label: 'Reset Color Adjust', action: () => { img.resetAdjust?.();    host.scheduleRepaint(); } },
                ];
            },
        });

        win = mList.window;
        // Stack quick-action bar above LayerList so LayerList's split divider uses exact height.
        const layerListEl = win.interior.firstElementChild;
        win.interior.style.display = 'flex';
        win.interior.style.flexDirection = 'column';
        win.interior.insertBefore(bar, layerListEl);
        if (layerListEl) {
            layerListEl.style.flex = '1 1 auto';
            layerListEl.style.minHeight = '0';
            layerListEl.style.height = 'auto';
        }

        // Detail pane: per-image ParamPanel + shared collapsible Pattern Box controls
        const panelHost = document.createElement('div');
        mList.detail.appendChild(panelHost);
        mPanel = createParamPanel({ element: panelHost });
        const paramPanelRoot = panelHost.querySelector('.param-panel');
        if (paramPanelRoot) paramPanelRoot.style.minHeight = '0';

        const sharedParams = {
            ...buildSpriteSettingsParams(pattern),
            ...(host.isSlotHost ? {} : buildPatternBoxParams(patParam?.patternTransform)),
        };
        if (Object.keys(sharedParams).length > 0) {
            const boxHost = document.createElement('div');
            mList.detail.appendChild(boxHost);
            const boxGui = new DatGUI({ autoPlace: false, width: Math.max(160, mList.detail.clientWidth || 280) });
            boxGui.domElement.classList.add('gui-window-panel');
            createParamUI(boxGui, sharedParams);
            boxHost.appendChild(boxGui.domElement);
            const fitBox = () => { boxGui.width = Math.max(160, mList.detail.clientWidth || 280); };
            if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fitBox).observe(mList.detail);
        }

        // Initial populate & bidirectional sync listeners
        syncFromPattern();
        pattern.addEventListener('selectionChanged', scheduleSync);
        pattern.addEventListener('imageChanged', (e) => {
            if (e && e.live) {
                onLiveHeightEvent(e);
                return;
            }
            scheduleSync();
        });
        pattern.addEventListener('undoChanged', scheduleSync);
        if (host.addEventListener) host.addEventListener('documentLoaded', scheduleSync);

    } else {
        // ── Single-image Pattern Panel: clean flat DatGUI ────────────────────
        let gui = null;
        win = createInternalWindow({
            title:     'pattern',
            width:     '320px',
            height:    '540px',
            left:      'calc(100% - 340px)',
            top:       '80px',
            canClose:  true,
            canResize: true,
            storageId: host.storageKey('pattern_window'),
            onResize:  () => {
                if (gui && win.interior) gui.width = Math.max(160, win.interior.clientWidth || 300);
            },
        });

        const interior = win.interior;
        interior.classList.add('gui-window-interior');
        interior.appendChild(bar);

        gui = new DatGUI({ autoPlace: false, width: 300 });
        gui.domElement.classList.add('gui-window-panel');
        interior.appendChild(gui.domElement);

        if (pattern && pattern.getPanelParams) {
            const uiParams = {
                ...pattern.getPanelParams({
                    showId:           false,
                    showEnabled:      false,
                    showTransparency: true,
                    hideBrowse:       true,
                    onPaintDepth:     openDepthEditor,
                }),
                ...(host.isSlotHost ? {} : buildPatternBoxParams(patParam?.patternTransform)),
            };
            createParamUI(gui, uiParams);
            if (pattern.addEventListener) {
                pattern.addEventListener('imageChanged', (e) => {
                    if (e && e.live) { onLiveHeightEvent(e); return; }
                    syncDepthEditorChannel();
                });
                pattern.addEventListener('undoChanged', syncDepthEditorChannel);
            }
        } else if (patParam && patParam.patternParams) {
            const top = { patternParams: patParam.patternParams };
            if (patParam.patternTransform) top.patternTransform = patParam.patternTransform;
            createParamUI(gui, top);
        } else if (patParam && patParam.createUI) {
            patParam.createUI(gui);
        }
        gui.width = Math.max(160, interior.clientWidth || 300);
        if (typeof ResizeObserver !== 'undefined') {
            new ResizeObserver(() => {
                if (gui && interior) gui.width = Math.max(160, interior.clientWidth || 300);
            }).observe(interior);
        }
    }

    // ── Canvas OS Drag-and-Drop Image Overlay ────────────────────────────────
    const stage = host.canvas?.container?.parentElement || host.canvas?.container;
    if (stage && pattern && pattern.loadImageBytes) {
        const dropOverlay = document.createElement('div');
        dropOverlay.className = 'studio-drop-overlay';
        dropOverlay.textContent = isMulti
            ? 'Drop image(s) to tile (multi-drop or Shift adds images)'
            : 'Drop an image to tile it';
        stage.appendChild(dropOverlay);

        let dragDepth = 0;
        const hideOverlay = () => {
            dragDepth = 0;
            dropOverlay.classList.remove('studio-drop-overlay--active');
        };

        stage.addEventListener('dragenter', (e) => {
            if (!hasImageDropCandidate(e.dataTransfer)) return;
            dragDepth++;
            dropOverlay.classList.add('studio-drop-overlay--active');
            e.preventDefault();
            e.stopPropagation();
        });
        stage.addEventListener('dragover', (e) => {
            if (!hasImageDropCandidate(e.dataTransfer)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });
        stage.addEventListener('dragleave', (e) => {
            if (!hasImageDropCandidate(e.dataTransfer)) return;
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) hideOverlay();
        });
        stage.addEventListener('drop', async (e) => {
            hideOverlay();
            if (!hasOsFiles(e.dataTransfer)) return;
            const syncFiles = Array.from(e.dataTransfer.files || []);
            // Preset documents and their .json.png / .json.bin companions belong to
            // the global 'Files' panel — let them bubble synchronously to SymDocumentManager.
            if (syncFiles.some(isPresetFile)) return;
            if (syncFiles.length > 0 && !syncFiles.some(isImageDropFile)) return;

            const shiftHeld = !!e.shiftKey;
            e.preventDefault();
            e.stopPropagation();

            const extracted = await extractDroppedFiles(e.dataTransfer, { maxFiles: 32 });
            if (extracted.some(isPresetFile)) return;
            const imgFiles = extracted.filter(isImageDropFile);
            if (!imgFiles.length) return;
            await importImageFiles(imgFiles, { forceAppend: shiftHeld || imgFiles.length > 1 });
        });
    }

    // ── Clipboard Ctrl+V / Cmd+V Image Paste ─────────────────────────────────
    if (typeof window !== 'undefined' && pattern && pattern.loadImageBytes) {
        window.addEventListener('paste', async (e) => {
            if (isTextTarget(e.target)) return;
            const imgFiles = extractPastedImageFiles(e.clipboardData);
            if (!imgFiles.length) return;
            e.preventDefault();
            await importImageFiles(imgFiles, { forceAppend: imgFiles.length > 1 });
        });
    }

    return {
        id:     'pattern',
        label:  'Pattern',
        title:  'Pattern texture, transform, and color adjustments',
        window: win,
    };
}
