import {    
    Colormaps,    
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamChoice, 
    ParamFunc,
    ParamGroup,
    ParamString,
    ParamCustom,
    ParamUiFolder,
    ParamUiRow,
    createColormapEditor,
    setViewport,
    enableBlending,
    BLEND_MODES,
    normalizeBlendMode,
    VisualizationOptions,
    
    SymRendererPrograms,
    InterpolationNames,
    getInterpolationId,
    createFBO,
    getStandardTexTransUni,
    getFoldBuffer,
    foldProgramSpec,
    FIELD_SOURCE_NAMES,
    fieldSourceId,
    computeFieldRange,
    createSymFieldRenderer,
    inferLayerProducerId,
    getProducerChoices,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationColormap';
const DataSourceValues = VisualizationOptions.dataSourceValues;


//
//  par.config - optional initial values 
//
function VisualizationColormap(par={}){
    
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        opacity: 1,
        blendMode: 'normal',
        sourceProducer: '',
        bufferSource: '',
        dataSource: VisualizationOptions.dataSourceNames[0],
        colormap: Colormaps.getNames()[0],
        minValue: 0.0,
        maxValue: 1.0,
        cmWrap: Colormaps.wrapNames[0],
        cmBanding: 0.5,
        useMipmap: false,
        interpolation: InterpolationNames[1], 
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
    let mMipmapBuffer = null;   // RGBA8 FBO for off-screen colormap + mipmap generation
    let mLastDataBuffer = null; // last rendered DoubleFBO (for Auto Range)
    let mUpdateStrip = null;    // refreshes inline gradient preview in panel
    let mFieldRenderer = null;  // lazy renderer for extended FieldSpec sources (id >= 6)
    const MIPMAP_SIZE = 512;    // must be power-of-2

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
        if (mConfig.bufferSource && !choices.includes(mConfig.bufferSource)) {
            choices.push(mConfig.bufferSource);
        }
        return choices;
    }

    function refreshBufferChoices() {
        mParams?.bufferSource?.updateChoices?.(computeBufferChoices());
        mParams?.sourceProducer?.updateChoices?.(getSourceProducerChoices());
    }
    
    function onChange(param){
        
      if(DEBUG)console.log(`${MYNAME}.onChange()`, param);
      if(mUpdateStrip) mUpdateStrip();
      if(mOnChange) mOnChange(param);
        
    }

    function autoRange() {
        if (!mGLCtx || !mLastDataBuffer || !mLastDataBuffer.read) return false;
        const gl = mGLCtx.gl;
        const w = mLastDataBuffer.width;
        const h = mLastDataBuffer.height;
        if (!w || !h) return false;
        const fa = new Float32Array(4 * w * h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, mLastDataBuffer.read.fbo);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, fa);
        const range = computeDataSourceRange(fa, mConfig.dataSource, 4);
        if (!range) return false;
        const p = getParams();
        p.minValue.setValue(range.min);
        p.maxValue.setValue(range.max);
        return true;
    }

    function colormapCssGradient(cm) {
        if (!cm) return 'linear-gradient(to right, #000, #fff)';
        const ivs = cm.intervals;
        if (Array.isArray(ivs) && ivs.length > 0) {
            const stops = [];
            const sorted = [...ivs].sort((a, b) => a.x0 - b.x0);
            const toCss = (c) => {
                const r = Math.round(Math.max(0, Math.min(1, c[0] ?? 0)) * 255);
                const g = Math.round(Math.max(0, Math.min(1, c[1] ?? 0)) * 255);
                const b = Math.round(Math.max(0, Math.min(1, c[2] ?? 0)) * 255);
                const a = Math.max(0, Math.min(1, c[3] ?? 1));
                return `rgba(${r},${g},${b},${a.toFixed(3)})`;
            };
            for (const iv of sorted) {
                stops.push(`${toCss(iv.color0)} ${(iv.x0 * 100).toFixed(2)}%`);
                stops.push(`${toCss(iv.color1)} ${(iv.x1 * 100).toFixed(2)}%`);
            }
            return `linear-gradient(to right, ${stops.join(', ')})`;
        }
        return 'linear-gradient(to right, #000, #fff)';
    }

    function makeGradientPreviewParam() {
        return {
            serializable: false,
            createUI(gui) {
                if (typeof document === 'undefined' || !gui || !gui.__ul) return;
                const li = document.createElement('li');
                li.className = 'cr';
                li.style.height = 'auto';
                li.style.padding = '3px 4px 4px';

                const btn = document.createElement('button');
                btn.type = 'button';
                btn.title = 'Click to open visual Colormap Editor';
                btn.style.cssText = 'display:block;width:100%;height:18px;padding:0;border:1px solid var(--border-strong,rgba(0,0,0,0.35));border-radius:3px;cursor:pointer;position:relative;overflow:hidden;background:repeating-conic-gradient(#ccc 0 25%,#fff 0 50%) 0 0/8px 8px;';

                const fill = document.createElement('span');
                fill.style.cssText = 'display:block;width:100%;height:100%;';
                btn.appendChild(fill);

                const refresh = () => {
                    fill.style.background = colormapCssGradient(getActiveColormap());
                };
                mUpdateStrip = refresh;
                refresh();

                btn.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') e.preventDefault(); });
                btn.addEventListener('click', () => openColormapEditor());

                li.appendChild(btn);
                gui.__ul.appendChild(li);
            },
        };
    }

    let mEditorInstance = null;
    let mCustomColormap = null;

    function getActiveColormap() {
        if (mConfig.colormap === 'custom') {
            if (!mCustomColormap) {
                const defCm = Colormaps.getColormap(Colormaps.getNames()[0]) || Colormaps.getColormap('colormap_band12');
                mCustomColormap = {
                    name: 'custom',
                    intervals: defCm ? JSON.parse(JSON.stringify(defCm.intervals)) : [
                        { x0: 0.0, x1: 1.0, color0: [0, 0, 0, 1], color1: [1, 1, 1, 1] }
                    ],
                    dirty: true
                };
            }
            if (mCustomColormap.dirty || !mCustomColormap.data) {
                mCustomColormap.data = Colormaps.convertIntervalsToPoints(mCustomColormap.intervals);
            }
            return mCustomColormap;
        } else {
            const presetCm = Colormaps.getColormap(mConfig.colormap);
            if (!presetCm) return null;
            // Always return a deep clone so editing preset in ColormapEditor never mutates global preset!
            return {
                name: presetCm.name,
                intervals: JSON.parse(JSON.stringify(presetCm.intervals)),
                data: presetCm.data ? [...presetCm.data] : Colormaps.convertIntervalsToPoints(presetCm.intervals),
                tex: presetCm.tex
            };
        }
    }

    function openColormapEditor() {
        let targetCm = getActiveColormap();
        if (!targetCm) return;

        if (mEditorInstance) {
            mEditorInstance.setRange(mConfig.minValue, mConfig.maxValue);
            mEditorInstance.setColormap(targetCm);
            mEditorInstance.setVisible(true);
        } else {
            mEditorInstance = createColormapEditor({
                colormap: targetCm,
                minValue: mConfig.minValue,
                maxValue: mConfig.maxValue,
                onChange: (editedCm) => {
                    if (!editedCm) return;
                    // Store isolated copy in mCustomColormap
                    mCustomColormap = {
                        name: 'custom',
                        intervals: JSON.parse(JSON.stringify(editedCm.intervals)),
                        data: Colormaps.convertIntervalsToPoints(editedCm.intervals),
                        dirty: true
                    };
                    if (mConfig.colormap !== 'custom') {
                        mConfig.colormap = 'custom';
                        if (mParams && mParams.colormap) {
                            mParams.colormap.updateDisplay();
                        }
                    }
                    onChange('colormap');
                }
            });
        }
    }

    function makeParams(cf) {

        let oc = onChange;
        const colormapChoices = ['custom', ...Colormaps.getNames()];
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
            id:             ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:        ParamBool({obj: cf, key:'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry:    ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:        ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, tooltip: 'Layer overall opacity', onChange: oc}),
            blendMode:      ParamChoice({obj: cf, key: 'blendMode', name: 'blend', choice: BLEND_MODES, tooltip: 'Compositing blend mode (premultiplied alpha)', onChange: oc}),
            sourceProducer: sourceProducerParam,
            bufferSource:   bufferSourceParam,
            dataSource:     ParamChoice({obj: cf, key: 'dataSource', name: 'data source', choice: FIELD_SOURCE_NAMES, tooltip: 'Buffer channel to map', onChange: oc}),
            colormap:       ParamChoice({
                obj: cf,
                key: 'colormap',
                choice: colormapChoices,
                tooltip: 'Color gradient palette',
                onChange: (p) => {
                    if (mConfig.colormap !== 'custom') {
                        mCustomColormap = null;
                    }
                    oc(p);
                    if (mEditorInstance) {
                        mEditorInstance.setColormap(getActiveColormap());
                    }
                }
            }),
            editColormap:   ParamFunc({ name: 'edit colormap...', tooltip: 'Open visual colormap editor', func: () => openColormapEditor() }),
            customColormap: ParamCustom({
                name: 'customColormap',
                getValue: () => {
                    if (mConfig.colormap === 'custom' && mCustomColormap) {
                        return {
                            name: 'custom',
                            intervals: JSON.parse(JSON.stringify(mCustomColormap.intervals))
                        };
                    }
                    return null;
                },
                setValue: (val) => {
                    if (val && val.intervals) {
                        mCustomColormap = {
                            name: 'custom',
                            intervals: JSON.parse(JSON.stringify(val.intervals)),
                            dirty: true
                        };
                    } else if (mConfig.colormap !== 'custom') {
                        mCustomColormap = null;
                    }
                    if (mConfig.colormap === 'custom') {
                        onChange('colormap');
                    }
                    if (mEditorInstance) {
                        mEditorInstance.setColormap(getActiveColormap());
                    }
                }
            }),
            //plotType: ParamInt({obj: cf, key: 'plotType', min: 0, max: 1, onChange: oc}),
            //dataSlice: ParamFloat({obj: cf,key: 'dataSlice',min: 0,max: 1,step: 0.00001, onChange: oc}),
            minValue:       ParamFloat({
                obj: cf, key: 'minValue', name: 'min', min: -10, max: 10, step: 0.00001, tooltip: 'Minimum mapped value',
                onChange: (p) => {
                    oc(p);
                    if (mEditorInstance) {
                        mEditorInstance.setRange(mConfig.minValue, mConfig.maxValue);
                    }
                }
            }),
            maxValue:       ParamFloat({
                obj: cf, key: 'maxValue', name: 'max', min: -10, max: 10, step: 0.00001, tooltip: 'Maximum mapped value',
                onChange: (p) => {
                    oc(p);
                    if (mEditorInstance) {
                        mEditorInstance.setRange(mConfig.minValue, mConfig.maxValue);
                    }
                }
            }),
            cmBanding:      ParamFloat({obj:cf,key: 'cmBanding', name: 'banding', min: -1,max: 1,step: 0.00001, tooltip: 'Color band sharpness', onChange: oc}),
            cmWrap:         ParamChoice({obj: cf,key: 'cmWrap', name: 'wrap', choice: Colormaps.wrapNames, tooltip: 'Out-of-range wrap mode', onChange: oc}),
            useMipmap:      ParamBool({obj: cf,key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc}),
            interpolation:  ParamChoice({obj: cf, key: 'interpolation', choice: InterpolationNames, tooltip: 'Texture sampling filter', onChange: oc}),
            // mipmapLevel: ParamFloat({obj: cf, key: 'mipmapLevel',min: 0, max: 20,step: 0.00001, onChange: oc,} ),                
        }
    } // function makeParams()

    
    function render(par){
        
       //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        let cmCfg = mConfig;
        let activeCm = getActiveColormap();
        
        let dataBuffer  = par.dataBuffer;
        let fieldSpec = null;
        const wantedBuf = (par.localBufferSrc !== undefined && par.localBufferSrc !== '') ? par.localBufferSrc : cmCfg.bufferSource;
        if (wantedBuf && wantedBuf !== 'default') {
            if (par.patternData?.getField) {
                fieldSpec = par.patternData.getField(wantedBuf);
                if (fieldSpec?.buffer) dataBuffer = fieldSpec.buffer;
            }
            if ((!fieldSpec || !fieldSpec.buffer) && par.patternData?.getComponentBuffer) {
                const comp = par.patternData.getComponentBuffer(wantedBuf);
                if (comp) dataBuffer = comp;
            }
        } else if (par.patternData?.getFields) {
            fieldSpec = par.patternData.getFields().find(f => f && f.buffer === dataBuffer) || null;
        }
        if (!dataBuffer || !dataBuffer.read) return;
        mLastDataBuffer = dataBuffer;
        let renderUni   = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas      = par.canvas;
        let renderTarget = null;
        const srcId = fieldSourceId(cmCfg.dataSource);

        // Extended multidimensional channels (z, w, |yz|, arg(yz), |xyz|, luma, angle(world), u+v)
        if (srcId >= 6) {
            if (!mFieldRenderer) mFieldRenderer = createSymFieldRenderer();
            const fSpec = fieldSpec || {
                id: cmCfg.bufferSource || 'default',
                texture: dataBuffer.read,
                buffer: dataBuffer,
                kind: cmCfg.bufferSource === 'velocity' ? 'vec2' : 'scalar',
                groupAction: { type: cmCfg.bufferSource === 'velocity' ? 'tangent' : 'none' },
            };
            mFieldRenderer.renderScalarColormap(gl, par, { ...fSpec, texture: dataBuffer.read }, {
                colormapTex:   Colormaps.getColormapTexture(gl, { colormap: activeCm }),
                minValue:      cmCfg.minValue,
                maxValue:      cmCfg.maxValue,
                cmBanding:     cmCfg.cmBanding,
                cmWrap:        cmCfg.cmWrap,
                extractMode:   srcId,
                interpolation: cmCfg.interpolation,
                opacity:       cmCfg.opacity,
            });
            return;
        }
        //
        //  colormap uniforms 
        //
        let colormapUni = { 
            uSimBuffer :    dataBuffer.read,//
            uColormap :     Colormaps.getColormapTexture(gl, { colormap: activeCm }),
            uDataSource:    DataSourceValues[cmCfg.dataSource],
            uCmBanding:     cmCfg.cmBanding,
            uCmWrap:        Colormaps.getWrapValue(cmCfg.cmWrap),
            uMinValue:      cmCfg.minValue,
            uMaxValue:      cmCfg.maxValue,
            uTransparency:  (1. - cmCfg.opacity),
            uInterpolation: getInterpolationId(cmCfg.interpolation),
        };
        
        if(cmCfg.useMipmap && mMipmapBuffer){
            // ── Offscreen pass: render colormapped data into the mipmap FBO ──
            // Uses bufferVisColormap which expects uVisualComponent instead of uDataSource.
            let progVis = mPrograms.getProgram('bufferVisColormap');
            progVis.bind();

            let cnv = mMipmapBuffer;
            // Render into the full mipmap FBO (no blending — whole viewport is overwritten)
            gl.viewport(0, 0, cnv.width, cnv.height);
            gl.disable(gl.BLEND);
                    
            // Standard UV transform so the whole buffer maps to [0,1]^2
            let transUni = getStandardTexTransUni(cnv);

            // bufferVisColormap now uses uDataSource + getDataSouceValue() (same as the screen shader)
            let visColormapUni = {
                uSimBuffer:     colormapUni.uSimBuffer,
                uColormap:      colormapUni.uColormap,
                uMinValue:      colormapUni.uMinValue,
                uMaxValue:      colormapUni.uMaxValue,
                uCmBanding:     colormapUni.uCmBanding,
                uCmWrap:        colormapUni.uCmWrap,
                uDataSource:    DataSourceValues[cmCfg.dataSource],
            };

            progVis.setUniforms(transUni);
            progVis.setUniforms(visColormapUni);
            progVis.blit(mMipmapBuffer);      // render to mip level 0
            mMipmapBuffer.attach(0);          // bind texture to unit 0 (required before generateMipmap)
            gl.generateMipmap(gl.TEXTURE_2D); 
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
        let renderProg = mPrograms.getProgram('bufferToScreenColormap');
        renderProg.bind();
        
        // uniforms for complete canvas transform 
        renderProg.setUniforms(navigatorUni);
        //console.log('ctUni:', ctUni);
        renderProg.setUniforms(renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        // colormap uniforms are the same as for mipmap rendering 
        renderProg.setUniforms(colormapUni);
        
        //console.log('renderUni: ', renderUni);
        //console.log('navigatorUni: ', navigatorUni);
        //console.log('colormapUni: ', colormapUni);
        
        // Pass mipmap uniforms: uUseMipmap toggles mipmap path in shader,
        // uMipmapData provides the pre-rendered + mip-chain texture.
        renderProg.setUniforms({
            uUseMipmap:   cmCfg.useMipmap && !!mMipmapBuffer,
            uMipmapData:  mMipmapBuffer ? mMipmapBuffer.texture : null,
        });
        renderProg.setUniforms({uOpacity: cmCfg.opacity}); 
        setViewport(gl, canvas);
        renderProg.blit(renderTarget);                     
       
    }
    
    function init(par){
        
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;        
        mComponents = par.components || null;
        refreshBufferChoices();
        mPrograms = SymRendererPrograms();

        // Create the off-screen RGBA8 mipmap FBO.
        // Must be RGBA8 / UNSIGNED_BYTE (not float) for generateMipmap() to work in WebGL2,
        // and size must be a power-of-two so the full mip chain is generated.
        const gl = mGLCtx.gl;
        mMipmapBuffer = createFBO(
            gl, MIPMAP_SIZE, MIPMAP_SIZE,
            gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE,
            gl.LINEAR_MIPMAP_LINEAR
        );
        if(DEBUG) console.log(`${MYNAME}.init() mMipmapBuffer created`, mMipmapBuffer);
        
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
        const rangeRow = ParamUiRow({
            name: 'range',
            tooltip: 'Mapped value range [min, max]',
            menu: () => [
                { label: 'Auto Range (from buffer)', title: 'Fit min and max to current simulation buffer values', disabled: !mLastDataBuffer, action: () => autoRange() },
                { separator: true },
                { label: 'Unit [0, 1]',              action: () => { p.minValue.setValue(0);  p.maxValue.setValue(1); } },
                { label: 'Symmetric [\u22121, 1]',   action: () => { p.minValue.setValue(-1); p.maxValue.setValue(1); } },
                { label: 'Swap min \u2194 max',      action: () => { const a = mConfig.minValue, b = mConfig.maxValue; p.minValue.setValue(b); p.maxValue.setValue(a); } },
            ],
            menuTooltip: 'Range presets & Auto Range',
        });
        const samplingFolder = ParamUiFolder({ name: 'sampling', open: false });
        refreshBufferChoices();
        const hasMultiBuf = getBufferIds().length > 1;
        const showProducer = (mComponents?.getProducers?.()?.length || 0) > 1 || !!mConfig.sourceProducer;
        return {
            blendMode:      p.blendMode,
            ...(showProducer ? { sourceProducer: p.sourceProducer } : {}),
            ...(hasMultiBuf ? { bufferSource: p.bufferSource } : {}),
            dataSource:     p.dataSource,
            colormap:       p.colormap,
            _previewStrip:  makeGradientPreviewParam(),
            _rangeRow:      rangeRow,
            minValue:       rangeRow.contain(p.minValue, { tooltip: 'Minimum mapped value' }),
            maxValue:       rangeRow.contain(p.maxValue, { tooltip: 'Maximum mapped value' }),
            cmBanding:      p.cmBanding,
            cmWrap:         p.cmWrap,
            _samplingFolder: samplingFolder,
            interpolation:  samplingFolder.contain(p.interpolation),
            useMipmap:      samplingFolder.contain(p.useMipmap),
        };
    }

    return {
        getParams:      getParams,
        getPanelParams: getPanelParams,
        autoRange:      autoRange,
        getClassName: (() => MYNAME),
        getId:        ()    => mIdRef.id,
        setId:        (id)  => { mIdRef.id = id; },
        setOnIdChange:(fn)  => { mOnIdChange = fn; },
        getSourceProducerId: () => inferLayerProducerId(mConfig),
        getSourceConfig:     () => ({ sourceProducer: mConfig.sourceProducer, bufferSource: mConfig.bufferSource }),
        init:         init,
        render:       render,
        getRequiredPrograms: (ctx = {}) => {
            if (!mPrograms) return [];
            if (fieldSourceId(mConfig.dataSource) >= 6) {
                if (!mFieldRenderer) mFieldRenderer = createSymFieldRenderer();
                return mFieldRenderer.getRequiredProgramsForKind('scalar_map', {
                    ...ctx,
                    foldModeGroup: (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none',
                });
            }
            const list = [{ builder: mPrograms, name: 'bufferToScreenColormap', label: 'Colormap Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 450 }];
            if (mConfig.useMipmap && mMipmapBuffer) {
                list.push({ builder: mPrograms, name: 'bufferVisColormap', label: 'Colormap Mipmap', weight: 1, expectedMs: 250 });
            }
            if (ctx.useFoldGBuffer) {
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                list.push(foldProgramSpec('plain', grp));
            }
            return list;
        },
        openColormapEditor,
        onComponentsChanged: refreshBufferChoices,
        get enabled(){return mConfig.enabled;},
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        get blendMode(){ return normalizeBlendMode(mConfig.blendMode); },
    }

} // function VisualizationColormap


/**
 * Compute [min, max] over a float buffer for any VisualizationOptions dataSource.
 * stride: 2 for RG32F arrays, 4 for RGBA32F arrays.
 */
function computeDataSourceRange(fa, dataSource = 'u', stride = 2) {
    return computeFieldRange(fa, dataSource, stride);
}

export {
   VisualizationColormap,
   computeDataSourceRange,
}