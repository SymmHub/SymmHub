export {
    ParamFloat,
    ParamFunc,
    ParamInt,
    ParamBool,
    ParamObj,
    ParamGroup,
    ParamChoice,
    ParamString,
    ParamColor,
    ParamUiFolder,
    ParamUiRow,
    ParamColorStrip,
    UndoStack,
    createParamValueUndo,
    getParamValues,
    setParamValues,
    getParam,
    getHashParams,
    ObjectFactory,
    createParamUI,
    createInternalWindow,
    showPopupMenu,
} from '../../../lib/uilib/uilib.js';

export {
    SPLANE_PLANE,
    SPLANE_SPHERE,
    iPoint,
    TORADIANS,
    TODEGREE,
    cDiv,
    cMul,
    cSub,
    cAdd,
    cPolar,
    cAbs,
    cAbs2,
    cArg,
    cLog,
    cExp,
    cPow,
    conj,
    mul,
    DataPacking,
} from '../../../lib/invlib/invlib.js';

export {
    ShaderFragments as LibShaders,
} from '../../../lib/shaders/shaders.js';

export {
    DatGUI,
    EventDispatcher,
    InversiveNavigator,
    SymRenderer,
    ClassicUI,
    StudioUI,
    WorkspaceUI,
    SimpleUI,
    pickUI,
    VisualizationManager,
    VisualizationOverlay,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorSym,
    VisualizationColorTiles,
    OverlayIsolines,
    OverlayWorldGrid,
    OverlayScreenGrid,
    ImageLayerFactory,
    ImageLayerUpgradeMapping,
    createUnifiedLayerFactory,
    UNIFIED_UPGRADE_MAPPING,
    getSharedProducerRegistry,
    createDoubleFBO,
    createFBO,
    buildProgramsCached,
    programBuilder,
    makeSamplesArray,
    readPixelsFromBuffer,
    printBufferData,
    makePatternData,
    collectWebGLInfo,
    detectDeviceTier,
    densityToneUniforms,
    defaultLayerColors,
    fieldSpecFromDensityLayers,
    fieldSpecFromBufferComponent,
    DENSITY_COLORINGS,
    DENSITY_COLORING_PALETTE,
    DENSITY_INKS,
    DENSITY_INKS_OFF,
    DENSITY_INKS_MIX,
    ColorTiles,
    Palettes,
    makeSubgroupChooser,
    CrownCalculator,
} from '../../../lib/symhublib/symhublib.js';

export {
    GroupMakerFactory,
    groupWalls,
    domainAbsolute,
    domainBox,
    domainCorners,
    FAST_MODE_NONE,
    buildFastFoldPlan,
    fastFoldPoint,
    buildSubgroupDomain,
    subgroupDomainTable,
    packSubgroupDomainToSampler,
    cosetTableProblems,
    foldWordPerm,
    // the map made smooth on the orbifold (docs/symchaos_smooth_attractor_plan.md)
    SMOOTH_OFF,
    SMOOTH_MODES,
    SMOOTH_MIN_WIDTH,
    SMOOTH_MAX_WIDTH,
    SMOOTH_DEFAULT_WIDTH,
    smoothModeOf,
    smoothWidthOf,
    makeSmoothPlan,
    makeSmoothBuffer,
    smoothPoint,
    smoothCellPoint,
    copyWord,
    smoothUniforms,
    SMOOTH_GPU_COPIES,
    // maps of a wallpaper group's orbifold by construction (docs/symchaos_orbifold_field_plan.md)
    OF_MAX_FREQ,
    OF_MULTIPLIERS,
    OF_IDENTITY,
    OF_SCALE_DERIVATIVE,
    OF_SCALE_GRADIENT,
    OF_SQUEEZE,
    multiplierSearchRange,
    searchChaoticMap,
    orbifoldGroupData,
    multiplierTable,
    makeOrbifoldField,
    orbifoldFieldMap,
    orbifoldFieldUniforms,
    probeOrbifoldMap,
    makeBumpField,
    bumpFieldMap,
    bumpFieldUniforms,
} from '../../../lib/grouplib/grouplib.js';

export {
    COLORING_TYPES,
    MANDELBROT_TYPES,
    ColoringTypes,
    MandelbrotTypes,
    upgradeAttractorParams,
    AttractorUpgradeData,
} from './AttractorUpgradeData.js';

export {
    probeAttractorOrbit,
    searchChaoticParams,
    mutateAttractorParams,
} from './attractor_explore_util.js';

export { CliffordAttractor }   from './attractor_clifford.js';
export { DeJongAttractor }     from './attractor_dejong.js';
export { ConradiAttractor }    from './attractor_conradi.js';
export { FieldIconsAttractor } from './attractor_field_icons.js';
export { MandelbrotAttractor } from './attractor_mandelbrot.js';
export { TinkerbellAttractor } from './attractor_tinkerbell.js';
export { OrbifoldFieldAttractor } from './attractor_orbifold_field.js';
export { AttractorsFactory }   from './AttractorsFactory.js';

export {
    PERF_MODE_AUTO,
    PERF_MODE_AUTO_CPU,
    PERF_MODE_MANUAL,
    PERF_MODES,
    QUALITY_PRESETS,
    QUALITY_POINTS,
    isAutoPerfMode,
    isCpuOnlyAutoMode,
    normalizePerfMode,
    normalizeQualityPreset,
    resolveTargetPoints,
    probeHardwareCapabilities,
    computeWorkloadCost,
    planAutoRun,
    createAutoPerfController,
} from './AttractorAutoPerf.js';

export {
    normalizeGroupTransform,
    groupTransformToAffine,
    groupPointToWorld,
    worldPointToGroup,
    similarityToAffine,
    affineToSimilarity,
    composeSimilarities,
    composeBoxWithGroupTransform,
    worldBoxToLocalBox,
    convertLegacyAttTransToGroup,
    fitOrientedSquare,
    analyzeFundDomain,
    probeAttractorPoints,
    isVisualSymmetryEnabled,
    computeAutoPatternBox,
} from './AttractorBoxFit.js';

export {
    COLOR_RULE_OFF,
    COLOR_RULE_LAST_FOLD,
    COLOR_RULE_SUBGROUP_DOMAIN,
    COLOR_RULES,
    MAX_LAYERS,
    COLOR_MAX_INDEX,
    COLOR_MAX_LAST_FOLDS,
    COLOR_SYMMETRY_DEFAULTS,
    COLOR_COLORING_DEFAULTS,
    PAPER_COLOR_DEFAULT,
    LAYER_GUTTER,
    LAYER_MEMORY_LIMIT,
    normalizeCosets,
    colorRuleOf,
    cosetsIndex,
    placementOf,
    lastFoldsOf,
    placementSwap,
    placedCosets,
    withColorDefaults,
    upgradeClassColoringPatch,
    normalizeClassMask,
    defaultClassPaletteParams,
    classColorsToPaletteParams,
    paletteEditedToClassColors,
    normalizeClassColors,
    classColorItems,
    classColorsRGB,
    withClassColor,
    inksOf,
    normalizePaperColor,
    paperColorRGBA,
    layerGrid,
    layerCellOrigin,
    layerUniforms,
    layerGridText,
    createAttractorColorSym,
} from './AttractorColorSym.js';

export {
    CROWN_MAX_SIDES,
    CROWN_GROUP,
    CROWN_FILTER_REACH,
    CROWN_DEFAULT_FILTER_REACH,
    crownFilterReach,
    crownReachTexels,
    crownReach,
    crownInversePerms,
    packCrown,
    createAttractorCrown,
} from './AttractorCrown.js';

export { createAttractorTransformTool } from './AttractorTransformTool.js';
export { IteratedAttractorCreator, SMOOTH_DEFAULTS, withSmoothDefaults } from './IteratedAttractors.js';
export { AttPrograms }                  from './att_programs.js';

export {
    mulberry32,
    mulberry32_2d,
    splitmix32,
    splitmix32_2d,
    lcg,
    lcg_2d,
    antti2,
    antti2_2d,
    qrand2x,
    qrand2y,
    qrand2,
    grid_2d,
    getRandomPoints2D,
} from './random_seeded.js';

export { IteratorCPU, iterateCpuBatch } from './iterator_cpu.js';
export { IteratorGPU }    from './iterator_gpu.js';
export { ParamsAnimator } from './ParamsAnimator.js';
export { PointShapes }    from './PointShapes.js';
export { createAttractorPanel } from './AttractorPanel.js';
export { AttractorLayerFactory } from './AttractorLayerFactory.js';
export {
    attractorsUI,
    attractorsUIOptions,
    createAttractorVisualizationManager,
    runAttractorApp,
} from './attractors_app.js';
