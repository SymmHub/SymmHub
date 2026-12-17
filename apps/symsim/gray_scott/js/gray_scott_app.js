/**
 * gray_scott_app.js
 *
 * Shared startup logic for all Gray-Scott app variants.
 * Each variant (klm, klmn, wp, wp_inv, simple) imports runGrayScott()
 * and passes only what differs: presets, preset path, group name,
 * and optional UI / renderer overrides.
 *
 * The PipelineManager pipeline (Initializer → Worker → Symmetrization)
 * and the worker factory are defined once here.
 */

import {
    ObjectFactory,
    makePipelineManagerCreator,
    SymmetrizationWorker,
    MaskWorker,
    GrayScottWorker,
    GrayScottInitializer,
    GrayScottUpgradeData,
    startSymSim,
} from './modules.js';

// ── Worker factory (shared across all variants) ────────────────────────────────

export function makeGSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren) {

    function activeFeedKill() {
        const children = getChildren ? getChildren() : [];
        const sim = children.find(w => w && typeof w.getFeedKill === 'function');
        return sim ? sim.getFeedKill() : null;
    }

    function make(Ctor, extraOpt = {}) {
        return () => {
            const worker = Ctor(extraOpt);
            const ctx = getGLCtx();
            if (ctx) worker.init(ctx);
            const grp = getGroup();
            if (grp && typeof worker.setGroup === 'function') worker.setGroup(grp);
            return worker;
        };
    }

    return ObjectFactory({
        defaultName: 'GrayScottWorker',
        infoArray: [
            { name: 'GrayScottInitializer', label: 'GS initialization', creator: make(GrayScottInitializer, { getFeedKill: activeFeedKill }) },
            { name: 'GrayScottWorker',      label: 'GS simulation',     creator: make(GrayScottWorker)      },
            { name: 'SymmetrizationWorker', label: 'Symmetrization',    creator: make(SymmetrizationWorker) },
            { name: 'MaskWorker',           label: 'Mask',              creator: make(MaskWorker)           },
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
export function runGrayScott({ presets, presetsPath, groupName, gridSize = 512, defaultUI = 'studio', rendererOpts = {} }) {

    try {

        const creator = makePipelineManagerCreator({
            gridSize,
            workerFactory: makeGSWorkerFactory,
            defaultWorkers: (factory) => [
                factory.getObject('GrayScottInitializer'),
                factory.getObject('GrayScottWorker'),
                factory.getObject('SymmetrizationWorker'),
            ],
        });

        startSymSim({
            patternCreator: creator,
            presets,
            presetsPath,
            groupName,
            dataUpgrader:   GrayScottUpgradeData,
            docFolderId:    'symsim_gray_scott_doc_folder',
            imageLabel:     'Gray-Scott',
            defaultUI,
            panelOptions:   {
                id:           'simulation',
                label:        'Simulation',
                title:        'Gray-Scott PDE pipeline, F\u2013k phase diagram, and colormap tools',
                diagramLabel: 'F\u2013k Diagram',
                diagramTitle: 'Open or hide the Gray-Scott interactive Feed vs Kill phase-space map',
            },
            rendererOpts,
        });

    } catch (err) {
        console.error('gray_scott error:', err);
    }
}
