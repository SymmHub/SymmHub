/**
 * navier_stokes_app.js
 *
 * Shared startup logic for the SymSim Navier-Stokes Fluid app.
 *
 * Pipeline:
 *   FluidInitializer -> NavierStokesWorker -> FluidSymmetrizationWorker
 *   (with FluidEmitterWorker & MaskWorker available in the Pipeline "+" menu)
 *
 * Startup behavior:
 *   - Initializes with symmetric colorful splats (`FluidInitializer` default)
 *   - Starts paused (`simulationRunning: false`) so the user can inspect, stir
 *     interactively with Fluid Splat (D), single-step (.), or press Run (P)
 *   - Default 6-layer visualization stack:
 *       1. image       (enabled, dye)
 *       2. colormap    (disabled, vorticity — one click for vorticity/velocity/pressure)
 *       3. colorTiles  (disabled, subgroup tiles)
 *       4. colorImages (disabled, hueShift on dye)
 *       5. bumpmap     (disabled, 3D fluid shading)
 *       6. overlay     (disabled, FD / generators / tiling / isolines)
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    MaskWorker,
    createFluidContext,
    FluidInitializer,
    FluidEmitterWorker,
    NavierStokesWorker,
    FluidSymmetrizationWorker,
    createFluidSplatTool,
    createSymSimVisualizationManager,
    VisualizationImage,
    VisualizationColormap,
    VisualizationColorTiles,
    VisualizationColorSym,
    VisualizationBumpmap,
    VisualizationOverlay,
    startSymSim,
} from './modules.js';

export const NS_DEFAULT_PARAMS = {
    display: {
        backgroundColor: '#0B0F18FF',
    },
    symmetry: {
        groupType: 'Wallpaper',
        group: {
            className: 'Group_WP',
            params: {
                type:    '2222',
                a:       0.5,
                b:       0.5,
                c:       0,
                angle_a: 0,
                angle_b: 90,
            },
        },
        options: {
            iterations: 24,
        },
    },
};

// ── Worker factory ────────────────────────────────────────────────────────────

export function makeNSWorkerFactory(getGLCtx, getBuffer, getGroup, _getChildren, getSimCtx) {

    function make(Ctor, extraOpt = {}) {
        return () => {
            const worker = Ctor(extraOpt);
            const ctx    = getGLCtx ? getGLCtx() : null;
            const simCtx = getSimCtx ? getSimCtx() : null;
            if (ctx) worker.init(ctx, simCtx);
            const grp = getGroup ? getGroup() : null;
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'NavierStokesWorker',
        infoArray: [
            { name: 'FluidInitializer',          label: 'Fluid initialization',  creator: make(FluidInitializer)          },
            { name: 'FluidEmitterWorker',        label: 'Fluid emitter',         creator: make(FluidEmitterWorker)        },
            { name: 'NavierStokesWorker',        label: 'NS simulation',         creator: make(NavierStokesWorker)        },
            { name: 'FluidSymmetrizationWorker', label: 'Fluid symmetrization',  creator: make(FluidSymmetrizationWorker) },
            { name: 'MaskWorker',                label: 'Mask',                  creator: make(MaskWorker)                },
        ],
    });
}

// ── Default visualization stack for fluid simulation ─────────────────────────

export function makeFluidVisualizationManager() {
    return createSymSimVisualizationManager({
        imageLabel:   'Fluid Dye',
        defaultLayer: 'VisualizationImage',
        visLayers: [
            {
                name: 'image',
                visLayer: VisualizationImage({
                    config: {
                        enabled: true,
                        imageId: 'dye',
                    },
                    imageLabel: 'Fluid Dye',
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
                name: 'colorTiles',
                visLayer: VisualizationColorTiles({
                    config: { enabled: false },
                }),
            },
            {
                name: 'colorImages',
                visLayer: VisualizationColorSym({
                    config: {
                        enabled:      false,
                        coloringType: 'hueShift',
                        imageId:      'dye',
                    },
                    imageLabel: 'Fluid Dye',
                }),
            },
            {
                name: 'bumpmap',
                visLayer: VisualizationBumpmap({
                    config: {
                        enabled:      false,
                        bufferSource: 'dye',
                        dataSource:   'mod(uv)',
                    },
                }),
            },
            {
                name: 'overlay',
                visLayer: VisualizationOverlay({
                    config: { enabled: false },
                }),
            },
        ],
    });
}

// ── Shared entry point ────────────────────────────────────────────────────────

export function runNavierStokes({
    presets,
    presetsPath,
    groupName     = 'Wallpaper',
    gridSize      = 512,
    simResolution = 256,
    defaultUI     = 'studio',
    rendererOpts  = {},
} = {}) {
    try {
        const creator = makePipelineManagerCreator({
            bufferFormat:  'RGBA32F',
            gridSize,
            createContext: (api) => createFluidContext(api, { simResolution }),
            createUITool:  (host) => createFluidSplatTool(host),
            workerFactory: makeNSWorkerFactory,
            defaultWorkers: (factory) => [
                factory.getObject('FluidInitializer'),
                factory.getObject('NavierStokesWorker'),
                factory.getObject('FluidSymmetrizationWorker'),
            ],
        });

        const mergedRendererOpts = {
            ...rendererOpts,
            uiOptions: {
                tools:     ['move', 'patternTransform', 'symmetry', 'pick'],
                startTool: 'pattern.splat',
                ...(rendererOpts.uiOptions || {}),
            },
        };

        startSymSim({
            patternCreator: creator,
            presets,
            presetsPath,
            groupName,
            defaultUI,
            docFolderId:    'symsim_navier_stokes_doc_folder',
            imageLabel:     'Fluid Dye',
            visualization:  makeFluidVisualizationManager(),
            defaultParams:  NS_DEFAULT_PARAMS,
            panelOptions: {
                label: 'Fluid',
                title: 'Navier-Stokes Fluid Simulation Pipeline',
            },
            rendererOpts: mergedRendererOpts,
        });
    } catch (err) {
        console.error('Navier-Stokes startup error:', err);
    }
}
