/**
 * testFileSelectionDialog.js
 *
 * Interactive test for createFileSelectionDialog.
 *
 * What it tests:
 *  - Folder selection via OS picker
 *  - JSON preset listing (filter: 'json') with .json.png thumbnails
 *  - Image listing (filter: 'image')
 *  - Subfolder navigation and '..' parent navigation (double click)
 *  - Right click on a file: rename..., move to..., delete; new folder...
 *  - Re-selecting a different folder
 *  - Reloading the current folder
 *  - onSelect callback output (double click on a file)
 */

import {
    createFileSelectionDialog,
    hasOsFiles,
    extractDroppedFiles,
} from '../../../lib/uilib/uilib.js';

// ── Log helper ────────────────────────────────────────────────────────────────

const logEl = document.getElementById('log');

function log(msg, cls = '') {
    const line = document.createElement('div');
    if (cls) line.className = cls;
    line.textContent = msg;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
}

function logClear() {
    logEl.replaceChildren();
}

// ── Dialog state ──────────────────────────────────────────────────────────────

let mDialog = null;

function getFilter() {
    return document.getElementById('filterSel').value;
}

function createDialog() {
    // Recreate when filter changes so we get a fresh instance
    mDialog = createFileSelectionDialog({
        title:     'File Selection Test',
        filter:    getFilter(),
        storageId: 'testFileSelDlg',
        width:     '520px',
        height:    '460px',
        left:      '60px',
        top:       '60px',
        onSelect:  onFileSelected,
    });
}

// ── onSelect handler ──────────────────────────────────────────────────────────

async function onFileSelected(item) {
    logClear();
    log(`✔ File selected: "${item.getName()}"`, 'ok');

    if (item.jsonHandle) {
        log(`  jsonHandle.name : ${item.jsonHandle.name}${item.isUploaded ? ' (uploaded)' : ''}`);
        log(`  binHandle       : ${item.binHandle ? item.binHandle.name : '(none)'}`);

        // Read and display first 200 chars of the JSON
        try {
            const file = await item.jsonHandle.getFile();
            const text = await file.text();
            log(`  JSON preview    : ${text.slice(0, 200).replace(/\n/g, ' ')}…`);
        } catch(e) {
            log(`  (could not read JSON: ${e.message})`, 'warn');
        }
    }

    if (item.imageHandle) {
        log(`  imageHandle.name: ${item.imageHandle.name}${item.isUploaded ? ' (uploaded)' : ''}`);
    }
}

// ── Buttons ───────────────────────────────────────────────────────────────────

const origShowDirectoryPicker = window.showDirectoryPicker;

document.getElementById('chkNoDirPicker').addEventListener('change', (e) => {
    if (e.target.checked) {
        window.showDirectoryPicker = undefined;
        log('Simulated Firefox mode ON (window.showDirectoryPicker disabled).', 'warn');
    } else {
        window.showDirectoryPicker = origShowDirectoryPicker;
        log('Simulated Firefox mode OFF (native showDirectoryPicker restored).', 'ok');
    }
});

document.getElementById('btnShow').addEventListener('click', () => {
    if (!mDialog) createDialog();
    mDialog.show();
    log('Dialog show() called.', 'ok');
});

document.getElementById('btnAddFiles').addEventListener('click', () => {
    if (!mDialog) createDialog();
    mDialog.addFilesFromPicker({ show: true });
    log('Native file picker opened (Add Files…).', 'ok');
});

document.getElementById('btnSimDrop').addEventListener('click', () => {
    const dt = new DataTransfer();
    if (getFilter() === 'image') {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="24" fill="#0969da"/></svg>';
        dt.items.add(new File([svg], 'dropped_circle.svg', { type: 'image/svg+xml' }));
    } else {
        dt.items.add(new File([JSON.stringify({ name: 'dropped_demo', params: {} })], 'dropped_demo.json', { type: 'application/json' }));
    }
    const overEvt = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.body.dispatchEvent(overEvt);
    const dropEvt = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.body.dispatchEvent(dropEvt);
    log(`Simulated page drop: dragover.defaultPrevented=${overEvt.defaultPrevented}, drop.defaultPrevented=${dropEvt.defaultPrevented}`, 'ok');
});

// Page-wide drag-and-drop onto test page routes to the dialog's 'uploaded' group
window.addEventListener('dragover', (e) => {
    if (!hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('drop', (e) => {
    if (!hasOsFiles(e.dataTransfer)) return;
    e.preventDefault();
    const filesPromise = extractDroppedFiles(e.dataTransfer);
    filesPromise.then(async (files) => {
        if (!files.length) return;
        if (!mDialog) createDialog();
        const res = await mDialog.addUploadedFiles(files, { show: true });
        log(`Dropped ${files.length} file(s) onto page → added ${res.addedCount} item(s) to 'uploaded'.`, 'ok');
    });
});

document.getElementById('btnReselect').addEventListener('click', () => {
    if (!mDialog) createDialog();
    mDialog.selectFolder();
    log('Folder picker opened.', 'ok');
});

document.getElementById('btnReload').addEventListener('click', () => {
    if (!mDialog) {
        log('No dialog yet — click "Show Dialog" first.', 'warn');
        return;
    }
    mDialog.reload();
    log('Folder reloaded.', 'ok');
});

document.getElementById('btnHide').addEventListener('click', () => {
    if (!mDialog) {
        log('No dialog yet — nothing to hide.', 'warn');
        return;
    }
    mDialog.setVisible(false);
    log('Dialog hidden.', 'warn');
});

// Recreate dialog when filter changes so it uses the new value next time Show is clicked
document.getElementById('filterSel').addEventListener('change', () => {
    mDialog = null;   // will be lazily recreated on next Show
    logClear();
    log(`Filter changed to "${getFilter()}" — click "Show Dialog" to open a new dialog.`, 'warn');
});

log('Ready. Click "Show Dialog" to start the test.');
