/**
 * ImportDialog.js
 *
 * Modal dialog for importing pattern producers and/or visualization layers into
 * the current SymmHub document — from local files (`.json` + optional `.json.bin`),
 * pasted JSON snippets, drag-and-drop, the Files window, or built-in app presets
 * (PRESET_LIBRARY_CATALOG).
 *
 * Reuses the themed `.sym-prod-dialog` visual tokens (light/dark CSS vars).
 */

import {
    PRESET_LIBRARY_CATALOG,
    parseImportSource,
    computeImportPlan,
    executeImport,
    readFilesAsImportSource,
    loadPresetPackEntries,
    fetchPresetImportSource,
    pickLocalFiles,
    hasOsFiles,
    extractDroppedFiles,
    writeBlobToFile,
    showWarningBanner,
} from '../modules.js';

const STYLE_ID = 'sym-import-dialog-style';
const CSS = `
.sym-imp-backdrop { position: fixed; inset: 0; z-index: 10060; background: rgba(0, 0, 0, 0.42); display: flex; align-items: center; justify-content: center; padding: 14px; }
.sym-imp-dialog { width: min(760px, 100%); max-height: 88vh; display: flex; flex-direction: column; background: var(--bg-panel, #fff); color: var(--text-primary, #181c22); border: 1px solid var(--border-strong, rgba(128,128,128,0.45)); border-radius: 7px; box-shadow: 0 18px 48px rgba(0,0,0,0.38); overflow: hidden; font: 12px/1.38 system-ui, -apple-system, sans-serif; }
.sym-imp-hdr { padding: 10px 14px; font-weight: 600; font-size: 13px; border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sym-imp-tabs { display: flex; gap: 4px; margin-left: auto; margin-right: 8px; }
.sym-imp-tab { border: 1px solid var(--border-subtle, rgba(128,128,128,0.3)); background: transparent; color: inherit; border-radius: 4px; padding: 3px 10px; font-size: 11px; font-weight: 600; cursor: pointer; }
.sym-imp-tab--active { background: var(--accent-color, #0284c7); border-color: var(--accent-color, #0284c7); color: #fff; }
.sym-imp-close { border: none; background: transparent; color: inherit; cursor: pointer; font-size: 17px; line-height: 1; padding: 2px 6px; border-radius: 3px; }
.sym-imp-close:hover { background: var(--bg-hover, rgba(128,128,128,0.18)); }
.sym-imp-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.sym-imp-drop { border: 1.5px dashed var(--border-strong, rgba(128,128,128,0.45)); border-radius: 6px; padding: 14px; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; background: var(--bg-subtle, rgba(128,128,128,0.06)); transition: border-color 0.12s, background 0.12s; }
.sym-imp-drop--over { border-color: var(--accent-color, #0284c7); background: rgba(2,132,199,0.1); }
.sym-imp-drop__btns { display: flex; flex-wrap: wrap; gap: 6px; }
.sym-imp-btn { border: 1px solid var(--border-strong, rgba(128,128,128,0.4)); background: var(--bg-input, transparent); color: inherit; border-radius: 4px; padding: 5px 10px; font: inherit; font-weight: 500; cursor: pointer; }
.sym-imp-btn:hover { background: var(--bg-hover, rgba(128,128,128,0.14)); }
.sym-imp-btn:disabled { opacity: 0.45; cursor: default; }
.sym-imp-btn--primary { background: var(--accent-color, #0284c7); border-color: var(--accent-color, #0284c7); color: #fff; font-weight: 600; }
.sym-imp-btn--primary:hover:not(:disabled) { filter: brightness(1.08); background: var(--accent-color, #0284c7); }
.sym-imp-btn--sm { padding: 2px 8px; font-size: 11px; }
.sym-imp-paste { display: flex; flex-direction: column; gap: 6px; }
.sym-imp-paste textarea { width: 100%; min-height: 92px; box-sizing: border-box; font: 11px/1.35 ui-monospace, SFMono-Regular, Consolas, monospace; padding: 6px 8px; border: 1px solid var(--border-strong, rgba(128,128,128,0.4)); border-radius: 4px; background: var(--bg-input, transparent); color: inherit; resize: vertical; }
.sym-imp-preset-bar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sym-imp-preset-bar select, .sym-imp-preset-bar input { padding: 4px 8px; border: 1px solid var(--border-strong, rgba(128,128,128,0.4)); border-radius: 4px; background: var(--bg-input, var(--bg-panel, #fff)); color: inherit; font: inherit; }
.sym-imp-preset-bar select { flex: 1 1 220px; }
.sym-imp-preset-bar input { flex: 0 1 180px; }
.sym-imp-preset-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(112px, 1fr)); gap: 7px; max-height: 210px; overflow: auto; padding: 4px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.25)); border-radius: 5px; background: var(--bg-subtle, rgba(128,128,128,0.04)); }
.sym-imp-pcard { display: flex; flex-direction: column; gap: 3px; padding: 4px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); border-radius: 4px; background: var(--bg-panel, #fff); color: inherit; cursor: pointer; text-align: left; }
.sym-imp-pcard:hover { border-color: var(--accent-color, #0284c7); }
.sym-imp-pcard--sel { border-color: var(--accent-color, #0284c7); box-shadow: 0 0 0 1px var(--accent-color, #0284c7); }
.sym-imp-pcard img { width: 100%; aspect-ratio: 1; object-fit: cover; border-radius: 2px; background: #141820; display: block; }
.sym-imp-pcard__lbl { font-size: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sym-imp-summary { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 7px 10px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); border-radius: 5px; background: var(--bg-subtle, rgba(128,128,128,0.06)); font-size: 11px; }
.sym-imp-pill { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 999px; font-size: 10px; font-weight: 600; background: rgba(128,128,128,0.16); color: inherit; }
.sym-imp-pill--accent { background: rgba(2,132,199,0.16); color: var(--accent-color, #0284c7); }
.sym-imp-pill--warn { background: rgba(217,119,6,0.18); color: #b45309; }
.sym-imp-pill--ok { background: rgba(22,163,74,0.16); color: #15803d; }
.sym-imp-swatch { width: 10px; height: 10px; border-radius: 2px; border: 1px solid rgba(128,128,128,0.5); display: inline-block; }
.sym-imp-quick { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 11px; }
.sym-imp-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
@media (max-width: 680px) { .sym-imp-cols { grid-template-columns: 1fr; } }
.sym-imp-col { border: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); border-radius: 5px; overflow: hidden; display: flex; flex-direction: column; min-height: 90px; }
.sym-imp-col__hdr { padding: 5px 9px; font-size: 11px; font-weight: 600; background: var(--bg-subtle, rgba(128,128,128,0.08)); border-bottom: 1px solid var(--border-subtle, rgba(128,128,128,0.22)); display: flex; align-items: center; justify-content: space-between; }
.sym-imp-col__list { padding: 6px; display: flex; flex-direction: column; gap: 5px; max-height: 220px; overflow: auto; }
.sym-imp-row { display: flex; flex-direction: column; gap: 3px; padding: 5px 7px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.25)); border-radius: 4px; }
.sym-imp-row__top { display: flex; align-items: center; gap: 6px; }
.sym-imp-row__top input[type="checkbox"] { margin: 0; }
.sym-imp-row__id { flex: 1 1 auto; min-width: 60px; padding: 2px 5px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.35)); border-radius: 3px; background: var(--bg-input, transparent); color: inherit; font: 11px/1.2 ui-monospace, SFMono-Regular, Consolas, monospace; }
.sym-imp-row__meta { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding-left: 19px; font-size: 10px; color: var(--text-muted, #6f7782); }
.sym-imp-row__meta select { padding: 1px 4px; font-size: 10px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.35)); border-radius: 3px; background: var(--bg-input, var(--bg-panel, #fff)); color: inherit; }
.sym-imp-opts { display: flex; flex-wrap: wrap; gap: 6px 14px; padding: 8px 10px; border: 1px solid var(--border-subtle, rgba(128,128,128,0.25)); border-radius: 5px; font-size: 11px; }
.sym-imp-chk { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; user-select: none; }
.sym-imp-msg { font-size: 11px; padding: 6px 9px; border-radius: 4px; }
.sym-imp-msg--err { background: rgba(220,38,38,0.12); color: #b91c1c; }
.sym-imp-msg--warn { background: rgba(217,119,6,0.14); color: #92400e; }
.sym-imp-msg--info { background: rgba(2,132,199,0.1); color: var(--accent-color, #0284c7); }
.sym-imp-ftr { padding: 10px 14px; border-top: 1px solid var(--border-subtle, rgba(128,128,128,0.28)); display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sym-imp-empty { padding: 14px; text-align: center; font-size: 11px; color: var(--text-muted, #808a98); }
`;

const FALLBACK_THUMB = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' fill='%231b2130'/%3E%3Cpath d='M16 44l10-12 8 9 10-14 6 17H16z' fill='%23475569'/%3E%3Ccircle cx='24' cy='22' r='5' fill='%2364748b'/%3E%3C/svg%3E`;

function ensureStyle() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    document.head.appendChild(style);
}

/** Download an exported snippet `.json` (and optional `.json.bin` sidecar). */
export function downloadExportSnippet(snippet) {
    if (!snippet) return;
    const jsonBlob = new Blob([snippet.jsonText], { type: 'application/json' });
    writeBlobToFile(jsonBlob, snippet.fileName);
    if (snippet.binBuffer && snippet.binFileName) {
        const binBlob = new Blob([snippet.binBuffer], { type: 'application/octet-stream' });
        setTimeout(() => writeBlobToFile(binBlob, snippet.binFileName), 180);
    }
}

/** Copy snippet JSON text to clipboard with user feedback. */
export async function copyExportSnippet(snippet) {
    if (!snippet) return false;
    if (snippet.binBuffer) {
        showWarningBanner(`"${snippet.suggestedName}" includes binary image/buffer data; use Export JSON instead to keep its .bin sidecar.`, 6000);
    }
    try {
        await navigator.clipboard.writeText(snippet.jsonText);
        return true;
    } catch (_) {
        showWarningBanner('Clipboard write was blocked by the browser. Use Export JSON instead.', 5000);
        return false;
    }
}

function currentSymmetrySummary(host) {
    const sym = host.getParams?.()?.symmetry;
    const grp = sym?.group;
    const gVal = grp?.getValue?.();
    const gp = gVal?.params || {};
    const groupType = sym?.groupType?.getValue?.() || '';
    const subType = gp.type || gp.name || '';
    return {
        groupType,
        className: gVal?.className || '',
        subType,
        label: [groupType || gVal?.className, subType].filter(Boolean).join(' · ') || 'Unknown',
    };
}

/**
 * Open the Composer Import modal dialog.
 *
 * @param {object} host          SymRenderer host API
 * @param {object} [opts]
 * @param {'both'|'producers'|'visualizers'} [opts.initialFocus='both']
 * @param {'file'|'presets'} [opts.initialTab='file']
 * @param {object} [opts.source] pre-loaded `{ jsonObj, binBuffer, sourceName, sourceUrl, binName }`
 * @param {boolean} [opts.showPaste=false]
 */
export function openImportDialog(host, opts = {}) {
    if (typeof document === 'undefined') return;
    ensureStyle();

    const pm = host.getPatternManager();
    const vis = host.getVisualization();
    const docMgr = host.getDocManager();
    const registry = host.getProducerRegistry();
    const groupMakerFactory = host.getGroupMakerFactory?.() || null;

    const initialFocus = opts.initialFocus || 'both';
    let mTab = opts.initialTab || 'file';
    let mSource = null;        // { jsonObj, binBuffer, sourceName, sourceUrl, binName }
    let mParsed = null;        // parseImportSource() result
    let mSelProds = new Set();
    let mSelLayers = new Set();
    let mProdIdOverrides = {};
    let mLayerIdOverrides = {};
    let mLayerTargetMap = {};
    let mPoseMode = 'preserve_own_if_diff';
    let mAddDefaultLayer = true;
    let mStartPaused = false;
    let mApplySymmetry = false;   // default OFF per user preference
    let mApplyBackground = false; // default OFF per user preference
    let mBusy = false;
    let mError = '';
    let mStatus = '';
    let mPasteOpen = !!opts.showPaste;
    let mPresetPackId = PRESET_LIBRARY_CATALOG[0]?.id || '';
    let mPresetEntries = [];
    let mPresetFilter = '';
    let mSelectedPresetUrl = '';

    const backdrop = document.createElement('div');
    backdrop.className = 'sym-imp-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    const dialog = document.createElement('div');
    dialog.className = 'sym-imp-dialog';

    const hdr = document.createElement('div');
    hdr.className = 'sym-imp-hdr';
    const titleEl = document.createElement('span');
    titleEl.textContent = 'Import Producers / Visualizers';
    const tabsWrap = document.createElement('div');
    tabsWrap.className = 'sym-imp-tabs';
    const tabFile = document.createElement('button');
    tabFile.type = 'button';
    tabFile.className = 'sym-imp-tab';
    tabFile.textContent = 'From File';
    const tabPresets = document.createElement('button');
    tabPresets.type = 'button';
    tabPresets.className = 'sym-imp-tab';
    tabPresets.textContent = 'From Presets';
    tabsWrap.append(tabFile, tabPresets);
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sym-imp-close';
    closeBtn.textContent = '\u00D7';
    closeBtn.setAttribute('aria-label', 'Close');
    hdr.append(titleEl, tabsWrap, closeBtn);

    const body = document.createElement('div');
    body.className = 'sym-imp-body';

    const sourcePane = document.createElement('div');
    sourcePane.style.display = 'flex';
    sourcePane.style.flexDirection = 'column';
    sourcePane.style.gap = '8px';

    const msgBox = document.createElement('div');
    const previewPane = document.createElement('div');
    previewPane.style.display = 'flex';
    previewPane.style.flexDirection = 'column';
    previewPane.style.gap = '8px';

    body.append(sourcePane, msgBox, previewPane);

    const ftr = document.createElement('div');
    ftr.className = 'sym-imp-ftr';
    const statusEl = document.createElement('span');
    statusEl.style.fontSize = '11px';
    statusEl.style.color = 'var(--text-muted, #6f7782)';
    const ftrBtns = document.createElement('div');
    ftrBtns.style.display = 'flex';
    ftrBtns.style.gap = '8px';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'sym-imp-btn';
    cancelBtn.textContent = 'Cancel';
    const importBtn = document.createElement('button');
    importBtn.type = 'button';
    importBtn.className = 'sym-imp-btn sym-imp-btn--primary';
    importBtn.textContent = 'Import';
    ftrBtns.append(cancelBtn, importBtn);
    ftr.append(statusEl, ftrBtns);

    dialog.append(hdr, body, ftr);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    const close = () => {
        window.removeEventListener('keydown', onKey);
        backdrop.remove();
    };
    const onKey = (e) => {
        if (e.key === 'Escape' && !mBusy) { e.preventDefault(); close(); }
    };
    closeBtn.addEventListener('click', () => { if (!mBusy) close(); });
    cancelBtn.addEventListener('click', () => { if (!mBusy) close(); });
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop && !mBusy) close(); });
    window.addEventListener('keydown', onKey);

    tabFile.addEventListener('click', () => { mTab = 'file'; renderSourcePane(); });
    tabPresets.addEventListener('click', () => {
        mTab = 'presets';
        renderSourcePane();
        if (!mPresetEntries.length) loadSelectedPack();
    });

    function getSharedPose() {
        const pt = host.getParams?.()?.pattern?.patternTransform;
        return pt?.getValue ? pt.getValue() : null;
    }

    function existingProducerIds() {
        return pm.getSlots().map(s => s.id);
    }

    function existingLayerIds() {
        return vis.getLayers().map(l => l.getId()).filter(Boolean);
    }

    function getPlan() {
        if (!mParsed) return null;
        return computeImportPlan(mParsed, {
            selectedProducerIds:        [...mSelProds],
            selectedLayerIndices:       [...mSelLayers],
            producerIdOverrides:        mProdIdOverrides,
            layerIdOverrides:           mLayerIdOverrides,
            layerTargetMap:             mLayerTargetMap,
            existingProducerIds:        existingProducerIds(),
            existingLayerIds:           existingLayerIds(),
            currentSharedPose:          getSharedPose(),
            poseMode:                   mPoseMode,
            startPaused:                mStartPaused,
            addDefaultLayerForUnpaired: mAddDefaultLayer,
            applySymmetry:              mApplySymmetry,
            applyBackground:            mApplyBackground,
        });
    }

    function applyFocusPreset(focus) {
        if (!mParsed) return;
        if (focus === 'producers') {
            mSelProds = new Set(mParsed.producers.map(p => p.id));
            mSelLayers = new Set();
            mAddDefaultLayer = true;
        } else if (focus === 'visualizers') {
            mSelProds = new Set();
            mSelLayers = new Set(mParsed.layers.map(l => l.index));
            mAddDefaultLayer = false;
        } else if (focus === 'none') {
            mSelProds = new Set();
            mSelLayers = new Set();
        } else {
            mSelProds = new Set(mParsed.producers.map(p => p.id));
            mSelLayers = new Set(mParsed.layers.map(l => l.index));
            mAddDefaultLayer = mParsed.layers.length === 0;
        }
    }

    function setSource(src, focusOverride = null) {
        mError = '';
        mSource = src;
        mProdIdOverrides = {};
        mLayerIdOverrides = {};
        mLayerTargetMap = {};
        try {
            mParsed = parseImportSource(src.jsonObj, {
                registry,
                groupMakerFactory,
                sourceName: src.sourceName,
                sourceUrl:  src.sourceUrl,
            });
            const focus = focusOverride || (
                mParsed.snippetKind === 'producers' ? 'producers'
                    : mParsed.snippetKind === 'layers' ? 'visualizers'
                        : initialFocus
            );
            applyFocusPreset(focus);
            // If visualizers-only focus on a doc with 0 layers, fall back gracefully
            if (focus === 'visualizers' && !mParsed.layers.length && mParsed.producers.length) {
                applyFocusPreset('both');
            }
            if (focus === 'producers' && !mParsed.producers.length && mParsed.layers.length) {
                applyFocusPreset('visualizers');
            }
            // When importing visualizers only and no co-imported producer exists,
            // pre-select current active producer for legacy unqualified layers if one exists.
            const activeSlot = pm.getActiveSlot();
            if (activeSlot) {
                for (const l of mParsed.layers) {
                    if (!l.isProducerIndependent && !l.explicitSource && !mParsed.producers.length) {
                        mLayerTargetMap[l.index] = activeSlot.id;
                    }
                }
            }
        } catch (err) {
            mParsed = null;
            mError = err?.message || String(err);
        }
        render();
    }

    async function handleFiles(files) {
        mError = '';
        mStatus = 'Reading file\u2026';
        updateFooter();
        try {
            const src = await readFilesAsImportSource(files);
            mStatus = '';
            setSource(src);
        } catch (err) {
            mStatus = '';
            mError = err?.message || String(err);
            renderMessage();
            updateFooter();
        }
    }

    async function loadSelectedPack() {
        const pack = PRESET_LIBRARY_CATALOG.find(p => p.id === mPresetPackId);
        if (!pack) return;
        mStatus = `Loading ${pack.label}\u2026`;
        mError = '';
        updateFooter();
        try {
            mPresetEntries = await loadPresetPackEntries(pack);
            mStatus = '';
        } catch (err) {
            mPresetEntries = [];
            mStatus = '';
            mError = `Could not load preset list: ${err?.message || err}`;
        }
        renderSourcePane();
        renderMessage();
        updateFooter();
    }

    async function selectPreset(entry) {
        mSelectedPresetUrl = entry.jsonUrl;
        mError = '';
        mStatus = `Fetching ${entry.label}\u2026`;
        updateFooter();
        try {
            const src = await fetchPresetImportSource(entry.jsonUrl);
            mStatus = '';
            setSource(src);
        } catch (err) {
            mStatus = '';
            mError = err?.message || String(err);
            renderMessage();
            updateFooter();
        }
    }

    function renderSourcePane() {
        tabFile.classList.toggle('sym-imp-tab--active', mTab === 'file');
        tabPresets.classList.toggle('sym-imp-tab--active', mTab === 'presets');
        sourcePane.replaceChildren();

        if (mTab === 'file') {
            const drop = document.createElement('div');
            drop.className = 'sym-imp-drop';
            const hint = document.createElement('span');
            hint.textContent = mSource && !mSource.sourceUrl
                ? `Loaded: ${mSource.sourceName}.json${mSource.binName ? ` + ${mSource.binName}` : ''}`
                : 'Drop a .json document (and optional .json.bin sidecar) here';
            const btns = document.createElement('div');
            btns.className = 'sym-imp-drop__btns';
            const chooseBtn = document.createElement('button');
            chooseBtn.type = 'button';
            chooseBtn.className = 'sym-imp-btn';
            chooseBtn.textContent = 'Choose File\u2026';
            chooseBtn.addEventListener('click', async () => {
                const picked = await pickLocalFiles({ accept: '.json,.bin', multiple: true });
                if (picked && picked.length) handleFiles(picked);
            });
            const pasteBtn = document.createElement('button');
            pasteBtn.type = 'button';
            pasteBtn.className = 'sym-imp-btn';
            pasteBtn.textContent = mPasteOpen ? 'Hide JSON' : 'Paste JSON';
            pasteBtn.addEventListener('click', () => { mPasteOpen = !mPasteOpen; renderSourcePane(); });
            btns.append(chooseBtn, pasteBtn);
            drop.append(hint, btns);

            drop.addEventListener('dragover', (e) => {
                if (!hasOsFiles(e.dataTransfer)) return;
                e.preventDefault();
                e.stopPropagation();
                drop.classList.add('sym-imp-drop--over');
            });
            drop.addEventListener('dragleave', () => drop.classList.remove('sym-imp-drop--over'));
            drop.addEventListener('drop', (e) => {
                if (!hasOsFiles(e.dataTransfer)) return;
                e.preventDefault();
                e.stopPropagation();
                drop.classList.remove('sym-imp-drop--over');
                extractDroppedFiles(e.dataTransfer).then(files => {
                    if (files.length) handleFiles(files);
                });
            });
            sourcePane.appendChild(drop);

            if (mPasteOpen) {
                const pWrap = document.createElement('div');
                pWrap.className = 'sym-imp-paste';
                const ta = document.createElement('textarea');
                ta.placeholder = 'Paste exported SymmHub producer/layer snippet JSON or full document JSON here\u2026';
                const row = document.createElement('div');
                row.style.display = 'flex';
                row.style.justifyContent = 'flex-end';
                const parseBtn = document.createElement('button');
                parseBtn.type = 'button';
                parseBtn.className = 'sym-imp-btn sym-imp-btn--sm';
                parseBtn.textContent = 'Parse JSON';
                parseBtn.addEventListener('click', () => {
                    try {
                        const obj = JSON.parse(ta.value);
                        setSource({ jsonObj: obj, binBuffer: null, sourceName: obj.name || 'pasted', binName: null });
                    } catch (err) {
                        mError = `Invalid JSON: ${err.message}`;
                        renderMessage();
                    }
                });
                row.appendChild(parseBtn);
                pWrap.append(ta, row);
                sourcePane.appendChild(pWrap);
            }
            return;
        }

        // ── From Presets tab ──
        const bar = document.createElement('div');
        bar.className = 'sym-imp-preset-bar';
        const sel = document.createElement('select');
        const byCat = new Map();
        for (const pack of PRESET_LIBRARY_CATALOG) {
            if (!byCat.has(pack.category)) byCat.set(pack.category, []);
            byCat.get(pack.category).push(pack);
        }
        for (const [cat, packs] of byCat.entries()) {
            const og = document.createElement('optgroup');
            og.label = cat;
            for (const pack of packs) {
                const optEl = document.createElement('option');
                optEl.value = pack.id;
                optEl.textContent = pack.label;
                if (pack.id === mPresetPackId) optEl.selected = true;
                og.appendChild(optEl);
            }
            sel.appendChild(og);
        }
        sel.addEventListener('change', () => {
            mPresetPackId = sel.value;
            mPresetFilter = '';
            loadSelectedPack();
        });
        const filter = document.createElement('input');
        filter.type = 'search';
        filter.placeholder = 'Filter presets\u2026';
        filter.value = mPresetFilter;
        filter.addEventListener('input', () => {
            mPresetFilter = filter.value;
            renderPresetGrid(grid);
        });
        bar.append(sel, filter);

        const grid = document.createElement('div');
        grid.className = 'sym-imp-preset-grid';
        renderPresetGrid(grid);
        sourcePane.append(bar, grid);
    }

    function renderPresetGrid(grid) {
        grid.replaceChildren();
        const q = mPresetFilter.trim().toLowerCase();
        const shown = q ? mPresetEntries.filter(e => e.label.toLowerCase().includes(q)) : mPresetEntries;
        if (!shown.length) {
            const empty = document.createElement('div');
            empty.className = 'sym-imp-empty';
            empty.style.gridColumn = '1 / -1';
            empty.textContent = mPresetEntries.length ? 'No matching presets.' : 'Select a preset pack above.';
            grid.appendChild(empty);
            return;
        }
        for (const entry of shown) {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'sym-imp-pcard' + (entry.jsonUrl === mSelectedPresetUrl ? ' sym-imp-pcard--sel' : '');
            card.title = entry.label;
            const img = document.createElement('img');
            img.loading = 'lazy';
            img.alt = entry.label;
            img.src = entry.thumbUrl || FALLBACK_THUMB;
            img.addEventListener('error', () => {
                if (img.src !== FALLBACK_THUMB) img.src = FALLBACK_THUMB;
            });
            const lbl = document.createElement('span');
            lbl.className = 'sym-imp-pcard__lbl';
            lbl.textContent = entry.label;
            card.append(img, lbl);
            card.addEventListener('click', () => selectPreset(entry));
            grid.appendChild(card);
        }
    }

    function renderMessage() {
        msgBox.replaceChildren();
        if (mError) {
            const el = document.createElement('div');
            el.className = 'sym-imp-msg sym-imp-msg--err';
            el.textContent = mError;
            msgBox.appendChild(el);
            return;
        }
        const plan = getPlan();
        if (plan && plan.errors.length) {
            const el = document.createElement('div');
            el.className = 'sym-imp-msg sym-imp-msg--err';
            el.textContent = plan.errors.join(' · ');
            msgBox.appendChild(el);
            return;
        }
        if (plan && plan.missingBinary && !mSource?.binBuffer) {
            const el = document.createElement('div');
            el.className = 'sym-imp-msg sym-imp-msg--warn';
            el.textContent = `Binary sidecar "${mParsed.binaryInfo.file || '.json.bin'}" is not loaded, and selected items reference ${plan.neededChunks.length} chunk(s). Select the matching .json.bin alongside the .json file to keep embedded images/buffers.`;
            msgBox.appendChild(el);
        }
    }

    function renderPreview() {
        previewPane.replaceChildren();
        if (!mParsed) {
            const empty = document.createElement('div');
            empty.className = 'sym-imp-empty';
            empty.textContent = 'Select a document or preset to preview its producers and visualization layers.';
            previewPane.appendChild(empty);
            return;
        }

        const plan = getPlan();
        const curSym = currentSymmetrySummary(host);
        const curBg = host.getParams?.()?.display?.backgroundColor?.getValue?.() || '#ffffff00';

        // Summary strip
        const summary = document.createElement('div');
        summary.className = 'sym-imp-summary';
        const nameEl = document.createElement('strong');
        nameEl.textContent = mParsed.name;
        summary.appendChild(nameEl);

        const kindPill = document.createElement('span');
        kindPill.className = 'sym-imp-pill sym-imp-pill--accent';
        kindPill.textContent = mParsed.snippetKind
            ? `snippet (${mParsed.snippetKind})`
            : (mParsed.isLegacy ? 'legacy single-producer' : 'multi-producer');
        summary.appendChild(kindPill);

        if (mParsed.symmetry) {
            const diffFam = !!(mParsed.symmetry.groupType && curSym.groupType && mParsed.symmetry.groupType !== curSym.groupType);
            const symPill = document.createElement('span');
            symPill.className = 'sym-imp-pill' + (diffFam ? ' sym-imp-pill--warn' : '');
            symPill.textContent = `Sym: ${mParsed.symmetry.label}`;
            symPill.title = diffFam
                ? `Source family (${mParsed.symmetry.groupType}) differs from current (${curSym.groupType})`
                : `Current: ${curSym.label}`;
            summary.appendChild(symPill);
        }

        if (mParsed.backgroundColor) {
            const bgPill = document.createElement('span');
            bgPill.className = 'sym-imp-pill';
            const sw = document.createElement('span');
            sw.className = 'sym-imp-swatch';
            sw.style.background = mParsed.backgroundColor;
            bgPill.append(sw, document.createTextNode(mParsed.backgroundColor));
            bgPill.title = `Source background (current: ${curBg})`;
            summary.appendChild(bgPill);
        }

        if (mParsed.binaryInfo.hasChunks) {
            const bPill = document.createElement('span');
            bPill.className = 'sym-imp-pill ' + (mSource?.binBuffer ? 'sym-imp-pill--ok' : 'sym-imp-pill--warn');
            bPill.textContent = mSource?.binBuffer
                ? `.bin loaded (${mParsed.binaryInfo.chunkNames.length} chunks)`
                : `.bin missing (${mParsed.binaryInfo.chunkNames.length} chunks)`;
            summary.appendChild(bPill);
        }
        previewPane.appendChild(summary);

        // Quick selection presets
        const quick = document.createElement('div');
        quick.className = 'sym-imp-quick';
        const qLabel = document.createElement('span');
        qLabel.textContent = 'Select:';
        qLabel.style.color = 'var(--text-muted, #6f7782)';
        quick.appendChild(qLabel);
        for (const [key, lbl] of [['both', 'All'], ['producers', 'Producers only'], ['visualizers', 'Visualizers only'], ['none', 'None']]) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'sym-imp-btn sym-imp-btn--sm';
            b.textContent = lbl;
            b.addEventListener('click', () => {
                applyFocusPreset(key);
                render();
            });
            quick.appendChild(b);
        }
        previewPane.appendChild(quick);

        // Heavy multi-PDE hint
        const heavyPdes = mParsed.producers.filter(p => mSelProds.has(p.id) && p.canAnimate && p.stats?.gridSize >= 512);
        const existingHeavy = pm.getSlots().filter(s => s.enabled && s.instance?.canAnimate && (pm.getSlotStats(s.id)?.gridSize || 0) >= 512);
        if (heavyPdes.length > 0 && (heavyPdes.length + existingHeavy.length) >= 2) {
            const warn = document.createElement('div');
            warn.className = 'sym-imp-msg sym-imp-msg--warn';
            warn.textContent = `GPU load notice: this will run ${heavyPdes.length + existingHeavy.length} high-resolution (\u2265512) simulations simultaneously. You can check "Start imported simulations paused" below if needed.`;
            previewPane.appendChild(warn);
        }

        // Two-column checklists
        const cols = document.createElement('div');
        cols.className = 'sym-imp-cols';

        // ── Producers column ──
        const pCol = document.createElement('div');
        pCol.className = 'sym-imp-col';
        const pHdr = document.createElement('div');
        pHdr.className = 'sym-imp-col__hdr';
        pHdr.textContent = `Producers (${mSelProds.size}/${mParsed.producers.length})`;
        const pList = document.createElement('div');
        pList.className = 'sym-imp-col__list';
        if (!mParsed.producers.length) {
            const e = document.createElement('div');
            e.className = 'sym-imp-empty';
            e.textContent = 'No producers in source.';
            pList.appendChild(e);
        }
        const existingProdSet = new Set(existingProducerIds());
        for (const p of mParsed.producers) {
            const row = document.createElement('div');
            row.className = 'sym-imp-row';
            const top = document.createElement('div');
            top.className = 'sym-imp-row__top';
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = mSelProds.has(p.id);
            chk.disabled = !p.knownType;
            chk.addEventListener('change', () => {
                if (chk.checked) mSelProds.add(p.id);
                else mSelProds.delete(p.id);
                renderMessage();
                renderPreview();
                updateFooter();
            });
            const idInput = document.createElement('input');
            idInput.type = 'text';
            idInput.className = 'sym-imp-row__id';
            const planned = plan?.plannedProducers.find(pp => pp.oldId === p.id);
            idInput.value = mProdIdOverrides[p.id] !== undefined
                ? mProdIdOverrides[p.id]
                : (planned?.newId || p.id);
            idInput.disabled = !chk.checked;
            idInput.title = 'Target producer slot id';
            idInput.addEventListener('input', () => {
                mProdIdOverrides[p.id] = idInput.value;
                renderMessage();
                updateFooter();
            });
            const badge = document.createElement('span');
            badge.className = 'sym-imp-pill' + (p.knownType ? '' : ' sym-imp-pill--warn');
            badge.textContent = p.knownType ? p.label : `Unknown: ${p.typeId}`;
            top.append(chk, idInput, badge);

            const meta = document.createElement('div');
            meta.className = 'sym-imp-row__meta';
            if (planned && planned.renamed && mProdIdOverrides[p.id] === undefined) {
                const rn = document.createElement('span');
                rn.className = 'sym-imp-pill sym-imp-pill--accent';
                rn.textContent = `${p.id} \u2192 ${planned.newId}`;
                meta.appendChild(rn);
            } else if (existingProdSet.has(p.id) && !chk.checked) {
                const dup = document.createElement('span');
                dup.textContent = 'same id exists';
                meta.appendChild(dup);
            }
            if (planned?.transformMode === 'own' || p.transformMode === 'own') {
                const poseChip = document.createElement('span');
                poseChip.className = 'sym-imp-pill';
                poseChip.textContent = 'own box';
                meta.appendChild(poseChip);
            }
            if (p.stats?.gridSize) {
                const gs = document.createElement('span');
                gs.textContent = `${p.stats.gridSize}\u00D7${p.stats.gridSize}`
                    + (p.stats.workerSteps ? ` \u00B7 ${p.stats.workerSteps} steps` : '');
                meta.appendChild(gs);
            }
            if (p.canAnimate) {
                const an = document.createElement('span');
                an.textContent = mStartPaused ? 'paused' : (p.running ? 'animated' : 'paused');
                meta.appendChild(an);
            }
            row.append(top, meta);
            pList.appendChild(row);
        }
        pCol.append(pHdr, pList);

        // ── Visualizers column ──
        const lCol = document.createElement('div');
        lCol.className = 'sym-imp-col';
        const lHdr = document.createElement('div');
        lHdr.className = 'sym-imp-col__hdr';
        lHdr.textContent = `Visualizers (${mSelLayers.size}/${mParsed.layers.length})`;
        const lList = document.createElement('div');
        lList.className = 'sym-imp-col__list';
        if (!mParsed.layers.length) {
            const e = document.createElement('div');
            e.className = 'sym-imp-empty';
            e.textContent = 'No visualization layers in source.';
            lList.appendChild(e);
        }
        const liveSlotIds = existingProducerIds();
        for (const l of mParsed.layers) {
            const row = document.createElement('div');
            row.className = 'sym-imp-row';
            const top = document.createElement('div');
            top.className = 'sym-imp-row__top';
            const chk = document.createElement('input');
            chk.type = 'checkbox';
            chk.checked = mSelLayers.has(l.index);
            chk.addEventListener('change', () => {
                if (chk.checked) mSelLayers.add(l.index);
                else mSelLayers.delete(l.index);
                renderMessage();
                renderPreview();
                updateFooter();
            });
            const idInput = document.createElement('input');
            idInput.type = 'text';
            idInput.className = 'sym-imp-row__id';
            const plannedL = plan?.plannedLayers.find(pl => pl.oldIndex === l.index);
            idInput.value = mLayerIdOverrides[l.index] !== undefined
                ? mLayerIdOverrides[l.index]
                : (plannedL?.newId || l.id);
            idInput.disabled = !chk.checked;
            idInput.title = 'Target layer id';
            idInput.addEventListener('input', () => {
                mLayerIdOverrides[l.index] = idInput.value;
                updateFooter();
            });
            const kind = document.createElement('span');
            kind.className = 'sym-imp-pill';
            kind.textContent = l.kind;
            top.append(chk, idInput, kind);

            const meta = document.createElement('div');
            meta.className = 'sym-imp-row__meta';
            if (l.isProducerIndependent) {
                const ind = document.createElement('span');
                ind.textContent = 'independent';
                meta.appendChild(ind);
            } else {
                const tLabel = document.createElement('span');
                tLabel.textContent = 'target:';
                const tSel = document.createElement('select');
                tSel.disabled = !chk.checked;

                const addOpt = (value, text, selected) => {
                    const o = document.createElement('option');
                    o.value = value;
                    o.textContent = text;
                    if (selected) o.selected = true;
                    tSel.appendChild(o);
                };

                const curTarget = mLayerTargetMap[l.index] !== undefined
                    ? mLayerTargetMap[l.index]
                    : (l.sourceProducer && mSelProds.has(l.sourceProducer)
                        ? l.sourceProducer
                        : (l.explicitSource && liveSlotIds.includes(l.explicitSource) ? l.explicitSource : 'auto'));

                addOpt('auto', 'auto', curTarget === 'auto');
                for (const pp of (plan?.plannedProducers || [])) {
                    const txt = pp.renamed
                        ? `${pp.oldId} \u2192 ${pp.newId} (new)`
                        : `${pp.newId} (new)`;
                    addOpt(pp.oldId, txt, curTarget === pp.oldId || curTarget === pp.newId);
                }
                for (const sid of liveSlotIds) {
                    addOpt(sid, `${sid} (existing)`, curTarget === sid);
                }
                tSel.addEventListener('change', () => {
                    mLayerTargetMap[l.index] = tSel.value;
                    updateFooter();
                });
                meta.append(tLabel, tSel);
            }
            if (l.opacity < 1) {
                const op = document.createElement('span');
                op.textContent = `${Math.round(l.opacity * 100)}%`;
                meta.appendChild(op);
            }
            if (!l.enabled) {
                const off = document.createElement('span');
                off.textContent = 'hidden';
                meta.appendChild(off);
            }
            if (l.hasCrossProducerMix) {
                const mix = document.createElement('span');
                mix.className = 'sym-imp-pill sym-imp-pill--warn';
                mix.textContent = 'cross-producer mix';
                mix.title = 'This layer references multiple producers in one image list; only one source producer renders at a time.';
                meta.appendChild(mix);
            }
            row.append(top, meta);
            lList.appendChild(row);
        }
        lCol.append(lHdr, lList);

        cols.append(pCol, lCol);
        previewPane.appendChild(cols);

        // Options row
        const optsRow = document.createElement('div');
        optsRow.className = 'sym-imp-opts';
        const mkChk = (checked, label, onChange, title = '') => {
            const lbl = document.createElement('label');
            lbl.className = 'sym-imp-chk';
            if (title) lbl.title = title;
            const c = document.createElement('input');
            c.type = 'checkbox';
            c.checked = !!checked;
            c.addEventListener('change', () => { onChange(c.checked); renderMessage(); renderPreview(); updateFooter(); });
            lbl.append(c, document.createTextNode(label));
            return lbl;
        };

        optsRow.append(
            mkChk(mPoseMode !== 'shared', 'Preserve own pattern box if different',
                (v) => { mPoseMode = v ? 'preserve_own_if_diff' : 'shared'; },
                'Set transformMode to "own" when the imported pose differs from the current scene pattern box'),
            mkChk(mAddDefaultLayer, 'Add default layer for unpaired producers',
                (v) => { mAddDefaultLayer = v; }),
            mkChk(mStartPaused, 'Start imported simulations paused',
                (v) => { mStartPaused = v; }),
            mkChk(mApplySymmetry, 'Apply source symmetry',
                (v) => { mApplySymmetry = v; },
                'Keep unchecked to preserve the current document symmetry'),
            mkChk(mApplyBackground, 'Apply source background',
                (v) => { mApplyBackground = v; },
                'Keep unchecked to preserve the current document background color'),
        );
        previewPane.appendChild(optsRow);
    }

    function updateFooter() {
        const plan = getPlan();
        const pCount = plan?.plannedProducers.length || 0;
        const lCount = plan?.plannedLayers.length || 0;
        const parts = [];
        if (pCount) parts.push(`${pCount} producer${pCount > 1 ? 's' : ''}`);
        if (lCount) parts.push(`${lCount} layer${lCount > 1 ? 's' : ''}`);
        importBtn.textContent = parts.length ? `Import ${parts.join(', ')}` : 'Import';
        const canApply = !!mParsed && !mBusy && !(plan?.errors.length)
            && (pCount > 0 || lCount > 0 || mApplySymmetry || mApplyBackground);
        importBtn.disabled = !canApply;
        cancelBtn.disabled = mBusy;
        statusEl.textContent = mStatus || '';
    }

    function render() {
        renderSourcePane();
        renderMessage();
        renderPreview();
        updateFooter();
    }

    importBtn.addEventListener('click', async () => {
        const plan = getPlan();
        if (!mParsed || !plan || plan.errors.length || mBusy) return;
        mBusy = true;
        mError = '';
        mStatus = 'Importing\u2026';
        renderMessage();
        updateFooter();

        const params = host.getParams?.();
        try {
            await executeImport({
                parsed:               mParsed,
                plan,
                patternManager:       pm,
                visualizationManager: vis,
                binaryBuffer:         mSource?.binBuffer || null,
                currentDocument:      docMgr?.getCurrentDocument?.() || null,
                applySymmetry:        mApplySymmetry,
                applyBackground:      mApplyBackground,
                applyParams: {
                    getSymmetry:   () => params?.symmetry?.getValue?.(),
                    setSymmetry:   (v) => params?.symmetry?.setValue?.(v, true),
                    getBackground: () => params?.display?.backgroundColor?.getValue?.(),
                    setBackground: (v) => params?.display?.backgroundColor?.setValue?.(v),
                },
                onStatus: (msg) => {
                    mStatus = msg || 'Loading\u2026';
                    updateFooter();
                },
                recordUndo: true,
            });
            host.refreshToolUI?.();
            host.scheduleRepaint?.();
            mBusy = false;
            close();
        } catch (err) {
            console.error('ImportDialog executeImport error:', err);
            mBusy = false;
            mStatus = '';
            mError = err?.message || String(err);
            renderMessage();
            updateFooter();
        }
    });

    if (opts.source) {
        setSource(opts.source);
    } else {
        render();
        if (mTab === 'presets') loadSelectedPack();
    }
}
