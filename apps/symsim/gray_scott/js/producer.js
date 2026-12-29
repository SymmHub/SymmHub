/**
 * apps/symsim/gray_scott/js/producer.js
 *
 * Dynamic PatternProducer adapter for Gray-Scott PDE simulation.
 * Decoupled from app-level visualization closures via `options.getColorStyle`
 * and `fieldsChanged` events.
 */

import {
    PipelineManager,
    createGrayScottContext,
    createGSColorBrushTool,
    GrayScottUpgradeData,
    makeGSWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const GS_PANEL_OPTIONS = Object.freeze({
    id:           'simulation',
    label:        'Simulation',
    title:        'Gray-Scott PDE pipeline, subgroup color symmetry, F\u2013k phase diagram, and colormap tools',
    diagramLabel: 'F\u2013k Diagram',
    diagramTitle: 'Open or hide the Gray-Scott interactive Feed vs Kill phase-space map',
});

export function createGrayScottProducer(options = {}) {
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
        createContext: (api) => createGrayScottContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => createGSColorBrushTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) =>
            makeGSWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            }),
        defaultWorkers: (factory) => [
            factory.getObject('GrayScottInitializer'),
            factory.getObject('GrayScottWorker'),
            factory.getObject('GSSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId: 'gray_scott',
        getLabel: () => 'Gray-Scott',
        getImageLabel: () => 'Gray-Scott',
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
    typeId:        'gray_scott',
    label:         'Gray-Scott',
    shortId:       'gs',
    category:      'PDE Simulations',
    create:        createGrayScottProducer,
    upgradeData:   (data) => GrayScottUpgradeData.upgrade(data),
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...GS_PANEL_OPTIONS,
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
            valueGain:   2.8,
            waveMode:    'amplitude',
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
