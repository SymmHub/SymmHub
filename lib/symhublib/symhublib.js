export {
    GUI as DatGUI
}
from "../datgui/datgui.js";

export {
    createProgramInfoFromProgram
}
from "../extlib/twgl-full.module.js";

import * as TW from '../extlib/twgl-full.module.js';
export {
    TW
}

export {
    ParamChoice,
    ParamColor,
    ParamInt,
    ParamBool,
    ParamFunc,
    ParamFloat,
    ParamGroup,
    ParamObj,
    ParamObjArray,
    ParamCustom,
    createParamUI,
    getParamValues,
    setParamValues,
    updateParamDisplay,
    createInternalWindow,
    createImageSelector,
    createPresetsFilesFilter,
    createDefaultImageFilesFilter,    
    getDocumentHandler,
    getCurrentDocument,
    writeFile,
    Obj,
    ObjArray,
    BinaryStore,
    BinaryLoader,
    ChunkRef,
    createColormapEditor,

}
from '../uilib/uilib.js';

export {
    ShaderFragments
}
from '../shaders/shaders.js';

export {
    $,
    hashCode,
    scaleByPixelRatio,
    getPixelRatio,
    getTextureScale,
    wrap,
    normalizeColor,
    HSVtoRGB,
    generateColor,
    correctDeltaX,
    correctDeltaY,
    updatePointerDownData,
    updatePointerUpData,
    updatePointerMoveData,
    correctRadius,
    resizeCanvas,
    normalizeTexture,
    clamp01,
    downloadURI,
    textureToCanvas,
    isDefined,
    isFunction,
    getParam,
    hexToColor,
    premultColorArray,
    hexColorToArray,
    hexToPremult,
    pointerPrototype,
    iArrayToString,
    fa2s,
    a2s,
    date2s,
    distance,
    distanceSquared,
    lerp_arrays,
    lerp,
    rotateXY,
    getTime,
    fa2str,
    str2fa,
    fa2stra,
    
    getSquareThumbnailCanvas,    

    openFile,
    saveTextFile,
    saveTextFileAs,
    saveFile,
    saveFileAs,
    canvasToLocalFile,
    getImageSaver, 

    createVideoRecorder,
    createVideoRecorder2,
    createVideoRecorder3,
    
}
from '../uilib/uilib.js';

export {
    getWebGLContext,
    getResolution,
    framebufferToTextureData,
    createProgram,
    compileShader,
    addLineNumbersWithError,
    getUniforms,
    initBlit,
    blit,
    blitVP,
    createTextureAsync,
    Material,
    Program,
    resizeDoubleFBO,
    resizeFBO,
    createDoubleFBO,
    createFBO,
    compileShaders,
    buildPrograms,
    makePrograms,
    ST_NONE,
    ST_VERT,
    ST_FRAG,
    getBlitMaker,
    getFileFetcher,
    buildProgram,
    buildProgramsArray,

    points2texture,
    printBufferData, 
    setViewport,
    BLEND_MODES,
    normalizeBlendMode,
    getActiveBlendMode,
    applyBlendMode,
    withBlendMode,
    enableBlending,
    
} from "./webgl_utils.js";


export {
    EventDispatcher
}
from './EventDispatcher.js';

export {
    CanvasTransform
}
from './CanvasTransform.js';

export {
    TransformMotion2D
}
from './TransformMotion2D.js';

// the view's chain of maps on the CPU, as the shaders apply it to a pixel (2026-11-08)
export {
    viewChainToWorld,
    viewChainToScreen,
    viewChainScale,
    viewChainIsIdentity,
    viewChainMirrors,
    viewChainBand,
}
from './ViewChain.js';

// the kinds of steps of the view's chain of conformal transformations (2026-11-19)
export {
    CONFORMAL_KINDS,
    packViewChain,
}
from './conformal/ConformalKinds.js';

// the placement of the pattern box as a Möbius map (2026-11-08)
export {
    poseBend,
    poseIsSimilarity,
    poseMatrix,
    poseConfig,
    poseToWorld,
    poseToPattern,
    poseBendUniform,
    poseKey,
    poseInverseTransform,
    poseBoxOutline,
}
from './PatternPose.js';

export {
    iPlane,
    iSphere,
    iPoint,
    splaneToString,
    iDrawSplane,
    iPackDomain,
    iPackRefCount,
    iPackTransforms,
    DataPacking,
    TORADIANS,
    ITransform,
    sin,
    cos,
    sqrt,
    GroupUtils,
    writeCanvasToFile,
    AnimationControl,
    Globals,
    loadJS,
    writeBlobToFile,
    writeToJSON,
    add,
    mul,
    dot, 
    cross,
    cDiv,
    PI,
    cBand2Disk,
}
from '../invlib/invlib.js';

export{
 PatternTextures,
    TextureManager,
    TEX_CAMERA,
} from './PatternTextures.js' // this is a plug back to the older version of these/

export {
    transformGroup,
}
from './sym_utils.js'

export {
    DirichletDomainTool,
} from './modules.js';

// the UI builders of SymRenderer (options.ui)
export {
    StudioUI,
    SimpleUI,
    pickUI,
    APP_CATALOG,
    collectWebGLInfo,
    detectDeviceTier,
} from './modules.js';

// the panels of SymRenderer's UI (uiOptions.panels)
export {
    TimingPanel,
    DataPlotPanel,
    createPipelinePanel,
    pipelineNodes,
    pipelineListIndex,
} from './modules.js';

export {
    PlaneNavigator
}
from './PlaneNavigator.js';

export {
    InversiveNavigator, 
}
from './InversiveNavigator.js';



export {
    Colormaps
}
from '../uilib/uilib.js';

export {
    PointerAnimator
}
from './PointerAnimator.js';

export {
    BoxTransform
}
from './BoxTransform.js';

export {
    drawGridAndRuler,
    getRulerStep, 
}
from './GridAndRuler.js';
/*
export {
    gs_uniformUV,
    drawFDSampler,
    drawGsDot,
    drawGsSegment,
    drawGsBrush,
    drawSpot,
    drawGrayScottImage2,
    drawGrayScottImage,
    drawTexture,
}
from './gs_util.js';
*/
export {
    DrawingToolRenderer
}
from './DrawingToolRenderer.js';

export {
    DrawingToolHandler
}
from './DrawingToolHandler.js';

export {
    PatternTransformHandler
}
from './PatternTransformHandler.js';

// the editing overlay's geometry builders, shared by the tools and the drawing editor (2026-11-08)
export {
    newGeometry,
    mergeGeometry,
    cssColor,
    transformFrameGeometry,
    transformCornersGeometry,
    transformSquaresGeometry,
    transformPivotGeometry,
    transformBoxGeometry,
    discGeometry,
    splaneTrace,
    splaneGeometry,
}
from './OverlayGeometry.js';

export {
    PatternTransformRenderer,
    drawTransformFrame,
    drawTransformPivot,
    drawTransformCorners,
    drawTransformSquares,
} from './PatternTransformRenderer.js';

// the editing overlay drawn by the GPU through the view's chain (2026-11-08)
export {
    EditingOverlay,
    packGeometry,
}
from './EditingOverlay.js';

export {
    CrownCalculator
} from './CrownCalculator.js';

export {
    FrameTiming
} from './FrameTiming.js';


export {
    createDataPlot,
    makeSamplePlotData
}
from './DataPlot.js';

export {
    testReadPixels,
    readPixelsFromBuffer
}
from './readPixels.js';

export {
    fetchTextFiles,
    fetchTextFilesCached,
    fetchTextFragments,
    buildProgramsCached,
    initFragments,
    programBuilder,
    compileProgramsAsync,
    getShaderErrors,
    startProgramCompile,
    isProgramJobReady,
    finalizeProgramJob,
    isProgramCached,

}
from './program_loader.js';

export {
    CanvasSize
}
from './CanvasSize.js';

export {
    Textures
}
from './Textures.js';

export {
    TextureFile,
    flattenTextureTree,
    getTextureCategories,
    filterTextureEntries,
}
from './TextureFile.js';

export {
    SimulationFactory
}
from './simulation_factory.js';

export {
    SymRenderer
}
from './SymRenderer.js';

export {
    parseImageList,
    formatImageList,
    imageListNames,
    imageListEntry,
    imageListCosets,
    renameInImageList,
    imageListNameProblem,
} from '../uilib/uilib.js';

export {
    VisualizationManager
} from './VisualizationManager.js';

export {
    ImageLayerFactory,
    ImageLayerUpgradeMapping,
} from './ImageLayerFactory.js';

export {
    VisualizationOverlay,
    makeDefaultOverlayItems,
} from './VisualizationOverlay.js';

export {
    makeOverlayItem,
} from './overlays/OverlayItem.js';

export {
    OverlayItemFactory,
    OverlayItemKinds,
    createOverlayItem,
    getOverlayItemKind,
} from './overlays/OverlayItemFactory.js';

export { OverlayFundDomain } from './overlays/OverlayFundDomain.js';
export { OverlayGenerators } from './overlays/OverlayGenerators.js';
export { OverlayTiling }     from './overlays/OverlayTiling.js';
export { OverlayIsolines }   from './overlays/OverlayIsolines.js';
export { OverlayLimitset }   from './overlays/OverlayLimitset.js';
export { OverlayBuffer }     from './overlays/OverlayBuffer.js';
export { OverlayWorldGrid }  from './overlays/OverlayWorldGrid.js';
export { OverlayScreenGrid } from './overlays/OverlayScreenGrid.js';
export { OverlayRuler }      from './overlays/OverlayRuler.js';

export {
    VisualizationColormap,
    computeDataSourceRange,
} from './VisualizationColormap.js';

export {
    VisualizationTexmap,
} from './VisualizationTexmap.js';

export {
    VisualizationBumpmap,
} from './VisualizationBumpmap.js';

export {
    VisualizationLayerFactory,
    makeDefaultLayers,
} from './VisualizationLayerFactory.js';

export {
    VisualizationImage,
} from './VisualizationImage.js';



export {
    appendThumbnails,
    appendThumbnails2,
    makeSamplesArray,
} from './appendThumbnails.js';

export {
    InterpolationNames,
    getInterpolationId    
} from './interpolation.js';

export {
    makePatternData,
    makeMultiComponentPatternData,
} from './PatternData.js';

export {
    VisualizationOptions,
} from './VisualizationOptions.js';

export {
    SymRendererPrograms,
} from './SymRendererPrograms.js';

export {
    composePerms,
    invertPerm,
    permutationsToStr,
    invertPermStr,
    cosetsToFoldPerms,
    foldPermsStr,
    foldPermsToCosets,
    wordToPerm,
    strToPermutations,
    Subgroups,
} from '../grouplib/grouplib.js';

export {
    packPerm,
    MAX_COLORS_COUNT,
    transToPackedPerms,
} from './PermutationPacking.js';

export {
    createPerm24FoldState,
} from './Perm24FoldState.js';

export {
    Palettes
} from './Palettes.js';

export {
    ColorTiles
} from './ColorTiles.js';

export {
    computeSignedDistanceField,
    uploadSdfTexture,
    createDummySdfTexture,
} from './ShapeSdf.js';

export {
    ColorTransition,
    evaluateCustomSplane,
    evaluateAnalyticalSdf,
    evaluateDocSdf,
    sdRoundedBox2D,
    sdEllipse2D,
    sdRegularPolygon2D,
    TRANS_FIELD_IDENTITY,
    TRANS_FIELD_SPHERE,
    TRANS_FIELD_PLANE,
    TRANS_FIELD_BOX,
    TRANS_FIELD_ELLIPSE,
    TRANS_FIELD_POLYGON,
    TRANS_FIELD_DOMAIN,
    TRANS_FIELD_TEX_2D,
    TRANS_FIELD_SPRITE_SELF,
} from './ColorTransition.js';

export {
    VisualizationColorSym
} from './VisualizationColorSym.js';

export {
    VisualizationColorTiles
} from './VisualizationColorTiles.js';

export {
    createLoadingProgress,
} from './LoadingProgress.js';

export {
    PipelineManager,
    makePipelineManagerCreator,
    GRID_SIZES,
    MAX_BUFFER_UNDO,
} from './PipelineManager.js';

export {
    SymmetrizationWorker,
} from './SymmetrizationWorker.js';

export {
    MaskWorker,
} from './MaskWorker.js';

export {
    packFastFoldFloatData,
    packPermCycle,
    evalPackedPermCycle,
    packFastFoldPerms,
    packSubgroupFastPerms,
    createFastPermTexture,
    uploadFastPermTexture,
    FAST_FOLD_GROUPS,
    FAST_FOLD_GROUP_ID,
    fastFoldModeGroup,
} from './FastFoldPacking.js';

export {
    ColorSymPrograms,
} from './ColorSymPrograms.js';

export {
    METRIC_MODES,
    METRIC_KIND_EUCLIDEAN,
    METRIC_KIND_HYPERBOLIC,
    METRIC_KIND_SPHERICAL,
    METRIC_KIND_HALFPLANE,
    METRIC_KIND_KLEINIAN,
    detectHalfPlaneModel,
    evalKulkarniPinkallMu,
    buildKulkarniPinkallMetricField,
    identityFrame2D,
    detFrame2D,
    pushforwardVector,
    pullbackVector,
    reflectFrame2D,
    transformWithFrame,
    foldPointWithFrame,
    foldPointWithFrameAndPerm,
    resolveMetricParams,
    evalConformalMetric,
    geodesicRotateVelocity,
} from './OrbifoldFrame.js';

export {
    sampleFundamentalDomain,
    analyzeGridPose,
    optimizeGridPose,
    recommendGridResolution,
    scaleWorkersForGridResize,
    poseResampleMatrix,
    posesMatch,
    formatGridStats,
} from './GridPoseOptimizer.js';

export {
    FoldPrograms,
    foldProgramName,
    foldProgramSpec,
    resolveFoldModeGroup,
    isFoldBufferSupported,
    getFoldBuffer,
    isFastFoldModeDisabled,
    getFastFoldDiagnostics,
    resetFastFoldDiagnostics,
} from './FoldBuffer.js';

// the choice of a subgroup of the group drawn (the overlay items' symmetry, SymChaos's colour symmetry)
export {
    makeSubgroupChooser,
    normalizeCosets,
    SUBGROUP_SELECT,
    SUBGROUP_MAX_MAX_INDEX,
} from './modules.js';

// pure shared helpers for color-group permutations, masks, palettes, and paper RGBA
export {
    defaultLayerColors,
    placementOfIndex,
    swapHome,
    conjugatePermsByPlacement,
    formatPermWords,
    rgbFloatToHex,
    parseHexRGBA,
    parsePaperColor,
    normalizePaperRGBA,
    normalizeColorMask,
    computeLayerAlphas,
    packLayerColorsFlat,
} from './modules.js';

export {
    INK_LIGHT,
    INK_MIX,
    INK_PRINT,
    INK_TONE,
    INK_MODES,
    INK_ALL_MODES,
    INK_SPACE_SRGB,
    INK_SPACE_GAMMA,
    INK_COV_UNION,
    INK_COV_DENSITY,
    INK_LIGHT_SHOULDER,
    INK_LIGHT_LINEAR,
    inkModeId,
    densityToUnifiedInkId,
    inkDensityCoverage,
    inkCommonUniforms,
    inkCompositeCPU,
} from './modules.js';

export {
    FIELD_KINDS,
    FIELD_PACKINGS,
    FIELD_ACTION_TYPES,
    FIELD_SOURCE_NAMES,
    FIELD_SOURCE_VALUES,
    fieldSourceId,
    fieldSourceOptionsForKind,
    resolveFieldTexture,
    normalizeFieldSpec,
    fieldSpecFromDensityLayers,
    fieldSpecFromFluidLayers,
    fieldSpecFromComplexLayers,
    fieldSpecFromBufferComponent,
    resolveFieldSpecsFromPatternData,
    computeFieldRange,
} from './modules.js';

export {
    createSymFieldRenderer,
    createDummyFoldTexHelper,
    SymFieldPrograms,
    FIELD_SCALAR_MAP_PROGRAM,
    FIELD_VEC2_FLOW_PROGRAM,
} from './modules.js';

export {
    updateImageArrayTexture,
    getCachedCrownRevTrans,
    crownDirTransforms,
} from './modules.js';

export {
    VisualizationField,
} from './modules.js';

export {
    CM_HUE_OKLCH,
    CM_HUE_RGB,
    CM_HUE_HSL,
    CM_HUE_SPACES,
    LAYER_COLORING_PALETTE,
    LAYER_COLORING_COLORMAP,
    LAYER_COLORINGS,
    DENSITY_LAYER_COLORINGS,
    rotateColorRGB,
    rotateColor,
    channelHueAngle,
    buildRotatedColormaps,
    colormapCssGradient,
    channelColormapUniforms,
    evalColormapCPU,
    channelColormapCompositeCPU,
    createChannelColormapCache,
} from './modules.js';

// the colour picture of a density pattern with a cell for each class (SymChaos's colour symmetry)
export {
    createDensityLayers,
    DensityLayersPrograms,
    densityLayersUniforms,
    densityLayerAlphas,
    densityLayersProblem,
    densityToneUniforms,
    layerSidePerms,
    layerPlacement,
    layerCellsRead,
    DENSITY_COLORINGS,
    DENSITY_COLORING_PALETTE,
    DENSITY_COLORING_HUE_SHIFT,
    DENSITY_LAYERS_PROGRAM,
    DENSITY_LAYERS_CM_PROGRAM,
    densityInksId,
    densityPaper,
    densityCoverage,
    densityToneColor,
    densityInkColor,
    DENSITY_INKS,
    DENSITY_INKS_OFF,
    DENSITY_INKS_MIX,
    DENSITY_INKS_PRINT,
    DENSITY_INKS_LIGHT,
    DENSITY_PAPER_DEFAULT,
} from './modules.js';

// separated subgroup colour-symmetric fluid dye layers (SymSim Navier-Stokes Phase 6A)
export {
    createFluidColorLayers,
    FluidColorLayersPrograms,
    fluidColorLayersUniforms,
    fluidColorLayerAlphas,
    fluidColorCompositeCPU,
    fluidInkModeId,
    fluidPlacementOf,
    fluidPaperRGBA,
    FLUID_INK_LIGHT,
    FLUID_INK_MIX,
    FLUID_INK_PRINT,
    FLUID_INK_MODES,
    FLUID_COLOR_LAYERS_PROGRAM,
    FLUID_COLOR_LAYERS_CM_PROGRAM,
} from './modules.js';

// separated subgroup colour-symmetric complex wave layers (SymSim Ginzburg-Landau)
export {
    createComplexColorLayers,
    ComplexColorLayersPrograms,
    complexColorLayersUniforms,
    complexColorCompositeCPU,
    complexWaveModeId,
    COMPLEX_WAVE_CREST,
    COMPLEX_WAVE_BANDS,
    COMPLEX_WAVE_AMPLITUDE,
    COMPLEX_WAVE_PHASE_SHADED,
    COMPLEX_WAVE_MODES,
    COMPLEX_COLOR_LAYERS_PROGRAM,
    COMPLEX_COLOR_LAYERS_CM_PROGRAM,
    COMPLEX_PHASE_TWIST_PROGRAM,
    COMPLEX_PHASE_TWIST_CM_PROGRAM,
} from './modules.js';

export {
    COMPONENT_REF_SEP,
    isQualifiedRef,
    formatComponentRef,
    parseComponentRef,
    producerIdProblem,
    stripProducerPrefix,
    renameProducerInRef,
    renameComponentInRef,
    renameProducerInImageList,
    renameComponentInImageList,
    extractProducersFromImageList,
    prefixComponentTree,
    resolveComponentRef,
    PRODUCER_EVENTS,
    normalizeProducer,
    createMissingProducerStub,
    PATTERN_PRODUCER_CATALOG,
    createPatternProducerRegistry,
    getSharedProducerRegistry,
    createPatternManager,
    inferLayerProducerId,
    stripProducerFromImageList,
    hasCrossProducerMix,
    resolveLayerSource,
    getProducerChoices,
    UNIFIED_UPGRADE_MAPPING,
    createUnifiedLayerFactory,
    UnifiedLayerFactory,
    PRESET_LIBRARY_CATALOG,
    posesDiffer,
    isProducerIndependentLayer,
    sanitizeProducerId,
    parseImportSource,
    computeImportPlan,
    executeImport,
    buildExportSnippet,
    readFilesAsImportSource,
    readHandlesAsImportSource,
    loadPresetPackEntries,
    fetchPresetImportSource,
    createProducersPanel,
    openImportDialog,
    downloadExportSnippet,
    copyExportSnippet,
} from './modules.js';
