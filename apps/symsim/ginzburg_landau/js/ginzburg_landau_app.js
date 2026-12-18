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
    SymmetrizationWorker,
    MaskWorker,
    createGinzburgLandauContext,
    GLSymmetrizationWorker,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    GinzburgLandauUpgradeData,
    createGLBrushTool,
    createSymSimVisualizationManager,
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
// Plain scalar mode uses `colormap` (enabled by default).
// Subgroup color-symmetry mode uses `image` (ComplexColorLayers complex-to-ink
// renderer), which is toggled on automatically when switching colorMode -> 'subgroup'.

export function makeGLVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Ginzburg-Landau',
        defaultLayer: 'VisualizationColormap',
        visLayers: [
            {
                name: 'colormap',
                visLayer: VisualizationColormap({ config: { enabled: true } }),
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
            createContext: (api) => createGinzburgLandauContext(api),
            createUITool:  (host) => createGLBrushTool(host),
            workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
                makeGLWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                    onColorModeChanged: syncVisLayersForColorMode,
                }),
            defaultWorkers: (factory) => [
                factory.getObject('GinzburgLandauInitializer'),
                factory.getObject('GinzburgLandauWorker'),
                factory.getObject('GLSymmetrizationWorker'),
            ],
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
            panelOptions:   {
                id:           'simulation',
                label:        'Simulation',
                title:        'Ginzburg-Landau PDE pipeline, subgroup color symmetry, \u03B1\u2013\u03B2 phase diagram, and colormap tools',
                diagramLabel: '\u03B1\u2013\u03B2 Diagram',
                diagramTitle: 'Open or hide the Ginzburg-Landau interactive \u03B1 vs \u03B2 phase-space map',
            },
            rendererOpts,
            onStart: (app) => { appRef = app; },
        });

    } catch (err) {
        console.error('ginzburg_landau error:', err);
    }
}
