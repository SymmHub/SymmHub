/**
 * apps/symsim/swift_hohenberg/js/producer.js
 *
 * Dynamic PatternProducer adapter for Swift-Hohenberg & Phase-Field Crystal PDE simulation.
 */

import {
    PipelineManager,
    createSwiftHohenbergContext,
    createSHBrushTool,
    makeSHWorkerFactory,
    createPipelinePanel,
} from './modules.js';

export const SH_PANEL_OPTIONS = Object.freeze({
    id:    'simulation',
    label: 'Simulation',
    title: 'Swift-Hohenberg, Phase-Field Crystal & Lifshitz-Petrich quasicrystal PDE pipeline',
});

export function createSwiftHohenbergProducer(options = {}) {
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
        createContext: (api) => createSwiftHohenbergContext({
            ...api,
            getColorStyle: (n) => (typeof colorStyleGetter === 'function' ? colorStyleGetter(n) : null),
        }),
        createUITool: (host) => createSHBrushTool(host),
        workerFactory: (getGLCtx, getBuffer, getGroup, getChildren, getSimCtx) => {
            activeGetChildren = getChildren;
            return makeSHWorkerFactory(getGLCtx, getBuffer, getGroup, getChildren, getSimCtx, {
                onColorStateChanged: emitFieldsChanged,
                onColorModeChanged:  (_active, state) => emitFieldsChanged(state),
            });
        },
        defaultWorkers: (factory) => [
            factory.getObject('SwiftHohenbergInitializer'),
            factory.getObject('SwiftHohenbergWorker'),
            factory.getObject('SHSymmetrizationWorker'),
        ],
    });
    pipeRef = pipe;

    return {
        ...pipe,
        typeId:        'swift_hohenberg',
        getLabel:      () => 'Swift-Hohenberg',
        getImageLabel: () => 'Swift-Hohenberg',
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
    typeId:          'swift_hohenberg',
    label:           'Swift-Hohenberg',
    shortId:         'sh',
    category:        'PDE Simulations',
    create:          createSwiftHohenbergProducer,
    createInspector: (host, slotOpt = {}) => createPipelinePanel(host, {
        ...SH_PANEL_OPTIONS,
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
            waveMode:    'amplitude',
            valueGain:   1.4,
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
