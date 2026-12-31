export {
    VisualizationOptions
} from './VisualizationOptions.js';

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
    Jama
} from '../extlib/JamaJS/JamaJS.js';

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
    pickLocalFiles,
    hasOsFiles,
    extractDroppedFiles,
    saveTextFile,
    saveTextFileAs,
    saveFile,
    saveFileAs,
    canvasToLocalFile,
    getImageSaver, 

    createVideoRecorder,
    createVideoRecorder2,
    createVideoRecorder3,

    ParamChoice,
    ParamColor,
    ParamInt,
    ParamBool,
    ParamFunc,
    ParamFloat,
    ParamGroup,
    ParamObj,
    ParamString,
    ParamCustom,
    ParamImage,
    createParamUI,
    getParamValues,
    setParamValues,
    updateParamDisplay,
    initParamValues,
    createInternalWindow,
    resetWindowLayouts,
    createDockShell,
    createToolPalette,
    createToolbox,
    createPropertyBar,
    createLayerList,
    createParamPanel,
    createParamListUndo,
    createParamValueUndo,
    createInputWatch,
    UndoStack,
    showPopupMenu,
    windowMenuItems,
    createStatsWindow,
    createFileSelectionDialog,
    createSaveAsDialog,
    createExportImageDialog,
    createFolderPickerDialog,
    createImageSelector,
    FOLDER_THUMB,
    PARENT_THUMB,
    createPresetsFilesFilter,
    createDefaultImageFilesFilter,    
    writeFile,
    supportsDirectoryPicker,
    sanitizeFileName,

    TreeNode,
    createTreeView,
    createTreeWindow,

    AnimatedPointer,
    getHashParams,
    initTheme,
    getTheme,
    getResolvedTheme,
    setTheme,
    cycleTheme,
    onThemeChange,
    themeLabel,
    getFileNameFromURL,
    getFileNameFromPath,
    getDocumentHandler, 
    getCurrentDocument,
    reorderKeys,
    showWarningBanner,
    ObjectFactory,
    ObjArray,
    ParamObjArray,
    BinaryStore,
    BinaryLoader,
    ChunkRef,
    CustomImageManager,
    createColormapEditor,
    Colormaps,
    convertPointsToIntervals,
    convertIntervalsToPoints,
    saveBufferData,
    loadBufferData,
    ColormapFragments,
    controllers,
    ParamColorStrip,
    ParamImageList,
    parseImageList,
    formatImageList,
    imageListNames,
    imageListEntry,
    imageListCosets,
    renameInImageList,
    imageListNameProblem,
    imageListEntryCosets,
    setImageListEntry,
    toggleImageListName,
    addImageListEntry,
    removeImageListEntry,
    copyNextImageListEntry,
    ParamFloatVector,
    ParamUiFolder,
    ParamUiRow,
    ParamList,
    ParamMenu,
    createPromptDialog,
    writeClipboardText,
    readClipboardText,
    imageSizeError,
    exportViewZoom,
    exportPixelScale,
    createDocumentStateStore,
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
    
    setViewport,
    BLEND_MODES,
    normalizeBlendMode,
    getActiveBlendMode,
    applyBlendMode,
    withBlendMode,
    enableBlending,
    getStandardTexTransUni,
    printBufferData, 
}
from "./webgl_utils.js";

export {
    EventDispatcher
}
from './EventDispatcher.js';

export {
    CanvasTransform
}
from './CanvasTransform.js';

// the sphere view's lights: defaults, directions, the shading's CPU twin (2026-12-06)
export {
    SPHERE_LIGHTING_DEFAULTS,
    sphereLightingFilled,
    sphereLightingState,
    sphereLightUniforms,
    shadeSphere,
    sphereLitPixel,
}
from './SphereLighting.js';

export {
    TransformMotion2D
}
from './TransformMotion2D.js';

// the kinds of steps of the view's chain of conformal transformations: the numbers the
// shaders get and the same steps on the CPU (2026-11-19, docs/conformal_transforms_plan.md)
export {
    CONFORMAL_KINDS,
    VIEW_CHAIN_MAX_STEPS,
    VIEW_CHAIN_DATA_SIZE,
    RATIONAL_MAX_POINTS,
    moebiusSteps,
    rationalStep,
    scaleStep,
    periodicStep,
    bandStep,
    plainStep,
    powerStep,
    packViewChain,
    viewChainRoom,
    rationalRoots,
}
from './conformal/ConformalKinds.js';

// the view's chain of maps on the CPU, as the shaders apply it to a pixel (2026-11-08),
// and the other way, a world point to its place on a seed's sheet (2026-11-19)
export {
    viewChainToWorld,
    viewChainToScreen,
    viewChainPath,
    viewChainHasSheets,
    viewChainScale,
    viewChainIsIdentity,
    viewChainMirrors,
    viewChainBand,
    sphereViewFrame,
    sphereViewOffset,
}
from './ViewChain.js';

// the moves of the navigator's inversive mode: Euclidean moves conjugated by an
// inversion about a pole (2026-11-11)
export {
    inversiveDrag,
    inversiveDilation,
    inversiveTurn,
    invertPoint,
    invertSplane,
    similarityMirrors,
    frameToModel,
    frameToModelTangent,
    frameMirrors,
    frameReverses,
    frameImageOfInfinity,
    frameImage,
}
from './InversiveMoves.js';

// the document view: the view saved with a document apart from the working view
// (2026-11-16, docs/document_view_plan.md)
export {
    VIEW_PARTS,
    PLACE_PARTS,
    LEGACY_ASPECT,
    cloneViewValue,
    sameViewValue,
    pickView,
    filePartValue,
    fileAspect,
    validAspect,
    fitViewZoom,
    viewStamp,
    // the frame of a document view (phase 4); frameAxes stays in DocumentView.js
    // (drawlib has one of its own)
    frameSize,
    framePoint,
    frameLocal,
    frameCorners,
    frameOutline,
    FRAME_CORNERS,
    movedFrame,
    resizedFrame,
    turnedFrame,
    normalAngle,
}
from './DocumentView.js';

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
    TODEGREE,
    normalizeAngle,
    ITransform,
    sin,
    cos,
    exp, 
    sqrt,
    atan2,

    Group,
    GroupUtils,
    writeCanvasToFile,
    AnimationControl,
    Globals,
    loadJS,
    writeBlobToFile,
    writeToJSON,
    //InversiveNavigator, 
    abs,
    add,
    sub,
    mul,
    dot, 
    cross,
    normalize,
    cDiv,
    PI,
    iGetFactorizationU4, 
    iFactorizeU4,
    cBand2Disk,
    cDisk2Band,
    cExp, 
    cLog,
    cPolar,
    cAdd,
    cMul,
    eDistance,
    eDistanceSquared,
    eLength,
    getCanvasPnt, 
    iInverseTransformU4,
    iReflectU4,
    iTransformU4,
    H4toU4,
    U4toH4,
    iDistanceU4,
    iDrawCircle, 
    iLerpU4,
    combineV,
    orthogonalize,
    SPLANE_SPHERE,
    SPLANE_PLANE,
    isPlanarTransform,
    classifyMobiusU4,
    MOBIUS_PRECISION,
    cSub,
    // the motions of the group's geometry (GeometryMotions.js), for the pattern transform tool
    mobiusApply,
    mobiusCompose,
    mobiusInverse,
    mobiusDerivative,
    mobiusToSplanes,
    canonicalChart,
    anchoredMoveTo,
    similarityAbout,
}
from '../invlib/invlib.js';


export{
    TextureManager,
    TEX_CAMERA,
} from './PatternTextures.js';

export {
    transformGroup,
    groupTransformITransform,
    transformSplane,
}
from './sym_utils.js'

export {
    PlaneNavigator
}
from './PlaneNavigator.js';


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
    transformSecondaryFrameGeometry,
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
} from './PatternTransformRenderer.js';

// the editing overlay drawn by the GPU through the view's chain (2026-11-08)
export {
    EditingOverlay,
    packGeometry,
}
from './EditingOverlay.js';

// the inside of the sphere view through the picture's holes (2026-12-06)
export {
    SphereInterior,
}
from './SphereInterior.js';

// the document view's frame on the canvas, the Orientation tool's (2026-11-16,
// docs/document_view_plan.md 3.7)
export {
    createDocumentFrame,
}
from './DocumentFrame.js';

// the group transform as a frame on the canvas, the Symmetry tool's transform handles (2026-11-12)
export {
    groupTransformMaps,
    transformFromFrame,
    frameBox,
    transformFrame,
    startFrameDrag,
    frameDragTo,
}
from './GroupTransformFrame.js';

export {
    GroupTransformTool,
}
from './GroupTransformTool.js';

// the group makers' handles on the canvas (getHandles), the Symmetry tool's group handles
export {
    GroupHandlesTool,
}
from './GroupHandlesTool.js';

// the undo steps of the symmetry's edits, on the page's stack or one of their own
export {
    createSymmetryUndo,
    symmetryUndoValue,
    describeSymmetryStep,
}
from './SymmetryUndo.js';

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

//export {
// createVideoRecorder    
//}
//from './video_recorder.js';

export {
    Textures
}
from './Textures.js';

export {
    TextureFile
}
from './TextureFile.js';

/*
export {
    SimulationFactory
}
from './simulation_factory.js';
*/

export {
    appendThumbnails 
} from './appendThumbnails.js';


// the rows of the list of conformal transformations and their factory (2026-11-19);
// ProjectionTransform.js reads the kinds as it is evaluated: they come before it
export {
    ConformalBand,
    ConformalPeriodic,
    ConformalScale,
    ConformalLox,
    ConformalExp,
    ConformalUhp,
    ConformalRational,
    ConformalPower,
    bandMapFraction,
    BAND_DEFAULTS,
    PERIODIC_DEFAULTS,
    SCALE_DEFAULTS,
    RATIONAL_DEFAULTS,
} from './conformal/ConformalMaps.js';

export {
    ConformalMapKinds,
    getConformalMapKind,
    createConformalMap,
    ConformalMapFactory,
} from './conformal/ConformalMapFactory.js';

export {
    ProjectionTransform,
    upgradeProjectionValue,
} from './ProjectionTransform.js';

export {
    SymRendererUpgradeData
} from './SymRendererUpgradeData.js'

export {
    upgradeData as VisualizationManagerUpgradeData,
    checkLayerNames as VisualizationManagerCheckLayerNames,
    defaultUpgradeMapping as VisualizationManagerDefaultUpgradeMapping,
    upgradeData,
    checkLayerNames,
    defaultUpgradeMapping,
} from './VisualizationManagerUpgradeData.js'

export {
    createDocumentManager
} from './SymDocumentManager.js'

export {
    createSymRendererConfig
} from './SymRendererConfig.js'

export {
    createSymRendererScripting
} from './SymRendererScripting.js'

// the look of SymRenderer's UI by name: icons, images, cursors, labels
// (docs/symrenderer_refactor_plan.md)
export {
    DEFAULT_SKIN,
    mergeSkin,
} from './ui/SymRendererSkin.js'

// SymRenderer's own tools, working through its host (docs/symrenderer_refactor_plan.md)
export {
    OrientationTool,
} from './tools/OrientationTool.js'

export {
    SymmetryTool,
} from './tools/SymmetryTool.js'

export {
    PatternBoxTool,
} from './tools/PatternBoxTool.js'

export {
    DrawTool,
    PickTool,
} from './tools/PaintTools.js'

// the parts the UI builders are put together from, and the builders
// (docs/symrenderer_refactor_plan.md phase 4)
export {
    createCanvasWindow,
} from './ui/parts/CanvasWindow.js'

export {
    createSettingsWindow,
} from './ui/parts/SettingsWindow.js'

export {
    createGlobalOptionsWindow,
} from './ui/parts/GlobalOptionsWindow.js'

export {
    createDocumentWindows,
} from './ui/parts/DocumentWindows.js'

export {
    showCommandMenu,
    fileMenuItems,
    exportMenuItems,
    windowsMenuItems,
    listenContextMenu,
} from './ui/parts/Menus.js'

export {
    createToolboxPart,
} from './ui/parts/ToolboxPart.js'


export {
    createToolWindows,
} from './ui/parts/ToolWindows.js'

export {
    createTopBarPart,
} from './ui/parts/TopBarPart.js'

export {
    showAboutDialog,
    ensureAboutStyles,
    resolveAppInfo,
    formatDiagnosticsReport,
} from './ui/parts/AboutDialog.js'

export {
    createStatusBarPart,
} from './ui/parts/StatusBarPart.js'

export {
    addOwnTools,
} from './ui/parts/OwnTools.js'

export {
    addPanels,
} from './ui/parts/Panels.js'

export {
    StudioUI,
} from './ui/StudioUI.js'

export {
    SimpleUI,
} from './ui/SimpleUI.js'

export {
    pickUI,
} from './ui/pickUI.js'

export {
    APP_CATALOG,
} from './ui/AppCatalog.js'

// the panels a UI builder or a page adds (docs/symrenderer_refactor_plan.md phase 5)
export {
    TimingPanel,
} from './panels/TimingPanel.js'

export {
    createProducersPanel,
} from './panels/ProducersPanel.js'

export {
    openImportDialog,
    downloadExportSnippet,
    copyExportSnippet,
} from './panels/ImportDialog.js'

export {
    DataPlotPanel,
} from './panels/DataPlotPanel.js'

export {
    createPipelinePanel,
    pipelineNodes,
    pipelineListIndex,
} from './panels/PipelinePanel.js'

export {
    TRANSFORM_TYPES,
    analyzeTransformH4,
    getMatrixH4,
    getReflectionMatrixH4,
    makeTransformClassificationU4,
} from './TransformUtils.js';

export {
    FixedPointsTransform,
    closeGroupTransformsWindow,
} from './FixedPointsTransform.js';

export {
    SymRendererPrograms
} from './SymRendererPrograms.js';

// the unified subgroup chooser (grouplib/SubgroupChooser.js), shared by overlays, SymChaos and colour layers
export {
    makeSubgroupChooser,
    normalizeCosets,
    SUBGROUP_SELECT,
    SUBGROUP_MAX_MAX_INDEX,
} from '../grouplib/grouplib.js';

export {
    makeOverlaySymmetry,
    makeSymmetryConfig,
} from './overlays/OverlaySymmetry.js';


export {
    makeOverlayItem,
    cloneConfig,
} from './overlays/OverlayItem.js';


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
    OverlayItemFactory,
    OverlayItemKinds,
    createOverlayItem,
    getOverlayItemKind,
} from './overlays/OverlayItemFactory.js';

export {
    upgradeOverlayParams,
    isLegacyOverlay,
    legacyToItemParams,
    LEGACY_ORDER,
    LEGACY_CLASS,
    LEGACY_DEFAULTS,
} from './VisualizationOverlayUpgradeData.js';

export {
   VisualizationOverlay,
   makeDefaultOverlayItems,
} from './VisualizationOverlay.js';

export {
    VisualizationImage,
} from './VisualizationImage.js';

export {
    VisualizationManager
} from './VisualizationManager.js';

export {
    createVisualizationLayersWindow
} from './VisualizationLayersWindow.js';

export {
    createSymmetryWindow
} from './SymmetryWindow.js';

// the undo steps of the edits of the list of conformal transformations
export {
    createTransformsUndo,
} from './TransformsUndo.js';

// a conformal transformation's own handles and marks on the canvas, through the view's chain cut at its row
export {
    createTransformHandles,
} from './TransformHandles.js';

// the list of conformal transformations in a window of its own (2026-11-19)
export {
    createTransformsWindow,
    transformsNodes,
} from './TransformsWindow.js';

export {
    VisualizationLayerFactory,
    makeDefaultLayers,
} from './VisualizationLayerFactory.js';

export {
    ImageLayerFactory,
    ImageLayerUpgradeMapping,
} from './ImageLayerFactory.js';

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
    MaskRectangle,
} from './MaskRectangle.js';

export {
    MaskCircle,
} from './MaskCircle.js';

export {
    MaskTruchet,
} from './MaskTruchet.js';

export {
    MaskHexagon,
} from './MaskHexagon.js';

export {
    MaskTriangle,
} from './MaskTriangle.js';

export {
    MaskWorker,
} from './MaskWorker.js';


export {
    VisualizationColormap,
    computeDataSourceRange,
} from './VisualizationColormap.js';

export {
    VisualizationBumpmap
} from './VisualizationBumpmap.js';

export {
    VisualizationTexmap
} from './VisualizationTexmap.js';


export {
    InterpolationNames,
    getInterpolationId
} from './interpolation.js';

export {
    TestWriter
} from './TestWriting.js';

export {
    asyncTracker
} from './AsyncTracker.js';

export {
    exportImage
} from './exportImage.js';
export {
    createTiffBlob
} from './tiff_util.js';


export {
    createScriptAPI,
    createScriptEvents,
} from './ScriptAPI.js';

export {
    makePatternData,
} from './PatternData.js';

// color symmetry layers (Color Images, Color Tiles) and their parts; last, so
// that what they use at module level is evaluated before them
export {
    composePerms,
    invertPerm,
    permutationsToStr,
    invertPermStr,
    cosetsToFoldPerms,
    foldPermsStr,
    foldPermsToCosets,
    wordToPerm,
    sidePermutations,
    strToPermutations,
    Subgroups,
    getGroupGeometry,
    getDomainBounds,
    findPlacementTargets,
    pickDefaultTarget,
    evaluateTrajectory,
    sampleTrajectoryPoints,
    evaluateSweepSplane,
} from '../grouplib/grouplib.js';

// the Dirichlet domain of the group as an operation on it, and its tool
export {
    parseWords,
    wordsToString,
    compactWord,
    normalizeWord,
    dirichletBase,
    dirichletSide,
    makeDirichletGroup,
    dirichletImages,
    dirichletCellAt,
    dirichletCell,
    checkDirichletDomain,
    sideArcPoint,
    sideArcContains,
    groupToData,
    DEFAULT_SEARCH_SECONDS,
    startDirichletSearch,
    prepareDirichletSearch,
} from '../grouplib/grouplib.js';

export {
    DirichletDomainTool
} from './DirichletDomainTool.js';

export {
    MAX_COLORS_COUNT,
    MAX_PERM_COUNT,
    packPerm,
    packSidePerms,
    transToPackedPerms,
} from './PermutationPacking.js';

export {
    createPerm24FoldState,
} from './Perm24FoldState.js';

export {
    adjustColorHSL,
    adjustColorRGB,
    adjustColorRGB_OKLCH,
    rgbToHsl,
    hslToRgb,
    rgbToHex,
    hexToRgb,
} from './color_utils.js';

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
    ColorSymPrograms
} from './ColorSymPrograms.js';

export {
    VisualizationColorSym
} from './VisualizationColorSym.js';

export {
    VisualizationColorTiles
} from './VisualizationColorTiles.js';

export {
    RELEASE_ID,
} from './BuildInfo.js';

export {
    createLoadingProgress,
} from './LoadingProgress.js';

export {
    QUALITY_MODES,
    TIER_BUDGETS,
    collectWebGLInfo,
    detectDeviceTier,
    computeLiveRenderScale,
    createAdaptiveScaler,
} from './RenderQuality.js';

// subgroup domains and generator elements, for the symmetry and generators overlays
export {
    compareSubgroupNames,
    tableUpTo,
    makeGroupTables,
    NO_TABLE,
    buildSubgroupDomain,
    packSubgroupDomainToSampler,
    subgroupDomainTable,
    makeViewAnchor,
    mirrorsToMap,
    composeMaps,
    mapSize,
    centredViewMap,
    viewDisk,
    bandViewFrame,
    generatorElements,
    subgroupGeneratorElements,
    packGeneratorElementsToSampler,
    domainBox,
    groupWalls,
    localGeometry,
    groupGeometry,
    maximalDiskFinder,
    groupModelAbsolute,
    groupDomainBase,
    FAST_MODE_NONE,
    FAST_MODE_EUCLIDEAN_2D,
    FAST_MODE_EUCLIDEAN_1D,
    FAST_MODE_SPHERICAL_ELLIPTIC,
    FAST_MODE_KLEINIAN_CYCLIC,
    FAST_MODE_HYPERBOLIC_RING,
    FAST_MODE_KLEINIAN_HYBRID,
    AXIS_NONE,
    AXIS_ELLIPTIC,
    AXIS_LOXODROMIC,
    AXIS_PARABOLIC,
    AXIS_TRANSLATION,
    buildFastFoldPlan,
    hasCachedFastFoldPlan,
    standardFoldPoint,
    fastFoldPoint,
    fastFoldToITransform,
    foldWordPerm,
    permPower,
} from '../grouplib/grouplib.js';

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
} from './ColorSymHelpers.js';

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
} from './InkCompositor.js';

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
} from './FieldSpec.js';

export {
    createSymFieldRenderer,
    createDummyFoldTexHelper,
    SymFieldPrograms,
    FIELD_SCALAR_MAP_PROGRAM,
    FIELD_VEC2_FLOW_PROGRAM,
} from './SymFieldRenderer.js';

export {
    updateImageArrayTexture,
    getCachedCrownRevTrans,
    crownDirTransforms,
} from './ImageArrayHelpers.js';

export {
    VisualizationField,
} from './VisualizationField.js';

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
} from './ChannelColormaps.js';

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
} from './DensityLayers.js';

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
} from './FluidColorLayers.js';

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
} from './ComplexColorLayers.js';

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
} from './ComponentRef.js';

export {
    PRODUCER_EVENTS,
    normalizeProducer,
    createMissingProducerStub,
} from './PatternProducer.js';

export {
    PATTERN_PRODUCER_CATALOG,
} from './PatternProducerCatalog.js';

export {
    createPatternProducerRegistry,
    getSharedProducerRegistry,
} from './PatternProducerRegistry.js';

export {
    createPatternManager,
} from './PatternManager.js';

export {
    inferLayerProducerId,
    stripProducerFromImageList,
    hasCrossProducerMix,
    resolveLayerSource,
    getProducerChoices,
} from './LayerSourceBinding.js';

export {
    UNIFIED_UPGRADE_MAPPING,
    createUnifiedLayerFactory,
    UnifiedLayerFactory,
} from './UnifiedLayerFactory.js';

export {
    PRESET_LIBRARY_CATALOG,
} from './PresetLibraryCatalog.js';

export {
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
    buildDocumentPropertiesSections,
} from './DocumentImport.js';
