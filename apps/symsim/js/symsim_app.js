/**
 * symsim_app.js
 *
 * Shared StudioUI configuration and bootstrap for all SymSim apps
 * (Gray-Scott, Ginzburg-Landau, and future PDE pipelines).
 * Defaults to StudioUI while keeping ?ui=classic, ?ui=workspace, ?ui=simple,
 * and ?ui=bare available.
 */

import {
    SymRenderer,
    StudioUI,
    ClassicUI,
    WorkspaceUI,
    SimpleUI,
    pickUI,
    DataPlotPanel,
    createPipelinePanel,
    makeSamplesArray,
    InversiveNavigator,
    GroupMakerFactory,
    getHashParams,
    createSymSimVisualizationManager,
} from './modules.js';

const BareUI = {
    create: (host, uiOptions = {}) => SimpleUI.create(host, { ...uiOptions, toolbar: false }),
};

// Default folding iterations when opening a bare page without #preset or #params
const START_PARAMS = {
    symmetry: { options: { iterations: 40 } },
};

export function symsimUI(defaultUI = 'studio') {
    return pickUI(
        { studio: StudioUI, classic: ClassicUI, workspace: WorkspaceUI, simple: SimpleUI, bare: BareUI },
        defaultUI,
    );
}

export function symsimUIOptions(extra = {}, panelOptions = {}) {
    return {
        tools:               ['move', 'patternTransform', 'symmetry', 'draw', 'pick'],
        startTool:           'move',
        visualizationWindow: true,
        symmetryWindow:      true,
        transformsWindow:    true,
        patternPanel:        (host) => createPipelinePanel(host, panelOptions),
        leaveOut:            ['pattern'],
        defaultTab:          'simulation',
        panels:              [DataPlotPanel],
        simpleMinimal:       true,
        ...extra,
    };
}

/**
 * Shared startup entry point for SymSim pages.
 *
 * @param {object} opt
 * @param {object} opt.patternCreator   makePipelineManagerCreator(...) result
 * @param {string} opt.presets          preset file list template string
 * @param {string} opt.presetsPath      preset subfolder (e.g. 'presets/klm/')
 * @param {string} opt.groupName        GroupMakerFactory defaultName (e.g. 'KLM')
 * @param {Function} [opt.dataUpgrader] legacy JSON upgrader function
 * @param {string} [opt.defaultUI]      default UI mode ('studio' | 'simple' | ...)
 * @param {string} [opt.docFolderId]    per-app document & UI storage prefix
 * @param {string} [opt.imageLabel]     readonly source label for Image / Color Images layers
 * @param {object} [opt.visualization]  optional VisualizationManager override
 * @param {object} [opt.panelOptions]   options forwarded to createPipelinePanel()
 * @param {object} [opt.rendererOpts]   extra SymRenderer options
 * @param {Function} [opt.onStart]      optional (app) => void callback after app.run()
 */
export function startSymSim(opt = {}) {
    const rendererOpts = opt.rendererOpts || {};
    const hash = getHashParams() || {};
    const hasInitialDoc = !!(hash.preset || hash.params || opt.preset || rendererOpts.preset || rendererOpts.params);

    const uiOptions = symsimUIOptions(rendererOpts.uiOptions || {}, opt.panelOptions || {});
    const { uiOptions: _ignoredUiOpts, ...restRendererOpts } = rendererOpts;
    const visualization = restRendererOpts.visualization
        || opt.visualization
        || createSymSimVisualizationManager({ imageLabel: opt.imageLabel });

    const boot = () => {
        const app = SymRenderer({
            ui:                restRendererOpts.ui || symsimUI(opt.defaultUI || 'studio'),
            uiOptions,
            patternCreator:    opt.patternCreator,
            visualization,
            samples:           makeSamplesArray(opt.presets || '', opt.presetsPath || ''),
            groupMakerFactory: GroupMakerFactory({ defaultName: opt.groupName || 'Wallpaper' }),
            navigator:         new InversiveNavigator(),
            ...(opt.dataUpgrader ? { dataUpgrader: opt.dataUpgrader } : {}),
            ...(opt.docFolderId  ? { docFolderId:  opt.docFolderId }  : {}),
            ...(hasInitialDoc    ? {} : { params: opt.defaultParams || START_PARAMS }),
            ...(opt.preset       ? { preset: opt.preset } : {}),
            ...restRendererOpts,
        });
        app.run();
        if (typeof opt.onStart === 'function') opt.onStart(app);
        return app;
    };

    // Let the browser commit #sym-boot-loader to the compositor before WebGL
    // initialization so slow devices see the loader smoothly without blank stalls.
    if (typeof requestAnimationFrame === 'function'
        && typeof document !== 'undefined'
        && document.getElementById('sym-boot-loader')) {
        let started = false;
        const go = () => { if (!started) { started = true; boot(); } };
        requestAnimationFrame(() => setTimeout(go, 0));
        setTimeout(go, 80);
        return null;
    }
    return boot();
}
