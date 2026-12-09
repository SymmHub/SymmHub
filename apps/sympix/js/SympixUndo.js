//
//  SympixUndo.js: shared UndoStack hub, TopBar Undo/Redo commands, and
//  lightweight in-memory custom-image ref snapshots for PatternImage and
//  PatternImageArray.
//

import {
    UndoStack,
} from './modules.js';

const ICON_UNDO = new URL('../css/btn_undo.svg', import.meta.url).pathname;
const ICON_REDO = new URL('../css/btn_redo.svg', import.meta.url).pathname;

// Map live Uint8Array instances to compact JSON-serializable undo tokens so
// ParamValueUndo / ParamListUndo can diff and restore custom images without
// base64-encoding megabytes of PNG bytes into every snapshot.
const sBytesToId = new WeakMap();
const sIdToEntry = new Map();
let sNextRefId = 1;

export function captureImageRef(entry) {
    if (!entry || !entry.bytes) return null;
    let id = sBytesToId.get(entry.bytes);
    if (!id) {
        id = sNextRefId++;
        sBytesToId.set(entry.bytes, id);
        sIdToEntry.set(id, { bytes: entry.bytes, name: entry.name || '' });
    }
    return { __sympixImgRef: id, name: entry.name || '' };
}

export function isImageRef(v) {
    return !!(v && typeof v === 'object' && '__sympixImgRef' in v);
}

export function resolveImageRef(ref) {
    if (!isImageRef(ref)) return null;
    return sIdToEntry.get(ref.__sympixImgRef) || null;
}

/**
 * Create a page-level UndoStack hub for a SymPix pattern.
 * External recorders (SymmetryUndo, PatternBoxUndo, pattern value/list undo)
 * register flush() callbacks so clicking Undo/Redo or pressing Ctrl+Z/Ctrl+Y
 * never races with a pending debounce timer.
 */
export function createSympixUndoHub(options = {}) {
    const mFlushers = new Set();
    const mStack = UndoStack({
        onChange: () => {
            if (options.onChange) options.onChange();
        },
    });

    function flushAll() {
        for (const fn of mFlushers) {
            try { fn(); } catch (e) { /* ignore */ }
        }
    }

    function undo() {
        flushAll();
        return mStack.undo();
    }

    function redo() {
        flushAll();
        return mStack.redo();
    }

    function getToolboxCommands() {
        return [
            {
                name:     'undo',
                icon:     ICON_UNDO,
                title:    'undo (Ctrl+Z)',
                getTitle: () => {
                    const lbl = mStack.undoLabel();
                    return lbl ? `undo: ${lbl} (Ctrl+Z)` : 'undo (Ctrl+Z)';
                },
                action:   () => undo(),
                enabled:  () => mStack.canUndo(),
            },
            {
                name:     'redo',
                icon:     ICON_REDO,
                title:    'redo (Ctrl+Y)',
                getTitle: () => {
                    const lbl = mStack.redoLabel();
                    return lbl ? `redo: ${lbl} (Ctrl+Y)` : 'redo (Ctrl+Y)';
                },
                action:   () => redo(),
                enabled:  () => mStack.canRedo(),
            },
        ];
    }

    return {
        pushUndo:    (entry) => mStack.push(entry),
        undo,
        redo,
        clear:       () => mStack.clear(),
        canUndo:     () => mStack.canUndo(),
        canRedo:     () => mStack.canRedo(),
        undoLabel:   () => mStack.undoLabel(),
        redoLabel:   () => mStack.redoLabel(),
        addUndoFlush: (fn) => { if (typeof fn === 'function') mFlushers.add(fn); },
        flushAll,
        getToolboxCommands,
    };
}
