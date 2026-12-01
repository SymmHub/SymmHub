import {    
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamObj,
    setViewport,
    enableBlending,
    ColorSymPrograms,
    Subgroups,
    strToPermutations,
    sidePermutations,
    packSidePerms,
    packPerm,
    MAX_COLORS_COUNT,
    ColorTiles,
    ColorTransition,
    buildFastFoldPlan,
    packFastFoldPerms,
    createFastPermTexture,
    uploadFastPermTexture,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
} from './modules.js';


const DEBUG = false;
const MYNAME = 'VisualizationColorTiles';


//
//  Color Tiles visualization layer.
//  Renders only colored symmetry cells using the simplified 'colorTiles' shader.
//  No image sampling; only uCellColors + permutations are used.
//
//  par.config - optional initial values 
//
function VisualizationColorTiles(par={}){
    
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        opacity: 1,
        permutations: '',
        useOrbit: false,
        permIndex: 0,
        mask:      '',
    };

    if(par.config){
        Object.assign(mConfig, par.config);
    }

    // ── id / name management ─────────────────────────────────────────────────
    const mIdRef = { id: par.id ?? '' };
    let mOnIdChange = null;

    let mParams = null;
    let mGLCtx = null;
    let mOnChange = null;
    let mPrograms = null;

    // Cell color generator (cosine palette → uCellColors uniform).
    // the mask hides colours: the strip's eyes set it
    const mColorTiles = ColorTiles({
        getAlpha:     () => 1.0,
        getColorMask: () => mConfig.mask,
        getPermIndex: () => mConfig.permIndex,
        mask:         { get: () => mConfig.mask, set: (text) => getParams().mask.setValue(text) },
    });

    const mTransition = ColorTransition({ allowShape: false, onChange: () => onChange(null) });

    // the table of subgroups of the renderer's group, handed over by the renderer at init
    let mGroupTables = null;

    const mSubgroups = Subgroups({
        getGroupTables: () => mGroupTables,
        getLayerParams: () => {
            const params = getParams();
            return {
                permutations: params.permutations,
                permIndex:    params.permIndex,
                useOrbit:     params.useOrbit,
                count:        mColorTiles.getParams().count,
            };
        },
        onChange: () => onChange(null)
    });

    // the document's permutations, of the generators of the renderer's group
    let mGeneratorPerms = [];

    // Parsed permutation data ready to upload as uPermData / uPermSize: of the
    // sides of the group drawn (sidePermutations)
    let mPermData = packSidePerms([]);
    let mPermSize = 0;
    let mSidePermsOf = null;  // {group, useOrbit} they are of, null when to be made
    let mSidePerms = [];
    // the view anchor's permutation (ViewAnchor.js) along its word
    const mAnchorCache = {};
    // fast-folding cycle-decomposition texture (uFastPermData)
    let mFastPermTex = null;
    let mFastPermValid = false;
    let mFastPermOf = null;

    function updateFastPermData(gl, group, plan) {
        const p = plan || (group ? buildFastFoldPlan(group) : null);
        const useOrbit = mConfig.useOrbit;
        if (mFastPermOf && mFastPermOf.plan === p && mFastPermOf.sidePerms === mSidePerms && mFastPermOf.useOrbit === useOrbit) {
            return;
        }
        mFastPermOf = { plan: p, sidePerms: mSidePerms, useOrbit };
        if (!mFastPermTex) mFastPermTex = createFastPermTexture(gl);
        const packed = packFastFoldPerms(p, mSidePerms, useOrbit);
        mFastPermValid = packed.valid;
        if (packed.valid) uploadFastPermTexture(gl, mFastPermTex, packed);
    }


    function onChange(param){
      if(DEBUG) console.log(`${MYNAME}.onChange()`, param);
      if(mOnChange) mOnChange(param);
    }



    //
    //  Parse mConfig.permutations into packed GPU data.
    //
    function onPermChanged() {
        mGeneratorPerms = strToPermutations(mConfig.permutations);
        mPermSize = mGeneratorPerms.length ? mGeneratorPerms[0].length : 0;
        mSidePermsOf = null;
        mSubgroups.onPermutationsChanged();
        if (mPermSize > 0) mTransition.setMaxPlacement(mPermSize - 1);

        if(DEBUG) console.log(`${MYNAME}.onPermChanged(): ${mGeneratorPerms.length} perms, size=${mPermSize}`);
        onChange(null);
    }

    function onUseOrbitChanged() {
        mSubgroups.updateCheck();
        onChange(null);
    }

    //
    //  the permutations of the sides of the group about to be drawn
    //
    function updateSidePerms(group) {
        const useOrbit = mConfig.useOrbit;
        if (mSidePermsOf && mSidePermsOf.group === group && mSidePermsOf.useOrbit === useOrbit) return;
        mSidePermsOf = { group, useOrbit };
        mSidePerms = sidePermutations(group, mGeneratorPerms, useOrbit);
        mPermData = packSidePerms(mSidePerms);
    }

    function makeParams(cf) {
        let oc = onChange;
        let ocColors = () => {
            mColorTiles.update();
            onChange(null);
        };
        return {
            id: ParamString({ obj: mIdRef, key: 'id', name: 'id', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:       ParamBool({obj: cf, key:'enabled', onChange: oc}),
            useSymmetry: ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'the layer folded by the group (on), or drawn once as it is (off)'}),
            opacity:       ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, onChange: oc}),
            permutations:  ParamString({obj: cf, key: 'permutations', onChange: onPermChanged}),
            useOrbit:      ParamBool({obj: cf, key: 'useOrbit', name: 'orbits', onChange: onUseOrbitChanged}),

            permIndex:     ParamInt({obj: cf, key: 'permIndex', name: 'placement', min: 0, max: MAX_COLORS_COUNT - 1, step: 1, onChange: ocColors}),
            mask:          ParamString({obj: cf, key: 'mask', onChange: ocColors}),

            subgroups:     ParamObj({name: 'subgroups', obj: mSubgroups}),

            colorTiles:    ParamObj({name: 'colors', obj: mColorTiles}),
            transition:    ParamObj({name: 'transition', obj: mTransition}),
        }
    }

    function render(par){
        let gl = mGLCtx.gl;
        let cmCfg = mConfig;
        
        let renderUni    = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas       = par.canvas;
        let renderTarget = null;

        updateSidePerms(par.group);
        updateFastPermData(gl, par.group, par.fastFoldPlan);
        // the fold starts from the view anchor's permutation
        const ap = par.anchor ? par.anchor.foldPermutation(mAnchorCache, mSidePerms, cmCfg.useOrbit) : null;

        const permUni = {
            uPermData:           mPermData,
            uPermSize:           mPermSize,
            uUseOrbit:           cmCfg.useOrbit,
            uAnchorPerm:         packPerm(ap || []),
            uFastPermEnabled:    mFastPermValid,
            uFastPermData:       mFastPermTex,
        };
        const transUni = mTransition.getUniforms(par, { gl, permSize: mPermSize });
        const mode = mTransition.getMode();

        if (isFoldBufferSupported(gl)) {
            if (!mColorTiles.enabled && mode !== 'clip') return;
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

            const baseProg = mPrograms.getProgram(gl, 'colorTiles');
            if (!baseProg) throw new Error(`${MYNAME}.render(): failed to get program colorTiles`);
            const tileUni = {
                uFoldGeomBuf:        foldRes.geomTex,
                uFoldPermBuf:        foldRes.permTex,
                uFillCells:          mColorTiles.enabled,
                uCellColors:         mColorTiles.getPremultColors(),
                uCellColorPermIndex: mColorTiles.getPermIndex(),
                uTransparency:       1. - cmCfg.opacity,
            };

            if (mode === 'none') {
                enableBlending(gl);
                baseProg.bind();
                baseProg.setUniforms(navigatorUni);
                baseProg.setUniforms(tileUni);
                setViewport(gl, canvas);
                baseProg.blit(renderTarget);
                return;
            }

            // 1-layer (clip) or 2-layer (curtain / domain) sequential render sharing the Fold G-Buffer
            const needB = (mode !== 'clip');
            const { fboA, fboB } = fb.getScratchFBOs(canvas.width, canvas.height, needB);
            gl.disable(gl.BLEND);
            gl.viewport(0, 0, canvas.width, canvas.height);

            baseProg.bind();
            baseProg.setUniforms(navigatorUni);
            baseProg.setUniforms(tileUni);
            baseProg.setUniforms({ uTransparency: 0.0 });
            baseProg.blit(fboA);

            if (needB) {
                const p2 = mPermSize > 0
                    ? (((mTransition.getPlacement2() % mPermSize) + mPermSize) % mPermSize)
                    : (mTransition.getPlacement2() | 0);
                // Re-bind textures because Program.blit() unbinds the active TEXTURE_2D unit
                baseProg.setUniforms(tileUni);
                baseProg.setUniforms({ uCellColorPermIndex: p2, uTransparency: 0.0 });
                baseProg.blit(fboB);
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
                uCutLineAlphaMask: false,
            });
            compProg.blit(renderTarget);
            return;
        }

        const uni = {
            ...permUni,
            uTransparency:       1. - cmCfg.opacity,
            uFillCells:          mColorTiles.enabled,
            uCellColors:         mColorTiles.getPremultColors(),
            uCellColorPermIndex: mColorTiles.getPermIndex(),
            ...transUni,
        };

        enableBlending(gl); 
        const progName = (mode !== 'none') ? 'colorTilesTrans' : 'colorTiles';
        let renderProg = mPrograms.getProgram(gl, progName);                     
        if(!renderProg) throw new Error(`${MYNAME}.render(): failed to get program ${progName}`);
        renderProg.bind();
        
        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        renderProg.setUniforms(uni);
        renderProg.setUniforms({uOpacity: cmCfg.opacity}); 
        setViewport(gl, canvas);
        renderProg.blit(renderTarget);                     
    }
    
    function init(par){
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;
        mGroupTables = par.groupTables || null;
        mTransition.setComponents(par.components || null);
        mPrograms = ColorSymPrograms;
        mFastPermTex = createFastPermTexture(mGLCtx.gl);
        mColorTiles.setOnChange(() => {
            const count = mColorTiles.getCount();
            const params = getParams();
            if (params && params.permIndex) {
                params.permIndex.setMax(count - 1);
            }
            mTransition.setMaxPlacement(count - 1);
            onChange(null);
        });
        mSubgroups.onGroupChanged();
    }
    
    function getParams(){
        if(!mParams)
            mParams = makeParams(mConfig);
        return mParams;
    }

    //
    //  the params as the panel shows them: closed folders for colors (count,
    //  strip, palette, palette parameters), subgroups (with placement, orbits,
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
        mPanelParams = {
            id:           p.id,
            enabled:      p.enabled,
            useSymmetry:  p.useSymmetry,
            opacity:      p.opacity,
            colorTiles:   p.colorTiles,
            subgroups:    p.subgroups,
            permIndex:    inSubgroups(p.permIndex),
            useOrbit:     inSubgroups(p.useOrbit),
            permutations: inSubgroups(p.permutations),
            mask:         inSubgroups(p.mask),
            transition:   p.transition,
        };
        return mPanelParams;
    }
    
    return {
        // the pattern need not render its buffer for this layer
        usesPatternBuffer: () => false,
        getParams:    getParams,
        getPanelParams,
        getClassName: (() => MYNAME),
        getId:        () => mIdRef.id,
        setId:        (id) => { mIdRef.id = id; },
        setOnIdChange:(fn) => { mOnIdChange = fn; },
        init:         init,
        render:       render,
        getRequiredPrograms: (ctx = {}) => {
            const useTrans = mTransition.getMode() !== 'none';
            if (ctx.useFoldGBuffer) {
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                const list = [
                    { builder: ColorSymPrograms, name: 'colorTiles', label: 'Color Tiles', weight: 1, expectedMs: 60 },
                    foldProgramSpec('perm24', grp),
                ];
                if (useTrans) {
                    list.push({ builder: ColorSymPrograms, name: 'transitionComposite', label: 'Transition Composite', weight: 1, expectedMs: 180 });
                }
                return list;
            }
            return [{
                builder: ColorSymPrograms,
                name: useTrans ? 'colorTilesTrans' : 'colorTiles',
                label: useTrans ? 'Color Tiles (Transitions)' : 'Color Tiles',
                weight: useTrans ? 2 : 1,
                expectedMs: useTrans ? 900 : 400,
            }];
        },
        // another group (or another domain shape of the same group) has other
        // generators: the first says the table is on its way, the second that it is here
        onGroupChanged: () => mSubgroups.onGroupChanged(),
        onPresentationChanged: () => mSubgroups.onPresentationChanged(),
        onComponentsChanged: () => mTransition.onComponentsChanged(),
        onComponentRenamed: (from, to) => mTransition.onComponentRenamed(from, to),
        get enabled(){ return mConfig.enabled; },
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
    }

} // function VisualizationColorTiles


export {
   VisualizationColorTiles
}
