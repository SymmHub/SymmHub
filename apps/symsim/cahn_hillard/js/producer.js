/**
 * apps/symsim/cahn_hillard/js/producer.js
 *
 * Dynamic PatternProducer adapter for Multi-Phase & Non-Reciprocal Cahn-Hilliard PDE simulation.
 */

import {
    PipelineManager,
    createCahnHillardContext,
    createCHBrushTool,
    makeCHWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const CH_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Multi-Phase & Non-Reciprocal Cahn-Hilliard PDE pipeline & subgroup color symmetry',
});

export function createCahnHillardProducer(options = {}) {
    let colorStyleGetter = options.getColorStyle || null;
    let activeGetChildren = null;
    let pipeRef = null;

    const emitFieldsChanged = (state) => {
        const workers = (typeof activeGetChildren === 'function') ? (activeGetChildren() || []) : [];
        const simW = workers.find(w => w && typeof w.updateRegimeInfo === 'function');
        if (simW) simW.updateRegimeInfo(state);
        pipeRef?.emitEvent?.({
            type:       'fieldsChanged',
            target:     pipeRef,
            state:      state || null,
            colorCount: state?.n || 0,
        });
    };

    const pipe = PipelineManager({
        gridSize: options.gridSize ?? 256,
        createContext: (api) => createCahnHillardContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => createCHBrushTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeCHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('CahnHillardInitializer'),
            factory.getObject('CahnHillardWorker'),
            factory.getObject('CHSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'cahn_hillard',
        getLabel:      () => 'Cahn-Hilliard',
        getImageLabel: () => 'Cahn-Hilliard',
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
    typeId:          'cahn_hillard',
    label:           'Cahn-Hilliard',
    shortId:         'ch',
    category:        'PDE Simulations',
    create:          createCahnHillardProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...CH_PANEL_OPTIONS,
        ...(slotOpt.panelOptions || {}),
    }),
    defaultLayer: {
        cls:      'VisualizationField',
        baseName: 'field',
        config: {
            enabled:     true,
            fieldId:     'auto',
            mapper:      'auto',
            styleSource: 'layer',
            inks:        'mix',
            valueGain:   1.0,
            paperColor:  '#0b0f18',
        },
    },
    capabilities: {
        animate:     true,
        bend:        true,
        drawable:    true,
        vector:      false,
        sprites:     false,
        unfolded:    false,
        hasDataPlot: false,
    },
};

export default producer;
