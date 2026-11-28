/**
 * ExportImageDialog.js
 *
 * Compact floating InternalWindow for exporting canvas images with custom resolution.
 * Groups related parameters onto shared lines (Name + Format, Folder + Change…,
 * Width × Height + Keep aspect, View + Marks, Cancel + Export).
 *
 *   const dlg = createExportImageDialog({ storageId: 'exportImageDialog' });
 *   dlg.show({
 *       suggestedName:   'my-image',
 *       suggestedWidth:  1920,
 *       suggestedHeight: 1080,
 *       suggestedHandle: folderHandle,   // FileSystemDirectoryHandle or null
 *       gpuSide:  8192,                  // the largest side the GPU draws, optional
 *       documentAspect: 0.75,            // the document frame's height / width, with options.views
 *       onSave:   (name, folderHandle, width, height, format, { marks, view }) => { ... },
 *       onCancel: () => { ... },
 *   });
 *
 * options.marks (a label, or true for 'Handles and marks') adds a toggle,
 * off by default and remembered, whose value onSave gets as `marks`: the
 * app draws its editing marks into the image or leaves them out.
 *
 * options.storageId keeps the window's place and width, the folder last
 * exported to and the choices; options.pickerId goes to the folder picker
 * behind Change… (FolderPickerDialog): an app passes its own of both.
 *
 * options.views adds a View choice, remembered, whose value onSave gets as
 * `view`: 'document' (the document's frame, as saved with it) or 'current'
 * (the view on screen, scaled). Without it `view` is 'current'.
 *
 * 'Keep aspect' (on by default, remembered like the format) ties width and
 * height to an aspect ratio: in the current view the suggested size's,
 * turned off and on again the size shown then; in the document view the
 * frame's (show's documentAspect), the height from the width. A size beyond
 * the format's limits (ImageSize.js) is refused with the reason under the
 * fields.
 */

import {
    createInternalWindow,
    createFolderPickerDialog,
    createNumberField,
    imageSizeError,
    lockedImageSize,
    showWarningBanner,
    supportsDirectoryPicker,
    sanitizeFileName,
} from './modules.js';

const MYNAME      = 'ExportImageDialog';
const IDB_NAME    = 'ExportImageDialog';
const IDB_VERSION = 1;
const IDB_STORE   = 'handles';
const BROWSER_DOWNLOAD_LABEL = 'Browser Downloads';
const STYLE_ID    = 'export-image-dialog-style';

const DIALOG_CSS = `
.expdlg {
    padding: 8px 10px 9px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    box-sizing: border-box;
    font-family: var(--font-sans, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
    font-size: 12px;
    color: var(--text-primary, #181c22);
    user-select: none;
    text-shadow: none;
}
.expdlg__row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
}
.expdlg__row--wrap {
    flex-wrap: wrap;
}
.expdlg__lbl {
    flex: 0 0 42px;
    font-size: 12px;
    color: var(--text-secondary, #4a525e);
    white-space: nowrap;
}
.expdlg__input,
.expdlg__select {
    height: 24px;
    min-width: 0;
    padding: 2px 6px;
    box-sizing: border-box;
    font-family: inherit;
    font-size: 12px;
    color: var(--text-primary, #181c22);
    background: var(--bg-input, #eceef2);
    border: 1px solid var(--border-input, #9aa3b0);
    border-radius: var(--radius-sm, 4px);
    outline: none;
}
.expdlg__input:focus,
.expdlg__select:focus {
    border-color: var(--accent, #0969da);
    box-shadow: 0 0 0 1px var(--accent, #0969da);
}
.expdlg__input--err {
    border-color: var(--danger, #c42b1c) !important;
    box-shadow: 0 0 0 1px var(--danger, #c42b1c) !important;
}
.expdlg__input--grow {
    flex: 1 1 80px;
}
.expdlg__input--ro {
    cursor: default;
    color: var(--text-secondary, #4a525e);
}
.expdlg .expdlg__num {
    flex: 1 1 64px;
    min-width: 60px;
    max-width: 92px;
    height: 24px;
}
.expdlg .expdlg__num .number-field__input {
    border-radius: var(--radius-sm, 4px);
    padding-left: 6px;
    font-size: 12px;
    outline: none;
}
.expdlg .expdlg__num .number-field__input:focus {
    border-color: var(--accent, #0969da);
    box-shadow: 0 0 0 1px var(--accent, #0969da);
}
.expdlg__select--fmt {
    flex: 0 0 auto;
    width: 68px;
}
.expdlg__select--view {
    flex: 0 1 104px;
}
.expdlg__times {
    flex: 0 0 auto;
    color: var(--text-muted, #687280);
    font-size: 12px;
    line-height: 1;
}
.expdlg__check {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
    font-size: 12px;
    color: var(--text-primary, #181c22);
    cursor: pointer;
    white-space: nowrap;
    flex: 0 1 auto;
    min-width: 0;
}
.expdlg__check--start {
    margin-left: 0;
}
.expdlg__check input {
    margin: 0;
    accent-color: var(--accent, #0969da);
    cursor: pointer;
}
.expdlg__msg {
    font-size: 11px;
    line-height: 1.3;
    color: var(--text-muted, #687280);
    white-space: normal;
}
.expdlg__msg--err {
    color: var(--ui-attention-color, #d9730d);
}
.expdlg__actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
    padding-top: 5px;
    margin-top: 1px;
    border-top: 1px solid var(--border-subtle, rgba(24, 28, 34, 0.12));
}
.expdlg__btn {
    height: 24px;
    padding: 0 10px;
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    border-radius: var(--radius-sm, 4px);
    border: 1px solid var(--border-strong, rgba(24, 28, 34, 0.26));
    background: var(--bg-elevated, #ffffff);
    color: var(--text-primary, #181c22);
    cursor: pointer;
    white-space: nowrap;
    flex: 0 0 auto;
}
.expdlg__btn:hover {
    background: var(--bg-hover, #e8ecf1);
}
.expdlg__btn--primary {
    background: var(--accent, #0969da);
    border-color: var(--accent, #0969da);
    color: var(--text-inverse, #ffffff);
    font-weight: 600;
    padding: 0 14px;
}
.expdlg__btn--primary:hover {
    background: var(--accent-hover, #0550ae);
    border-color: var(--accent-hover, #0550ae);
}
@media (pointer: coarse) {
    .expdlg__input,
    .expdlg__select,
    .expdlg__btn,
    .expdlg .expdlg__num {
        height: 30px;
        font-size: 13px;
    }
    .expdlg .expdlg__num .number-field__input {
        font-size: 13px;
    }
    .expdlg__check {
        min-height: 28px;
    }
}
`;

function ensureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = DIALOG_CSS;
    document.head.appendChild(style);
}

// ── IndexedDB helpers ─────────────────────────────────────────────────────────

function openHandleDB() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = e => e.target.result.createObjectStore(IDB_STORE);
        req.onsuccess       = e => resolve(e.target.result);
        req.onerror         = e => reject(e.target.error);
    });
}

async function saveHandleToIDB(key, handle) {
    try {
        const db = await openHandleDB();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(IDB_STORE, 'readwrite');
            tx.objectStore(IDB_STORE).put(handle, key);
            tx.oncomplete = resolve;
            tx.onerror    = e => reject(e.target.error);
        });
    } catch (e) {
        console.warn(`${MYNAME}: could not save handle to IDB`, e);
    }
}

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

// ── createExportImageDialog ───────────────────────────────────────────────────

export function createExportImageDialog(options = {}) {

    ensureStyles();

    const storageId = options.storageId ?? 'exportImageDialog';
    const marksLabel = (options.marks === true) ? 'Handles and marks' : (options.marks || null);
    const hasViews  = !!options.views;
    const idbKey    = storageId + '_folder';

    let mFolderHandle = null;
    let mOnSave       = null;
    let mOnCancel     = null;
    let mOnRootChange = null;  // (root, folder) => void — picker re-rooted; propagate
    let mRootHandle   = null;  // top-most folder: constrains the folder picker navigation
    let mFolderPicker = null;  // lazily-created FolderPickerDialog
    let mAspect       = 1;     // width / height kept while 'Keep aspect' is on
    let mCurrentAspect = 1;    // width / height of the current view's size (the suggested one, or taken)
    let mDocAspect    = null;  // the document frame's height / width (show's documentAspect)
    let mGpuSide      = Infinity;
    let mSizing       = false; // a side being set from the other one
    let mExporting    = false; // guards async permission check during Export click

    // ── Values ────────────────────────────────────────────────────────────────

    const mValues = {
        name: '',
        folder: BROWSER_DOWNLOAD_LABEL,
        imgFormat: 'PNG',
        width: 800,
        height: 600,
        lockAspect: true,
        marks: false,
        view: 'document',
    };

    // ── InternalWindow ────────────────────────────────────────────────────────

    const mWindow = createInternalWindow({
        width:        '360px',
        height:       '210px',
        left:         '200px',
        top:          '150px',
        minWidth:     280,
        title:        'Export Image',
        role:         'dialog',   // transient: Escape closes it
        canClose:     true,
        canResize:    true,
        resizeHeight: false,      // owner fits height to compact content
        storageId,
        onResize: () => {
            if (mWindow && mWindow.isVisible()) fitHeight();
        },
    });
    mWindow.setVisible(false);
    mWindow.button.onclick = (e) => {
        e.preventDefault();
        onCancelClick();
    };

    const interior = mWindow.interior;
    interior.style.padding = '0';
    interior.style.boxSizing = 'border-box';
    interior.style.backgroundColor = 'var(--bg-panel, #f9f9f9)';
    interior.style.overflowX = 'hidden';
    interior.style.overflowY = 'auto';

    // ── Compact Multi-Parameter Form ──────────────────────────────────────────

    const form = document.createElement('div');
    form.className = 'expdlg';
    interior.appendChild(form);

    function makeRow(wrap = false) {
        const row = document.createElement('div');
        row.className = wrap ? 'expdlg__row expdlg__row--wrap' : 'expdlg__row';
        return row;
    }

    function makeLabel(text, htmlFor = null) {
        const lbl = document.createElement('label');
        lbl.className = 'expdlg__lbl';
        lbl.textContent = text;
        if (htmlFor) lbl.htmlFor = htmlFor;
        return lbl;
    }

    function makeSelect(choices, cls, ariaLabel, title) {
        const sel = document.createElement('select');
        sel.className = `expdlg__select ${cls}`;
        sel.setAttribute('aria-label', ariaLabel);
        if (title) sel.title = title;
        for (const ch of choices) {
            const opt = document.createElement('option');
            opt.value = ch;
            opt.textContent = ch;
            sel.appendChild(opt);
        }
        return sel;
    }

    const uid = storageId + '_' + Math.random().toString(36).slice(2, 7);

    // Row 1: Name + Format
    const nameRow = makeRow();
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = `${uid}_name`;
    nameInput.className = 'expdlg__input expdlg__input--grow';
    nameInput.setAttribute('aria-label', 'Name');
    nameInput.placeholder = 'Image name';

    const formatSelect = makeSelect(['PNG', 'JPG', 'WEBP', 'TIFF'], 'expdlg__select--fmt', 'Format', 'Image format');
    nameRow.append(makeLabel('Name', nameInput.id), nameInput, formatSelect);
    form.appendChild(nameRow);

    // Row 2: Folder + Change… button
    const folderRow = makeRow();
    const folderInput = document.createElement('input');
    folderInput.type = 'text';
    folderInput.id = `${uid}_folder`;
    folderInput.className = 'expdlg__input expdlg__input--grow expdlg__input--ro';
    folderInput.readOnly = true;
    folderInput.value = BROWSER_DOWNLOAD_LABEL;
    folderInput.title = BROWSER_DOWNLOAD_LABEL;
    folderInput.setAttribute('aria-label', 'Folder');

    const changeFolderBtn = document.createElement('button');
    changeFolderBtn.type = 'button';
    changeFolderBtn.className = 'expdlg__btn';
    changeFolderBtn.textContent = 'Change…';
    changeFolderBtn.title = 'Optional: pick a local folder (by default, images download via browser)';

    folderRow.append(makeLabel('Folder', folderInput.id), folderInput, changeFolderBtn);
    form.appendChild(folderRow);

    // Row 3: Size (Width × Height) + Keep aspect — digit-stepping NumberField controls
    const sizeRow = makeRow(true);
    const widthField = createNumberField({
        get: () => mValues.width,
        set: (v) => {
            mValues.width = v;
            setInputError(widthField.input, false);
            onSideChange('width');
        },
        min: 1,
        step: 1,
        integer: true,
        title: 'Width (pixels)',
        ariaLabel: 'Width',
    });
    widthField.el.classList.add('expdlg__num');
    widthField.el.style.width = '';
    const widthInput = widthField.input;
    widthInput.id = `${uid}_width`;
    widthInput.inputMode = 'numeric';

    const timesSpan = document.createElement('span');
    timesSpan.className = 'expdlg__times';
    timesSpan.textContent = '×';
    timesSpan.setAttribute('aria-hidden', 'true');

    const heightField = createNumberField({
        get: () => mValues.height,
        set: (v) => {
            mValues.height = v;
            setInputError(heightField.input, false);
            onSideChange('height');
        },
        min: 1,
        step: 1,
        integer: true,
        title: 'Height (pixels)',
        ariaLabel: 'Height',
    });
    heightField.el.classList.add('expdlg__num');
    heightField.el.style.width = '';
    const heightInput = heightField.input;
    heightInput.id = `${uid}_height`;
    heightInput.inputMode = 'numeric';

    const lockWrap = document.createElement('label');
    lockWrap.className = 'expdlg__check';
    lockWrap.title = 'Keep aspect ratio when editing width or height';
    const lockInput = document.createElement('input');
    lockInput.type = 'checkbox';
    lockInput.checked = true;
    const lockText = document.createElement('span');
    lockText.textContent = 'Keep aspect';
    lockWrap.append(lockInput, lockText);

    sizeRow.append(makeLabel('Size', widthInput.id), widthField.el, timesSpan, heightField.el, lockWrap);
    form.appendChild(sizeRow);

    // Row 4 (optional): View + Handles and marks
    let optsRow = null;
    let viewLabel = null;
    let viewSelect = null;
    let marksInput = null;
    let marksWrap = null;

    if (hasViews || marksLabel) {
        optsRow = makeRow(true);
        if (hasViews) {
            viewSelect = makeSelect(['document', 'current'], 'expdlg__select--view', 'View', 'Export the document frame or the current screen view');
            viewSelect.id = `${uid}_view`;
            viewLabel = makeLabel('View', viewSelect.id);
            optsRow.append(viewLabel, viewSelect);
        } else {
            // Align standalone checkbox with input column
            optsRow.appendChild(makeLabel(''));
        }
        if (marksLabel) {
            marksWrap = document.createElement('label');
            marksWrap.className = hasViews ? 'expdlg__check' : 'expdlg__check expdlg__check--start';
            marksInput = document.createElement('input');
            marksInput.type = 'checkbox';
            const marksText = document.createElement('span');
            marksText.textContent = marksLabel;
            marksWrap.append(marksInput, marksText);
            optsRow.appendChild(marksWrap);
        }
        form.appendChild(optsRow);
    }

    // Status / size-limit message
    const mMessage = document.createElement('div');
    mMessage.className = 'expdlg__msg';
    form.appendChild(mMessage);

    // Row 5: Cancel + Export actions
    const actionsRow = document.createElement('div');
    actionsRow.className = 'expdlg__actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'expdlg__btn';
    cancelBtn.textContent = 'Cancel';

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'expdlg__btn expdlg__btn--primary';
    exportBtn.textContent = 'Export';

    actionsRow.append(cancelBtn, exportBtn);
    form.appendChild(actionsRow);

    // ── Control wiring ────────────────────────────────────────────────────────

    function setInputError(el, hasError) {
        el.classList.toggle('expdlg__input--err', !!hasError);
    }

    function syncDisplays() {
        nameInput.value = mValues.name;
        formatSelect.value = mValues.imgFormat;
        widthField.update(true);
        heightField.update(true);
        lockInput.checked = !!mValues.lockAspect;
        if (viewSelect) viewSelect.value = mValues.view;
        if (marksInput) marksInput.checked = !!mValues.marks;
    }

    nameInput.addEventListener('input', () => {
        mValues.name = nameInput.value;
        setInputError(nameInput, false);
    });
    formatSelect.addEventListener('change', () => {
        mValues.imgFormat = formatSelect.value;
        showSizeCheck();
    });
    lockInput.addEventListener('change', () => {
        mValues.lockAspect = lockInput.checked;
        if (mValues.lockAspect) lockAspect(true);
        showSizeCheck();
    });
    if (viewSelect) {
        viewSelect.addEventListener('change', () => {
            mValues.view = viewSelect.value;
            onViewChange();
        });
    }
    if (marksInput) {
        marksInput.addEventListener('change', () => {
            mValues.marks = marksInput.checked;
        });
    }

    nameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            onExportClick();
        }
    });

    changeFolderBtn.addEventListener('click', onChangeFolderClick);
    exportBtn.addEventListener('click', onExportClick);
    cancelBtn.addEventListener('click', onCancelClick);

    // ── Helpers ───────────────────────────────────────────────────────────────

    function setFolder(handle, displayPath = null) {
        mFolderHandle = handle || null;
        const fullText = mFolderHandle
            ? (displayPath ?? mFolderHandle.name)
            : BROWSER_DOWNLOAD_LABEL;
        mValues.folder = fullText;
        folderInput.value = fullText;
        folderInput.title = fullText;
        setTimeout(() => {
            folderInput.scrollLeft = folderInput.scrollWidth;
        }, 0);
    }

    // the document's frame exported: the View choice, and a frame to export
    function isDocumentView() {
        return !!viewSelect && mValues.view === 'document' && mDocAspect > 0;
    }

    function takeAspect() {
        const w = mValues.width, h = mValues.height;
        if (w > 0 && h > 0) mAspect = w / h;
        if (!isDocumentView()) mCurrentAspect = mAspect;
    }

    //
    //  the aspect Keep aspect holds: the document view the frame's, the height
    //  following the width; the current view the size shown (taken: Keep aspect
    //  turned on) or the one it had (the view chosen again)
    //
    function lockAspect(taken) {
        if (isDocumentView()) {
            mAspect = 1 / mDocAspect;
            followSide('width');
        } else if (taken) {
            takeAspect();
        } else {
            mAspect = mCurrentAspect;
            followSide('width');
        }
    }

    // the View chosen: under Keep aspect the size takes the view's aspect
    function onViewChange() {
        if (mValues.lockAspect) lockAspect(false);
        showSizeCheck();
    }

    // the other side from the side changed, under the locked aspect
    function followSide(changed) {
        const value = mValues[changed];
        if (!Number.isFinite(value) || value <= 0) return;
        const size = lockedImageSize(changed, value, mAspect);
        const other = (changed === 'width') ? 'height' : 'width';
        mSizing = true;
        mValues[other] = size[other];
        ((other === 'width') ? widthField : heightField).update(true);
        mSizing = false;
    }

    // a side typed: the other follows under the locked aspect
    function onSideChange(changed) {
        if (mSizing) return;
        if (mValues.lockAspect) followSide(changed);
        showSizeCheck();
    }

    function sizeError() {
        return imageSizeError(mValues.width, mValues.height, mValues.imgFormat, mGpuSide);
    }

    // the reason a size is refused in the accent colour, else the format's limit
    function showSizeCheck() {
        const err = sizeError();
        setInputError(widthInput, !!err);
        setInputError(heightInput, !!err);
        mMessage.classList.toggle('expdlg__msg--err', !!err);
        if (err) {
            mMessage.textContent = err;
        } else {
            const w = mValues.width, h = mValues.height;
            const mp = (w * h / 1e6).toFixed(1);
            let what = 'the view as on screen, scaled.';
            if (isDocumentView()) {
                // the frame's shape within a pixel: the image is the frame
                what = (Math.abs(h - w * mDocAspect) < 1) ? "the document's frame."
                                                          : "the document's frame, whole, with more round it.";
            }
            mMessage.textContent = `${w} × ${h} px (${mp} MP), ${what}`;
        }
        if (mWindow.isVisible()) fitHeight();
        return err;
    }

    // fit the window height tightly to the compact form
    function fitHeight() {
        const h = form.offsetHeight;
        if (h > 0) mWindow.setInteriorSize(null, h);
    }

    // ── Event handlers ────────────────────────────────────────────────────────

    async function onChangeFolderClick() {
        if (!mFolderPicker) {
            mFolderPicker = createFolderPickerDialog({
                title: 'Select Folder',
                pickerId: options.pickerId,
            });
        }
        const result = await mFolderPicker.show(mRootHandle, mFolderHandle);
        if (result) {
            if (result.rootChanged) {
                mRootHandle = result.root;
                mOnRootChange?.(result.root, result.handle);
            }
            setFolder(result.handle, result.path);
        }
    }

    async function onExportClick() {
        if (mExporting) return;

        mValues.name = nameInput.value;
        const rawW = widthInput.value.trim();
        const rawH = heightInput.value.trim();
        mValues.width = /^\d+$/.test(rawW) ? parseInt(rawW, 10) : NaN;
        mValues.height = /^\d+$/.test(rawH) ? parseInt(rawH, 10) : NaN;

        const rawName = mValues.name.trim();
        const name = sanitizeFileName(rawName, '');
        const width = mValues.width;
        const height = mValues.height;

        let valid = true;

        setInputError(nameInput, false);
        setInputError(folderInput, false);
        setInputError(widthInput, false);
        setInputError(heightInput, false);

        if (!name) {
            setInputError(nameInput, true);
            nameInput.focus();
            valid = false;
        }
        if (isNaN(width) || width <= 0) {
            setInputError(widthInput, true);
            if (valid) widthInput.focus();
            valid = false;
        }
        if (isNaN(height) || height <= 0) {
            setInputError(heightInput, true);
            if (valid) heightInput.focus();
            valid = false;
        }
        if (valid && showSizeCheck()) {
            widthInput.focus();
            valid = false;
        }

        if (!valid) return;

        // Verify readwrite permission on any chosen folder while user activation is active;
        // when no folder is chosen (null), exportImage falls back to a standard browser download.
        let exportFolder = mFolderHandle;
        if (exportFolder) {
            mExporting = true;
            try {
                let perm = await exportFolder.queryPermission({ mode: 'readwrite' });
                if (perm !== 'granted') {
                    perm = await exportFolder.requestPermission({ mode: 'readwrite' });
                }
                if (perm !== 'granted') {
                    setFolder(null);
                    showWarningBanner(
                        'Folder write permission was not granted. Switched to Browser Downloads — click Export again, or choose another folder.',
                        9000
                    );
                    return;
                }
            } catch (e) {
                console.warn(`${MYNAME}: saved folder is no longer accessible`, e);
                setFolder(null);
                showWarningBanner(
                    'Saved folder is no longer accessible. Switched to Browser Downloads — click Export again, or choose another folder.',
                    9000
                );
                return;
            } finally {
                mExporting = false;
            }
        }

        if (name !== rawName) {
            mValues.name = name;
            nameInput.value = name;
        }

        mWindow.setVisible(false);
        if (exportFolder) {
            saveHandleToIDB(idbKey, exportFolder);
        }
        try {
            localStorage.setItem(storageId + '_format', mValues.imgFormat);
            localStorage.setItem(storageId + '_lockAspect', mValues.lockAspect ? '1' : '0');
            if (marksInput) localStorage.setItem(storageId + '_marks', mValues.marks ? '1' : '0');
            if (viewSelect) localStorage.setItem(storageId + '_view', mValues.view);
        } catch (e) { /* storage unavailable */ }
        if (mOnSave) mOnSave(name, exportFolder, width, height, mValues.imgFormat, {
            marks: !!(marksInput && mValues.marks),
            view: isDocumentView() ? 'document' : 'current',
        });
    }

    function onCancelClick() {
        mWindow.setVisible(false);
        if (mOnCancel) mOnCancel();
    }

    // ── Public API ────────────────────────────────────────────────────────────

    async function show({ suggestedName = '', suggestedWidth = 800, suggestedHeight = 600,
                          suggestedHandle = null, suggestedPath = null, gpuSide = Infinity,
                          documentAspect = null,
                          rootHandle = null, onSave, onCancel, onRootChange } = {}) {
        mGpuSide      = gpuSide;
        mDocAspect    = (Number.isFinite(documentAspect) && documentAspect > 0) ? documentAspect : null;
        mOnSave       = onSave   ?? null;
        mOnCancel     = onCancel ?? null;
        mOnRootChange = onRootChange ?? null;
        mRootHandle   = rootHandle ?? null;

        setInputError(nameInput, false);
        setInputError(folderInput, false);
        setInputError(widthInput, false);
        setInputError(heightInput, false);

        const canPickFolder = supportsDirectoryPicker();
        changeFolderBtn.style.display = canPickFolder ? '' : 'none';

        // Hide View controls if caller has no document frame aspect to choose from
        if (viewSelect && viewLabel) {
            const showView = mDocAspect > 0;
            viewSelect.style.display = showView ? '' : 'none';
            viewLabel.style.display  = showView ? '' : 'none';
            if (marksWrap) {
                marksWrap.classList.toggle('expdlg__check--start', !showView);
            }
            if (optsRow) {
                optsRow.style.display = (showView || marksWrap) ? '' : 'none';
            }
        }

        mValues.name = sanitizeFileName(suggestedName, 'image');
        mValues.width = suggestedWidth;
        mValues.height = suggestedHeight;
        try {
            mValues.imgFormat = localStorage.getItem(storageId + '_format') ?? 'PNG';
            mValues.lockAspect = localStorage.getItem(storageId + '_lockAspect') !== '0';
            mValues.marks = localStorage.getItem(storageId + '_marks') === '1';
            mValues.view = (localStorage.getItem(storageId + '_view') === 'current') ? 'current' : 'document';
        } catch (e) {
            mValues.imgFormat = 'PNG';
            mValues.lockAspect = true;
            mValues.marks = false;
            mValues.view = 'document';
        }
        // the suggested size's aspect is the current view's; the document view takes the frame's
        mAspect = mCurrentAspect = (suggestedWidth > 0 && suggestedHeight > 0) ? suggestedWidth / suggestedHeight : 1;
        if (mValues.lockAspect && isDocumentView()) lockAspect(false);

        syncDisplays();
        showSizeCheck();

        let folderHandle = null;
        let folderPath   = null;
        if (canPickFolder) {
            const saved = await loadHandleFromIDB(idbKey);
            if (saved) {
                try {
                    const perm = await saved.queryPermission({ mode: 'readwrite' });
                    if (perm !== 'denied') {
                        folderHandle = saved;
                    }
                } catch (e) {
                    console.warn(`${MYNAME}: ignoring stale folder handle from IDB`, e);
                }
            }
            if (!folderHandle && suggestedHandle) {
                folderHandle = suggestedHandle;
                folderPath   = suggestedPath || null;
            }
        }

        // If we don't have a path, but we do have rootHandle and folderHandle, resolve it!
        if (!folderPath && mRootHandle && folderHandle) {
            try {
                const relative = await mRootHandle.resolve(folderHandle);
                if (relative) {
                    folderPath = mRootHandle.name;
                    if (relative.length > 0) {
                        folderPath += ' / ' + relative.join(' / ');
                    }
                }
            } catch (e) {
                console.warn(`${MYNAME}: could not resolve initial folder path`, e);
            }
        }
        setFolder(folderHandle, folderPath);

        mWindow.setVisible(true);
        fitHeight();
        mWindow.clamp();
        setTimeout(() => {
            nameInput.focus();
            nameInput.select();
        }, 60);
    }

    return {
        show,
        setVisible: (v) => mWindow.setVisible(v),
    };

} // createExportImageDialog
