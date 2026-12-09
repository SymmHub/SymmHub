// Feature detection. The API needs to be supported
// and the app not run in an iframe.

import {
    getTime,
    showWarningBanner,
} from './modules.js';

const DEBUG = false;

const MYNAME = 'FILES';

// typeof guard keeps the module importable outside of a browser (node scripts)
const hasWindow = (typeof window !== 'undefined');

if(DEBUG && hasWindow)console.log('window.showOpenFilePicker:',window.showOpenFilePicker);


const supportsFileSystemAccess = hasWindow && "showOpenFilePicker" in window &&
    (() => {
        try {
            return window.self === window.top;
        } catch {
            return false;
        }
    })();

/**
 * True when the File System Access directory picker is available in this window
 * (requires desktop Chromium in a top-level secure context — false on plain HTTP,
 * mobile browsers, Firefox/Safari, and embedded iframes).
 */
export function supportsDirectoryPicker() {
    if (typeof window === 'undefined' || typeof window.showDirectoryPicker !== 'function') {
        return false;
    }
    try {
        return window.self === window.top;
    } catch {
        return false;
    }
}

/**
 * True when a DragEvent's DataTransfer carries OS-level files (rather than a
 * webpage element drag like an inline image, link, or text selection).
 * Checks for 'Files' without 'text/html' so Firefox/Linux/macOS desktop drops
 * that include 'text/uri-list' alongside 'Files' are still accepted.
 */
export function hasOsFiles(dt) {
    if (!dt || !dt.types) return false;
    const types = Array.from(dt.types);
    return types.includes('Files') && !types.includes('text/html');
}

/**
 * Collect all File objects from a drop event's DataTransfer.
 * Captures entries synchronously before any await (browsers clear DataTransfer
 * after drop dispatch) and expands dropped folders via webkitGetAsEntry when
 * available, capped at maxFiles for safety.
 * @param {DataTransfer} dt
 * @param {object} [opts]
 * @param {number} [opts.maxFiles=500]
 * @returns {Promise<File[]>}
 */
export async function extractDroppedFiles(dt, { maxFiles = 500 } = {}) {
    if (!dt) return [];
    const fallbackFiles = dt.files ? Array.from(dt.files) : [];
    const items = dt.items ? Array.from(dt.items) : [];

    // Synchronously snapshot FileSystemEntry objects before any await.
    const entries = [];
    let hasEntryApi = false;
    for (const item of items) {
        if (item.kind !== 'file') continue;
        if (typeof item.webkitGetAsEntry === 'function') {
            hasEntryApi = true;
            const entry = item.webkitGetAsEntry();
            if (entry) entries.push(entry);
        }
    }
    if (!hasEntryApi || entries.length === 0) {
        return fallbackFiles.slice(0, maxFiles);
    }

    const out = [];
    async function walk(entry) {
        if (out.length >= maxFiles || !entry) return;
        if (entry.isFile) {
            try {
                const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
                if (file && out.length < maxFiles) out.push(file);
            } catch (e) {
                console.warn(`${MYNAME}: could not read dropped file entry`, e);
            }
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            while (out.length < maxFiles) {
                let batch;
                try {
                    batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
                } catch (e) {
                    console.warn(`${MYNAME}: could not read dropped directory entry`, e);
                    break;
                }
                if (!batch || batch.length === 0) break;
                for (const child of batch) {
                    await walk(child);
                    if (out.length >= maxFiles) break;
                }
            }
        }
    }

    for (const entry of entries) {
        await walk(entry);
        if (out.length >= maxFiles) break;
    }
    return out.length > 0 ? out : fallbackFiles.slice(0, maxFiles);
}

/**
 * Open the browser's native file selection dialog (<input type="file">).
 * Works in all browsers (Firefox, Safari, Chrome, mobile, non-HTTPS, iframes).
 * Must be invoked synchronously inside a user gesture (before any await) so
 * browsers do not block the picker. Resolves to File[] ([] if canceled).
 * @param {object} [opts]
 * @param {string}  [opts.accept='']
 * @param {boolean} [opts.multiple=true]
 * @returns {Promise<File[]>}
 */
export function pickLocalFiles({ accept = '', multiple = true } = {}) {
    if (typeof document === 'undefined') return Promise.resolve([]);
    return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = !!multiple;
        if (accept) input.accept = accept;
        input.style.display = 'none';
        document.body.appendChild(input);

        let settled = false;
        let focusTimer = null;

        function finish(files) {
            if (settled) return;
            settled = true;
            if (focusTimer !== null) {
                clearTimeout(focusTimer);
                focusTimer = null;
            }
            if (hasWindow) window.removeEventListener('focus', onWindowFocus, true);
            input.remove();
            resolve(files);
        }

        function onWindowFocus() {
            // Fallback for older browsers without the 'cancel' event:
            // 'change' fires shortly after the window regains focus.
            if (focusTimer !== null) clearTimeout(focusTimer);
            focusTimer = setTimeout(() => {
                finish(Array.from(input.files || []));
            }, 350);
        }

        input.addEventListener('change', () => {
            finish(Array.from(input.files || []));
        }, { once: true });

        input.addEventListener('cancel', () => {
            finish([]);
        }, { once: true });

        if (hasWindow) window.addEventListener('focus', onWindowFocus, true);

        try {
            input.click();
        } catch (err) {
            console.warn(`${MYNAME}.pickLocalFiles(): failed to open file picker`, err);
            finish([]);
        }
    });
}

/**
 * Wrap a browser File object in a read-only FileSystemFileHandle-compatible shim
 * marked with `isVirtual: true` so consumers expecting `.name` and `.getFile()`
 * work identically for disk handles and uploaded/dropped files.
 * @param {File} file
 */
export function makeVirtualFileHandle(file) {
    return {
        kind: 'file',
        name: file.name,
        isVirtual: true,
        getFile: async () => file,
    };
}

/**
 * Merge incoming File objects into an uploaded-documents raw file map
 * (accepting .json documents and .json.png / .json.bin companions) and build
 * the paired document entry list.
 *
 * @param {Map<string, File>} rawMap   mutable map of lowercased filename -> File
 * @param {Iterable<File>}    incoming newly picked or dropped files
 * @returns {{
 *   entries: Array<{ baseName: string, jsonFile: File, tmbFile: File|null, binFile: File|null }>,
 *   affectedBases: string[],
 *   skippedNames: string[],
 *   pendingCompanions: string[],
 * }}
 */
export function mergeUploadedJsonFiles(rawMap, incoming) {
    const skippedNames = [];
    const touchedJsonBases = new Set();
    const touchedCompanionBases = new Set();

    for (const file of incoming || []) {
        if (!file || typeof file.name !== 'string') continue;
        const name = file.name;
        const lower = name.toLowerCase();
        if (lower.endsWith('.json.png')) {
            rawMap.set(lower, file);
            touchedCompanionBases.add(lower.slice(0, -9));
        } else if (lower.endsWith('.json.bin')) {
            rawMap.set(lower, file);
            touchedCompanionBases.add(lower.slice(0, -9));
        } else if (lower.endsWith('.json')) {
            rawMap.set(lower, file);
            touchedJsonBases.add(lower.slice(0, -5));
        } else {
            skippedNames.push(name);
        }
    }

    const entries = buildUploadedJsonEntries(rawMap);
    const existingBases = new Set(entries.map(e => e.baseName.toLowerCase()));

    const affectedBases = [];
    const pendingCompanions = [];
    for (const b of touchedJsonBases) {
        if (existingBases.has(b)) affectedBases.push(b);
    }
    for (const b of touchedCompanionBases) {
        if (existingBases.has(b)) {
            if (!touchedJsonBases.has(b)) affectedBases.push(b);
        } else {
            pendingCompanions.push(b);
        }
    }

    return { entries, affectedBases, skippedNames, pendingCompanions };
}

/**
 * Build paired .json document entries from a raw uploaded file map
 * (Map<lowercasedFilename, File>).
 */
export function buildUploadedJsonEntries(rawMap) {
    const entries = [];
    for (const [lower, file] of rawMap.entries()) {
        if (!lower.endsWith('.json')) continue;
        const baseName = file.name.slice(0, -5);
        const tmbFile = rawMap.get(lower + '.png') ?? null;
        const binFile = rawMap.get(lower + '.bin') ?? null;
        entries.push({ baseName, jsonFile: file, tmbFile, binFile });
    }
    entries.sort((a, b) => (a.baseName < b.baseName ? -1 : a.baseName > b.baseName ? 1 : 0));
    return entries;
}

/**
 * Test whether a File matches image filter rules.
 * @param {File} file
 * @param {string[]|null} allowedExtensions lower-case extensions with dot, or null for all images
 * @param {string[]} defaultExtensions fallback list when allowedExtensions is null
 */
export function matchesImageFile(file, allowedExtensions, defaultExtensions) {
    if (!file || typeof file.name !== 'string') return false;
    const lower = file.name.toLowerCase();
    if (Array.isArray(allowedExtensions) && allowedExtensions.length > 0) {
        return allowedExtensions.some(ext => lower.endsWith(ext.toLowerCase()));
    }
    if (Array.isArray(defaultExtensions) && defaultExtensions.some(ext => lower.endsWith(ext.toLowerCase()))) {
        return true;
    }
    return typeof file.type === 'string' && file.type.startsWith('image/');
}

/**
 * Sanitize a document/image stem into a valid single-segment filename safe for
 * both the File System Access API (`getFileHandle`) and OS downloads (e.g.
 * color-group titles like "632/333[2].1" or "*632/*332[2].1").
 */
export function sanitizeFileName(name, fallback = 'image') {
    let s = String(name ?? '').trim();
    s = s.replace(/[\/\\]+/g, '-');
    s = s.replace(/[\x00-\x1f<>:"|?*]+/g, '_');
    s = s.replace(/[\s.]+$/g, '').replace(/^\.+/g, '');
    if (!s || s === '.' || s === '..') return fallback;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s += '_';
    return s;
}



export const openFile = async ( types, multiple = false ) => {
  // If the File System Access API is supported…
  if (supportsFileSystemAccess) {
    let file = undefined;
    try {
      // Show the file picker, optionally allowing multiple files.
      const handles = await showOpenFilePicker({ multiple: multiple, types });
      // Only one file is requested.
      // Add the `FileSystemFileHandle` as `.handle`.
      if(DEBUG)console.log(`${MYNAME}.openFile() handles: `, handles);
      if(multiple) {
         let files = [];
         for(let i = 0; i < handles.length; i++){
             let handle = handles[i];
             let file = await handle.getFile();
             file.handle = handle;
             files.push(file);
         }
         return files;
      } else {
        file = await handles[0].getFile();
        file.handle = handles[0];
      }
    } catch (err) {
      // Fail silently if the user has simply canceled the dialog.
      if (err.name !== 'AbortError') {
        console.error(err.name, err.message);
        showWarningBanner(`Could not open the file: ${err.message}`);
      }
    }
    return file;
  }
    
  // Fallback if the File System Access API is not supported.
  const picked = await pickLocalFiles({ multiple });
  if (!picked.length) return undefined;
  return multiple ? picked : picked[0];
};


export const saveTextFile = async ( handle, text, type ) =>
{
  const blob = new Blob( [ text ], { type } );
  return saveFile( handle, blob );
};


export const saveFile = async ( handle, blob ) =>
{
  // can't get here unless a handle was returned earlier, so no need for feature detection
  try {
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
  } catch (err) {
    // Fail silently if the user has simply canceled the dialog.
    if (err.name !== 'AbortError') {
      console.error(err.name, err.message);
    }
    return { success: false };
  }
  return { success: true };
}

export const saveTextFileAs = async ( suggestedName, text, type ) =>
{
  const blob = new Blob( [ text ], { type } );
  return saveFileAs( suggestedName, blob );
}

export const saveFileAs = async ( suggestedName, blob ) =>
{
  // If the File System Access API is supported…
  if (supportsFileSystemAccess) {
    try {
      // Show the file save dialog.
      const handle = await showSaveFilePicker( { suggestedName } );
      // Write the blob to the file.
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return { handle, success: true };
    } catch (err) {
      // Fail silently if the user has simply canceled the dialog.
      if (err.name !== 'AbortError') {
        console.error(err.name, err.message);
      }
      return { success: false };
    }
  }
  // Fallback if the File System Access API is not supported…
  // Create the blob URL.
  const blobURL = URL.createObjectURL(blob);
  // Create the `<a download>` element and append it invisibly.
  const a = document.createElement('a');
  a.href = blobURL;
  a.download = suggestedName;
  a.style.display = 'none';
  document.body.append(a);
  // Click the element.
  a.click();
  // Revoke the blob URL and remove the element.
  setTimeout(() => {
    URL.revokeObjectURL(blobURL);
    a.remove();
  }, 1000);
  return { success: false }; // we really can't tell, but we know we don't want to set the name in this case
};


export function writeBlobToFile(blob, fileName){
  
  if(DEBUG)console.log('writeBlobToFile() start', fileName);
  const a = document.createElement("a");
  const objURL = URL.createObjectURL(blob);
  a.href = objURL;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  // Defer revocation so Chrome/Safari/mobile browsers finish reading the blob URL
  setTimeout(() => {
    URL.revokeObjectURL(objURL);
    a.remove();
  }, 60000);
  if(DEBUG)console.log('writeBlobToFile() done', fileName);
  
}


//
//  danger! it is async
//
export async function writeFileAsync(dirHandle, fname, data) {

    if(DEBUG)console.log(`writing ${fname}`);
    let fhandle = await dirHandle.getFileHandle(fname, {
        create: true
    });
    const writable = await fhandle.createWritable();
    await writable.write(data);
    await writable.close();
    
    if(DEBUG)console.log(`${fname} written`);
}

export function writeFile(dirHandle, fname, data) {
    
    if(DEBUG)console.log(`writing ${fname} to:`, dirHandle);
    let writer;
    let st0 = getTime();
    return dirHandle.getFileHandle(fname, {create: true}).
                then((h) => h.createWritable()).
                then((w) => {
                        // save writer to be able to call writer.close()
                        writer = w; 
                        return w.write(data)
                    }).
                then(() => {
                    if(DEBUG)console.log(`${fname} written in ${getTime()-st0} ms`, );                        
                    return writer.close();
                });
                //.then(()=>{
                //   if(DEBUG)console.log(`${fname} closed: `, (getTime() - t0));                                        
                //    return true;
                //});        
}

export function canvasToLocalFile(canvas, dirHandle, fileName, type = 'image/png') {

    if(DEBUG)console.log(`canvasToLocalFile(dirHandle: ${dirHandle}, ${fileName}`);                    
        
    function getCanvasBlob(canvas) {
        return new Promise(
                function(resolve, reject) {
                    try {
                        canvas.toBlob(blob => {
                            if (blob === null) {
                                reject(new Error("Browser failed to export canvas: toBlob returned null (resolution may exceed canvas memory limits)"));
                            } else {
                                resolve(blob);
                            }
                        }, type);
                    } catch (err) {
                        reject(err);
                    }
                })
    }
    
    let canvasBlob = getCanvasBlob(canvas);     
    if (!dirHandle) {
        return canvasBlob.then((blob) => {
            writeBlobToFile(blob, fileName);
            return blob;
        });
    }
    return canvasBlob.then((blob)=>writeFile(dirHandle, fileName, blob));
}

export function _canvasToLocalFile(canvas, dirHandle, fileName, type = 'image/png') {

    canvas.toBlob((blob => writeFile(dirHandle, fileName, blob)), type);
    
}
