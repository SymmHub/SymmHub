import {    
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamObj,
    setParamValues,
    setViewport,
    enableBlending,
    BLEND_MODES,
    normalizeBlendMode,
    ColorSymPrograms,
    Subgroups,
    strToPermutations,
    cosetsToFoldPerms,
    foldPermsStr,
    foldPermsToCosets,
    createPerm24FoldState,
    MAX_COLORS_COUNT,
    ColorTiles,
    ColorTransition,
    isFoldBufferSupported,
    getFoldBuffer,
    foldProgramSpec,
    inferLayerProducerId,
    getProducerChoices,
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
        blendMode: 'normal',
        sourceProducer: '',
        cosets: '',
        useOrbit: false,
        permIndex: 0,
        mask:      '',
    };

    if(par.config){
        const cfg = { ...par.config };
        if (cfg.cosets === undefined && cfg.permutations !== undefined) {
            cfg.cosets = foldPermsToCosets(cfg.permutations, !!cfg.useOrbit);
        }
        delete cfg.permutations;
        Object.assign(mConfig, cfg);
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
    let mComponents = null;

    function getSourceProducerChoices() {
        const pm = mComponents?.getProducers ? { getSlots: () => mComponents.getProducers() } : null;
        return getProducerChoices(pm, mConfig.sourceProducer);
    }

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

    // canonical coset permutations (sublib's `cosets`) and the fold permutations derived
    // from them for the active reading (`cosets` when useOrbit is false, `invcos` when true)
    let mCosetPerms = strToPermutations(mConfig.cosets);
    let mGeneratorPerms = cosetsToFoldPerms(mCosetPerms, mConfig.useOrbit);
    let mPermSize = mCosetPerms.length ? mCosetPerms[0].length : 0;

    // Shared perm24 fold state (side perms, packed uPermData, fast-fold tex, anchor perm)
    const mFoldState = createPerm24FoldState();

    function syncFoldPerms() {
        mGeneratorPerms = cosetsToFoldPerms(mCosetPerms, mConfig.useOrbit);
        mFoldState.invalidate();
    }


    function onChange(param){
      if(DEBUG) console.log(`${MYNAME}.onChange()`, param);
      if(mOnChange) mOnChange(param);
    }



    //
    //  Parse canonical mConfig.cosets and derive the shader fold permutations.
    //
    function onCosetsChanged() {
        mCosetPerms = strToPermutations(mConfig.cosets);
        mPermSize = mCosetPerms.length ? mCosetPerms[0].length : 0;
        syncFoldPerms();
        mSubgroups.onPermutationsChanged();
        if (mPermSize > 0) mTransition.setMaxPlacement(mPermSize - 1);

        if(DEBUG) console.log(`${MYNAME}.onCosetsChanged(): ${mCosetPerms.length} cosets, size=${mPermSize}`);
        onChange(null);
    }

    function onUseOrbitChanged() {
        syncFoldPerms();
        mSubgroups.updateCheck();
        onChange(null);
    }

    function makeParams(cf) {
        let oc = onChange;
        let ocColors = () => {
            mColorTiles.update();
            onChange(null);
        };
        const sourceProducerChoice = {
            get value()  { return cf.sourceProducer || 'auto'; },
            set value(v) { cf.sourceProducer = (!v || v === 'auto') ? '' : String(v); },
        };
        const sourceProducerUI = ParamChoice({
            obj: sourceProducerChoice,
            key: 'value',
            name: 'source producer',
            choice: getSourceProducerChoices(),
            tooltip: 'Optional source producer for transition image references',
            onChange: oc,
        });
        const sourceProducerParam = {
            createUI: (gui) => sourceProducerUI.createUI(gui),
            getValue: () => cf.sourceProducer || '',
            setValue: (v) => {
                cf.sourceProducer = (!v || v === 'auto') ? '' : String(v);
                sourceProducerUI.updateDisplay?.();
                oc(null);
            },
            updateDisplay: () => {
                sourceProducerUI.updateChoices?.(getSourceProducerChoices());
                sourceProducerUI.updateDisplay?.();
            },
            updateChoices: (choices) => sourceProducerUI.updateChoices?.(choices),
            setVisible: (v) => sourceProducerUI.setVisible?.(v),
            serializable: true,
        };
        const params = {
            id: ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:       ParamBool({obj: cf, key:'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry:   ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:       ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc}),
            blendMode:     ParamChoice({obj: cf, key: 'blendMode', name: 'blend', choice: BLEND_MODES, tooltip: 'Compositing blend mode (premultiplied alpha)', onChange: oc}),
            sourceProducer: sourceProducerParam,
            cosets:        ParamString({obj: cf, key: 'cosets', name: 'cosets', tooltip: 'Coset generator permutations', onChange: onCosetsChanged}),
            useOrbit:      ParamBool({obj: cf, key: 'useOrbit', name: 'orbits', tooltip: 'Use orbit coloring', onChange: onUseOrbitChanged}),

            permIndex:     ParamInt({obj: cf, key: 'permIndex', name: 'placement', min: 0, max: MAX_COLORS_COUNT - 1, step: 1, tooltip: 'Starting coset placement', onChange: ocColors}),
            mask:          ParamString({obj: cf, key: 'mask', tooltip: 'Show or hide colors', onChange: ocColors}),

            subgroups:     ParamObj({name: 'subgroups', obj: mSubgroups, tooltip: 'Choose symmetry subgroup'}),

            colorTiles:    ParamObj({name: 'colors', obj: mColorTiles, tooltip: 'Coset tile colors'}),
            transition:    ParamObj({name: 'transition', obj: mTransition, tooltip: 'Placement transition settings'}),
        };
        // Legacy compatibility alias (non-enumerable, non-serializable): exposes the
        // shader fold permutations Q = foldPermsStr(cosets, useOrbit).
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
    }

    function render(par){
        let gl = mGLCtx.gl;
        let cmCfg = mConfig;
        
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
        mComponents = par.components || null;
        mPrograms = ColorSymPrograms;
        mFoldState.init(mGLCtx.gl);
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
        const showProducer = (mComponents?.getProducers?.()?.length || 0) > 1 || !!mConfig.sourceProducer;
        mPanelParams = {
            id:           p.id,
            enabled:      p.enabled,
            useSymmetry:  p.useSymmetry,
            opacity:      p.opacity,
            blendMode:    p.blendMode,
            ...(showProducer ? { sourceProducer: p.sourceProducer } : {}),
            colorTiles:   p.colorTiles,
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
        // the pattern need not render its buffer for this layer
        usesPatternBuffer: () => false,
        requiresSourceData: false,
        getParams:    getParams,
        getPanelParams,
        setParamsMap,
        getFoldPerms: () => mGeneratorPerms.map(p => p.slice()),
        getClassName: (() => MYNAME),
        getId:        () => mIdRef.id,
        setId:        (id) => { mIdRef.id = id; },
        setOnIdChange:(fn) => { mOnIdChange = fn; },
        getSourceProducerId: () => inferLayerProducerId(mConfig),
        getSourceConfig:     () => ({ sourceProducer: mConfig.sourceProducer }),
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
        onComponentsChanged: () => {
            mTransition.onComponentsChanged();
            mParams?.sourceProducer?.updateChoices?.(getSourceProducerChoices());
        },
        onComponentRenamed: (from, to) => mTransition.onComponentRenamed(from, to),
        get enabled(){ return mConfig.enabled; },
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        get blendMode(){ return normalizeBlendMode(mConfig.blendMode); },
    }

} // function VisualizationColorTiles


export {
   VisualizationColorTiles
}
