/**
 * apps/symsim/ginzburg_landau/js/producer.js
 *
 * Dynamic PatternProducer adapter for complex Ginzburg-Landau PDE simulation.
 */

import {
    PipelineManager,
    createGinzburgLandauContext,
    createGLBrushTool,
    GinzburgLandauUpgradeData,
    makeGLWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const GL_PANEL_OPTIONS = Object.freeze({
    id:           'simulation',
    label:        'Simulation',
    title:        'Ginzburg-Landau PDE pipeline, subgroup color symmetry, \u03B1\u2013\u03B2 phase diagram, and colormap tools',
    diagramLabel: '\u03B1\u2013\u03B2 Diagram',
    diagramTitle: 'Open or hide the Ginzburg-Landau interactive \u03B1 vs \u03B2 phase-space map',
});

export function createGinzburgLandauProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let pipeRef = null;

    const emitFieldsChanged = (state) => {
        pipeRef?.emitEvent?.({
            type:   'fieldsChanged',
            target: pipeRef,
            state:  state || null,
            colorCount: state?.n || 0,
        });
    };

    const pipe = PipelineManager({
        gridSize: options.gridSize ?? 512,
        createContext: (api) => createGinzburgLandauContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => createGLBrushTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
            makeGLWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            }),
        defaultWorkers: (factory) => [
            factory.getObject('GinzburgLandauInitializer'),
            factory.getObject('GinzburgLandauWorker'),
            factory.getObject('GLSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId: 'ginzburg_landau',
        getLabel: () => 'Ginzburg-Landau',
        getImageLabel: () => 'Ginzburg-Landau',
        setColorStyleGetter: (fn) => {
            colorStyleGetter = typeof fn === 'function' ? fn : null;
            pipe.getSimContext?.()?.setColorStyleGetter?.(colorStyleGetter);
        },
        init: (env) => {
            const isEnvObj = env && typeof env === 'object' && 'glCtx' in env;
            if (isEnvObj && typeof env.getColorStyle === 'function') {
                colorStyleGetter = env.getColorStyle;
                pipe.getSimContext?.()?.setColorStyleGetter?.(colorStyleGetter);
            }
            return pipe.init(isEnvObj ? env.glCtx : env);
        },
    };
}

export const producer = {
    typeId:        'ginzburg_landau',
    label:         'Ginzburg-Landau',
    shortId:       'gl',
    category:      'PDE Simulations',
    create:        createGinzburgLandauProducer,
    upgradeData:   (data) => GinzburgLandauUpgradeData.upgrade(data),
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...GL_PANEL_OPTIONS,
        ...(slotOpt.panelOptions || {}),
    }),
    defaultLayer: {
        cls: 'VisualizationField',
        baseName: 'field',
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
    },
    capabilities: {
        animate:     true,
        bend:        true,
        drawable:    true,
        vector:      false,
        sprites:     false,
        unfolded:    false,
        hasDataPlot: true,
    },
};

export default producer;
