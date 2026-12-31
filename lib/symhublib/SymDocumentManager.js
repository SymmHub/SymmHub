/**
 * SymDocumentManager.js
 *
 * Manages document loading and saving, and the Files window, which keeps the
 * documents' folders (the write folder, the root of the permitted folders) shown
 * or not. It shows no window by itself: the UI builder shows the Files window
 * (filesWindow, onShowDocuments) and makes the samples window from getSamples()
 * (ui/parts/DocumentWindows.js).
 * Extracted from SymRenderer to keep that module focused on rendering.
 *
 * Usage:
 *   const docManager = createDocumentManager({ appInfo, params, ... });
 *   docManager.init();           // call once after construction
 *   docManager.onHashChange();   // call when window hash changes
 */

import {
    createFileSelectionDialog,
    createSaveAsDialog,
    createExportImageDialog,
    BinaryLoader,
    getHashParams,
    getFileNameFromPath,
    showWarningBanner,
    supportsDirectoryPicker,
    hasOsFiles,
    extractDroppedFiles,
    setParamValues,
    getDocumentHandler,
    SymRendererUpgradeData,
    buildDocumentPropertiesSections,
} from './modules.js';

const DEBUG = true;
const MYNAME = 'DocManager';

const EXT_JSON     = '.json';
const EXT_JSON_PNG = '.png';
const EXT_JSON_BIN = '.json.bin';

/**
 * @param {object} options
 * @param {object}   options.appInfo            - app metadata object
 * @param {object}   options.params             - root param tree (never replaced)
 * @param {object}   [options.rendererConfig]   - SymRendererConfig instance
 * @param {object}   [options.groupMakerFactory]
 * @param {string}   [options.docFolderId]      - the app's id: the documents' windows keep their
 *                                               folders and places under ids that start with it
 * @param {Array}    [options.samples]          - the page's samples (imageItems), for the UI's samples window
 *
 * Callbacks injected from SymRenderer:
 * @param {function} options.getThumbMaker      - () => thumbMaker object
 * @param {function} options.setTool            - (toolName: string) => void
 * @param {function} options.getToolName        - () => string
 * @param {function} options.setTitle           - (title: string) => void
 * @param {function} options.getNewDocName      - () => string
 * @param {function} options.onLoadDocumentText - (text, name) => void
 */
export function createDocumentManager(options) {

    const mAppInfo           = options.appInfo;
    const mParams            = options.params;
    const mRendererConfig    = options.rendererConfig;
    const mGroupMakerFactory = options.groupMakerFactory;
    const mSamplesData       = options.samples;
    const mDataUpgrader      = options.dataUpgrader || null;

    // Callbacks
    const getThumbMaker        = options.getThumbMaker;
    const cbSetTool            = options.setTool;
    const cbGetToolName        = options.getToolName;
    const cbSetTitle           = options.setTitle;
    const cbGetNewDocName      = options.getNewDocName;
    const cbOnLoadDocumentText = options.onLoadDocumentText;
    // the document's view and the working view kept in the browser (docs/document_view_plan.md):
    //  onDocumentLeaving(key)        before another document's values are set
    //  onDocumentLoaded({key, script}) after a document's values are set
    //  onDocumentSaved(key)          after the document was saved (Save, Save As)
    // key: the document's id (its URL, its folder path and name), null for a document
    // without one (inline params, a dropped file) and for those a script loads
    const cbOnDocumentLeaving  = options.onDocumentLeaving;
    const cbOnDocumentLoaded   = options.onDocumentLoaded;
    const cbOnDocumentSaved    = options.onDocumentSaved;
    const cbBeginLoadTask      = options.beginLoadTask || null;
    const cbBeforeApplyParams  = options.beforeApplyParams || null;
    const cbOnImportFromHandles = options.onImportFromHandles || null;

    // the documents' windows keep their folders, places and sizes under ids of this app
    // (its docFolderId, the start of each id): two apps open side by side each open their
    // own folders (2026-11-22); the OS folder picker remembers its folder under the app's id
    const mAppId      = options.docFolderId || null;
    const appStorageId = (name) => mAppId ? mAppId + '_' + name : name;
    const FILES_ID    = appStorageId('docFileDialog');
    const SAVE_AS_ID  = appStorageId('saveAsDialog');
    const EXPORT_ID   = appStorageId('exportImageDialog');

    // Private state
    let mDocHandler      = getDocumentHandler({ docFolderId: options.docFolderId });
    let mCurrentDocument = null;
    let mFileDialog      = null;   // FileSelectionDialog for local files
    let mSaveAsDialog    = null;   // SaveAsDialog for Save As / Save New
    let mExportImageDialog = null; // ExportImageDialog for exporting images
    let mDocKey          = null;   // the current document's id (documentKey), null without one
    let mLoadedPresetUrlKey = null; // urlKey of the currently loaded preset (for in-place layer patches)
    let mGlobalDropInstalled = false;
    let mDropOverlay     = null;

    // ── Public API ────────────────────────────────────────────────────────────

    const myself = {
        init,
        onHashChange,
        onSaveDocument,
        onSaveDocumentAs,
        onSaveNewDocument,
        onNewEmptyDocument,
        onShowDocuments,
        onSelectFolder,
        onDocumentSelected,
        onFilesDropped,
        openSaveDialog,
        openExportImageDialog,
        loadPresetUrl: readParamsUrl,
        loadInlineParams,
        setDocumentData,
        createInitialDocument,
        getCurrentDocument: () => mCurrentDocument,
        getAppInfo: () => mAppInfo,
        // the current document's id: 'url:' + its URL or 'file:' + its folder path and name; null without one
        getDocumentKey: () => mDocKey,
        // the page's samples (imageItems), [] without
        getSamples: () => mSamplesData || [],
        // the Files window as the windows menu shows and hides it, made when first shown;
        // wasLeftOpen: it was open when the page was left
        filesWindow: {
            get wnd() { return mFileDialog ? mFileDialog.getWindow().wnd : null; },
            isVisible:  () => !!mFileDialog && mFileDialog.isVisible(),
            setVisible: (v) => { if (v) onShowDocuments(); else if (mFileDialog) mFileDialog.setVisible(false); },
            wasLeftOpen,
        },
        // ── Batch test helpers ───────────────────────────────────────────────
        readParamsFromFolder,
        writeDocumentToFolder,
    };

    return myself;

    // ── Initialisation ────────────────────────────────────────────────────────

    function setGlobalDropOverlay(active) {
        if (active) {
            if (!mDropOverlay && typeof document !== 'undefined' && document.body) {
                mDropOverlay = document.createElement('div');
                mDropOverlay.className = 'file-drop-overlay';
                mDropOverlay.textContent = 'Drop files to add to Files';
                document.body.appendChild(mDropOverlay);
            }
            mDropOverlay?.classList.add('file-drop-overlay--active');
        } else {
            mDropOverlay?.classList.remove('file-drop-overlay--active');
        }
    }

    /**
     * Route OS files dropped on the page (or forwarded from child panels like Samples)
     * into the 'Files' panel's 'uploaded' group. Captures DataTransfer entries
     * synchronously before any await.
     */
    function onFilesDropped(dt) {
        if (!hasOsFiles(dt)) return;
        const filesPromise = extractDroppedFiles(dt);
        filesPromise.then((files) => {
            if (!files.length) return;
            const fd = ensureFileDialog();
            fd.addUploadedFiles(files, { show: true });
        });
    }

    function installGlobalDropHandlers() {
        if (mGlobalDropInstalled || typeof window === 'undefined') return;
        mGlobalDropInstalled = true;

        let reachedBubble = false;

        // Capture phase: detect when a child drop zone (e.g. open FileSelectionDialog
        // or SymPix canvas image drop) stops propagation so the global overlay hides.
        window.addEventListener('dragover', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            reachedBubble = false;
            queueMicrotask(() => {
                if (!reachedBubble) setGlobalDropOverlay(false);
            });
        }, true);

        // Bubble phase: only runs when no specialized child target claimed the drag.
        window.addEventListener('dragover', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            reachedBubble = true;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setGlobalDropOverlay(true);
        }, false);

        window.addEventListener('dragenter', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            e.preventDefault();
        }, false);

        window.addEventListener('dragleave', (e) => {
            if (e.relatedTarget === null
                || e.clientX <= 0 || e.clientY <= 0
                || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
                setGlobalDropOverlay(false);
            }
        }, false);

        // Capture drop clears the global overlay regardless of which target handled it.
        window.addEventListener('drop', () => {
            setGlobalDropOverlay(false);
        }, true);

        // Bubble drop handles any OS file drop not already handled by a child target.
        window.addEventListener('drop', (e) => {
            setGlobalDropOverlay(false);
            if (!hasOsFiles(e.dataTransfer)) return;
            e.preventDefault();
            onFilesDropped(e.dataTransfer);
        }, false);

        window.addEventListener('blur', () => setGlobalDropOverlay(false));
    }

    function init() {
        window.addEventListener('hashchange', onHashChange);
        window.addEventListener('message', onWindowMessage);
        installGlobalDropHandlers();
    }

    // the Files window was open when the page was left (its window keeps that).
    // Without directory picker support (e.g. Firefox), uploaded files are session-only
    // and native file pickers cannot open without a user gesture, so don't auto-restore.
    function wasLeftOpen() {
        if (!supportsDirectoryPicker()) return false;
        try {
            return window.localStorage.getItem(FILES_ID + '_visible') === 'true';
        } catch (e) {
            console.warn('localStorage error in SymDocumentManager:', e);
            return false;
        }
    }

    function createInitialDocument() {
        mCurrentDocument = mDocHandler.createDocument({
            appInfo:        mAppInfo,
            params:         mParams,
            thumbMaker:     getThumbMaker(),
            rendererConfig: mRendererConfig,
        });
        return mCurrentDocument;
    }

    // ── Hash navigation & embedded live layer patching ────────────────────────

    // Patch only specified visualization layers in place (e.g. color symmetry or
    // overlays from an embedded catalog preview), keeping the current navigation
    // view (pan, zoom, rotation, Moebius transform, sphere view, mode) intact.
    function applyLiveLayerPatch(layerOverrides, title) {
        if (!isPlainObject(layerOverrides)) return false;
        const vizParam = mParams?.visualization;
        if (!vizParam?.setValue) return false;
        vizParam.setValue({ layers: layerOverrides }, false);
        if (title) {
            if (mCurrentDocument && typeof mCurrentDocument.setName === 'function') {
                mCurrentDocument.setName(title);
            }
            cbSetTitle(title);
        }
        return true;
    }

    function onWindowMessage(e) {
        if (window.parent === window || e.source !== window.parent) return;
        const msg = e.data;
        if (!msg || typeof msg !== 'object' || msg.type !== 'symmhub:patchLayers') return;
        if (!msg.preset || !isPlainObject(msg.layers)) return;
        if (!mLoadedPresetUrlKey || urlKey(msg.preset) !== mLoadedPresetUrlKey) return;
        applyLiveLayerPatch(msg.layers, msg.title);
    }

    function onHashChange() {
        let opt = getHashParams();
        if(DEBUG)console.log(`${MYNAME}.onHashChange()`, opt);
        // #{"preset":url,"layers":{...},"keepView":true} — same preset already loaded:
        // patch layers in place so pan, zoom, rotation, and sphere view stay intact
        if (opt.preset && opt.keepView && opt.layers && mLoadedPresetUrlKey
            && urlKey(opt.preset) === mLoadedPresetUrlKey) {
            applyLiveLayerPatch(opt.layers, opt.title);
            return;
        }
        // #{"preset":url}                                — load a preset
        // #{"params":{...}}                              — load params given inline
        // #{"preset":url,"params":{...},"layers":{...}}  — load the preset, then override
        if(opt.preset) readParamsUrl(opt.preset, opt.params, { layers: opt.layers, title: opt.title });
        else if(opt.params) loadInlineParams(opt.params, opt.title || 'from URL');
    }

    //
    //  merge override params into a document's params.
    //  An object carrying a 'className' is a typed object (a group maker, a
    //  pattern, a texture...): overriding it replaces it whole, so no stale
    //  sibling values survive from the base document. Plain containers merge.
    //
    function mergeParams(target, src) {
        if (!isPlainObject(target) || !isPlainObject(src)) return src;
        for (const key of Object.keys(src)) {
            const s = src[key];
            const t = target[key];
            target[key] = (isPlainObject(s) && isPlainObject(t) && !('className' in s))
                ? mergeParams(t, s)
                : s;
        }
        return target;
    }

    //
    //  patch a layer's saved params in place, unwrapping typed sub-objects
    //  (e.g. colorTiles: {count: 3} merges into colorTiles.params without losing
    //  className or the preset's palette, and ObjArray overlays merge by child id).
    //
    function mergeTyped(target, src) {
        if (!isPlainObject(target) || !isPlainObject(src)) return src;
        for (const key of Object.keys(src)) {
            const s = src[key];
            const t = target[key];
            if (isPlainObject(s) && isPlainObject(t) && !('className' in s)) {
                if ('className' in t && isPlainObject(t.params) && !('params' in s)) {
                    if (t.className === 'ObjArray' && Array.isArray(t.params.children)) {
                        for (const [cid, cpatch] of Object.entries(s)) {
                            const child = t.params.children.find(c => c?.params?.id === cid);
                            if (child && isPlainObject(cpatch)) mergeTyped(child.params, cpatch);
                        }
                    } else {
                        mergeTyped(t.params, s);
                    }
                } else {
                    mergeTyped(t, s);
                }
            } else {
                target[key] = s;
            }
        }
        return target;
    }

    function applyLayerOverrides(params, layerOverrides) {
        if (!isPlainObject(layerOverrides)) return;
        const children = params?.visualization?.params?.layers?.params?.children;
        if (!Array.isArray(children)) return;
        for (const [id, patch] of Object.entries(layerOverrides)) {
            const child = children.find(c => c?.params?.id === id);
            if (child && isPlainObject(patch)) {
                // Keep legacy `permutations` and canonical `cosets` overrides mutually exclusive
                // so a patch in one format never loses to a stale sibling key in the base preset.
                if ('permutations' in patch && !('cosets' in patch)) delete child.params.cosets;
                if ('cosets' in patch && !('permutations' in patch)) delete child.params.permutations;
                mergeTyped(child.params, patch);
            }
        }
    }

    function isPlainObject(v) {
        return v !== null && typeof v === 'object' && !Array.isArray(v);
    }

    // ── Loading ───────────────────────────────────────────────────────────────

    //
    //  load = {key, script, layers}: the document's id (documentKey), whether a script
    //  loads it (ScriptAPI, the test writer), and optional per-layer overrides by id.
    //
    async function setDocumentData(jsonObj, binBuffer = null, baseUrl = null, load = {}) {

        if(false)console.log(`${MYNAME}.setDocumentData()`, JSON.stringify(jsonObj, null, 2));
        SymRendererUpgradeData(jsonObj, { groupMakerFactory: mGroupMakerFactory });
        // App-specific upgrader (e.g. GL format migration) runs after the general upgrade.
        mDataUpgrader?.upgrade(jsonObj);
        if (load.layers) applyLayerOverrides(jsonObj.params, load.layers);

        if (jsonObj.binary_data) {
            let buf = binBuffer;
            if (!buf) {
                try {
                    const absBase = baseUrl
                        ? new URL(baseUrl, window.location.href).href
                        : window.location.href;
                    const binUrl = new URL(jsonObj.binary_data.file, absBase).href;
                    if(DEBUG) console.log(`${MYNAME}: fetching bin sidecar: ${binUrl}`);
                    load.task?.setProgress?.(0.55, 'Loading binary data\u2026');
                    const resp = await fetch(binUrl);
                    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
                    buf = await resp.arrayBuffer();
                } catch(e) {
                    console.warn(`${MYNAME}: could not load binary sidecar`, e);
                }
            }
            if (buf) {
                const { manifest, binData } = BinaryLoader.parseFileBuffer(buf);
                mCurrentDocument.beginLoad(new BinaryLoader(manifest, binData));
            }
        }

        // the document left: its working view is kept (the renderer)
        if (cbOnDocumentLeaving) cbOnDocumentLeaving(mDocKey);
        mDocKey = load.key || null;
        mLoadedPresetUrlKey = null;
        if (cbBeforeApplyParams) {
            load.task?.setProgress?.(0.7, 'Loading pattern producers\u2026');
            await cbBeforeApplyParams(jsonObj, load);
        }
        load.task?.setProgress?.(0.85, 'Applying parameters\u2026');
        setParamValues(mParams, jsonObj.params, true);
        mCurrentDocument.endLoad();
        mLoadedPresetUrlKey = load.presetUrlKey || null;
        if (cbOnDocumentLoaded) cbOnDocumentLoaded({ key: mDocKey, script: !!load.script });

        cbSetTitle(mCurrentDocument.getName());
        cbSetTool(cbGetToolName());
    }

    //
    // load a document given directly as a params object (e.g. from the URL
    // hash: #{"params":{"symmetry":{...}}}). Unspecified params keep their
    // defaults, like a preset with only a few keys.
    //
    async function loadInlineParams(paramsObj, docName = 'from URL') {
        if(DEBUG)console.log(`${MYNAME}.loadInlineParams()`, paramsObj);
        let name = paramsObj?.symmetry?.group?.params?.name || docName;
        mCurrentDocument = mDocHandler.createDocument({
            appInfo:        mAppInfo,
            params:         mParams,
            thumbMaker:     getThumbMaker(),
            name:           name,
            rendererConfig: mRendererConfig,
            // No origin — inline docs are "samples", Save will open SaveAs
        });
        // fileFormatRelease marks the data as current format: the legacy
        // upgrader must not run over a partial params object
        await setDocumentData({ appInfo: { fileFormatRelease: 1 }, params: paramsObj });
    }

    //
    //  load a preset by URL. overrideParams (optional) is a partial params
    //  object merged over the preset's params — this is how a deep link can
    //  say "this preset, but with a different symmetry group".
    //
    //  opts.script: a script loads it (no id: its working view is neither kept nor restored)
    async function readParamsUrl(jsonUrl, overrideParams = null, opts = {}) {
        if(DEBUG)console.log(`${MYNAME}.readParamsUrl()`, jsonUrl, overrideParams, opts);
        // With overrides the document is no longer the preset: name it after
        // what it actually shows, so the title cannot contradict the canvas.
        let docName = opts.title
                   || overrideParams?.symmetry?.group?.params?.name
                   || getFileNameFromPath(jsonUrl);
        mCurrentDocument = mDocHandler.createDocument({
            appInfo:        mAppInfo,
            params:         mParams,
            thumbMaker:     getThumbMaker(),
            name:           docName,
            rendererConfig: mRendererConfig,
            // No origin — URL-based docs are "samples", Save will open SaveAs
        });
        const loadTask = (!opts.script && cbBeginLoadTask)
            ? cbBeginLoadTask({ title: 'Loading pattern\u2026', status: `Fetching ${docName}\u2026`, fraction: 0.12 })
            : null;
        try {
            const response = await fetch(jsonUrl);
            const json = await response.json();
            loadTask?.setProgress(0.35, 'Preparing pattern\u2026');
            if (overrideParams) {
                json.params = mergeParams(json.params || {}, overrideParams);
            }
            // a preset with overrides is no longer the preset: no id
            const hasOverride = !!(overrideParams || opts.layers);
            const key = (opts.script || hasOverride) ? null : urlKey(jsonUrl);
            await setDocumentData(json, null, jsonUrl, {
                key,
                presetUrlKey: urlKey(jsonUrl),
                script: !!opts.script,
                layers: opts.layers,
                task: loadTask,
            });
            if (window.parent && window.parent !== window) {
                try {
                    window.parent.postMessage({ type: 'symmhub:presetLoaded', preset: jsonUrl }, '*');
                } catch (e) { /* ignore cross-origin restrictions */ }
            }
        } finally {
            loadTask?.end();
        }
    }

    // ── Document ids ──────────────────────────────────────────────────────────

    // the id of a document loaded from a URL: the absolute URL
    function urlKey(url) {
        try { return 'url:' + new URL(url, window.location.href).href; } catch (e) { return null; }
    }

    // the id of a local file: its folder's path from the Files window's root and its name
    async function fileKey(folderHandle, baseName) {
        if (!folderHandle || !baseName) return null;
        let path = folderHandle.name;
        const root = mFileDialog?.getRootHandle() ?? null;
        if (root) {
            try {
                const parts = await root.resolve(folderHandle);
                if (parts) path = [root.name, ...parts].join('/');
            } catch (e) { /* not under the root: the folder's name */ }
        }
        return 'file:' + path + '/' + baseName;
    }

    async function readParamsFile(jsonFile, binFile = null, load = {}) {
        if(DEBUG)console.log(`${MYNAME}.readParamsFile():`, jsonFile, 'bin:', binFile);
        const jsonText = await jsonFile.text();
        let jsonObj;
        try {
            jsonObj = JSON.parse(jsonText);
        } catch(e) {
            console.error(`${MYNAME}.readParamsFile(): JSON parse error`, e);
            return;
        }

        let binBuffer = null;
        if (jsonObj.binary_data) {
            if (binFile) {
                binBuffer = await binFile.arrayBuffer();
                if (binBuffer.byteLength === 0) {
                    console.warn(`${MYNAME}.readParamsFile(): binary sidecar is empty`);
                    binBuffer = null;
                }
            } else {
                try {
                    const resp = await fetch(jsonObj.binary_data.file);
                    if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
                    binBuffer = await resp.arrayBuffer();
                } catch(e) {
                    console.warn(`${MYNAME}.readParamsFile(): could not load binary sidecar`, e);
                }
            }

            if (!binBuffer) {
                const binName = jsonObj.binary_data.file ?? '<unknown>.bin';
                const msg = `Cannot load "${jsonObj.name ?? jsonFile.name}":\n`
                          + `Binary data file "${binName}" is missing or could not be loaded.\n`
                          + `Select both the .json and the matching .bin file together.`;
                console.error(`${MYNAME}:`, msg);
                showWarningBanner(msg, 20000);
                return;
            }
        }

        if(jsonObj.name && mCurrentDocument.setName) mCurrentDocument.setName(jsonObj.name);
        cbSetTitle(jsonObj.name || jsonFile.name);

        await setDocumentData(jsonObj, binBuffer, null, load);
    }

    /**
     * Load a document from a pair of FileSystemFileHandles.
     * Called when the user double-clicks a JSON file in the FileSelectionDialog.
     */
    //  opts.script: a script loads it (readParamsFromFolder): no id
    async function readParamsHandle(jsonHandle, binHandle, opts = {}) {
        if(DEBUG)console.log(`${MYNAME}.readParamsHandle()`, jsonHandle.name);
        const jsonFile = await jsonHandle.getFile();
        const binFile  = binHandle ? await binHandle.getFile() : null;
        const baseName = jsonHandle.name.replace(/\.json$/i, '');
        const isVirtual = !!jsonHandle.isVirtual;
        const originFolder = isVirtual ? null : (mFileDialog?.getWriteHandle() ?? null);

        mCurrentDocument = mDocHandler.createDocument({
            appInfo:              mAppInfo,
            params:               mParams,
            thumbMaker:           getThumbMaker(),
            name:                 baseName,
            rendererConfig:       mRendererConfig,
            originFolderHandle:   originFolder,
            originFileName:       isVirtual ? null : baseName,
        });
        const key = (opts.script || isVirtual) ? null : await fileKey(originFolder, baseName);
        await readParamsFile(jsonFile, binFile, { key, script: !!opts.script });
    }

    /**
     * Binary-aware load from a folder for the batch test runner.
     * Reads the .json and (if present) the matching .json.bin sidecar,
     * then loads the document exactly like the normal FileSelectionDialog flow.
     *
     * @param {FileSystemDirectoryHandle} srcFolder
     * @param {string}                   fileName   e.g. "foo.json"
     */
    async function readParamsFromFolder(srcFolder, fileName) {
        if(DEBUG) console.log(`${MYNAME}.readParamsFromFolder()`, fileName);
        const jsonHandle = await srcFolder.getFileHandle(fileName);
        let binHandle = null;
        try { binHandle = await srcFolder.getFileHandle(fileName + '.bin'); } catch (_) {}
        await readParamsHandle(jsonHandle, binHandle, { script: true });
    }

    /**
     * Binary-aware params-only write for the batch test runner.
     * Writes JSON (and, if needed, the .json.bin sidecar) to outFolder.
     * Does NOT write a thumbnail — the caller (TestWriter) handles that.
     *
     * @param {FileSystemDirectoryHandle} outFolder
     * @param {string}                   baseName  filename without .json
     */
    async function writeDocumentToFolder(outFolder, baseName) {
        return mCurrentDocument.writeParamsTo(outFolder, baseName);
    }

    // ── Document selection ────────────────────────────────────────────────────

    function onDocumentSelected(itemData) {
        if(DEBUG)console.log(`${MYNAME}.onDocumentSelected():`, itemData);

        if (itemData.isSample) {
            // URL-based sample — update hash so URL reflects active preset
            const currentPreset = getHashParams().preset;
            if (currentPreset === itemData.jsonUrl) {
                onHashChange();
            } else {
                window.location.hash = JSON.stringify({ preset: itemData.jsonUrl });
            }
        } else if (itemData.jsonFile) {
            // Fallback: drag-and-drop (kept for backward compatibility)
            mCurrentDocument = mDocHandler.createDocument({
                appInfo:        mAppInfo,
                jsonFile:       itemData.jsonFile,
                params:         mParams,
                thumbMaker:     getThumbMaker(),
                rendererConfig: mRendererConfig,
            });
            const jsonFile = mCurrentDocument.getJsonFile();
            if (jsonFile) readParamsFile(jsonFile, itemData.binFile);
        }
    }

    // ── Saving ────────────────────────────────────────────────────────────────

    /**
     * Save the current document.
     * - If it was loaded from a local file (has origin), overwrite in-place.
     * - If it came from a URL/sample, open the Save As dialog.
     */
    function onSaveDocument() {
        const doc          = mCurrentDocument;
        const originFolder = doc.getOriginFolderHandle?.();
        const originName   = doc.getOriginFileName?.();

        if (originFolder && originName) {
            // Local file — overwrite directly
            if(DEBUG)console.log(`${MYNAME}.onSaveDocument(): overwriting`, originName);
            mDocHandler.setWriteFolder(originFolder);
            doc.save().then(() => {
                mFileDialog?.reload(originName, originFolder);
                if (cbOnDocumentSaved) cbOnDocumentSaved(mDocKey);
            });
        } else {
            // Sample or unsaved — redirect to Save As
            if(DEBUG)console.log(`${MYNAME}.onSaveDocument(): no origin, opening Save As`);
            onSaveDocumentAs();
        }
    }

    /** Open Save As dialog with the current document name pre-filled. */
    function onSaveDocumentAs() {
        openSaveAsDialog(mCurrentDocument.getName());
    }

    /** Reset to a clean empty Composer document (keeping current symmetry group). */
    async function onNewEmptyDocument() {
        const docName = cbGetNewDocName();
        mCurrentDocument = mDocHandler.createDocument({
            appInfo:        mAppInfo,
            params:         mParams,
            thumbMaker:     getThumbMaker(),
            name:           docName,
            rendererConfig: mRendererConfig,
        });
        const emptyDoc = {
            name: docName,
            appInfo: { ...mAppInfo, fileFormatRelease: 1 },
            params: {
                pattern: {
                    activeProducerId: null,
                    patternTransform: {
                        centerX: 0, centerY: 0, scale: 0.5, angle: 0,
                        pivotX: 0, pivotY: 0, bendX: 0, bendY: 0, geometric: true,
                    },
                    producers: {
                        className: 'ObjArray',
                        params: { id: 'producers', children: [] },
                    },
                },
                visualization: {
                    className: 'VisualizationManager',
                    params: {
                        layers: {
                            className: 'ObjArray',
                            params: { id: 'layers', children: [] },
                        },
                    },
                },
            },
        };
        await setDocumentData(emptyDoc, null, null, { key: null });
    }

    /** Open Save As dialog with an auto-generated name pre-filled. */
    function onSaveNewDocument() {
        openSaveAsDialog(cbGetNewDocName());
    }

    function openSaveAsDialog(suggestedName) {
        if (!mSaveAsDialog) {
            mSaveAsDialog = createSaveAsDialog({ storageId: SAVE_AS_ID, pickerId: mAppId });
        }
        mSaveAsDialog.show({
            suggestedName,
            suggestedHandle: mFileDialog?.getWriteHandle()     ?? null,
            suggestedPath:   mFileDialog?.getWriteHandlePath() ?? null,
            rootHandle:      mFileDialog?.getRootHandle()      ?? null,
            extension:       EXT_JSON,    // an existing document asks before it is overwritten
            onSave: (name, folderHandle) => {
                mDocHandler.setWriteFolder(folderHandle);
                saveDocAs(name, folderHandle);
            },
            onRootChange: adoptRootFromPicker,
        });
    }

    function saveDocAs(newName, folderHandle) {
        if(DEBUG)console.log(`${MYNAME}.saveDocAs()`, newName);
        let newDoc = mCurrentDocument.clone();
        newDoc.setName(newName);
        // Update origin so subsequent Save overwrites directly
        newDoc.setOrigin(folderHandle, newName);

        newDoc.save().then(async () => {
            mCurrentDocument = newDoc;
            // the image window is titled after the document: it follows the new name
            cbSetTitle(newName);
            mFileDialog?.reload(newName, folderHandle);
            // the document is now the new file: its working view goes with it
            mDocKey = await fileKey(folderHandle, newName);
            if (cbOnDocumentSaved) cbOnDocumentSaved(mDocKey);
        }).catch((e) => {
            console.error(`${MYNAME}.saveDocAs(): save failed`, e);
            showWarningBanner(`Could not save "${newName}": ${e?.message ?? e}`);
        });
    }

    // ── Panel management ──────────────────────────────────────────────────────

    /**
     * Create mFileDialog if it doesn't exist yet (shared by onShowDocuments and openSaveDialog).
     */
    function ensureFileDialog() {
        if (!mFileDialog) {
            mFileDialog = createFileSelectionDialog({
                title:          'Files',
                filter:         'json',
                storageId:      FILES_ID,
                pickerId:       mAppId,
                width:          '520px',
                height:         '460px',
                left:           '60px',
                top:            '60px',
                onSelect:       (item) => readParamsHandle(item.jsonHandle, item.binHandle),
                onFolderChange: (handle) => mDocHandler.setWriteFolder(handle),
                onFileRenamed:  onDocumentFileRenamed,
                onFileMoved:    onDocumentFileMoved,
                extraMenuItems: cbOnImportFromHandles
                    ? (item) => (item && item.jsonHandle
                        ? [{ label: 'Import Into Current Document\u2026', action: () => cbOnImportFromHandles(item.jsonHandle, item.binHandle) }]
                        : [])
                    : null,
                getFileProperties: (_item, ctx) => buildDocumentPropertiesSections(ctx.jsonObj, {
                    baseName:          ctx.baseName,
                    fileName:          ctx.fileName,
                    parseError:        ctx.parseError,
                    groupMakerFactory: mGroupMakerFactory,
                }),
            });
        }
        return mFileDialog;
    }

    // ── Renames and moves made in the Files window ────────────────────────────
    //
    //  The current document remembers the folder and the file name it was
    //  loaded from, and Save writes there under the document's name. When
    //  that file is renamed or moved in the Files window the document
    //  follows it; otherwise the next Save would bring the old file back.
    //

    async function onDocumentFileRenamed(oldName, newName, dirHandle) {
        const doc = mCurrentDocument;
        if (!doc || !(await isDocumentOrigin(doc, dirHandle, oldName))) return;
        if(DEBUG)console.log(MYNAME + '.onDocumentFileRenamed():', oldName, '->', newName);
        doc.setOrigin(dirHandle, newName);
        if (doc.setName) doc.setName(newName);
        cbSetTitle(newName);
    }

    async function onDocumentFileMoved(name, fromDirHandle, toDirHandle) {
        const doc = mCurrentDocument;
        if (!doc || !(await isDocumentOrigin(doc, fromDirHandle, name))) return;
        if(DEBUG)console.log(MYNAME + '.onDocumentFileMoved():', name);
        doc.setOrigin(toDirHandle, name);
    }

    /** true when doc was loaded from the file called name in dirHandle */
    async function isDocumentOrigin(doc, dirHandle, name) {
        const originFolder = doc.getOriginFolderHandle?.();
        const originName   = doc.getOriginFileName?.();
        if (!originFolder || originName !== name) return false;
        try {
            return await originFolder.isSameEntry(dirHandle);
        } catch (e) {
            return false;
        }
    }

    /**
     * A root change made inside FolderPickerDialog — opened from Save As or
     * Export Image — propagates here, so the Documents dialog and every
     * dialog it feeds share one root of permitted folders.
     */
    function adoptRootFromPicker(rootHandle, folderHandle) {
        const existed = !!mFileDialog;
        const fd = ensureFileDialog();
        if (!existed) fd.setVisible(false);
        fd.adoptRoot(rootHandle, folderHandle);
    }

    /**
     * Show the file browser dialog.
     * On first call: creates the dialog (lazily). Subsequent calls just show it.
     */
    function onShowDocuments() {
        if(DEBUG)console.log(`${MYNAME}.onShowDocuments()`);
        ensureFileDialog().show();
    }

    /** Re-select the root folder for the file browser. */
    function onSelectFolder() {
        if(DEBUG)console.log(`${MYNAME}.onSelectFolder()`);
        if (!mFileDialog) {
            // Lazily create and let show() handle folder selection
            onShowDocuments();
        } else {
            mFileDialog.selectFolder();
        }
    }

    /**
     * Open SaveAsDialog for an arbitrary save operation (e.g. saving an image).
     * Pre-fills folder/path from FileSelectionDialog's current context, loading
     * from IDB if the dialog has not been opened yet this session.
     * @param {object}   opts
     * @param {string}   [opts.suggestedName]  pre-filled filename (no extension)
     * @param {string}   [opts.extension]      what the save appends to the name; an existing
     *                                         file of that name asks before it is overwritten
     * @param {function} [opts.onSave]         (name: string, folderHandle: FileSystemDirectoryHandle) => void
     * @param {function} [opts.onCancel]       () => void
     */
    async function openSaveDialog({ suggestedName = '', extension = '', onSave, onCancel } = {}) {
        if(DEBUG)console.log(`${MYNAME}.openSaveDialog()`, suggestedName);
        if (!mSaveAsDialog) {
            mSaveAsDialog = createSaveAsDialog({ storageId: SAVE_AS_ID, pickerId: mAppId });
        }
        // Ensure mFileDialog exists and its root is loaded from IDB.
        // This guarantees rootHandle is always set correctly even when Files…
        // has never been opened in this session.
        const existed = !!mFileDialog;
        const fd = ensureFileDialog();
        if (!existed) {
            // createFileSelectionDialog → createInternalWindow may auto-restore the
            // dialog as visible (from IDB) if it was left open last session.
            // Hide it immediately so it doesn't appear as an empty popup here.
            fd.setVisible(false);
        }
        await fd.loadRootHandle();

        mSaveAsDialog.show({
            suggestedName,
            suggestedHandle: fd.getWriteHandle()     ?? null,
            suggestedPath:   fd.getWriteHandlePath() ?? null,
            rootHandle:      fd.getRootHandle()      ?? null,
            extension,
            onSave,
            onCancel,
            onRootChange: adoptRootFromPicker,
        });
    }

    /**
     * Open ExportImageDialog for exporting a canvas image.
     * Pre-fills folder/path from FileSelectionDialog's current context, loading
     * from IDB if the dialog has not been opened yet this session.
     * @param {object}   opts
     * @param {string}   [opts.suggestedName]    pre-filled filename (no extension)
     * @param {number}   [opts.suggestedWidth]   pre-filled width
     * @param {number}   [opts.suggestedHeight]  pre-filled height
     * @param {number}   [opts.gpuSide]          the largest side the GPU draws one frame into
     * @param {number}   [opts.documentAspect]   the document frame's height / width: the dialog offers
     *                                           the View choice, the document's frame or the current view
     * @param {function} [opts.onSave]           (name: string, folderHandle: FileSystemDirectoryHandle, width: number, height: number, format: string, { marks: boolean, view: 'document'|'current' }) => void
     * @param {function} [opts.onCancel]         () => void
     */
    async function openExportImageDialog({ suggestedName = '', suggestedWidth = 800, suggestedHeight = 600, gpuSide = Infinity,
                                           documentAspect = null, onSave, onCancel } = {}) {
        if(DEBUG)console.log(`${MYNAME}.openExportImageDialog()`, suggestedName);
        if (!mExportImageDialog) {
            // the renderer can draw its editing marks into the image (SymRenderer exportImageWrapper),
            // and the document's frame when it has one (docs/document_view_plan.md 3.6)
            mExportImageDialog = createExportImageDialog({ storageId: EXPORT_ID, pickerId: mAppId, marks: true,
                                                           views: documentAspect > 0 });
        }
        let suggestedHandle = null;
        let suggestedPath   = null;
        let rootHandle      = null;
        if (supportsDirectoryPicker()) {
            const existed = !!mFileDialog;
            const fd = ensureFileDialog();
            if (!existed) {
                fd.setVisible(false);
            }
            try {
                await fd.loadRootHandle();
                suggestedHandle = fd.getWriteHandle()     ?? null;
                suggestedPath   = fd.getWriteHandlePath() ?? null;
                rootHandle      = fd.getRootHandle()      ?? null;
            } catch (e) {
                console.warn(`${MYNAME}: could not load saved root folder`, e);
            }
        }

        mExportImageDialog.show({
            suggestedName,
            suggestedWidth,
            suggestedHeight,
            gpuSide,
            documentAspect,
            suggestedHandle,
            suggestedPath,
            rootHandle,
            onSave,
            onCancel,
            onRootChange: adoptRootFromPicker,
        });
    }

} // createDocumentManager
