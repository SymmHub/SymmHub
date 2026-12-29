export {
    VdPDuffingFragments,
} from './shaders/modules.js';

export {
    ShaderFragments,
} from '../../../../lib/shaders/shaders.js';

export {
    VDP_programs,
    vdpFragments,
} from './vdp_duffing_programs.js';

export {
    createVdPDuffingContext,
    isIndex2Group,
    estimateDomainBounds,
} from './VdPDuffingContext.js';

export {
    VdPSymmetrizationWorker,
    VDP_COLOR_MODES,
} from './VdPSymmetrizationWorker.js';

export {
    VdPDuffingWorker,
    VDP_MODELS,
    VDP_INTEGRATORS,
    VDP_REGIME_PRESETS,
    VDP_PRESET_NAMES,
} from './VdPDuffingWorker.js';

export {
    VdPDuffingInitializer,
    VDP_INIT_NOISE,
    VDP_INIT_SPIRAL,
    VDP_INIT_KINKS,
    VDP_INIT_RINGS,
    VDP_INIT_PATCHES,
    VDP_INIT_CLEAR,
    VDP_INIT_TYPES,
} from './VdPDuffingInitializer.js';

export {
    createVdPBrushTool,
} from './VdPBrushTool.js';

export {
    VDP_DEFAULT_PARAMS,
    makeVDPWorkerFactory,
    makeVDPVisualizationManager,
    runVdPDuffing,
} from './vdp_duffing_app.js';

export {
    PipelineManager,
    makePipelineManagerCreator,
    SymmetrizationWorker,
    MaskWorker,
    makeMultiComponentPatternData,
    programBuilder,
    initFragments,
    packFastFoldFloatData,
    METRIC_MODES,
    METRIC_KIND_KLEINIAN,
    foldPointWithFrameAndPerm,
    transformWithFrame,
    resolveMetricParams,
    detectHalfPlaneModel,
    buildKulkarniPinkallMetricField,
    isFoldBufferSupported,
    makeSubgroupChooser,
    createPerm24FoldState,
    MAX_COLORS_COUNT,
    swapHome,
    conjugatePermsByPlacement,
    formatPermWords,
    fieldSpecFromComplexLayers,
    fieldSpecFromBufferComponent,
    appendThumbnails,
} from '../../../../lib/symhublib/symhublib.js';

export {
    DataPacking,
    SPLANE_PLANE,
    SPLANE_SPHERE,
} from '../../../../lib/invlib/invlib.js';

export {
    buildFastFoldPlan,
    cosetsToFoldPerms,
    sidePermutations,
    cosetTableProblems,
    normalizeCosets,
} from '../../../../lib/grouplib/grouplib.js';

export {
    ParamBool,
    ParamChoice,
    ParamFloat,
    ParamInt,
    ParamString,
    ParamUiFolder,
    ParamUiRow,
    ObjectFactory,
    hexToColor,
    fa2str,
    str2fa,
    saveBufferData,
    loadBufferData,
} from '../../../../lib/uilib/uilib.js';

export {
    startSymSim,
    createSymSimVisualizationManager,
    createPipelinePanel,
    getSharedProducerRegistry,
    VisualizationField,
    VisualizationImage,
    VisualizationColormap,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
} from '../../js/modules.js';
