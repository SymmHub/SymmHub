/**
 * cahn_hillard_app.js
 *
 * Shared startup logic for the SymSim Multi-Phase & Non-Reciprocal
 * Cahn-Hilliard app.
 *
 * Pipeline:
 *   CahnHillardInitializer -> CahnHillardWorker -> CHSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group 632 with index-3 cyclic subgroup ('abc bca cab')
 * in the Non-Reciprocal Cahn-Hilliard chasing-pinwheels regime.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createCahnHillardContext,
    CahnHillardInitializer,
    CahnHillardWorker,
    CHSymmetrizationWorker,
    createCHBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const CH_DEFAULT_PARAMS = {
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

export function makeCHVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Cahn-Hilliard',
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
                        bufferSource: 'ch',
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
                    config: { enabled: false, imageId: 'ch' },
                    imageLabel: 'Cahn-Hilliard',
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
                        bufferSource: 'ch',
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

export function makeCHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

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
        defaultName: 'CahnHillardWorker',
        infoArray: [
            { name: 'CahnHillardInitializer', label: 'CH initialization', creator: make(CahnHillardInitializer) },
            { name: 'CahnHillardWorker',      label: 'CH simulation',     creator: make(CahnHillardWorker) },
            { name: 'CHSymmetrizationWorker', label: 'CH symmetrization', creator: make(CHSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',   label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',             label: 'Mask',              creator: make(MaskWorker) },
        ],
    });
}

// ── Shared entry point ───────────────────────────────────────────────────────

export function runCahnHillard({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 256,
    defaultUI     = 'studio',
    defaultParams = CH_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeCHVisualizationManager();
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
            createContext: (api) => createCahnHillardContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => createCHBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeCHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('CahnHillardInitializer'),
                factory.getObject('CahnHillardWorker'),
                factory.getObject('CHSymmetrizationWorker'),
            ],
        });

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Multi-Phase & Non-Reciprocal Cahn-Hilliard PDE pipeline & subgroup color symmetry',
        };
        getSharedProducerRegistry().registerLoaded('cahn_hillard', {
            typeId:          'cahn_hillard',
            label:           'Cahn-Hilliard',
            shortId:         'ch',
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
            docFolderId:    'symsim_cahn_hillard_doc_folder',
            imageLabel:     'Cahn-Hilliard',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'cahn_hillard', ...rendererOpts },
        });
    } catch (err) {
        console.error('Cahn-Hilliard startup error:', err);
    }
}
