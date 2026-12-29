/**
 * ginzburg_landau_app.js
 *
 * Shared startup logic for all Ginzburg-Landau app variants.
 * Each variant (klm, klmn, wp, 5splanes) imports runGinzburgLandau()
 * and passes only what differs: presets, preset path, and group name.
 *
 * Pipeline:
 *   GinzburgLandauInitializer -> GinzburgLandauWorker -> GLSymmetrizationWorker
 *   (with SymmetrizationWorker & MaskWorker kept available in the factory for
 *   full backward compatibility with legacy documents and tests).
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    getSharedProducerRegistry,
    createPipelinePanel,
    SymmetrizationWorker,
    MaskWorker,
    createGinzburgLandauContext,
    GLSymmetrizationWorker,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    GinzburgLandauUpgradeData,
    createGLBrushTool,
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

// ── Default visualization stack for Ginzburg-Landau ──────────────────────────
//
// `field` (VisualizationField) is the primary unified layer:
//   - Plain mode maps `gl` via `colormap`.
//   - Color-symmetry modes (`subgroup` / `phase-twist`) render `a_layers` / `gl_phase`
//     via `ink`, owning all visual styling controls.

export function makeGLVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Ginzburg-Landau',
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
                        valueGain:   1.15,
                        waveMode:    'wave crest',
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
                    config: { enabled: false, imageId: 'gl' },
                    imageLabel: 'Ginzburg-Landau',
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

export function makeGLWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, extraHooks = {}) {

    function make(Ctor, extraOpt = {}) {
        return () => {
            const simCtx = getSimCtx ? getSimCtx() : null;
            const worker = Ctor({ ...extraOpt, simCtx });
            const ctx    = getGLCtx ? getGLCtx() : null;
            if (ctx) worker.init(ctx, simCtx);
            const grp = getGroup ? getGroup() : null;
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'GinzburgLandauWorker',
        infoArray: [
            { name: 'GinzburgLandauInitializer', label: 'GL initialization',  creator: make(GinzburgLandauInitializer) },
            { name: 'GinzburgLandauWorker',      label: 'GL simulation',      creator: make(GinzburgLandauWorker)      },
            { name: 'GLSymmetrizationWorker',    label: 'GL symmetrization',  creator: make(GLSymmetrizationWorker, extraHooks) },
            { name: 'SymmetrizationWorker',      label: 'Symmetrization',     creator: make(SymmetrizationWorker)      },
            { name: 'MaskWorker',                label: 'Mask',               creator: make(MaskWorker)                },
        ],
    });
}

// ── Shared entry point ────────────────────────────────────────────────────────

export function runGinzburgLandau({ presets, presetsPath, groupName, gridSize = 512, defaultUI = 'studio', defaultParams = null, rendererOpts = {} }) {

    try {
        const visualization = rendererOpts.visualization || makeGLVisualizationManager();
        let appRef = null;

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
            createContext: (api) => createGinzburgLandauContext({
                ...api,
                getColorStyle: (n) => findFieldLayer()?.getColorStyle?.(n) || null,
            }),
            createUITool:  (host) => createGLBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
                makeGLWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorStateChanged: syncFieldLayerForColorState,
                    onColorModeChanged:  (_active, state) => syncFieldLayerForColorState(state),
                }),
            defaultWorkers: (factory) => [
                factory.getObject('GinzburgLandauInitializer'),
                factory.getObject('GinzburgLandauWorker'),
                factory.getObject('GLSymmetrizationWorker'),
            ],
        });

        const glPanelOptions = {
            id:           'simulation',
            label:        'Simulation',
            title:        'Ginzburg-Landau PDE pipeline, subgroup color symmetry, \u03B1\u2013\u03B2 phase diagram, and colormap tools',
            diagramLabel: '\u03B1\u2013\u03B2 Diagram',
            diagramTitle: 'Open or hide the Ginzburg-Landau interactive \u03B1 vs \u03B2 phase-space map',
        };
        getSharedProducerRegistry().registerLoaded('ginzburg_landau', {
            typeId:          'ginzburg_landau',
            label:           'Ginzburg-Landau',
            shortId:         'gl',
            category:        'PDE Simulations',
            create:          () => creator.create(),
            upgradeData:     (data) => GinzburgLandauUpgradeData.upgrade(data),
            createInspector: (host, slotOpt = {}) => createPipelinePanel(host, { ...glPanelOptions, ...(slotOpt.panelOptions || {}) }),
            defaultLayer: {
                cls:      'VisualizationField',
                baseName: 'field',
                config:   { enabled: true, fieldId: 'auto', mapper: 'auto', styleSource: 'layer', inks: 'light', valueGain: 1.15, waveMode: 'wave crest', paperColor: '#090d16' },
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
            dataUpgrader:   GinzburgLandauUpgradeData,
            docFolderId:    'symsim_ginzburg_landau_doc_folder',
            imageLabel:     'Ginzburg-Landau',
            defaultUI,
            panelOptions:   glPanelOptions,
            rendererOpts:   { defaultProducerType: 'ginzburg_landau', ...rendererOpts },
            onStart: (app) => { appRef = app; },
        });

    } catch (err) {
        console.error('ginzburg_landau error:', err);
    }
}
