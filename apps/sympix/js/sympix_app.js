//
//  sympix_app.js: shared StudioUI configuration and bootstrap for all SymPix pages.
//  Defaults to StudioUI while keeping ?ui=classic, ?ui=workspace, ?ui=simple, and ?ui=bare available.
//
//  startSympix(opt):
//    opt.groupType      default group maker, e.g. 'Wallpaper', 'KLM', 'Orbifold'
//    opt.presetsFolder  folder of the page's presets (e.g. 'presets/wp/')
//    opt.presets        their file names, one per line (a presets_*.js list)
//    opt.imageArray     use PatternImageArrayCreator instead of PatternImageCreator
//    opt.colorTiles     colour symmetry stack (Color Tiles + Color Images + PatternImageArray)
//    opt.preset         default preset URL loaded when no hash preset/params are given
//    opt.scriptUrl      script loaded at startup (e.g. catalog batch driver)
//    opt.scriptUrls     available animation scripts for the 'scripting' folder
//    opt.recording      show recording button (defaults to true only when scripts are configured)
//    opt.ui             optional UI builder override
//    opt.uiOptions      extra StudioUI / SimpleUI options (e.g. menuBuilder)
//    opt.onStart        optional (app) => void callback invoked right after app.run()
//

import {
    SymRenderer,
    StudioUI,
    ClassicUI,
    WorkspaceUI,
    SimpleUI,
    pickUI,
    VisualizationManager,
    VisualizationColorSym,
    VisualizationColorTiles,
    VisualizationImage,
    VisualizationOverlay,
    InversiveNavigator,
    makeSamplesArray,
    getHashParams,
    GroupMakerFactory,
    PatternImageCreator,
    PatternImageArrayCreator,
    SympixLayerFactory,
    SympixColorLayerFactory,
    createSymPixPatternPanel,
    getSharedProducerRegistry,
} from './modules.js';

const BareUI = {
    create: (host, uiOptions = {}) => SimpleUI.create(host, { ...uiOptions, toolbar: false }),
};

// A page opened without a document in its hash (or a default page preset) folds
// with enough steps to fill a hyperbolic disk to its rim.
const START_PARAMS = {
    symmetry: { options: { iterations: 40 } },
};

const SYMPIX_UPGRADE_MAPPING = [
    { key: 'imageColorSym', cls: 'VisualizationColorSym'   },
    { key: 'colorTiles',    cls: 'VisualizationColorTiles' },
    { key: 'image',         cls: 'VisualizationImage'      },
    { key: 'overlay',       cls: 'VisualizationOverlay'    },
];

export function sympixUI() {
    return pickUI(
        { studio: StudioUI, classic: ClassicUI, workspace: WorkspaceUI, simple: SimpleUI, bare: BareUI },
        'studio',
    );
}

export function sympixUIOptions(extra = {}) {
    return {
        tools:               ['move', 'patternTransform', 'symmetry'],
        startTool:           'move',
        visualizationWindow: true,
        symmetryWindow:      true,
        transformsWindow:    true,
        patternPanel:        createSymPixPatternPanel,
        leaveOut:            ['pattern'],
        defaultTab:          'pattern',
        recording:           false,
        simpleMinimal:       true,
        ...extra,
    };
}

export function startSympix(opt = {}) {
    const isColor = !!opt.colorTiles;
    const startWithTwo = opt.imageArray !== undefined ? !!opt.imageArray : isColor;
    const singleImageOnly = !!opt.singleImage;
    const hasScripts = !!(opt.scriptUrl || (Array.isArray(opt.scriptUrls) && opt.scriptUrls.length > 0));
    const recording = opt.recording !== undefined ? !!opt.recording : hasScripts;

    const patternCreator = singleImageOnly
        ? PatternImageCreator
        : {
            ...PatternImageArrayCreator,
            create: (createOpt) => PatternImageArrayCreator.create({
                initialCount: startWithTwo ? 2 : 1,
                ...(createOpt || {}),
            }),
        };

    const visManager = VisualizationManager({
        layerFactory:   isColor ? SympixColorLayerFactory : SympixLayerFactory,
        upgradeMapping: SYMPIX_UPGRADE_MAPPING,
        visLayers: isColor
            ? [
                { name: 'colorTiles',    visLayer: VisualizationColorTiles({ config: { enabled: true } }) },
                { name: 'imageColorSym', visLayer: VisualizationColorSym(  { config: { enabled: true, useCrown: true } }) },
                { name: 'overlay',       visLayer: VisualizationOverlay(   { config: { enabled: false } }) },
            ]
            : [
                { name: 'image',   visLayer: VisualizationImage(  { config: { enabled: true, useCrown: true } }) },
                { name: 'overlay', visLayer: VisualizationOverlay({ config: { enabled: false } }) },
            ],
    });

    const hash = getHashParams() || {};
    if (!singleImageOnly) {
        getSharedProducerRegistry().registerLoaded('sympix_images', {
            typeId:          'sympix_images',
            label:           'Images (SymPix)',
            shortId:         'images',
            category:        'Images & Vector',
            create:          (createOpt) => patternCreator.create(createOpt),
            upgradeData:     null,
            createInspector: (host) => createSymPixPatternPanel(host),
            defaultLayer: {
                cls:      'VisualizationImage',
                baseName: 'image',
                config:   { enabled: true, useCrown: true },
            },
            capabilities: { animate: false, bend: true, drawable: false, vector: false, sprites: true, unfolded: false, hasDataPlot: false },
        });
    }
    const boot = () => {
        const app = SymRenderer({
            ui:                opt.ui || sympixUI(),
            uiOptions:         sympixUIOptions({ recording, ...(opt.uiOptions || {}) }),
            patternCreator,
            ...(singleImageOnly ? {} : { defaultProducerType: 'sympix_images' }),
            visualization:     visManager,
            groupMakerFactory: GroupMakerFactory({ defaultName: opt.groupType || 'Wallpaper' }),
            navigator:         new InversiveNavigator(),
            samples:           makeSamplesArray(opt.presets || '', opt.presetsFolder || ''),
            docFolderId:       'sympix_doc_folder',
            params:            (hash.preset || hash.params || opt.preset) ? undefined : START_PARAMS,
            ...(opt.preset     ? { preset:     opt.preset }     : {}),
            ...(opt.scriptUrl  ? { scriptUrl:  opt.scriptUrl }  : {}),
            ...(opt.scriptUrls ? { scriptUrls: opt.scriptUrls } : {}),
        });
        app.run();
        if (typeof opt.onStart === 'function') opt.onStart(app);
        return app;
    };

    // Let the browser commit #sym-boot-loader to the compositor before synchronous WebGL
    // initialization & shader compilation so slow devices see the 1s-delayed loader smoothly.
    if (typeof requestAnimationFrame === 'function'
        && typeof document !== 'undefined'
        && document.getElementById('sym-boot-loader')) {
        let started = false;
        const go = () => { if (!started) { started = true; boot(); } };
        requestAnimationFrame(() => setTimeout(go, 0));
        setTimeout(go, 80);
        return null;
    }
    return boot();
}
