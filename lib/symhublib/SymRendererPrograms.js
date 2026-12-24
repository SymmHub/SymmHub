import {
    ShaderFragments as SF,
    programBuilder,
    ColormapFragments,
    isFoldBufferSupported,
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
        frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils, fragColormap, fragProjection, fragBufferToScreenTextured]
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

// the ground under the sphere view's front: the back darkened, the background under it (SphereInterior.js)
const progSphereInterior = {
    name: 'SphereInterior',
    vs: baseVertexShader,
    fs: {
        frags: [{ obj: SF, id: 'sphereInterior' }]
    }
};

// the sphere view lit: the front and back passes' copies lit and put over the background
// (SphereInterior.js light(), docs/sphere_interior_plan.md phase 2); vUv is the sphere point
const progSphereLighting = {
    name: 'SphereLighting',
    vs: baseVertexShader,
    fs: {
        frags: [{ obj: SF, id: 'sphereLighting' }]
    }
};

const GBUF_DEFINES = '#define USE_FOLD_GBUFFER 1\n';
const NO_FOLD_DEFINES = '#define NO_FOLD_CODE 1\n';

// Decoupled Fold G-Buffer variants (zero folding or projection code; read uFoldGeomBuf)
const progBufferToScreenColormapGBuf = {
    name: 'BufferToScreen',
    defines: GBUF_DEFINES,
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex, fragBufferPose, fragTexUtils, fragColormap, fragBufferToScreenColormap]
    }
};

const progBufferToScreenImageGBuf = {
    name: 'BufferToScreenImage',
    defines: GBUF_DEFINES,
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex, fragBufferPose, fragTexUtils, fragBufferToScreenImage]
    }
};

const progBufferToScreenImageArrayGBuf = {
    name: 'BufferToScreenImageArray',
    defines: GBUF_DEFINES,
    vs: baseVertexShader,
    fs: {
        frags: [fragIsplane, fragInversiveSampler, fragComplex, fragBufferPose, fragUtils, fragTexUtils, fragBufferToScreenImageArray]
    }
};

const progBufferToScreenTexturedGBuf = {
    name: 'BufferToScreenTextured',
    defines: GBUF_DEFINES,
    vs: baseVertexShader,
    fs: {
        frags: [fragUtils, fragComplex, fragBufferPose, fragTexUtils, fragBufferToScreenTextured]
    }
};

const progBufferToScreenBumpmapGBuf = {
    name: 'BufferToScreenBumpmap',
    defines: GBUF_DEFINES,
    vs: baseVertexShader,
    fs: {
        frags: [fragComplex, fragBufferPose, fragColormap, fragTexUtils, fragBufferToScreenBumpmap]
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

function overlayItemProgram(name, kindFragId, defines = ''){
    return {
        name: name,
        defines,
        vs: baseVertexShader,
        fs: {
            frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils,
                    fragProjection, fragIsoUtil, fragGridUtil,
                    fragOverlayPre, fragOverlaySub, {obj: SF, id: kindFragId}, fragOverlayMain]
        }
    };
}

// Folding overlays reading from the Fold G-Buffer (zero folding or projection code)
function overlayItemGBufProgram(name, kindFragId){
    return {
        name: name,
        defines: GBUF_DEFINES,
        vs: baseVertexShader,
        fs: {
            frags: [fragViewOffset, fragIsplane, fragUtils, fragInversiveSampler, fragComplex, fragBufferPose, fragTexUtils,
                    fragIsoUtil, fragGridUtil,
                    fragOverlayPre, fragOverlaySub, {obj: SF, id: kindFragId}, fragOverlayMain]
        }
    };
}

const gSharedPrograms = {
    'copy':                     progCopy,
    'sphereInterior':           progSphereInterior,
    'sphereLighting':           progSphereLighting,
    'bufferVisColormap':        progBufferVisColormap,  // used
    'bufferVisHieghtmap':       progBufferVisHeightmap, // used
    'bufferVisTextured':        progBufferVisTextured,  // used
    'overlay':                  progOverlay,            // legacy single pass overlay, unused since the overlay items
    // non-folding overlay items (no fold / fast-fold code needed in either mode)
    'overlayEditing':           overlayItemProgram('OverlayEditing',    'overlay_editing',    NO_FOLD_DEFINES),
    'overlayFundDomain':        overlayItemProgram('OverlayFundDomain', 'overlay_funddomain', NO_FOLD_DEFINES),
    'overlayGenerators':        overlayItemProgram('OverlayGenerators', 'overlay_generators', NO_FOLD_DEFINES),
    'overlayBuffer':            overlayItemProgram('OverlayBuffer',     'overlay_buffer',     NO_FOLD_DEFINES),
    'overlayWorldGrid':         overlayItemProgram('OverlayWorldGrid',  'overlay_worldgrid',  NO_FOLD_DEFINES),
    'overlayScreenGrid':        overlayItemProgram('OverlayScreenGrid', 'overlay_screengrid', NO_FOLD_DEFINES),
};

const gGBufPrograms = {
    ...gSharedPrograms,
    'bufferToScreenImage':      progBufferToScreenImageGBuf,
    'bufferToScreenImageArray': progBufferToScreenImageArrayGBuf,
    'bufferToScreenColormap':   progBufferToScreenColormapGBuf,
    'bufferToScreenTextured':   progBufferToScreenTexturedGBuf,
    'bufferToScreenBumpmap':    progBufferToScreenBumpmapGBuf,
    'overlayIsolines':          overlayItemGBufProgram('OverlayIsolines', 'overlay_isolines'),
    'overlayTiling':            overlayItemGBufProgram('OverlayTiling',   'overlay_tiling'),
    'overlayLimitset':          overlayItemGBufProgram('OverlayLimitset', 'overlay_limitset'),
};

const gInlinePrograms = {
    ...gSharedPrograms,
    'bufferToScreenImage':      progBufferToScreenImage,
    'bufferToScreenImageArray': progBufferToScreenImageArray,
    'bufferToScreenColormap':   progBufferToScreenColormap,
    'bufferToScreenTextured':   progBufferToScreenTextured,
    'bufferToScreenBumpmap':    progBufferToScreenBumpmap,
    'overlayIsolines':          overlayItemProgram('OverlayIsolines', 'overlay_isolines'),
    'overlayTiling':            overlayItemProgram('OverlayTiling',   'overlay_tiling'),
    'overlayLimitset':          overlayItemProgram('OverlayLimitset', 'overlay_limitset'),
};

const FOLDING_OVERLAY_PROGRAMS = new Set(['overlayTiling', 'overlayIsolines', 'overlayLimitset']);

const MYNAME = 'SymRendererPrograms';


function createProgramsInstance(){

    const pbGBuf   = programBuilder(gGBufPrograms,   /* compileAll = */ false);
    const pbInline = programBuilder(gInlinePrograms, /* compileAll = */ false);
    let mGL = null;
    let mUseGBuf = true;

    function activePB() {
        return mUseGBuf ? pbGBuf : pbInline;
    }

    function init(gl){
        if(mGL) {
            console.error(`${MYNAME}.init() multiple calls`);
            return;
        }
        mGL = gl;
        mUseGBuf = isFoldBufferSupported(gl);
        // Lazy compilation: each program is compiled on its first getProgram() call.
    }

    function getProgram(name){
        if(!mGL) {
            console.error(`${MYNAME} getProgram(${name}) mGL is not defined`);
            return null;
        }
        return activePB().getProgram(mGL, name);
    }

    function isCompiled(name){
        if(!mGL) return false;
        return activePB().isCompiled(mGL, name);
    }

    function startCompile(name){
        if(!mGL) return { done: true, ok: false, program: null, cached: false };
        return activePB().startCompile(mGL, name);
    }

    return {
        init:         init,
        getProgram:   getProgram,
        isCompiled:   isCompiled,
        startCompile: startCompile,
        getBuilder:   () => activePB(),
        usesFoldGBuffer: () => !!(mGL && mUseGBuf),
        isFoldingOverlay: (name) => FOLDING_OVERLAY_PROGRAMS.has(name),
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
