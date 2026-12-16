import {    
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamChoice,
    ParamString,
    ParamObj,
    ParamImageList,
    ParamUiRow,
    ParamUiFolder,
    setParamValues,
    setViewport,
    enableBlending,
    VisualizationOptions,
    ColorSymPrograms,

    InterpolationNames,
    getInterpolationId,
    Subgroups,
    CrownCalculator,
    DataPacking,
    wordToPerm,
    invertPerm,
    cosetsToFoldPerms,
    foldPermsStr,
    foldPermsToCosets,
    packPerm,
    createPerm24FoldState,
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
    transToPackedPerms,
    strToPermutations,
    ColorTiles,
    ColorTransition,
    parseImageList,
    imageListNames,
    imageListCosets,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
} from './modules.js';




const DEBUG = false;
const MYNAME = 'VisualizationColorSym';
const DataSourceNames = VisualizationOptions.dataSourceNames;
const MAX_CROWN_COUNT = 20;
// the sprite path (a pattern with getSprites): the bounds of the shader
// colorImageSprites, and the tiles looked at per sprite
const MAX_SPRITES = 32;
const MAX_TILES = 64;
const MAX_SPRITE_TILES = 64*4;
const SPRITE_TILES = 16;
const SPRITE_GRID_RADIUS = 7;

const COLORING_TYPE_NAMES = ['none', 'mult', 'invMut', 'hueShift'];
const COLORING_TYPE = { 'none': 0, 'mult': 1, 'invMut': 2, 'hueShift': 3 };
const TORADIANS = Math.PI / 180;
// where the layer with the symmetry off puts its items: a box of its own
// around them, or the pattern box (PatternDrawing.getUnfoldedBuffer)
const FRAME_NAMES = ['fit', 'pattern'];


//
//  Color Symmetry visualization layer.
//  Renders a PatternImageArray as a composited multi-image using sampler2DArray.
//
//  par.config - optional initial values 
//
function VisualizationColorSym(par={}){
    
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        frame: FRAME_NAMES[0],
        opacity: 1,
        interpolation: InterpolationNames[0], 
        dataSource: DataSourceNames[0],
        useMipmap: false,
        imageId: '',
        cosets: '',
        permIndex: 0,
        useCrown: false,
        useOrbit: false,
        mask: '',
        coloringType: 'none',
        patternTiltDirection: 0,
        useTilt: false,
        sortSize: ColorSymPrograms.DEFAULT_SPRITE_SORT_SIZE,
    };

    if(par.config){
        const cfg = { ...par.config };
        if (cfg.cosets === undefined && cfg.permutations !== undefined) {
            cfg.cosets = foldPermsToCosets(cfg.permutations, !!cfg.useOrbit);
        }
        delete cfg.permutations;
        Object.assign(mConfig, cfg);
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
    let mCrownGroupData = null;
    // the crown tiles of the last group and box: {group, key, revTrans}
    let mCrownCache = null;
    // sprites: the tiles' maps and sprite/tile metadata packed into data textures
    // (keeps colorImageSprites well below mobile MAX_FRAGMENT_UNIFORM_VECTORS),
    // and per sprite id the tiles its box meets, {key, group, tiles}
    let mSpriteTileData = null;
    let mSpriteFloatData = null;
    let mSpriteIntData = null;
    let mSpritePackCache = null;
    let mInteractiveFbo = null;
    const mSpriteCrowns = new Map();
    // did the last render show sprites (then the main buffer is not sampled)
    let mLastSprites = false;
    // the buffer path's last entries as drawn (ImageList.js): coset j's
    // components at j, [] where the pattern had none; [] for everything
    let mBufferEntries = [];

    // Cell color palette (cosine palette → uCellColors uniform) used when multiplyColors is on.
    // the mask hides cosets' images, not colours: the strip's eyes set it
    const mColorTiles = ColorTiles({
        getAlpha:     () => 1.0,
        getColorMask: () => '',
        getPermIndex: () => mConfig.permIndex,
        mask:         { get: () => mConfig.mask, set: (text) => getParams().mask.setValue(text) },
    });

    const mTransition = ColorTransition({ allowShape: true, onChange: () => onChange(null) });

    // canonical coset permutations (sublib's `cosets`, left-to-right generator action),
    // and the fold permutations derived from them for the active reading (`cosets` when
    // useOrbit is false, `invcos` when useOrbit is true)
    let mCosetPerms = strToPermutations(mConfig.cosets);
    let mGeneratorPerms = cosetsToFoldPerms(mCosetPerms, mConfig.useOrbit);
    let mInvGeneratorPerms = mGeneratorPerms.map(p => invertPerm(p));
    let mPermSize = mCosetPerms.length ? mCosetPerms[0].length : 0;

    // Shared perm24 fold state (side perms, packed uPermData, fast-fold tex, anchor perm)
    const mFoldState = createPerm24FoldState();
    mFoldState.invalidate(mGeneratorPerms);

    function syncFoldPerms() {
        mGeneratorPerms = cosetsToFoldPerms(mCosetPerms, mConfig.useOrbit);
        mInvGeneratorPerms = mGeneratorPerms.map(p => invertPerm(p));
        mFoldState.invalidate(mGeneratorPerms);
    }

    // Per-texture-layer alpha mask (0.0 = hidden, 1.0 = visible), padded with 1s.
    const MAX_TEX_COUNT = MAX_COLORS_COUNT;
    let mTexAlpha = new Float32Array(MAX_TEX_COUNT).fill(1.0);

    // the table of subgroups of the renderer's group, handed over by the renderer at init
    let mGroupTables = null;
    // the pattern's names for the images chips ({getTree, getSelectedIds}), from init; null: none
    let mComponents = null;
    // readonly label for single-image patterns without named components (e.g. 'Attractor')
    let mImageLabel = par.imageLabel || null;

    const mSubgroups = Subgroups({
        getGroupTables: () => mGroupTables,
        getLayerParams: () => {
            const params = getParams();
            return {
                cosets:    params.cosets,
                permIndex: params.permIndex,
                useOrbit:  params.useOrbit,
                count:     mColorTiles.getParams().count,
            };
        },
        onChange: () => onChange(null)
    });


    function onChange(param){
        
      if(DEBUG)console.log(`${MYNAME}.onChange()`, param);
      refreshImages();
      if(mOnChange) mOnChange(param);
        
    }

    // the images chips show the colours, the mask and the pattern's names as they are now
    function refreshImages(){
        if (mParams) mParams.imageId.updateDisplay();
    }

    // the cosets of the chips: the colour of each and whether the mask shows it
    function imageCosets(){
        const n = mColorTiles.getCount();
        const c = mColorTiles.getColors();
        const byte = v => Math.round(Math.max(0, Math.min(1, v))*255);
        const out = [];
        for (let i = 0; i < n; i++) {
            out.push({ color: 'rgb(' + [0, 1, 2].map(k => byte(c[4*i + k])).join(', ') + ')', shown: mTexAlpha[i] > 0 });
        }
        return out;
    }



    //
    //  Parse canonical mConfig.cosets and derive the shader fold permutations
    //  for the current reading (cosets when useOrbit is false, invcos when true).
    //
    //  Format: space-separated words, each word encodes one permutation.
    //  Each character maps its position: 'a'->0, 'b'->1, ..., 'z'->25.
    //  Identity of size n is "abcde..." (first n letters in order).
    //
    function onCosetsChanged() {
        mCosetPerms = strToPermutations(mConfig.cosets);
        syncFoldPerms();
        mSubgroups.onPermutationsChanged();

        mPermSize = 0;

        if (mCosetPerms.length === 0) {
            if (DEBUG) console.log(`${MYNAME}.onCosetsChanged(): empty — using identity`);
            onChange(null);
            return;
        }

        mPermSize = mCosetPerms[0].length;

        // Keep ColorTiles count and placement bounds in sync with the permutation size.
        mColorTiles.getParams().count.setValue(mPermSize);
        const params = getParams();
        if (params && params.permIndex) {
            params.permIndex.setMax(mPermSize - 1);
        }
        mTransition.setMaxPlacement(mPermSize - 1);

        if (DEBUG) console.log(`${MYNAME}.onCosetsChanged(): ${mCosetPerms.length} cosets, size=${mPermSize}`);
        onChange(null);
    }

    function onUseOrbitChanged() {
        syncFoldPerms();
        mSubgroups.updateCheck();
        onChange(null);
    }

    //
    //  Parse mConfig.mask into mTexAlpha.
    //  Each character: '0' → 0.0, anything else → 1.0.
    //  Positions beyond the string length are filled with 1.0.
    //
    function onMaskChanged() {
        const str = mConfig.mask || '';
        for (let i = 0; i < MAX_TEX_COUNT; i++) {
            mTexAlpha[i] = (i < str.length && str[i] === '0') ? 0.0 : 1.0;
        }
        if(DEBUG) console.log(`${MYNAME}.onMaskChanged(): "${str}"`, mTexAlpha.slice(0, 8));
        mColorTiles.updateStrip();
        onChange(null);
    }

    function onSortSizeChanged() {
        const clamped = ColorSymPrograms.clampSpriteSortSize(mConfig.sortSize);
        if (clamped !== mConfig.sortSize) {
            mConfig.sortSize = clamped;
            if (mParams && mParams.sortSize) mParams.sortSize.updateDisplay();
        }
        onChange(null);
    }

    function makeParams(cf) {

        let oc = onChange;

        const params = {
            id: ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:       ParamBool({obj: cf, key:'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry:   ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:       ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc}),
            frame:         ParamChoice({obj: cf, key: 'frame', choice: FRAME_NAMES, tooltip: 'Unfolded image bounds', onChange: oc}),
            imageId:       ParamImageList({obj: cf, key: 'imageId', name: 'images', onChange: oc,
                                           getCosets: imageCosets,
                                           getTree: () => (mComponents ? mComponents.getTree() : null),
                                           getSelectedIds: () => (mComponents ? mComponents.getSelectedIds() : []),
                                           getFixedLabel: () => mImageLabel,
                                           tooltip: 'Source images per coset'}),
            cosets:        ParamString({obj: cf, key: 'cosets', name: 'cosets', tooltip: 'Coset generator permutations', onChange: onCosetsChanged}),
            permIndex:     ParamInt({obj: cf, key: 'permIndex', name:'placement', min: 0, max: 23, step: 1, tooltip: 'Starting coset placement', onChange: oc}),
            useOrbit:      ParamBool({obj: cf, key: 'useOrbit', name: 'orbits', tooltip: 'Use orbit coloring', onChange: onUseOrbitChanged}),
            mask:          ParamString({obj: cf, key: 'mask', tooltip: 'Show or hide cosets', onChange: onMaskChanged}),
            subgroups:     ParamObj({name: 'subgroups', obj: mSubgroups, tooltip: 'Choose symmetry subgroup'}),
            coloringType:  ParamChoice({obj: cf, key: 'coloringType', name: 'coloring', choice: COLORING_TYPE_NAMES, tooltip: 'Coset image coloring mode', onChange: oc}),
            colorTiles:    ParamObj({name: 'colors', obj: mColorTiles, tooltip: 'Coset palette colors'}),
            useCrown:      ParamBool({obj: cf, key: 'useCrown', name: 'crown', tooltip: 'Include neighboring crown tiles', onChange: oc}),
            useTilt:       ParamBool({obj: cf, key: 'useTilt', name: 'depth sort', tooltip: 'Depth-sort overlapping tiles', onChange: oc}),
            patternTiltDirection: ParamFloat({obj: cf, key: 'patternTiltDirection', name: 'tilt angle°', min: -180, max: 180, step: 1, tooltip: 'Depth sort direction angle', onChange: oc}),
            sortSize:      ParamInt({obj: cf, key: 'sortSize', name: 'sorting size',
                                     min: ColorSymPrograms.MIN_SPRITE_SORT_SIZE,
                                     max: ColorSymPrograms.MAX_SPRITE_SORT_SIZE,
                                     step: 1, onFinishChange: onSortSizeChanged,
                                     tooltip: 'Max sprites per pixel'}),
            useMipmap:     ParamBool({obj: cf, key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc}),
            interpolation: ParamChoice({obj: cf, key: 'interpolation', name: 'interp', choice: InterpolationNames, tooltip: 'Texture sampling filter', onChange: oc}),
            transition:    ParamObj({name: 'transition', obj: mTransition, tooltip: 'Placement transition settings'}),
        };
        // Legacy compatibility alias (non-enumerable, non-serializable): exposes the
        // shader fold permutations Q = foldPermsStr(cosets, useOrbit) so existing scripts
        // (catalog_driver.js, placement_trajectory.js, etc.) keep working untouched.
        Object.defineProperty(params, 'permutations', {
            enumerable: false,
            configurable: true,
            value: {
                getValue: () => foldPermsStr(cf.cosets, cf.useOrbit),
                setValue: (v) => params.cosets.setValue(foldPermsToCosets(v, cf.useOrbit)),
                updateDisplay: () => params.cosets.updateDisplay(),
                serializable: false,
            },
        });
        return params;

    } // function makeParams()

    
    // Build (or reuse) a TEXTURE_2D_ARRAY containing one layer per DoubleFBO.
    // doubleFBOs: array of DoubleFBO objects (from patternData.getComponentBuffer()).
    // Each frame the current read framebuffer of every FBO is copied into its layer.
    // For float sources (SymChaos RGBA32F, SymDraw RGBA32F) with mipmaps enabled,
    // each slice is blitted into an RGBA8 array texture so gl.generateMipmap() is
    // guaranteed by WebGL2 core on every GPU.
    function updateImageArrayTex(gl, doubleFBOs) {
        const count = doubleFBOs.length;
        const size  = doubleFBOs[0].width;  // PatternImage buffers are always square
        const srcFmt = doubleFBOs[0].internalFormat ?? doubleFBOs[0].read?.internalFormat;
        const isFloatSrc = (srcFmt !== undefined)
            ? (srcFmt === gl.RGBA32F || srcFmt === gl.RGBA16F)
            : !!gl.getExtension('EXT_color_buffer_float');
        const wantMipmap = !!mConfig.useMipmap;
        const blitToRGBA8 = wantMipmap && isFloatSrc;
        const copyProg = blitToRGBA8 ? mPrograms?.getProgram?.(gl, 'blitLayer') : null;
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

    /**
     * Calculates the crown transforms, packs them into a GL sampler,
     * and computes the packed permutation data for shader usage.
     * Reverses the transforms list to render inner tiles on top of outer ones.
     * 
     * @param {Group} group - The symmetry group.
     * @param {Object} patternTransform - The current pattern transform.
     * @returns {Object} An object containing { crownData, crownPerms }.
     */
    function prepareCrownData(group, patternTransform) {
        // the nearest MAX_CROWN_COUNT tiles of the box (nearest first), kept
        // while the group and the box stay
        const key = [patternTransform.centerX, patternTransform.centerY, patternTransform.scale, patternTransform.angle, patternTransform.bendX || 0, patternTransform.bendY || 0].join(' ');
        if (!mCrownCache || mCrownCache.group !== group || mCrownCache.key !== key) {
            mCrownCache = { group, key, revTrans: CrownCalculator.calculate(group, patternTransform, { gridRadius: 15, maxCount: MAX_CROWN_COUNT }) };
        }
        const revTrans = mCrownCache.revTrans;
        const loopCount = Math.min(revTrans.length, MAX_CROWN_COUNT);
        // dirTrans[g] = revTrans[g]^-1: maps FD → adjacent tile g in world space.
        // Used for both geometry and permutations:
        //   Geometry:     the shader applies dirTrans[g] to a FD point to locate the
        //                 adjacent tile's image in world coords (correct even when
        //                 the pattern center is offset from the FD center).
        //   Permutations: wordToPerm(dirTrans[g].word, ...) produces the correct
        //                 crown color permutation consistent with the FD tiling shader.
        // Reversed so that transforms closer to the center are rendered last (on top).
        let dirTrans = revTrans.slice(0, loopCount).reverse().map(t => t.getInverse());

        const crownGroup = {
            s: group.getFundDomain(),
            t: dirTrans
        };
        const gl = mGLCtx.gl;
        DataPacking.packGroupToSampler(gl, mCrownGroupData, crownGroup);
        const crownData = mCrownGroupData;

        const sidePerms = mFoldState.getSidePerms();
        const invSidePerms = mFoldState.getInvSidePerms();
        const sideNames = mFoldState.getSideNames();
        const crownPerms = transToPackedPerms(dirTrans, sidePerms, invSidePerms, mConfig.useOrbit, sideNames);

        if (DEBUG) {
            const crownPermsInfo = dirTrans.map(t => {
                const perm = wordToPerm(t.getWord(), sidePerms, invSidePerms, mConfig.useOrbit, sideNames);
                return `${t.getWord() || "identity"}: [${perm.join(",")}]`;
            }).join(", ");
            console.log(`Crown Permutations: ${crownPermsInfo}`);
        }

        return { crownData, crownPerms };
    }

    //
    //  the sprite path: every sprite (an item of the drawing in its own buffer)
    //  is seen through the tiles meeting its box, nearest first; the union of
    //  those tiles goes to the shader with their permutations, each sprite
    //  with its box, opacity, slot, the cosets its layer is listed for
    //  (entries, ImageList.js) and the indices of its tiles
    //
    function renderSprites(par, spriteData, entries, permUni){
        const gl = mGLCtx.gl;
        const cmCfg = mConfig;
        const group = par.group;
        const sidePerms = mFoldState.getSidePerms();
        const invSidePerms = mFoldState.getInvSidePerms();
        const sideNames = mFoldState.getSideNames();
        const generatorNames = mFoldState.getGeneratorNames();
        const names = imageListNames(entries);
        // a sprite's names: its layer's, its groups' and its own
        const namesOf = s => s.names || [s.layerId];
        const all = entries.length ? spriteData.sprites.filter(s => namesOf(s).some(n => names.includes(n))) : spriteData.sprites;
        const sprites = all.slice(-MAX_SPRITES);

        const tiles = [];
        const FLOAT_TEX_W = 2 * MAX_SPRITES;
        const TILE_INDEX_TEXELS = MAX_SPRITE_TILES >> 2;
        const INT_TEX_W = 2 * MAX_SPRITES + TILE_INDEX_TEXELS + MAX_TILES;
        const needSelfSdf = mTransition.usesSpriteSelfSdf() && typeof spriteData.ensureSdf === 'function';
        if (needSelfSdf) spriteData.ensureSdf(mTransition.getSdfResolution());
        const sdfRes = needSelfSdf ? mTransition.getSdfResolution() : 0;

        // Build a deterministic key over everything baked into mSpriteTileData / floatBuf / intBuf.
        // During pan/zoom/rotate, none of these change so we skip all JS packing & 3 texImage2D calls.
        const entryKey = entries.map(e => e.length ? e.join('+') : '-').join(' ');
        const keyParts = [
            cmCfg.useCrown ? 1 : 0,
            cmCfg.useOrbit ? 1 : 0,
            cmCfg.permIndex,
            mTransition.getPlacement2(),
            mPermSize,
            sdfRes,
            entryKey,
            sprites.length,
        ];
        for (let i = 0; i < sprites.length; i++) {
            const s = sprites[i];
            keyParts.push(
                s.id, s.index, s.box.cx, s.box.cy, s.box.half, s.opacity,
                s.depth || 0, s.heightScale || 0, s.slot || 0, s.word || '',
                needSelfSdf ? (s.sdfMin || 0) : 0, namesOf(s).join(','),
            );
        }
        const packKey = keyParts.join('|');
        const cacheHit = !!(
            mSpritePackCache &&
            mSpritePackCache.group === group &&
            mSpritePackCache.sidePerms === sidePerms &&
            mSpritePackCache.generatorPerms === mGeneratorPerms &&
            mSpritePackCache.key === packKey
        );

        let tileCount = 0;
        let hasDepth = false;
        let hasHeight = false;
        let spriteSdfGlobalMin = 0;

        if (cacheHit) {
            tileCount = mSpritePackCache.tileCount;
            hasDepth = mSpritePackCache.hasDepth;
            hasHeight = mSpritePackCache.hasHeight;
            spriteSdfGlobalMin = mSpritePackCache.spriteSdfGlobalMin;
        } else {
            const floatBuf = new Float32Array(FLOAT_TEX_W * 4);
            const intBuf   = new Uint32Array(INT_TEX_W * 4);
            const tileIdxBase  = (2 * MAX_SPRITES) * 4;
            const tilePermBase = (2 * MAX_SPRITES + TILE_INDEX_TEXELS) * 4;
            // a sprite's colour permutation after the tile's: the identity unless set
            const identity = packPerm([]);
            let used = 0;
            // the top sprite first: if the tiles run out, they do so at the bottom,
            // and what was added last still shows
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
                // without the crown a sprite is seen through the domain alone
                const list = cmCfg.useCrown ? c.tiles : c.tiles.filter(t => t.word === '');
                intBuf[4*i] = used;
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
                intBuf[4*i + 1] = count;
                // the slot (the layer's offset, moved by the sprite's own) in the low
                // byte, above it the cosets whose tiles show the sprite, a bit each;
                // a sprite carried by a symmetry (s.word: a group made of copies,
                // in the document's generators) takes the slot that symmetry's
                // permutation gives, so its copies keep the colours they had
                // (coloured by cosets: the slot moved by the word's permutation; by
                // orbits: the colour index permuted after the tile's)
                let slot = mPermSize > 0 ? (cmCfg.permIndex + (s.slot || 0)) % mPermSize : 0;
                let slot2 = mPermSize > 0 ? (mTransition.getPlacement2() + (s.slot || 0)) % mPermSize : 0;
                intBuf.set(identity, (MAX_SPRITES + i) * 4);
                if (s.word && mPermSize > 0) {
                    const perm = wordToPerm(s.word, mGeneratorPerms, mInvGeneratorPerms, cmCfg.useOrbit, generatorNames);
                    if (cmCfg.useOrbit) intBuf.set(packPerm(perm), (MAX_SPRITES + i) * 4);
                    else {
                        if (perm[slot] !== undefined) slot = perm[slot];
                        if (perm[slot2] !== undefined) slot2 = perm[slot2];
                    }
                }
                intBuf[4*i + 2] = (slot | (imageListCosets(entries, namesOf(s), MAX_COLORS_COUNT) << 8)) >>> 0;
                // the sprite's layer of the texture array
                intBuf[4*i + 3] = s.index;
                floatBuf[4*i] = s.box.cx; floatBuf[4*i + 1] = s.box.cy; floatBuf[4*i + 2] = s.box.half; floatBuf[4*i + 3] = s.opacity;
                const depth = s.depth || 0;
                const hScale = s.heightScale || 0;
                const sdfMin = needSelfSdf ? (s.sdfMin || 0) : 0;
                floatBuf[(MAX_SPRITES + i) * 4]     = depth;
                floatBuf[(MAX_SPRITES + i) * 4 + 1] = hScale;
                floatBuf[(MAX_SPRITES + i) * 4 + 2] = slot2;
                floatBuf[(MAX_SPRITES + i) * 4 + 3] = sdfMin;
                if (needSelfSdf && sdfMin < 0) {
                    const worldMin = sdfMin * s.box.half;
                    if (worldMin < spriteSdfGlobalMin) spriteSdfGlobalMin = worldMin;
                }
                if (depth !== 0) hasDepth = true;
                if (hScale > 0) hasHeight = true;
            }
            for (const [id] of mSpriteCrowns) if (!spriteData.sprites.some(s => s.id === id)) mSpriteCrowns.delete(id);

            tileCount = tiles.length;
            const dirTrans = tiles.map(t => t.fromFD);
            DataPacking.packGroupToSampler(gl, mSpriteTileData, { s: group.getFundDomain(), t: dirTrans });
            intBuf.set(transToPackedPerms(dirTrans, sidePerms, invSidePerms, cmCfg.useOrbit, sideNames), tilePermBase);

            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.bindTexture(gl.TEXTURE_2D, mSpriteFloatData);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, FLOAT_TEX_W, 1, 0, gl.RGBA, gl.FLOAT, floatBuf);
            gl.bindTexture(gl.TEXTURE_2D, mSpriteIntData);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, INT_TEX_W, 1, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, intBuf);
            gl.bindTexture(gl.TEXTURE_2D, null);

            mSpritePackCache = {
                group,
                sidePerms,
                generatorPerms: mGeneratorPerms,
                key: packKey,
                tileCount,
                hasDepth,
                hasHeight,
                spriteSdfGlobalMin,
            };
        }

        if (cmCfg.useMipmap) spriteData.ensureMipmaps();
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, spriteData.texture);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, cmCfg.useMipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);

        const transUni = mTransition.getUniforms(par, {
            gl,
            shapeHalf: 1.0,
            shapeMarginFrac: spriteData.marginFrac || 0,
            permSize: mPermSize,
            hasSpriteSdf: needSelfSdf,
            spriteSdfGlobalMin,
        });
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
            uTransparency:  (1. - cmCfg.opacity),
            ...permUni,
            uTexAlpha:      mTexAlpha,
            uUseMipmap:     cmCfg.useMipmap,
            uFillCells:          false,
            uCellColors:         mColorTiles.getPremultColors(),
            uCellColorPermIndex: mColorTiles.getPermIndex(),
            uColoringType:       COLORING_TYPE[cmCfg.coloringType] ?? 0,
            // sorted by depth while depth sort is on, or a sprite has a depth
            // of its own or heights (then by those alone, without a tilt)
            uUseTilt:    cmCfg.useTilt || hasDepth || hasHeight,
            uTiltVector: (() => {
                if (!cmCfg.useTilt) return new Float32Array([0, 0]);
                const angle = cmCfg.patternTiltDirection * TORADIANS;
                return new Float32Array([Math.cos(angle), Math.sin(angle)]);
            })(),
            ...transUni,
        };

        const useGBuf = isFoldBufferSupported(gl);
        const mode = mTransition.getMode();
        const useShape = useGBuf && mTransition.usesShapeShader();
        const useComposite = useGBuf && mode !== 'none' && !useShape;

        const progName = useGBuf
            ? mPrograms.spriteProgramName(useShape ? 'shape' : false, cmCfg.sortSize)
            : mPrograms.spriteProgramName(mode !== 'none', cmCfg.sortSize);
        let renderProg = mPrograms.getProgram(gl, progName);
        if(!renderProg) {
            console.warn(MYNAME + '.renderSprites(): program unavailable, falling back to colorImageArray');
            return false;
        }
        const cw = par.canvas.width;
        const ch = par.canvas.height;
        const pxCount = cw * ch;
        const blitProg = (par.interactive && pxCount > 1100000) ? mPrograms.getProgram(gl, 'blitLayer') : null;
        const useInteractiveFbo = !!blitProg;

        let tw = cw;
        let th = ch;
        let navUni = par.navigatorUni;
        let finalTarget = null;

        if (useInteractiveFbo) {
            // Interactive 0.75x (max 1.25M px) offscreen FBO + alpha-blended quad composite
            // preserves full canvas dimensions, pointer coordinates, and sharp underlying layers;
            // full 1.0x frame settles 140 ms after navigation input stops.
            const sc = Math.max(0.55, Math.min(0.75, Math.sqrt(1250000 / pxCount)));
            tw = Math.max(1, Math.round(cw * sc));
            th = Math.max(1, Math.round(ch * sc));
            if (!mInteractiveFbo || mInteractiveFbo.gl !== gl) {
                mInteractiveFbo = { gl, fbo: gl.createFramebuffer(), tex: gl.createTexture(), textures: [], w: 0, h: 0 };
            }
            if (mInteractiveFbo.w !== tw || mInteractiveFbo.h !== th) {
                gl.bindTexture(gl.TEXTURE_2D, mInteractiveFbo.tex);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, tw, th, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
                gl.bindFramebuffer(gl.FRAMEBUFFER, mInteractiveFbo.fbo);
                gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mInteractiveFbo.tex, 0);
                gl.bindFramebuffer(gl.FRAMEBUFFER, null);
                gl.bindTexture(gl.TEXTURE_2D, null);
                mInteractiveFbo.w = tw;
                mInteractiveFbo.h = th;
            }
            navUni = { ...par.navigatorUni, u_pixelSize: par.navigatorUni.u_pixelSize / sc };
            finalTarget = mInteractiveFbo;
        }

        if (useGBuf) {
            const fb = getFoldBuffer(gl);
            const foldRes = fb.ensurePerm24({
                width: tw,
                height: th,
                navigatorUni: navUni,
                renderUni: par.renderUni,
                group: par.group,
                fastFoldPlan: par.fastFoldPlan,
                permUni,
            });
            if (!foldRes) return false;
            const foldUni = { uFoldGeomBuf: foldRes.geomTex, uFoldPermBuf: foldRes.permTex };

            if (!useComposite) {
                if (finalTarget) {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, finalTarget.fbo);
                    gl.viewport(0, 0, tw, th);
                    gl.clearColor(0.0, 0.0, 0.0, 0.0);
                    gl.clear(gl.COLOR_BUFFER_BIT);
                    gl.disable(gl.BLEND);
                } else {
                    enableBlending(gl);
                    setViewport(gl, par.canvas);
                }
                renderProg.bind();
                renderProg.setUniforms(navUni);
                renderProg.setUniforms(par.renderUni);
                renderProg.setUniforms(foldUni);
                renderProg.setUniforms(spriteUni);
                renderProg.setUniforms({ uOpacity: cmCfg.opacity });
                renderProg.blit(finalTarget);
            } else {
                const needB = (mode !== 'clip');
                const { fboA, fboB } = fb.getScratchFBOs(tw, th, needB);
                gl.disable(gl.BLEND);
                gl.viewport(0, 0, tw, th);

                renderProg.bind();
                renderProg.setUniforms(navUni);
                renderProg.setUniforms(par.renderUni);
                renderProg.setUniforms(foldUni);
                renderProg.setUniforms(spriteUni);
                renderProg.setUniforms({ uUseSlot2: false, uTransparency: 0.0, uOpacity: 1.0 });
                renderProg.blit(fboA);

                if (needB) {
                    // Re-bind textures because Program.blit() unbinds the active TEXTURE_2D unit
                    renderProg.setUniforms(foldUni);
                    renderProg.setUniforms(spriteUni);
                    renderProg.setUniforms({ uUseSlot2: true, uTransparency: 0.0, uOpacity: 1.0 });
                    renderProg.blit(fboB);
                }

                const compProg = mPrograms.getProgram(gl, 'transitionComposite');
                if (!compProg) return false;
                if (finalTarget) {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, finalTarget.fbo);
                    gl.viewport(0, 0, tw, th);
                    gl.clearColor(0.0, 0.0, 0.0, 0.0);
                    gl.clear(gl.COLOR_BUFFER_BIT);
                    gl.disable(gl.BLEND);
                } else {
                    enableBlending(gl);
                    setViewport(gl, par.canvas);
                }
                compProg.bind();
                compProg.setUniforms(navUni);
                compProg.setUniforms(par.renderUni);
                compProg.setUniforms(transUni);
                compProg.setUniforms({
                    uLayerA:           fboA.tex,
                    uLayerB:           needB ? fboB.tex : fboA.tex,
                    uFoldGeomBuf:      foldRes.geomTex,
                    uTransparency:     1. - cmCfg.opacity,
                    uCutLineAlphaMask: true,
                });
                compProg.blit(finalTarget);
            }
        } else {
            if (finalTarget) {
                gl.bindFramebuffer(gl.FRAMEBUFFER, finalTarget.fbo);
                gl.viewport(0, 0, tw, th);
                gl.clearColor(0.0, 0.0, 0.0, 0.0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.disable(gl.BLEND);
            } else {
                enableBlending(gl);
                setViewport(gl, par.canvas);
            }
            renderProg.bind();
            renderProg.setUniforms(navUni);
            renderProg.setUniforms(par.renderUni);
            renderProg.setUniforms(spriteUni);
            renderProg.setUniforms({ uOpacity: cmCfg.opacity });
            renderProg.blit(finalTarget);
        }

        if (useInteractiveFbo) {
            // Composite the premultiplied FBO over the full-resolution default framebuffer
            enableBlending(gl);
            setViewport(gl, par.canvas);
            blitProg.bind();
            blitProg.setUniforms({
                u_center:     [0.5, 0.5],
                u_scale:      0.5,
                u_aspect:     1.0,
                u_rotation:   0.0,
                uInput:       mInteractiveFbo.tex,
                uMipmapLevel: 0.0,
            });
            blitProg.blit(null);
        }
        return true;
    }

    function render(par){
        
       //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        let cmCfg = mConfig;
        
        let dataBuffer   = par.dataBuffer; 
        let renderUni    = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas       = par.canvas;
        let renderTarget = null;

        const permUni = mFoldState.prepare({
            gl,
            group:          par.group,
            fastFoldPlan:   par.fastFoldPlan,
            anchor:         par.anchor,
            generatorPerms: mGeneratorPerms,
            permSize:       mPermSize,
            useOrbit:       cmCfg.useOrbit,
        });
        //
        //  image uniforms
        //
        const entries = imageEntries();

        // the symmetry off (docs/per_layer_symmetry_plan.md): the names of the
        // list drawn once, unfolded, in the layer's frame, when the pattern can;
        // without folding there are no cosets
        let unfolded;
        if (par.useSymmetry === false && par.patternData && par.patternData.getUnfoldedBuffer) {
            unfolded = par.patternData.getUnfoldedBuffer(imageListNames(entries), cmCfg.frame);
            mBufferEntries = [];
            mLastUnfolded = !!unfolded;
            if (!unfolded) return;
        }
        mLastUnfolded = !!unfolded;

        // a drawing's items as sprites: shown by the sprite program
        const spriteData = (par.patternData && par.patternData.getSprites) ? par.patternData.getSprites() : null;
        mLastSprites = !unfolded && !!(spriteData && spriteData.texture);
        if (mLastSprites && renderSprites(par, spriteData, entries, permUni)) {
            return;
        }
        mLastSprites = false;

        // the buffers of the entries, coset j's at index j of the array (the
        // last for the cosets after it too: the index is clamped). An entry of
        // several names is one buffer of them all (a pattern that cannot give
        // one has nothing for it); an entry naming nothing the pattern has
        // takes another's place in the array, its cosets hidden. Simple
        // PatternData objects (from PatternImage) have no getComponentBuffer
        let buffers = null;
        let texAlpha = mTexAlpha;
        mBufferEntries = [];
        if (unfolded) {
            buffers = [unfolded.buffer];
            texAlpha = mTexAlpha;
        } else if (entries.length && par.patternData?.getComponentBuffer) {
            const found = entries.map(e => e.length ? (par.patternData.getComponentBuffer(e.length === 1 ? e[0] : e) || null) : null);
            const first = found.find(Boolean);
            if (first) {
                buffers = found.map(b => b || first);
                texAlpha = mTexAlpha.map((a, ci) => found[Math.min(ci, found.length - 1)] ? a : 0);
                mBufferEntries = entries.map((e, j) => found[j] ? e : []);
            } else if (!imageListNames(entries).length) {
                // every entry '-': nothing is seen
                mBufferEntries = entries.map(() => []);
                return;
            }
        }
        // no list, or none of its names found: the main buffer in every coset
        if (!buffers) buffers = [par.dataBuffer];

        const { tex: arrayTex, canMipmap } = updateImageArrayTex(gl, buffers);

        let crownData = renderUni.uGroupData;
        let crownPerms = null;

        const useCrown = !unfolded && cmCfg.useCrown;
        if (useCrown && par.group && par.patternTransform) {
            const res = prepareCrownData(par.group, par.patternTransform);
            crownData = res.crownData;
            crownPerms = res.crownPerms;
        } else {
            crownPerms = new Uint32Array(MAX_CROWN_COUNT * 4);
        }

        const transUni = mTransition.getUniforms(par, { gl, shapeHalf: 0.5, permSize: mPermSize });
        const imageUni = {
            uImageArray:    arrayTex,
            uNumImages:     buffers.length,
            uTransparency:  (1. - cmCfg.opacity),
            uInterpolation: getInterpolationId(cmCfg.interpolation),
            ...permUni,
            uTexPermIndex:  cmCfg.permIndex,
            uUseCrown:      useCrown,
            uTexAlpha:      texAlpha,
            uCrownData:     crownData,
            uCrownPermData: crownPerms,
            uUseMipmap:     canMipmap,

            // cell color tiles
            uFillCells:          false,
            uCellColors:         mColorTiles.getPremultColors(),
            uCellColorPermIndex: mColorTiles.getPermIndex(),
            uColoringType:       COLORING_TYPE[cmCfg.coloringType] ?? 0,

            // tilt depth-sort
            uUseTilt:    !unfolded && cmCfg.useTilt,
            uTiltVector: (() => {
                const angle = cmCfg.patternTiltDirection * TORADIANS;
                return new Float32Array([Math.cos(angle), Math.sin(angle)]);
            })(),
            ...transUni,
        };
        // a frame of its own: the world square of the buffer, unbent
        if (unfolded && unfolded.center) {
            Object.assign(imageUni, { uBufScale: [0.5/unfolded.half, 0], uBufCenter: unfolded.center, uBufBend: [0, 0] });
        }

        //
        // render the complete image 
        // 
        const useGBuf = isFoldBufferSupported(gl);
        const mode = mTransition.getMode();
        const useShape = useGBuf && mTransition.usesShapeShader();
        const useComposite = useGBuf && mode !== 'none' && !useShape;

        if (useGBuf) {
            const fb = getFoldBuffer(gl);
            const foldRes = fb.ensurePerm24({
                width: canvas.width,
                height: canvas.height,
                navigatorUni,
                renderUni,
                group: par.group,
                fastFoldPlan: par.fastFoldPlan,
                permUni,
            });
            if (!foldRes) return;
            const foldUni = { uFoldGeomBuf: foldRes.geomTex, uFoldPermBuf: foldRes.permTex };

            const progName = useShape ? 'colorImageArrayShape' : 'colorImageArray';
            const renderProg = mPrograms.getProgram(gl, progName);
            if (!renderProg) throw new Error(`${MYNAME}.render(): failed to get program ${progName}`);

            if (!useComposite) {
                enableBlending(gl);
                renderProg.bind();
                renderProg.setUniforms(navigatorUni);
                renderProg.setUniforms(renderUni);
                renderProg.setUniforms(foldUni);
                renderProg.setUniforms(imageUni);
                renderProg.setUniforms({ uOpacity: cmCfg.opacity });
                setViewport(gl, canvas);
                renderProg.blit(renderTarget);
                return;
            }

            const needB = (mode !== 'clip');
            const { fboA, fboB } = fb.getScratchFBOs(canvas.width, canvas.height, needB);
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, canvas.width, canvas.height);

            renderProg.bind();
            renderProg.setUniforms(navigatorUni);
            renderProg.setUniforms(renderUni);
            renderProg.setUniforms(foldUni);
            renderProg.setUniforms(imageUni);
            renderProg.setUniforms({ uTransparency: 0.0, uOpacity: 1.0 });
            renderProg.blit(fboA);

            if (needB) {
                const p2 = mPermSize > 0
                    ? (((mTransition.getPlacement2() % mPermSize) + mPermSize) % mPermSize)
                    : (mTransition.getPlacement2() | 0);
                // Re-bind textures because Program.blit() unbinds the active TEXTURE_2D unit
                renderProg.setUniforms(foldUni);
                renderProg.setUniforms(imageUni);
                renderProg.setUniforms({ uTexPermIndex: p2, uCellColorPermIndex: p2, uTransparency: 0.0, uOpacity: 1.0 });
                renderProg.blit(fboB);
            }

            const compProg = mPrograms.getProgram(gl, 'transitionComposite');
            if (!compProg) throw new Error(`${MYNAME}.render(): failed to get program transitionComposite`);
            enableBlending(gl);
            setViewport(gl, canvas);
            compProg.bind();
            compProg.setUniforms(navigatorUni);
            compProg.setUniforms(renderUni);
            compProg.setUniforms(transUni);
            compProg.setUniforms({
                uLayerA:           fboA.tex,
                uLayerB:           needB ? fboB.tex : fboA.tex,
                uFoldGeomBuf:      foldRes.geomTex,
                uTransparency:     1. - cmCfg.opacity,
                uCutLineAlphaMask: true,
            });
            compProg.blit(renderTarget);
            return;
        }

        enableBlending(gl); 
        const progName = (mode !== 'none') ? 'colorImageArrayTrans' : 'colorImageArray';
        let renderProg = mPrograms.getProgram(gl, progName);                     
        if(!renderProg) throw new Error(`${MYNAME}.render(): failed to get program ${progName}`);
        renderProg.bind();
        
        // uniforms for complete canvas transform 
        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        renderProg.setUniforms(imageUni);
        renderProg.setUniforms({uOpacity: cmCfg.opacity}); 
        setViewport(gl, canvas);
        renderProg.blit(renderTarget);                     
       
    }
    
    function init(par){
        
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;
        mGroupTables = par.groupTables || null;
        mComponents = par.components || null;
        if (par.imageLabel !== undefined && par.imageLabel !== null) {
            mImageLabel = String(par.imageLabel);
        }
        mTransition.setComponents(mComponents);
        mPrograms = ColorSymPrograms;

        mCrownGroupData  = DataPacking.createGroupDataSampler(mGLCtx.gl);
        mSpriteTileData  = DataPacking.createGroupDataSampler(mGLCtx.gl);
        mSpriteFloatData = DataPacking.createDataTexture(mGLCtx.gl);
        mSpriteIntData   = DataPacking.createDataTexture(mGLCtx.gl);
        mFoldState.init(mGLCtx.gl);

        mColorTiles.setOnChange(() => onChange(null));
        mSubgroups.onGroupChanged();
        if (mParams && mParams.imageId) mParams.imageId.updateDisplay();
    }
    
    // the entries of the images list: the components each coset shows
    // (ImageList.js); none: all of them in every coset
    function imageEntries(){
        return parseImageList(mConfig.imageId);
    }
    // the last render drew the items unfolded (the symmetry off)
    let mLastUnfolded = false;

    //
    //  what the layer shows of a pattern's copies, for an editor that picks
    //  what is seen (drawlib's DrawingEditor.hitTest), as render() and the
    //  shaders draw them:
    //    sprites     the sprite path ran last: every sprite (getSprites, the
    //                ones of the layers named in entries, the last
    //                maxSprites) through the spriteTiles tiles nearest its
    //                box (grid spriteGridRadius), the domain alone without
    //                the crown; in sprite order, a sprite's tiles nearest
    //                first, each over the ones before
    //    else        the buffers of the entries (none: the main buffer)
    //                through the domain, or with the crown its crownCount
    //                tiles nearest the pattern box, the farthest first, each
    //                over the ones before
    //    entries     the images list (ImageList.js): imageListEntry(entries,
    //                image) the components a tile showing that image shows,
    //                none: every one; on the buffer path an entry the pattern
    //                had nothing for is []
    //    tilt        the depth sort's direction or null: the contributions
    //                sorted by tilt . p, the largest in front (p: the world
    //                point of a sprite's copy, the pattern box point of a
    //                buffer's, the same order as the buffer's texture point);
    //                on the sprite path the sprite's depth (getSprites) is
    //                added, with or without a tilt
    //  sides are the sides of the domain a fold of the pointer crossed, in
    //  order (its tile's colour permutation, as the fold accumulates it),
    //  tileWord the word of a tile's map from the domain
    //
    function describeCopies(){
        // the symmetry off: the items named, drawn once where they are
        if (mLastUnfolded) return { unfolded: true, entries: imageEntries(), opacity: mConfig.opacity };
        const entries = mLastSprites ? imageEntries() : mBufferEntries;
        const angle = mConfig.patternTiltDirection*TORADIANS;
        const size = mPermSize;
        // permutations as the shaders hold them: size values, 0 beyond
        const at = (p, i) => (i < size && i < p.length) ? p[i] : 0;
        const compose = (outer, inner) => { const r = []; for (let i = 0; i < size; i++) r.push(at(outer, at(inner, i))); return r; };
        const sidePerms = mFoldState.getSidePerms();
        const invSidePerms = mFoldState.getInvSidePerms();
        const sideNames = mFoldState.getSideNames();
        const generatorNames = mFoldState.getGeneratorNames();
        const generator = g => g < MAX_PERM_COUNT ? (sidePerms[g] || []) : [];
        // a tile's word is of the group drawn, a sprite's of the document's generators
        const tileWordPerm = word => wordToPerm(word, sidePerms, invSidePerms, mConfig.useOrbit, sideNames);
        const wordPerm = word => wordToPerm(word, mGeneratorPerms, mInvGeneratorPerms, mConfig.useOrbit, generatorNames);
        // the colour permutation of a tile seen from the pointer's tile
        function tilePerm(sides, tileWord){
            let p = [];
            for (let i = 0; i < size; i++) p.push(i);
            for (const g of sides) p = mConfig.useOrbit ? compose(generator(g), p) : compose(p, generator(g));
            const t = tileWordPerm(tileWord);
            return mConfig.useOrbit ? compose(t, p) : compose(p, t);
        }
        const shown = ci => mTexAlpha[ci] > 0;
        // the cosets showing a sprite (its layer, a group holding it or itself), a bit each
        const cosets = new Map();
        const cosetsOf = sprite => {
            const names = sprite.names || [sprite.layerId];
            const key = names.join(' ');
            if (!cosets.has(key)) cosets.set(key, imageListCosets(entries, names, MAX_COLORS_COUNT));
            return cosets.get(key);
        };
        return {
            sprites:          mLastSprites,
            entries,
            opacity:          mConfig.opacity,
            useCrown:         mConfig.useCrown,
            crownCount:       MAX_CROWN_COUNT,
            spriteTiles:      SPRITE_TILES,
            spriteGridRadius: SPRITE_GRID_RADIUS,
            maxSprites:       MAX_SPRITES,
            tilt:             mConfig.useTilt ? [Math.cos(angle), Math.sin(angle)] : null,
            // the colour index of a sprite's copy, -1 when it is not seen (its
            // colour masked, a coset its layer is not listed for, no opacity);
            // sprite: as getSprites lists it
            spriteCopyColor(sides, tileWord, sprite){
                if (!(sprite.opacity > 0)) return -1;
                let slot = size > 0 ? (mConfig.permIndex + (sprite.slot || 0)) % size : 0;
                let spritePerm = null;
                if (sprite.word && size > 0) {
                    const perm = wordPerm(sprite.word);
                    if (mConfig.useOrbit) spritePerm = perm;
                    else if (perm[slot] !== undefined) slot = perm[slot];
                }
                let ci = at(tilePerm(sides, tileWord), slot);
                if (spritePerm && ci < spritePerm.length) ci = spritePerm[ci];
                if (!((cosetsOf(sprite) >>> ci) & 1)) return -1;
                return shown(ci) ? ci : -1;
            },
            // the image of the array a buffer's copy samples, -1 when its colour is masked
            bufferCopyImage(sides, tileWord){
                const ci = at(tilePerm(sides, tileWord), mConfig.permIndex);
                return shown(ci) ? ci : -1;
            },
        };
    }

    //
    //
    //
    function getParams(){
        if(!mParams)
            mParams = makeParams(mConfig);
        return mParams;

    }

    /**
     * Load saved parameters or live layer patches, transparently upgrading legacy
     * `permutations` (shader fold permutations) to canonical `cosets` so old
     * documents and catalog live links render the exact same picture.
     */
    function setParamsMap(values, initialize = false) {
        if (!values || typeof values !== 'object') return;
        let next = values;
        if (values.cosets === undefined && values.permutations !== undefined) {
            const effectiveUseOrbit = (values.useOrbit !== undefined)
                ? Boolean(values.useOrbit)
                : (initialize ? false : Boolean(mConfig.useOrbit));
            next = {
                ...values,
                ...(initialize && values.useOrbit === undefined ? { useOrbit: false } : {}),
                cosets: foldPermsToCosets(values.permutations, effectiveUseOrbit),
            };
            delete next.permutations;
        } else if (initialize && (values.cosets === undefined || values.useOrbit === undefined)) {
            next = {
                ...(values.cosets === undefined ? { cosets: '' } : {}),
                ...(values.useOrbit === undefined ? { useOrbit: false } : {}),
                ...values,
            };
        }
        setParamValues(getParams(), next, initialize);
        mCosetPerms = strToPermutations(mConfig.cosets);
        mPermSize = mCosetPerms.length ? mCosetPerms[0].length : 0;
        syncFoldPerms();
    }

    //
    //  the params as the panel shows them: the images and frame, then closed
    //  folders for colors (count, strip, palette, palette parameters),
    //  rendering (with coloring), subgroups (with placement, orbits,
    //  permutations and mask), and transition. Only the UI: getParams() is
    //  what is saved, as before.
    //
    let mPanelParams = null;
    function getPanelParams(){
        if (mPanelParams) return mPanelParams;
        const p = getParams();
        const inSubgroups = param => ({
            ...param,
            createUI: (gui) => param.createUI(p.subgroups.getFolder() ?? gui),
        });
        const rendering = ParamUiFolder({name: 'rendering', tooltip: 'Coloring and sampling options'});
        const sorting = ParamUiRow({});
        const interp = ParamUiRow({name: 'interp', tooltip: 'Texture sampling filter'});
        mPanelParams = {
            id:           p.id,
            enabled:      p.enabled,
            useSymmetry:  p.useSymmetry,
            opacity:      p.opacity,
            imageId:      p.imageId,
            frame:        p.frame,
            colorTiles:   p.colorTiles,
            rendering,
            coloringType: rendering.contain(p.coloringType),
            sorting:      rendering.contain(sorting),
            useCrown:     rendering.contain(sorting.contain(p.useCrown)),
            useTilt:      rendering.contain(sorting.contain(p.useTilt)),
            patternTiltDirection: rendering.contain(p.patternTiltDirection),
            sortSize:     rendering.contain(p.sortSize),
            interp:       rendering.contain(interp),
            interpolation: rendering.contain(interp.contain(p.interpolation, {tooltip: 'Texture sampling filter'})),
            useMipmap:    rendering.contain(interp.contain(p.useMipmap)),
            subgroups:    p.subgroups,
            permIndex:    inSubgroups(p.permIndex),
            useOrbit:     inSubgroups(p.useOrbit),
            cosets:       inSubgroups(p.cosets),
            mask:         inSubgroups(p.mask),
            transition:   p.transition,
        };
        return mPanelParams;
    }

    return {
        getParams:    getParams,
        getPanelParams,
        setParamsMap,
        getFoldPerms: () => mGeneratorPerms.map(p => p.slice()),
        // the pattern renders its main buffer only for layers that sample it
        usesPatternBuffer: () => !mLastSprites,
        describeCopies,
        // the components it shows ([]: all of them), null when none can be seen
        componentIds: () => {
            if (!(mConfig.opacity > 0)) return null;
            const entries = imageEntries();
            if (!entries.length) return [];
            const names = imageListNames(entries);
            return names.length ? names : null;
        },
        getClassName: (() => MYNAME),
        getId:        () => mIdRef.id,
        setId:        (id) => { mIdRef.id = id; },
        setOnIdChange:(fn) => { mOnIdChange = fn; },
        init:         init,
        render:       render,
        getRequiredPrograms: (ctx = {}) => {
            const mode = mTransition.getMode();
            const useTrans = mode !== 'none';
            const unfolded = (mConfig.useSymmetry === false) && !!ctx.supportsUnfolded;
            const isSprites = !unfolded && !!ctx.hasSprites;
            if (ctx.useFoldGBuffer) {
                const useShape = mTransition.usesShapeShader();
                const useComposite = useTrans && !useShape;
                const name = isSprites
                    ? ColorSymPrograms.spriteProgramName(useShape ? 'shape' : false, mConfig.sortSize)
                    : (useShape ? 'colorImageArrayShape' : 'colorImageArray');
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                const list = [
                    {
                        builder: ColorSymPrograms,
                        name,
                        label: useShape ? 'Color Images (Shape SDF)' : 'Color Images',
                        weight: useShape ? 2 : 1,
                        expectedMs: useShape ? 1200 : 600,
                    },
                    foldProgramSpec('perm24', grp),
                ];
                if (useComposite) {
                    list.push({ builder: ColorSymPrograms, name: 'transitionComposite', label: 'Transition Composite', weight: 1, expectedMs: 180 });
                }
                return list;
            }
            const name = isSprites
                ? ColorSymPrograms.spriteProgramName(useTrans, mConfig.sortSize)
                : (useTrans ? 'colorImageArrayTrans' : 'colorImageArray');
            return [{
                builder: ColorSymPrograms,
                name,
                label: useTrans ? 'Color Images (Transitions)' : 'Color Images',
                weight: useTrans ? 4 : 2,
                expectedMs: useTrans ? 3200 : 1200,
            }];
        },
        // another group (or another domain shape of the same group) has other
        // generators: the first says the table is on its way, the second that it is here
        onGroupChanged: () => mSubgroups.onGroupChanged(),
        onPresentationChanged: () => mSubgroups.onPresentationChanged(),
        // the pattern's names changed: the images chips and transition doc-shape picker show them
        onComponentsChanged: () => { refreshImages(); mTransition.onComponentsChanged(); },
        onComponentRenamed:  (from, to) => mTransition.onComponentRenamed(from, to),
        get enabled(){ return mConfig.enabled; },
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        // how the image is read between texels ('linear', 'biquadratic', 'box'): SymChaos's
        // crown reaches as far as the filter reads (AttractorCrown.crownFilterReach)
        get interpolation(){ return mConfig.interpolation; },
    }

} // function VisualizationColorSym




export {
   VisualizationColorSym
}
