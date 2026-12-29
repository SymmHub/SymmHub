/**
 * swift_hohenberg_app.js
 *
 * Shared startup logic for the SymSim Swift-Hohenberg & Phase-Field Crystal app.
 *
 * Pipeline:
 *   SwiftHohenbergInitializer -> SwiftHohenbergWorker -> SHSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group *632 with index-3 subgroup ('acb acb bac')
 * in the S_3 multi-component Swift-Hohenberg labyrinth regime.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createSwiftHohenbergContext,
    SwiftHohenbergInitializer,
    SwiftHohenbergWorker,
    SHSymmetrizationWorker,
    createSHBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const SH_DEFAULT_PARAMS = {
    display: {
        backgroundColor: '#0B0F18FF',
    },
    symmetry: {
        groupType: 'Wallpaper',
        group: {
            className: 'Group_WP',
            params: {
                type:    '*632',
                a:       0.65,
                b:       0.65,
                c:       0,
                angle_a: 0,
                angle_b: 60,
            },
        },
        options: {
            iterations: 32,
        },
    },
};

// ── Default visualization stack ──────────────────────────────────────────────

export function makeSHVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Swift-Hohenberg',
        defaultLayer: 'VisualizationField',
        visLayers: [
            {
                name: 'field',
                visLayer: VisualizationField({
                    config: {
                        enabled:     true,
                        fieldId:     'auto',
                        mapper:      'auto',
                        styleSource: 'layer',
                        inks:        'mix',
                        waveMode:    'amplitude',
                        valueGain:   1.4,
                        paperColor:  '#0b0f18',
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({
                    config: {
                        enabled:      false,
                        bufferSource: 'sh',
                        dataSource:   'u',
                        colormap:     'viridis',
                        minValue:     -1.0,
                        maxValue:     1.0,
                    },
                }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'sh' },
                    imageLabel: 'Swift-Hohenberg',
                }),
            },
            {
                name: 'colorTiles',
                visLayer: VisualizationColorTiles({ config: { enabled: false } }),
            },
            {
                name: 'bumpmap',
                visLayer: VisualizationBumpmap({
                    config: {
                        enabled:      false,
                        bufferSource: 'sh',
                        dataSource:   'u',
                    },
                }),
            },
            {
                name: 'overlay',
                visLayer: VisualizationOverlay({ config: { enabled: false } }),
            },
        ],
    });
}

// ── Worker factory ───────────────────────────────────────────────────────────

export function makeSHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

    function make(Ctor, extraOpt = {}) {
        return () => {
            const simCtx = getSimCtx ? getSimCtx() : null;
            const worker = Ctor({ ...extraOpt, simCtx, getChildren });
            const ctx    = getGLCtx ? getGLCtx() : null;
            if (ctx) worker.init(ctx, simCtx);
            const grp = getGroup ? getGroup() : null;
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'SwiftHohenbergWorker',
        infoArray: [
            { name: 'SwiftHohenbergInitializer', label: 'SH initialization', creator: make(SwiftHohenbergInitializer) },
            { name: 'SwiftHohenbergWorker',      label: 'SH simulation',     creator: make(SwiftHohenbergWorker) },
            { name: 'SHSymmetrizationWorker',    label: 'SH symmetrization', creator: make(SHSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',      label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',                label: 'Mask',              creator: make(MaskWorker) },
        ],
    });
}

// ── Shared entry point ───────────────────────────────────────────────────────

export function runSwiftHohenberg({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 256,
    defaultUI     = 'studio',
    defaultParams = SH_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeSHVisualizationManager();
        let activeGetChildren = null;

        function findFieldLayer() {
            if (!visualization || typeof visualization.getLayers !== 'function') return null;
            const layers = visualization.getLayers() || [];
            return layers.find(l => l && l.getClassName?.() === 'VisualizationField' && l.enabled)
                || layers.find(l => l && l.getClassName?.() === 'VisualizationField')
                || null;
        }

        function syncColorState(state) {
            const fl = findFieldLayer();
            if (fl) {
                if (state && state.n >= 2) fl.setPaletteCount?.(state.n);
                fl.refreshFieldChoices?.();
            }
            const workers = (typeof activeGetChildren === 'function') ? (activeGetChildren() || []) : [];
            const simW = workers.find(w => w && typeof w.updateRegimeInfo === 'function');
            if (simW) simW.updateRegimeInfo(state);
        }

        const creator = makePipelineManagerCreator({
            gridSize,
            createContext: (api) => createSwiftHohenbergContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => createSHBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeSHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('SwiftHohenbergInitializer'),
                factory.getObject('SwiftHohenbergWorker'),
                factory.getObject('SHSymmetrizationWorker'),
            ],
        });

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Swift-Hohenberg, Phase-Field Crystal & Lifshitz-Petrich quasicrystal PDE pipeline',
        };
        getSharedProducerRegistry().registerLoaded('swift_hohenberg', {
            typeId:          'swift_hohenberg',
            label:           'Swift-Hohenberg',
            shortId:         'sh',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...panelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'mix', waveMode: 'amplitude', valueGain: 1.4, paperColor: '#0b0f18' },
            },
            capabilities: { animate: true, bend: true, drawable: true, vector: false, sprites: false, unfolded: false, hasDataPlot: false },
        });

        startSymSim({
            patternCreator: creator,
            visualization,
            presets,
            presetsPath,
            groupName,
            defaultParams,
            docFolderId:    'symsim_swift_hohenberg_doc_folder',
            imageLabel:     'Swift-Hohenberg',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'swift_hohenberg', ...rendererOpts },
        });
    } catch (err) {
        console.error('Swift-Hohenberg startup error:', err);
    }
}
