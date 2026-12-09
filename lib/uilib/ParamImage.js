/**
 * ParamImage.js
 *
 * A custom param that:
 *  - Renders a 128×128 thumbnail inside a dat.gui folder row
 *  - Lets the user pick an image file via FileSelectionDialog (filter:'image')
 *  - Saves raw image bytes as a named binary chunk in BinaryStore
 *  - Restores from BinaryLoader on load
 *
 * Usage:
 *   ParamImage({
 *       name:      'image',          // label shown in dat.gui
 *       id:        'texImage',       // suggested BinaryStore chunk name
 *       storageId: 'texImagePicker', // IDB key for the image FileSelectionDialog
 *       onChange:  () => { ... },    // called when image data changes
 *   })
 */

import {
    createFileSelectionDialog,
    getCurrentDocument,
    BinaryLoader,
    CustomImageManager,
    hasOsFiles,
} from './modules.js';

const PRESET_COMPANION_RE = /\.json(\.png|\.bin)?$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;

function isImageDropFile(file) {
    if (!file || typeof file.name !== 'string') return false;
    if (PRESET_COMPANION_RE.test(file.name)) return false;
    return (typeof file.type === 'string' && file.type.startsWith('image/')) || IMAGE_EXT_RE.test(file.name);
}

const THUMB_SIZE = 128;

/**
 * @param {object}   arg
 * @param {string}   [arg.name='image']           label in dat.gui
 * @param {string}   [arg.id='image']             suggested BinaryStore chunk name
 * @param {string}   [arg.storageId]              IDB key for image FileSelectionDialog
 * @param {function} [arg.onChange]               called when image data changes
 * @param {boolean}  [arg.serializable=true]
 */
export function ParamImage(arg) {

    const mName      = arg.name      ?? 'image';
    const mId        = arg.id        ?? 'image';
    const mStorageId = arg.storageId ?? 'paramImagePicker';
    const mWidth     = arg.width     ?? THUMB_SIZE;
    const mHeight    = arg.height    ?? THUMB_SIZE;
    const mStretch   = arg.stretch   ?? false;

    let mImageData  = null;   // Uint8Array — raw bytes of the selected image file
    let mImageName  = '';     // original filename (stored in chunk meta)
    let mObjectUrl  = null;   // revocable blob URL fed into mImgElement.src
    let mDisplaySrc  = null;  // display-only override src (e.g. URL texture path)
    let mDisplayName = null;  // display-only caption override
    let mImgElement     = null;   // <img class="thumbnail-image">  (created in createUI)
    let mCaptionElement = null;   // <div class="thumbnail-caption"> (created in createUI)
    let mDimsElement    = null;   // <div class="thumbnail-dims"> (natural W × H)
    let mContainerEl    = null;   // <div class="thumbnail-container">
    let mFilePicker = null;   // FileSelectionDialog, lazily created

    // ── Display ───────────────────────────────────────────────────────────────

    function getMimeType(filename) {
        if (!filename) return 'image/png';
        const ext = filename.split('.').pop().toLowerCase();
        switch (ext) {
            case 'jpg':
            case 'jpeg':
                return 'image/jpeg';
            case 'webp':
                return 'image/webp';
            case 'gif':
                return 'image/gif';
            case 'svg':
                return 'image/svg+xml';
            case 'bmp':
                return 'image/bmp';
            default:
                return 'image/png';
        }
    }

    function updateDims(w = 0, h = 0) {
        const text = (w > 0 && h > 0) ? `${w} \u00d7 ${h}` : '';
        if (mDimsElement) {
            mDimsElement.textContent = text;
            mDimsElement.style.display = text ? '' : 'none';
        }
        if (mContainerEl) {
            mContainerEl.title = text
                ? `Click or drop an image\u2026 (${text})`
                : 'Click or drop an image\u2026';
        }
    }

    function updateDisplay() {
        if (!mImgElement) return;

        if (mObjectUrl) {
            if (!CustomImageManager.isCachedBlobUrl(mObjectUrl)) {
                URL.revokeObjectURL(mObjectUrl);
            }
            mObjectUrl = null;
        }

        if (mDisplaySrc !== null) {
            // Display-only override: shows a URL texture in the thumbnail without
            // touching mImageData (the serialisable custom image).
            mImgElement.src = mDisplaySrc;
        } else if (mImageData) {
            const mimeType = getMimeType(mImageName);
            const cachedUrl = CustomImageManager.getOrCreateBlobUrl(mImageData, mimeType);
            mObjectUrl = cachedUrl;
            mImgElement.src = cachedUrl;
        } else {
            mImgElement.src = '';
            updateDims(0, 0);
        }
        if (mCaptionElement) {
            mCaptionElement.textContent =
                mDisplaySrc !== null ? (mDisplayName || '') : (mImageName || '');
        }
    }

    // ── Event handlers ────────────────────────────────────────────────────────

    async function onSelectClick() {
        if (!mFilePicker) {
            mFilePicker = createFileSelectionDialog({
                title:    'Select Image — ' + mName,
                filter:   'image',
                storageId: mStorageId,
                onSelect: async (item) => {
                    try {
                        const file   = await item.imageHandle.getFile();
                        const buffer = await file.arrayBuffer();
                        mImageData   = new Uint8Array(buffer);
                        mImageName   = item.getName();
                        mDisplaySrc  = null;   // clear URL override — show custom image
                        mDisplayName = null;
                        updateDisplay();
                        arg.onChange?.('userPick');
                    } catch (e) {
                        console.error('ParamImage: failed to read image file', e);
                    }
                },
            });
        }
        mFilePicker.show();
    }


    // ── Param interface ───────────────────────────────────────────────────────

    /**
     * Called by the param system during document save.
     * Registers raw image bytes with the active BinaryStore and returns a sentinel.
     * Returns null when no image is set or BinaryStore is unavailable.
     */
    function getValue() {
        if (!mImageData) return null;

        const store = getCurrentDocument()?.getBinaryStore();
        if (store) {
            const chunkName = store.getChunkName(mId);
            const meta      = mImageName ? { filename: mImageName } : {};
            return store.register(chunkName, 'image/png', mImageData, meta);
        }
        // No BinaryStore active — image data will be lost on this save path.
        return null;
    }

    /**
     * Called by the param system during document load.
     * Accepts a { __chunk } sentinel (resolves via BinaryLoader) or null (clear).
     */
    function setValue(value) {
        if (value === null || value === undefined) {
            mImageData   = null;
            mImageName   = '';
            mDisplaySrc  = null;
            mDisplayName = null;
            updateDisplay();
            return;
        }

        const loader = getCurrentDocument()?.getBinaryLoader();
        if (loader && BinaryLoader.isChunkSentinel(value)) {
            const ref = loader.getChunkRef(BinaryLoader.chunkName(value));
            if (ref && ref.isValid()) {
                mImageData   = ref.asUint8Array().slice(); // copy — don't hold buffer ref
                mImageName   = ref.meta?.filename ?? '';
                mDisplaySrc  = null;   // clear URL override — show restored image
                mDisplayName = null;
                updateDisplay();
                arg.onChange?.('load');
            }
        }
    }

    /**
     * Inject a custom <li> row into the dat.gui folder.
     * Layout mirrors imageSelector.js: thumbnail-container > thumbnail-image + thumbnail-caption.
     */
    function createUI(gui) {
        const li = document.createElement('li');
        li.className = 'cr param-image-row';
        // height is intentionally NOT set inline — dat.gui collapses by setting
        // height:0 on li via .dg .closed li { height:0 }.  The open-state
        // height:auto comes from the .param-image-row CSS rule in thumbnails.css.

        const row = document.createElement('div');
        row.style.cssText = 'display:flex; justify-content:center; align-items:center; padding:4px 6px 6px 6px;';

        // thumbnail-container (same structure as imageSelector.js)
        const container = document.createElement('div');
        mContainerEl = container;
        container.className = 'thumbnail-container';
        container.style.cursor = 'pointer';
        container.title = 'Click or drop an image\u2026';
        if (arg.width !== undefined) {
            container.style.width = mWidth + 'px';
        }
        if (mStretch) {
            container.style.width = '100%';
        }
        container.addEventListener('click', onSelectClick);

        // Allow dropping an image file directly onto this thumbnail
        let dragDepth = 0;
        const clearDrop = () => {
            dragDepth = 0;
            container.classList.remove('thumbnail-drop-active');
        };
        container.addEventListener('dragenter', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            dragDepth++;
            container.classList.add('thumbnail-drop-active');
            e.preventDefault();
            e.stopPropagation();
        });
        container.addEventListener('dragover', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });
        container.addEventListener('dragleave', (e) => {
            if (!hasOsFiles(e.dataTransfer)) return;
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) clearDrop();
        });
        container.addEventListener('drop', async (e) => {
            clearDrop();
            if (!hasOsFiles(e.dataTransfer)) return;
            const files = Array.from(e.dataTransfer.files || []);
            if (files.some(f => PRESET_COMPANION_RE.test(f.name))) return;
            const imgFile = files.find(isImageDropFile);
            if (!imgFile) return;
            e.preventDefault();
            e.stopPropagation();
            try {
                const buf = await imgFile.arrayBuffer();
                setImageData(new Uint8Array(buf), imgFile.name, { source: 'userThumbDrop' });
            } catch (err) {
                console.error('ParamImage: failed to read dropped image file', err);
            }
        });

        // thumbnail-image
        mImgElement = document.createElement('img');
        mImgElement.className = 'thumbnail-image';
        mImgElement.width  = mWidth;
        mImgElement.height = mHeight;
        mImgElement.addEventListener('load', () => {
            updateDims(mImgElement.naturalWidth || 0, mImgElement.naturalHeight || 0);
        });
        mImgElement.addEventListener('error', () => updateDims(0, 0));
        if (arg.width !== undefined) {
            mImgElement.style.width = mWidth + 'px';
        }
        if (arg.height !== undefined) {
            mImgElement.style.height = mHeight + 'px';
        }
        if (mStretch) {
            mImgElement.style.width = '100%';
            mImgElement.style.objectFit = 'fill';
        }

        // Set initial background mode from localStorage (default is checkerboard)
        const savedMode = localStorage.getItem('paramImageBgMode_' + mId) ?? 'checkerboard';
        mImgElement.classList.add('bg-' + savedMode);

        // background toggles container overlay
        const toggles = document.createElement('div');
        toggles.className = 'thumbnail-bg-toggles';
        toggles.addEventListener('click', (e) => {
            e.stopPropagation(); // prevent opening file dialog
        });

        const modes = ['black', 'white', 'checkerboard'];
        modes.forEach(mode => {
            const btn = document.createElement('button');
            btn.className = `thumbnail-bg-btn thumbnail-bg-btn-${mode}`;
            if (mode === savedMode) {
                btn.classList.add('active');
            }
            btn.dataset.mode = mode;
            btn.title = `Switch background to ${mode}`;
            btn.addEventListener('click', () => {
                localStorage.setItem('paramImageBgMode_' + mId, mode);
                // Apply background mode to this specific thumbnail image only
                mImgElement.classList.remove('bg-black', 'bg-white', 'bg-checkerboard');
                mImgElement.classList.add('bg-' + mode);
                
                // Update active class on local toggle buttons only
                toggles.querySelectorAll('.thumbnail-bg-btn').forEach(b => {
                    if (b.dataset.mode === mode) {
                        b.classList.add('active');
                    } else {
                        b.classList.remove('active');
                    }
                });
            });
            toggles.appendChild(btn);
        });

        // thumbnail-caption & natural dimensions
        mCaptionElement = document.createElement('div');
        mCaptionElement.className = 'thumbnail-caption';

        mDimsElement = document.createElement('div');
        mDimsElement.className = 'thumbnail-dims';
        mDimsElement.style.display = 'none';

        container.append(mImgElement, toggles, mCaptionElement, mDimsElement);
        row.append(container);
        li.appendChild(row);

        // Attach to the dat.gui folder's <ul>
        const ul = gui.__ul ?? gui.domElement?.querySelector?.('ul') ?? gui.domElement;
        ul.appendChild(li);

        updateDisplay();
    }

    /** Reset to no image (called by param system on init/load-default). */
    function init() {
        mImageData   = null;
        mImageName   = '';
        mDisplaySrc  = null;
        mDisplayName = null;
        updateDisplay();
    }

    function setImageData(bytes, name = '', { silent = false, source = 'userDrop' } = {}) {
        mImageData   = bytes ? new Uint8Array(bytes) : null;
        mImageName   = name || '';
        mDisplaySrc  = null;
        mDisplayName = null;
        updateDisplay();
        if (!silent && arg.onChange) arg.onChange(source);
    }

    return {
        getValue,
        setValue,
        createUI,
        updateDisplay,
        init,
        /** Returns the raw image bytes (Uint8Array | null). Used by owners (e.g. TextureFile). */
        getImageData: () => mImageData,
        /** Returns the filename of the custom image, or '' when none is set. */
        getImageName: () => mImageName,
        /** Set raw custom image bytes programmatically (e.g. canvas drag-and-drop) and notify owner. */
        setImageData,
        /**
         * Display-only update: mirrors a URL-based texture in the thumbnail without
         * touching mImageData. Pass (null, null) to revert to the custom image display.
         */
        setDisplayImage(src, name) {
            mDisplaySrc  = src  ?? null;
            mDisplayName = name ?? null;
            updateDisplay();
        },
        serializable: (arg.serializable !== false),
    };

} // ParamImage
