//
//  attractors_app.js: shared StudioUI startup helper for all SymChaos variants.
//  Defaults to StudioUI while keeping ?ui=classic, ?ui=workspace, ?ui=simple,
//  and ?ui=bare available.
//

import {
    InversiveNavigator,
    VisualizationManager,
    VisualizationImage,
    VisualizationOverlay,
    AttractorLayerFactory,
    ImageLayerUpgradeMapping,
    SymRenderer,
    StudioUI,
    ClassicUI,
    WorkspaceUI,
    SimpleUI,
    pickUI,
    makeSamplesArray,
    getHashParams,
    IteratedAttractorCreator,
    AttractorUpgradeData,
    GroupMakerFactory,
    createAttractorPanel,
} from './modules.js';

const BareUI = {
    create: (host, uiOptions = {}) => SimpleUI.create(host, { ...uiOptions, toolbar: false }),
};

export function attractorsUI(defaultUI = 'studio') {
    return pickUI(
        { studio: StudioUI, classic: ClassicUI, workspace: WorkspaceUI, simple: SimpleUI, bare: BareUI },
        defaultUI,
    );
}

export function attractorsUIOptions(extra = {}) {
    return {
        tools:               ['move', 'symmetry'],
        startTool:           'move',
        visualizationWindow: true,
        symmetryWindow:      true,
        transformsWindow:    true,
        patternPanel:        createAttractorPanel,
        leaveOut:            ['pattern'],
        defaultTab:          'attractor',
        simpleMinimal:       true,
        ...extra,
    };
}

export function createAttractorVisualizationManager() {
    return VisualizationManager({
        layerFactory:   AttractorLayerFactory,
        upgradeMapping: ImageLayerUpgradeMapping,
        visLayers: [
            { name: 'image',   visLayer: VisualizationImage(  { config: { enabled: true  }, imageLabel: 'Attractor' }) },
            { name: 'overlay', visLayer: VisualizationOverlay({ config: { enabled: false } }) },
        ],
    });
}

export function runAttractorApp({ presets, presetsFolder, groupName = null, defaultUI = 'studio', uiOptions = {}, onStart = null }) {
    const visManager = createAttractorVisualizationManager();

    const samples = makeSamplesArray(presets, presetsFolder);
    const hash = getHashParams() || {};
    const defaultPreset = (!hash.preset && !hash.params && samples.length) ? samples[0].data.jsonUrl : undefined;

    const boot = () => {
        const app = SymRenderer({
            ui:                attractorsUI(defaultUI),
            uiOptions:         attractorsUIOptions(uiOptions),
            patternCreator:    IteratedAttractorCreator,
            visualization:     visManager,
            groupMakerFactory: groupName ? GroupMakerFactory({ defaultName: groupName }) : GroupMakerFactory(),
            navigator:         new InversiveNavigator(),
            dataUpgrader:      AttractorUpgradeData,
            docFolderId:       'symchaos_doc_folder',
            samples,
            ...(defaultPreset ? { preset: defaultPreset } : {}),
        });

        app.run();
        if (typeof onStart === 'function') onStart(app);
        return app;
    };

    // Let the browser commit #sym-boot-loader before WebGL initialization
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
