/**
 * ch_navier_stokes_app.js
 *
 * Shared startup logic for the SymSim Cahn-Hilliard–Navier-Stokes app
 * (Proposal #8: incompressible orbifold fluid + multi-phase & NRCH phase field
 * with S_N-invariant Korteweg surface tension).
 *
 * Pipeline:
 *   CHNSInitializer -> CHNSWorker -> CHNSSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group 632 with index-3 cyclic subgroup ('abc bca cab')
 * in the NRCH self-stirring active-droplets regime, with VisualizationField
 * using mass-conserving 'mix' ink compositing (valueGain: 1.0).
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createCHNSContext,
    CHNSInitializer,
    CHNSWorker,
    CHNSSymmetrizationWorker,
    createCHNSSplatTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const CHNS_DEFAULT_PARAMS = {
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

export function makeCHNSVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'CH-Navier-Stokes',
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
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({
                    config: {
                        enabled:      false,
                        bufferSource: 'vorticity',
                        dataSource:   'u',
                        colormap:     'red blue 2',
                        minValue:     -0.5,
                        maxValue:     0.5,
                    },
                }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'ch' },
                    imageLabel: 'CH-Navier-Stokes',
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

export function makeCHNSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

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
        defaultName: 'CHNSWorker',
        infoArray: [
            { name: 'CHNSInitializer',          label: 'CH-NS initialization',  creator: make(CHNSInitializer) },
            { name: 'CHNSWorker',               label: 'CH-NS simulation',      creator: make(CHNSWorker) },
            { name: 'CHNSSymmetrizationWorker', label: 'CH-NS symmetrization',  creator: make(CHNSSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',     label: 'Symmetrization',        creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',               label: 'Mask',                  creator: make(MaskWorker) },
        ],
    });
}

export function runCHNavierStokes({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 256,
    simResolution = 256,
    defaultUI     = 'studio',
    defaultParams = CHNS_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeCHNSVisualizationManager();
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
            createContext: (api) => createCHNSContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }, { simResolution }),
            createUITool:  (host) => createCHNSSplatTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeCHNSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('CHNSInitializer'),
                factory.getObject('CHNSWorker'),
                factory.getObject('CHNSSymmetrizationWorker'),
            ],
        });

        const mergedRendererOpts = {
            ...rendererOpts,
            uiOptions: {
                tools:     ['move', 'patternTransform', 'symmetry', 'pick'],
                startTool: 'pattern.chnsSplat',
                ...(rendererOpts.uiOptions || {}),
            },
        };

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Cahn-Hilliard–Navier-Stokes capillary phase-field fluid pipeline',
        };
        getSharedProducerRegistry().registerLoaded('ch_navier_stokes', {
            typeId:          'ch_navier_stokes',
            label:           'CH-Navier-Stokes',
            shortId:         'chns',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...panelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'mix', valueGain: 1.0, paperColor: '#0b0f18', colormap: 'red blue' },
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
            docFolderId:    'symsim_ch_navier_stokes_doc_folder',
            imageLabel:     'CH-Navier-Stokes',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'ch_navier_stokes', ...mergedRendererOpts },
        });
    } catch (err) {
        console.error('CH-Navier-Stokes startup error:', err);
    }
}
