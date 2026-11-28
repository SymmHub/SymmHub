import {
    ShaderFragments as SF,
    programBuilder,
    ColormapFragments,
} from './modules.js';

const ColormapShaderObj = {
    name: 'ColormapsFragments',
    getName: () => 'ColormapsFragments',
    'colormap': ColormapFragments.cm_fragment
};

const fragGsScreen = {
    obj: SF,
    id: 'screenShader'
};
const fragBaseVertex = {
    obj: SF,
    id: 'canvasVertexShader'
};
// the pixel's offset from the view's centre, from canvasVertexShader (the view anchor's step 1b)
const fragViewOffset = {
    obj: SF,
    id: 'viewOffset'
};
const fragComplex = {
    obj: SF,
    id: 'complex'
};
const fragUtils = {
    obj: SF,
    id: 'utils'
};
const fragDrawTexture = {
    obj: SF,
    id: 'drawTextureShader'
};
const fragIsplane = {
    obj: SF,
    id: 'isplane'
};
const fragInversiveSampler = {
    obj: SF,
    id: 'inversiveSampler'
};
const fragDrawFdSampler = {
    obj: SF,
    id: 'fundDomainSamplerShader'
};
const fragTexture = {
    obj: SF,
    id: 'texture'
};

const fragIsoMain = {obj: SF,id: 'iso_main'};
const fragIsoUtil = {obj: SF, id: 'iso_util'};
const fragGridUtil = {obj: SF, id: 'grid_util'};

const fragColormap = {
    obj: ColormapShaderObj,
    id: 'colormap'
};

const fragBufferVisColormap = {
    obj: SF,
    id: 'bufferVisColormap'
};

const fragBufferVisHeightmap = {
    obj: SF,
    id: 'bufferVisHeightmap'
};

const fragBufferVisTextured = {
    obj: SF,
    id: 'bufferVisTextured'
};

const fragBufferToScreenImage = {
    obj: SF,
    id: 'bufferToScreenImage'
};
const fragBufferToScreenImageArray = {
    obj: SF,
    id: 'bufferToScreenImageArray'
};
const fragBufferToScreenColormap = {
    obj: SF,
    id: 'bufferToScreenColormap'
};
const fragBufferToScreenTextured = {
    obj: SF,
    id: 'bufferToScreenTextured'
};
const fragBufferToScreenBumpmap = {
    obj: SF,
    id: 'bufferToScreenBumpmap'
};
const fragProjection = {
    obj: SF,
    id: 'projection'
};
const fragTexUtils = {
    obj: SF,
    id: 'texUtils'
};
// the placement of the pattern box as a Möbius map (after fragComplex, which it uses)
const fragBufferPose = {
    obj: SF,
    id: 'bufferPose'
};

const fragCopyShader = {
    obj: SF,
    id: 'copyShader'
};

let baseVertexShader = {
    frags: [fragBaseVertex],
};

const progBufferToScreenColormap = {
    name: 'BufferToScreen',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils, fragColormap, fragProjection, fragBufferToScreenColormap]
    }
};

const progBufferToScreenImage = {
    name: 'BufferToScreenImage',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils, fragProjection, fragBufferToScreenImage]
    }
};

const progBufferToScreenImageArray = {
    name: 'BufferToScreenImageArray',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragProjection, fragBufferToScreenImageArray]
    }
};

const progBufferVisColormap = {
    name: 'BufferVisColormap',
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex, fragTexUtils, fragColormap, fragBufferVisColormap]
    }
};

const progBufferVisHeightmap = {
    name: 'BufferVisHeightmap',
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex,fragTexUtils, fragBufferVisHeightmap]
    }
};

const progBufferVisTextured = {
    name: 'BufferVisTextured',
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex,fragBufferVisTextured]
    }
};

const progBufferToScreenTextured = {
    name: 'BufferToScreenTextured',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragColormap, fragProjection, fragBufferToScreenTextured]
    }
};

const progBufferToScreenBumpmap = {
    name: 'BufferToScreen',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragComplex, fragBufferPose, fragColormap, fragTexUtils,
                fragProjection, fragBufferToScreenBumpmap]
    }
};

const progDrawFdSampler = {
    name: 'DrawFDSampler',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragInversiveSampler, fragDrawFdSampler]
    }
};

const progOverlay = {
    name: 'Overlay',
    vs: baseVertexShader,
    fs: {
        frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils,
                fragProjection,
                fragIsoUtil, fragGridUtil, fragIsoMain]
    }
};

const progCopy = {
    name: 'Copy',
    vs: baseVertexShader,
    fs: {
        frags: [fragCopyShader]
    }
};

//
//  overlay items (VisualizationOverlay): one program per item kind, made of the
//  shared fragments, the shared prologue, the subgroup symmetry, the kind's
//  fragment and the shared main
//
const fragOverlayPre  = {obj: SF, id: 'overlay_pre'};
const fragOverlaySub  = {obj: SF, id: 'overlay_subgroup'};
const fragOverlayMain = {obj: SF, id: 'overlay_main'};

function overlayItemProgram(name, kindFragId){
    return {
        name: name,
        vs: baseVertexShader,
        fs: {
            frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils,
                    fragProjection, fragIsoUtil, fragGridUtil,
                    fragOverlayPre, fragOverlaySub, {obj: SF, id: kindFragId}, fragOverlayMain]
        }
    };
}

let gPrograms = {

    'bufferToScreenImage':      progBufferToScreenImage,    // used 
    'bufferToScreenImageArray': progBufferToScreenImageArray, // used
    'bufferToScreenColormap':   progBufferToScreenColormap, // used
    'bufferToScreenTextured':   progBufferToScreenTextured, // used 
    'bufferToScreenBumpmap' :   progBufferToScreenBumpmap,  // used 
    'copy':                     progCopy,
    'bufferVisColormap':        progBufferVisColormap,  // used 
    'bufferVisHieghtmap':       progBufferVisHeightmap, // used 
    'bufferVisTextured':        progBufferVisTextured,  // used 
    'overlay':                  progOverlay,            // legacy single pass overlay, unused since the overlay items
    // overlay items
    'overlayIsolines':          overlayItemProgram('OverlayIsolines',   'overlay_isolines'),
    'overlayTiling':            overlayItemProgram('OverlayTiling',     'overlay_tiling'),
    'overlayLimitset':          overlayItemProgram('OverlayLimitset',   'overlay_limitset'),
    'overlayEditing':           overlayItemProgram('OverlayEditing',    'overlay_editing'),   // the drawing tools' overlay (EditingOverlay.js)
    'overlayFundDomain':        overlayItemProgram('OverlayFundDomain', 'overlay_funddomain'),
    'overlayGenerators':        overlayItemProgram('OverlayGenerators', 'overlay_generators'),
    'overlayBuffer':            overlayItemProgram('OverlayBuffer',     'overlay_buffer'),
    'overlayWorldGrid':         overlayItemProgram('OverlayWorldGrid',  'overlay_worldgrid'),
    'overlayScreenGrid':        overlayItemProgram('OverlayScreenGrid', 'overlay_screengrid'),

};

const MYNAME = 'SymRendererPrograms';


function createProgramsInstance(){

    const pb = programBuilder(gPrograms, /* compileAll = */ false);
    let mGL = null;

    function init(gl){
        if(mGL) {
            console.error(`${MYNAME}.init() multiple calls`);
            return;
        }
        mGL = gl;
        // Lazy compilation: each program is compiled on its first getProgram() call.
    }

    function getProgram(name){
        if(!mGL) {
            console.error(`${MYNAME} getProgram(${name}) mGL is not defined`);
            return null;
        }
        return pb.getProgram(mGL, name);
    }

    function isCompiled(name){
        if(!mGL) return false;
        return pb.isCompiled(mGL, name);
    }

    function startCompile(name){
        if(!mGL) return { done: true, ok: false, program: null, cached: false };
        return pb.startCompile(mGL, name);
    }

    return {
        init:         init,
        getProgram:   getProgram,
        isCompiled:   isCompiled,
        startCompile: startCompile,
        getBuilder:   () => pb,
    }
}


//
// simngle instance of the programs 
//
let sProgramsInstance = null;

function SymRendererPrograms(){
    
   if(!sProgramsInstance)
       sProgramsInstance = createProgramsInstance();
   
    return sProgramsInstance;
}

export {
    SymRendererPrograms,
};
