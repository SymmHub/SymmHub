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
    SymmetrizationWorker,
    MaskWorker,
    createGrayScottContext,
    GSSymmetrizationWorker,
    GrayScottWorker,
    GrayScottInitializer,
    GrayScottUpgradeData,
    createGSColorBrushTool,
    createSymSimVisualizationManager,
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
// Plain scalar mode uses `colormap` (enabled by default).
// Subgroup color-symmetry mode uses `image` (FluidColorLayers renderer with
// valueGain), toggled on automatically when switching colorMode -> 'subgroup'.

export function makeGSVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Gray-Scott',
        defaultLayer: 'VisualizationColormap',
        visLayers: [
            {
                name: 'colormap',
                visLayer: VisualizationColormap({ config: { enabled: true } }),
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

        function syncVisLayersForColorMode(active) {
            if (!visualization || typeof visualization.getLayers !== 'function') return;
            const layers = visualization.getLayers() || [];
            const imgLayer = layers.find(l => l && l.getClassName?.() === 'VisualizationImage');
            const cmLayer  = layers.find(l => l && l.getClassName?.() === 'VisualizationColormap');
            if (active) {
                if (imgLayer && !imgLayer.enabled) imgLayer.getParams()?.enabled?.setValue(true);
                if (cmLayer  &&  cmLayer.enabled)  cmLayer.getParams()?.enabled?.setValue(false);
            } else {
                if (imgLayer &&  imgLayer.enabled) imgLayer.getParams()?.enabled?.setValue(false);
                if (cmLayer  && !cmLayer.enabled)  cmLayer.getParams()?.enabled?.setValue(true);
            }
        }

        const creator = makePipelineManagerCreator({
            gridSize,
            createContext: (api) => createGrayScottContext(api),
            createUITool:  (host) => createGSColorBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
                makeGSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorModeChanged: syncVisLayersForColorMode,
                }),
            defaultWorkers: (factory) => [
                factory.getObject('GrayScottInitializer'),
                factory.getObject('GrayScottWorker'),
                factory.getObject('GSSymmetrizationWorker'),
            ],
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
            panelOptions:   {
                id:           'simulation',
                label:        'Simulation',
                title:        'Gray-Scott PDE pipeline, subgroup color symmetry, F\u2013k phase diagram, and colormap tools',
                diagramLabel: 'F\u2013k Diagram',
                diagramTitle: 'Open or hide the Gray-Scott interactive Feed vs Kill phase-space map',
            },
            rendererOpts,
        });

    } catch (err) {
        console.error('gray_scott error:', err);
    }
}
