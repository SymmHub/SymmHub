import {    
    Colormaps,    
    ParamBool,
    ParamFloat,
    ParamInt,
    ParamObj,
    ParamChoice, 
    ParamGroup,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    TextureFile,
    Textures,
    setViewport,
    enableBlending,
    BLEND_MODES,
    normalizeBlendMode,
    SymRendererPrograms,
    TORADIANS,
    createFBO,
    getStandardTexTransUni,
    getFoldBuffer,
    foldProgramSpec,
    inferLayerProducerId,
    getProducerChoices,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationTexmap';
const INCREMENT = 1.e-12;

function VisualizationTexmap(par={}){
    
    const mTextureMaker = new TextureFile({
        texInfo:   Textures.t1.concat(Textures.t2).concat(Textures.experimental),
        onChanged: onChange,
    });
        
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        opacity: 1,
        blendMode: 'normal',
        sourceProducer: '',
        bufferSource: '',
        texture: mTextureMaker,
        minValue: -1,
        maxValue:  1,
        useMipmap: false,
        
        transform: {
            scale: 1,
            angle: 0,
            texCenterX: 0,
            texCenterY: 0,
            uvOriginX: 0,
            uvOriginY: 0,
        }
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
    let mMipmapBuffer = null;   // RGBA8 FBO for off-screen texmap + mipmap generation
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
      if(mOnChange) mOnChange(param);
        
    }

    function makeParams(tmc) {

        let oc = onChange;
        const bufProxy = {
            get value()  { return tmc.bufferSource || 'default'; },
            set value(v) { tmc.bufferSource = (!v || v === 'default') ? '' : String(v); },
        };
        const srcProxy = {
            get value()  { return tmc.sourceProducer || 'auto'; },
            set value(v) { tmc.sourceProducer = (!v || v === 'auto') ? '' : String(v); },
        };
        const rawSrcChoice = ParamChoice({
            obj: srcProxy, key: 'value', name: 'producer',
            choice: getSourceProducerChoices(),
            tooltip: 'Source pattern producer slot',
            onChange: oc,
        });
        const sourceProducerParam = {
            ...rawSrcChoice,
            getValue: () => tmc.sourceProducer || '',
            setValue: (v) => {
                tmc.sourceProducer = (!v || v === 'auto') ? '' : String(v);
                rawSrcChoice.updateDisplay?.();
                oc('sourceProducer');
            },
        };
        const rawBufChoice = ParamChoice({
            obj: bufProxy, key: 'value', name: 'buffer',
            choice: computeBufferChoices(),
            tooltip: 'Simulation field buffer',
            onChange: oc,
        });
        const bufferSourceParam = {
            ...rawBufChoice,
            getValue: () => tmc.bufferSource || '',
            setValue: (v) => {
                tmc.bufferSource = (!v || v === 'default') ? '' : String(v);
                rawBufChoice.updateDisplay?.();
                oc('bufferSource');
            },
        };

        return {
            id:         ParamString({ obj: mIdRef, key: 'id', name: 'id', tooltip: 'Layer identifier name', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:    ParamBool({obj: tmc, key: 'enabled', tooltip: 'Toggle layer visibility', onChange: oc}),
            useSymmetry: ParamBool({obj: tmc, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'Fold layer by group'}),
            opacity:    ParamFloat({obj: tmc, key: 'opacity', tooltip: 'Layer overall opacity', onChange: oc}),
            blendMode:  ParamChoice({obj: tmc, key: 'blendMode', name: 'blend', choice: BLEND_MODES, tooltip: 'Compositing blend mode (premultiplied alpha)', onChange: oc}),
            sourceProducer: sourceProducerParam,
            bufferSource: bufferSourceParam,
            minValue:   ParamFloat({obj: tmc, key:'minValue', name: 'min', tooltip: 'Minimum mapped value', onChange: oc}),
            maxValue:   ParamFloat({obj: tmc, key:'maxValue', name: 'max', tooltip: 'Maximum mapped value', onChange: oc}),
            useMipmap:  ParamBool({obj: tmc, key: 'useMipmap', name: 'mipmap', tooltip: 'Enable mipmap filtering', onChange: oc}),
            texture:    ParamObj({name: 'texture', obj: mTextureMaker, tooltip: 'Color lookup texture' }),
            transform:  makeTexTransformParams(tmc.transform),
        };

    } // function makeParams()
    
    function makeTexTransformParams(ttcfg){
        let tt = ttcfg;
        let oc = onChange;        
        return ParamGroup({name: 'transform',
                          params: {
                                scale: ParamFloat({obj: tt, key: 'scale', min: -10, max: 10, step: 0.00001, tooltip: 'UV coordinate scale', onChange: oc}),
                                angle: ParamFloat({obj: tt, key: 'angle', min: -360,max: 360,step: 0.00001, tooltip: 'UV rotation degrees', onChange: oc}),
                                texCenterX: ParamFloat({obj: tt,key: 'texCenterX', min: -1, max: 1,step: 0.00001, tooltip: 'Texture center X', onChange: oc}),
                                texCenterY: ParamFloat({obj: tt,key: 'texCenterY', min: -1, max: 1,step: 0.00001, tooltip: 'Texture center Y', onChange: oc}),
                                uvOriginX: ParamFloat({obj: tt, key: 'uvOriginX', min: -1, max: 1, step: 0.00001, tooltip: 'UV origin X', onChange: oc}),
                                uvOriginY: ParamFloat({obj: tt, key: 'uvOriginY', min: -1, max: 1,step: 0.00001, tooltip: 'UV origin Y', onChange: oc}),
                            }
        });        
    }

    //
    //
    // 
    function render(par){
        
        let cfg = mConfig;
        if(!cfg.enabled)
            return;
        //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        
        let dataBuffer  = par.dataBuffer;
        const wantedBuf = (par.localBufferSrc !== undefined && par.localBufferSrc !== '') ? par.localBufferSrc : cfg.bufferSource;
        if (wantedBuf && wantedBuf !== 'default' && par.patternData?.getComponentBuffer) {
            const comp = par.patternData.getComponentBuffer(wantedBuf);
            if (comp) dataBuffer = comp;
        }
        if (!dataBuffer || !dataBuffer.read) return;
        let renderUni   = par.renderUni;
        let navigatorUni = par.navigatorUni;
        let canvas      = par.canvas;
        let renderTarget = null;

        let tvc = cfg.transform;
        let uvAngle = TORADIANS * tvc.angle;
        let uvScale = tvc.scale;
        
        // texmap uniforms 
        let texUni = { 
           
            uMinValue:      cfg.minValue,
            uMaxValue:      cfg.maxValue,
            uColorTexture:  mTextureMaker.getTexture(),
            uUVscale:       [uvScale * Math.cos(uvAngle), -uvScale * Math.sin(uvAngle)],
            uUVorigin:      [tvc.uvOriginX, tvc.uvOriginY],
            uTexCenter:     [tvc.texCenterX, tvc.texCenterY],
            uTransparency:      1.-cfg.opacity,            
        };
        if(cfg.useMipmap && mMipmapBuffer){
            // ── Offscreen pass: render textured data into the mipmap FBO ──
            let progVis = mPrograms.getProgram('bufferVisTextured');
            progVis.bind();

            let cnv = mMipmapBuffer;
            // Render into the full mipmap FBO (no blending — whole viewport is overwritten)
            gl.viewport(0, 0, cnv.width, cnv.height);
            gl.disable(gl.BLEND);

            // Standard UV transform so the whole buffer maps to [0,1]^2
            let transUni = getStandardTexTransUni(cnv);

            // bufferVisTextured needs uSimBuffer (data) plus the same texmap uniforms
            let visTexUni = {
                uSimBuffer:     dataBuffer.read,
                uColorTexture:  texUni.uColorTexture,
                uUVscale:       texUni.uUVscale,
                uUVorigin:      texUni.uUVorigin,
                uTexCenter:     texUni.uTexCenter,
            };

            progVis.setUniforms(transUni);
            progVis.setUniforms(visTexUni);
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
        
        setViewport(gl, canvas);
        let renderProg = mPrograms.getProgram('bufferToScreenTextured');

        renderProg.bind();

        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        if (foldUni) renderProg.setUniforms(foldUni);
        renderProg.setUniforms(texUni);
        
        // Pass mipmap uniforms: uUseMipmap toggles mipmap path in shader,
        // uMipmapData provides the pre-rendered + mip-chain texture.
        renderProg.setUniforms({
            uUseMipmap:  cfg.useMipmap && !!mMipmapBuffer,
            uMipmapData: mMipmapBuffer ? mMipmapBuffer.texture : null,
        });
        
        renderProg.blit(renderTarget);
       
    }
    /*
    {
        let gl = mGLCtx.gl;

        let visConf     = mConfig.visualization;
        let symOptions  = mConfig.symmetry.options;
        let visOpt      = mConfig.visualization.options;       

        let simBuffer   = mSimulation.getSimBuffer();
        let tvc = mConfig.texTransform;
        let uvAngle = TORADIANS * tvc.angle;
        let uvScale = tvc.scale;
        
        // texture visualization  uniforms 
        let texVisUni = { 
           
            uMinValue:      visConf.minValue,
            uMaxValue:      visConf.maxValue,
            uColorTexture:  mTextureMaker.getTexture(),
            uUVscale:       [uvScale * Math.cos(uvAngle), -uvScale * Math.sin(uvAngle)],
            uUVorigin:      [tvc.uvOriginX, tvc.uvOriginY],
            uTexCenter:     [tvc.texCenterX, tvc.texCenterY],

        };

        if(visOpt.useMipmap){ // create mipmap 
        
            let progVis = mPrograms.getProgram('bufferVisTextured');
            progVis.bind();

            let cnv = mMipmapBuffer;
            gl.viewport(0, 0, cnv.width, cnv.height);
            // no need to clear because we render the whole viewport and have no blending
            disableBlending();
                    
            // transformation to render data into buffer 
            let transUni = getStandardTexTransUni(cnv);
            
            progVis.setUniforms(transUni);            
            progVis.setUniforms(texVisUni);            
            progVis.blit(mMipmapBuffer);      // render to top mipmap level 
            
            mMipmapBuffer.attach(0);          // set as the current texture. Needed for  generateMipmap()            
            gl.generateMipmap(gl.TEXTURE_2D); 
            
        }
        
        //
        // render the complete image 
        // 
        enableBlending();
        
        let renderProg = mPrograms.getProgram('bufferToScreenTextured');
        renderProg.bind();


        // uniforms for complete canvas transform 
        let ctUni = mNavigator.getUniforms({}, mTimeStamp);            
        renderProg.setUniforms(ctUni);
        
        let renderUni = getRenderUni();            
        renderProg.setUniforms(renderUni);
        
        // reuse textured visualization uniforms 
        renderProg.setUniforms(texVisUni);
        
        let mipmapUni = getMipmapUni();            
        renderProg.setUniforms(mipmapUni);

        let canvas = mCanvas.glCanvas;
        gl.viewport(0, 0, canvas.width, canvas.height);
        renderProg.blit(null); 
    }
    */
    function init(par){
        
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;        
        mComponents = par.components || null;
        refreshBufferChoices();
        mPrograms = SymRendererPrograms();
        mTextureMaker.init(mGLCtx);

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
        const rangeRow = ParamUiRow({ name: 'range', tooltip: 'Mapped data range [min, max]' });
        const xfmFolder = ParamUiFolder({ name: 'transform', open: false });
        const scaleRow = ParamUiRow({ name: 'scale / angle', tooltip: 'UV scale and rotation angle (degrees)' });
        const centerRow = ParamUiRow({ name: 'tex center', tooltip: 'Texture center (X, Y)' });
        const originRow = ParamUiRow({ name: 'UV origin', tooltip: 'UV origin (X, Y)' });
        const tf = p.transform;
        refreshBufferChoices();
        const hasMultiBuf = getBufferIds().length > 1;
        const showProducer = (mComponents?.getProducers?.()?.length || 0) > 1 || !!mConfig.sourceProducer;
        return {
            blendMode:   p.blendMode,
            ...(showProducer ? { sourceProducer: p.sourceProducer } : {}),
            ...(hasMultiBuf ? { bufferSource: p.bufferSource } : {}),
            texture:     p.texture,
            _rangeRow:   rangeRow,
            minValue:    rangeRow.contain(p.minValue, { tooltip: 'Minimum mapped value' }),
            maxValue:    rangeRow.contain(p.maxValue, { tooltip: 'Maximum mapped value' }),
            useMipmap:   p.useMipmap,
            _xfmFolder:  xfmFolder,
            _scaleRow:   xfmFolder.contain(scaleRow),
            scale:       xfmFolder.contain(scaleRow.contain(tf.scale, { tooltip: 'UV scale' })),
            angle:       xfmFolder.contain(scaleRow.contain(tf.angle, { tooltip: 'UV rotation angle' })),
            _centerRow:  xfmFolder.contain(centerRow),
            texCenterX:  xfmFolder.contain(centerRow.contain(tf.texCenterX, { tooltip: 'Texture center X' })),
            texCenterY:  xfmFolder.contain(centerRow.contain(tf.texCenterY, { tooltip: 'Texture center Y' })),
            _originRow:  xfmFolder.contain(originRow),
            uvOriginX:   xfmFolder.contain(originRow.contain(tf.uvOriginX, { tooltip: 'UV origin X' })),
            uvOriginY:   xfmFolder.contain(originRow.contain(tf.uvOriginY, { tooltip: 'UV origin Y' })),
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
        getRequiredPrograms: (ctx = {}) => {
            if (!mPrograms) return [];
            const list = [{ builder: mPrograms, name: 'bufferToScreenTextured', label: 'Texture Layer', weight: 1, expectedMs: ctx.useFoldGBuffer ? 140 : 450 }];
            if (mConfig.useMipmap && mMipmapBuffer) {
                list.push({ builder: mPrograms, name: 'bufferVisTextured', label: 'Texture Mipmap', weight: 1, expectedMs: 250 });
            }
            if (ctx.useFoldGBuffer) {
                const grp = (mConfig.useSymmetry !== false) ? (ctx.foldModeGroup || 'none') : 'none';
                list.push(foldProgramSpec('plain', grp));
            }
            return list;
        },
        onComponentsChanged: refreshBufferChoices,
        get enabled(){return mConfig.enabled;},
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
        get blendMode(){ return normalizeBlendMode(mConfig.blendMode); },
    }

} // function VisualizationTexmap


export {
   VisualizationTexmap     
}