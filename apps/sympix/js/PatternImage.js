import {
    getParam,
    isDefined,
    isFunction,
    TW as twgl,
    ParamChoice, 
    ParamInt,
    ParamBool,
    ParamFloat,
    ParamFunc,
    ParamGroup,
    ParamObj,
    ParamString,
    ParamCustom,
    ParamUiFolder,
    ParamUiRow,
    getCurrentDocument,
    BinaryLoader,
    setParamValues,
    getParamValues,
    EventDispatcher,
    createFBO,
    TextureFile,
    Textures,
    DataPacking,
    Sympix_programs,
    makePatternData,
    createParamValueUndo,
    captureImageRef,
    isImageRef,
    resolveImageRef,
    createSympixUndoHub,
    createSymPixDepthTool,
    createHeightField,
    heightFieldFromRGBA,
    heightFieldToRGBA,
    writeHeightFieldToImageData,
    isFlatField,
    fieldSizeFor,
}
from './modules.js';

import {
    textures as Tex2
} from '../res/textures.js';

const MYNAME='PatternImage';
const DEBUG = false;

const TORADIANS = Math.PI/180.;
const BUFFER_RESOLUTIONS = ['512', '1024', '2048', '4096'];
// GPU memory cap for RGBA8 pattern FBOs during high-res export (512 MiB)
const PATTERN_EXPORT_BYTES = 512 * 1024 * 1024;

/**
 * Compute the pattern FBO side length for a high-resolution export at `scale`,
 * capped by GPU max texture/renderbuffer size and a memory budget.
 */
export function computeExportResolution(nominal, scale, { maxSide = 4096, count = 1, budget = PATTERN_EXPORT_BYTES, bytesPerTexel = 4 } = {}) {
    const n = Math.max(64, Math.round(Number(nominal) || 1024));
    if (!(scale > 1) || !Number.isFinite(scale)) return n;
    const byMemory = Math.floor(Math.sqrt(budget / (bytesPerTexel * Math.max(1, count))));
    const cap = (maxSide > 0 && Number.isFinite(maxSide)) ? maxSide : 4096;
    const side = Math.min(Math.round(n * scale), cap, byMemory);
    return Math.max(n, side);
}

function freeFBO(gl, fbo) {
    if (!gl || !fbo) return;
    if (fbo.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo.fbo);
    if (Array.isArray(fbo.textures) && gl.deleteTexture) {
        fbo.textures.forEach(t => gl.deleteTexture(t));
    } else if (fbo.texture && gl.deleteTexture) {
        gl.deleteTexture(fbo.texture);
    }
}

function freeDoubleFBO(gl, dfbo) {
    if (!dfbo) return;
    freeFBO(gl, dfbo.read);
    if (dfbo.write && dfbo.write !== dfbo.read) freeFBO(gl, dfbo.write);
}

function pngDataUrlToBytes(url) {
    if (typeof url !== 'string') return null;
    const comma = url.indexOf(',');
    if (comma < 0) return null;
    const b64 = url.slice(comma + 1);
    if (typeof atob === 'function') {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    }
    if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
    return null;
}

function bytesToPngDataUrl(bytes) {
    if (!bytes || !bytes.length) return null;
    const u8 = (bytes instanceof Uint8Array) ? bytes : new Uint8Array(bytes);
    if (typeof btoa === 'function') {
        let bin = '';
        for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
        return 'data:image/png;base64,' + btoa(bin);
    }
    if (typeof Buffer !== 'undefined') {
        return 'data:image/png;base64,' + Buffer.from(u8).toString('base64');
    }
    return null;
}

const MyTextures = [
    { name: 'Haeckel',            items: Textures.t2 },
    { name: 'Haeckel Challenger', items: Tex2.haeckel_challenger },
    { name: 'Haeckel Kunst',      items: Tex2.haeckel_kunst },
    { name: 'Misc',               items: Tex2.misc },
    { name: 'Arrows',             items: Tex2.arrow },
    { name: 'Latin',              items: Tex2.latin },
    { name: 'Greek',              items: Tex2.greek },
    { name: 'Cyrillic',           items: Tex2.cyrillic },
];

if(false)console.log('Tex2:', Tex2);

// Monotonically increasing counter — gives each new instance a unique default id.
let _nextId = 1;

//
// PatternImage 
//
function PatternImage(options = {}){

    const owned = !!options.owned;

    let mConfig = {
        id:           `img${_nextId++}`,
        enabled:      true,
        resolution:   '1024',
        bufferWidth:  1024,
        centerX:      0,
        centerY:      0,
        scale:        1,
        angle:        0,
        transparency: 0,
        useCrown:     false,
        depth:        0,
        heightScale:  0,
        adjHueShift:     0.0,
        adjSatMult:      1.0,
        adjLightOffset:  0.0,
        adjContrastMult: 1.0,
        useOKLCH:        false,
        flipX:           false,
        flipY:           false,
        negative:        false,
    };

    let mOnIdChange = null;
    let mOnCustomImagePicked = options.onCustomImagePicked || null;
    let mLastId = mConfig.id;
    let mSuppressRename = false;

    let mGL = null;
    let mRenderedBuffer = null;
    let mExportScale = 1;
    let mExportResolution = 0;
    let mHeightDataUrl = null;
    let mHeightBytes = null;
    let mHeightVersion = 0;
    let mHeightLoadGen = 0;
    let mHeightTex = null;
    let mHeightTexSize = 0;
    let mHeightCanvas = null;
    let mLiveField = null;
    let mLiveHeightCanvas = null;
    let mLiveHeightImgData = null;
    let mLiveHeightDims = null; // { fw, fh, ts, ox, oy }
    let mHasLiveHeight = false;
    let mAlphaMaskCache = null; // { version, w, h, mask }
    let mOpenDepthEditor = null;
    let mEventDispatcher = new EventDispatcher();
    let mNeedToRender = true;
    let mPrograms = Sympix_programs;

    let mGroupData = null;
    let mGroup = null;

    // Created eagerly; GL init is deferred to mTextureMaker.init(glContext).
    const mTextureMaker = new TextureFile({
        texInfo:             MyTextures,
        onChanged:           onTextureChange,
        onCustomImagePicked: onCustomImagePicked,
    });

    let mParams = makeParams(mConfig);  // initialized eagerly so getParams() is never null

    // Standalone PatternImage owns the page's unified UndoStack; children inside
    // PatternImageArray delegate undo management to their parent array.
    let mUndoHub = null;
    let mValueUndo = null;
    if (!owned) {
        mUndoHub = createSympixUndoHub({
            onChange: () => mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself }),
        });
        mValueUndo = createParamValueUndo({
            getValue:  () => getUndoSnapshot(),
            setValue:  (part) => applyUndoSnapshot(part),
            push:      (entry) => mUndoHub.pushUndo(entry),
            label:     'pattern',
            onApplied: () => {
                mNeedToRender = true;
                informListeners();
            },
        });
        mUndoHub.addUndoFlush(() => mValueUndo.flush());
    }

    function addEventListener( evtType, listener ){        
        if(DEBUG)console.log(`${MYNAME}.addEventListener()`, evtType);
        mEventDispatcher.addEventListener( evtType, listener );      
    }

    function removeEventListener( evtType, listener ){
        mEventDispatcher.removeEventListener( evtType, listener );
    }

    function dispose(glOverride = null){
        const gl = glOverride || mGL;
        if (gl) {
            if (mRenderedBuffer) freeDoubleFBO(gl, mRenderedBuffer);
            if (mHeightTex && gl.deleteTexture) {
                try { gl.deleteTexture(mHeightTex); } catch (_) { /* ignore */ }
            }
            if (mGroupData && gl.deleteTexture) {
                try { gl.deleteTexture(mGroupData); } catch (_) { /* ignore */ }
            }
        }
        mRenderedBuffer = null;
        mHeightTex = null;
        mHeightTexSize = 0;
        mGroupData = null;
        mHeightCanvas = null;
        mLiveHeightCanvas = null;
        mLiveHeightImgData = null;
        mLiveField = null;
        mAlphaMaskCache = null;
        mGL = null;
    }

    function nominalResolution() {
        return parseInt(mConfig.resolution, 10) || 1024;
    }

    function getResolution() {
        return mExportResolution || nominalResolution();
    }

    function remakeBuffer() {
        if (mGL) {
            if (mRenderedBuffer) freeDoubleFBO(mGL, mRenderedBuffer);
            mRenderedBuffer = createImageBuffer(mGL, getResolution());
        }
        mNeedToRender = true;
    }

    function onResolutionChanged() {
        mConfig.bufferWidth = nominalResolution();
        remakeBuffer();
        onParamChanged();
    }

    /**
     * Temporarily scale the pattern FBO and source texture resolution during
     * high-res image export (SymRenderer / exportImage), restoring on scale <= 1.
     */
    function setExportScale(scale, { count = 1, maxSide } = {}) {
        const s = (Number.isFinite(scale) && scale > 1) ? scale : 1;
        mExportScale = s;
        let glMax = maxSide;
        if (!glMax && mGL && mGL.getParameter) {
            const maxTex = mGL.getParameter(mGL.MAX_TEXTURE_SIZE) || 4096;
            const maxRb  = mGL.getParameter(mGL.MAX_RENDERBUFFER_SIZE) || maxTex;
            glMax = Math.min(maxTex, maxRb);
        }
        const nominal = nominalResolution();
        let nextRes = 0;
        if (s > 1) {
            const computed = computeExportResolution(nominal, s, { maxSide: glMax || 4096, count });
            if (computed > nominal) nextRes = computed;
        }
        const texChanged = mTextureMaker.setExportScale
            ? mTextureMaker.setExportScale(s, { maxSide: glMax || 4096 })
            : false;
        if (nextRes !== mExportResolution) {
            mExportResolution = nextRes;
            remakeBuffer();
        } else if (texChanged) {
            mNeedToRender = true;
        }
    }

    function getBufferSizes() {
        return {
            resolution:  getResolution(),
            textureSize: mTextureMaker.getEffectiveTexSize
                ? mTextureMaker.getEffectiveTexSize()
                : (mTextureMaker.texParams?.texSize || 512),
        };
    }

    function init(glContext) {

        if(DEBUG)console.log(`${MYNAME}.init()`, glContext);
        mGL = glContext.gl;
        let gl = mGL;

        mRenderedBuffer = createImageBuffer(gl, getResolution());
        clearImageBuffer(mRenderedBuffer, [0.5, 0.7, 0.8, 0.9]);

        mTextureMaker.init(glContext);

        mGroupData = DataPacking.createGroupDataSampler(mGL);
        if (mHeightDataUrl) uploadHeightImage(mHeightDataUrl);

    }

    function uploadHeightImage(dataUrl) {
        if (!dataUrl) return;
        const gen = ++mHeightLoadGen;
        const img = new Image();
        img.addEventListener('load', () => {
            if (gen !== mHeightLoadGen) return;
            const w = img.naturalWidth || img.width || 0;
            const h = img.naturalHeight || img.height || 0;
            if (!w || !h) return;

            // Hydrate in-memory HeightField so subsequent live on-canvas strokes edit this height map directly
            try {
                const [fw, fh] = fieldSizeFor(w, h, 512);
                const fc = document.createElement('canvas');
                fc.width = fw;
                fc.height = fh;
                const fctx = fc.getContext('2d', { willReadFrequently: true });
                if (fctx) {
                    fctx.drawImage(img, 0, 0, fw, fh);
                    mLiveField = heightFieldFromRGBA(fctx.getImageData(0, 0, fw, fh).data, fw, fh);
                    mHasLiveHeight = !isFlatField(mLiveField);
                }
                fc.width = 0;
                fc.height = 0;
            } catch (_e) { /* headless Node shim without 2D canvas */ }

            if (!mGL) return;
            const ts = Math.min(1024, Math.max(256, w, h));
            if (!mHeightCanvas) mHeightCanvas = document.createElement('canvas');
            mHeightCanvas.width = ts;
            mHeightCanvas.height = ts;
            const ctx = mHeightCanvas.getContext('2d');
            if (!ctx) return;
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, ts, ts);
            if (w >= h) {
                const dh = Math.round(ts * h / w);
                ctx.drawImage(img, 0, Math.floor((ts - dh) / 2), ts, dh);
            } else {
                const dw = Math.round(ts * w / h);
                ctx.drawImage(img, Math.floor((ts - dw) / 2), 0, dw, ts);
            }
            if (!mHeightTex) {
                mHeightTex = twgl.createTexture(mGL, {
                    min: mGL.LINEAR,
                    mag: mGL.LINEAR,
                    wrap: mGL.CLAMP_TO_EDGE,
                    src: [0, 0, 0, 255],
                });
            }
            twgl.setTextureFromElement(mGL, mHeightTex, mHeightCanvas, {
                min: mGL.LINEAR,
                mag: mGL.LINEAR,
            });
            mHeightTexSize = ts;
            mHeightCanvas.width = 0;
            mHeightCanvas.height = 0;
            mLiveHeightDims = null; // force live canvas resync if edited next
            mHeightVersion++;
            informListeners();
        });
        img.src = dataUrl;
    }

    function ensureAutoHeightScale() {
        if (!(mConfig.heightScale > 0)) {
            mConfig.heightScale = Math.max(0.05, Math.round((mConfig.scale || 1) * 0.5 * 100) / 100);
            if (mParams && mParams.heightScale) mParams.heightScale.updateDisplay();
        }
    }

    /**
     * Get (or lazily create) the live in-memory Float32 HeightField for this image.
     * Preserves the picture's natural aspect ratio (max side 512 px) so on-canvas
     * brushes and the floating ImageChannelEditor share identical coordinates.
     */
    function getLiveHeightField() {
        if (mLiveField) return mLiveField;
        const nat = mTextureMaker.getNaturalSize ? mTextureMaker.getNaturalSize() : { width: 512, height: 512 };
        const [fw, fh] = fieldSizeFor(nat.width, nat.height, 512);
        mLiveField = createHeightField(fw, fh);
        return mLiveField;
    }

    function getLiveAlphaMask(w, h) {
        const ver = mTextureMaker.getTextureVersion ? mTextureMaker.getTextureVersion() : 0;
        if (mAlphaMaskCache && mAlphaMaskCache.version === ver && mAlphaMaskCache.w === w && mAlphaMaskCache.h === h) {
            return mAlphaMaskCache.mask;
        }
        const mask = mTextureMaker.getAlphaField ? mTextureMaker.getAlphaField(w, h) : null;
        if (mask) mAlphaMaskCache = { version: ver, w, h, mask };
        return mask;
    }

    /**
     * Upload a live HeightField (or dirty box [x0, y0, x1, y1] within it) directly
     * into the GPU height texture on every drag frame without PNG round-tripping.
     */
    function uploadLiveHeightFieldToGL(field, dirtyBox = null) {
        if (!mGL || !field || !field.width || !field.height) return;
        const fw = field.width, fh = field.height;
        const ts = Math.min(1024, Math.max(256, fw, fh));
        const dw = (fw >= fh) ? ts : Math.round(ts * fw / fh);
        const dh = (fw >= fh) ? Math.round(ts * fh / fw) : ts;
        const ox = Math.floor((ts - dw) / 2);
        const oy = Math.floor((ts - dh) / 2);

        const sameSize = (dw === fw && dh === fh);
        const needInit = !mLiveHeightCanvas
            || !mLiveHeightDims
            || mLiveHeightDims.fw !== fw
            || mLiveHeightDims.fh !== fh
            || mLiveHeightDims.ts !== ts;

        if (!mLiveHeightCanvas) mLiveHeightCanvas = document.createElement('canvas');
        const ctx = mLiveHeightCanvas.getContext('2d');
        if (!ctx) return;

        if (needInit) {
            mLiveHeightCanvas.width = ts;
            mLiveHeightCanvas.height = ts;
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, ts, ts);
            mLiveHeightImgData = (typeof ImageData !== 'undefined') ? new ImageData(fw, fh) : null;
            mLiveHeightDims = { fw, fh, ts, ox, oy, dw, dh };
        }

        if (mLiveHeightImgData) {
            const rect = writeHeightFieldToImageData(field, mLiveHeightImgData, needInit ? null : dirtyBox);
            if (rect) {
                const [x0, y0, x1, y1] = rect;
                if (sameSize) {
                    ctx.putImageData(mLiveHeightImgData, ox, oy, x0, y0, x1 - x0, y1 - y0);
                } else {
                    // Field is smaller than ts (e.g. small source image < 256px): draw scaled via temp canvas
                    if (!mHeightCanvas) mHeightCanvas = document.createElement('canvas');
                    if (mHeightCanvas.width !== fw || mHeightCanvas.height !== fh) {
                        mHeightCanvas.width = fw;
                        mHeightCanvas.height = fh;
                    }
                    const fctx = mHeightCanvas.getContext('2d');
                    if (fctx) {
                        fctx.putImageData(mLiveHeightImgData, 0, 0, x0, y0, x1 - x0, y1 - y0);
                        ctx.fillStyle = '#000';
                        ctx.fillRect(0, 0, ts, ts);
                        ctx.drawImage(mHeightCanvas, ox, oy, dw, dh);
                    }
                }
            }
        }

        if (!mHeightTex) {
            mHeightTex = twgl.createTexture(mGL, {
                min: mGL.LINEAR,
                mag: mGL.LINEAR,
                wrap: mGL.CLAMP_TO_EDGE,
                src: [0, 0, 0, 255],
            });
            mHeightTexSize = 0;
        }

        mGL.pixelStorei(mGL.UNPACK_FLIP_Y_WEBGL, true);
        if (mHeightTexSize !== ts) {
            twgl.setTextureFromElement(mGL, mHeightTex, mLiveHeightCanvas, {
                min: mGL.LINEAR,
                mag: mGL.LINEAR,
            });
            mHeightTexSize = ts;
        } else {
            mGL.pixelStorei(mGL.UNPACK_ALIGNMENT, 4);
            mGL.bindTexture(mGL.TEXTURE_2D, mHeightTex);
            mGL.texSubImage2D(mGL.TEXTURE_2D, 0, 0, 0, mGL.RGBA, mGL.UNSIGNED_BYTE, mLiveHeightCanvas);
            mGL.bindTexture(mGL.TEXTURE_2D, null);
        }
    }

    /**
     * Push a live drag frame of the HeightField directly to the GPU and trigger
     * an immediate screen re-render without recording an undo entry yet.
     */
    function updateLiveHeightField(field, dirtyBox = null, { autoScale = true } = {}) {
        if (!field || !field.width || !field.height) return;
        mLiveField = field;
        mHasLiveHeight = !isFlatField(field);
        if (autoScale && mHasLiveHeight) ensureAutoHeightScale();
        uploadLiveHeightFieldToGL(field, dirtyBox);
        mHeightVersion++;
        mEventDispatcher.dispatchEvent({
            type:        'imageChanged',
            target:      myself,
            live:        true,
            heightField: field,
            dirtyBox,
        });
    }

    function sampleHeightAt(u) {
        const scale = mConfig.heightScale || 0;
        if (!(scale > 0) || !(mHeightDataUrl || mHasLiveHeight) || !mLiveField || !u) return 0;
        const f = mLiveField;
        const sx = mConfig.flipX ? (0.5 - 0.5 * u[0]) : (0.5 + 0.5 * u[0]);
        const sy = mConfig.flipY ? (0.5 + 0.5 * u[1]) : (0.5 - 0.5 * u[1]);
        const ts = Math.max(f.width, f.height);
        const fx = (sx - 0.5) * ts + 0.5 * f.width;
        const fy = (sy - 0.5) * ts + 0.5 * f.height;
        if (fx < 0 || fx >= f.width || fy < 0 || fy >= f.height) return 0;
        const i0 = Math.max(0, Math.min(f.width - 1, Math.floor(fx)));
        const j0 = Math.max(0, Math.min(f.height - 1, Math.floor(fy)));
        return scale * f.data[j0 * f.width + i0];
    }

    function encodeFieldToDataUrl(field) {
        if (!field || isFlatField(field)) return null;
        try {
            const c = document.createElement('canvas');
            c.width = field.width;
            c.height = field.height;
            const ctx = c.getContext('2d');
            if (!ctx || typeof ImageData === 'undefined') return null;
            ctx.putImageData(new ImageData(heightFieldToRGBA(field), field.width, field.height), 0, 0);
            const url = c.toDataURL('image/png');
            c.width = 0;
            c.height = 0;
            return url;
        } catch (_e) {
            return null;
        }
    }

    /**
     * Commit the current live HeightField as a serializable PNG data URL and push
     * one undo step (called once on pointerup / stroke end).
     */
    function commitLiveHeightField({ recordUndo = true } = {}) {
        if (!mLiveField || isFlatField(mLiveField)) {
            mHasLiveHeight = false;
            const had = !!mHeightDataUrl;
            mHeightDataUrl = null;
            mHeightBytes = null;
            mHeightVersion++;
            onParamChanged();
            if (had && recordUndo) onCustomImagePicked();
            return null;
        }
        const url = encodeFieldToDataUrl(mLiveField);
        if (url) {
            mHeightDataUrl = url;
            mHeightBytes = pngDataUrlToBytes(url);
        }
        mHasLiveHeight = true;
        ensureAutoHeightScale();
        mHeightVersion++;
        onParamChanged();
        if (recordUndo) onCustomImagePicked();
        return mHeightDataUrl;
    }

    function setHeightMap(val, { autoScale = false, recordUndo = false, silent = false, skipUpload = false } = {}) {
        if (!val) {
            const had = !!(mHeightDataUrl || mHasLiveHeight);
            mHeightDataUrl = null;
            mHeightBytes = null;
            mLiveField = null;
            mHasLiveHeight = false;
            mLiveHeightDims = null;
            mHeightLoadGen++;
            mHeightVersion++;
            if (had && !silent) {
                onParamChanged();
                if (recordUndo) onCustomImagePicked();
            }
            return;
        }
        if (val instanceof Uint8Array) {
            mHeightBytes = val.slice();
            mHeightDataUrl = bytesToPngDataUrl(mHeightBytes);
        } else if (typeof val === 'string') {
            mHeightDataUrl = val;
            mHeightBytes = pngDataUrlToBytes(val);
        } else {
            return;
        }
        mHasLiveHeight = true;
        mHeightVersion++;
        if (autoScale) ensureAutoHeightScale();
        if (!skipUpload) {
            mLiveField = null;
            mLiveHeightDims = null;
            uploadHeightImage(mHeightDataUrl);
        }
        if (!silent) {
            onParamChanged();
            if (recordUndo) onCustomImagePicked();
        }
    }

    function getHeightEntry() {
        if (!mHeightDataUrl) return null;
        return { bytes: mHeightBytes || pngDataUrlToBytes(mHeightDataUrl), name: `${mConfig.id}_height.png`, dataUrl: mHeightDataUrl };
    }


    function setGroup(group){
        if(DEBUG)console.log(`${MYNAME}.setGroup()`, group);
        mGroup = group;
        if (mGL && mGroupData) {
            DataPacking.packGroupToSampler(mGL, mGroupData, mGroup);
        }
        informListeners();
        mNeedToRender = true;
    }

    function onTextureChange(){

        if(DEBUG)console.log(`${MYNAME}.onTextureChanged()`);
        mAlphaMaskCache = null;
        if (mValueUndo) mValueUndo.changed();
        informListeners();
        mNeedToRender = true;

    }

    function onCustomImagePicked(){
        if (mValueUndo) mValueUndo.step();
        if (mOnCustomImagePicked) mOnCustomImagePicked(myself);
    }

    function onParamChanged(){

        if(DEBUG)console.log(`${MYNAME}.onParamChanged()`);
        if (mValueUndo) mValueUndo.changed();
        informListeners();
        mNeedToRender = true;
    }

    // Wrap ParamObj('texture') so in-memory custom-image undo tokens ({ __sympixImgRef })
    // are transparently restored on undo/redo without altering normal document serialization.
    function wrapTextureParam(paramObj) {
        const baseSetValue = paramObj.setValue;
        return {
            ...paramObj,
            setValue: (value, initialize = false) => {
                const rawImg = value?.params ? value.params.image : value?.image;
                if (isImageRef(rawImg)) {
                    const entry = resolveImageRef(rawImg);
                    const copy = JSON.parse(JSON.stringify(value));
                    if (copy.params) delete copy.params.image;
                    else delete copy.image;
                    baseSetValue(copy, initialize);
                    if (mTextureMaker.setCustomImage) mTextureMaker.setCustomImage(entry);
                    return;
                }
                baseSetValue(value, initialize);
            },
        };
    }

    function getUndoSnapshot() {
        const snap = getParamValues(mParams);
        const custom = mTextureMaker.getCustomImage ? mTextureMaker.getCustomImage() : null;
        if (snap.texture && snap.texture.params) {
            snap.texture.params.image = captureImageRef(custom);
        }
        snap.heightMap = captureImageRef(getHeightEntry());
        return snap;
    }

    function applyUndoSnapshot(part) {
        if (!part || typeof part !== 'object') return;
        setParamValues(mParams, part, false);
        mNeedToRender = true;
    }

    function makeParams(cfg){
        let onc = onParamChanged;
        return {
            id:           ParamString({
                obj: cfg,
                key: 'id',
                onChange: () => {
                    const prev = mLastId;
                    const next = cfg.id;
                    mLastId = next;
                    if (mOnIdChange) mOnIdChange();
                    if (!mSuppressRename && !owned && prev && next && prev !== next) {
                        mEventDispatcher.dispatchEvent({ type: 'componentRenamed', target: myself, from: prev, to: next });
                    }
                    onParamChanged();
                },
            }),
            enabled:      ParamBool  ({obj: cfg, key: 'enabled',      name: 'visible',      onChange: onc}),
            resolution:   ParamChoice({obj: cfg, key: 'resolution',   choice: BUFFER_RESOLUTIONS, name: 'buffer size', onChange: onResolutionChanged}),
            transparency: ParamFloat ({obj: cfg, key: 'transparency', name: 'transparency', min: 0, max: 1, step: 0.01, onChange: onc}),
            useCrown:     ParamBool  ({obj: cfg, key: 'useCrown',     name: 'crown',        onChange: onc}),
            depth:        ParamFloat ({obj: cfg, key: 'depth',        name: 'depth (Z)',    step: 0.01, onChange: onc}),
            heightScale:  ParamFloat ({obj: cfg, key: 'heightScale',  name: 'height range', min: 0, max: 10, step: 0.01, onChange: onc}),
            heightMap:    ParamCustom({
                getValue: () => {
                    if (!mHeightDataUrl) return null;
                    const bytes = mHeightBytes || pngDataUrlToBytes(mHeightDataUrl);
                    if (!bytes) return null;
                    const store = getCurrentDocument()?.getBinaryStore();
                    if (store) {
                        const chunkName = store.getChunkName(`${cfg.id}_height`);
                        return store.register(chunkName, 'image/png', bytes, { filename: `${cfg.id}_height.png` });
                    }
                    return null;
                },
                setValue: (val) => {
                    if (val === null || val === undefined) {
                        setHeightMap(null, { silent: true });
                        return;
                    }
                    if (isImageRef(val)) {
                        const entry = resolveImageRef(val);
                        setHeightMap(entry ? (entry.dataUrl || entry.bytes) : null, { silent: true });
                        return;
                    }
                    const loader = getCurrentDocument()?.getBinaryLoader();
                    if (loader && BinaryLoader.isChunkSentinel(val)) {
                        const ref = loader.getChunkRef(BinaryLoader.chunkName(val));
                        if (ref && ref.isValid()) {
                            setHeightMap(ref.asUint8Array().slice(), { silent: true });
                        }
                        return;
                    }
                    if (typeof val === 'string' && val.startsWith('data:image/')) {
                        setHeightMap(val, { silent: true });
                    }
                },
                init: () => setHeightMap(null, { silent: true }),
            }),
            transform:    ParamGroup ({
                name:   'transform',
                params: {
                    centerX: ParamFloat({obj: cfg, key: 'centerX', name: 'X',      step: 0.01,            onChange: onc}),
                    centerY: ParamFloat({obj: cfg, key: 'centerY', name: 'Y',      step: 0.01,            onChange: onc}),
                    scale:   ParamFloat({obj: cfg, key: 'scale',   name: 'scale',  min: 0.01, step: 0.01, onChange: onc}),
                    angle:   ParamFloat({obj: cfg, key: 'angle',   name: 'angle',  step: 0.5,             onChange: onc}),
                    flipX:   ParamBool ({obj: cfg, key: 'flipX',   name: 'flip X', onChange: onc}),
                    flipY:   ParamBool ({obj: cfg, key: 'flipY',   name: 'flip Y', onChange: onc}),
                },
            }),
            texture:      wrapTextureParam(ParamObj({name: 'texture', obj: mTextureMaker})),
            adjust: ParamGroup({
                name: 'adjust',
                params: {
                    negative:     ParamBool ({obj: cfg, key: 'negative',        name: 'Negative',   onChange: onc}),
                    useOKLCH:     ParamBool ({obj: cfg, key: 'useOKLCH',        name: 'OKLCH',      onChange: onc}),
                    hueShift:     ParamFloat({obj: cfg, key: 'adjHueShift',     name: 'Hue',        min: -1, max: 1, step: 0.005, onChange: onc}),
                    satMult:      ParamFloat({obj: cfg, key: 'adjSatMult',      name: 'Saturation', min: 0,  max: 4, step: 0.01,  onChange: onc}),
                    lightOffset:  ParamFloat({obj: cfg, key: 'adjLightOffset',  name: 'Lightness',  min: -1, max: 1, step: 0.01,  onChange: onc}),
                    contrastMult: ParamFloat({obj: cfg, key: 'adjContrastMult', name: 'Contrast',   min: 0,  max: 4, step: 0.01,  onChange: onc}),
                }
            }),
        };
    }

    //
    // 
    //
    function setParamsMap(values, initialize = false) {
        if (mValueUndo) mValueUndo.changed(true, !!initialize);
        mSuppressRename = true;
        try {
            values = upgradeData(values);
            if (initialize && (!values || !('enabled' in values))) {
                mConfig.enabled = true;
            }
            if (initialize && (!values || !('resolution' in values))) {
                mConfig.resolution = '1024';
            }
            if (initialize && (!values || !('depth' in values))) {
                mConfig.depth = 0;
            }
            if (initialize && (!values || !('heightScale' in values))) {
                mConfig.heightScale = 0;
            }
            if (initialize && (!values || !('heightMap' in values))) {
                setHeightMap(null, { silent: true });
            }
            const prevRes = getResolution();
            setParamValues(mParams, values, initialize);
            mConfig.bufferWidth = nominalResolution();
            if (getResolution() !== prevRes) remakeBuffer();
            mLastId = mConfig.id;
        } finally {
            mSuppressRename = false;
        }
        if (mValueUndo) mValueUndo.rebase();
        if (initialize && mUndoHub) mUndoHub.clear();
    }

    // ── backward-compat migration ─────────────────────────────────────────────
    //
    //  Old preset files store centerX/centerY/scale/angle flat at the top level.
    //  New format nests them inside a 'transform' object.
    //
    function upgradeData(v) {
        const TRANSFORM_KEYS = ['centerX', 'centerY', 'scale', 'angle'];
        const hasOldFlat = !v.transform && TRANSFORM_KEYS.some(k => k in v);
        if (hasOldFlat) {
            if (DEBUG) console.log(`${MYNAME}.upgradeData(): migrating old transform format`);
            const transform = {};
            TRANSFORM_KEYS.forEach(k => {
                if (k in v) { transform[k] = v[k]; delete v[k]; }
            });
            v.transform = transform;
        }
        return v;
    }

    function informListeners(){


        mEventDispatcher.dispatchEvent({type: 'imageChanged', target: myself});
      
    }

    /**
     * @deprecated Use getPatternData().getMainBuffer() instead.
     */
    function getSimBuffer(){

        console.warn(`${MYNAME}.getSimBuffer() is deprecated. Use getPatternData().getMainBuffer() instead.`);
        if(false)console.log(`${MYNAME}.getSimBuffer()`, mRenderedBuffer);
        if(mNeedToRender){
            renderBuffer();
            mNeedToRender = false;
        }   

        return mRenderedBuffer;

    }

    function getPatternData(){

        if(false)console.log(`${MYNAME}.getPatternData()`, mRenderedBuffer);
        if(mNeedToRender && mGL && mRenderedBuffer){
            renderBuffer();
            mNeedToRender = false;
        }
        const data = makePatternData({mainBuffer: mRenderedBuffer});
        data.getComponentBuffer = (ids) => {
            const list = Array.isArray(ids) ? ids : [ids];
            return list.includes(mConfig.id) ? mRenderedBuffer : null;
        };
        return data;

    }
    
    //
    //  render buffer if needed 
    // 
    function renderBuffer(){
    
        let buf = mRenderedBuffer.read;
        mGL.viewport(0, 0, buf.width, buf.height);
        if (!mConfig.enabled) {
            clearImageBuffer(buf, [0, 0, 0, 0]);
            return;
        }

        let program = mPrograms.getProgram(mGL, 'renderImage');
        program.bind();

        clearImageBuffer(buf, [0.2, 0.7, 0.2, 1.]);

        let ctUni = { u_aspect: 1., u_scale: 1., u_rotation: 0, u_center: [0.,0.], u_pixelSize: 2./buf.width};
        program.setUniforms(ctUni);
        let cfg = mConfig;
        let a = -cfg.angle*TORADIANS;
        let scale = 0.5/cfg.scale;

        let imgUni = {
            uImageScale: [scale * Math.cos(a), scale*Math.sin(a)],
            uImageCenter: [cfg.centerX, cfg.centerY],
            uImageTransparency: cfg.transparency,
            uImage:             mTextureMaker.getTexture(),
            uCrownData:         mGroupData, 
            uUseCrown:          cfg.useCrown,
            uHueShift:          cfg.adjHueShift,
            uSatMult:           cfg.adjSatMult,
            uLightOffset:       cfg.adjLightOffset,
            uContrastMult:      cfg.adjContrastMult,
            uUseOKLCH:          cfg.useOKLCH,
            uFlipX:             cfg.flipX,
            uFlipY:             cfg.flipY,
            uNegative:          cfg.negative,
        };

        program.setUniforms(imgUni);
        
        program.blit(buf);

    }

    function clearImageBuffer(buffer, color){

        let gl = mGL;
        if(DEBUG)console.log(`${MYNAME}.clearImageBuffer() buffer: `, buffer, ' color: ', color);
        gl.bindFramebuffer(gl.FRAMEBUFFER, buffer.fbo);
        gl.disable(gl.BLEND);        
        gl.clearColor(color[0], color[1],color[2],color[3]);    
        gl.clear(gl.COLOR_BUFFER_BIT);

    }

    function createImageBuffer(gl, width) {
        // Single RGBA8 FBO wrapped with .read/.write compatibility (8x lighter than RGBA32F DoubleFBO)
        const fbo = createFBO(gl, width, width, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
        return {
            width,
            height: width,
            internalFormat: gl.RGBA8,
            format: gl.RGBA,
            type: gl.UNSIGNED_BYTE,
            texelSizeX: fbo.texelSizeX,
            texelSizeY: fbo.texelSizeY,
            read: fbo,
            write: fbo,
            swap() {},
        };
    }

    function getValue() {
        return {
            className: MYNAME,
            params:    getParamValues(mParams),
        };
    }

    function getParams(){
        return mParams;
    }

    function resetTransform() {
        mConfig.centerX = 0;
        mConfig.centerY = 0;
        mConfig.scale = 1;
        mConfig.angle = 0;
        mConfig.flipX = false;
        mConfig.flipY = false;
        if (mParams && mParams.transform) mParams.transform.updateDisplay();
        onParamChanged();
    }

    function resetFlips() {
        mConfig.flipX = false;
        mConfig.flipY = false;
        if (mParams && mParams.transform) mParams.transform.updateDisplay();
        onParamChanged();
    }

    function resetAdjust() {
        mConfig.negative = false;
        mConfig.useOKLCH = false;
        mConfig.adjHueShift = 0.0;
        mConfig.adjSatMult = 1.0;
        mConfig.adjLightOffset = 0.0;
        mConfig.adjContrastMult = 1.0;
        if (mParams && mParams.adjust) mParams.adjust.updateDisplay();
        onParamChanged();
    }

    function setEnabled(v) {
        const next = !!v;
        if (mConfig.enabled === next) return;
        mConfig.enabled = next;
        if (mParams && mParams.enabled) mParams.enabled.updateDisplay();
        onParamChanged();
    }

    function setTransparency(v) {
        const num = Number(v);
        const next = Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : 0;
        if (mConfig.transparency === next) return;
        mConfig.transparency = next;
        if (mParams && mParams.transparency) mParams.transparency.updateDisplay();
        onParamChanged();
    }

    function getTextureName() {
        if (mTextureMaker.getDisplayName) return mTextureMaker.getDisplayName();
        return mTextureMaker.texParams?.texName || '';
    }

    /**
     * Compact panel layout using ParamUiRow + ParamUiFolder while keeping
     * getParams() (JSON serialization) completely unchanged.
     */
    function resetDepth() {
        mConfig.depth = 0;
        mConfig.heightScale = 0;
        if (mParams && mParams.depth) mParams.depth.updateDisplay();
        if (mParams && mParams.heightScale) mParams.heightScale.updateDisplay();
        setHeightMap(null, { recordUndo: true });
        onParamChanged();
    }

    function setDepth(v) {
        const num = Number(v);
        if (!Number.isFinite(num) || mConfig.depth === num) return;
        mConfig.depth = num;
        if (mParams && mParams.depth) mParams.depth.updateDisplay();
        onParamChanged();
    }

    function setHeightScale(v) {
        const num = Number(v);
        const next = Number.isFinite(num) ? Math.max(0, Math.min(10, num)) : 0;
        if (mConfig.heightScale === next) return;
        mConfig.heightScale = next;
        if (mParams && mParams.heightScale) mParams.heightScale.updateDisplay();
        onParamChanged();
    }

    function getSourceUrl() {
        return mTextureMaker.getSourceUrl ? mTextureMaker.getSourceUrl() : null;
    }

    function getSpriteSpec() {
        return {
            id:            mConfig.id,
            names:         [mConfig.id],
            enabled:       !!mConfig.enabled,
            transform:     getTransform(),
            opacity:       Math.max(0, Math.min(1, 1 - (mConfig.transparency || 0))),
            depth:         mConfig.depth || 0,
            heightScale:   mConfig.heightScale || 0,
            word:          '',
            texture:       mTextureMaker.getTexture(),
            texVersion:    mTextureMaker.getTextureVersion ? mTextureMaker.getTextureVersion() : 0,
            groupData:     mGroupData,
            flipX:         !!mConfig.flipX,
            flipY:         !!mConfig.flipY,
            negative:      !!mConfig.negative,
            useOKLCH:      !!mConfig.useOKLCH,
            hueShift:      mConfig.adjHueShift,
            satMult:       mConfig.adjSatMult,
            lightOffset:   mConfig.adjLightOffset,
            contrastMult:  mConfig.adjContrastMult,
            hasHeight:     !!(mHeightDataUrl || mHasLiveHeight),
            heightTexture: mHeightTex,
            heightVersion: mHeightVersion,
        };
    }

    function getPanelParams({
        showId = true,
        showEnabled = true,
        showTransparency = true,
        hideBrowse = false,
        showLegacyBuffer = false,
        onPaintDepth = null,
    } = {}) {
        const tex = mTextureMaker.getParams();
        const tr  = mParams.transform;
        const adj = mParams.adjust;

        const out = {};
        if (showId) out.id = mParams.id;
        if (showEnabled) out.enabled = mParams.enabled;

        out.texName = tex.texName;
        if (!hideBrowse && tex.selectBtn) out.selectBtn = tex.selectBtn;
        out.image = tex.image;

        if (showTransparency) out.transparency = mParams.transparency;

        const trFolder = ParamUiFolder({ name: 'transform', open: true });
        out._trFolder = trFolder;

        const centerRow = ParamUiRow({
            name: 'center',
            tooltip: 'Image center (X, Y) in the pattern box',
            menu: () => [
                { label: 'Reset transform', title: 'Reset center, scale, angle, and flips', action: resetTransform },
                { label: 'Reset flips',     title: 'Clear horizontal and vertical flips',   action: resetFlips },
            ],
            menuTooltip: 'Transform commands',
        });
        out._centerRow = trFolder.contain(centerRow);
        out.centerX    = trFolder.contain(centerRow.contain(tr.centerX, { tooltip: 'Center X' }));
        out.centerY    = trFolder.contain(centerRow.contain(tr.centerY, { tooltip: 'Center Y' }));

        const scaleRow = ParamUiRow({ name: 'scale', tooltip: 'Image scale and rotation angle (degrees)' });
        out._scaleRow = trFolder.contain(scaleRow);
        out.scale     = trFolder.contain(scaleRow.contain(tr.scale, { tooltip: 'Scale' }));
        out.angle     = trFolder.contain(scaleRow.contain(tr.angle, { tooltip: 'Angle (degrees)' }));

        const flipRow = ParamUiRow({ name: 'flip', tooltip: 'Mirror the source image' });
        out._flipRow = trFolder.contain(flipRow);
        out.flipX    = trFolder.contain(flipRow.contain(tr.flipX, { label: 'X', tooltip: 'Flip horizontally' }));
        out.flipY    = trFolder.contain(flipRow.contain(tr.flipY, { label: 'Y', tooltip: 'Flip vertically' }));

        const adjFolder = ParamUiFolder({ name: 'color adjust', open: true });
        out._adjFolder = adjFolder;

        const adjModeRow = ParamUiRow({
            name: 'mode',
            menu: () => [
                { label: 'Reset adjustments', title: 'Restore default colors', action: resetAdjust },
            ],
            menuTooltip: 'Color adjustment commands',
        });
        out._adjModeRow  = adjFolder.contain(adjModeRow);
        out.negative     = adjFolder.contain(adjModeRow.contain(adj.negative, { label: 'Negative', tooltip: 'Invert image colors' }));
        out.useOKLCH     = adjFolder.contain(adjModeRow.contain(adj.useOKLCH, { label: 'OKLCH',    tooltip: 'Perceptually uniform OKLCH color space' }));
        out.hueShift     = adjFolder.contain(adj.hueShift);
        out.satMult      = adjFolder.contain(adj.satMult);
        out.lightOffset  = adjFolder.contain(adj.lightOffset);
        out.contrastMult = adjFolder.contain(adj.contrastMult);

        const depthFolder = ParamUiFolder({ name: 'depth & overlap', open: false });
        out._depthFolder = depthFolder;
        const depthRow = ParamUiRow({
            name: 'Z',
            tooltip: 'Base Z depth offset and painted depth commands',
            menu: () => [
                ...(onPaintDepth ? [{ label: 'Paint Depth (Z)\u2026', action: () => onPaintDepth(myself) }] : []),
                { label: 'Clear height map', disabled: !mHeightDataUrl, action: () => setHeightMap(null, { recordUndo: true }) },
                { label: 'Reset depth', action: resetDepth },
            ],
            menuTooltip: 'Depth & height-map commands',
        });
        out._depthRow   = depthFolder.contain(depthRow);
        out.depth       = depthFolder.contain(depthRow.contain(mParams.depth, { tooltip: 'Base Z depth offset (world units)' }));
        out.heightScale = depthFolder.contain(mParams.heightScale);
        if (onPaintDepth) {
            out._paintDepthBtn = depthFolder.contain(ParamFunc({
                name: 'Paint Depth (Z)\u2026',
                func: () => onPaintDepth(myself),
            }));
        }

        const texOpts = ParamUiFolder({ name: 'texture options', open: false });
        out._texOpts = texOpts;
        out.interpolation = texOpts.contain(tex.interpolation);
        out.texSize       = texOpts.contain(tex.texSize);
        out.showFrame     = texOpts.contain(tex.showFrame);
        if (showLegacyBuffer) {
            out.useCrown   = texOpts.contain(mParams.useCrown);
            out.resolution = texOpts.contain(mParams.resolution);
        }

        return out;
    }

    // the image's place in the pattern box (buffer coordinates): the square of
    // half side `scale` about (centerX, centerY), turned by `angle` degrees
    function getTransform(){
        return {
            centerX: mConfig.centerX || 0,
            centerY: mConfig.centerY || 0,
            scale:   (mConfig.scale === undefined) ? 1 : mConfig.scale,
            angle:   mConfig.angle || 0,
        };
    }

    // the pattern transform tool's write back: any of centerX, centerY, scale, angle
    function setTransform(t){
        if (!t) return;
        for (const k of ['centerX', 'centerY', 'scale', 'angle']) {
            if (Number.isFinite(t[k])) mConfig[k] = t[k];
        }
        if (mParams && mParams.transform) mParams.transform.updateDisplay();
        onParamChanged();
    }

    function getImage(){
        if(mNeedToRender){
            renderBuffer();
            mNeedToRender = false;
        }
        return mRenderedBuffer;
    }

    function loadImageBytes(bytes, name) {
        const p = mTextureMaker.getParams ? mTextureMaker.getParams() : mTextureMaker.mParams;
        if (p && p.image && p.image.setImageData) {
            p.image.setImageData(bytes, name);
            if (mValueUndo) mValueUndo.step();
        }
    }

    function getComponentTree() {
        return [{ id: mConfig.id, kind: 'image', children: [] }];
    }

    function getSelectedIds() {
        return mConfig.id ? [mConfig.id] : [];
    }

    let myself = {
        getClassName    : () => MYNAME,
        getName         : () => MYNAME,
        getId           : () => mConfig.id,
        setOnIdChange   : (cb) => { mOnIdChange = cb; },
        setOnCustomImagePicked: (cb) => { mOnCustomImagePicked = cb; },
        getCustomImage  : () => (mTextureMaker.getCustomImage ? mTextureMaker.getCustomImage() : null),
        setCustomImage  : (entry) => { if (mTextureMaker.setCustomImage) mTextureMaker.setCustomImage(entry); },
        addEventListener: addEventListener,
        removeEventListener: removeEventListener,
        dispose         : dispose,
        setGroup        : setGroup, 
        init            : init,
        getValue        : getValue,
        getParams       : getParams,
        getPanelParams  : getPanelParams,
        setParamsMap    : setParamsMap,
        isEnabled       : () => !!mConfig.enabled,
        setEnabled      : setEnabled,
        getTransparency : () => mConfig.transparency,
        setTransparency : setTransparency,
        getTextureName  : getTextureName,
        getSourceUrl    : getSourceUrl,
        usesCrown       : () => !!mConfig.useCrown,
        getDepth        : () => mConfig.depth || 0,
        setDepth        : setDepth,
        getHeightScale  : () => mConfig.heightScale || 0,
        setHeightScale  : setHeightScale,
        getHeightMap    : () => mHeightDataUrl,
        getHeightEntry  : getHeightEntry,
        setHeightMap    : setHeightMap,
        hasHeightMap    : () => !!(mHeightDataUrl || mHasLiveHeight),
        getLiveHeightField,
        getLiveAlphaMask,
        sampleHeightAt,
        updateLiveHeightField,
        commitLiveHeightField,
        resetDepth      : resetDepth,
        getSpriteSpec   : getSpriteSpec,
        hitAlpha        : (u) => (mTextureMaker.hitAlpha ? mTextureMaker.hitAlpha(u, !!mConfig.flipX, !!mConfig.flipY) : true),
        resetTransform  : resetTransform,
        resetFlips      : resetFlips,
        resetAdjust     : resetAdjust,
        setExportScale  : setExportScale,
        getBufferSizes  : getBufferSizes,
        getSimBuffer    : getSimBuffer,
        getPatternData  : getPatternData,
        getTransform    : getTransform,
        setTransform    : setTransform,
        getFlips        : () => ({ flipX: !!mConfig.flipX, flipY: !!mConfig.flipY }),
        getComponentTree: getComponentTree,
        getSelectedIds  : getSelectedIds,
        /** Load raw image file bytes (e.g. from OS drag-and-drop) into this pattern's texture. */
        loadImageBytes  : loadImageBytes,
        /** Open/toggle the built-in texture browser selector. */
        browseTexture   : () => {
            if (mTextureMaker._toggleSelector) mTextureMaker._toggleSelector();
        },
        setOpenDepthEditor: (fn) => { mOpenDepthEditor = (typeof fn === 'function') ? fn : null; },
        ...(!owned ? {
            createUITool: (toolPar = {}) => [
                createSymPixDepthTool({
                    getImages:                 () => [myself],
                    getSelectedId:             () => mConfig.id,
                    setSelectedId:             () => {},
                    getGroup:                  toolPar.getGroup,
                    getPatternTransformConfig: toolPar.getPatternTransformConfig,
                    getVisLayers:              toolPar.getVisLayers,
                    repaint:                   toolPar.repaint,
                    propertiesChanged:         toolPar.propertiesChanged,
                    getOpenDepthEditor:        () => mOpenDepthEditor,
                }),
            ],
        } : {}),
        // the pattern box may be placed by a bent pose (PatternPose.js): the pattern
        // transform tool then moves the image in the geometry of the group
        canBend         : () => true,
        ...(mUndoHub ? {
            pushUndo:           mUndoHub.pushUndo,
            undo:               mUndoHub.undo,
            redo:               mUndoHub.redo,
            canUndo:            mUndoHub.canUndo,
            canRedo:            mUndoHub.canRedo,
            undoLabel:          mUndoHub.undoLabel,
            redoLabel:          mUndoHub.redoLabel,
            addUndoFlush:       mUndoHub.addUndoFlush,
            getToolboxCommands: mUndoHub.getToolboxCommands,
        } : {}),
    };

    return myself;
}

//
//  factory of PatternImages
//
export const PatternImageCreator = {
        //
        create:         ()=> {return PatternImage();},
        getName:        () => {return `${MYNAME}-factory`;},
        getClassName:   ()=>{return `${MYNAME}`;}    
};

    

export { PatternImage };
