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
    VisualizationOverlay,
    SymRendererPrograms,
} from './modules.js';

const DEBUG = false;
const MYNAME = 'VisualizationBumpmap';
const INCREMENT = 1.e-12;

function VisualizationBumpmap(par={}){
    
    let mConfig = {
        enabled: true,
        useSymmetry: true,
        opacity: 1,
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
    
    function onChange(param){
        
      if(DEBUG)console.log(`${MYNAME}.onChange()`, param);
      if(mOnChange) mOnChange(param);
        
    }

    function makeParams(cf) {

        let oc = onChange;
        const inc = INCREMENT;
        return {
            id:         ParamString({ obj: mIdRef, key: 'id', name: 'id', onChange: () => { if (mOnIdChange) mOnIdChange(); } }),
            enabled:    ParamBool({obj: cf, key:'enabled', onChange: oc}),
            useSymmetry: ParamBool({obj: cf, key: 'useSymmetry', name: 'symmetry', onChange: oc, tooltip: 'the layer folded by the group (on), or drawn once as it is (off)'}),
            opacity: ParamFloat({obj: cf, key: 'opacity', min: 0, max: 1, step: 0.001, onChange: oc}),
            bumpHeight: ParamFloat({obj:cf, key: 'bumpHeight', name: 'height', min: -0.5, max: 0.5, onChange: oc}),
            minValue:   ParamFloat({obj:cf, key: 'minValue',   name: 'min',    min: -5,max: 5,step: inc,onChange: oc}),
            maxValue:   ParamFloat({obj:cf, key: 'maxValue',   name: 'max',    min: -5,max: 5,step: inc,onChange: oc}),
            bumpSmooth: ParamFloat({obj:cf, key: 'bumpSmooth', name: 'smooth', min: -5,max: 5,step: inc,onChange: oc}),
            //delta:      ParamFloat({obj:cf, key: 'delta',       min: 0,max: 0.5,step: inc,onChange: oc}),
            useMipmap: ParamBool({obj: cf,key: 'useMipmap', name: 'mipmap', onChange: oc}),
        }
    } // function makeParams()

    
    function render(par){
        
        //if(DEBUG) console.log(`${MYNAME}.render()`, par);
        let gl = mGLCtx.gl;
        let bumpConf = mConfig;
        //return;
        
        let dataBuffer  = par.dataBuffer; 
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
            uVisualComponent:   0, //TODO 
            uBumpStyle:         3, //TORO 
            uTransparency:      1.-bumpConf.opacity,
            
        };

        /*
        if(bumpConf.useMipmap){ // create mipmap of grayscale image of data                    
            
            let progVis = mPrograms.getPrograms('bufferVisHeightmap');
            progVis.bind();

            let cnv = mMipmapBuffer;
            gl.viewport(0, 0, cnv.width, cnv.height);
            // no need to clear because we render the whole viewport and have no belnding
            disableBlending();
                                
            let transUni = getStandardTexTransUni(cnv);
            
            progVis.setUniforms(transUni);
            progVis.setUniforms(bumpUni);
            
            progVis.blit(mMipmapBuffer);      // render to top mipmap level             
            mMipmapBuffer.attach(0);          // set as the current texture. Needed for  generateMipmap()
            
            gl.generateMipmap(gl.TEXTURE_2D); 

        } 
        */
        //
        // render the complete image 
        // 
        enableBlending(gl);
        
        setViewport(gl, canvas);
        let renderProg = mPrograms.getProgram('bufferToScreenBumpmap');

        renderProg.bind();

        renderProg.setUniforms(navigatorUni);
        renderProg.setUniforms(renderUni);
        renderProg.setUniforms(bumpUni);
        
        //let mipmapUni = getMipmapUni();        
        //renderProg.setUniforms(mipmapUni);
        
        renderProg.blit(renderTarget);
       
    }
    
    function init(par){
        
       if(DEBUG) console.log(`${MYNAME}.init()`, par);
        mGLCtx = par.glCtx;        
        mOnChange = par.onChange;        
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
        return {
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
        init:         init,
        render:       render,
        getRequiredPrograms: () => mPrograms
            ? [{ builder: mPrograms, name: 'bufferToScreenBumpmap', label: 'Bumpmap Layer', weight: 1, expectedMs: 450 }]
            : [],
        get enabled(){return mConfig.enabled;},
        // the symmetry of the layer: folded by the group (VisualizationManager.render sets uSymmetry)
        get useSymmetry(){ return mConfig.useSymmetry !== false; },
    }

} // function VisualizationBumpmap


export {
   VisualizationBumpmap     
}