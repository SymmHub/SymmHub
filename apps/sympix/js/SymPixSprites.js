//
//  SymPixSprites.js — GPU-baked per-image sprite & height-map texture arrays
//  for PatternImageArray.
//
//  Implements the exact getSprites() contract consumed by VisualizationColorSym
//  and VisualizationImage:
//    { texture, heightTexture, sdfTexture, size, marginFrac, version, sprites,
//      ensureMipmaps, ensureSdf }
//
//  Each enabled PatternImage is baked on the GPU (via renderImage / renderHeight
//  directly into a TEXTURE_2D_ARRAY layer) inside a tight world-space bounding
//  square around its rotated image, so:
//    - images are never clipped by the [-1, 1]^2 pattern box
//    - images retain full sprite resolution regardless of scale in world space
//    - translating, scaling, or changing opacity/depth does NOT re-rasterize
//    - painted Z-buffer height maps align 1:1 with rotated/flipped color texels
//

import {
    Sympix_programs,
} from './modules.js';

export const MAX_SPRITES = 32;
const MARGIN_TEXELS = 2;
const TORADIANS = Math.PI / 180;

export function computeSpriteMarginFrac(size) {
    const s = Math.max(16, Math.round(Number(size) || 512));
    const marginTexels = Math.max(MARGIN_TEXELS, Math.round(s / 64));
    return (2 * marginTexels) / s;
}

/**
 * Compute a sprite's tight world-space bounding square `{ cx, cy, half }` and
 * sprite-local relative image scale `relScale` by composing the Pattern Box
 * similarity `ptc` with an individual image's transform `{ centerX, centerY, scale, angle }`.
 */
export function computeSpriteBox(imgTransform, ptc = {}, marginFrac = 0) {
    const pcx = ptc.centerX || 0;
    const pcy = ptc.centerY || 0;
    const ps  = (ptc.scale === undefined) ? 1 : ptc.scale;
    const paDeg = ptc.angle || 0;
    const pa  = paDeg * TORADIANS;
    const cpa = Math.cos(pa), spa = Math.sin(pa);

    const icx = imgTransform.centerX || 0;
    const icy = imgTransform.centerY || 0;
    const is  = (imgTransform.scale === undefined) ? 1 : imgTransform.scale;
    const iaDeg = imgTransform.angle || 0;

    const wcx = pcx + ps * (cpa * icx - spa * icy);
    const wcy = pcy + ps * (spa * icx + cpa * icy);
    const worldScale = Math.max(1e-6, Math.abs(ps * is));
    const worldAngle = paDeg + iaDeg;
    const rad = worldAngle * TORADIANS;
    const rotExtent = worldScale * (Math.abs(Math.cos(rad)) + Math.abs(Math.sin(rad)));
    const safeMargin = Math.max(0, Math.min(0.45, marginFrac || 0));
    const half = rotExtent / (1 - safeMargin);
    const relScale = worldScale / half;
    return {
        box: { cx: wcx, cy: wcy, half },
        worldScale,
        worldAngle,
        relScale,
    };
}

/**
 * Content cache key for a color sprite layer (excludes centerX/Y, scale, opacity,
 * depth, and heightScale so moving/scaling/re-depth-ing an image is free on GPU).
 */
export function spriteContentKey(spec, worldAngle) {
    const normA = Math.round((((worldAngle % 360) + 360) % 360) * 1000) / 1000;
    return [
        spec.texVersion ?? 0,
        normA,
        spec.flipX ? 1 : 0,
        spec.flipY ? 1 : 0,
        spec.negative ? 1 : 0,
        spec.useOKLCH ? 1 : 0,
        spec.hueShift ?? 0,
        spec.satMult ?? 1,
        spec.lightOffset ?? 0,
        spec.contrastMult ?? 1,
    ].join('|');
}

/** Content cache key for an R8 height-map sprite layer. */
export function spriteHeightKey(spec, worldAngle) {
    if (!spec.hasHeight) return '';
    const normA = Math.round((((worldAngle % 360) + 360) % 360) * 1000) / 1000;
    return [
        spec.heightVersion ?? 0,
        normA,
        spec.flipX ? 1 : 0,
        spec.flipY ? 1 : 0,
    ].join('|');
}

export function SymPixSprites(options = {}) {
    const gl = options.gl;
    let mSize = Math.max(64, Math.round(Number(options.size) || 1024));
    let mMarginFrac = computeSpriteMarginFrac(mSize);

    let mTexture = null;
    let mCapacity = 0;
    let mHeightTexture = null;
    let mHeightCapacity = 0;
    let mNoHeights = null;
    let mNoSdf = null;
    let mLayerFbo = null;

    // id -> { index, box, names, opacity, depth, heightScale, word, colorKey, heightKey }
    const mSprites = new Map();
    let mOrder = [];
    const mFree = [];
    let mVersion = 0;
    let mMipmapsFor = -1;

    function newArray(internalFormat, format, size, capacity, type = gl.UNSIGNED_BYTE) {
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

    function noHeights() {
        if (!mNoHeights && gl) {
            mNoHeights = newArray(gl.R8, gl.RED, 1, 1, gl.UNSIGNED_BYTE);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mNoHeights);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([0]));
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        }
        return mNoHeights;
    }

    function noSdf() {
        if (!mNoSdf && gl) {
            mNoSdf = newArray(gl.R16F, gl.RED, 1, 1, gl.HALF_FLOAT);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mNoSdf);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 2);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 1, 1, 1, gl.RED, gl.HALF_FLOAT, new Uint16Array([0x3c00]));
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        }
        return mNoSdf;
    }

    function ensureLayerFbo() {
        if (!mLayerFbo && gl) mLayerFbo = gl.createFramebuffer();
        return mLayerFbo;
    }

    function allocate(capacity) {
        if (!gl) return;
        if (mTexture) gl.deleteTexture(mTexture);
        mTexture = newArray(gl.RGBA8, gl.RGBA, mSize, capacity, gl.UNSIGNED_BYTE);
        mCapacity = capacity;
        mMipmapsFor = -1;
        // Drop height array too so it reallocates cleanly to the matching capacity when needed
        if (mHeightTexture) {
            gl.deleteTexture(mHeightTexture);
            mHeightTexture = null;
            mHeightCapacity = 0;
        }
    }

    function allocateHeights(capacity) {
        if (!gl) return;
        if (mHeightTexture) gl.deleteTexture(mHeightTexture);
        mHeightTexture = newArray(gl.R8, gl.RED, mSize, capacity, gl.UNSIGNED_BYTE);
        mHeightCapacity = capacity;
    }

    function bakeColorLayer(layerIndex, spec, worldAngle, relScale) {
        if (!gl || !mTexture || !spec.texture) return;
        const prog = Sympix_programs.getProgram(gl, 'renderImage');
        if (!prog) return;
        const fbo = ensureLayerFbo();
        const a = -worldAngle * TORADIANS;
        const invScale = 0.5 / relScale;

        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, mTexture, 0, layerIndex);
        gl.viewport(0, 0, mSize, mSize);
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        prog.bind();
        prog.setUniforms({
            u_aspect:           1.0,
            u_scale:            1.0,
            u_rotation:         0.0,
            u_center:           [0.0, 0.0],
            u_pixelSize:        2.0 / mSize,
            uImageScale:        [invScale * Math.cos(a), invScale * Math.sin(a)],
            uImageCenter:       [0.0, 0.0],
            uImageTransparency: 0.0,
            uImage:             spec.texture,
            uCrownData:         spec.groupData || spec.texture,
            uUseCrown:          false,
            uHueShift:          spec.hueShift ?? 0,
            uSatMult:           spec.satMult ?? 1,
            uLightOffset:       spec.lightOffset ?? 0,
            uContrastMult:      spec.contrastMult ?? 1,
            uUseOKLCH:          !!spec.useOKLCH,
            uFlipX:             !!spec.flipX,
            uFlipY:             !!spec.flipY,
            uNegative:          !!spec.negative,
        });
        prog.blit({ fbo, width: mSize, height: mSize, textures: [mTexture] });
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    function bakeHeightLayer(layerIndex, spec, worldAngle, relScale) {
        if (!gl || !mHeightTexture) return;
        const fbo = ensureLayerFbo();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, mHeightTexture, 0, layerIndex);
        gl.viewport(0, 0, mSize, mSize);
        gl.disable(gl.BLEND);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);

        if (spec.hasHeight && spec.heightTexture) {
            const prog = Sympix_programs.getProgram(gl, 'renderHeight');
            if (prog) {
                const a = -worldAngle * TORADIANS;
                const invScale = 0.5 / relScale;
                prog.bind();
                prog.setUniforms({
                    u_aspect:     1.0,
                    u_scale:      1.0,
                    u_rotation:   0.0,
                    u_center:     [0.0, 0.0],
                    uHeightImage: spec.heightTexture,
                    uImageCenter: [0.0, 0.0],
                    uImageScale:  [invScale * Math.cos(a), invScale * Math.sin(a)],
                    uFlipX:       !!spec.flipX,
                    uFlipY:       !!spec.flipY,
                });
                prog.blit({ fbo, width: mSize, height: mSize, textures: [mHeightTexture] });
            }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    /**
     * Synchronize the sprite texture array with the current list of enabled PatternImages.
     * Each entry is `{ id, names, transform, opacity, depth, heightScale, word,
     *                  texture, texVersion, groupData, flipX, flipY, negative,
     *                  useOKLCH, hueShift, satMult, lightOffset, contrastMult,
     *                  hasHeight, heightTexture, heightVersion }`.
     */
    function update(entries, ptc = {}) {
        const wanted = (entries || []).slice(-MAX_SPRITES);
        let changed = false;

        // Release slots for removed/disabled images
        for (const [id, sp] of mSprites) {
            if (!wanted.some(e => e.id === id)) {
                mFree.push(sp.index);
                mSprites.delete(id);
                changed = true;
            }
        }

        // Grow capacity if needed
        const needed = mSprites.size + wanted.filter(e => !mSprites.has(e.id)).length;
        if (gl && needed > mCapacity) {
            let cap = Math.max(4, mCapacity);
            while (cap < needed) cap *= 2;
            allocate(Math.min(cap, MAX_SPRITES));
            for (const sp of mSprites.values()) {
                sp.colorKey = null;
                sp.heightKey = null;
            }
            changed = true;
        }

        // Lazy height array allocation when any image uses a height map
        const anyHeight = wanted.some(e => e.hasHeight && e.heightScale > 0);
        if (gl && anyHeight && mHeightCapacity !== mCapacity && mCapacity > 0) {
            allocateHeights(mCapacity);
            for (const sp of mSprites.values()) sp.heightKey = null;
            changed = true;
        }

        const order = wanted.map(e => e.id);
        if (order.length !== mOrder.length || order.some((id, i) => id !== mOrder[i])) {
            mOrder = order;
            changed = true;
        }

        for (const e of wanted) {
            let sp = mSprites.get(e.id);
            if (!sp) {
                sp = {
                    index: mFree.length ? mFree.pop() : mSprites.size,
                    box: null,
                    names: [e.id],
                    opacity: 1,
                    depth: 0,
                    heightScale: 0,
                    word: '',
                    colorKey: null,
                    heightKey: null,
                };
                mSprites.set(e.id, sp);
                changed = true;
            }

            const placed = computeSpriteBox(e.transform || {}, ptc, mMarginFrac);
            if (!sp.box || sp.box.cx !== placed.box.cx || sp.box.cy !== placed.box.cy || sp.box.half !== placed.box.half) {
                sp.box = placed.box;
                changed = true;
            }
            const names = e.names || [e.id];
            if (sp.names.join(' ') !== names.join(' ')) {
                sp.names = names;
                changed = true;
            }
            const opacity = e.opacity ?? 1;
            if (sp.opacity !== opacity) { sp.opacity = opacity; changed = true; }
            const depth = e.depth || 0;
            if (sp.depth !== depth) { sp.depth = depth; changed = true; }
            const heightScale = (e.hasHeight && e.heightScale > 0) ? e.heightScale : 0;
            if (sp.heightScale !== heightScale) { sp.heightScale = heightScale; changed = true; }
            const word = e.word || '';
            if (sp.word !== word) { sp.word = word; changed = true; }

            const cKey = spriteContentKey(e, placed.worldAngle);
            if (sp.colorKey !== cKey) {
                sp.colorKey = cKey;
                bakeColorLayer(sp.index, e, placed.worldAngle, placed.relScale);
                changed = true;
            }

            if (mHeightTexture) {
                const hKey = spriteHeightKey(e, placed.worldAngle);
                if (sp.heightKey !== hKey) {
                    sp.heightKey = hKey;
                    bakeHeightLayer(sp.index, e, placed.worldAngle, placed.relScale);
                    changed = true;
                }
            }
        }

        if (changed) mVersion++;
        return changed;
    }

    function setSize(newSize) {
        const s = Math.max(64, Math.round(Number(newSize) || 1024));
        if (s === mSize) return false;
        mSize = s;
        mMarginFrac = computeSpriteMarginFrac(mSize);
        if (gl && mCapacity > 0) {
            allocate(mCapacity);
            for (const sp of mSprites.values()) {
                sp.colorKey = null;
                sp.heightKey = null;
            }
        }
        mVersion++;
        return true;
    }

    function ensureMipmaps() {
        if (!gl || mMipmapsFor === mVersion || !mTexture) return;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mTexture);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
        mMipmapsFor = mVersion;
    }

    function getData() {
        const sprites = [];
        for (const id of mOrder) {
            const sp = mSprites.get(id);
            if (!sp || !sp.box) continue;
            sprites.push({
                id,
                index:       sp.index,
                layerId:     id,
                names:       sp.names,
                opacity:     sp.opacity,
                box:         sp.box,
                slot:        0,
                word:        sp.word || '',
                depth:       sp.depth || 0,
                heightScale: (mHeightTexture && sp.heightScale) || 0,
                sdfMin:      0,
            });
        }
        return {
            texture:       mTexture,
            heightTexture: mHeightTexture || noHeights(),
            get sdfTexture() { return noSdf(); },
            size:          mSize,
            marginFrac:    mMarginFrac,
            version:       mVersion,
            sprites,
            ensureMipmaps,
            ensureSdf: () => {},
        };
    }

    function free() {
        if (gl) {
            if (mTexture) gl.deleteTexture(mTexture);
            if (mHeightTexture) gl.deleteTexture(mHeightTexture);
            if (mNoHeights) gl.deleteTexture(mNoHeights);
            if (mNoSdf) gl.deleteTexture(mNoSdf);
            if (mLayerFbo) gl.deleteFramebuffer(mLayerFbo);
        }
        mTexture = mHeightTexture = mNoHeights = mNoSdf = mLayerFbo = null;
        mCapacity = mHeightCapacity = 0;
        mSprites.clear();
        mOrder = [];
        mFree.length = 0;
    }

    return {
        update,
        getData,
        setSize,
        getSize: () => mSize,
        ensureMipmaps,
        free,
    };
}
