/**
 * sph_fluid_app.js
 *
 * Shared startup logic for the SymSim Grid-Clustered Multi-Species SPH Fluid
 * app (Proposal #17).
 *
 * Pipeline:
 *   SPHInitializer -> SPHWorker -> SPHSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group 632 with index-3 subgroup ('abc bca cab')
 * in the Immiscible Emulsion Droplets regime, with VisualizationField using
 * 'mix' symmetric ink compositing (valueGain: 1.0) and valid 'red blue'
 * colormap fallback for single-species mode.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createSPHContext,
    SPHInitializer,
    SPHWorker,
    SPHSymmetrizationWorker,
    createSPHBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const SPH_DEFAULT_PARAMS = {
    display: {
        backgroundColor: '#0B0F18FF',
    },
    pattern: {
        patternTransform: {
            centerX:   0,
            centerY:   0,
            scale:     1.0,
            angle:     0,
            pivotX:    0,
            pivotY:    0,
            bendX:     0,
            bendY:     0,
            geometric: true,
        },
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

export function makeSPHVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'SPH Fluid',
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
                        colormap:    'red blue',
                        minValue:    0.0,
                        maxValue:    1.4,
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({
                    config: {
                        enabled:      false,
                        bufferSource: 'sph',
                        dataSource:   'u',
                        colormap:     'red blue',
                        minValue:     0.0,
                        maxValue:     1.4,
                    },
                }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'sph' },
                    imageLabel: 'SPH Fluid',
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
                        bufferSource: 'sph',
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

export function makeSPHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {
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
        defaultName: 'SPHWorker',
        infoArray: [
            { name: 'SPHInitializer',          label: 'SPH initialization', creator: make(SPHInitializer) },
            { name: 'SPHWorker',               label: 'SPH simulation',     creator: make(SPHWorker) },
            { name: 'SPHSymmetrizationWorker', label: 'SPH symmetrization', creator: make(SPHSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',    label: 'Symmetrization',     creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',              label: 'Mask',               creator: make(MaskWorker) },
        ],
    });
}

export function runSPHFluid({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 128,
    defaultUI     = 'studio',
    defaultParams = SPH_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeSPHVisualizationManager();
        let activeGetChildren = null;
        let activeBrushTool = null;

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
            activeBrushTool?.refreshProperties?.();
        }

        const creator = makePipelineManagerCreator({
            gridSize,
            createContext: (api) => createSPHContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => {
                activeBrushTool = createSPHBrushTool(host);
                return activeBrushTool;
            },
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeSPHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('SPHInitializer'),
                factory.getObject('SPHWorker'),
                factory.getObject('SPHSymmetrizationWorker'),
            ],
        });

        const mergedRendererOpts = {
            ...rendererOpts,
            uiOptions: {
                tools:     ['move', 'patternTransform', 'symmetry', 'pick'],
                startTool: 'pattern.sphBrush',
                ...(rendererOpts.uiOptions || {}),
            },
        };

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Grid-clustered multi-species SPH fluid pipeline (RGBA32UI)',
        };
        getSharedProducerRegistry().registerLoaded('sph_fluid', {
            typeId:          'sph_fluid',
            label:           'SPH Fluid',
            shortId:         'sph',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...panelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'mix', valueGain: 1.0, paperColor: '#0b0f18', colormap: 'red blue', minValue: 0.0, maxValue: 1.4 },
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
            docFolderId:    'symsim_sph_fluid_doc_folder',
            imageLabel:     'SPH Fluid',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'sph_fluid', ...mergedRendererOpts },
        });
    } catch (err) {
        console.error('SPH Fluid startup error:', err);
    }
}
