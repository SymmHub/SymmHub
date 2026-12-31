/**
 * FileSelectionDialog.js
 *
 * A folder-browser dialog built on imageSelector + File System Access API.
 *
 * Features:
 *  - User selects a root folder (readwrite permission)
 *  - Subfolders shown with a folder icon; a double click navigates in
 *  - '..' parent item; a double click navigates up
 *  - JSON files shown with their .json.png thumbnail (or a generic icon);
 *    a double click opens one (onSelect), a single click only selects it
 *  - Right click on a file: rename..., move to..., delete; anywhere in the
 *    dialog: new folder... A rename or a move takes the companion files
 *    (.json.bin, .json.png) along with the .json, and a rename retargets
 *    the name and the binary sidecar reference inside the .json
 *  - Image files with their own pictures as thumbnails (filter: 'image'), all
 *    the kinds or those of `extensions`; show() can change the kinds and the
 *    title, so that one window serves several commands
 *
 * Usage:
 *   const dlg = createFileSelectionDialog({
 *       title:    'Open Document',
 *       filter:   'json',         // 'json' | 'image'
 *       onSelect: (item) => { ... },
 *       storageId: 'docDialog',
 *   });
 *   dlg.show();
 *
 * onSelect(item) shapes:
 *   JSON  → { getName, jsonHandle, binHandle }
 *   Image → { getName, imageHandle }
 */

import {
    createImageSelector,
    DatGUI,
    ParamFunc,
    ParamGroup,
    createFolderPickerDialog,
    directoryPickerOptions,
    createPromptDialog,
    ParamColor,
    ParamBool,
    writeFile,
    showWarningBanner,
    supportsDirectoryPicker,
    pickLocalFiles,
    extractDroppedFiles,
    makeVirtualFileHandle,
    mergeUploadedJsonFiles,
    buildUploadedJsonEntries,
    matchesImageFile,
    writeClipboardText,
    createFilePropertiesDialog,
    formatFileSize,
    formatFileDate,
    Z_POPUP,
} from './modules.js';

const MYNAME = 'FileSelectionDialog';
const DEBUG  = false;
const IDB_NAME    = 'FileSelectionDialog';
const IDB_VERSION = 1;
const IDB_STORE   = 'handles';

const CONTEXT_MENU_ID   = '_file-dialog-context-menu';
const UPLOADED_GROUP_ID = 'uploaded';

// A .json document and its companions, in the order they are processed:
// the first one is the file itself, the others are optional.
const JSON_SUFFIXES = ['.json', '.json.bin', '.json.png'];

// What filter 'image' lists, unless `extensions` narrows it.
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp', '.svg'];

// ── IndexedDB handle persistence ──────────────────────────────────────────────

/**
 * Open (or create) the IDB database, returning the db object.
 * @returns {Promise<IDBDatabase>}
 */
function openHandleDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = e => e.target.result.createObjectStore(IDB_STORE);
        req.onsuccess       = e => resolve(e.target.result);
        req.onerror         = e => reject(e.target.error);
    });
}

/**
 * Persist a FileSystemDirectoryHandle to IndexedDB under `key`.
 * @param {string} key
 * @param {FileSystemDirectoryHandle} handle
 */
async function saveHandleToIDB(key, handle) {
    try {
        const db = await openHandleDB();
        await new Promise((resolve, reject) => {
            const tx  = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(handle, key);
            tx.oncomplete = resolve;
            tx.onerror    = e => reject(e.target.error);
        });
        if (DEBUG) console.log(`${MYNAME}: handle saved to IDB ('${key}')`);
    } catch (e) {
        console.warn(`${MYNAME}: could not save handle to IDB`, e);
    }
}

/**
 * Restore a FileSystemDirectoryHandle from IndexedDB.
 * Returns null if nothing was stored or IDB is unavailable.
 * @param {string} key
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
async function loadHandleFromIDB(key) {
    try {
        const db = await openHandleDB();
        return await new Promise((resolve, reject) => {
            const tx  = db.transaction(IDB_STORE, 'readonly');
            const req = tx.objectStore(IDB_STORE).get(key);
            req.onsuccess = () => resolve(req.result ?? null);
            req.onerror   = e => reject(e.target.error);
        });
    } catch (e) {
        console.warn(`${MYNAME}: could not load handle from IDB`, e);
        return null;
    }
}

/**
 * Try to restore a saved handle and verify/request readwrite permission.
 * Returns the handle if permission is granted, or null if the user must
 * re-select a folder.
 *
 * Note: must be called from a user-gesture context (button click etc.)
 * @param {string} key
 * @returns {Promise<FileSystemDirectoryHandle|null>}
 */
async function restoreHandle(key) {
    const handle = await loadHandleFromIDB(key);
    if (!handle) return null;

    try {
        // Check existing permission first (no prompt)
        let perm = await handle.queryPermission({ mode: 'readwrite' });
        if (perm === 'granted') {
            if (DEBUG) console.log(`${MYNAME}: permission already granted for saved handle`);
            return handle;
        }
        // Ask for permission — shows a lightweight browser prompt, not OS picker
        perm = await handle.requestPermission({ mode: 'readwrite' });
        if (perm === 'granted') {
            if (DEBUG) console.log(`${MYNAME}: permission granted after prompt`);
            return handle;
        }
        if (DEBUG) console.log(`${MYNAME}: permission denied — will open OS picker`);
        return null;
    } catch (e) {
        console.warn(`${MYNAME}: could not verify handle permission`, e);
        return null;
    }
}

// ── Inline SVG thumbnails (no external file dependencies) ────────────────────

export const FOLDER_THUMB = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23FFC107' d='M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z'/%3E%3C/svg%3E`;

export const PARENT_THUMB = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23FF9800' d='M20 6h-8l-2-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2z'/%3E%3Cpath fill='white' d='M11 17l-4-4 4-4v3h4v2h-4z'/%3E%3C/svg%3E`;

// Transparent placeholder shown while a thumbnail is loading.
const LOADING_THUMB = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E`;

// Blue folder with a right-arrow — indicates "pick a new root folder"
// (kept for potential future use; currently the hamburger menu is used instead)

const DEFAULT_THUMB = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%232196F3' d='M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z'/%3E%3C/svg%3E`;

// ── Pure helpers (exported for unit tests) ────────────────────────────────────

/**
 * Compute the display / clipboard path for an item inside the Files dialog.
 * Browsers do not expose absolute OS paths through File System Access handles,
 * so disk paths are relative to the selected root folder (joined with '/').
 * Uploaded files use "Uploaded/<filename>".
 */
export function buildItemPath(itemData, folderParts = null) {
    if (!itemData || itemData._isParent) return null;
    if (itemData.isFolder) {
        const name = itemData.getName();
        return folderParts?.length ? [...folderParts, name].join('/') : name;
    }
    const fileName = itemData.jsonHandle
        ? itemData.jsonHandle.name
        : (itemData.imageHandle ? itemData.imageHandle.name : itemData.getName());
    if (itemData.isUploaded) return `Uploaded/${fileName}`;
    return folderParts?.length ? [...folderParts, fileName].join('/') : fileName;
}

const TYPED_ELEMENT_BYTES = {
    Float32:      4,
    Float64:      8,
    Int32:        4,
    Uint32:       4,
    Int16:        2,
    Uint16:       2,
    Int8:         1,
    Uint8:        1,
    Uint8Clamped: 1,
};

/**
 * Build a structured Properties dialog item describing one entry from
 * `binary_data.chunks` (type, size, dimensions, components, offset, and meta).
 */
export function buildBinChunkItem(name, info = {}, binFile = null) {
    const desc = (info && typeof info === 'object') ? info : {};
    const meta = (desc.meta && typeof desc.meta === 'object') ? desc.meta : {};
    const type = typeof desc.type === 'string' ? desc.type : '';
    const byteOffset = Number.isFinite(desc.byteOffset) ? desc.byteOffset : null;
    const byteLength = Number.isFinite(desc.byteLength) ? desc.byteLength : null;
    const width = Number.isFinite(meta.width) ? meta.width : null;
    const height = Number.isFinite(meta.height) ? meta.height : null;
    const components = Number.isFinite(meta.components) ? meta.components : null;

    const badges = [];
    if (width !== null && height !== null) {
        badges.push(`${width}\u00d7${height}`);
    } else if (width !== null) {
        badges.push(`w: ${width}`);
    } else if (height !== null) {
        badges.push(`h: ${height}`);
    }
    if (components !== null) {
        badges.push(`${components} component${components === 1 ? '' : 's'}`);
    }

    const elemBytes = TYPED_ELEMENT_BYTES[type];
    if (byteLength !== null && width !== null && height !== null && components !== null && elemBytes) {
        const expected = width * height * components * elemBytes;
        const isPackedUint32 = (type === 'Uint32' && width * height * 4 === byteLength);
        if (expected !== byteLength && !isPackedUint32) {
            badges.push({ text: 'Size mismatch', tone: 'warn' });
        }
    }
    if (binFile && Number.isFinite(binFile.size) && byteLength !== null) {
        const end = (byteOffset ?? 0) + byteLength;
        if (end > binFile.size) {
            badges.push({ text: 'Truncated', tone: 'warn' });
        }
    }

    const metaParts = [];
    if (byteLength !== null) metaParts.push(formatFileSize(byteLength));
    if (width !== null && height !== null) {
        metaParts.push(`${(width * height).toLocaleString('en-US')} px`);
    }
    if (byteLength !== null && elemBytes && byteLength % elemBytes === 0) {
        metaParts.push(`${(byteLength / elemBytes).toLocaleString('en-US')} values`);
    }
    if (byteOffset !== null) {
        metaParts.push(`Offset: ${byteOffset.toLocaleString('en-US')}`);
    }
    if (typeof meta.filename === 'string' && meta.filename) {
        metaParts.push(`File: ${meta.filename}`);
    }
    const knownMetaKeys = new Set(['width', 'height', 'components', 'filename']);
    for (const [k, v] of Object.entries(meta)) {
        if (knownMetaKeys.has(k) || v === undefined || v === null || v === '') continue;
        metaParts.push(`${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`);
    }

    return {
        primary: name,
        value:   type || 'Unknown type',
        badges,
        meta:    metaParts.join(' \u00b7 '),
    };
}

/**
 * Build a dedicated "Bin Chunks (N)" Properties dialog section when a JSON
 * document declares at least one chunk in `binary_data.chunks`.
 */
export function buildBinChunksSection(binaryData, binFile = null) {
    if (!binaryData || typeof binaryData !== 'object') return null;
    const chunksObj = (binaryData.chunks && typeof binaryData.chunks === 'object')
        ? binaryData.chunks
        : null;
    if (!chunksObj) return null;
    const names = Object.keys(chunksObj);
    if (!names.length) return null;
    return {
        id:    'binChunks',
        title: `Bin Chunks (${names.length})`,
        items: names.map((name) => buildBinChunkItem(name, chunksObj[name], binFile)),
    };
}

/**
 * Build the structured "Bin File" row comparing a JSON document's optional
 * `binary_data` manifest against the actual `.json.bin` companion file.
 */
export function buildBinFileRow(binFile, binaryData = null) {
    const hasManifest = !!(binaryData && typeof binaryData === 'object');
    const declaredFile = hasManifest && typeof binaryData.file === 'string' ? binaryData.file : '';
    const chunksObj = (hasManifest && binaryData.chunks && typeof binaryData.chunks === 'object')
        ? binaryData.chunks
        : {};
    const chunkNames = Object.keys(chunksObj);
    const chunkCountText = chunkNames.length === 1
        ? '1 chunk'
        : `${chunkNames.length} chunks`;
    const totalDeclaredBytes = chunkNames.reduce((sum, name) => {
        const len = chunksObj[name]?.byteLength;
        return Number.isFinite(len) ? sum + len : sum;
    }, 0);

    if (binFile) {
        const sizeStr = formatFileSize(binFile.size);
        const modStr = formatFileDate(binFile.lastModified).text;
        const details = [];
        let tone = 'ok';
        if (hasManifest && declaredFile && declaredFile !== binFile.name) {
            tone = 'warn';
            details.push(`JSON references "${declaredFile}" (mismatch)`);
        } else if (!hasManifest) {
            tone = 'warn';
            details.push('Unreferenced sidecar file');
        }
        if (hasManifest) details.push(chunkCountText);
        if (modStr && modStr !== '\u2014') details.push(`Modified: ${modStr}`);
        return {
            label:  'Bin File',
            value:  `${binFile.name} \u2014 ${sizeStr}`,
            detail: details.join(' \u00b7 '),
            tone,
            mono:   true,
        };
    }

    if (hasManifest) {
        if (chunkNames.length > 0) {
            const detailParts = [`${chunkCountText} declared in JSON`];
            if (totalDeclaredBytes > 0) detailParts.push(formatFileSize(totalDeclaredBytes));
            return {
                label:  'Bin File',
                value:  `${declaredFile || '(unnamed)'} (missing)`,
                detail: detailParts.join(' \u00b7 '),
                tone:   'warn',
                mono:   true,
            };
        }
        return {
            label:  'Bin File',
            value:  declaredFile ? `${declaredFile} (not present)` : 'None (empty manifest)',
            detail: '0 chunks declared in JSON',
            tone:   'muted',
            mono:   !!declaredFile,
        };
    }

    return {
        label: 'Bin File',
        value: 'None',
        tone:  'muted',
    };
}

// ── FileSelectionDialog ───────────────────────────────────────────────────────

/**
 * @param {object}   [options]
 * @param {string}   [options.title='Select File']
 * @param {string}   [options.filter='json']   'json' | 'image' | 'folder'
 * @param {string[]} [options.extensions]      filter 'image': the kinds listed, lower case with
 *                                              the dot (['.svg']); default all the image kinds
 * @param {function} [options.onSelect]        called with the item data of a double-clicked file (json/image modes)
 * @param {function} [options.onFolderChange]  (dirHandle, pathStr) => void  called on every navigation
 * @param {function} [options.onFileRenamed]   (oldName, newName, dirHandle) => void  a file was renamed
 *                                              here; json mode passes base names (no .json)
 * @param {function} [options.onFileMoved]     (name, fromDirHandle, toDirHandle) => void  a file was
 *                                              moved to another folder here
 * @param {string}   [options.storageId]       passed to imageSelector for position persistence;
 *                                              the chosen folders are kept under it too
 * @param {string}   [options.pickerId]        the OS folder picker starts in the folder last
 *                                              picked under this id (FolderPickerDialog's
 *                                              directoryPickerOptions); an app passes its own
 * @param {string}   [options.width='500px']
 * @param {string}   [options.height='450px']
 * @param {string}   [options.left='100px']
 * @param {string}   [options.top='50px']
 */
export function createFileSelectionDialog(options = {}) {

    const {
        title          = 'Select File',
        filter         = 'json',
        extensions     = null,   // filter 'image': the kinds listed; null: all of them
        onSelect       = () => {},
        onFolderChange = null,   // (dirHandle, pathStr) => void — called on every navigation
        onFileRenamed  = null,   // (oldName, newName, dirHandle) => void
        onFileMoved    = null,   // (name, fromDirHandle, toDirHandle) => void
        extraMenuItems = null,   // (itemData) => [{ label, action, disabled }] — appended to file menu
        getFileProperties = null, // async (itemData, ctx) => Array<section> | null — extra sections for Properties...
        storageId,
        pickerId = null,
        width    = '500px',
        height   = '450px',
        left     = '100px',
        top      = '50px',
    } = options;

    // IDB key for persisting the chosen folder handle across sessions
    const mHandleKey  = (storageId ?? 'fileDialog') + '_dirHandle';
    const mSubKey     = mHandleKey + '_sub';  // last navigated subfolder

    let mTitle           = title;      // the window's title, before the folder
    let mExtensions      = extensions; // the image kinds listed
    let mListing         = 0;     // counts the listings: an older one stops for a newer
    let mRootHandle      = null;  // top-most folder (set on first OS-picker selection)
    let mDirHandle       = null;  // currently displayed folder
    let mParentStack     = [];    // stack of parent handles for '..' navigation
    let mPopulatedHandle = null;  // handle that was last passed to populateFromFolder
    let mConstrained     = false; // true when show() was called with a rootHandle
    let mFolderPicker    = null;  // FolderPickerDialog: 'Change folder...' and 'move to...'
    let mPrompt          = null;  // PromptDialog: names and confirmations
    let mPropertiesDialog = null; // FilePropertiesDialog: 'Properties...'

    // Session-uploaded files (native file picker or desktop drag-and-drop),
    // shown in their own 'uploaded' group separate from any disk folder.
    const mUploadedJsonRaw = new Map(); // lowercased filename -> File (filter: 'json')
    const mUploadedImages  = new Map(); // lowercased filename -> File (filter: 'image')
    let mUploadRenderSeq   = 0;

    // ── imageSelector ─────────────────────────────────────────────────────────

    const mSelector = createImageSelector({
        title,
        width, height, left, top,
        storageId,
        startVisible: false,
        // A single click only selects a tile (imageSelector does that by
        // itself); a double click opens it.
        onDoubleClick: onItemOpened,
        onContextMenu: showContextMenu,
        onFilesDrop: (dt) => {
            if (filter === 'folder') return;
            extractDroppedFiles(dt).then(files => addUploadedFiles(files, { show: true }));
        },
    });

    // ── Hamburger menu ────────────────────────────────────────────────────────
    // Small ☰ button injected into the dialog title bar (left side).
    // Clicking it toggles a dat.gui dropdown panel with options.
    // Only shown when NOT in constrained mode (caller-supplied rootHandle).

    const mHamburger = document.createElement('button');
    mHamburger.textContent = '☰';  // ☰
    mHamburger.title = 'Options';
    mHamburger.style.cssText = [
        'background:none', 'border:none', 'color:inherit', 'font-size:14px',
        'cursor:pointer', 'padding:1px 6px', 'margin-right:2px',
        'line-height:1', 'flex-shrink:0',
    ].join(';');

    const mMenuGUI = new DatGUI({ autoPlace: false, hideable: false, width: 240 });
    const mMenuEl  = mMenuGUI.domElement;
    mMenuEl.style.cssText = `position:fixed; display:none; z-index:${Z_POPUP};`;
    document.body.appendChild(mMenuEl);

    // dat.gui button: 'Change folder...' — the folder picker is the single
    // navigation tool. Changing the root of permitted folders happens inside
    // it ("Change Root…" → system picker), so the old separate 'Root...'
    // item is gone. A root change comes back as { root, rootChanged } and is
    // adopted + persisted here, under this dialog's own IDB key.
    const mChangeFolderItem = ParamFunc({
        name: 'Change folder...',
        func: async () => {
            mMenuEl.style.display = 'none';
            const result = await getFolderPicker().show(mRootHandle, mDirHandle);
            if (result) {
                if (result.rootChanged) {
                    await adoptRoot(result.root, result.handle);
                } else {
                    await navigateToHandle(result.handle);
                    await populateFromFolder(mDirHandle);
                }
            }
        },
    });
    mChangeFolderItem.createUI(mMenuGUI);

    const mNewFolderItem = ParamFunc({
        name: 'New folder...',
        func: () => {
            mMenuEl.style.display = 'none';
            newFolder();
        },
    });
    mNewFolderItem.createUI(mMenuGUI);

    const mAddFilesItem = ParamFunc({
        name: 'Add files...',
        func: () => {
            mMenuEl.style.display = 'none';
            addFilesFromPicker({ show: true });
        },
    });
    mAddFilesItem.createUI(mMenuGUI);

    function syncHamburgerMenu() {
        const canPick = supportsDirectoryPicker();
        mChangeFolderItem.setVisible(canPick);
        mNewFolderItem.setVisible(canPick && !!mDirHandle);
        mAddFilesItem.setVisible(filter !== 'folder');
    }
    syncHamburgerMenu();

    const bgColorKey = (storageId ?? 'fileDialog') + '_bgColor';
    const bgCheckerKey = (storageId ?? 'fileDialog') + '_bgChecker';

    const bgConfig = {
        backgroundColor: localStorage.getItem(bgColorKey) ?? '#ffffff',
        checker: (localStorage.getItem(bgCheckerKey) ?? 'false') === 'true',
    };

    // Thumbnail BG selection (top level in menu)
    ParamColor({
        obj: bgConfig,
        key: 'backgroundColor',
        name: 'Background',
        onChange: () => {
            mSelector.updateBgSettings(bgConfig.backgroundColor, bgConfig.checker);
        }
    }).createUI(mMenuGUI);

    ParamBool({
        obj: bgConfig,
        key: 'checker',
        name: 'Checker',
        onChange: () => {
            mSelector.updateBgSettings(bgConfig.backgroundColor, bgConfig.checker);
        }
    }).createUI(mMenuGUI);


    // Toggle the menu panel; auto-close on outside clicks.
    mHamburger.addEventListener('click', () => {
        if (mMenuEl.style.display === 'none') {
            syncHamburgerMenu();
            const r = mHamburger.getBoundingClientRect();
            mMenuEl.style.top  = r.bottom + 'px';
            mMenuEl.style.left = r.left   + 'px';
            mMenuEl.style.display = 'block';
        } else {
            mMenuEl.style.display = 'none';
        }
    });
    document.addEventListener('click', (e) => {
        if (!mMenuEl.contains(e.target) && e.target !== mHamburger) {
            mMenuEl.style.display = 'none';
        }
    });

    // Inject into the title bar (getHeader exposed by imageSelector).
    // Make the header a flex row so the ☰ button and title sit side-by-side.
    const mHeader   = mSelector.getHeader?.();
    const mTitleDiv = mSelector.getTitleDiv?.();
    if (mHeader) {
        mHeader.style.display    = 'flex';
        mHeader.style.alignItems = 'center';
        // Let the title fill remaining space and shrink with ellipsis.
        // min-width:0 is required for a flex item to shrink below its content width.
        if (mTitleDiv) {
            mTitleDiv.style.flex        = '1';
            mTitleDiv.style.minWidth    = '0';
            mTitleDiv.style.width       = '';   // clear fixed calc() width — flex handles it
            mTitleDiv.style.marginRight = 'calc(var(--drag-header-size) + 4px)';
        }
        mHeader.insertBefore(mHamburger, mHeader.firstChild);
    }

    // Right click on the empty area of the dialog (not on a tile) opens the
    // folder/panel-level menu. A tile's own contextmenu handler runs first, on
    // the way up, and opens the menu for that tile.
    const mInterior = mSelector.getInterior?.();
    if (mInterior) {
        mInterior.addEventListener('contextmenu', (e) => {
            if (e.target.closest?.('.thumbnail-container')) return;
            if (e.target.closest?.('.thumbnail-group__header')) return;
            if (!mDirHandle && filter === 'folder') return;
            showContextMenu(null, e);
        });
    }

    // ── Item open (double click) ──────────────────────────────────────────────

    async function onItemOpened(itemData) {
        if (itemData.isFolder) {
            if (itemData._isParent) {
                // Navigate up
                mDirHandle = mParentStack.pop();
            } else {
                // Navigate into subfolder
                mParentStack.push(mDirHandle);
                mDirHandle = itemData.handle;
            }
            await populateFromFolder(mDirHandle);
        } else {
            // File opened — call the user callback
            onSelect(itemData);
        }
    }

    // ── Context menu ──────────────────────────────────────────────────────────

    function closeContextMenu() {
        document.getElementById(CONTEXT_MENU_ID)?.remove();
    }

    /**
     * Right click.
     * - On an uploaded file: Copy Path, Properties..., extras, Remove, Clear Uploaded (if >1), Add Files...
     * - On a disk file: Copy Path, Properties..., extras, Rename..., Move To..., Delete, New Folder...
     * - On a subfolder: Copy Path, New Folder..., Add Files...
     * - On '..' or empty area (itemData null): New Folder..., Add Files..., Clear Uploaded.
     */
    function showContextMenu(itemData, event) {
        event.preventDefault();
        closeContextMenu();

        const isUploaded = !!(itemData && itemData.isUploaded);
        const isSubfolder = !!(itemData && itemData.isFolder && !itemData._isParent);
        const group = isUploaded ? null : getFileGroup(itemData);
        const isFile = isUploaded || !!group;
        const canAdd = (filter !== 'folder');
        if (!isFile && !isSubfolder && !mDirHandle && !canAdd) return;

        const menu = document.createElement('div');
        menu.id        = CONTEXT_MENU_ID;
        menu.className = 'gui-popup';

        function addItem(text, action) {
            const el = document.createElement('div');
            el.textContent = text;
            el.className   = 'gui-popup__item';
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                closeMenu();
                action();
            });
            menu.appendChild(el);
        }

        function addSeparator() {
            const sep = document.createElement('div');
            sep.style.cssText = 'height:1px; margin:3px 0; background:var(--border-subtle, rgba(0,0,0,0.12));';
            menu.appendChild(sep);
        }

        if (isUploaded) {
            const titleEl = document.createElement('div');
            titleEl.textContent = itemData.getName();
            titleEl.className   = 'gui-popup__title';
            menu.appendChild(titleEl);
            const extras = extraMenuItems ? (extraMenuItems(itemData) || []) : [];
            for (const it of extras) {
                if (it && it.action) addItem(it.label, it.action);
            }
            if (extras.length) addSeparator();
            addItem('Copy Path',     () => copyPath(itemData));
            addItem('Properties...', () => showFileProperties(itemData));
            addSeparator();
            addItem('Remove', () => removeUploadedItem(itemData));
            if (countUploadedItems() > 1) {
                addItem('Clear Uploaded', () => clearUploadedFiles());
            }
            if (canAdd) addItem('Add Files...', () => addFilesFromPicker({ show: true }));
        } else {
            if (group) {
                const titleEl = document.createElement('div');
                titleEl.textContent = group.label;
                titleEl.className   = 'gui-popup__title';
                menu.appendChild(titleEl);
                const extras = extraMenuItems ? (extraMenuItems(itemData) || []) : [];
                for (const it of extras) {
                    if (it && it.action) addItem(it.label, it.action);
                }
                if (extras.length) addSeparator();
                addItem('Copy Path',     () => copyPath(itemData));
                addItem('Properties...', () => showFileProperties(itemData));
                addSeparator();
                addItem('Rename...',  () => renameFile(itemData));
                addItem('Move To...', () => moveFile(itemData));
                addItem('Delete',     () => deleteFile(itemData));
                if (mDirHandle) addSeparator();
            } else if (isSubfolder) {
                const titleEl = document.createElement('div');
                titleEl.textContent = itemData.getName();
                titleEl.className   = 'gui-popup__title';
                menu.appendChild(titleEl);
                addItem('Copy Path', () => copyPath(itemData));
                addSeparator();
            }
            if (mDirHandle) addItem('New Folder...', () => newFolder());
            if (!group && canAdd) addItem('Add Files...', () => addFilesFromPicker({ show: true }));
            if (!itemData && hasUploadedItems()) addItem('Clear Uploaded', () => clearUploadedFiles());
        }

        // At the pointer, pulled back inside the viewport when it would not fit.
        menu.style.top  = `${event.clientY}px`;
        menu.style.left = `${event.clientX}px`;
        document.body.appendChild(menu);
        const r = menu.getBoundingClientRect();
        if (r.right  > window.innerWidth)  menu.style.left = `${Math.max(0, window.innerWidth  - r.width  - 4)}px`;
        if (r.bottom > window.innerHeight) menu.style.top  = `${Math.max(0, window.innerHeight - r.height - 4)}px`;

        function closeMenu() {
            menu.remove();
            document.removeEventListener('click', closeMenu, true);
            document.removeEventListener('contextmenu', closeMenu, true);
        }

        setTimeout(() => {
            document.addEventListener('click', closeMenu, true);
            document.addEventListener('contextmenu', closeMenu, true);
        }, 0);
    }

    // ── File operations: rename, move, delete, new folder ─────────────────────

    function getPrompt() {
        if (!mPrompt) mPrompt = createPromptDialog();
        return mPrompt;
    }

    function getFolderPicker() {
        if (!mFolderPicker) {
            mFolderPicker = createFolderPickerDialog({ title: 'Select Folder', pickerId });
        }
        return mFolderPicker;
    }

    function getPropertiesDialog() {
        if (!mPropertiesDialog) {
            mPropertiesDialog = createFilePropertiesDialog();
        }
        return mPropertiesDialog;
    }

    function getItemPath(itemData) {
        const parts = mDirHandle ? [...mParentStack, mDirHandle].map(h => h.name) : null;
        return buildItemPath(itemData, parts);
    }

    async function copyPath(itemData) {
        const path = getItemPath(itemData);
        if (!path) return;
        const ok = await writeClipboardText(path);
        if (!ok) {
            showWarningBanner(`Could not copy path "${path}" to clipboard.`, 4000);
        }
    }

    async function getFileOrNull(handle) {
        if (!handle) return null;
        try {
            return await handle.getFile();
        } catch (e) {
            return null;
        }
    }

    async function showFileProperties(itemData) {
        if (!itemData || itemData.isFolder) return;
        const path = getItemPath(itemData) || '';
        const isUploaded = !!itemData.isUploaded;
        const badges = [];
        if (isUploaded) badges.push('Uploaded');

        if (itemData.jsonHandle) {
            const baseName = itemData.getName();
            const jsonFile = await getFileOrNull(itemData.jsonHandle);
            if (!jsonFile) {
                showWarningBanner(`Could not read "${itemData.jsonHandle.name}".`);
                return;
            }
            const binHandle = itemData.binHandle
                || (!isUploaded && mDirHandle ? await getFileHandleOrNull(mDirHandle, `${baseName}.json.bin`) : null);
            const tmbHandle = itemData.tmbHandle
                || (!isUploaded && mDirHandle ? await getFileHandleOrNull(mDirHandle, `${baseName}.json.png`) : null);
            const binFile = await getFileOrNull(binHandle);
            const tmbFile = await getFileOrNull(tmbHandle);

            let jsonObj = null;
            let parseError = null;
            try {
                const text = await jsonFile.text();
                const parsed = JSON.parse(text);
                if (parsed && typeof parsed === 'object') jsonObj = parsed;
                else parseError = 'JSON root is not an object';
            } catch (e) {
                parseError = e?.message || String(e);
            }

            badges.unshift('JSON Document');
            const mod = formatFileDate(jsonFile.lastModified);
            const fileRows = [
                { label: 'Name', value: jsonFile.name, mono: true },
                { label: 'Path', value: path, mono: true },
                { label: 'Size', value: formatFileSize(jsonFile.size) },
                { label: 'Modified', value: mod.text, detail: mod.iso },
            ];

            const tmbDateText = tmbFile ? formatFileDate(tmbFile.lastModified).text : '';
            const tmbDetail = (tmbDateText && tmbDateText !== '\u2014') ? tmbDateText : '';
            const tmbRow = tmbFile
                ? {
                    label:  'Thumbnail',
                    value:  `${tmbFile.name} \u2014 ${formatFileSize(tmbFile.size)}`,
                    detail: tmbDetail,
                    tone:   'ok',
                    mono:   true,
                }
                : { label: 'Thumbnail', value: 'None', tone: 'muted' };

            const sidecarRows = [
                buildBinFileRow(binFile, jsonObj?.binary_data ?? null),
                tmbRow,
            ];

            let tmbRowValEl = null;
            if (tmbFile) {
                tmbRow.onMount = (el) => { tmbRowValEl = el; };
            }

            const binChunksSection = buildBinChunksSection(jsonObj?.binary_data ?? null, binFile);
            const sections = [
                { id: 'file', title: 'File', rows: fileRows },
                { id: 'sidecars', title: 'Sidecar Files', rows: sidecarRows },
                ...(binChunksSection ? [binChunksSection] : []),
            ];

            if (getFileProperties) {
                try {
                    const extraSections = await getFileProperties(itemData, {
                        path,
                        baseName,
                        fileName: jsonFile.name,
                        jsonFile,
                        binFile,
                        tmbFile,
                        jsonObj,
                        parseError,
                        isUploaded,
                    });
                    if (Array.isArray(extraSections)) {
                        for (const sec of extraSections) {
                            if (sec) sections.push(sec);
                        }
                    }
                } catch (e) {
                    console.warn(`${MYNAME}: getFileProperties failed`, e);
                    sections.push({
                        id: 'docError',
                        title: 'Document',
                        rows: [{ label: 'Error', value: e?.message || String(e), tone: 'error' }],
                    });
                }
            } else if (parseError) {
                sections.push({
                    id: 'docError',
                    title: 'Document',
                    rows: [{ label: 'Parse Error', value: parseError, tone: 'error' }],
                });
            }

            getPropertiesDialog().show({
                title:       `Properties: ${jsonFile.name}`,
                name:        jsonFile.name,
                path,
                badges,
                previewBlob: tmbFile || null,
                onPreviewDimensions: tmbFile ? (w, h) => {
                    const dimText = `${w}\u00d7${h} px`;
                    tmbRow.detail = tmbDetail ? `${dimText} \u00b7 ${tmbDetail}` : dimText;
                    if (tmbRowValEl) {
                        let detailEl = tmbRowValEl.querySelector('.fp-detail');
                        if (!detailEl) {
                            detailEl = document.createElement('span');
                            detailEl.className = 'fp-detail';
                            tmbRowValEl.appendChild(detailEl);
                        }
                        detailEl.textContent = tmbRow.detail;
                    }
                } : null,
                sections,
            });
            return;
        }

        if (itemData.imageHandle) {
            const imgFile = await getFileOrNull(itemData.imageHandle);
            if (!imgFile) {
                showWarningBanner(`Could not read "${itemData.imageHandle.name}".`);
                return;
            }
            badges.unshift('Image');
            const mod = formatFileDate(imgFile.lastModified);
            const dimRow = { label: 'Dimensions', value: '\u2014', tone: 'muted' };
            let dimValEl = null;
            dimRow.onMount = (el) => { dimValEl = el; };

            const rows = [
                { label: 'Name', value: imgFile.name, mono: true },
                { label: 'Path', value: path, mono: true },
                { label: 'MIME Type', value: imgFile.type || 'Unknown', mono: !!imgFile.type, tone: imgFile.type ? undefined : 'muted' },
                dimRow,
                { label: 'Size', value: formatFileSize(imgFile.size) },
                { label: 'Modified', value: mod.text, detail: mod.iso },
            ];

            getPropertiesDialog().show({
                title:       `Properties: ${imgFile.name}`,
                name:        imgFile.name,
                path,
                badges,
                previewBlob: imgFile,
                onPreviewDimensions: (w, h) => {
                    dimRow.value = `${w}\u00d7${h} px`;
                    dimRow.tone = undefined;
                    if (dimValEl) {
                        dimValEl.classList.remove('fp-value--muted');
                        const span = dimValEl.querySelector('span');
                        if (span) span.textContent = dimRow.value;
                    }
                },
                sections: [{ id: 'file', title: 'File', rows }],
            });
        }
    }

    /**
     * What a tile stands for on disk. A .json document is a group of files:
     * the .json and its optional .json.bin / .json.png companions, renamed,
     * moved and deleted together. An image is a single file.
     * Returns null for folders and for the empty area.
     */
    function getFileGroup(itemData) {
        if (!itemData || itemData.isFolder) return null;
        if (itemData.jsonHandle) {
            const base = itemData.getName();
            return {
                kind:     'json',
                label:    base,
                editName: base,                                   // what the rename prompt shows
                names:    JSON_SUFFIXES.map(s => base + s),
                namesFor: (newBase) => JSON_SUFFIXES.map(s => newBase + s),
            };
        }
        if (itemData.imageHandle) {
            const name = itemData.imageHandle.name;
            return {
                kind:     'image',
                label:    name,
                editName: name,
                names:    [name],
                namesFor: (newName) => [newName],
            };
        }
        return null;
    }

    /** The name typed in the rename prompt, as a name of the group. */
    function normalizeName(group, value) {
        let name = value.trim();
        if (group.kind === 'json') name = name.replace(/\.json$/i, '');
        return name;
    }

    /** null when name can be a file name, else the reason it cannot. */
    function checkName(name) {
        if (!name) return 'The name is empty.';
        if (/[\\/:*?"<>|]/.test(name)) return 'A name cannot contain \\ / : * ? " < > |';
        if (name === '.' || name === '..') return 'This is not a valid name.';
        return null;
    }

    async function entryExists(dirHandle, name) {
        try {
            await dirHandle.getFileHandle(name);
            return true;
        } catch (e) {
            return e.name === 'TypeMismatchError';   // it is a folder
        }
    }

    async function getFileHandleOrNull(dirHandle, name) {
        try {
            return await dirHandle.getFileHandle(name);
        } catch (e) {
            return null;
        }
    }

    async function isSameEntry(a, b) {
        try {
            return await a.isSameEntry(b);
        } catch (e) {
            return false;
        }
    }

    /**
     * Validation of a new name for group, inside dir, for the rename prompt:
     * null when the group can take that name, the reason otherwise.
     */
    async function validateNewName(group, dir, value) {
        const name = normalizeName(group, value);
        const err  = checkName(name);
        if (err) return err;
        if (name === group.editName) return null;    // unchanged: the rename is a no-op
        const caseOnly = (name.toLowerCase() === group.editName.toLowerCase());
        for (const n of group.namesFor(name)) {
            if (await entryExists(dir, n)) {
                return caseOnly
                    ? 'Only the letter case differs, and this file system does not tell the names apart. Rename to something else first.'
                    : `"${n}" already exists.`;
            }
        }
        return null;
    }

    /**
     * The .json text of a document renamed from oldBase to newBase: its name,
     * and the reference to its binary sidecar when it points at the companion
     * that is renamed along. Text that is not JSON is left as it is. (The
     * manifest copy inside the .bin also carries the old file name; nothing
     * reads it.)
     */
    function retargetJson(text, oldBase, newBase) {
        let obj;
        try {
            obj = JSON.parse(text);
        } catch (e) {
            console.warn(`${MYNAME}: "${oldBase}.json" is not valid JSON, renamed as it is`, e);
            return text;
        }
        if (!obj || typeof obj !== 'object') return text;
        if (typeof obj.name === 'string') obj.name = newBase;
        const bd = obj.binary_data;
        if (bd && typeof bd === 'object' && typeof bd.file === 'string') {
            if (bd.file === oldBase + '.json.bin') {
                bd.file = newBase + '.json.bin';
            } else {
                console.warn(`${MYNAME}: "${oldBase}.json" refers to "${bd.file}", which is not its companion; the reference is left as it is`);
            }
        }
        return JSON.stringify(obj, null, 4);
    }

    /**
     * Copies each of srcNames that exists in srcDir to dstDir under the
     * matching dstNames, then removes the originals. The first name is the
     * file itself and must exist; the others are optional companions. The
     * originals are only removed once every copy is in place, and a failed
     * copy takes the copies made before it away again, so the group is
     * complete on one side or the other at every point. transform maps a
     * source name to a function rewriting that file's text on the way.
     * Returns the names of the files that were transferred.
     */
    async function transferFiles(srcDir, srcNames, dstDir, dstNames, transform = {}) {
        const jobs = [];
        for (let i = 0; i < srcNames.length; i++) {
            const handle = await getFileHandleOrNull(srcDir, srcNames[i]);
            if (handle) {
                jobs.push({ handle, srcName: srcNames[i], dstName: dstNames[i] });
            } else if (i === 0) {
                throw new Error(`"${srcNames[0]}" was not found`);
            }
        }
        for (const job of jobs) {
            if (await entryExists(dstDir, job.dstName)) {
                throw new Error(`"${job.dstName}" already exists`);
            }
        }

        const written = [];
        try {
            for (const job of jobs) {
                const file = await job.handle.getFile();
                const tf   = transform[job.srcName];
                const data = tf ? tf(await file.text()) : file;
                await writeFile(dstDir, job.dstName, data);
                written.push(job.dstName);
            }
        } catch (e) {
            for (const name of written) {
                try { await dstDir.removeEntry(name); } catch (_) {}
            }
            throw e;
        }

        const left = [];
        for (const job of jobs) {
            try {
                await srcDir.removeEntry(job.srcName);
            } catch (e) {
                console.warn(`${MYNAME}: could not remove "${job.srcName}"`, e);
                left.push(job.srcName);
            }
        }
        if (left.length) {
            const names = left.map(n => '"' + n + '"').join(', ');
            showWarningBanner(`The copies are in place, but the original ${names} could not be removed.`);
        }
        return jobs.map(j => j.dstName);
    }

    /** Item data of a renamed file, from its new handles; null if it is not there. */
    async function makeItemData(dir, group, newName) {
        if (group.kind === 'json') {
            const jsonHandle = await getFileHandleOrNull(dir, newName + '.json');
            if (!jsonHandle) return null;
            const binHandle = await getFileHandleOrNull(dir, newName + '.json.bin');
            const tmbHandle = await getFileHandleOrNull(dir, newName + '.json.png');
            return { getName: () => newName, jsonHandle, binHandle, tmbHandle };
        }
        const imageHandle = await getFileHandleOrNull(dir, newName);
        return imageHandle ? { getName: () => newName, imageHandle } : null;
    }

    /** A full re-listing of dir, when it is still the folder on display. */
    async function refreshIfCurrent(dir) {
        if (mDirHandle === dir) await populateFromFolder(dir);
    }

    /** 'rename...': the prompt, then the group takes the new name in place. */
    async function renameFile(itemData) {
        const group = getFileGroup(itemData);
        const dir   = mDirHandle;
        if (!group || !dir) return;

        const value = await getPrompt().prompt({
            title:    'Rename',
            label:    'Name:',
            value:    group.editName,
            okLabel:  'Rename',
            validate: (v) => validateNewName(group, dir, v),
        });
        if (value === null) return;
        const newName = normalizeName(group, value);
        if (newName === group.editName) return;

        const transform = (group.kind === 'json')
            ? { [group.names[0]]: (text) => retargetJson(text, group.editName, newName) }
            : {};
        try {
            await transferFiles(dir, group.names, dir, group.namesFor(newName), transform);
        } catch (e) {
            console.error(`${MYNAME}: rename failed`, e);
            showWarningBanner(`Could not rename "${group.label}": ${e.message}`);
            await refreshIfCurrent(dir);     // show whatever state the folder is in
            return;
        }

        // The tile keeps its place, with the new name and handles.
        const newData = await makeItemData(dir, group, newName);
        const tile    = mSelector.findItem(itemData, true);
        if (tile && newData) {
            tile.setUserData(newData);
            tile.setCaption(newName);
        } else {
            await refreshIfCurrent(dir);
        }
        if (onFileRenamed) onFileRenamed(group.editName, newName, dir);
    }

    /** 'move to...': the folder picker, then the group goes to that folder. */
    async function moveFile(itemData) {
        const group  = getFileGroup(itemData);
        const srcDir = mDirHandle;
        if (!group || !srcDir) return;

        const result = await getFolderPicker().show(mRootHandle, srcDir);
        if (!result) return;
        const dstDir = result.handle;
        if (await isSameEntry(srcDir, dstDir)) return;

        try {
            await transferFiles(srcDir, group.names, dstDir, group.names);
        } catch (e) {
            console.error(`${MYNAME}: move failed`, e);
            showWarningBanner(`Could not move "${group.label}" to "${result.path}": ${e.message}`);
            await refreshIfCurrent(srcDir);
            return;
        }
        mSelector.removeItem(itemData);
        if (onFileMoved) onFileMoved(group.editName, srcDir, dstDir);
        if (result.rootChanged) {
            // The picker was re-rooted: adopt that root, and show the folder
            // the file went to, which is inside it.
            await adoptRoot(result.root, dstDir);
        }
    }

    /** 'delete': after a confirmation, the group is removed. */
    async function deleteFile(itemData) {
        const group = getFileGroup(itemData);
        const dir   = mDirHandle;
        if (!group || !dir) return;

        const companions = (group.names.length > 1) ? ' and its companion files' : '';
        const ok = await getPrompt().confirm({
            title:   'Delete',
            message: `Delete "${group.names[0]}"${companions}?`,
            okLabel: 'Delete',
        });
        if (!ok) return;

        for (let i = 0; i < group.names.length; i++) {
            try {
                await dir.removeEntry(group.names[i]);
            } catch (e) {
                if (i === 0) {
                    console.error(`${MYNAME}: delete failed`, e);
                    showWarningBanner(`Could not delete "${group.names[0]}": ${e.message}`);
                    return;
                }
                // a missing companion is not an error
            }
        }
        mSelector.removeItem(itemData);
    }

    /** 'new folder...': the prompt, then the folder is created here. */
    async function newFolder() {
        const dir = mDirHandle;
        if (!dir) return;

        const name = await getPrompt().prompt({
            title:    'New folder',
            label:    'Name:',
            value:    '',
            okLabel:  'Create',
            message:  `in ${currentPath()}`,
            validate: async (v) => {
                const n = v.trim();
                return checkName(n) ?? ((await entryExists(dir, n)) ? `"${n}" already exists.` : null);
            },
        });
        if (name === null) return;

        try {
            await dir.getDirectoryHandle(name, { create: true });
        } catch (e) {
            console.error(`${MYNAME}: new folder failed`, e);
            showWarningBanner(`Could not create the folder "${name}": ${e.message}`);
            return;
        }
        await refreshIfCurrent(dir);
    }

    // ── Folder population ─────────────────────────────────────────────────────

    async function populateFromFolder(dirHandle) {

        const listing = ++mListing;
        mPopulatedHandle = null;  // clear while populating (guards re-entrant calls)
        mSelector.clear();

        // Persist the last-viewed folder so the next session can reopen here.
        // Fire-and-forget: do not block UI on the IDB write.
        saveHandleToIDB(mSubKey, dirHandle);
        mPopulatedHandle = dirHandle;  // mark this folder as currently displayed

        // Build breadcrumb path
        const pathParts = [...mParentStack, dirHandle].map(h => h.name);
        const pathStr   = pathParts.join(' / ');

        // Notify caller that the current folder has changed (passes path string as 2nd arg)
        if (onFolderChange) onFolderChange(dirHandle, pathStr);

        // Update window title and section headers
        syncHeadersAndEmptyState();

        // Collect all directory entries into a plain map for O(1) lookups
        const entries = {};
        for await (const [name, handle] of dirHandle.entries()) {
            entries[name] = handle;
        }
        if (listing !== mListing) return;

        // 1. '..' parent item (only when not at root)
        if (mParentStack.length > 0) {
            mSelector.addItems([{
                tmb:  PARENT_THUMB,
                data: { getName: () => '..', isFolder: true, _isParent: true },
            }]);
        }

        // 3. Subfolders
        const folderItems = [];
        for (const [name, handle] of Object.entries(entries)) {
            if (handle.kind === 'directory') {
                folderItems.push({
                    tmb:  FOLDER_THUMB,
                    data: { getName: () => name, isFolder: true, handle },
                });
            }
        }
        if (folderItems.length) mSelector.addItems(folderItems);

        // 4. Files (not shown in folder mode)
        if (filter === 'json') {
            await populateJsonFiles(entries);
        } else if (filter === 'image') {
            await populateImageFiles(entries);
        }
        // filter === 'folder': subfolders only, no files

    }

    async function populateJsonFiles(entries) {

        // Identify .json files (skip .json.png and .json.bin sidecars)
        const jsonNames = Object.keys(entries).filter(
            n => n.endsWith('.json') && entries[n].kind === 'file'
        );

        const fileItems = await Promise.all(jsonNames.map(async (name) => {
            const baseName  = name.replace(/\.json$/, '');
            const tmbHandle = entries[name + '.png']  ?? null;
            const binHandle = entries[name + '.bin']  ?? null;

            const tmb = tmbHandle
                ? await fileHandleToDataUrl(tmbHandle)
                : DEFAULT_THUMB;

            return {
                tmb,
                data: {
                    getName:    () => baseName,
                    jsonHandle: entries[name],
                    binHandle,
                    tmbHandle,
                },
            };
        }));

        if (fileItems.length) mSelector.addItems(fileItems);
    }

    async function populateImageFiles(entries) {

        const kinds    = mExtensions ?? IMAGE_EXTENSIONS;
        const imgNames = Object.keys(entries).filter(
            n => entries[n].kind === 'file' && kinds.some(e => n.toLowerCase().endsWith(e))
        );

        if (!imgNames.length) return;

        // Pre-build item data objects (needed by both addItems and updateItem).
        const itemDatas = imgNames.map(name => ({
            getName:     () => name,
            imageHandle: entries[name],
        }));

        // 1. Show all items immediately with a loading placeholder so the
        //    folder appears populated without waiting for any file I/O.
        mSelector.addItems(itemDatas.map(data => ({ tmb: LOADING_THUMB, data })));

        // 2. Load thumbnails in parallel; each updates its cell as soon as
        //    it is ready. A stale-guard skips updates if another listing
        //    began while loading was in progress.
        const listing = mListing;
        await Promise.all(imgNames.map(async (name, i) => {
            try {
                const tmb = await fileHandleToDataUrl(entries[name]);
                if (listing !== mListing) return;
                mSelector.updateItem({ tmb, data: itemDatas[i] });
            } catch (e) {
                console.warn(`${MYNAME}: could not load thumbnail for '${name}'`, e);
            }
        }));
    }

    // ── Uploaded files group (native picker & drag-and-drop) ──────────────────

    function getAcceptString() {
        if (filter === 'json') return '.json,.bin,.png';
        if (filter === 'image') {
            const kinds = mExtensions ?? IMAGE_EXTENSIONS;
            return kinds.join(',');
        }
        return '';
    }

    function getMatchingUploadedImages() {
        const out = [];
        for (const file of mUploadedImages.values()) {
            if (matchesImageFile(file, mExtensions, IMAGE_EXTENSIONS)) {
                out.push(file);
            }
        }
        out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        return out;
    }

    function countUploadedItems() {
        if (filter === 'json')  return buildUploadedJsonEntries(mUploadedJsonRaw).length;
        if (filter === 'image') return getMatchingUploadedImages().length;
        return 0;
    }

    function hasUploadedItems() {
        return countUploadedItems() > 0;
    }

    function syncHeadersAndEmptyState() {
        const hasUploaded = hasUploadedItems();
        const pathStr = currentPath();
        if (mDirHandle) {
            mSelector.setTitle(mTitle ? `${mTitle}: ${pathStr}` : pathStr);
            mSelector.setMainHeader(hasUploaded ? pathStr : null);
            mSelector.setEmptyState(null);
        } else if (hasUploaded) {
            mSelector.setTitle(mTitle ? `${mTitle}: ${UPLOADED_GROUP_ID}` : UPLOADED_GROUP_ID);
            mSelector.setMainHeader(null);
            mSelector.setEmptyState(null);
        } else {
            mSelector.setTitle(mTitle);
            mSelector.setMainHeader(null);
            if (filter !== 'folder') {
                mSelector.setEmptyState(
                    'Drop files here or click Add files\u2026',
                    'Add files\u2026',
                    () => addFilesFromPicker({ show: true })
                );
            } else {
                mSelector.setEmptyState(null);
            }
        }
    }

    async function renderUploadedGroup({ expand = false } = {}) {
        const seq = ++mUploadRenderSeq;

        if (filter === 'json') {
            const entries = buildUploadedJsonEntries(mUploadedJsonRaw);
            if (!entries.length) {
                mSelector.removeGroup(UPLOADED_GROUP_ID);
                syncHeadersAndEmptyState();
                return;
            }
            const thumbs = await Promise.all(entries.map(async (entry) => {
                if (!entry.tmbFile) return DEFAULT_THUMB;
                try {
                    return await fileToDataUrl(entry.tmbFile);
                } catch (e) {
                    console.warn(`${MYNAME}: could not read uploaded thumbnail for '${entry.baseName}'`, e);
                    return DEFAULT_THUMB;
                }
            }));
            if (seq !== mUploadRenderSeq) return;

            const items = entries.map((entry, i) => ({
                tmb: thumbs[i],
                data: {
                    getName:    () => entry.baseName,
                    jsonHandle: makeVirtualFileHandle(entry.jsonFile),
                    binHandle:  entry.binFile ? makeVirtualFileHandle(entry.binFile) : null,
                    tmbHandle:  entry.tmbFile ? makeVirtualFileHandle(entry.tmbFile) : null,
                    isUploaded: true,
                },
            }));

            mSelector.setGroup(UPLOADED_GROUP_ID, {
                title:   UPLOADED_GROUP_ID,
                items,
                expand,
                onAdd:   () => addFilesFromPicker({ show: true }),
                onClear: clearUploadedFiles,
            });
            syncHeadersAndEmptyState();
            return;
        }

        if (filter === 'image') {
            const files = getMatchingUploadedImages();
            if (!files.length) {
                mSelector.removeGroup(UPLOADED_GROUP_ID);
                syncHeadersAndEmptyState();
                return;
            }
            const itemDatas = files.map(file => ({
                getName:     () => file.name,
                imageHandle: makeVirtualFileHandle(file),
                isUploaded:  true,
            }));

            mSelector.setGroup(UPLOADED_GROUP_ID, {
                title:   UPLOADED_GROUP_ID,
                items:   itemDatas.map(data => ({ tmb: LOADING_THUMB, data })),
                expand,
                onAdd:   () => addFilesFromPicker({ show: true }),
                onClear: clearUploadedFiles,
            });
            syncHeadersAndEmptyState();

            await Promise.all(files.map(async (file, i) => {
                try {
                    const tmb = await fileToDataUrl(file);
                    if (seq !== mUploadRenderSeq) return;
                    mSelector.updateGroupItem(UPLOADED_GROUP_ID, { tmb, data: itemDatas[i] });
                } catch (e) {
                    console.warn(`${MYNAME}: could not load uploaded thumbnail for '${file.name}'`, e);
                }
            }));
        }
    }

    function removeUploadedItem(itemData) {
        if (!itemData || !itemData.isUploaded) return;
        const key = itemData.getName().toLowerCase();
        if (filter === 'json') {
            mUploadedJsonRaw.delete(key + '.json');
            mUploadedJsonRaw.delete(key + '.json.png');
            mUploadedJsonRaw.delete(key + '.json.bin');
        } else if (filter === 'image') {
            mUploadedImages.delete(key);
        }
        renderUploadedGroup();
    }

    function clearUploadedFiles() {
        if (filter === 'json') {
            mUploadedJsonRaw.clear();
        } else if (filter === 'image') {
            if (mExtensions) {
                for (const [k, file] of Array.from(mUploadedImages.entries())) {
                    if (matchesImageFile(file, mExtensions, IMAGE_EXTENSIONS)) {
                        mUploadedImages.delete(k);
                    }
                }
            } else {
                mUploadedImages.clear();
            }
        }
        renderUploadedGroup();
    }

    /**
     * Ingest raw browser File objects (from native picker or desktop drag-and-drop)
     * into the 'uploaded' group and optionally reveal/raise the dialog.
     * @param {Iterable<File>} fileList
     * @param {object} [opts]
     * @param {boolean} [opts.show=true]
     * @returns {Promise<{ addedCount: number, skippedNames: string[] }>}
     */
    async function addUploadedFiles(fileList, { show = true } = {}) {
        const files = Array.from(fileList || []).filter(Boolean);
        if (!files.length || filter === 'folder') {
            return { addedCount: 0, skippedNames: [] };
        }

        if (filter === 'json') {
            const res = mergeUploadedJsonFiles(mUploadedJsonRaw, files);
            const addedCount = res.affectedBases.length;
            if (addedCount > 0) {
                await renderUploadedGroup({ expand: true });
                if (show) mSelector.setVisible(true);
            } else if (res.pendingCompanions.length > 0 && res.skippedNames.length === 0) {
                showWarningBanner(
                    'Companion file stored. Also select or drop the matching .json document file.',
                    6000
                );
            } else {
                const sample = res.skippedNames.slice(0, 3).join(', ')
                    + (res.skippedNames.length > 3 ? ', \u2026' : '');
                showWarningBanner(
                    `No .json document files found${sample ? ` (ignored: ${sample})` : ''}.`,
                    6000
                );
            }
            return { addedCount, skippedNames: res.skippedNames };
        }

        if (filter === 'image') {
            let addedCount = 0;
            const skippedNames = [];
            for (const file of files) {
                if (matchesImageFile(file, mExtensions, IMAGE_EXTENSIONS)) {
                    mUploadedImages.set(file.name.toLowerCase(), file);
                    addedCount++;
                } else if (matchesImageFile(file, null, IMAGE_EXTENSIONS)) {
                    // Valid image, just filtered out by current mExtensions (e.g. .svg-only)
                    mUploadedImages.set(file.name.toLowerCase(), file);
                    skippedNames.push(file.name);
                } else {
                    skippedNames.push(file.name);
                }
            }
            if (addedCount > 0) {
                await renderUploadedGroup({ expand: true });
                if (show) mSelector.setVisible(true);
            } else {
                const expected = (mExtensions ?? IMAGE_EXTENSIONS).join(', ');
                showWarningBanner(`No matching image files found (expected: ${expected}).`, 6000);
            }
            return { addedCount, skippedNames };
        }

        return { addedCount: 0, skippedNames: [] };
    }

    /**
     * Open the native multi-file selection dialog and merge selected files into
     * the 'uploaded' group. Invokes pickLocalFiles synchronously so Firefox/Safari
     * preserve user activation.
     */
    function addFilesFromPicker({ show = true } = {}) {
        if (filter === 'folder') return Promise.resolve({ addedCount: 0, skippedNames: [] });
        const pickPromise = pickLocalFiles({ accept: getAcceptString(), multiple: true });
        return pickPromise.then((files) => {
            if (!files.length) return { addedCount: 0, skippedNames: [] };
            return addUploadedFiles(files, { show });
        });
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    function fileToDataUrl(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload  = e => resolve(e.target.result);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    async function fileHandleToDataUrl(fileHandle) {
        const file = await fileHandle.getFile();
        return fileToDataUrl(file);
    }

    /**
     * The full breadcrumb path of the current folder as a string
     * (e.g. "presets / chapter1 / scenes"), or null if no folder is open.
     */
    function currentPath() {
        if (!mDirHandle) return null;
        return [...mParentStack, mDirHandle].map(h => h.name).join(' / ');
    }

    // ── Public API ────────────────────────────────────────────────────────────

    /**
     * After the root handle is restored, try to return to the last subfolder
     * the user was browsing.  Uses rootHandle.resolve(subHandle) to get the
     * relative path, then re-walks it with getDirectoryHandle() to produce
     * fresh handles derived from the root we already have permission for.
     */
    async function restoreLastSubfolder() {
        try {
            const subHandle = await loadHandleFromIDB(mSubKey);
            if (!subHandle) return;  // no subfolder persisted

            // resolve() returns null when subHandle is not within mRootHandle,
            // or [] when subHandle IS the root.
            const relative = await mRootHandle.resolve(subHandle);
            if (!relative || relative.length === 0) return;  // stay at root

            // Walk the path, rebuilding the parent stack with fresh handles.
            let current = mRootHandle;
            mParentStack = [];
            for (let i = 0; i < relative.length - 1; i++) {
                mParentStack.push(current);
                current = await current.getDirectoryHandle(relative[i]);
            }
            mParentStack.push(current);
            mDirHandle = await current.getDirectoryHandle(relative[relative.length - 1]);

        } catch (e) {
            // Subfolder may have been deleted or renamed — silently fall back to root.
            mParentStack = [];
            mDirHandle   = mRootHandle;
        }
    }

    /**
     * Resolve path to a target handle relative to root, and walk the directories
     * to populate mParentStack and set mDirHandle to targetHandle.
     */
    async function navigateToHandle(targetHandle) {
        if (!targetHandle || !mRootHandle) return;
        try {
            const relative = await mRootHandle.resolve(targetHandle);
            if (relative === null) return; // not inside root
            if (relative.length === 0) {
                mDirHandle = mRootHandle;
                mParentStack = [];
                return;
            }
            let current = mRootHandle;
            mParentStack = [];
            for (let i = 0; i < relative.length - 1; i++) {
                mParentStack.push(current);
                current = await current.getDirectoryHandle(relative[i]);
            }
            mParentStack.push(current);
            mDirHandle = await current.getDirectoryHandle(relative[relative.length - 1]);
        } catch (e) {
            if (DEBUG) console.warn(`${MYNAME}: navigateToHandle failed`, e);
        }
    }

    /**
     * Adopt a new root of permitted folders and persist it under this
     * dialog's key, then navigate to startHandle (a folder inside the new
     * root) or stay at the root. Called when FolderPickerDialog re-rooted —
     * whether it was opened from here or from Save As / Export Image (the
     * root change propagates, so there is one root everywhere).
     */
    async function adoptRoot(rootHandle, startHandle = null) {
        if (!rootHandle) return;
        mRootHandle  = rootHandle;
        mDirHandle   = rootHandle;
        mParentStack = [];
        await saveHandleToIDB(mHandleKey, rootHandle);
        if (startHandle) {
            await navigateToHandle(startHandle);
        }
        await populateFromFolder(mDirHandle);  // persists last-subfolder too
    }

    /**
     * Show the dialog.
     * @param {object} [showOpts]
     * @param {FileSystemDirectoryHandle} [showOpts.rootHandle]
     *   When provided, the dialog starts from this folder (IDB bypassed) and
     *   navigation is constrained within it (no '..' above root).
     * @param {FileSystemDirectoryHandle} [showOpts.startHandle]
     *   When provided, the dialog will try to navigate to this folder on open.
     * @param {string} [showOpts.title]
     *   The title from now on.
     * @param {string[]|null} [showOpts.extensions]
     *   The image kinds listed from now on (null: all of them).
     */
    async function show(showOpts = {}) {
        if (showOpts.title) mTitle = showOpts.title;
        let extensionsChanged = false;
        if (showOpts.extensions !== undefined && String(showOpts.extensions) !== String(mExtensions)) {
            mExtensions       = showOpts.extensions;
            mPopulatedHandle  = null;   // the folder is listed anew
            extensionsChanged = true;
        }

        if (showOpts.rootHandle) {
            // Caller supplies a root — bypass IDB, reset to that folder;
            // navigation is constrained within it (no hamburger menu shown).
            mConstrained = true;
            mRootHandle  = showOpts.rootHandle;
            mDirHandle   = showOpts.rootHandle;
            mParentStack = [];
            mHamburger.style.display = 'none';  // no root change in constrained mode
            if (showOpts.startHandle) {
                await navigateToHandle(showOpts.startHandle);
            }
            await populateFromFolder(mDirHandle);
            mSelector.setVisible(true);
            return;
        }

        mConstrained = false;
        mHamburger.style.display = '';  // show hamburger in free-navigation mode

        // When folder selection is not available (Firefox, Safari, mobile, non-HTTPS,
        // embedded frame): avoid showing an empty dialog or unsupported warning.
        // Show existing uploaded files if any, otherwise open the native multi-file
        // picker synchronously within the user gesture.
        if (!supportsDirectoryPicker()) {
            if (filter === 'folder') {
                const msg = (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function')
                    ? 'Folder selection is unavailable inside an embedded frame. Open in a new tab to pick a local folder.'
                    : 'Folder selection is not supported in this browser or non-HTTPS page.';
                console.warn(`${MYNAME}:`, msg);
                showWarningBanner(msg, 8000);
                return;
            }
            if (hasUploadedItems()) {
                if (extensionsChanged) await renderUploadedGroup();
                else syncHeadersAndEmptyState();
                mSelector.setVisible(true);
                return;
            }
            if (typeof navigator !== 'undefined' && navigator.userActivation && !navigator.userActivation.isActive) {
                return;
            }
            await addFilesFromPicker({ show: true });
            return;
        }

        if (extensionsChanged && hasUploadedItems()) {
            await renderUploadedGroup();
        }

        if (!mRootHandle) {
            // If uploaded files are already present (e.g. dropped before picking a folder),
            // display them without forcing the OS directory picker.
            if (hasUploadedItems()) {
                syncHeadersAndEmptyState();
                mSelector.setVisible(true);
                return;
            }
            // First open: try to restore the root folder from IDB
            const restored = await restoreHandle(mHandleKey);
            if (restored) {
                mRootHandle  = restored;
                mDirHandle   = restored;
                mParentStack = [];
                // Then try to restore the last subfolder within that root
                await restoreLastSubfolder();
            } else {
                const picked = await selectFolder();
                // Only reveal the window if the user actually chose a folder.
                if (picked) mSelector.setVisible(true);
                return;
            }
        }

        if (showOpts.startHandle) {
            await navigateToHandle(showOpts.startHandle);
        }

        if (mDirHandle !== mPopulatedHandle) {
            await populateFromFolder(mDirHandle);
        } else {
            syncHeadersAndEmptyState();
        }
        mSelector.setVisible(true);
    }

    /**
     * Trigger the OS directory picker to (re-)select the root folder.
     * The chosen handle is persisted to IndexedDB for future sessions.
     * @returns {Promise<boolean>} true if a folder was selected
     */
    async function selectFolder() {
        if (!supportsDirectoryPicker()) {
            if (filter !== 'folder') {
                const res = await addFilesFromPicker({ show: true });
                return res.addedCount > 0;
            }
            const msg = (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function')
                ? 'Folder selection is unavailable inside an embedded frame. Open in a new tab to pick a local folder.'
                : 'Folder selection is not supported in this browser or non-HTTPS page.';
            console.warn(`${MYNAME}:`, msg);
            showWarningBanner(msg, 8000);
            return false;
        }
        try {
            mDirHandle   = await window.showDirectoryPicker(directoryPickerOptions(pickerId));
            mRootHandle  = mDirHandle;  // track root for getRootHandle()
            mParentStack = [];
            await saveHandleToIDB(mHandleKey, mDirHandle);  // persist root for next session
            saveHandleToIDB(mSubKey, mDirHandle);            // reset last subfolder to root
            await populateFromFolder(mDirHandle);
            return true;
        } catch (e) {
            if (e.name !== 'AbortError') {
                console.error(`${MYNAME}: folder picker failed`, e);
                showWarningBanner(`Could not open a folder: ${e.message}`);
            }
            return false;
        }
    }

    /**
     * Restore root + last subfolder from IDB **without showing the dialog UI**.
     * Useful when a caller needs getRootHandle() / getWriteHandle() before the
     * user has ever opened the Files… dialog.
     * Safe to call repeatedly — returns immediately if state is already loaded.
     * @returns {Promise<FileSystemDirectoryHandle|null>} the root handle, or null
     */
    async function loadRootHandle() {
        if (mRootHandle) return mRootHandle;  // already initialised

        const restored = await restoreHandle(mHandleKey);
        if (restored) {
            mRootHandle  = restored;
            mDirHandle   = restored;
            mParentStack = [];
            await restoreLastSubfolder();  // sets mDirHandle to last visited subfolder
        }
        return mRootHandle ?? null;
    }

    /**
     * Refresh the current folder view without changing the directory.
     * If name and folderHandle are specified, checks if the folder matches the
     * currently displayed folder. If so, updates or appends the single item's
     * thumbnail without full folder refilling. Otherwise, does a full refresh.
     */
    async function reload(name = null, folderHandle = null) {
        if (!mDirHandle) return;

        if (!name || !folderHandle) {
            await populateFromFolder(mDirHandle);
            return;
        }

        let isSame = false;
        try {
            isSame = await mDirHandle.isSameEntry(folderHandle);
        } catch (e) {
            if (DEBUG) console.warn(`${MYNAME}: isSameEntry check failed`, e);
        }

        if (!isSame) {
            // Saved in a different folder, ignore this event
            return;
        }

        // Saved in the currently displayed folder!
        let jsonHandle = null;
        let tmbHandle = null;
        let binHandle = null;

        try {
            jsonHandle = await folderHandle.getFileHandle(name + '.json');
        } catch (e) {
            // JSON file doesn't exist, ignore
            return;
        }

        try {
            tmbHandle = await folderHandle.getFileHandle(name + '.json.png');
        } catch (e) {}

        try {
            binHandle = await folderHandle.getFileHandle(name + '.json.bin');
        } catch (e) {}

        const tmb = tmbHandle
            ? await fileHandleToDataUrl(tmbHandle)
            : DEFAULT_THUMB;

        const itemData = {
            getName:    () => name,
            jsonHandle,
            binHandle,
            tmbHandle,
        };

        const existing = mSelector.findItem(itemData, true);
        if (existing) {
            mSelector.updateItem({ tmb, data: itemData });
        } else {
            mSelector.addItems([{ tmb, data: itemData }]);
        }
    }

    return {
        /** Show the dialog. Accepts optional { rootHandle } to bypass IDB and constrain navigation. */
        show,
        /** Programmatically show or hide. */
        setVisible: (v) => mSelector.setVisible(v),
        /** Is the dialog shown. */
        isVisible:  () => mSelector.isVisible(),
        /** The internal window it lives in. */
        getWindow:  () => mSelector.getWindow(),
        /** Re-open the OS folder picker (or native file picker when folders are unsupported). */
        selectFolder,
        /** Open the native multi-file picker and add chosen files to the 'uploaded' group. */
        addFilesFromPicker,
        /** Add raw File objects (e.g. from desktop drag-and-drop) to the 'uploaded' group. */
        addUploadedFiles,
        /** Adopt (and persist) a new root picked in FolderPickerDialog. */
        adoptRoot,
        /** Refresh the current folder listing. */
        reload,
        /**
         * Restore root + last subfolder from IDB without showing the UI.
         * Returns the root handle (or null if none stored).
         */
        loadRootHandle,
        /** Returns the currently displayed FileSystemDirectoryHandle (or null). */
        getWriteHandle: () => mDirHandle,
        /** Returns the top-most folder handle (set when the user picks via OS picker). */
        getRootHandle:  () => mRootHandle,
        /**
         * Returns the full breadcrumb path of the current folder as a string
         * (e.g. "presets / chapter1 / scenes"), or null if no folder is open.
         */
        getWriteHandlePath: currentPath,
    };

} // createFileSelectionDialog
