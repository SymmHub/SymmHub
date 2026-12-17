/**
 * ginzburg_landau_app.js
 *
 * Shared startup logic for all Ginzburg-Landau app variants.
 * Each variant (klm, klmn, wp, 5splanes) imports runGinzburgLandau()
 * and passes only what differs: presets, preset path, and group name.
 *
 * The PipelineManager pipeline (Initializer → Worker → Symmetrization)
 * and the worker factory are defined once here.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    SymmetrizationWorker,
    MaskWorker,
    GinzburgLandauWorker,
    GinzburgLandauInitializer,
    GinzburgLandauUpgradeData,
    startSymSim,
} from './modules.js';

// ── Worker factory (shared across all variants) ────────────────────────────────

export function makeGLWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren) {

    function make(Ctor) {
        return () => {
            const worker = Ctor();
            const ctx    = getGLCtx();
            if (ctx) worker.init(ctx);
            const grp = getGroup();
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'GinzburgLandauWorker',
        infoArray: [
            { name: 'GinzburgLandauInitializer', label: 'GL initialization', creator: make(GinzburgLandauInitializer) },
            { name: 'GinzburgLandauWorker',      label: 'GL simulation',     creator: make(GinzburgLandauWorker)      },
            { name: 'SymmetrizationWorker',      label: 'Symmetrization',    creator: make(SymmetrizationWorker)      },
            { name: 'MaskWorker',                label: 'Mask',              creator: make(MaskWorker)                },
        ],
    });
}

// ── Shared entry point ────────────────────────────────────────────────────────
//
//  options:
//    presets       {string}  — preset file list (template literal from presets_*.js)
//    presetsPath   {string}  — preset subfolder, e.g. 'presets/klm/'
//    groupName     {string}  — GroupMakerFactory defaultName, e.g. 'KLM'
//    gridSize      {number}  — simulation grid size (default: 512)
//    defaultUI     {string}  — default UI mode (default: 'studio')
//    rendererOpts  {object}  — extra options forwarded to SymRenderer (optional)
//
export function runGinzburgLandau({ presets, presetsPath, groupName, gridSize = 512, defaultUI = 'studio', rendererOpts = {} }) {

    try {

        const creator = makePipelineManagerCreator({
            gridSize,
            workerFactory: makeGLWorkerFactory,
            defaultWorkers: (factory) => [
                factory.getObject('GinzburgLandauInitializer'),
                factory.getObject('GinzburgLandauWorker'),
                factory.getObject('SymmetrizationWorker'),
            ],
        });

        startSymSim({
            patternCreator: creator,
            presets,
            presetsPath,
            groupName,
            dataUpgrader:   GinzburgLandauUpgradeData,
            docFolderId:    'symsim_ginzburg_landau_doc_folder',
            imageLabel:     'Ginzburg-Landau',
            defaultUI,
            panelOptions:   {
                id:           'simulation',
                label:        'Simulation',
                title:        'Ginzburg-Landau PDE pipeline, \u03B1\u2013\u03B2 phase diagram, and colormap tools',
                diagramLabel: '\u03B1\u2013\u03B2 Diagram',
                diagramTitle: 'Open or hide the Ginzburg-Landau interactive \u03B1 vs \u03B2 phase-space map',
            },
            rendererOpts,
        });

    } catch (err) {
        console.error('ginzburg_landau error:', err);
    }
}
