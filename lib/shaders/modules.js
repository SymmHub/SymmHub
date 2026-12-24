//
//  general shaders for simulation 
//
import {copyShader}              from './copyShader.glsl.mjs';
import {sphereInterior}          from './sphereInterior.glsl.mjs';
import {sphereLighting}          from './sphereLighting.glsl.mjs';
import {canvasVertexShader}      from './canvasVertexShader.glsl.mjs';
import {colormap}                from './colormap.glsl.mjs';
import {bufferVisColormap}       from './bufferVisColormap.glsl.mjs';
import {bufferVisTextured}       from './bufferVisTextured.glsl.mjs';
import {bufferVisHeightmap}      from './bufferVisHeightmap.glsl.mjs';
import {bufferToScreenColormap}  from './bufferToScreenColormap.glsl.mjs';
import {bufferToScreenImage}     from './bufferToScreenImage.glsl.mjs';
import {bufferToScreenImageArray} from './bufferToScreenImageArray.glsl.mjs';
import {bufferToScreenTextured}  from './bufferToScreenTextured.glsl.mjs';
import {bufferToScreenBumpmap}   from './bufferToScreenBumpmap.glsl.mjs';
import {simplexNoise}            from './simplexNoise.glsl.mjs';
import {complex}                 from './complex.glsl.mjs';
import {sdf2d}                   from './sdf2d.glsl.mjs';
import {utils}                   from './utils.glsl.mjs';
import {drawDotShader}           from './drawDotShader.glsl.mjs';
import {drawMultiDotShader}      from './drawMultiDotShader.glsl.mjs';
import {drawSegmentShader}       from './drawSegmentShader.glsl.mjs';
import {inversiveSampler}        from './inversiveSampler.glsl.mjs';
import {inversiveFrame}          from './inversiveFrame.glsl.mjs';
import {isplane}                 from './isplane.glsl.mjs';
import {symSamplerShader}        from './symSamplerShader.glsl.mjs';
import {fundDomainSamplerShader} from './fundDomainSamplerShader.glsl.mjs';
import {addNoiseShader}          from './addNoiseShader.glsl.mjs';
import {drawSymmetrySampler}     from './drawSymmetrySampler.glsl.mjs';
import {drawTextureShader}       from './drawTextureShader.glsl.mjs';
import {fundDomainShader}        from './fundDomainShader.glsl.mjs';
import {inversive}               from './inversive.glsl.mjs';
import {splatDiskShader}         from './splatDiskShader.glsl.mjs';
import {splatGaussShader}        from './splatGaussShader.glsl.mjs';
import {texture}                 from './texture.glsl.mjs';
import {projection}              from './projection_v2.glsl.mjs';
import {viewOffset}              from './viewOffset.glsl.mjs';
import {screenShader}            from './screenShader.glsl.mjs';
import {texUtils}                from './texUtils.glsl.mjs';
import {bufferPose}              from './bufferPose.glsl.mjs';
import {ISO_MAIN}                from './iso_main.glsl.mjs';
import {ISO_UTIL}                from './iso_util.glsl.mjs';
import {GRID_UTIL}                from './grid_util.glsl.mjs';
import {maskShader}               from './maskShader.glsl.mjs';
// overlay items (VisualizationOverlay): shared prologue and main, one fragment per item kind
import {OVERLAY_PRE}              from './overlay_pre.glsl.mjs';
import {OVERLAY_MAIN}             from './overlay_main.glsl.mjs';
import {OVERLAY_SUBGROUP}         from './overlay_subgroup.glsl.mjs';
// the fold into the domain of a subgroup by words of the group (overlay items, SymChaos's points)
import {SUBGROUP_FOLD}            from './subgroupFold.glsl.mjs';
import {OVERLAY_ISOLINES}         from './overlay_isolines.glsl.mjs';
import {OVERLAY_TILING}           from './overlay_tiling.glsl.mjs';
import {OVERLAY_LIMITSET}         from './overlay_limitset.glsl.mjs';
import {OVERLAY_FUNDDOMAIN}       from './overlay_funddomain.glsl.mjs';
import {OVERLAY_GENERATORS}       from './overlay_generators.glsl.mjs';
import {OVERLAY_EDITING}          from './overlay_editing.glsl.mjs';
import {OVERLAY_BUFFER}           from './overlay_buffer.glsl.mjs';
import {OVERLAY_WORLDGRID}        from './overlay_worldgrid.glsl.mjs';
import {OVERLAY_SCREENGRID}       from './overlay_screengrid.glsl.mjs';
// color symmetry (Color Images, Color Tiles): permutations of up to 24 colors, color adjustments
import {permutations24}           from './permutations24.glsl.mjs';
import {placementTransition}      from './placementTransition.glsl.mjs';
import {transitionComposite}      from './transitionComposite.glsl.mjs';
import {foldPassPlain, foldPassPerm24, foldPassSub} from './foldPass.glsl.mjs';
import {colorUtils}               from './color_utils.glsl.mjs';
import {colorImageArray}          from './colorImageArray.glsl.mjs';
import {colorImageSprites}        from './colorImageSprites.glsl.mjs';
import {colorTiles}               from './colorTiles.glsl.mjs';
// the tone mapping of a density histogram (SymChaos) and the colour picture of its cells, a cell a class
import {densityTone}              from './densityTone.glsl.mjs';
import {densityLayers, densityLayersUnpack} from './densityLayers.glsl.mjs';
import {fluidColorLayers}         from './fluidColorLayers.glsl.mjs';
import {complexColorLayers, complexPhaseTwist} from './complexColorLayers.glsl.mjs';
import {fieldFrame}               from './fieldFrame.glsl.mjs';
import {fieldSample}              from './fieldSample.glsl.mjs';
import {fieldExtract}             from './fieldExtract.glsl.mjs';
import {inkComposite}             from './inkComposite.glsl.mjs';
// the copies of a point near the paired sides of F and their weights (SymChaos smoothing)
import {smoothCopies}             from './smoothCopies.glsl.mjs';
// the map of a Euclidean group's orbifold made of an equivariant field (SymChaos's Orbifold Field)
import {orbifoldField}            from './orbifoldField.glsl.mjs';
// the map of any group's orbifold made of a field of bumps (SymChaos's Orbifold Field, bumps)
import {orbifoldBumps}            from './orbifoldBumps.glsl.mjs';
import {gridResampleShader}       from './gridResample.glsl.mjs';


const MYNAME = import.meta.url;

const ShaderFragments = {
    getName: () => {return MYNAME},
    canvasVertexShader,    
    colormap,
    bufferVisColormap,
    bufferVisTextured,
    bufferVisHeightmap,
    simplexNoise,
    complex,
    sdf2d,
    utils,
    drawDotShader,
    drawMultiDotShader,
    drawSegmentShader,
    inversiveSampler,
    inversiveFrame,
    isplane,
    symSamplerShader,
    fundDomainSamplerShader,
    addNoiseShader,
    bufferToScreenImage, 
    bufferToScreenImageArray,
    bufferToScreenColormap,
    bufferToScreenTextured,
    bufferToScreenBumpmap,
    drawSymmetrySampler,
    drawTextureShader,
    fundDomainShader,
    inversive,
    splatDiskShader,
    splatGaussShader,
    texture,
    projection, 
    viewOffset,
    screenShader,
    copyShader,
    sphereInterior,
    sphereLighting,
    texUtils,
    bufferPose,
    iso_main: ISO_MAIN,
    iso_util: ISO_UTIL,
    grid_util: GRID_UTIL,
    maskShader,
    overlay_pre:        OVERLAY_PRE,
    overlay_main:       OVERLAY_MAIN,
    overlay_subgroup:   OVERLAY_SUBGROUP,
    subgroupFold:       SUBGROUP_FOLD,
    overlay_isolines:   OVERLAY_ISOLINES,
    overlay_tiling:     OVERLAY_TILING,
    overlay_limitset:   OVERLAY_LIMITSET,
    overlay_funddomain: OVERLAY_FUNDDOMAIN,
    overlay_generators: OVERLAY_GENERATORS,
    overlay_editing:    OVERLAY_EDITING,
    overlay_buffer:     OVERLAY_BUFFER,
    overlay_worldgrid:  OVERLAY_WORLDGRID,
    overlay_screengrid: OVERLAY_SCREENGRID,
    permutations24,
    placementTransition,
    transitionComposite,
    foldPassPlain,
    foldPassPerm24,
    foldPassSub,
    colorUtils,
    colorImageArray,
    colorImageSprites,
    colorTiles,
    densityTone,
    densityLayers,
    densityLayersUnpack,
    fluidColorLayers,
    complexColorLayers,
    complexPhaseTwist,
    fieldFrame,
    fieldSample,
    fieldExtract,
    inkComposite,
    smoothCopies,
    orbifoldField,
    orbifoldBumps,
    gridResampleShader,
};

export {
  ShaderFragments
} 
