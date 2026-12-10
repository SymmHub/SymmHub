import {
    drawItem,
    drawItemHeights,
    drawQuadHeightCanvas,
    drawItemMask,
    heightSource,
    heightScaleOf,
    writeHeightFieldToImageData,
    isFlatField,
    getImagesVersion,
    hasImage,
    showWarningBanner,
    computeSignedDistanceField,
} from './modules.js';

//
//  Sprites - every item of the drawing in a buffer of its own
//
//  A sprite is one item rasterized unfolded into a square buffer around its
//  bounding box (world coordinates), as a sympix image is drawn into its
//  pattern box. The buffers are the layers of one texture array (RGBA8,
//  size x size x capacity) the colour layers sample: for a pixel they find
//  the tiles meeting a sprite's box and sample the sprite where the tile's
//  map sends the pixel, so an item is shown at its own place with its copies
//  everywhere, never folded. A sprite is drawn again only when its item
//  changed.
//
//  A picture with a height channel (docs/symdraw_images_ui_plan.md 4.4.2)
//  also has its heights drawn into a second texture array of the same layout
//  (R8: the height 0 to 1), made when the first one is shown; the sprite's
//  heightScale (world units, 0 without heights) is how far a height of 1
//  moves its copies in the depth sort.
//

const MYNAME = 'Sprites';
// the layers of the texture array; the colour layers' shader has the same bound
const MAX_SPRITES = 32;
// minimum margin around the strokes, in texels, for antialiased edges;
// larger sprites scale this proportionally (~1.5%) so mip levels 0..4 and
// per-sprite SDF textures retain a clean transparent border without bleed.
const MARGIN_TEXELS = 2;

function itemBox(item){
    const p = item.points;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < p.length; i += 2) {
        x0 = Math.min(x0, p[i]);     x1 = Math.max(x1, p[i]);
        y0 = Math.min(y0, p[i + 1]); y1 = Math.max(y1, p[i + 1]);
    }
    return [x0, y0, x1, y1];
}

/**
 * options.gl    the WebGL2 context
 * options.size  the sprites' size in texels
 */
function Sprites(options){

    const gl = options.gl;
    const mSize = options.size;
    const mMarginTexels = Math.max(MARGIN_TEXELS, Math.round(mSize / 64));
    const mMarginFrac = (2 * mMarginTexels) / mSize;
    let mTexture = null;
    let mCapacity = 0;
    // item id -> {index, item, box: {cx, cy, half}, layerId, names, opacity}
    const mSprites = new Map();
    // the item ids in drawing order, bottom first (the Map keeps the order
    // in which the sprites were made, which a raise or lower does not change)
    let mOrder = [];
    const mFree = [];
    let mVersion = 0;
    let mMipmapsFor = -1;       // the version the mipmaps were made for
    let mWarned = false;

    const newCanvas = () => ((typeof OffscreenCanvas !== 'undefined')
        ? new OffscreenCanvas(mSize, mSize)
        : Object.assign(document.createElement('canvas'), { width: mSize, height: mSize }));
    const mCanvas = newCanvas();
    // the heights: a texture array of the colours' capacity while a sprite has them
    let mHeightTexture = null;
    let mHeightCapacity = 0;
    let mHeightCanvas = null;
    let mNoHeights = null;      // a 1 by 1 array of 0, bound while none has them
    // reusable scratch canvas + ImageData for live brush drags (dirty-rect upload without PNG round-trip)
    let mLiveFieldCanvas = null;
    let mLiveFieldImgData = null;
    let mLiveFieldMeta = null;  // { id, fw, fh }

    // lazy per-sprite interior SDF array (R16F): allocated only when a color layer enables 'self' SDF transition
    let mSdfTexture = null;
    let mSdfCapacity = 0;
    let mSdfSize = 0;
    let mSdfCanvas = null;
    let mNoSdf = null;          // a 1 by 1 R16F array of +1.0, bound while unused

    function newArray(internalFormat, format, size, capacity, type = gl.UNSIGNED_BYTE){
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, internalFormat, size, size, capacity, 0, format, type, null);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        return tex;
    }

    function allocateHeights(capacity){
        if (mHeightTexture) gl.deleteTexture(mHeightTexture);
        mHeightTexture = newArray(gl.R8, gl.RED, mSize, capacity);
        mHeightCapacity = capacity;
        if (!mHeightCanvas) mHeightCanvas = newCanvas();
    }

    function noHeights(){
        if (!mNoHeights) mNoHeights = newArray(gl.R8, gl.RED, 1, 1);
        return mNoHeights;
    }

    function noSdf(){
        if (!mNoSdf) {
            mNoSdf = newArray(gl.R16F, gl.RED, 1, 1, gl.FLOAT);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mNoSdf);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RED, gl.FLOAT, new Float32Array([1.0]));
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        }
        return mNoSdf;
    }

    function allocateSdf(size, capacity){
        if (mSdfTexture) gl.deleteTexture(mSdfTexture);
        mSdfTexture = newArray(gl.R16F, gl.RED, size, capacity, gl.FLOAT);
        mSdfCapacity = capacity;
        mSdfSize = size;
        if (!mSdfCanvas) {
            mSdfCanvas = (typeof OffscreenCanvas !== 'undefined')
                ? new OffscreenCanvas(size, size)
                : Object.assign(document.createElement('canvas'), { width: size, height: size });
        } else if (mSdfCanvas.width !== size || mSdfCanvas.height !== size) {
            mSdfCanvas.width = size;
            mSdfCanvas.height = size;
        }
    }

    function rasterizeSdf(sprite){
        const size = mSdfSize;
        const ctx = mSdfCanvas.getContext('2d', { willReadFrequently: true });
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, size, size);
        const { cx, cy, half } = sprite.box;
        const s = size / (2 * half);
        ctx.setTransform(s, 0, 0, s, size / 2 - cx * s, size / 2 - cy * s);
        // Use actual painted alpha (fillClosed: false) so strokes, fills, and images match their exact sprite silhouette
        drawItemMask(ctx, sprite.item, { fillClosed: false, ignoreVisible: false });
        const rgba = ctx.getImageData(0, 0, size, size).data;
        const sdf = computeSignedDistanceField(rgba, size, size, {
            stride: 4,
            offset: 3,
            worldSize: 2.0, // normalized sprite-local [-1, 1] units
        });
        sprite.sdfMin = sdf.minVal;
        sprite.sdfItem = sprite.item;
        sprite.sdfImagesVersion = sprite.imagesVersion;
        sprite.sdfSize = size;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mSdfTexture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, sprite.index, size, size, 1, gl.RED, gl.FLOAT, sdf.data);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }

    /** lazily ensure per-sprite SDF array is allocated and up to date at the requested resolution */
    function ensureSdf(reqSize = 256){
        const size = Math.max(64, Math.min(512, reqSize | 0 || 256));
        const cap = Math.max(1, mCapacity);
        if (!mSdfTexture || mSdfCapacity !== cap || mSdfSize !== size) {
            allocateSdf(size, cap);
            for (const sprite of mSprites.values()) sprite.sdfItem = null;
        }
        for (const id of mOrder) {
            const sprite = mSprites.get(id);
            if (!sprite || !sprite.item || !sprite.box) continue;
            if (sprite.sdfItem !== sprite.item || sprite.sdfSize !== size || sprite.sdfImagesVersion !== sprite.imagesVersion) {
                rasterizeSdf(sprite);
            }
        }
        return mSdfTexture;
    }

    function allocate(capacity){
        const tex = newArray(gl.RGBA8, gl.RGBA, mSize, capacity);
        if (mTexture) gl.deleteTexture(mTexture);
        mTexture = tex;
        mCapacity = capacity;
    }

    /** the square box around the item's strokes: {cx, cy, half} */
    function boxOf(item){
        const b = itemBox(item);
        const halfWidth = item.style.stroke ? 0.5*(item.style.strokeWidth || 0) : 0;
        let size = Math.max(b[2] - b[0], b[3] - b[1], 1e-6) + 2*halfWidth;
        // the margin, in world units of the final box
        size = size/(1 - mMarginFrac);
        return { cx: 0.5*(b[0] + b[2]), cy: 0.5*(b[1] + b[3]), half: 0.5*size };
    }

    /** draws the item into its layer of the texture array */
    function rasterize(sprite){
        const ctx = mCanvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, mSize, mSize);
        const { cx, cy, half } = sprite.box;
        const s = mSize/(2*half);
        // world (x, y) -> canvas (s (x - cx) + size/2, s (y - cy) + size/2): the
        // canvas is drawn with y up, so its row 0 is the bottom of the box and
        // the upload needs no row flip (which costs as much as the upload
        // itself); text and images drawn here must flip themselves
        ctx.setTransform(s, 0, 0, s, mSize/2 - cx*s, mSize/2 - cy*s);
        drawItem(ctx, sprite.item);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, sprite.index, mSize, mSize, 1, gl.RGBA, gl.UNSIGNED_BYTE, mCanvas);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        if (mHeightTexture) {
            if (sprite.liveHeight) uploadLiveSpriteHeight(sprite, sprite.liveHeight, null);
            else if (sprite.heightScale > 0) rasterizeHeights(sprite, s);
        }
    }

    /** the heights of the sprite into its layer of the height array, as its colours are drawn (s: texels per world unit) */
    function rasterizeHeights(sprite, s){
        const ctx = mHeightCanvas.getContext('2d');
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, mSize, mSize);
        const { cx, cy } = sprite.box;
        ctx.setTransform(s, 0, 0, s, mSize/2 - cx*s, mSize/2 - cy*s);
        drawItemHeights(ctx, sprite.item);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mHeightTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        // the grey as it is: an edge of a picture keeps its height
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, sprite.index, mSize, mSize, 1, gl.RED, gl.UNSIGNED_BYTE, mHeightCanvas);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }

    /** upload a live HeightField directly into a single sprite's R8 height layer without re-rasterizing color or encoding PNG */
    function uploadLiveSpriteHeight(sprite, liveEntry, dirtyBox = null){
        if (!gl || !mHeightTexture || !mHeightCanvas || !sprite || !sprite.box || !liveEntry || !liveEntry.field) return;
        const { field, quad, clipItem } = liveEntry;
        const fw = field.width, fh = field.height;
        if (!(fw > 0 && fh > 0)) return;
        const needInit = !mLiveFieldCanvas || !mLiveFieldMeta
            || mLiveFieldMeta.id !== sprite.id || mLiveFieldMeta.fw !== fw || mLiveFieldMeta.fh !== fh;
        if (!mLiveFieldCanvas) {
            mLiveFieldCanvas = (typeof OffscreenCanvas !== 'undefined')
                ? new OffscreenCanvas(fw, fh)
                : Object.assign(document.createElement('canvas'), { width: fw, height: fh });
        }
        if (needInit) {
            if (mLiveFieldCanvas.width !== fw || mLiveFieldCanvas.height !== fh) {
                mLiveFieldCanvas.width = fw;
                mLiveFieldCanvas.height = fh;
            }
            mLiveFieldImgData = (typeof ImageData !== 'undefined') ? new ImageData(fw, fh) : null;
            mLiveFieldMeta = { id: sprite.id, fw, fh };
        }
        const fctx = mLiveFieldCanvas.getContext('2d');
        if (fctx && mLiveFieldImgData) {
            const rect = writeHeightFieldToImageData(field, mLiveFieldImgData, needInit ? null : dirtyBox);
            if (rect) fctx.putImageData(mLiveFieldImgData, 0, 0, rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]);
        }
        const ctx = mHeightCanvas.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, mSize, mSize);
        const { cx, cy, half } = sprite.box;
        const s = mSize/(2*half);
        ctx.setTransform(s, 0, 0, s, mSize/2 - cx*s, mSize/2 - cy*s);
        drawQuadHeightCanvas(ctx, mLiveFieldCanvas, quad, clipItem || null);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mHeightTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, sprite.index, mSize, mSize, 1, gl.RED, gl.UNSIGNED_BYTE, mHeightCanvas);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }

    /** fast live height update for one sprite during an on-canvas or depth-window brush drag */
    function updateLiveHeight(itemId, liveEntry, dirtyBox = null){
        const sprite = mSprites.get(itemId);
        if (!sprite || !sprite.box) return false;
        sprite.liveHeight = liveEntry || null;
        const hasVal = !!(liveEntry && liveEntry.field && liveEntry.heightScale > 0 && !isFlatField(liveEntry.field));
        if (hasVal && gl && mCapacity > 0 && (!mHeightTexture || mHeightCapacity !== mCapacity)) {
            allocateHeights(mCapacity);
            for (const sp of mSprites.values()) {
                if (sp === sprite || !sp.box) continue;
                if (sp.liveHeight) uploadLiveSpriteHeight(sp, sp.liveHeight, null);
                else if (sp.heightScale > 0 && sp.item) rasterizeHeights(sp, mSize/(2*sp.box.half));
            }
        }
        sprite.heightScale = hasVal ? liveEntry.heightScale : 0;
        if (mHeightTexture) {
            if (hasVal) {
                uploadLiveSpriteHeight(sprite, liveEntry, dirtyBox);
            } else {
                const ctx = mHeightCanvas.getContext('2d');
                if (ctx) {
                    ctx.setTransform(1, 0, 0, 1, 0, 0);
                    ctx.clearRect(0, 0, mSize, mSize);
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mHeightTexture);
                    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
                    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
                    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, sprite.index, mSize, mSize, 1, gl.RED, gl.UNSIGNED_BYTE, mHeightCanvas);
                    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
                }
            }
        }
        const hadMips = (mMipmapsFor === mVersion);
        mVersion++;
        if (hadMips) mMipmapsFor = mVersion;
        return true;
    }

    /** clear a sprite's live height override and restore its committed height layer */
    function clearLiveHeight(itemId){
        const sprite = mSprites.get(itemId);
        if (!sprite || !sprite.liveHeight) return false;
        sprite.liveHeight = null;
        if (mLiveFieldMeta && mLiveFieldMeta.id === itemId) mLiveFieldMeta = null;
        const hs = sprite.item ? heightSource(sprite.item) : null;
        sprite.heightScale = hs ? heightScaleOf(hs.source, hs.holder, hs.quad) : 0;
        if (mHeightTexture && sprite.box && sprite.item) {
            rasterizeHeights(sprite, mSize/(2*sprite.box.half));
        }
        const hadMips = (mMipmapsFor === mVersion);
        mVersion++;
        if (hadMips) mMipmapsFor = mVersion;
        return true;
    }

    /**
     * brings the sprites up to date with the items shown
     * entries: [{item, layerId, names, opacity, depth, word}] in drawing order (bottom first);
     * names: what a colour layer's images list shows it by (its layer's id,
     * the ids of the groups holding it, its own; ImageList.js), [layerId]
     * when not given; word: the item's colorWord (it is coloured as it was
     * before it was carried); depth: added to its copies' in the depth sort
     * returns true when something was drawn, freed or added
     */
    function update(entries){
        let changed = false;
        const keep = new Set();
        // past the bound the newest stay, those on top: what was just added shows
        const wanted = entries.slice(-MAX_SPRITES);
        if (entries.length > MAX_SPRITES && !mWarned) {
            showWarningBanner(`${entries.length} shapes, and the colour layers show the top ${MAX_SPRITES} as sprites: ` +
                              `the ones below are not shown. Turning sprites off in the settings shows them all, folded.`, 12000);
        }
        mWarned = entries.length > MAX_SPRITES;
        for (const [id, sprite] of mSprites) {
            if (!wanted.some(e => e.item.id === id)) {
                mFree.push(sprite.index);
                mSprites.delete(id);
                changed = true;
            }
        }
        const needed = mSprites.size + wanted.filter(e => !mSprites.has(e.item.id)).length;
        if (needed > mCapacity) {
            let capacity = Math.max(4, mCapacity);
            while (capacity < needed) capacity *= 2;
            allocate(Math.min(capacity, MAX_SPRITES));
            // every sprite is drawn again into the new array
            for (const sprite of mSprites.values()) sprite.item = null;
            changed = true;
        }
        // the heights' array, of the colours' capacity, while a sprite shown has heights:
        // the sprites with heights drawn again into a new one
        const heights = new Map(wanted.map(e => [e.item.id, heightSource(e.item)]));
        const anyHeight = wanted.some(e => {
            const sp = mSprites.get(e.item.id);
            return !!(heights.get(e.item.id) || (sp && sp.liveHeight && sp.liveHeight.heightScale > 0));
        });
        if (anyHeight && mHeightCapacity !== mCapacity) {
            allocateHeights(mCapacity);
            for (const [id, sprite] of mSprites) if (heights.get(id) || sprite.liveHeight) sprite.item = null;
            changed = true;
        }
        const order = wanted.map(e => e.item.id);
        if (order.length !== mOrder.length || order.some((id, i) => id !== mOrder[i])) {
            mOrder = order;
            changed = true;
        }
        for (const e of wanted) {
            keep.add(e.item.id);
            let sprite = mSprites.get(e.item.id);
            if (!sprite) {
                sprite = { id: e.item.id, index: mFree.length ? mFree.pop() : mSprites.size, item: null, box: null, layerId: e.layerId, opacity: e.opacity, liveHeight: null };
                mSprites.set(e.item.id, sprite);
            }
            sprite.id = e.item.id;
            sprite.layerId = e.layerId;
            // a group renamed keeps its members' items: their names change alone
            const names = e.names || [e.layerId];
            if (!sprite.names || sprite.names.join(' ') !== names.join(' ')) changed = true;
            sprite.names = names;
            sprite.opacity = e.opacity;
            sprite.word = e.word || '';
            if ((sprite.depth || 0) !== (e.depth || 0)) changed = true;
            sprite.depth = e.depth || 0;
            const h = heights.get(e.item.id);
            const heightScale = sprite.liveHeight
                ? ((sprite.liveHeight.heightScale > 0 && sprite.liveHeight.field && !isFlatField(sprite.liveHeight.field)) ? sprite.liveHeight.heightScale : 0)
                : (h ? heightScaleOf(h.source, h.holder, h.quad) : 0);
            if ((sprite.heightScale || 0) !== heightScale) changed = true;
            sprite.heightScale = heightScale;
            // drawn again when the item changed, or an image/height of it decoded since
            const images = getImagesVersion();
            const hasRaster = hasImage(e.item) || !!h;
            if (sprite.item !== e.item || (sprite.imagesVersion !== images && hasRaster)) {
                sprite.item = e.item;
                sprite.box = boxOf(e.item);
                sprite.imagesVersion = images;
                rasterize(sprite);
                changed = true;
            }
        }
        if (changed) mVersion++;
        return changed;
    }

    /** the sprites in drawing order, for the colour layers (each drawn over the ones before it) */
    function getData(){
        const sprites = [];
        for (const id of mOrder) {
            const sprite = mSprites.get(id);
            if (!sprite) continue;
            sprites.push({ id, index: sprite.index, layerId: sprite.layerId, names: sprite.names, opacity: sprite.opacity, box: sprite.box, slot: 0,
                           word: sprite.word || '', depth: sprite.depth || 0,
                           heightScale: (mHeightTexture && sprite.heightScale) || 0,
                           get sdfMin() { return sprite.sdfMin ?? 0; } });
        }
        return {
            texture: mTexture,
            heightTexture: mHeightTexture || noHeights(),
            get sdfTexture() { return mSdfTexture || noSdf(); },
            size: mSize,
            marginFrac: mMarginFrac,
            version: mVersion,
            sprites,
            ensureMipmaps,
            ensureSdf,
        };
    }

    function ensureMipmaps(){
        if (mMipmapsFor === mVersion || !mTexture) return;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mTexture);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        mMipmapsFor = mVersion;
    }

    function free(){
        if (mTexture) gl.deleteTexture(mTexture);
        if (mHeightTexture) gl.deleteTexture(mHeightTexture);
        if (mNoHeights) gl.deleteTexture(mNoHeights);
        if (mSdfTexture) gl.deleteTexture(mSdfTexture);
        if (mNoSdf) gl.deleteTexture(mNoSdf);
        mTexture = mHeightTexture = mNoHeights = mSdfTexture = mNoSdf = null;
        mCapacity = mHeightCapacity = mSdfCapacity = mSdfSize = 0;
        mSprites.clear();
        mOrder = [];
        mFree.length = 0;
        mLiveFieldCanvas = mLiveFieldImgData = mLiveFieldMeta = null;
    }

    return {
        update,
        updateLiveHeight,
        clearLiveHeight,
        getData,
        ensureMipmaps,
        free,
        getSize: () => mSize,
    };

} // function Sprites()

export { Sprites, MAX_SPRITES };
