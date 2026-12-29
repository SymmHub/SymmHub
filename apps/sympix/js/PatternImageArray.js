import {
    EventDispatcher,
    makeMultiComponentPatternData,
    createFBO,
    enableBlending,
    SymRendererPrograms,
    ObjArray,
    ObjectFactory,
    ParamObjArray,
    ParamString,
    ParamBool,
    ParamFloat,
    ParamChoice,
    PatternImage,
    PatternImageCreator,
    SymPixSprites,
    computeExportResolution,
    setParamValues,
    createParamListUndo,
    captureImageRef,
    createSympixUndoHub,
    imageListNameProblem,
    createSymPixDepthTool,
} from './modules.js';

const MYNAME = 'PatternImageArray';
const DEBUG = false;
const SPRITE_RESOLUTIONS = ['512', '1024', '2048'];

// ─────────────────────────────────────────────────────────────────────────────
//  PatternImageArray
//
//  A pattern producer that owns an ordered collection of PatternImage
//  instances and packages them as a single-layer, multi-component PatternData.
//
//  Exposes:
//    - unified UndoStack (pushUndo/undo/redo/canUndo/canRedo/getToolboxCommands)
//    - component tree & selection (getComponentTree/getSelectedIds/setSelectedId)
//    - componentRenamed events (including on undo/redo of renames)
//    - multi-image composite getComponentBuffer(['img1', 'img2']) for ParamImageList
//
// ─────────────────────────────────────────────────────────────────────────────
function PatternImageArray(options = {}) {

    const mEventDispatcher = new EventDispatcher();

    const mPatternFactory = ObjectFactory({
        infoArray: [
            { name: 'PatternImage', creator: () => PatternImage({ owned: true }) },
        ],
        defaultName: 'PatternImage',
    });

    const initialCount = Math.max(1, Number.isInteger(options.initialCount) ? options.initialCount : 2);
    const initialChildren = Array.from({ length: initialCount }, () => PatternImage({ owned: true }));

    let mConfig = {
        id: 'imgarray',
        active: true,
        transparency: 0,
        sprites: options.sprites !== undefined ? !!options.sprites : true,
        spriteResolution: '1024',
        images: ObjArray({
            children: initialChildren,
        }),
    };
    let mParams  = null;
    let mGLCtx   = null;
    let mGroup   = null;
    let mSpriteSet = null;
    let mExportSpriteSize = 0;
    let mLastPtc = { centerX: 0, centerY: 0, scale: 0.5, angle: 0, bendX: 0, bendY: 0 };

    // Active/selected child image id (synced with PatternBoxTool canvas selection & UI)
    let mSelectedId = null;
    let mOpenDepthEditor = null;

    // Track last-known id per child object so any rename (UI dialog, direct id edit,
    // or undo/redo) emits 'componentRenamed' without clobbering ParamObjArray's hook.
    // Newly created children stay in mFreshChildren for the current microtask so
    // duplicateChild / insertChild initializing their real id never emits a spurious rename.
    const mKnownIds = new WeakMap();
    const mFreshChildren = new WeakSet();
    const mWiredChildren = new WeakSet();
    let mSuppressRename = false;
    mConfig.images.getChildren().forEach(img => mKnownIds.set(img, img.getId()));

    // Cached composite FBOs for multi-id coset entries ('img1+img2')
    const mCompositeCache = new Map();

    // Unified workspace undo stack (shared with Visualization, Transforms, Symmetry, PatternBox)
    const mUndoHub = createSympixUndoHub({
        onChange: () => mEventDispatcher.dispatchEvent({ type: 'undoChanged', target: myself }),
    });
    let mListUndo = null;

    // Factory wrapper: initializes, propagates group, and subscribes each newly created child.
    let mInitializingFactory = null;

    function wireChild(image, glContext, { fresh = false } = {}) {
        if (glContext) image.init(glContext);
        if (mGroup) image.setGroup(mGroup);
        if (!mWiredChildren.has(image)) {
            mWiredChildren.add(image);
            image.addEventListener('imageChanged', onImageChanged);
            if (image.setOnCustomImagePicked) {
                image.setOnCustomImagePicked(() => {
                    if (mListUndo) mListUndo.step();
                });
            }
        }
        mKnownIds.set(image, image.getId());
        if (fresh) {
            mFreshChildren.add(image);
            queueMicrotask(() => mFreshChildren.delete(image));
        }
    }

    // Wire initial children eagerly so events and undo hooks work even before init(glContext)
    mConfig.images.getChildren().forEach(img => wireChild(img, null));

    function makeInitializingFactory(glContext) {
        return {
            getNames:         mPatternFactory.getNames,
            getDefaultName:   mPatternFactory.getDefaultName,
            getDefaultObject: mPatternFactory.getDefaultObject,
            class2name:       mPatternFactory.class2name,
            getObject: (name) => {
                const image = mPatternFactory.getObject(name);
                wireChild(image, glContext, { fresh: true });
                return image;
            },
        };
    }

    // ── event interface ──────────────────────────────────────────────────────

    function addEventListener(evtType, listener) {
        if (DEBUG) console.log(`${MYNAME}.addEventListener()`, evtType);
        mEventDispatcher.addEventListener(evtType, listener);
    }

    function removeEventListener(evtType, listener) {
        mEventDispatcher.removeEventListener(evtType, listener);
    }

    function dispose(glOverride = null) {
        const gl = glOverride || (mGLCtx && mGLCtx.gl) || null;
        clearCompositeCache();
        if (mSpriteSet && typeof mSpriteSet.free === 'function') {
            try { mSpriteSet.free(); } catch (_) { /* ignore */ }
        }
        mSpriteSet = null;
        for (const child of mConfig.images.getChildren()) {
            if (child && typeof child.removeEventListener === 'function') {
                child.removeEventListener('imageChanged', onImageChanged);
            }
            if (child && typeof child.dispose === 'function') {
                try { child.dispose(gl); } catch (_) { /* ignore */ }
            }
        }
        mGLCtx = null;
    }

    function informListeners() {
        mEventDispatcher.dispatchEvent({ type: 'imageChanged', target: myself });
    }

    function syncKnownIds(emitRenames = true) {
        const children = mConfig.images.getChildren();
        let selectionUpdated = false;
        for (const child of children) {
            const cur = child.getId ? child.getId() : '';
            if (mKnownIds.has(child)) {
                const prev = mKnownIds.get(child);
                if (prev !== cur) {
                    mKnownIds.set(child, cur);
                    if (mSelectedId === prev) {
                        mSelectedId = cur;
                        selectionUpdated = true;
                    }
                    if (emitRenames && !mSuppressRename && !mFreshChildren.has(child) && prev && cur) {
                        mEventDispatcher.dispatchEvent({
                            type:   'componentRenamed',
                            target: myself,
                            from:   prev,
                            to:     cur,
                        });
                    }
                }
            } else {
                mKnownIds.set(child, cur);
            }
        }
        if (mSelectedId && !children.some(c => c.getId && c.getId() === mSelectedId)) {
            mSelectedId = null;
            selectionUpdated = true;
        }
        if (selectionUpdated) {
            mEventDispatcher.dispatchEvent({ type: 'selectionChanged', target: myself, id: mSelectedId });
        }
    }

    function onImageChanged(evt) {
        if (evt && evt.live) {
            mEventDispatcher.dispatchEvent({
                type:        'imageChanged',
                target:      myself,
                source:      evt.target,
                live:        true,
                heightField: evt.heightField,
                dirtyBox:    evt.dirtyBox,
            });
            return;
        }
        syncKnownIds(true);
        if (mListUndo) mListUndo.changed(false, false);
        informListeners();
    }

    // ── undo proxy for ParamObjArray('images') ───────────────────────────────
    // Enriches snapshots with compact in-memory custom-image tokens so custom
    // dropped/picked images round-trip cleanly through ParamListUndo.
    function makeImagesUndoProxy() {
        return {
            getValue: () => {
                const raw = mParams.images.getValue();
                const items = mParams.images.getItems();
                const list = raw?.params?.children;
                if (Array.isArray(list)) {
                    for (let i = 0; i < list.length && i < items.length; i++) {
                        const child = items[i]?.obj;
                        const custom = child?.getCustomImage ? child.getCustomImage() : null;
                        if (list[i]?.params?.texture?.params) {
                            list[i].params.texture.params.image = captureImageRef(custom);
                        }
                        if (list[i]?.params && child?.getHeightEntry) {
                            list[i].params.heightMap = captureImageRef(child.getHeightEntry());
                        }
                    }
                }
                return raw;
            },
            setValue:      (v, init) => mParams.images.setValue(v, init),
            getItems:      () => mParams.images.getItems(),
            insertChild:   (v, i) => mParams.images.insertChild(v, i),
            removeChildAt: (i) => mParams.images.removeChildAt(i),
            moveChildTo:   (from, to) => mParams.images.moveChildTo(from, to),
            setChildId:    (i, id) => mParams.images.setChildId(i, id),
        };
    }

    function ensureUndoRecorder() {
        if (mListUndo || !mParams) return;
        mListUndo = createParamListUndo({
            param:     makeImagesUndoProxy(),
            push:      (entry) => mUndoHub.pushUndo(entry),
            label:     'pattern',
            prefer:    () => getSelectedId(),
            onApplied: (obj) => {
                if (obj && obj.getId) setSelectedId(obj.getId());
                syncKnownIds(true);
                informListeners();
            },
        });
        mUndoHub.addUndoFlush(() => mListUndo.flush());
    }

    // ── lifecycle ────────────────────────────────────────────────────────────

    function init(glContext) {

        if (DEBUG) console.log(`${MYNAME}.init()`, glContext);

        mGLCtx = glContext;
        mInitializingFactory = makeInitializingFactory(glContext);

        // Initialize every child PatternImage with the GL context
        // and subscribe to its changes so we can propagate them upward.
        mConfig.images.getChildren().forEach(image => {
            wireChild(image, glContext);
        });

        mParams = makeParams();
        ensureUndoRecorder();
    }

    // ── group propagation ─────────────────────────────────────────────────────

    function setGroup(group) {
        if (DEBUG) console.log(`${MYNAME}.setGroup()`, group);
        mGroup = group;
        mConfig.images.getChildren().forEach(image => image.setGroup(group));
        informListeners();
    }

    // ── params ────────────────────────────────────────────────────────────────
    //
    //  Each PatternImage's params are nested under its component name.

    function onParamChanged() {
        syncKnownIds(true);
        if (mListUndo) mListUndo.changed(false, false);
        informListeners();
    }

    function nominalSpriteSize() {
        return parseInt(mConfig.spriteResolution, 10) || 1024;
    }

    function getSpriteSize() {
        return mExportSpriteSize || nominalSpriteSize();
    }

    function onSpritesChanged() {
        const res = String(nominalSpriteSize());
        if (mSpriteSet) mSpriteSet.setSize(getSpriteSize());
        for (const child of mConfig.images.getChildren()) {
            const p = child.getParams ? child.getParams() : null;
            if (p && p.resolution && p.resolution.getValue() !== res) {
                p.resolution.setValue(res);
            }
        }
        onParamChanged();
    }

    function makeParams() {
        return {
            id:               ParamString({ obj: mConfig, key: 'id', onChange: onParamChanged }),
            active:           ParamBool({ obj: mConfig, key: 'active', onChange: onParamChanged }),
            transparency:     ParamFloat({ obj: mConfig, key: 'transparency', onChange: onParamChanged }),
            sprites:          ParamBool({ obj: mConfig, key: 'sprites', name: 'sprites', onChange: onSpritesChanged }),
            spriteResolution: ParamChoice({ obj: mConfig, key: 'spriteResolution', choice: SPRITE_RESOLUTIONS, name: 'resolution', onChange: onSpritesChanged }),
            images:           ParamObjArray({ obj: mConfig, key: 'images', onChange: onParamChanged, factory: mInitializingFactory }),
        };
    }

    function getParams() {
        if (!mParams) {
            if (!mInitializingFactory) mInitializingFactory = makeInitializingFactory(mGLCtx);
            mParams = makeParams();
            ensureUndoRecorder();
        }
        return mParams;
    }

    // ── old documents ─────────────────────────────────────────────────────────
    //
    //  ParamObj hands a saved pattern to setParamsMap. A document saved by a
    //  page whose pattern was a single PatternImage (the orbifold page before
    //  2026-11-11) has the image's keys at the top and no `images`: it becomes
    //  the array's one image.
    //
    function setParamsMap(values, initialize = false) {
        const params = getParams();
        if (mListUndo) mListUndo.changed(true, !!initialize);
        mSuppressRename = true;
        try {
            const upgraded = upgradeData(values);
            if (initialize && (!upgraded || !('sprites' in upgraded))) {
                mConfig.sprites = true;
            }
            if (initialize && (!upgraded || !('spriteResolution' in upgraded))) {
                mConfig.spriteResolution = '1024';
            }
            setParamValues(params, upgraded, initialize);
            if (mSpriteSet) mSpriteSet.setSize(getSpriteSize());
            syncKnownIds(false);
        } finally {
            mSuppressRename = false;
        }
        if (mListUndo) mListUndo.rebase();
        if (initialize) mUndoHub.clear();
        informListeners();
    }

    const IMAGE_KEYS = ['texture', 'transform', 'useCrown', 'adjust', 'flipX', 'flipY', 'centerX', 'centerY', 'scale', 'angle', 'transparency'];

    function upgradeData(v) {
        if (!v || typeof v !== 'object' || v.images || !IMAGE_KEYS.some(k => k in v)) return v;
        if (DEBUG) console.log(`${MYNAME}.upgradeData(): a single image document`);
        const image = {};
        for (const k of Object.keys(v)) {
            if (k === 'active') continue;
            image[k] = v[k];
        }
        return {
            ...(('active' in v) ? { active: v.active } : {}),
            images: { className: 'ObjArray', params: { id: '', children: [{ className: 'PatternImage', params: image }] } },
        };
    }

    // ── selection & component tree (for ParamImageList chips & PatternBoxTool) ─

    function getSelectedId() {
        if (!mSelectedId) return null;
        const exists = mConfig.images.getChildren().some(img => img.getId && img.getId() === mSelectedId);
        return exists ? mSelectedId : null;
    }

    function setSelectedId(id) {
        const next = (id && mConfig.images.getChildren().some(img => img.getId && img.getId() === id)) ? id : null;
        if (next === mSelectedId) return;
        mSelectedId = next;
        mEventDispatcher.dispatchEvent({ type: 'selectionChanged', target: myself, id: mSelectedId });
    }

    function getActiveImage() {
        const children = mConfig.images.getChildren();
        if (!children.length) return null;
        const sel = getSelectedId();
        if (sel) {
            const match = children.find(img => img.getId && img.getId() === sel);
            if (match) return match;
        }
        return children[0];
    }

    function getComponentTree() {
        return mConfig.images.getChildren().map((img, i) => ({
            id:       img.getId ? img.getId() : `image_${i}`,
            kind:     'image',
            children: [],
        }));
    }

    function getSelectedIds() {
        const sel = getSelectedId();
        return sel ? [sel] : [];
    }

    // ── image list management (used by SymPixPatternPanel LayerList & drop) ──

    function getImages() {
        return mConfig.images.getChildren().slice();
    }

    function addImage(index) {
        const params = getParams();
        const children = mConfig.images.getChildren();
        const at = (typeof index === 'number') ? Math.max(0, Math.min(index, children.length)) : children.length;
        const img = params.images.addChild('PatternImage', at);
        if (img && img.getId) setSelectedId(img.getId());
        return img;
    }

    function duplicateImage(index) {
        const params = getParams();
        const children = mConfig.images.getChildren();
        if (index < 0 || index >= children.length) return null;
        const src = children[index];
        const custom = src?.getCustomImage ? src.getCustomImage() : null;
        const heightUrl = src?.getHeightMap ? src.getHeightMap() : null;
        const copy = params.images.duplicateChild(index);
        if (copy && custom && copy.setCustomImage) {
            copy.setCustomImage(custom);
        }
        if (copy && heightUrl && copy.setHeightMap) {
            copy.setHeightMap(heightUrl, { silent: true });
        }
        if (copy && copy.getId) setSelectedId(copy.getId());
        return copy;
    }

    function removeImage(index) {
        const params = getParams();
        const children = mConfig.images.getChildren();
        if (children.length <= 1 || index < 0 || index >= children.length) return false;
        const wasSelected = children[index]?.getId?.() === mSelectedId;
        params.images.removeChildAt(index);
        if (wasSelected) {
            const remaining = mConfig.images.getChildren();
            const next = remaining[Math.min(index, remaining.length - 1)];
            setSelectedId(next?.getId ? next.getId() : null);
        }
        return true;
    }

    function moveImage(from, to) {
        const params = getParams();
        params.images.moveChildTo(from, to);
    }

    function renameImage(index, newName) {
        const name = String(newName ?? '').trim();
        const problem = imageListNameProblem(name);
        if (problem) return problem;
        const children = mConfig.images.getChildren();
        if (index < 0 || index >= children.length) return 'Image not found';
        const current = children[index];
        if (current.getId && current.getId() === name) return null;
        if (children.some((c, i) => i !== index && c.getId && c.getId() === name)) {
            return `"${name}" is already used`;
        }
        const params = getParams();
        params.images.setChildId(index, name);
        return null;
    }

    function addImageFromBytes(bytes, name = '', { recordUndo = true } = {}) {
        if (!bytes) return null;
        const img = addImage();
        if (img && img.loadImageBytes) {
            img.loadImageBytes(bytes, name);
        }
        if (recordUndo && mListUndo) mListUndo.step();
        return img;
    }

    function addImagesFromBytes(entries) {
        if (!Array.isArray(entries) || !entries.length) return [];
        const added = [];
        for (const entry of entries) {
            if (!entry || !entry.bytes) continue;
            const img = addImageFromBytes(entry.bytes, entry.name || '', { recordUndo: false });
            if (img) added.push(img);
        }
        if (added.length && mListUndo) mListUndo.step();
        return added;
    }

    // ── the images' places, for the pattern transform tool ───────────────────
    //
    //  one entry per image: its id and its place in the pattern box
    //  (PatternImage.getTransform / setTransform)
    //
    function getImageTransforms() {
        return mConfig.images.getChildren()
            .filter(img => img.getTransform && (!img.isEnabled || img.isEnabled()))
            .map((img, i) => ({
                id:         img.getId ? img.getId() : `image_${i}`,
                get:        () => img.getTransform(),
                set:        (t) => img.setTransform(t),
                hitAlpha:       (u) => (img.hitAlpha ? img.hitAlpha(u) : true),
                getOpacity:     () => (img.getTransparency ? Math.max(0, Math.min(1, 1 - img.getTransparency())) : 1),
                getDepth:       () => (img.getDepth ? img.getDepth() : 0),
                getHeightScale: () => (img.getHeightScale ? img.getHeightScale() : 0),
                hasHeightMap:   () => (img.hasHeightMap ? img.hasHeightMap() : false),
                getHeightAt:    (u) => (img.sampleHeightAt ? img.sampleHeightAt(u) : 0),
                getFlips: () => {
                    const tr = img.getParams?.()?.transform;
                    return {
                        flipX: !!(tr && tr.flipX && tr.flipX.getValue()),
                        flipY: !!(tr && tr.flipY && tr.flipY.getValue()),
                    };
                },
                setFlips: (f) => {
                    const tr = img.getParams?.()?.transform;
                    if (!tr || !f) return;
                    if ('flipX' in f && tr.flipX) tr.flipX.setValue(!!f.flipX);
                    if ('flipY' in f && tr.flipY) tr.flipY.setValue(!!f.flipY);
                },
                reset: () => { if (img.resetTransform) img.resetTransform(); },
            }));
    }

    // ── PatternData (including multi-ID composite buffers for img1+img2) ─────

    function clearCompositeCache() {
        const gl = mGLCtx?.gl;
        if (gl) {
            for (const entry of mCompositeCache.values()) {
                const dfbo = entry?.buffer;
                if (!dfbo) continue;
                const fbos = (dfbo.write && dfbo.write !== dfbo.read) ? [dfbo.read, dfbo.write] : [dfbo.read];
                for (const fbo of fbos) {
                    if (!fbo) continue;
                    if (fbo.fbo && gl.deleteFramebuffer) gl.deleteFramebuffer(fbo.fbo);
                    if (Array.isArray(fbo.textures) && gl.deleteTexture) {
                        fbo.textures.forEach(t => gl.deleteTexture(t));
                    } else if (fbo.texture && gl.deleteTexture) {
                        gl.deleteTexture(fbo.texture);
                    }
                }
            }
        }
        mCompositeCache.clear();
    }

    function canUseSprites(ptc, children) {
        if (!mConfig.sprites) return false;
        // Bent Möbius poses require the folded pattern-box buffer
        if (ptc && (ptc.bendX || ptc.bendY)) return false;
        // Per-image internal crown baking uses the folded pattern-box buffer
        if (children.some(c => c.usesCrown && c.usesCrown())) return false;
        return true;
    }

    function needsFoldedBuffers(visLayers, usingSprites) {
        if (!usingSprites) return true;
        if (!Array.isArray(visLayers) || !visLayers.length) return true;
        return visLayers.some(vl => vl && vl.enabled && (!vl.usesPatternBuffer || vl.usesPatternBuffer()));
    }

    function setExportScale(scale) {
        const s = (Number.isFinite(scale) && scale > 1) ? scale : 1;
        const children = mConfig.images.getChildren();
        const count = Math.max(1, children.length);
        const gl = mGLCtx?.gl;
        let maxSide = 4096;
        if (gl && gl.getParameter) {
            const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 4096;
            const maxRb  = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || maxTex;
            maxSide = Math.min(maxTex, maxRb);
        }
        for (const child of children) {
            if (child.setExportScale) child.setExportScale(s, { count, maxSide });
        }
        const nomSprite = nominalSpriteSize();
        let nextSprite = 0;
        if (s > 1) {
            // RGBA8 color + R8 height = 5 bytes/texel
            const computed = computeExportResolution(nomSprite, s, { maxSide, count, bytesPerTexel: 5 });
            if (computed > nomSprite) nextSprite = computed;
        }
        if (nextSprite !== mExportSpriteSize) {
            mExportSpriteSize = nextSprite;
            if (mSpriteSet) mSpriteSet.setSize(getSpriteSize());
        }
        clearCompositeCache();
    }

    function getBufferSizes() {
        const spriteSize = getSpriteSize();
        return mConfig.images.getChildren().map(img => ({
            id: img.getId ? img.getId() : '',
            ...(img.getBufferSizes ? img.getBufferSizes() : {}),
            spriteSize,
        }));
    }

    function compositeBuffers(keyId, buffers) {
        const gl = mGLCtx?.gl;
        if (!gl || !buffers.length) return buffers[0] || null;
        if (buffers.length === 1) return buffers[0];

        const size = Math.max(...buffers.map(b => b.width || 1024));
        const key = `${size}:${keyId}`;
        let entry = mCompositeCache.get(key);
        if (!entry || entry.width !== size) {
            const fbo = createFBO(gl, size, size, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.LINEAR);
            const buffer = {
                width: size, height: size,
                internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE,
                texelSizeX: fbo.texelSizeX, texelSizeY: fbo.texelSizeY,
                read: fbo, write: fbo, swap() {},
            };
            entry = { buffer, width: size };
            mCompositeCache.set(key, entry);
        }
        const target = entry.buffer.read;
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.viewport(0, 0, target.width, target.height);
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const copyProg = SymRendererPrograms.getProgram(gl, 'copy');
        copyProg.bind();
        enableBlending(gl);
        const uvUni = { u_aspect: 1, u_scale: 0.5, u_rotation: 0, u_center: [0.5, 0.5], uMipmapLevel: 0 };
        for (const buf of buffers) {
            copyProg.setUniforms({ ...uvUni, uInput: buf.read });
            copyProg.blit(target);
        }
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return entry.buffer;
    }

    function getPatternData(renderParams = {}) {

        if (DEBUG) console.log(`${MYNAME}.getPatternData()`);

        const children = mConfig.images.getChildren();
        const ptc = (renderParams && renderParams.patternTransConfig) ? renderParams.patternTransConfig : mLastPtc;
        mLastPtc = ptc;
        const visLayers = (renderParams && Array.isArray(renderParams.visLayers)) ? renderParams.visLayers : [];
        const useSprites = canUseSprites(ptc, children);
        const renderFolded = needsFoldedBuffers(visLayers, useSprites);

        let spriteData = null;
        if (useSprites && mGLCtx && mGLCtx.gl) {
            if (!mSpriteSet) mSpriteSet = SymPixSprites({ gl: mGLCtx.gl, size: getSpriteSize() });
            const specs = children
                .filter(img => !img.isEnabled || img.isEnabled())
                .map(img => (img.getSpriteSpec ? img.getSpriteSpec() : null))
                .filter(Boolean);
            mSpriteSet.update(specs, ptc);
            spriteData = mSpriteSet.getData();
        }

        // Lazy folded-buffer materialization: skip baking per-image folded FBOs
        // when all enabled visualization layers sample sprites directly.
        const bufMap = new Map();
        const getChildBuf = (image, i) => {
            const name = image.getId ? image.getId() : `image_${i}`;
            if (!bufMap.has(name)) {
                bufMap.set(name, image.getPatternData().getMainBuffer());
            }
            return bufMap.get(name);
        };

        const components = children.map((image, i) => ({
            name:   image.getId ? image.getId() : `image_${i}`,
            buffer: renderFolded ? getChildBuf(image, i) : null,
        }));

        const data = makeMultiComponentPatternData({ components });
        if (!renderFolded) {
            data.getMainBuffer = () => (children.length ? getChildBuf(children[0], 0) : null);
        }
        data.getComponentBuffer = (ids) => {
            if (!Array.isArray(ids)) {
                const idx = children.findIndex((c, i) => (c.getId ? c.getId() : `image_${i}`) === ids);
                return idx >= 0 ? getChildBuf(children[idx], idx) : null;
            }
            const wanted = new Set(ids);
            // Preserve the array's bottom-to-top drawing order
            const matched = [];
            for (let i = 0; i < children.length; i++) {
                const name = children[i].getId ? children[i].getId() : `image_${i}`;
                if (wanted.has(name)) {
                    const buf = getChildBuf(children[i], i);
                    if (buf) matched.push({ name, buffer: buf });
                }
            }
            if (!matched.length) return null;
            if (matched.length === 1) return matched[0].buffer;
            return compositeBuffers(matched.map(c => c.name).join('\x00'), matched.map(c => c.buffer));
        };
        if (spriteData) {
            data.getSprites = () => spriteData;
        }
        return data;

    }

    // ── public interface ──────────────────────────────────────────────────────

    const myself = {
        getName:        () => MYNAME,
        getClassName:   () => MYNAME, 
        addEventListener,
        removeEventListener,
        dispose,
        setGroup,
        init,
        getParams,
        setParamsMap,
        getPatternData,
        getImageTransforms,
        getComponentTree,
        getSelectedId,
        setSelectedId,
        getSelectedIds,
        setExportScale,
        getBufferSizes,
        usesSprites:         () => canUseSprites(mLastPtc, mConfig.images.getChildren()),
        isSpritesEnabled:    () => !!mConfig.sprites,
        setSpritesEnabled:   (v) => { mConfig.sprites = !!v; mParams?.sprites?.updateDisplay(); onSpritesChanged(); },
        getSpriteResolution: () => mConfig.spriteResolution,
        setSpriteResolution: (v) => { mConfig.spriteResolution = String(v); mParams?.spriteResolution?.updateDisplay(); onSpritesChanged(); },
        getImages,
        addImage,
        duplicateImage,
        removeImage,
        moveImage,
        renameImage,
        addImageFromBytes,
        addImagesFromBytes,
        loadImageBytes: (bytes, name, targetId = null) => {
            const target = targetId
                ? mConfig.images.getChildren().find(img => img.getId && img.getId() === targetId)
                : getActiveImage();
            if (target && target.loadImageBytes) {
                target.loadImageBytes(bytes, name);
                if (mListUndo) mListUndo.step();
            }
        },
        browseTexture: (targetId = null) => {
            const target = targetId
                ? mConfig.images.getChildren().find(img => img.getId && img.getId() === targetId)
                : getActiveImage();
            if (target && target.browseTexture) target.browseTexture();
        },
        setOpenDepthEditor: (fn) => { mOpenDepthEditor = (typeof fn === 'function') ? fn : null; },
        createUITool: (toolPar = {}) => [
            createSymPixDepthTool({
                getImages,
                getSelectedId,
                setSelectedId,
                getGroup:                  toolPar.getGroup,
                getPatternTransformConfig: toolPar.getPatternTransformConfig || (() => mLastPtc),
                getVisLayers:              toolPar.getVisLayers,
                repaint:                   toolPar.repaint,
                propertiesChanged:         toolPar.propertiesChanged,
                getOpenDepthEditor:        () => mOpenDepthEditor,
            }),
        ],
        // unified workspace undo/redo (shared with Visualization, Transforms, Symmetry, PatternBox)
        pushUndo:           mUndoHub.pushUndo,
        undo:               mUndoHub.undo,
        redo:               mUndoHub.redo,
        canUndo:            mUndoHub.canUndo,
        canRedo:            mUndoHub.canRedo,
        undoLabel:          mUndoHub.undoLabel,
        redoLabel:          mUndoHub.redoLabel,
        addUndoFlush:       mUndoHub.addUndoFlush,
        getToolboxCommands: mUndoHub.getToolboxCommands,
        // the pattern box may be placed by a bent pose (PatternPose.js): the pattern
        // transform tool then moves the images in the geometry of the group
        canBend: () => true,
    };

    return myself;

} // PatternImageArray()


// ─────────────────────────────────────────────────────────────────────────────
//  Factory / creator
// ─────────────────────────────────────────────────────────────────────────────
const PatternImageArrayCreator = {
    create:       (options) => PatternImageArray(options),
    getName:      () => `${MYNAME}-factory`,
    getClassName: () => MYNAME,
};

export { PatternImageArray, PatternImageArrayCreator };
