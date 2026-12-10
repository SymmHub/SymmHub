import {
    getParam,
    isDefined,
    isFunction,
    TW as twgl,
    ParamChoice, 
    ParamInt,
    ParamBool,
    ParamImage,
    ParamFunc,
    asyncTracker,
    CustomImageManager,
    InterpolationNames,
    createImageSelector,
}
from './modules.js';

const DEFAULT_TEX_INFO = [{
        name: 'orange arrow',
        path: 'images/arrow_orange.png'
    }
];

var sDefaultTexture = null;

// ------------------------------------------------------------------ //
//  Pure texture-tree helpers (also exported for tests)
// ------------------------------------------------------------------ //

/**
 * Flatten a texInfo tree (flat leaves or arbitrarily nested folders) into leaf
 * records `{ name, path, thumb, category, trail }`.
 */
export function flattenTextureTree(texInfo) {
    const leaves = [];
    const walk = (nodes, topCategory, trail) => {
        for (const entry of nodes || []) {
            if (!entry) continue;
            if (Array.isArray(entry.items)) {
                const cat = topCategory || entry.name || '';
                walk(entry.items, cat, [...trail, entry.name || '']);
            } else if (entry.name) {
                leaves.push({
                    name:     entry.name,
                    path:     entry.path,
                    thumb:    entry.thumb || entry.path,
                    category: topCategory || '',
                    trail,
                });
            }
        }
    };
    walk(texInfo, '', []);
    return leaves;
}

/**
 * Return top-level category tabs `{ name, count }` for a nested texInfo tree,
 * or `[]` when texInfo has no folder entries.
 */
export function getTextureCategories(texInfo) {
    const folders = (texInfo || []).filter(e => e && Array.isArray(e.items));
    if (!folders.length) return [];
    const allLeaves = flattenTextureTree(texInfo);
    const tabs = [{ name: 'All', count: allLeaves.length }];
    for (const folder of folders) {
        tabs.push({ name: folder.name, count: flattenTextureTree(folder.items).length });
    }
    return tabs;
}

/**
 * Filter leaf textures by category ('All' or top-level folder name) and
 * space-separated case-insensitive query tokens matched against name and path.
 */
export function filterTextureEntries(texInfo, { category = 'All', query = '' } = {}) {
    const all = flattenTextureTree(texInfo);
    const q = String(query ?? '').trim().toLowerCase();
    const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

    return all.filter(entry => {
        if (category && category !== 'All' && entry.category !== category) {
            return false;
        }
        if (tokens.length) {
            const haystack = `${entry.name} ${entry.trail.join(' ')}`.toLowerCase();
            if (!tokens.every(tok => haystack.includes(tok))) return false;
        }
        return true;
    });
}

// ------------------------------------------------------------------ //
//  Shared texture selector singleton (one window reused by all TextureFile instances)
// ------------------------------------------------------------------ //
const BROWSER_STYLE_ID = 'texture-browser-style';
const BROWSER_CSS = `
.tex-browser-toolbar {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 8px 8px 6px;
    background: var(--bg-panel, #f5f6f8);
    border-bottom: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.14));
    font: 12px var(--font-sans, system-ui, sans-serif);
    color: var(--text-primary, #181c22);
    box-sizing: border-box;
}
.tex-browser-search-row {
    display: flex;
    align-items: center;
    gap: 6px;
}
.tex-browser-search-wrap {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
}
.tex-browser-search {
    width: 100%;
    height: 28px;
    padding: 0 26px 0 9px;
    border: 1px solid var(--border-input, rgba(24, 28, 34, 0.22));
    border-radius: var(--radius-sm, 4px);
    background: var(--bg-input, #ffffff);
    color: var(--text-primary, #181c22);
    font: 12px/1.2 var(--font-sans, system-ui, sans-serif);
    box-sizing: border-box;
}
.tex-browser-search:focus {
    outline: none;
    border-color: var(--accent, #0969da);
}
.tex-browser-clear {
    position: absolute;
    right: 4px;
    width: 20px;
    height: 20px;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--text-muted, #687280);
    font-size: 14px;
    line-height: 1;
    cursor: pointer;
    display: none;
    align-items: center;
    justify-content: center;
    padding: 0;
}
.tex-browser-clear:hover {
    background: var(--bg-hover, rgba(0, 0, 0, 0.08));
    color: var(--text-primary, #181c22);
}
.tex-browser-count {
    flex: 0 0 auto;
    font-size: 11px;
    color: var(--text-muted, #687280);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
}
.tex-browser-tabs {
    display: flex;
    flex-wrap: nowrap;
    overflow-x: auto;
    gap: 4px;
    padding-bottom: 2px;
    scrollbar-width: thin;
}
.tex-browser-tab {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.16));
    background: var(--bg-chip, #eef2f6);
    color: var(--text-secondary, #4a525e);
    font: 500 11.5px/1 var(--font-sans, system-ui, sans-serif);
    cursor: pointer;
    white-space: nowrap;
}
.tex-browser-tab:hover {
    border-color: var(--accent, #0969da);
    background: var(--bg-hover, #e2e8f0);
    color: var(--text-primary, #181c22);
}
.tex-browser-tab--active,
.tex-browser-tab--active:hover {
    background: var(--accent, #0969da);
    border-color: var(--accent, #0969da);
    color: var(--text-inverse, #ffffff);
}
.tex-browser-tab--empty {
    opacity: 0.45;
}
.tex-browser-tab__n {
    font-size: 10.5px;
    opacity: 0.78;
    font-variant-numeric: tabular-nums;
}
`;

function _ensureBrowserStyle() {
    if (typeof document === 'undefined' || document.getElementById(BROWSER_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = BROWSER_STYLE_ID;
    style.textContent = BROWSER_CSS;
    document.head.appendChild(style);
}

let sSharedSelector   = null;  // the single createImageSelector instance
let sCurrentOwner     = null;  // TextureFile currently connected to the selector
let sCurrentTexInfo   = null;  // root texInfo of the tree currently shown
let sActiveCategory   = 'All'; // active category pill ('All' or top-level folder name)
let sSearchQuery      = '';    // live search filter string
let sLastMatches      = [];    // latest rendered leaf matches (for Enter quick-pick)
let sSearchInput      = null;
let sClearBtn         = null;
let sCountEl          = null;
let sTabsEl           = null;

function _getOrCreateSharedSelector() {
    if (sSharedSelector) return sSharedSelector;
    _ensureBrowserStyle();
    sSharedSelector = createImageSelector({
        title:       'Select Texture',
        width:       'min(600px, calc(100vw - 24px))',
        height:      'min(500px, calc(100vh - 96px))',
        storageId:   'texFileSelector_v2',
        acceptDrops: false,
        // Delegate to whoever is currently registered as the owner.
        onSelect:    (data) => { if (sCurrentOwner) sCurrentOwner._onSelectorSelect(data); },
    });

    // Pin a theme-aware search + category pill bar above the scrollable thumbnail grid.
    const interior = sSharedSelector.getInterior();
    const scrollDiv = interior.firstElementChild;
    interior.style.display = 'flex';
    interior.style.flexDirection = 'column';
    interior.style.overflow = 'hidden';
    if (scrollDiv) {
        scrollDiv.style.position = 'relative';
        scrollDiv.style.flex = '1 1 auto';
        scrollDiv.style.minHeight = '0';
        scrollDiv.style.height = 'auto';
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'tex-browser-toolbar';

    const searchRow = document.createElement('div');
    searchRow.className = 'tex-browser-search-row';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'tex-browser-search-wrap';

    sSearchInput = document.createElement('input');
    sSearchInput.type = 'search';
    sSearchInput.className = 'tex-browser-search';
    sSearchInput.placeholder = 'Search textures\u2026';
    sSearchInput.setAttribute('aria-label', 'Search textures');
    sSearchInput.addEventListener('input', () => {
        sSearchQuery = sSearchInput.value;
        _updateClearButton();
        _populateSelector({ autoExpandSearch: true });
    });
    sSearchInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
            e.preventDefault();
            if (sSearchQuery) {
                sSearchQuery = '';
                sSearchInput.value = '';
                _updateClearButton();
                _populateSelector();
            } else {
                sSharedSelector.setVisible(false);
            }
        } else if (e.key === 'Enter' && sLastMatches.length === 1 && sCurrentOwner) {
            e.preventDefault();
            sCurrentOwner._onSelectorSelect({ name: sLastMatches[0].name, getName: () => sLastMatches[0].name });
        }
    });

    sClearBtn = document.createElement('button');
    sClearBtn.type = 'button';
    sClearBtn.className = 'tex-browser-clear';
    sClearBtn.textContent = '\u00d7';
    sClearBtn.title = 'Clear search';
    sClearBtn.setAttribute('aria-label', 'Clear search');
    sClearBtn.addEventListener('click', () => {
        sSearchQuery = '';
        sSearchInput.value = '';
        _updateClearButton();
        _populateSelector();
        sSearchInput.focus();
    });

    searchWrap.append(sSearchInput, sClearBtn);

    sCountEl = document.createElement('span');
    sCountEl.className = 'tex-browser-count';

    searchRow.append(searchWrap, sCountEl);

    sTabsEl = document.createElement('div');
    sTabsEl.className = 'tex-browser-tabs';
    sTabsEl.setAttribute('role', 'tablist');

    toolbar.append(searchRow, sTabsEl);
    interior.insertBefore(toolbar, scrollDiv);

    return sSharedSelector;
}

function _updateClearButton() {
    if (sClearBtn) sClearBtn.style.display = sSearchQuery ? 'inline-flex' : 'none';
}

function _renderCategoryTabs(tabs) {
    if (!sTabsEl) return;
    sTabsEl.replaceChildren();
    if (!tabs.length) {
        sTabsEl.style.display = 'none';
        return;
    }
    sTabsEl.style.display = 'flex';
    const hasQuery = !!sSearchQuery.trim();

    for (const tab of tabs) {
        const count = hasQuery
            ? filterTextureEntries(sCurrentTexInfo, { category: tab.name, query: sSearchQuery }).length
            : tab.count;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'tab');
        const active = (tab.name === sActiveCategory);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
        btn.className = 'tex-browser-tab'
            + (active ? ' tex-browser-tab--active' : '')
            + (hasQuery && count === 0 ? ' tex-browser-tab--empty' : '');

        const labelSpan = document.createElement('span');
        labelSpan.textContent = tab.name;
        const nSpan = document.createElement('span');
        nSpan.className = 'tex-browser-tab__n';
        nSpan.textContent = String(count);
        btn.append(labelSpan, nSpan);

        btn.addEventListener('pointerdown', (e) => e.preventDefault());
        btn.addEventListener('click', () => {
            sActiveCategory = tab.name;
            _populateSelector();
        });
        sTabsEl.appendChild(btn);
    }
}

/**
 * Repopulates the shared selector from the active category tab and search query.
 */
function _populateSelector({ autoExpandSearch = false } = {}) {
    if (!sSharedSelector || !sCurrentTexInfo) return;

    const tabs = getTextureCategories(sCurrentTexInfo);
    const validTabNames = new Set(tabs.map(t => t.name));
    if (tabs.length && !validTabNames.has(sActiveCategory)) {
        sActiveCategory = 'All';
    }

    let matches = filterTextureEntries(sCurrentTexInfo, {
        category: tabs.length ? sActiveCategory : 'All',
        query:    sSearchQuery,
    });

    // While typing a search query, if the current category yields 0 matches but
    // other categories match, jump to 'All' so the user sees results immediately.
    if (autoExpandSearch && sSearchQuery.trim() && sActiveCategory !== 'All' && matches.length === 0) {
        const allMatches = filterTextureEntries(sCurrentTexInfo, { category: 'All', query: sSearchQuery });
        if (allMatches.length > 0) {
            sActiveCategory = 'All';
            matches = allMatches;
        }
    }

    sLastMatches = matches;
    _renderCategoryTabs(tabs);

    sSharedSelector.clear();
    if (matches.length === 0) {
        const q = sSearchQuery.trim();
        const message = q
            ? `No textures match "${q}"${sActiveCategory !== 'All' ? ` in ${sActiveCategory}` : ''}.`
            : 'No textures in this category.';
        const btnLabel = q ? 'Clear search' : (sActiveCategory !== 'All' ? 'Show All' : null);
        sSharedSelector.setEmptyState(message, btnLabel, () => {
            if (q) {
                sSearchQuery = '';
                if (sSearchInput) sSearchInput.value = '';
                _updateClearButton();
            } else {
                sActiveCategory = 'All';
            }
            _populateSelector();
        });
    } else {
        sSharedSelector.setEmptyState(null);
        const items = matches.map(entry => ({
            url:  entry.thumb || entry.path,
            data: { name: entry.name, getName: () => entry.name },
        }));
        sSharedSelector.addItems(items, { noSort: true });
    }

    if (sCountEl) {
        sCountEl.textContent = `${matches.length} texture${matches.length === 1 ? '' : 's'}`;
    }

    // Highlight the active leaf if it lives in the visible list.
    if (sCurrentOwner) sCurrentOwner._syncSelectorSelection();

    // Update the dialog title to reflect the active category.
    const titleSuffix = tabs.length && sActiveCategory && sActiveCategory !== 'All'
        ? ` \u2014 ${sActiveCategory}`
        : '';
    sSharedSelector.setTitle(`Select Texture${titleSuffix}`);
}

const MYNAME = 'TextureFile';

const DEBUG = false;

function noop() {}

//
// load image from URL and call callback when loaded
//
function loadImage(url, callback) {
    
    if(DEBUG) console.log('loadImage: ', url);
    callback = callback || noop;
    let img = new Image();

    const clearEventHandlers = function clearEventHandlers() {
        img.removeEventListener('error', onError);
        img.removeEventListener('load', onLoad);
        img = null;
    };

    const onError = function onError() {
        const msg = "couldn't load image: " + url;
        console.error(msg);
        callback(msg, img);
        clearEventHandlers();
    };

    const onLoad = function onLoad() {
        //console.log('image loaded:', url);
        callback(null, img);
        clearEventHandlers();
    };

    img.addEventListener('error', onError);
    img.addEventListener('load', onLoad);
    img.src = url;
    return img;

}

//
//  handles texture generated from image file
//
export class TextureFile {

    constructor(options) {

        let ti = getParam(options.texInfo, DEFAULT_TEX_INFO);

        this.gl = null;  // set later by init(glContext)
        this.onChanged = options.onChanged || noop;
        this.onCustomImagePicked = options.onCustomImagePicked || null;

        this.texInfo = ti;
        this.texNames = this.getTexNames(ti);
        this.texMap   = this._buildTexMap(ti);  // name → path for all leaves
        this.texParams = {
            texName:   getParam(options.texName,   this.texNames[0]),
            showFrame: getParam(options.showFrame, false),
            texSize:   getParam(options.texSize,   512),
            interpolation: getParam(options.interpolation, 'linear'),
        };
        this.mParams = this.makeParams();
        this.needToDraw = false;
        this._textureVersion = 0;
        this._exportScale = 1;
        this._exportTexSize = 0;

        if (DEBUG) console.log('texParams: ', this.texParams);
    }

    // Called by the owner once a WebGL context is available.
    init(glContext) {

        this.gl = glContext.gl ?? glContext;  // accept both {gl} and raw gl
        if (!isDefined(this.gl)) {
            console.error(`${MYNAME}.init(): gl is not defined`);
            return;
        }
        this._initGL();
    }

    _initGL() {

        this.createDefaultTexture();
        this.createTexture();
        this.onTexChanged();

    }

    //
    //  make UI params
    //
    makeParams() {

        let tconf = this.texParams;
        let onTC = this.onTexChanged.bind(this);
        return {
            texName: ParamChoice({
                obj:    tconf,
                key:    'texName',
                choice: this.texNames,
                name:   'name',
                onChange: onTC,
            }),
            selectBtn: ParamFunc({
                name: 'Browse…',
                func: () => this._toggleSelector(),
            }),
            image: ParamImage({
                name:      'image',
                id:        'texImage',
                storageId: 'texImagePicker',
                onChange:  this._onImageParamChanged.bind(this),
            }),
            showFrame: ParamBool({
                obj: tconf,
                key: 'showFrame',
                name: 'frame',
                onChange: onTC,
            }),
            interpolation: ParamChoice({
                obj:    tconf,
                key:    'interpolation',
                choice: InterpolationNames,
                name:   'interpolation',
                onChange: onTC,
            }),
            texSize: ParamInt({
                obj: tconf,
                key: 'texSize',
                name: 'size',
                min: 64,
                max: 4096,
                onChange: onTC,
            }),
        };
    }

    //
    //
    //
    getCopy() {

        return new TextureFile({
            texInfo: this.texInfo,
            showFrame: this.texParams.showFrame,
            texSize: this.texParams.texSize,
            texName: this.texParams.texName,
            interpolation: this.texParams.interpolation
        });
    }



    //
    //  return webgl texture generated by this objects
    //
    getTexture(time) {

        if (this.loadSuccess) {

            if (this.needToDraw)
                this.drawTexture(this.img);
            return this.texture;
        } else {

            return sDefaultTexture;
        }

    }

    informListeners(){
        
        if (isDefined(this.onChanged))
            this.onChanged();        
    }

    //
    //  param changed via UI -> inform listener
    //
    onParamChanged() {

        if (DEBUG)
            console.log(`${MYNAME}.onParamChanged() texName: `, this.texParams.texName);
        this.informListeners();
        
    }

    onTexChanged() {

        const texPath = this.getTexPath();

        if (texPath === null) {
            if (this._asyncToken) {
                asyncTracker.end(this._asyncToken);
                this._asyncToken = null;
            }
            this.texPath = null;
            // 'Custom' selected — delegate to image param
            this._onImageParamChanged();
            return;
        }

        if (texPath != this.texPath) {

            this.texPath = texPath;

            // End any previously pending load for this instance before
            // starting a new one (e.g. user switches texture quickly).
            if (this._asyncToken) {
                asyncTracker.end(this._asyncToken);
                this._asyncToken = null;
            }

            const expectedPath = texPath;
            this._asyncToken = asyncTracker.begin(`TextureFile:${texPath}`);
            this.img = loadImage(texPath, (msg, img) => {
                if (expectedPath !== this.getTexPath()) {
                    return;
                }
                this.onImageLoaded(msg, img);
            });

        } else {

            this.onImageLoaded(null, this.img);
        }
    }

    /**
     * Called when ParamImage reports new image data (user selected a file or
     * document loaded from BinaryLoader), OR when texName is switched to 'Custom'.
     * Sets texName to 'Custom', refreshes the dropdown UI (without re-triggering
     * onChange), then decodes the PNG bytes and uploads to the WebGL texture.
     */
    _onImageParamChanged(source) {
        if (!this.mParams) return;   // not yet fully initialised

        const data = this.mParams.image.getImageData();
        if (!data) {
            this.loadSuccess = false;
            return;
        }

        // Switch dropdown to 'Custom' and refresh the UI without firing onChange
        this.texParams.texName = 'Custom';
        this.mParams.texName.updateDisplay();

        if ((source === 'userPick' || source === 'userThumbDrop') && this.onCustomImagePicked) {
            this.onCustomImagePicked();
        }

        if (!this.gl) {
            this.informListeners();
            return;
        }

        const hash = CustomImageManager.getFastHash(data);
        this.expectedHash = hash;

        CustomImageManager.loadCustomImage(data, {
            onSuccess: (img) => {
                if (this.texParams.texName !== 'Custom' || this.expectedHash !== hash) {
                    return;
                }
                this.img = img;
                this.loadSuccess = true;
                this.drawTexture(img);
                this.informListeners();
            },
            onError: () => {
                if (this.texParams.texName !== 'Custom' || this.expectedHash !== hash) {
                    return;
                }
                this.loadSuccess = false;
            }
        });
    }

    onImageLoaded(msg, img) {

        // Always release the async token so waitForIdle() can resolve.
        if (this._asyncToken) {
            asyncTracker.end(this._asyncToken);
            this._asyncToken = null;
        }

        if (msg != null) {

            console.error('failed to load image');
            this.loadSuccess = false;
            this.informListeners();
            return;

        }

        this.loadSuccess = true;
        this.img = img;
        this.drawTexture(img);

        // Mirror the loaded URL texture in the image param thumbnail (display only —
        // does not change the serialisable custom image data).
        this.mParams?.image?.setDisplayImage(this.texPath, this.texParams.texName);

        // Highlight the matching entry in the thumbnail selector (if open).
        this._syncSelectorSelection();

        this.informListeners();

    }

    // ------------------------------------------------------------------ //
    //  Thumbnail selector (shared singleton)
    // ------------------------------------------------------------------ //

    /**
     * Opens (or closes) the shared texture selector and connects it to this
     * TextureFile instance. If a different instance was previously connected,
     * the selector is repopulated with this instance's texInfo and shown.
     * If this instance is already connected and the selector is visible, it
     * is hidden (toggle behaviour).
     */
    _toggleSelector() {
        const sel = _getOrCreateSharedSelector();

        const wnd = sel.getInterior().parentElement;
        const isVisible = wnd && wnd.style.visibility !== 'hidden';

        // Same owner, already open → toggle off.
        if (sCurrentOwner === this && sCurrentTexInfo === this.texInfo && isVisible) {
            sel.setVisible(false);
            return;
        }

        const treeChanged = (sCurrentTexInfo !== this.texInfo);
        if (treeChanged) {
            sCurrentTexInfo = this.texInfo;
            sSearchQuery = '';
            if (sSearchInput) sSearchInput.value = '';
            _updateClearButton();
        }

        // Default to the active texture's category on first open (or when switching owners),
        // keeping initial thumbnail grid focused and highlighting the current texture.
        if (treeChanged || sCurrentOwner !== this) {
            const activeLeaf = flattenTextureTree(this.texInfo).find(e => e.name === this.texParams.texName);
            const cats = getTextureCategories(this.texInfo);
            if (activeLeaf && activeLeaf.category && cats.some(c => c.name === activeLeaf.category)) {
                sActiveCategory = activeLeaf.category;
            } else if (cats.length) {
                sActiveCategory = cats[1]?.name || 'All';
            } else {
                sActiveCategory = 'All';
            }
        }

        sCurrentOwner = this;
        _populateSelector();
        sel.setVisible(true);
        if (sSearchInput && !sSearchQuery) {
            // Focus search only when convenient on desktop (avoid forcing mobile software keyboard)
            if (typeof window !== 'undefined' && window.innerWidth > 720) {
                sSearchInput.focus();
            }
        }
    }

    /** Called when the user clicks an item in the selector. */
    _onSelectorSelect(data) {
        if (!data || !data.name) return;
        this.texParams.texName = data.name;
        this.mParams?.texName?.updateDisplay();
        this.onTexChanged();
    }

    /**
     * Highlights the active texture in the shared selector, but only when this
     * instance is the current owner (avoids clobbering another instance's state).
     */
    _syncSelectorSelection() {
        if (sCurrentOwner !== this || !sSharedSelector) return;
        const name = this.texParams.texName;
        const item = sSharedSelector.findItem({ name, getName: () => name }, /*silent=*/true);
        if (item) sSharedSelector.selectItem(item);
    }

    getCanvas(){
        if(!this.canvas){
            this.canvas = document.createElement("canvas");
        }
        return this.canvas;
    }

    getEffectiveTexSize() {
        return this._exportTexSize || this.texParams.texSize;
    }

    /**
     * Temporarily scale the uploaded texture resolution during high-resolution
     * image exports (called by PatternImage.setExportScale), restoring on scale <= 1.
     */
    setExportScale(scale, { maxSide } = {}) {
        const s = (Number.isFinite(scale) && scale > 1) ? scale : 1;
        this._exportScale = s;
        const nominal = parseInt(this.texParams.texSize, 10) || 512;
        let nextSize = 0;
        if (s > 1) {
            const glMax = this.gl ? this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) : 4096;
            const limit = Math.min(maxSide || glMax || 4096, 4096);
            let target = Math.min(limit, Math.round(nominal * s));
            if (this.img) {
                const srcMax = Math.max(this.img.naturalWidth || this.img.width || 0,
                                        this.img.naturalHeight || this.img.height || 0);
                if (srcMax > 0) target = Math.min(target, Math.max(nominal, srcMax));
            }
            if (target > nominal) nextSize = target;
        }
        if (nextSize === this._exportTexSize) return false;
        this._exportTexSize = nextSize;
        if (this.gl && this.loadSuccess && this.img) {
            this.drawTexture(this.img);
        }
        return true;
    }

    drawTexture(img) {

        if (!this.gl) {
            this.needToDraw = true;
            return;
        }

        this.needToDraw = false;
        if (DEBUG)
            console.log('drawing texture:', this.texPath);
        let canvas = this.getCanvas();
        const ctx = canvas.getContext("2d");

        const ts = this.getEffectiveTexSize();

        canvas.width = ts;
        canvas.height = ts;
        ctx.clearRect(0, 0, ts, ts);

        const isBox = (this.texParams.interpolation === 'box');
        if (isBox) {
            ctx.imageSmoothingEnabled = false;
            ctx.mozImageSmoothingEnabled = false;
            ctx.webkitImageSmoothingEnabled = false;
            ctx.msImageSmoothingEnabled = false;
        } else {
            ctx.imageSmoothingEnabled = true;
            ctx.mozImageSmoothingEnabled = true;
            ctx.webkitImageSmoothingEnabled = true;
            ctx.msImageSmoothingEnabled = true;
        }

        let lineWidth = 1;
        let tw = ts;
        //console.log('drawing image: ', img.width, img.height);
        if( img.width >= img.height ){
            let dh = Math.round(tw*img.height/img.width);
            ctx.drawImage(img, 0, Math.floor((tw-dh)/2), tw, dh);
        } else {
            let dw = Math.round(tw*img.width/img.height);
            ctx.drawImage(img, Math.floor((tw-dw)/2), 0, dw, tw);            
        }

        ctx.lineWidth = lineWidth;

        if (this.texParams.showFrame) {
            ctx.beginPath();
            const off = lineWidth/2;
            const w = ts - off;
            ctx.moveTo(off, off);
            ctx.lineTo(w, off);
            ctx.lineTo(w, w);
            ctx.lineTo(off, w);
            ctx.lineTo(off, off);
            ctx.moveTo(off, ts/2);
            ctx.lineTo(w, ts/2);
            ctx.moveTo(ts/2, off);
            ctx.lineTo(ts/2, w);
            //ctx.closePath();
            ctx.stroke();
        }

        const gl = this.gl;
        const minFilter = isBox ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR;
        const magFilter = isBox ? gl.NEAREST : gl.LINEAR;

        twgl.setTextureFromElement(gl, this.texture, canvas, {
            min: minFilter,
            mag: magFilter,
        });
        this._textureVersion++;
        this._captureAlphaMask(canvas);

        canvas.width = 0;
        canvas.height = 0;

    }

    createDefaultTexture() {

        if (sDefaultTexture != null)
            return;

        const a = 32,
        b = 255;
        sDefaultTexture = twgl.createTexture(this.gl, {
            min: this.gl.NEAREST,
            mag: this.gl.NEAREST,
            src: [
                0, 0, 0, a,
                0, 0, b, a,
                0, b, 0, a,
                b, 0, 0, a,
            ],
            //width:2,
            //height:2
        });

    }

    createTexture() {

        const gl = this.gl;
        const isBox = (this.texParams.interpolation === 'box');
        this.texture = twgl.createTexture(gl, {
            min: isBox ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR,
            mag: isBox ? gl.NEAREST : gl.LINEAR,
            src: [
                128, 128, 255, 255,
            ],
        });

        let canvas = this.getCanvas();
        const ts = this.texParams.texSize;
        canvas.width = ts;
        canvas.height = ts;
    }

    getTexPath() {

        // 'Custom' means image param data is used — no URL.
        if (this.texParams.texName === 'Custom') return null;
        return this.texMap[this.texParams.texName] || null;
    }

    /**
     * Build a flat name→path lookup map from the (possibly nested) texInfo tree.
     */
    _buildTexMap(info) {
        const map = {};
        const traverse = (items) => {
            for (const entry of items) {
                if (Array.isArray(entry.items)) {
                    traverse(entry.items);
                } else if (entry.name && entry.path) {
                    map[entry.name] = entry.path;
                }
            }
        };
        traverse(info);
        return map;
    }

    /**
     * Extract leaf names from texInfo (recursive) and append 'Custom'.
     */
    getTexNames(info) {

        if (DEBUG)
            console.log('getTextNames()', info);
        const names = [];
        const traverse = (items) => {
            for (const entry of items) {
                if (Array.isArray(entry.items)) {
                    traverse(entry.items);  // recurse into folder
                } else {
                    names.push(entry.name);
                }
            }
        };
        traverse(info);
        names.push('Custom');   // user-selected image via ParamImage
        if (DEBUG)
            console.log('getTextNames() return: ', names);
        return names;
    }

    getCustomImage() {
        const img = this.mParams?.image;
        const bytes = img?.getImageData ? img.getImageData() : null;
        if (!bytes) return null;
        return { bytes, name: img.getImageName ? img.getImageName() : '' };
    }

    setCustomImage(entry) {
        const img = this.mParams?.image;
        if (!img) return;
        if (entry && entry.bytes) {
            if (this.texParams.texName === 'Custom') {
                img.setImageData(entry.bytes, entry.name || '');
            } else {
                img.setImageData(entry.bytes, entry.name || '', { silent: true });
                if (this.texPath) img.setDisplayImage(this.texPath, this.texParams.texName);
            }
        } else {
            img.setValue(null);
            if (this.texParams.texName !== 'Custom' && this.texPath) {
                img.setDisplayImage(this.texPath, this.texParams.texName);
            }
        }
    }

    getTextureVersion() {
        return this._textureVersion;
    }

    getNaturalSize() {
        const img = this.img;
        const w = (img && (img.naturalWidth || img.width)) || 512;
        const h = (img && (img.naturalHeight || img.height)) || 512;
        return { width: w, height: h };
    }

    /**
     * Sample the loaded image's alpha channel into a Float32Array(w * h) in [0, 1]
     * for masked Z-height painting. Returns null when the image is unavailable or tainted.
     */
    getAlphaField(w, h) {
        const img = this.img;
        if (!img || !w || !h) return null;
        try {
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d', { willReadFrequently: true });
            if (!ctx) return null;
            ctx.clearRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            const data = ctx.getImageData(0, 0, w, h).data;
            const mask = new Float32Array(w * h);
            for (let i = 0; i < mask.length; i++) mask[i] = data[i * 4 + 3] / 255;
            c.width = 0;
            c.height = 0;
            return mask;
        } catch (_e) {
            return null;
        }
    }

    _captureAlphaMask(srcCanvas) {
        try {
            const N = 64;
            if (!this._maskCanvas) {
                this._maskCanvas = document.createElement('canvas');
                this._maskCanvas.width = N;
                this._maskCanvas.height = N;
            }
            const mctx = this._maskCanvas.getContext('2d', { willReadFrequently: true });
            if (!mctx) return;
            mctx.clearRect(0, 0, N, N);
            mctx.imageSmoothingEnabled = true;
            mctx.drawImage(srcCanvas, 0, 0, N, N);
            const data = mctx.getImageData(0, 0, N, N).data;
            const alpha = new Uint8Array(N * N);
            let anyOpaque = false;
            for (let i = 0; i < N * N; i++) {
                const a = data[i * 4 + 3];
                alpha[i] = a;
                if (a > 8) anyOpaque = true;
            }
            this._alphaMask = anyOpaque ? { size: N, alpha } : null;
        } catch (_e) {
            this._alphaMask = null;
        }
    }

    /**
     * Test whether image-local coordinate u = [ux, uy] in [-1, 1]^2 lands on a
     * non-transparent pixel (with a small neighborhood tolerance for thin strokes).
     * Returns true when no alpha mask is available yet.
     */
    hitAlpha(u, flipX = false, flipY = false) {
        if (!u || u[0] < -1 || u[0] > 1 || u[1] < -1 || u[1] > 1) return false;
        const mask = this._alphaMask;
        if (!mask) return true;
        const N = mask.size;
        const tx = flipX ? -0.5 * u[0] : 0.5 * u[0];
        const ty = flipY ? -0.5 * u[1] : 0.5 * u[1];
        // WebGL uploads with UNPACK_FLIP_Y_WEBGL = true, so tpnt.y = 1 is canvas row 0 (top)
        const cx = Math.max(0, Math.min(N - 1, Math.floor((tx + 0.5) * N)));
        const cy = Math.max(0, Math.min(N - 1, Math.floor((0.5 - ty) * N)));
        for (let dy = -1; dy <= 1; dy++) {
            const y = cy + dy;
            if (y < 0 || y >= N) continue;
            const row = y * N;
            for (let dx = -1; dx <= 1; dx++) {
                const x = cx + dx;
                if (x < 0 || x >= N) continue;
                if (mask.alpha[row + x] > 8) return true;
            }
        }
        return false;
    }

    /** Returns a loadable URL (built-in path or cached blob URL) for the active image. */
    getSourceUrl() {
        if (this.texParams.texName === 'Custom') {
            const bytes = this.mParams?.image?.getImageData ? this.mParams.image.getImageData() : null;
            if (!bytes) return null;
            const name = this.mParams?.image?.getImageName ? this.mParams.image.getImageName() : '';
            const ext = name.split('.').pop()?.toLowerCase() || '';
            const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
                : ext === 'webp' ? 'image/webp'
                : ext === 'gif'  ? 'image/gif'
                : ext === 'svg'  ? 'image/svg+xml'
                : 'image/png';
            return CustomImageManager.getOrCreateBlobUrl(bytes, mime);
        }
        return this.getTexPath();
    }

    getDisplayName() {
        if (this.texParams.texName === 'Custom') {
            const fname = this.mParams?.image?.getImageName ? this.mParams.image.getImageName() : '';
            return fname || 'Custom';
        }
        return this.texParams.texName || '';
    }

    getPanelParams({ hideBrowse = false } = {}) {
        if (!hideBrowse) return this.mParams;
        const { selectBtn, ...rest } = this.mParams;
        return rest;
    }

    getParams() {
        return this.mParams;
    }
    
    getClassName(){
        return MYNAME;
    }
    

} // class TextureFile
