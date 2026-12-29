//
//  attractors_app.js: shared StudioUI startup helper for all SymChaos variants.
//  Defaults to StudioUI while keeping ?ui=classic, ?ui=workspace, ?ui=simple,
//  and ?ui=bare available.
//

import {
    InversiveNavigator,
    VisualizationManager,
    VisualizationField,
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
    getSharedProducerRegistry,
    UNIFIED_UPGRADE_MAPPING,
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
        hideClassStyling:    true,
        ...extra,
    };
}

export function createAttractorVisualizationManager() {
    return VisualizationManager({
        layerFactory:   AttractorLayerFactory,
        upgradeMapping: UNIFIED_UPGRADE_MAPPING,
        visLayers: [
            {
                name: 'field',
                visLayer: VisualizationField({
                    config: {
                        enabled:       true,
                        fieldId:       'auto',
                        mapper:        'auto',
                        styleSource:   'layer',
                        inks:          'tone',
                        classColoring: 'palette',
                        paperColor:    '#ffffff00',
                    },
                }),
            },
            { name: 'overlay', visLayer: VisualizationOverlay({ config: { enabled: false } }) },
        ],
    });
}

export function runAttractorApp({ presets, presetsFolder, groupName = null, defaultUI = 'studio', uiOptions = {}, onStart = null }) {
    const visManager = createAttractorVisualizationManager();

    function findFieldLayer() {
        if (!visManager || typeof visManager.getLayers !== 'function') return null;
        const layers = visManager.getLayers() || [];
        return layers.find(l => l && l.getClassName?.() === 'VisualizationField' && l.enabled)
            || layers.find(l => l && l.getClassName?.() === 'VisualizationField')
            || null;
    }

    const patternCreator = {
        ...IteratedAttractorCreator,
        typeId: 'symchaos',
        create: () => {
            const pat = IteratedAttractorCreator.create();
            pat.setColorStyleGetter?.((n) => findFieldLayer()?.getColorStyle?.(n) || null);
            pat.setOnColorStateChange?.((cs) => {
                const fl = findFieldLayer();
                if (!fl) return;
                if (cs && cs.n >= 2) fl.setPaletteCount?.(cs.n);
                fl.refreshFieldChoices?.();
            });
            return pat;
        },
    };

    getSharedProducerRegistry().registerLoaded('symchaos', {
        typeId:          'symchaos',
        label:           'SymChaos Attractors',
        shortId:         'att',
        category:        'Chaos',
        create:          () => patternCreator.create(),
        upgradeData:     (data) => AttractorUpgradeData.upgrade(data),
        createInspector: (host) => createAttractorPanel(host),
        defaultLayer: {
            cls:      'VisualizationField',
            baseName: 'field',
            config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'tone', classColoring: 'palette', paperColor: '#ffffff00' },
        },
        capabilities: { animate: true, bend: false, drawable: false, vector: false, sprites: false, unfolded: false, hasDataPlot: false },
    });

    const samples = makeSamplesArray(presets, presetsFolder);
    const hash = getHashParams() || {};
    const defaultPreset = (!hash.preset && !hash.params && samples.length) ? samples[0].data.jsonUrl : undefined;

    const boot = () => {
        const app = SymRenderer({
            ui:                attractorsUI(defaultUI),
            uiOptions:         attractorsUIOptions(uiOptions),
            patternCreator,
            visualization:     visManager,
            groupMakerFactory: groupName ? GroupMakerFactory({ defaultName: groupName }) : GroupMakerFactory(),
            navigator:         new InversiveNavigator(),
            dataUpgrader:      AttractorUpgradeData,
            docFolderId:       'symchaos_doc_folder',
            samples,
            defaultProducerType: 'symchaos',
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
