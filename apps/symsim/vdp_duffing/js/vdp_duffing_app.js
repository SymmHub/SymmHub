/**
 * vdp_duffing_app.js
 *
 * Shared startup logic for the SymSim Diffusively Coupled Van der Pol &
 * Duffing Oscillators app (Proposal #4).
 *
 * Pipeline:
 *   VdPDuffingInitializer -> VdPDuffingWorker -> VdPSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Defaults to Wallpaper group 632 with index-3 subgroup ('abc bca cab')
 * in the Van der Pol spiral-waves regime, with VisualizationField using
 * opaque 'red blue' colormap fallback for single-field mode.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    createPipelinePanel,
    getSharedProducerRegistry,
    SymmetrizationWorker,
    MaskWorker,
    createVdPDuffingContext,
    VdPDuffingInitializer,
    VdPDuffingWorker,
    VdPSymmetrizationWorker,
    createVdPBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationColormap,
    VisualizationImage,
    VisualizationColorTiles,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const VDP_DEFAULT_PARAMS = {
    display: {
        backgroundColor: '#0B0F18FF',
    },
    pattern: {
        patternTransform: {
            centerX:   0,
            centerY:   0,
            scale:     0.72,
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

// ── Default visualization stack ──────────────────────────────────────────────

export function makeVDPVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Van der Pol & Duffing',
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
                        waveMode:    'wave crest',
                        valueGain:   1.05,
                        paperColor:  '#0b0f18',
                        colormap:    'red blue',
                        minValue:    -2.2,
                        maxValue:    2.2,
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({
                    config: {
                        enabled:      false,
                        bufferSource: 'vdp',
                        dataSource:   'u',
                        colormap:     'red blue',
                        minValue:     -2.2,
                        maxValue:     2.2,
                    },
                }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'vdp' },
                    imageLabel: 'Van der Pol & Duffing',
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
                        bufferSource: 'vdp',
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

export function makeVDPWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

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
        defaultName: 'VdPDuffingWorker',
        infoArray: [
            { name: 'VdPDuffingInitializer',   label: 'Oscillator init',   creator: make(VdPDuffingInitializer) },
            { name: 'VdPDuffingWorker',        label: 'Oscillator step',   creator: make(VdPDuffingWorker) },
            { name: 'VdPSymmetrizationWorker', label: 'Oscillator sym',    creator: make(VdPSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',    label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',              label: 'Mask',              creator: make(MaskWorker) },
        ],
    });
}

// ── Shared entry point ───────────────────────────────────────────────────────

export function runVdPDuffing({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 256,
    defaultUI     = 'studio',
    defaultParams = VDP_DEFAULT_PARAMS,
    rendererOpts  = {},
} = {}) {
    try {
        const visualization = rendererOpts.visualization || makeVDPVisualizationManager();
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
            createContext: (api) => createVdPDuffingContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => {
                activeBrushTool = createVdPBrushTool(host);
                return activeBrushTool;
            },
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
                activeGetChildren = getChildren;
                return makeVDPWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncColorState,
                    onColorModeChanged:  (_active, state) => syncColorState(state),
                });
            },
            defaultWorkers: (factory) => [
                factory.getObject('VdPDuffingInitializer'),
                factory.getObject('VdPDuffingWorker'),
                factory.getObject('VdPSymmetrizationWorker'),
            ],
        });

        const mergedRendererOpts = {
            ...rendererOpts,
            uiOptions: {
                tools:     ['move', 'patternTransform', 'symmetry', 'pick'],
                startTool: 'pattern.vdpBrush',
                ...(rendererOpts.uiOptions || {}),
            },
        };

        const panelOptions = {
            id:    'simulation',
            label: 'Simulation',
            title: 'Diffusively coupled Van der Pol & Duffing oscillators PDE pipeline',
        };
        getSharedProducerRegistry().registerLoaded('vdp_duffing', {
            typeId:          'vdp_duffing',
            label:           'Van der Pol & Duffing',
            shortId:         'vdp',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...panelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'mix', waveMode: 'wave crest', valueGain: 1.05, paperColor: '#0b0f18', colormap: 'red blue', minValue: -2.2, maxValue: 2.2 },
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
            docFolderId:    'symsim_vdp_duffing_doc_folder',
            imageLabel:     'Van der Pol & Duffing',
            defaultUI,
            panelOptions,
            rendererOpts:   { defaultProducerType: 'vdp_duffing', ...mergedRendererOpts },
        });
    } catch (err) {
        console.error('Van der Pol & Duffing startup error:', err);
    }
}
