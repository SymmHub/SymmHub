/**
 * apps/composer/js/composer_main.js
 *
 * Standalone multi-producer SymmHub Composer application.
 * Zero static imports from any other app folder: every simulation, image array,
 * vector drawing, or attractor is fetched lazily on demand via
 * PatternProducerRegistry when a preset is loaded or added in Producers.
 */

import {
    GroupMakerFactory,
    EventDispatcher,
    InversiveNavigator,
    SymRenderer,
    StudioUI,
    ClassicUI,
    WorkspaceUI,
    SimpleUI,
    pickUI,
    VisualizationManager,
    UnifiedLayerFactory,
    UNIFIED_UPGRADE_MAPPING,
    makePatternData,
    getHashParams,
} from './modules.js';

import { COMPOSER_SAMPLES } from './presets.js';

function createEmptyComposerProducer() {
    const bus = new EventDispatcher();
    return {
        typeId:              'composer_empty',
        getName:             () => 'Composer',
        getLabel:            () => 'Composer',
        getClassName:        () => 'ComposerEmpty',
        init:                () => {},
        dispose:             () => {},
        setGroup:            () => {},
        getParams:           () => ({}),
        setParamsMap:        () => {},
        getPatternData:      () => makePatternData({}),
        addEventListener:    (t, fn) => bus.addEventListener(t, fn),
        removeEventListener: (t, fn) => bus.removeEventListener(t, fn),
        get canAnimate()     { return true; },
    };
}

function boot() {
    const hash = getHashParams() || {};
    const defaultPreset = (!hash.preset && !hash.params && COMPOSER_SAMPLES.length)
        ? COMPOSER_SAMPLES[0].data.jsonUrl
        : undefined;

    const visualization = VisualizationManager({
        layerFactory:   UnifiedLayerFactory,
        upgradeMapping: UNIFIED_UPGRADE_MAPPING,
        visLayers:      [],
    });

    const app = SymRenderer({
        ui: pickUI({
            studio:    StudioUI,
            classic:   ClassicUI,
            workspace: WorkspaceUI,
            simple:    SimpleUI,
        }, 'studio'),
        uiOptions: {
            tools:               ['move', 'patternTransform', 'symmetry', 'pick'],
            startTool:           'move',
            defaultTab:          'producers',
            visualizationWindow: true,
            symmetryWindow:      true,
            transformsWindow:    true,
            producersPanel:      true,
        },
        patternCreator: {
            typeId:       'composer_empty',
            create:       createEmptyComposerProducer,
            getName:      () => 'Composer',
            getClassName: () => 'ComposerEmpty',
        },
        visualization,
        groupMakerFactory: GroupMakerFactory({ defaultName: 'Wallpaper' }),
        navigator:         new InversiveNavigator(),
        docFolderId:       'composer_doc_folder',
        samples:           COMPOSER_SAMPLES,
        ...(defaultPreset ? { preset: defaultPreset } : {}),
    });

    app.run();
    return app;
}

try {
    if (typeof requestAnimationFrame === 'function'
        && typeof document !== 'undefined'
        && document.getElementById('sym-boot-loader')) {
        let started = false;
        const go = () => { if (!started) { started = true; boot(); } };
        requestAnimationFrame(() => setTimeout(go, 0));
        setTimeout(go, 80);
    } else {
        boot();
    }
} catch (err) {
    console.error('Composer startup error:', err);
}
