import {
    initFragments, 
    isDefined,
    iPoint,
    CanvasTransform,
    getBlitMaker,
    programBuilder,
    readPixelsFromBuffer,
    fa2s,
    ShaderFragments as SF, 
    ParamFloat,
    ParamBool,
    ParamFunc,

} from './modules.js';




const MY_NAME = 'DrawingToolRenderer';

const fragBaseVertex       = {obj:SF,id:'canvasVertexShader'};
const fragSdf2d            = {obj:SF,id:'sdf2d'};
const fragUtils            = {obj:SF,id:'utils'};
const fragDrawDot          = {obj:SF,id:'drawDotShader'};
const fragDrawMultiDot     = {obj:SF,id:'drawMultiDotShader'};
const fragDrawSegment      = {obj:SF,id:'drawSegmentShader'};

const baseVertexShader = {
    frags: [fragBaseVertex],
};

const myFragments = [
    fragBaseVertex,
    fragSdf2d,
    fragUtils,
    fragDrawDot,
    fragDrawMultiDot,
    fragDrawSegment
    
];



const progDrawDot =  {
    name: 'DrawDot', vs:baseVertexShader, 
    fs:  {frags:[fragUtils, fragSdf2d, fragDrawDot]}
};

const progDrawMultiDot =  {
    name: 'DrawMultiDot', vs:baseVertexShader, 
    fs:  {frags:[fragUtils, fragSdf2d, fragDrawMultiDot]}
};

const progDrawSegment =  {
    name: 'DrawSegment', vs:baseVertexShader, 
    fs:  {frags:[fragUtils, fragSdf2d, fragDrawSegment]}
};

const myPrograms = {
    drawDot:       progDrawDot,
    drawMultiDot:  progDrawMultiDot,
    drawSegment:   progDrawSegment,
};

const myProgs = programBuilder(myPrograms, false);

let fragmentsInitialized = false;


//
// renderer interface to be used with DrawingToolHandler
//
function DrawingToolRenderer(options){

    const debug = false;
    const myName = 'DrawingToolRenderer';
    
    let mConfig = {
        brush: {
            symmetry: false,
            brushR: 1, 
            brushG: 0,
            brushB: 0,
            brushA: 1,
            brushRadius: 0.01,
            brushBlur: 0.5,   
            brushX:  0, 
            brushY:  0,
        },
    };     
    
    
    let mGL = null;
    let mSimulation = null;
    let mRepainter = null;
    let mLastPick = null;
    let mOnPick = null;
    
    let mParams = makeParams();
    
    init(options);
    //
    // is called when renderer becomes active
    //
    function init(options){
        
        if(debug)console.log(`${myName}.init(${options})`);
        if(isDefined(options.gl))
            mGL = options.gl;
        if(!fragmentsInitialized) {
            initFragments(myFragments);
            fragmentsInitialized = true;
        }
        // Lazy compilation: brush shaders compile on first drawDot()/drawSegment() use.

        
        if(isDefined(options.simulation))
            mSimulation = options.simulation;
        if(isDefined(options.repainter))
            mRepainter = options.repainter;
        
    }
    
    // make UI params
    function makeParams(){
        
        let brush = mConfig.brush;
        return {
            symmetry: ParamBool({
                obj: brush,
                key: 'symmetry'
            }), 
            brushR: ParamFloat({
                        obj: brush,
                        key: 'brushR',
                        name: 'R'
                        }),
            brushG: ParamFloat({
                        obj: brush,
                        key: 'brushG',
                        name: 'G'
                        }),
            brushB: ParamFloat({
                        obj: brush,
                        key: 'brushB',
                        name: 'B'
                        }),
            brushA: ParamFloat({
                        obj: brush,
                        key: 'brushA',
                        name: 'A'
                        }),
            brushRadius: ParamFloat({
                        obj: brush,
                        key: 'brushRadius',
                        name: 'radius'
                        }),
            brushBlur: ParamFloat({
                        obj: brush,
                        key: 'brushBlur',
                        name: 'blur'
                        }),
            brushX: ParamFloat({
                        obj: brush,
                        key: 'brushX',
                        name: 'x'
                        }),
            brushY: ParamFloat({
                        obj: brush,
                        key: 'brushY',
                        name: 'y'
                        }),                                   
            drawDot: ParamFunc({
                name: 'Draw Dot',
                func: onDrawDot
            }),
            
        };
    } // makeParams()
    
  
    function scheduleRepaint(){
        if(isDefined(mRepainter))
            mRepainter.scheduleRepaint();
    }

 
 
    function onDrawDot(){
        
        if(debug)console.log(`${myName}.onDrawDot()`);
        let bc = mConfig.brush;
        beginStroke('draw dot');
        drawDot([bc.brushX,bc.brushY]);
        endStroke();
        
    }

    function beginStroke(label = 'draw stroke'){
        if (mSimulation && mSimulation.beginBufferEdit) mSimulation.beginBufferEdit(label);
    }

    function endStroke(){
        if (mSimulation && mSimulation.endBufferEdit) mSimulation.endBufferEdit();
    }
    //
    //  draw dot into simulation buffer 
    //
    function drawDot(pnt){
        
        if(false)console.log(`${myName}.drawDot(${pnt})`);
        if(!isDefined(mSimulation)){
            console.error(`${myName}.drawDot(): mSimulation undefined, exiting`);
            return;
        }
        
        let buffer = mSimulation.getPatternData().getMainBuffer();
                    
        let transform = CanvasTransform({canvas:buffer}); // default transform [-1,1] -> [-1,1]

        mGL.viewport(0, 0, buffer.width, buffer.height);      

        let bc = mConfig.brush;
        let group = mSimulation.getGroup ? mSimulation.getGroup(): null;
        if(bc.symmetry)
            pnt = pnt2fd(group, pnt);

        let brushColor = [bc.brushR,bc.brushG, bc.brushB, bc.brushA];
        let program = myProgs.getProgram(mGL, 'drawDot');
        let bm = getBlitMaker(mGL);
        
        renderDot (mGL,bm, program, transform, buffer.write, buffer.read, brushColor,  pnt, bc.brushRadius, bc.brushBlur);
        buffer.swap();
        if(group && bc.symmetry){
            // array of ITransform
            //let gtrans = group.getTransforms();
            let gtrans = group.getReverseITransforms();            
            for(let i = 0; i < gtrans.length; i++){
                //console.log(`trans[${i}]:`,gtrans);
                let tipnt = gtrans[i].transform(iPoint(pnt));
                let tpnt = [tipnt.v[0],tipnt.v[1]];
                renderDot (mGL,bm, program, transform, buffer.write, buffer.read, brushColor,  tpnt, bc.brushRadius, bc.brushBlur);
                buffer.swap();
            }            
            mSimulation.applySymmetry();
        }
        if (mSimulation.markBufferDirty) mSimulation.markBufferDirty();
        scheduleRepaint();                 
        
    }

    function drawSegment(p, q){
        if(debug)console.log(`${myName}.drawSegment(${p},${q})`);
        //drawSegmentMultiDots(pnt0, pnt1);        
        drawSegment_v1(p,q);
        
    }

    //
    //  draw line segment into simulatipon buffer
    //
    function drawSegment_v1(pnt0, pnt1){

        let buffer = mSimulation.getPatternData().getMainBuffer();

        let transform = CanvasTransform({canvas:buffer}); // default transform [-1,1] -> [-1,1]

        mGL.viewport(0, 0, buffer.width, buffer.height);      

        let pnts = [pnt0,pnt1];
        if(mConfig.brush.symmetry)
          pnts = pnts2fd(mSimulation.getGroup(), [pnt0,pnt1]);

        let bc = mConfig.brush;
        
        let brushColor = [bc.brushR,bc.brushG, bc.brushB, bc.brushA];
        
        renderSegment (mGL, getBlitMaker(mGL), myProgs.getProgram(mGL, 'drawSegment'), transform, buffer.write, buffer.read,brushColor, pnts[0],pnts[1],bc.brushRadius,bc.brushBlur);
        buffer.swap();
        
        if(mConfig.brush.symmetry)
            mSimulation.applySymmetry();

        if (mSimulation.markBufferDirty) mSimulation.markBufferDirty();
        scheduleRepaint();
        
    }
  
    
    //
    //  Read-only sample of simulation buffer at simulation-space point pnt.
    //  Returns { values: [r, g, b, a], pnt: [x, y], pixel: [px, py] } or null.
    //
    function sampleValue(pnt) {
        if (!mGL || !mSimulation || !pnt) return null;
        let spnt = pnt;
        if (mConfig.brush.symmetry && mSimulation.getGroup) {
            const grp = mSimulation.getGroup();
            if (grp) spnt = pnt2fd(grp, spnt);
        }
        const pdata = mSimulation.getPatternData ? mSimulation.getPatternData() : null;
        const buffer = pdata && pdata.getMainBuffer ? pdata.getMainBuffer() : null;
        if (!buffer || !buffer.read) return null;

        const texTrans = CanvasTransform({ canvas: buffer });
        const cpnt = texTrans.transform(spnt, [0, 0]);
        const px = Math.max(0, Math.min(buffer.width - 1, Math.round(cpnt[0])));
        const py = Math.max(0, Math.min(buffer.height - 1, Math.round(buffer.height - 1 - cpnt[1])));
        const raw = getSimData(px, py);
        if (!raw || raw.length < 2) return null;
        return {
            values: [raw[0], raw[1], raw[2] ?? 0, raw[3] ?? 1],
            pnt:    [spnt[0], spnt[1]],
            pixel:  [px, py],
        };
    }

    //
    //  user wants to pick value at the given point
    //
    //   pnt is in simulation coordinates
    //
    function pickValue(pnt){
        if(debug)console.log(`${myName}.pickValue(${pnt})`);
        const sample = sampleValue(pnt);
        if (!sample) return null;
        mLastPick = sample;
        const data = sample.values;

        mParams['brushR'].setValue(data[0]);
        mParams['brushG'].setValue(data[1]);
        mParams['brushB'].setValue(data[2]);
        mParams['brushA'].setValue(data[3]);

        if (mOnPick) mOnPick(sample);
        return sample;
    }

    //
    //  return simulation data at the given point 
    //
    //      
    function getSimData(x,y){

        let buffer = mSimulation.getPatternData().getMainBuffer();

        //gl.bindFramebuffer(gl.FRAMEBUFFER, gSimBuffer.write.fbo);
        // bind framefuffer to be used 
        mGL.bindFramebuffer(mGL.FRAMEBUFFER, buffer.read.fbo);
        let att = mGL.COLOR_ATTACHMENT0;      
        let ix = Math.round(x);
        let iy = Math.round(y);      
        return readPixelsFromBuffer(mGL, att,ix,iy,1,1);

    }

    function getParams(){
        return mParams;
    }

    //
    //  return public interface 
    //    
    return { 
        drawDot:      drawDot,
        drawSegment:  drawSegment,
        pickValue:    pickValue,
        sampleValue:  sampleValue,
        getLastPick:  () => mLastPick,
        setOnPick:    (fn) => { mOnPick = fn; },
        beginStroke:  beginStroke,
        endStroke:    endStroke,
        init:         init,
        getParams:    getParams,
        getClassName: () => MY_NAME,
    };

  
} // function DrawingToolRenderer()


//
//   renderSegment(g)
//
function renderSegment(gl, blitMaker, program, canvasTrans, target, srcBuffer, brushColor,  pointA, pointB, brushRadius, brushBlur) {
  
    gl.disable(gl.BLEND);        
        
    program.bind();
    
    let ctUni = canvasTrans.getUniforms({});
    program.setUniforms(ctUni);
        
    let brushUni = {
      pointA:      pointA, 
      pointB:      pointB, 
      thickness:   brushRadius, 
      blurValue:   brushBlur, 
      color:       brushColor,
      tSource:     srcBuffer, 
    };
    
    //console.log('drawSegment brushUni:', brushUni);
    program.setUniforms(brushUni); // brush uniforms 

    blitMaker.blit(target);
    
} //  drawSegment

//
//    renderDot(gl) 
//
function renderDot(gl, blitMaker, program, canvasTrans, target, srcBuffer, brushColor,  pointA, brushRadius, brushBlur) {
  
    gl.disable(gl.BLEND);        
        
    program.bind();
    
    let ctUni = canvasTrans.getUniforms({});
    program.setUniforms(ctUni);
        
    let brushUni = {
      pointA:      pointA, 
      thickness:   brushRadius, 
      blurValue:   brushBlur, 
      color:       brushColor,
      tSource:     srcBuffer, 
    };
    
    if(false)console.log('renderDot:', pointA);
    program.setUniforms(brushUni); // brush uniforms 

    blitMaker.blit(target);
    
} // drawDot()

//
// transform array of points to fd using the transformation needed for first point
//
function pnts2fd(group, pnts){
    //if(true)console.log(`point in fd:`, res.pnt.v);    
    let ipnt = iPoint(pnts[0]);
    let res = group.toFundDomain({pnt: ipnt});
    let v = res.pnt.v;
    let trans = res.transform; // this is the transform found 
    // transform second point 
    let ipnt2 = trans.transform(iPoint(pnts[1]));
    let v2 = ipnt2.v;
    return [[v[0],v[1]],[v2[0],v2[1]]];
    
}

//
//  transform point into fundamental domain 
//
function pnt2fd(group, pnt){
    //if(true)console.log(`point in fd:`, res.pnt.v);    
    let ipnt = iPoint(pnt);
    let res = group.toFundDomain({pnt: ipnt});
    let v = res.pnt.v;
    return [v[0],v[1]];
}



export {
  DrawingToolRenderer
};
