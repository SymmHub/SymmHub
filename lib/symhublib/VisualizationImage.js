import {
    ParamBool,
    ParamFloat,
    ParamChoice,
    ParamString,
    ParamImageList,
    ParamUiRow,
    ParamUiFolder,
    setParamValues,
    setViewport,
    enableBlending,
    VisualizationOptions,
    SymRendererPrograms,
    ColorSymPrograms,
    InterpolationNames,
    getInterpolationId,
    CrownCalculator,
    DataPacking,
    getFoldBuffer,
    foldProgramSpec,
    isFoldBufferSupported,
    packPerm,
    packSidePerms,
    createFastPermTexture,
    MAX_COLORS_COUNT,
    createDensityLayers,
    createFluidColorLayers,
    createComplexColorLayers,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationImage';
const ImageChannelNames  = VisualizationOptions.imageChannelNames;
const ImageChannelValues = VisualizationOptions.imageChannelValues;
function normalizeDataChannel(v) {
    return Object.prototype.hasOwnProperty.call(ImageChannelValues, v) ? v : ImageChannelNames[0];
}
function imageChannelId(v) {
    return ImageChannelValues[normalizeDataChannel(v)] ?? 0;
}
// the tiles of the crown (the shader's MAX_CROWN_COUNT)
const MAX_CROWN_COUNT = 20;
// sprite rendering bounds (matching VisualizationColorSym / colorImageSprites)
const MAX_SPRITES = 32;
const MAX_TILES = 64;
const MAX_SPRITE_TILES = 64 * 4;
const SPRITE_TILES = 16;
const SPRITE_GRID_RADIUS = 7;

// Lazily built inside renderSprites() to avoid circular-import TDZ with modules.js
let sSpriteDefaults = null;
function getSpriteDefaults() {
    if (!sSpriteDefaults) {
        sSpriteDefaults = {
            oneTexAlpha:     new Float32Array(MAX_COLORS_COUNT).fill(1.0),
            whiteCellColors: new Float32Array(MAX_COLORS_COUNT * 4).fill(1.0),
            identityPermData: packSidePerms([]),
            identityPerm:     packPerm([]),
        };
    }
    return sSpriteDefaults;
}
const TORADIANS = Math.PI / 180;
// where a layer with the symmetry off puts its image: the pattern box, or a
// box of its own around what it shows (PatternDrawing.getUnfoldedBuffer)
const FRAME_NAMES = ['fit', 'pattern'];


//
//  renders visualization using the dataBuffer as RGBA image
//
//  one image (the main buffer, or the component named by imageId) goes through
//  the shader bufferToScreenImage as it always did; several images (imageId a
//  list of component ids), the crown, the depth sort and the mipmaps go
//  through bufferToScreenImageArray with the images in a texture array
//  (2026-11-04, the crown, the depth sort and the mipmaps as the Color Images
//  layer has them, without the colour permutations):
//    useCrown   the image is seen through the tiles around the pattern box
//               (CrownCalculator), so a picture larger than the domain shows
//               whole, the tiles farthest from the box first
//    useTilt    the crown tiles sorted by their depth along the tilt direction
//    useMipmap  the image array with mipmaps, the level by the pixel's size
//
//  With the symmetry off (useSymmetry, docs/per_layer_symmetry_plan.md) the
//  pattern's items are drawn once, unfolded, when the pattern can
//  (getUnfoldedBuffer of a drawing), in the layer's frame: 'fit' a buffer of
//  its own around the images it shows, so that a scan sized by hand to any
//  size shows whole at the buffer's resolution; 'pattern' the pattern box.
//  Without it the pattern's buffer is shown once through the pattern box.
//
//  A pattern with density layers (patternData.getDensityLayers: SymChaos with colour
//  symmetry, a cell of its histogram for each class of a subgroup) is drawn in colour by
//  DensityLayers.js when the layer's symmetry is on and it shows the image, with the
//  layer's opacity and interpolation; the crown, the mipmaps and the names do not apply
//  there (docs/symchaos_color_symmetry_plan.md 5.5, decision D1).
//
//  par.config - optional initial values
//
function VisualizationImage(par={}){

    let mConfig = {
        enabled: true,
        useSymmetry: true,
        frame: FRAME_NAMES[0],
        opacity: 1,
        interpolation: InterpolationNames[0],
        dataSource: ImageChannelNames[0],
        useMipmap: false,
        imageId: '',
        useCrown: false,
        useTilt: false,
        patternTiltDirection: 0,
    };
    if(par.config){
        Object.assign(mConfig, par.config);
        mConfig.dataSource = normalizeDataChannel(mConfig.dataSource);
    }

    // the last render drew the items unfolded (the symmetry off): the editor picks them where they are
    let mLastUnfolded = false;
    // did the last render draw individual sprites (then the main pattern buffer is not sampled)
    let mLastSprites = false;
    // the colour picture of density layers (DensityLayers.js), made at its first use; did the
    // last render draw it (then the main buffer is not sampled either)
    let mDensity = null;
    let mLastDensity = false;
    // separated subgroup colour layers for Navier-Stokes fluid (FluidColorLayers.js)
    let mFluidLayers = null;
    let mLastFluidLayers = false;
    // separated subgroup colour-symmetric complex wave layers (ComplexColorLayers.js)
    let mComplexLayers = null;
    let mLastComplexLayers = false;
    // lazy GPU resources for the sprite path (allocated only when patternData.getSprites() is used)
    let mSpriteTileData = null;
    let mSpriteFloatData = null;
    let mSpriteIntData = null;
    let mSpriteFastPermTex = null;
    let mSpritePackCache = null;
    const mSpriteCrowns = new Map();

    // the component ids imageId names, a space-separated list; none: all of them
    function imageIds(){
        return mConfig.imageId ? mConfig.imageId.trim().split(/\s+/).filter(Boolean) : [];
    }

    // ── id / name management (required by ParamObjArray) ─────────────────────
    const mIdRef = { id: par.id ?? '' };
    let mOnIdChange = null;

    let mParams = null;
    let mGLCtx = null;
    let mOnChange = null;
    let mPrograms = null;
    // Cache for the TEXTURE_2D_ARRAY used in multi-image compositing.
    let mArrayTexCache = { tex: null, count: 0, size: 0, intFmt: 0 };
    let mArraySliceFbo = null;
    // the crown tiles packed for the shader, and the tiles of the last group
    // and box: {group, key, revTrans}
    let mCrownGroupData = null;
    let mCrownCache = null;
    // the pattern's names for the names picker ({getTree, getSelectedIds}), from init; null: none
    let mComponents = null;
    // readonly label for single-image patterns without named components (e.g. 'Attractor')
    let mImageLabel = par.imageLabel || null;

    function onChange(param){

      if(DEBUG)console.log(`${MYNAME}.onChange()`, param);
      if(mOnChange) mOnChange(param);

    }

    function makeParams(cf) {

        let oc = onChange;

        const rawDataSource = ParamChoice({
            obj: cf, key: 'dataSource', name: 'Data Channel',
            choice: ImageChannelNames, tooltip: 'Image color channel display', onChange: oc,
        });
        const dataSourceParam = {
            ...rawDataSource,
            setValue: (v) => rawDataSource.setValue(normalizeDataChannel(v)),
        };

        return {
            id:         ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:    ParamBool({obj: cf, key:'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry: ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:    ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc}),
            frame:      ParamChoice({obj: cf, key: 'frame', choice: FRAME_NAMES, tooltip: 'Unfolded image bounds', onChange: oc}),
            interpolation: ParamChoice({obj: cf, key: 'interpolation', choice: InterpolationNames, tooltip: 'Texture sampling filter', onChange: oc}),
            dataSource: dataSourceParam,
            useMipmap:  ParamBool({obj: cf, key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc}),
            imageId:    ParamImageList({obj: cf, key: 'imageId', name: 'images', onChange: oc, names: true,
                                        getTree: () => (mComponents ? mComponents.getTree() : null),
                                        getSelectedIds: () => (mComponents ? mComponents.getSelectedIds() : []),
                                        getFixedLabel: () => mImageLabel,
                                        tooltip: 'Source images to draw'}),
            useCrown:   ParamBool({obj: cf, key: 'useCrown', name: 'crown', tooltip: 'Include neighboring crown tiles', onChange: oc}),
            useTilt:    ParamBool({obj: cf, key: 'useTilt', name: 'depth sort', tooltip: 'Depth-sort overlapping tiles', onChange: oc}),
            patternTiltDirection: ParamFloat({obj: cf, key: 'patternTiltDirection', name: 'tilt angle°', min: -180, max: 180, step: 1, tooltip: 'Depth sort direction angle', onChange: oc}),
        }
    } // function makeParams()


    // Build (or reuse) a TEXTURE_2D_ARRAY containing one layer per DoubleFBO.
    // doubleFBOs: array of DoubleFBO objects (from patternData.getComponentBuffer()).
    // Each frame the current read framebuffer of every FBO is copied into its layer,
    // and the mipmaps are generated when they are used.
    // For float sources (SymChaos RGBA32F, SymDraw RGBA32F) with mipmaps enabled,
    // each slice is blitted into an RGBA8 array texture so gl.generateMipmap() is
    // guaranteed by WebGL2 core on every GPU (RGBA32F mipmapping is not guaranteed).
    function updateImageArrayTex(gl, doubleFBOs) {
        const count = doubleFBOs.length;
        const size  = doubleFBOs[0].width;  // PatternImage buffers are always square
        const srcFmt = doubleFBOs[0].internalFormat ?? doubleFBOs[0].read?.internalFormat;
        const isFloatSrc = (srcFmt !== undefined)
            ? (srcFmt === gl.RGBA32F || srcFmt === gl.RGBA16F)
            : !!gl.getExtension('EXT_color_buffer_float');
        const wantMipmap = !!mConfig.useMipmap;
        const blitToRGBA8 = wantMipmap && isFloatSrc;
        const copyProg = blitToRGBA8 ? mPrograms?.getProgram?.('copy') : null;
        const useRGBA8Blit = blitToRGBA8 && !!copyProg;

        const hasFloatLinear = isFloatSrc && !!gl.getExtension('OES_texture_float_linear');
        const canLinear = useRGBA8Blit || !isFloatSrc || hasFloatLinear;
        const canMipmap = wantMipmap && (useRGBA8Blit || !isFloatSrc);
        const intFmt = useRGBA8Blit ? gl.RGBA8 : ((srcFmt !== undefined) ? srcFmt : (isFloatSrc ? gl.RGBA32F : gl.RGBA8));
        const pixType = useRGBA8Blit ? gl.UNSIGNED_BYTE : (isFloatSrc ? (srcFmt === gl.RGBA16F ? gl.HALF_FLOAT : gl.FLOAT) : gl.UNSIGNED_BYTE);

        gl.activeTexture(gl.TEXTURE0);
        // Recreate only when count, size, or format changes.
        if (!mArrayTexCache.tex || mArrayTexCache.count !== count || mArrayTexCache.size !== size || mArrayTexCache.intFmt !== intFmt) {
            if (mArrayTexCache.tex) gl.deleteTexture(mArrayTexCache.tex);
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
            gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, intFmt, size, size, count, 0, gl.RGBA, pixType, null);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            mArrayTexCache = { tex, count, size, intFmt };
        }

        if (useRGBA8Blit) {
            if (!mArraySliceFbo) mArraySliceFbo = gl.createFramebuffer();
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, size, size);
            copyProg.bind();
            for (let i = 0; i < count; i++) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, mArraySliceFbo);
                gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, mArrayTexCache.tex, 0, i);
                copyProg.setUniforms({
                    u_aspect: 1.0,
                    u_scale: 0.5,
                    u_center: [0.5, 0.5],
                    u_rotation: 0.0,
                    uInput: doubleFBOs[i].read.texture,
                    uMipmapLevel: 0.0,
                });
                copyProg.blit({ fbo: mArraySliceFbo, width: size, height: size });
            }
            gl.bindFramebuffer(gl.FRAMEBUFFER, mArraySliceFbo);
            gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, mArrayTexCache.tex);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
            return { tex: mArrayTexCache.tex, canMipmap: true };
        }

        // Copy each image's current render result into the corresponding array layer.
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, mArrayTexCache.tex);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, canMipmap ? gl.LINEAR_MIPMAP_LINEAR : (canLinear ? gl.LINEAR : gl.NEAREST));
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, canLinear ? gl.LINEAR : gl.NEAREST);
        for (let i = 0; i < count; i++) {
            const w = Math.min(size, doubleFBOs[i].width || size);
            const h = Math.min(size, doubleFBOs[i].height || size);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, doubleFBOs[i].read.fbo);
            gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 0, 0, w, h);
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        if (canMipmap) {
            gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        }
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

        return { tex: mArrayTexCache.tex, canMipmap };
    }

    //
    //  the crown tiles packed for the shader: the nearest MAX_CROWN_COUNT tiles
    //  of the pattern box (CrownCalculator, nearest first), kept while the group
    //  and the box stay; the transforms map the domain onto the tiles, the
    //  farthest first so that the nearest draw on top
    //
    function prepareCrownData(group, patternTransform) {
        const key = [patternTransform.centerX, patternTransform.centerY, patternTransform.scale, patternTransform.angle, patternTransform.bendX || 0, patternTransform.bendY || 0].join(' ');
        if (!mCrownCache || mCrownCache.group !== group || mCrownCache.key !== key) {
            mCrownCache = { group, key, revTrans: CrownCalculator.calculate(group, patternTransform, { gridRadius: 15, maxCount: MAX_CROWN_COUNT }) };
        }
        const revTrans = mCrownCache.revTrans;
        const loopCount = Math.min(revTrans.length, MAX_CROWN_COUNT);
        const dirTrans = revTrans.slice(0, loopCount).reverse().map(t => t.getInverse());
        DataPacking.packGroupToSampler(mGLCtx.gl, mCrownGroupData, { s: group.getFundDomain(), t: dirTrans });
        return mCrownGroupData;
    }

    // ── Individual sprite rendering path (reuses colorImageSprites with identity perms) ──
    function renderSprites(par, spriteData, ids) {
        const gl = mGLCtx.gl;
        const cmCfg = mConfig;
        const group = par.group;
        if (!group) return false;

        const namesOf = s => s.names || [s.layerId];
        const all = ids.length
            ? spriteData.sprites.filter(s => namesOf(s).some(n => ids.includes(n)))
            : spriteData.sprites;
        if (!all.length) return true;
        const sprites = all.slice(-MAX_SPRITES);

        if (!mSpriteTileData) {
            mSpriteTileData    = DataPacking.createGroupDataSampler(gl);
            mSpriteFloatData   = DataPacking.createDataTexture(gl);
            mSpriteIntData     = DataPacking.createDataTexture(gl);
            mSpriteFastPermTex = createFastPermTexture(gl);
        }

        const defs = getSpriteDefaults();
        const FLOAT_TEX_W = 2 * MAX_SPRITES;
        const TILE_INDEX_TEXELS = MAX_SPRITE_TILES >> 2;
        const INT_TEX_W = 2 * MAX_SPRITES + TILE_INDEX_TEXELS + MAX_TILES;

        const keyParts = [cmCfg.useCrown ? 1 : 0, sprites.length];
        for (let i = 0; i < sprites.length; i++) {
            const s = sprites[i];
            keyParts.push(s.id, s.index, s.box.cx, s.box.cy, s.box.half, s.opacity, s.depth || 0, s.heightScale || 0);
        }
        const packKey = keyParts.join('|');
        const cacheHit = !!(mSpritePackCache && mSpritePackCache.group === group && mSpritePackCache.key === packKey);

        let tileCount = 0;
        let hasDepth = false;
        let hasHeight = false;

        if (cacheHit) {
            tileCount = mSpritePackCache.tileCount;
            hasDepth  = mSpritePackCache.hasDepth;
            hasHeight = mSpritePackCache.hasHeight;
        } else {
            const tiles = [];
            const floatBuf = new Float32Array(FLOAT_TEX_W * 4);
            const intBuf   = new Uint32Array(INT_TEX_W * 4);
            const tileIdxBase  = (2 * MAX_SPRITES) * 4;
            const tilePermBase = (2 * MAX_SPRITES + TILE_INDEX_TEXELS) * 4;
            let used = 0;

            for (let i = sprites.length - 1; i >= 0; i--) {
                const s = sprites[i];
                const key = [s.box.cx, s.box.cy, s.box.half].join(' ');
                let c = mSpriteCrowns.get(s.id);
                if (!c || c.key !== key || c.group !== group) {
                    const rev = CrownCalculator.calculate(group, { centerX: s.box.cx, centerY: s.box.cy, scale: s.box.half, angle: 0 },
                                                          { gridRadius: SPRITE_GRID_RADIUS, maxCount: SPRITE_TILES });
                    c = { key, group, tiles: rev.slice(0, SPRITE_TILES).map(t => ({ fromFD: t.getInverse(), key: CrownCalculator.elementKey(t), word: t.getWord() })) };
                    mSpriteCrowns.set(s.id, c);
                }
                const list = cmCfg.useCrown ? c.tiles : c.tiles.filter(t => t.word === '');
                intBuf[4 * i] = used;
                let count = 0;
                for (const t of list) {
                    if (used >= MAX_SPRITE_TILES) break;
                    let j = tiles.findIndex(x => x.key === t.key);
                    if (j < 0) {
                        if (tiles.length >= MAX_TILES) continue;
                        j = tiles.length;
                        tiles.push(t);
                    }
                    intBuf[tileIdxBase + used++] = j;
                    count++;
                }
                intBuf[4 * i + 1] = count;
                // slot = 0, cosetMask bit 0 set (always visible for coset 0)
                intBuf[4 * i + 2] = (0 | (1 << 8)) >>> 0;
                intBuf[4 * i + 3] = s.index;
                intBuf.set(defs.identityPerm, (MAX_SPRITES + i) * 4);

                floatBuf[4 * i]     = s.box.cx;
                floatBuf[4 * i + 1] = s.box.cy;
                floatBuf[4 * i + 2] = s.box.half;
                floatBuf[4 * i + 3] = s.opacity;
                const depth  = s.depth || 0;
                const hScale = s.heightScale || 0;
                floatBuf[(MAX_SPRITES + i) * 4]     = depth;
                floatBuf[(MAX_SPRITES + i) * 4 + 1] = hScale;
                floatBuf[(MAX_SPRITES + i) * 4 + 2] = 0;
                floatBuf[(MAX_SPRITES + i) * 4 + 3] = 0;
                if (depth !== 0) hasDepth = true;
                if (hScale > 0)  hasHeight = true;
            }
            for (const [id] of mSpriteCrowns) {
                if (!spriteData.sprites.some(s => s.id === id)) mSpriteCrowns.delete(id);
            }

            tileCount = tiles.length;
            const dirTrans = tiles.map(t => t.fromFD);
            DataPacking.packGroupToSampler(gl, mSpriteTileData, { s: group.getFundDomain(), t: dirTrans });
            for (let j = 0; j < tileCount; j++) {
                intBuf.set(defs.identityPerm, tilePermBase + j * 4);
            }

            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.bindTexture(gl.TEXTURE_2D, mSpriteFloatData);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, FLOAT_TEX_W, 1, 0, gl.RGBA, gl.FLOAT, floatBuf);
            gl.bindTexture(gl.TEXTURE_2D, mSpriteIntData);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, INT_TEX_W, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, intBuf);
            gl.bindTexture(gl.TEXTURE_2D, null);

            mSpritePackCache = { group, key: packKey, tileCount, hasDepth, hasHeight };
        }

        if (cmCfg.useMipmap && spriteData.ensureMipmaps) spriteData.ensureMipmaps();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, spriteData.texture);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, cmCfg.useMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

        const permUni = {
            uPermData:        defs.identityPermData,
            uPermSize:        0,
            uUseOrbit:        false,
            uAnchorPerm:      defs.identityPerm,
            uFastPermEnabled: false,
            uFastPermData:    mSpriteFastPermTex,
        };
        const spriteUni = {
            uSpriteArray:       spriteData.texture,
            uSpriteTexSize:     spriteData.size,
            uSpriteCount:       sprites.length,
            uSpriteHeightArray: spriteData.heightTexture,
            uSpriteSdfArray:    spriteData.sdfTexture,
            uSpriteFloatData:   mSpriteFloatData,
            uSpriteIntData:     mSpriteIntData,
            uTileData:          mSpriteTileData,
            uTileCount:         tileCount,
            uUseSlot2:          false,
            uTransparency:      (1. - cmCfg.opacity),
            ...permUni,
            uTexAlpha:          defs.oneTexAlpha,
            uUseMipmap:         cmCfg.useMipmap,
            uFillCells:         false,
            uCellColors:        defs.whiteCellColors,
            uCellColorPermIndex: 0,
            uColoringType:      0,
            uUseTilt:           cmCfg.useTilt || hasDepth || hasHeight,
            uTiltVector: (() => {
                if (!cmCfg.useTilt) return new Float32Array([0, 0]);
                const angle = cmCfg.patternTiltDirection * TORADIANS;
                return new Float32Array([Math.cos(angle), Math.sin(angle)]);
            })(),
        };

        const useGBuf = isFoldBufferSupported(gl);
        const progName = ColorSymPrograms.spriteProgramName(false, ColorSymPrograms.DEFAULT_SPRITE_SORT_SIZE);
        const renderProg = ColorSymPrograms.getProgram(gl, progName);
        if (!renderProg) return false;

        let foldUni = null;
        if (useGBuf) {
            const foldRes = getFoldBuffer(gl).ensurePerm24({
                width:        par.canvas.width,
                height:       par.canvas.height,
                navigatorUni: par.navigatorUni,
                renderUni:    par.renderUni,
                group:        par.group,
                fastFoldPlan: par.fastFoldPlan,
                permUni,
            });
            if (!foldRes) return false;
            foldUni = { uFoldGeomBuf: foldRes.geomTex, uFoldPermBuf: foldRes.permTex };
        }

        enableBlending(gl);
        setViewport(gl, par.canvas);
        renderProg.bind();
        renderProg.setUniforms(par.navigatorUni);
        renderProg.setUniforms(par.renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        renderProg.setUniforms(spriteUni);
        renderProg.setUniforms({ uOpacity: cmCfg.opacity });
        renderProg.blit(null);
        return true;
    }

    function render(par){

       //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        let cmCfg = mConfig;

        let renderUni    = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas       = par.canvas;
        let renderTarget = null;
        //
        const ids = imageIds();
        // with the symmetry off: the items unfolded in the layer's frame, when the pattern draws them so
        const unfolded = (par.useSymmetry === false && par.patternData && par.patternData.getUnfoldedBuffer)
            ? par.patternData.getUnfoldedBuffer(ids, cmCfg.frame) : undefined;
        mLastUnfolded = !!unfolded;
        if (unfolded === null) return;      // nothing to show

        // Individual sprite rendering path (unclipped per-image sprites + Z-buffer height sorting;
        // falls back to buffer path when inspecting an individual RGBA channel)
        const channelId = imageChannelId(cmCfg.dataSource);
        const spriteData = (par.useSymmetry !== false
            && channelId === 0
            && par.patternData && par.patternData.getSprites)
            ? par.patternData.getSprites() : null;
        mLastSprites = !unfolded && !!(spriteData && spriteData.texture);
        if (mLastSprites && renderSprites(par, spriteData, ids)) {
            return;
        }
        mLastSprites = false;
        // the colour picture of density layers (SymChaos's colour symmetry)
        const layers = (!unfolded && par.useSymmetry !== false
            && par.patternData && par.patternData.getDensityLayers)
            ? par.patternData.getDensityLayers() : null;
        mLastDensity = false;
        if (layers) {
            if (!mDensity) mDensity = createDensityLayers();
            mLastDensity = mDensity.render(gl, par, layers,
                { opacity: cmCfg.opacity, interpolation: cmCfg.interpolation, dataSource: channelId, useMipmap: cmCfg.useMipmap });
            if (mLastDensity) return;
        }
        // separated subgroup colour-symmetric fluid/reaction-diffusion layers (FluidColorLayers.js)
        const fluidLayers = (!unfolded && (ids.length === 0 || (ids.length === 1 && (ids[0] === 'dye' || ids[0] === 'gs')))
            && par.patternData && par.patternData.getFluidColorLayers)
            ? par.patternData.getFluidColorLayers() : null;
        mLastFluidLayers = false;
        if (fluidLayers) {
            if (!mFluidLayers) mFluidLayers = createFluidColorLayers();
            mLastFluidLayers = mFluidLayers.render(gl, par, fluidLayers,
                { opacity: cmCfg.opacity, interpolation: cmCfg.interpolation, dataSource: channelId });
            if (mLastFluidLayers) return;
        }
        // separated subgroup colour-symmetric complex wave / phase-twist layers (ComplexColorLayers.js)
        const complexLayers = (!unfolded && (ids.length === 0 || (ids.length === 1 && (ids[0] === 'gl' || ids[0] === 'gs')))
            && par.patternData && par.patternData.getComplexColorLayers)
            ? par.patternData.getComplexColorLayers() : null;
        mLastComplexLayers = false;
        if (complexLayers) {
            if (!mComplexLayers) mComplexLayers = createComplexColorLayers();
            mLastComplexLayers = mComplexLayers.render(gl, par, complexLayers,
                { opacity: cmCfg.opacity, interpolation: cmCfg.interpolation, dataSource: channelId });
            if (mLastComplexLayers) return;
        }
        // the crown needs the group and the pattern box
        const useCrown = !unfolded && cmCfg.useCrown && !!par.group && !!par.patternTransform;
        const arrayPath = !unfolded && (ids.length > 1 || useCrown || cmCfg.useTilt || cmCfg.useMipmap);

        let imageUni;
        let renderProgName;

        if (unfolded) {
            renderProgName = 'bufferToScreenImage';
            imageUni = {
                uSimBuffer:     unfolded.buffer.read,
                uDataSource:    channelId,
                uTransparency:  (1. - cmCfg.opacity),
                uInterpolation: getInterpolationId(cmCfg.interpolation),
                uUseMipmap:     false,
            };
            // a frame of its own: the world square of the buffer, unbent
            if (unfolded.center) {
                Object.assign(imageUni, {
                    uBufScale:  [0.5/unfolded.half, 0],
                    uBufCenter: unfolded.center,
                    uBufBend:   [0, 0],
                });
            }
        } else if (!arrayPath) {
            // ── single-buffer path ────────────────────────────────────────────
            let selectedBuffer = par.dataBuffer;
            if (ids.length === 1 && par.patternData) {
                const compBuf = par.patternData.getComponentBuffer(ids[0]);
                if (compBuf) selectedBuffer = compBuf;
            }
            renderProgName = 'bufferToScreenImage';
            imageUni = {
                uSimBuffer:     selectedBuffer.read,
                uDataSource:    channelId,
                uTransparency:  (1. - cmCfg.opacity),
                uInterpolation: getInterpolationId(cmCfg.interpolation),
                uUseMipmap:     false,
            };
        } else {
            // ── the image array: bufferToScreenImageArray ─────────────────────
            // Collect DoubleFBOs so we can access both .read and .width/.height.
            // Use optional chaining on getComponentBuffer — simple PatternData
            // objects (from PatternImage) don't implement it.
            const doubleFBOs = ids
                .map(id => par.patternData?.getComponentBuffer?.(id))
                .filter(Boolean);
            // Fall back to the main buffer when no ids are resolved.
            const buffers = doubleFBOs.length > 0 ? doubleFBOs : [par.dataBuffer];
            const { tex: arrayTex, canMipmap } = updateImageArrayTex(gl, buffers);
            const crownData = useCrown ? prepareCrownData(par.group, par.patternTransform) : renderUni.uGroupData;
            const angle = cmCfg.patternTiltDirection * TORADIANS;
            renderProgName = 'bufferToScreenImageArray';
            imageUni = {
                uImageArray:    arrayTex,
                uNumImages:     buffers.length,
                uDataSource:    channelId,
                uTransparency:  (1. - cmCfg.opacity),
                uInterpolation: getInterpolationId(cmCfg.interpolation),
                uUseCrown:      useCrown,
                uCrownData:     crownData,
                uUseTilt:       cmCfg.useTilt,
                uTiltVector:    new Float32Array([Math.cos(angle), Math.sin(angle)]),
                uUseMipmap:     canMipmap,
            };
        }

        //
        // render the complete image
        //
        let foldUni = null;
        if (mPrograms.usesFoldGBuffer && mPrograms.usesFoldGBuffer()) {
            const foldRes = getFoldBuffer(gl).ensurePlain({
                width: canvas.width,
                height: canvas.height,
                navigatorUni,
                renderUni,
                group: par.group,
                fastFoldPlan: par.fastFoldPlan,
            });
            if (!foldRes) return;
            foldUni = { uFoldGeomBuf: foldRes.geomTex };
        }
        enableBlending(gl);
        let renderProg = mPrograms.getProgram(renderProgName);
        renderProg.bind();

        // uniforms for complete canvas transform
        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        renderProg.setUniforms(imageUni);
        renderProg.setUniforms({uOpacity: cmCfg.opacity});
        setViewport(gl, canvas);
        renderProg.blit(renderTarget);

    }

    function init(par){

       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;
        mOnChange = par.onChange;
        mComponents = par.components || null;
        if (par.imageLabel !== undefined && par.imageLabel !== null) {
            mImageLabel = String(par.imageLabel);
        }
        mPrograms = SymRendererPrograms();
        mCrownGroupData = DataPacking.createGroupDataSampler(mGLCtx.gl);
        if (mParams && mParams.imageId) mParams.imageId.updateDisplay();

    }

    //
    //
    //
    function getParams(){
        if(!mParams)
            mParams = makeParams(mConfig);
        return mParams;

    }

    //
    //  the params as the panel shows them: the images, the data source; a
    //  closed folder for the rendering. Only the UI: getParams() is what is
    //  saved, as before.
    //
    let mPanelParams = null;
    function getPanelParams(){
        if (mPanelParams) return mPanelParams;
        const p = getParams();
        const rendering = ParamUiFolder({name: 'rendering', tooltip: 'Sampling and depth options'});
        const sorting = ParamUiRow({});
        const interp = ParamUiRow({name: 'interp', tooltip: 'Texture sampling filter'});
        mPanelParams = {
            id:           p.id,
            enabled:      p.enabled,
            useSymmetry:  p.useSymmetry,
            opacity:      p.opacity,
            imageId:      p.imageId,
            frame:        p.frame,
            dataSource:   p.dataSource,
            rendering,
            sorting:      rendering.contain(sorting),
            useCrown:     rendering.contain(sorting.contain(p.useCrown)),
            useTilt:      rendering.contain(sorting.contain(p.useTilt)),
            patternTiltDirection: rendering.contain(p.patternTiltDirection),
            interp:       rendering.contain(interp),
            interpolation: rendering.contain(interp.contain(p.interpolation, {tooltip: 'Texture sampling filter'})),
            useMipmap:    rendering.contain(interp.contain(p.useMipmap)),
        };
        return mPanelParams;
    }

    function setParamsMap(values, initialize = false) {
        if (!values || typeof values !== 'object') return;
        const next = (values.dataSource !== undefined)
            ? { ...values, dataSource: normalizeDataChannel(values.dataSource) }
            : values;
        setParamValues(getParams(), next, initialize);
    }

    return {
        getParams:    getParams,
        getPanelParams,
        setParamsMap,
        usesPatternBuffer: () => !mLastSprites && !mLastDensity && !mLastFluidLayers,
        // the components it shows ([]: all of them), null when none can be seen
        componentIds: () => mConfig.opacity > 0 ? imageIds() : null,
        // for picking (DrawingEditor, PatternTransformHandler, SymPixDepthTool):
        // unfolded items when symmetry is off, or full sprite-layer descriptor when rendering sprites
        describeCopies: () => {
            if (mLastUnfolded) return { unfolded: true, entries: imageIds().map(id => [id]), opacity: mConfig.opacity };
            if (!mLastSprites) return null;
            const ids = imageIds();
            const angle = mConfig.patternTiltDirection * TORADIANS;
            return {
                sprites:          true,
                entries:          ids.length ? [ids] : [],
                opacity:          mConfig.opacity,
                useCrown:         mConfig.useCrown,
                crownCount:       MAX_CROWN_COUNT,
                spriteTiles:      SPRITE_TILES,
                spriteGridRadius: SPRITE_GRID_RADIUS,
                maxSprites:       MAX_SPRITES,
                tilt:             mConfig.useTilt ? [Math.cos(angle), Math.sin(angle)] : null,
                spriteCopyColor:  (_sides, _tileWord, sprite) => (sprite && sprite.opacity > 0) ? 0 : -1,
            };
        },
        getClassName: (() => MYNAME),
        getId:        () => mIdRef.id,
        setId:        (id) => { mIdRef.id = id; },
        setOnIdChange:(fn) => { mOnIdChange = fn; },
        init:         init,
        render:       render,
        getRequiredPrograms: (ctx = {}) => {
            if (!mPrograms) return [];
            const ids = imageIds();
            const unfolded = (mConfig.useSymmetry === false) && !!ctx.supportsUnfolded;
            const isSprites = !unfolded && (mConfig.useSymmetry !== false) && (imageChannelId(mConfig.dataSource) === 0) && !!ctx.hasSprites;
            if (isSprites) {
                const name = ColorSymPrograms.spriteProgramName(false, ColorSymPrograms.DEFAULT_SPRITE_SORT_SIZE);
                const list = [{ builder: ColorSymPrograms, name, label: 'Image Sprites', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 400 }];
                if (ctx.useFoldGBuffer) {
                    list.push(foldProgramSpec('perm24', ctx.foldModeGroup || 'none'));
                }
                return list;
            }
            // the colour picture of density layers, when the pattern has them now
            const isDensity = !unfolded && (mConfig.useSymmetry !== false)
                && !!ctx.hasDensityLayers && !!ctx.useFoldGBuffer;
            if (isDensity) {
                if (!mDensity) mDensity = createDensityLayers();
                return mDensity.getRequiredPrograms({ ...ctx, useMipmap: mConfig.useMipmap });
            }
            // separated subgroup colour layers for Navier-Stokes fluid
            if (ctx.hasFluidColorLayers) {
                if (!mFluidLayers) mFluidLayers = createFluidColorLayers();
                return mFluidLayers.getRequiredPrograms({
                    ...ctx,
                    useSymmetry: mConfig.useSymmetry !== false,
                });
            }
            // separated subgroup colour-symmetric complex wave layers (Ginzburg-Landau)
            if (ctx.hasComplexColorLayers) {
                if (!mComplexLayers) mComplexLayers = createComplexColorLayers();
                return mComplexLayers.getRequiredPrograms({
                    ...ctx,
                    useSymmetry: mConfig.useSymmetry !== false,
                });
            }
            const useCrown = !unfolded && mConfig.useCrown;
            const arrayPath = !unfolded && (ids.length > 1 || useCrown || mConfig.useTilt || mConfig.useMipmap);
            const name = arrayPath ? 'bufferToScreenImageArray' : 'bufferToScreenImage';
            const list = [{ builder: mPrograms, name, label: 'Image Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 400 }];
            if (arrayPath && mConfig.useMipmap) {
                list.push({ builder: mPrograms, name: 'copy', label: 'Image Mipmap Copy', weight: 1, expectedMs: 30 });
            }
            if (ctx.useFoldGBuffer) {
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                list.push(foldProgramSpec('plain', grp));
            }
            return list;
        },
        // the pattern's names changed: the names picker shows them
        onComponentsChanged: () => { if (mParams) mParams.imageId.updateDisplay(); },
        get enabled(){ return mConfig.enabled; },
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        // how the image is read between texels ('linear', 'biquadratic', 'box'): SymChaos's
        // crown reaches as far as the filter reads (AttractorCrown.crownFilterReach)
        get interpolation(){ return mConfig.interpolation; },
    }

} // function VisualizationImage


export {
   VisualizationImage
}
