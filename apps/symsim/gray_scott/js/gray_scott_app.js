/**
 * gray_scott_app.js
 *
 * Shared startup logic for all Gray-Scott app variants.
 * Each variant (klm, klmn, wp, wp_inv, color, simple) imports runGrayScott()
 * and passes only what differs: presets, preset path, group name,
 * and optional UI / renderer overrides.
 *
 * Pipeline:
 *   GrayScottInitializer -> GrayScottWorker -> GSSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker kept in the factory for full
 *   backward compatibility with all legacy Gray-Scott presets).
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    getSharedProducerRegistry,
    createPipelinePanel,
    SymmetrizationWorker,
    MaskWorker,
    createGrayScottContext,
    GSSymmetrizationWorker,
    GrayScottWorker,
    GrayScottInitializer,
    GrayScottUpgradeData,
    createGSColorBrushTool,
    createSymSimVisualizationManager,
    VisualizationField,
    VisualizationImage,
    VisualizationColormap,
    VisualizationColorTiles,
    VisualizationTexmap,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

// ── Default visualization stack for Gray-Scott ──────────────────────────────
//
// `field` (VisualizationField) is the primary unified layer:
//   - Plain mode (`colorMode === 'off'`) automatically maps `gs` via `colormap`.
//   - Color-symmetry modes (`subgroup` / `phase-twist`) automatically render
//     `v_layers` / `z_phase` via `ink`, owning all visual styling controls
//     (inks, valueGain, waveMode, waveFreq, phaseOffset, paperColor, colorMask, palette).

export function makeGSVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Gray-Scott',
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
                        inks:        'light',
                        valueGain:   2.8,
                        waveMode:    'amplitude',
                        paperColor:  '#090d16',
                    },
                }),
            },
            {
                name: 'colormap',
                visLayer: VisualizationColormap({ config: { enabled: false } }),
            },
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: { enabled: false, imageId: 'gs' },
                    imageLabel: 'Gray-Scott',
                }),
            },
            {
                name: 'colorTiles',
                visLayer: VisualizationColorTiles({ config: { enabled: false } }),
            },
            {
                name: 'colormap2',
                visLayer: VisualizationColormap({ config: { enabled: false } }),
            },
            {
                name: 'texmap',
                visLayer: VisualizationTexmap({ config: { enabled: false } }),
            },
            {
                name: 'bumpmap',
                visLayer: VisualizationBumpmap({ config: { enabled: false } }),
            },
            {
                name: 'overlay',
                visLayer: VisualizationOverlay({ config: { enabled: false } }),
            },
        ],
    });
}

// ── Worker factory (shared across all variants) ────────────────────────────────

export function makeGSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

    function activeFeedKill() {
        const children = getChildren ? getChildren() : [];
        const sim = children.find(w => w && typeof w.getFeedKill === 'function');
        return sim ? sim.getFeedKill() : null;
    }

    function make(Ctor, extraOpt = {}) {
        return () => {
            const simCtx = getSimCtx ? getSimCtx() : null;
            const worker = Ctor({ ...extraOpt, simCtx });
            const ctx = getGLCtx ? getGLCtx() : null;
            if (ctx) worker.init(ctx, simCtx);
            const grp = getGroup ? getGroup() : null;
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'GrayScottWorker',
        infoArray: [
            { name: 'GrayScottInitializer',   label: 'GS initialization', creator: make(GrayScottInitializer, { getFeedKill: activeFeedKill }) },
            { name: 'GrayScottWorker',        label: 'GS simulation',     creator: make(GrayScottWorker) },
            { name: 'GSSymmetrizationWorker', label: 'GS symmetrization', creator: make(GSSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',   label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',             label: 'Mask',              creator: make(MaskWorker) },
        ],
    });
}

// ── Shared entry point ────────────────────────────────────────────────────────

export function runGrayScott({ presets, presetsPath, groupName, gridSize = 512, defaultUI = 'studio', defaultParams = null, rendererOpts = {} }) {

    try {
        const visualization = rendererOpts.visualization || makeGSVisualizationManager();

        function findFieldLayer() {
            if (!visualization || typeof visualization.getLayers !== 'function') return null;
            const layers = visualization.getLayers() || [];
            return layers.find(l => l && l.getClassName?.() === 'VisualizationField' && l.enabled)
                || layers.find(l => l && l.getClassName?.() === 'VisualizationField')
                || null;
        }

        function syncFieldLayerForColorState(state) {
            const fl = findFieldLayer();
            if (!fl) return;
            if (state && state.n >= 2) fl.setPaletteCount?.(state.n);
            fl.refreshFieldChoices?.();
        }

        const creator = makePipelineManagerCreator({
            gridSize,
            createContext: (api) => createGrayScottContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => createGSColorBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
                makeGSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncFieldLayerForColorState,
                    onColorModeChanged:  (_active, state) => syncFieldLayerForColorState(state),
                }),
            defaultWorkers: (factory) => [
                factory.getObject('GrayScottInitializer'),
                factory.getObject('GrayScottWorker'),
                factory.getObject('GSSymmetrizationWorker'),
            ],
        });

        const gsPanelOptions = {
            id:           'simulation',
            label:        'Simulation',
            title:        'Gray-Scott PDE pipeline, subgroup color symmetry, F\u2013k phase diagram, and colormap tools',
            diagramLabel: 'F\u2013k Diagram',
            diagramTitle: 'Open or hide the Gray-Scott interactive Feed vs Kill phase-space map',
        };
        getSharedProducerRegistry().registerLoaded('gray_scott', {
            typeId:          'gray_scott',
            label:           'Gray-Scott',
            shortId:         'gs',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            upgradeData:     (data) => GrayScottUpgradeData.upgrade(data),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...gsPanelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'light', valueGain: 2.8, waveMode: 'amplitude', paperColor: '#090d16' },
            },
            capabilities: { animate: true, bend: true, drawable: true, vector: false, sprites: false, unfolded: false, hasDataPlot: true },
        });

        startSymSim({
            patternCreator: creator,
            visualization,
            presets,
            presetsPath,
            groupName,
            ...(defaultParams ? { defaultParams } : {}),
            dataUpgrader:   GrayScottUpgradeData,
            docFolderId:    'symsim_gray_scott_doc_folder',
            imageLabel:     'Gray-Scott',
            defaultUI,
            panelOptions:   gsPanelOptions,
            rendererOpts:   { defaultProducerType: 'gray_scott', ...rendererOpts },
        });

    } catch (err) {
        console.error('gray_scott error:', err);
    }
}
