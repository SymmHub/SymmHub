import {    
    Colormaps,    
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamChoice, 
    ParamGroup,
    ParamString,
    ParamUiRow,
    TextureFile,
    Textures,
    setViewport,
    enableBlending,
    BLEND_MODES,
    normalizeBlendMode,
    VisualizationOptions,
    VisualizationOverlay,
    SymRendererPrograms,
    getFoldBuffer,
    foldProgramSpec,
    inferLayerProducerId,
    getProducerChoices,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationBumpmap';
const INCREMENT = 1.e-12;
const DataSourceNames  = VisualizationOptions.dataSourceNames;
const DataSourceValues = VisualizationOptions.dataSourceValues;

const BUMP_STYLE_NAMES = ['clamp', 'clamp sqrt', 'quad wave', 'wave'];
const BUMP_STYLE_VALUES = { 'clamp': 0, 'clamp sqrt': 1, 'quad wave': 2, 'wave': 3 };

function VisualizationBumpmap(par={}){
    
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        opacity: 1,
        blendMode: 'normal',
        sourceProducer: '',
        bufferSource: '',
        dataSource: DataSourceNames[0],
        bumpStyle: 'wave',
        bumpHeight: 0.01,
        minValue: -1,
        maxValue: 1,
        bumpSmooth: 0.1,
        delta: 0.001,
        useMipmap: false,
    };
    if(par.config){
        Object.assign(mConfig, par.config);
    }

    const mIdRef = { id: par.id ?? '' };  // editable layer name/id
    let mOnIdChange = null;

    let mParams = null;
    let mGLCtx = null;
    let mOnChange = null;
    let mPrograms = null;
    let mComponents = null;

    function collectTreeLeafIds(nodes, out = []) {
        if (!Array.isArray(nodes)) return out;
        for (const n of nodes) {
            if (!n) continue;
            if (n.selectable !== false && n.id) out.push(n.id);
            if (Array.isArray(n.children) && n.children.length) collectTreeLeafIds(n.children, out);
        }
        return out;
    }

    function getBufferIds() {
        const tree = mComponents && typeof mComponents.getTree === 'function' ? mComponents.getTree() : null;
        return collectTreeLeafIds(tree, []);
    }

    function getSourceProducerChoices() {
        const pm = mComponents?.getProducers ? { getSlots: () => mComponents.getProducers() } : null;
        return getProducerChoices(pm, mConfig.sourceProducer);
    }

    function computeBufferChoices() {
        const choices = ['default', ...getBufferIds()];
        if (mConfig.bufferSource && !choices.includes(mConfig.bufferSource)) choices.push(mConfig.bufferSource);
        return choices;
    }

    function refreshBufferChoices() {
        mParams?.bufferSource?.updateChoices?.(computeBufferChoices());
        mParams?.sourceProducer?.updateChoices?.(getSourceProducerChoices());
    }
    
    function onChange(param){
        
      if(DEBUG)console.log(`${MYNAME}.onChange()`, param);
      if(mOnChange) mOnChange(param);
        
    }

    function makeParams(cf) {

        let oc = onChange;
        const inc = INCREMENT;
        const bufProxy = {
            get value()  { return cf.bufferSource || 'default'; },
            set value(v) { cf.bufferSource = (!v || v === 'default') ? '' : String(v); },
        };
        const bufChoices = computeBufferChoices();
        const srcProxy = {
            get value()  { return cf.sourceProducer || 'auto'; },
            set value(v) { cf.sourceProducer = (!v || v === 'auto') ? '' : String(v); },
        };
        const rawSrcChoice = ParamChoice({
            obj: srcProxy, key: 'value', name: 'producer',
            choice: getSourceProducerChoices(),
            tooltip: 'Source pattern producer slot',
            onChange: oc,
        });
        const sourceProducerParam = {
            ...rawSrcChoice,
            getValue: () => cf.sourceProducer || '',
            setValue: (v) => {
                cf.sourceProducer = (!v || v === 'auto') ? '' : String(v);
                rawSrcChoice.updateDisplay?.();
                oc('sourceProducer');
            },
        };
        const rawBufChoice = ParamChoice({
            obj: bufProxy, key: 'value', name: 'buffer',
            choice: bufChoices,
            tooltip: 'Simulation field buffer',
            onChange: oc,
        });
        const bufferSourceParam = {
            ...rawBufChoice,
            getValue: () => cf.bufferSource || '',
            setValue: (v) => {
                const norm = (!v || v === 'default') ? '' : String(v);
                cf.bufferSource = norm;
                rawBufChoice.updateDisplay?.();
                oc('bufferSource');
            },
        };
        return {
            id:         ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:    ParamBool({obj: cf, key:'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry: ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:    ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc}),
            blendMode:  ParamChoice({obj: cf, key: 'blendMode', name: 'blend', choice: BLEND_MODES, tooltip: 'Compositing blend mode (premultiplied alpha)', onChange: oc}),
            sourceProducer: sourceProducerParam,
            bufferSource: bufferSourceParam,
            dataSource: ParamChoice({obj: cf, key: 'dataSource', name: 'data source', choice: DataSourceNames, tooltip: 'Buffer channel for height', onChange: oc}),
            bumpStyle:  ParamChoice({obj: cf, key: 'bumpStyle',  name: 'style',       choice: BUMP_STYLE_NAMES, tooltip: 'Height transfer curve', onChange: oc}),
            bumpHeight: ParamFloat({obj:cf, key: 'bumpHeight', name: 'height', min: -0.5, max: 0.5, tooltip: 'Surface relief strength', onChange: oc}),
            minValue:   ParamFloat({obj:cf, key: 'minValue',   name: 'min',    min: -5,max: 5,step: inc, tooltip: 'Minimum height value', onChange: oc}),
            maxValue:   ParamFloat({obj:cf, key: 'maxValue',   name: 'max',    min: -5,max: 5,step: inc, tooltip: 'Maximum height value', onChange: oc}),
            bumpSmooth: ParamFloat({obj:cf, key: 'bumpSmooth', name: 'smooth', min: -5,max: 5,step: inc, tooltip: 'Height clamp smoothness', onChange: oc}),
            //delta:      ParamFloat({obj:cf, key: 'delta',       min: 0,max: 0.5,step: inc,onChange: oc}),
            useMipmap:  ParamBool({obj: cf,key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc}),
        }
    } // function makeParams()

    
    function render(par){
        
        //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        let bumpConf = mConfig;
        //return;
        
        let dataBuffer  = par.dataBuffer;
        const wantedBuf = (par.localBufferSrc !== undefined && par.localBufferSrc !== '') ? par.localBufferSrc : bumpConf.bufferSource;
        if (wantedBuf && wantedBuf !== 'default' && par.patternData?.getComponentBuffer) {
            const comp = par.patternData.getComponentBuffer(wantedBuf);
            if (comp) dataBuffer = comp;
        }
        if (!dataBuffer || !dataBuffer.read) return;
        let renderUni   = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas      = par.canvas;
        let renderTarget = null;
        
        // bumpmap uniforms 
        let bumpUni = {
            uSimBuffer :        dataBuffer.read,//.texture,
            uBumpHeight:        bumpConf.bumpHeight,
            uMinValue:          bumpConf.minValue,
            uMaxValue:          bumpConf.maxValue,
            uBumpSmoothFactor:  bumpConf.bumpSmooth,
            uDataSource:        DataSourceValues[bumpConf.dataSource] ?? 0,
            uBumpStyle:         BUMP_STYLE_VALUES[bumpConf.bumpStyle] ?? 3,
            uTransparency:      1.-bumpConf.opacity,
            
        };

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
        
        setViewport(gl, canvas);
        let renderProg = mPrograms.getProgram('bufferToScreenBumpmap');

        renderProg.bind();

        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        renderProg.setUniforms(bumpUni);
        
        renderProg.blit(renderTarget);
       
    }
    
    function init(par){
        
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;        
        mComponents = par.components || null;
        mPrograms = SymRendererPrograms();
        
    }
    
    //
    //
    //
    function getParams(){
        if(!mParams)
            mParams = makeParams(mConfig);
        return mParams;
        
    }
    
    function getPanelParams() {
        const p = getParams();
        const rangeRow = ParamUiRow({ name: 'range', tooltip: 'Height value range [min, max]' });
        refreshBufferChoices();
        const hasMultiBuf = getBufferIds().length > 1;
        const showProducer = (mComponents?.getProducers?.()?.length || 0) > 1 || !!mConfig.sourceProducer;
        return {
            blendMode:  p.blendMode,
            ...(showProducer ? { sourceProducer: p.sourceProducer } : {}),
            ...(hasMultiBuf ? { bufferSource: p.bufferSource } : {}),
            dataSource: p.dataSource,
            bumpStyle:  p.bumpStyle,
            bumpHeight: p.bumpHeight,
            _rangeRow:  rangeRow,
            minValue:   rangeRow.contain(p.minValue, { tooltip: 'Minimum height value' }),
            maxValue:   rangeRow.contain(p.maxValue, { tooltip: 'Maximum height value' }),
            bumpSmooth: p.bumpSmooth,
            useMipmap:  p.useMipmap,
        };
    }

    return {
        getParams:      getParams,
        getPanelParams: getPanelParams,
        getClassName: (() => MYNAME),
        getId:        ()    => mIdRef.id,
        setId:        (id)  => { mIdRef.id = id; },
        setOnIdChange:(fn)  => { mOnIdChange = fn; },
        getSourceProducerId: () => inferLayerProducerId(mConfig),
        getSourceConfig:     () => ({ sourceProducer: mConfig.sourceProducer, bufferSource: mConfig.bufferSource }),
        init:         init,
        render:       render,
        onComponentsChanged: refreshBufferChoices,
        getRequiredPrograms: (ctx = {}) => {
            if (!mPrograms) return [];
            const list = [{ builder: mPrograms, name: 'bufferToScreenBumpmap', label: 'Bumpmap Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 450 }];
            if (ctx.useFoldGBuffer) {
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                list.push(foldProgramSpec('plain', grp));
            }
            return list;
        },
        get enabled(){return mConfig.enabled;},
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        get blendMode(){ return normalizeBlendMode(mConfig.blendMode); },
    }

} // function VisualizationBumpmap


export {
   VisualizationBumpmap     
}