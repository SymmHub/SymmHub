/**
 * lotka_volterra_app.js
 *
 * Shared startup logic for the SymSim Cyclic Competition / Generalized
 * Lotka-Volterra app.
 *
 * Pipeline:
 *   LotkaVolterraInitializer -> LotkaVolterraWorker -> LVSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group 632 with index-3 cyclic subgroup ('abc bca cab')
 * in the classic VisualPDE RPS spiral-wave regime (a = 2, b = 0.5 <=> c = 1.25,
 * alpha = 0.75).
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createLotkaVolterraContext,
    LotkaVolterraInitializer,
    LotkaVolterraWorker,
    LVSymmetrizationWorker,
    createLVBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const LV_DEFAULT_PARAMS = {
    display: {
        backgroundColor: '#0B0F18FF',
    },
    symmetry: {
        groupType: 'Wallpaper',
        group: {
            className: 'Group_WP',
            params: {
                type:    '632',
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

export function makeLVVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Lotka-Volterra',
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
                        valueGain:   1.0,
                        paperColor:  '#0b0f18',
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({
                    config: {
                        enabled:      false,
                        bufferSource: 'lv',
                        dataSource:   'u',
                        colormap:     'viridis',
                        minValue:     0.0,
                        maxValue:     1.0,
                    },
                }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'lv' },
                    imageLabel: 'Lotka-Volterra',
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
                        bufferSource: 'lv',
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

export function makeLVWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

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
        defaultName: 'LotkaVolterraWorker',
        infoArray: [
            { name: 'LotkaVolterraInitializer', label: 'LV initialization', creator: make(LotkaVolterraInitializer) },
            { name: 'LotkaVolterraWorker',      label: 'LV simulation',     creator: make(LotkaVolterraWorker) },
            { name: 'LVSymmetrizationWorker',   label: 'LV symmetrization', creator: make(LVSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',     label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',               label: 'Mask',              creator: make(MaskWorker) },
        ],
    });
}

// ── Shared entry point ───────────────────────────────────────────────────────

export function runLotkaVolterra({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 512,
    defaultUI     = 'studio',
    defaultParams = LV_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeLVVisualizationManager();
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
            createContext: (api) => createLotkaVolterraContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => createLVBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeLVWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('LotkaVolterraInitializer'),
                factory.getObject('LotkaVolterraWorker'),
                factory.getObject('LVSymmetrizationWorker'),
            ],
        });

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Cyclic Competition (Lotka-Volterra) PDE pipeline & subgroup color symmetry',
        };
        getSharedProducerRegistry().registerLoaded('lotka_volterra', {
            typeId:          'lotka_volterra',
            label:           'Lotka-Volterra',
            shortId:         'lv',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...panelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'mix', valueGain: 1.0, paperColor: '#0b0f18' },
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
            docFolderId:    'symsim_lotka_volterra_doc_folder',
            imageLabel:     'Lotka-Volterra',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'lotka_volterra', ...rendererOpts },
        });
    } catch (err) {
        console.error('Lotka-Volterra startup error:', err);
    }
}
